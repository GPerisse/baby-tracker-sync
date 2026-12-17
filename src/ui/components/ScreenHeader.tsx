import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface ScreenHeaderProps {
  title: string;
  date?: string;
  childName: string;
  onPressChild: () => void;
  onPressSettings: () => void;
}

export function ScreenHeader({ title, date, childName, onPressChild, onPressSettings }: ScreenHeaderProps) {
  const { theme, setThemeMode } = useTheme();
  const isNight = theme.mode === 'night';

  const handleToggleTheme = () => {
    void setThemeMode(isNight ? 'day' : 'night');
  };

  return (
    <View style={styles.header}>
      <View style={styles.toolbar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Trocar criança. Seleção atual: ${childName}`}
          onPress={onPressChild}
          style={({ pressed }) => [styles.profile, { opacity: pressed ? 0.65 : 1 }]}
        >
          <View style={[styles.avatar, { backgroundColor: theme.peachBg }]}>
            <Text allowFontScaling={false} style={[styles.initial, { color: theme.peach }]}>{Array.from(childName.trim())[0]?.toLocaleUpperCase()}</Text>
          </View>
          <Text style={[styles.name, { color: theme.text }]} numberOfLines={1}>{childName}</Text>
          <Ionicons name="chevron-down" size={15} color={theme.textMuted} />
        </Pressable>
        <View style={styles.actions}>
          <Pressable
            accessibilityLabel={isNight ? 'Ativar modo claro' : 'Ativar modo escuro'}
            accessibilityRole="button"
            onPress={handleToggleTheme}
            style={({ pressed }) => [styles.settings, { borderColor: theme.border, backgroundColor: pressed ? theme.surfaceSubtle : theme.surface }]}
          >
            <Ionicons name={isNight ? 'sunny-outline' : 'moon-outline'} size={21} color={theme.text} />
          </Pressable>
          <Pressable
            accessibilityLabel="Configurações"
            accessibilityRole="button"
            onPress={onPressSettings}
            style={({ pressed }) => [styles.settings, { borderColor: theme.border, backgroundColor: pressed ? theme.surfaceSubtle : theme.surface }]}
          >
            <Ionicons name="settings-outline" size={21} color={theme.text} />
          </Pressable>
        </View>
      </View>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[TYPOGRAPHY.pageTitle, { color: theme.text }]}>{title}</Text>
        {date && <Text style={[TYPOGRAPHY.caption, { color: theme.textMuted }]}>{date}</Text>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { marginBottom: SPACING.md },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: SPACING.md },
  profile: { flexShrink: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  avatar: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  initial: { fontFamily: FONT_FAMILY.display, fontSize: 25, lineHeight: 32 },
  name: { ...TYPOGRAPHY.bodyMedium, flexShrink: 1 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  settings: { minWidth: 48, minHeight: 48, borderRadius: 24, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12, marginTop: SPACING.sm },
});
