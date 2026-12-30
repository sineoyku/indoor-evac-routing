import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  OfflineCcrpPlan,
  computeOfflineCcrpPlan,
  resolveOfflineCcrpRoute,
} from './src/algorithms/offlineCcrp';
import { computeReverseDijkstra } from './src/algorithms/reverseDijkstra';
import mBlockGraphData from './src/data/mBlockGraph.json';
import { BleTestScreen } from './src/screens/BleTestScreen';
import { EntryScreen } from './src/screens/EntryScreen';
import { ReportScreen } from './src/screens/ReportScreen';
import { RouteScreen } from './src/screens/RouteScreen';
import {
  BackendConnectionState,
  SettingsScreen,
} from './src/screens/SettingsScreen';
import { ShakingScreen } from './src/screens/ShakingScreen';
import { STUDENT_EMAIL_DOMAIN } from './src/services/authService';
import {
  CentralRouteResponse,
  DEFAULT_BACKEND_URL,
  FetchRouteOptions,
  HazardItem,
  HazardVoteCounts,
  PresenceSource,
  checkBackendHealth,
  fetchCentralRoute,
  fetchHazards,
  getDeviceUserId,
  reportHazardVote,
  sendPresence,
  setBackendBaseUrl,
  triggerFreeze,
} from './src/services/backendApiService';
import {
  LocalizationResult,
  ensureContinuousBleScanStarted,
  getCurrentLocalization,
  hasBlePermissions,
  isContinuousBleScanRunning,
  refreshContinuousBleScanOnForeground,
  stopContinuousBleScan,
  waitForBluetoothReady,
} from './src/services/bleLocalizationService';
import { checkNearbyEarthquake } from './src/services/earthquakeService';
import {
  loadPersistedAppState,
  savePersistedAppState,
} from './src/services/localStorageService';
import {
  OfflineOccupancyOptions,
  getInitialDemoTimeFromClock,
  getOfflineOccupancy,
  getRoomOfflineEstimate,
} from './src/services/offlineOccupancyService';
import {
  clearQueuedVotes,
  discardQueuedVote,
  queueVote,
  sendQueuedVotes,
} from './src/services/hazardVoteQueue';
import {
  AppMode,
  AuthSession,
  BuildingFloor,
  DemoTimeConfig,
  EdgeState,
  NetworkXGraph,
  OfflineRoutingMethod,
  ROOMS_BY_FLOOR,
  ReportablePassage,
  StoredStudentAccount,
  getFloorForRoomId,
  isCorridorNodeId,
} from './src/types/evacuation';
import {
  formatDayName,
  formatEdgeState,
  formatExitLabel,
  formatOccupancyMode,
  formatTermLabel,
} from './src/utils/labels';

const GRAPH = mBlockGraphData as NetworkXGraph;

const INITIAL_BLE_DETECT_TIMEOUT_MS = 4500;
const INITIAL_BLE_DETECT_POLL_MS = 400;

interface PassageTemplate {
  id: string;
  floor: BuildingFloor;
  title: string;
  subtitle: string;
  edgePairs: [string, string][];
}

type SeismicMonitorState =
  | { kind: 'active' }
  | { kind: 'paused' }
  | { kind: 'detected'; magnitude: number; distanceKm: number };

interface LastVoteEvent {
  passageId: string;
  floor: BuildingFloor;
  mode: 'offline' | 'online' | 'unreachable';
  effectiveState: EdgeState;
  userVote?: EdgeState;
  votes?: HazardVoteCounts;
  minBlockVotes?: number;
}

function canonicalEdgeKey(u: string, v: string): string {
  return u <= v ? `${u}<->${v}` : `${v}<->${u}`;
}

function extractStudentEmailPrefix(identifier: string): string {
  const normalized = identifier.trim().toLowerCase();
  if (normalized.endsWith(STUDENT_EMAIL_DOMAIN)) {
    return normalized.slice(0, -STUDENT_EMAIL_DOMAIN.length);
  }
  return normalized;
}

/**
 * Dynamically build reportable passages (stairs + main corridors / ground exits)
 * for any floor (0..5) directly from the loaded M Block graph topology.
 * Clean human-readable English labels — never exposes raw node IDs.
 */
function buildPassageTemplatesForFloor(
  floor: BuildingFloor,
  graph: NetworkXGraph
): PassageTemplate[] {
  const edgeExists = (u: string, v: string) =>
    graph.edges.some(
      (e) =>
        (e.source === u && e.target === v) || (e.source === v && e.target === u)
    );

  const templates: PassageTemplate[] = [];

  const pushIfPresent = (
    id: string,
    title: string,
    subtitle: string,
    u: string,
    v: string
  ) => {
    if (edgeExists(u, v)) {
      templates.push({
        id,
        floor,
        title,
        subtitle,
        edgePairs: [
          [u, v],
          [v, u],
        ],
      });
    }
  };

  if (floor === 0) {
    pushIfPresent(
      'f0_exit_main',
      'East Main Exit',
      'Ground Floor Main Entrance Atrium',
      'c0_2',
      'EXIT_MAIN'
    );
    pushIfPresent(
      'f0_exit_south',
      'South Emergency Exit',
      'Ground Floor South Door',
      'c0_s',
      'EXIT_SOUTH'
    );
    pushIfPresent(
      'f0_corr_north',
      'North Lobby Corridor',
      'Near M01 Amphitheatre & North Staircase',
      'c0_n',
      'c0_1'
    );
    pushIfPresent(
      'f0_corr_south',
      'Main Atrium – South Lobby Corridor',
      'Between Main Atrium & South Staircase',
      'c0_2',
      'c0_s'
    );
    return templates;
  }

  // Floors 1..5: North & South downward stair flights + main corridor segments
  pushIfPresent(
    `f${floor}_stair_north`,
    `North Staircase (Floor ${floor} → Floor ${floor - 1})`,
    'Main North Stair Flight',
    `S_north_F${floor}`,
    `S_north_F${floor - 1}`
  );
  pushIfPresent(
    `f${floor}_stair_south`,
    `South Staircase (Floor ${floor} → Floor ${floor - 1})`,
    'South Stair Flight',
    `S_south_F${floor}`,
    `S_south_F${floor - 1}`
  );
  pushIfPresent(
    `f${floor}_corr_north`,
    'North Corridor',
    `Floor ${floor} North Wing • Near M${floor}01`,
    `c${floor}_n`,
    `c${floor}_1`
  );

  const centerNode = floor === 4 ? 'KOR' : `c${floor}_3`;
  pushIfPresent(
    `f${floor}_corr_mid`,
    'Central Corridor',
    `Floor ${floor} Central Corridor Line`,
    `c${floor}_2`,
    centerNode
  );
  pushIfPresent(
    `f${floor}_corr_south`,
    'South Corridor',
    `Floor ${floor} South Wing • Near South Staircase`,
    `c${floor}_5`,
    `c${floor}_s`
  );

  return templates;
}

function formatQuorumStatus(
  effectiveState: EdgeState,
  votes: HazardVoteCounts,
  minBlockVotes = 3
): string {
  const vWord = (n: number) => (n === 1 ? 'vote' : 'votes');
  if (effectiveState === 'blocked') {
    return `Blocked (Confirmed • ${votes.blocked}/${minBlockVotes} votes)`;
  }
  if (effectiveState === 'uncertain') {
    if (votes.blocked > 0) {
      return `Uncertain (${votes.blocked}/${minBlockVotes} votes)`;
    }
    return `Uncertain (${votes.uncertain} ${vWord(votes.uncertain)})`;
  }
  return votes.total > 0
    ? `Open (${votes.normal} ${vWord(votes.normal)})`
    : 'Open';
}

