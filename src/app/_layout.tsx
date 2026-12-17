import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_700Bold,
  useFonts,
} from '@expo-google-fonts/dm-sans';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DatabaseProvider, useDatabase } from '@/db/DatabaseContext';
import { cleanupTemporaryExports } from '@/platform/fileTransfer';
import { reconcileReminders } from '@/platform/remindersService';
import { ThemeProvider, useTheme } from '@/ui/ThemeContext';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import BackupScreen from './backup';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

function RecoveryScreen() {
  const { migrationResult } = useDatabase();
  const { theme } = useTheme();
  const [showRestore, setShowRestore] = useState(false);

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
      {migrationResult.status !== 'newer_schema' && (
        <Pressable
          onPress={() => setShowRestore(true)}
          accessibilityRole="button"
          style={[styles.recoveryButton, { backgroundColor: theme.primary }]}
        >
          <Text style={[styles.recoveryButtonText, { color: theme.primaryText }]}>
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
