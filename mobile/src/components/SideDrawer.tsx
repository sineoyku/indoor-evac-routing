import React from 'react';
import {
  Animated,
  Dimensions,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
export const DRAWER_WIDTH = SCREEN_WIDTH * 0.78;

const SELECTABLE_ROOMS = ['M101', 'M102', 'M103', 'M104', 'M105'];

interface SideDrawerProps {
  visible: boolean;
  drawerAnim: Animated.Value;
  onClose: () => void;
  currentRoomId: string;
  onSelectRoom: (roomId: string) => void;
  isOffline: boolean;
  onToggleOffline: (value: boolean) => void;
  isShakingPhase: boolean;
  onToggleShaking: (value: boolean) => void;
  seismicStatusText: string;
}

export function SideDrawer({
  visible,
  drawerAnim,
  onClose,
  currentRoomId,
  onSelectRoom,
  isOffline,
  onToggleOffline,
  isShakingPhase,
  onToggleShaking,
  seismicStatusText,
}: SideDrawerProps) {
  if (!visible) {
    return null;
  }

  return (
    <View style={styles.drawerOverlay}>
      <Pressable style={styles.drawerBackdrop} onPress={onClose} />
      <Animated.View
        style={[
          styles.drawerContainer,
          { transform: [{ translateX: drawerAnim }] },
        ]}>
        <View style={styles.profileSection}>
          <View style={styles.avatarCircle}>
            <Text style={styles.avatarInitials}>EK</Text>
          </View>
          <Text style={styles.profileName}>Eray Kaytanci</Text>
          <Text style={styles.profileMeta}>
            Computer Engineering • 20220602052
          </Text>
          <View style={styles.buildingChip}>
            <Text style={styles.buildingChipText}>
              Assigned Building: M Block
            </Text>
          </View>
        </View>

        <View style={styles.drawerSection}>
          <Text style={styles.drawerSectionLabel}>SYSTEM TELEMETRY</Text>
          <View style={styles.drawerInfoRow}>
            <Text style={styles.drawerItemTitle}>BLE Scanner</Text>
            <Text style={styles.drawerItemValue}>5 Beacons Active</Text>
          </View>
          <View style={styles.drawerInfoRow}>
            <Text style={styles.drawerItemTitle}>Bundled Graph</Text>
            <Text style={styles.drawerItemValue}>Floor 1 • 28 Nodes</Text>
          </View>
          <View style={styles.drawerInfoRow}>
            <Text style={styles.drawerItemTitle}>Seismic Monitor</Text>
            <Text style={styles.drawerItemValue}>{seismicStatusText}</Text>
          </View>
        </View>

        <View style={styles.drawerSection}>
          <Text style={styles.drawerSectionLabel}>SIMULATED BLE LOCATION</Text>
          <View style={styles.roomChipRow}>
            {SELECTABLE_ROOMS.map((roomId) => (
              <TouchableOpacity
                key={roomId}
                style={[
                  styles.roomSelectChip,
                  currentRoomId === roomId && styles.roomSelectChipActive,
                ]}
                onPress={() => onSelectRoom(roomId)}>
                <Text
                  style={[
                    styles.roomSelectText,
                    currentRoomId === roomId && styles.roomSelectTextActive,
                  ]}>
                  {roomId}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <View style={styles.drawerSection}>
          <Text style={styles.drawerSectionLabel}>MODE & PHASE</Text>
          <View style={styles.drawerSwitchRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.drawerItemTitle}>Offline Fallback</Text>
              <Text style={styles.drawerItemSub}>
                Disconnect gateway and run on-device Reverse Dijkstra
              </Text>
            </View>
            <Switch
              value={isOffline}
              onValueChange={onToggleOffline}
              trackColor={{ false: '#E5E7EB', true: '#111827' }}
              thumbColor="#FFFFFF"
            />
          </View>

          <View style={styles.drawerSwitchRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.drawerItemTitle}>
                Shaking Alert (Phase 1)
              </Text>
              <Text style={styles.drawerItemSub}>
                Display Drop, Cover, Hold On screen
              </Text>
            </View>
            <Switch
              value={isShakingPhase}
              onValueChange={(val) => {
                onToggleShaking(val);
                onClose();
              }}
              trackColor={{ false: '#E5E7EB', true: '#DC2626' }}
              thumbColor="#FFFFFF"
            />
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  drawerOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
    flexDirection: 'row',
  },
  drawerBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(17, 24, 39, 0.35)',
  },
  drawerContainer: {
    width: DRAWER_WIDTH,
    height: '100%',
    backgroundColor: '#FFFFFF',
    paddingTop: 24,
    paddingHorizontal: 20,
    borderRightWidth: 1,
    borderRightColor: '#E5E7EB',
  },
  profileSection: {
    paddingBottom: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  avatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#111827',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  avatarInitials: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
  profileName: {
    fontSize: 17,
    fontWeight: '700',
    color: '#111827',
  },
  profileMeta: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 2,
  },
  buildingChip: {
    alignSelf: 'flex-start',
    backgroundColor: '#F3F4F6',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    marginTop: 10,
  },
  buildingChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#374151',
  },
  drawerSection: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
    gap: 12,
  },
  drawerSectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#9CA3AF',
    letterSpacing: 0.6,
  },
  drawerInfoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  roomChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  roomSelectChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  roomSelectChipActive: {
    backgroundColor: '#111827',
    borderColor: '#111827',
  },
  roomSelectText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#374151',
  },
  roomSelectTextActive: {
    color: '#FFFFFF',
  },
  drawerSwitchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  drawerItemTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#111827',
  },
  drawerItemSub: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 2,
  },
  drawerItemValue: {
    fontSize: 13,
    fontWeight: '500',
    color: '#4B5563',
  },
});