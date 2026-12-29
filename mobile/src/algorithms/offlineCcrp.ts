import {
  CORRIDOR_NODE_BY_FLOOR,
  EdgeState,
  NetworkXEdge,
  NetworkXGraph,
  NetworkXNode,
  RouteResult,
} from '../types/evacuation';
import {
  computeReverseDijkstra,
  formatUncertainPassageLabel,
  getNodeLabel,
} from './reverseDijkstra';

export const UNCERTAIN_PENALTY = 5;
export const HORIZON_S = 5000;
export const EPS = 1e-9;
export const VIRTUAL_PROBE_PEOPLE = 1e-5;

const WALKING_SPEED_MPS = 1.2;
const STAIR_SPEED_MPS = 0.6;

export interface OfflineCcrpSummary {
  lastSeconds: number;
  meanSeconds: number;
  perExit: Record<string, number>;
  totalEvacuees: number;
  computationTimeMs: number;
}

export interface OfflineCcrpPlan {
  summary: OfflineCcrpSummary;
  routesByRoom: Record<string, RouteResult>;
}

interface RoutableEdge {
  edgeIdx: number;
  fromIdx: number;
  toIdx: number;
  tt: number;
  /** Part of `tt` that only steers routing away from uncertain passages. */
  penaltyS: number;
  cap: number;
  state: EdgeState;
  rawEdge: NetworkXEdge;
}

interface CcrpLeg {
  edgeIdx: number;
  fromIdx: number;
  toIdx: number;
  dep: number;
}

interface CcrpGroup {
  sourceId: string;
  exitId: string;
  people: number;
  arrivalS: number;
  /** Uncertain penalty inside `arrivalS`, which is not real walking time. */
  penaltyS: number;
  path: string[];
}

interface PathAggregate {
  path: string[];
  totalQ: number;
  minArr: number;
}

/**
 * Compact numeric binary min-heap matching Python heapq's (arrival_time, node_id)
 * lexicographic ordering via precomputed node lexRank indices.
 */
class MinHeap {
  private times: number[] = [];
  private nodes: number[] = [];
  private count = 0;
  private readonly lexRank: Int32Array;

  constructor(lexRank: Int32Array) {
    this.lexRank = lexRank;
  }

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  private less(i: number, j: number): boolean {
    const ti = this.times[i];
    const tj = this.times[j];
    if (ti !== tj) {
      return ti < tj;
    }
    return this.lexRank[this.nodes[i]] < this.lexRank[this.nodes[j]];
  }

  push(time: number, nodeIdx: number): void {
    let idx = this.count;
    this.count += 1;
    this.times[idx] = time;
    this.nodes[idx] = nodeIdx;

    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!this.less(idx, parent)) {
        break;
      }
      const tmpT = this.times[parent];
      const tmpN = this.nodes[parent];
      this.times[parent] = this.times[idx];
      this.nodes[parent] = this.nodes[idx];
      this.times[idx] = tmpT;
      this.nodes[idx] = tmpN;
      idx = parent;
    }
  }

  pop(out: { time: number; nodeIdx: number }): boolean {
    if (this.count === 0) {
      return false;
    }
    out.time = this.times[0];
    out.nodeIdx = this.nodes[0];

    this.count -= 1;
    if (this.count > 0) {
      this.times[0] = this.times[this.count];
      this.nodes[0] = this.nodes[this.count];

      let idx = 0;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;

        if (left < this.count && this.less(left, smallest)) {
          smallest = left;
        }
        if (right < this.count && this.less(right, smallest)) {
          smallest = right;
        }
        if (smallest === idx) {
          break;
        }
        const tmpT = this.times[idx];
        const tmpN = this.nodes[idx];
        this.times[idx] = this.times[smallest];
        this.nodes[idx] = this.nodes[smallest];
        this.times[smallest] = tmpT;
        this.nodes[smallest] = tmpN;
        idx = smallest;
      }
    }
    return true;
  }
}

