import { PermissionsAndroid, Platform } from 'react-native';
import {
  BleManager,
  ScanMode,
  State,
  Subscription,
} from 'react-native-ble-plx';
import modelKat4 from '../data/model_kat4.json';
import {
  LdaFloorModel,
  LdaFloorModelJson,
  ZoneClassifier,
  ZoneStatus,
} from './ldaLocalizer';

export interface BeaconReading {
  beaconId: string;
  rssi: number;
}

export interface RawBleDevice {
  id: string;
  name: string;
  rssi: number;
  latestRssi: number;
  matchedBeaconKey: string | null;
  isKontakt: boolean;
  batteryPct: number | null;
  frameType: string | null;
  sampleCount: number;
  lastSeen: number;
}

export interface LocalizationResult {
  roomId: string;
  confidence: number;
  source: 'server-ml' | 'on-device-ble' | 'manual-fallback';
  activeBeacons: number;
  usedChunks?: number;
  maxChunks?: number;
  isWarmupComplete?: boolean;
}

export interface ParsedKontaktAdvertisement {
  isKontakt: boolean;
  uniqueId: string | null;
  ldaBeaconId: string | null;
  batteryPct: number | null;
  frameType: 'D00D' | 'FE6A' | 'iBeacon' | null;
  localName?: string | null;
}

export interface BleScanDiagnostics {
  isScanning: boolean;
  lastScanError: string | null;
  lastScanErrorAt: number | null;
  totalCallbacks: number;
  lastCallbackAt: number | null;
}

export interface ParsedRawScanRecord {
  d00dBytes: number[] | null;
  fe6aBytes: number[] | null;
  localName: string | null;
  manufacturerBytes: number[] | null;
}

interface LiveDeviceEntry {
  id: string;
  name: string;
  latestRssi: number;
  recentRssi: number[];
  matchedBeaconKey: string | null;
  isKontakt: boolean;
  batteryPct: number | null;
  frameType: string | null;
  sampleCount: number;
  lastSeen: number;
}

const KONTAKT_IBEACON_UUID = 'f7826da64fa24e988024bc5b71e0893e';

// Strictly ONLY the 4 Double Beacons where iBeacon + 0xD00D share one transmission.
// zvPw7A Asset Tag iBeacon (3-10) is NEVER listed here and stays strictly excluded (ACIKLAMA.txt §7).
const DOUBLE_BEACON_IBEACON_MAP: Record<string, string> = {
  '1-120': 'igAb',
  '2-320': 'yC5V',
  '4-33151': 'Aqqw',
  '5-520': '0Xhb',
};

const LIVE_DEVICE_TTL_MS = 10_000;
const ROLLING_RSSI_WINDOW = 5;
const PACKET_PRUNE_INTERVAL_MS = 2_000;
const SCAN_ERROR_RETRY_COOLDOWN_MS = 6_000;

let activeFloorModel: LdaFloorModel = new LdaFloorModel(
  modelKat4 as LdaFloorModelJson
);
let zoneClassifier: ZoneClassifier = new ZoneClassifier(activeFloorModel);

export function setActiveFloorModel(modelJson: LdaFloorModelJson): void {
  activeFloorModel = new LdaFloorModel(modelJson);
  zoneClassifier = new ZoneClassifier(activeFloorModel);
}

export function getActiveFloorModel(): LdaFloorModel {
  return activeFloorModel;
}

export function getActiveTargetBeacons(): string[] {
  return [...activeFloorModel.beaconlar];
}

export function resetZoneClassifier(): void {
  zoneClassifier.reset();
}

export function getLiveZoneStatus(nowSec: number = Date.now() / 1000): ZoneStatus {
  return zoneClassifier.getStatus(nowSec);
}

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64ToBytes(b64: string): number[] {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = B64_CHARS.indexOf(clean[i]);
    const c2 = B64_CHARS.indexOf(clean[i + 1]);
    const c3 = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2]) : -1;
    const c4 = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3]) : -1;
    if (c1 < 0 || c2 < 0) {
      break;
    }
    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) {
      bytes.push(((c2 & 15) << 4) | (c3 >> 2));
    }
    if (c4 >= 0) {
      bytes.push(((c3 & 3) << 6) | c4);
    }
  }
  return bytes;
}

