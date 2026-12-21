import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_700Bold,
  useFonts,
} from '@expo-google-fonts/dm-sans';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DatabaseProvider, useDatabase } from '@/db/DatabaseContext';
import { restoreFromPayload, type HouseholdBackupPayload } from '@/platform/backupService';
import { cleanupTemporaryExports } from '@/platform/fileTransfer';
import { reconcileReminders, replaceReminderSchedules } from '@/platform/remindersService';
import { clearPreRestoreRollback, loadPreRestoreRollback } from '@/platform/restoreRollback';
import { ThemeProvider, useTheme } from '@/ui/ThemeContext';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import BackupScreen from './backup';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

function RecoveryScreen() {
  const { db, writeQueue, migrationResult, recheckDatabase } = useDatabase();
  const { theme } = useTheme();
  const [showRestore, setShowRestore] = useState(false);
  const [rollbackPayload, setRollbackPayload] = useState<HouseholdBackupPayload | null>(null);
  const [restoringRollback, setRestoringRollback] = useState(false);
  const [rollbackError, setRollbackError] = useState<string | null>(null);

  const canOfferRollback =
    migrationResult.status === 'corrupt' || migrationResult.status === 'migration_failed';

  useEffect(() => {
    if (!canOfferRollback) {
      setRollbackPayload(null);
      return;
    }
    let active = true;
    loadPreRestoreRollback().then((loaded) => {
      if (active) {
        setRollbackPayload(loaded);
      }
    });
    return () => {
      active = false;
    };
  }, [canOfferRollback]);

  const handleRestorePreviousCopy = () => {
    if (!rollbackPayload || restoringRollback) return;
    const names = rollbackPayload.tables.children.map((c) => c.display_name).join(', ');
    const detail = names
      ? `Os dados deste celular serão revertidos para a cópia salva antes da última restauração (${names}, ${rollbackPayload.counts.events} registros).`
      : `Os dados deste celular serão revertidos para a cópia salva antes da última restauração (${rollbackPayload.counts.events} registros).`;

    Alert.alert('Restaurar cópia anterior?', detail, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Restaurar cópia anterior',
        onPress: async () => {
          setRestoringRollback(true);
          setRollbackError(null);
          try {
            await restoreFromPayload({
              liveDb: db,
              writeQueue,
              payload: rollbackPayload,
            });
            await replaceReminderSchedules(db, writeQueue).catch(() => undefined);
            await recheckDatabase();
            await clearPreRestoreRollback();
            setRollbackPayload(null);
          } catch (err) {
            setRollbackError(
              err instanceof Error
                ? err.message
                : 'Não foi possível restaurar a cópia anterior.',
            );
          } finally {
            setRestoringRollback(false);
          }
        },
      },
    ]);
  };

  if (showRestore) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        <SafeAreaView edges={['top']} style={{ backgroundColor: theme.surface }}>
          <Pressable
            onPress={() => setShowRestore(false)}
            accessibilityRole="button"
            style={[styles.recoveryBackBar, { borderBottomColor: theme.border }]}
          >
            <Text style={[styles.recoveryBackText, { color: theme.primary }]}>
              ← Voltar à recuperação dos dados
            </Text>
          </Pressable>
        </SafeAreaView>
        <BackupScreen />
      </View>
    );
  }

  const title =
    migrationResult.status === 'newer_schema'
      ? 'Atualize o aplicativo'
      : 'É preciso recuperar os dados';
  const body =
    migrationResult.status === 'newer_schema'
      ? `Este celular usa a versão ${migrationResult.dbVersion} do banco de dados. Atualize o app para abrir os registros.`
      : migrationResult.status === 'corrupt'
        ? `Os dados deste celular não passaram na verificação de integridade. O arquivo original foi preservado. Você pode restaurar um backup criptografado.`
        : migrationResult.status === 'migration_failed'
          ? `Não foi possível atualizar o banco de dados. Os registros originais estão preservados e a gravação está pausada.`
          : '';

  return (
    <SafeAreaView style={[styles.recoveryContainer, { backgroundColor: theme.background }]}>
      <Text style={[styles.recoveryTitle, { color: theme.text }]}>{title}</Text>
      <Text style={[styles.recoveryBody, { color: theme.textMuted }]}>{body}</Text>
      {rollbackError ? (
        <View
          style={[
            styles.recoveryErrorBox,
            { backgroundColor: theme.dangerBg, borderColor: theme.danger },
          ]}
        >
          <Text style={[styles.recoveryErrorText, { color: theme.danger }]}>{rollbackError}</Text>
        </View>
      ) : null}
      {canOfferRollback && rollbackPayload ? (
        <Pressable
          onPress={handleRestorePreviousCopy}
          disabled={restoringRollback}
          accessibilityRole="button"
          accessibilityState={{ disabled: restoringRollback }}
          style={[
            styles.recoveryButton,
            {
              backgroundColor: theme.primary,
              marginBottom: SPACING.sm,
              opacity: restoringRollback ? 0.6 : 1,
            },
          ]}
        >
          <Text style={[styles.recoveryButtonText, { color: theme.primaryText }]}>
            {restoringRollback ? 'Restaurando cópia anterior…' : 'Restaurar cópia anterior'}
          </Text>
        </Pressable>
      ) : null}
      {migrationResult.status !== 'newer_schema' && (
        <Pressable
          onPress={() => setShowRestore(true)}
          disabled={restoringRollback}
          accessibilityRole="button"
          accessibilityState={{ disabled: restoringRollback }}
          style={[
            styles.recoveryButton,
            canOfferRollback && rollbackPayload
              ? {
                  backgroundColor: theme.surface,
                  borderColor: theme.primary,
                  borderWidth: 1,
                }
              : { backgroundColor: theme.primary },
          ]}
        >
          <Text
            style={[
              styles.recoveryButtonText,
              {
                color: canOfferRollback && rollbackPayload ? theme.primary : theme.primaryText,
              },
            ]}
          >
            Restaurar uma cópia de segurança
          </Text>
        </Pressable>
      )}
    </SafeAreaView>
  );
}

