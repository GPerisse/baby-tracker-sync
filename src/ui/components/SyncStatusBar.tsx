import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSync } from '@/features/sync/SyncContext';
import { formatSyncStatusLabel } from '@/features/sync/syncFormatters';
import { getDeviceTimeZone } from '@/features/time/timezone';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface SyncStatusBarProps {
  timeZone?: string;
}

export function SyncStatusBar({ timeZone }: SyncStatusBarProps) {
  const sync = useSync();
  const { theme } = useTheme();
  const router = useRouter();

  const statusInfo = formatSyncStatusLabel({
    state: sync.state,
    pendingCount: sync.pendingCount,
    openConflictCount: sync.openConflictCount,
    lastSyncAt: sync.lastSyncAt,
    timeZone: timeZone || getDeviceTimeZone(),
  });

  if (statusInfo.tone === 'synced') {
    return (
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={statusInfo.text}
        style={styles.syncedLine}
      >
        <View style={[styles.syncedDot, { backgroundColor: theme.primary }]} />
        <Text style={[styles.syncedText, { color: theme.textMuted }]} numberOfLines={1}>
          {statusInfo.text}
        </Text>
      </View>
    );
  }

  if (statusInfo.tone === 'syncing') {
    return (
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={statusInfo.text}
        style={[
          styles.syncingRow,
          { backgroundColor: theme.surfaceSubtle, borderColor: theme.border },
        ]}
      >
        <ActivityIndicator size="small" color={theme.primary} />
        <Text style={[styles.bannerText, { color: theme.text }]} numberOfLines={2}>
          {statusInfo.text}
        </Text>
      </View>
    );
  }

  if (statusInfo.tone === 'conflict') {
    return (
      <Pressable
        onPress={() => router.push('/conflicts')}
        accessibilityRole="button"
        accessibilityLabel={`${statusInfo.text}. Toque para ${statusInfo.actionLabel?.toLowerCase() ?? 'resolver'}`}
        style={({ pressed }) => [
          styles.bannerBtn,
          {
            backgroundColor: theme.dangerBg,
            borderColor: theme.danger,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={styles.bannerLeft}>
          <Ionicons name="alert-circle-outline" size={20} color={theme.danger} />
          <Text style={[styles.bannerTextBold, { color: theme.danger }]}>
            {statusInfo.text}
          </Text>
        </View>
        <View style={styles.bannerActionWrap}>
          <Text style={[styles.actionLabel, { color: theme.danger }]}>
            {statusInfo.actionLabel}
          </Text>
          <Ionicons name="chevron-forward" size={16} color={theme.danger} />
        </View>
      </Pressable>
    );
  }

  const isError = sync.state === 'error' || statusInfo.tone === 'error';
  const isPending = statusInfo.tone === 'pending';
  const iconName = isError
    ? 'alert-circle-outline'
    : sync.state === 'offline'
      ? 'cloud-offline-outline'
      : 'cloud-upload-outline';
  const bannerBg = isError
    ? theme.dangerBg
    : isPending
      ? theme.peachBg
      : theme.surfaceSubtle;
  const bannerBorder = isError
    ? theme.danger
    : isPending
      ? theme.peach
      : theme.border;
  const iconColor = isError
    ? theme.danger
    : isPending
      ? theme.peach
      : theme.textMuted;
  const actionColor = isError
    ? theme.danger
    : isPending
      ? theme.peach
      : theme.primary;

  return (
    <Pressable
      onPress={() => {
        void sync.syncNow();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${statusInfo.text}. Toque para sincronizar agora`}
      style={({ pressed }) => [
        styles.bannerBtn,
        {
          backgroundColor: bannerBg,
          borderColor: bannerBorder,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={styles.bannerLeft}>
        <Ionicons name={iconName} size={19} color={iconColor} />
        <Text style={[styles.bannerText, { color: isError ? theme.danger : theme.text }]}>
          {statusInfo.text}
        </Text>
      </View>
      {statusInfo.actionLabel ? (
        <Text style={[styles.actionLabel, { color: actionColor }]}>
          {statusInfo.actionLabel}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  syncedLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
    marginBottom: SPACING.sm,
  },
  syncedDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  syncedText: {
    ...TYPOGRAPHY.caption,
    fontSize: 13,
    lineHeight: 18,
  },
  syncingRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    paddingVertical: 8,
    marginBottom: SPACING.sm,
  },
  bannerBtn: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    marginBottom: SPACING.md,
  },
  bannerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  bannerText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.medium,
    flexShrink: 1,
  },
  bannerTextBold: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
    flexShrink: 1,
  },
  bannerActionWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  actionLabel: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
});
