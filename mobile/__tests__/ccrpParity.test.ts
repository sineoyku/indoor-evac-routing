import {
  computeOfflineCcrpPlan,
  resolveOfflineCcrpRoute,
} from '../src/algorithms/offlineCcrp';
import mBlockGraph from '../src/data/mBlockGraph.json';
import { EdgeState, NetworkXGraph } from '../src/types/evacuation';
import golden from './fixtures/ccrp_golden.json';

interface GoldenRoute {
  nodeIds: string[];
  targetExitId: string;
  estimatedSeconds: number;
  unreachable: boolean;
  usesUncertainEdge: boolean;
}

interface GoldenScenario {
  name: string;
  hazards: { from: string; to: string; state: EdgeState }[];
  occupancy: Record<string, number>;
  lastSeconds: number;
  routes: Record<string, GoldenRoute>;
}

const graph = mBlockGraph as unknown as NetworkXGraph;
const scenarios = golden.scenarios as unknown as GoldenScenario[];

// Python rounds halves to even and JS rounds them up.
const SECONDS_TOLERANCE = 1;

describe('on-device CCRP matches the backend', () => {
  test.each(scenarios.map(s => [s.name, s] as const))('%s', (_name, s) => {
    const overrides: Record<string, EdgeState> = {};
    s.hazards.forEach(h => {
      overrides[`${h.from}->${h.to}`] = h.state;
      overrides[`${h.to}->${h.from}`] = h.state;
    });

    const plan = computeOfflineCcrpPlan(graph, s.occupancy, overrides);

    const pickExact = (r: GoldenRoute) => ({
      nodeIds: r.nodeIds,
      targetExitId: r.targetExitId,
      unreachable: r.unreachable,
      usesUncertainEdge: r.usesUncertainEdge,
    });
    const exact = (routes: Record<string, GoldenRoute>) =>
      Object.fromEntries(
        Object.entries(routes).map(([id, r]) => [id, pickExact(r)]),
      );
    expect(exact(plan.routesByRoom)).toEqual(exact(s.routes));

    const timeMismatches = Object.entries(s.routes)
      .map(([id, r]) => ({
        id,
        golden: r.estimatedSeconds,
        actual: plan.routesByRoom[id].estimatedSeconds,
      }))
      .filter(r => Math.abs(r.actual - r.golden) > SECONDS_TOLERANCE);
    expect(timeMismatches).toEqual([]);
    expect(
      Math.abs(plan.summary.lastSeconds - s.lastSeconds),
    ).toBeLessThanOrEqual(SECONDS_TOLERANCE);
  });
});

describe('resolveOfflineCcrpRoute', () => {
  const plan = computeOfflineCcrpPlan(graph, scenarios[0].occupancy, {});

  test('returns the CCRP route for a planned location', () => {
    expect(resolveOfflineCcrpRoute(plan, graph, 'M401', {})).toBe(
      plan.routesByRoom.M401,
    );
  });

  test('falls back to Dijkstra for a location outside the plan', () => {
    expect(plan.routesByRoom.c2_2).toBeUndefined();

    const route = resolveOfflineCcrpRoute(plan, graph, 'c2_2', {});

    expect(route.mode).toBe('OFFLINE_REVERSE_DIJKSTRA');
    expect(route.unreachable).toBe(false);
    expect(route.nodeIds[0]).toBe('c2_2');
    expect(route.nodeIds[route.nodeIds.length - 1]).toBe(route.targetExitId);
    expect(['EXIT_MAIN', 'EXIT_SOUTH']).toContain(route.targetExitId);
  });
});
