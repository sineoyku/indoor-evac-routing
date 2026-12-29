export type AppMode = 'student' | 'admin';

export interface AuthSession {
  role: AppMode;
  identifier: string;
}

export interface StoredStudentAccount {
  email: string;
  password: string;
}

export type AcademicTermType = 'Güz' | 'Bahar' | 'Yaz';

export interface DemoTimeConfig {
  enabled: boolean;
  year: number;
  term: AcademicTermType;
  day: number;
  slot: string;
}

export const DEMO_YEARS = [2025, 2026, 2027, 2028, 2029, 2030] as const;

export const DEMO_TERMS: readonly AcademicTermType[] = [
  'Güz',
  'Bahar',
  'Yaz',
] as const;

export const DEMO_DAYS: readonly { value: number; shortLabel: string; label: string }[] = [
  { value: 1, shortLabel: 'Mon (1)', label: 'Monday' },
  { value: 2, shortLabel: 'Tue (2)', label: 'Tuesday' },
  { value: 3, shortLabel: 'Wed (3)', label: 'Wednesday' },
  { value: 4, shortLabel: 'Thu (4)', label: 'Thursday' },
  { value: 5, shortLabel: 'Fri (5)', label: 'Friday' },
  { value: 6, shortLabel: 'Sat (6)', label: 'Saturday' },
] as const;

export const DEMO_SLOTS = [
  '08:30',
  '09:25',
  '10:20',
  '11:15',
  '12:10',
  '13:05',
  '14:00',
  '14:55',
  '15:50',
  '16:45',
  '17:40',
  '18:35',
  '19:30',
  '20:30',
] as const;

export type EdgeState = 'normal' | 'uncertain' | 'blocked';

export const BUILDING_FLOORS = [0, 1, 2, 3, 4, 5] as const;
export type BuildingFloor = (typeof BUILDING_FLOORS)[number];

export const ROOMS_BY_FLOOR: Record<BuildingFloor, readonly string[]> = {
  0: ['M01'],
  1: ['M101', 'M102', 'M103', 'M104', 'M105'],
  2: ['M201', 'M202', 'M203', 'M204', 'M205', 'M206'],
  3: ['M301', 'M302', 'M303', 'M304', 'M305', 'M306'],
  4: ['M401', 'M402', 'M403', 'M404', 'M405', 'M406'],
  5: [
    'M501',
    'M502',
    'M503',
    'M504',
    'M505',
    'M506',
    'M507',
    'M508',
    'M509',
    'M510',
    'M511',
  ],
} as const;

export const SELECTABLE_ROOMS = [
  'M01',
  'M101',
  'M102',
  'M103',
  'M104',
  'M105',
  'M201',
  'M202',
  'M203',
  'M204',
  'M205',
  'M206',
  'M301',
  'M302',
  'M303',
  'M304',
  'M305',
  'M306',
  'M401',
  'M402',
  'M403',
  'M404',
  'M405',
  'M406',
  'M501',
  'M502',
  'M503',
  'M504',
  'M505',
  'M506',
  'M507',
  'M508',
  'M509',
  'M510',
  'M511',
] as const;

export const CORRIDOR_NODE_BY_FLOOR: Record<BuildingFloor, string> = {
  0: 'c0_2',
  1: 'c1_3',
  2: 'c2_3',
  3: 'c3_3',
  4: 'KOR',
  5: 'c5_3',
} as const;

const CORRIDOR_NODE_SET = new Set<string>(Object.values(CORRIDOR_NODE_BY_FLOOR));

export function isCorridorNodeId(
  nodeId: string,
  graph?: NetworkXGraph
): boolean {
  if (CORRIDOR_NODE_SET.has(nodeId)) {
    return true;
  }
  if (graph) {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (node?.type === 'corridor') {
      return true;
    }
  }
  return /^c[0-5]_/.test(nodeId) || nodeId === 'KOR';
}

export function getFriendlyLocationName(
  nodeId: string,
  graph?: NetworkXGraph
): string {
  if (isCorridorNodeId(nodeId, graph)) {
    return 'Corridor';
  }
  return nodeId;
}

export function getFloorForRoomId(
  roomId: string,
  graph?: NetworkXGraph
): BuildingFloor {
  if (graph) {
    const node = graph.nodes.find((n) => n.id === roomId);
    if (node && node.floor >= 0 && node.floor <= 5) {
      return node.floor as BuildingFloor;
    }
  }
  if (roomId === 'M01' || roomId.startsWith('EXIT_')) {
    return 0;
  }
  if (roomId === 'KOR') {
    return 4;
  }
  const corridorMatch = roomId.match(/^c([0-5])_/);
  if (corridorMatch) {
    return Number(corridorMatch[1]) as BuildingFloor;
  }
  const match = roomId.match(/^M([1-5])\d\d$/);
  if (match) {
    return Number(match[1]) as BuildingFloor;
  }
  return 1;
}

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
  box?: [number, number, number, number];
  label?: string;
  capacity?: number;
  width?: number;
  access?: string;
  lock?: string;
  egress_free?: boolean;
  emergency_use?: boolean;
}

export interface NetworkXEdge {
  source: string;
  target: string;
  length: number;
  type: GraphEdgeType;
  state: EdgeState;
  width?: number;
  flow_capacity?: number;
  travel_time_s?: number;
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

export interface PassageVoteBreakdown {
  normal: number;
  uncertain: number;
  blocked: number;
  total: number;
}

export interface ReportablePassage {
  id: string;
  title: string;
  subtitle: string;
  studentTitle?: string;
  studentSubtitle?: string;
  floor?: number;
  edgePairs: [string, string][];
  state: EdgeState;
  quorumStatusText?: string;
  votes?: PassageVoteBreakdown;
  userVote?: EdgeState;
}

export type OfflineRoutingMethod = 'ccrp' | 'dijkstra';

export interface RouteResult {
  nodeIds: string[];
  targetExitId: string;
  targetExitLabel: string;
  estimatedSeconds: number;
  mode: 'CENTRAL_CCRP' | 'OFFLINE_CCRP' | 'OFFLINE_REVERSE_DIJKSTRA';
  steps: string[];
  unreachable: boolean;
  usesUncertainEdge: boolean;
}
