import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State } from 'react-native-ble-plx';

export interface BeaconReading {
  beaconId: string;
  rssi: number;
}

export interface RawBleDevice {
  id: string;
  name: string;
  rssi: number;
  matchedBeaconKey: string | null;
  mappedRoomId: string | null;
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
}

const BACKEND_LOCALIZE_URL = 'http://10.0.2.2:8000/api/v1/localize';

const KONTAKT_D00D = '0000d00d-0000-1000-8000-00805f9b34fb';
const KONTAKT_FE6A = '0000fe6a-0000-1000-8000-00805f9b34fb';
const EDDYSTONE_FEAA = '0000feaa-0000-1000-8000-00805f9b34fb';
const KONTAKT_IBEACON_UUID = 'f7826da64fa24e988024bc5b71e0893e';

export const BEACON_ROOM_MAP: Record<string, string> = {
  B1: 'M103',
  B2: 'M104',
  B3: 'M101',
  B4: 'M105',
  B5: 'M102',
};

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

function parseKontaktAdvertisement(
  serviceData: Record<string, string> | null,
  manufacturerDataB64: string | null,
  rawName: string
): {
  isKontakt: boolean;
  uniqueId: string | null;
  batteryPct: number | null;
  frameType: string | null;
} {
  let isKontakt = rawName.toLowerCase().startsWith('kontakt');
  let uniqueId: string | null = null;
  let batteryPct: number | null = null;
  let frameType: string | null = null;

  if (serviceData) {
    const normalized: Record<string, string> = {};
    Object.keys(serviceData).forEach((k) => {
      normalized[k.toLowerCase()] = serviceData[k];
    });

    if (normalized[KONTAKT_D00D]) {
      const bytes = base64ToBytes(normalized[KONTAKT_D00D]);
      isKontakt = true;
      frameType = 'D00D';
      if (bytes.length >= 4) {
        uniqueId = bytesToAscii(bytes.slice(0, 4)) || null;
      }
      if (bytes.length >= 7) {
        batteryPct = bytes[6];
      }
    } else if (normalized[KONTAKT_FE6A]) {
      const bytes = base64ToBytes(normalized[KONTAKT_FE6A]);
      isKontakt = true;
      frameType = 'FE6A';
      if (bytes.length >= 7 && bytes[0] === 0x02) {
        uniqueId = bytesToAscii(bytes.slice(6)) || null;
        batteryPct = bytes[4];
      }
    } else if (normalized[EDDYSTONE_FEAA]) {
      isKontakt = true;
      frameType = 'EDDYSTONE';
    }
  }

  if (manufacturerDataB64) {
    const mBytes = base64ToBytes(manufacturerDataB64);
    if (
      mBytes.length >= 25 &&
      mBytes[0] === 0x4c &&
      mBytes[1] === 0x00 &&
      mBytes[2] === 0x02 &&
      mBytes[3] === 0x15
    ) {
      const uuidHex = bytesToHex(mBytes.slice(4, 20));
      if (uuidHex === KONTAKT_IBEACON_UUID) {
        isKontakt = true;
        frameType = frameType || 'iBeacon';
        const major = (mBytes[20] << 8) | mBytes[21];
        const minor = (mBytes[22] << 8) | mBytes[23];
        if (!uniqueId) {
          uniqueId = `iB:${major}-${minor}`;
        }
      }
    }
  }

  return { isKontakt, uniqueId, batteryPct, frameType };
}

let bleManager: BleManager | null = null;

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

export async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }
  if (Platform.Version >= 31) {
    const granted = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    ]);
    return (
      granted[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] ===
        PermissionsAndroid.RESULTS.GRANTED &&
      granted[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] ===
        PermissionsAndroid.RESULTS.GRANTED
    );
  }
  const locationGranted = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
  );
  return locationGranted === PermissionsAndroid.RESULTS.GRANTED;
}

