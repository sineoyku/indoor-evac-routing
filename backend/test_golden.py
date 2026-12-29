"""Backend routes must match the golden file that the mobile parity tests also use."""

from __future__ import annotations

import json

import pytest

from backend.generate_golden import GOLDEN_PATH, SCENARIOS, run_scenario

GOLDEN = {
    scenario["name"]: scenario
    for scenario in json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))["scenarios"]
}


def test_golden_file_covers_every_scenario() -> None:
    assert list(GOLDEN) == [name for name, _, _ in SCENARIOS]
    for scenario in GOLDEN.values():
        assert len(scenario["routes"]) == 41


@pytest.mark.parametrize(
    "scenario", SCENARIOS, ids=[name for name, _, _ in SCENARIOS]
)
def test_backend_matches_golden(scenario) -> None:
    actual = run_scenario(*scenario)
    expected = GOLDEN[scenario[0]]
    routes = actual.pop("routes")
    assert actual == {key: value for key, value in expected.items() if key != "routes"}
    changed = {
        node_id: {"golden": expected["routes"].get(node_id), "actual": routes.get(node_id)}
        for node_id in sorted(set(routes) | set(expected["routes"]))
        if routes.get(node_id) != expected["routes"].get(node_id)
    }
    assert changed == {}
