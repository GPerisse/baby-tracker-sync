import { APP_LOCALE } from '@/i18n';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { DayPatternStats } from '@/features/history/historyService';
import { formatDuration, formatShortDate, localWallClockToUtcMs } from '@/features/time/timezone';
import { SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface SleepBarChartProps {
  days: DayPatternStats[];
  timeZone: string;
  onSelectDay: (dateKey: string) => void;
}

export function SleepBarChart({ days, timeZone, onSelectDay }: SleepBarChartProps) {
  const { theme } = useTheme();
  const [plotWidth, setPlotWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const columnWidth = Math.max(48 * fontScale, plotWidth / Math.max(1, days.length));
  const maxSleepMs = Math.max(
    60 * 60_000,
    ...days.map((d) => d.sleepMs),
  );

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: theme.surface, borderColor: theme.border },
      ]}
    >
      <Text style={[styles.title, { color: theme.text }]}>
        Duração do sono
      </Text>
      <ScrollView horizontal onLayout={(event) => setPlotWidth(event.nativeEvent.layout.width)} contentContainerStyle={styles.barsRow}>
        {days.map((day) => {
          const ratio = day.sleepMs / maxSleepMs;
          const barHeight = day.sleepMs > 0 ? Math.max(2, Math.round(ratio * 112)) : 4;
          const shortDate = formatShortDate(day.dateKey, timeZone);
          const dayShort = new Date(localWallClockToUtcMs(day.dateKey, 12, 0, timeZone))
            .toLocaleDateString(APP_LOCALE, { weekday: 'short', timeZone });
          const valueLabel = !day.hasEntries ? '—'
            : day.sleepMs === 0 ? '0 min'
            : day.sleepMs < 60_000 ? '<1 min'
            : day.sleepMs < 3_600_000 ? `${Math.floor(day.sleepMs / 60_000)} min`
            : `${(day.sleepMs / 3_600_000).toLocaleString(APP_LOCALE, { maximumFractionDigits: 1 })} h`;
          const spoken = !day.hasEntries
            ? `${shortDate}: sem registros`
            : `${shortDate}: sono de ${formatDuration(day.sleepMs)}${day.isInProgress ? ', em andamento' : ''}`;

          return (
            <Pressable
              key={day.dateKey}
              onPress={() => onSelectDay(day.dateKey)}
              accessibilityRole="button"
              accessibilityLabel={spoken}
              style={({ pressed }) => [
                styles.barCol,
                { opacity: pressed ? 0.7 : 1, width: columnWidth },
              ]}
            >
              <Text style={[styles.valueLabel, { color: theme.textMuted }]}>
                {valueLabel}
              </Text>
              <View style={styles.track}>
                <View
                  style={[
                    styles.bar,
                    {
                      height: barHeight,
                      backgroundColor: day.sleepMs > 0 ? theme.lavender : theme.border,
                    },
                  ]}
                />
              </View>
              <Text style={[styles.dayLabel, { color: theme.text }]} numberOfLines={1}>
                {day.isInProgress ? 'Hoje' : dayShort}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderRadius: 16,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  title: {
    ...TYPOGRAPHY.subheading,
    marginBottom: SPACING.sm,
  },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    minHeight: 168,
  },
  barCol: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  valueLabel: {
    ...TYPOGRAPHY.caption,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
    marginBottom: 4,
  },
  track: {
    height: 116,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  bar: {
    width: '65%',
    maxWidth: 32,
    borderRadius: 6,
  },
  dayLabel: {
    ...TYPOGRAPHY.caption,
    fontSize: 12,
    marginTop: 6,
  },
});