export async function scanAllBleDevices(
  durationMs = 2500
): Promise<RawBleDevice[]> {
  const manager = getBleManager();
  if (!manager) {
    return [];
  }

  const btState = await manager.state();
  if (btState !== State.PoweredOn) {
    return [];
  }

  const deviceMap = new Map<
    string,
    {
      id: string;
      name: string;
      rssiList: number[];
      matchedBeaconKey: string | null;
      isKontakt: boolean;
      batteryPct: number | null;
      frameType: string | null;
      lastSeen: number;
    }
  >();

  return new Promise((resolve) => {
    manager.startDeviceScan(null, { allowDuplicates: true }, (error, device) => {
      if (error || !device || device.rssi === null) {
        return;
      }
      const rawName = (device.name || device.localName || '').trim();
      const parsed = parseKontaktAdvertisement(
        device.serviceData,
        device.manufacturerData,
        rawName
      );

      const tagKey =
        parsed.uniqueId ||
        Object.keys(BEACON_ROOM_MAP).find(
          (key) =>
            rawName.toUpperCase().includes(key) ||
            device.id.toUpperCase().includes(key)
        ) ||
        null;

      const existing = deviceMap.get(device.id);
      if (existing) {
        existing.rssiList.push(device.rssi);
        existing.lastSeen = Date.now();
        if (parsed.isKontakt) {
          existing.isKontakt = true;
        }
        if (parsed.uniqueId) {
          existing.matchedBeaconKey = parsed.uniqueId;
          existing.name = parsed.uniqueId;
        }
        if (parsed.batteryPct !== null) {
          existing.batteryPct = parsed.batteryPct;
        }
        if (parsed.frameType) {
          existing.frameType = parsed.frameType;
        }
      } else {
        deviceMap.set(device.id, {
          id: device.id,
          name: parsed.uniqueId || rawName || 'Unnamed BLE Device',
          rssiList: [device.rssi],
          matchedBeaconKey: tagKey,
          isKontakt: parsed.isKontakt,
          batteryPct: parsed.batteryPct,
          frameType: parsed.frameType,
          lastSeen: Date.now(),
        });
      }
    });

    setTimeout(() => {
      manager.stopDeviceScan();
      const results: RawBleDevice[] = [];
      deviceMap.forEach((entry) => {
        const avgRssi = Math.round(
          entry.rssiList.reduce((acc, v) => acc + v, 0) / entry.rssiList.length
        );
        results.push({
          id: entry.id,
          name: entry.name,
          rssi: avgRssi,
          matchedBeaconKey: entry.matchedBeaconKey,
          mappedRoomId: entry.matchedBeaconKey
            ? BEACON_ROOM_MAP[entry.matchedBeaconKey] || null
            : null,
          isKontakt: entry.isKontakt,
          batteryPct: entry.batteryPct,
          frameType: entry.frameType,
          sampleCount: entry.rssiList.length,
          lastSeen: entry.lastSeen,
        });
      });
      results.sort((a, b) => b.rssi - a.rssi);
      resolve(results);
    }, durationMs);
  });
}

export async function scanBleBeacons(
  durationMs = 2500
): Promise<BeaconReading[]> {
  const allDevices = await scanAllBleDevices(durationMs);
  return allDevices
    .filter((d) => d.isKontakt || d.matchedBeaconKey !== null)
    .map((d) => ({
      beaconId: d.matchedBeaconKey || d.id,
      rssi: d.rssi,
    }));
}

export async function resolveUserLocation(
  isOffline: boolean,
  fallbackRoomId: string
): Promise<LocalizationResult> {
  const beacons = await scanBleBeacons(2000);

  if (beacons.length === 0) {
    return {
      roomId: fallbackRoomId,
      confidence: 94,
      source: 'manual-fallback',
      activeBeacons: 0,
    };
  }

  if (!isOffline) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const response = await fetch(BACKEND_LOCALIZE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          building: 'M_BLOCK',
          floor: 1,
          readings: beacons,
          timestamp: Date.now(),
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        if (data?.room_id) {
          return {
            roomId: String(data.room_id),
            confidence: Number(data.confidence || 96),
            source: 'server-ml',
            activeBeacons: beacons.length,
          };
        }
      }
    } catch {}
  }

  const strongest = [...beacons].sort((a, b) => b.rssi - a.rssi)[0];
  const matchedRoom = BEACON_ROOM_MAP[strongest.beaconId] || fallbackRoomId;
  const clampedRssi = Math.max(-95, Math.min(-45, strongest.rssi));
  const confidence = Math.round(70 + ((clampedRssi + 95) / 50) * 28);

  return {
    roomId: matchedRoom,
    confidence,
    source: 'on-device-ble',
    activeBeacons: beacons.length,
  };
}