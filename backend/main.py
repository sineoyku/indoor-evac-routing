"""Central graph-agnostic FastAPI backend for M Block indoor evacuation routing.

Connects:
  - Mobile BLE / manual presence heartbeats (`presence_store.py`)
  - Waze-style crowdsourced hazard quorum (`hazard_quorum.py`)
  - Hybrid live + 2025-2030 Trend-Adjusted KNN occupancy + freeze (`occupancy_engine.py`)
  - Capacity-Constrained Route Planner (`routing/ccrp.py`, imported unmodified)
"""

from __future__ import annotations

import hmac
import json
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple

import networkx as nx
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# Ensure repo root and routing/ are importable regardless of launch working dir
_BACKEND_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _BACKEND_DIR.parent
_ROUTING_DIR = _REPO_ROOT / "routing"

for _p in (str(_REPO_ROOT), str(_ROUTING_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import ccrp  # noqa: E402  (imported directly from routing/ccrp.py unmodified)

try:
    from backend.config import BackendConfig
    from backend.hazard_quorum import HazardQuorum
    from backend.occupancy_engine import OccupancyEngine
    from backend.presence_store import PresenceStore
except ImportError:
    from config import BackendConfig  # type: ignore
    from hazard_quorum import HazardQuorum  # type: ignore
    from occupancy_engine import OccupancyEngine  # type: ignore
    from presence_store import PresenceStore  # type: ignore


# ---------------------------------------------------------------------------
# Pydantic request models
# ---------------------------------------------------------------------------


class PresenceReport(BaseModel):
    user_id: str = Field(..., min_length=1, description="Unique client/device identifier")
    room_id: str = Field(..., min_length=1, description="Detected or selected room node ID")
    source: Literal[
        "on-device-ble",
        "manual-override",
        "server-ml",
        "manual-fallback",
    ] = Field(default="on-device-ble")
    used_chunks: Optional[int] = Field(default=None, ge=0)


class HazardReport(BaseModel):
    user_id: str = Field(..., min_length=1, description="Unique voter identifier")
    edge_from: str = Field(..., min_length=1, description="Passage start node ID")
    edge_to: str = Field(..., min_length=1, description="Passage end node ID")
    state: Literal["normal", "uncertain", "blocked"]
    reported_at: Optional[float] = Field(
        default=None,
        description="Unix time of a vote made offline; omit for a vote made now",
    )


class FreezeRequest(BaseModel):
    term: Optional[str] = None
    day: Optional[int] = Field(default=None, ge=1, le=7)
    slot: Optional[str] = None
    year: Optional[int] = Field(default=None, ge=2024, le=2040)
    alpha: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    mode: Optional[Literal["hybrid", "live_only", "ml_only"]] = None


# ---------------------------------------------------------------------------
# Graph helpers & mobile-compatible RouteResult formatting
# ---------------------------------------------------------------------------

KNOWN_NODE_LABELS: Dict[str, str] = {
    "M01": "M01 Amphitheatre",
    "KOR": "Floor 4 Corridor",
    "EXIT_MAIN": "East Main Exit",
    "EXIT_NORTH": "North Main Building Exit",
    "EXIT_SOUTH": "South Emergency Exit",
    "S_small_F1": "West Staircase (Small)",
    "S_small_F0": "West Staircase (Ground)",
    "S_big_F1": "East Staircase (Main)",
    "S_big_F0": "East Staircase (Ground)",
    "EXIT_W": "West Ground Exit",
    "EXIT_E": "East Ground Exit",
    "EXIT_S": "South Staff Exit",
}

VIRTUAL_PROBE_PEOPLE = 1e-5
MAX_CLOCK_SKEW_SECONDS = 60.0  # phone clocks may run slightly ahead
CANONICAL_CORRIDOR_NODES = ("c0_2", "c1_3", "c2_3", "c3_3", "KOR", "c5_3")


def load_building_graph(graph_path: Path) -> Tuple[nx.DiGraph, Dict[str, int], List[str], dict]:
    """Load any NetworkX node-link building graph JSON in a graph-agnostic manner."""
    with graph_path.open("r", encoding="utf-8") as f:
        raw = json.load(f)

    edge_key = "edges" if "edges" in raw else "links"
    G = nx.node_link_graph(raw, edges=edge_key)
    if not isinstance(G, nx.DiGraph):
        G = nx.DiGraph(G)

    graph_rooms: Dict[str, int] = {}
    graph_exits: List[str] = []
    for node_id, attrs in G.nodes(data=True):
        ntype = attrs.get("type")
        if ntype == "room":
            graph_rooms[str(node_id)] = int(attrs.get("capacity", 50))
        elif ntype == "exit":
            graph_exits.append(str(node_id))

    metadata = raw.get("graph", {}) if isinstance(raw, dict) else {}
    return G, graph_rooms, sorted(graph_exits), metadata


def get_node_label(G: nx.DiGraph, node_id: str) -> str:
    """Return a clean human-readable label for any node in any building graph."""
    if node_id == "M01":
        return "M01 Amphitheatre"
    if node_id == "KOR":
        return "Floor 4 Corridor"
    if re.match(r"^M[1-5]\d\d$", node_id):
        return f"Class {node_id}"
    if node_id.startswith("S_north"):
        return "North Staircase"
    if node_id.startswith("S_south"):
        return "South Staircase"
    corr_match = re.match(r"^c([0-5])_", node_id)
    if corr_match:
        return f"Floor {corr_match.group(1)} Corridor"
    if node_id in KNOWN_NODE_LABELS:
        return KNOWN_NODE_LABELS[node_id]
    door_match = re.match(r"^d_(M\d+)(?:_[a-z]+)?$", node_id)
    if door_match:
        return f"{get_node_label(G, door_match.group(1))} Door"

    if node_id in G.nodes:
        attrs = G.nodes[node_id]
        ntype = attrs.get("type")
        floor = attrs.get("floor")
        if ntype == "corridor" and floor is not None:
            return f"Floor {floor} Corridor"
        if attrs.get("label"):
            return str(attrs["label"])
        if ntype == "room":
            return f"Class {node_id}"
        if ntype == "exit":
            return node_id.replace("_", " ").title()
        if ntype == "stair":
            return f"Staircase {node_id} (Floor {floor})" if floor is not None else f"Staircase {node_id}"

    if re.match(r"^M\d+$", node_id):
        return f"Class {node_id}"
    return node_id


def make_unreachable_route(
    G: nx.DiGraph,
    room_id: str,
    mode_label: str = "CENTRAL_CCRP",
) -> dict:
    """Return mobile-compatible RouteResult when no open exit is reachable."""
    start_exists = room_id in G.nodes
    return {
        "nodeIds": [room_id] if start_exists else [],
        "targetExitId": "",
        "targetExitLabel": "Safe Refuge Area" if start_exists else "Location Unknown",
        "estimatedSeconds": 0,
        "mode": mode_label,
        "steps": (
            [
                "No passable route to an open exit was found from your location.",
                "Stay away from windows and wait near a structural column for assistance.",
            ]
            if start_exists
            else [
                f"Detected location {get_node_label(G, room_id)} is outside the currently loaded floor graph.",
                "Follow building exit signs to the nearest safe staircase.",
            ]
        ),
        "unreachable": True,
        "usesUncertainEdge": False,
    }


def build_route_steps(
    G: nx.DiGraph,
    H: nx.DiGraph,
    path: List[str],
) -> Tuple[List[str], bool]:
    """Generate turn-by-turn evacuation instructions and detect uncertain edges."""
    if not path:
        return [], False

    start_id = path[0]
    exit_id = path[-1]
    start_label = get_node_label(G, start_id)
    exit_label = get_node_label(G, exit_id)
    start_floor = G.nodes[start_id].get("floor") if start_id in G.nodes else None
    start_type = G.nodes[start_id].get("type") if start_id in G.nodes else None

    steps: List[str] = []
    if start_type == "corridor":
        if start_floor == 0:
            steps.append(f"Proceed along {start_label} toward {exit_label}.")
        elif start_floor is not None:
            steps.append(f"Proceed along {start_label} toward the assigned staircase.")
        else:
            steps.append(f"Proceed along {start_label} toward the exit.")
    elif start_floor is not None:
        steps.append(f"Exit {start_label} (Floor {start_floor}) into the main corridor.")
    else:
        steps.append(f"Exit {start_label} into the main corridor.")

    uses_uncertain = False
    uncertain_segments: List[str] = []
    stair_flights: List[Tuple[str, Optional[int], Optional[int]]] = []

    def _stair_base_name(node_id: str) -> str:
        if node_id.startswith("S_north"):
            return "North Staircase"
        if node_id.startswith("S_south"):
            return "South Staircase"
        return get_node_label(G, node_id)

    for u, v in zip(path, path[1:]):
        edge_data = H.edges[u, v] if H.has_edge(u, v) else (G.edges[u, v] if G.has_edge(u, v) else {})
        if edge_data.get("state") == "uncertain":
            uses_uncertain = True
            u_floor = G.nodes[u].get("floor") if u in G.nodes else None
            v_floor = G.nodes[v].get("floor") if v in G.nodes else None
            if edge_data.get("type") == "stair":
                stair_name = _stair_base_name(u)
                if u_floor is not None and v_floor is not None:
                    seg_desc = f"{stair_name} (Floor {u_floor} → Floor {v_floor})"
                else:
                    seg_desc = stair_name
            else:
                u_type = G.nodes[u].get("type") if u in G.nodes else None
                v_type = G.nodes[v].get("type") if v in G.nodes else None
                u_label = get_node_label(G, u)
                v_label = get_node_label(G, v)
                if u_label == v_label:
                    seg_desc = u_label
                elif u_type == "corridor" and v_type == "corridor" and u_floor is not None:
                    seg_desc = f"Floor {u_floor} Corridor"
                elif u_type == "door" and v_type == "corridor":
                    seg_desc = v_label
                elif v_type == "door" and u_type == "corridor":
                    seg_desc = u_label
                else:
                    seg_desc = f"{u_label} → {v_label}"
            if seg_desc not in uncertain_segments:
                uncertain_segments.append(seg_desc)

        if edge_data.get("type") == "stair":
            u_floor = G.nodes[u].get("floor") if u in G.nodes else None
            v_floor = G.nodes[v].get("floor") if v in G.nodes else None
            stair_name = _stair_base_name(u)
            if (
                stair_flights
                and stair_flights[-1][0] == stair_name
                and stair_flights[-1][2] == u_floor
            ):
                prev_name, prev_start, _ = stair_flights[-1]
                stair_flights[-1] = (prev_name, prev_start, v_floor)
            else:
                stair_flights.append((stair_name, u_floor, v_floor))

    if uncertain_segments:
        steps.append(
            "Proceed with caution through the uncertain segment: "
            + ", ".join(uncertain_segments)
            + "."
        )

    for stair_name, u_floor, v_floor in stair_flights:
        if u_floor is not None and v_floor is not None:
            direction = "down" if v_floor < u_floor else "up"
            diff = abs(v_floor - u_floor)
            floor_word = "1 floor" if diff == 1 else f"{diff} floors"
            steps.append(
                f"Take {stair_name} {direction} {floor_word} (Floor {u_floor} → Floor {v_floor})."
            )
        else:
            steps.append(f"Take {stair_name} toward the exit level.")

    exit_floor = G.nodes[exit_id].get("floor") if exit_id in G.nodes else None
    if exit_floor is not None:
        steps.append(f"Proceed on Floor {exit_floor} and exit the building via {exit_label}.")
    else:
        steps.append(f"Exit the building via {exit_label}.")

    return steps, uses_uncertain


def _format_routed_room(
    G: nx.DiGraph,
    H: nx.DiGraph,
    path: List[str],
    estimated_seconds: float,
    mode_label: str = "CENTRAL_CCRP",
) -> dict:
    steps, uses_uncertain = build_route_steps(G, H, path)
    target_exit_id = path[-1]
    return {
        "nodeIds": path,
        "targetExitId": target_exit_id,
        "targetExitLabel": get_node_label(G, target_exit_id),
        "estimatedSeconds": int(round(estimated_seconds)),
        "mode": mode_label,
        "steps": steps,
        "unreachable": False,
        "usesUncertainEdge": uses_uncertain,
    }


def _path_travel_time(H: nx.DiGraph, path: List[str]) -> float:
    return float(sum(H.edges[u, v]["travel_time_s"] for u, v in zip(path, path[1:])))


def _uncertain_penalty_seconds(H: nx.DiGraph, path: List[str]) -> float:
    """Extra routing cost of uncertain passages, which is not real walking time."""
    routing_cost = float(sum(H.edges[u, v]["tt"] for u, v in zip(path, path[1:])))
    return routing_cost - _path_travel_time(H, path)


def _format_waves_route(
    G: nx.DiGraph,
    H: nx.DiGraph,
    waves: List[Tuple[str, str, float, float, List[str]]],
    mode_label: str = "CENTRAL_CCRP",
) -> dict:
    # Choose dominant path by total people routed along that path, tie-break by earliest arrival
    path_totals: Dict[Tuple[str, ...], Tuple[float, float]] = {}
    total_q = 0.0
    weighted_arrival = 0.0
    for _, _, q, arr, path in waves:
        key = tuple(path)
        prev_q, prev_arr = path_totals.get(key, (0.0, arr))
        path_totals[key] = (prev_q + q, min(prev_arr, arr))
        total_q += q
        weighted_arrival += q * (arr - _uncertain_penalty_seconds(H, path))

    best_path_tuple = max(
        path_totals.items(),
        key=lambda item: (item[1][0], -item[1][1]),
    )[0]
    est_s = weighted_arrival / total_q if total_q > 0 else 0.0
    return _format_routed_room(
        G=G,
        H=H,
        path=list(best_path_tuple),
        estimated_seconds=est_s,
        mode_label=mode_label,
    )


# ---------------------------------------------------------------------------
# FastAPI application factory
# ---------------------------------------------------------------------------


def create_app(
    config: Optional[BackendConfig] = None,
    clock: Callable[[], float] = time.time,
) -> FastAPI:
    """Create and wire the FastAPI backend instance."""
    cfg = config or BackendConfig.load()
    G, graph_rooms, graph_exits, graph_meta = load_building_graph(cfg.graph_path)

    presence_store = PresenceStore(
        ttl_seconds=cfg.presence_ttl_seconds,
        clock=clock,
    )
    hazard_quorum = HazardQuorum(
        min_block_votes=cfg.hazard_min_block_votes,
        block_ratio=cfg.hazard_block_ratio,
        min_ratio_votes=cfg.hazard_min_ratio_votes,
        clock=clock,
        vote_ttl_seconds=cfg.hazard_vote_ttl_seconds,
    )
    occupancy_engine = OccupancyEngine(
        bundle_path=cfg.occupancy_bundle_path,
        clock=clock,
        freeze_ttl_seconds=cfg.freeze_ttl_seconds,
    )

    def _unfreeze() -> dict:
        """End the freeze and clear everything that was kept because of it."""
        nonlocal last_live_counts, frozen_active_users
        with cache_lock:
            result = occupancy_engine.unfreeze()
            frozen_active_users = 0
            last_live_counts = dict(presence_store.get_live_counts())
            _bump_state_version(clear_cache=True)
            return result

    def _expire_old_state() -> None:
        """Runs before every request, so no endpoint sees an expired freeze or vote."""
        with cache_lock:
            if occupancy_engine.is_freeze_expired():
                _unfreeze()
            if hazard_quorum.remove_expired_votes():
                _bump_state_version(clear_cache=True)

    def _require_admin_key(x_admin_key: str = Header(default="")) -> None:
        if not cfg.admin_key or not hmac.compare_digest(
            x_admin_key.encode("utf-8"), cfg.admin_key.encode("utf-8")
        ):
            raise HTTPException(status_code=403, detail="A valid X-Admin-Key is required.")

    app = FastAPI(
        dependencies=[Depends(_expire_old_state)],
        title="M Block Indoor Evacuation Routing Backend",
        version="1.0.0",
        description=(
            "Graph-agnostic central Python server connecting mobile BLE presence, "
            "Waze-style hazard quorum voting, 2025-2030 Trend-Adjusted KNN occupancy, "
            "and capacity-constrained evacuation routing (CCRP)."
        ),
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Expose state for clean inspection & testing
    graph_exits_set = set(graph_exits)
    CACHE_TTL_SECONDS = 60.0
    cache_lock = threading.RLock()
    state_version = 0
    last_live_counts: Dict[str, int] = {}
    frozen_active_users = 0
    # cache_key -> (cached_at, base_payload, H, reachable_paths, extra_routes)
    route_cache: Dict[
        Tuple[Any, ...],
        Tuple[float, dict, nx.DiGraph, Dict[str, List[str]], Dict[str, dict]],
    ] = {}

    def _effective_active_users() -> int:
        live_active_users = presence_store.get_total_active_users()
        if occupancy_engine.is_frozen:
            with cache_lock:
                return max(live_active_users, frozen_active_users)
        return live_active_users

    def _bump_state_version(clear_cache: bool = True) -> int:
        nonlocal state_version
        with cache_lock:
            state_version += 1
            if clear_cache:
                route_cache.clear()
            return state_version

    def _sync_live_counts_version() -> None:
        nonlocal last_live_counts
        if occupancy_engine.is_frozen:
            return
        with cache_lock:
            if occupancy_engine.is_frozen:
                return
            current_counts = presence_store.get_live_counts()
            if current_counts != last_live_counts:
                last_live_counts = dict(current_counts)
                _bump_state_version(clear_cache=True)

    app.state.config = cfg
    app.state.graph = G
    app.state.graph_rooms = graph_rooms
    app.state.graph_exits = graph_exits
    app.state.graph_meta = graph_meta
    app.state.presence_store = presence_store
    app.state.hazard_quorum = hazard_quorum
    app.state.occupancy_engine = occupancy_engine
    app.state.route_cache = route_cache
    app.state.get_state_version = lambda: state_version

    # -----------------------------------------------------------------------
    # Internal CCRP runner (event-driven RAM cache)
    # -----------------------------------------------------------------------

    def _resolve_extra_room_route(
        room_id: str,
        H: nx.DiGraph,
        reachable_paths: Dict[str, List[str]],
        extra_routes: Dict[str, dict],
    ) -> dict:
        with cache_lock:
            if room_id in extra_routes:
                return extra_routes[room_id]
            if room_id in graph_exits_set:
                route_obj = {
                    "nodeIds": [room_id],
                    "targetExitId": room_id,
                    "targetExitLabel": get_node_label(G, room_id),
                    "estimatedSeconds": 0,
                    "mode": "CENTRAL_CCRP",
                    "steps": ["You are already at an exit."],
                    "unreachable": False,
                    "usesUncertainEdge": False,
                }
            elif room_id in reachable_paths:
                fallback_path = reachable_paths[room_id]
                route_obj = _format_routed_room(
                    G=G,
                    H=H,
                    path=fallback_path,
                    estimated_seconds=_path_travel_time(H, fallback_path),
                    mode_label="CENTRAL_CCRP",
                )
            else:
                route_obj = make_unreachable_route(G, room_id)
            extra_routes[room_id] = route_obj
            return route_obj

    def _compute_routes_internal(
        term: str,
        day: int,
        slot: str,
        year: int,
        alpha: float,
        mode: str,
        role: str,
        method: str,
        ensure_room_id: Optional[str] = None,
    ) -> dict:
        t0 = time.perf_counter()

        # Detect any TTL-expired live occupancy changes when not frozen
        _sync_live_counts_version()

        norm_term = occupancy_engine._normalize_term(term)
        norm_slot = occupancy_engine._resolve_slot(slot)
        now_ts = clock()

        with cache_lock:
            cur_version = state_version
            if occupancy_engine.is_frozen:
                cache_key: Tuple[Any, ...] = (
                    cur_version,
                    "FROZEN",
                    role,
                    method,
                )
            else:
                cache_key = (
                    cur_version,
                    norm_term,
                    day,
                    norm_slot,
                    year,
                    float(alpha),
                    mode,
                    role,
                    method,
                )
            cached_entry = route_cache.get(cache_key)
            if cached_entry is not None:
                cached_at, base_payload, cached_H, cached_reachable, extra_routes = cached_entry
                if (now_ts - cached_at) < CACHE_TTL_SECONDS:
                    if ensure_room_id is None:
                        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                        return {
                            **base_payload,
                            "computation_time_ms": elapsed_ms,
                            "cache_hit": True,
                        }
                    if ensure_room_id in base_payload["routes"]:
                        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                        return {
                            **base_payload,
                            "computation_time_ms": elapsed_ms,
                            "cache_hit": True,
                        }
                    # Reachable empty room/corridor (or out-of-graph node): serve immediately from cached H
                    extra_route = _resolve_extra_room_route(
                        room_id=ensure_room_id,
                        H=cached_H,
                        reachable_paths=cached_reachable,
                        extra_routes=extra_routes,
                    )
                    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                    return {
                        **base_payload,
                        "routes": {
                            **base_payload["routes"],
                            ensure_room_id: extra_route,
                        },
                        "computation_time_ms": elapsed_ms,
                        "cache_hit": True,
                    }
                else:
                    route_cache.pop(cache_key, None)

        live_counts = presence_store.get_live_counts()
        active_users = _effective_active_users()
        occ_payload = occupancy_engine.get_occupancy(
            live_counts=live_counts,
            graph_rooms=graph_rooms,
            term=norm_term,
            day=day,
            slot=norm_slot,
            year=year,
            alpha=alpha,
            mode=mode,
        )

        # Build routing occupancy map strictly for non-exit nodes present in the active graph
        graph_occ: Dict[str, int] = {}
        for rid, info in occ_payload["rooms"].items():
            if rid in G.nodes and rid not in graph_exits_set and info["count"] > 0:
                graph_occ[rid] = int(info["count"])

        edge_states = hazard_quorum.get_edge_states(active_users=active_users)
        H = ccrp.apply_context(G, states=edge_states, role=role)

        # Determine static reachability on H so partially trapped buildings still route
        # all reachable rooms while trapped rooms safely fall back to Safe Refuge Area.
        reachable_paths: Dict[str, List[str]] = (
            ccrp.shortest_paths_to_exits(H, graph_exits) if graph_exits else {}
        )

        reachable_occ: Dict[str, int] = {}
        unreachable_rooms: List[str] = []
        for rid, count in graph_occ.items():
            if rid in graph_exits_set:
                continue
            if rid in reachable_paths:
                reachable_occ[rid] = count
            else:
                unreachable_rooms.append(rid)

        # Zero-Mass Virtual Probes for empty classrooms and canonical corridors
        virtual_probe_nodes: List[str] = []
        seen_probes = set()
        for rid in graph_rooms:
            if (
                rid not in reachable_occ
                and rid not in graph_exits_set
                and rid in reachable_paths
                and rid not in seen_probes
            ):
                seen_probes.add(rid)
                virtual_probe_nodes.append(rid)
        for cid in CANONICAL_CORRIDOR_NODES:
            if (
                cid in G.nodes
                and cid not in reachable_occ
                and cid not in graph_exits_set
                and cid in reachable_paths
                and cid not in seen_probes
            ):
                seen_probes.add(cid)
                virtual_probe_nodes.append(cid)
        virtual_probe_set = set(virtual_probe_nodes)

        groups: List[Tuple[str, str, float, float, List[str]]] = []
        if reachable_occ:
            ccrp_input_occ: Dict[str, float] = {
                rid: float(cnt) for rid, cnt in reachable_occ.items()
            }
            for pid in virtual_probe_nodes:
                ccrp_input_occ[pid] = VIRTUAL_PROBE_PEOPLE
            try:
                groups = ccrp.run(H, ccrp_input_occ, graph_exits, method=method)
            except ValueError:
                # Never crash with 500 if CCRP reports no route / capacity horizon exhausted
                unreachable_rooms.extend(sorted(reachable_occ.keys()))
                groups = []

        # Aggregate CCRP wave groups per source node (both real rooms and virtual probes)
        room_groups: Dict[str, List[Tuple[str, str, float, float, List[str]]]] = {}
        for g in groups:
            room_groups.setdefault(g[0], []).append(g)

        routes_out: Dict[str, dict] = {}
        target_rooms = set(graph_rooms.keys()) | set(graph_occ.keys())

        for rid in sorted(target_rooms):
            if rid not in G.nodes:
                routes_out[rid] = make_unreachable_route(G, rid)
                continue

            if rid in graph_exits_set:
                routes_out[rid] = {
                    "nodeIds": [rid],
                    "targetExitId": rid,
                    "targetExitLabel": get_node_label(G, rid),
                    "estimatedSeconds": 0,
                    "mode": "CENTRAL_CCRP",
                    "steps": ["You are already at an exit."],
                    "unreachable": False,
                    "usesUncertainEdge": False,
                }
                continue

            if rid in room_groups:
                routes_out[rid] = _format_waves_route(
                    G=G,
                    H=H,
                    waves=room_groups[rid],
                    mode_label="CENTRAL_CCRP",
                )
            elif rid in reachable_paths and rid not in unreachable_rooms:
                # Unoccupied reachable room: provide valid path on current hazard-filtered graph H
                fallback_path = reachable_paths[rid]
                routes_out[rid] = _format_routed_room(
                    G=G,
                    H=H,
                    path=fallback_path,
                    estimated_seconds=_path_travel_time(H, fallback_path),
                    mode_label="CENTRAL_CCRP",
                )
            else:
                routes_out[rid] = make_unreachable_route(G, rid)
                if rid not in unreachable_rooms and rid in graph_rooms:
                    unreachable_rooms.append(rid)

        # Precompute queue-aware CCRP routes for canonical corridors (outside target_rooms)
        precomputed_extra_routes: Dict[str, dict] = {}
        for pid in virtual_probe_nodes:
            if pid not in target_rooms and pid in room_groups:
                precomputed_extra_routes[pid] = _format_waves_route(
                    G=G,
                    H=H,
                    waves=room_groups[pid],
                    mode_label="CENTRAL_CCRP",
                )

        real_groups = [g for g in groups if g[0] not in virtual_probe_set]
        if real_groups:
            raw_summary = ccrp.summarize(real_groups)
            summary = {
                "last_s": round(float(raw_summary["last_s"]), 2),
                "mean_s": round(float(raw_summary["mean_s"]), 2),
                "per_exit": {
                    ex: round(float(val), 2)
                    for ex, val in raw_summary["per_exit"].items()
                },
                "total_evacuees": sum(graph_occ.values()),
                "routed_evacuees": round(sum(g[2] for g in real_groups), 2),
                "unreachable_rooms": sorted(set(unreachable_rooms)),
            }
        else:
            summary = {
                "last_s": 0.0,
                "mean_s": 0.0,
                "per_exit": {},
                "total_evacuees": sum(graph_occ.values()),
                "routed_evacuees": 0.0,
                "unreachable_rooms": sorted(set(unreachable_rooms)),
            }

        # Deduplicated human-readable active hazards map
        active_hazards_map = {
            f"{h['edge'][0]}<->{h['edge'][1]}": h["effective_state"]
            for h in hazard_quorum.get_all_hazards(active_users=active_users)
            if h["effective_state"] != "normal"
        }

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        base_payload = {
            "computation_time_ms": elapsed_ms,
            "cache_hit": False,
            "method": method,
            "role": role,
            "frozen": occ_payload["frozen"],
            "occupancy_mode": occ_payload["mode"],
            "occupancy_params": occ_payload["params"],
            "injected_single_evacuee": False,
            "active_hazards": active_hazards_map,
            "summary": summary,
            "routes": routes_out,
            "groups": [
                {
                    "source": g[0],
                    "exit": g[1],
                    "people": round(float(g[2]), 2),
                    "arrival_s": round(float(g[3]), 2),
                    "path": g[4],
                }
                for g in real_groups
            ],
        }

        with cache_lock:
            if cur_version == state_version:
                route_cache[cache_key] = (
                    clock(),
                    base_payload,
                    H,
                    reachable_paths,
                    precomputed_extra_routes,
                )

        if ensure_room_id and ensure_room_id not in routes_out:
            extra_route = _resolve_extra_room_route(
                room_id=ensure_room_id,
                H=H,
                reachable_paths=reachable_paths,
                extra_routes=precomputed_extra_routes,
            )
            return {
                **base_payload,
                "routes": {
                    **routes_out,
                    ensure_room_id: extra_route,
                },
            }

        return base_payload

    # -----------------------------------------------------------------------
    # Endpoints
    # -----------------------------------------------------------------------

    @app.get("/api/v1/health")
    def health() -> dict:
        live_active_users = presence_store.get_total_active_users()
        effective_active_users = _effective_active_users()
        active_hazards = [
            h
            for h in hazard_quorum.get_all_hazards(active_users=effective_active_users)
            if h["effective_state"] != "normal"
        ]
        return {
            "status": "ok",
            "active_users": live_active_users,
            "frozen": occupancy_engine.is_frozen,
            "frozen_at": occupancy_engine.frozen_at,
            "active_hazards_count": len(active_hazards),
            "active_hazards": active_hazards,
            "graph": {
                "path": str(cfg.graph_path),
                "building": graph_meta.get("building", "unknown"),
                "rooms_count": len(graph_rooms),
                "exits": graph_exits,
            },
            "occupancy_bundle_path": str(cfg.occupancy_bundle_path),
        }

    @app.post("/api/v1/presence")
    def post_presence(payload: PresenceReport) -> dict:
        result = presence_store.update_presence(
            user_id=payload.user_id,
            room_id=payload.room_id,
            source=payload.source,
            used_chunks=payload.used_chunks,
        )
        if not occupancy_engine.is_frozen:
            _sync_live_counts_version()
        return {
            "status": "ok",
            "frozen": occupancy_engine.is_frozen,
            **result,
        }

    @app.post("/api/v1/report-hazard")
    def post_report_hazard(payload: HazardReport) -> dict:
        if not (
            G.has_edge(payload.edge_from, payload.edge_to)
            or G.has_edge(payload.edge_to, payload.edge_from)
        ):
            raise HTTPException(
                status_code=400,
                detail="Reported passage edge does not exist in the building graph.",
            )

        now = clock()
        voted_at = now if payload.reported_at is None else payload.reported_at
        if voted_at > now + MAX_CLOCK_SKEW_SECONDS:
            raise HTTPException(status_code=400, detail="reported_at is in the future.")
        if voted_at <= now - cfg.hazard_vote_ttl_seconds:
            raise HTTPException(status_code=400, detail="The vote has already expired.")

        effective_active_users = _effective_active_users()
        try:
            result = hazard_quorum.report_hazard(
                user_id=payload.user_id,
                edge_from=payload.edge_from,
                edge_to=payload.edge_to,
                state=payload.state,
                active_users=effective_active_users,
                now=min(voted_at, now),
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if result["previous_effective_state"] != result["effective_state"]:
            _bump_state_version(clear_cache=True)

        return {
            "status": "ok",
            **result,
        }

    @app.get("/api/v1/hazards")
    def get_hazards() -> dict:
        live_active_users = presence_store.get_total_active_users()
        effective_active_users = _effective_active_users()
        hazards = hazard_quorum.get_all_hazards(active_users=effective_active_users)
        return {
            "active_users": live_active_users,
            "active_hazards_count": sum(
                1 for h in hazards if h["effective_state"] != "normal"
            ),
            "hazards": hazards,
        }

    @app.get("/api/v1/occupancy")
    def get_occupancy(
        term: str = Query(default=cfg.default_term),
        day: int = Query(default=cfg.default_day, ge=1, le=7),
        slot: str = Query(default=cfg.default_slot),
        year: int = Query(default=cfg.default_year, ge=2024, le=2040),
        alpha: float = Query(default=cfg.default_alpha, ge=0.0, le=2.0),
        mode: Literal["hybrid", "live_only", "ml_only"] = Query(default="hybrid"),
        include_all_bundle_rooms: bool = Query(default=False),
    ) -> dict:
        live_counts = presence_store.get_live_counts()
        return occupancy_engine.get_occupancy(
            live_counts=live_counts,
            graph_rooms=graph_rooms,
            term=term,
            day=day,
            slot=slot,
            year=year,
            alpha=alpha,
            mode=mode,
            include_all_bundle_rooms=include_all_bundle_rooms,
        )

    @app.post("/api/v1/freeze")
    def post_freeze(
        body: Optional[FreezeRequest] = None,
        term: Optional[str] = Query(default=None),
        day: Optional[int] = Query(default=None, ge=1, le=7),
        slot: Optional[str] = Query(default=None),
        year: Optional[int] = Query(default=None, ge=2024, le=2040),
        alpha: Optional[float] = Query(default=None, ge=0.0, le=2.0),
        mode: Optional[Literal["hybrid", "live_only", "ml_only"]] = Query(default=None),
    ) -> dict:
        nonlocal frozen_active_users
        resolved_term = term or (body.term if body else None) or cfg.default_term
        resolved_day = day or (body.day if body else None) or cfg.default_day
        resolved_slot = slot or (body.slot if body else None) or cfg.default_slot
        resolved_year = year or (body.year if body else None) or cfg.default_year
        resolved_alpha = (
            alpha
            if alpha is not None
            else (body.alpha if body and body.alpha is not None else cfg.default_alpha)
        )
        resolved_mode = mode or (body.mode if body else None) or "hybrid"

        live_counts = presence_store.get_live_counts()
        live_active = sum(live_counts.values())
        snapshot = occupancy_engine.freeze(
            live_counts=live_counts,
            graph_rooms=graph_rooms,
            term=resolved_term,
            day=resolved_day,
            slot=resolved_slot,
            year=resolved_year,
            alpha=resolved_alpha,
            mode=resolved_mode,
        )
        with cache_lock:
            frozen_active_users = live_active
            _bump_state_version(clear_cache=True)
        # Pre-compute CCRP once immediately so all Phase 1 clients receive cached routes in < 5 ms
        precomputed = _compute_routes_internal(
            term=resolved_term,
            day=resolved_day,
            slot=resolved_slot,
            year=resolved_year,
            alpha=resolved_alpha,
            mode=resolved_mode,
            role="student",
            method="ccrp",
        )
        return {
            "status": "frozen",
            "frozen": True,
            "frozen_at": snapshot["frozen_at"],
            "precomputed_ccrp_ms": precomputed["computation_time_ms"],
            "snapshot": snapshot,
        }

    @app.post("/api/v1/unfreeze", dependencies=[Depends(_require_admin_key)])
    def post_unfreeze() -> dict:
        return {
            "status": "unfrozen",
            **_unfreeze(),
        }

    @app.get("/api/v1/routes")
    def get_routes(
        term: str = Query(default=cfg.default_term),
        day: int = Query(default=cfg.default_day, ge=1, le=7),
        slot: str = Query(default=cfg.default_slot),
        year: int = Query(default=cfg.default_year, ge=2024, le=2040),
        alpha: float = Query(default=cfg.default_alpha, ge=0.0, le=2.0),
        mode: Literal["hybrid", "live_only", "ml_only"] = Query(default="hybrid"),
        role: Literal["student", "staff"] = Query(default="student"),
        method: Literal["ccrp", "dijkstra"] = Query(default="ccrp"),
    ) -> dict:
        return _compute_routes_internal(
            term=term,
            day=day,
            slot=slot,
            year=year,
            alpha=alpha,
            mode=mode,
            role=role,
            method=method,
        )

    @app.get("/api/v1/route/{room_id}")
    def get_route_for_room(
        room_id: str,
        term: str = Query(default=cfg.default_term),
        day: int = Query(default=cfg.default_day, ge=1, le=7),
        slot: str = Query(default=cfg.default_slot),
        year: int = Query(default=cfg.default_year, ge=2024, le=2040),
        alpha: float = Query(default=cfg.default_alpha, ge=0.0, le=2.0),
        mode: Literal["hybrid", "live_only", "ml_only"] = Query(default="hybrid"),
        role: Literal["student", "staff"] = Query(default="student"),
        method: Literal["ccrp", "dijkstra"] = Query(default="ccrp"),
    ) -> dict:
        if room_id in graph_exits_set:
            effective_active_users = _effective_active_users()
            active_hazards_map = {
                f"{h['edge'][0]}<->{h['edge'][1]}": h["effective_state"]
                for h in hazard_quorum.get_all_hazards(active_users=effective_active_users)
                if h["effective_state"] != "normal"
            }
            return {
                "room_id": room_id,
                "nodeIds": [room_id],
                "targetExitId": room_id,
                "targetExitLabel": get_node_label(G, room_id),
                "estimatedSeconds": 0,
                "mode": "CENTRAL_CCRP",
                "steps": ["You are already at an exit."],
                "unreachable": False,
                "usesUncertainEdge": False,
                "computation_time_ms": 0.0,
                "cache_hit": False,
                "summary": {
                    "last_s": 0.0,
                    "mean_s": 0.0,
                    "per_exit": {},
                    "total_evacuees": 0,
                    "routed_evacuees": 0.0,
                    "unreachable_rooms": [],
                },
                "frozen": occupancy_engine.is_frozen,
                "occupancy_mode": mode,
                "active_hazards": active_hazards_map,
            }

        full = _compute_routes_internal(
            term=term,
            day=day,
            slot=slot,
            year=year,
            alpha=alpha,
            mode=mode,
            role=role,
            method=method,
            ensure_room_id=room_id,
        )
        route = full["routes"].get(room_id) or make_unreachable_route(G, room_id)
        return {
            "room_id": room_id,
            **route,
            "computation_time_ms": full["computation_time_ms"],
            "cache_hit": full["cache_hit"],
            "summary": full["summary"],
            "frozen": full["frozen"],
            "occupancy_mode": full["occupancy_mode"],
            "active_hazards": full["active_hazards"],
        }

    @app.post("/api/v1/reset", dependencies=[Depends(_require_admin_key)])
    def post_reset() -> dict:
        nonlocal last_live_counts, frozen_active_users
        presence_store.clear()
        hazard_quorum.clear()
        occupancy_engine.unfreeze()
        with cache_lock:
            frozen_active_users = 0
            last_live_counts = {}
            _bump_state_version(clear_cache=True)
        return {
            "status": "reset",
            "active_users": 0,
            "frozen": False,
            "active_hazards_count": 0,
        }

    return app


app = create_app()
