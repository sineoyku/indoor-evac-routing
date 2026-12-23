import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  BUILDING_FLOORS,
  BuildingFloor,
  CORRIDOR_NODE_BY_FLOOR,
  NetworkXGraph,
  ROOMS_BY_FLOOR,
} from '../types/evacuation';
import { formatLocationHeading } from '../utils/labels';

interface RoomPickerModalProps {
  visible: boolean;
  graph: NetworkXGraph;
  currentRoomId: string;
  initialFloor: BuildingFloor;
  isManualLocationOverride: boolean;
  onSelectRoom: (roomId: string) => void;
  onReturnToAutoBle: () => void;
  onClose: () => void;
}

export function RoomPickerModal({
  visible,
  graph,
  currentRoomId,
  initialFloor,
  isManualLocationOverride,
  onSelectRoom,
  onReturnToAutoBle,
  onClose,
}: RoomPickerModalProps) {
  const insets = useSafeAreaInsets();
  const [selectedFloor, setSelectedFloor] =
    useState<BuildingFloor>(initialFloor);

  useEffect(() => {
    if (visible) {
      setSelectedFloor(initialFloor);
    }
  }, [visible, initialFloor]);

  const capacityMap = useMemo(() => {
    const map = new Map<string, number>();
    graph.nodes.forEach((node) => {
      if (typeof node.capacity === 'number') {
        map.set(node.id, node.capacity);
      }
    });
    return map;
  }, [graph]);

  const floorRooms = ROOMS_BY_FLOOR[selectedFloor] ?? [];
  const floorCorridorNodeId = CORRIDOR_NODE_BY_FLOOR[selectedFloor];
  const isCorridorSelected = currentRoomId === floorCorridorNodeId;
  const classCountLabel =
    floorRooms.length === 1 ? '1 class' : `${floorRooms.length} classes`;

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="slide"
      onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={onClose} />

        <View
          style={[
            styles.sheet,
            { paddingBottom: Math.max(24, insets.bottom + 12) },
          ]}>
          <View style={styles.handleBar} />

          <View style={styles.headerRow}>
            <View style={styles.headerTextWrap}>
              <Text style={styles.title}>Select Class</Text>
              <Text style={styles.subtitle}>
                {`Floor ${selectedFloor} • ${classCountLabel} + Corridor`}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={onClose}
              activeOpacity={0.75}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </View>

          {/* Floor 0..5 */}
          <View style={styles.floorTabBar}>
            {BUILDING_FLOORS.map((fl) => {
              const isSelected = selectedFloor === fl;
              return (
                <TouchableOpacity
                  key={fl}
                  style={[
                    styles.floorTab,
                    isSelected && styles.floorTabActive,
                  ]}
                  onPress={() => setSelectedFloor(fl)}
                  activeOpacity={0.8}>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.floorTabText,
                      isSelected && styles.floorTabTextActive,
                    ]}>
                    {`Floor ${fl}`}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* 3-column class card grid */}
          <ScrollView
            style={styles.gridScroll}
            contentContainerStyle={styles.gridContainer}
            showsVerticalScrollIndicator={false}>
            <View style={styles.cardGrid}>
              {floorRooms.map((roomId) => {
                const isActive = currentRoomId === roomId;
                const capacity = capacityMap.get(roomId);
                return (
                  <TouchableOpacity
                    key={roomId}
                    style={[
                      styles.roomCard,
                      isActive && styles.roomCardActive,
                    ]}
                    onPress={() => {
                      onSelectRoom(roomId);
                      onClose();
                    }}
                    activeOpacity={0.8}>
                    <Text
                      style={[
                        styles.roomCardName,
                        isActive && styles.roomCardNameActive,
                      ]}>
                      {roomId}
                    </Text>
                    <Text
                      style={[
                        styles.roomCardCapacity,
                        isActive && styles.roomCardCapacityActive,
                      ]}>
                      {capacity !== undefined ? `${capacity} cap` : 'Class'}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Common Area / Corridor Option */}
            <View style={styles.corridorSection}>
              <Text style={styles.corridorSectionLabel}>COMMON AREA</Text>
              <TouchableOpacity
                style={[
                  styles.corridorCard,
                  isCorridorSelected && styles.corridorCardActive,
                ]}
                onPress={() => {
                  onSelectRoom(floorCorridorNodeId);
                  onClose();
                }}
                activeOpacity={0.82}>
                <View style={styles.corridorLeft}>
                  <View
                    style={[
                      styles.corridorDot,
                      isCorridorSelected && styles.corridorDotActive,
                    ]}
                  />
                  <View style={styles.corridorTextWrap}>
                    <Text
                      style={[
                        styles.corridorTitle,
                        isCorridorSelected && styles.corridorTitleActive,
                      ]}>
                      {formatLocationHeading(
                        selectedFloor,
                        floorCorridorNodeId,
                        graph
                      )}
                    </Text>
                    <Text
                      style={[
                        styles.corridorSubtitle,
                        isCorridorSelected && styles.corridorSubtitleActive,
                      ]}>
                      Corridor Zone / Common Area
                    </Text>
                  </View>
                </View>
                <View
                  style={[
                    styles.corridorBadge,
                    isCorridorSelected && styles.corridorBadgeActive,
                  ]}>
                  <Text
                    style={[
                      styles.corridorBadgeText,
                      isCorridorSelected && styles.corridorBadgeTextActive,
                    ]}>
                    {isCorridorSelected ? 'Selected' : 'Select'}
                  </Text>
                </View>
              </TouchableOpacity>
            </View>
          </ScrollView>

          <View style={styles.footerArea}>
            {isManualLocationOverride ? (
              <TouchableOpacity
                style={styles.autoSensorBtn}
                onPress={() => {
                  onReturnToAutoBle();
                  onClose();
                }}
                activeOpacity={0.82}>
                <Text style={styles.autoSensorBtnText}>
                  Return to Auto Sensor
                </Text>
              </TouchableOpacity>
            ) : (
              <Text style={styles.footerHint}>
                When manually selected, your location will not be changed by
                sensors.
              </Text>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(17, 24, 39, 0.48)',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 24,
    maxHeight: '82%',
    gap: 14,
  },
  handleBar: {
    alignSelf: 'center',
    width: 42,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D1D5DB',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  headerTextWrap: {
    flex: 1,
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: '#111827',
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#6B7280',
    marginTop: 2,
  },
  closeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  closeBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#374151',
  },
  floorTabBar: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 11,
    padding: 4,
    gap: 4,
  },
  floorTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floorTabActive: {
    backgroundColor: '#111827',
  },
  floorTabText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#4B5563',
  },
  floorTabTextActive: {
    color: '#FFFFFF',
  },
  gridScroll: {
    maxHeight: 330,
  },
  gridContainer: {
    paddingVertical: 2,
  },
  cardGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  roomCard: {
    width: '31%',
    minHeight: 68,
    borderRadius: 13,
    backgroundColor: '#F9FAFB',
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    paddingVertical: 12,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  roomCardActive: {
    backgroundColor: '#111827',
    borderColor: '#111827',
  },
  roomCardName: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111827',
  },
  roomCardNameActive: {
    color: '#FFFFFF',
  },
  roomCardCapacity: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6B7280',
  },
  roomCardCapacityActive: {
    color: '#D1D5DB',
  },
  corridorSection: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    gap: 8,
  },
  corridorSectionLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#9CA3AF',
    letterSpacing: 0.6,
  },
  corridorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 13,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  corridorCardActive: {
    backgroundColor: '#111827',
    borderColor: '#111827',
  },
  corridorLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  corridorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#475569',
  },
  corridorDotActive: {
    backgroundColor: '#F97316',
  },
  corridorTextWrap: {
    flex: 1,
    gap: 2,
  },
  corridorTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#111827',
  },
  corridorTitleActive: {
    color: '#FFFFFF',
  },
  corridorSubtitle: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6B7280',
  },
  corridorSubtitleActive: {
    color: '#D1D5DB',
  },
  corridorBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#E2E8F0',
  },
  corridorBadgeActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  corridorBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1E293B',
  },
  corridorBadgeTextActive: {
    color: '#FFFFFF',
  },
  footerArea: {
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
  },
  autoSensorBtn: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1.5,
    borderColor: '#93C5FD',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  autoSensorBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1D4ED8',
  },
  footerHint: {
    fontSize: 12,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 17,
  },
});
