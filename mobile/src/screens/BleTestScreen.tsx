import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  BleScanDiagnostics,
  ensureContinuousBleScanStarted,
  getActiveFloorModel,
  getActiveTargetBeacons,
  getBleScanDiagnostics,
  getBluetoothState,
  getLiveBleDevicesSnapshot,
  getLiveZoneStatus,
  hasBlePermissions,
  isContinuousBleScanRunning,
  RawBleDevice,
  resetZoneClassifier,
  waitForBluetoothReady,
} from '../services/bleLocalizationService';
import { ZoneStatus } from '../services/ldaLocalizer';
import { getFloorForRoomId, isCorridorNodeId } from '../types/evacuation';
import { formatLocationHeading } from '../utils/labels';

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

function formatDbm(rssi: number | null | undefined): string {
  if (rssi === null || rssi === undefined) {
    return '-- dBm';
  }
  const formatted = Number.isInteger(rssi) ? String(rssi) : rssi.toFixed(1);
  return `${formatted} dBm`;
}

function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

interface BleTestScreenProps {
  pageWidth?: number;
  isActiveTab?: boolean;
  isAppActive?: boolean;
}

export function BleTestScreen({
  pageWidth,
  isActiveTab = true,
  isAppActive = true,
}: BleTestScreenProps) {
  const { width: screenWidth } = useWindowDimensions();
  const resolvedWidth = pageWidth ?? screenWidth;
  const [devices, setDevices] = useState<RawBleDevice[]>(() =>
    getLiveBleDevicesSnapshot()
  );
  const [btState, setBtState] = useState<string>('Checking...');
  const [permissionOk, setPermissionOk] = useState<boolean>(false);
  const [onlyKontakt, setOnlyKontakt] = useState<boolean>(false);
  const [lastUpdatedTime, setLastUpdatedTime] = useState<string>(() =>
    formatClock(new Date())
  );
  const [ldaStatus, setLdaStatus] = useState<ZoneStatus>(() =>
    getLiveZoneStatus()
  );
  const [scanDiagnostics, setScanDiagnostics] = useState<BleScanDiagnostics>(
    () => getBleScanDiagnostics()
  );

  const targetBeacons = useMemo(() => getActiveTargetBeacons(), []);
  const targetBeaconSet = useMemo(
    () => new Set(targetBeacons),
    [targetBeacons]
  );
  const windowSeconds = useMemo(() => {
    const model = getActiveFloorModel();
    return Math.round(model.parca_sn * model.parca_sayisi);
  }, []);

  const refreshLiveSnapshot = useCallback(() => {
    setDevices(getLiveBleDevicesSnapshot());
    setLdaStatus(getLiveZoneStatus());
    setScanDiagnostics(getBleScanDiagnostics());
    setLastUpdatedTime(formatClock(new Date()));
  }, []);

  const handleResetLdaWindow = useCallback(() => {
    resetZoneClassifier();
    setLdaStatus(getLiveZoneStatus());
  }, []);

  const handleRetryScan = useCallback(async () => {
    await ensureContinuousBleScanStarted({
      requestPermission: true,
      force: true,
    });
    const [adapterState, granted] = await Promise.all([
      getBluetoothState(),
      hasBlePermissions(),
    ]);
    setBtState(adapterState);
    setPermissionOk(granted);
    refreshLiveSnapshot();
  }, [refreshLiveSnapshot]);

  const handleOpenSettings = useCallback(() => {
    Linking.openSettings().catch(() => {});
  }, []);

  useEffect(() => {
    if (!isActiveTab || !isAppActive) {
      return;
    }

    let isMounted = true;
    refreshLiveSnapshot();

    const initAndCheck = async (requestPermission: boolean) => {
      await ensureContinuousBleScanStarted({ requestPermission });
      const adapterState = await waitForBluetoothReady(1200);
      const granted = await hasBlePermissions();
      if (!isMounted) {
        return;
      }
      setBtState(adapterState);
      setPermissionOk(granted);
      if (
        granted &&
        adapterState === 'PoweredOn' &&
        !isContinuousBleScanRunning()
      ) {
        await ensureContinuousBleScanStarted({ requestPermission: false });
      }
      if (!isMounted) {
        return;
      }
      refreshLiveSnapshot();
    };

    initAndCheck(true);

    const intervalId = setInterval(() => {
      refreshLiveSnapshot();
      Promise.all([getBluetoothState(), hasBlePermissions()]).then(
        ([adapterState, granted]) => {
          if (!isMounted) {
            return;
          }
          setBtState(adapterState);
          setPermissionOk(granted);
          if (
            granted &&
            adapterState === 'PoweredOn' &&
            !isContinuousBleScanRunning()
          ) {
            ensureContinuousBleScanStarted({ requestPermission: false });
          }
        }
      );
    }, 1000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [isActiveTab, isAppActive, refreshLiveSnapshot]);

  const liveTargetRssiMap = useMemo(() => {
    const map: Record<string, number> = {};
    devices.forEach((d) => {
      if (d.matchedBeaconKey && targetBeaconSet.has(d.matchedBeaconKey)) {
        if (
          map[d.matchedBeaconKey] === undefined ||
          d.rssi > map[d.matchedBeaconKey]
        ) {
          map[d.matchedBeaconKey] = d.rssi;
        }
      }
    });
    return map;
  }, [devices, targetBeaconSet]);

  const visibleDevices = useMemo(() => {
    if (!onlyKontakt) {
      return devices;
    }
    return devices.filter((d) => d.isKontakt || d.matchedBeaconKey !== null);
  }, [devices, onlyKontakt]);

  const windowFillPercent =
    ldaStatus.maxChunks > 0
      ? Math.min(
          100,
          Math.round((ldaStatus.usedChunks / ldaStatus.maxChunks) * 100)
        )
      : 0;

  const formattedZoneLabel = ldaStatus.zone
    ? isCorridorNodeId(ldaStatus.zone)
      ? formatLocationHeading(
          getFloorForRoomId(ldaStatus.zone),
          ldaStatus.zone
        )
      : ldaStatus.zone
    : 'Waiting...';

  const isLocationScanError = useMemo(() => {
    if (Platform.OS !== 'android' || !scanDiagnostics.lastScanError) {
      return false;
    }
    return /location|601/i.test(scanDiagnostics.lastScanError);
  }, [scanDiagnostics.lastScanError]);

  const scanErrorMessage = useMemo(() => {
    if (!scanDiagnostics.lastScanError) {
      return null;
    }
    if (isLocationScanError) {
      return 'BLE Scan Paused: Turn on system Location (GPS) and grant Precise Location permission.';
    }
    return `BLE Scan Error: ${scanDiagnostics.lastScanError}`;
  }, [isLocationScanError, scanDiagnostics.lastScanError]);

  const actionBanner = useMemo<{ message: string; isAmber: boolean } | null>(
    () => {
      if (scanErrorMessage) {
        return {
          message: scanErrorMessage,
          isAmber: isLocationScanError,
        };
      }
      if (btState === 'Checking...' || btState === 'Unknown') {
        return null;
      }
      if (btState === 'Unsupported') {
        return {
          message: 'Bluetooth Low Energy is not supported on this device.',
          isAmber: false,
        };
      }
      if (btState === 'PoweredOff') {
        return {
          message:
            'Bluetooth is turned off. Enable Bluetooth in Settings to scan nearby beacons.',
          isAmber: true,
        };
      }
      if (btState === 'Unauthorized' || !permissionOk) {
        return {
          message:
            Platform.OS === 'ios'
              ? 'Bluetooth permission is required. Grant Bluetooth access in Settings to scan beacons.'
              : 'Bluetooth and Location permissions are required. Grant access in Settings to scan beacons.',
          isAmber: true,
        };
      }
      return null;
    },
    [btState, isLocationScanError, permissionOk, scanErrorMessage]
  );

  const emptyBodyText =
    Platform.OS === 'ios'
      ? 'Make sure Bluetooth is enabled and Bluetooth permission is granted in Settings. Devices detected in the last 10 seconds appear live here.'
      : 'Make sure Bluetooth and Location (GPS) permissions are enabled. Devices detected in the last 10 seconds appear live here.';

  return (
    <ScrollView
      style={[styles.page, { width: resolvedWidth }]}
      contentContainerStyle={styles.pageContent}
      showsVerticalScrollIndicator={false}>
      <View style={styles.statusBarCard}>
        <View style={styles.statusTopRow}>
          <View style={styles.liveRow}>
            <View
              style={[
                styles.liveDot,
                {
                  backgroundColor: scanDiagnostics.lastScanError
                    ? '#DC2626'
                    : btState === 'PoweredOn' && permissionOk
                      ? '#16A34A'
                      : '#9CA3AF',
                },
              ]}
            />
            <Text style={styles.liveLabel}>Live Stream • 1 s</Text>
          </View>
          <Text style={styles.clockText}>{lastUpdatedTime}</Text>
        </View>

        <View style={styles.statusBadgesRow}>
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
              {`BT: ${btState}`}
            </Text>
          </View>
          <View
            style={[
              styles.stateBadge,
              permissionOk ? styles.badgeOk : styles.badgeWarn,
            ]}>
            <Text
              style={[
                styles.stateBadgeText,
                permissionOk ? styles.badgeTextOk : styles.badgeTextWarn,
              ]}>
              {`Permission: ${permissionOk ? 'Granted' : 'Required'}`}
            </Text>
          </View>
          <View style={[styles.stateBadge, styles.badgeMuted]}>
            <Text style={[styles.stateBadgeText, styles.badgeTextMuted]}>
              {`Callbacks: ${scanDiagnostics.totalCallbacks}`}
            </Text>
          </View>
        </View>
      </View>

      {actionBanner && (
        <View
          style={[
            styles.scanErrorBanner,
            actionBanner.isAmber
              ? styles.scanErrorBannerAmber
              : styles.scanErrorBannerRed,
          ]}>
          <Text
            style={[
              styles.scanErrorText,
              actionBanner.isAmber
                ? styles.scanErrorTextAmber
                : styles.scanErrorTextRed,
            ]}>
            {actionBanner.message}
          </Text>
          <View style={styles.bannerActionsRow}>
            <TouchableOpacity
              style={[
                styles.retryBtn,
                actionBanner.isAmber
                  ? styles.retryBtnAmber
                  : styles.retryBtnRed,
              ]}
              onPress={handleRetryScan}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.retryBtnText,
                  actionBanner.isAmber
                    ? styles.scanErrorTextAmber
                    : styles.scanErrorTextRed,
                ]}>
                Retry
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.retryBtn,
                actionBanner.isAmber
                  ? styles.retryBtnAmber
                  : styles.retryBtnRed,
              ]}
              onPress={handleOpenSettings}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.retryBtnText,
                  actionBanner.isAmber
                    ? styles.scanErrorTextAmber
                    : styles.scanErrorTextRed,
                ]}>
                Settings
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <View style={styles.ldaCard}>
        <View style={styles.rowBetween}>
          <Text style={styles.eyebrow}>ON-DEVICE BLE LDA</Text>
          <View
            style={[
              styles.stateBadge,
              ldaStatus.isWarmupComplete
                ? styles.badgeOk
                : ldaStatus.usedChunks > 0
                  ? styles.badgeAmber
                  : styles.badgeMuted,
            ]}>
            <Text
              style={[
                styles.stateBadgeText,
                ldaStatus.isWarmupComplete
                  ? styles.badgeTextOk
                  : ldaStatus.usedChunks > 0
                    ? styles.badgeTextAmber
                    : styles.badgeTextMuted,
              ]}>
              {ldaStatus.isWarmupComplete
                ? 'Window Ready'
                : ldaStatus.usedChunks > 0
                  ? 'Warming Up'
                  : 'Waiting'}
            </Text>
          </View>
        </View>

        <Text style={styles.ldaCardTitle}>Live LDA Class Prediction</Text>

        <View style={styles.ldaPredictionRow}>
          <View style={styles.ldaZoneWrap}>
            <Text style={styles.ldaZoneValue}>{formattedZoneLabel}</Text>
            <Text style={styles.ldaWindowMeta}>
              {`${ldaStatus.usedChunks} / ${ldaStatus.maxChunks} chunks — ${windowSeconds} s`}
            </Text>
          </View>

          <TouchableOpacity
            style={styles.resetBtn}
            onPress={handleResetLdaWindow}
            activeOpacity={0.8}>
            <Text style={styles.resetBtnText}>Reset Window</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.windowBarTrack}>
          <View
            style={[
              styles.windowBarFill,
              {
                width: `${windowFillPercent}%`,
                backgroundColor: ldaStatus.isWarmupComplete
                  ? '#16A34A'
                  : '#D97706',
              },
            ]}
          />
        </View>

        <View style={styles.beaconGrid}>
          {targetBeacons.map((beaconId) => {
            const val =
              liveTargetRssiMap[beaconId] ??
              ldaStatus.latestBeaconMedians[beaconId] ??
              null;
            const color = val !== null ? getSignalColor(val) : '#9CA3AF';
            return (
              <View key={beaconId} style={styles.beaconTile}>
                <Text style={styles.beaconTileId}>{beaconId}</Text>
                <Text
                  style={[styles.beaconTileDbm, { color }]}
                  numberOfLines={1}>
                  {formatDbm(val)}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      <View style={styles.filterCard}>
        <View style={styles.switchRow}>
          <View style={styles.switchTextWrap}>
            <Text style={styles.switchLabel}>Only Kontakt.io Beacons</Text>
            <Text style={styles.switchSub}>
              {onlyKontakt
                ? `Kontakt.io beacons only (${visibleDevices.length})`
                : `All nearby BLE devices (${visibleDevices.length})`}
            </Text>
          </View>
          <Switch
            value={onlyKontakt}
            onValueChange={setOnlyKontakt}
            trackColor={{ false: '#E5E7EB', true: '#111827' }}
            ios_backgroundColor="#E5E7EB"
            thumbColor="#FFFFFF"
          />
        </View>
      </View>

      {visibleDevices.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>Waiting for Active BLE Devices</Text>
          <Text style={styles.emptyBody}>{emptyBodyText}</Text>
        </View>
      ) : (
        visibleDevices.map((item) => {
          const sigPercent = getSignalPercent(item.rssi);
          const sigColor = getSignalColor(item.rssi);
          const isLdaTarget =
            item.matchedBeaconKey !== null &&
            targetBeaconSet.has(item.matchedBeaconKey);
          const battSegment =
            item.batteryPct !== null ? `Batt: ${item.batteryPct}% • ` : '';

          return (
            <View key={item.id} style={styles.deviceCard}>
              <View style={styles.rowBetween}>
                <View style={styles.deviceTitleRow}>
                  <Text style={styles.deviceName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.matchedBeaconKey && (
                    <View style={styles.tagChip}>
                      <Text style={styles.tagChipText}>
                        {isLdaTarget
                          ? `${item.matchedBeaconKey} • LDA`
                          : item.matchedBeaconKey}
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
                {battSegment}
                {`ID: ${item.id} • Packets: ${item.sampleCount}`}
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
    flex: 1,
  },
  pageContent: {
    padding: 16,
    gap: 12,
    paddingBottom: 48,
  },
  statusBarCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 8,
  },
  statusTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  statusBadgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    width: '100%',
  },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  liveLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#111827',
  },
  clockText: {
    fontSize: 11,
    color: '#6B7280',
  },
  scanErrorBanner: {
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    gap: 8,
  },
  scanErrorBannerAmber: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FCD34D',
  },
  scanErrorBannerRed: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FCA5A5',
  },
  scanErrorText: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  bannerActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  scanErrorTextAmber: {
    color: '#92400E',
  },
  scanErrorTextRed: {
    color: '#991B1B',
  },
  retryBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    backgroundColor: '#FFFFFF',
  },
  retryBtnAmber: {
    borderColor: '#F59E0B',
  },
  retryBtnRed: {
    borderColor: '#EF4444',
  },
  retryBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  ldaCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    padding: 16,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    gap: 10,
  },
  ldaCardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
  },
  ldaPredictionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  ldaZoneWrap: {
    flex: 1,
    flexShrink: 1,
  },
  ldaZoneValue: {
    fontSize: 26,
    fontWeight: '800',
    color: '#111827',
  },
  ldaWindowMeta: {
    fontSize: 12,
    color: '#4B5563',
    marginTop: 2,
  },
  resetBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#F9FAFB',
  },
  resetBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#111827',
  },
  windowBarTrack: {
    height: 6,
    backgroundColor: '#F3F4F6',
    borderRadius: 3,
    overflow: 'hidden',
  },
  windowBarFill: {
    height: '100%',
    borderRadius: 3,
  },
  beaconGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  beaconTile: {
    flexGrow: 1,
    minWidth: '30%',
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  beaconTileId: {
    fontSize: 11,
    fontWeight: '700',
    color: '#374151',
  },
  beaconTileDbm: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  filterCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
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
  badgeAmber: {
    backgroundColor: '#FFFBEB',
  },
  badgeMuted: {
    backgroundColor: '#F3F4F6',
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
  badgeTextAmber: {
    color: '#B45309',
  },
  badgeTextMuted: {
    color: '#4B5563',
  },
  badgeTextWarn: {
    color: '#DC2626',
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
    marginRight: 8,
  },
  deviceName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
    flexShrink: 1,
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
    fontWeight: '800',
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
    marginTop: 2,
  },
  barFill: {
    height: '100%',
    borderRadius: 3,
  },
});
