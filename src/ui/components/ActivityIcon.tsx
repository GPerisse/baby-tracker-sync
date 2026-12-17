import { MaterialCommunityIcons } from '@expo/vector-icons';
import React from 'react';
import { View } from 'react-native';
import type { ActivityCode } from '@/db/types';
import { useTheme } from '@/ui/ThemeContext';

const icons = {
  bottle: 'baby-bottle-outline', nursing: 'mother-nurse', diaper: 'diaper-outline',
  sleep: 'weather-night', pumping: 'cup-water', note: 'note-text-outline',
} satisfies Record<ActivityCode, keyof typeof MaterialCommunityIcons.glyphMap>;

const tones = {
  bottle: ['peach', 'peachBg'], nursing: ['peach', 'peachBg'], diaper: ['blue', 'blueBg'],
  sleep: ['lavender', 'lavenderBg'], pumping: ['blue', 'blueBg'], note: ['textMuted', 'surfaceSubtle'],
} as const;

export function ActivityIcon({ activity, size = 36 }: { activity: ActivityCode; size?: number }) {
  const { theme } = useTheme();
  const [ink, fill] = tones[activity];
  return (
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: theme[fill] }}>
      <MaterialCommunityIcons name={icons[activity]} size={Math.round(size * 0.54)} color={theme[ink]} />
    </View>
  );
}
