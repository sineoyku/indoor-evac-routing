import {
  EdgeState,
  NetworkXEdge,
  NetworkXGraph,
  NetworkXNode,
  RouteResult,
} from '../types/evacuation';

const WALKING_SPEED_MPS = 1.2;
const STAIR_SPEED_MPS = 0.6;
const UNCERTAIN_PENALTY = 5.0;

const FALLBACK_NODE_NAMES: Record<string, string> = {
  M01: 'M01 Amphitheatre',
  KOR: 'Floor 4 Corridor',
  EXIT_MAIN: 'East Main Exit',
  EXIT_NORTH: 'North Main Building Exit',
  EXIT_SOUTH: 'South Emergency Exit',
};

function getStairGroupName(id: string): string {
  if (id.startsWith('S_north')) {
    return 'North Staircase';
  }
  if (id.startsWith('S_south')) {
    return 'South Staircase';
  }
  if (id.startsWith('S_big')) {
    return 'East Staircase';
  }
  if (id.startsWith('S_small')) {
    return 'West Staircase';
  }
  return `Staircase ${id}`;
}

export function getNodeLabel(id: string, graph?: NetworkXGraph): string {
  if (id === 'M01') {
    return 'M01 Amphitheatre';
  }
  if (id === 'KOR') {
    return 'Floor 4 Corridor';
  }
  const corrMatch = id.match(/^c([0-5])_/);
  if (corrMatch) {
    return `Floor ${corrMatch[1]} Corridor`;
  }
  if (/^M[1-5]\d\d$/.test(id)) {
    return `Class ${id}`;
  }
  if (FALLBACK_NODE_NAMES[id]) {
    return FALLBACK_NODE_NAMES[id];
  }
  if (id.startsWith('S_north')) {
    return 'North Staircase';
  }
  if (id.startsWith('S_south')) {
    return 'South Staircase';
  }
  if (id.startsWith('S_')) {
    return getStairGroupName(id);
  }
  const doorMatch = id.match(/^d_(M\d+)(?:_[a-z]+)?$/);
  if (doorMatch) {
    return `${getNodeLabel(doorMatch[1], graph)} Door`;
  }
  if (graph) {
    const node = graph.nodes.find((n) => n.id === id);
    if (node?.type === 'corridor') {
      return `Floor ${node.floor} Corridor`;
    }
    if (node?.label) {
      return node.label;
    }
  }
  if (/^M\d+$/.test(id)) {
    return `Class ${id}`;
  }
  if (id.startsWith('EXIT_')) {
    return id
      .replace(/^EXIT_/, '')
      .replace(/_/g, ' ')
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
      .concat(' Exit');
  }
  return id;
}

export function formatUncertainPassageLabel(
  edge: NetworkXEdge,
  u: string,
  v: string,
  nodeMap: Map<string, NetworkXNode>,
  graph: NetworkXGraph
): string {
  const uNode = nodeMap.get(u);
  const vNode = nodeMap.get(v);
  if (edge.type === 'stair') {
    const stairName = getStairGroupName(u);
    const uFloor = uNode?.floor;
    const vFloor = vNode?.floor;
    if (uFloor !== undefined && vFloor !== undefined) {
      return `${stairName} (Floor ${uFloor} → Floor ${vFloor})`;
    }
    return stairName;
  }
  const uLabel = getNodeLabel(u, graph);
  const vLabel = getNodeLabel(v, graph);
  if (uLabel === vLabel) {
    return uLabel;
  }
  if (uNode?.type === 'corridor' && vNode?.type === 'corridor') {
    const floor = uNode.floor ?? vNode.floor;
    return `Floor ${floor} Corridor`;
  }
  if (uNode?.type === 'door' && vNode?.type === 'corridor') {
    return vLabel;
  }
  if (vNode?.type === 'door' && uNode?.type === 'corridor') {
    return uLabel;
  }
  return `${uLabel} → ${vLabel}`;
}

