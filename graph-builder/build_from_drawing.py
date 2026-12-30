"""Build the M Block graph from the architectural drawing.

Step 2 of the drawing pipeline. Reads `extracted/floor_N.json` (geometry) and
`overrides/floor_N.json` (facts entered by hand). Node IDs, connections and room
capacities come from the base layout in `build_m_block_graph.py`; positions, lengths
and widths come from the drawing.

Outputs:
    data/floors/floor_N.geojson                     map shapes for one floor
    graph-builder/candidate/m_block_graph.json      full graph for review

Usage:
    python graph-builder/build_from_drawing.py            # candidate only
    python graph-builder/compare_graphs.py                # what would change in the app
    python graph-builder/build_from_drawing.py --apply    # also replace the app's graph

--apply writes `data/m_block_graph.json`, its mobile copy and the shapes the app draws
(`mobile/src/data/floorShapes.json`). If the graph changed, routes change too, so
regenerate the golden file afterwards: python3 -m backend.generate_golden
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import networkx as nx

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

from build_m_block_graph import build_m_block_graph, validate_m_block_graph  # noqa: E402
from capacities import add_capacities, save_graph  # noqa: E402

APP_GRAPHS = (REPO_ROOT / "data" / "m_block_graph.json",
              REPO_ROOT / "mobile" / "src" / "data" / "mBlockGraph.json")
APP_SHAPES = REPO_ROOT / "mobile" / "src" / "data" / "floorShapes.json"
CANDIDATE_GRAPH = SCRIPT_DIR / "candidate" / "m_block_graph.json"
GEOJSON_DIR = REPO_ROOT / "data" / "floors"
FLOORS = (0, 1, 2, 3, 4, 5)
SEAT_AREA_M2 = (0.9, 3.0)     # plausible floor area per seat (floor 5 is drawn at 1.0)
MIN_STAIR_M = 3.0             # a two-flight staircase is larger than this both ways
DOOR_TO_WALL_M = 0.6          # a door node sits on the wall, just outside the room polygon


def read(folder: str, floor: int) -> dict:
    return json.loads((SCRIPT_DIR / folder / f"floor_{floor}.json").read_text(encoding="utf-8"))


def box_of(ring):
    xs, ys = zip(*ring)
    return [min(xs), min(ys), max(xs), max(ys)]


def centre(box):
    return round((box[0] + box[2]) / 2, 2), round((box[1] + box[3]) / 2, 2)


def distance_to_box(x, y, box):
    return math.hypot(max(box[0] - x, 0, x - box[2]), max(box[1] - y, 0, y - box[3]))


def inside(x, y, ring):
    hit = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


def distance_to_ring(x, y, ring):
    best = math.inf
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        size = (x2 - x1) ** 2 + (y2 - y1) ** 2
        t = max(0, min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / size)) if size else 0
        best = min(best, math.hypot(x - x1 - t * (x2 - x1), y - y1 - t * (y2 - y1)))
    return best


def corridor_of(drawing, overrides):
    """The corridor as drawn, or the lobby entered by hand where the drawing has none."""
    return drawing["corridor"] or overrides["corridor"]


def used_rooms(drawing, overrides):
    """Rooms that belong in the graph. Skips go by position, because codes can repeat."""
    rooms = list(drawing["rooms"])
    for skip in overrides["skip_rooms"]:
        match = [r for r in rooms if r["code"] == skip["label"] and inside(*skip["at"], r["polygon"])]
        if len(match) != 1:
            raise ValueError(f"skip_rooms: no {skip['label']} at {skip['at']}")
        rooms.remove(match[0])
    return rooms


def replace_floor(G: nx.DiGraph, floor: int, drawing: dict, overrides: dict) -> None:
    """Move one floor of G onto the drawing. Adds and removes no node or edge."""
    corridor = corridor_of(drawing, overrides)
    exits = overrides.get("exits", {})
    mid_x = round((corridor["west_x"] + corridor["east_x"]) / 2, 2)
    corridor_width = round(corridor["east_x"] - corridor["west_x"], 2)
    north, south = f"c{floor}_n", f"c{floor}_s"

    rooms = used_rooms(drawing, overrides)
    codes = [r["code"] for r in rooms]
    in_app = sorted(n for n, d in G.nodes(data=True) if d["floor"] == floor and d["type"] == "room")
    if sorted(codes) != in_app:
        raise ValueError(f"floor {floor}: drawing has {sorted(codes)}, app has {in_app}")

    for r in rooms:
        doors = sorted((n for n in G.successors(r["code"])), key=lambda n: -G.nodes[n]["y"])
        if len(doors) != len(r["doors"]):
            raise ValueError(f"{r['code']}: {len(r['doors'])} doors drawn, app has {len(doors)}")
        G.nodes[r["code"]].update(x=r["x"], y=r["y"], box=box_of(r["polygon"]))
        for node, door in zip(doors, r["doors"]):
            if drawing["corridor"] and not door["opens_to_corridor"]:
                raise ValueError(f"{node} does not open to the corridor")
            G.nodes[node].update(x=door["x"], y=door["y"], width=door["tag_width_m"] or door["leaf_m"])

    for side, end in (("north", north), ("south", south)):
        box = drawing["stairs"][side]
        x, y = centre(box)
        G.nodes[f"S_{side}_F{floor}"].update(x=x, y=y, box=box)
        G.nodes[end].update(x=mid_x, y=y)
    x, y = centre(drawing["lift"])
    G.nodes[f"Elev_F{floor}"].update(x=x, y=y, box=drawing["lift"])
    for n, d in exits.items():
        x, y = centre(d["box"])
        G.nodes[n].update(x=x, y=y, box=d["box"], width=d["width_m"])

    # Corridor nodes between the halls sit level with the doors they serve.
    for n, d in G.nodes(data=True):
        if d["floor"] == floor and d["type"] == "corridor" and n not in (north, south):
            ys = [G.nodes[m]["y"] for m in G.successors(n) if G.nodes[m]["type"] == "door"]
            d.update(x=mid_x, y=round(sum(ys) / len(ys), 2))
    for n, d in overrides.get("corridor_nodes", {}).items():
        G.nodes[n].update(x=d["at"][0], y=d["at"][1])

    for u, v, e in G.edges(data=True):
        a, b = G.nodes[u], G.nodes[v]
        if a["floor"] != floor or b["floor"] != floor:
            continue                                  # flights between floors are not redrawn
        kinds = {a["type"], b["type"]}
        boxed = {"stair", "elevator", "exit"}
        if kinds & boxed:                             # walk to the edge of the box, not the middle
            core, other = (a, b) if a["type"] in boxed else (b, a)
            length = distance_to_box(other["x"], other["y"], core["box"])
        else:
            length = math.dist((a["x"], a["y"]), (b["x"], b["y"]))
        e["length"] = round(max(1.0, length), 2)
        if kinds == {"corridor"}:
            side = "north" if north in (u, v) else "south" if south in (u, v) else None
            e["width"] = overrides["passages"][side]["width_m"] if side else corridor_width
        elif kinds == {"corridor", "stair"}:
            side = "north" if north in (u, v) else "south"
            e["width"] = overrides["stair_access"][side]["width_m"]
        elif "exit" in kinds:
            e["width"] = exits[u if u in exits else v]["width_m"]


def check_floor(G: nx.DiGraph, floor: int, drawing: dict, overrides: dict) -> list[str]:
    """Return the problems found on one rebuilt floor (empty list = fine)."""
    problems = []
    rooms = used_rooms(drawing, overrides)
    ring = {r["code"]: r["polygon"] for r in rooms}
    corridor = corridor_of(drawing, overrides)["polygon"]
    for n, d in G.nodes(data=True):
        if d["floor"] != floor:
            continue
        x, y = d["x"], d["y"]
        if d["type"] == "room":
            area = next(r["area_m2"] for r in rooms if r["code"] == n)
            if not SEAT_AREA_M2[0] <= area / d["capacity"] <= SEAT_AREA_M2[1]:
                problems.append(f"{n}: {area / d['capacity']:.1f} m2 per seat")
            if not inside(x, y, ring[n]):
                problems.append(f"{n} is outside its room")
        elif d["type"] == "corridor" and not inside(x, y, corridor):
            problems.append(f"{n} is outside the corridor")
        elif d["type"] == "door":
            room = next(m for m in G.successors(n) if G.nodes[m]["type"] == "room")
            for name, shape in ((room, ring[room]), ("the corridor", corridor)):
                if distance_to_ring(x, y, shape) > DOOR_TO_WALL_M:
                    problems.append(f"{n} is not next to {name}")
    for side in ("north", "south"):
        x1, y1, x2, y2 = drawing["stairs"][side]
        if min(x2 - x1, y2 - y1) < MIN_STAIR_M:
            problems.append(f"S_{side}_F{floor} is only {x2 - x1:.1f} x {y2 - y1:.1f} m")
        for other in (floor - 1, floor + 1):
            a, b = f"S_{side}_F{floor}", f"S_{side}_F{other}"
            if 0 <= other <= 5 and not (G.has_edge(a, b) and G.has_edge(b, a)):
                problems.append(f"{a} is not linked to {b}")
    return problems


def floor_geojson(floor: int, drawing: dict, overrides: dict, G: nx.DiGraph) -> dict:
    """Map shapes in local metres (not longitude/latitude), with the graph's node IDs."""
    def feature(kind, geometry, **properties):
        return {"type": "Feature", "properties": {"kind": kind, "floor": floor, **properties},
                "geometry": geometry}

    def area(ring):
        return {"type": "Polygon", "coordinates": [ring]}

    def rectangle(b):
        return area([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]])

    def point(x, y):
        return {"type": "Point", "coordinates": [x, y]}

    features = [feature("corridor", area(corridor_of(drawing, overrides)["polygon"]))]
    features += [feature("room", area(r["polygon"]), id=r["code"])
                 for r in used_rooms(drawing, overrides)]
    features += [feature("stair", rectangle(drawing["stairs"][s]), id=f"S_{s}_F{floor}")
                 for s in ("north", "south")]
    features.append(feature("elevator", rectangle(drawing["lift"]), id=f"Elev_F{floor}"))
    features += [feature("exit", rectangle(d["box"]), id=n, width_m=d["width_m"])
                 for n, d in overrides.get("exits", {}).items()]
    features += [feature("door", point(d["x"], d["y"]), id=n, width_m=d["width"])
                 for n, d in G.nodes(data=True) if d["floor"] == floor and d["type"] == "door"]
    features += [feature(e["kind"], point(e["x"], e["y"])) for e in drawing["fire_equipment"]]
    return {"type": "FeatureCollection", "name": f"m_block_floor_{floor}",
            "coordinate_frame": "local metres, x east, y north", "features": features}


