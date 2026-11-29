export type EdgeState = 'normal' | 'uncertain' | 'blocked';

export type GraphNodeType =
  | 'room'
  | 'door'
  | 'corridor'
  | 'stair'
  | 'elevator'
  | 'exit';

export type GraphEdgeType = 'door' | 'corridor' | 'stair' | 'elevator';

export interface NetworkXNode {
  id: string;
  x: number;
  y: number;
  type: GraphNodeType;
  floor: number;
  capacity?: number;
  width?: number;
  access?: string;
  lock?: string;
  egress_free?: boolean;
}

export interface NetworkXEdge {
  source: string;
  target: string;
  length: number;
  type: GraphEdgeType;
  state: EdgeState;
  width?: number;
  beacon?: string;
  access?: string;
  emergency_use?: boolean;
  slope_deg?: number;
}

export interface NetworkXGraph {
  directed: boolean;
  multigraph: boolean;
  graph: Record<string, unknown>;
  nodes: NetworkXNode[];
  edges: NetworkXEdge[];
}

export interface ReportablePassage {
  id: string;
  title: string;
  subtitle: string;
  edgePairs: [string, string][];
  state: EdgeState;
}

export interface RouteResult {
  nodeIds: string[];
  targetExitId: string;
  targetExitLabel: string;
  estimatedSeconds: number;
  mode: 'CENTRAL_CCRP' | 'OFFLINE_REVERSE_DIJKSTRA';
  steps: string[];
  unreachable: boolean;
  usesUncertainEdge: boolean;
}