import { Platform } from 'react-native';
import { EdgeState, RouteResult } from '../types/evacuation';
import {
  getCurrentAcademicContext,
  isOutsideClassHours,
} from './offlineOccupancyService';

export type PresenceSource =
  | 'on-device-ble'
  | 'manual-override'
  | 'server-ml'
  | 'manual-fallback';

export type UserRole = 'student' | 'staff';
export type OccupancyMode = 'hybrid' | 'live_only' | 'ml_only';

export interface PresenceResponse {
  status: string;
  frozen: boolean;
  user_id: string;
  room_id: string;
  previous_room_id: string | null;
  moved: boolean;
  source: PresenceSource;
  used_chunks: number | null;
  updated_at: number;
  room_active_count: number;
  total_active_users: number;
}

export interface HazardVoteCounts {
  normal: number;
  uncertain: number;
  blocked: number;
  total: number;
}

export interface HazardVoteResponse {
  status: string;
  edge: [string, string];
  reported_edge: [string, string];
  user_id: string;
  user_vote: EdgeState;
  previous_user_vote: EdgeState | null;
  effective_state: EdgeState;
  votes: HazardVoteCounts;
  quorum: {
    min_block_votes: number;
    block_ratio: number;
    min_ratio_votes: number;
    active_users: number;
  };
}

export interface HazardItem {
  edge: [string, string];
  effective_state: EdgeState;
  votes: HazardVoteCounts;
}

export interface HazardsResponse {
  active_users: number;
  active_hazards_count: number;
  hazards: HazardItem[];
}

export interface CentralOccupancySummary {
  lastSeconds: number;
  meanSeconds: number;
  perExit: Record<string, number>;
  totalEvacuees: number;
  routedEvacuees: number;
  unreachableRooms: string[];
  frozen: boolean;
  occupancyMode: OccupancyMode | string;
  computationTimeMs: number;
}

export interface CentralRouteResponse {
  roomId: string;
  route: RouteResult;
  hazards: Record<string, EdgeState>;
  edgeStates: Record<string, EdgeState>;
  occupancySummary: CentralOccupancySummary;
}

export interface FreezeResponse {
  status: string;
  frozen: boolean;
  frozen_at: number;
  snapshot?: {
    total_occupancy?: number;
    live_active_users?: number;
    mode?: string;
  };
}

export interface BackendHealthResponse {
  status: string;
  active_users: number;
  frozen: boolean;
  frozen_at: number | null;
  active_hazards_count: number;
  active_hazards: HazardItem[];
  graph: {
    path: string;
    building: string;
    rooms_count: number;
    exits: string[];
  };
  occupancy_bundle_path: string;
}

export interface FetchRouteOptions {
  term?: string;
  day?: number;
  slot?: string;
  year?: number;
  alpha?: number;
  mode?: OccupancyMode;
  method?: 'ccrp' | 'dijkstra';
}

export const DEFAULT_BACKEND_URL =
  Platform.OS === 'ios' ? 'http://localhost:8000' : 'http://10.0.2.2:8000';
const REQUEST_TIMEOUT_MS = 6000;
const HEALTH_TIMEOUT_MS = 2500;

let backendBaseUrl = DEFAULT_BACKEND_URL;
let cachedDeviceUserId: string | null = null;

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return DEFAULT_BACKEND_URL;
  }
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  return withScheme
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '');
}

export function getBackendBaseUrl(): string {
  return backendBaseUrl;
}

export function setBackendBaseUrl(url: string): string {
  backendBaseUrl = normalizeBaseUrl(url);
  return backendBaseUrl;
}

/**
 * Persists or restores a previously saved device/user ID so Waze-style hazard
 * quorum voting keeps the same unique identity across app restarts.
 */
export function setDeviceUserId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) {
    return getDeviceUserId();
  }
  cachedDeviceUserId = trimmed;
  return cachedDeviceUserId;
}

/**
 * Stable per-device user ID (e.g., `android_x7k9m2` or `ios_x7k9m2`) used for
 * presence deduplication and one-vote-per-user hazard quorum voting.
 */
export function getDeviceUserId(): string {
  if (cachedDeviceUserId) {
    return cachedDeviceUserId;
  }
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  const prefix = Platform.OS === 'ios' ? 'ios' : 'android';
  cachedDeviceUserId = `${prefix}_${suffix}`;
  return cachedDeviceUserId;
}

