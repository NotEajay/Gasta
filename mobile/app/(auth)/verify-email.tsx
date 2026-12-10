import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import AnimatedPressable from '@/components/auth/AnimatedPressable';
import AuthButton from '@/components/auth/AuthButton';
import BrandWordmark from '@/components/ui/BrandWordmark';
import { AuthBackground } from '@/components/ui/GlassSurface';
import { useAuth } from '@/context/AuthProvider';
import { goToSignIn } from '@/lib/navigation';
import { GasTaColors, GasTaSpacing } from '@/constants/Theme';
import { useResponsive } from '@/hooks/useResponsive';

export default function VerifyEmailScreen() {
  const { email: emailParam } = useLocalSearchParams<{ email?: string }>();
  const { resendVerification } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const {
    isLandscape,
    formMaxWidth,
    horizontalPadding,
  } = useResponsive();

  const email = typeof emailParam === 'string' ? emailParam : '';
  const titleSize = 26;
  const subtitleSize = 14;
  const bodySize = 14;
  const labelSize = 15;

  const handleResend = async () => {
    if (!email) {
      setError('Missing email address. Go back and sign up again.');
      return;
    }

    setLoading(true);
    setError(null);
    setMessage(null);

    const result = await resendVerification(email);
    setLoading(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setMessage('Verification email sent. Check your inbox.');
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
              <View style={styles.hero}><BrandWordmark width={148} /></View>
              <View style={styles.card}>
                <View style={styles.header}>
                  <Text accessibilityRole="header" style={[styles.cardTitle, { fontSize: titleSize }]}>Verify your email</Text>
                  <Text
                    style={[
                      styles.cardSubtitle,
                      { fontSize: subtitleSize, lineHeight: subtitleSize * 1.6 },
                    ]}>
                    {email
                      ? `We sent a verification link to ${email}. Open the link in your email, then come back and sign in.`
                      : 'We sent a verification link to your email. Open the link, then come back and sign in.'}
                  </Text>
                </View>

                {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.errorText, { fontSize: bodySize }]}>{error}</Text>}
                {message && (
                  <Text style={[styles.successText, { fontSize: bodySize }]}>{message}</Text>
                )}

                <View style={styles.form}>
                  <AuthButton
                    disabled={!email}
                    fontSize={labelSize}
                    label="Resend verification email"
                    loading={loading}
                    onPress={handleResend}
                  />

                  <AnimatedPressable
                    accessibilityRole="button"
                    hoverScale={1}
                    pressScale={0.98}
                    style={styles.backRow}
                    onPress={goToSignIn}>
                    <Text style={[styles.backText, { fontSize: bodySize }]}>← Back to Sign In</Text>
                  </AnimatedPressable>
                </View>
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
  hero: { alignItems: 'center', marginBottom: 24 },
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
  form: {
    gap: 16,
  },
  backRow: {
    alignSelf: 'center',
    minHeight: 44,
    justifyContent: 'center',
  },
  backText: {
    color: GasTaColors.forest,
    fontWeight: '600',
  },
  errorText: { color: GasTaColors.error, backgroundColor: '#FDEDEB', padding: 12, borderRadius: 12, lineHeight: 20 },
  successText: {
    color: GasTaColors.forest,
    fontWeight: '600',
  },
});
