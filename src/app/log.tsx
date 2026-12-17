import { DateInput } from '@/ui/components/DateInput';
import { DetailHeader } from '@/ui/components/DetailHeader';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import type {
  ActivityCode,
  CaregiverRow,
  ChildRow,
  NursingSide,
  VolumeEntryRow,
  VolumeUnit,
} from '@/db/types';
import {
  getChildById,
  getHouseholdSettings,
  getSelectedChild,
  listCaregivers,
} from '@/features/children/childrenService';
import { generateUuid } from '@/features/common/clock';
import { ValidationError } from '@/features/common/errors';
import { getLastBottleVolume } from '@/features/history/historyService';
import {
  logDiaper,
  logNote,
  logRetrospectiveNursing,
  logSleepRetrospective,
  logVolumeEvent,
  startNursing,
  startSleep,
} from '@/features/logging/loggingService';
import {
  getDeviceTimeZone,
  getLocalTimeParts,
  localDateAndTimeToUtcIso,
  subtractMinutesToLocalParts,
} from '@/features/time/timezone';
import { buildBottleQuickAmounts, parseLocaleNumber } from '@/features/units/volume';
import { ptBR } from '@/i18n/ptBR';
import { UnitAmountInput } from '@/ui/components/UnitAmountInput';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

const ACTIVITIES: ActivityCode[] = ['bottle', 'nursing', 'diaper', 'sleep', 'pumping', 'note'];

