import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AppMode,
  AuthSession,
  EdgeState,
  NetworkXGraph,
  StoredStudentAccount,
} from '../types/evacuation';
import { ADMIN_USERNAME, STUDENT_EMAIL_DOMAIN } from './authService';
import {
  DEFAULT_BACKEND_URL,
  getDeviceUserId,
  setBackendBaseUrl,
  setDeviceUserId,
} from './backendApiService';

export const STORAGE_KEY = 'mblock_evac_state_v1';
export const DEFAULT_ROOM_ID = 'M01';
const QUEUED_VOTES_KEY = 'mblock_evac_queued_votes_v1';
const LEGACY_ADMIN_USERNAME = 'admin123';

export interface PersistedAppState {
  currentRoomId: string;
  isManualLocationOverride: boolean;
  localPairStates: Record<string, EdgeState>;
  userPairVotes: Record<string, EdgeState>;
  backendUrl: string;
  deviceUserId: string;
  activeSession: AuthSession | null;
  registeredStudents: StoredStudentAccount[];
  lastStudentEmailPrefix: string;
  lastAdminUsername: string;
  lastAuthRole: AppMode;
}

/** A passage vote made without a connection, waiting to be sent. */
export interface QueuedVote {
  edgeFrom: string;
  edgeTo: string;
  state: EdgeState;
  /** When the user voted, in milliseconds since the epoch. */
  reportedAt: number;
}

const memoryFallbackStore = new Map<string, string>();
const lastWriteFailedForKey = new Set<string>();
let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite(task: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => {});
  return next;
}

function hasAsyncStorageMethod(
  method: 'getItem' | 'setItem' | 'removeItem'
): boolean {
  return Boolean(AsyncStorage && typeof AsyncStorage[method] === 'function');
}

function isValidEdgeState(value: unknown): value is EdgeState {
  return value === 'normal' || value === 'uncertain' || value === 'blocked';
}

function sanitizeEdgeStateMap(raw: unknown): Record<string, EdgeState> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, EdgeState> = {};
  Object.entries(raw as Record<string, unknown>).forEach(([key, value]) => {
    if (typeof key === 'string' && key.length > 0 && isValidEdgeState(value)) {
      result[key] = value;
    }
  });
  return result;
}

function normalizeAdminUsername(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed === LEGACY_ADMIN_USERNAME) {
    return ADMIN_USERNAME;
  }
  return trimmed;
}

function sanitizeStudentEmailPrefix(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length === 0) {
    return '';
  }
  if (cleaned.endsWith(STUDENT_EMAIL_DOMAIN)) {
    return cleaned.slice(0, -STUDENT_EMAIL_DOMAIN.length);
  }
  return cleaned;
}

function sanitizeAuthRole(raw: unknown): AppMode | null {
  if (raw === 'student' || raw === 'admin') {
    return raw;
  }
  return null;
}

function sanitizeAuthSession(raw: unknown): AuthSession | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  const role = candidate.role;
  const rawIdentifier =
    typeof candidate.identifier === 'string' ? candidate.identifier.trim() : '';

  if (role === 'admin' && rawIdentifier.length > 0) {
    return {
      role: 'admin',
      identifier: normalizeAdminUsername(rawIdentifier),
    };
  }
  if (role === 'student' && rawIdentifier.length > 0) {
    return {
      role: 'student',
      identifier: rawIdentifier.toLowerCase(),
    };
  }
  return null;
}

function sanitizeRegisteredStudents(raw: unknown): StoredStudentAccount[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seenEmails = new Set<string>();
  const sanitized: StoredStudentAccount[] = [];

  raw.forEach((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return;
    }
    const candidate = item as Record<string, unknown>;
    const normalizedEmail =
      typeof candidate.email === 'string'
        ? candidate.email.trim().toLowerCase()
        : '';
    const password =
      typeof candidate.password === 'string' ? candidate.password : '';

    if (
      normalizedEmail.length > 0 &&
      password.length > 0 &&
      !seenEmails.has(normalizedEmail)
    ) {
      seenEmails.add(normalizedEmail);
      sanitized.push({
        email: normalizedEmail,
        password,
      });
    }
  });

  return sanitized;
}

