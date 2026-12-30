"""Extract classrooms, doors, corridor, stairs, lift and fire equipment from the M Block DXF.

Step 1 of the drawing pipeline. The DXF comes from the DWG through LibreDWG:

    dwg2dxf -o m_blok.dxf "IEU_M BLOK_KAT PLANLARI.dwg"
    python graph-builder/extract_dxf.py m_blok.dxf --floor 4

Writes `graph-builder/extracted/floor_N.json` in metres. x grows to the east, y to
the north, and every floor is registered on the lift shaft so the floors stack.
This is geometry only: `build_from_drawing.py` turns it into a graph.

Lessons from the drawing that the code depends on:
  - Room codes come from the layer `AÇIKLAMA` (upper case). `Açıklama` (lower case)
    holds a different numbering that also covers corridors and WCs.
  - A room code can appear twice (floor 3 has two M303), so rooms and doors are
    matched by region, never by code.
  - Windows and some walls are block inserts and must be exploded.
  - `TAŞIYICI` also holds annotation leaders, which are not walls.
"""
from __future__ import annotations

import argparse
import collections
import json
import math
import re
from pathlib import Path

import numpy as np
from ezdxf import path as ezpath
from ezdxf import recover
from scipy import ndimage as ndi
from shapely.geometry import Polygon
from shapely.geometry import box as rect
from shapely.ops import unary_union

OUT_DIR = Path(__file__).resolve().parent / "extracted"

CELL = 0.05                    # raster cell [m]
SEAL_CELLS = 20                # closes facade openings up to 2 x 1.0 m
ERODE_CELLS = 12               # 0.6 m, separates rooms at their doorways
LIFT_CORNER = (9.75, 40.27)    # lower-left lift corner in the output frame
MAX_DOOR_TAG_M = 2.0           # the 8.40 m tags are facade glazing, not doors
GRID = (-4.0, -4.0, 40.0, 52.0)

WALL_LAYERS = ("DIŞ DUVAR", "İÇ DUVAR", "TAŞIYICI", "BÖLÜCÜ CAM", "PENCERE", "SIVA",
               "KAPI", "ASANSÖR", "GİYDİRME CEPHE")
TITLE = re.compile(r"M\s*BLOK\s+(ZEMİN|ÇATI|\d)\s*\.?\s*KAT|M\s*BLOK\s+(ÇATI)", re.I)
TEXT = ("TEXT", "MTEXT")
EQUIPMENT = {"CIRCLE": "extinguisher", "LWPOLYLINE": "hose_cabinet"}
K3 = np.ones((3, 3))


def plain(e) -> str:
    t = e.text if e.dxftype() == "MTEXT" else e.dxf.text
    return re.sub(r"\\[A-Za-z][^;]*;", "", t).replace("\\P", " ").strip().strip("{}")


def points(e):
    try:
        return [(p.x, p.y) for p in ezpath.make_path(e).flattening(2)]
    except Exception:          # entity type without a path (e.g. ATTDEF)
        return []


def explode(e, depth=0):
    for s in e.virtual_entities():
        if s.dxftype() == "INSERT":
            if depth < 4:
                yield from explode(s, depth + 1)
        elif s.dxftype() not in TEXT + ("ATTDEF", "ATTRIB", "HATCH"):
            v = points(s)
            if len(v) > 1:
                yield v


def is_leader(v) -> bool:
    """True if any segment is longer than 2 m and not axis-aligned (drawing units: cm)."""
    return any(math.dist(a, b) > 200 and abs(a[0] - b[0]) > 3 and abs(a[1] - b[1]) > 3
               for a, b in zip(v, v[1:]))