export default function LogActivityScreen() {
  const { db, writeQueue } = useDatabase();
  const { theme } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{
    activity?: string;
    childId?: string;
    date?: string;
  }>();

  const [child, setChild] = useState<ChildRow | null>(null);
  const [caregivers, setCaregivers] = useState<CaregiverRow[]>([]);
  const [caregiverId, setCaregiverId] = useState<string | null>(null);

  const [activity, setActivity] = useState<ActivityCode>(() =>
    ACTIVITIES.includes(params.activity as ActivityCode)
      ? (params.activity as ActivityCode)
      : 'bottle',
  );

  // Draft-scoped stable IDs for idempotent retries.
  const draftIds = useMemo(
    () => ({ eventId: generateUuid(), operationId: generateUuid() }),
    [],
  );

  const nowParts = useMemo(
    () => getLocalTimeParts(new Date().toISOString(), getDeviceTimeZone()),
    [],
  );
  const [useNow, setUseNow] = useState<boolean>(() => !params.date);
  const [timePreset, setTimePreset] = useState<'now' | 5 | 15 | 30 | 'custom'>(() =>
    params.date ? 'custom' : 'now',
  );
  const [dateStr, setDateStr] = useState<string>(() => params.date ?? nowParts.dateKey);
  const [endDateStr, setEndDateStr] = useState<string>(() => params.date ?? nowParts.dateKey);
  const [endDateEdited, setEndDateEdited] = useState(false);
  const [timeStr, setTimeStr] = useState<string>(() => nowParts.hhmm);
  const [endTimeStr, setEndTimeStr] = useState<string>(() => nowParts.hhmm);

  const [amountStr, setAmountStr] = useState('');
  const [unit, setUnit] = useState<VolumeUnit>('ml');
  const [lastBottleVolume, setLastBottleVolume] = useState<VolumeEntryRow | null>(null);
  const [diaperType, setDiaperType] = useState<'wet' | 'dirty' | 'both'>('wet');
  const [nursingMode, setNursingMode] = useState<'timer' | 'past'>(() =>
    params.date ? 'past' : 'timer',
  );
  const [firstSide, setFirstSide] = useState<NursingSide>('left');
  const [leftMinsStr, setLeftMinsStr] = useState('10');
  const [rightMinsStr, setRightMinsStr] = useState('0');
  const [sleepMode, setSleepMode] = useState<'timer' | 'past'>(() =>
    params.date ? 'past' : 'timer',
  );
  const [note, setNote] = useState('');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);

  const amountRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const endTimeRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const noteRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const targetChild = params.childId
        ? await getChildById(db, params.childId)
        : await getSelectedChild(db);
      const [settings, cgs, latestBottle] = await Promise.all([
        getHouseholdSettings(db),
        listCaregivers(db),
        targetChild ? getLastBottleVolume(db, targetChild.id) : Promise.resolve(null),
      ]);
      if (!active) return;
      if (targetChild) {
        setChild(targetChild);
        setUnit(targetChild.preferred_volume_unit);
        setLastBottleVolume(latestBottle);
        const tzParts = getLocalTimeParts(
          new Date().toISOString(),
          targetChild.reporting_timezone,
        );
        if (!params.date) {
          setDateStr(tzParts.dateKey);
          setEndDateStr(tzParts.dateKey);
        }
        setTimeStr(tzParts.hhmm);
        setEndTimeStr(tzParts.hhmm);
      }
      setCaregivers(cgs);
      setCaregiverId(settings.active_caregiver_id);
    })();
    return () => {
      active = false;
    };
  }, [db, params.childId, params.date]);

  const bottleQuickAmounts = useMemo(
    () => (activity === 'bottle' ? buildBottleQuickAmounts(unit, lastBottleVolume) : undefined),
    [activity, unit, lastBottleVolume],
  );

  if (!child) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} />
    );
  }

  const resolveStartIso = (): string => {
    if (useNow) return new Date().toISOString();
    return localDateAndTimeToUtcIso(dateStr, timeStr, child.reporting_timezone);
  };

  const handleSave = async () => {
    if (saving) return;
    setErrorMsg(null);
    setAmountError(null);
    setTimeError(null);
    setSaving(true);

    try {
      const startIso = resolveStartIso();

      if (activity === 'bottle' || activity === 'pumping') {
        const parsed = parseLocaleNumber(amountStr);
        if (parsed === null || parsed <= 0) {
          setAmountError(ptBR.errors.amountRequired);
          amountRef.current?.focus();
          setSaving(false);
          return;
        }
        await logVolumeEvent(db, writeQueue, {
          childId: child.id,
          activityCode: activity,
          amount: parsed,
          unit,
          startAt: startIso,
          caregiverId,
          note,
          eventId: draftIds.eventId,
          operationId: draftIds.operationId,
        });
      } else if (activity === 'diaper') {
        await logDiaper(db, writeQueue, {
          childId: child.id,
          type: diaperType,
          startAt: startIso,
          caregiverId,
          note,
          eventId: draftIds.eventId,
          operationId: draftIds.operationId,
        });
      } else if (activity === 'nursing') {
        if (nursingMode === 'timer' && useNow) {
          await startNursing(db, writeQueue, {
            childId: child.id,
            side: firstSide,
            caregiverId,
            note,
            eventId: draftIds.eventId,
            operationId: draftIds.operationId,
          });
        } else {
          const left = parseLocaleNumber(leftMinsStr) ?? 0;
          const right = parseLocaleNumber(rightMinsStr) ?? 0;
          await logRetrospectiveNursing(db, writeQueue, {
            childId: child.id,
            caregiverId,
            startAt: startIso,
            leftMinutes: left,
            rightMinutes: right,
            firstSide,
            note,
            eventId: draftIds.eventId,
            operationId: draftIds.operationId,
          });
        }
      } else if (activity === 'sleep') {
        if (sleepMode === 'timer' && useNow) {
          await startSleep(db, writeQueue, {
            childId: child.id,
            caregiverId,
            note,
            eventId: draftIds.eventId,
            operationId: draftIds.operationId,
          });
        } else {
          const endIso = localDateAndTimeToUtcIso(
            endDateStr,
            endTimeStr,
            child.reporting_timezone,
          );
          await logSleepRetrospective(db, writeQueue, {
            childId: child.id,
            startAt: startIso,
            endAt: endIso,
            caregiverId,
            note,
            eventId: draftIds.eventId,
            operationId: draftIds.operationId,
          });
        }
      } else if (activity === 'note') {
        if (!note.trim()) {
          setErrorMsg('Escreva uma anotação antes de salvar.');
          noteRef.current?.focus();
          setSaving(false);
          return;
        }
        await logNote(db, writeQueue, {
          childId: child.id,
          note,
          startAt: startIso,
          caregiverId,
          eventId: draftIds.eventId,
          operationId: draftIds.operationId,
        });
      }

      AccessibilityInfo.announceForAccessibility(
        `Registro de ${ptBR.activities[activity].toLowerCase()} salvo para ${child.display_name}`,
      );
      router.back();
    } catch (err) {
      if (err instanceof ValidationError) {
        if (err.code === 'END_BEFORE_START') {
          setTimeError(err.message);
          endTimeRef.current?.focus();
        } else if (err.field === 'amount') {
          setAmountError(err.message);
          amountRef.current?.focus();
        } else {
          setErrorMsg(err.message);
        }
      } else if (err instanceof Error && err.message.includes('Invalid time')) {
        setTimeError('Digite a hora no formato HH:MM (24 horas).');
      } else {
        setErrorMsg(ptBR.errors.saveFailed);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <DetailHeader title={`Registrar para ${child.display_name}`} close onBack={() => router.back()} />

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.activityTabs}>
            {ACTIVITIES.map((code) => {
              const selected = activity === code;
              return (
                <Pressable
                  key={code}
                  onPress={() => {
                    setActivity(code);
                    setErrorMsg(null);
                    setAmountError(null);
                    setTimeError(null);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={[
                    styles.activityChip,
                    {
                      backgroundColor: selected ? theme.primary : theme.surface,
                      borderColor: selected ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.activityChipText,
                      { color: selected ? theme.primaryText : theme.text },
                    ]}
                  >
                    {ptBR.activities[code]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* When */}
          <View style={styles.whenSection}>
            <Text style={[styles.label, { color: theme.text }]}>Quando?</Text>
            <View style={styles.whenChipsRow}>
              {(
                [
                  { label: 'Agora', kind: 'now' },
                  { label: '-5 min', kind: 5 },
                  { label: '-15 min', kind: 15 },
                  { label: '-30 min', kind: 30 },
                  { label: 'Outro horário', kind: 'custom' },
                ] as const
              ).map((opt) => {
                const selected =
                  opt.kind === 'now' ? useNow : !useNow && timePreset === opt.kind;
                return (
                  <Pressable
                    key={opt.label}
                    onPress={() => {
                      setTimeError(null);
                      if (opt.kind === 'now') {
                        setUseNow(true);
                        setTimePreset('now');
                      } else if (opt.kind === 'custom') {
                        setUseNow(false);
                        setTimePreset('custom');
                      } else {
                        const parts = subtractMinutesToLocalParts(
                          new Date().toISOString(),
                          opt.kind,
                          child.reporting_timezone,
                        );
                        setUseNow(false);
                        setTimePreset(opt.kind);
                        setDateStr(parts.dateKey);
                        setTimeStr(parts.hhmm);
                        if (!endDateEdited) {
                          setEndDateStr(parts.dateKey);
                        }
                      }
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    style={[
                      styles.whenChip,
                      {
                        backgroundColor: selected ? theme.primary : theme.surface,
                        borderColor: selected ? theme.primary : theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.whenChipText,
                        {
                          color: selected ? theme.primaryText : theme.text,
                          fontFamily: selected ? FONT_FAMILY.bold : FONT_FAMILY.medium,
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {!useNow ? (
              <View style={styles.dateTimeRow}>
                <View style={styles.dateCol}>
                  <Text style={[styles.caption, { color: theme.textMuted }]}>Data (DD/MM/AAAA)</Text>
                  <DateInput
                    value={dateStr}
                    onChangeText={(val) => {
                      setDateStr(val);
                      setTimePreset('custom');
                      if (!endDateEdited) {
                        setEndDateStr(val);
                      }
                    }}
                    placeholder="11/12/2026"
                    placeholderTextColor={theme.textMuted}
                    style={[
                      styles.input,
                      { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                    ]}
                  />
                </View>
                <View style={styles.timeCol}>
                  <Text style={[styles.caption, { color: theme.textMuted }]}>Hora (HH:MM)</Text>
                  <TextInput
                    value={timeStr}
                    onChangeText={(val) => {
                      setTimeStr(val);
                      setTimePreset('custom');
                    }}
                    placeholder="02:15"
                    placeholderTextColor={theme.textMuted}
                    style={[
                      styles.input,
                      { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                    ]}
                  />
                </View>
              </View>
            ) : null}
          </View>

          {/* Activity-specific fields */}
          {activity === 'bottle' || activity === 'pumping' ? (
            <UnitAmountInput
              ref={amountRef}
              label={activity === 'bottle' ? 'Volume da mamadeira' : 'Volume de leite extraído'}
              value={amountStr}
              onChangeText={(t) => {
                setAmountStr(t);
                setAmountError(null);
              }}
              unit={unit}
              onChangeUnit={setUnit}
              quickAmounts={bottleQuickAmounts}
              error={amountError}
              autoFocus
            />
          ) : null}

          {activity === 'diaper' ? (
            <View style={styles.section}>
              <Text style={[styles.label, { color: theme.text }]}>O que havia na fralda?</Text>
              <View style={styles.row}>
                {(['wet', 'dirty', 'both'] as const).map((kind) => {
                  const selected = diaperType === kind;
                  return (
                    <Pressable
                      key={kind}
                      onPress={() => setDiaperType(kind)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={[
                        styles.choiceBtn,
                        {
                          backgroundColor: selected ? theme.primary : theme.surface,
                          borderColor: selected ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.choiceBtnText,
                          { color: selected ? theme.primaryText : theme.text },
                        ]}
                      >
                        {ptBR.diaperTypes[kind]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {activity === 'nursing' ? (
            <View style={styles.section}>
              {useNow ? (
                <View style={styles.row}>
                  {[
                    { label: 'Iniciar cronômetro', val: 'timer' as const },
                    { label: 'Informar duração', val: 'past' as const },
                  ].map((opt) => {
                    const selected = nursingMode === opt.val;
                    return (
                      <Pressable
                        key={opt.val}
                        onPress={() => setNursingMode(opt.val)}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        style={[
                          styles.choiceBtn,
                          {
                            backgroundColor: selected ? theme.primary : theme.surface,
                            borderColor: selected ? theme.primary : theme.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceBtnText,
                            { color: selected ? theme.primaryText : theme.text },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              <Text style={[styles.label, { color: theme.text, marginTop: SPACING.sm }]}>
                Primeiro lado da mamada
              </Text>
              <View style={styles.row}>
                {(['left', 'right'] as const).map((side) => {
                  const selected = firstSide === side;
                  return (
                    <Pressable
                      key={side}
                      onPress={() => setFirstSide(side)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={[
                        styles.choiceBtn,
                        {
                          backgroundColor: selected ? theme.primary : theme.surface,
                          borderColor: selected ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.choiceBtnText,
                          { color: selected ? theme.primaryText : theme.text },
                        ]}
                      >
                        {ptBR.sides[side]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {!useNow || nursingMode === 'past' ? (
                <View style={[styles.dateTimeRow, { marginTop: SPACING.sm }]}>
                  <View style={styles.timeCol}>
                    <Text style={[styles.caption, { color: theme.textMuted }]}>Lado esquerdo (min)</Text>
                    <TextInput
                      value={leftMinsStr}
                      onChangeText={setLeftMinsStr}
                      keyboardType="number-pad"
                      style={[
                        styles.input,
                        { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                      ]}
                    />
                  </View>
                  <View style={styles.timeCol}>
                    <Text style={[styles.caption, { color: theme.textMuted }]}>Lado direito (min)</Text>
                    <TextInput
                      value={rightMinsStr}
                      onChangeText={setRightMinsStr}
                      keyboardType="number-pad"
                      style={[
                        styles.input,
                        { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                      ]}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}

          {activity === 'sleep' ? (
            <View style={styles.section}>
              {useNow ? (
                <View style={styles.row}>
                  {[
                    { label: 'Iniciar cronômetro de sono', val: 'timer' as const },
                    { label: 'Sono já encerrado', val: 'past' as const },
                  ].map((opt) => {
                    const selected = sleepMode === opt.val;
                    return (
                      <Pressable
                        key={opt.val}
                        onPress={() => setSleepMode(opt.val)}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        style={[
                          styles.choiceBtn,
                          {
                            backgroundColor: selected ? theme.primary : theme.surface,
                            borderColor: selected ? theme.primary : theme.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceBtnText,
                            { color: selected ? theme.primaryText : theme.text },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {!useNow || sleepMode === 'past' ? (
                <View style={[styles.dateTimeRow, { marginTop: SPACING.sm }]}>
                  <View style={styles.dateCol}>
                    <Text style={[styles.caption, { color: theme.textMuted }]}>
                      Data em que acordou (DD/MM/AAAA)
                    </Text>
                    <DateInput
                      value={endDateStr}
                      onChangeText={(val) => {
                        setEndDateStr(val);
                        setEndDateEdited(true);
                      }}
                      placeholder="11/12/2026"
                      placeholderTextColor={theme.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: theme.surface,
                          color: theme.text,
                          borderColor: timeError ? theme.danger : theme.border,
                        },
                      ]}
                    />
                  </View>
                  <View style={styles.timeCol}>
                    <Text style={[styles.caption, { color: theme.textMuted }]}>
                      Hora em que acordou (HH:MM)
                    </Text>
                    <TextInput
                      ref={endTimeRef}
                      value={endTimeStr}
                      onChangeText={setEndTimeStr}
                      placeholder="06:15"
                      placeholderTextColor={theme.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: theme.surface,
                          color: theme.text,
                          borderColor: timeError ? theme.danger : theme.border,
                        },
                      ]}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}

          {timeError ? (
            <Text style={[styles.errorText, { color: theme.danger }]}>{timeError}</Text>
          ) : null}

          {caregivers.length > 0 ? (
            <View style={styles.section}>
              <Text style={[styles.label, { color: theme.text }]}>Cuidador</Text>
              <View style={styles.caregiverRow}>
                <Pressable
                  onPress={() => setCaregiverId(null)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: caregiverId === null }}
                  style={[
                    styles.caregiverChip,
                    {
                      backgroundColor: caregiverId === null ? theme.primary : theme.surface,
                      borderColor: caregiverId === null ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.caregiverText,
                      { color: caregiverId === null ? theme.primaryText : theme.text },
                    ]}
                  >
                    Não informado
                  </Text>
                </Pressable>
                {caregivers.map((cg) => {
                  const selected = caregiverId === cg.id;
                  return (
                    <Pressable
                      key={cg.id}
                      onPress={() => setCaregiverId(cg.id)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={[
                        styles.caregiverChip,
                        {
                          backgroundColor: selected ? theme.primary : theme.surface,
                          borderColor: selected ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.caregiverText,
                          { color: selected ? theme.primaryText : theme.text },
                        ]}
                      >
                        {cg.display_name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          <View style={styles.section}>
            <Text style={[styles.label, { color: theme.text }]}>
              {activity === 'note' ? 'Anotação' : 'Anotação (opcional)'}
            </Text>
            <TextInput
              ref={noteRef}
              value={note}
              onChangeText={setNote}
              multiline
              numberOfLines={3}
              placeholder="O que o próximo cuidador precisa saber?"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.noteInput,
                { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
              ]}
            />
          </View>

          {errorMsg ? (
            <View style={[styles.errorBox, { backgroundColor: theme.dangerBg, borderColor: theme.danger }]}>
              <Text style={[styles.errorText, { color: theme.danger }]}>{errorMsg}</Text>
            </View>
          ) : null}

          <Pressable
            onPress={handleSave}
            disabled={saving}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.saveBtn,
              {
                backgroundColor: theme.primary,
                opacity: saving ? 0.6 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text style={[styles.saveBtnText, { color: theme.primaryText }]}>
              {saving ? 'Salvando…' : errorMsg ? ptBR.actions.retry : ptBR.actions.save}
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  content: {
    width: '100%', maxWidth: 680, alignSelf: 'center',
    padding: SPACING.md,
    paddingBottom: SPACING.xl,
  },
  activityTabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    paddingBottom: SPACING.md,
  },
  activityChip: {
    flexGrow: 1,
    flexBasis: '28%',
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  activityChipText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  whenSection: {
    marginBottom: SPACING.md,
  },
  section: {
    marginBottom: SPACING.md,
  },
  label: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
    marginBottom: 6,
  },
  caption: {
    ...TYPOGRAPHY.caption,
    marginBottom: 4,
  },
  row: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  whenChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  whenChip: {
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  whenChipText: {
    ...TYPOGRAPHY.bodyMedium,
  },
  choiceBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.sm,
  },
  choiceBtnText: {
    ...TYPOGRAPHY.bodyMedium,
  },
  dateTimeRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
  },
  dateCol: { flex: 1.3 },
  timeCol: { flex: 1 },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
    fontVariant: ['tabular-nums'],
  },
  caregiverRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  caregiverChip: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  caregiverText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  noteInput: {
    minHeight: 88,
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    textAlignVertical: 'top',
    ...TYPOGRAPHY.body,
  },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  errorText: {
    ...TYPOGRAPHY.caption,
    marginBottom: SPACING.xs,
  },
  saveBtn: {
    minHeight: 54,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: SPACING.sm,
  },
  saveBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
});
