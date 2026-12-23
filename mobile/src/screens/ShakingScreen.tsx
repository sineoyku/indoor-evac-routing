import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
  NetworkXGraph,
  getFloorForRoomId,
  isCorridorNodeId,
} from '../types/evacuation';
import { formatLocationHeading } from '../utils/labels';

interface ShakingScreenProps {
  currentRoomId: string;
  graph?: NetworkXGraph;
  onShakingStopped: () => void;
}

export function ShakingScreen({
  currentRoomId,
  graph,
  onShakingStopped,
}: ShakingScreenProps) {
  const floor = getFloorForRoomId(currentRoomId, graph);
  const locationLabel = formatLocationHeading(floor, currentRoomId, graph);
  const isCorridor = isCorridorNodeId(currentRoomId, graph);
  const guidanceText = isCorridor
    ? `You are in ${locationLabel}. Move away from windows and take cover near a structural wall until shaking stops completely. Do not use staircases or elevators.`
    : `Stay safely inside ${locationLabel} until shaking stops completely. Do not enter corridors, staircases, or elevators.`;

  return (
    <View style={styles.shakingContainer}>
      <View style={styles.shakingCard}>
        <Text style={styles.shakingEyebrow}>SHAKING DETECTED • PHASE 1</Text>
        <Text style={styles.shakingTitle}>Drop, Cover, Hold On</Text>
        <Text style={styles.shakingBody}>{guidanceText}</Text>
        <TouchableOpacity
          style={styles.shakingActionBtn}
          onPress={onShakingStopped}
          activeOpacity={0.85}>
          <Text style={styles.shakingActionText}>
            Shaking Stopped — Show Route
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  shakingContainer: {
    flex: 1,
    backgroundColor: '#FEF2F2',
    justifyContent: 'center',
    padding: 20,
  },
  shakingCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 24,
    borderWidth: 1,
    borderColor: '#FECACA',
    alignItems: 'center',
  },
  shakingEyebrow: {
    fontSize: 12,
    fontWeight: '700',
    color: '#DC2626',
    letterSpacing: 0.6,
  },
  shakingTitle: {
    fontSize: 28,
    fontWeight: '800',
    color: '#111827',
    marginTop: 10,
    textAlign: 'center',
  },
  shakingBody: {
    fontSize: 15,
    color: '#4B5563',
    textAlign: 'center',
    lineHeight: 22,
    marginTop: 12,
    marginBottom: 24,
  },
  shakingActionBtn: {
    width: '100%',
    backgroundColor: '#111827',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  shakingActionText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});
