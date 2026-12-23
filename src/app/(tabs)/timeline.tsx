import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import type { ActivityCode, ChildRow } from '@/db/types';
import {
  getHouseholdSettings,
  listChildren,
  setSelectedChild,
} from '@/features/children/childrenService';
import { getTimelineForDay, type HydratedEvent } from '@/features/history/historyService';
import {
  formatShortDate,
  getDeviceTimeZone,
  getLocalDateKey,
  shiftDateKey,
} from '@/features/time/timezone';
import { ptBR } from '@/i18n/ptBR';
import { ChildSelectorModal } from '@/ui/components/ChildSelectorModal';
import { EventRow } from '@/ui/components/EventRow';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

const FILTER_OPTIONS: Array<{ code: ActivityCode | 'all'; label: string }> = [
  { code: 'all', label: 'Tudo' },
  { code: 'sleep', label: 'Sono' },
  { code: 'nursing', label: 'Amamentação' },
  { code: 'bottle', label: 'Mamadeira' },
  { code: 'diaper', label: 'Fralda' },
  { code: 'pumping', label: 'Extração' },
  { code: 'note', label: 'Anotações' },
];

export default function TimelineScreen() {
  const { db, writeQueue, dataVersion } = useDatabase();
  const { theme } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ date?: string; filter?: string }>();

  const [childrenList, setChildrenList] = useState<ChildRow[]>([]);
  const [child, setChild] = useState<ChildRow | null>(null);
  const [dateKey, setDateKey] = useState<string>(
    () => params.date ?? getLocalDateKey(new Date().toISOString(), getDeviceTimeZone()),
  );
  const [filter, setFilter] = useState<ActivityCode | 'all'>('all');
  const [events, setEvents] = useState<HydratedEvent[]>([]);
  const [childModalOpen, setChildModalOpen] = useState(false);

  useEffect(() => {
    if (params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
      setDateKey(params.date);
    }
    if (params.filter) {
      setFilter(params.filter as ActivityCode | 'all');
    }
  }, [params.date, params.filter]);

  const loadSeqRef = useRef(0);

  const loadTimeline = useCallback(async () => {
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

      const result = await getTimelineForDay(db, {
        childId: targetId,
        dateKey,
        activityFilter: filter,
      });
      if (reqId !== loadSeqRef.current) return;
      if (result) {
        setChild(result.child);
        setEvents(result.events);
      }
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[Timeline] Falha ao carregar histórico:', err);
      }
    }
  }, [db, dateKey, filter]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline, dataVersion]);

  useFocusEffect(
    useCallback(() => {
      void loadTimeline();
    }, [loadTimeline]),
  );

  if (!child) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} edges={['top']} />
    );
  }

  const nowIso = new Date().toISOString();
  const todayKey = getLocalDateKey(nowIso, child.reporting_timezone);
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const dayBadge =
    dateKey === todayKey ? 'Hoje' : dateKey === yesterdayKey ? 'Ontem' : null;
  const formattedHeading = formatShortDate(dateKey, child.reporting_timezone);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader
          title="Histórico"
          childName={child.display_name}
          onPressChild={() => setChildModalOpen(true)}
          onPressSettings={() => router.push('/settings')}
        />

        <View style={[styles.dayBar, { backgroundColor: theme.surfaceSubtle }]}>
          <Pressable
            onPress={() => setDateKey(shiftDateKey(dateKey, -1))}
            accessibilityRole="button"
            accessibilityLabel="Dia anterior"
            style={[styles.navBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Ionicons name="chevron-back" size={20} color={theme.text} />
          </Pressable>

          <View style={styles.dateCenter}>
            <Text style={[styles.dateTitle, { color: theme.text }]}>
              {dayBadge ? `${dayBadge} · ${formattedHeading}` : formattedHeading}
            </Text>
          </View>

          <Pressable
            onPress={() => setDateKey(shiftDateKey(dateKey, 1))}
            accessibilityRole="button"
            accessibilityLabel="Próximo dia"
            style={[styles.navBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Ionicons name="chevron-forward" size={20} color={theme.text} />
          </Pressable>
        </View>

        <View style={styles.actionRow}>
          <Pressable
            onPress={() =>
              router.push(
                `/log?childId=${encodeURIComponent(child.id)}&date=${encodeURIComponent(dateKey)}`,
              )
            }
            accessibilityRole="button"
            style={[styles.addBtn, { backgroundColor: theme.primary }]}
          >
            <Ionicons name="add" size={18} color={theme.primaryText} />
            <Text style={[styles.addBtnText, { color: theme.primaryText }]}>
              {ptBR.actions.addEntry}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push(`/handoff?childId=${encodeURIComponent(child.id)}`)}
            accessibilityRole="button"
            style={[
              styles.handoffBtn,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Text style={[styles.handoffBtnText, { color: theme.text }]}>Resumo do turno</Text>
          </Pressable>

          {dateKey !== todayKey ? (
            <Pressable
              onPress={() => setDateKey(todayKey)}
              accessibilityRole="button"
              style={[
                styles.handoffBtn,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.handoffBtnText, { color: theme.primary }]}>Hoje</Text>
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {FILTER_OPTIONS.map((opt) => {
            const selected = filter === opt.code;
            return (
              <Pressable
                key={opt.code}
                onPress={() => setFilter(opt.code)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: selected ? theme.primary : theme.surface,
                    borderColor: selected ? theme.primary : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterText,
                    { color: selected ? theme.primaryText : theme.text },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {events.length === 0 ? (
          <View style={[styles.emptyBox, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Ionicons name="book-outline" size={28} color={theme.textMuted} />
            <Text style={[styles.emptyTitle, { color: theme.text }]}>
              {filter === 'all' ? 'Nenhum registro ainda' : `Nenhum registro de ${FILTER_OPTIONS.find((option) => option.code === filter)?.label.toLowerCase()}`}
            </Text>
            <Text style={[styles.emptySub, { color: theme.textMuted }]}>{formattedHeading}</Text>
            {filter !== 'all' && (
              <Pressable accessibilityRole="button" onPress={() => setFilter('all')} style={styles.emptyCta}>
                <Text style={[styles.addBtnText, { color: theme.primary }]}>Ver todas as atividades</Text>
              </Pressable>
            )}
          </View>
        ) : (
          events.map((item) => (
            <EventRow
              key={item.event.id}
              item={item}
              timeZone={child.reporting_timezone}
              preferredUnit={child.preferred_volume_unit}
              nowIso={nowIso}
              onPress={() =>
                router.push(
                  `/event/${item.event.id}?returnDate=${encodeURIComponent(dateKey)}`,
                )
              }
            />
          ))
        )}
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
  dayBar: {
    padding: 4,
    borderRadius: 18,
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
  dateCenter: {
    flex: 1,
    alignItems: 'center',
  },
  dateTitle: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginBottom: SPACING.md,
  },
  addBtn: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: SPACING.md,
    borderRadius: 12,
  },
  addBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  handoffBtn: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: SPACING.md,
    borderRadius: 12,
    borderWidth: 1,
  },
  handoffBtnText: {
    ...TYPOGRAPHY.bodyMedium,
  },
  filterRow: {
    gap: SPACING.sm,
    paddingBottom: SPACING.md,
  },
  filterChip: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  filterText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  emptyBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: SPACING.lg,
    alignItems: 'center',
    gap: SPACING.sm,
  },
  emptyTitle: {
    ...TYPOGRAPHY.sectionTitle,
  },
  emptySub: {
    ...TYPOGRAPHY.body,
    textAlign: 'center',
  },
  emptyCta: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: SPACING.lg,
    justifyContent: 'center',
    marginTop: SPACING.xs,
  },
});
