import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { VolumeUnit } from '@/db/types';
import type { HydratedEvent } from '@/features/history/historyService';
import { formatClockTime } from '@/features/time/timezone';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';
import { ActivityIcon } from './ActivityIcon';
import { formatEventHeadline } from './eventFormatting';

interface EventRowProps {
  item: HydratedEvent;
  timeZone: string;
  preferredUnit: VolumeUnit;
  nowIso: string;
  onPress?: () => void;
}

export function EventRow({
  item,
  timeZone,
  preferredUnit,
  nowIso,
  onPress,
}: EventRowProps) {
  const { theme } = useTheme();
  const clock = formatClockTime(item.event.start_at, timeZone);
  const endClock = item.event.end_at ? formatClockTime(item.event.end_at, timeZone) : null;
  const headline = formatEventHeadline(item, preferredUnit, nowIso);

  const spoken = `${clock}: ${headline}${item.caregiverName ? `, registrado por ${item.caregiverName}` : ''}${item.event.note ? `, anotação: ${item.event.note}` : ''}`;

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={spoken}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed && onPress ? theme.surfaceSubtle : theme.background,
          borderColor: theme.border,
        },
      ]}
    >
      <ActivityIcon activity={item.event.activity_code} />
      <View style={styles.timeCol}>
        <Text style={[styles.clock, { color: theme.text }]}>{clock}</Text>
        {endClock ? (
          <Text style={[styles.endClock, { color: theme.textMuted }]}>→ {endClock}</Text>
        ) : null}
      </View>

      <View style={styles.bodyCol}>
        <View style={styles.headlineRow}>
          <Text style={[styles.headline, { color: theme.text }]}>{headline}</Text>
        </View>
        {item.caregiverName ? (
          <Text style={[styles.meta, { color: theme.textMuted }]}>
            Por {item.caregiverName}
          </Text>
        ) : null}
        {item.event.note && item.event.activity_code !== 'note' ? (
          <Text style={[styles.note, { color: theme.textMuted }]} numberOfLines={2}>
            “{item.event.note}”
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  timeCol: {
    minWidth: 64,
  },
  clock: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
    fontVariant: ['tabular-nums'],
  },
  endClock: {
    ...TYPOGRAPHY.caption,
    fontVariant: ['tabular-nums'],
  },
  bodyCol: {
    flex: 1,
  },
  headlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headline: {
    ...TYPOGRAPHY.bodyMedium,
    flex: 1,
  },
  meta: {
    ...TYPOGRAPHY.caption,
    marginTop: 2,
  },
  note: {
    ...TYPOGRAPHY.caption,
    marginTop: 4,
    fontStyle: 'italic',
  },
});
