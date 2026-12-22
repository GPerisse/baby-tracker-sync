import { DateInput } from '@/ui/components/DateInput';
import { useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import {
  Image,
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
import type { VolumeUnit } from '@/db/types';
import { useAuth } from '@/features/auth/AuthContext';
import {
  createCaregiver,
  createChild,
  listCaregivers,
  listChildren,
  setHouseholdSetting,
} from '@/features/children/childrenService';
import { ValidationError } from '@/features/common/errors';
import { ptBR } from '@/i18n/ptBR';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export default function WelcomeScreen() {
  const { db, writeQueue, dataVersion } = useDatabase();
  const { membership } = useAuth();
  const { theme } = useTheme();
  const router = useRouter();

  const [mode, setMode] = useState<'choice' | 'setup'>('choice');
  const [childName, setChildName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [caregiversInput, setCaregiversInput] = useState('');
  const [hasExistingCaregivers, setHasExistingCaregivers] = useState(false);
  const [unit, setUnit] = useState<VolumeUnit>('ml');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submittingLocalSetupRef = useRef(false);

  useEffect(() => {
    let active = true;
    Promise.all([listCaregivers(db), listChildren(db)]).then(([caregiverRows, childRows]) => {
      if (!active) return;
      setHasExistingCaregivers(caregiverRows.length > 0);
      if (childRows.length > 0 && !submittingLocalSetupRef.current) {
        router.replace('/(tabs)');
      }
    });
    return () => {
      active = false;
    };
  }, [db, dataVersion, router]);

  const hideManualCaregivers = Boolean(membership) || hasExistingCaregivers;

  const handleCompleteSetup = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    submittingLocalSetupRef.current = true;
    try {
      const child = await createChild(db, writeQueue, {
        displayName: childName,
        birthDate: birthDate.trim() || null,
        preferredVolumeUnit: unit,
      });
      await setHouseholdSetting(db, writeQueue, 'default_volume_unit', unit);

      if (!hideManualCaregivers) {
        const caregiverNames = caregiversInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        for (let i = 0; i < caregiverNames.length; i += 1) {
          const cg = await createCaregiver(db, writeQueue, caregiverNames[i]);
          if (i === 0) {
            await setHouseholdSetting(db, writeQueue, 'active_caregiver_id', cg.id);
          }
        }
      }

      await setHouseholdSetting(db, writeQueue, 'selected_child_id', child.id);
      router.replace('/(tabs)');
    } catch (err) {
      submittingLocalSetupRef.current = false;
      if (err instanceof ValidationError) {
        setError(err.message);
      } else {
        setError(ptBR.errors.saveFailed);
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
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {mode === 'choice' && (
            <View style={styles.cover}>
              <Image accessible={false} source={require('../../assets/nursery-moon.jpg')} resizeMode="cover"
                style={{ width: '100%', height: '100%', opacity: theme.mode === 'night' ? 0.65 : 1 }} />
            </View>
          )}
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{mode === 'choice' ? ptBR.welcome.title : 'Configurar este celular'}</Text>
          <Text style={[styles.subtitle, { color: theme.textMuted }]}>
            {mode === 'choice' ? ptBR.welcome.subtitle : 'Adicione uma criança para começar a registrar os cuidados.'}
          </Text>

          {mode === 'choice' ? (
            <View style={styles.choiceStack}>
              <Pressable
                onPress={() => setMode('setup')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: theme.primary, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                  {ptBR.welcome.setupOption}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => router.push('/backup?mode=restore')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  {
                    backgroundColor: pressed ? theme.surfaceSubtle : theme.surface,
                    borderColor: theme.border,
                  },
                ]}
              >
                <Text style={[styles.secondaryBtnText, { color: theme.text }]}>
                  {ptBR.welcome.restoreOption}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.form}>
              <Text style={[styles.label, { color: theme.text }]}>
                {ptBR.welcome.childNameLabel}
              </Text>
              <TextInput
                accessibilityLabel={ptBR.welcome.childNameLabel}
                value={childName}
                onChangeText={setChildName}
                placeholder={ptBR.welcome.childNamePlaceholder}
                placeholderTextColor={theme.textMuted}
                autoFocus
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.surface,
                    color: theme.text,
                    borderColor: error ? theme.danger : theme.border,
                  },
                ]}
              />

              <Text style={[styles.label, { color: theme.text }]}>
                {ptBR.welcome.unitLabel}
              </Text>
              <View style={styles.unitRow}>
                {(['ml', 'fl_oz'] as const).map((u) => {
                  const selected = unit === u;
                  return (
                    <Pressable
                      key={u}
                      onPress={() => setUnit(u)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={[
                        styles.unitChip,
                        {
                          backgroundColor: selected ? theme.primary : theme.surface,
                          borderColor: selected ? theme.primary : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.unitChipText,
                          { color: selected ? theme.primaryText : theme.text },
                        ]}
                      >
                        {u === 'ml' ? 'Mililitros (mL)' : 'Onças fluidas (fl oz)'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.label, { color: theme.text }]}>
                {ptBR.welcome.birthDateLabel}
              </Text>
              <DateInput
                accessibilityLabel={ptBR.welcome.birthDateLabel}
                value={birthDate}
                onChangeText={setBirthDate}
                placeholder="01/10/2026"
                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.surface,
                    color: theme.text,
                    borderColor: theme.border,
                  },
                ]}
              />

              {!hideManualCaregivers ? (
                <>
                  <Text style={[styles.label, { color: theme.text }]}>
                    {ptBR.welcome.caregiversLabel}
                  </Text>
                  <TextInput
                    accessibilityLabel={ptBR.welcome.caregiversLabel}
                    value={caregiversInput}
                    onChangeText={setCaregiversInput}
                    placeholder={ptBR.welcome.caregiversPlaceholder}
                    placeholderTextColor={theme.textMuted}
                    style={[
                      styles.input,
                      {
                        backgroundColor: theme.surface,
                        color: theme.text,
                        borderColor: theme.border,
                      },
                    ]}
                  />
                </>
              ) : null}

              {error ? (
                <Text style={[styles.error, { color: theme.danger }]}>{error}</Text>
              ) : null}

              <Pressable
                onPress={handleCompleteSetup}
                disabled={saving}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: theme.primary,
                    opacity: saving ? 0.6 : pressed ? 0.85 : 1,
                    marginTop: SPACING.md,
                  },
                ]}
              >
                <Text style={[styles.primaryBtnText, { color: theme.primaryText }]}>
                  {saving ? 'Configurando…' : ptBR.welcome.startButton}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setMode('choice')}
                accessibilityRole="button"
                style={styles.backLink}
              >
                <Text style={[styles.backLinkText, { color: theme.textMuted }]}>Voltar</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  content: {
    padding: SPACING.lg,
    paddingTop: SPACING.lg,
    width: '100%',
    maxWidth: 600,
    alignSelf: 'center',
    flexGrow: 1,
  },
  cover: { width: '100%', aspectRatio: 1.35, maxHeight: 340, overflow: 'hidden', borderRadius: 22, marginBottom: SPACING.lg },
  title: {
    ...TYPOGRAPHY.pageTitle,
    marginBottom: SPACING.sm,
  },
  subtitle: {
    ...TYPOGRAPHY.body,
    marginBottom: SPACING.xl,
  },
  choiceStack: {
    marginTop: 'auto',
    paddingTop: SPACING.md,
    gap: SPACING.sm,
  },
  primaryBtn: {
    minHeight: 54,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  primaryBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  secondaryBtn: {
    minHeight: 54,
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
  },
  secondaryBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
  form: {
    gap: SPACING.sm,
  },
  label: {
    ...TYPOGRAPHY.bodyMedium,
    marginTop: SPACING.sm,
  },
  input: {
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
  },
  unitRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  unitChip: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  unitChipText: {
    ...TYPOGRAPHY.caption,
    fontFamily: FONT_FAMILY.bold,
  },
  error: {
    ...TYPOGRAPHY.caption,
    marginTop: 6,
  },
  backLink: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: SPACING.xs,
  },
  backLinkText: {
    ...TYPOGRAPHY.bodyMedium,
  },
});
