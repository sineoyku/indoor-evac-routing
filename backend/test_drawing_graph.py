"""Checks for the graph built from the architectural drawing (graph-builder/)."""

import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "graph-builder"))

import build_from_drawing as bfd  # noqa: E402

FLOORS = bfd.SUPPORTED_FLOORS


def centre_node(floor):
    return "KOR" if floor == 4 else f"c{floor}_3"


@pytest.fixture(scope="module")
def built():
    G, shapes = bfd.build(FLOORS)
    return bfd.load_graph(bfd.CURRENT_GRAPH), G, shapes


def test_only_the_rebuilt_floors_change(built):
    current, G, _ = built
    assert list(G.nodes) == list(current.nodes)
    assert list(G.edges) == list(current.edges)
    for n, d in current.nodes(data=True):
        if d["floor"] not in FLOORS:
            assert G.nodes[n] == d
    for u, v, e in current.edges(data=True):
        floors = {current.nodes[u]["floor"], current.nodes[v]["floor"]}
        if e["type"] == "stair" or not floors & set(FLOORS):
            assert G.edges[u, v] == e


def test_both_directions_of_a_passage_match(built):
    _, G, _ = built
    for u, v, e in G.edges(data=True):
        assert G.edges[v, u] == e


@pytest.mark.parametrize("floor", FLOORS)
def test_corridor_narrows_before_the_stair_halls(built, floor):
    _, G, _ = built
    assert G.edges[f"c{floor}_2", centre_node(floor)]["width"] == pytest.approx(3.8, abs=0.1)
    assert G.edges[f"c{floor}_1", f"c{floor}_n"]["width"] == 1.8
    assert G.edges[f"c{floor}_5", f"c{floor}_s"]["width"] == 1.8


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