function bytesToAscii(bytes: number[]): string {
  return bytes
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ''))
    .join('');
}

function bytesToHex(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Extracts Kontakt Secure Profile (0xFE6A) unique ID and battery percentage.
 * Supports both raw 0x02 status frame (`02 08 02 0C 64 04 7A 76 50 77 37 41` -> "zvPw7A")
 * and length-prefixed variants.
 */
function parseFe6aPayload(bytes: number[]): {
  uniqueId: string | null;
  batteryPct: number | null;
} {
  let headerOffset = -1;
  if (bytes.length >= 7 && bytes[0] === 0x02) {
    headerOffset = 0;
  } else if (
    bytes.length >= 8 &&
    bytes[1] === 0x02 &&
    (bytes[0] === bytes.length - 1 || bytes[0] >= 6)
  ) {
    headerOffset = 1;
  }

  if (headerOffset < 0) {
    return { uniqueId: null, batteryPct: null };
  }

  const batteryByte = bytes[headerOffset + 4];
  const batteryPct =
    batteryByte !== undefined && batteryByte <= 100 ? batteryByte : null;
  const tail = bytes.slice(headerOffset + 6);

  let idBytes = tail;
  if (
    tail.length >= 2 &&
    tail[0] > 0 &&
    tail[0] < 32 &&
    tail.length >= 1 + tail[0]
  ) {
    idBytes = tail.slice(1, 1 + tail[0]);
  }

  const ascii = bytesToAscii(idBytes).trim();
  const match = ascii.match(/^[A-Za-z0-9]{4,8}/);
  return {
    uniqueId: match ? match[0] : ascii || null,
    batteryPct,
  };
}

function parseD00dPayload(bytes: number[]): {
  uniqueId: string | null;
  batteryPct: number | null;
} {
  let uniqueId: string | null = null;
  let batteryPct: number | null = null;
  if (bytes.length >= 4) {
    uniqueId = bytesToAscii(bytes.slice(0, 4)).trim() || null;
  }
  if (bytes.length >= 7) {
    batteryPct = bytes[6] <= 100 ? bytes[6] : null;
  }
  return { uniqueId, batteryPct };
}

function isAppleIBeaconBytes(
  bytes: number[] | null | undefined
): bytes is number[] {
  return (
    !!bytes &&
    bytes.length >= 25 &&
    bytes[0] === 0x4c &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x02 &&
    bytes[3] === 0x15
  );
}

/**
 * Parses the full 62-byte Android BLE rawScanRecord (primary advertisement +
 * 0x00 padding + Scan Response).
 *
 * CRITICAL: Does NOT stop on length === 0x00 padding at byte 30, because
 * MultiplatformBleAdapter (react-native-ble-plx on Android) truncates at the
 * first 0x00 and drops the Scan Response (bytes 31..61) where Kontakt Double
 * Beacons broadcast 0xD00D Service Data.
 */
export function parseRawScanRecord(
  rawScanRecordB64: string | null | undefined
): ParsedRawScanRecord {
  const result: ParsedRawScanRecord = {
    d00dBytes: null,
    fe6aBytes: null,
    localName: null,
    manufacturerBytes: null,
  };

  if (!rawScanRecordB64) {
    return result;
  }

  const bytes = base64ToBytes(rawScanRecordB64);
  let offset = 0;

  while (offset < bytes.length) {
    const len = bytes[offset];
    if (len === 0) {
      offset += 1;
      continue;
    }
    if (offset + 1 + len > bytes.length) {
      if (offset < 31 && bytes.length >= 32) {
        offset = 31;
        continue;
      }
      break;
    }

    const adType = bytes[offset + 1];
    const data = bytes.slice(offset + 2, offset + 1 + len);

    if (adType === 0x16 && data.length >= 2) {
      const uuid16 = data[0] | (data[1] << 8);
      const payload = data.slice(2);
      if (uuid16 === 0xd00d) {
        if (payload.length >= 4 || !result.d00dBytes) {
          result.d00dBytes = payload;
        }
      } else if (uuid16 === 0xfe6a) {
        if (payload.length >= 7 || !result.fe6aBytes) {
          result.fe6aBytes = payload;
        }
      }
    } else if (adType === 0x08 || adType === 0x09) {
      const parsedName = bytesToAscii(data).trim();
      if (parsedName && (adType === 0x09 || !result.localName)) {
        result.localName = parsedName;
      }
    } else if (adType === 0xff) {
      const isAppleIBeacon =
        data.length >= 4 &&
        data[0] === 0x4c &&
        data[1] === 0x00 &&
        data[2] === 0x02 &&
        data[3] === 0x15;
      if (isAppleIBeacon || !result.manufacturerBytes) {
        result.manufacturerBytes = data;
      }
    }

    offset += 1 + len;
  }

  return result;
}

export function parseKontaktAdvertisement(
  serviceData: Record<string, string> | null,
  manufacturerDataB64: string | null,
  rawName: string,
  rawScanRecordB64?: string | null
): ParsedKontaktAdvertisement {
  const rawParsed = rawScanRecordB64
    ? parseRawScanRecord(rawScanRecordB64)
    : null;
  const effectiveName = rawName.trim() || rawParsed?.localName || '';

  let isKontakt = effectiveName.toLowerCase().startsWith('kontakt');
  let uniqueId: string | null = null;
  let ldaBeaconId: string | null = null;
  let batteryPct: number | null = null;
  let frameType: 'D00D' | 'FE6A' | 'iBeacon' | null = null;

  // Layer 1: Parsed serviceData (iOS + Android primary ADV packets such as zvPw7A 0xFE6A)
  if (serviceData) {
    let d00dPayload: string | undefined;
    let fe6aPayload: string | undefined;

    Object.keys(serviceData).forEach((rawKey) => {
      const k = rawKey.toLowerCase();
      if (
        !d00dPayload &&
        (k === 'd00d' ||
          k === '0xd00d' ||
          k === '0000d00d' ||
          k.startsWith('0000d00d-'))
      ) {
        d00dPayload = serviceData[rawKey];
      } else if (
        !fe6aPayload &&
        (k === 'fe6a' ||
          k === '0xfe6a' ||
          k === '0000fe6a' ||
          k.startsWith('0000fe6a-'))
      ) {
        fe6aPayload = serviceData[rawKey];
      }
    });

    if (d00dPayload) {
      const bytes = base64ToBytes(d00dPayload);
      isKontakt = true;
      frameType = 'D00D';
      const parsedD00d = parseD00dPayload(bytes);
      uniqueId = parsedD00d.uniqueId;
      ldaBeaconId = parsedD00d.uniqueId;
      batteryPct = parsedD00d.batteryPct;
    } else if (fe6aPayload) {
      const bytes = base64ToBytes(fe6aPayload);
      isKontakt = true;
      frameType = 'FE6A';
      const parsedFe6a = parseFe6aPayload(bytes);
      uniqueId = parsedFe6a.uniqueId;
      ldaBeaconId = parsedFe6a.uniqueId;
      batteryPct = parsedFe6a.batteryPct;
    }
  }

  // Layer 2: Android rawScanRecord Scan Response (bytes 31..61 after 0x00 padding)
  if (!ldaBeaconId && rawParsed) {
    if (rawParsed.d00dBytes) {
      isKontakt = true;
      frameType = 'D00D';
      const parsedD00d = parseD00dPayload(rawParsed.d00dBytes);
      uniqueId = parsedD00d.uniqueId;
      ldaBeaconId = parsedD00d.uniqueId;
      if (parsedD00d.batteryPct !== null) {
        batteryPct = parsedD00d.batteryPct;
      }
    } else if (rawParsed.fe6aBytes) {
      isKontakt = true;
      frameType = 'FE6A';
      const parsedFe6a = parseFe6aPayload(rawParsed.fe6aBytes);
      uniqueId = parsedFe6a.uniqueId;
      ldaBeaconId = parsedFe6a.uniqueId;
      if (parsedFe6a.batteryPct !== null) {
        batteryPct = parsedFe6a.batteryPct;
      }
    }
  }

  // Layer 3: Double Beacon iBeacon safety net (ONLY the 4 Double Beacons where
  // iBeacon + 0xD00D share one radio transmission). zvPw7A_iB (3-10) is NEVER
  // mapped here and remains strictly excluded from LDA (ACIKLAMA.txt §7).
  const primaryMBytes = manufacturerDataB64
    ? base64ToBytes(manufacturerDataB64)
    : null;
  const mBytes = isAppleIBeaconBytes(primaryMBytes)
    ? primaryMBytes
    : isAppleIBeaconBytes(rawParsed?.manufacturerBytes)
      ? rawParsed!.manufacturerBytes
      : null;

  if (mBytes) {
    const uuidHex = bytesToHex(mBytes.slice(4, 20));
    if (uuidHex === KONTAKT_IBEACON_UUID) {
      isKontakt = true;
      const major = (mBytes[20] << 8) | mBytes[21];
      const minor = (mBytes[22] << 8) | mBytes[23];
      const pairKey = `${major}-${minor}`;
      const mappedDoubleBeaconId = DOUBLE_BEACON_IBEACON_MAP[pairKey];

      if (!ldaBeaconId && mappedDoubleBeaconId) {
        uniqueId = mappedDoubleBeaconId;
        ldaBeaconId = mappedDoubleBeaconId;
        frameType = 'D00D';
      } else {
        frameType = frameType || 'iBeacon';
        if (!uniqueId) {
          uniqueId = `iB:${major}-${minor}`;
        }
      }
    }
  }

  // Final fallback: Local Name explicitly contains a 4-char active 0xD00D target
  // beacon ID (e.g. "Kontakt 0Xhb", "Kontakt igAb"), strictly excluding zvPw7A.
  if (!ldaBeaconId && effectiveName) {
    const tokens = effectiveName.split(/[\s_-]+/).filter(Boolean);
    const matchedTarget = activeFloorModel.beaconlar.find(
      (id) => id.length === 4 && id !== 'zvPw7A' && tokens.includes(id)
    );
    if (matchedTarget) {
      isKontakt = true;
      uniqueId = matchedTarget;
      ldaBeaconId = matchedTarget;
      frameType = 'D00D';
    }
  }

  return {
    isKontakt,
    uniqueId,
    ldaBeaconId,
    batteryPct,
    frameType,
    localName: effectiveName || null,
  };
}

let bleManager: BleManager | null = null;
let isContinuousScanActive = false;
let startScanPromise: Promise<boolean> | null = null;
let scanSessionNonce = 0;
let btStateSubscription: Subscription | null = null;
let lastLivePruneMs = 0;
let lastScanError: string | null = null;
let lastScanErrorAt: number | null = null;
let totalCallbacks = 0;
let lastCallbackAt: number | null = null;

const liveDeviceMap = new Map<string, LiveDeviceEntry>();

function getBleManager(): BleManager | null {
  if (bleManager) {
    return bleManager;
  }
  try {
    bleManager = new BleManager();
    return bleManager;
  } catch {
    return null;
  }
}

function pruneStaleLiveDevices(nowMs: number): void {
  liveDeviceMap.forEach((entry, deviceId) => {
    if (nowMs - entry.lastSeen > LIVE_DEVICE_TTL_MS) {
      liveDeviceMap.delete(deviceId);
    }
  });
  lastLivePruneMs = nowMs;
}

export async function getBluetoothState(): Promise<string> {
  const manager = getBleManager();
  if (!manager) {
    return 'Unavailable';
  }
  try {
    const state = await manager.state();
    return String(state);
  } catch {
    return 'Error';
  }
}

/**
 * Waits for the BLE adapter state to settle out of transient startup states
 * (`State.Unknown` / `State.Resetting`), which iOS CoreBluetooth typically
 * reports for ~200–500 ms right after `new BleManager()` is instantiated.
 */
export async function waitForBluetoothReady(
  timeoutMs: number = 1800
): Promise<string> {
  const manager = getBleManager();
  if (!manager) {
    return 'Unavailable';
  }

  let initialState: State;
  try {
    initialState = await manager.state();
  } catch {
    return 'Error';
  }

  if (initialState !== State.Unknown && initialState !== State.Resetting) {
    return String(initialState);
  }

  return new Promise<string>((resolve) => {
    let settled = false;
    let latestState: State = initialState;
    let sub: Subscription | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (finalState: string) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (sub) {
        try {
          sub.remove();
        } catch {}
        sub = null;
      }
      resolve(finalState);
    };

    timer = setTimeout(() => {
      manager
        .state()
        .then((s) => finish(String(s)))
        .catch(() => finish(String(latestState)));
    }, Math.max(0, timeoutMs));

    try {
      sub = manager.onStateChange((nextState) => {
        latestState = nextState;
        if (nextState !== State.Unknown && nextState !== State.Resetting) {
          finish(String(nextState));
        }
      }, true);
      if (settled && sub) {
        try {
          sub.remove();
        } catch {}
        sub = null;
      }
    } catch {
      finish(String(latestState));
    }
  });
}

