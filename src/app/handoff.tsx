import { DateInput } from '@/ui/components/DateInput';
import { DetailHeader } from '@/ui/components/DetailHeader';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import { getSelectedChild } from '@/features/children/childrenService';
import { getHandoffSummary, type HandoffSummary } from '@/features/history/historyService';
import {
  formatClockTime,
  formatDuration,
  formatShortDate,
  getDeviceTimeZone,
  getLocalDateKey,
  getLocalDayBoundsUtc,
  localDateAndTimeToUtcIso,
} from '@/features/time/timezone';
import { formatVolumeForDisplay } from '@/features/units/volume';
import { EventRow } from '@/ui/components/EventRow';
import {
  formatLastDiaperSummary,
  formatLastFeedSummary,
} from '@/ui/components/eventFormatting';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

type ShiftPreset = 'midnight' | '6h' | '8h' | '12h' | 'custom';

const PRESETS: Array<{ id: ShiftPreset; label: string }> = [
  { id: 'midnight', label: 'Desde a meia-noite' },
  { id: '6h', label: 'Últimas 6 h' },
  { id: '8h', label: 'Últimas 8 h' },
  { id: '12h', label: 'Últimas 12 h' },
  { id: 'custom', label: 'Outro horário…' },
];

export default function HandoffScreen() {
  const { db, dataVersion } = useDatabase();
  const { theme } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ childId?: string }>();

  const [preset, setPreset] = useState<ShiftPreset>('midnight');
  const [customDateStr, setCustomDateStr] = useState(() =>
    getLocalDateKey(new Date().toISOString(), getDeviceTimeZone()),
  );
  const [customTimeStr, setCustomTimeStr] = useState('00:00');
  const [customError, setCustomError] = useState<string | null>(null);
  const [summary, setSummary] = useState<HandoffSummary | null>(null);

  const loadHandoff = useCallback(async () => {
    const child = params.childId
      ? await db.getFirstAsync<{ id: string; reporting_timezone: string }>(
          'SELECT id, reporting_timezone FROM children WHERE id = ?',
          [params.childId],
        )
      : await getSelectedChild(db);
    if (!child) return;

    const now = new Date();
    const nowIso = now.toISOString();
    let sinceIso: string;
    if (preset === 'midnight') {
      setCustomError(null);
      const todayKey = getLocalDateKey(nowIso, child.reporting_timezone);
      sinceIso = getLocalDayBoundsUtc(todayKey, child.reporting_timezone).startIso;
    } else if (preset === 'custom') {
      try {
        sinceIso = localDateAndTimeToUtcIso(
          customDateStr,
          customTimeStr,
          child.reporting_timezone,
        );
        setCustomError(null);
      } catch {
        setCustomError('Digite a data no formato DD/MM/AAAA e a hora no formato HH:MM.');
        return;
      }
    } else {
      setCustomError(null);
      const hours = preset === '6h' ? 6 : preset === '8h' ? 8 : 12;
      sinceIso = new Date(now.getTime() - hours * 3_600_000).toISOString();
    }

    const res = await getHandoffSummary(db, {
      childId: child.id,
      sinceIso,
      nowIso,
    });
    setSummary(res);
  }, [db, params.childId, preset, customDateStr, customTimeStr]);

  useEffect(() => {
    loadHandoff();
  }, [loadHandoff, dataVersion]);

  useFocusEffect(
    useCallback(() => {
      loadHandoff();
    }, [loadHandoff]),
  );

  if (!summary) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} />
    );
  }

  const { child, nowIso } = summary;
  const tz = child.reporting_timezone;

  const sleepStatusLine = summary.activeSleep
    ? `Dormindo desde ${formatClockTime(summary.activeSleep.event.start_at, tz)} (${formatDuration(Date.parse(nowIso) - Date.parse(summary.activeSleep.event.start_at))})`
    : summary.lastWakeUpAt
      ? `Acordou às ${formatClockTime(summary.lastWakeUpAt, tz)} (há ${formatDuration(Date.parse(nowIso) - Date.parse(summary.lastWakeUpAt))})`
      : 'Ainda não há registro de despertar';

  const formatWithPredate = (
    entry: { item: any; predatesShift: boolean } | null,
    formatter: (item: any) => string,
  ) => {
    if (!entry) return 'Sem registro';
    const base = formatter(entry.item);
    if (!entry.predatesShift) return base;
    const dk = getLocalDateKey(entry.item.event.start_at, tz);
    return `${formatShortDate(dk, tz)} · ${base}`;
  };

  const lastFeedLine = formatWithPredate(summary.lastFeed, (item) =>
    formatLastFeedSummary(item, tz, child.preferred_volume_unit, nowIso),
  );
  const lastDiaperLine = formatWithPredate(summary.lastDiaper, (item) =>
    formatLastDiaperSummary(item, tz),
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <DetailHeader title={`Resumo do turno · ${child.display_name}`} onBack={() => router.back()} />

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.caption, { color: theme.textMuted }]}>
          Desde {formatClockTime(summary.sinceIso, tz)}
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.presetRow}
        >
          {PRESETS.map((p) => {
            const selected = preset === p.id;
            return (
              <Pressable
                key={p.id}
                onPress={() => setPreset(p.id)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={[
                  styles.presetChip,
                  {
                    backgroundColor: selected ? theme.primary : theme.surface,
                    borderColor: selected ? theme.primary : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.presetText,
                    { color: selected ? theme.primaryText : theme.text },
                  ]}
                >
                  {p.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {preset === 'custom' ? (
          <View style={styles.customRow}>
            <DateInput
              value={customDateStr}
              onChangeText={setCustomDateStr}
              placeholder="DD/MM/AAAA"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.customInput,
                { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
              ]}
            />
            <TextInput
              value={customTimeStr}
              onChangeText={setCustomTimeStr}
              placeholder="HH:MM"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.customTimeInput,
                { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
              ]}
            />
          </View>
        ) : null}
        {customError ? (
          <Text style={[styles.customError, { color: theme.danger }]}>{customError}</Text>
        ) : null}

        {/* Plain-language shift briefing */}
        <View style={[styles.card, { backgroundColor: theme.sleepPanel, borderColor: theme.sleepPanel }]}>
          <Text style={[styles.cardTitle, { color: theme.sleepInk }]}>Agora</Text>
          <Text style={[styles.factLine, { color: theme.sleepInk }]}>{sleepStatusLine}</Text>
          {summary.activeNursing ? (
            <Text style={[styles.factLine, { color: theme.sleepInk }]}>
              Mamando desde {formatClockTime(summary.activeNursing.event.start_at, tz)}
            </Text>
          ) : null}
          <Text style={[styles.factLabel, { color: theme.sleepDetail }]}>Última alimentação</Text>
          <Text style={[styles.factLine, { color: theme.sleepInk }]}>{lastFeedLine}</Text>
          <Text style={[styles.factLabel, { color: theme.sleepDetail }]}>Última fralda</Text>
          <Text style={[styles.factLine, { color: theme.sleepInk }]}>{lastDiaperLine}</Text>
        </View>

        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Totais do turno</Text>
          {summary.shiftEvents.length === 0 ? (
            <Text style={[styles.emptyShift, { color: theme.textMuted }]}>
              Nenhum registro neste turno.
            </Text>
          ) : (
            <View style={styles.totalsList}>
              <Text style={[styles.totalRow, { color: theme.text }]}>
                Sono: {formatDuration(summary.totals.sleepMs)}
              </Text>
              <Text style={[styles.totalRow, { color: theme.text }]}>
                Mamadeira:{' '}
                {formatVolumeForDisplay(
                  { amountMl: summary.totals.bottleMl },
                  child.preferred_volume_unit,
                )}
              </Text>
              <Text style={[styles.totalRow, { color: theme.text }]}>
                Amamentação: {formatDuration(summary.totals.nursingMs)}
              </Text>
              <Text style={[styles.totalRow, { color: theme.text }]}>
                Fraldas: {summary.totals.diaperTotal} ({summary.totals.diaperWetOnly} com xixi,{' '}
                {summary.totals.diaperDirtyOnly} com cocô, {summary.totals.diaperBoth} com os dois)
              </Text>
              {summary.totals.pumpingMl > 0 ? (
                <Text style={[styles.totalRow, { color: theme.text }]}>
                  Leite extraído:{' '}
                  {formatVolumeForDisplay(
                    { amountMl: summary.totals.pumpingMl },
                    child.preferred_volume_unit,
                  )}
                </Text>
              ) : null}
            </View>
          )}
        </View>

        <Text style={[styles.sectionTitle, { color: theme.text }]}>Anotações dos cuidadores</Text>
        {summary.notes.length === 0 ? (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.emptyShift, { color: theme.textMuted }]}>
              Nenhuma anotação neste turno.
            </Text>
          </View>
        ) : (
          summary.notes.map((item) => (
            <EventRow
              key={item.event.id}
              item={item}
              timeZone={tz}
              preferredUnit={child.preferred_volume_unit}
              nowIso={nowIso}
              onPress={() => router.push(`/event/${item.event.id}`)}
            />
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: SPACING.md, paddingBottom: SPACING.xl, width: '100%', maxWidth: 680, alignSelf: 'center' },
  caption: { ...TYPOGRAPHY.caption, marginBottom: SPACING.sm },
  presetRow: { gap: SPACING.sm, paddingBottom: SPACING.md },
  presetChip: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  presetText: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.bold },
  customRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  customInput: {
    flex: 1.3,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
  },
  customTimeInput: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
  },
  customError: {
    ...TYPOGRAPHY.caption,
    marginBottom: SPACING.sm,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  cardTitle: {
    ...TYPOGRAPHY.subheading,
    marginBottom: SPACING.sm,
  },
  factLabel: {
    ...TYPOGRAPHY.caption,
    marginTop: SPACING.sm,
  },
  factLine: {
    ...TYPOGRAPHY.bodyMedium,
    marginTop: 2,
  },
  totalsList: {
    gap: 6,
  },
  totalRow: {
    ...TYPOGRAPHY.body,
  },
  emptyShift: {
    ...TYPOGRAPHY.body,
  },
  sectionTitle: {
    ...TYPOGRAPHY.sectionTitle,
    marginBottom: SPACING.sm,
  },
});