function computeEdgeCost(
  edge: NetworkXEdge,
  effectiveState: EdgeState
): number {
  const speed = edge.type === 'stair' ? STAIR_SPEED_MPS : WALKING_SPEED_MPS;
  const baseSeconds =
    typeof edge.travel_time_s === 'number' && edge.travel_time_s > 0
      ? edge.travel_time_s
      : edge.length / speed;
  if (effectiveState === 'uncertain') {
    return baseSeconds * UNCERTAIN_PENALTY;
  }
  return baseSeconds;
}

function getEffectiveEdgeState(
  edge: NetworkXEdge,
  edgeOverrides: Record<string, EdgeState>
): EdgeState {
  const fwd = `${edge.source}->${edge.target}`;
  const rev = `${edge.target}->${edge.source}`;
  return edgeOverrides[fwd] ?? edgeOverrides[rev] ?? edge.state;
}

function buildMultiFloorSteps(
  graph: NetworkXGraph,
  nodeMap: Map<string, NetworkXNode>,
  edgeMap: Map<string, { edge: NetworkXEdge; state: EdgeState }>,
  path: string[],
  targetExitLabel: string
): { steps: string[]; usesUncertainEdge: boolean } {
  const startId = path[0];
  const startNode = nodeMap.get(startId);
  const startFloor = startNode?.floor ?? 0;
  const startLabel = getNodeLabel(startId, graph);

  const steps: string[] = [];

  // Step 1: Depart starting room or corridor
  if (startNode?.type === 'corridor') {
    if (startFloor === 0) {
      steps.push(`Proceed along ${startLabel} toward ${targetExitLabel}.`);
    } else {
      steps.push(
        `Proceed along ${startLabel} toward the assigned staircase.`
      );
    }
  } else if (startFloor === 0) {
    steps.push(`Exit ${startLabel} (Floor 0) into the main ground lobby.`);
  } else {
    steps.push(
      `Exit ${startLabel} (Floor ${startFloor}) into the main corridor.`
    );
  }

  // Collect uncertain segments and group contiguous stair flights
  let usesUncertainEdge = false;
  const uncertainLabels: string[] = [];

  interface StairFlight {
    stairName: string;
    fromFloor: number;
    toFloor: number;
  }
  const stairFlights: StairFlight[] = [];

  for (let i = 0; i < path.length - 1; i++) {
    const u = path[i];
    const v = path[i + 1];
    const entry = edgeMap.get(`${u}->${v}`);
    if (!entry) {
      continue;
    }

    if (entry.state === 'uncertain') {
      usesUncertainEdge = true;
      const segDesc = formatUncertainPassageLabel(
        entry.edge,
        u,
        v,
        nodeMap,
        graph
      );
      if (!uncertainLabels.includes(segDesc)) {
        uncertainLabels.push(segDesc);
      }
    }

    if (entry.edge.type === 'stair') {
      const fromFloor = nodeMap.get(u)?.floor ?? startFloor;
      const toFloor = nodeMap.get(v)?.floor ?? 0;
      const stairName = getStairGroupName(u);
      const prev = stairFlights[stairFlights.length - 1];
      if (
        prev &&
        prev.stairName === stairName &&
        prev.toFloor === fromFloor
      ) {
        prev.toFloor = toFloor;
      } else {
        stairFlights.push({ stairName, fromFloor, toFloor });
      }
    }
  }

  if (uncertainLabels.length > 0) {
    steps.push(
      `Proceed with caution through the uncertain passage: ${uncertainLabels.join(', ')}.`
    );
  }

  stairFlights.forEach((flight) => {
    const floorDiff = Math.abs(flight.fromFloor - flight.toFloor);
    const direction = flight.toFloor < flight.fromFloor ? 'down' : 'up';
    const floorWord = floorDiff === 1 ? '1 floor' : `${floorDiff} floors`;
    steps.push(
      `Take ${flight.stairName} ${direction} ${floorWord} (Floor ${flight.fromFloor} → Floor ${flight.toFloor}).`
    );
  });

  // Final egress step on Ground Floor (or exit floor)
  const exitId = path[path.length - 1];
  const exitFloor = nodeMap.get(exitId)?.floor ?? 0;
  steps.push(
    `Exit the building on Floor ${exitFloor} via ${targetExitLabel}.`
  );

  return { steps, usesUncertainEdge };
}