export async function hasBlePermissions(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    const manager = getBleManager();
    if (!manager) {
      return false;
    }
    try {
      const state = await manager.state();
      return state === State.PoweredOn || state === State.PoweredOff;
    } catch {
      return false;
    }
  }
  if (Platform.OS !== 'android') {
    return true;
  }
  try {
    if (Number(Platform.Version) >= 31) {
      const [scanOk, connectOk, fineOk] = await Promise.all([
        PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN),
        PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT
        ),
        PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
        ),
      ]);
      return scanOk && connectOk && fineOk;
    }
    return await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
  } catch {
    return false;
  }
}

export async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    await waitForBluetoothReady(1200);
    return await hasBlePermissions();
  }
  if (Platform.OS !== 'android') {
    return true;
  }
  try {
    if (Number(Platform.Version) >= 31) {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);
      return (
        granted[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] ===
          PermissionsAndroid.RESULTS.GRANTED &&
        granted[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] ===
          PermissionsAndroid.RESULTS.GRANTED &&
        granted[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] ===
          PermissionsAndroid.RESULTS.GRANTED
      );
    }
    const locationGranted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
    return locationGranted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export function isContinuousBleScanRunning(): boolean {
  return isContinuousScanActive;
}

export function getBleScanDiagnostics(): BleScanDiagnostics {
  return {
    isScanning: isContinuousScanActive,
    lastScanError,
    lastScanErrorAt,
    totalCallbacks,
    lastCallbackAt,
  };
}