def load_floor(dxf: str, floor: int):
    """Return {layer: [(entity, points)]} for one floor. All plans share one model space."""
    msp = recover.readfile(dxf)[0].modelspace()
    titles = {}
    for e in msp:
        if e.dxftype() in TEXT and (m := TITLE.match(plain(e))):
            titles[(m[1] or m[2]).upper()] = e.dxf.insert.x
    key = "ZEMİN" if floor == 0 else str(floor)
    if key not in titles:
        raise SystemExit(f"no title for floor {floor}; found {sorted(titles)}")
    layers = collections.defaultdict(list)
    for e in msp:
        v = [(e.dxf.insert.x, e.dxf.insert.y)] if e.dxftype() in TEXT + ("INSERT",) else points(e)
        if not v:
            continue
        cx, cy = (sum(p[i] for p in v) / len(v) for i in (0, 1))
        if cx < -67000 or not -2000 < cy < 12000:      # detail drawings, not plans
            continue
        if min(titles, key=lambda t: abs(titles[t] - cx)) != key:
            continue
        if titles[key] - 1600 < cx < titles[key] + 2900:
            layers[e.dxf.layer].append((e, v))
    return layers


def bbox(pts):
    return [round(f(p[i] for p in pts), 2) for f in (min, max) for i in (0, 1)]


def polygon(mask, door_swings=()):
    """Outline of a raster region as a simplified ring [[x, y], ...].

    Door arcs are drawn as walls, so the floor under an open door is added back.
    """
    x0, y0 = GRID[:2]
    runs = []
    for i in np.flatnonzero(mask.any(axis=1)):
        row = np.flatnonzero(np.diff(np.concatenate(([0], mask[i].astype(int), [0]))))
        runs += [rect(x0 + a * CELL, y0 + i * CELL, x0 + b * CELL, y0 + (i + 1) * CELL)
                 for a, b in zip(row[::2], row[1::2])]
    shape = unary_union(runs + [swing.buffer(2 * CELL) for swing in door_swings])
    if shape.geom_type != "Polygon":
        shape = max(shape.geoms, key=lambda g: g.area)
    ring = shape.simplify(0.12).exterior.coords
    return [[round(x, 2), round(y, 2)] for x, y in ring]


def corridor_shape(mask, rooms, swings, area) -> dict:
    """Outline of the corridor and its clear width between the classrooms."""
    x0, y0 = GRID[:2]
    spans = {}
    for i in np.flatnonzero(mask.any(axis=1)):
        edges = np.flatnonzero(np.diff(np.concatenate(([0], mask[i].astype(int), [0]))))
        a, b = max(zip(edges[::2], edges[1::2]), key=lambda s: s[1] - s[0])
        spans[y0 + i * CELL] = (x0 + a * CELL, x0 + b * CELL)
    room_y = [p[1] for r in rooms.values() if r["x"] < LIFT_CORNER[0] for p in r["polygon"]]
    inner = [s for y, s in spans.items() if min(room_y) + 1 < y < max(room_y) - 1]
    west, east = (float(np.median([s[k] for s in inner])) for k in (0, 1))
    return {
        "area_m2": round(area, 1),
        "west_x": round(west, 2),
        "east_x": round(east, 2),
        "polygon": polygon(mask, [s for s in swings if west < s.centroid.x < east]),
    }


