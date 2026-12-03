import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Dimensions,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  getBluetoothState,
  RawBleDevice,
  requestBlePermissions,
  scanAllBleDevices,
} from '../services/bleLocalizationService';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

const TEST_LOCATIONS = [
  'M101',
  'M102',
  'M103',
  'M104',
  'M105',
  'Corridor_W',
  'Corridor_C',
  'Corridor_E',
  'Stair_W',
  'Stair_E',
];

function getSignalPercent(rssi: number): number {
  const clamped = Math.max(-100, Math.min(-40, rssi));
  return Math.round(((clamped + 100) / 60) * 100);
}

function getSignalColor(rssi: number): string {
  if (rssi >= -65) {
    return '#16A34A';
  }
  if (rssi >= -80) {
    return '#D97706';
  }
  return '#DC2626';
}

export function BleTestScreen() {
  const [devices, setDevices] = useState<RawBleDevice[]>([]);
  const [btState, setBtState] = useState<string>('Checking...');
  const [permissionOk, setPermissionOk] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [autoScan, setAutoScan] = useState<boolean>(false);
  const [onlyMBlock, setOnlyMBlock] = useState<boolean>(false);
  const [groundTruthRoom, setGroundTruthRoom] = useState<string>('M103');
  const [spotNote, setSpotNote] = useState<string>('');
  const [lastScanTime, setLastScanTime] = useState<string>('Not scanned yet');

  const triggerScan = useCallback(async () => {
    if (isScanning) {
      return;
    }
    setIsScanning(true);
    const granted = await requestBlePermissions();
    setPermissionOk(granted);
    const adapterState = await getBluetoothState();
    setBtState(adapterState);

    if (granted && adapterState === 'PoweredOn') {
      const found = await scanAllBleDevices(2200);
      setDevices(found);
      const now = new Date();
      setLastScanTime(
        `${String(now.getHours()).padStart(2, '0')}:${String(
          now.getMinutes()
        ).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
      );
    }
    setIsScanning(false);
  }, [isScanning]);

  useEffect(() => {
    triggerScan();
  }, []);

  useEffect(() => {
    if (!autoScan) {
      return;
    }
    const interval = setInterval(() => {
      triggerScan();
    }, 3500);
    return () => clearInterval(interval);
  }, [autoScan, triggerScan]);

  const visibleDevices = useMemo(() => {
    if (!onlyMBlock) {
      return devices;
    }
    return devices.filter((d) => d.isKontakt || d.matchedBeaconKey !== null);
  }, [devices, onlyMBlock]);

  const handleShareJson = async () => {
    const payload = {
      building: 'M_BLOCK',
      floor: 1,
      ground_truth_room: groundTruthRoom,
      spot_note: spotNote.trim() || null,
      scanned_at: new Date().toISOString(),
      device_count: visibleDevices.length,
      readings: visibleDevices.map((d) => ({
        beacon_id: d.matchedBeaconKey || d.name,
        mac: d.id,
        rssi: d.rssi,
        samples: d.sampleCount,
        mapped_room: d.mappedRoomId,
      })),
    };
    await Share.share({
      message: JSON.stringify(payload, null, 2),
    });
  };

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.pageContent}
      showsVerticalScrollIndicator={false}>
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={styles.eyebrow}>BLE HARDWARE TELEMETRY</Text>
          <View
            style={[
              styles.stateBadge,
              btState === 'PoweredOn' ? styles.badgeOk : styles.badgeWarn,
            ]}>
            <Text
              style={[
                styles.stateBadgeText,
                btState === 'PoweredOn'
                  ? styles.badgeTextOk
                  : styles.badgeTextWarn,
              ]}>
              BT: {btState}
            </Text>
          </View>
        </View>

        <Text style={styles.title}>Live Beacon Inspector</Text>
        <Text style={styles.subtitle}>
          Permissions: {permissionOk ? 'Granted' : 'Required'} • Last Scan:{' '}
          {lastScanTime}
        </Text>

        <View style={styles.locationSelectorBox}>
          <Text style={styles.selectorLabel}>
            CURRENT TEST POSITION (GROUND TRUTH)
          </Text>
          <View style={styles.chipWrap}>
            {TEST_LOCATIONS.map((loc) => {
              const selected = groundTruthRoom === loc;
              return (
                <TouchableOpacity
                  key={loc}
                  style={[styles.locChip, selected && styles.locChipActive]}
                  onPress={() => setGroundTruthRoom(loc)}
                  activeOpacity={0.8}>
                  <Text
                    style={[
                      styles.locChipText,
                      selected && styles.locChipTextActive,
                    ]}>
                    {loc}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <TextInput
            style={styles.noteInput}
            value={spotNote}
            onChangeText={setSpotNote}
            placeholder="Optional spot note (e.g. Door, Center, Window)"
            placeholderTextColor="#9CA3AF"
          />
        </View>

        <View style={styles.buttonRow}>
          <TouchableOpacity
            style={[styles.primaryBtn, isScanning && styles.primaryBtnDisabled]}
            onPress={triggerScan}
            disabled={isScanning}
            activeOpacity={0.8}>
            <Text style={styles.primaryBtnText}>
              {isScanning ? 'Scanning (2.2s)...' : 'Scan Now'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={handleShareJson}
            activeOpacity={0.8}>
            <Text style={styles.secondaryBtnText}>Export JSON</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.switchList}>
          <View style={styles.switchRow}>
            <View style={styles.switchTextWrap}>
              <Text style={styles.switchLabel}>Continuous Auto-Scan</Text>
              <Text style={styles.switchSub}>
                Poll surrounding BLE packets every 3.5 seconds
              </Text>
            </View>
            <Switch
              value={autoScan}
              onValueChange={setAutoScan}
              trackColor={{ false: '#E5E7EB', true: '#111827' }}
              thumbColor="#FFFFFF"
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchTextWrap}>
              <Text style={styles.switchLabel}>Only Kontakt.io Beacons</Text>
              <Text style={styles.switchSub}>
                Hide surrounding phones, watches, and non-Kontakt BLE devices
              </Text>
            </View>
            <Switch
              value={onlyMBlock}
              onValueChange={setOnlyMBlock}
              trackColor={{ false: '#E5E7EB', true: '#111827' }}
              thumbColor="#FFFFFF"
            />
          </View>
        </View>
      </View>

      <View style={styles.summaryStrip}>
        <View style={styles.metricBox}>
          <Text style={styles.metricValue}>{visibleDevices.length}</Text>
          <Text style={styles.metricLabel}>Detected</Text>
        </View>
        <View style={styles.metricBox}>
          <Text style={styles.metricValue}>
            {visibleDevices.length > 0 ? `${visibleDevices[0].rssi} dBm` : '--'}
          </Text>
          <Text style={styles.metricLabel}>Peak RSSI</Text>
        </View>
        <View style={styles.metricBox}>
          <Text style={styles.metricValue}>{groundTruthRoom}</Text>
          <Text style={styles.metricLabel}>Tagged Spot</Text>
        </View>
      </View>

      {visibleDevices.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No BLE Packets Captured</Text>
          <Text style={styles.emptyBody}>
            Ensure Bluetooth and Location are enabled on the phone and beacon
            nodes are powered on. Tap Scan Now to retry.
          </Text>
        </View>
      ) : (
        visibleDevices.map((item) => {
          const sigPercent = getSignalPercent(item.rssi);
          const sigColor = getSignalColor(item.rssi);
          return (
            <View key={item.id} style={styles.deviceCard}>
              <View style={styles.rowBetween}>
                <View style={styles.deviceTitleRow}>
                  <Text style={styles.deviceName}>{item.name}</Text>
                  {item.matchedBeaconKey && (
                    <View style={styles.tagChip}>
                      <Text style={styles.tagChipText}>
                        {item.matchedBeaconKey} → {item.mappedRoomId}
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={[styles.rssiText, { color: sigColor }]}>
                  {item.rssi} dBm
                </Text>
              </View>

              <Text style={styles.macText}>
                {item.frameType ? `${item.frameType} • ` : ''}
                {item.batteryPct !== null ? `Bat: %${item.batteryPct} • ` : ''}
                ID: {item.id} • Samples: {item.sampleCount}
              </Text>

              <View style={styles.barTrack}>
                <View
                  style={[
                    styles.barFill,
                    { width: `${sigPercent}%`, backgroundColor: sigColor },
                  ]}
                />
              </View>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    width: SCREEN_WIDTH,
  },
  pageContent: {
    padding: 16,
    gap: 12,
    paddingBottom: 48,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    color: '#6B7280',
    letterSpacing: 0.5,
  },
  stateBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  badgeOk: {
    backgroundColor: '#F0FDF4',
  },
  badgeWarn: {
    backgroundColor: '#FEF2F2',
  },
  stateBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  badgeTextOk: {
    color: '#15803D',
  },
  badgeTextWarn: {
    color: '#DC2626',
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#111827',
    marginTop: 6,
  },
  subtitle: {
    fontSize: 12,
    color: '#4B5563',
    marginTop: 3,
  },
  locationSelectorBox: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    gap: 8,
  },
  selectorLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#6B7280',
    letterSpacing: 0.4,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  locChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#F9FAFB',
  },
  locChipActive: {
    backgroundColor: '#111827',
    borderColor: '#111827',
  },
  locChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#374151',
  },
  locChipTextActive: {
    color: '#FFFFFF',
  },
  noteInput: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
    color: '#111827',
    backgroundColor: '#F9FAFB',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  primaryBtn: {
    flex: 1,
    backgroundColor: '#111827',
    paddingVertical: 11,
    borderRadius: 6,
    alignItems: 'center',
  },
  primaryBtnDisabled: {
    backgroundColor: '#4B5563',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  secondaryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#F9FAFB',
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: '#111827',
    fontSize: 13,
    fontWeight: '600',
  },
  switchList: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    gap: 12,
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  switchTextWrap: {
    flex: 1,
  },
  switchLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#111827',
  },
  switchSub: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 2,
  },
  summaryStrip: {
    flexDirection: 'row',
    gap: 10,
  },
  metricBox: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    alignItems: 'center',
  },
  metricValue: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
  },
  metricLabel: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 2,
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111827',
  },
  emptyBody: {
    fontSize: 13,
    color: '#4B5563',
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 19,
  },
  deviceCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 6,
  },
  deviceTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  deviceName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
  },
  tagChip: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  tagChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
  },
  rssiText: {
    fontSize: 14,
    fontWeight: '700',
  },
  macText: {
    fontSize: 11,
    color: '#6B7280',
  },
  barTrack: {
    height: 6,
    backgroundColor: '#F3F4F6',
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: 4,
  },
  barFill: {
    height: '100%',
    borderRadius: 3,
  },
});