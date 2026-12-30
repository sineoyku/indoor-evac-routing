import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { DemoTimeSelector } from '../components/DemoTimeSelector';
import { FloorPlanMap } from '../components/FloorMapPlan';
import { RoomPickerModal } from '../components/RoomPickerModal';
import {
  AppMode,
  BUILDING_FLOORS,
  BuildingFloor,
  DemoTimeConfig,
  EdgeState,
  NetworkXGraph,
  RouteResult,
  isCorridorNodeId,
} from '../types/evacuation';
import { formatExitLabel, formatLocationHeading } from '../utils/labels';

interface RouteScreenProps {
  pageWidth?: number;
  appMode: AppMode;
  graph: NetworkXGraph;
  activeFloor: BuildingFloor;
  detectedFloor?: BuildingFloor;
  currentRoomId: string;
  routeResult: RouteResult;
  edgeOverrides: Record<string, EdgeState>;
  isOffline: boolean;
  localizationBadgeText: string;
  isManualLocationOverride: boolean;
  isDetectingInitialLocation?: boolean;
  isInitialRouteLoading?: boolean;
  isComputingRoute?: boolean;
  onSelectRoomManual: (roomId: string) => void;
  onReturnToAutoBle: () => void;
  studentOccupancyLine: string;
  occupancyHeadline: string;
  occupancyDetail: string;
  demoTime: DemoTimeConfig;
  onChangeDemoTime: (next: DemoTimeConfig) => void;
  demoLiveSummaryText: string;
  isMapMoving: boolean;
  onMoveMap: (moving: boolean) => void;
}