def extract(dxf: str, floor: int) -> dict:
    layers = load_floor(dxf, floor)
    lift = [p for e, v in layers["ASANSÖR"] if e.dxftype() != "INSERT" for p in v]
    ox, oy = min(p[0] for p in lift), min(p[1] for p in lift)

    def local(p):
        return (p[0] - ox) / 100 + LIFT_CORNER[0], (p[1] - oy) / 100 + LIFT_CORNER[1]

    x0, y0, x1, y1 = GRID
    grid = np.zeros((int((y1 - y0) / CELL) + 1, int((x1 - x0) / CELL) + 1), bool)

    def cell(x, y):
        return int((y - y0) / CELL), int((x - x0) / CELL)

    def draw(a, b):
        t = np.linspace(0, 1, max(2, int(math.dist(a, b) / (CELL / 2))))
        i = ((a[1] + (b[1] - a[1]) * t - y0) / CELL).astype(int)
        j = ((a[0] + (b[0] - a[0]) * t - x0) / CELL).astype(int)
        ok = (i >= 0) & (i < grid.shape[0]) & (j >= 0) & (j < grid.shape[1])
        grid[i[ok], j[ok]] = True

    for layer in WALL_LAYERS:
        for e, v in layers.get(layer, []):
            if e.dxftype() == "INSERT":
                lines = [[local(p) for p in w] for w in explode(e)]
            elif e.dxftype() in TEXT or (layer == "TAŞIYICI" and is_leader(v)):
                continue
            else:
                lines = [[local(p) for p in v]]
            for line in lines:
                for a, b in zip(line, line[1:]):
                    dx, dy = abs(a[0] - b[0]), abs(a[1] - b[1])
                    long_diagonal = math.hypot(dx, dy) > 2 and dx > 0.03 and dy > 0.03
                    if math.hypot(dx, dy) > 0.005 and not long_diagonal:
                        draw(a, b)

    # Close every tagged doorway along the local wall direction, so rooms separate.
    walls, tags = grid.copy(), []
    for e, v in layers.get("AÇIKLAMA", []):
        if e.dxftype() != "INSERT" or e.dxf.name != "KAPITAG":
            continue
        width = int({a.dxf.tag: a.dxf.text for a in e.attribs}["KGE"]) / 100
        if width > MAX_DOOR_TAG_M:
            continue
        x, y = local(v[0])
        tags.append((x, y, width))
        i, j = cell(x, y)
        r = int(1.2 / CELL)
        near_wall = np.argwhere(walls[max(0, i - r):i + r + 1, max(0, j - r):j + r + 1])
        q = near_wall[:, ::-1].astype(float)
        ux, uy = np.linalg.svd(q - q.mean(0), full_matrices=False)[2][0]
        h = width / 2 + 0.2
        draw((x - ux * h, y - uy * h), (x + ux * h, y + uy * h))

    occupied = ndi.binary_closing(grid, K3, iterations=3)
    sealed = ndi.binary_fill_holes(ndi.binary_dilation(grid, K3, iterations=SEAL_CELLS))
    free = ndi.binary_erosion(sealed, K3, iterations=SEAL_CELLS) & ~occupied
    regions, count = ndi.label(ndi.binary_erosion(free, K3, iterations=ERODE_CELLS))
    for _ in range(ERODE_CELLS + 6):
        regions = np.where((regions == 0) & free, ndi.grey_dilation(regions, size=(3, 3)), regions)
    area = {c: float((regions == c).sum()) * CELL ** 2 for c in range(1, count + 1)}

    def regions_near(x, y, radii):
        hits = collections.Counter()
        for r in radii:
            for t in np.linspace(0, 2 * math.pi, 72, endpoint=False):
                i, j = cell(x + r * math.cos(t), y + r * math.sin(t))
                if 0 <= i < regions.shape[0] and 0 <= j < regions.shape[1]:
                    c = int(regions[i, j])
                    if area.get(c, 0) > 3:
                        hits[c] += 1
        return hits

    texts = [(plain(e), local(v[0])) for e, v in layers.get("AÇIKLAMA", []) if e.dxftype() in TEXT]
    headings = [p for t, p in texts if t in ("Derslik", "AMFİ")]
    rooms = {}
    for t, p in texts:
        if not re.match(r"M\d{3}", t) or not any(math.dist(p, h) < 1.2 for h in headings):
            continue
        hit = regions_near(*p, (0, 0.3, 0.6, 0.9)).most_common(1)
        if not hit:
            raise SystemExit(f"floor {floor}: {t} is not inside a closed region")
        c = hit[0][0]
        if c in rooms:
            raise SystemExit(f"floor {floor}: {t} and {rooms[c]['code']} share one region")
        i, j = np.where(regions == c)
        seats = [int(s.split()[0]) for s, q in texts if "kişilik" in s and math.dist(p, q) < 1.2]
        rooms[c] = {
            "code": "M01" if t == "M001" else t,
            "seats_in_drawing": seats[0] if seats else None,
            "area_m2": round(area[c], 1),
            "x": round(float(x0 + (j.mean() + 0.5) * CELL), 2),
            "y": round(float(y0 + (i.mean() + 0.5) * CELL), 2),
            "polygon": polygon(regions == c),
            "doors": [],
        }

    corridor = max((c for c in area if c not in rooms), key=area.get)
    swings = []
    for e, v in layers.get("KAPI", []):
        if e.dxftype() != "ARC":
            continue
        hinge = local((e.dxf.center.x, e.dxf.center.y))
        near = regions_near(*hinge, (0.8, 1, 1.3, 1.6, 2)).most_common(2)
        sides = [c for c, hits in near if hits >= 12]
        room = next((c for c in sides if c in rooms), None)
        if room is None:
            continue
        # One arc end is the closed leaf (on the wall), the other the open leaf.
        # Classroom walls run north-south, so the closed end keeps the hinge's x.
        closed = min((local(v[0]), local(v[-1])), key=lambda p: abs(p[0] - hinge[0]))
        if abs(closed[0] - hinge[0]) > 0.15:
            raise SystemExit(f"floor {floor}: door at {hinge} is not on a north-south wall")
        tag = min(tags, key=lambda t: math.dist(t[:2], hinge), default=None)
        rooms[room]["doors"].append({
            "x": round((hinge[0] + closed[0]) / 2, 2),
            "y": round((hinge[1] + closed[1]) / 2, 2),
            "leaf_m": round(e.dxf.radius / 100, 2),
            "tag_width_m": tag[2] if tag and math.dist(tag[:2], hinge) < 1.6 else None,
            "opens_to_corridor": corridor in sides,
        })
        swings.append(Polygon([hinge] + [local(p) for p in v]))
    for r in rooms.values():
        r["doors"].sort(key=lambda d: -d["y"])

    # The ground-floor lobby is open to the east, so it is not a closed region there.
    # Its outline is entered by hand in overrides/floor_0.json.
    corridor_out = None
    if any(d["opens_to_corridor"] for r in rooms.values() for d in r["doors"]):
        corridor_out = corridor_shape(regions == corridor, rooms, swings, area[corridor])

    stair = []                                        # floor 5 draws the treads as blocks
    for e, v in layers.get("MERDİVEN", []):
        if e.dxftype() not in TEXT:
            parts = explode(e) if e.dxftype() == "INSERT" else [v]
            stair += [local(p) for part in parts for p in part]
    equipment = []
    for e, v in layers.get("Yangın Donanımı", []):
        if e.dxftype() in EQUIPMENT:
            left, low, right, high = bbox([local(p) for p in v])
            equipment.append({"kind": EQUIPMENT[e.dxftype()],
                              "x": round((left + right) / 2, 2), "y": round((low + high) / 2, 2)})

    return {
        "floor": floor,
        "source": Path(dxf).name,
        "units": "m",
        "rooms": sorted(rooms.values(), key=lambda r: r["code"]),
        "corridor": corridor_out,
        "stairs": {
            # Up to the lift wall: floor 5 also has a ship's ladder north of it.
            "north": bbox([p for p in stair if 30 < p[1] < LIFT_CORNER[1] + 0.1 and p[0] < 9]),
            "south": bbox([p for p in stair if p[1] < 7 and p[0] < 9]),
        },
        "lift": bbox([local(p) for p in lift]),
        "fire_equipment": equipment,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("dxf")
    ap.add_argument("--floor", type=int, required=True, choices=range(6))
    args = ap.parse_args()
    data = extract(args.dxf, args.floor)
    OUT_DIR.mkdir(exist_ok=True)
    out = OUT_DIR / f"floor_{args.floor}.json"
    out.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    doors = sum(len(r["doors"]) for r in data["rooms"])
    print(f"wrote {out}: {len(data['rooms'])} rooms, {doors} doors")


if __name__ == "__main__":
    main()