export function computeReverseDijkstra(
  graph: NetworkXGraph,
  startNodeId: string,
  edgeOverrides: Record<string, EdgeState>,
  allowStaffAccess = false
): RouteResult {
  const nodeMap = new Map<string, NetworkXNode>();
  const reverseAdj: Record<
    string,
    { prevNode: string; cost: number; state: EdgeState }[]
  > = {};

  graph.nodes.forEach((n) => {
    nodeMap.set(n.id, n);
    reverseAdj[n.id] = [];
  });

  const edgeMap = new Map<string, { edge: NetworkXEdge; state: EdgeState }>();

  graph.edges.forEach((edge) => {
    if (edge.type === 'elevator' || edge.emergency_use === false) {
      return;
    }
    if (!allowStaffAccess && edge.access === 'staff_only') {
      return;
    }

    const effectiveState = getEffectiveEdgeState(edge, edgeOverrides);
    if (effectiveState === 'blocked') {
      return;
    }

    edgeMap.set(`${edge.source}->${edge.target}`, {
      edge,
      state: effectiveState,
    });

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
      }
    }
  }

  if (
    dist[startNodeId] === undefined ||
    dist[startNodeId] === Infinity ||
    !exitOwner[startNodeId]
  ) {
    const startExists = nodeMap.has(startNodeId);
    return {
      nodeIds: startExists ? [startNodeId] : [],
      targetExitId: '',
      targetExitLabel: startExists ? 'Safe Refuge Area' : 'Location Unknown',
      estimatedSeconds: 0,
      mode: 'OFFLINE_REVERSE_DIJKSTRA',
      unreachable: true,
      usesUncertainEdge: false,
      steps: startExists
        ? [
            'No passable route to an open exit was found from your location.',
            'Stay away from windows and wait near a structural column for assistance.',
          ]
        : [
            `Detected location ${getNodeLabel(startNodeId, graph)} is outside the M Block navigation graph.`,
            'Follow building exit signs to the nearest safe staircase.',
          ],
    };
  }

  const path: string[] = [];
  let cursor: string | null = startNodeId;
  while (cursor) {
    path.push(cursor);
    cursor = nextHop[cursor];
  }

  const targetExitId = exitOwner[startNodeId];
  const targetExitLabel = getNodeLabel(targetExitId, graph);
  if (dist[startNodeId] === 0 && path.length === 1) {
    return {
      nodeIds: path,
      targetExitId,
      targetExitLabel,
      estimatedSeconds: 0,
      mode: 'OFFLINE_REVERSE_DIJKSTRA',
      unreachable: false,
      usesUncertainEdge: false,
      steps: ['You are already at an exit.'],
    };
  }
  const { steps, usesUncertainEdge } = buildMultiFloorSteps(
    graph,
    nodeMap,
    edgeMap,
    path,
    targetExitLabel
  );

  // The uncertain penalty steers the route but is not real walking time.
  let walkingSeconds = 0;
  for (let i = 0; i < path.length - 1; i += 1) {
    const entry = edgeMap.get(`${path[i]}->${path[i + 1]}`);
    if (entry) {
      walkingSeconds += computeEdgeCost(entry.edge, 'normal');
    }
  }

  return {
    nodeIds: path,
    targetExitId,
    targetExitLabel,
    estimatedSeconds: Math.max(1, Math.round(walkingSeconds)),
    mode: 'OFFLINE_REVERSE_DIJKSTRA',
    unreachable: false,
    usesUncertainEdge,
    steps,
  };
}
