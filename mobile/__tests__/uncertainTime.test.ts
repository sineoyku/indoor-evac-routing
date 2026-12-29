import { computeOfflineCcrpPlan } from '../src/algorithms/offlineCcrp';
import { computeReverseDijkstra } from '../src/algorithms/reverseDijkstra';
import mBlockGraph from '../src/data/mBlockGraph.json';
import {
  EdgeState,
  NetworkXGraph,
  RouteResult,
  SELECTABLE_ROOMS,
} from '../src/types/evacuation';

const graph = mBlockGraph as unknown as NetworkXGraph;

// Every route has to use one of the two exits, so every route is penalized.
const bothExitsUncertain: Record<string, EdgeState> = {
  'c0_2->EXIT_MAIN': 'uncertain',
  'c0_s->EXIT_SOUTH': 'uncertain',
};

const walkingSeconds = (route: RouteResult) =>
  route.nodeIds.slice(1).reduce((total, to, i) => {
    const from = route.nodeIds[i];
    const edge = graph.edges.find(e => e.source === from && e.target === to);
    return total + (edge?.travel_time_s ?? NaN);
  }, 0);

// Nobody is queuing in an empty building, so the time is just the walking time.
describe('the uncertain penalty is not shown as time', () => {
  const plan = computeOfflineCcrpPlan(graph, {}, bothExitsUncertain);

  test.each(SELECTABLE_ROOMS)('%s', roomId => {
    const ccrp = plan.routesByRoom[roomId];
    const dijkstra = computeReverseDijkstra(graph, roomId, bothExitsUncertain);
    [ccrp, dijkstra].forEach(route => {
      expect(route.usesUncertainEdge).toBe(true);
      expect(route.estimatedSeconds).toBe(Math.round(walkingSeconds(route)));
    });
  });
});
