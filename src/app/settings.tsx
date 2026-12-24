import { DateInput } from '@/ui/components/DateInput';
import { DetailHeader } from '@/ui/components/DetailHeader';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import { LATEST_SCHEMA_VERSION } from '@/db/migrations';
import type { ActivityCode, CaregiverRow, ChildRow, ThemeMode, VolumeUnit } from '@/db/types';
import { useAuth } from '@/features/auth/AuthContext';
import {
  createCaregiver,
  createChild,
  deleteCaregiver,
  getChildShortcuts,
  getHouseholdSettings,
  getSelectedChild,
  listCaregivers,
  listChildren,
  setHouseholdSetting,
  setSelectedChild,
  updateChild,
  updateChildShortcuts,
  type ChildShortcutPreference,
} from '@/features/children/childrenService';
import { ValidationError } from '@/features/common/errors';
import { getFirstFailedOutbox } from '@/features/sync/outboxRepository';
import { useSync } from '@/features/sync/SyncContext';
import { formatSyncStatusLabel } from '@/features/sync/syncFormatters';
import {
  formatClockTime,
  formatDateInput,
  getDeviceTimeZone,
  getLocalDateKey,
} from '@/features/time/timezone';
import { ptBR } from '@/i18n/ptBR';
import { alertDialog, confirmDialog } from '@/platform/dialogs';
import {
  createReminder,
  deleteReminder,
  getReminderPermissionState,
  listReminders,
  previewReminderNotification,
  reconcileReminders,
  toggleReminderEnabled,
  type PermissionState,
  type ReminderWithChild,
} from '@/platform/remindersService';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export default function SettingsScreen() {
  const { db, writeQueue, dataVersion } = useDatabase();
  const { membership, isOfflineFallback, signOut } = useAuth();
  const sync = useSync();
  const { theme, themeMode, setThemeMode } = useTheme();
  const router = useRouter();

  const [childrenList, setChildrenList] = useState<ChildRow[]>([]);
  const [selectedChild, setSelectedChildState] = useState<ChildRow | null>(null);
  const [caregivers, setCaregivers] = useState<CaregiverRow[]>([]);
  const [activeCaregiverId, setActiveCaregiverId] = useState<string | null>(null);
  const [shortcuts, setShortcuts] = useState<ChildShortcutPreference[]>([]);
  const [reminders, setReminders] = useState<ReminderWithChild[]>([]);
  const [permissionState, setPermissionState] = useState<PermissionState>('undetermined');

  const [newChildName, setNewChildName] = useState('');
  const [editChildName, setEditChildName] = useState('');
  const [editChildBirthDate, setEditChildBirthDate] = useState('');
  const [newCaregiverName, setNewCaregiverName] = useState('');
  const [newReminderTime, setNewReminderTime] = useState('21:00');
  const [newReminderActivity, setNewReminderActivity] = useState<ActivityCode>('bottle');
  const [newReminderGeneric, setNewReminderGeneric] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [failedOutboxError, setFailedOutboxError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [allChildren, sel, cgs, settings, rems, perm, failedOutbox] = await Promise.all([
      listChildren(db),
      getSelectedChild(db),
      listCaregivers(db),
      getHouseholdSettings(db),
      listReminders(db),
      getReminderPermissionState(),
      getFirstFailedOutbox(db),
    ]);
    setChildrenList(allChildren);
    setSelectedChildState(sel);
    setCaregivers(cgs);
    setActiveCaregiverId(settings.active_caregiver_id);
    setReminders(rems);
    setPermissionState(perm);
    setFailedOutboxError(
      failedOutbox
        ? failedOutbox.last_error ??
            'Alguns registros falharam ao sincronizar. Tente novamente em instantes.'
        : null,
    );

    if (sel) {
      setEditChildName(sel.display_name);
      setEditChildBirthDate(sel.birth_date ?? '');
      const sc = await getChildShortcuts(db, sel.id);
      setShortcuts(sc);
    }
  }, [db]);

  useEffect(() => {
    loadAll();
  }, [loadAll, dataVersion]);

  useFocusEffect(
    useCallback(() => {
      loadAll();
    }, [loadAll]),
  );

  useEffect(() => {
    let cancelled = false;
    void getFirstFailedOutbox(db)
      .then((failedOutbox) => {
        if (cancelled) return;
        setFailedOutboxError(
          failedOutbox
            ? failedOutbox.last_error ??
                'Alguns registros falharam ao sincronizar. Tente novamente em instantes.'
            : null,
        );
      })
      .catch((err) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Sync]', 'Falha ao consultar pendências com erro:', err);
        }
        if (!cancelled) {
          setFailedOutboxError(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [db, dataVersion, sync.pendingCount, sync.state]);

  const handleAddChild = async () => {
    if (!newChildName.trim()) return;
    try {
      const created = await createChild(db, writeQueue, {
        displayName: newChildName,
        preferredVolumeUnit: selectedChild?.preferred_volume_unit ?? 'ml',
      });
      await setSelectedChild(db, writeQueue, created.id);
      setNewChildName('');
      setStatusMessage(`Perfil de ${created.display_name} criado`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Não foi possível adicionar a criança.');
    }
  };

  const handleAddCaregiver = async () => {
    if (!newCaregiverName.trim()) return;
    const cg = await createCaregiver(db, writeQueue, newCaregiverName);
    if (!membership) {
      await setHouseholdSetting(db, writeQueue, 'active_caregiver_id', cg.id);
    }
    setNewCaregiverName('');
  };

  const handleConfirmSignOut = async () => {
    const confirmed = await confirmDialog({
      title: 'Sair da conta?',
      message:
        'Os registros salvos neste aparelho serão preservados, mas você precisará entrar novamente para acessar o aplicativo.',
      confirmText: 'Sair da conta',
      cancelText: 'Cancelar',
      destructive: true,
    });
    if (confirmed) {
      await signOut();
    }
  };

  const handleConfirmDeleteCaregiver = async (cg: CaregiverRow) => {
    const confirmed = await confirmDialog({
      title: 'Remover cuidador?',
      message: `Remover ${cg.display_name} da lista de cuidadores da família?`,
      confirmText: 'Remover',
      cancelText: 'Cancelar',
      destructive: true,
    });
    if (confirmed) {
      await deleteCaregiver(db, writeQueue, cg.id);
    }
  };

  const handleToggleShortcutPin = async (code: ActivityCode) => {
    if (!selectedChild) return;
    const next = shortcuts.map((s) =>
      s.activity_code === code
        ? {
            activityCode: s.activity_code,
            isPinned: s.is_pinned !== 1,
            isVisible: s.is_visible === 1,
            sortOrder: s.sort_order,
          }
        : {
            activityCode: s.activity_code,
            isPinned: s.is_pinned === 1,
            isVisible: s.is_visible === 1,
            sortOrder: s.sort_order,
          },
    );
    await updateChildShortcuts(db, writeQueue, selectedChild.id, next);
  };

  const handleMoveShortcut = async (index: number, delta: -1 | 1) => {
    if (!selectedChild) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= shortcuts.length) return;
    const copy = [...shortcuts];
    const [item] = copy.splice(index, 1);
    copy.splice(targetIdx, 0, item);
    await updateChildShortcuts(
      db,
      writeQueue,
      selectedChild.id,
      copy.map((s, idx) => ({
        activityCode: s.activity_code,
        isPinned: s.is_pinned === 1,
        isVisible: s.is_visible === 1,
        sortOrder: idx + 1,
      })),
    );
  };

  const handleUnitChange = async (unit: VolumeUnit) => {
    if (!selectedChild) return;
    await updateChild(db, writeQueue, selectedChild.id, { preferredVolumeUnit: unit });
    await setHouseholdSetting(db, writeQueue, 'default_volume_unit', unit);
  };

  const handleAddReminder = async () => {
    if (!selectedChild) return;
    try {
      const res = await createReminder(db, writeQueue, {
        childId: selectedChild.id,
        activityCode: newReminderActivity,
        localTime: newReminderTime,
        recurrence: 'daily',
        useGenericMessage: newReminderGeneric,
      });
      if (!res.permissionGranted) {
        setStatusMessage(
          'Lembrete salvo. Para receber notificações, ative a permissão nas configurações do Android e toque em Tentar novamente.',
        );
      } else {
        setStatusMessage(`Lembrete diário agendado para ${res.reminder.local_time}`);
      }
      await loadAll();
    } catch (err) {
      if (err instanceof ValidationError) {
        setStatusMessage(err.message);
      } else {
        setStatusMessage('Não foi possível criar o lembrete.');
      }
    }
  };

  const appVersion = Constants.expoConfig?.version ?? '1.0.0';
  const androidVersionCode = Constants.expoConfig?.android?.versionCode ?? 1;
  const activeTimeZone = selectedChild?.reporting_timezone ?? getDeviceTimeZone();
  const formattedSyncStatus = formatSyncStatusLabel({
    state: sync.state,
    pendingCount: sync.pendingCount,
    openConflictCount: sync.openConflictCount,
    lastSyncAt: sync.lastSyncAt,
    timeZone: activeTimeZone,
  });
  const lastSyncDisplay = sync.lastSyncAt
    ? `${formatDateInput(getLocalDateKey(sync.lastSyncAt, activeTimeZone))} às ${formatClockTime(sync.lastSyncAt, activeTimeZone)}`
    : 'Ainda não sincronizado';
  const syncErrorMessage =
    sync.lastError ?? (sync.pendingCount > 0 ? failedOutboxError : null);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <DetailHeader title="Configurações" onBack={() => router.back()} />

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {statusMessage ? (
          <View style={[styles.statusBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.border }]}>
            <Text style={[styles.statusText, { color: theme.text }]}>{statusMessage}</Text>
          </View>
        ) : null}

        {membership ? (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.cardTitle, { color: theme.text }]}>Conta e família</Text>
            <Text style={[styles.accountFamilyName, { color: theme.text }]}>
              {membership.householdName}
            </Text>
            <Text style={[styles.cardSub, { color: theme.textMuted }]}>
              {membership.email ?? 'E-mail não informado'}
            </Text>
            <View
              style={[
                styles.caregiverTag,
                { backgroundColor: theme.peachBg, borderColor: theme.peach },
              ]}
            >
              <Ionicons name="person-circle-outline" size={18} color={theme.peach} />
              <Text style={[styles.caregiverTagText, { color: theme.text }]}>
                Registrando como: {membership.caregiverName}
              </Text>
            </View>
            {isOfflineFallback ? (
              <Text style={[styles.offlineNote, { color: theme.textMuted }]}>
                Modo offline: usando vínculo salvo neste aparelho.
              </Text>
            ) : null}

            <View
              style={[
                styles.syncSummaryBox,
                { backgroundColor: theme.background, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.syncSummaryLine, { color: theme.text }]}>
                Status: {formattedSyncStatus.text}
              </Text>
              {syncErrorMessage ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.syncSummaryError, { color: theme.danger }]}
                >
                  {syncErrorMessage}
                </Text>
              ) : null}
              <Text style={[styles.syncSummaryMeta, { color: theme.textMuted }]}>
                Última sincronização: {lastSyncDisplay}
              </Text>
              <Text style={[styles.syncSummaryMeta, { color: theme.textMuted }]}>
                Pendências locais: {sync.pendingCount}
              </Text>
            </View>

            <Pressable
              onPress={() => {
                void sync.syncNow();
              }}
              disabled={sync.state === 'syncing'}
              accessibilityRole="button"
              accessibilityState={{ disabled: sync.state === 'syncing' }}
              style={[
                styles.syncActionBtn,
                {
                  backgroundColor: theme.background,
                  borderColor: theme.primary,
                  opacity: sync.state === 'syncing' ? 0.6 : 1,
                },
              ]}
            >
              <Ionicons name="sync-outline" size={18} color={theme.primary} />
              <Text style={[styles.syncActionText, { color: theme.primary }]}>
                {sync.state === 'syncing' ? 'Sincronizando…' : 'Sincronizar agora'}
              </Text>
            </Pressable>

            {sync.openConflictCount > 0 ? (
              <Pressable
                onPress={() => router.push('/conflicts')}
                accessibilityRole="button"
                style={[
                  styles.conflictActionBtn,
                  { backgroundColor: theme.dangerBg, borderColor: theme.danger },
                ]}
              >
                <Ionicons name="alert-circle-outline" size={18} color={theme.danger} />
                <Text style={[styles.signOutText, { color: theme.danger }]}>
                  Resolver conflitos ({sync.openConflictCount})
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                void handleConfirmSignOut();
              }}
              accessibilityRole="button"
              style={[
                styles.signOutBtn,
                { backgroundColor: theme.dangerBg, borderColor: theme.danger },
              ]}
            >
              <Ionicons name="log-out-outline" size={18} color={theme.danger} />
              <Text style={[styles.signOutText, { color: theme.danger }]}>Sair da conta</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Aparência</Text>
          <View style={styles.chipRow}>
            {(['system', 'day', 'night'] as ThemeMode[]).map((m) => {
              const selected = themeMode === m;
              return (
                <Pressable
                  key={m}
                  onPress={() => setThemeMode(m)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: selected ? theme.primary : theme.background,
                      borderColor: selected ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <Text style={[styles.chipText, { color: selected ? theme.primaryText : theme.text }]}>
                    {m === 'system' ? 'Sistema' : m === 'day' ? 'Dia' : 'Noite'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {selectedChild ? (
            <>
              <Text style={[styles.cardTitle, { color: theme.text, marginTop: SPACING.md }]}>
                Unidade de volume de {selectedChild.display_name}
              </Text>
              <View style={styles.chipRow}>
                {(['ml', 'fl_oz'] as VolumeUnit[]).map((u) => {
                  const selected = selectedChild.preferred_volume_unit === u;
                  return (
                    <Pressable
                      key={u}
                      onPress={() => handleUnitChange(u)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: selected ? theme.primary : theme.background,
                          borderColor: selected ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: selected ? theme.primaryText : theme.text },
                        ]}
                      >
                        {u === 'ml' ? 'mL' : 'fl oz'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
        </View>

        {/* Children */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Crianças</Text>
          {childrenList.map((c) => {
            const isSel = c.id === selectedChild?.id;
            return (
              <Pressable
                key={c.id}
                onPress={() => setSelectedChild(db, writeQueue, c.id)}
                accessibilityRole="button"
                style={[
                  styles.listRow,
                  { borderColor: isSel ? theme.primary : theme.border },
                ]}
              >
                <Text style={[styles.listRowText, { color: theme.text }]}>
                  {c.display_name} ({c.preferred_volume_unit === 'ml' ? 'mL' : 'fl oz'})
                </Text>
                {isSel ? <Ionicons name="checkmark-circle" size={20} color={theme.primary} /> : null}
              </Pressable>
            );
          })}
          <View style={styles.inlineAdd}>
            <TextInput
              value={newChildName}
              onChangeText={setNewChildName}
              placeholder="Nome da criança"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.input,
                { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
              ]}
            />
            <Pressable
              onPress={handleAddChild}
              accessibilityRole="button"
              style={[styles.addSmallBtn, { backgroundColor: theme.primary }]}
            >
              <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>Adicionar</Text>
            </Pressable>
          </View>

          {selectedChild ? (
            <View style={{ marginTop: SPACING.md, gap: SPACING.sm }}>
              <Text style={[styles.cardSub, { color: theme.textMuted, marginBottom: 0 }]}>
                Editar {selectedChild.display_name}
              </Text>
              <TextInput
                value={editChildName}
                onChangeText={setEditChildName}
                placeholder="Nome"
                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
                ]}
              />
              <DateInput
                value={editChildBirthDate}
                onChangeText={setEditChildBirthDate}
                placeholder="Data de nascimento (DD/MM/AAAA, opcional)"
                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
                ]}
              />
              <Pressable
                onPress={async () => {
                  try {
                    const updated = await updateChild(db, writeQueue, selectedChild.id, {
                      displayName: editChildName,
                      birthDate: editChildBirthDate.trim() || null,
                    });
                    setStatusMessage(`Perfil de ${updated.display_name} atualizado`);
                  } catch (err) {
                    setStatusMessage(
                      err instanceof Error ? err.message : 'Não foi possível atualizar o perfil.',
                    );
                  }
                }}
                accessibilityRole="button"
                style={[styles.previewBtn, { borderColor: theme.primary, marginTop: 0, marginBottom: 0 }]}
              >
                <Text style={[styles.previewText, { color: theme.primary }]}>
                  Salvar perfil
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {/* Caregivers */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Cuidador atual</Text>
          <View style={styles.chipRow}>
            <Pressable
              onPress={() => setHouseholdSetting(db, writeQueue, 'active_caregiver_id', '')}
              accessibilityRole="button"
              style={[
                styles.chip,
                {
                  backgroundColor: !activeCaregiverId ? theme.primary : theme.background,
                  borderColor: !activeCaregiverId ? theme.primary : theme.border,
                },
              ]}
            >
              <Text style={[styles.chipText, { color: !activeCaregiverId ? theme.primaryText : theme.text }]}>
                Nenhum
              </Text>
            </Pressable>
            {caregivers.map((cg) => {
              const selected = activeCaregiverId === cg.id;
              const isLinkedSelf = membership?.caregiverId === cg.id;
              return (
                <View key={cg.id} style={styles.caregiverChipWrap}>
                  <Pressable
                    onPress={() => setHouseholdSetting(db, writeQueue, 'active_caregiver_id', cg.id)}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.primary
                          : isLinkedSelf
                            ? theme.peachBg
                            : theme.background,
                        borderColor: selected
                          ? theme.primary
                          : isLinkedSelf
                            ? theme.peach
                            : theme.border,
                      },
                    ]}
                  >
                    <Text style={[styles.chipText, { color: selected ? theme.primaryText : theme.text }]}>
                      {isLinkedSelf ? `${cg.display_name} (você)` : cg.display_name}
                    </Text>
                  </Pressable>
                  {!isLinkedSelf ? (
                    <Pressable
                      onPress={() => {
                        void handleConfirmDeleteCaregiver(cg);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Remover ${cg.display_name} da lista de cuidadores`}
                      style={styles.iconBtn}
                    >
                      <Ionicons name="close-circle-outline" size={18} color={theme.danger} />
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
          <View style={[styles.inlineAdd, { marginTop: SPACING.sm }]}>
            <TextInput
              value={newCaregiverName}
              onChangeText={setNewCaregiverName}
              placeholder="Nome do cuidador (ex.: Vovó)"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.input,
                { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
              ]}
            />
            <Pressable
              onPress={handleAddCaregiver}
              accessibilityRole="button"
              style={[styles.addSmallBtn, { backgroundColor: theme.primary }]}
            >
              <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>Adicionar</Text>
            </Pressable>
          </View>
        </View>

        {/* Today Shortcuts */}
        {selectedChild ? (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.cardTitle, { color: theme.text }]}>
              Atalhos de hoje ({selectedChild.display_name})
            </Text>
            {shortcuts.map((sc, idx) => (
              <View key={sc.activity_code} style={[styles.shortcutRow, { borderColor: theme.border }]}>
                <Text style={[styles.listRowText, { color: theme.text }]}>
                  {ptBR.activities[sc.activity_code]}
                </Text>
                <View style={styles.shortcutControls}>
                  <Pressable
                    onPress={() => handleMoveShortcut(idx, -1)}
                    accessibilityRole="button"
                    accessibilityLabel={`Mover ${ptBR.activities[sc.activity_code].toLowerCase()} para cima`}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="arrow-up" size={18} color={theme.text} />
                  </Pressable>
                  <Pressable
                    onPress={() => handleMoveShortcut(idx, 1)}
                    accessibilityRole="button"
                    accessibilityLabel={`Mover ${ptBR.activities[sc.activity_code].toLowerCase()} para baixo`}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="arrow-down" size={18} color={theme.text} />
                  </Pressable>
                  <Switch
                    value={sc.is_pinned === 1}
                    onValueChange={() => handleToggleShortcutPin(sc.activity_code)}
                    accessibilityLabel={`Fixar ${ptBR.activities[sc.activity_code].toLowerCase()} na aba Hoje`}
                  />
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {/* Reminders */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Lembretes</Text>
          {Platform.OS === 'web' ? (
            <Text style={[styles.cardSub, { color: theme.textMuted, marginBottom: 0 }]}>
              Notificações locais ficam disponíveis no aplicativo instalado no Android.
            </Text>
          ) : (
            <>
          {permissionState === 'denied' ? (
            <View style={[styles.permBanner, { backgroundColor: theme.dangerBg, borderColor: theme.danger }]}>
              <Text style={[styles.permText, { color: theme.danger }]}>
                Os registros continuam disponíveis offline. Para receber lembretes, ative as notificações nas configurações do Android e toque em Tentar novamente.
              </Text>
              <Pressable
                onPress={async () => {
                  const res = await reconcileReminders(db, writeQueue);
                  setPermissionState(res.permissionGranted ? 'granted' : 'denied');
                }}
                accessibilityRole="button"
                style={styles.retryBtn}
              >
                <Text style={[styles.retryText, { color: theme.danger }]}>Tentar novamente</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.chipRow}>
            {(['bottle', 'nursing', 'diaper', 'pumping'] as ActivityCode[]).map((code) => {
              const selected = newReminderActivity === code;
              return (
                <Pressable
                  key={code}
                  onPress={() => setNewReminderActivity(code)}
                  accessibilityRole="button"
                  style={[
                    styles.chip,
                    {
                      backgroundColor: selected ? theme.primary : theme.background,
                      borderColor: selected ? theme.primary : theme.border,
                    },
                  ]}
                >
                  <Text style={[styles.chipText, { color: selected ? theme.primaryText : theme.text }]}>
                    {ptBR.activities[code]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={[styles.inlineAdd, { marginTop: SPACING.sm }]}>
            <TextInput
              value={newReminderTime}
              onChangeText={setNewReminderTime}
              placeholder="HH:MM (ex.: 21:00)"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.input,
                { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
              ]}
            />
            <Pressable
              onPress={handleAddReminder}
              accessibilityRole="button"
              style={[styles.addSmallBtn, { backgroundColor: theme.primary }]}
            >
              <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>Adicionar</Text>
            </Pressable>
          </View>

          <View style={styles.switchRow}>
            <Text style={[styles.switchLabel, { color: theme.text }]}>
              Mensagem discreta na tela de bloqueio
            </Text>
            <Switch value={newReminderGeneric} onValueChange={setNewReminderGeneric} />
          </View>

          {selectedChild ? (
            <Pressable
              onPress={async () => {
                const ok = await previewReminderNotification({
                  childName: selectedChild.display_name,
                  useGenericMessage: newReminderGeneric,
                });
                if (!ok) {
                  void alertDialog('Notificações desativadas', 'Ative as notificações para ver a prévia.');
                }
              }}
              accessibilityRole="button"
              style={[styles.previewBtn, { borderColor: theme.border }]}
            >
              <Text style={[styles.previewText, { color: theme.primary }]}>Testar lembrete</Text>
            </Pressable>
          ) : null}

          {reminders.map((rem) => (
            <View key={rem.id} style={[styles.shortcutRow, { borderColor: theme.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.listRowText, { color: theme.text }]}>
                  {rem.local_time} · {rem.child_name} ({ptBR.activities[rem.activity_code]})
                </Text>
                <Text style={[styles.cardSub, { color: theme.textMuted }]}>
                  {rem.use_generic_message === 1 ? 'Mensagem discreta' : 'Mensagem detalhada'}
                </Text>
              </View>
              <Switch
                value={rem.enabled === 1}
                onValueChange={(val) => {
                  void toggleReminderEnabled(db, writeQueue, rem.id, val);
                }}
              />
              <Pressable
                onPress={() => deleteReminder(db, writeQueue, rem.id)}
                accessibilityRole="button"
                accessibilityLabel="Excluir lembrete"
                style={styles.iconBtn}
              >
                <Ionicons name="trash-outline" size={18} color={theme.danger} />
              </Pressable>
            </View>
          ))}
            </>
          )}
        </View>

        {/* Data & Backup */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Backup e exportação</Text>
          <Text style={[styles.cardSub, { color: theme.textMuted }]}>
            Compartilhe as atividades de uma criança ou salve uma cópia criptografada dos dados da família.
          </Text>
          <Pressable
            onPress={() => router.push('/backup')}
            accessibilityRole="button"
            style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
          >
            <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
              Abrir backup e exportação
            </Text>
          </Pressable>
        </View>

        {/* Appearance & Units */}
        <Text style={[styles.buildFooter, { color: theme.textMuted }]}>
          Baby Tracker v{appVersion} · Compilação {androidVersionCode} · Banco de dados v{LATEST_SCHEMA_VERSION}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: SPACING.md, paddingBottom: SPACING.xl, width: '100%', maxWidth: 680, alignSelf: 'center' },
  statusBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  statusText: { ...TYPOGRAPHY.caption },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  cardTitle: { ...TYPOGRAPHY.subheading, marginBottom: SPACING.xs },
  cardSub: { ...TYPOGRAPHY.caption, marginBottom: SPACING.sm },
  accountFamilyName: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  caregiverTag: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  caregiverTagText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  offlineNote: {
    ...TYPOGRAPHY.caption,
    marginTop: SPACING.xs,
  },
  syncSummaryBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.sm,
    marginTop: SPACING.md,
    gap: 2,
  },
  syncSummaryLine: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  syncSummaryError: {
    ...TYPOGRAPHY.caption,
    marginTop: 2,
  },
  syncSummaryMeta: {
    ...TYPOGRAPHY.caption,
  },
  syncActionBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.sm,
  },
  syncActionText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  conflictActionBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.sm,
  },
  signOutBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.md,
  },
  signOutText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  primaryBtnText: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  chip: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  chipText: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.bold },
  caregiverChipWrap: { flexDirection: 'row', alignItems: 'center' },
  listRow: {
    minHeight: 48,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
  },
  listRowText: { ...TYPOGRAPHY.bodyMedium },
  inlineAdd: { flexDirection: 'row', gap: SPACING.sm, alignItems: 'center' },
  input: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
  },
  addSmallBtn: {
    minHeight: 48,
    minWidth: 72,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  shortcutRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
  },
  shortcutControls: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  iconBtn: { minHeight: 48, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  permBanner: {
    borderRadius: 10,
    borderWidth: 1,
    padding: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  permText: { ...TYPOGRAPHY.caption },
  retryBtn: { minHeight: 40, justifyContent: 'center' },
  retryText: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.bold },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: SPACING.sm,
  },
  switchLabel: { ...TYPOGRAPHY.caption, flex: 1 },
  previewBtn: {
    minHeight: 48,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  previewText: { ...TYPOGRAPHY.caption, fontFamily: FONT_FAMILY.bold },
  buildFooter: {
    ...TYPOGRAPHY.caption,
    textAlign: 'center',
    marginTop: SPACING.sm,
  },
});