export function RouteScreen({
  pageWidth,
  appMode,
  graph,
  activeFloor,
  detectedFloor,
  currentRoomId,
  routeResult,
  edgeOverrides,
  isOffline,
  localizationBadgeText,
  isManualLocationOverride,
  isDetectingInitialLocation = false,
  isInitialRouteLoading = false,
  isComputingRoute = false,
  onSelectRoomManual,
  onReturnToAutoBle,
  studentOccupancyLine,
  occupancyHeadline,
  occupancyDetail,
  demoTime,
  onChangeDemoTime,
  demoLiveSummaryText,
  isMapMoving,
  onMoveMap,
}: RouteScreenProps) {
  const { width: screenWidth } = useWindowDimensions();
  const resolvedWidth = pageWidth ?? screenWidth;
  const isStudentMode = appMode === 'student';
  const displayFloor: BuildingFloor = detectedFloor ?? activeFloor;

  const [showRoomModal, setShowRoomModal] = useState<boolean>(false);
  const [viewedFloor, setViewedFloor] = useState<BuildingFloor>(displayFloor);

  // Automatically refocus map whenever user's detected floor or selected room changes
  useEffect(() => {
    setViewedFloor(displayFloor);
  }, [displayFloor, currentRoomId]);

  // Floors traversed by the active evacuation route (for subtle tab indicators)
  const routeFloors = useMemo(() => {
    const floorSet = new Set<number>();
    const nodeFloorMap = new Map<string, number>();
    graph.nodes.forEach((n) => nodeFloorMap.set(n.id, n.floor));
    routeResult.nodeIds.forEach((id) => {
      const fl = nodeFloorMap.get(id);
      if (fl !== undefined) {
        floorSet.add(fl);
      }
    });
    return floorSet;
  }, [graph, routeResult.nodeIds]);

  const badgeStyle = isDetectingInitialLocation
    ? styles.badgeDetecting
    : isManualLocationOverride
      ? styles.badgeManual
      : isOffline
        ? styles.badgeOffline
        : styles.badgeOnline;

  const isCorridorLocation = isCorridorNodeId(currentRoomId, graph);
  const locationHeading = formatLocationHeading(
    displayFloor,
    currentRoomId,
    graph
  );

  const exitLabel = formatExitLabel(
    routeResult.targetExitId || routeResult.targetExitLabel
  );

  const egressBadgeMainText = routeResult.unreachable
    ? 'REFUGE AREA'
    : `${routeResult.estimatedSeconds} s`;

  const mapTitle = `Floor ${viewedFloor} Map${
    viewedFloor === displayFloor ? ' (You)' : ''
  }`;

  return (
    <ScrollView
      style={[styles.page, { width: resolvedWidth }]}
      contentContainerStyle={styles.pageContent}
      scrollEnabled={!isMapMoving}
      showsVerticalScrollIndicator={false}>
      {/* Admin / Developer Mode — Demo Date/Time Forecast Selector */}
      {!isStudentMode ? (
        <DemoTimeSelector
          demoTime={demoTime}
          onChangeDemoTime={onChangeDemoTime}
          liveSummaryText={demoLiveSummaryText}
        />
      ) : null}

      {/* Location & Evacuation Summary Card */}
      {isStudentMode ? (
        <View style={styles.locationCard}>
          {/* 1. Current Class + Change Class */}
          <Text style={styles.studentEyebrow}>
            {isDetectingInitialLocation || isCorridorLocation
              ? 'YOUR LOCATION'
              : 'YOUR CLASS'}
          </Text>
          <View style={styles.locationHeadingRow}>
            <Text style={styles.studentLocationHeading}>
              {isDetectingInitialLocation
                ? 'Detecting Location...'
                : locationHeading}
            </Text>
            <TouchableOpacity
              style={styles.changeRoomBtn}
              onPress={() => setShowRoomModal(true)}
              activeOpacity={0.8}>
              <Text style={styles.changeRoomBtnText}>Change Class</Text>
            </TouchableOpacity>
          </View>

          {/* 2. Prominent Red Estimated Evacuation Time Banner (or calm BLE/CCRP loading banner) */}
          {isDetectingInitialLocation ? (
            <View style={styles.detectingBanner}>
              <ActivityIndicator size="small" color="#1D4ED8" />
              <View style={styles.detectingBannerTextWrap}>
                <Text style={styles.detectingBannerLabel}>
                  LOCATION DETECTION
                </Text>
                <Text style={styles.detectingBannerText}>
                  Detecting your floor and class...
                </Text>
              </View>
            </View>
          ) : isInitialRouteLoading ? (
            <View style={styles.detectingBanner}>
              <ActivityIndicator size="small" color="#1D4ED8" />
              <View style={styles.detectingBannerTextWrap}>
                <Text style={styles.detectingBannerLabel}>OPTIMAL ROUTE</Text>
                <Text style={styles.detectingBannerText}>
                  Calculating optimal route...
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.redEgressBanner}>
              <View style={styles.redEgressLeft}>
                <Text style={styles.redEgressLabel}>
                  {routeResult.unreachable
                    ? 'EMERGENCY ALERT'
                    : 'EST. EVACUATION TIME'}
                </Text>
                <Text
                  style={[
                    styles.redEgressValue,
                    routeResult.unreachable && styles.redEgressValueAlert,
                  ]}>
                  {egressBadgeMainText}
                </Text>
              </View>
              {!routeResult.unreachable && exitLabel ? (
                <View style={styles.redEgressExitPill}>
                  <Text style={styles.redEgressExitLabel}>TARGET EXIT</Text>
                  <Text style={styles.redEgressExitValue} numberOfLines={2}>
                    {exitLabel}
                  </Text>
                </View>
              ) : null}
            </View>
          )}

          {isComputingRoute &&
          !isDetectingInitialLocation &&
          !isInitialRouteLoading ? (
            <View style={styles.updatingRouteRow}>
              <ActivityIndicator size="small" color="#DC2626" />
              <Text style={styles.updatingRouteText}>Updating route...</Text>
            </View>
          ) : null}

          {/* 3. Single-Line Class Occupancy */}
          <View style={styles.studentOccupancyRow}>
            <View
              style={[
                styles.occupancyDot,
                isDetectingInitialLocation && styles.occupancyDotDetecting,
              ]}
            />
            <Text
              style={[
                styles.studentOccupancyText,
                isDetectingInitialLocation &&
                  styles.studentOccupancyTextDetecting,
              ]}>
              {isDetectingInitialLocation
                ? 'Waiting for location...'
                : studentOccupancyLine}
            </Text>
          </View>
        </View>
      ) : (
        <View style={styles.locationCard}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardLabel}>
              {isManualLocationOverride
                ? 'MANUAL LOCATION LOCK'
                : 'BLE ZONE LOCALIZATION'}
            </Text>
            <Text style={[styles.confidenceBadge, badgeStyle]}>
              {localizationBadgeText}
            </Text>
          </View>

          <View style={styles.locationHeadingRow}>
            <Text style={styles.locationHeading}>
              {isDetectingInitialLocation
                ? 'Detecting Location...'
                : locationHeading}
            </Text>
            <TouchableOpacity
              style={styles.changeRoomBtn}
              onPress={() => setShowRoomModal(true)}
              activeOpacity={0.8}>
              <Text style={styles.changeRoomBtnText}>Change Class</Text>
            </TouchableOpacity>
          </View>

          {/* Red Estimated Evacuation Time Banner (or calm BLE/CCRP loading banner) */}
          {isDetectingInitialLocation ? (
            <View style={styles.detectingBanner}>
              <ActivityIndicator size="small" color="#1D4ED8" />
              <View style={styles.detectingBannerTextWrap}>
                <Text style={styles.detectingBannerLabel}>
                  BLE LOCALIZATION
                </Text>
                <Text style={styles.detectingBannerText}>
                  Scanning nearby Bluetooth beacons...
                </Text>
              </View>
            </View>
          ) : isInitialRouteLoading ? (
            <View style={styles.detectingBanner}>
              <ActivityIndicator size="small" color="#1D4ED8" />
              <View style={styles.detectingBannerTextWrap}>
                <Text style={styles.detectingBannerLabel}>OPTIMAL ROUTE</Text>
                <Text style={styles.detectingBannerText}>
                  Calculating optimal route...
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.redEgressBanner}>
              <View style={styles.redEgressLeft}>
                <Text style={styles.redEgressLabel}>
                  {routeResult.unreachable
                    ? 'EMERGENCY ALERT'
                    : 'EST. EVACUATION TIME'}
                </Text>
                <Text
                  style={[
                    styles.redEgressValue,
                    routeResult.unreachable && styles.redEgressValueAlert,
                  ]}>
                  {egressBadgeMainText}
                </Text>
              </View>
              {!routeResult.unreachable && exitLabel ? (
                <View style={styles.redEgressExitPill}>
                  <Text style={styles.redEgressExitLabel}>TARGET EXIT</Text>
                  <Text style={styles.redEgressExitValue} numberOfLines={2}>
                    {exitLabel}
                  </Text>
                </View>
              ) : null}
            </View>
          )}

          {isComputingRoute &&
          !isDetectingInitialLocation &&
          !isInitialRouteLoading ? (
            <View style={styles.updatingRouteRow}>
              <ActivityIndicator size="small" color="#DC2626" />
              <Text style={styles.updatingRouteText}>Updating route...</Text>
            </View>
          ) : null}

          <Text style={styles.routingModeText}>
            {isDetectingInitialLocation
              ? 'Initial BLE Zone Detection Active'
              : !isOffline
                ? 'Central CCRP Routing (Online)'
                : isInitialRouteLoading || routeResult.mode === 'OFFLINE_CCRP'
                  ? 'On-Device CCRP + KNN (2025–2030)'
                  : 'Offline Reverse Dijkstra + KNN (2025–2030)'}
          </Text>

          <View style={styles.occupancyBox}>
            <Text style={styles.occupancyHeadline}>
              {isDetectingInitialLocation
                ? 'Waiting for location...'
                : occupancyHeadline}
            </Text>
            {!isDetectingInitialLocation ? (
              <Text style={styles.occupancyDetail}>{occupancyDetail}</Text>
            ) : null}
          </View>
        </View>
      )}

      {/* Floor Map Card */}
      <View style={styles.planCard}>
        {isDetectingInitialLocation ? (
          <View style={styles.mapDetectingBox}>
            <ActivityIndicator size="small" color="#1D4ED8" />
            <Text style={styles.mapDetectingText}>Preparing floor map...</Text>
          </View>
        ) : isInitialRouteLoading ? (
          <View style={styles.mapDetectingBox}>
            <ActivityIndicator size="small" color="#1D4ED8" />
            <Text style={styles.mapDetectingText}>
              Preparing evacuation route...
            </Text>
          </View>
        ) : (
          <>
            <View style={styles.rowBetween}>
              <Text style={styles.sectionTitle}>{mapTitle}</Text>
              <Text
                style={[
                  styles.exitHighlight,
                  routeResult.unreachable && styles.exitWarning,
                ]}>
                {routeResult.unreachable ? 'REFUGE AREA' : exitLabel}
              </Text>
            </View>

            {/* Multi-Floor Tabs: F0..F5 */}
            <View style={styles.mapFloorBar}>
              {BUILDING_FLOORS.map((fl) => {
                const isSelected = viewedFloor === fl;
                const isUserFloor = displayFloor === fl;
                const isOnRouteFloor = routeFloors.has(fl);

                return (
                  <TouchableOpacity
                    key={fl}
                    style={[
                      styles.mapFloorTab,
                      isSelected && styles.mapFloorTabActive,
                    ]}
                    onPress={() => setViewedFloor(fl)}
                    activeOpacity={0.8}>
                    <Text
                      style={[
                        styles.mapFloorTabText,
                        isSelected && styles.mapFloorTabTextActive,
                      ]}>
                      {`F${fl}`}
                    </Text>
                    {(isUserFloor || isOnRouteFloor) && (
                      <View
                        style={[
                          styles.mapFloorDot,
                          isUserFloor
                            ? styles.mapFloorDotUser
                            : styles.mapFloorDotRoute,
                        ]}
                      />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>

            <FloorPlanMap
              graph={graph}
              activeFloor={viewedFloor}
              currentNodeId={currentRoomId}
              routeNodeIds={routeResult.nodeIds}
              edgeOverrides={edgeOverrides}
              onMoveMap={onMoveMap}
            />

            <View style={styles.legendBar}>
              <View style={styles.legendItem}>
                <View
                  style={[styles.legendLine, { backgroundColor: '#16A34A' }]}
                />
                <Text style={styles.legendText}>Evacuation Route</Text>
              </View>
              <View style={styles.legendItem}>
                <View
                  style={[styles.legendLine, { backgroundColor: '#F59E0B' }]}
                />
                <Text style={styles.legendText}>Uncertain</Text>
              </View>
              <View style={styles.legendItem}>
                <View
                  style={[styles.legendLine, { backgroundColor: '#EF4444' }]}
                />
                <Text style={styles.legendText}>Blocked</Text>
              </View>
            </View>
          </>
        )}
      </View>

      {/* Class Picker Modal */}
      <RoomPickerModal
        visible={showRoomModal}
        graph={graph}
        currentRoomId={currentRoomId}
        initialFloor={displayFloor}
        isManualLocationOverride={isManualLocationOverride}
        onSelectRoom={onSelectRoomManual}
        onReturnToAutoBle={onReturnToAutoBle}
        onClose={() => setShowRoomModal(false)}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
  },
  pageContent: {
    padding: 16,
    gap: 14,
    paddingBottom: 48,
  },
  locationCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 10,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  studentEyebrow: {
    fontSize: 11,
    fontWeight: '800',
    color: '#6B7280',
    letterSpacing: 0.6,
  },
  cardLabel: {
    flexShrink: 1,
    fontSize: 11,
    fontWeight: '700',
    color: '#6B7280',
    letterSpacing: 0.5,
  },
  confidenceBadge: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  badgeOnline: {
    color: '#15803D',
    backgroundColor: '#F0FDF4',
  },
  badgeManual: {
    color: '#B45309',
    backgroundColor: '#FFFBEB',
  },
  badgeOffline: {
    color: '#374151',
    backgroundColor: '#F3F4F6',
  },
  badgeDetecting: {
    color: '#1D4ED8',
    backgroundColor: '#EFF6FF',
  },
  locationHeadingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  studentLocationHeading: {
    flex: 1,
    fontSize: 22,
    fontWeight: '800',
    color: '#111827',
    letterSpacing: -0.3,
  },
  locationHeading: {
    flex: 1,
    fontSize: 19,
    fontWeight: '700',
    color: '#111827',
  },
  changeRoomBtn: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#111827',
  },
  changeRoomBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  detectingBanner: {
    backgroundColor: '#EFF6FF',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 15,
    borderWidth: 1.5,
    borderColor: '#BFDBFE',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  detectingBannerTextWrap: {
    flex: 1,
    gap: 2,
  },
  detectingBannerLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1D4ED8',
    letterSpacing: 0.7,
  },
  detectingBannerText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E3A8A',
  },
  redEgressBanner: {
    backgroundColor: '#DC2626',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderWidth: 2,
    borderColor: '#991B1B',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    shadowColor: '#DC2626',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  redEgressLeft: {
    flex: 1,
    gap: 2,
  },
  redEgressLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FEE2E2',
    letterSpacing: 0.7,
  },
  redEgressValue: {
    fontSize: 30,
    fontWeight: '900',
    color: '#FFFFFF',
    letterSpacing: -0.5,
  },
  redEgressValueAlert: {
    fontSize: 22,
    letterSpacing: 0.4,
  },
  redEgressExitPill: {
    backgroundColor: 'rgba(0, 0, 0, 0.22)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    maxWidth: '48%',
    alignItems: 'flex-end',
  },
  redEgressExitLabel: {
    fontSize: 9,
    fontWeight: '800',
    color: '#FECACA',
    letterSpacing: 0.5,
  },
  redEgressExitValue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'right',
    marginTop: 1,
  },
  updatingRouteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  updatingRouteText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#991B1B',
  },
  studentOccupancyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F9FAFB',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  occupancyDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#111827',
  },
  occupancyDotDetecting: {
    backgroundColor: '#3B82F6',
  },
  studentOccupancyText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: '#1F2937',
    lineHeight: 18,
  },
  studentOccupancyTextDetecting: {
    color: '#4B5563',
    fontWeight: '600',
  },
  routingModeText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#374151',
  },
  occupancyBox: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#F3F4F6',
    gap: 2,
  },
  occupancyHeadline: {
    fontSize: 12,
    fontWeight: '700',
    color: '#111827',
  },
  occupancyDetail: {
    fontSize: 11,
    color: '#6B7280',
  },
  planCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  mapDetectingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 32,
    paddingHorizontal: 16,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  mapDetectingText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  sectionTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#111827',
  },
  exitHighlight: {
    fontSize: 12,
    fontWeight: '600',
    color: '#15803D',
  },
  exitWarning: {
    color: '#DC2626',
    fontWeight: '800',
  },
  mapFloorBar: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 9,
    padding: 3,
    marginTop: 10,
    gap: 4,
  },
  mapFloorTab: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: 7,
    gap: 4,
  },
  mapFloorTabActive: {
    backgroundColor: '#111827',
  },
  mapFloorTabText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4B5563',
  },
  mapFloorTabTextActive: {
    color: '#FFFFFF',
  },
  mapFloorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  mapFloorDotUser: {
    backgroundColor: '#F97316',
  },
  mapFloorDotRoute: {
    backgroundColor: '#22C55E',
  },
  legendBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendLine: {
    width: 14,
    height: 4,
    borderRadius: 2,
  },
  legendText: {
    fontSize: 12,
    color: '#4B5563',
  },
});
