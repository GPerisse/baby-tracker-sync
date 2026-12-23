import { APP_LOCALE } from '@/i18n';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import type { ActivityCode, ChildRow, NursingSide } from '@/db/types';
import {
  getHouseholdSettings,
  listChildren,
  setHouseholdSetting,
  setSelectedChild,
} from '@/features/children/childrenService';
import { getTodaySnapshot, type TodaySnapshot } from '@/features/history/historyService';
import {
  deleteEvent,
  logDiaper,
  startNursing,
  startSleep,
  stopNursing,
  stopSleep,
  switchNursingSide,
} from '@/features/logging/loggingService';
import { formatRelativeTime } from '@/features/time/timezone';
import { useSync } from '@/features/sync/SyncContext';
import { ptBR } from '@/i18n/ptBR';
import { ActiveNursingCard, SleepStatusCard } from '@/ui/components/ActiveTimerCard';
import { ChildSelectorModal } from '@/ui/components/ChildSelectorModal';
import { EventRow } from '@/ui/components/EventRow';
import {
  formatLastDiaperSummary,
  formatLastFeedSummary,
} from '@/ui/components/eventFormatting';
import { LastActivityRow } from '@/ui/components/LastActivityRow';
import { QuickActionTile } from '@/ui/components/QuickActionTile';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { SyncStatusBar } from '@/ui/components/SyncStatusBar';
import { UndoBanner } from '@/ui/components/UndoBanner';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export default function TodayScreen() {
  const { db, writeQueue, dataVersion } = useDatabase();
  const sync = useSync();
  const { theme } = useTheme();
  const router = useRouter();

  const [nowIso, setNowIso] = useState(() => new Date().toISOString());
  const [childrenList, setChildrenList] = useState<ChildRow[]>([]);
  const [snapshot, setSnapshot] = useState<TodaySnapshot | null>(null);
  const [activeCaregiverId, setActiveCaregiverId] = useState<string | null>(null);
  const [shortcutsPromptDismissed, setShortcutsPromptDismissed] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(0);

  const [childModalOpen, setChildModalOpen] = useState(false);
  const [diaperSheetOpen, setDiaperSheetOpen] = useState(false);
  const [nurseSheetOpen, setNurseSheetOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [undoInfo, setUndoInfo] = useState<{
    childId: string;
    eventId: string;
    message: string;
  } | null>(null);

  // Recalculate elapsed timer every second and immediately upon returning from background.
  useEffect(() => {
    const interval = setInterval(() => {
      setNowIso(new Date().toISOString());
    }, 1000);

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setNowIso(new Date().toISOString());
      }
    });

    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, []);

  const loadSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    const reqId = ++loadSeqRef.current;
    try {
      const allChildren = await listChildren(db);
      if (reqId !== loadSeqRef.current) return;
      setChildrenList(allChildren);
      if (allChildren.length === 0) {
        setSnapshot(null);
        setLoaded(true);
        if (sync.initialSyncCompleted) {
          router.replace('/welcome');
        }
        return;
      }

      const settings = await getHouseholdSettings(db);
      if (reqId !== loadSeqRef.current) return;
      setActiveCaregiverId(settings.active_caregiver_id);
      setShortcutsPromptDismissed(settings.shortcuts_prompt_dismissed);

      const targetChildId =
        settings.selected_child_id && allChildren.some((c) => c.id === settings.selected_child_id)
          ? settings.selected_child_id
          : allChildren[0].id;

      const snap = await getTodaySnapshot(db, targetChildId);
      if (reqId !== loadSeqRef.current) return;
      setSnapshot(snap);
      setLoaded(true);
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[Today] Falha ao carregar dados:', err);
      }
    }
  }, [db, router, sync.initialSyncCompleted]);

  useEffect(() => {
    void loadData();
  }, [loadData, dataVersion]);

  useFocusEffect(
    useCallback(() => {
      setNowIso(new Date().toISOString());
      void loadData();
    }, [loadData]),
  );

  if (!loaded || !snapshot) {
    const waitingInitialSync = loaded && childrenList.length === 0 && !sync.initialSyncCompleted;
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
        <View style={styles.loadingWrap}>
          <Text style={[styles.loadingText, { color: theme.textMuted }]}>
            {waitingInitialSync ? 'Sincronizando dados da família…' : 'Carregando…'}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const { child } = snapshot;

  const handleSelectChild = async (childId: string) => {
    setUndoInfo(null);
    await setSelectedChild(db, writeQueue, childId);
  };

  const handleStartSleep = async () => {
    if (busyAction) return;
    setBusyAction(true);
    setErrorBanner(null);
    try {
      await startSleep(db, writeQueue, {
        childId: child.id,
        caregiverId: activeCaregiverId,
      });
      AccessibilityInfo.announceForAccessibility(`Sono de ${child.display_name} iniciado`);
    } catch {
      setErrorBanner(ptBR.errors.saveFailed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleStopSleep = async () => {
    if (busyAction || !snapshot.activeSleep) return;
    setBusyAction(true);
    setErrorBanner(null);
    try {
      await stopSleep(db, writeQueue, {
        childId: child.id,
        eventId: snapshot.activeSleep.event.id,
      });
      AccessibilityInfo.announceForAccessibility(`Sono de ${child.display_name} encerrado`);
    } catch {
      setErrorBanner(ptBR.errors.saveFailed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleStartNursing = async (side: NursingSide) => {
    if (busyAction) return;
    setBusyAction(true);
    setErrorBanner(null);
    setNurseSheetOpen(false);
    try {
      await startNursing(db, writeQueue, {
        childId: child.id,
        side,
        caregiverId: activeCaregiverId,
      });
      AccessibilityInfo.announceForAccessibility(
        `${child.display_name} começou a mamar no lado ${ptBR.sides[side].toLowerCase()}`,
      );
    } catch {
      setErrorBanner(ptBR.errors.saveFailed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSwitchNursingSide = async () => {
    if (busyAction || !snapshot.activeNursing) return;
    const openSeg = snapshot.activeNursing.segments.find((s) => s.end_at === null);
    if (!openSeg) return;
    setBusyAction(true);
    setErrorBanner(null);
    try {
      const nextSide = openSeg.side === 'left' ? 'right' : 'left';
      await switchNursingSide(db, writeQueue, {
        childId: child.id,
        eventId: snapshot.activeNursing.event.id,
        currentSegmentId: openSeg.id,
      });
      AccessibilityInfo.announceForAccessibility(`Lado alterado para ${ptBR.sides[nextSide].toLowerCase()}`);
    } catch {
      setErrorBanner(ptBR.errors.saveFailed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleStopNursing = async () => {
    if (busyAction || !snapshot.activeNursing) return;
    setBusyAction(true);
    setErrorBanner(null);
    try {
      await stopNursing(db, writeQueue, {
        childId: child.id,
        eventId: snapshot.activeNursing.event.id,
      });
      AccessibilityInfo.announceForAccessibility(`Mamada de ${child.display_name} encerrada`);
    } catch {
      setErrorBanner(ptBR.errors.saveFailed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleQuickDiaper = async (type: 'wet' | 'dirty' | 'both') => {
    if (busyAction) return;
    setBusyAction(true);
    setErrorBanner(null);
    setDiaperSheetOpen(false);
    try {
      const created = await logDiaper(db, writeQueue, {
        childId: child.id,
        type,
        caregiverId: activeCaregiverId,
      });
      const label =
        type === 'wet' ? 'Fralda com xixi' : type === 'dirty' ? 'Fralda com cocô' : 'Fralda com xixi e cocô';
      const msg = `${label} registrada`;
      setUndoInfo({ childId: child.id, eventId: created.id, message: msg });
      AccessibilityInfo.announceForAccessibility(`${msg} para ${child.display_name}`);
    } catch {
      setErrorBanner(ptBR.errors.saveFailed);
    } finally {
      setBusyAction(false);
    }
  };

  const handleUndo = async () => {
    if (!undoInfo) return;
    const target = undoInfo;
    setUndoInfo(null);
    await deleteEvent(db, writeQueue, {
      childId: target.childId,
      eventId: target.eventId,
    });
    AccessibilityInfo.announceForAccessibility('Registro desfeito');
  };

  const handleShortcutPress = (code: ActivityCode) => {
    if (code === 'sleep') {
      if (snapshot.activeSleep) {
        handleStopSleep();
      } else {
        handleStartSleep();
      }
      return;
    }
    if (code === 'diaper') {
      setDiaperSheetOpen(true);
      return;
    }
    if (code === 'nursing') {
      if (snapshot.activeNursing) {
        handleSwitchNursingSide();
      } else {
        setNurseSheetOpen(true);
      }
      return;
    }
    router.push(`/log?activity=${code}&childId=${encodeURIComponent(child.id)}`);
  };

  const pinnedShortcuts = snapshot.shortcuts.filter(
    (s) => s.is_visible === 1 && s.is_pinned === 1,
  );

  const lastFeedText = snapshot.lastFeed
    ? formatLastFeedSummary(snapshot.lastFeed, child.reporting_timezone, child.preferred_volume_unit, nowIso)
    : null;
  const lastDiaperText = snapshot.lastDiaper
    ? formatLastDiaperSummary(snapshot.lastDiaper, child.reporting_timezone)
    : null;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        onLayout={({ nativeEvent }) => setViewportHeight(nativeEvent.layout.height)}
      >
        <View style={[styles.overview, { minHeight: viewportHeight }]}>
          <ScreenHeader
            title="Hoje"
            date={new Date(nowIso).toLocaleDateString(APP_LOCALE, { weekday: 'short', month: 'short', day: 'numeric', timeZone: child.reporting_timezone })}
            childName={child.display_name}
            onPressChild={() => setChildModalOpen(true)}
            onPressSettings={() => router.push('/settings')}
          />

          <SyncStatusBar timeZone={child.reporting_timezone} />

          {errorBanner ? (
            <View style={[styles.errorBox, { backgroundColor: theme.dangerBg, borderColor: theme.danger }]}>
              <Text style={[styles.errorText, { color: theme.danger }]}>{errorBanner}</Text>
            </View>
          ) : null}

          {undoInfo && undoInfo.childId === child.id ? (
            <UndoBanner
              message={undoInfo.message}
              onAction={handleUndo}
              onDismiss={() => setUndoInfo(null)}
            />
          ) : null}

          <SleepStatusCard
            childName={child.display_name}
            timeZone={child.reporting_timezone}
            nowIso={nowIso}
            activeSleepStartAt={snapshot.activeSleep?.event.start_at ?? null}
            lastWakeUpAt={snapshot.lastWakeUpAt}
            caregiverName={
              snapshot.activeSleep
                ? snapshot.activeSleep.caregiverName
                : snapshot.lastWakeUpCaregiverName
            }
            busy={busyAction}
            onStartSleep={handleStartSleep}
            onStopSleep={handleStopSleep}
          />

          {snapshot.activeNursing ? (
            <ActiveNursingCard
              childName={child.display_name}
              timeZone={child.reporting_timezone}
              nowIso={nowIso}
              startAt={snapshot.activeNursing.event.start_at}
              segments={snapshot.activeNursing.segments}
              busy={busyAction}
              onSwitchSide={handleSwitchNursingSide}
              onStopNursing={handleStopNursing}
            />
          ) : null}

          <View>
            <View style={styles.sectionHeader}>
              <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.text }]}>Registro rápido</Text>
              <Pressable accessibilityLabel="Ver todas" accessibilityRole="button" onPress={() => router.push(`/log?childId=${encodeURIComponent(child.id)}`)} style={styles.handoffLink}>
                <Text style={[styles.handoffLinkText, { color: theme.primary }]}>Ver todas</Text>
                <Ionicons name="chevron-forward" size={15} color={theme.primary} />
              </Pressable>
            </View>
            <View style={styles.actionsGrid}>
              {pinnedShortcuts.map((shortcut) => {
                const code = shortcut.activity_code;
                const label =
                  code === 'bottle'
                    ? ptBR.actions.logBottle
                    : code === 'nursing'
                      ? snapshot.activeNursing
                        ? 'Trocar de lado'
                        : ptBR.actions.nurse
                      : code === 'diaper'
                        ? ptBR.actions.diaper
                        : code === 'sleep'
                          ? snapshot.activeSleep
                            ? ptBR.actions.stopSleep
                            : ptBR.actions.startSleep
                          : code === 'pumping'
                            ? ptBR.actions.pump
                            : ptBR.actions.note;

                return (
                  <QuickActionTile
                    key={code}
                    label={label}
                    activity={code}
                    disabled={busyAction}
                    onPress={() => handleShortcutPress(code)}
                  />
                );
              })}
            </View>
          </View>

          <View style={[styles.factGroup, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <LastActivityRow
              label={ptBR.today.lastFeed}
              summary={lastFeedText}
              relativeTime={
                snapshot.lastFeed ? formatRelativeTime(snapshot.lastFeed.event.start_at, nowIso) : null
              }
              caregiverName={snapshot.lastFeed?.caregiverName}
              emptyActionLabel="Registrar alimentação"
              onPress={() =>
                snapshot.lastFeed
                  ? router.push(`/event/${snapshot.lastFeed.event.id}`)
                  : router.push(`/log?activity=bottle&childId=${encodeURIComponent(child.id)}`)
              }
            />

            <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.border }} />
            <LastActivityRow
              label={ptBR.today.lastDiaper}
              summary={lastDiaperText}
              relativeTime={
                snapshot.lastDiaper
                  ? formatRelativeTime(snapshot.lastDiaper.event.start_at, nowIso)
                  : null
              }
              caregiverName={snapshot.lastDiaper?.caregiverName}
              emptyActionLabel="Registrar troca"
              onPress={() =>
                snapshot.lastDiaper
                  ? router.push(`/event/${snapshot.lastDiaper.event.id}`)
                  : setDiaperSheetOpen(true)
              }
            />
          </View>
        </View>

        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            {ptBR.today.recentActivity}
          </Text>
          <Pressable
            onPress={() => router.push(`/handoff?childId=${encodeURIComponent(child.id)}`)}
            accessibilityRole="button"
            style={styles.handoffLink}
          >
            <Text style={[styles.handoffLinkText, { color: theme.primary }]}>
              {ptBR.actions.seeHandoff}
            </Text>
          </Pressable>
        </View>

        {snapshot.recentEvents.length === 0 ? (
          <View style={[styles.emptyBox, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.emptyText, { color: theme.textMuted }]}>
              {ptBR.today.noRecentActivity}
            </Text>
          </View>
        ) : (
          snapshot.recentEvents.map((item) => (
            <EventRow
              key={item.event.id}
              item={item}
              timeZone={child.reporting_timezone}
              preferredUnit={child.preferred_volume_unit}
              nowIso={nowIso}
              onPress={() => router.push(`/event/${item.event.id}`)}
            />
          ))
        )}
        {snapshot.totalEventsForChild >= 1 && !shortcutsPromptDismissed ? (
          <View
            style={[
              styles.promptCard,
              { backgroundColor: theme.surfaceSubtle, borderColor: theme.border },
            ]}
          >
            <Text style={[styles.promptTitle, { color: theme.text }]}>
              {ptBR.today.customizeShortcutsTitle}
            </Text>
            <Text style={[styles.promptBody, { color: theme.textMuted }]}>
              {ptBR.today.customizeShortcutsBody}
            </Text>
            <View style={styles.promptActions}>
              <Pressable
                onPress={async () => {
                  await setHouseholdSetting(db, writeQueue, 'shortcuts_prompt_dismissed', '1');
                  router.push('/settings');
                }}
                accessibilityRole="button"
                style={styles.promptBtn}
              >
                <Text style={[styles.promptBtnText, { color: theme.primary }]}>
                  {ptBR.today.customizeShortcutsAction}
                </Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  setHouseholdSetting(db, writeQueue, 'shortcuts_prompt_dismissed', '1')
                }
                accessibilityRole="button"
                style={styles.promptBtn}
              >
                <Text style={[styles.promptBtnText, { color: theme.textMuted }]}>
                  {ptBR.today.dismiss}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

      </ScrollView>

      {/* Quick Diaper Choice Sheet */}
      <Modal
        visible={diaperSheetOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setDiaperSheetOpen(false)}
      >
        <Pressable accessible={false} style={styles.modalBackdrop} onPress={() => setDiaperSheetOpen(false)}>
          <Pressable
            accessible={false}
            accessibilityViewIsModal
            style={[styles.modalSheet, { backgroundColor: theme.surface, borderColor: theme.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <Text style={[styles.modalTitle, { color: theme.text }]}>
              Registrar fralda de {child.display_name}
            </Text>
            <View style={styles.diaperGrid}>
              {(['wet', 'dirty', 'both'] as const).map((kind) => (
                <Pressable
                  key={kind}
                  onPress={() => handleQuickDiaper(kind)}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.diaperChoice,
                    {
                      backgroundColor: pressed ? theme.surfaceSubtle : theme.blueBg,
                      borderColor: theme.blue,
                    },
                  ]}
                >
                  <Text style={[styles.diaperChoiceText, { color: theme.text }]}>
                    {ptBR.diaperTypes[kind]}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              onPress={() => {
                setDiaperSheetOpen(false);
                router.push(`/log?activity=diaper&childId=${encodeURIComponent(child.id)}`);
              }}
              accessibilityRole="button"
              style={styles.modalSecondaryLink}
            >
              <Text style={[styles.modalSecondaryText, { color: theme.primary }]}>
                Informar outro horário ou adicionar uma anotação
              </Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Quick Nurse Choice Sheet */}
      <Modal
        visible={nurseSheetOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setNurseSheetOpen(false)}
      >
        <Pressable accessible={false} style={styles.modalBackdrop} onPress={() => setNurseSheetOpen(false)}>
          <Pressable
            accessible={false}
            accessibilityViewIsModal
            style={[styles.modalSheet, { backgroundColor: theme.surface, borderColor: theme.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <Text style={[styles.modalTitle, { color: theme.text }]}>
              Amamentar {child.display_name}
            </Text>
            {snapshot.lastUsedNursingSide ? (
              <Text style={[styles.modalSub, { color: theme.textMuted }]}>
                {ptBR.today.recommendedSide}{' '}
                {snapshot.lastUsedNursingSide === 'left' ? 'Esquerdo' : 'Direito'}
              </Text>
            ) : null}
            <View style={styles.diaperGrid}>
              {(['left', 'right'] as const).map((side) => {
                const isSuggested =
                  snapshot.lastUsedNursingSide !== null &&
                  snapshot.lastUsedNursingSide !== side;
                return (
                  <Pressable
                    key={side}
                    onPress={() => handleStartNursing(side)}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.diaperChoice,
                      {
                        backgroundColor: isSuggested
                          ? theme.primary
                          : pressed
                            ? theme.surfaceSubtle
                            : theme.peachBg,
                        borderColor: isSuggested ? theme.primary : theme.peach,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.diaperChoiceText,
                        { color: isSuggested ? theme.primaryText : theme.text },
                      ]}
                    >
                      {side === 'left' ? ptBR.actions.startLeft : ptBR.actions.startRight}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              onPress={() => {
                setNurseSheetOpen(false);
                router.push(`/log?activity=nursing&childId=${encodeURIComponent(child.id)}`);
              }}
              accessibilityRole="button"
              style={styles.modalSecondaryLink}
            >
              <Text style={[styles.modalSecondaryText, { color: theme.primary }]}>
                Registrar uma mamada anterior
              </Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      <ChildSelectorModal
        visible={childModalOpen}
        childrenList={childrenList}
        selectedChildId={child.id}
        onSelectChild={handleSelectChild}
        onAddChild={() => router.push('/settings')}
        onClose={() => setChildModalOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loadingWrap: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  loadingText: { ...TYPOGRAPHY.body },
  scrollContent: {
    width: '100%', maxWidth: 680, alignSelf: 'center',
    paddingHorizontal: SPACING.md,
    paddingBottom: SPACING.xl,
  },
  overview: {
    paddingTop: SPACING.md,
    justifyContent: 'space-between',
  },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  errorText: {
    ...TYPOGRAPHY.bodyMedium,
  },
  actionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    justifyContent: 'flex-start',
    marginBottom: SPACING.lg,
  },
  factGroup: { borderWidth: 1, borderRadius: 16, overflow: 'hidden', marginBottom: SPACING.md },
  promptCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  promptTitle: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  promptBody: {
    ...TYPOGRAPHY.caption,
    marginTop: 4,
  },
  promptActions: {
    flexDirection: 'row',
    gap: SPACING.md,
    marginTop: SPACING.sm,
  },
  promptBtn: {
    minHeight: 48,
    justifyContent: 'center',
  },
  promptBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  sectionHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: SPACING.sm,
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  sectionTitle: {
    ...TYPOGRAPHY.subheading,
    flexShrink: 1,
  },
  handoffLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: SPACING.xs,
  },
  handoffLinkText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  emptyBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
  },
  emptyText: {
    ...TYPOGRAPHY.body,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
    padding: SPACING.md,
  },
  modalSheet: {
    borderRadius: 18,
    borderWidth: 1,
    padding: SPACING.md,
  },
  modalTitle: {
    ...TYPOGRAPHY.sectionTitle,
    marginBottom: 4,
  },
  modalSub: {
    ...TYPOGRAPHY.caption,
    marginBottom: SPACING.sm,
  },
  diaperGrid: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
  },
  diaperChoice: {
    flex: 1,
    minHeight: 60,
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.sm,
  },
  diaperChoiceText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  modalSecondaryLink: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: SPACING.sm,
  },
  modalSecondaryText: {
    ...TYPOGRAPHY.bodyMedium,
  },
});
