"""Generate the CCRP golden file shared by the Python and mobile parity tests.

Run from the repository root, only when routes are meant to change:

    python3 -m backend.generate_golden

Each scenario goes through the real FastAPI endpoints. The file stores its inputs
(occupancy, passage states) and the route of all 35 classrooms and 6 corridors.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Tuple

from fastapi.testclient import TestClient

from backend.config import DEFAULT_GRAPH_PATH, LOCAL_BUNDLE_BACKUP_PATH, BackendConfig
from backend.main import CANONICAL_CORRIDOR_NODES, create_app

GOLDEN_PATH = (
    Path(__file__).resolve().parent.parent
    / "mobile"
    / "__tests__"
    / "fixtures"
    / "ccrp_golden.json"
)

VOTERS = ("golden-voter-1", "golden-voter-2", "golden-voter-3")
ROUTE_FIELDS = (
    "nodeIds",
    "targetExitId",
    "estimatedSeconds",
    "unreachable",
    "usesUncertainEdge",
)
BASE_PARAMS: Dict[str, Any] = {
    "term": "Güz",
    "day": 1,
    "slot": "10:20",
    "year": 2026,
    "alpha": 0.70,
}

Hazard = Tuple[str, str, str]

# (name, parameters that differ from BASE_PARAMS, passage states)
SCENARIOS: List[Tuple[str, Dict[str, Any], List[Hazard]]] = [
    ("all_open", {}, []),
    ("friday_18_35", {"day": 5, "slot": "18:35"}, []),
    ("saturday_09_25", {"day": 6, "slot": "09:25"}, []),
    ("north_stair_f3_f2_blocked", {}, [("S_north_F3", "S_north_F2", "blocked")]),
    ("corridor_c2_2_c2_3_uncertain", {}, [("c2_2", "c2_3", "uncertain")]),
    ("south_stair_f4_f3_uncertain", {}, [("S_south_F4", "S_south_F3", "uncertain")]),
    ("main_exit_blocked", {}, [("c0_2", "EXIT_MAIN", "blocked")]),
    (
        "both_stairs_f4_f3_blocked",
        {},
        [
            ("S_north_F4", "S_north_F3", "blocked"),
            ("S_south_F4", "S_south_F3", "blocked"),
        ],
    ),
    (
        "both_exits_blocked",
        {},
        [("c0_2", "EXIT_MAIN", "blocked"), ("c0_s", "EXIT_SOUTH", "blocked")],
    ),
]


def _get(client: TestClient, url: str, params: Dict[str, Any]) -> dict:
    response = client.get(url, params=params)
    response.raise_for_status()
    return response.json()


def run_scenario(
    name: str,
    overrides: Dict[str, Any],
    hazards: List[Hazard],
    graph_path: Path = DEFAULT_GRAPH_PATH,
) -> dict:
    config = BackendConfig.load(
        graph_path=graph_path, bundle_path=LOCAL_BUNDLE_BACKUP_PATH
    )
    client = TestClient(create_app(config=config, clock=lambda: 1_700_000_000.0))

    for edge_from, edge_to, state in hazards:
        for user_id in VOTERS:
            result = client.post(
                "/api/v1/report-hazard",
                json={
                    "user_id": user_id,
                    "edge_from": edge_from,
                    "edge_to": edge_to,
                    "state": state,
                },
            )
            result.raise_for_status()
        if result.json()["effective_state"] != state:
            raise RuntimeError(f"{name}: {edge_from}-{edge_to} did not become {state}")

    params = {**BASE_PARAMS, **overrides}
    query = {**params, "mode": "ml_only"}
    occupancy = _get(client, "/api/v1/occupancy", query)["rooms"]
    plan = _get(client, "/api/v1/routes", query)
    routes = dict(plan["routes"])
    for corridor_id in CANONICAL_CORRIDOR_NODES:
        routes[corridor_id] = _get(client, f"/api/v1/route/{corridor_id}", query)

    return {
        "name": name,
        "params": params,
        "hazards": [
            {"from": edge_from, "to": edge_to, "state": state}
            for edge_from, edge_to, state in hazards
        ],
        "occupancy": {room_id: occupancy[room_id]["count"] for room_id in sorted(occupancy)},
        "lastSeconds": plan["summary"]["last_s"],
        "routes": {
            node_id: {field: routes[node_id][field] for field in ROUTE_FIELDS}
            for node_id in sorted(routes)
        },
    }


def build_golden() -> dict:
    return {"scenarios": [run_scenario(*scenario) for scenario in SCENARIOS]}


def dump_golden(golden: dict) -> str:
    """Serialize with one route per line, so a changed route is one changed line."""

    def compact(value: Any) -> str:
        return json.dumps(value, ensure_ascii=False)

    blocks = []
    for scenario in golden["scenarios"]:
        lines = [
            f"      {compact(key)}: {compact(value)}"
            for key, value in scenario.items()
            if key != "routes"
        ]
        routes = ",\n".join(
            f"        {compact(node_id)}: {compact(route)}"
            for node_id, route in scenario["routes"].items()
        )
        lines.append(f'      "routes": {{\n{routes}\n      }}')
        blocks.append("    {\n" + ",\n".join(lines) + "\n    }")
    return '{\n  "scenarios": [\n' + ",\n".join(blocks) + "\n  ]\n}\n"


def main() -> None:
    golden = build_golden()
    GOLDEN_PATH.parent.mkdir(parents=True, exist_ok=True)
    GOLDEN_PATH.write_text(dump_golden(golden), encoding="utf-8")
    for scenario in golden["scenarios"]:
        print(
            f"{scenario['name']}: last exit {scenario['lastSeconds']} s, "
            f"{sum(scenario['occupancy'].values())} people, {len(scenario['routes'])} routes"
        )


if __name__ == "__main__":
    main()
