import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface DetailHeaderProps {
  title: string;
  close?: boolean;
  onBack: () => void;
}

export function DetailHeader({ title, close, onBack }: DetailHeaderProps) {
  const { theme } = useTheme();
  return (
    <View style={[styles.bar, { borderColor: theme.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={close ? 'Cancelar' : 'Voltar'} onPress={onBack}
        style={({ pressed }) => [styles.back, { backgroundColor: pressed ? theme.surfaceSubtle : theme.surface, borderColor: theme.border }]}>
        <Ionicons name={close ? 'close' : 'chevron-back'} size={21} color={theme.text} />
      </Pressable>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{title}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SPACING.md, paddingVertical: 8, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { minWidth: 48, minHeight: 48, borderWidth: 1, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  title: { ...TYPOGRAPHY.subheading, flex: 1 },
});