export default function App() {
  const { width: screenWidth } = useWindowDimensions();
  const [pagerWidth, setPagerWidth] = useState<number>(screenWidth);
  const effectivePagerWidth = pagerWidth > 0 ? pagerWidth : screenWidth;
  const [isAppActive, setIsAppActive] = useState<boolean>(
    AppState.currentState === 'active'
  );
  const [deviceUserId, setDeviceUserId] = useState<string>(() =>
    getDeviceUserId()
  );
  const [isStorageHydrated, setIsStorageHydrated] = useState<boolean>(false);
  const [isDetectingInitialLocation, setIsDetectingInitialLocation] =
    useState<boolean>(false);
  const [isInitialDetectReady, setIsInitialDetectReady] =
    useState<boolean>(false);

  // null = Login / Register Screen, otherwise authenticated Student or Admin session
  const [activeSession, setActiveSession] = useState<AuthSession | null>(null);
  const [registeredStudents, setRegisteredStudents] = useState<
    StoredStudentAccount[]
  >([]);
  const [lastStudentEmailPrefix, setLastStudentEmailPrefix] =
    useState<string>('');
  const [lastAdminUsername, setLastAdminUsername] = useState<string>('');
  const [lastAuthRole, setLastAuthRole] = useState<AppMode>('student');
  const appMode: AppMode | null = activeSession?.role ?? null;
  const isAuthenticated = activeSession !== null;
  const [activeTab, setActiveTab] = useState<number>(0);
  const [isOffline, setIsOffline] = useState<boolean>(false);
  const [offlineRoutingMethod, setOfflineRoutingMethod] =
    useState<OfflineRoutingMethod>('ccrp');
  const [isShakingPhase, setIsShakingPhase] = useState<boolean>(false);
  // While fingers move the floor map, the pages around it must not scroll
  const [isMapMoving, setIsMapMoving] = useState<boolean>(false);
  const [currentRoomId, setCurrentRoomId] = useState<string>('M01');
  const [isManualLocationOverride, setIsManualLocationOverride] =
    useState<boolean>(false);
  const [localizationInfo, setLocalizationInfo] =
    useState<LocalizationResult | null>(null);

  // Demo Year/Term/Day/Slot selector for presentation (default: off -> live device clock)
  const [demoTime, setDemoTime] = useState<DemoTimeConfig>(() => ({
    enabled: false,
    ...getInitialDemoTimeFromClock(),
  }));

  // Per-edge local overrides & user votes across ALL 6 floors — always initialized empty (100% Open)
  const [localPairStates, setLocalPairStates] = useState<
    Record<string, EdgeState>
  >({});
  const [userPairVotes, setUserPairVotes] = useState<Record<string, EdgeState>>(
    {}
  );
  const [serverHazards, setServerHazards] = useState<HazardItem[]>([]);

  const [seismicState, setSeismicState] = useState<SeismicMonitorState>({
    kind: 'active',
  });
  const [lastTriggeredEventId, setLastTriggeredEventId] = useState<
    string | null
  >(null);

  const [backendUrl, setBackendUrl] = useState<string>(DEFAULT_BACKEND_URL);
  const [reconnectNonce, setReconnectNonce] = useState<number>(0);
  const [backendConnected, setBackendConnected] = useState<boolean>(false);
  const [activeBackendUsers, setActiveBackendUsers] = useState<number | null>(
    null
  );
  const [isOccupancyFrozen, setIsOccupancyFrozen] = useState<boolean>(false);
  const [centralRoute, setCentralRoute] = useState<CentralRouteResponse | null>(
    null
  );
  const [lastVoteEvent, setLastVoteEvent] = useState<LastVoteEvent | null>(null);

  const detectedFloor: BuildingFloor = useMemo(
    () => getFloorForRoomId(currentRoomId, GRAPH),
    [currentRoomId]
  );

  const [reportFloor, setReportFloor] = useState<BuildingFloor>(detectedFloor);

  useEffect(() => {
    setReportFloor(detectedFloor);
  }, [detectedFloor]);

  const pagerRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const activeTabRef = useRef<number>(activeTab);
  activeTabRef.current = activeTab;
  const syncSeqRef = useRef<number>(0);
  const prevDemoTimeKeyRef = useRef<string>(
    `${demoTime.enabled}:${demoTime.year}:${demoTime.term}:${demoTime.day}:${demoTime.slot}`
  );
  const currentRoomRef = useRef<string>(currentRoomId);
  currentRoomRef.current = currentRoomId;
  const isManualOverrideRef = useRef<boolean>(isManualLocationOverride);
  isManualOverrideRef.current = isManualLocationOverride;
  const deviceUserIdRef = useRef<string>(deviceUserId);
  deviceUserIdRef.current = deviceUserId;
  const isAuthenticatedRef = useRef<boolean>(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const isAppActiveRef = useRef<boolean>(isAppActive);
  isAppActiveRef.current = isAppActive;
  const isOfflineRef = useRef<boolean>(isOffline);
  isOfflineRef.current = isOffline;
  const backendConnectedRef = useRef<boolean>(backendConnected);
  backendConnectedRef.current = backendConnected;
  const localizationInfoRef = useRef<LocalizationResult | null>(
    localizationInfo
  );
  localizationInfoRef.current = localizationInfo;
  const demoTimeRef = useRef<DemoTimeConfig>(demoTime);
  demoTimeRef.current = demoTime;
  const lastTriggeredEventIdRef = useRef<string | null>(lastTriggeredEventId);
  lastTriggeredEventIdRef.current = lastTriggeredEventId;
  const initialDetectDoneRef = useRef<boolean>(false);
  const isInitialDetectFinishedRef = useRef<boolean>(false);
  const isDetectingInitialLocationRef = useRef<boolean>(
    isDetectingInitialLocation
  );
  isDetectingInitialLocationRef.current = isDetectingInitialLocation;
  const initialDetectPollRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );
  const initialDetectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const clearInitialDetectTimers = useCallback(() => {
    if (initialDetectPollRef.current !== null) {
      clearInterval(initialDetectPollRef.current);
      initialDetectPollRef.current = null;
    }
    if (initialDetectTimeoutRef.current !== null) {
      clearTimeout(initialDetectTimeoutRef.current);
      initialDetectTimeoutRef.current = null;
    }
  }, []);

  const finishInitialDetection = useCallback(() => {
    clearInitialDetectTimers();
    isInitialDetectFinishedRef.current = true;
    isDetectingInitialLocationRef.current = false;
    setIsDetectingInitialLocation(false);
    setIsInitialDetectReady(true);
  }, [clearInitialDetectTimers]);

  const activeOccupancyOptions = useMemo<OfflineOccupancyOptions | undefined>(
    () =>
      demoTime.enabled
        ? {
            term: demoTime.term,
            day: demoTime.day,
            slot: demoTime.slot,
            year: demoTime.year,
          }
        : undefined,
    [demoTime.day, demoTime.enabled, demoTime.slot, demoTime.term, demoTime.year]
  );

  const getCurrentRouteTimeOptions = useCallback((): FetchRouteOptions | undefined => {
    const dt = demoTimeRef.current;
    if (!dt.enabled) {
      return undefined;
    }
    return {
      term: dt.term,
      day: dt.day,
      slot: dt.slot,
      year: dt.year,
    };
  }, []);

  const syncWithBackend = useCallback(
    async (
      roomId: string,
      source: PresenceSource,
      usedChunks?: number | null
    ) => {
      if (isOfflineRef.current) {
        return;
      }

      const seq = ++syncSeqRef.current;

      const presenceResp = await sendPresence(
        deviceUserId,
        roomId,
        source,
        usedChunks
      );
      if (presenceResp && !isOfflineRef.current) {
        // Before the route request, so the route already includes these votes
        const sentKeys = await sendQueuedVotes(deviceUserId);
        if (sentKeys.length > 0) {
          setLocalPairStates((prev) =>
            Object.fromEntries(
              Object.entries(prev).filter(([key]) => !sentKeys.includes(key))
            )
          );
        }
      }
      if (isOfflineRef.current || seq !== syncSeqRef.current) {
        return;
      }

      const routeTimeOptions = getCurrentRouteTimeOptions();
      const [routeResp, hazardsResp] = await Promise.all([
        fetchCentralRoute(roomId, 'student', routeTimeOptions),
        fetchHazards(),
      ]);
      if (
        isOfflineRef.current ||
        seq !== syncSeqRef.current ||
        roomId !== currentRoomRef.current
      ) {
        return;
      }

      if (routeResp) {
        setBackendConnected(true);
        setCentralRoute(routeResp);
        setIsOccupancyFrozen(routeResp.occupancySummary.frozen);
        if (presenceResp) {
          setActiveBackendUsers(presenceResp.total_active_users);
        } else if (hazardsResp) {
          setActiveBackendUsers(hazardsResp.active_users);
        }
        if (hazardsResp) {
          setServerHazards(hazardsResp.hazards);
        }
      } else {
        setBackendConnected(false);
        setCentralRoute(null);
        setIsOccupancyFrozen(false);
      }
    },
    [deviceUserId, getCurrentRouteTimeOptions]
  );

  // Hydrate persisted state from cross-platform AsyncStorage once on startup
  useEffect(() => {
    let isMounted = true;

    const hydrateStorage = async () => {
      const persisted = await loadPersistedAppState(GRAPH);
      if (!isMounted) {
        return;
      }

      currentRoomRef.current = persisted.currentRoomId;
      isManualOverrideRef.current = persisted.isManualLocationOverride;
      deviceUserIdRef.current = persisted.deviceUserId;
      isAuthenticatedRef.current = persisted.activeSession !== null;

      setCurrentRoomId(persisted.currentRoomId);
      setIsManualLocationOverride(persisted.isManualLocationOverride);
      setLocalPairStates(persisted.localPairStates);
      setUserPairVotes(persisted.userPairVotes);
      setBackendUrl(persisted.backendUrl);
      setDeviceUserId(persisted.deviceUserId);
      setActiveSession(persisted.activeSession);
      setRegisteredStudents(persisted.registeredStudents);
      setLastStudentEmailPrefix(persisted.lastStudentEmailPrefix);
      setLastAdminUsername(persisted.lastAdminUsername);
      setLastAuthRole(persisted.lastAuthRole);
      setIsStorageHydrated(true);
    };

    hydrateStorage();

    return () => {
      isMounted = false;
    };
  }, []);

  // Auto-save persisted fields whenever they change (strictly gated on hydration)
  useEffect(() => {
    if (!isStorageHydrated) {
      return;
    }

    savePersistedAppState({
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
    });
  }, [
    isStorageHydrated,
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
  ]);

  // Smart Initial BLE Detection Window: runs once after storage hydration and login
  // to prevent showing a transient default M01 when nearby Kontakt.io BLE beacons are present.
  useEffect(() => {
    if (!isStorageHydrated || !isAuthenticated || initialDetectDoneRef.current) {
      return;
    }
    initialDetectDoneRef.current = true;

    // 1. Persisted manual room lock -> 0 ms wait, display saved class immediately
    if (isManualOverrideRef.current) {
      finishInitialDetection();
      return;
    }

    let isMounted = true;

    const runInitialBleDetection = async () => {
      await ensureContinuousBleScanStarted();
      if (
        !isMounted ||
        isInitialDetectFinishedRef.current ||
        isManualOverrideRef.current
      ) {
        return;
      }

      // Wait for iOS CoreBluetooth (Unknown/Resetting -> PoweredOn/PoweredOff/Unauthorized)
      // to settle before evaluating adapter state and permissions.
      const btState = await waitForBluetoothReady(1800);
      if (
        !isMounted ||
        isInitialDetectFinishedRef.current ||
        isManualOverrideRef.current
      ) {
        return;
      }

      const permissionsOk = await hasBlePermissions();
      if (
        !isMounted ||
        isInitialDetectFinishedRef.current ||
        isManualOverrideRef.current
      ) {
        return;
      }

      // 2a. Bluetooth off or permissions missing -> open immediately with default M01
      if (!permissionsOk || btState !== 'PoweredOn') {
        finishInitialDetection();
        return;
      }

      // Guarantee scanning is active now that CoreBluetooth has transitioned to PoweredOn
      if (!isContinuousBleScanRunning()) {
        await ensureContinuousBleScanStarted({ requestPermission: false });
        if (
          !isMounted ||
          isInitialDetectFinishedRef.current ||
          isManualOverrideRef.current
        ) {
          return;
        }
      }

      // If a Kontakt.io beacon packet already arrived during startup, apply immediately
      const immediateLoc = getCurrentLocalization(currentRoomRef.current);
      if (immediateLoc.source === 'on-device-ble') {
        currentRoomRef.current = immediateLoc.roomId;
        setCurrentRoomId(immediateLoc.roomId);
        localizationInfoRef.current = immediateLoc;
        setLocalizationInfo(immediateLoc);
        finishInitialDetection();
        return;
      }

      // 2b. Bluetooth PoweredOn + permissions OK -> poll every 400 ms up to 4500 ms
      isDetectingInitialLocationRef.current = true;
      setIsDetectingInitialLocation(true);

      const pollForFirstBeacon = () => {
        if (
          !isMounted ||
          isInitialDetectFinishedRef.current ||
          isManualOverrideRef.current
        ) {
          clearInitialDetectTimers();
          return;
        }

        const loc = getCurrentLocalization(currentRoomRef.current);
        if (loc.source === 'on-device-ble') {
          currentRoomRef.current = loc.roomId;
          setCurrentRoomId(loc.roomId);
          localizationInfoRef.current = loc;
          setLocalizationInfo(loc);
          finishInitialDetection();
        }
      };

      initialDetectPollRef.current = setInterval(
        pollForFirstBeacon,
        INITIAL_BLE_DETECT_POLL_MS
      );

      initialDetectTimeoutRef.current = setTimeout(() => {
        if (!isMounted || isInitialDetectFinishedRef.current) {
          return;
        }
        // 4.5s timeout without Kontakt.io beacon -> continue with default M01
        finishInitialDetection();
      }, INITIAL_BLE_DETECT_TIMEOUT_MS);
    };

    runInitialBleDetection();

    return () => {
      isMounted = false;
      clearInitialDetectTimers();
      if (!isInitialDetectFinishedRef.current) {
        initialDetectDoneRef.current = false;
        isDetectingInitialLocationRef.current = false;
        setIsDetectingInitialLocation(false);
      }
    };
  }, [
    clearInitialDetectTimers,
    finishInitialDetection,
    isAuthenticated,
    isStorageHydrated,
  ]);

  // Initial / URL-change / Reconnect / Offline-toggle backend health check + route sync
  useEffect(() => {
    if (
      !isStorageHydrated ||
      !isAuthenticated ||
      !isInitialDetectReady ||
      isDetectingInitialLocation
    ) {
      return;
    }

    if (isOffline) {
      syncSeqRef.current += 1;
      setBackendConnected(false);
      setCentralRoute(null);
      setIsOccupancyFrozen(false);
      return;
    }

    let isMounted = true;
    const bootstrapBackend = async () => {
      if (isDetectingInitialLocationRef.current) {
        return;
      }
      const health = await checkBackendHealth();
      if (
        !isMounted ||
        isOfflineRef.current ||
        isDetectingInitialLocationRef.current
      ) {
        return;
      }
      if (health && health.status === 'ok') {
        setBackendConnected(true);
        setActiveBackendUsers(health.active_users);
        setIsOccupancyFrozen(health.frozen);
      } else {
        setBackendConnected(false);
        setCentralRoute(null);
        setIsOccupancyFrozen(false);
        return;
      }

      const activeSource: PresenceSource = isManualOverrideRef.current
        ? 'manual-override'
        : localizationInfoRef.current?.source ?? 'manual-fallback';
      const chunks = isManualOverrideRef.current
        ? undefined
        : localizationInfoRef.current?.usedChunks;
      await syncWithBackend(currentRoomRef.current, activeSource, chunks);
    };

    bootstrapBackend();

    return () => {
      isMounted = false;
      syncSeqRef.current += 1;
    };
  }, [
    isStorageHydrated,
    isAuthenticated,
    isInitialDetectReady,
    isDetectingInitialLocation,
    isOffline,
    backendUrl,
    reconnectNonce,
    syncWithBackend,
  ]);

  // Immediately re-query Online CCRP route whenever Demo Year/Term/Day/Slot actually changes
  useEffect(() => {
    const nextKey = `${demoTime.enabled}:${demoTime.year}:${demoTime.term}:${demoTime.day}:${demoTime.slot}`;
    if (nextKey === prevDemoTimeKeyRef.current) {
      return;
    }
    prevDemoTimeKeyRef.current = nextKey;

    if (
      !isAuthenticatedRef.current ||
      isOfflineRef.current ||
      !isInitialDetectFinishedRef.current ||
      isDetectingInitialLocationRef.current
    ) {
      return;
    }
    const activeSource: PresenceSource = isManualOverrideRef.current
      ? 'manual-override'
      : localizationInfoRef.current?.source ?? 'manual-fallback';
    const chunks = isManualOverrideRef.current
      ? undefined
      : localizationInfoRef.current?.usedChunks;
    syncWithBackend(currentRoomRef.current, activeSource, chunks);
  }, [
    demoTime.enabled,
    demoTime.year,
    demoTime.term,
    demoTime.day,
    demoTime.slot,
    syncWithBackend,
  ]);

  // Freeze server occupancy immediately when Shaking (Phase 1) starts in online mode
  useEffect(() => {
    if (!isAuthenticated || !isShakingPhase || isOffline) {
      return;
    }
    let isMounted = true;
    const freezeOnShake = async () => {
      const resp = await triggerFreeze(getCurrentRouteTimeOptions());
      if (!isMounted || isOfflineRef.current) {
        return;
      }
      if (resp && resp.frozen) {
        setBackendConnected(true);
        setIsOccupancyFrozen(true);
      }
    };
    freezeOnShake();
    return () => {
      isMounted = false;
    };
  }, [isAuthenticated, isShakingPhase, isOffline, getCurrentRouteTimeOptions]);

  // Start the continuous singleton BLE scanner when hydrated and logged in
  useEffect(() => {
    if (!isStorageHydrated || !isAuthenticated) {
      return;
    }
    ensureContinuousBleScanStarted();
    return () => {
      stopContinuousBleScan();
    };
  }, [isAuthenticated, isStorageHydrated]);

  // Track AppState foreground/background transitions to pause background loops
  // and refresh BLE scanning & backend sync when returning from Settings/background.
  useEffect(() => {
    const subscription = AppState.addEventListener(
      'change',
      (nextState: AppStateStatus) => {
        const wasActive = isAppActiveRef.current;
        const nowActive = nextState === 'active';
        isAppActiveRef.current = nowActive;
        setIsAppActive(nowActive);

        if (!wasActive && nowActive && isAuthenticatedRef.current) {
          refreshContinuousBleScanOnForeground();
          if (
            !isOfflineRef.current &&
            isInitialDetectFinishedRef.current &&
            !isDetectingInitialLocationRef.current
          ) {
            setReconnectNonce((prev) => prev + 1);
          }
        }
      }
    );

    return () => {
      subscription.remove();
    };
  }, []);

  // 5-second localization read + central presence/CCRP route sync
  useEffect(() => {
    if (
      !isStorageHydrated ||
      !isAuthenticated ||
      !isInitialDetectReady ||
      isDetectingInitialLocation ||
      !isAppActive
    ) {
      return;
    }

    let isMounted = true;

    const runBleSyncCycle = async (shouldSyncBackend: boolean) => {
      if (isDetectingInitialLocationRef.current || !isAppActiveRef.current) {
        return;
      }
      await ensureContinuousBleScanStarted({ requestPermission: false });
      if (!isMounted || isDetectingInitialLocationRef.current) {
        return;
      }

      const loc = getCurrentLocalization(currentRoomRef.current);
      setLocalizationInfo(loc);

      let effectiveRoom = currentRoomRef.current;
      let presenceSource: PresenceSource = 'manual-override';
      let usedChunks: number | undefined;

      if (!isManualOverrideRef.current) {
        if (loc.source !== 'manual-fallback') {
          effectiveRoom = loc.roomId;
          setCurrentRoomId(loc.roomId);
          currentRoomRef.current = loc.roomId;
        }
        presenceSource = loc.source;
        usedChunks = loc.usedChunks;
      }

      if (
        shouldSyncBackend &&
        !isOfflineRef.current &&
        !isDetectingInitialLocationRef.current &&
        isAppActiveRef.current
      ) {
        await syncWithBackend(effectiveRoom, presenceSource, usedChunks);
      }
    };

    // Initial tick reads BLE locally without duplicating bootstrapBackend's syncWithBackend
    runBleSyncCycle(false);
    const bleInterval = setInterval(() => {
      runBleSyncCycle(true);
    }, 5000);

    return () => {
      isMounted = false;
      clearInterval(bleInterval);
    };
  }, [
    isStorageHydrated,
    isAuthenticated,
    isInitialDetectReady,
    isDetectingInitialLocation,
    isAppActive,
    isOffline,
    syncWithBackend,
  ]);

  // USGS Earthquake feed polling
  useEffect(() => {
    if (!isStorageHydrated || !isAuthenticated || !isAppActive) {
      return;
    }
    if (isOffline) {
      setSeismicState({ kind: 'paused' });
      return;
    }

    let isMounted = true;

    const pollSeismicFeed = async () => {
      if (!isAppActiveRef.current) {
        return;
      }
      const event = await checkNearbyEarthquake();
      if (!isMounted) {
        return;
      }
      if (event) {
        setSeismicState({
          kind: 'detected',
          magnitude: event.magnitude,
          distanceKm: event.distanceKm,
        });
        if (event.id !== lastTriggeredEventIdRef.current) {
          lastTriggeredEventIdRef.current = event.id;
          setLastTriggeredEventId(event.id);
          setIsShakingPhase(true);
        }
      } else {
        setSeismicState({ kind: 'active' });
      }
    };

    pollSeismicFeed();
    const intervalId = setInterval(pollSeismicFeed, 15000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [isAuthenticated, isAppActive, isOffline, isStorageHydrated]);

  const seismicStatusText = useMemo(() => {
    if (seismicState.kind === 'paused') {
      return 'Paused (Offline)';
    }
    if (seismicState.kind === 'detected') {
      return `M${seismicState.magnitude.toFixed(1)} (${seismicState.distanceKm} km)`;
    }
    return 'USGS Feed Active';
  }, [seismicState]);

  const handleAuthSuccess = useCallback(
    (session: AuthSession, updatedStudents?: StoredStudentAccount[]) => {
      const nextStudents = updatedStudents ?? registeredStudents;
      const nextLastStudentEmailPrefix =
        session.role === 'student'
          ? extractStudentEmailPrefix(session.identifier)
          : lastStudentEmailPrefix;
      const nextLastAdminUsername =
        session.role === 'admin' ? session.identifier : lastAdminUsername;
      const nextLastAuthRole: AppMode = session.role;

      isAuthenticatedRef.current = true;
      setActiveSession(session);
      if (updatedStudents) {
        setRegisteredStudents(updatedStudents);
      }
      if (session.role === 'student') {
        setLastStudentEmailPrefix(nextLastStudentEmailPrefix);
      } else {
        setLastAdminUsername(nextLastAdminUsername);
      }
      setLastAuthRole(nextLastAuthRole);
      setActiveTab(0);
      setIsShakingPhase(false);
      setLastVoteEvent(null);

      savePersistedAppState({
        currentRoomId: currentRoomRef.current,
        isManualLocationOverride: isManualOverrideRef.current,
        localPairStates,
        userPairVotes,
        backendUrl,
        deviceUserId: deviceUserIdRef.current,
        activeSession: session,
        registeredStudents: nextStudents,
        lastStudentEmailPrefix: nextLastStudentEmailPrefix,
        lastAdminUsername: nextLastAdminUsername,
        lastAuthRole: nextLastAuthRole,
      });

      requestAnimationFrame(() => {
        pagerRef.current?.scrollTo({ x: 0, animated: false });
      });
    },
    [
      backendUrl,
      lastAdminUsername,
      lastStudentEmailPrefix,
      localPairStates,
      registeredStudents,
      userPairVotes,
    ]
  );

  const handleLogout = useCallback(() => {
    Alert.alert(
      'Log Out',
      'Are you sure you want to log out and return to the login screen?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Log Out',
          style: 'destructive',
          onPress: () => {
            syncSeqRef.current += 1;
            isAuthenticatedRef.current = false;

            isOfflineRef.current = false;
            setIsOffline(false);

            const freshDemo: DemoTimeConfig = {
              enabled: false,
              ...getInitialDemoTimeFromClock(),
            };
            demoTimeRef.current = freshDemo;
            prevDemoTimeKeyRef.current = `${freshDemo.enabled}:${freshDemo.year}:${freshDemo.term}:${freshDemo.day}:${freshDemo.slot}`;
            setDemoTime(freshDemo);

            setOfflineRoutingMethod('ccrp');

            backendConnectedRef.current = false;
            setBackendConnected(false);
            setCentralRoute(null);
            setActiveBackendUsers(null);
            setIsOccupancyFrozen(false);
            setServerHazards([]);

            localizationInfoRef.current = null;
            setLocalizationInfo(null);

            setSeismicState({ kind: 'active' });
            setLastTriggeredEventId(null);
            lastTriggeredEventIdRef.current = null;

            clearInitialDetectTimers();
            initialDetectDoneRef.current = false;
            isInitialDetectFinishedRef.current = false;
            isDetectingInitialLocationRef.current = false;
            setIsDetectingInitialLocation(false);
            setIsInitialDetectReady(false);

            setActiveSession(null);
            setActiveTab(0);
            setIsShakingPhase(false);
            setLastVoteEvent(null);

            savePersistedAppState({
              currentRoomId: currentRoomRef.current,
              isManualLocationOverride: isManualOverrideRef.current,
              localPairStates,
              userPairVotes,
              backendUrl,
              deviceUserId: deviceUserIdRef.current,
              activeSession: null,
              registeredStudents,
              lastStudentEmailPrefix,
              lastAdminUsername,
              lastAuthRole,
            });
          },
        },
      ]
    );
  }, [
    backendUrl,
    clearInitialDetectTimers,
    lastAdminUsername,
    lastAuthRole,
    lastStudentEmailPrefix,
    localPairStates,
    registeredStudents,
    userPairVotes,
  ]);

  const handleShakingStopped = useCallback(() => {
    setIsShakingPhase(false);
    setActiveTab(0);
    pagerRef.current?.scrollTo({ x: 0, animated: false });
    requestAnimationFrame(() => {
      pagerRef.current?.scrollTo({ x: 0, animated: false });
    });
  }, []);

  const handlePagerLayout = useCallback((e: LayoutChangeEvent) => {
    const measuredWidth = e.nativeEvent.layout.width;
    if (measuredWidth > 0) {
      setPagerWidth((prev) =>
        Math.abs(prev - measuredWidth) >= 0.5 ? measuredWidth : prev
      );
    }
  }, []);

  // Keep horizontal pager aligned when viewport width changes (rotation / split view / foldables)
  useEffect(() => {
    if (effectivePagerWidth > 0 && appMode !== null && !isShakingPhase) {
      pagerRef.current?.scrollTo({
        x: activeTabRef.current * effectivePagerWidth,
        animated: false,
      });
    }
  }, [appMode, effectivePagerWidth, isShakingPhase]);

  const handleTabPress = (index: number) => {
    const maxTabIndex = appMode === 'student' ? 1 : 3;
    const safeIndex = Math.max(0, Math.min(maxTabIndex, index));
    setActiveTab(safeIndex);
    pagerRef.current?.scrollTo({
      x: safeIndex * effectivePagerWidth,
      animated: true,
    });
  };

  const handlePagerScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (effectivePagerWidth <= 0) {
      return;
    }
    const maxTabIndex = appMode === 'student' ? 1 : 3;
    const rawIndex = Math.round(
      e.nativeEvent.contentOffset.x / effectivePagerWidth
    );
    const pageIndex = Math.max(0, Math.min(maxTabIndex, rawIndex));
    if (pageIndex !== activeTab) {
      setActiveTab(pageIndex);
    }
  };

  const handleManualSelectRoom = useCallback(
    (roomId: string) => {
      setIsManualLocationOverride(true);
      isManualOverrideRef.current = true;
      setCurrentRoomId(roomId);
      currentRoomRef.current = roomId;

      if (
        !isInitialDetectFinishedRef.current ||
        isDetectingInitialLocationRef.current
      ) {
        finishInitialDetection();
      }

      if (!isOfflineRef.current) {
        syncWithBackend(roomId, 'manual-override', undefined);
      }
    },
    [finishInitialDetection, syncWithBackend]
  );

  const handleReturnToAutoBle = useCallback(() => {
    setIsManualLocationOverride(false);
    isManualOverrideRef.current = false;

    const latestBle = localizationInfoRef.current;
    if (latestBle && latestBle.source !== 'manual-fallback') {
      setCurrentRoomId(latestBle.roomId);
      currentRoomRef.current = latestBle.roomId;
      if (!isOfflineRef.current) {
        syncWithBackend(
          latestBle.roomId,
          latestBle.source,
          latestBle.usedChunks
        );
      }
    } else if (!isOfflineRef.current) {
      syncWithBackend(currentRoomRef.current, 'manual-fallback', undefined);
    }
  }, [syncWithBackend]);

  const handleApplyBackendUrl = useCallback((rawUrl: string) => {
    const normalized = setBackendBaseUrl(rawUrl);
    isOfflineRef.current = false;
    setIsOffline(false);
    setBackendUrl(normalized);
    setReconnectNonce((prev) => prev + 1);
  }, []);

  const handleResetLocalData = useCallback(() => {
    if (
      !isInitialDetectFinishedRef.current ||
      isDetectingInitialLocationRef.current
    ) {
      finishInitialDetection();
    }

    currentRoomRef.current = 'M01';
    isManualOverrideRef.current = false;

    setCurrentRoomId('M01');
    setIsManualLocationOverride(false);
    setLocalPairStates({});
    setUserPairVotes({});
    clearQueuedVotes();
    setLastVoteEvent(null);

    savePersistedAppState({
      currentRoomId: 'M01',
      isManualLocationOverride: false,
      localPairStates: {},
      userPairVotes: {},
      backendUrl,
      deviceUserId,
      activeSession,
      registeredStudents,
      lastStudentEmailPrefix,
      lastAdminUsername,
      lastAuthRole,
    });

    if (!isOfflineRef.current) {
      syncWithBackend('M01', 'manual-fallback', undefined);
    }
  }, [
    activeSession,
    backendUrl,
    deviceUserId,
    finishInitialDetection,
    lastAdminUsername,
    lastAuthRole,
    lastStudentEmailPrefix,
    registeredStudents,
    syncWithBackend,
  ]);

  const isEffectiveOffline = isOffline || !backendConnected || !centralRoute;

  const backendStatus: BackendConnectionState = isOffline
    ? 'offline'
    : backendConnected
      ? 'connected'
      : 'unreachable';

  // Build active floor's reportable passages dynamically with live quorum or offline overrides.
  // Initial state is guaranteed 100% 'normal' (Open) for every passage across all 6 floors.
  const reportPassages: ReportablePassage[] = useMemo(() => {
    const templates = buildPassageTemplatesForFloor(reportFloor, GRAPH);
    const hazardByKey = new Map<string, HazardItem>();
    serverHazards.forEach((h) => {
      hazardByKey.set(canonicalEdgeKey(h.edge[0], h.edge[1]), h);
    });

    return templates.map((tpl) => {
      const [u, v] = tpl.edgePairs[0];
      const key = canonicalEdgeKey(u, v);
      const userVote = userPairVotes[key];

      if (!isEffectiveOffline) {
        const match = hazardByKey.get(key);
        if (match) {
          return {
            ...tpl,
            state: match.effective_state,
            votes: match.votes,
            userVote,
            quorumStatusText: formatQuorumStatus(
              match.effective_state,
              match.votes
            ),
          };
        }
        return {
          ...tpl,
          state: 'normal',
          userVote,
        };
      }

      const localState = localPairStates[key] ?? 'normal';
      return {
        ...tpl,
        state: localState,
        userVote,
        quorumStatusText:
          localState !== 'normal' ? 'Offline (Local Override)' : undefined,
      };
    });
  }, [
    isEffectiveOffline,
    localPairStates,
    reportFloor,
    serverHazards,
    userPairVotes,
  ]);

  const updatePassageState = useCallback(
    async (targetPassage: ReportablePassage, newState: EdgeState) => {
      const [edgeFrom, edgeTo] = targetPassage.edgePairs[0];
      const key = canonicalEdgeKey(edgeFrom, edgeTo);
      const floor = (targetPassage.floor ?? reportFloor) as BuildingFloor;
      const vote = { edgeFrom, edgeTo, state: newState, reportedAt: Date.now() };

      setUserPairVotes((prev) => ({ ...prev, [key]: newState }));

      if (isOfflineRef.current || !backendConnectedRef.current) {
        queueVote(key, vote);
        setLocalPairStates((prev) => ({ ...prev, [key]: newState }));
        setLastVoteEvent({
          passageId: targetPassage.id,
          floor,
          mode: isOfflineRef.current ? 'offline' : 'unreachable',
          effectiveState: newState,
        });
        return;
      }

      const voteResp = await reportHazardVote(
        deviceUserId,
        edgeFrom,
        edgeTo,
        newState
      );
      if (voteResp) {
        discardQueuedVote(key);
      } else {
        queueVote(key, vote);
      }

      if (isOfflineRef.current) {
        return;
      }

      if (voteResp) {
        setBackendConnected(true);
        setServerHazards((prev) => {
          const filtered = prev.filter(
            (h) => canonicalEdgeKey(h.edge[0], h.edge[1]) !== key
          );
          return [
            ...filtered,
            {
              edge: voteResp.edge,
              effective_state: voteResp.effective_state,
              votes: voteResp.votes,
            },
          ];
        });
        setLastVoteEvent({
          passageId: targetPassage.id,
          floor,
          mode: 'online',
          effectiveState: voteResp.effective_state,
          userVote: newState,
          votes: voteResp.votes,
          minBlockVotes: voteResp.quorum.min_block_votes,
        });

        const seq = ++syncSeqRef.current;
        const roomAtRequest = currentRoomRef.current;
        const refreshedRoute = await fetchCentralRoute(
          roomAtRequest,
          'student',
          getCurrentRouteTimeOptions()
        );
        if (
          refreshedRoute &&
          !isOfflineRef.current &&
          seq === syncSeqRef.current &&
          roomAtRequest === currentRoomRef.current
        ) {
          setCentralRoute(refreshedRoute);
          setIsOccupancyFrozen(refreshedRoute.occupancySummary.frozen);
        }
      } else {
        setBackendConnected(false);
        backendConnectedRef.current = false;
        setCentralRoute(null);
        setIsOccupancyFrozen(false);
        setLocalPairStates((prev) => ({ ...prev, [key]: newState }));
        setLastVoteEvent({
          passageId: targetPassage.id,
          floor,
          mode: 'unreachable',
          effectiveState: newState,
        });
      }
    },
    [deviceUserId, getCurrentRouteTimeOptions, reportFloor]
  );

  const lastVoteFeedback = useMemo<string | null>(() => {
    if (!lastVoteEvent) {
      return null;
    }
    const templates = buildPassageTemplatesForFloor(lastVoteEvent.floor, GRAPH);
    const matched = templates.find((tpl) => tpl.id === lastVoteEvent.passageId);
    const displayName = matched?.title ?? '';
    const stateLabel = formatEdgeState(lastVoteEvent.effectiveState);
    const isStudent = appMode === 'student';

    if (lastVoteEvent.mode === 'offline') {
      return isStudent
        ? `${displayName}: Updated to ${stateLabel}`
        : `${displayName}: ${stateLabel} (Local Override)`;
    }

    if (lastVoteEvent.mode === 'online' && lastVoteEvent.votes) {
      if (isStudent) {
        if (
          lastVoteEvent.userVote &&
          lastVoteEvent.userVote !== lastVoteEvent.effectiveState
        ) {
          return `${displayName}: ${formatEdgeState(lastVoteEvent.userVote)} report sent (marked ${stateLabel} until confirmed)`;
        }
        return `${displayName}: Reported as ${stateLabel}`;
      }
      const quorumText = formatQuorumStatus(
        lastVoteEvent.effectiveState,
        lastVoteEvent.votes,
        lastVoteEvent.minBlockVotes
      );
      return `${displayName}: ${quorumText}`;
    }

    return isStudent
      ? `${displayName}: Updated to ${stateLabel}`
      : `${displayName}: Server unreachable • ${stateLabel} (Local)`;
  }, [appMode, lastVoteEvent]);

  // Convert canonical local pair overrides into directed edge override map (`u->v` & `v->u`)
  const localEdgeOverrides = useMemo(() => {
    const map: Record<string, EdgeState> = {};
    Object.entries(localPairStates).forEach(([pairKey, st]) => {
      const [u, v] = pairKey.split('<->');
      if (u && v) {
        map[`${u}->${v}`] = st;
        map[`${v}->${u}`] = st;
      }
    });
    return map;
  }, [localPairStates]);

  const effectiveEdgeOverrides = useMemo(() => {
    if (!isEffectiveOffline && centralRoute) {
      return centralRoute.edgeStates;
    }
    return localEdgeOverrides;
  }, [centralRoute, isEffectiveOffline, localEdgeOverrides]);

  const isStudentMode = appMode === 'student';
  const shouldUseOfflineCcrp = isStudentMode || offlineRoutingMethod === 'ccrp';

  const offlineOccupancySummary = useMemo(
    () => getOfflineOccupancy(activeOccupancyOptions),
    // Re-evaluate when toggling offline mode or updating demo time (never on currentRoomId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isEffectiveOffline, activeOccupancyOptions]
  );

  // Building-wide on-device CCRP cache: computed asynchronously off the immediate render
  // path (0 ms cold start after rAF; 80 ms debounce on subsequent updates) and intentionally
  // independent of currentRoomId so switching classrooms via Change Class resolves in 0 ms.
  const [offlineCcrpPlan, setOfflineCcrpPlan] =
    useState<OfflineCcrpPlan | null>(null);
  const offlineCcrpPlanRef = useRef<OfflineCcrpPlan | null>(null);
  offlineCcrpPlanRef.current = offlineCcrpPlan;
  const [isComputingOfflineCcrp, setIsComputingOfflineCcrp] =
    useState<boolean>(false);

  useEffect(() => {
    if (
      !isStorageHydrated ||
      !isAuthenticated ||
      !isEffectiveOffline ||
      !shouldUseOfflineCcrp
    ) {
      offlineCcrpPlanRef.current = null;
      setOfflineCcrpPlan(null);
      setIsComputingOfflineCcrp(false);
      return;
    }

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const debounceMs = offlineCcrpPlanRef.current === null ? 0 : 80;
    setIsComputingOfflineCcrp(true);

    const rafId = requestAnimationFrame(() => {
      if (cancelled) {
        return;
      }
      timerId = setTimeout(() => {
        if (cancelled) {
          return;
        }
        const roomOccupancyCounts: Record<string, number> = {};
        Object.entries(offlineOccupancySummary.rooms).forEach(
          ([roomId, est]) => {
            if (est.count > 0) {
              roomOccupancyCounts[roomId] = est.count;
            }
          }
        );
        const plan = computeOfflineCcrpPlan(
          GRAPH,
          roomOccupancyCounts,
          localEdgeOverrides,
          false
        );
        if (!cancelled) {
          offlineCcrpPlanRef.current = plan;
          setOfflineCcrpPlan(plan);
          setIsComputingOfflineCcrp(false);
        }
      }, debounceMs);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [
    isStorageHydrated,
    isAuthenticated,
    isEffectiveOffline,
    localEdgeOverrides,
    offlineOccupancySummary,
    shouldUseOfflineCcrp,
  ]);

  const isOnlineRoomSyncPending =
    !isEffectiveOffline &&
    centralRoute !== null &&
    centralRoute.roomId !== currentRoomId;
  const isInitialRouteLoading =
    (isEffectiveOffline && shouldUseOfflineCcrp && offlineCcrpPlan === null) ||
    isOnlineRoomSyncPending;
  const isComputingRoute =
    isEffectiveOffline &&
    shouldUseOfflineCcrp &&
    isComputingOfflineCcrp &&
    offlineCcrpPlan !== null;

  const offlineRouteResult = useMemo(() => {
    if (shouldUseOfflineCcrp && offlineCcrpPlan) {
      return resolveOfflineCcrpRoute(
        offlineCcrpPlan,
        GRAPH,
        currentRoomId,
        effectiveEdgeOverrides,
        false
      );
    }
    return computeReverseDijkstra(
      GRAPH,
      currentRoomId,
      effectiveEdgeOverrides,
      false
    );
  }, [
    currentRoomId,
    effectiveEdgeOverrides,
    offlineCcrpPlan,
    shouldUseOfflineCcrp,
  ]);

  const activeRouteResult = useMemo(() => {
    const baseRoute =
      !isEffectiveOffline &&
      centralRoute &&
      centralRoute.roomId === currentRoomId
        ? centralRoute.route
        : offlineRouteResult;

    const exitLabel = formatExitLabel(
      baseRoute.targetExitId || baseRoute.targetExitLabel
    );

    return {
      ...baseRoute,
      targetExitLabel: exitLabel,
    };
  }, [centralRoute, currentRoomId, isEffectiveOffline, offlineRouteResult]);

  const currentRoomOfflineEstimate = useMemo(
    () => getRoomOfflineEstimate(currentRoomId, activeOccupancyOptions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentRoomId, isEffectiveOffline, activeOccupancyOptions]
  );

  const isCorridorSelected = useMemo(
    () => isCorridorNodeId(currentRoomId, GRAPH),
    [currentRoomId]
  );

  const currentFloorOccupancy = useMemo(() => {
    const floorRooms = ROOMS_BY_FLOOR[detectedFloor] ?? [];
    let count = 0;
    let capacity = 0;
    floorRooms.forEach((roomId) => {
      const est = offlineOccupancySummary.rooms[roomId];
      if (est) {
        count += est.count;
        capacity += est.capacity;
      }
    });
    return { count, capacity };
  }, [detectedFloor, offlineOccupancySummary.rooms]);

  // Student mode: clean, concise single-line occupancy indicator
  const studentOccupancyLine = useMemo(() => {
    if (isCorridorSelected) {
      return `Floor ${detectedFloor} Est. Occupancy: ${currentFloorOccupancy.count} / ${currentFloorOccupancy.capacity} people`;
    }
    if (currentRoomOfflineEstimate.inBundle) {
      return `Class Occupancy: ${currentRoomOfflineEstimate.count} / ${currentRoomOfflineEstimate.capacity} people`;
    }
    return 'Corridor Zone';
  }, [
    currentFloorOccupancy.capacity,
    currentFloorOccupancy.count,
    currentRoomOfflineEstimate,
    detectedFloor,
    isCorridorSelected,
  ]);

  const effectiveIsDetectingInitialLocation =
    isDetectingInitialLocation ||
    (!isInitialDetectReady && !isManualLocationOverride);

  // Admin / Developer mode: detailed forecast summary line
  const demoLiveSummaryText = useMemo(() => {
    const termDisplay = formatTermLabel(offlineOccupancySummary.term);
    const dayDisplay = formatDayName(offlineOccupancySummary.day);

    const roomPart = effectiveIsDetectingInitialLocation
      ? 'Detecting location...'
      : isCorridorSelected
        ? `Floor ${detectedFloor} Corridor (Floor: ${currentFloorOccupancy.count}/${currentFloorOccupancy.capacity})`
        : currentRoomOfflineEstimate.inBundle
          ? `${currentRoomId}: ${currentRoomOfflineEstimate.count}/${currentRoomOfflineEstimate.capacity} people`
          : `Floor ${detectedFloor} Corridor`;
    return `${termDisplay} ${offlineOccupancySummary.year} • ${dayDisplay} ${offlineOccupancySummary.slot} → ${roomPart} • Building: ${offlineOccupancySummary.totalEstimatedOccupancy}/${offlineOccupancySummary.totalBuildingCapacity} people (×${offlineOccupancySummary.growthMultiplier.toFixed(2)})`;
  }, [
    currentFloorOccupancy.capacity,
    currentFloorOccupancy.count,
    currentRoomId,
    currentRoomOfflineEstimate,
    detectedFloor,
    effectiveIsDetectingInitialLocation,
    isCorridorSelected,
    offlineOccupancySummary,
  ]);

  const occupancyHeadline = useMemo(() => {
    if (!isEffectiveOffline && centralRoute) {
      const sum = centralRoute.occupancySummary;
      const modeName = formatOccupancyMode(sum.occupancyMode);
      const frozenTag = sum.frozen ? `${modeName} • FROZEN` : modeName;

      return `Building Occupancy (${frozenTag}): ${sum.totalEvacuees} people`;
    }
    if (currentRoomOfflineEstimate.inBundle) {
      const confPct = Math.round(currentRoomOfflineEstimate.confidence * 100);
      return `${currentRoomId} Est. Occupancy: ${currentRoomOfflineEstimate.count}/${currentRoomOfflineEstimate.capacity} people (Confidence: ${confPct}%)`;
    }
    return `Floor ${detectedFloor} Corridor Zone • Floor Total: ${currentFloorOccupancy.count}/${currentFloorOccupancy.capacity} people`;
  }, [
    centralRoute,
    currentFloorOccupancy.capacity,
    currentFloorOccupancy.count,
    currentRoomId,
    currentRoomOfflineEstimate,
    detectedFloor,
    isEffectiveOffline,
  ]);

  const occupancyDetail = useMemo(() => {
    if (!isEffectiveOffline && centralRoute) {
      const sum = centralRoute.occupancySummary;
      const roomSnippet = currentRoomOfflineEstimate.inBundle
        ? ` • ${currentRoomId} KNN: ~${currentRoomOfflineEstimate.count}/${currentRoomOfflineEstimate.capacity}`
        : '';
      return `CCRP: ${sum.computationTimeMs.toFixed(1)} ms • Mean Egress: ${sum.meanSeconds.toFixed(1)} s${roomSnippet}`;
    }

    const termDisplay = formatTermLabel(offlineOccupancySummary.term);
    const dayDisplay = formatDayName(offlineOccupancySummary.day);
    if (offlineCcrpPlan && shouldUseOfflineCcrp) {
      const sum = offlineCcrpPlan.summary;
      const compMs = Math.round(sum.computationTimeMs);
      const meanS = Math.round(sum.meanSeconds);
      const lastS = Math.round(sum.lastSeconds);
      return `On-Device CCRP: ~${compMs} ms • Mean: ${meanS} s • Last: ${lastS} s • M Block KNN: ${offlineOccupancySummary.totalEstimatedOccupancy}/${offlineOccupancySummary.totalBuildingCapacity} (${termDisplay} ${offlineOccupancySummary.year} ${dayDisplay} ${offlineOccupancySummary.slot})`;
    }
    return `M Block Total (Offline KNN): ${offlineOccupancySummary.totalEstimatedOccupancy}/${offlineOccupancySummary.totalBuildingCapacity} people • ${termDisplay} ${offlineOccupancySummary.year} ${dayDisplay} ${offlineOccupancySummary.slot}`;
  }, [
    centralRoute,
    currentRoomId,
    currentRoomOfflineEstimate,
    isEffectiveOffline,
    offlineCcrpPlan,
    offlineOccupancySummary,
    shouldUseOfflineCcrp,
  ]);

  const localizationBadgeText = useMemo(() => {
    if (effectiveIsDetectingInitialLocation) {
      return 'Scanning BLE...';
    }
    if (isManualLocationOverride) {
      return 'Manual Override';
    }
    if (
      localizationInfo?.source === 'on-device-ble' &&
      localizationInfo.usedChunks !== undefined &&
      localizationInfo.maxChunks !== undefined
    ) {
      return `BLE ${localizationInfo.usedChunks}/${localizationInfo.maxChunks}`;
    }
    if (localizationInfo?.source === 'server-ml') {
      return `Server ML (${localizationInfo.confidence}%)`;
    }
    if (isEffectiveOffline) {
      return 'Offline Fallback';
    }
    return 'BLE Standby';
  }, [
    effectiveIsDetectingInitialLocation,
    isEffectiveOffline,
    isManualLocationOverride,
    localizationInfo,
  ]);

  return (
    <SafeAreaProvider>
      {!isStorageHydrated ? (
        <SafeAreaView
          style={styles.safeAreaEntry}
          edges={['top', 'left', 'right', 'bottom']}>
          <StatusBar barStyle="dark-content" />
          <View style={styles.hydrationContainer}>
            <ActivityIndicator size="large" color="#111827" />
            <Text style={styles.hydrationTitle}>M Block Evacuation</Text>
          </View>
        </SafeAreaView>
      ) : appMode === null ? (
        <SafeAreaView
          style={styles.safeAreaEntry}
          edges={['top', 'left', 'right', 'bottom']}>
          <StatusBar barStyle="dark-content" />
          <EntryScreen
            registeredStudents={registeredStudents}
            initialRole={lastAuthRole}
            initialStudentUsername={lastStudentEmailPrefix}
            initialAdminUsername={lastAdminUsername}
            onAuthSuccess={handleAuthSuccess}
          />
        </SafeAreaView>
      ) : (
        <SafeAreaView
          style={styles.safeAreaMain}
          edges={['top', 'left', 'right', 'bottom']}>
          <StatusBar barStyle="dark-content" />

        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {isStudentMode ? 'M Block Evacuation' : 'M Block • Admin'}
            </Text>
            {isStudentMode ? (
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                Izmir University of Economics
              </Text>
            ) : (
              <View style={styles.adminSubRow}>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor: isEffectiveOffline
                        ? '#D97706'
                        : '#16A34A',
                    },
                  ]}
                />
                <Text
                  style={[
                    styles.adminStatusSub,
                    { color: isEffectiveOffline ? '#B45309' : '#15803D' },
                  ]}>
                  {isEffectiveOffline ? 'Offline' : 'Live'}
                </Text>
                {demoTime.enabled ? (
                  <Text style={styles.adminDemoTag}>
                    • DEMO {demoTime.year}
                  </Text>
                ) : null}
              </View>
            )}
          </View>

          <TouchableOpacity
            style={styles.logoutPill}
            onPress={handleLogout}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            activeOpacity={0.8}>
            <Text style={styles.logoutPillText}>Log Out</Text>
          </TouchableOpacity>
        </View>

        {isShakingPhase ? (
          <ShakingScreen
            currentRoomId={currentRoomId}
            graph={GRAPH}
            onShakingStopped={handleShakingStopped}
          />
        ) : (
          <ScrollView
            ref={pagerRef}
            horizontal
            pagingEnabled
            scrollEnabled={!isMapMoving}
            keyboardDismissMode="on-drag"
            showsHorizontalScrollIndicator={false}
            onLayout={handlePagerLayout}
            onMomentumScrollEnd={handlePagerScroll}
            onScrollEndDrag={handlePagerScroll}
            style={styles.pager}>
            <RouteScreen
              pageWidth={effectivePagerWidth}
              appMode={appMode}
              graph={GRAPH}
              activeFloor={detectedFloor}
              detectedFloor={detectedFloor}
              currentRoomId={currentRoomId}
              routeResult={activeRouteResult}
              edgeOverrides={effectiveEdgeOverrides}
              isOffline={isEffectiveOffline}
              localizationBadgeText={localizationBadgeText}
              isManualLocationOverride={isManualLocationOverride}
              isDetectingInitialLocation={effectiveIsDetectingInitialLocation}
              isInitialRouteLoading={isInitialRouteLoading}
              isComputingRoute={isComputingRoute}
              onSelectRoomManual={handleManualSelectRoom}
              onReturnToAutoBle={handleReturnToAutoBle}
              studentOccupancyLine={studentOccupancyLine}
              occupancyHeadline={occupancyHeadline}
              occupancyDetail={occupancyDetail}
              demoTime={demoTime}
              onChangeDemoTime={setDemoTime}
              demoLiveSummaryText={demoLiveSummaryText}
              isMapMoving={isMapMoving}
              onMoveMap={setIsMapMoving}
            />

            <ReportScreen
              pageWidth={effectivePagerWidth}
              appMode={appMode}
              activeFloor={detectedFloor}
              selectedFloor={reportFloor}
              onSelectFloor={setReportFloor}
              passages={reportPassages}
              onUpdatePassageState={updatePassageState}
              isOnlineVoting={!isEffectiveOffline}
              lastVoteFeedback={lastVoteFeedback}
            />

            {!isStudentMode ? (
              <BleTestScreen
                pageWidth={effectivePagerWidth}
                isActiveTab={activeTab === 2}
                isAppActive={isAppActive}
              />
            ) : null}

            {!isStudentMode ? (
              <SettingsScreen
                pageWidth={effectivePagerWidth}
                signedInIdentifier={activeSession?.identifier}
                isManualLocationOverride={isManualLocationOverride}
                isOffline={isOffline}
                onToggleOffline={setIsOffline}
                offlineRoutingMethod={offlineRoutingMethod}
                onChangeOfflineRoutingMethod={setOfflineRoutingMethod}
                isShakingPhase={isShakingPhase}
                onToggleShaking={setIsShakingPhase}
                seismicStatusText={seismicStatusText}
                backendUrl={backendUrl}
                onApplyBackendUrl={handleApplyBackendUrl}
                backendStatus={backendStatus}
                activeBackendUsers={activeBackendUsers}
                isOccupancyFrozen={isOccupancyFrozen}
                onResetLocalData={handleResetLocalData}
              />
            ) : null}
          </ScrollView>
        )}

        {!isShakingPhase ? (
          <View style={styles.bottomBar}>
            <TouchableOpacity
              style={styles.tabItem}
              onPress={() => handleTabPress(0)}
              activeOpacity={0.8}>
              <View
                style={[
                  styles.tabIndicator,
                  activeTab === 0 && styles.tabIndicatorActive,
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  activeTab === 0 && styles.tabLabelActive,
                ]}>
                Route
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.tabItem}
              onPress={() => handleTabPress(1)}
              activeOpacity={0.8}>
              <View
                style={[
                  styles.tabIndicator,
                  activeTab === 1 && styles.tabIndicatorActive,
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  activeTab === 1 && styles.tabLabelActive,
                ]}>
                Report
              </Text>
            </TouchableOpacity>

            {!isStudentMode ? (
              <>
                <TouchableOpacity
                  style={styles.tabItem}
                  onPress={() => handleTabPress(2)}
                  activeOpacity={0.8}>
                  <View
                    style={[
                      styles.tabIndicator,
                      activeTab === 2 && styles.tabIndicatorActive,
                    ]}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.tabLabel,
                      activeTab === 2 && styles.tabLabelActive,
                    ]}>
                    BLE Test
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.tabItem}
                  onPress={() => handleTabPress(3)}
                  activeOpacity={0.8}>
                  <View
                    style={[
                      styles.tabIndicator,
                      activeTab === 3 && styles.tabIndicatorActive,
                    ]}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.tabLabel,
                      activeTab === 3 && styles.tabLabelActive,
                    ]}>
                    Settings
                  </Text>
                </TouchableOpacity>
              </>
            ) : null}
          </View>
        ) : null}
        </SafeAreaView>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeAreaEntry: {
    flex: 1,
    backgroundColor: '#F4F5F7',
  },
  hydrationContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 24,
  },
  hydrationTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#111827',
    letterSpacing: -0.2,
  },
  safeAreaMain: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    alignItems: 'flex-start',
  },
  headerTitle: {
    fontSize: 14.5,
    fontWeight: '800',
    color: '#111827',
  },
  headerSubtitle: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 1,
  },
  adminSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  adminStatusSub: {
    fontSize: 11,
    fontWeight: '700',
  },
  adminDemoTag: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1D4ED8',
  },
  logoutPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  logoutPillText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#B91C1C',
  },
  pager: {
    flex: 1,
    backgroundColor: '#F4F5F7',
  },
  bottomBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
    paddingBottom: 8,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  tabIndicator: {
    width: 28,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'transparent',
    marginBottom: 6,
  },
  tabIndicatorActive: {
    backgroundColor: '#111827',
  },
  tabLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#6B7280',
  },
  tabLabelActive: {
    color: '#111827',
  },
});