/** `status` is null when the server could not be reached. */
async function request<T>(
  path: string,
  init?: RequestInit,
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<{ status: number | null; data: T | null }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `${backendBaseUrl}${path}`;
    const response = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init?.body === undefined ? { 'Cache-Control': 'no-cache' } : {}),
        ...(init?.body !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      return { status: response.status, data: null };
    }

    return { status: response.status, data: (await response.json()) as T };
  } catch {
    return { status: null, data: null };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
  timeoutMs?: number
): Promise<T | null> {
  return (await request<T>(path, init, timeoutMs)).data;
}

/**
 * Convert backend active_hazards map (`"u<->v": state`) into bidirectional
 * directed edge override keys (`"u->v"` and `"v->u"`) for mobile graph rendering.
 */
export function parseActiveHazardsToEdgeStates(
  activeHazards?: Record<string, EdgeState> | null
): Record<string, EdgeState> {
  const edgeStates: Record<string, EdgeState> = {};
  if (!activeHazards) {
    return edgeStates;
  }

  Object.entries(activeHazards).forEach(([pairKey, state]) => {
    const parts = pairKey.split('<->');
    if (parts.length === 2 && parts[0] && parts[1]) {
      const [u, v] = parts;
      edgeStates[`${u}->${v}`] = state;
      edgeStates[`${v}->${u}`] = state;
    }
  });
  return edgeStates;
}

