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

const memoryFallbackStore = new Map<string, string>();
let useMemoryFallback = false;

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
      identifier: rawIdentifier,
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
  if (!useMemoryFallback) {
    try {
      if (AsyncStorage && typeof AsyncStorage.getItem === 'function') {
        return await AsyncStorage.getItem(key);
      }
      useMemoryFallback = true;
    } catch {
      useMemoryFallback = true;
    }
  }
  return memoryFallbackStore.get(key) ?? null;
}

async function writeRawString(key: string, value: string): Promise<void> {
  if (!useMemoryFallback) {
    try {
      if (AsyncStorage && typeof AsyncStorage.setItem === 'function') {
        await AsyncStorage.setItem(key, value);
        return;
      }
      useMemoryFallback = true;
    } catch {
      useMemoryFallback = true;
    }
  }
  memoryFallbackStore.set(key, value);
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

  try {
    await writeRawString(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage write errors so evacuation UI never crashes
  }
}

export async function clearPersistedAppState(): Promise<void> {
  memoryFallbackStore.delete(STORAGE_KEY);
  if (!useMemoryFallback) {
    try {
      if (AsyncStorage && typeof AsyncStorage.removeItem === 'function') {
        await AsyncStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      useMemoryFallback = true;
    }
  }
}
