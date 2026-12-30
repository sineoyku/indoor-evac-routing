"""End-to-end automated test suite for the FENG 497 evacuation backend.

Covers all core requirements using FastAPI's TestClient:
  1. 50 simulated students presence reporting, deduplication, room switching & TTL expiry
  2. Waze-style hazard quorum voting, anti-spam, bidirectional edges, CCRP rerouting & recovery
  3. Graceful Safe Refuge Area fallback (`unreachable: true`) when all exits are blocked
  4. 2025-2030 Trend-Adjusted KNN predictions (year=2026 vs 2027, alpha=0.70 vs 1.00, hybrid)
  5. Earthquake freeze/unfreeze protection against evacuee departures during shaking
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.config import (
    DEFAULT_GRAPH_PATH,
    LEGACY_EXAMPLE_GRAPH_PATH,
    LOCAL_BUNDLE_BACKUP_PATH,
    REPO_ROOT,
    BackendConfig,
)
from backend.main import create_app


TEST_ADMIN_KEY = "test-admin-key"
ADMIN_HEADERS = {"X-Admin-Key": TEST_ADMIN_KEY}


@pytest.fixture(autouse=True)
def _admin_key(monkeypatch) -> None:
    monkeypatch.setenv("EVAC_ADMIN_KEY", TEST_ADMIN_KEY)


class FakeClock:
    """Deterministic controllable clock for testing TTL expiration without sleeping."""

    def __init__(self, start: float = 1_700_000_000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _make_test_client(
    clock: FakeClock | None = None,
    graph_path: Path | None = LEGACY_EXAMPLE_GRAPH_PATH,
) -> tuple[TestClient, FakeClock]:
    clk = clock or FakeClock()
    cfg = BackendConfig.load(graph_path=graph_path)
    app = create_app(config=cfg, clock=clk)
    return TestClient(app), clk


# ---------------------------------------------------------------------------
# Test 1: 50 students presence, deduplication, room switching & TTL expiry
# ---------------------------------------------------------------------------


def test_1_presence_50_students_dedup_move_and_ttl() -> None:
    client, clock = _make_test_client()
    rooms = ["M101", "M102", "M103", "M104", "M105"]

    # 1a. 50 distinct students report across M101..M105 (10 per room)
    for i in range(50):
        room = rooms[i % len(rooms)]
        res = client.post(
            "/api/v1/presence",
            json={
                "user_id": f"stu_{i:02d}",
                "room_id": room,
                "source": "on-device-ble",
                "used_chunks": 6,
            },
        )
        assert res.status_code == 200
        assert res.json()["status"] == "ok"

    health = client.get("/api/v1/health").json()
    assert health["active_users"] == 50

    occ = client.get("/api/v1/occupancy", params={"mode": "live_only"}).json()
    assert occ["total_occupancy"] == 50
    for r in rooms:
        assert occ["rooms"][r]["count"] == 10
        assert occ["rooms"][r]["source"] == "live_ble"

    # 1b. Deduplication: stu_00 reports M101 repeatedly -> no double counting
    for _ in range(5):
        dup = client.post(
            "/api/v1/presence",
            json={
                "user_id": "stu_00",
                "room_id": "M101",
                "source": "on-device-ble",
                "used_chunks": 6,
            },
        )
        assert dup.status_code == 200
        assert dup.json()["total_active_users"] == 50
        assert dup.json()["moved"] is False

    # 1c. Room switching: stu_00 moves from M101 -> M103
    move = client.post(
        "/api/v1/presence",
        json={
            "user_id": "stu_00",
            "room_id": "M103",
            "source": "manual-override",
            "used_chunks": 6,
        },
    ).json()
    assert move["moved"] is True
    assert move["previous_room_id"] == "M101"
    assert move["total_active_users"] == 50

    occ_after_move = client.get("/api/v1/occupancy", params={"mode": "live_only"}).json()
    assert occ_after_move["rooms"]["M101"]["count"] == 9
    assert occ_after_move["rooms"]["M103"]["count"] == 11
    assert occ_after_move["total_occupancy"] == 50

    # 1d. TTL expiration (180s): advance 120s, refresh 5 students, advance 70s more (total 190s)
    clock.advance(120)
    for i in range(5):
        client.post(
            "/api/v1/presence",
            json={
                "user_id": f"stu_{i:02d}",
                "room_id": "M102",
                "source": "on-device-ble",
                "used_chunks": 6,
            },
        )
    clock.advance(70)  # original 45 students are now at 190s (> 180s TTL), 5 refreshed are at 70s

    health_after_ttl = client.get("/api/v1/health").json()
    assert health_after_ttl["active_users"] == 5

    occ_after_ttl = client.get("/api/v1/occupancy", params={"mode": "live_only"}).json()
    assert occ_after_ttl["total_occupancy"] == 5
    assert occ_after_ttl["rooms"]["M102"]["count"] == 5
    assert occ_after_ttl["rooms"]["M101"]["count"] == 0


# ---------------------------------------------------------------------------
# Test 2: Waze hazard quorum, anti-spam, bidirectional consistency & CCRP reroute
# ---------------------------------------------------------------------------


def test_2_waze_hazard_quorum_antispam_and_ccrp_reroute() -> None:
    client, _ = _make_test_client()

    # Seed 50 active users across rooms so 2/50 = 4% < 20% ratio threshold
    rooms = ["M101", "M102", "M103", "M104", "M105"]
    for i in range(50):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"u_{i:02d}", "room_id": rooms[i % 5], "source": "on-device-ble"},
        )

    # Baseline: M103 (west side) should evacuate via West Staircase (S_small_F1 -> S_small_F0 -> EXIT_W)
    baseline = client.get("/api/v1/route/M103", params={"mode": "live_only"}).json()
    assert baseline["unreachable"] is False
    assert baseline["targetExitId"] == "EXIT_W"
    assert "S_small_F1" in baseline["nodeIds"]
    assert "S_small_F0" in baseline["nodeIds"]
    assert baseline["mode"] == "CENTRAL_CCRP"
    assert baseline["computation_time_ms"] >= 0

    # 1st user reports blocked -> becomes "uncertain", NOT locked yet
    r1 = client.post(
        "/api/v1/report-hazard",
        json={
            "user_id": "u_01",
            "edge_from": "S_small_F1",
            "edge_to": "S_small_F0",
            "state": "blocked",
        },
    ).json()
    assert r1["effective_state"] == "uncertain"
    assert r1["votes"]["blocked"] == 1

    # Anti-spam: same user u_01 spams 5 more times -> still only 1 vote, still "uncertain"
    for _ in range(5):
        spam = client.post(
            "/api/v1/report-hazard",
            json={
                "user_id": "u_01",
                "edge_from": "S_small_F1",
                "edge_to": "S_small_F0",
                "state": "blocked",
            },
        ).json()
        assert spam["votes"]["blocked"] == 1
        assert spam["votes"]["total"] == 1
        assert spam["effective_state"] == "uncertain"

    # 2nd distinct user reports in REVERSE direction (S_small_F0 -> S_small_F1) -> bidirectional aggregation
    r2 = client.post(
        "/api/v1/report-hazard",
        json={
            "user_id": "u_02",
            "edge_from": "S_small_F0",
            "edge_to": "S_small_F1",
            "state": "blocked",
        },
    ).json()
    assert r2["votes"]["blocked"] == 2
    assert r2["effective_state"] == "uncertain"  # 2 < MIN_BLOCK_VOTES(3) and 2/50 < 0.20

    # 3rd distinct user reports blocked -> hits quorum (3 >= MIN_BLOCK_VOTES) -> definitely "blocked"!
    r3 = client.post(
        "/api/v1/report-hazard",
        json={
            "user_id": "u_03",
            "edge_from": "S_small_F1",
            "edge_to": "S_small_F0",
            "state": "blocked",
        },
    ).json()
    assert r3["votes"]["blocked"] == 3
    assert r3["effective_state"] == "blocked"

    # CCRP must now automatically reroute M103 away from S_small to East Staircase (S_big -> EXIT_E)
    rerouted = client.get("/api/v1/route/M103", params={"mode": "live_only"}).json()
    assert rerouted["unreachable"] is False
    assert rerouted["targetExitId"] == "EXIT_E"
    assert "S_big_F1" in rerouted["nodeIds"]
    assert "S_big_F0" in rerouted["nodeIds"]
    assert "S_small_F0" not in rerouted["nodeIds"]
    assert rerouted["summary"]["per_exit"].get("EXIT_W", 0) == 0
    assert rerouted["summary"]["per_exit"].get("EXIT_E", 0) == 50

    # Recovery: 4 distinct users report "normal" (4 > 3) -> passage reopens to "normal"
    for uid in ("u_10", "u_11", "u_12", "u_13"):
        rec = client.post(
            "/api/v1/report-hazard",
            json={
                "user_id": uid,
                "edge_from": "S_small_F1",
                "edge_to": "S_small_F0",
                "state": "normal",
            },
        ).json()
    assert rec["effective_state"] == "normal"

    reopened = client.get("/api/v1/route/M103", params={"mode": "live_only"}).json()
    assert reopened["targetExitId"] == "EXIT_W"


def test_2b_waze_ratio_quorum_small_crowd() -> None:
    """When active_users=8, 2 blocked votes = 25% (>= 20% BLOCK_RATIO, min 2 votes) -> blocked."""
    client, _ = _make_test_client()
    for i in range(8):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"s_{i}", "room_id": "M103", "source": "on-device-ble"},
        )

    v1 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "s_0", "edge_from": "S_small_F1", "edge_to": "S_small_F0", "state": "blocked"},
    ).json()
    assert v1["effective_state"] == "uncertain"

    v2 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "s_1", "edge_from": "S_small_F1", "edge_to": "S_small_F0", "state": "blocked"},
    ).json()
    assert v2["effective_state"] == "blocked"


# ---------------------------------------------------------------------------
# Test 3: All exits blocked -> Safe Refuge Area without HTTP 500 crash
# ---------------------------------------------------------------------------


def test_3_all_exits_blocked_returns_safe_refuge_area() -> None:
    client, _ = _make_test_client()

    # Block BOTH student staircases (S_small and S_big) with 3 votes each
    for edge_from, edge_to in [
        ("S_small_F1", "S_small_F0"),
        ("S_big_F1", "S_big_F0"),
    ]:
        for uid in ("v1", "v2", "v3"):
            res = client.post(
                "/api/v1/report-hazard",
                json={
                    "user_id": uid,
                    "edge_from": edge_from,
                    "edge_to": edge_to,
                    "state": "blocked",
                },
            )
            assert res.status_code == 200
            if uid == "v3":
                assert res.json()["effective_state"] == "blocked"

    # Single-room endpoint must NOT return 500; must match mobile RouteResult Safe Refuge schema
    single = client.get("/api/v1/route/M103", params={"role": "student"})
    assert single.status_code == 200
    body = single.json()
    assert body["unreachable"] is True
    assert body["targetExitLabel"] == "Safe Refuge Area"
    assert body["targetExitId"] == ""
    assert body["estimatedSeconds"] == 0
    assert body["nodeIds"] == ["M103"]
    assert body["mode"] == "CENTRAL_CCRP"
    assert len(body["steps"]) >= 1

    # All-rooms endpoint must also return HTTP 200 with every room marked unreachable
    all_routes = client.get("/api/v1/routes", params={"role": "student"})
    assert all_routes.status_code == 200
    all_body = all_routes.json()
    for rid in ("M101", "M102", "M103", "M104", "M105"):
        assert all_body["routes"][rid]["unreachable"] is True
        assert all_body["routes"][rid]["targetExitLabel"] == "Safe Refuge Area"
    assert set(all_body["summary"]["unreachable_rooms"]) == {
        "M101",
        "M102",
        "M103",
        "M104",
        "M105",
    }

    # Meanwhile staff role CAN still use staff-only EXIT_S!
    staff_route = client.get("/api/v1/route/M103", params={"role": "staff"})
    assert staff_route.status_code == 200
    assert staff_route.json()["unreachable"] is False
    assert staff_route.json()["targetExitId"] == "EXIT_S"


# ---------------------------------------------------------------------------
# Test 4: ML-only 2026 vs 2027 growth, alpha=0.70 vs 1.00, and hybrid merge
# ---------------------------------------------------------------------------


def test_4_knn_trend_2026_vs_2027_alpha_and_hybrid() -> None:
    client, _ = _make_test_client()

    # Ensure standalone backup bundle also exists and is valid
    assert LOCAL_BUNDLE_BACKUP_PATH.exists()
    assert LOCAL_BUNDLE_BACKUP_PATH.stat().st_size > 100_000

    occ_2026_a70 = client.get(
        "/api/v1/occupancy",
        params={
            "term": "Güz",
            "day": 1,
            "slot": "10:20",
            "year": 2026,
            "alpha": 0.70,
            "mode": "ml_only",
        },
    ).json()

    occ_2027_a70 = client.get(
        "/api/v1/occupancy",
        params={
            "term": "Güz",
            "day": 1,
            "slot": "10:20",
            "year": 2027,
            "alpha": 0.70,
            "mode": "ml_only",
        },
    ).json()

    occ_2026_a100 = client.get(
        "/api/v1/occupancy",
        params={
            "term": "Güz",
            "day": 1,
            "slot": "10:20",
            "year": 2026,
            "alpha": 1.00,
            "mode": "ml_only",
        },
    ).json()

    # 2027 must exceed 2026 due to +4.7%/year trend growth
    assert occ_2027_a70["total_occupancy"] > occ_2026_a70["total_occupancy"]
    for rid in ("M101", "M102", "M103", "M104", "M105"):
        assert occ_2027_a70["rooms"][rid]["count"] > occ_2026_a70["rooms"][rid]["count"]
        assert occ_2026_a70["rooms"][rid]["source"] == "knn_ml_fallback"

    # alpha=1.00 must strictly exceed alpha=0.70
    assert occ_2026_a100["total_occupancy"] > occ_2026_a70["total_occupancy"]
    for rid in ("M101", "M102", "M103", "M104", "M105"):
        assert occ_2026_a100["rooms"][rid]["count"] > occ_2026_a70["rooms"][rid]["count"]

    # Hybrid mode: each room uses the larger of its live count and its estimate.
    # 4 students in M103 are fewer than its estimate, so the estimate stays.
    # M101 has one live student more than its estimate, so the live count is used.
    m103_estimate = occ_2026_a70["rooms"]["M103"]["count"]
    m101_live = occ_2026_a70["rooms"]["M101"]["count"] + 1
    assert m103_estimate > 4
    for i in range(m101_live):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"m101_{i}", "room_id": "M101", "source": "on-device-ble"},
        )
    for i in range(4):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"ble_{i}", "room_id": "M103", "source": "on-device-ble"},
        )
    hybrid = client.get(
        "/api/v1/occupancy",
        params={
            "term": "Güz",
            "day": 1,
            "slot": "10:20",
            "year": 2026,
            "alpha": 0.70,
            "mode": "hybrid",
        },
    ).json()
    assert hybrid["rooms"]["M103"]["count"] == m103_estimate
    assert hybrid["rooms"]["M103"]["live_count"] == 4
    assert hybrid["rooms"]["M103"]["source"] == "knn_ml_fallback"
    assert hybrid["rooms"]["M101"]["count"] == m101_live
    assert hybrid["rooms"]["M101"]["source"] == "live_ble"
    assert hybrid["rooms"]["M102"]["source"] == "knn_ml_fallback"
    assert hybrid["rooms"]["M102"]["count"] == occ_2026_a70["rooms"]["M102"]["count"]


# ---------------------------------------------------------------------------
# Test 5: Earthquake freeze protects occupancy against user departures
# ---------------------------------------------------------------------------


def test_5_earthquake_freeze_and_unfreeze() -> None:
    client, clock = _make_test_client()

    # Register 20 students in M103 and 15 students in M101
    for i in range(20):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"m103_u_{i}", "room_id": "M103", "source": "on-device-ble"},
        )
    for i in range(15):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"m101_u_{i}", "room_id": "M101", "source": "on-device-ble"},
        )

    # Shaking starts -> freeze live occupancy
    freeze_res = client.post(
        "/api/v1/freeze",
        json={"mode": "live_only"},
    )
    assert freeze_res.status_code == 200
    freeze_data = freeze_res.json()
    assert freeze_data["frozen"] is True
    assert freeze_data["snapshot"]["rooms"]["M103"]["count"] == 20
    assert freeze_data["snapshot"]["rooms"]["M101"]["count"] == 15
    assert freeze_data["snapshot"]["total_occupancy"] == 35

    # Health must report frozen=True
    assert client.get("/api/v1/health").json()["frozen"] is True

    # Simulate students leaving rooms (moving out / losing signal past TTL=180s)
    for i in range(10):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"m103_u_{i}", "room_id": "EXIT_W", "source": "on-device-ble"},
        )
    clock.advance(200)  # All 35 live presence entries expire!

    # Live store now has 0 active users, YET frozen occupancy MUST remain intact (20 & 15)!
    assert client.get("/api/v1/health").json()["active_users"] == 0

    frozen_occ = client.get("/api/v1/occupancy", params={"mode": "live_only"}).json()
    assert frozen_occ["frozen"] is True
    assert frozen_occ["total_occupancy"] == 35
    assert frozen_occ["rooms"]["M103"]["count"] == 20
    assert frozen_occ["rooms"]["M101"]["count"] == 15

    # CCRP routes must still route all 35 frozen evacuees
    routes_while_frozen = client.get("/api/v1/routes", params={"mode": "live_only"}).json()
    assert routes_while_frozen["frozen"] is True
    assert routes_while_frozen["summary"]["total_evacuees"] == 35

    # Unfreeze -> dynamic calculation resumes (now 0 live users)
    unfreeze_res = client.post("/api/v1/unfreeze", headers=ADMIN_HEADERS).json()
    assert unfreeze_res["frozen"] is False
    assert unfreeze_res["was_frozen"] is True

    occ_after_unfreeze = client.get("/api/v1/occupancy", params={"mode": "live_only"}).json()
    assert occ_after_unfreeze["frozen"] is False
    assert occ_after_unfreeze["total_occupancy"] == 0

    # Reset endpoint sanity check
    reset_res = client.post("/api/v1/reset", headers=ADMIN_HEADERS).json()
    assert reset_res["status"] == "reset"
    assert reset_res["active_users"] == 0
    assert reset_res["frozen"] is False


# ---------------------------------------------------------------------------
# Test 6: Full 6-floor M Block graph (data/m_block_graph.json) CCRP + Waze voting
# ---------------------------------------------------------------------------


def test_6_full_6_floor_m_block_ccrp_and_waze_voting() -> None:
    """Verify default 6-floor M Block graph routes all 35 rooms + KOR via CCRP & Waze quorum."""
    assert DEFAULT_GRAPH_PATH.name == "m_block_graph.json"
    assert DEFAULT_GRAPH_PATH.exists()

    # Load app using default BackendConfig (now pointing to data/m_block_graph.json)
    client, _ = _make_test_client(graph_path=None)

    health = client.get("/api/v1/health").json()
    assert health["status"] == "ok"
    assert health["graph"]["rooms_count"] == 35
    assert health["graph"]["exits"] == ["EXIT_MAIN", "EXIT_SOUTH"]

    # 1. Full-building 2026 KNN CCRP across all 6 floors (~836 evacuees)
    all_routes = client.get(
        "/api/v1/routes",
        params={"term": "Güz", "day": 1, "slot": "10:20", "year": 2026, "alpha": 0.70, "mode": "ml_only"},
    )
    assert all_routes.status_code == 200
    all_body = all_routes.json()
    assert all_body["summary"]["unreachable_rooms"] == []
    assert all_body["summary"]["total_evacuees"] >= 800
    assert len(all_body["routes"]) == 35
    for rid, rdata in all_body["routes"].items():
        assert rdata["unreachable"] is False, f"{rid} unexpectedly unreachable"
        assert rdata["targetExitId"] in ("EXIT_MAIN", "EXIT_SOUTH")
        assert rdata["estimatedSeconds"] > 0

    # 2. Verify Floor 4 (M404, M406, KOR) and Floor 5 (M505) multi-floor routes to Ground exits
    for node_id in ("M404", "M406", "KOR", "M505"):
        res = client.get(
            f"/api/v1/route/{node_id}",
            params={"term": "Güz", "day": 1, "slot": "10:20", "year": 2026, "mode": "ml_only"},
        )
        assert res.status_code == 200
        route = res.json()
        assert route["unreachable"] is False
        assert route["mode"] == "CENTRAL_CCRP"
        assert route["targetExitId"] in ("EXIT_MAIN", "EXIT_SOUTH")
        assert route["nodeIds"][0] == node_id
        assert route["nodeIds"][-1] == route["targetExitId"]
        assert route["estimatedSeconds"] > 0
        assert any("Floor 0" in step for step in route["steps"])
        if node_id == "M404":
            assert "S_south_F4" in route["nodeIds"]
            assert route["targetExitId"] == "EXIT_SOUTH"
        elif node_id == "M406":
            assert "S_north_F4" in route["nodeIds"]
            assert route["targetExitId"] == "EXIT_MAIN"

    # 3. Seed 30 active users on Floor 4 so Waze quorum requires 3 votes
    for i in range(30):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"f4_u_{i:02d}", "room_id": "M404", "source": "on-device-ble"},
        )

    # Confirm U-shaped baseline: M404 (south-east F4) uses South Staircase -> EXIT_SOUTH
    base_m404 = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert base_m404["unreachable"] is False
    assert "S_south_F4" in base_m404["nodeIds"]
    assert base_m404["targetExitId"] == "EXIT_SOUTH"

    # 1st vote on South Staircase (F4->F3) -> uncertain
    v1 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "f4_u_01", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    ).json()
    assert v1["effective_state"] == "uncertain"

    # 2nd and 3rd votes -> confirmed blocked!
    client.post(
        "/api/v1/report-hazard",
        json={"user_id": "f4_u_02", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    )
    v3 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "f4_u_03", "edge_from": "S_south_F3", "edge_to": "S_south_F4", "state": "blocked"},
    ).json()
    assert v3["effective_state"] == "blocked"

    # M404 and KOR must now automatically reroute via North Staircase (S_north_F4 -> ... -> S_north_F0 -> EXIT_MAIN)
    rerouted_m404 = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert rerouted_m404["unreachable"] is False
    assert "S_north_F4" in rerouted_m404["nodeIds"]
    assert "S_north_F0" in rerouted_m404["nodeIds"]
    assert "S_south_F3" not in rerouted_m404["nodeIds"]

    rerouted_kor = client.get("/api/v1/route/KOR", params={"mode": "live_only"}).json()
    assert rerouted_kor["unreachable"] is False
    assert "S_north_F4" in rerouted_kor["nodeIds"]

    # Also verify Floor 5 (M505) still reaches Ground via North Staircase when F4 South stair is blocked
    rerouted_m505 = client.get("/api/v1/route/M505", params={"mode": "live_only"}).json()
    assert rerouted_m505["unreachable"] is False
    assert "S_north_F5" in rerouted_m505["nodeIds"]
    assert "S_north_F0" in rerouted_m505["nodeIds"]

    # 4. Block North Staircase (F4->F3) too -> F4/F5 safely fall back to Safe Refuge Area,
    # while lower floors (e.g. M01, M301) remain 100% evacuable!
    for uid in ("f4_u_10", "f4_u_11", "f4_u_12"):
        client.post(
            "/api/v1/report-hazard",
            json={"user_id": uid, "edge_from": "S_north_F4", "edge_to": "S_north_F3", "state": "blocked"},
        )

    trapped_m404 = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert trapped_m404["unreachable"] is True
    assert trapped_m404["targetExitLabel"] == "Safe Refuge Area"

    trapped_m505 = client.get("/api/v1/route/M505", params={"mode": "live_only"}).json()
    assert trapped_m505["unreachable"] is True
    assert trapped_m505["targetExitLabel"] == "Safe Refuge Area"

    safe_m301 = client.get("/api/v1/route/M301", params={"mode": "live_only"}).json()
    assert safe_m301["unreachable"] is False
    assert safe_m301["targetExitId"] in ("EXIT_MAIN", "EXIT_SOUTH")

    safe_m01 = client.get("/api/v1/route/M01", params={"mode": "live_only"}).json()
    assert safe_m01["unreachable"] is False
    assert safe_m01["targetExitId"] == "EXIT_MAIN"


# ---------------------------------------------------------------------------
# Test 7: Exit node /presence and /route must never trigger HTTP 500
# ---------------------------------------------------------------------------


def test_7_exit_node_presence_and_route_never_500() -> None:
    client, _ = _make_test_client(graph_path=None)

    # Presence sent for an exit node (EXIT_MAIN) alongside normal classroom users
    res_exit_presence = client.post(
        "/api/v1/presence",
        json={"user_id": "exit_user", "room_id": "EXIT_MAIN", "source": "manual-override"},
    )
    assert res_exit_presence.status_code == 200

    res_room_presence = client.post(
        "/api/v1/presence",
        json={"user_id": "room_user", "room_id": "M404", "source": "on-device-ble"},
    )
    assert res_room_presence.status_code == 200

    # Querying /route/EXIT_MAIN directly must return safe 200 OK
    exit_route_res = client.get("/api/v1/route/EXIT_MAIN", params={"mode": "live_only"})
    assert exit_route_res.status_code == 200
    exit_body = exit_route_res.json()
    assert exit_body["nodeIds"] == ["EXIT_MAIN"]
    assert exit_body["targetExitId"] == "EXIT_MAIN"
    assert exit_body["targetExitLabel"] == "East Main Exit"
    assert exit_body["estimatedSeconds"] == 0
    assert exit_body["unreachable"] is False
    assert exit_body["steps"] == ["You are already at an exit."]

    # Other rooms in the building must still route cleanly without crashing
    m404_res = client.get("/api/v1/route/M404", params={"mode": "live_only"})
    assert m404_res.status_code == 200
    m404_body = m404_res.json()
    assert m404_body["unreachable"] is False
    assert m404_body["targetExitId"] in ("EXIT_MAIN", "EXIT_SOUTH")
    assert m404_body["summary"]["total_evacuees"] == 1

    # /routes must also succeed with HTTP 200 and not fail on EXIT_MAIN in presence store
    all_res = client.get("/api/v1/routes", params={"mode": "live_only"})
    assert all_res.status_code == 200
    assert all_res.json()["summary"]["total_evacuees"] == 1


# ---------------------------------------------------------------------------
# Test 8: /report-hazard rejects nonexistent graph edges with HTTP 400
# ---------------------------------------------------------------------------


def test_8_report_hazard_rejects_nonexistent_edge() -> None:
    client, _ = _make_test_client(graph_path=None)

    res = client.post(
        "/api/v1/report-hazard",
        json={
            "user_id": "tester_1",
            "edge_from": "FAKE_A",
            "edge_to": "FAKE_B",
            "state": "blocked",
        },
    )
    assert res.status_code == 400
    assert "does not exist" in res.json()["detail"].lower()

    # Ensure no phantom hazard was stored
    hazards = client.get("/api/v1/hazards").json()
    assert hazards["active_hazards_count"] == 0
    assert hazards["hazards"] == []


# ---------------------------------------------------------------------------
# Test 9: Event-driven CCRP cache hits, heartbeat stability, quorum & freeze
# ---------------------------------------------------------------------------


def test_9_event_driven_ccrp_cache_behavior() -> None:
    client, clock = _make_test_client(graph_path=None)

    # Seed 30 users in M404 so quorum threshold is 3 blocked votes
    for i in range(30):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"cache_u_{i:02d}", "room_id": "M404", "source": "on-device-ble"},
        )

    # 1. First request computes CCRP (cache miss)
    first = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert first["cache_hit"] is False
    assert first["unreachable"] is False

    # 2. Repeated request & corridor lookup on same state -> cache hit (< 5 ms)
    second = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert second["cache_hit"] is True
    assert second["nodeIds"] == first["nodeIds"]

    kor_cached = client.get("/api/v1/route/KOR", params={"mode": "live_only"}).json()
    assert kor_cached["cache_hit"] is True
    assert kor_cached["unreachable"] is False

    # 3. Periodic unchanged heartbeat from same room must keep cache 100% hit
    for _ in range(3):
        hb = client.post(
            "/api/v1/presence",
            json={"user_id": "cache_u_00", "room_id": "M404", "source": "on-device-ble"},
        )
        assert hb.status_code == 200
    after_hb = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_hb["cache_hit"] is True

    # 4. Hazard quorum: 1st vote changes normal -> uncertain (invalidates cache)
    v1 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "cache_u_01", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    ).json()
    assert v1["effective_state"] == "uncertain"
    after_v1 = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_v1["cache_hit"] is False

    # 2nd vote keeps effective_state == "uncertain" -> must NOT invalidate cache!
    v2 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "cache_u_02", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    ).json()
    assert v2["effective_state"] == "uncertain"
    after_v2 = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_v2["cache_hit"] is True

    # 3rd vote flips uncertain -> blocked (invalidates cache & reroutes away from S_south to S_north)
    v3 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "cache_u_03", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    ).json()
    assert v3["effective_state"] == "blocked"
    after_v3 = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_v3["cache_hit"] is False
    assert "S_north_F4" in after_v3["nodeIds"]
    assert "S_south_F3" not in after_v3["nodeIds"]

    # 5. Freeze bumps state_version and immediately pre-computes CCRP into cache
    version_before_freeze = client.app.state.get_state_version()
    freeze_res = client.post("/api/v1/freeze", json={"mode": "live_only"})
    assert freeze_res.status_code == 200
    assert freeze_res.json()["frozen"] is True
    assert client.app.state.get_state_version() > version_before_freeze

    # First route request right after /freeze must be an instant cache hit!
    after_freeze = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_freeze["frozen"] is True
    assert after_freeze["cache_hit"] is True

    # Presence changes while frozen must NOT invalidate the frozen cache
    client.post(
        "/api/v1/presence",
        json={"user_id": "cache_u_00", "room_id": "M405", "source": "on-device-ble"},
    )
    still_frozen_cached = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert still_frozen_cached["cache_hit"] is True

    # 6. Unfreeze invalidates cache and forces recomputation
    client.post("/api/v1/unfreeze", headers=ADMIN_HEADERS)
    after_unfreeze = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_unfreeze["frozen"] is False
    assert after_unfreeze["cache_hit"] is False

    # 7. Standby TTL (60s) expires cache even without events
    clock.advance(61.0)
    after_ttl = client.get("/api/v1/route/M404", params={"mode": "live_only"}).json()
    assert after_ttl["cache_hit"] is False


# ---------------------------------------------------------------------------
# Test 10: Frozen mode preserves ratio-based blocks after TTL & hits cache across params
# ---------------------------------------------------------------------------


def test_10_frozen_preserves_ratio_block_and_hits_cache_across_params() -> None:
    client, clock = _make_test_client(graph_path=None)

    # Seed 8 active users in M404 so 2 blocked votes = 25% (>= 20% BLOCK_RATIO, min 2 votes)
    for i in range(8):
        res = client.post(
            "/api/v1/presence",
            json={"user_id": f"frz_u_{i}", "room_id": "M404", "source": "on-device-ble"},
        )
        assert res.status_code == 200

    # 2 distinct users vote blocked on South Staircase (F4->F3) -> blocked via ratio threshold
    v1 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "frz_u_0", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    ).json()
    assert v1["effective_state"] == "uncertain"

    v2 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "frz_u_1", "edge_from": "S_south_F4", "edge_to": "S_south_F3", "state": "blocked"},
    ).json()
    assert v2["effective_state"] == "blocked"

    # Freeze with year=2026, mode=live_only (precomputes CCRP into frozen cache)
    freeze_res = client.post(
        "/api/v1/freeze",
        json={"term": "Güz", "day": 1, "slot": "10:20", "year": 2026, "mode": "live_only"},
    )
    assert freeze_res.status_code == 200
    assert freeze_res.json()["frozen"] is True

    # Different year/mode parameters while frozen MUST hit the pre-computed FROZEN cache
    hit_ml = client.get(
        "/api/v1/route/M404",
        params={"term": "Bahar", "day": 3, "slot": "14:00", "year": 2029, "mode": "ml_only"},
    ).json()
    assert hit_ml["frozen"] is True
    assert hit_ml["cache_hit"] is True
    assert "S_north_F4" in hit_ml["nodeIds"]
    assert "S_south_F3" not in hit_ml["nodeIds"]

    hit_hybrid = client.get(
        "/api/v1/route/M404",
        params={"year": 2027, "mode": "hybrid"},
    ).json()
    assert hit_hybrid["frozen"] is True
    assert hit_hybrid["cache_hit"] is True

    # Advance > 180s so ALL live presence TTLs expire (live_active_users -> 0) and 60s cache TTL expires
    clock.advance(200.0)
    health = client.get("/api/v1/health").json()
    assert health["active_users"] == 0
    assert health["frozen"] is True
    assert health["active_hazards_count"] == 1
    assert health["active_hazards"][0]["effective_state"] == "blocked"

    hazards = client.get("/api/v1/hazards").json()
    assert hazards["active_hazards_count"] == 1
    assert hazards["hazards"][0]["effective_state"] == "blocked"

    # Recompute route after cache expiry with 0 live users -> ratio-blocked stair MUST stay blocked!
    recomputed = client.get(
        "/api/v1/route/M404",
        params={"year": 2028, "mode": "ml_only"},
    ).json()
    assert recomputed["frozen"] is True
    assert recomputed["unreachable"] is False
    assert "S_north_F4" in recomputed["nodeIds"]
    assert "S_south_F3" not in recomputed["nodeIds"]
    assert any(state == "blocked" for state in recomputed["active_hazards"].values())

    # Subsequent request with another year/mode hits cache again
    cached_again = client.get(
        "/api/v1/route/M404",
        params={"year": 2030, "mode": "hybrid"},
    ).json()
    assert cached_again["cache_hit"] is True


# ---------------------------------------------------------------------------
# Test 11: report-hazard returns atomic previous_effective_state
# ---------------------------------------------------------------------------


def test_11_report_hazard_returns_atomic_previous_state() -> None:
    client, _ = _make_test_client(graph_path=None)

    # Seed 30 users so quorum requires 3 blocked votes
    for i in range(30):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"atom_u_{i:02d}", "room_id": "M404", "source": "on-device-ble"},
        )

    r1 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "atom_u_01", "edge_from": "S_north_F4", "edge_to": "S_north_F3", "state": "blocked"},
    ).json()
    assert r1["previous_effective_state"] == "normal"
    assert r1["effective_state"] == "uncertain"

    r2 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "atom_u_02", "edge_from": "S_north_F4", "edge_to": "S_north_F3", "state": "blocked"},
    ).json()
    assert r2["previous_effective_state"] == "uncertain"
    assert r2["effective_state"] == "uncertain"

    r3 = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "atom_u_03", "edge_from": "S_north_F4", "edge_to": "S_north_F3", "state": "blocked"},
    ).json()
    assert r3["previous_effective_state"] == "uncertain"
    assert r3["effective_state"] == "blocked"

    # 4 distinct normal votes reopen the passage (4 > 3)
    for uid in ("atom_u_10", "atom_u_11", "atom_u_12"):
        r_mid = client.post(
            "/api/v1/report-hazard",
            json={"user_id": uid, "edge_from": "S_north_F4", "edge_to": "S_north_F3", "state": "normal"},
        ).json()
        assert r_mid["previous_effective_state"] == "blocked"
        assert r_mid["effective_state"] == "blocked"

    r_reopen = client.post(
        "/api/v1/report-hazard",
        json={"user_id": "atom_u_13", "edge_from": "S_north_F4", "edge_to": "S_north_F3", "state": "normal"},
    ).json()
    assert r_reopen["previous_effective_state"] == "blocked"
    assert r_reopen["effective_state"] == "normal"


# ---------------------------------------------------------------------------
# Test 12: Zero-Mass Virtual Probe for corridors & empty rooms (queue-aware)
# ---------------------------------------------------------------------------


def test_12_corridor_virtual_probe_queue_aware_and_non_distorting() -> None:
    client, _ = _make_test_client(graph_path=None)

    params_2026 = {
        "term": "Güz",
        "day": 1,
        "slot": "10:20",
        "year": 2026,
        "alpha": 0.70,
        "mode": "ml_only",
    }

    # 1. /api/v1/routes must still contain exactly 35 real rooms & unchanged total_evacuees
    occ_2026 = client.get("/api/v1/occupancy", params=params_2026).json()
    all_2026_res = client.get("/api/v1/routes", params=params_2026)
    assert all_2026_res.status_code == 200
    all_2026 = all_2026_res.json()
    assert len(all_2026["routes"]) == 35
    assert all_2026["summary"]["total_evacuees"] == occ_2026["total_occupancy"]
    assert all_2026["summary"]["routed_evacuees"] == float(occ_2026["total_occupancy"])
    assert "c3_3" not in all_2026["routes"]
    assert "KOR" not in all_2026["routes"]

    # Verify non-distortion against raw ccrp.run without virtual probes (max diff < 0.001s)
    from backend.main import ccrp as backend_ccrp

    G = client.app.state.graph
    graph_exits = client.app.state.graph_exits
    H = backend_ccrp.apply_context(G, states={}, role="student")
    raw_occ = {
        rid: int(info["count"])
        for rid, info in occ_2026["rooms"].items()
        if rid in G.nodes and info["count"] > 0
    }
    baseline_groups = backend_ccrp.run(H, raw_occ, graph_exits, method="ccrp")
    baseline_summary = backend_ccrp.summarize(baseline_groups)
    assert abs(all_2026["summary"]["last_s"] - round(float(baseline_summary["last_s"]), 2)) < 0.001
    assert abs(all_2026["summary"]["mean_s"] - round(float(baseline_summary["mean_s"]), 2)) < 0.001
    for ex, val in baseline_summary["per_exit"].items():
        assert abs(all_2026["summary"]["per_exit"][ex] - round(float(val), 2)) < 0.001

    # 2. Canonical corridors c3_3 & KOR return queue-aware CCRP times from cache (hit=True)
    # Free-flow times are ~84s (c3_3) and ~102s (KOR); CCRP must reflect stair queues
    c3_2026 = client.get("/api/v1/route/c3_3", params=params_2026).json()
    kor_2026 = client.get("/api/v1/route/KOR", params=params_2026).json()

    assert c3_2026["cache_hit"] is True
    assert c3_2026["unreachable"] is False
    assert c3_2026["mode"] == "CENTRAL_CCRP"
    assert c3_2026["estimatedSeconds"] >= 125

    assert kor_2026["cache_hit"] is True
    assert kor_2026["unreachable"] is False
    assert kor_2026["mode"] == "CENTRAL_CCRP"
    assert kor_2026["estimatedSeconds"] >= 170

    # 3. In year=2030 (+4.7%/yr growth), congestion increases -> c3_3 & KOR times strictly increase
    params_2030 = {**params_2026, "year": 2030}
    c3_2030 = client.get("/api/v1/route/c3_3", params=params_2030).json()
    kor_2030 = client.get("/api/v1/route/KOR", params=params_2030).json()

    assert c3_2030["unreachable"] is False
    assert kor_2030["unreachable"] is False
    assert kor_2030["cache_hit"] is True
    assert c3_2030["estimatedSeconds"] > c3_2026["estimatedSeconds"]
    assert kor_2030["estimatedSeconds"] > kor_2026["estimatedSeconds"]

    # 4. Blocking both Floor 4 stairs (S_north_F4<->F3 & S_south_F4<->F3) makes KOR Safe Refuge Area
    # while Floor 3 corridor (c3_3) remains reachable
    for edge_from, edge_to in [
        ("S_north_F4", "S_north_F3"),
        ("S_south_F4", "S_south_F3"),
    ]:
        for uid in ("probe_v1", "probe_v2", "probe_v3"):
            res = client.post(
                "/api/v1/report-hazard",
                json={
                    "user_id": uid,
                    "edge_from": edge_from,
                    "edge_to": edge_to,
                    "state": "blocked",
                },
            )
            assert res.status_code == 200
            if uid == "probe_v3":
                assert res.json()["effective_state"] == "blocked"

    kor_trapped = client.get("/api/v1/route/KOR", params=params_2026).json()
    assert kor_trapped["unreachable"] is True
    assert kor_trapped["targetExitLabel"] == "Safe Refuge Area"
    assert kor_trapped["estimatedSeconds"] == 0

    c3_safe = client.get("/api/v1/route/c3_3", params=params_2026).json()
    assert c3_safe["unreachable"] is False
    assert c3_safe["targetExitId"] in ("EXIT_MAIN", "EXIT_SOUTH")
    assert c3_safe["estimatedSeconds"] > 0


# ---------------------------------------------------------------------------
# Test 13-14: A freeze ends by itself after its time limit
# ---------------------------------------------------------------------------


def _report_users(client: TestClient, room_id: str, count: int) -> None:
    for i in range(count):
        client.post(
            "/api/v1/presence",
            json={"user_id": f"{room_id}_u_{i}", "room_id": room_id},
        )


def test_13_freeze_ends_after_ttl_and_clears_frozen_state() -> None:
    client, clock = _make_test_client()
    live = {"mode": "live_only"}
    _report_users(client, "M103", 10)
    client.post("/api/v1/freeze", json=live)

    # 2 of 10 frozen users reach the 20% ratio, so the passage is blocked
    for user_id in ("voter_1", "voter_2"):
        client.post(
            "/api/v1/report-hazard",
            json={
                "user_id": user_id,
                "edge_from": "S_big_F1",
                "edge_to": "S_big_F0",
                "state": "blocked",
            },
        )

    clock.advance(1799)
    frozen = client.get("/api/v1/routes", params=live).json()
    assert frozen["frozen"] is True
    assert frozen["summary"]["total_evacuees"] == 10
    assert set(frozen["active_hazards"].values()) == {"blocked"}

    clock.advance(1)
    thawed = client.get("/api/v1/routes", params=live).json()
    assert thawed["frozen"] is False
    assert thawed["cache_hit"] is False
    assert thawed["summary"]["total_evacuees"] == 0
    # The frozen user count is gone too, so 2 votes only mean "uncertain"
    assert set(thawed["active_hazards"].values()) == {"uncertain"}

    health = client.get("/api/v1/health").json()
    assert health["frozen"] is False
    assert health["frozen_at"] is None

    # A new freeze gets its own full time limit
    _report_users(client, "M101", 4)
    client.post("/api/v1/freeze", json=live)
    clock.advance(1799)
    occupancy = client.get("/api/v1/occupancy", params=live).json()
    assert occupancy["frozen"] is True
    assert occupancy["total_occupancy"] == 4


def test_14_freezing_again_does_not_extend_the_ttl() -> None:
    client, clock = _make_test_client()
    client.post("/api/v1/freeze")
    clock.advance(1000)
    assert client.post("/api/v1/freeze").json()["frozen"] is True
    clock.advance(799)
    assert client.get("/api/v1/health").json()["frozen"] is True
    clock.advance(1)
    assert client.get("/api/v1/health").json()["frozen"] is False


# ---------------------------------------------------------------------------
# Test 15-16: Hazard votes expire
# ---------------------------------------------------------------------------


def _vote_main_exit(client: TestClient, user_id: str, state: str = "blocked") -> dict:
    return client.post(
        "/api/v1/report-hazard",
        json={
            "user_id": user_id,
            "edge_from": "c0_2",
            "edge_to": "EXIT_MAIN",
            "state": state,
        },
    ).json()


def test_15_expired_votes_reopen_the_passage_and_refresh_routes() -> None:
    client, clock = _make_test_client(graph_path=DEFAULT_GRAPH_PATH)
    query = {"mode": "ml_only"}
    open_routes = client.get("/api/v1/routes", params=query).json()["routes"]
    for user_id in ("voter_1", "voter_2", "voter_3"):
        _vote_main_exit(client, user_id)

    clock.advance(7199)
    blocked = client.get("/api/v1/routes", params=query).json()
    assert set(blocked["active_hazards"].values()) == {"blocked"}
    assert blocked["routes"] != open_routes

    # One second later the routes cached above must not be served again
    clock.advance(1)
    reopened = client.get("/api/v1/routes", params=query).json()
    assert reopened["active_hazards"] == {}
    assert reopened["cache_hit"] is False
    assert reopened["routes"] == open_routes
    assert client.get("/api/v1/hazards").json()["hazards"] == []


def test_16_each_vote_expires_on_its_own_and_voting_again_renews_it() -> None:
    client, clock = _make_test_client(graph_path=DEFAULT_GRAPH_PATH)
    for user_id in ("voter_1", "voter_2", "voter_3"):
        _vote_main_exit(client, user_id)

    clock.advance(7000)
    _vote_main_exit(client, "voter_1")
    clock.advance(200)  # voter_2 and voter_3 expire, voter_1 was renewed

    hazard = client.get("/api/v1/hazards").json()["hazards"][0]
    assert hazard["votes"]["blocked"] == 1
    assert hazard["effective_state"] == "uncertain"

    # Expired votes do not count toward a new quorum
    result = _vote_main_exit(client, "voter_4")
    assert result["votes"]["total"] == 2
    assert result["effective_state"] == "uncertain"


# ---------------------------------------------------------------------------
# Test 17-18: Votes made offline arrive later with their original time
# ---------------------------------------------------------------------------


def _report_main_exit(client: TestClient, user_id: str, state: str, reported_at: float):
    return client.post(
        "/api/v1/report-hazard",
        json={
            "user_id": user_id,
            "edge_from": "c0_2",
            "edge_to": "EXIT_MAIN",
            "state": state,
            "reported_at": reported_at,
        },
    )


def test_17_late_vote_keeps_its_original_time() -> None:
    client, clock = _make_test_client(graph_path=DEFAULT_GRAPH_PATH)
    result = _report_main_exit(client, "voter_1", "blocked", clock.now - 7000)
    assert result.status_code == 200
    assert result.json()["votes"]["blocked"] == 1

    clock.advance(200)  # 7200 s after it was cast, not after it arrived
    assert client.get("/api/v1/hazards").json()["hazards"] == []

    # An older vote that arrives late does not replace the user's newer one
    _vote_main_exit(client, "voter_1", "normal")
    late = _report_main_exit(client, "voter_1", "blocked", clock.now - 60).json()
    assert late["user_vote"] == "normal"
    assert late["votes"] == {"normal": 1, "uncertain": 0, "blocked": 0, "total": 1}


def test_18_votes_from_the_future_or_already_expired_are_rejected() -> None:
    client, clock = _make_test_client(graph_path=DEFAULT_GRAPH_PATH)
    assert _report_main_exit(client, "v", "blocked", clock.now + 61).status_code == 400
    assert _report_main_exit(client, "v", "blocked", clock.now - 7200).status_code == 400
    assert client.get("/api/v1/hazards").json()["hazards"] == []

    # A phone clock that is slightly ahead is accepted, but counts as "now"
    assert _report_main_exit(client, "v", "blocked", clock.now + 30).status_code == 200
    clock.advance(7200)
    assert client.get("/api/v1/hazards").json()["hazards"] == []


# ---------------------------------------------------------------------------
# Test 19: /unfreeze and /reset need the admin key
# ---------------------------------------------------------------------------


def test_19_unfreeze_and_reset_need_the_admin_key(monkeypatch) -> None:
    monkeypatch.setenv("EVAC_ADMIN_KEY", "secret-1")
    client, _ = _make_test_client()
    _report_users(client, "M103", 5)
    assert client.post("/api/v1/freeze").status_code == 200  # stays open to phones

    for path in ("/api/v1/unfreeze", "/api/v1/reset"):
        assert client.post(path).status_code == 403
        for wrong in ("secret-2", "", "şifre".encode("utf-8")):
            res = client.post(path, headers={"X-Admin-Key": wrong})
            assert res.status_code == 403
    health = client.get("/api/v1/health").json()
    assert health["frozen"] is True
    assert health["active_users"] == 5

    key = {"X-Admin-Key": "secret-1"}
    assert client.post("/api/v1/unfreeze", headers=key).json()["was_frozen"] is True
    assert client.post("/api/v1/reset", headers=key).json()["status"] == "reset"
    assert client.get("/api/v1/health").json()["active_users"] == 0

    # Without a key on the server both endpoints are closed to everyone
    for unset in (None, ""):
        if unset is None:
            monkeypatch.delenv("EVAC_ADMIN_KEY")
        else:
            monkeypatch.setenv("EVAC_ADMIN_KEY", unset)
        closed, _ = _make_test_client()
        for path in ("/api/v1/unfreeze", "/api/v1/reset"):
            assert closed.post(path).status_code == 403
            assert closed.post(path, headers={"X-Admin-Key": ""}).status_code == 403


# ---------------------------------------------------------------------------
# Test 20: The uncertain penalty steers routes but is not shown as time
# ---------------------------------------------------------------------------


def test_20_uncertain_penalty_is_not_part_of_the_shown_time() -> None:
    client, _ = _make_test_client(graph_path=DEFAULT_GRAPH_PATH)
    graph = client.app.state.graph
    for edge_from, edge_to in (("c0_2", "EXIT_MAIN"), ("c0_s", "EXIT_SOUTH")):
        client.post(
            "/api/v1/report-hazard",
            json={
                "user_id": "voter_1",
                "edge_from": edge_from,
                "edge_to": edge_to,
                "state": "uncertain",
            },
        )

    # Nobody is queuing in an empty building, so the time is just the walking time
    routes = client.get("/api/v1/routes", params={"mode": "live_only"}).json()["routes"]
    assert len(routes) == 35
    for room_id, route in routes.items():
        path = route["nodeIds"]
        walking = sum(graph.edges[u, v]["travel_time_s"] for u, v in zip(path, path[1:]))
        assert route["usesUncertainEdge"] is True
        assert route["estimatedSeconds"] == round(walking), room_id

    # The same holds for a route planned by CCRP for a real person
    client.post("/api/v1/presence", json={"user_id": "a", "room_id": "M401"})
    route = client.get("/api/v1/route/M401", params={"mode": "live_only"}).json()
    path = route["nodeIds"]
    walking = sum(graph.edges[u, v]["travel_time_s"] for u, v in zip(path, path[1:]))
    assert abs(route["estimatedSeconds"] - walking) <= 2


# ---------------------------------------------------------------------------
# Test 21: The phone and the backend use the same data
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "backend_copy, mobile_copy",
    [
        (DEFAULT_GRAPH_PATH, "mBlockGraph.json"),
        (LOCAL_BUNDLE_BACKUP_PATH, "offline_occupancy_bundle.json"),
    ],
    ids=["graph", "occupancy"],
)
def test_21_mobile_data_copies_match_the_backend(backend_copy, mobile_copy) -> None:
    mobile_path = REPO_ROOT / "mobile" / "src" / "data" / mobile_copy
    same = json.loads(backend_copy.read_text(encoding="utf-8")) == json.loads(
        mobile_path.read_text(encoding="utf-8")
    )
    assert same, f"{mobile_path} differs from {backend_copy}; copy the new file over the old one"
