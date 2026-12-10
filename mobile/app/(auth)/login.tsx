import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import AnimatedPressable from '@/components/auth/AnimatedPressable';
import AuthButton from '@/components/auth/AuthButton';
import AuthTextField from '@/components/auth/AuthTextField';
import BrandWordmark from '@/components/ui/BrandWordmark';
import { AuthBackground } from '@/components/ui/GlassSurface';
import { useAuth } from '@/context/AuthProvider';
import { validateSignInForm, validateSignUpForm } from '@/lib/auth';
import { goHome, goToVerifyEmail } from '@/lib/navigation';
import { GasTaColors, GasTaRadius, GasTaSpacing } from '@/constants/Theme';
import { useResponsive } from '@/hooks/useResponsive';

type AuthMode = 'signin' | 'signup';

export default function AuthScreen() {
  const { mode: modeParam, error: errorParam } = useLocalSearchParams<{
    mode?: string;
    error?: string;
  }>();
  const { signIn, signUp, signInWithGoogle } = useAuth();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(
    typeof errorParam === 'string' ? errorParam : null
  );
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  const {
    isDesktop,
    isLandscape,
    formMaxWidth,
    horizontalPadding,
  } = useResponsive();

  useEffect(() => {
    if (modeParam === 'signin' || modeParam === 'signup') {
      setMode(modeParam);
    }
  }, [modeParam]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location) {
      return;
    }

    const code = new URLSearchParams(window.location.search).get('code');
    if (code) {
      router.replace(`/auth/callback?code=${encodeURIComponent(code)}`);
    }
  }, [router]);

  const isSignIn = mode === 'signin';
  const titleSize = 26;
  const subtitleSize = 14;
  const labelSize = 15;
  const bodySize = 14;

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
  };

  const handleSubmit = async () => {
    setError(null);

    if (isSignIn) {
      const validationError = validateSignInForm({ email, password });
      if (validationError) {
        setError(validationError);
        return;
      }

      setLoading(true);
      const result = await signIn(email, password);
      setLoading(false);

      if (result.error) {
        if (result.error.includes('verify your email')) {
          goToVerifyEmail(email.trim());
          return;
        }

        setError(result.error);
        return;
      }

      goHome();
      return;
    }

    const validationError = validateSignUpForm({
      fullName,
      email,
      password,
      confirmPassword,
    });

    if (validationError) {
      setError(validationError);
      return;
    }

    setLoading(true);
    const result = await signUp(email, password, fullName);
    setLoading(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    if (result.needsVerification) {
      goToVerifyEmail(email.trim());
      return;
    }

    goHome();
  };

  const handleGoogleAuth = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      const result = await signInWithGoogle();

      if (result.error) {
        setError(result.error);
        return;
      }

      if (result.pendingRedirect) {
        return;
      }

      if (result.session) {
        goHome();
        return;
      }

      // Session may land via onAuthStateChange a moment after the browser closes.
      goHome();
    } finally {
      setGoogleLoading(false);
    }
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
                paddingHorizontal: isDesktop ? horizontalPadding : 20,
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
                <View style={styles.toggleRow}>
                  <AnimatedPressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSignIn }}
                    hoverScale={1.01}
                    pressScale={0.98}
                    style={[styles.toggle, isSignIn && styles.toggleActive]}
                    onPress={() => switchMode('signin')}>
                    <Text
                      style={[
                        styles.toggleText,
                        { fontSize: labelSize },
                        isSignIn && styles.toggleTextActive,
                      ]}>
                      Sign In
                    </Text>
                  </AnimatedPressable>
                  <AnimatedPressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: !isSignIn }}
                    hoverScale={1.01}
                    pressScale={0.98}
                    style={[styles.toggle, !isSignIn && styles.toggleActive]}
                    onPress={() => switchMode('signup')}>
                    <Text
                      style={[
                        styles.toggleText,
                        { fontSize: labelSize },
                        !isSignIn && styles.toggleTextActive,
                      ]}>
                      Sign Up
                    </Text>
                  </AnimatedPressable>
                </View>

                <View style={styles.header}>
                  <Text accessibilityRole="header" style={[styles.cardTitle, { fontSize: titleSize }]}>
                    {isSignIn ? 'Welcome back' : 'Create account'}
                  </Text>
                  <Text
                    style={[
                      styles.cardSubtitle,
                      { fontSize: subtitleSize, lineHeight: subtitleSize * 1.6 },
                    ]}>
                    {isSignIn
                      ? 'Track fuel prices and optimize every trip.'
                      : 'Start making smarter, lower-cost travel choices.'}
                  </Text>
                </View>

                {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.errorText, { fontSize: bodySize }]}>{error}</Text>}

                <View style={styles.form}>
                  {!isSignIn && (
                    <AuthTextField
                      autoCapitalize="words"
                      autoComplete="name"
                      fontSize={16}
                      label="Full name"
                      textContentType="name"
                      value={fullName}
                      onChangeText={setFullName}
                    />
                  )}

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

                  <AuthTextField
                    autoComplete={isSignIn ? 'password' : 'new-password'}
                    fontSize={16}
                    label="Password"
                    secureTextEntry
                    textContentType={isSignIn ? 'password' : 'newPassword'}
                    value={password}
                    onChangeText={setPassword}
                  />

                  {!isSignIn && (
                    <AuthTextField
                      autoComplete="new-password"
                      fontSize={16}
                      label="Confirm password"
                      secureTextEntry
                      textContentType="newPassword"
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                    />
                  )}

                  {!isSignIn ? <Text style={styles.passwordHint}>Use at least 8 characters for your password.</Text> : null}
                  {isSignIn && (
                    <AnimatedPressable
                      accessibilityRole="button"
                      hoverScale={1}
                      pressScale={0.98}
                      style={styles.forgotRow}
                      onPress={() => router.push('/(auth)/forgot-password')}>
                      <Text style={[styles.forgotText, { fontSize: bodySize }]}>
                        Forgot password?
                      </Text>
                    </AnimatedPressable>
                  )}

                  <AuthButton
                    disabled={googleLoading}
                    fontSize={labelSize}
                    label={isSignIn ? 'Sign In' : 'Create Account'}
                    loading={loading}
                    onPress={handleSubmit}
                  />

                  <View style={styles.dividerRow}>
                    <View style={styles.dividerLine} />
                    <Text style={[styles.dividerText, { fontSize: bodySize - 1 }]}>or</Text>
                    <View style={styles.dividerLine} />
                  </View>

                  <AuthButton
                    disabled={loading}
                    fontSize={labelSize}
                    icon="logo-google"
                    label={isSignIn ? 'Continue with Google' : 'Sign up with Google'}
                    loading={googleLoading}
                    variant="secondary"
                    onPress={handleGoogleAuth}
                  />
                </View>
              </View>

              <View style={styles.footer}>
                <Text style={[styles.footerText, { fontSize: bodySize }]}>
                  {isSignIn ? "Don't have an account? " : 'Already have an account? '}
                </Text>
                <AnimatedPressable
                  accessibilityRole="button"
                  hoverScale={1}
                  pressScale={0.98}
                  style={styles.footerAction}
                  onPress={() => switchMode(isSignIn ? 'signup' : 'signin')}>
                  <Text style={[styles.footerLink, { fontSize: bodySize }]}>
                    {isSignIn ? 'Sign Up' : 'Sign In'}
                  </Text>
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
  card: {
    padding: 20,
    gap: 20,
    borderRadius: 20,
    backgroundColor: GasTaColors.white,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
  },
  toggleRow: {
    flexDirection: 'row',
    backgroundColor: GasTaColors.cream,
    borderRadius: GasTaRadius.sm,
    padding: 5,
    gap: 6,
    borderWidth: 1,
    borderColor: GasTaColors.glassBorderSubtle,
  },
  toggle: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 9,
    alignItems: 'center',
  },
  toggleActive: {
    backgroundColor: GasTaColors.forestDark,
  },
  toggleText: {
    color: GasTaColors.textSoft,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  toggleTextActive: {
    color: GasTaColors.white,
    fontWeight: '700',
  },
  header: {
    gap: GasTaSpacing.sm,
    marginTop: GasTaSpacing.xs,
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
  form: { gap: 16 },
  passwordHint: { color: GasTaColors.textMuted, fontSize: 12, lineHeight: 18, marginTop: -4 },
  forgotRow: {
    alignSelf: 'flex-end',
    minHeight: 44,
    justifyContent: 'center',
    marginTop: -8,
    marginBottom: -8,
  },
  forgotText: {
    color: GasTaColors.forest,
    fontWeight: '600',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: GasTaSpacing.md,
    marginVertical: GasTaSpacing.xs,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: GasTaColors.glassBorderSubtle,
  },
  dividerText: {
    color: GasTaColors.textSoft,
    fontWeight: '500',
    textTransform: 'lowercase',
    letterSpacing: 0.3,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginTop: 16,
    paddingBottom: GasTaSpacing.sm,
    gap: GasTaSpacing.xs,
  },
  footerAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  footerText: {
    color: GasTaColors.textMuted,
  },
  footerLink: {
    color: GasTaColors.forest,
    fontWeight: '700',
  },
});
