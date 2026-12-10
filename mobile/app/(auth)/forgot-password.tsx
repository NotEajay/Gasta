import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import AnimatedPressable from '@/components/auth/AnimatedPressable';
import AuthButton from '@/components/auth/AuthButton';
import BrandWordmark from '@/components/ui/BrandWordmark';
import AuthTextField from '@/components/auth/AuthTextField';
import { AuthBackground } from '@/components/ui/GlassSurface';
import {
  sendPasswordResetCode,
  verifyPasswordResetCode,
  updatePasswordAfterRecovery,
} from '@/lib/auth';
import { GasTaColors, GasTaSpacing } from '@/constants/Theme';
import { useResponsive } from '@/hooks/useResponsive';

type Step = 'request' | 'verify';

export default function ForgotPasswordScreen() {
  const [step, setStep] = useState<Step>('request');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const {
    isDesktop,
    isLandscape,
    formMaxWidth,
    horizontalPadding,
  } = useResponsive();

  const titleSize = 26;
  const subtitleSize = 14;
  const bodySize = 14;
  const labelSize = 15;

  const handleSendCode = async () => {
    setError(null);

    if (!email.trim()) {
      setError('Email address is required.');
      return;
    }

    setLoading(true);
    const result = await sendPasswordResetCode(email);
    setLoading(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setStep('verify');
  };

  const handleResetPassword = async () => {
    setError(null);

    if (!code.trim()) {
      setError('Enter the code from your email.');
      return;
    }

    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);

    const verifyResult = await verifyPasswordResetCode(email, code);
    if (verifyResult.error) {
      setLoading(false);
      setError(verifyResult.error);
      return;
    }

    const updateResult = await updatePasswordAfterRecovery(newPassword);
    setLoading(false);

    if (updateResult.error) {
      setError(updateResult.error);
      return;
    }

    router.replace('/login?mode=signin');
  };

  return (
    <AuthBackground>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.flex}>
          <ScrollView
            bounces={false}
            contentContainerStyle={[
              styles.scrollContent,
              {
                paddingHorizontal: horizontalPadding,
                paddingVertical: isLandscape ? 16 : 28,
                minHeight: isLandscape ? undefined : '100%',
              },
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            <View style={[styles.inner, { maxWidth: formMaxWidth }]}>
              <View
                style={[
                  styles.hero,
                  isLandscape && styles.heroLandscape,
                  isDesktop && styles.heroDesktop,
                ]}>
                <BrandWordmark width={148} />
              </View>

              <View style={styles.card}>
                <View style={styles.header}>
                  <Text accessibilityRole="header" style={[styles.cardTitle, { fontSize: titleSize }]}>
                    {step === 'request' ? 'Reset password' : 'Enter code'}
                  </Text>
                  <Text
                    style={[
                      styles.cardSubtitle,
                      { fontSize: subtitleSize, lineHeight: subtitleSize * 1.6 },
                    ]}>
                    {step === 'request'
                      ? "Enter your email and we'll send you a 6-digit code."
                      : `Enter the code sent to ${email} and choose a new password.`}
                  </Text>
                </View>

                {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.errorText, { fontSize: bodySize }]}>{error}</Text>}

                {step === 'request' ? (
                  <View style={styles.form}>
                    <AuthTextField
                      autoCapitalize="none"
                      autoComplete="email"
                      fontSize={16}
                      keyboardType="email-address"
                      label="Email address"
                      textContentType="emailAddress"
                      value={email}
                      onChangeText={setEmail}
                    />

                    <AuthButton
                      fontSize={labelSize}
                      label="Send Code"
                      loading={loading}
                      onPress={handleSendCode}
                    />
                  </View>
                ) : (
                  <View style={styles.form}>
                    <AuthTextField
                      autoCapitalize="none"
                      fontSize={16}
                      keyboardType="number-pad"
                      label="6-digit code"
                      maxLength={6}
                      value={code}
                      onChangeText={setCode}
                    />

                    <AuthTextField
                      autoComplete="new-password"
                      fontSize={16}
                      label="New password"
                      secureTextEntry
                      textContentType="newPassword"
                      value={newPassword}
                      onChangeText={setNewPassword}
                    />

                    <AuthTextField
                      autoComplete="new-password"
                      fontSize={16}
                      label="Confirm new password"
                      secureTextEntry
                      textContentType="newPassword"
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                    />

                    <AuthButton
                      fontSize={labelSize}
                      label="Reset Password"
                      loading={loading}
                      onPress={handleResetPassword}
                    />

                    <AnimatedPressable
                      accessibilityRole="button"
                      hoverScale={1}
                      pressScale={0.98}
                      style={styles.resendRow}
                      onPress={handleSendCode}>
                      <Text style={[styles.resendText, { fontSize: bodySize }]}>
                        Didn't get a code? Resend
                      </Text>
                    </AnimatedPressable>
                  </View>
                )}
              </View>

              <View style={styles.footer}>
                <AnimatedPressable
                  accessibilityRole="button"
                  hoverScale={1}
                  pressScale={0.98}
                  onPress={() => router.replace('/login?mode=signin')}>
                  <Text style={[styles.footerLink, { fontSize: bodySize }]}>Back to Sign In</Text>
                </AnimatedPressable>
              </View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </AuthBackground>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inner: {
    width: '100%',
    alignSelf: 'center',
  },
  hero: {
    alignItems: 'center',
    marginBottom: 24,
  },
  heroLandscape: {
    marginBottom: GasTaSpacing.md,
  },
  heroDesktop: {
    marginBottom: GasTaSpacing.lg,
  },
  card: { padding: 20, gap: 20, borderRadius: 20, backgroundColor: GasTaColors.white, borderWidth: 1, borderColor: GasTaColors.glassBorderSubtle },
  header: {
    gap: GasTaSpacing.sm,
  },
  cardTitle: {
    color: GasTaColors.textPrimary,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  cardSubtitle: {
    color: GasTaColors.textMuted,
  },
  errorText: { color: GasTaColors.error, backgroundColor: '#FDEDEB', padding: 12, borderRadius: 12, lineHeight: 20 },
  form: {
    gap: 16,
  },
  resendRow: {
    alignSelf: 'center',
    minHeight: 44,
    justifyContent: 'center',
  },
  resendText: {
    color: GasTaColors.forest,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: GasTaSpacing.xl,
    paddingBottom: GasTaSpacing.sm,
  },
  footerLink: {
    color: GasTaColors.forest,
    fontWeight: '700',
  },
});