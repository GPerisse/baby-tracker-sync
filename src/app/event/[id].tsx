import { formatDateInput } from '@/features/time/timezone';
import { DateInput } from '@/ui/components/DateInput';
import { DetailHeader } from '@/ui/components/DetailHeader';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import {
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
import type { CaregiverRow, ChildRow, VolumeUnit } from '@/db/types';
import { getChildById, listCaregivers } from '@/features/children/childrenService';
import { ConflictError, ValidationError } from '@/features/common/errors';
import { getEventById, type HydratedEvent } from '@/features/history/historyService';
import {
  computeNursingDurations,
  deleteEvent,
  updateEvent,
} from '@/features/logging/loggingService';
import { getLocalTimeParts, resolveEditedTime } from '@/features/time/timezone';
import { buildBottleQuickAmounts, parseLocaleNumber } from '@/features/units/volume';
import { ptBR } from '@/i18n/ptBR';
import { confirmDialog } from '@/platform/dialogs';
import { getActivityTitle } from '@/ui/components/eventFormatting';
import { UnitAmountInput } from '@/ui/components/UnitAmountInput';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export default function EditEventScreen() {
  const { db, writeQueue } = useDatabase();
  const { theme } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; returnDate?: string }>();

  const [item, setItem] = useState<HydratedEvent | null>(null);
  const [child, setChild] = useState<ChildRow | null>(null);
  const [caregivers, setCaregivers] = useState<CaregiverRow[]>([]);

  const [dateStr, setDateStr] = useState('');
  const [startTimeStr, setStartTimeStr] = useState('');
  const [endDateStr, setEndDateStr] = useState('');
  const [endTimeStr, setEndTimeStr] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [unit, setUnit] = useState<VolumeUnit>('ml');
  const [diaperType, setDiaperType] = useState<'wet' | 'dirty' | 'both'>('wet');
  const [leftMinsStr, setLeftMinsStr] = useState('0');
  const [rightMinsStr, setRightMinsStr] = useState('0');
  const [lastSide, setLastSide] = useState<'left' | 'right'>('right');
  const [caregiverId, setCaregiverId] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [movedNotice, setMovedNotice] = useState<string | null>(null);

  const amountRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const endTimeRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!params.id) return;
      const loaded = await getEventById(db, params.id);
      if (!loaded || !active) return;
      const c = await getChildById(db, loaded.event.child_id);
      const cgs = await listCaregivers(db);
      if (!c || !active) return;

      setItem(loaded);
      setChild(c);
      setCaregivers(cgs);
      setCaregiverId(loaded.event.caregiver_id);
      setNote(loaded.event.note ?? '');

      const startParts = getLocalTimeParts(loaded.event.start_at, c.reporting_timezone);
      setDateStr(startParts.dateKey);
      setStartTimeStr(startParts.hhmm);

      if (loaded.event.end_at) {
        const endParts = getLocalTimeParts(loaded.event.end_at, c.reporting_timezone);
        setEndDateStr(endParts.dateKey);
        setEndTimeStr(endParts.hhmm);
      } else {
        setEndDateStr(startParts.dateKey);
      }

      if (loaded.volume) {
        setAmountStr(String(loaded.volume.entered_amount).replace('.', ','));
        setUnit(loaded.volume.entered_unit);
      }

      if (loaded.diaper) {
        if (loaded.diaper.is_wet === 1 && loaded.diaper.is_dirty === 1) {
          setDiaperType('both');
        } else if (loaded.diaper.is_wet === 1) {
          setDiaperType('wet');
        } else {
          setDiaperType('dirty');
        }
      }

      if (loaded.event.activity_code === 'nursing') {
        const dur = computeNursingDurations(
          loaded.segments,
          loaded.event.end_at ?? new Date().toISOString(),
        );
        setLeftMinsStr(String(Math.round(dur.leftMs / 60_000)));
        setRightMinsStr(String(Math.round(dur.rightMs / 60_000)));
        setLastSide(dur.lastSide ?? 'right');
      }
    })();
    return () => {
      active = false;
    };
  }, [db, params.id]);

  if (!item || !child) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} />
    );
  }

  const ev = item.event;

  const handleSave = async () => {
    if (saving) return;
    setErrorMsg(null);
    setAmountError(null);
    setSaving(true);

    try {
      const startAt = resolveEditedTime(ev.start_at, dateStr, startTimeStr, child.reporting_timezone);
      let endAt: string | null = ev.end_at;
      if (ev.activity_code === 'sleep' && ev.end_at) {
        endAt = resolveEditedTime(ev.end_at, endDateStr || dateStr, endTimeStr, child.reporting_timezone);
      }

      let volumePatch: { amount: number; unit: VolumeUnit } | undefined;
      if (ev.activity_code === 'bottle' || ev.activity_code === 'pumping') {
        const parsed = parseLocaleNumber(amountStr);
        if (parsed === null || parsed <= 0) {
          setAmountError(ptBR.errors.amountRequired);
          amountRef.current?.focus();
          setSaving(false);
          return;
        }
        volumePatch = { amount: parsed, unit };
      }

      const leftSeg = { side: 'left' as const, minutes: parseLocaleNumber(leftMinsStr) ?? 0 };
      const rightSeg = { side: 'right' as const, minutes: parseLocaleNumber(rightMinsStr) ?? 0 };
      const original = computeNursingDurations(item.segments, ev.end_at ?? ev.start_at);
      const nursingChanged =
        leftSeg.minutes !== Math.round(original.leftMs / 60_000) ||
        rightSeg.minutes !== Math.round(original.rightMs / 60_000) ||
        lastSide !== original.lastSide;
      const nursingSegmentsPatch =
        ev.activity_code === 'nursing' && ev.status === 'completed' && nursingChanged
          ? lastSide === 'left'
            ? [rightSeg, leftSeg]
            : [leftSeg, rightSeg]
          : undefined;

      await updateEvent(db, writeQueue, {
        childId: child.id,
        eventId: ev.id,
        expectedRevision: ev.revision,
        patch: {
          startAt,
          endAt,
          caregiverId,
          note,
          volume: volumePatch,
          diaperType: ev.activity_code === 'diaper' ? diaperType : undefined,
          nursingSegments: nursingSegmentsPatch,
        },
      });

      if (params.returnDate && dateStr !== params.returnDate) {
        setMovedNotice(dateStr);
      } else {
        router.back();
      }
    } catch (err) {
      if (err instanceof ValidationError) {
        if (err.field === 'amount') {
          setAmountError(err.message);
          amountRef.current?.focus();
        } else {
          setErrorMsg(err.message);
          if (err.code === 'END_BEFORE_START') {
            endTimeRef.current?.focus();
          }
        }
      } else if (err instanceof ConflictError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(ptBR.errors.saveFailed);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    const confirmed = await confirmDialog({
      title: 'Excluir registro?',
      message: `Excluir o registro de ${getActivityTitle(ev.activity_code).toLowerCase()} de ${child.display_name}?`,
      confirmText: 'Excluir',
      cancelText: 'Cancelar',
      destructive: true,
    });
    if (!confirmed) return;
    await deleteEvent(db, writeQueue, {
      childId: child.id,
      eventId: ev.id,
    });
    router.back();
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <DetailHeader title={`Editar ${getActivityTitle(ev.activity_code).toLowerCase()} · ${child.display_name}`} onBack={() => router.back()} />

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {movedNotice ? (
            <View style={[styles.movedBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.primary }]}>
              <Text style={[styles.movedText, { color: theme.text }]}>
                Registro movido para {formatDateInput(movedNotice)}.
              </Text>
              <View style={styles.movedActions}>
                <Pressable
                  onPress={() => router.replace(`/timeline?date=${encodeURIComponent(movedNotice)}`)}
                  accessibilityRole="button"
                  style={[styles.movedBtn, { backgroundColor: theme.primary }]}
                >
                  <Text style={[styles.movedBtnText, { color: theme.primaryText }]}>
                    Ver registro
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => router.back()}
                  accessibilityRole="button"
                  style={styles.movedBackBtn}
                >
                  <Text style={[styles.movedBackText, { color: theme.text }]}>
                    Voltar para {formatDateInput(params.returnDate ?? '')}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <View style={styles.dateTimeRow}>
            <View style={styles.dateCol}>
              <Text style={[styles.caption, { color: theme.textMuted }]}>Data (DD/MM/AAAA)</Text>
              <DateInput
                value={dateStr}
                onChangeText={setDateStr}
                style={[
                  styles.input,
                  { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                ]}
              />
            </View>
            <View style={styles.timeCol}>
              <Text style={[styles.caption, { color: theme.textMuted }]}>Início (HH:MM)</Text>
              <TextInput
                value={startTimeStr}
                onChangeText={setStartTimeStr}
                style={[
                  styles.input,
                  { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                ]}
              />
            </View>
          </View>

          {ev.activity_code === 'sleep' && ev.status === 'completed' ? (
            <View style={styles.dateTimeRow}>
              <View style={styles.dateCol}>
                <Text style={[styles.caption, { color: theme.textMuted }]}>Data de término (DD/MM/AAAA)</Text>
                <DateInput
                  value={endDateStr}
                  onChangeText={setEndDateStr}
                  style={[
                    styles.input,
                    { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                  ]}
                />
              </View>
              <View style={styles.timeCol}>
                <Text style={[styles.caption, { color: theme.textMuted }]}>Término (HH:MM)</Text>
                <TextInput
                  ref={endTimeRef}
                  value={endTimeStr}
                  onChangeText={setEndTimeStr}
                  style={[
                    styles.input,
                    { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
                  ]}
                />
              </View>
            </View>
          ) : null}

          {ev.activity_code === 'bottle' || ev.activity_code === 'pumping' ? (
            <UnitAmountInput
              ref={amountRef}
              label="Volume"
              value={amountStr}
              onChangeText={(t) => {
                setAmountStr(t);
                setAmountError(null);
              }}
              unit={unit}
              onChangeUnit={setUnit}
              quickAmounts={ev.activity_code === 'bottle' ? buildBottleQuickAmounts(unit) : undefined}
              error={amountError}
            />
          ) : null}

          {ev.activity_code === 'diaper' ? (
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

          {ev.activity_code === 'nursing' && ev.status === 'completed' ? (
            <View style={styles.section}>
              <View style={styles.dateTimeRow}>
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
              <Text style={[styles.label, { color: theme.text }]}>Último lado da mamada</Text>
              <View style={styles.row}>
                {(['left', 'right'] as const).map((side) => {
                  const selected = lastSide === side;
                  return (
                    <Pressable
                      key={side}
                      onPress={() => setLastSide(side)}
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
            </View>
          ) : null}

          {caregivers.length > 0 ? (
            <View style={styles.section}>
              <Text style={[styles.label, { color: theme.text }]}>Cuidador</Text>
              <View style={styles.caregiverRow}>
                <Pressable
                  onPress={() => setCaregiverId(null)}
                  accessibilityRole="button"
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
            <Text style={[styles.label, { color: theme.text }]}>Anotação</Text>
            <TextInput
              value={note}
              onChangeText={setNote}
              multiline
              numberOfLines={3}
              placeholder="Anotação opcional"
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
            style={[
              styles.saveBtn,
              { backgroundColor: theme.primary, opacity: saving ? 0.6 : 1 },
            ]}
          >
            <Text style={[styles.saveBtnText, { color: theme.primaryText }]}>
              {saving ? 'Salvando…' : ptBR.actions.save}
            </Text>
          </Pressable>

          {/* Delete kept separate from Save per DESIGN.md */}
          <View style={styles.deleteSeparator}>
            <Pressable
              onPress={() => {
                void handleDelete();
              }}
              accessibilityRole="button"
              style={[
                styles.deleteBtn,
                { backgroundColor: theme.dangerBg, borderColor: theme.danger },
              ]}
            >
              <Ionicons name="trash-outline" size={18} color={theme.danger} />
              <Text style={[styles.deleteText, { color: theme.danger }]}>
                {ptBR.actions.delete} registro
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  content: { padding: SPACING.md, paddingBottom: SPACING.xl, width: '100%', maxWidth: 680, alignSelf: 'center' },
  movedBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  movedText: { ...TYPOGRAPHY.bodyMedium, marginBottom: SPACING.sm },
  movedActions: { flexDirection: 'row', gap: SPACING.sm, alignItems: 'center' },
  movedBtn: {
    minHeight: 48,
    paddingHorizontal: SPACING.md,
    borderRadius: 10,
    justifyContent: 'center',
  },
  movedBtnText: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.bold },
  movedBackBtn: { minHeight: 48, justifyContent: 'center', paddingHorizontal: SPACING.sm },
  movedBackText: { ...TYPOGRAPHY.caption },
  dateTimeRow: { flexDirection: 'row', gap: SPACING.sm, marginBottom: SPACING.md },
  dateCol: { flex: 1.3 },
  timeCol: { flex: 1 },
  section: { marginBottom: SPACING.md },
  label: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold, marginBottom: 6 },
  caption: { ...TYPOGRAPHY.caption, marginBottom: 4 },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
    fontVariant: ['tabular-nums'],
  },
  row: { flexDirection: 'row', gap: SPACING.sm },
  choiceBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  choiceBtnText: { ...TYPOGRAPHY.bodyMedium },
  caregiverRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  caregiverChip: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  caregiverText: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.bold },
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
  errorText: { ...TYPOGRAPHY.caption },
  saveBtn: {
    minHeight: 54,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  saveBtnText: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold },
  deleteSeparator: {
    marginTop: SPACING.xl,
    paddingTop: SPACING.md,
  },
  deleteBtn: {
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  deleteText: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold },
});