function nowMs(): number {
  const perf = (
    globalThis as { performance?: { now?: () => number } }
  ).performance;
  if (perf && typeof perf.now === 'function') {
    return perf.now();
  }
  return Date.now();
}

function getEffectiveEdgeState(
  edge: NetworkXEdge,
  edgeOverrides: Record<string, EdgeState>
): EdgeState {
  const fwd = `${edge.source}->${edge.target}`;
  const rev = `${edge.target}->${edge.source}`;
  return edgeOverrides[fwd] ?? edgeOverrides[rev] ?? edge.state ?? 'normal';
}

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

  let usesUncertainEdge = false;
  const uncertainLabels: string[] = [];

  interface StairFlight {
    stairName: string;
    fromFloor: number;
    toFloor: number;
  }
  const stairFlights: StairFlight[] = [];

  for (let i = 0; i < path.length - 1; i += 1) {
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

  const exitId = path[path.length - 1];
  const exitFloor = nodeMap.get(exitId)?.floor ?? 0;
  steps.push(
    `Exit the building on Floor ${exitFloor} via ${targetExitLabel}.`
  );

  return { steps, usesUncertainEdge };
}

function makeUnreachableCcrpRoute(
  graph: NetworkXGraph,
  nodeMap: Map<string, NetworkXNode>,
  roomId: string
): RouteResult {
  const startExists = nodeMap.has(roomId);
  return {
    nodeIds: startExists ? [roomId] : [],
    targetExitId: '',
    targetExitLabel: startExists ? 'Safe Refuge Area' : 'Location Unknown',
    estimatedSeconds: 0,
    mode: 'OFFLINE_CCRP',
    unreachable: true,
    usesUncertainEdge: false,
    steps: startExists
      ? [
          'No passable route to an open exit was found from your location.',
          'Stay away from windows and wait near a structural column for assistance.',
        ]
      : [
          `Detected location ${getNodeLabel(roomId, graph)} is outside the M Block navigation graph.`,
          'Follow building exit signs to the nearest safe staircase.',
        ],
  };
}

/**
 * Pure TypeScript port of routing/ccrp.py (Lu, George & Shekhar, 2005).
 * Runs fully on-device (Hermes / V8 compatible, zero external libraries).
 */