/**
 * Ensures the single continuous background BLE scanner is running.
 * Safe to call repeatedly from both App.tsx and BleTestScreen.tsx without
 * restarting or causing overlapping startDeviceScan/stopDeviceScan calls.
 */
export async function ensureContinuousBleScanStarted(options?: {
  requestPermission?: boolean;
  force?: boolean;
}): Promise<boolean> {
  if (isContinuousScanActive) {
    return true;
  }
  if (
    !isContinuousScanActive &&
    lastScanErrorAt !== null &&
    Date.now() - lastScanErrorAt < SCAN_ERROR_RETRY_COOLDOWN_MS &&
    options?.force !== true
  ) {
    return false;
  }
  if (startScanPromise) {
    return startScanPromise;
  }

  const shouldRequestPermission = options?.requestPermission ?? true;
  const sessionNonce = scanSessionNonce;

  const currentPromise = (async () => {
    const manager = getBleManager();
    if (!manager) {
      return false;
    }

    let granted = await hasBlePermissions();
    if (sessionNonce !== scanSessionNonce) {
      return false;
    }
    if (!granted && shouldRequestPermission) {
      granted = await requestBlePermissions();
      if (sessionNonce !== scanSessionNonce) {
        return false;
      }
    }
    if (!granted) {
      return false;
    }

    // Register Bluetooth adapter state listener BEFORE checking PoweredOn so iOS
    // CoreBluetooth startup transitions (Unknown -> PoweredOn) and subsequent
    // BT off/on toggles on both iOS and Android automatically resume scanning.
    if (!btStateSubscription) {
      btStateSubscription = manager.onStateChange((nextState) => {
        if (nextState === State.PoweredOn) {
          if (!isContinuousScanActive) {
            if (startScanPromise) {
              startScanPromise.finally(() => {
                if (!isContinuousScanActive) {
                  ensureContinuousBleScanStarted({
                    requestPermission: false,
                    force: true,
                  });
                }
              });
            } else {
              ensureContinuousBleScanStarted({
                requestPermission: false,
                force: true,
              });
            }
          }
        } else if (isContinuousScanActive) {
          isContinuousScanActive = false;
          try {
            manager.stopDeviceScan();
          } catch {}
        }
      }, false);
    }

    let btState: State;
    try {
      btState = await manager.state();
    } catch {
      return false;
    }
    if (sessionNonce !== scanSessionNonce) {
      return false;
    }
    if (btState !== State.PoweredOn) {
      return false;
    }

    const scanOptions =
      Platform.OS === 'android'
        ? { allowDuplicates: true, scanMode: ScanMode.LowLatency }
        : { allowDuplicates: true };

    try {
      if (sessionNonce !== scanSessionNonce) {
        return false;
      }
      isContinuousScanActive = true;
      if (options?.force) {
        lastScanError = null;
        lastScanErrorAt = null;
      }
      manager.startDeviceScan(null, scanOptions, (error, device) => {
        if (sessionNonce !== scanSessionNonce) {
          try {
            manager.stopDeviceScan();
          } catch {}
          return;
        }
        if (error) {
          lastScanError = error?.message || String(error);
          lastScanErrorAt = Date.now();
          isContinuousScanActive = false;
          try {
            manager.stopDeviceScan();
          } catch {}
          return;
        }
        if (!device) {
          return;
        }

        const nowMs = Date.now();
        totalCallbacks += 1;
        lastCallbackAt = nowMs;
        lastScanError = null;
        lastScanErrorAt = null;

        if (
          !device ||
          device.rssi == null ||
          !Number.isFinite(device.rssi) ||
          device.rssi >= 0
        ) {
          return;
        }

        const rawName = (device.name || device.localName || '').trim();
        const rawScanRecord =
          (device as { rawScanRecord?: string | null }).rawScanRecord ?? null;
        const parsed = parseKontaktAdvertisement(
          device.serviceData,
          device.manufacturerData,
          rawName,
          rawScanRecord
        );
        const meaningfulName = rawName || parsed.localName || '';

        // Feed raw 0xD00D and 0xFE6A packets immediately (without averaging) into the LDA stream.
        // iBeacon frames are strictly excluded per ACIKLAMA.txt §7.
        if (
          parsed.ldaBeaconId &&
          (parsed.frameType === 'D00D' || parsed.frameType === 'FE6A') &&
          device.rssi < 0
        ) {
          zoneClassifier.addPacket(nowMs / 1000, parsed.ldaBeaconId, device.rssi);
        }

        const tagKey = parsed.ldaBeaconId || parsed.uniqueId || null;

        const existing = liveDeviceMap.get(device.id);
        if (existing) {
          existing.latestRssi = device.rssi;
          existing.recentRssi.push(device.rssi);
          if (existing.recentRssi.length > ROLLING_RSSI_WINDOW) {
            existing.recentRssi.shift();
          }
          existing.sampleCount += 1;
          existing.lastSeen = nowMs;

          if (parsed.isKontakt) {
            existing.isKontakt = true;
          }
          if (parsed.ldaBeaconId) {
            existing.matchedBeaconKey = parsed.ldaBeaconId;
            existing.name = parsed.ldaBeaconId;
          } else if (parsed.uniqueId && !existing.matchedBeaconKey) {
            existing.matchedBeaconKey = parsed.uniqueId;
            existing.name = parsed.uniqueId;
          } else if (
            existing.name === 'Unnamed BLE Device' &&
            meaningfulName.length > 0
          ) {
            existing.name = meaningfulName;
          }
          if (parsed.batteryPct !== null) {
            existing.batteryPct = parsed.batteryPct;
          }
          if (
            parsed.frameType &&
            (parsed.frameType !== 'iBeacon' || !existing.frameType)
          ) {
            existing.frameType = parsed.frameType;
          }
        } else {
          liveDeviceMap.set(device.id, {
            id: device.id,
            name:
              parsed.ldaBeaconId ||
              parsed.uniqueId ||
              meaningfulName ||
              'Unnamed BLE Device',
            latestRssi: device.rssi,
            recentRssi: [device.rssi],
            matchedBeaconKey: tagKey,
            isKontakt: parsed.isKontakt,
            batteryPct: parsed.batteryPct,
            frameType: parsed.frameType,
            sampleCount: 1,
            lastSeen: nowMs,
          });
        }

        if (nowMs - lastLivePruneMs >= PACKET_PRUNE_INTERVAL_MS) {
          pruneStaleLiveDevices(nowMs);
        }
      });
      return true;
    } catch (error) {
      lastScanError =
        (error as { message?: string } | null)?.message || String(error);
      lastScanErrorAt = Date.now();
      isContinuousScanActive = false;
      return false;
    }
  })().finally(() => {
    if (startScanPromise === currentPromise) {
      startScanPromise = null;
    }
  });

  startScanPromise = currentPromise;
  return currentPromise;
}

