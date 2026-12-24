import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_700Bold,
  useFonts,
} from '@expo-google-fonts/dm-sans';
import { Stack, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DatabaseProvider, useDatabase } from '@/db/DatabaseContext';
import { AuthProvider, useAuth } from '@/features/auth/AuthContext';
import { SyncProvider } from '@/features/sync/SyncContext';
import { restoreFromPayload, type HouseholdBackupPayload } from '@/platform/backupService';
import { confirmDialog } from '@/platform/dialogs';
import { cleanupTemporaryExports } from '@/platform/fileTransfer';
import { reconcileReminders, replaceReminderSchedules } from '@/platform/remindersService';
import { clearPreRestoreRollback, loadPreRestoreRollback } from '@/platform/restoreRollback';
import { ThemeProvider, useTheme } from '@/ui/ThemeContext';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import BackupScreen from './backup';

if (Platform.OS !== 'web') {
  SplashScreen.preventAutoHideAsync().catch((err: unknown) => {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[SplashScreen] preventAutoHideAsync falhou:', err);
    }
  });
}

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

  const handleRestorePreviousCopy = async () => {
    if (!rollbackPayload || restoringRollback) return;
    const names = rollbackPayload.tables.children.map((c) => c.display_name).join(', ');
    const detail = names
      ? `Os dados deste celular serão revertidos para a cópia salva antes da última restauração (${names}, ${rollbackPayload.counts.events} registros).`
      : `Os dados deste celular serão revertidos para a cópia salva antes da última restauração (${rollbackPayload.counts.events} registros).`;

    const confirmed = await confirmDialog({
      title: 'Restaurar cópia anterior?',
      message: detail,
      confirmText: 'Restaurar cópia anterior',
      cancelText: 'Cancelar',
    });
    if (!confirmed) return;

    setRestoringRollback(true);
    setRollbackError(null);
    try {
      await restoreFromPayload({
        liveDb: db,
        writeQueue,
        payload: rollbackPayload,
      });
      await replaceReminderSchedules(db, writeQueue).catch((err: unknown) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Recovery] Falha ao reagendar lembretes:', err);
        }
      });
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
          onPress={() => {
            void handleRestorePreviousCopy();
          }}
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
  const auth = useAuth();
  const { theme } = useTheme();
  const router = useRouter();
  const segments = useSegments();
  const startupRollbackCheckedRef = useRef(false);

  const onLoginRoute = segments[0] === 'login';

  useEffect(() => {
    if (!startupRollbackCheckedRef.current) {
      startupRollbackCheckedRef.current = true;
      if (migrationResult.status === 'ready') {
        void clearPreRestoreRollback();
      }
    }
  }, [migrationResult.status]);

  useEffect(() => {
    if (migrationResult.status === 'ready' && auth.status === 'authenticated') {
      reconcileReminders(db, writeQueue).catch(() => undefined);
    }
  }, [db, writeQueue, migrationResult.status, auth.status]);

  useEffect(() => {
    if (migrationResult.status !== 'ready') {
      return;
    }
    if (auth.status === 'unauthenticated' && !onLoginRoute) {
      router.replace('/login');
    } else if (auth.status === 'authenticated' && onLoginRoute) {
      router.replace('/(tabs)');
    }
  }, [migrationResult.status, auth.status, onLoginRoute, router]);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.body.style.backgroundColor = theme.background;
      document.documentElement.style.backgroundColor = theme.background;
    }
  }, [theme.background]);

  const wrapWebShell = (content: React.ReactNode) => {
    if (Platform.OS !== 'web') {
      return content;
    }
    return (
      <View style={[styles.webOuter, { backgroundColor: theme.background }]}>
        <View style={[styles.webInner, { backgroundColor: theme.background }]}>{content}</View>
      </View>
    );
  };

  if (migrationResult.status !== 'ready') {
    return wrapWebShell(
      <>
        <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
        <RecoveryScreen />
      </>,
    );
  }

  if (auth.status === 'loading') {
    return wrapWebShell(
      <>
        <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
        <SafeAreaView style={[styles.loadingContainer, { backgroundColor: theme.background }]}>
          <ActivityIndicator size="small" color={theme.primary} />
          <Text style={[styles.loadingText, { color: theme.textMuted }]}>Carregando…</Text>
        </SafeAreaView>
      </>,
    );
  }

  if (auth.status === 'unconfigured') {
    return wrapWebShell(
      <>
        <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
        <SafeAreaView style={[styles.recoveryContainer, { backgroundColor: theme.background }]}>
          <Text style={[styles.recoveryTitle, { color: theme.text }]}>
            Configuração do Supabase ausente
          </Text>
          <Text style={[styles.recoveryBody, { color: theme.textMuted }]}>
            Defina as variáveis EXPO_PUBLIC_SUPABASE_URL e EXPO_PUBLIC_SUPABASE_ANON_KEY no arquivo .env e reinicie o aplicativo.
          </Text>
        </SafeAreaView>
      </>,
    );
  }

  if (auth.status === 'no_household') {
    return wrapWebShell(
      <>
        <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
        <SafeAreaView style={[styles.recoveryContainer, { backgroundColor: theme.background }]}>
          <Text style={[styles.recoveryTitle, { color: theme.text }]}>
            {auth.membershipError
              ? 'Não foi possível verificar a família'
              : 'Conta ainda não vinculada'}
          </Text>
          <Text style={[styles.recoveryBody, { color: theme.textMuted }]}>
            {auth.membershipError
              ? auth.membershipError
              : `A conta${auth.userEmail ? ` (${auth.userEmail})` : ''} ainda não está vinculada a uma família no Baby Tracker.`}
          </Text>
          <Pressable
            onPress={() => {
              void auth.retryMembership();
            }}
            accessibilityRole="button"
            style={[
              styles.recoveryButton,
              { backgroundColor: theme.primary, marginBottom: SPACING.sm },
            ]}
          >
            <Text style={[styles.recoveryButtonText, { color: theme.primaryText }]}>
              Tentar novamente
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void auth.signOut();
            }}
            accessibilityRole="button"
            style={[
              styles.recoveryButton,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
                borderWidth: 1,
              },
            ]}
          >
            <Text style={[styles.recoveryButtonText, { color: theme.text }]}>
              Sair da conta
            </Text>
          </Pressable>
        </SafeAreaView>
      </>,
    );
  }

  return wrapWebShell(
    <>
      <StatusBar style={theme.mode === 'night' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.background },
        }}
      >
        <Stack.Protected guard={auth.status === 'authenticated'}>
          <Stack.Screen name="(tabs)" options={{ navigationBarHidden: true }} />
          <Stack.Screen name="welcome" />
          <Stack.Screen name="log" options={{ presentation: 'modal' }} />
          <Stack.Screen name="event/[id]" />
          <Stack.Screen name="handoff" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="backup" />
          <Stack.Screen name="conflicts" />
        </Stack.Protected>
        <Stack.Screen name="login" />
      </Stack>
    </>,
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
    cleanupTemporaryExports().catch((err: unknown) => {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[Startup] Falha ao limpar exportações temporárias:', err);
      }
    });
  }, []);

  useEffect(() => {
    const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
    if (
      Platform.OS === 'web' &&
      !isDev &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator
    ) {
      navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
        console.warn('[PWA] Falha ao registrar Service Worker:', err);
      });
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web' && (fontsLoaded || fontError)) {
      SplashScreen.hideAsync().catch((err: unknown) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[SplashScreen] hideAsync falhou:', err);
        }
      });
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <DatabaseProvider>
        <ThemeProvider>
          <AuthProvider>
            <SyncProvider>
              <AppShell />
            </SyncProvider>
          </AuthProvider>
        </ThemeProvider>
      </DatabaseProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  webOuter: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
  },
  webInner: {
    flex: 1,
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  loadingText: {
    ...TYPOGRAPHY.body,
  },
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
