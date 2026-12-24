import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDatabase } from '@/db/DatabaseContext';
import type { CaregiverRow, ChildRow, SyncConflictRow } from '@/db/types';
import { isNetworkAuthError } from '@/features/auth/authService';
import { listCaregivers, listChildren } from '@/features/children/childrenService';
import { listOpenConflicts } from '@/features/sync/outboxRepository';
import { useSync } from '@/features/sync/SyncContext';
import {
  describeConflictPayload,
  extractConflictChildId,
  formatConflictReasonLabel,
  type ConflictPayloadDescription,
} from '@/features/sync/syncFormatters';
import { getDeviceTimeZone } from '@/features/time/timezone';
import { confirmDialog } from '@/platform/dialogs';
import { DetailHeader } from '@/ui/components/DetailHeader';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

function VersionDetailBlock({
  heading,
  badgeColor,
  badgeBg,
  description,
}: {
  heading: string;
  badgeColor: string;
  badgeBg: string;
  description: ConflictPayloadDescription;
}) {
  const { theme } = useTheme();

  return (
    <View
      style={[
        styles.versionBox,
        {
          backgroundColor: theme.background,
          borderColor: description.isDeleted ? theme.danger : theme.border,
        },
      ]}
    >
      <View style={[styles.versionBadge, { backgroundColor: badgeBg }]}>
        <Text style={[styles.versionBadgeText, { color: badgeColor }]}>{heading}</Text>
      </View>

      <Text style={[styles.versionTitle, { color: theme.text }]}>
        {description.title}
        {description.isDeleted ? ' (excluído)' : ''}
      </Text>

      <Text style={[styles.versionLine, { color: theme.textMuted }]}>
        Horário: {description.timeLabel}
      </Text>

      <Text
        style={[
          styles.versionDetail,
          { color: description.isDeleted ? theme.danger : theme.text },
        ]}
      >
        {description.isDeleted
          ? 'Este registro foi excluído no outro aparelho.'
          : `Detalhes: ${description.detail}`}
      </Text>

      <Text style={[styles.versionLine, { color: theme.textMuted }]}>
        Cuidador: {description.caregiverLabel}
      </Text>

      {description.note ? (
        <Text style={[styles.versionNote, { color: theme.textMuted }]}>
          Observação: “{description.note}”
        </Text>
      ) : null}
    </View>
  );
}

