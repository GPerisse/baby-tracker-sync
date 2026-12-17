import React from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions } from 'react-native';
import type { ActivityCode } from '@/db/types';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';
import { ActivityIcon } from './ActivityIcon';

interface QuickActionTileProps {
  activity: ActivityCode;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}

export function QuickActionTile({ activity, label, disabled, onPress }: QuickActionTileProps) {
  const { theme } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  // The longest single-word shortcuts need about 80 dp at the default text size.
  const fitsFour = (width - 2 * SPACING.md) * 0.23 >= 80 * Math.max(1, fontScale);
  return (
    <Pressable
      onPress={onPress} disabled={disabled} accessibilityRole="button"
      accessibilityLabel={label} accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.tile, { width: fitsFour ? '23%' : '47%', opacity: pressed || disabled ? 0.6 : 1 },
      ]}
    >
      <ActivityIcon activity={activity} size={48} />
      <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tile: { paddingVertical: 5, alignItems: 'center', gap: 6 },
  label: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.medium, textAlign: 'center' },
});
