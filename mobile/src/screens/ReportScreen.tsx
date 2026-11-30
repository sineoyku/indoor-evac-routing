import React from 'react';
import {
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { EdgeState, ReportablePassage } from '../types/evacuation';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

interface ReportScreenProps {
  passages: ReportablePassage[];
  onUpdatePassageState: (id: string, newState: EdgeState) => void;
}

export function ReportScreen({
  passages,
  onUpdatePassageState,
}: ReportScreenProps) {
  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.pageContent}
      showsVerticalScrollIndicator={false}>
      <View style={styles.reportHeaderBox}>
        <Text style={styles.reportPageTitle}>Report Passage State</Text>
        <Text style={styles.reportPageDesc}>
          Update the status of staircases or corridors on your floor. Blocked
          edges are removed immediately and uncertain edges carry a routing
          penalty.
        </Text>
      </View>

      {passages.map((passage) => (
        <View key={passage.id} style={styles.passageCard}>
          <View style={styles.passageInfo}>
            <Text style={styles.passageName}>{passage.title}</Text>
            <Text style={styles.passageDetail}>{passage.subtitle}</Text>
          </View>

          <View style={styles.segmentRow}>
            <TouchableOpacity
              style={[
                styles.segmentBtn,
                passage.state === 'normal' && styles.segmentOpenActive,
              ]}
              onPress={() => onUpdatePassageState(passage.id, 'normal')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.segmentText,
                  passage.state === 'normal' && styles.segmentTextLight,
                ]}>
                Open
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.segmentBtn,
                passage.state === 'uncertain' && styles.segmentUnknownActive,
              ]}
              onPress={() => onUpdatePassageState(passage.id, 'uncertain')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.segmentText,
                  passage.state === 'uncertain' && styles.segmentTextLight,
                ]}>
                Uncertain
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.segmentBtn,
                passage.state === 'blocked' && styles.segmentBlockedActive,
              ]}
              onPress={() => onUpdatePassageState(passage.id, 'blocked')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.segmentText,
                  passage.state === 'blocked' && styles.segmentTextLight,
                ]}>
                Blocked
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      ))}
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
    paddingBottom: 28,
  },
  reportHeaderBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  reportPageTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
  },
  reportPageDesc: {
    fontSize: 13,
    color: '#4B5563',
    lineHeight: 19,
    marginTop: 6,
  },
  passageCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 12,
  },
  passageInfo: {
    gap: 3,
  },
  passageName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111827',
  },
  passageDetail: {
    fontSize: 12,
    color: '#6B7280',
  },
  segmentRow: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 10,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
  },
  segmentOpenActive: {
    backgroundColor: '#16A34A',
  },
  segmentUnknownActive: {
    backgroundColor: '#D97706',
  },
  segmentBlockedActive: {
    backgroundColor: '#DC2626',
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#4B5563',
  },
  segmentTextLight: {
    color: '#FFFFFF',
  },
});