import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface LastActivityRowProps {
  label: string;
  summary: string | null;
  relativeTime?: string | null;
  emptyActionLabel?: string;
  onPress?: () => void;
}

export function LastActivityRow({
  label,
  summary,
  relativeTime,
  emptyActionLabel,
  onPress,
}: LastActivityRowProps) {
  const { theme } = useTheme();

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={
        summary
          ? `${label}: ${summary}${relativeTime ? `, ${relativeTime}` : ''}`
          : `${label}: ${emptyActionLabel ?? 'Sem registro'}`
      }
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed && onPress ? theme.surfaceSubtle : theme.surface,
          borderColor: theme.border,
        },
      ]}
    >
      <Text style={[styles.label, { color: theme.textMuted }]}>{label}</Text>
      <View style={styles.valueWrap}>
        {summary ? (
          <>
            <Text style={[styles.summary, { color: theme.text }]}>{summary}</Text>
            {relativeTime ? (
              <Text style={[styles.relative, { color: theme.textMuted }]}>
                {relativeTime}
              </Text>
            ) : null}
          </>
        ) : (
          <Text style={[styles.emptyAction, { color: theme.primary }]}>
            {emptyActionLabel ?? 'Fazer primeiro registro'}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 52,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingVertical: 14,
    justifyContent: 'space-between',
    columnGap: SPACING.sm,
    rowGap: SPACING.xs,
  },
  label: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.medium,
    minWidth: 92,
  },
  valueWrap: {
    maxWidth: '100%',
  },
  summary: {
    ...TYPOGRAPHY.bodyMedium,
  },
  relative: {
    ...TYPOGRAPHY.caption,
    marginTop: 2,
  },
  emptyAction: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
});