export default function ConflictsScreen() {
  const { db, dataVersion } = useDatabase();
  const sync = useSync();
  const { theme } = useTheme();
  const router = useRouter();

  const [conflicts, setConflicts] = useState<SyncConflictRow[]>([]);
  const [childrenList, setChildrenList] = useState<ChildRow[]>([]);
  const [caregiversList, setCaregiversList] = useState<CaregiverRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const loadConflictsData = useCallback(async () => {
    const [openList, allChildren, allCaregivers] = await Promise.all([
      listOpenConflicts(db),
      listChildren(db),
      listCaregivers(db),
    ]);
    setConflicts(openList);
    setChildrenList(allChildren);
    setCaregiversList(allCaregivers);
    setLoaded(true);
  }, [db]);

  useEffect(() => {
    void loadConflictsData();
  }, [loadConflictsData, dataVersion, sync.openConflictCount]);

  const childMap = useMemo(
    () => new Map(childrenList.map((c) => [c.id, c])),
    [childrenList],
  );

  const caregiverMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const cg of caregiversList) {
      map[cg.id] = cg.display_name;
    }
    return map;
  }, [caregiversList]);

  const handleResolve = async (
    conflictId: string,
    choice: 'keep_local' | 'keep_remote',
  ) => {
    if (resolvingId) return;
    const confirmed = await confirmDialog({
      title: choice === 'keep_local' ? 'Manter sua versão?' : 'Usar versão da nuvem?',
      message:
        choice === 'keep_local'
          ? 'A versão deste aparelho será enviada para a nuvem e substituirá a versão do outro celular.'
          : 'A versão salva na nuvem substituirá a edição feita neste aparelho.',
      confirmText: choice === 'keep_local' ? 'Manter minha versão' : 'Usar versão da nuvem',
      cancelText: 'Cancelar',
      destructive: choice === 'keep_remote',
    });
    if (!confirmed) return;

    setErrorBanner(null);
    setResolvingId(conflictId);
    try {
      await sync.resolveConflict(conflictId, choice);
      await loadConflictsData();
    } catch (err) {
      if (isNetworkAuthError(err)) {
        setErrorBanner(
          'Sem conexão com a internet no momento. Verifique sua rede e tente novamente.',
        );
      } else {
        setErrorBanner(
          'Não foi possível concluir a escolha agora. Tente novamente em instantes.',
        );
      }
    } finally {
      setResolvingId(null);
    }
  };

  const fallbackTz = getDeviceTimeZone();

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <DetailHeader title="Resolver conflitos" onBack={() => router.back()} />

      <ScrollView contentContainerStyle={styles.content}>
        {errorBanner ? (
          <View
            style={[
              styles.errorBox,
              { backgroundColor: theme.dangerBg, borderColor: theme.danger },
            ]}
            accessibilityLiveRegion="polite"
          >
            <Text style={[styles.errorText, { color: theme.danger }]}>
              {errorBanner}
            </Text>
          </View>
        ) : null}

        {!loaded ? (
          <View style={styles.emptyCard}>
            <ActivityIndicator size="small" color={theme.primary} />
            <Text style={[styles.emptyText, { color: theme.textMuted }]}>
              Carregando conflitos…
            </Text>
          </View>
        ) : conflicts.length === 0 ? (
          <View
            style={[
              styles.card,
              styles.emptyStateCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Ionicons name="checkmark-circle-outline" size={36} color={theme.primary} />
            <Text style={[styles.emptyTitle, { color: theme.text }]}>
              Tudo sincronizado — nenhum conflito pendente.
            </Text>
            <Pressable
              onPress={() => router.back()}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: theme.primary,
                  opacity: pressed ? 0.85 : 1,
                  alignSelf: 'stretch',
                },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                Voltar
              </Text>
            </Pressable>
          </View>
        ) : (
          conflicts.map((conflict) => {
            const childId =
              extractConflictChildId(conflict.local_payload_json) ??
              extractConflictChildId(conflict.remote_payload_json);
            const matchedChild = childId ? childMap.get(childId) : childrenList[0];
            const timeZone = matchedChild?.reporting_timezone ?? fallbackTz;
            const preferredUnit = matchedChild?.preferred_volume_unit ?? 'ml';

            const localDesc = describeConflictPayload(
              conflict.local_payload_json,
              timeZone,
              preferredUnit,
              caregiverMap,
            );
            const remoteDesc = describeConflictPayload(
              conflict.remote_payload_json,
              timeZone,
              preferredUnit,
              caregiverMap,
            );
            const isBusy = resolvingId === conflict.id;
            const anyBusy = resolvingId !== null;

            return (
              <View
                key={conflict.id}
                style={[
                  styles.card,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <View style={styles.reasonHeader}>
                  <Ionicons name="git-compare-outline" size={18} color={theme.danger} />
                  <Text style={[styles.reasonText, { color: theme.danger }]}>
                    {formatConflictReasonLabel(conflict.reason)}
                  </Text>
                </View>

                {matchedChild ? (
                  <Text style={[styles.childSubtitle, { color: theme.textMuted }]}>
                    Criança: {matchedChild.display_name}
                  </Text>
                ) : null}

                <View style={styles.versionsStack}>
                  <VersionDetailBlock
                    heading="Sua versão (neste celular)"
                    badgeColor={theme.peach}
                    badgeBg={theme.peachBg}
                    description={localDesc}
                  />

                  <VersionDetailBlock
                    heading="Versão da nuvem (outro celular)"
                    badgeColor={theme.blue}
                    badgeBg={theme.blueBg}
                    description={remoteDesc}
                  />
                </View>

                <View style={styles.actionsStack}>
                  <Pressable
                    onPress={() => {
                      void handleResolve(conflict.id, 'keep_local');
                    }}
                    disabled={anyBusy}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: anyBusy, busy: isBusy }}
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      {
                        backgroundColor: theme.primary,
                        opacity: anyBusy ? 0.65 : pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    {isBusy ? (
                      <ActivityIndicator size="small" color={theme.primaryText} />
                    ) : (
                      <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                        Manter minha versão
                      </Text>
                    )}
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      void handleResolve(conflict.id, 'keep_remote');
                    }}
                    disabled={anyBusy}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: anyBusy, busy: isBusy }}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      {
                        backgroundColor: pressed ? theme.surfaceSubtle : theme.background,
                        borderColor: theme.primary,
                        opacity: anyBusy ? 0.65 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: theme.primary }]}>
                      Usar versão da nuvem
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  content: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    padding: SPACING.md,
    paddingBottom: SPACING.xl,
    gap: SPACING.md,
  },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
  },
  errorText: {
    ...TYPOGRAPHY.caption,
  },
  emptyCard: {
    paddingVertical: SPACING.xl,
    alignItems: 'center',
    gap: SPACING.sm,
  },
  emptyText: {
    ...TYPOGRAPHY.body,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: SPACING.md,
  },
  emptyStateCard: {
    alignItems: 'center',
    gap: SPACING.md,
    paddingVertical: SPACING.lg,
  },
  emptyTitle: {
    ...TYPOGRAPHY.bodyMedium,
    textAlign: 'center',
  },
  reasonHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginBottom: 4,
  },
  reasonText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
    flexShrink: 1,
  },
  childSubtitle: {
    ...TYPOGRAPHY.caption,
    marginBottom: SPACING.sm,
  },
  versionsStack: {
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  versionBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    gap: 4,
  },
  versionBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    marginBottom: 4,
  },
  versionBadgeText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  versionTitle: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  versionDetail: {
    ...TYPOGRAPHY.bodyMedium,
  },
  versionLine: {
    ...TYPOGRAPHY.caption,
  },
  versionNote: {
    ...TYPOGRAPHY.caption,
    fontStyle: 'italic',
    marginTop: 2,
  },
  actionsStack: {
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  primaryBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  secondaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  secondaryBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
});