function AppShell() {
  const { db, writeQueue, migrationResult } = useDatabase();
  const { theme } = useTheme();
  const startupRollbackCheckedRef = useRef(false);

  useEffect(() => {
    if (!startupRollbackCheckedRef.current) {
      startupRollbackCheckedRef.current = true;
      if (migrationResult.status === 'ready') {
        void clearPreRestoreRollback();
      }
    }
  }, [migrationResult.status]);

  useEffect(() => {
    if (migrationResult.status === 'ready') {
      reconcileReminders(db, writeQueue).catch(() => undefined);
    }
  }, [db, writeQueue, migrationResult.status]);

  if (migrationResult.status !== 'ready') {
    return (
      <>
        <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
        <RecoveryScreen />
      </>
    );
  }

  return (
    <>
      <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ navigationBarHidden: true }} />
        <Stack.Screen name="welcome" />
        <Stack.Screen name="log" options={{ presentation: 'modal' }} />
        <Stack.Screen name="event/[id]" />
        <Stack.Screen name="handoff" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="backup" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    InstrumentSerif: require('../../assets/fonts/InstrumentSerif-Regular.ttf'),
    DMSans_400Regular,
    DMSans_500Medium,
    DMSans_700Bold,
  });

  useEffect(() => {
    cleanupTemporaryExports().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <DatabaseProvider>
        <ThemeProvider>
          <AppShell />
        </ThemeProvider>
      </DatabaseProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  recoveryContainer: {
    flex: 1,
    padding: SPACING.lg,
    justifyContent: 'center',
  },
  recoveryTitle: {
    ...TYPOGRAPHY.sectionTitle,
    fontFamily: FONT_FAMILY.bold,
    marginBottom: SPACING.sm,
  },
  recoveryBody: {
    ...TYPOGRAPHY.body,
    marginBottom: SPACING.lg,
  },
  recoveryErrorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  recoveryErrorText: {
    ...TYPOGRAPHY.caption,
  },
  recoveryButton: {
    minHeight: 52,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  recoveryButtonText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  recoveryBackBar: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: SPACING.md,
    borderBottomWidth: 1,
  },
  recoveryBackText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
});
