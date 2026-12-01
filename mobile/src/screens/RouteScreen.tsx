import React from 'react';
import {
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { getNodeLabel } from '../algorithms/reverseDijkstra';
import { FloorPlanMap } from '../components/FloorMapPlan';
import {
  EdgeState,
  NetworkXGraph,
  RouteResult,
} from '../types/evacuation';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

interface RouteScreenProps {
  graph: NetworkXGraph;
  activeFloor: number;
  currentRoomId: string;
  routeResult: RouteResult;
  edgeOverrides: Record<string, EdgeState>;
  isOffline: boolean;
  onPressReportHint: () => void;
}

export function RouteScreen({
  graph,
  activeFloor,
  currentRoomId,
  routeResult,
  edgeOverrides,
  isOffline,
  onPressReportHint,
}: RouteScreenProps) {
  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.pageContent}
      showsVerticalScrollIndicator={false}>
      <View style={styles.locationCard}>
        <View style={styles.rowBetween}>
          <Text style={styles.cardLabel}>BLE ZONE LOCALIZATION</Text>
          <Text style={styles.confidenceBadge}>94% Confidence</Text>
        </View>
        <Text style={styles.locationHeading}>
          Floor {activeFloor} • {getNodeLabel(currentRoomId)}
        </Text>
        <Text style={styles.routingModeText}>
          {isOffline
            ? `Offline Reverse Dijkstra • Est. Egress: ${routeResult.estimatedSeconds}s`
            : `Central CCRP Routing • Est. Egress: ${routeResult.estimatedSeconds}s`}
        </Text>
      </View>

      <View style={styles.planCard}>
        <View style={styles.rowBetween}>
          <Text style={styles.sectionTitle}>
            Floor {activeFloor} Navigation Graph
          </Text>
          <Text
            style={[
              styles.exitHighlight,
              routeResult.unreachable && styles.exitWarning,
            ]}>
            {routeResult.targetExitLabel}
          </Text>
        </View>

        <FloorPlanMap
          graph={graph}
          activeFloor={activeFloor}
          currentNodeId={currentRoomId}
          routeNodeIds={routeResult.nodeIds}
          edgeOverrides={edgeOverrides}
        />

        <View style={styles.legendBar}>
          <View style={styles.legendItem}>
            <View
              style={[styles.legendLine, { backgroundColor: '#16A34A' }]}
            />
            <Text style={styles.legendText}>Assigned Route</Text>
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
      </View>

      <View style={styles.stepsCard}>
        <Text style={styles.sectionTitle}>Evacuation Guidance</Text>
        {routeResult.steps.map((stepText, idx) => (
          <View key={idx} style={styles.stepRow}>
            <View style={styles.stepNumber}>
              <Text style={styles.stepNumberText}>{idx + 1}</Text>
            </View>
            <Text style={styles.stepDescription}>{stepText}</Text>
          </View>
        ))}
      </View>

      <TouchableOpacity
        style={styles.swipeHintCard}
        onPress={onPressReportHint}
        activeOpacity={0.7}>
        <Text style={styles.swipeHintText}>
          Encountered a blocked passage? Swipe right to report →
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    width: SCREEN_WIDTH,
  },
  pageContent: {
    padding: 16,
    gap: 14,
    paddingBottom: 48,
  },
  locationCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#6B7280',
    letterSpacing: 0.5,
  },
  confidenceBadge: {
    fontSize: 12,
    fontWeight: '600',
    color: '#15803D',
    backgroundColor: '#F0FDF4',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  locationHeading: {
    fontSize: 20,
    fontWeight: '700',
    color: '#111827',
    marginTop: 6,
  },
  routingModeText: {
    fontSize: 13,
    color: '#4B5563',
    marginTop: 4,
  },
  planCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  sectionTitle: {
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
  },
  legendBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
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
  stepsCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 12,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  stepNumber: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#111827',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 1,
  },
  stepNumberText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  stepDescription: {
    flex: 1,
    fontSize: 14,
    color: '#374151',
    lineHeight: 20,
  },
  swipeHintCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    alignItems: 'center',
  },
  swipeHintText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#4B5563',
  },
});