export function computeOfflineCcrpPlan(
  graph: NetworkXGraph,
  roomOccupancyCounts: Record<string, number>,
  edgeOverrides: Record<string, EdgeState>,
  allowStaffAccess = false
): OfflineCcrpPlan {
  const startTimeMs = nowMs();

  const numNodes = graph.nodes.length;
  const nodeMap = new Map<string, NetworkXNode>();
  const nodeIndexById = new Map<string, number>();
  const nodeIds: string[] = new Array(numNodes);
  const isExit = new Uint8Array(numNodes);
  const exitIndices: number[] = [];

  for (let i = 0; i < numNodes; i += 1) {
    const node = graph.nodes[i];
    nodeMap.set(node.id, node);
    nodeIndexById.set(node.id, i);
    nodeIds[i] = node.id;
    if (node.type === 'exit') {
      isExit[i] = 1;
      exitIndices.push(i);
    }
  }

  // Precompute lexicographic rank of node IDs so MinHeap matches Python heapq tuple tie-breaking
  const sortedIndices = Array.from({ length: numNodes }, (_, i) => i).sort(
    (a, b) => (nodeIds[a] < nodeIds[b] ? -1 : nodeIds[a] > nodeIds[b] ? 1 : 0)
  );
  const lexRank = new Int32Array(numNodes);
  for (let rank = 0; rank < numNodes; rank += 1) {
    lexRank[sortedIndices[rank]] = rank;
  }

  // 1. Apply context filtering (matches routing/ccrp.py apply_context)
  const adj: RoutableEdge[][] = Array.from({ length: numNodes }, () => []);
  const reverseAdj: number[][] = Array.from({ length: numNodes }, () => []);
  const edgeMap = new Map<string, { edge: NetworkXEdge; state: EdgeState }>();
  const edgeCaps: number[] = [];
  const routableEdges: RoutableEdge[] = [];
  const edgeKeyToIdx = new Map<string, number>();

  for (let i = 0; i < graph.edges.length; i += 1) {
    const edge = graph.edges[i];
    if (edge.type === 'elevator' || edge.emergency_use === false) {
      continue;
    }
    if (!allowStaffAccess && edge.access === 'staff_only') {
      continue;
    }

    const effectiveState = getEffectiveEdgeState(edge, edgeOverrides);
    if (effectiveState === 'blocked') {
      continue;
    }

    const fromIdx = nodeIndexById.get(edge.source);
    const toIdx = nodeIndexById.get(edge.target);
    if (fromIdx === undefined || toIdx === undefined) {
      continue;
    }

    const speed = edge.type === 'stair' ? STAIR_SPEED_MPS : WALKING_SPEED_MPS;
    const baseTt =
      typeof edge.travel_time_s === 'number' && edge.travel_time_s > 0
        ? edge.travel_time_s
        : edge.length / speed;
    const tt =
      effectiveState === 'uncertain' ? baseTt * UNCERTAIN_PENALTY : baseTt;
    const cap =
      typeof edge.flow_capacity === 'number' && edge.flow_capacity > 0
        ? edge.flow_capacity
        : 1.0;

    const dirKey = `${edge.source}->${edge.target}`;
    edgeMap.set(dirKey, { edge, state: effectiveState });

    const existingEdgeIdx = edgeKeyToIdx.get(dirKey);
    if (existingEdgeIdx !== undefined) {
      const existing = routableEdges[existingEdgeIdx];
      existing.tt = tt;
      existing.penaltyS = tt - baseTt;
      existing.cap = cap;
      existing.state = effectiveState;
      existing.rawEdge = edge;
      edgeCaps[existingEdgeIdx] = cap;
    } else {
      const edgeIdx = routableEdges.length;
      const routable: RoutableEdge = {
        edgeIdx,
        fromIdx,
        toIdx,
        tt,
        penaltyS: tt - baseTt,
        cap,
        state: effectiveState,
        rawEdge: edge,
      };
      routableEdges.push(routable);
      edgeCaps.push(cap);
      edgeKeyToIdx.set(dirKey, edgeIdx);
      adj[fromIdx].push(routable);
      reverseAdj[toIdx].push(fromIdx);
    }
  }

  // 2. Reachability pre-check via reverse BFS from all exits (never throws)
  const reachable = new Uint8Array(numNodes);
  const bfsQueue: number[] = [];
  for (let i = 0; i < exitIndices.length; i += 1) {
    const exIdx = exitIndices[i];
    if (reachable[exIdx] === 0) {
      reachable[exIdx] = 1;
      bfsQueue.push(exIdx);
    }
  }
  let head = 0;
  while (head < bfsQueue.length) {
    const cur = bfsQueue[head];
    head += 1;
    const prevList = reverseAdj[cur];
    for (let i = 0; i < prevList.length; i += 1) {
      const prevIdx = prevList[i];
      if (reachable[prevIdx] === 0) {
        reachable[prevIdx] = 1;
        bfsQueue.push(prevIdx);
      }
    }
  }

  // 3. Partition occupied nodes into reachable CCRP sources vs unreachable rooms
  const routesByRoom: Record<string, RouteResult> = {};
  const remaining = new Float64Array(numNodes);
  const activeSourceIndices: number[] = [];
  const activeSourceSet = new Set<number>();
  let totalEvacuees = 0;

  const occEntries = Object.entries(roomOccupancyCounts);
  for (let i = 0; i < occEntries.length; i += 1) {
    const [roomId, rawCount] = occEntries[i];
    const count = Number(rawCount);
    if (!Number.isFinite(count) || count <= 0) {
      continue;
    }
    const idx = nodeIndexById.get(roomId);
    if (idx === undefined || isExit[idx] === 1) {
      continue;
    }
    totalEvacuees += count;
    if (reachable[idx] === 1) {
      remaining[idx] = count;
      if (!activeSourceSet.has(idx)) {
        activeSourceSet.add(idx);
        activeSourceIndices.push(idx);
      }
    } else {
      routesByRoom[roomId] = makeUnreachableCcrpRoute(graph, nodeMap, roomId);
    }
  }

  // Zero-Mass Virtual Probes for canonical floor corridors and empty classrooms
  // so they receive queue-aware CCRP routes without distorting building capacity or totals.
  const virtualProbeSet = new Set<string>();
  const virtualProbeCandidateIndices: number[] = [];
  const seenProbeCandidate = new Set<number>();

  // 1. Canonical floor corridor nodes present in the graph (c0_2, c1_3, c2_3, c3_3, KOR, c5_3)
  const canonicalCorridors = Object.values(CORRIDOR_NODE_BY_FLOOR);
  for (let i = 0; i < canonicalCorridors.length; i += 1) {
    const corridorId = canonicalCorridors[i];
    const idx = nodeIndexById.get(corridorId);
    if (
      idx !== undefined &&
      isExit[idx] === 0 &&
      !activeSourceSet.has(idx) &&
      !seenProbeCandidate.has(idx)
    ) {
      seenProbeCandidate.add(idx);
      virtualProbeCandidateIndices.push(idx);
    }
  }

  // 2. Empty classrooms (node.type === 'room' with count === 0 / undefined)
  for (let i = 0; i < numNodes; i += 1) {
    const node = graph.nodes[i];
    if (node.type !== 'room' || isExit[i] === 1) {
      continue;
    }
    const rawCount = roomOccupancyCounts[node.id];
    const count = Number(rawCount);
    if (Number.isFinite(count) && count > 0) {
      continue;
    }
    if (!activeSourceSet.has(i) && !seenProbeCandidate.has(i)) {
      seenProbeCandidate.add(i);
      virtualProbeCandidateIndices.push(i);
    }
  }

  for (let i = 0; i < virtualProbeCandidateIndices.length; i += 1) {
    const idx = virtualProbeCandidateIndices[i];
    const nodeId = nodeIds[idx];
    if (reachable[idx] === 1) {
      virtualProbeSet.add(nodeId);
      remaining[idx] = VIRTUAL_PROBE_PEOPLE;
      activeSourceSet.add(idx);
      activeSourceIndices.push(idx);
    } else if (!routesByRoom[nodeId]) {
      routesByRoom[nodeId] = makeUnreachableCcrpRoute(graph, nodeMap, nodeId);
    }
  }

  // 4. Per-edge integer-indexed reservation table (zero string keys)
  const numEdges = routableEdges.length;
  const usedByEdge: Map<number, number>[] = Array.from(
    { length: numEdges },
    () => new Map<number, number>()
  );

  const avail = (edgeIdx: number, t: number): number => {
    const used = usedByEdge[edgeIdx].get(t) ?? 0;
    return edgeCaps[edgeIdx] - used;
  };

  const earliestDep = (edgeIdx: number, startT: number): number => {
    const edgeUsed = usedByEdge[edgeIdx];
    const cap = edgeCaps[edgeIdx];
    if (edgeUsed.size === 0) {
      return startT < HORIZON_S && cap > EPS ? startT : -1;
    }
    let t = startT;
    while (t < HORIZON_S) {
      const used = edgeUsed.get(t) ?? 0;
      if (cap - used > EPS) {
        return t;
      }
      t += 1;
    }
    return -1;
  };

  const reserve = (legs: CcrpLeg[], q: number): void => {
    for (let i = 0; i < legs.length; i += 1) {
      const leg = legs[i];
      const edgeUsed = usedByEdge[leg.edgeIdx];
      edgeUsed.set(leg.dep, (edgeUsed.get(leg.dep) ?? 0) + q);
    }
  };

  // Reusable Dijkstra buffers for earliestArrival
  const best = new Float64Array(numNodes);
  const parentNode = new Int32Array(numNodes);
  const parentEdge = new Int32Array(numNodes);
  const parentDep = new Float64Array(numNodes);
  const heap = new MinHeap(lexRank);
  const popped = { time: 0, nodeIdx: 0 };

  const earliestArrival = (
    sources: number[]
  ): { arrivalS: number; sourceIdx: number; legs: CcrpLeg[] } | null => {
    best.fill(Infinity);
    parentNode.fill(-1);
    heap.clear();

    for (let i = 0; i < sources.length; i += 1) {
      const sIdx = sources[i];
      best[sIdx] = 0;
      heap.push(0, sIdx);
    }

    while (heap.pop(popped)) {
      const a = popped.time;
      const u = popped.nodeIdx;
      if (a > best[u]) {
        continue;
      }
      if (isExit[u] === 1) {
        const revLegs: CcrpLeg[] = [];
        let cur = u;
        while (parentNode[cur] !== -1) {
          const p = parentNode[cur];
          revLegs.push({
            edgeIdx: parentEdge[cur],
            fromIdx: p,
            toIdx: cur,
            dep: parentDep[cur],
          });
          cur = p;
        }
        revLegs.reverse();
        return { arrivalS: a, sourceIdx: cur, legs: revLegs };
      }

      const outEdges = adj[u];
      for (let i = 0; i < outEdges.length; i += 1) {
        const e = outEdges[i];
        const dep = earliestDep(e.edgeIdx, a);
        if (dep < 0) {
          continue;
        }
        const arr = dep + e.tt;
        if (arr < best[e.toIdx]) {
          best[e.toIdx] = arr;
          parentNode[e.toIdx] = u;
          parentEdge[e.toIdx] = e.edgeIdx;
          parentDep[e.toIdx] = dep;
          heap.push(arr, e.toIdx);
        }
      }
    }

    return null;
  };

  // 5. Wave reservation loop (matches routing/ccrp.py run(method="ccrp"))
  const groups: CcrpGroup[] = [];
  let currentSources = activeSourceIndices;

  while (currentSources.length > 0) {
    const found = earliestArrival(currentSources);
    if (!found) {
      // Capacity horizon exhausted for remaining sources — stop safely without throwing
      break;
    }

    const { arrivalS, sourceIdx, legs } = found;
    if (isExit[sourceIdx] === 1 || legs.length === 0) {
      const q = remaining[sourceIdx];
      remaining[sourceIdx] = 0;
      const srcId = nodeIds[sourceIdx];
      groups.push({
        sourceId: srcId,
        exitId: srcId,
        people: q,
        arrivalS: 0,
        penaltyS: 0,
        path: [srcId],
      });
    } else {
      let q = remaining[sourceIdx];
      for (let i = 0; i < legs.length; i += 1) {
        const legAvail = avail(legs[i].edgeIdx, legs[i].dep);
        if (legAvail < q) {
          q = legAvail;
        }
      }
      if (q <= EPS) {
        break;
      }

      reserve(legs, q);
      remaining[sourceIdx] -= q;

      const path: string[] = new Array(legs.length + 1);
      path[0] = nodeIds[legs[0].fromIdx];
      let penaltyS = 0;
      for (let i = 0; i < legs.length; i += 1) {
        path[i + 1] = nodeIds[legs[i].toIdx];
        penaltyS += routableEdges[legs[i].edgeIdx].penaltyS;
      }

      groups.push({
        sourceId: nodeIds[sourceIdx],
        exitId: path[path.length - 1],
        people: q,
        arrivalS,
        penaltyS,
        path,
      });
    }

    if (remaining[sourceIdx] <= EPS) {
      const nextSources: number[] = [];
      for (let i = 0; i < currentSources.length; i += 1) {
        const sIdx = currentSources[i];
        if (remaining[sIdx] > EPS) {
          nextSources.push(sIdx);
        }
      }
      currentSources = nextSources;
    }
  }

  // 6. Summarize CCRP waves per source room (exact match to backend/main.py)
  const roomGroups = new Map<string, CcrpGroup[]>();
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    const list = roomGroups.get(g.sourceId);
    if (list) {
      list.push(g);
    } else {
      roomGroups.set(g.sourceId, [g]);
    }
  }

  roomGroups.forEach((waves, roomId) => {
    const pathTotals = new Map<string, PathAggregate>();
    let totalQ = 0;
    let weightedArrival = 0;

    for (let i = 0; i < waves.length; i += 1) {
      const w = waves[i];
      const key = w.path.join('\0');
      const existing = pathTotals.get(key);
      if (existing) {
        existing.totalQ += w.people;
        if (w.arrivalS < existing.minArr) {
          existing.minArr = w.arrivalS;
        }
      } else {
        pathTotals.set(key, {
          path: w.path,
          totalQ: w.people,
          minArr: w.arrivalS,
        });
      }
      totalQ += w.people;
      weightedArrival += w.people * (w.arrivalS - w.penaltyS);
    }

    let bestAggregate: PathAggregate | null = null;
    pathTotals.forEach((agg) => {
      if (
        !bestAggregate ||
        agg.totalQ > bestAggregate.totalQ ||
        (agg.totalQ === bestAggregate.totalQ &&
          agg.minArr < bestAggregate.minArr)
      ) {
        bestAggregate = agg;
      }
    });

    if (!bestAggregate || totalQ <= EPS) {
      return;
    }

    const dominantPath = (bestAggregate as PathAggregate).path;
    const targetExitId = dominantPath[dominantPath.length - 1];
    const targetExitLabel = getNodeLabel(targetExitId, graph);
    const { steps, usesUncertainEdge } = buildMultiFloorSteps(
      graph,
      nodeMap,
      edgeMap,
      dominantPath,
      targetExitLabel
    );

    routesByRoom[roomId] = {
      nodeIds: dominantPath,
      targetExitId,
      targetExitLabel,
      estimatedSeconds: Math.max(1, Math.round(weightedArrival / totalQ)),
      mode: 'OFFLINE_CCRP',
      steps,
      unreachable: false,
      usesUncertainEdge,
    };
  });

  // 7. Building-wide CCRP summary (matches routing/ccrp.py summarize)
  let lastSeconds = 0;
  let totalRouted = 0;
  let weightedTotal = 0;
  const perExit: Record<string, number> = {};

  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (virtualProbeSet.has(g.sourceId)) {
      continue;
    }
    if (g.arrivalS > lastSeconds) {
      lastSeconds = g.arrivalS;
    }
    totalRouted += g.people;
    weightedTotal += g.people * g.arrivalS;
    perExit[g.exitId] = (perExit[g.exitId] ?? 0) + g.people;
  }

  const meanSeconds = totalRouted > EPS ? weightedTotal / totalRouted : 0;
  const computationTimeMs = Math.round((nowMs() - startTimeMs) * 100) / 100;

  return {
    summary: {
      lastSeconds,
      meanSeconds,
      perExit,
      totalEvacuees,
      computationTimeMs,
    },
    routesByRoom,
  };
}

/**
 * Layer-2 fail-safe resolver: returns the precomputed on-device CCRP route if available,
 * otherwise safely falls back to Reverse Dijkstra (handles empty rooms, corridors,
 * exit nodes with 0s, unknown locations, or capacity horizon overflow).
 */
export function resolveOfflineCcrpRoute(
  plan: OfflineCcrpPlan | null,
  graph: NetworkXGraph,
  startNodeId: string,
  edgeOverrides: Record<string, EdgeState>,
  allowStaffAccess = false
): RouteResult {
  const planned = plan?.routesByRoom[startNodeId];
  if (planned) {
    return planned;
  }
  return computeReverseDijkstra(
    graph,
    startNodeId,
    edgeOverrides,
    allowStaffAccess
  );
}
