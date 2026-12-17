import { ptBR } from '@/i18n/ptBR';
import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { NursingSegmentRow } from '@/db/types';
import { computeNursingDurations } from '@/features/logging/loggingService';
import { formatClockTime, formatDuration, formatTimerClock } from '@/features/time/timezone';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

interface SleepStatusCardProps {
  childName: string;
  timeZone: string;
  nowIso: string;
  activeSleepStartAt: string | null;
  lastWakeUpAt: string | null;
  caregiverName?: string | null;
  busy: boolean;
  onStartSleep: () => void;
  onStopSleep: () => void;
}

export function SleepStatusCard({
  childName,
  timeZone,
  nowIso,
  activeSleepStartAt,
  lastWakeUpAt,
  caregiverName,
  busy,
  onStartSleep,
  onStopSleep,
}: SleepStatusCardProps) {
  const { theme } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const startAt = activeSleepStartAt ?? lastWakeUpAt;
  const elapsed = startAt ? Math.max(0, Date.parse(nowIso) - Date.parse(startAt)) : 0;
  const status = activeSleepStartAt ? 'Dormindo' : lastWakeUpAt ? 'Em vigília' : 'Cronômetro de sono';
  const caregiver = caregiverName?.trim() || null;
  const detail = startAt
    ? `${activeSleepStartAt ? 'Início' : 'Acordou'} às ${formatClockTime(startAt, timeZone)}${caregiver ? ` · Por ${caregiver}` : ''}`
    : 'Ainda não há registro de despertar';
  const spoken = startAt ? `${childName}: ${status.toLowerCase()} há ${formatDuration(elapsed)}. ${detail}` : detail;
  const action = activeSleepStartAt ? 'Encerrar sono' : 'Iniciar sono';

  return (
    <View style={[styles.sleepCard, { backgroundColor: theme.sleepPanel }]}>
      <View style={styles.sleepContent}>
        <View accessible accessibilityLabel={spoken}>
          <View style={styles.sleepHeading}>
            <Ionicons name={lastWakeUpAt && !activeSleepStartAt ? 'sunny-outline' : 'moon-outline'} size={20} color={theme.sleepDetail} />
            <Text style={[styles.sleepLabel, { color: theme.sleepInk }]}>{status}</Text>
          </View>
          {startAt && <Text style={[styles.timerDigits, { color: theme.sleepInk }]}>
            {activeSleepStartAt ? formatTimerClock(elapsed) : formatDuration(elapsed)}
          </Text>}
          <Text style={[styles.subText, { color: theme.sleepDetail }]}>{detail}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${action} de ${childName}`}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={activeSleepStartAt ? onStopSleep : onStartSleep}
          style={({ pressed }) => [
            styles.sleepButton, { backgroundColor: theme.sleepInk, opacity: busy || pressed ? 0.7 : 1 },
          ]}
        >
          <Ionicons name={activeSleepStartAt ? 'stop' : 'play'} size={14} color={theme.sleepPanel} />
          <Text style={[styles.primaryActionText, { color: theme.sleepPanel }]}>{action}</Text>
        </Pressable>
      </View>
      {fontScale < 1.35 && width >= 340 && (
        <View style={styles.sleepImage}>
          <Image
            accessible={false}
            source={require('../../../assets/nursery-moon.jpg')}
            style={{ width: '100%', height: '100%', opacity: theme.mode === 'night' ? 0.56 : 1, position: 'absolute' }}
            resizeMode="cover"
          />
        </View>
      )}
    </View>
  );
}

interface ActiveNursingCardProps {
  childName: string;
  timeZone: string;
  nowIso: string;
  startAt: string;
  segments: NursingSegmentRow[];
  busy: boolean;
  onSwitchSide: () => void;
  onStopNursing: () => void;
}

export function ActiveNursingCard({
  childName,
  timeZone,
  nowIso,
  startAt,
  segments,
  busy,
  onSwitchSide,
  onStopNursing,
}: ActiveNursingCardProps) {
  const { theme } = useTheme();
  const durations = computeNursingDurations(segments, nowIso);
  const currentSide = durations.openSegment?.side ?? durations.lastSide ?? 'left';
  const nextSide = currentSide === 'left' ? 'right' : 'left';
  const startedClock = formatClockTime(startAt, timeZone);

  const spoken = `${childName} está mamando no lado ${ptBR.sides[currentSide].toLowerCase()} há ${formatDuration(durations.totalMs)}. Início às ${startedClock}.`;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.peachBg, borderColor: theme.peach },
      ]}
    >
      <View style={styles.topRow} accessible accessibilityLabel={spoken}>
        <View style={styles.valueCol}>
          <Text style={[styles.statusLabel, { color: theme.peach }]}>
            Amamentação · {currentSide === 'left' ? 'Lado esquerdo' : 'Lado direito'}
          </Text>
          <Text style={[styles.timerDigits, { color: theme.text }]}>
            {formatTimerClock(durations.totalMs)}
          </Text>
          <Text style={[styles.subText, { color: theme.textMuted }]}>
            Esquerdo: {formatDuration(durations.leftMs)} · Direito: {formatDuration(durations.rightMs)} · Início às {startedClock}
          </Text>
        </View>
      </View>

      <View style={styles.nursingButtons}>
        <Pressable
          onPress={onSwitchSide}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Trocar para o lado ${ptBR.sides[nextSide].toLowerCase()}`}
          style={({ pressed }) => [
            styles.secondaryAction,
            {
              backgroundColor: theme.surface,
              borderColor: theme.peach,
              opacity: busy ? 0.6 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Ionicons name="swap-horizontal" size={18} color={theme.text} />
          <Text style={[styles.secondaryActionText, { color: theme.text }]}>
            Trocar para o lado {ptBR.sides[nextSide].toLowerCase()}
          </Text>
        </Pressable>

        <Pressable
          onPress={onStopNursing}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Encerrar mamada de ${childName}`}
          style={({ pressed }) => [
            styles.primaryAction,
            {
              backgroundColor: theme.primary,
              opacity: busy ? 0.6 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Ionicons name="stop" size={18} color={theme.primaryText} />
          <Text style={[styles.primaryActionText, { color: theme.primaryText }]}>
            Encerrar mamada
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sleepCard: { flexGrow: 0.4, flexDirection: 'row', overflow: 'hidden', borderRadius: 20, marginBottom: SPACING.md },
  sleepContent: { flex: 1, padding: 18, gap: 12, justifyContent: 'center' },
  sleepHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sleepLabel: {
    ...(Platform.OS === 'android' ? TYPOGRAPHY.sectionTitle : TYPOGRAPHY.subheading),
    flexShrink: 1,
  },
  sleepImage: { width: Platform.OS === 'android' ? '28%' : '32%', alignSelf: 'stretch' },
  sleepButton: {
    alignSelf: 'flex-start', minHeight: 48, paddingHorizontal: 16, paddingVertical: 8,
    borderRadius: 24, flexDirection: 'row', alignItems: 'center', gap: 7,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  valueCol: {
    flex: 1,
    minWidth: 160,
  },
  statusLabel: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  timerDigits: {
    ...TYPOGRAPHY.timerValue,
    marginTop: 2,
  },
  emptyTitle: {
    ...TYPOGRAPHY.sectionTitle,
    marginTop: 4,
  },
  subText: {
    ...TYPOGRAPHY.caption,
    marginTop: 4,
  },
  primaryAction: {
    minHeight: 48,
    minWidth: 132,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: SPACING.md,
    paddingVertical: 12,
    borderRadius: 12,
  },
  primaryActionText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
    flexShrink: 1,
    textAlign: 'center',
  },
  nursingButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  secondaryAction: {
    minHeight: 48,
    flex: 1,
    minWidth: 136,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: SPACING.md,
    borderRadius: 12,
    borderWidth: 1,
  },
  secondaryActionText: {
    ...TYPOGRAPHY.bodyMedium,
    flexShrink: 1,
    textAlign: 'center',
  },
});