async function readRawString(key: string): Promise<string | null> {
  if (hasAsyncStorageMethod('getItem')) {
    try {
      const value = await AsyncStorage.getItem(key);
      if (value !== null) {
        memoryFallbackStore.set(key, value);
        lastWriteFailedForKey.delete(key);
        return value;
      }
      if (lastWriteFailedForKey.has(key)) {
        return memoryFallbackStore.get(key) ?? null;
      }
      return null;
    } catch {
      return memoryFallbackStore.get(key) ?? null;
    }
  }
  return memoryFallbackStore.get(key) ?? null;
}

async function writeRawString(key: string, value: string): Promise<void> {
  memoryFallbackStore.set(key, value);
  if (hasAsyncStorageMethod('setItem')) {
    try {
      await AsyncStorage.setItem(key, value);
      lastWriteFailedForKey.delete(key);
      return;
    } catch {
      lastWriteFailedForKey.add(key);
      return;
    }
  }
}

/**
 * Loads persisted application state from cross-platform AsyncStorage
 * (Android SharedPreferences/SQLite & iOS disk storage), falling back
 * silently to in-memory storage in Node/test environments without native modules.
 */
export async function loadPersistedAppState(
  graph: NetworkXGraph
): Promise<PersistedAppState> {
  const validNodeIds = new Set(graph.nodes.map((node) => node.id));
  const rawJson = await readRawString(STORAGE_KEY);

  let parsed: Record<string, unknown> | null = null;
  if (rawJson) {
    try {
      const candidate = JSON.parse(rawJson);
      if (
        candidate &&
        typeof candidate === 'object' &&
        !Array.isArray(candidate)
      ) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  }

  const savedRoomId =
    typeof parsed?.currentRoomId === 'string'
      ? parsed.currentRoomId.trim()
      : '';
  const currentRoomId =
    savedRoomId.length > 0 && validNodeIds.has(savedRoomId)
      ? savedRoomId
      : DEFAULT_ROOM_ID;

  const isManualLocationOverride =
    typeof parsed?.isManualLocationOverride === 'boolean'
      ? parsed.isManualLocationOverride
      : false;

  const localPairStates = sanitizeEdgeStateMap(parsed?.localPairStates);
  const userPairVotes = sanitizeEdgeStateMap(parsed?.userPairVotes);

  const savedBackendUrl =
    typeof parsed?.backendUrl === 'string' ? parsed.backendUrl.trim() : '';
  const backendUrl =
    savedBackendUrl.length > 0
      ? setBackendBaseUrl(savedBackendUrl)
      : setBackendBaseUrl(DEFAULT_BACKEND_URL);

  const savedDeviceUserId =
    typeof parsed?.deviceUserId === 'string'
      ? parsed.deviceUserId.trim()
      : '';
  let deviceUserId: string;
  let shouldPersistGeneratedId = false;

  if (savedDeviceUserId.length > 0) {
    deviceUserId = setDeviceUserId(savedDeviceUserId);
  } else {
    deviceUserId = getDeviceUserId();
    shouldPersistGeneratedId = true;
  }

  const activeSession = sanitizeAuthSession(parsed?.activeSession);
  const registeredStudents = sanitizeRegisteredStudents(
    parsed?.registeredStudents
  );
  const savedLastStudentEmailPrefix = sanitizeStudentEmailPrefix(
    parsed?.lastStudentEmailPrefix
  );
  const lastStudentEmailPrefix =
    savedLastStudentEmailPrefix.length > 0
      ? savedLastStudentEmailPrefix
      : activeSession?.role === 'student'
        ? sanitizeStudentEmailPrefix(activeSession.identifier)
        : '';

  const savedLastAdminUsername = normalizeAdminUsername(
    parsed?.lastAdminUsername
  );
  const lastAdminUsername =
    savedLastAdminUsername.length > 0
      ? savedLastAdminUsername
      : activeSession?.role === 'admin'
        ? normalizeAdminUsername(activeSession.identifier)
        : '';

  const lastAuthRole: AppMode =
    sanitizeAuthRole(parsed?.lastAuthRole) ?? activeSession?.role ?? 'student';

  const hydratedState: PersistedAppState = {
    currentRoomId,
    isManualLocationOverride,
    localPairStates,
    userPairVotes,
    backendUrl,
    deviceUserId,
    activeSession,
    registeredStudents,
    lastStudentEmailPrefix,
    lastAdminUsername,
    lastAuthRole,
  };

  if (shouldPersistGeneratedId) {
    await savePersistedAppState(hydratedState);
  }

  return hydratedState;
}

/**
 * Safely persists the application state JSON under the single storage key.
 * Never throws if serialization or native disk I/O fails.
 */
export async function savePersistedAppState(
  state: PersistedAppState
): Promise<void> {
  const payload: PersistedAppState = {
    currentRoomId:
      typeof state.currentRoomId === 'string' &&
      state.currentRoomId.trim().length > 0
        ? state.currentRoomId.trim()
        : DEFAULT_ROOM_ID,
    isManualLocationOverride: Boolean(state.isManualLocationOverride),
    localPairStates: sanitizeEdgeStateMap(state.localPairStates),
    userPairVotes: sanitizeEdgeStateMap(state.userPairVotes),
    backendUrl:
      typeof state.backendUrl === 'string' && state.backendUrl.trim().length > 0
        ? state.backendUrl.trim()
        : DEFAULT_BACKEND_URL,
    deviceUserId:
      typeof state.deviceUserId === 'string' &&
      state.deviceUserId.trim().length > 0
        ? state.deviceUserId.trim()
        : getDeviceUserId(),
    activeSession: sanitizeAuthSession(state.activeSession),
    registeredStudents: sanitizeRegisteredStudents(state.registeredStudents),
    lastStudentEmailPrefix: sanitizeStudentEmailPrefix(
      state.lastStudentEmailPrefix
    ),
    lastAdminUsername: normalizeAdminUsername(state.lastAdminUsername),
    lastAuthRole: sanitizeAuthRole(state.lastAuthRole) ?? 'student',
  };

  const serialized = JSON.stringify(payload);
  await enqueueWrite(async () => {
    try {
      await writeRawString(STORAGE_KEY, serialized);
    } catch {
      // Ignore storage write errors so evacuation UI never crashes
    }
  });
}

function parseQueuedVotes(rawJson: string | null): Record<string, QueuedVote> {
  let parsed: unknown = null;
  try {
    parsed = rawJson ? JSON.parse(rawJson) : null;
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(parsed as Record<string, QueuedVote | null>).filter(
      (entry): entry is [string, QueuedVote] => {
        const vote = entry[1];
        return (
          typeof vote?.edgeFrom === 'string' &&
          typeof vote.edgeTo === 'string' &&
          isValidEdgeState(vote.state) &&
          Number.isFinite(vote.reportedAt)
        );
      }
    )
  );
}

/**
 * Read, change and save the queued votes as one step, so parallel changes are not lost.
 * Returns the saved votes, keyed by passage.
 */
export async function updateQueuedVotes(
  update: (votes: Record<string, QueuedVote>) => Record<string, QueuedVote>
): Promise<Record<string, QueuedVote>> {
  let votes: Record<string, QueuedVote> = {};
  await enqueueWrite(async () => {
    const rawJson = await readRawString(QUEUED_VOTES_KEY);
    votes = update(parseQueuedVotes(rawJson));
    const serialized = JSON.stringify(votes);
    if (serialized !== (rawJson ?? '{}')) {
      await writeRawString(QUEUED_VOTES_KEY, serialized);
    }
  });
  return votes;
}

export async function clearPersistedAppState(): Promise<void> {
  await enqueueWrite(async () => {
    memoryFallbackStore.delete(STORAGE_KEY);
    lastWriteFailedForKey.delete(STORAGE_KEY);
    if (hasAsyncStorageMethod('removeItem')) {
      try {
        await AsyncStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore removal errors; next write/remove will retry AsyncStorage
      }
    }
  });
}
