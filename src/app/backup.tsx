import { DateInput } from '@/ui/components/DateInput';
import { DetailHeader } from '@/ui/components/DetailHeader';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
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
import { withStagingSqliteDatabase } from '@/db/stagingSqlite';
import type { ChildRow } from '@/db/types';
import { getSelectedChild, listChildren } from '@/features/children/childrenService';
import { formatDateInput, getDeviceTimeZone, getLocalDateKey, shiftDateKey } from '@/features/time/timezone';
import {
  ArchiveSchemaTooNewError,
  commitStagedRestore,
  exportEncryptedBackup,
  validateAndStageBackup,
  type RestorePreview,
} from '@/platform/backupService';
import { ArchiveDecryptionError } from '@/platform/crypto';
import { generateScopedChildCsv } from '@/platform/csvExport';
import { alertDialog, confirmDialog } from '@/platform/dialogs';
import { pickBackupArchiveFile, shareTemporaryFile } from '@/platform/fileTransfer';
import { replaceReminderSchedules } from '@/platform/remindersService';
import { savePreRestoreRollback } from '@/platform/restoreRollback';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

const isWeb = Platform.OS === 'web';

export default function BackupScreen() {
  const { db, writeQueue, recheckDatabase, migrationResult } = useDatabase();
  const { theme } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();

  const [childrenList, setChildrenList] = useState<ChildRow[]>([]);
  const [selectedChild, setSelectedChild] = useState<ChildRow | null>(null);
  const [csvStartDate, setCsvStartDate] = useState(() =>
    shiftDateKey(getLocalDateKey(new Date().toISOString(), getDeviceTimeZone()), -7),
  );
  const [csvEndDate, setCsvEndDate] = useState(() =>
    getLocalDateKey(new Date().toISOString(), getDeviceTimeZone()),
  );

  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');

  const [pickedFile, setPickedFile] = useState<{ name: string; content: string } | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (migrationResult.status !== 'ready') return;
    (async () => {
      const [all, sel] = await Promise.all([listChildren(db), getSelectedChild(db)]);
      setChildrenList(all);
      setSelectedChild(sel);
      if (sel) {
        const today = getLocalDateKey(new Date().toISOString(), sel.reporting_timezone);
        setCsvStartDate(shiftDateKey(today, -7));
        setCsvEndDate(today);
      }
    })();
  }, [db, migrationResult.status]);

  const handleShareCsv = async () => {
    if (!selectedChild || busy) return;
    setErrorMsg(null);
    setStatusMsg(null);

    const confirmed = await confirmDialog({
      title: isWeb ? 'Baixar CSV sem criptografia?' : 'Compartilhar CSV sem criptografia?',
      message: `Este CSV contém registros e anotações de ${selectedChild.display_name} de ${formatDateInput(csvStartDate)} a ${formatDateInput(csvEndDate)}, sem criptografia.`,
      confirmText: isWeb ? 'Baixar CSV' : 'Compartilhar CSV',
      cancelText: 'Cancelar',
    });
    if (!confirmed) return;

    setBusy(true);
    try {
      const { csv, rowCount } = await generateScopedChildCsv(db, {
        childId: selectedChild.id,
        locale: 'pt-BR',
        startDateKey: csvStartDate,
        endDateKey: csvEndDate,
      });
      const safeName = selectedChild.display_name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-');
      await shareTemporaryFile({
        filename: `${safeName}-${csvStartDate}-a-${csvEndDate}.csv`,
        content: csv,
        mimeType: 'text/csv',
        dialogTitle: `Compartilhar CSV de ${selectedChild.display_name}`,
        deleteAfterShare: true,
      });
      setStatusMsg(
        isWeb
          ? `CSV de ${selectedChild.display_name} baixado. Registros: ${rowCount}.`
          : `CSV de ${selectedChild.display_name} compartilhado. Registros: ${rowCount}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível exportar o CSV.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBackup = async () => {
    if (busy) return;
    setErrorMsg(null);
    setStatusMsg(null);

    if (backupPassphrase.length < 4) {
      setErrorMsg('Digite uma senha de pelo menos 4 caracteres.');
      return;
    }
    if (backupPassphrase !== confirmPassphrase) {
      setErrorMsg('As senhas não coincidem.');
      return;
    }

    setBusy(true);
    try {
      const nowIso = new Date().toISOString();
      const { encryptedJson, payload } = await writeQueue.enqueue(
        () => exportEncryptedBackup(db, backupPassphrase, nowIso),
        { notify: false },
      );
      const stamp = nowIso.slice(0, 10);
      await shareTemporaryFile({
        filename: `baby-tracker-backup-${stamp}.btbackup.json`,
        content: encryptedJson,
        mimeType: 'application/json',
        dialogTitle: 'Salvar backup criptografado da família',
        deleteAfterShare: true,
      });
      setStatusMsg(
        `Backup criptografado criado. Crianças: ${payload.counts.children}. Registros: ${payload.counts.events}.`,
      );
      setBackupPassphrase('');
      setConfirmPassphrase('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível criar o backup.');
    } finally {
      setBusy(false);
    }
  };

  const handlePickArchive = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setRestorePreview(null);
    setBusy(true);
    try {
      const file = await pickBackupArchiveFile();
      if (file) {
        setPickedFile({ name: file.name, content: file.content });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível ler o arquivo selecionado.');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewRestore = async () => {
    if (isWeb) {
      setErrorMsg('A restauração de arquivos locais fica disponível no aplicativo instalado no Android.');
      return;
    }
    if (!pickedFile || busy) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setRestorePreview(null);
    if (!restorePassphrase) {
      setErrorMsg('Digite a senha do backup.');
      return;
    }

    setBusy(true);
    try {
      const preview = await withStagingSqliteDatabase((stagingExec) =>
        validateAndStageBackup(stagingExec, pickedFile.content, restorePassphrase),
      );
      setRestorePreview(preview);
    } catch (err) {
      if (err instanceof ArchiveDecryptionError || err instanceof ArchiveSchemaTooNewError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Não foi possível validar o backup.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReplaceHousehold = async () => {
    if (!restorePreview || busy) return;
    const confirmed = await confirmDialog({
      title: 'Substituir os dados da família?',
      message: `Os dados deste celular serão substituídos pelos do backup de ${restorePreview.childNames.join(', ') || 'sua família'}. Registros no backup: ${restorePreview.eventCount}.`,
      confirmText: 'Substituir dados da família',
      cancelText: 'Cancelar',
      destructive: true,
    });
    if (!confirmed) return;

    setBusy(true);
    setErrorMsg(null);
    try {
      const { rollbackSnapshot } = await commitStagedRestore({
        liveDb: db,
        writeQueue,
        preview: restorePreview,
      });
      let rollbackSaved = true;
      try {
        await savePreRestoreRollback(rollbackSnapshot);
      } catch {
        rollbackSaved = false;
      }
      await replaceReminderSchedules(db, writeQueue).catch(() => {
        void alertDialog('Dados restaurados', 'Confira os horários dos lembretes nas configurações.');
      });
      await recheckDatabase();
      setRestorePreview(null);
      setPickedFile(null);
      setRestorePassphrase('');
      setStatusMsg(
        rollbackSaved
          ? 'Os dados da família foram restaurados.'
          : 'Os dados da família foram restaurados (não foi possível gravar a cópia temporária local).',
      );
      router.replace('/(tabs)');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Falha ao restaurar: ${err.message}. Os dados deste celular foram preservados.`
          : 'Falha ao restaurar. Os dados deste celular foram preservados.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <DetailHeader title="Backup e exportação" onBack={() => router.back()} />

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {statusMsg ? (
          <View style={[styles.infoBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.primary }]}>
            <Text style={[styles.infoText, { color: theme.text }]}>{statusMsg}</Text>
          </View>
        ) : null}
        {errorMsg ? (
          <View style={[styles.infoBox, { backgroundColor: theme.dangerBg, borderColor: theme.danger }]}>
            <Text style={[styles.infoText, { color: theme.danger }]}>{errorMsg}</Text>
          </View>
        ) : null}

        {params.mode !== 'restore' && childrenList.length > 0 ? (
          <>
            {/* Back up household */}
            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.cardTitle, { color: theme.text }]}>Fazer backup da família</Text>
              <Text style={[styles.cardSub, { color: theme.textMuted }]}>
                O arquivo inclui crianças, registros, atalhos e lembretes. Você precisará desta senha para restaurar os dados em outro celular.
              </Text>
              <Text style={[styles.caption, { color: theme.textMuted }]}>Senha do backup</Text>
              <TextInput
                accessibilityLabel="Senha do backup"
                value={backupPassphrase}
                onChangeText={setBackupPassphrase}
                secureTextEntry

                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  { backgroundColor: theme.background, color: theme.text, borderColor: theme.border, marginBottom: SPACING.sm },
                ]}
              />
              <Text style={[styles.caption, { color: theme.textMuted }]}>Confirmar senha</Text>
              <TextInput
                accessibilityLabel="Confirmar senha"
                value={confirmPassphrase}
                onChangeText={setConfirmPassphrase}
                secureTextEntry

                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  { backgroundColor: theme.background, color: theme.text, borderColor: theme.border, marginBottom: SPACING.sm },
                ]}
              />
              <Pressable
                onPress={handleCreateBackup}
                disabled={busy}
                accessibilityRole="button"
                style={[styles.primaryBtn, { backgroundColor: theme.primary, opacity: busy ? 0.6 : 1 }]}
              >
                <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                  Criar backup criptografado
                </Text>
              </Pressable>
            </View>

            {/* Share activity CSV */}
            {selectedChild ? (
              <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.cardTitle, { color: theme.text }]}>Compartilhar atividades em CSV</Text>
                <Text style={[styles.cardSub, { color: theme.textMuted }]}>
                  Planilha para compartilhar com quem cuida de {selectedChild.display_name}.
                </Text>
                <View style={styles.dateRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.caption, { color: theme.textMuted }]}>De (DD/MM/AAAA)</Text>
                    <DateInput
                      accessibilityLabel="Data inicial do CSV, DD/MM/AAAA"
                      value={csvStartDate}
                      onChangeText={setCsvStartDate}
                      style={[
                        styles.input,
                        { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
                      ]}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.caption, { color: theme.textMuted }]}>Até (DD/MM/AAAA)</Text>
                    <DateInput
                      accessibilityLabel="Data final do CSV, DD/MM/AAAA"
                      value={csvEndDate}
                      onChangeText={setCsvEndDate}
                      style={[
                        styles.input,
                        { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
                      ]}
                    />
                  </View>
                </View>
                <Pressable
                  onPress={handleShareCsv}
                  disabled={busy}
                  accessibilityRole="button"
                  style={[styles.secondaryBtn, { borderColor: theme.primary, marginTop: SPACING.sm }]}
                >
                  <Text style={[styles.secondaryBtnText, { color: theme.primary }]}>
                    {isWeb
                      ? `Baixar CSV de ${selectedChild.display_name}`
                      : `Compartilhar CSV de ${selectedChild.display_name}`}
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </>
        ) : null}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.cardTitle, { color: theme.text }]}>Restaurar dados da família</Text>
          {isWeb ? (
            <Text style={[styles.cardSub, { color: theme.textMuted, marginBottom: 0 }]}>
              A restauração por arquivo local está disponível no aplicativo instalado no Android. Na versão Web, seus registros são restaurados automaticamente pela sincronização da conta da família.
            </Text>
          ) : (
            <>
              <Text style={[styles.cardSub, { color: theme.textMuted }]}>
                Selecione um arquivo .btbackup.json criptografado. Você poderá conferir o conteúdo antes de substituir os dados deste celular.
              </Text>

              <Pressable
                disabled={busy}
                onPress={handlePickArchive}
                accessibilityRole="button"
                style={[styles.secondaryBtn, { borderColor: theme.border, backgroundColor: theme.background }]}
              >
                <Text style={[styles.secondaryBtnText, { color: theme.text }]}>
                  {pickedFile ? `Arquivo: ${pickedFile.name}` : 'Escolher arquivo de backup'}
                </Text>
              </Pressable>

              {pickedFile ? (
                <View style={{ marginTop: SPACING.sm, gap: SPACING.sm }}>
                  <Text style={[styles.caption, { color: theme.textMuted }]}>Senha do arquivo</Text>
                  <TextInput
                    accessibilityLabel="Senha do arquivo"
                    value={restorePassphrase}
                    editable={!busy}
                    onChangeText={(text) => {
                      setRestorePassphrase(text);
                      setRestorePreview(null);
                    }}
                    secureTextEntry
                    placeholderTextColor={theme.textMuted}
                    style={[
                      styles.input,
                      { backgroundColor: theme.background, color: theme.text, borderColor: theme.border },
                    ]}
                  />
                  <Pressable
                    onPress={handlePreviewRestore}
                    disabled={busy}
                    accessibilityRole="button"
                    style={[styles.primaryBtn, { backgroundColor: theme.primary, opacity: busy ? 0.6 : 1 }]}
                  >
                    <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                      {busy ? 'Verificando backup…' : 'Conferir backup'}
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {restorePreview ? (
                <View style={[styles.previewBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.primary }]}>
                  <Text style={[styles.previewTitle, { color: theme.text }]}>Prévia da restauração</Text>
                  <Text style={[styles.previewLine, { color: theme.text }]}>
                    Data do backup: {formatDateInput(restorePreview.createdAt.slice(0, 10))}
                  </Text>
                  <Text style={[styles.previewLine, { color: theme.text }]}>
                    Crianças: {restorePreview.childNames.join(', ') || 'Nenhuma'}
                  </Text>
                  <Text style={[styles.previewLine, { color: theme.text }]}>
                    Registros: {restorePreview.eventCount} ({restorePreview.activeTimerCount} cronômetros ativos)
                  </Text>
                  {restorePreview.earliestEventAt && restorePreview.latestEventAt ? (
                    <Text style={[styles.previewLine, { color: theme.text }]}>
                      Período dos registros (UTC): {formatDateInput(restorePreview.earliestEventAt.slice(0, 10))} a {formatDateInput(restorePreview.latestEventAt.slice(0, 10))}
                    </Text>
                  ) : null}
                  <Text style={[styles.previewLine, { color: theme.textMuted }]}>
                    Perfis de crianças neste celular: {childrenList.length}
                  </Text>
                  <Pressable
                    onPress={() => {
                      void handleConfirmReplaceHousehold();
                    }}
                    disabled={busy}
                    accessibilityRole="button"
                    style={[styles.dangerBtn, { backgroundColor: theme.danger, marginTop: SPACING.sm }]}
                  >
                    <Text style={[styles.primaryBtnText, { color: theme.mode === 'night' ? theme.background : theme.surface }]}>
                      Substituir dados da família
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </>
          )}
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: SPACING.md, paddingBottom: SPACING.xl, width: '100%', maxWidth: 680, alignSelf: 'center' },
  infoBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  infoText: { ...TYPOGRAPHY.caption },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  cardTitle: { ...TYPOGRAPHY.subheading, marginBottom: 4 },
  cardSub: { ...TYPOGRAPHY.caption, marginBottom: SPACING.sm },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
  },
  primaryBtn: {
    minHeight: 50,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  primaryBtnText: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold },
  secondaryBtn: {
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  secondaryBtnText: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold },
  previewBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginTop: SPACING.md,
    gap: 4,
  },
  previewTitle: { ...TYPOGRAPHY.bodyMedium, fontFamily: FONT_FAMILY.bold, marginBottom: 4 },
  previewLine: { ...TYPOGRAPHY.caption },
  dangerBtn: {
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  dateRow: { flexDirection: 'row', gap: SPACING.sm },
  caption: { ...TYPOGRAPHY.caption, marginBottom: 4 },
});