export async function refreshContinuousBleScanOnForeground(): Promise<boolean> {
  scanSessionNonce += 1;
  isContinuousScanActive = false;
  startScanPromise = null;
  lastScanError = null;
  lastScanErrorAt = null;
  if (bleManager) {
    try {
      bleManager.stopDeviceScan();
    } catch {}
  }
  return ensureContinuousBleScanStarted({
    requestPermission: false,
    force: true,
  });
}

export function stopContinuousBleScan(): void {
  scanSessionNonce += 1;
  isContinuousScanActive = false;
  startScanPromise = null;
  if (btStateSubscription) {
    try {
      btStateSubscription.remove();
    } catch {}
    btStateSubscription = null;
  }
  if (bleManager) {
    try {
      bleManager.stopDeviceScan();
    } catch {}
  }
  liveDeviceMap.clear();
}

/**
 * Returns all BLE devices heard within the last 10 seconds, sorted strongest
 * RSSI first, without starting or stopping any BLE scan.
 */
export function getLiveBleDevicesSnapshot(
  nowMs: number = Date.now()
): RawBleDevice[] {
  pruneStaleLiveDevices(nowMs);

  const results: RawBleDevice[] = [];
  liveDeviceMap.forEach((entry) => {
    const rollingAvg = Math.round(
      entry.recentRssi.reduce((acc, v) => acc + v, 0) / entry.recentRssi.length
    );
    results.push({
      id: entry.id,
      name: entry.name,
      rssi: rollingAvg,
      latestRssi: entry.latestRssi,
      matchedBeaconKey: entry.matchedBeaconKey,
      isKontakt: entry.isKontakt,
      batteryPct: entry.batteryPct,
      frameType: entry.frameType,
      sampleCount: entry.sampleCount,
      lastSeen: entry.lastSeen,
    });
  });

  results.sort((a, b) => b.rssi - a.rssi || b.lastSeen - a.lastSeen);
  return results;
}

