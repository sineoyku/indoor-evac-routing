import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OfflineRoutingMethod } from '../types/evacuation';

export type BackendConnectionState = 'connected' | 'unreachable' | 'offline';

interface SettingsScreenProps {
  pageWidth?: number;
  signedInIdentifier?: string;
  isManualLocationOverride: boolean;
  isOffline: boolean;
  onToggleOffline: (value: boolean) => void;
  offlineRoutingMethod: OfflineRoutingMethod;
  onChangeOfflineRoutingMethod: (method: OfflineRoutingMethod) => void;
  isShakingPhase: boolean;
  onToggleShaking: (value: boolean) => void;
  seismicStatusText: string;
  backendUrl: string;
  onApplyBackendUrl: (url: string) => void;
  backendStatus: BackendConnectionState;
  activeBackendUsers?: number | null;
  isOccupancyFrozen?: boolean;
  onResetLocalData: () => void;
}

export function SettingsScreen({
  pageWidth,
  signedInIdentifier,
  isManualLocationOverride,
  isOffline,
  onToggleOffline,
  offlineRoutingMethod,
  onChangeOfflineRoutingMethod,
  isShakingPhase,
  onToggleShaking,
  seismicStatusText,
  backendUrl,
  onApplyBackendUrl,
  backendStatus,
  activeBackendUsers,
  isOccupancyFrozen,
  onResetLocalData,
}: SettingsScreenProps) {
  const { width: screenWidth } = useWindowDimensions();
  const resolvedWidth = pageWidth ?? screenWidth;
  const insets = useSafeAreaInsets();
  const [draftUrl, setDraftUrl] = useState<string>(backendUrl);
  const [justReset, setJustReset] = useState<boolean>(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setDraftUrl(backendUrl);
  }, [backendUrl]);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, []);

  const handlePressResetLocalData = () => {
    onResetLocalData();
    setJustReset(true);
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setJustReset(false);
      resetTimerRef.current = null;
    }, 2800);
  };

  const statusConfig =
    backendStatus === 'connected'
      ? {
          dotColor: '#16A34A',
          textColor: '#15803D',
          bgColor: '#F0FDF4',
          label:
            activeBackendUsers !== undefined && activeBackendUsers !== null
              ? `Connected (${activeBackendUsers} active)`
              : 'Connected',
        }
      : backendStatus === 'offline'
        ? {
            dotColor: '#D97706',
            textColor: '#B45309',
            bgColor: '#FFFBEB',
            label: 'Manual Offline Mode',
          }
        : {
            dotColor: '#DC2626',
            textColor: '#B91C1C',
            bgColor: '#FEF2F2',
            label: 'Unreachable → Offline Mode',
          };

  return (
    <KeyboardAvoidingView
      style={[styles.page, { width: resolvedWidth }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? insets.top + 56 : 0}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.pageContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag">
      {/* 1. Institutional Summary Card */}
      <View style={styles.card}>
        <Text style={styles.institutionTitle}>M Block Evacuation</Text>
        <Text style={styles.institutionSubtitle}>
          Izmir University of Economics
        </Text>
        <View style={styles.buildingChip}>
          <Text style={styles.buildingChipText}>
            M Block • 6 Floors • 35 Classes
          </Text>
        </View>
        {signedInIdentifier ? (
          <Text style={styles.signedInText}>
            Logged in as {signedInIdentifier}
          </Text>
        ) : null}
      </View>

      {/* 2. Central Backend Server Card */}
      <View style={styles.card}>
        <Text style={styles.sectionLabel}>CENTRAL BACKEND SERVER</Text>
        <View
          style={[
            styles.backendStatusPill,
            { backgroundColor: statusConfig.bgColor },
          ]}>
          <View
            style={[
              styles.statusDot,
              { backgroundColor: statusConfig.dotColor },
            ]}
          />
          <Text
            style={[
              styles.backendStatusText,
              { color: statusConfig.textColor },
            ]}>
            {statusConfig.label}
          </Text>
        </View>

        <View style={styles.urlInputGroup}>
          <Text style={styles.inputLabel}>Backend URL</Text>
          <TextInput
            style={styles.urlInput}
            value={draftUrl}
            onChangeText={setDraftUrl}
            placeholder="http://192.168.1.35:8000"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            onSubmitEditing={() => onApplyBackendUrl(draftUrl)}
          />
          <TouchableOpacity
            style={styles.applyUrlBtn}
            onPress={() => onApplyBackendUrl(draftUrl)}
            activeOpacity={0.8}>
            <Text style={styles.applyUrlBtnText}>Apply & Reconnect</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 3. System Telemetry Card */}
      <View style={styles.card}>
        <Text style={styles.sectionLabel}>SYSTEM TELEMETRY</Text>
        <View style={styles.infoRow}>
          <Text style={styles.itemTitle}>BLE Scanner</Text>
          <Text style={styles.itemValue}>
            {isManualLocationOverride ? 'Paused (Manual Lock)' : 'Active'}
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.itemTitle}>Bundled Data</Text>
          <Text style={styles.itemValue}>F0–F5 Graph • 35-Class KNN</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.itemTitle}>Seismic Monitor</Text>
          <Text style={styles.itemValue}>{seismicStatusText}</Text>
        </View>
        {backendStatus === 'connected' && isOccupancyFrozen ? (
          <>
            <View style={styles.divider} />
            <View style={styles.infoRow}>
              <Text style={styles.itemTitle}>Occupancy State</Text>
              <Text style={[styles.itemValue, { color: '#DC2626' }]}>
                Frozen (Emergency)
              </Text>
            </View>
          </>
        ) : null}
      </View>

      {/* 4. Mode & Phase Card */}
      <View style={styles.card}>
        <Text style={styles.sectionLabel}>MODE & PHASE</Text>
        <View style={styles.switchRow}>
          <View style={styles.switchTextWrap}>
            <Text style={styles.itemTitle}>Offline Fallback</Text>
            <Text style={styles.itemSub}>
              Disconnect central server and run on-device CCRP / Dijkstra + KNN
            </Text>
          </View>
          <Switch
            value={isOffline}
            onValueChange={onToggleOffline}
            trackColor={{ false: '#E5E7EB', true: '#111827' }}
            ios_backgroundColor="#E5E7EB"
            thumbColor="#FFFFFF"
          />
        </View>

        <View style={styles.divider} />

        <View style={styles.segmentedGroup}>
          <View style={styles.switchTextWrap}>
            <Text style={styles.itemTitle}>Offline Routing Engine</Text>
            <Text style={styles.itemSub}>
              Compare capacity-aware CCRP against capacity-blind shortest path
              offline
            </Text>
          </View>
          <View style={styles.segmentedControl}>
            <TouchableOpacity
              style={[
                styles.segmentedBtn,
                offlineRoutingMethod === 'ccrp' && styles.segmentedBtnActive,
              ]}
              onPress={() => onChangeOfflineRoutingMethod('ccrp')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.segmentedBtnText,
                  offlineRoutingMethod === 'ccrp' &&
                    styles.segmentedBtnTextActive,
                ]}>
                CCRP (Capacity)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.segmentedBtn,
                offlineRoutingMethod === 'dijkstra' &&
                  styles.segmentedBtnActive,
              ]}
              onPress={() => onChangeOfflineRoutingMethod('dijkstra')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.segmentedBtnText,
                  offlineRoutingMethod === 'dijkstra' &&
                    styles.segmentedBtnTextActive,
                ]}>
                Reverse Dijkstra
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.divider} />

        <View style={styles.switchRow}>
          <View style={styles.switchTextWrap}>
            <Text style={styles.itemTitle}>Shaking Alert (Phase 1)</Text>
            <Text style={styles.itemSub}>
              Display Drop, Cover, Hold On and freeze server occupancy
            </Text>
          </View>
          <Switch
            value={isShakingPhase}
            onValueChange={onToggleShaking}
            trackColor={{ false: '#E5E7EB', true: '#DC2626' }}
            ios_backgroundColor="#E5E7EB"
            thumbColor="#FFFFFF"
          />
        </View>
      </View>

      {/* 5. Local Data Card */}
      <View style={styles.card}>
        <Text style={styles.sectionLabel}>LOCAL DATA</Text>
        <Text style={styles.itemSub}>
          Resets saved class to M01 and clears local blocked/uncertain overrides
          (keeps Backend URL).
        </Text>
        <TouchableOpacity
          style={[
            styles.resetLocalBtn,
            justReset && styles.resetLocalBtnDone,
          ]}
          onPress={handlePressResetLocalData}
          activeOpacity={0.55}>
          <Text
            style={[
              styles.resetLocalBtnText,
              justReset && styles.resetLocalBtnTextDone,
            ]}>
            {justReset ? '✓ Reset Complete' : 'Reset Local Class & Hazards'}
          </Text>
        </TouchableOpacity>
        {justReset ? (
          <View style={styles.resetConfirmBox}>
            <Text style={styles.resetConfirmText}>
              Saved class reset to M01 and all local hazard overrides cleared.
            </Text>
          </View>
        ) : null}
      </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  pageContent: {
    padding: 16,
    gap: 12,
    paddingBottom: 48,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 10,
  },
  institutionTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#111827',
  },
  institutionSubtitle: {
    fontSize: 13,
    color: '#6B7280',
    marginTop: -6,
  },
  buildingChip: {
    alignSelf: 'flex-start',
    backgroundColor: '#F3F4F6',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    marginTop: 2,
  },
  buildingChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#374151',
  },
  signedInText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#4B5563',
    marginTop: 2,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#9CA3AF',
    letterSpacing: 0.6,
  },
  backendStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    gap: 7,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  backendStatusText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  urlInputGroup: {
    gap: 6,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#374151',
  },
  urlInput: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    minHeight: 44,
    fontSize: 13.5,
    color: '#111827',
    backgroundColor: '#F9FAFB',
  },
  applyUrlBtn: {
    backgroundColor: '#111827',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 2,
  },
  applyUrlBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  resetLocalBtn: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 2,
  },
  resetLocalBtnDone: {
    backgroundColor: '#F0FDF4',
    borderColor: '#16A34A',
  },
  resetLocalBtnText: {
    color: '#B91C1C',
    fontSize: 13,
    fontWeight: '700',
  },
  resetLocalBtnTextDone: {
    color: '#15803D',
  },
  resetConfirmBox: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  resetConfirmText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#15803D',
    lineHeight: 16,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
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
  segmentedGroup: {
    gap: 8,
  },
  segmentedControl: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    padding: 3,
    gap: 4,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  segmentedBtn: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedBtnActive: {
    backgroundColor: '#111827',
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  segmentedBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#4B5563',
    textAlign: 'center',
  },
  segmentedBtnTextActive: {
    color: '#FFFFFF',
  },
  divider: {
    height: 1,
    backgroundColor: '#F3F4F6',
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#111827',
  },
  itemSub: {
    fontSize: 11.5,
    color: '#6B7280',
    marginTop: 2,
    lineHeight: 16,
  },
  itemValue: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#4B5563',
    flexShrink: 1,
    textAlign: 'right',
  },
});
