import React from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  AppMode,
  BUILDING_FLOORS,
  BuildingFloor,
  EdgeState,
  ReportablePassage,
} from '../types/evacuation';
import { formatEdgeState } from '../utils/labels';

interface ReportScreenProps {
  pageWidth?: number;
  appMode: AppMode;
  activeFloor: BuildingFloor;
  selectedFloor: BuildingFloor;
  onSelectFloor: (floor: BuildingFloor) => void;
  passages: ReportablePassage[];
  onUpdatePassageState: (passage: ReportablePassage, newState: EdgeState) => void;
  isOnlineVoting: boolean;
  lastVoteFeedback?: string | null;
}

export function ReportScreen({
  pageWidth,
  appMode,
  activeFloor,
  selectedFloor,
  onSelectFloor,
  passages,
  onUpdatePassageState,
  isOnlineVoting,
  lastVoteFeedback,
}: ReportScreenProps) {
  const { width: screenWidth } = useWindowDimensions();
  const resolvedWidth = pageWidth ?? screenWidth;
  const isStudentMode = appMode === 'student';

  return (
    <View style={[styles.page, { width: resolvedWidth }]}>
      {lastVoteFeedback ? (
        <View style={styles.pinnedFeedbackWrap}>
          <View style={styles.feedbackBanner}>
            <Text style={styles.feedbackBannerText}>{lastVoteFeedback}</Text>
          </View>
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.pageContent}
        showsVerticalScrollIndicator={false}>
      <View style={styles.reportHeaderBox}>
        <View style={styles.headerRow}>
          <Text style={styles.reportPageTitle}>
            {`Report Hazard (Floor ${selectedFloor})`}
          </Text>
          {!isStudentMode ? (
            <View
              style={[
                styles.modeBadge,
                isOnlineVoting
                  ? styles.modeBadgeOnline
                  : styles.modeBadgeOffline,
              ]}>
              <Text
                style={[
                  styles.modeBadgeText,
                  isOnlineVoting
                    ? styles.modeBadgeTextOnline
                    : styles.modeBadgeTextOffline,
                ]}>
                {isOnlineVoting ? 'Waze Quorum' : 'Local Offline'}
              </Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.reportPageDesc}>
          {isStudentMode
            ? 'Mark blocked or risky passages; your evacuation route updates immediately.'
            : 'Report passage conditions. Online mode enforces Waze quorum consensus (3+ blocked votes close a passage building-wide); offline mode updates the local routing graph immediately.'}
        </Text>

        {/* Floor switcher for hazard reporting: F0..F5 */}
        <View style={styles.floorSwitcherRow}>
          {BUILDING_FLOORS.map((fl) => {
            const isSelected = selectedFloor === fl;
            const isUserFloor = activeFloor === fl;
            return (
              <TouchableOpacity
                key={fl}
                style={[
                  styles.floorTab,
                  isSelected && styles.floorTabActive,
                ]}
                onPress={() => onSelectFloor(fl)}
                activeOpacity={0.8}>
                <Text
                  style={[
                    styles.floorTabText,
                    isSelected && styles.floorTabTextActive,
                  ]}>
                  {`F${fl}`}
                </Text>
                {isUserFloor && <View style={styles.userFloorDot} />}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {passages.map((passage) => {
        const quorumPillStyle =
          passage.state === 'blocked'
            ? styles.quorumBlocked
            : passage.state === 'uncertain'
              ? styles.quorumUncertain
              : styles.quorumOpen;
        const quorumTextStyle =
          passage.state === 'blocked'
            ? styles.quorumBlockedText
            : passage.state === 'uncertain'
              ? styles.quorumUncertainText
              : styles.quorumOpenText;

        const badgeLabel = isStudentMode
          ? formatEdgeState(passage.state)
          : passage.quorumStatusText;

        return (
          <View key={passage.id} style={styles.passageCard}>
            <View style={styles.passageInfo}>
              <View style={styles.passageTitleRow}>
                <Text style={styles.passageName}>{passage.title}</Text>
                {badgeLabel ? (
                  <View style={[styles.quorumPill, quorumPillStyle]}>
                    <Text style={[styles.quorumPillText, quorumTextStyle]}>
                      {badgeLabel}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.passageDetail}>{passage.subtitle}</Text>
              {isOnlineVoting &&
              passage.userVote &&
              passage.userVote !== passage.state ? (
                <Text style={styles.pendingVoteNote}>
                  {isStudentMode
                    ? `Your report: ${formatEdgeState(passage.userVote)} (awaiting confirmation)`
                    : `Your vote: ${formatEdgeState(passage.userVote)} • Quorum state: ${formatEdgeState(passage.state)}`}
                </Text>
              ) : null}
            </View>

            <View style={styles.segmentRow}>
              <TouchableOpacity
                style={[
                  styles.segmentBtn,
                  passage.state === 'normal' && styles.segmentOpenActive,
                ]}
                onPress={() => onUpdatePassageState(passage, 'normal')}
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
                onPress={() => onUpdatePassageState(passage, 'uncertain')}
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
                onPress={() => onUpdatePassageState(passage, 'blocked')}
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
        );
      })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  pinnedFeedbackWrap: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 6,
    backgroundColor: '#F4F5F7',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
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
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  reportPageTitle: {
    flex: 1,
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '700',
    color: '#111827',
  },
  modeBadge: {
    flexShrink: 0,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  modeBadgeOnline: {
    backgroundColor: '#F0FDF4',
  },
  modeBadgeOffline: {
    backgroundColor: '#FFFBEB',
  },
  modeBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  modeBadgeTextOnline: {
    color: '#15803D',
  },
  modeBadgeTextOffline: {
    color: '#B45309',
  },
  reportPageDesc: {
    fontSize: 13,
    color: '#4B5563',
    lineHeight: 19,
    marginTop: 6,
  },
  floorSwitcherRow: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 9,
    padding: 3,
    marginTop: 12,
    gap: 4,
  },
  floorTab: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: 7,
    gap: 4,
  },
  floorTabActive: {
    backgroundColor: '#111827',
  },
  floorTabText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4B5563',
  },
  floorTabTextActive: {
    color: '#FFFFFF',
  },
  userFloorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#F97316',
  },
  feedbackBanner: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  feedbackBannerText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1E40AF',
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
    gap: 4,
  },
  passageTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  passageName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111827',
  },
  quorumPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  quorumOpen: {
    backgroundColor: '#F0FDF4',
  },
  quorumUncertain: {
    backgroundColor: '#FFFBEB',
  },
  quorumBlocked: {
    backgroundColor: '#FEF2F2',
  },
  quorumPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  quorumOpenText: {
    color: '#15803D',
  },
  quorumUncertainText: {
    color: '#B45309',
  },
  quorumBlockedText: {
    color: '#DC2626',
  },
  passageDetail: {
    fontSize: 12,
    color: '#6B7280',
  },
  pendingVoteNote: {
    fontSize: 11,
    fontWeight: '600',
    color: '#92400E',
    marginTop: 2,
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