def app_shapes(shapes: dict[int, dict]) -> dict:
    """Outlines the app draws: every polygon of each floor, without the GeoJSON wrapping."""
    def outline(feature):
        node = {k: v for k, v in feature["properties"].items() if k in ("kind", "id")}
        return {**node, "ring": feature["geometry"]["coordinates"][0]}

    return {str(floor): [outline(f) for f in data["features"] if f["geometry"]["type"] == "Polygon"]
            for floor, data in shapes.items()}


def build() -> tuple[nx.DiGraph, dict[int, dict]]:
    G, shapes = build_m_block_graph(), {}
    for floor in FLOORS:
        drawing, overrides = read("extracted", floor), read("overrides", floor)
        replace_floor(G, floor, drawing, overrides)
        problems = check_floor(G, floor, drawing, overrides)
        if problems:
            raise ValueError(f"floor {floor}: " + "; ".join(problems))
        shapes[floor] = floor_geojson(floor, drawing, overrides, G)
    add_capacities(G)
    G.graph["version"] = 4
    G.graph["source_references"] = [
        "IEU_M BLOK_KAT PLANLARI.dwg through graph-builder/extracted (positions, lengths, widths)",
        "graph-builder/overrides (lobby, exits, narrow passages, stair access)",
        "backend/data/offline_occupancy_bundle.json (35 rooms, total cap 1915)",
    ]
    return G, shapes


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--apply", action="store_true", help="also replace the app's graph")
    args = ap.parse_args()
    G, shapes = build()
    CANDIDATE_GRAPH.parent.mkdir(exist_ok=True)
    save_graph(G, CANDIDATE_GRAPH)
    print(f"wrote {CANDIDATE_GRAPH}")
    GEOJSON_DIR.mkdir(exist_ok=True)
    for floor, data in shapes.items():
        out = GEOJSON_DIR / f"floor_{floor}.geojson"
        out.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"wrote {out} ({len(data['features'])} shapes)")

    validate_m_block_graph(CANDIDATE_GRAPH)
    if args.apply:
        for path in APP_GRAPHS:
            save_graph(G, path)
            print(f"wrote {path}")
        APP_SHAPES.write_text(json.dumps(app_shapes(shapes), separators=(",", ":")) + "\n",
                              encoding="utf-8")
        print(f"wrote {APP_SHAPES}")


if __name__ == "__main__":
    main()
