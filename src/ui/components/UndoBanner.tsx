import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface UndoBannerProps {
  message: string;
  actionLabel?: string;
  onAction: () => void;
  onDismiss?: () => void;
}

export function UndoBanner({
  message,
  actionLabel = 'Desfazer',
  onAction,
  onDismiss,
}: UndoBannerProps) {
  const { theme } = useTheme();

  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: theme.text, borderColor: theme.border },
      ]}
      accessibilityLiveRegion="polite"
    >
      <Text style={[styles.message, { color: theme.background }]}>
        {message}
      </Text>
      <View style={styles.actions}>
        <Pressable
          onPress={onAction}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          style={({ pressed }) => [
            styles.btn,
            { opacity: pressed ? 0.75 : 1 },
          ]}
        >
          <Text style={[styles.actionText, { color: theme.background }]}>
            {actionLabel}
          </Text>
        </Pressable>
        {onDismiss ? (
          <Pressable
            onPress={onDismiss}
            accessibilityRole="button"
            accessibilityLabel="Dispensar"
            style={styles.dismissBtn}
          >
            <Ionicons name="close" size={18} color={theme.background} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderRadius: 12,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    marginBottom: SPACING.md,
  },
  message: {
    ...TYPOGRAPHY.bodyMedium,
    flex: 1,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  btn: {
    minHeight: 48,
    minWidth: 56,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  actionText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  dismissBtn: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
