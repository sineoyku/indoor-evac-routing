"""Checks for the graph built from the architectural drawing (graph-builder/)."""

import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "graph-builder"))

import build_from_drawing as bfd  # noqa: E402

FLOORS = bfd.FLOORS


def centre_node(floor):
    return {0: "c0_2", 4: "KOR"}.get(floor, f"c{floor}_3")


@pytest.fixture(scope="module")
def built():
    G, shapes = bfd.build()
    return bfd.build_m_block_graph(), G, shapes


def test_drawing_keeps_ids_connections_capacities_and_stair_flights(built):
    base, G, _ = built
    assert list(G.nodes) == list(base.nodes)
    assert list(G.edges) == list(base.edges)
    for n, d in base.nodes(data=True):
        assert G.nodes[n].get("capacity") == d.get("capacity")
    for u, v, e in base.edges(data=True):
        if e["type"] == "stair":
            assert G.edges[u, v] == e


def test_app_uses_the_graph_built_from_the_drawing(built, tmp_path):
    """Fails after a change in extracted/ or overrides/ until --apply is run."""
    _, G, _ = built
    fresh = tmp_path / "graph.json"
    bfd.save_graph(G, fresh)
    for path in bfd.APP_GRAPHS:
        assert path.read_bytes() == fresh.read_bytes(), path


def test_app_draws_the_shapes_from_the_drawing(built):
    _, G, shapes = built
    app = json.loads(bfd.APP_SHAPES.read_text(encoding="utf-8"))
    assert app == json.loads(json.dumps(bfd.app_shapes(shapes)))
    drawn = {s["id"] for floor in app.values() for s in floor if "id" in s}
    assert drawn == {n for n, d in G.nodes(data=True) if d["type"] not in ("corridor", "door")}


def test_both_directions_of_a_passage_match(built):
    _, G, _ = built
    for u, v, e in G.edges(data=True):
        assert G.edges[v, u] == e


@pytest.mark.parametrize("floor", [1, 2, 3, 4, 5])
def test_corridor_narrows_before_the_stair_halls(built, floor):
    _, G, _ = built
    middle, north, south = (3.0, 2.0, 2.1) if floor == 5 else (3.8, 1.8, 1.8)
    assert G.edges[f"c{floor}_2", centre_node(floor)]["width"] == pytest.approx(middle, abs=0.1)
    assert G.edges[f"c{floor}_1", f"c{floor}_n"]["width"] == north
    assert G.edges[f"c{floor}_5", f"c{floor}_s"]["width"] == south


def test_floor_5_doors_use_the_drawn_leaf(built):
    """Floor 5 has no door tags, so the width is the leaf, not the 1.00 m wall opening."""
    _, G, _ = built
    widths = {n: d["width"] for n, d in G.nodes(data=True) if d["floor"] == 5 and d["type"] == "door"}
    assert widths.pop("d_M510") == 0.99
    assert set(widths.values()) == {0.9}


@pytest.mark.parametrize("floor", FLOORS)
def test_check_floor_reports_a_misplaced_node(built, floor):
    _, G, _ = built
    node = centre_node(floor)
    broken = G.copy()
    broken.nodes[node]["x"] = 5.0
    drawing, overrides = bfd.read("extracted", floor), bfd.read("overrides", floor)
    assert bfd.check_floor(G, floor, drawing, overrides) == []
    assert bfd.check_floor(broken, floor, drawing, overrides) == [f"{node} is outside the corridor"]


@pytest.mark.parametrize("floor", FLOORS)
def test_floor_map_file_is_current_and_uses_graph_ids(built, floor):
    _, G, shapes = built
    path = bfd.GEOJSON_DIR / f"floor_{floor}.geojson"
    assert json.loads(path.read_text(encoding="utf-8")) == json.loads(json.dumps(shapes[floor]))
    ids = [f["properties"]["id"] for f in shapes[floor]["features"] if "id" in f["properties"]]
    assert len(ids) == len(set(ids))
    expected = {n for n, d in G.nodes(data=True) if d["floor"] == floor and d["type"] != "corridor"}
    assert set(ids) == expected


def test_floor_3_keeps_the_real_m303(built):
    """The drawing also labels a 21-seat room M303. It must not replace the classroom."""
    _, G, _ = built
    drawn = [r["seats_in_drawing"] for r in bfd.read("extracted", 3)["rooms"] if r["code"] == "M303"]
    assert sorted(drawn) == [21, 90]
    assert G.nodes["M303"]["y"] < 20


def test_skipping_a_room_that_is_not_there_fails():
    drawing = bfd.read("extracted", 3)
    overrides = {"skip_rooms": [{"label": "M303", "at": [0.0, 0.0]}]}
    with pytest.raises(ValueError, match="skip_rooms"):
        bfd.used_rooms(drawing, overrides)


def test_check_floor_reports_a_collapsed_staircase(built):
    _, G, _ = built
    drawing, overrides = bfd.read("extracted", 5), bfd.read("overrides", 5)
    x1, y1, _, y2 = drawing["stairs"]["north"]
    drawing["stairs"]["north"] = [x1, y1, x1, y2]
    problems = bfd.check_floor(G, 5, drawing, overrides)
    assert len(problems) == 1 and problems[0].startswith("S_north_F5 is only 0.0 x")


def test_exits_move_to_the_facade_but_keep_their_width(built):
    base, G, _ = built
    for exit_id, lobby in (("EXIT_MAIN", "c0_2"), ("EXIT_SOUTH", "c0_s")):
        assert G.nodes[exit_id]["width"] == base.nodes[exit_id]["width"]
        assert G.edges[lobby, exit_id]["width"] == base.edges[lobby, exit_id]["width"]
    assert G.nodes["EXIT_MAIN"]["x"] > 25
    assert G.nodes["EXIT_SOUTH"]["y"] < 0.5