/**
 * Reads the current on-device localization directly from the continuous
 * ZoneClassifier stream (with 30s TTL pruning), without starting or stopping scans.
 */
export function getCurrentLocalization(
  fallbackRoomId: string
): LocalizationResult {
  const nowMs = Date.now();
  const ldaStatus = zoneClassifier.getStatus(nowMs / 1000);

  if (ldaStatus.zone !== null) {
    // Honest window-stability readiness percentage (usedChunks / maxChunks),
    // NOT raw LDA posterior probability (ACIKLAMA.txt §8).
    const readinessPct = Math.round(
      (ldaStatus.usedChunks / ldaStatus.maxChunks) * 100
    );
    const activeLdaBeacons = Object.values(
      ldaStatus.latestBeaconMedians
    ).filter((v) => v !== null).length;

    return {
      roomId: ldaStatus.zone,
      confidence: readinessPct,
      source: 'on-device-ble',
      activeBeacons: activeLdaBeacons,
      usedChunks: ldaStatus.usedChunks,
      maxChunks: ldaStatus.maxChunks,
      isWarmupComplete: ldaStatus.isWarmupComplete,
    };
  }

  return {
    roomId: fallbackRoomId,
    confidence: 0,
    source: 'manual-fallback',
    activeBeacons: 0,
    usedChunks: 0,
    maxChunks: ldaStatus.maxChunks,
    isWarmupComplete: false,
  };
}
