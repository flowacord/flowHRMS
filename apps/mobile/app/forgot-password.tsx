import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { forgotPasswordSchema, newPassword, parseSignInIdentifier, PASSWORD_RULE } from '@flowhrms/validation';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { FieldHint } from '@/components/ui/FieldError';
import { supabase } from '@/lib/supabase';
import { LEGAL_URLS } from '@/lib/legal';
import { passwordResetService } from '@/lib/api-service';

type Step = 'ask' | 'email-sent' | 'ask-admin' | 'code' | 'done';

/** The website's words (app/(auth)/forgot-password/ForgotPasswordForm.tsx). */
export const ASK_ADMIN = "Ask your company's admin or HR to send you a reset link on WhatsApp.";
const IDENTIFIER_INVALID = 'Enter a valid email address or mobile number.';

/**
 * Forgot password, with an email or a mobile number — the same as the
 * website's page:
 *
 * - An email: Supabase emails a reset link that opens the website's reset
 *   page. The reply is the same whether or not the address has an account.
 * - A mobile number (POST /api/v1/auth/forgot-password): with SMS reset on,
 *   a 6-digit code may be on its way and is typed here with a new password
 *   (POST /api/v1/auth/reset-with-code); with it off, the person is told to
 *   ask their admin or HR for a link on WhatsApp. The server answers the
 *   same way for numbers that exist and numbers that don't.
 *
 * Reachable without signing in (app/_layout.tsx lets this screen through).
 */
export default function ForgotPasswordScreen() {
  const t = getTheme(useColorScheme());
  const router = useRouter();
  const [step, setStep] = useState<Step>('ask');
  const [identifier, setIdentifier] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const back = () => (router.canGoBack() ? router.back() : router.replace('/login' as never));

  async function sendEmail(email: string) {
    // An address that can never receive mail (people with no email are given
    // one inside Supabase) gets the same answer, and no request.
    if (!email.endsWith('.invalid')) {
      const { error: failed } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: LEGAL_URLS.passwordReset,
      });
      if (failed && /rate|limit|too many/i.test(failed.message)) {
        setError('Too many attempts. Wait a few minutes before asking again.');
        return;
      }
      if (failed && /network|fetch/i.test(failed.message)) {
        setError('Unable to connect. Check your internet connection.');
        return;
      }
    }
    // Always the same outcome: never confirm whether an account exists.
    setStep('email-sent');
  }

  async function ask() {
    setError(null);
    const parsed = parseSignInIdentifier(identifier);
    if (parsed.kind === 'invalid') return setError(IDENTIFIER_INVALID);
    if (parsed.kind === 'email') {
      const checked = forgotPasswordSchema.safeParse({ email: parsed.email });
      if (!checked.success) return setError(checked.error.issues[0]?.message ?? IDENTIFIER_INVALID);
    }
    setBusy(true);
    try {
      const res = await passwordResetService.forgotPassword(identifier.trim());
      if (!res.ok) {
        setError(res.fieldErrors?.identifier ?? res.error);
        return;
      }
      if (res.next === 'email') {
        if (parsed.kind === 'email') await sendEmail(parsed.email);
        return;
      }
      setStep(res.next === 'code' ? 'code' : 'ask-admin');
    } finally {
      setBusy(false);
    }
  }

  const passwordProblem = password.length > 0 ? newPassword.safeParse(password).error?.issues[0]?.message : undefined;
  const confirmProblem = confirm.length > 0 && confirm !== password ? "The two passwords don't match." : undefined;
  const codeReady = /^\d{6}$/.test(code.trim()) && !passwordProblem && password.length > 0 && confirm === password;

  async function finish() {
    setError(null);
    setBusy(true);
    const res = await passwordResetService.resetWithCode({ identifier: identifier.trim(), code: code.trim(), password });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setStep('done');
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: t.colors.surfaceCanvasWarm }]} edges={['top', 'left', 'right', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <TouchableOpacity onPress={back} style={styles.backRow} accessibilityRole="button" accessibilityLabel="Back to sign in">
            <ArrowLeft size={18} color={t.colors.textSecondary} />
            <Text style={[t.typography.label, { color: t.colors.textSecondary }]}>Sign in</Text>
          </TouchableOpacity>

          <Text style={[t.typography.h2, { color: t.colors.textPrimary, marginBottom: 6 }]}>Forgot password</Text>

          {step === 'ask' && (
            <View>
              <Text style={[t.typography.caption, { color: t.colors.textSecondary, marginBottom: 16 }]}>
                Enter the email or mobile number you sign in with.
              </Text>
              <Input
                label="Email or mobile number"
                value={identifier}
                onChangeText={(v) => {
                  setIdentifier(v);
                  setError(null);
                }}
                placeholder="name@company.com or 98765 43210"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="username"
                textContentType="username"
                error={error ?? undefined}
              />
              <Button variant="primary" size="lg" loading={busy} disabled={!identifier.trim()} onPress={ask}>
                Continue
              </Button>
            </View>
          )}

          {step === 'email-sent' && (
            <Alert tone="success">
              If that address has a FlowHRMS account, a reset link is on its way. It opens the FlowHRMS website.
            </Alert>
          )}

          {step === 'ask-admin' && <Alert tone="info">{ASK_ADMIN}</Alert>}

          {step === 'code' && (
            <View>
              <Alert tone="info" style={{ marginBottom: 16 }}>
                If that number has a FlowHRMS account, a 6-digit code is on its way. It works for 10 minutes.
              </Alert>
              {error ? (
                <Text style={[t.typography.captionSemibold, { color: t.colors.status.error.fg, marginBottom: 8 }]} accessibilityLiveRegion="polite">
                  {error}
                </Text>
              ) : null}
              <Input
                label="6-digit code"
                value={code}
                onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                keyboardType="number-pad"
                autoComplete="sms-otp"
                textContentType="oneTimeCode"
                maxLength={6}
              />
              <Input
                label="New password"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoComplete="new-password"
                textContentType="newPassword"
                error={passwordProblem}
              />
              <FieldHint text={PASSWORD_RULE} style={{ marginTop: -14, marginBottom: 14 }} />
              <Input
                label="Confirm password"
                value={confirm}
                onChangeText={setConfirm}
                secureTextEntry
                autoComplete="new-password"
                textContentType="newPassword"
                error={confirmProblem}
              />
              <Button variant="primary" size="lg" loading={busy} disabled={!codeReady} onPress={finish}>
                Save new password
              </Button>
            </View>
          )}

          {step === 'done' && (
            <View>
              <Alert tone="success" style={{ marginBottom: 16 }}>
                Your password is changed.
              </Alert>
              <Button variant="primary" size="lg" onPress={() => router.replace('/login' as never)}>
                Sign in
              </Button>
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
  content: { padding: 24, paddingBottom: 48, width: '100%', maxWidth: 480, alignSelf: 'center' },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 20, alignSelf: 'flex-start' },
});
