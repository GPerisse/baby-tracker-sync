import { Ionicons } from '@expo/vector-icons';
import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import { useAuth } from '@/features/auth/AuthContext';
import { translateAuthError } from '@/features/auth/authService';
import { FONT_FAMILY, SPACING, TYPOGRAPHY } from '@/ui/theme';
import { useTheme } from '@/ui/ThemeContext';

export default function LoginScreen() {
  const { signIn } = useAuth();
  const { theme } = useTheme();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const passwordInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  const handleSubmit = async () => {
    if (submitting) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMessage('Informe seu e-mail para entrar.');
      return;
    }
    if (!password) {
      setErrorMessage('Informe sua senha para entrar.');
      passwordInputRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    setSubmitting(true);
    try {
      await signIn(trimmedEmail, password);
    } catch (err) {
      setErrorMessage(
        err instanceof Error && err.message ? err.message : translateAuthError(err),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.headerBlock}>
            <View style={[styles.badgeIcon, { backgroundColor: theme.peachBg }]}>
              <Ionicons name="lock-closed-outline" size={24} color={theme.peach} />
            </View>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
              Entrar no Baby Tracker
            </Text>
            <Text style={[styles.subtitle, { color: theme.textMuted }]}>
              Acesso privado e exclusivo para os cuidadores cadastrados da família.
            </Text>
          </View>

          <View
            style={[
              styles.card,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Text style={[styles.label, { color: theme.text }]}>E-mail</Text>
            <TextInput
              accessibilityLabel="E-mail"
              value={email}
              onChangeText={(val) => {
                setEmail(val);
                if (errorMessage) setErrorMessage(null);
              }}
              editable={!submitting}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              autoComplete="email"
              textContentType="emailAddress"
              returnKeyType="next"
              onSubmitEditing={() => passwordInputRef.current?.focus()}
              placeholder="nome@familia.com"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: theme.background,
                  color: theme.text,
                  borderColor: errorMessage ? theme.danger : theme.border,
                },
              ]}
            />

            <Text style={[styles.label, { color: theme.text, marginTop: SPACING.md }]}>
              Senha
            </Text>
            <View
              style={[
                styles.passwordWrap,
                {
                  backgroundColor: theme.background,
                  borderColor: errorMessage ? theme.danger : theme.border,
                },
              ]}
            >
              <TextInput
                ref={passwordInputRef}
                accessibilityLabel="Senha"
                value={password}
                onChangeText={(val) => {
                  setPassword(val);
                  if (errorMessage) setErrorMessage(null);
                }}
                editable={!submitting}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => {
                  void handleSubmit();
                }}
                placeholder="Digite sua senha"
                placeholderTextColor={theme.textMuted}
                style={[styles.passwordInput, { color: theme.text }]}
              />
              <Pressable
                onPress={() => setShowPassword((prev) => !prev)}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                style={styles.toggleBtn}
              >
                <Ionicons
                  name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                  size={20}
                  color={theme.textMuted}
                />
              </Pressable>
            </View>

            {errorMessage ? (
              <View
                style={[
                  styles.errorBox,
                  { backgroundColor: theme.dangerBg, borderColor: theme.danger },
                ]}
                accessibilityLiveRegion="polite"
              >
                <Text style={[styles.errorText, { color: theme.danger }]}>
                  {errorMessage}
                </Text>
              </View>
            ) : null}

            <Pressable
              onPress={() => {
                void handleSubmit();
              }}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityState={{ disabled: submitting, busy: submitting }}
              style={({ pressed }) => [
                styles.submitBtn,
                {
                  backgroundColor: theme.primary,
                  opacity: submitting ? 0.65 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {submitting ? (
                <View style={styles.submitRow}>
                  <ActivityIndicator size="small" color={theme.primaryText} />
                  <Text style={[styles.submitBtnText, { color: theme.primaryText }]}>
                    Entrando…
                  </Text>
                </View>
              ) : (
                <Text style={[styles.submitBtnText, { color: theme.primaryText }]}>
                  Entrar
                </Text>
              )}
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    padding: SPACING.lg,
  },
  headerBlock: {
    marginBottom: SPACING.lg,
  },
  badgeIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  title: {
    ...TYPOGRAPHY.pageTitle,
    marginBottom: SPACING.xs,
  },
  subtitle: {
    ...TYPOGRAPHY.body,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: SPACING.md,
  },
  label: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
    marginBottom: 6,
  },
  input: {
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: SPACING.md,
    ...TYPOGRAPHY.body,
  },
  passwordWrap: {
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: SPACING.md,
  },
  passwordInput: {
    flex: 1,
    minHeight: 50,
    ...TYPOGRAPHY.body,
  },
  toggleBtn: {
    minWidth: 48,
    minHeight: 50,
    justifyContent: 'center',
    alignItems: 'center',
  },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: SPACING.sm,
    marginTop: SPACING.md,
  },
  errorText: {
    ...TYPOGRAPHY.caption,
  },
  submitBtn: {
    minHeight: 52,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.lg,
  },
  submitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  submitBtnText: {
    ...TYPOGRAPHY.bodyMedium,
    fontFamily: FONT_FAMILY.bold,
  },
});
