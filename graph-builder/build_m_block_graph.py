"""Build the full 6-floor (Ground + Floors 1..5) M Block navigation graph.

Constructs a fully connected, directed NetworkX DiGraph (`data/m_block_graph.json`)
grounded in the real IEU M Block architectural floor plans (approx. 21m width x
44m length, 4.00m floor-to-floor height -> 10.3m stair walking length, central
North-South corridor at x=10.5m, North staircase + elevator, South staircase) and
the exact 35 classroom IDs and capacities from `offline_occupancy_bundle.json`.

Special features:
  - Floor 4 central corridor node ID is `"KOR"` for direct compatibility with
    the EE team's on-device BLE LDA model (`model_kat4.json`).
  - Every architectural node (`room`, `stair`, `elevator`, `exit`) carries a
    `box: [x1, y1, x2, y2]` rectangle in local meters so the mobile app's
    `FloorMapPlan.tsx` renders all 6 floors dynamically with zero hardcoded
    floor geometry.
  - Passes through `graph-builder/capacities.py` (`add_capacities`, `save_graph`)
    to populate `width`, `flow_capacity`, `travel_time_s`, and `state="normal"`.

Usage:
    python graph-builder/build_m_block_graph.py
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import networkx as nx

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from capacities import add_capacities, save_graph  # noqa: E402

BUNDLE_PATH = REPO_ROOT / "backend" / "data" / "offline_occupancy_bundle.json"
OUTPUT_PATH = REPO_ROOT / "data" / "m_block_graph.json"

# Fallback room capacities (identical to backend/data/offline_occupancy_bundle.json)
DEFAULT_ROOM_CAPACITIES: Dict[str, int] = {
    "M01": 105,
    "M101": 45, "M102": 90, "M103": 90, "M104": 48, "M105": 48,
    "M201": 45, "M202": 90, "M203": 90, "M204": 54, "M205": 36, "M206": 42,
    "M301": 44, "M302": 90, "M303": 90, "M304": 54, "M305": 36, "M306": 42,
    "M401": 44, "M402": 90, "M403": 90, "M404": 54, "M405": 36, "M406": 42,
    "M501": 40, "M502": 40, "M503": 40, "M504": 40, "M505": 40,
    "M506": 40, "M507": 40, "M508": 40, "M509": 40, "M510": 40, "M511": 20,
}

# Shared architectural constants (meters)
BUILDING_WIDTH_M = 21.0
BUILDING_LENGTH_M = 44.0
CORRIDOR_X = 10.5
CORRIDOR_WIDTH_M = 3.0
LOBBY_WIDTH_M = 3.2
STAIR_LENGTH_M = 10.3
STAIR_NORTH_WIDTH_M = 1.8
STAIR_SOUTH_WIDTH_M = 1.6
STAIR_SLOPE_DEG = 26

# Vertical core footprints aligned across all 6 floors (F0..F5)
NORTH_STAIR_BOX = [0.5, 36.5, 7.5, 42.5]
ELEVATOR_BOX = [8.2, 39.5, 12.8, 43.2]
SOUTH_STAIR_BOX = [0.5, 1.0, 7.5, 6.5]


def _load_room_capacities() -> Dict[str, int]:
    if BUNDLE_PATH.exists():
        with BUNDLE_PATH.open("r", encoding="utf-8") as f:
            bundle = json.load(f)
        caps = {k: int(v) for k, v in bundle.get("room_capacities", {}).items()}
        if caps:
            return caps
    return dict(DEFAULT_ROOM_CAPACITIES)


def _box_center(box: List[float]) -> Tuple[float, float]:
    x1, y1, x2, y2 = box
    return round((x1 + x2) / 2.0, 2), round((y1 + y2) / 2.0, 2)


def _dist(G: nx.DiGraph, u: str, v: str, minimum: float = 1.0) -> float:
    nu, nv = G.nodes[u], G.nodes[v]
    d = math.hypot(nu["x"] - nv["x"], nu["y"] - nv["y"])
    return round(max(minimum, d), 2)


def _add_bidir_edge(
    G: nx.DiGraph,
    u: str,
    v: str,
    edge_type: str,
    length: Optional[float] = None,
    width: Optional[float] = None,
    **extra,
) -> None:
    dist_m = round(length, 2) if length is not None else _dist(G, u, v)
    attrs = {"length": dist_m, "type": edge_type, "state": "normal", **extra}
    if width is not None:
        attrs["width"] = width
    G.add_edge(u, v, **attrs)
    G.add_edge(v, u, **dict(attrs))


def _add_core_nodes(G: nx.DiGraph, floor: int) -> Tuple[str, str, str]:
    """Add vertically aligned North Stair, South Stair, and Elevator for `floor`."""
    sn_id = f"S_north_F{floor}"
    ss_id = f"S_south_F{floor}"
    el_id = f"Elev_F{floor}"

    sn_x, sn_y = _box_center(NORTH_STAIR_BOX)
    ss_x, ss_y = _box_center(SOUTH_STAIR_BOX)
    el_x, el_y = _box_center(ELEVATOR_BOX)

    G.add_node(
        sn_id,
        x=sn_x,
        y=sn_y,
        type="stair",
        floor=floor,
        box=list(NORTH_STAIR_BOX),
        label=f"North Staircase (F{floor})",
    )
    G.add_node(
        ss_id,
        x=ss_x,
        y=ss_y,
        type="stair",
        floor=floor,
        box=list(SOUTH_STAIR_BOX),
        label=f"South Staircase (F{floor})",
    )
    G.add_node(
        el_id,
        x=el_x,
        y=el_y,
        type="elevator",
        floor=floor,
        emergency_use=False,
        box=list(ELEVATOR_BOX),
        label=f"Elevator (F{floor})",
    )
    return sn_id, ss_id, el_id


def _add_room_with_doors(
    G: nx.DiGraph,
    room_id: str,
    floor: int,
    capacity: int,
    box: List[float],
    doors: List[Tuple[str, float, float, float, str]],
    label: Optional[str] = None,
) -> None:
    """Add a classroom node and its 1 or 2 door nodes connected to corridor nodes.

    Each tuple in `doors` is: (door_id, door_x, door_y, door_width_m, corridor_node_id).
    """
    rx, ry = _box_center(box)
    G.add_node(
        room_id,
        x=rx,
        y=ry,
        type="room",
        floor=floor,
        capacity=capacity,
        box=list(box),
        label=label or f"Room {room_id}",
    )
    for door_id, dx, dy, d_width, corr_id in doors:
        G.add_node(
            door_id,
            x=round(dx, 2),
            y=round(dy, 2),
            type="door",
            floor=floor,
            width=d_width,
        )
        _add_bidir_edge(G, room_id, door_id, edge_type="door")
        _add_bidir_edge(G, door_id, corr_id, edge_type="door")


def _connect_corridor_chain(
    G: nx.DiGraph,
    nodes: List[str],
    width: float = CORRIDOR_WIDTH_M,
) -> None:
    for u, v in zip(nodes, nodes[1:]):
        _add_bidir_edge(G, u, v, edge_type="corridor", width=width)


def _build_floor_0(G: nx.DiGraph, caps: Dict[str, int]) -> None:
    sn_id, ss_id, el_id = _add_core_nodes(G, 0)

    # Ground-floor lobby/corridor spine
    corridors = [
        ("c0_n", CORRIDOR_X, 37.5, "North Lobby (F0)"),
        ("c0_1", CORRIDOR_X, 32.5, "Upper Lobby (F0)"),
        ("c0_2", CORRIDOR_X, 22.0, "Main Atrium Lobby (F0)"),
        ("c0_s", CORRIDOR_X, 5.5, "South Lobby (F0)"),
    ]
    for cid, cx, cy, lbl in corridors:
        G.add_node(cid, x=cx, y=cy, type="corridor", floor=0, label=lbl)

    _connect_corridor_chain(G, [c[0] for c in corridors], width=LOBBY_WIDTH_M)

    # Core connections
    _add_bidir_edge(G, "c0_n", sn_id, edge_type="corridor", width=2.4)
    _add_bidir_edge(G, "c0_s", ss_id, edge_type="corridor", width=2.2)
    _add_bidir_edge(G, "c0_n", el_id, edge_type="elevator", emergency_use=False)

    # M01 Amphitheater (left-north, cap=105, double doors width=1.15m)
    _add_room_with_doors(
        G,
        room_id="M01",
        floor=0,
        capacity=caps["M01"],
        box=[0.5, 21.0, 8.5, 35.5],
        doors=[
            ("d_M01_a", 8.5, 32.5, 1.15, "c0_1"),
            ("d_M01_b", 8.5, 23.5, 1.15, "c0_2"),
        ],
        label="Amfi M01",
    )

    # Real Ground Floor Building Exits (2 exterior exits: East Main + South Emergency)
    exit_main_box = [16.8, 18.0, 20.6, 26.0]
    em_x, em_y = _box_center(exit_main_box)
    G.add_node(
        "EXIT_MAIN",
        x=em_x,
        y=em_y,
        type="exit",
        floor=0,
        width=2.4,
        box=exit_main_box,
        label="East Main Exit",
    )
    _add_bidir_edge(G, "c0_2", "EXIT_MAIN", edge_type="door", width=2.4)

    exit_south_box = [8.5, 0.4, 14.5, 3.2]
    es_x, es_y = _box_center(exit_south_box)
    G.add_node(
        "EXIT_SOUTH",
        x=es_x,
        y=es_y,
        type="exit",
        floor=0,
        width=1.5,
        box=exit_south_box,
        label="South Emergency Exit",
    )
    _add_bidir_edge(G, "c0_s", "EXIT_SOUTH", edge_type="door", width=1.5)


def _build_floor_1(G: nx.DiGraph, caps: Dict[str, int]) -> None:
    sn_id, ss_id, el_id = _add_core_nodes(G, 1)

    corridors = [
        ("c1_n", CORRIDOR_X, 37.5),
        ("c1_1", CORRIDOR_X, 32.25),
        ("c1_2", CORRIDOR_X, 25.5),
        ("c1_3", CORRIDOR_X, 19.0),
        ("c1_4", CORRIDOR_X, 15.0),
        ("c1_5", CORRIDOR_X, 9.75),
        ("c1_s", CORRIDOR_X, 5.0),
    ]
    for cid, cx, cy in corridors:
        G.add_node(cid, x=cx, y=cy, type="corridor", floor=1)

    _connect_corridor_chain(G, [c[0] for c in corridors], width=CORRIDOR_WIDTH_M)
    _add_bidir_edge(G, "c1_n", sn_id, edge_type="corridor", width=2.4)
    _add_bidir_edge(G, "c1_s", ss_id, edge_type="corridor", width=2.2)
    _add_bidir_edge(G, "c1_n", el_id, edge_type="elevator", emergency_use=False)

    # West side (North -> South): M101 (1 door), M102 (2 doors), M103 (2 doors)
    _add_room_with_doors(
        G, "M101", 1, caps["M101"], [0.5, 29.0, 8.5, 35.5],
        [("d_M101", 8.5, 32.25, 1.15, "c1_1")],
    )
    _add_room_with_doors(
        G, "M102", 1, caps["M102"], [0.5, 18.0, 8.5, 28.5],
        [
            ("d_M102_a", 8.5, 26.0, 1.15, "c1_2"),
            ("d_M102_b", 8.5, 20.0, 1.15, "c1_3"),
        ],
    )
    _add_room_with_doors(
        G, "M103", 1, caps["M103"], [0.5, 7.0, 8.5, 17.5],
        [
            ("d_M103_a", 8.5, 15.0, 1.15, "c1_4"),
            ("d_M103_b", 8.5, 9.5, 1.15, "c1_5"),
        ],
    )

    # East side (North -> South, U-shaped): M105 (2 doors), M104 (2 doors)
    _add_room_with_doors(
        G, "M105", 1, caps["M105"], [12.5, 22.0, 20.5, 35.5],
        [
            ("d_M105_a", 12.5, 32.25, 1.15, "c1_1"),
            ("d_M105_b", 12.5, 25.0, 1.15, "c1_2"),
        ],
    )
    _add_room_with_doors(
        G, "M104", 1, caps["M104"], [12.5, 7.0, 20.5, 20.5],
        [
            ("d_M104_a", 12.5, 18.0, 1.15, "c1_3"),
            ("d_M104_b", 12.5, 10.0, 1.15, "c1_5"),
        ],
    )


def _build_standard_floor(G: nx.DiGraph, floor: int, caps: Dict[str, int]) -> None:
    """Build Floors 2, 3, or 4 (6 classrooms each; Floor 4 center corridor = 'KOR')."""
    sn_id, ss_id, el_id = _add_core_nodes(G, floor)

    center_id = "KOR" if floor == 4 else f"c{floor}_3"
    corridors = [
        (f"c{floor}_n", CORRIDOR_X, 37.5, None),
        (f"c{floor}_1", CORRIDOR_X, 32.25, None),
        (f"c{floor}_2", CORRIDOR_X, 26.25, None),
        (
            center_id,
            CORRIDOR_X,
            20.5,
            "Floor 4 Corridor (KOR)" if floor == 4 else None,
        ),
        (f"c{floor}_4", CORRIDOR_X, 15.0, None),
        (f"c{floor}_5", CORRIDOR_X, 9.5, None),
        (f"c{floor}_s", CORRIDOR_X, 5.0, None),
    ]
    for cid, cx, cy, lbl in corridors:
        attrs = {"x": cx, "y": cy, "type": "corridor", "floor": floor}
        if lbl:
            attrs["label"] = lbl
        G.add_node(cid, **attrs)

    _connect_corridor_chain(G, [c[0] for c in corridors], width=CORRIDOR_WIDTH_M)
    _add_bidir_edge(G, f"c{floor}_n", sn_id, edge_type="corridor", width=2.4)
    _add_bidir_edge(G, f"c{floor}_s", ss_id, edge_type="corridor", width=2.2)
    _add_bidir_edge(
        G, f"c{floor}_n", el_id, edge_type="elevator", emergency_use=False
    )

    # West side (North -> South): M{f}01 (1 door), M{f}02 (2 doors), M{f}03 (2 doors)
    r1, r2, r3 = f"M{floor}01", f"M{floor}02", f"M{floor}03"
    _add_room_with_doors(
        G, r1, floor, caps[r1], [0.5, 29.0, 8.5, 35.5],
        [(f"d_{r1}", 8.5, 32.25, 1.15, f"c{floor}_1")],
    )
    _add_room_with_doors(
        G, r2, floor, caps[r2], [0.5, 18.0, 8.5, 28.5],
        [
            (f"d_{r2}_a", 8.5, 26.0, 1.15, f"c{floor}_2"),
            (f"d_{r2}_b", 8.5, 20.5, 1.15, center_id),
        ],
    )
    _add_room_with_doors(
        G, r3, floor, caps[r3], [0.5, 7.0, 8.5, 17.5],
        [
            (f"d_{r3}_a", 8.5, 15.0, 1.15, f"c{floor}_4"),
            (f"d_{r3}_b", 8.5, 9.5, 1.15, f"c{floor}_5"),
        ],
    )

    # East side (North -> South, U-shaped): M{f}06 (2 doors), M{f}05 (1 door), M{f}04 (2 doors)
    r4, r5, r6 = f"M{floor}04", f"M{floor}05", f"M{floor}06"
    _add_room_with_doors(
        G, r6, floor, caps[r6], [12.5, 25.0, 20.5, 35.5],
        [
            (f"d_{r6}_a", 12.5, 32.25, 1.15, f"c{floor}_1"),
            (f"d_{r6}_b", 12.5, 26.5, 1.15, f"c{floor}_2"),
        ],
    )
    _add_room_with_doors(
        G, r5, floor, caps[r5], [12.5, 18.5, 20.5, 24.5],
        [(f"d_{r5}", 12.5, 20.5, 1.15, center_id)],
    )
    _add_room_with_doors(
        G, r4, floor, caps[r4], [12.5, 7.0, 20.5, 18.0],
        [
            (f"d_{r4}_a", 12.5, 15.0, 1.15, f"c{floor}_4"),
            (f"d_{r4}_b", 12.5, 9.5, 1.15, f"c{floor}_5"),
        ],
    )


def _build_floor_5(G: nx.DiGraph, caps: Dict[str, int]) -> None:
    sn_id, ss_id, el_id = _add_core_nodes(G, 5)

    corridors = [
        ("c5_n", CORRIDOR_X, 38.0),
        ("c5_1", CORRIDOR_X, 32.75),
        ("c5_2", CORRIDOR_X, 27.0),
        ("c5_3", CORRIDOR_X, 21.25),
        ("c5_4", CORRIDOR_X, 15.5),
        ("c5_5", CORRIDOR_X, 9.75),
        ("c5_s", CORRIDOR_X, 5.0),
    ]
    for cid, cx, cy in corridors:
        G.add_node(cid, x=cx, y=cy, type="corridor", floor=5)

    _connect_corridor_chain(G, [c[0] for c in corridors], width=CORRIDOR_WIDTH_M)
    _add_bidir_edge(G, "c5_n", sn_id, edge_type="corridor", width=2.4)
    _add_bidir_edge(G, "c5_s", ss_id, edge_type="corridor", width=2.2)
    _add_bidir_edge(G, "c5_n", el_id, edge_type="elevator", emergency_use=False)

    # 5 West rooms (M501..M505) and 5 East rooms (M510..M506), North -> South (U-shaped)
    y_bands = [
        (30.0, 35.5, 32.75, "c5_1"),
        (24.25, 29.75, 27.0, "c5_2"),
        (18.5, 24.0, 21.25, "c5_3"),
        (12.75, 18.25, 15.5, "c5_4"),
        (7.0, 12.5, 9.75, "c5_5"),
    ]
    for idx, (y1, y2, yc, corr_id) in enumerate(y_bands, start=1):
        west_id = f"M50{idx}"
        east_id = f"M5{11 - idx:02d}"
        _add_room_with_doors(
            G, west_id, 5, caps[west_id], [0.5, y1, 8.5, y2],
            [(f"d_{west_id}", 8.5, yc, 1.00, corr_id)],
        )
        _add_room_with_doors(
            G, east_id, 5, caps[east_id], [12.5, y1, 20.5, y2],
            [(f"d_{east_id}", 12.5, yc, 1.00, corr_id)],
        )

    # North-East classroom adjacent to North Stair Hall: M511 (cap=20, 1 door 1.00m)
    _add_room_with_doors(
        G, "M511", 5, caps["M511"], [13.8, 36.5, 20.5, 42.5],
        [("d_M511", 13.8, 38.0, 1.00, "c5_n")],
    )


def _connect_vertical_stairs(G: nx.DiGraph) -> None:
    """Connect North and South staircases bidirectionally across Floors 0..5."""
    for f in range(5):
        _add_bidir_edge(
            G,
            f"S_north_F{f + 1}",
            f"S_north_F{f}",
            edge_type="stair",
            length=STAIR_LENGTH_M,
            width=STAIR_NORTH_WIDTH_M,
            slope_deg=STAIR_SLOPE_DEG,
        )
        _add_bidir_edge(
            G,
            f"S_south_F{f + 1}",
            f"S_south_F{f}",
            edge_type="stair",
            length=STAIR_LENGTH_M,
            width=STAIR_SOUTH_WIDTH_M,
            slope_deg=STAIR_SLOPE_DEG,
        )


def build_m_block_graph() -> nx.DiGraph:
    caps = _load_room_capacities()
    G = nx.DiGraph(
        building="IEU M Block (6 Floors: F0-F5)",
        version=3,
        floors=[0, 1, 2, 3, 4, 5],
        dimensions_m={"width_x": BUILDING_WIDTH_M, "length_y": BUILDING_LENGTH_M, "floor_height_z": 4.0},
        source_references=[
            "IEU_M BLOK_KAT PLANLARI.dwg / M_blok_zemin..5_kat.pdf",
            "ceng/m_blok_level0..5_graph.json (KAPITAG door width 1.15m F0-F4, 1.00m F5)",
            "backend/data/offline_occupancy_bundle.json (35 rooms, total cap 1915)",
        ],
    )

    _build_floor_0(G, caps)
    _build_floor_1(G, caps)
    for fl in (2, 3, 4):
        _build_standard_floor(G, fl, caps)
    _build_floor_5(G, caps)
    _connect_vertical_stairs(G)

    add_capacities(G)
    return G


def validate_m_block_graph(graph_path: Path = OUTPUT_PATH) -> None:
    """Verify structural integrity, 100% reachability, and 6-floor CCRP execution."""
    import time

    routing_dir = REPO_ROOT / "routing"
    for p in (str(REPO_ROOT), str(routing_dir)):
        if p not in sys.path:
            sys.path.insert(0, p)

    import ccrp  # type: ignore
    from backend.occupancy_engine import OccupancyEngine  # type: ignore

    with graph_path.open("r", encoding="utf-8") as f:
        raw = json.load(f)

    assert raw.get("directed") is True, "Graph must be directed"
    assert raw.get("multigraph") is False, "Graph must not be a multigraph"

    G = nx.node_link_graph(raw, edges="edges")
    expected_caps = _load_room_capacities()
    rooms = {n: int(d["capacity"]) for n, d in G.nodes(data=True) if d.get("type") == "room"}
    assert rooms == expected_caps, f"Room/capacity mismatch: {set(rooms) ^ set(expected_caps)}"
    assert "KOR" in G.nodes and G.nodes["KOR"].get("floor") == 4, "Floor 4 KOR node missing"

    for n, d in G.nodes(data=True):
        if d.get("type") in ("room", "stair", "elevator", "exit"):
            box = d.get("box")
            assert isinstance(box, list) and len(box) == 4, f"Missing valid box on {n}"

    exits = sorted(n for n, d in G.nodes(data=True) if d.get("type") == "exit")
    assert exits == ["EXIT_MAIN", "EXIT_SOUTH"], f"Unexpected exits: {exits}"

    H = ccrp.apply_context(G, states={}, role="student")
    paths = ccrp.shortest_paths_to_exits(H, exits)
    targets = sorted(expected_caps.keys()) + ["KOR"]
    unreachable = [t for t in targets if t not in paths]
    assert not unreachable, f"Disconnected targets: {unreachable}"

    # Verify CCRP across all 6 floors with 2026 KNN occupancy (~835-836 people)
    oe = OccupancyEngine(BUNDLE_PATH)
    occ_res = oe.get_occupancy(
        live_counts={},
        graph_rooms=rooms,
        term="Güz",
        day=1,
        slot="10:20",
        year=2026,
        alpha=0.70,
        mode="ml_only",
    )
    occ = {r: int(v["count"]) for r, v in occ_res["rooms"].items() if v["count"] > 0}

    t0 = time.perf_counter()
    ccrp_groups = ccrp.run(H, occ, exits, method="ccrp")
    ccrp_ms = (time.perf_counter() - t0) * 1000.0
    ccrp_sum = ccrp.summarize(ccrp_groups)

    dijk_groups = ccrp.run(H, occ, exits, method="dijkstra")
    dijk_sum = ccrp.summarize(dijk_groups)

    print(
        f"Validation PASS: 35 rooms + KOR reachable (0 disconnected) | "
        f"2026 KNN evacuees={sum(occ.values())}"
    )
    print(
        f"  CCRP ({ccrp_ms:.1f} ms): last={ccrp_sum['last_s']}s "
        f"mean={ccrp_sum['mean_s']:.2f}s per_exit={ {k: round(v, 1) for k, v in ccrp_sum['per_exit'].items()} }"
    )
    print(
        f"  Dijkstra baseline : last={dijk_sum['last_s']}s "
        f"mean={dijk_sum['mean_s']:.2f}s per_exit={ {k: round(v, 1) for k, v in dijk_sum['per_exit'].items()} }"
    )
    for sample in ("M01", "M103", "M204", "M305", "M404", "M406", "KOR", "M505", "M511"):
        print(f"  {sample} -> {paths[sample][-1]} ({len(paths[sample]) - 1} hops): {' -> '.join(paths[sample])}")


def main() -> None:
    G = build_m_block_graph()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    save_graph(G, OUTPUT_PATH)

    rooms = [n for n, d in G.nodes(data=True) if d.get("type") == "room"]
    exits = [n for n, d in G.nodes(data=True) if d.get("type") == "exit"]
    total_cap = sum(int(G.nodes[r].get("capacity", 0)) for r in rooms)

    print(
        f"Wrote {OUTPUT_PATH} | nodes={G.number_of_nodes()} edges={G.number_of_edges()} "
        f"rooms={len(rooms)} total_cap={total_cap} exits={sorted(exits)}"
    )
    validate_m_block_graph(OUTPUT_PATH)


if __name__ == "__main__":
    main()
