"""Show how routes and times differ between the app's graph and the candidate graph.

Runs the golden scenarios through the real backend on both graphs. Writes nothing.

Usage (from the repository root, after build_from_drawing.py):
    python graph-builder/compare_graphs.py
"""
from __future__ import annotations

import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from backend.config import DEFAULT_GRAPH_PATH  # noqa: E402
from backend.generate_golden import SCENARIOS, run_scenario  # noqa: E402

CANDIDATE = REPO_ROOT / "graph-builder" / "candidate" / "m_block_graph.json"


def main() -> None:
    if not CANDIDATE.exists():
        raise SystemExit("no candidate graph; run build_from_drawing.py first")
    with ProcessPoolExecutor(max_workers=4) as pool:
        jobs = [(s[0], [pool.submit(run_scenario, *s, graph_path=Path(p))
                        for p in (DEFAULT_GRAPH_PATH, CANDIDATE)]) for s in SCENARIOS]
        results = [(name, *(job.result() for job in pair)) for name, pair in jobs]

    print(f"{'scenario':32}{'last person out':>18}{'changed routes':>16}{'changed exits':>15}")
    for name, old, new in results:
        pairs = [(old["routes"][n], new["routes"][n]) for n in old["routes"]]
        routes = sum(a["nodeIds"] != b["nodeIds"] for a, b in pairs)
        exits = sum(a["targetExitId"] != b["targetExitId"] for a, b in pairs)
        times = f"{old['lastSeconds']} -> {new['lastSeconds']} s"
        print(f"{name:32}{times:>18}{routes:>16}{exits:>15}")

    name, old, new = results[0]
    print(f"\n{name}, time shown in the app where it or the route changes:")
    for n in old["routes"]:
        a, b = old["routes"][n], new["routes"][n]
        if a != b:
            note = "" if a["nodeIds"] == b["nodeIds"] else f"  route: {' '.join(b['nodeIds'])}"
            print(f"  {n:5}{a['estimatedSeconds']:>5} -> {b['estimatedSeconds']} s{note}")


if __name__ == "__main__":
    main()
