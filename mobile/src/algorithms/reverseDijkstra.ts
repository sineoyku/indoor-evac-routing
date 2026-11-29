import {
  EdgeState,
  NetworkXEdge,
  NetworkXGraph,
  RouteResult,
} from '../types/evacuation';

const WALKING_SPEED_MPS = 1.2;
const STAIR_SPEED_MPS = 0.85;
const UNCERTAIN_PENALTY = 2.2;

const NODE_DISPLAY_NAMES: Record<string, string> = {
  M101: 'Room M101',
  M102: 'Room M102',
  M103: 'Room M103',
  M104: 'Room M104',
  M105: 'Room M105',
  S_small_F1: 'West Staircase (Small)',
  S_big_F1: 'East Staircase (Main)',
  EXIT_W: 'West Ground Exit',
  EXIT_E: 'East Ground Exit',
  EXIT_S: 'South Staff Exit',
};

export function getNodeLabel(id: string): string {
  if (NODE_DISPLAY_NAMES[id]) {
    return NODE_DISPLAY_NAMES[id];
  }
  if (/^M\d+$/.test(id)) {
    return `Room ${id}`;
  }
  return id;
}

function computeEdgeCost(edge: NetworkXEdge, effectiveState: EdgeState): number {
  const speed = edge.type === 'stair' ? STAIR_SPEED_MPS : WALKING_SPEED_MPS;
  const baseSeconds = edge.length / speed;
  if (effectiveState === 'uncertain') {
    return baseSeconds * UNCERTAIN_PENALTY;
  }
  return baseSeconds;
}

export function computeReverseDijkstra(
  graph: NetworkXGraph,
  startNodeId: string,
  edgeOverrides: Record<string, EdgeState>,
  allowStaffAccess = false
): RouteResult {
  const reverseAdj: Record<
    string,
    { prevNode: string; cost: number; state: EdgeState }[]
  > = {};

  graph.nodes.forEach((n) => {
    reverseAdj[n.id] = [];
  });

  graph.edges.forEach((edge) => {
    if (edge.type === 'elevator' || edge.emergency_use === false) {
      return;
    }
    if (!allowStaffAccess && edge.access === 'staff_only') {
      return;
    }

    const key = `${edge.source}->${edge.target}`;
    const effectiveState = edgeOverrides[key] ?? edge.state;

    if (effectiveState === 'blocked') {
      return;
    }

    const cost = computeEdgeCost(edge, effectiveState);
    reverseAdj[edge.target]?.push({
      prevNode: edge.source,
      cost,
      state: effectiveState,
    });
  });

  const dist: Record<string, number> = {};
  const nextHop: Record<string, string | null> = {};
  const exitOwner: Record<string, string | null> = {};
  const edgeStateUsed: Record<string, EdgeState> = {};
  const visited = new Set<string>();

  graph.nodes.forEach((n) => {
    dist[n.id] = Infinity;
    nextHop[n.id] = null;
    exitOwner[n.id] = null;
  });

  const exits = graph.nodes.filter((n) => n.type === 'exit');
  exits.forEach((exitNode) => {
    dist[exitNode.id] = 0;
    exitOwner[exitNode.id] = exitNode.id;
  });

  while (visited.size < graph.nodes.length) {
    let currentId: string | null = null;
    let minCost = Infinity;

    for (const node of graph.nodes) {
      if (!visited.has(node.id) && dist[node.id] < minCost) {
        minCost = dist[node.id];
        currentId = node.id;
      }
    }

    if (!currentId) {
      break;
    }

    visited.add(currentId);

    for (const incoming of reverseAdj[currentId] || []) {
      if (visited.has(incoming.prevNode)) {
        continue;
      }
      const candidate = dist[currentId] + incoming.cost;
      if (candidate < dist[incoming.prevNode]) {
        dist[incoming.prevNode] = candidate;
        nextHop[incoming.prevNode] = currentId;
        exitOwner[incoming.prevNode] = exitOwner[currentId];
        edgeStateUsed[incoming.prevNode] = incoming.state;
      }
    }
  }

  if (dist[startNodeId] === Infinity || !exitOwner[startNodeId]) {
    return {
      nodeIds: [startNodeId],
      targetExitId: '',
      targetExitLabel: 'Safe Refuge Area',
      estimatedSeconds: 0,
      mode: 'OFFLINE_REVERSE_DIJKSTRA',
      unreachable: true,
      usesUncertainEdge: false,
      steps: [
        'No passable route to an open exit was found from your location.',
        'Stay away from windows and wait near a structural column for assistance.',
      ],
    };
  }

  const path: string[] = [];
  let cursor: string | null = startNodeId;
  let usesUncertainEdge = false;

  while (cursor) {
    path.push(cursor);
    if (edgeStateUsed[cursor] === 'uncertain') {
      usesUncertainEdge = true;
    }
    cursor = nextHop[cursor];
  }

  const targetExitId = exitOwner[startNodeId];
  const targetExitLabel = getNodeLabel(targetExitId);
  const usedStair = path.find((id) => id.startsWith('S_'));
  const stairLabel = usedStair ? getNodeLabel(usedStair) : 'Staircase';

  const steps: string[] = [
    `Exit ${getNodeLabel(startNodeId)} into the main corridor.`,
  ];

  if (usesUncertainEdge) {
    steps.push('Proceed with caution through the uncertain corridor segment (Beacon B3).');
  }

  steps.push(
    `Take ${stairLabel} down to Ground Floor (Floor 0) and exit via ${targetExitLabel}.`
  );

  return {
    nodeIds: path,
    targetExitId,
    targetExitLabel,
    estimatedSeconds: Math.round(dist[startNodeId]),
    mode: 'OFFLINE_REVERSE_DIJKSTRA',
    unreachable: false,
    usesUncertainEdge,
    steps,
  };
}