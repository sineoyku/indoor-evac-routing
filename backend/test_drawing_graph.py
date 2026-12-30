"""Checks for the graph built from the architectural drawing (graph-builder/)."""

import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "graph-builder"))

import build_from_drawing as bfd  # noqa: E402

FLOOR = 4


@pytest.fixture(scope="module")
def built():
    G, shapes = bfd.build([FLOOR])
    return bfd.load_graph(bfd.CURRENT_GRAPH), G, shapes[FLOOR]


def test_only_the_rebuilt_floor_changes(built):
    current, G, _ = built
    assert list(G.nodes) == list(current.nodes)
    assert list(G.edges) == list(current.edges)
    for n, d in current.nodes(data=True):
        if d["floor"] != FLOOR:
            assert G.nodes[n] == d
    for u, v, e in current.edges(data=True):
        if FLOOR not in (current.nodes[u]["floor"], current.nodes[v]["floor"]) or e["type"] == "stair":
            assert G.edges[u, v] == e


def test_both_directions_of_a_passage_match(built):
    _, G, _ = built
    for u, v, e in G.edges(data=True):
        assert G.edges[v, u] == e


def test_corridor_narrows_before_the_stair_halls(built):
    _, G, _ = built
    assert G.edges["c4_2", "KOR"]["width"] == pytest.approx(3.8, abs=0.1)
    assert G.edges["c4_1", "c4_n"]["width"] == 1.8
    assert G.edges["c4_5", "c4_s"]["width"] == 1.8


def test_check_floor_reports_a_misplaced_node(built):
    _, G, _ = built
    broken = G.copy()
    broken.nodes["KOR"]["x"] = 5.0
    drawing, overrides = bfd.read("extracted", FLOOR), bfd.read("overrides", FLOOR)
    assert bfd.check_floor(G, FLOOR, drawing, overrides) == []
    assert bfd.check_floor(broken, FLOOR, drawing, overrides) == ["KOR is outside the corridor"]


def test_floor_map_file_is_current_and_uses_graph_ids(built):
    _, G, shapes = built
    path = bfd.GEOJSON_DIR / f"floor_{FLOOR}.geojson"
    assert json.loads(path.read_text(encoding="utf-8")) == json.loads(json.dumps(shapes))
    ids = [f["properties"]["id"] for f in shapes["features"] if "id" in f["properties"]]
    assert len(ids) == len(set(ids))
    expected = {n for n, d in G.nodes(data=True) if d["floor"] == FLOOR and d["type"] != "corridor"}
    assert set(ids) == expected