export async function sendPresence(
  userId: string,
  roomId: string,
  source: PresenceSource,
  usedChunks?: number | null
): Promise<PresenceResponse | null> {
  const body: Record<string, unknown> = {
    user_id: userId,
    room_id: roomId,
    source,
  };
  if (usedChunks !== undefined && usedChunks !== null) {
    body.used_chunks = Math.max(0, Math.round(usedChunks));
  }

  return requestJson<PresenceResponse>('/api/v1/presence', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function reportHazardVote(
  userId: string,
  edgeFrom: string,
  edgeTo: string,
  state: EdgeState
): Promise<HazardVoteResponse | null> {
  return requestJson<HazardVoteResponse>(
    '/api/v1/report-hazard',
    {
      method: 'POST',
      body: JSON.stringify({
        user_id: userId,
        edge_from: edgeFrom,
        edge_to: edgeTo,
        state,
      }),
    },
    HEALTH_TIMEOUT_MS
  );
}

/**
 * Send a vote made without a connection, with the time the user made it.
 * `rejected` means the server will never accept it (unknown passage or bad time).
 */
export async function reportQueuedHazardVote(
  userId: string,
  vote: {
    edgeFrom: string;
    edgeTo: string;
    state: EdgeState;
    reportedAt: number;
  }
): Promise<'sent' | 'rejected' | 'unreachable'> {
  const { status, data } = await request<HazardVoteResponse>(
    '/api/v1/report-hazard',
    {
      method: 'POST',
      body: JSON.stringify({
        user_id: userId,
        edge_from: vote.edgeFrom,
        edge_to: vote.edgeTo,
        state: vote.state,
        reported_at: vote.reportedAt / 1000,
      }),
    },
    HEALTH_TIMEOUT_MS
  );
  if (data) {
    return 'sent';
  }
  return status === 400 || status === 422 ? 'rejected' : 'unreachable';
}

/**
 * Outside class hours only live app users are counted, not the class forecast.
 * A day or slot chosen by hand (demo time) keeps the backend's default mode.
 */
function resolveOccupancyMode(
  options?: Pick<FetchRouteOptions, 'day' | 'slot' | 'mode'>
): OccupancyMode | undefined {
  if (options?.mode) {
    return options.mode;
  }
  const usesDeviceClock =
    options?.day === undefined && options?.slot === undefined;
  return usesDeviceClock && isOutsideClassHours() ? 'live_only' : undefined;
}

export async function fetchCentralRoute(
  roomId: string,
  role: UserRole = 'student',
  options?: FetchRouteOptions
): Promise<CentralRouteResponse | null> {
  const ctx = getCurrentAcademicContext();
  const params: string[] = [
    `role=${encodeURIComponent(role)}`,
    `term=${encodeURIComponent(options?.term ?? ctx.term)}`,
    `day=${encodeURIComponent(String(options?.day ?? ctx.day))}`,
    `slot=${encodeURIComponent(options?.slot ?? ctx.slot)}`,
    `year=${encodeURIComponent(String(options?.year ?? ctx.year))}`,
  ];
  if (options?.alpha !== undefined) {
    params.push(`alpha=${encodeURIComponent(String(options.alpha))}`);
  }
  const mode = resolveOccupancyMode(options);
  if (mode) {
    params.push(`mode=${encodeURIComponent(mode)}`);
  }
  if (options?.method) {
    params.push(`method=${encodeURIComponent(options.method)}`);
  }

  const raw = await requestJson<{
    room_id: string;
    nodeIds: string[];
    targetExitId: string;
    targetExitLabel: string;
    estimatedSeconds: number;
    mode: 'CENTRAL_CCRP' | 'OFFLINE_REVERSE_DIJKSTRA';
    steps: string[];
    unreachable: boolean;
    usesUncertainEdge: boolean;
    computation_time_ms?: number;
    frozen?: boolean;
    occupancy_mode?: string;
    active_hazards?: Record<string, EdgeState>;
    summary?: {
      last_s?: number;
      mean_s?: number;
      per_exit?: Record<string, number>;
      total_evacuees?: number;
      routed_evacuees?: number;
      unreachable_rooms?: string[];
    };
  }>(`/api/v1/route/${encodeURIComponent(roomId)}?${params.join('&')}`, {
    method: 'GET',
  });

  if (!raw || !Array.isArray(raw.nodeIds) || !Array.isArray(raw.steps)) {
    return null;
  }

  const hazards = raw.active_hazards ?? {};
  const edgeStates = parseActiveHazardsToEdgeStates(hazards);

  const route: RouteResult = {
    nodeIds: raw.nodeIds,
    targetExitId: raw.targetExitId ?? '',
    targetExitLabel: raw.targetExitLabel ?? '',
    estimatedSeconds: Number(raw.estimatedSeconds ?? 0),
    mode: raw.mode === 'OFFLINE_REVERSE_DIJKSTRA' ? 'OFFLINE_REVERSE_DIJKSTRA' : 'CENTRAL_CCRP',
    steps: raw.steps,
    unreachable: Boolean(raw.unreachable),
    usesUncertainEdge: Boolean(raw.usesUncertainEdge),
  };

  const occupancySummary: CentralOccupancySummary = {
    lastSeconds: Number(raw.summary?.last_s ?? 0),
    meanSeconds: Number(raw.summary?.mean_s ?? 0),
    perExit: raw.summary?.per_exit ?? {},
    totalEvacuees: Number(raw.summary?.total_evacuees ?? 0),
    routedEvacuees: Number(raw.summary?.routed_evacuees ?? 0),
    unreachableRooms: raw.summary?.unreachable_rooms ?? [],
    frozen: Boolean(raw.frozen),
    occupancyMode: raw.occupancy_mode ?? 'hybrid',
    computationTimeMs: Number(raw.computation_time_ms ?? 0),
  };

  return {
    roomId: raw.room_id ?? roomId,
    route,
    hazards,
    edgeStates,
    occupancySummary,
  };
}

export async function fetchHazards(): Promise<HazardsResponse | null> {
  return requestJson<HazardsResponse>('/api/v1/hazards', {
    method: 'GET',
  });
}

export async function triggerFreeze(
  options?: {
    term?: string;
    day?: number;
    slot?: string;
    year?: number;
    alpha?: number;
    mode?: OccupancyMode;
  }
): Promise<FreezeResponse | null> {
  const ctx = getCurrentAcademicContext();
  const mode = resolveOccupancyMode(options);
  const payload = {
    term: options?.term ?? ctx.term,
    day: options?.day ?? ctx.day,
    slot: options?.slot ?? ctx.slot,
    year: options?.year ?? ctx.year,
    ...(options?.alpha !== undefined ? { alpha: options.alpha } : {}),
    ...(mode ? { mode } : {}),
  };

  return requestJson<FreezeResponse>('/api/v1/freeze', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function checkBackendHealth(): Promise<BackendHealthResponse | null> {
  return requestJson<BackendHealthResponse>(
    '/api/v1/health',
    {
      method: 'GET',
    },
    HEALTH_TIMEOUT_MS
  );
}
