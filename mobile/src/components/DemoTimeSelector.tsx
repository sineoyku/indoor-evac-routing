import React, { useState } from 'react';
import {
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { getInitialDemoTimeFromClock } from '../services/offlineOccupancyService';
import {
  AcademicTermType,
  DEMO_DAYS,
  DEMO_SLOTS,
  DEMO_TERMS,
  DEMO_YEARS,
  DemoTimeConfig,
} from '../types/evacuation';
import { formatDayShort, formatTermLabel } from '../utils/labels';

interface DemoDraft {
  year: number;
  term: AcademicTermType;
  day: number;
  slot: string;
}

interface DemoTimeSelectorProps {
  demoTime: DemoTimeConfig;
  onChangeDemoTime: (next: DemoTimeConfig) => void;
  compact?: boolean;
  liveSummaryText?: string;
}

export function DemoTimeSelector({
  demoTime,
  onChangeDemoTime,
  compact = false,
  liveSummaryText,
}: DemoTimeSelectorProps) {
  const [isExpanded, setIsExpanded] = useState<boolean>(demoTime.enabled);
  const [draft, setDraft] = useState<DemoDraft>(() => ({
    year: demoTime.year,
    term: demoTime.term,
    day: demoTime.day,
    slot: demoTime.slot,
  }));

  const hasPendingChanges =
    !demoTime.enabled ||
    draft.year !== demoTime.year ||
    draft.term !== demoTime.term ||
    draft.day !== demoTime.day ||
    draft.slot !== demoTime.slot;

  const isDraftBadge = isExpanded && hasPendingChanges;
  const isDemoActiveBadge = demoTime.enabled && !hasPendingChanges;

  const handleToggleSwitch = (nextExpanded: boolean) => {
    if (nextExpanded) {
      if (!demoTime.enabled) {
        setDraft(getInitialDemoTimeFromClock());
      } else {
        setDraft({
          year: demoTime.year,
          term: demoTime.term,
          day: demoTime.day,
          slot: demoTime.slot,
        });
      }
      setIsExpanded(true);
      return;
    }

    setIsExpanded(false);
    if (demoTime.enabled) {
      onChangeDemoTime({ ...demoTime, enabled: false });
    }
  };

  const updateDraft = (partial: Partial<DemoDraft>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
  };

  const handleApply = () => {
    if (!hasPendingChanges) {
      return;
    }
    onChangeDemoTime({
      enabled: true,
      ...draft,
    });
  };

  const badgeText = isDraftBadge
    ? 'DRAFT'
    : isDemoActiveBadge
      ? 'DEMO ACTIVE'
      : 'LIVE CLOCK';

  const subtitleText = isDraftBadge
    ? 'Select options below and tap Apply to update predictions.'
    : demoTime.enabled
      ? 'Selected year/term/day/slot applies to both Offline KNN and Online CCRP forecasts.'
      : "When off, the device's real-time clock is used.";

  return (
    <View style={[styles.container, compact && styles.containerCompact]}>
      <View style={styles.toggleRow}>
        <View style={styles.toggleTextWrap}>
          <View style={styles.titleLine}>
            <Text style={styles.title}>Use Demo Date/Time</Text>
            <View
              style={[
                styles.statusBadge,
                isDraftBadge
                  ? styles.statusBadgeDraft
                  : isDemoActiveBadge
                    ? styles.statusBadgeOn
                    : styles.statusBadgeOff,
              ]}>
              <Text
                style={[
                  styles.statusBadgeText,
                  isDraftBadge
                    ? styles.statusBadgeTextDraft
                    : isDemoActiveBadge
                      ? styles.statusBadgeTextOn
                      : styles.statusBadgeTextOff,
                ]}>
                {badgeText}
              </Text>
            </View>
          </View>
          <Text style={styles.subtitle}>{subtitleText}</Text>
        </View>
        <Switch
          value={isExpanded}
          onValueChange={handleToggleSwitch}
          trackColor={{ false: '#E5E7EB', true: '#1D4ED8' }}
          ios_backgroundColor="#E5E7EB"
          thumbColor="#FFFFFF"
        />
      </View>

      {isExpanded ? (
        <View style={styles.controlsWrap}>
          {/* Year */}
          <View style={styles.group}>
            <Text style={styles.groupLabel}>YEAR (2025–2030)</Text>
            <View style={styles.chipRow}>
              {DEMO_YEARS.map((yr) => {
                const active = draft.year === yr;
                return (
                  <TouchableOpacity
                    key={yr}
                    style={[
                      styles.chip,
                      compact && styles.chipCompact,
                      active && styles.chipActive,
                    ]}
                    onPress={() => updateDraft({ year: yr })}
                    activeOpacity={0.8}>
                    <Text
                      style={[
                        styles.chipText,
                        compact && styles.chipTextCompact,
                        active && styles.chipTextActive,
                      ]}>
                      {yr}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Term — internal keys preserved as 'Güz' | 'Bahar' | 'Yaz' for bundle/backend compatibility */}
          <View style={styles.group}>
            <Text style={styles.groupLabel}>TERM</Text>
            <View style={styles.termRow}>
              {DEMO_TERMS.map((term) => {
                const active = draft.term === term;
                return (
                  <TouchableOpacity
                    key={term}
                    style={[
                      styles.termChip,
                      active && styles.chipActive,
                    ]}
                    onPress={() => updateDraft({ term })}
                    activeOpacity={0.8}>
                    <Text
                      style={[
                        styles.chipText,
                        compact && styles.chipTextCompact,
                        active && styles.chipTextActive,
                      ]}>
                      {formatTermLabel(term)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Day */}
          <View style={styles.group}>
            <Text style={styles.groupLabel}>DAY</Text>
            <View style={styles.chipRow}>
              {DEMO_DAYS.map((d) => {
                const active = draft.day === d.value;
                return (
                  <TouchableOpacity
                    key={d.value}
                    style={[
                      styles.dayChip,
                      compact && styles.chipCompact,
                      active && styles.chipActive,
                    ]}
                    onPress={() => updateDraft({ day: d.value })}
                    activeOpacity={0.8}>
                    <Text
                      style={[
                        styles.chipText,
                        compact && styles.chipTextCompact,
                        active && styles.chipTextActive,
                      ]}>
                      {formatDayShort(d.value)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Time Slot */}
          <View style={styles.group}>
            <Text style={styles.groupLabel}>TIME SLOT</Text>
            <View style={styles.chipRow}>
              {DEMO_SLOTS.map((slot) => {
                const active = draft.slot === slot;
                return (
                  <TouchableOpacity
                    key={slot}
                    style={[
                      styles.slotChip,
                      compact && styles.chipCompact,
                      active && styles.chipActive,
                    ]}
                    onPress={() => updateDraft({ slot })}
                    activeOpacity={0.8}>
                    <Text
                      style={[
                        styles.chipText,
                        compact && styles.chipTextCompact,
                        active && styles.chipTextActive,
                      ]}>
                      {slot}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Compact Apply Action Row */}
          <View style={styles.applyRow}>
            <TouchableOpacity
              style={[
                styles.applyBtn,
                !hasPendingChanges && styles.applyBtnApplied,
              ]}
              onPress={handleApply}
              disabled={!hasPendingChanges}
              activeOpacity={0.75}>
              <Text
                style={[
                  styles.applyBtnText,
                  !hasPendingChanges && styles.applyBtnTextApplied,
                ]}>
                {hasPendingChanges ? 'Apply Demo Time' : 'Applied ✓'}
              </Text>
            </TouchableOpacity>
          </View>

          {demoTime.enabled && liveSummaryText ? (
            <View style={styles.liveSummaryBox}>
              <Text style={styles.liveSummaryText}>{liveSummaryText}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1.2,
    borderColor: '#BFDBFE',
    gap: 12,
  },
  containerCompact: {
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 10,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  toggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  toggleTextWrap: {
    flex: 1,
    gap: 3,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  title: {
    fontSize: 13,
    fontWeight: '800',
    color: '#111827',
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  statusBadgeOn: {
    backgroundColor: '#DBEAFE',
  },
  statusBadgeDraft: {
    backgroundColor: '#FEF3C7',
  },
  statusBadgeOff: {
    backgroundColor: '#F3F4F6',
  },
  statusBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  statusBadgeTextOn: {
    color: '#1D4ED8',
  },
  statusBadgeTextDraft: {
    color: '#B45309',
  },
  statusBadgeTextOff: {
    color: '#6B7280',
  },
  subtitle: {
    fontSize: 11,
    color: '#4B5563',
    lineHeight: 15,
  },
  controlsWrap: {
    gap: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
  },
  group: {
    gap: 5,
  },
  groupLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#6B7280',
    letterSpacing: 0.5,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  termRow: {
    flexDirection: 'row',
    gap: 6,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 7,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#D1D5DB',
  },
  termChip: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 7,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    alignItems: 'center',
  },
  dayChip: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#D1D5DB',
  },
  slotChip: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#D1D5DB',
  },
  chipCompact: {
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  chipActive: {
    backgroundColor: '#1D4ED8',
    borderColor: '#1D4ED8',
  },
  chipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#374151',
  },
  chipTextCompact: {
    fontSize: 11,
  },
  chipTextActive: {
    color: '#FFFFFF',
  },
  applyRow: {
    marginTop: 2,
  },
  applyBtn: {
    backgroundColor: '#1D4ED8',
    borderRadius: 9,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#1D4ED8',
  },
  applyBtnApplied: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  applyBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  applyBtnTextApplied: {
    color: '#15803D',
  },
  liveSummaryBox: {
    backgroundColor: '#EFF6FF',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  liveSummaryText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1E40AF',
  },
});
