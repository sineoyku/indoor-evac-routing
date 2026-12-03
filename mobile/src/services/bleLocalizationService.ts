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

export const BEACON_ROOM_MAP: Record<string, string> = {
  B1: 'M103',
  B2: 'M104',
  B3: 'M101',
  B4: 'M105',
  B5: 'M102',
};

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
      lastSeen: number;
    }
  >();

  return new Promise((resolve) => {
    manager.startDeviceScan(null, { allowDuplicates: true }, (error, device) => {
      if (error || !device || device.rssi === null) {
        return;
      }
      const rawName = (device.name || device.localName || '').trim();
      const matchedKey =
        Object.keys(BEACON_ROOM_MAP).find(
          (key) =>
            rawName.toUpperCase().includes(key) ||
            device.id.toUpperCase().includes(key)
        ) || null;

      const existing = deviceMap.get(device.id);
      if (existing) {
        existing.rssiList.push(device.rssi);
        existing.lastSeen = Date.now();
        if (!existing.name && rawName) {
          existing.name = rawName;
        }
      } else {
        deviceMap.set(device.id, {
          id: device.id,
          name: rawName || 'Unnamed BLE Device',
          rssiList: [device.rssi],
          matchedBeaconKey: matchedKey,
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
            ? BEACON_ROOM_MAP[entry.matchedBeaconKey]
            : null,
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
    .filter((d) => d.matchedBeaconKey !== null)
    .map((d) => ({
      beaconId: d.matchedBeaconKey as string,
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