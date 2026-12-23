import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import type { ChildRow } from '@/db/types';
import {
  getHouseholdSettings,
  listChildren,
  setSelectedChild,
} from '@/features/children/childrenService';
import { getPatternsSummary, type PatternsSummary } from '@/features/history/historyService';
import {
  formatDuration,
  formatShortDate,
  getDeviceTimeZone,
  getLocalDateKey,
  shiftDateKey,
} from '@/features/time/timezone';
import { formatVolumeForDisplay } from '@/features/units/volume';
import { ptBR } from '@/i18n/ptBR';
import { ChildSelectorModal } from '@/ui/components/ChildSelectorModal';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { SleepBarChart } from '@/ui/components/SleepBarChart';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export default function PatternsScreen() {
  const { db, writeQueue, dataVersion } = useDatabase();
  const { theme } = useTheme();
  const router = useRouter();

  const [childrenList, setChildrenList] = useState<ChildRow[]>([]);
  const [mode, setMode] = useState<'day' | 'week'>('week');
  const [endDateKey, setEndDateKey] = useState(() =>
    getLocalDateKey(new Date().toISOString(), getDeviceTimeZone()),
  );
  const [summary, setSummary] = useState<PatternsSummary | null>(null);
  const [childModalOpen, setChildModalOpen] = useState(false);

  const loadSeqRef = useRef(0);

  const loadPatterns = useCallback(async () => {
    const reqId = ++loadSeqRef.current;
    try {
      const allChildren = await listChildren(db);
      if (reqId !== loadSeqRef.current) return;
      setChildrenList(allChildren);
      if (allChildren.length === 0) return;

      const settings = await getHouseholdSettings(db);
      if (reqId !== loadSeqRef.current) return;
      const targetId =
        settings.selected_child_id && allChildren.some((c) => c.id === settings.selected_child_id)
          ? settings.selected_child_id
          : allChildren[0].id;

      const res = await getPatternsSummary(db, {
        childId: targetId,
        endDateKey,
        mode,
        nowIso: new Date().toISOString(),
      });
      if (reqId !== loadSeqRef.current) return;
      setSummary(res);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[Patterns] Falha ao carregar tendências:', err);
      }
    }
  }, [db, endDateKey, mode]);

  useEffect(() => {
    void loadPatterns();
  }, [loadPatterns, dataVersion]);

  useFocusEffect(
    useCallback(() => {
      void loadPatterns();
    }, [loadPatterns]),
  );

  if (!summary) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} edges={['top']} />
    );
  }

  const { child } = summary;
  const stepDays = mode === 'day' ? 1 : 7;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader
          title="Tendências"
          childName={child.display_name}
          onPressChild={() => setChildModalOpen(true)}
          onPressSettings={() => router.push('/settings')}
        />

        <View style={[styles.segmented, { backgroundColor: theme.surfaceSubtle, borderColor: theme.border }]}>
          {(['day', 'week'] as const).map((m) => {
            const selected = mode === m;
            return (
              <Pressable
                key={m}
                onPress={() => setMode(m)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={[
                  styles.segBtn,
                  selected && { backgroundColor: theme.primary },
                ]}
              >
                <Text
                  style={[
                    styles.segText,
                    { color: selected ? theme.primaryText : theme.text },
                  ]}
                >
                  {m === 'day' ? ptBR.patterns.day : ptBR.patterns.week}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.windowBar}>
          <Pressable
            onPress={() => setEndDateKey(shiftDateKey(endDateKey, -stepDays))}
            accessibilityRole="button"
            accessibilityLabel="Período anterior"
            style={[styles.navBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Ionicons name="chevron-back" size={20} color={theme.text} />
          </Pressable>
          <Text style={[styles.windowLabel, { color: theme.text }]}>
            {mode === 'day'
              ? formatShortDate(endDateKey, child.reporting_timezone)
              : `${formatShortDate(shiftDateKey(endDateKey, -6), child.reporting_timezone)} – ${formatShortDate(endDateKey, child.reporting_timezone)}`}
          </Text>
          <Pressable
            onPress={() => setEndDateKey(shiftDateKey(endDateKey, stepDays))}
            accessibilityRole="button"
            accessibilityLabel="Próximo período"
            style={[styles.navBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Ionicons name="chevron-forward" size={20} color={theme.text} />
          </Pressable>
        </View>

        <SleepBarChart
          days={summary.days}
          timeZone={child.reporting_timezone}
          onSelectDay={(dk) =>
            router.push(`/timeline?date=${encodeURIComponent(dk)}&filter=all`)
          }
        />

        <View style={styles.totalsGrid}>
          <View style={[styles.totalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.totalLabel, { color: theme.textMuted }]}>Sono</Text>
            <Text style={[styles.totalValue, { color: theme.text }]}>
              {formatDuration(summary.totals.sleepMs)}
            </Text>
          </View>
          <View style={[styles.totalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.totalLabel, { color: theme.textMuted }]}>Volume de mamadeira</Text>
            <Text style={[styles.totalValue, { color: theme.text }]}>
              {formatVolumeForDisplay(
                { amountMl: summary.totals.bottleMl },
                child.preferred_volume_unit,
              )}
            </Text>
          </View>
          <View style={[styles.totalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.totalLabel, { color: theme.textMuted }]}>Tempo de amamentação</Text>
            <Text style={[styles.totalValue, { color: theme.text }]}>
              {formatDuration(summary.totals.nursingMs)}
            </Text>
          </View>
          <View style={[styles.totalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.totalLabel, { color: theme.textMuted }]}>Fraldas</Text>
            <Text style={[styles.totalValue, { color: theme.text }]}>
              {summary.totals.diaperCount}
            </Text>
          </View>
        </View>

        <Text style={[styles.sectionTitle, { color: theme.text }]}>Resumo por dia</Text>
        {[...summary.days].reverse().map((day) => {
          const dateTitle = formatShortDate(day.dateKey, child.reporting_timezone);
          const bottleLabel = formatVolumeForDisplay(
            { amountMl: day.bottleMl },
            child.preferred_volume_unit,
          );
          const summaryLine = !day.hasEntries
            ? ptBR.patterns.noEntries
            : `Sono: ${formatDuration(day.sleepMs)} · Mamadeira: ${bottleLabel} · Amamentação: ${formatDuration(day.nursingMs)} · ${day.diaperCount} ${day.diaperCount === 1 ? 'fralda' : 'fraldas'}`;

          return (
            <Pressable
              key={day.dateKey}
              onPress={() => router.push(`/timeline?date=${encodeURIComponent(day.dateKey)}&filter=all`)}
              accessibilityRole="button"
              accessibilityLabel={`${dateTitle}${day.isInProgress ? ', em andamento' : ''}: ${summaryLine}`}
              style={({ pressed }) => [
                styles.dayCard,
                {
                  backgroundColor: pressed ? theme.surfaceSubtle : theme.background,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={styles.dayCardTop}>
                <Text style={[styles.dayCardTitle, { color: theme.text }]}>{dateTitle}</Text>
                {day.isInProgress ? (
                  <View style={[styles.badge, { backgroundColor: theme.lavenderBg }]}>
                    <Text style={[styles.badgeText, { color: theme.lavender }]}>
                      {ptBR.patterns.inProgress}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.dayCardBody, { color: theme.textMuted }]}>
                {summaryLine}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <ChildSelectorModal
        visible={childModalOpen}
        childrenList={childrenList}
        selectedChildId={child.id}
        onSelectChild={(id) => setSelectedChild(db, writeQueue, id)}
        onAddChild={() => router.push('/settings')}
        onClose={() => setChildModalOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scrollContent: {
    width: '100%', maxWidth: 680, alignSelf: 'center',
    padding: SPACING.md,
    paddingBottom: SPACING.xl,
  },
  segmented: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    padding: 4,
    marginBottom: SPACING.md,
  },
  segBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
  },
  segText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  windowBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    marginBottom: SPACING.md,
  },
  navBtn: {
    minHeight: 48,
    minWidth: 48,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  windowLabel: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
    textAlign: 'center',
    flex: 1,
  },
  totalsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginBottom: SPACING.md,
  },
  totalCard: {
    minWidth: '46%',
    flexGrow: 1,
    flexBasis: '46%',
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
  },
  totalLabel: {
    ...TYPOGRAPHY.caption,
  },
  totalValue: {
    ...TYPOGRAPHY.sectionTitle,
    fontFamily: FONT_FAMILY.bold,
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  sectionTitle: {
    ...TYPOGRAPHY.subheading,
    marginBottom: SPACING.sm,
  },
  dayCard: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 12,
  },
  dayCardTop: {
    flexWrap: 'wrap',
    gap: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  dayCardTitle: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
  },
  badgeText: {
    ...TYPOGRAPHY.caption,
    fontSize: 12,
    fontFamily: FONT_FAMILY.bold,
  },
  dayCardBody: {
    ...TYPOGRAPHY.caption,
  },
});
