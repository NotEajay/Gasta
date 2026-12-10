import { useFonts } from 'expo-font';
import { useAssets } from 'expo-asset';
import { Platform, View } from 'react-native';
import { DefaultTheme, ThemeProvider } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useRef } from 'react';
import 'react-native-reanimated';

import { AppProviders, RootStack } from '@/components/auth/AuthGate';
import { GasTaColors } from '@/constants/Theme';
import { brandSplashImage } from '@/components/ui/BrandSplash';
import AppAlertHost from '@/components/ui/AppAlertHost';

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  anchor: 'index',
};

void SplashScreen.preventAutoHideAsync().catch(() => {});
if (Platform.OS !== 'web') SplashScreen.setOptions({ fade: true, duration: 250 });

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  const [assets, assetError] = useAssets([brandSplashImage]);
  const splashHidden = useRef(false);
  const bootError = error ?? assetError;
  const onReadyLayout = useCallback(() => {
    if (splashHidden.current) return;
    splashHidden.current = true;
    void SplashScreen.hideAsync().catch(() => {});
  }, []);

  useEffect(() => {
    if (bootError) {
      // Let the error boundary be visible instead of leaving a frozen splash.
      void SplashScreen.hideAsync().catch(() => {});
      throw bootError;
    }
  }, [bootError]);

  // Keep public web pages renderable during static export; native startup
  // waits for the logo so the handoff cannot flash an unloaded image.
  if (!loaded || (Platform.OS !== 'web' && !assets)) return null;

  return <View style={{ flex: 1, backgroundColor: GasTaColors.cream }} onLayout={onReadyLayout}>
    <RootLayoutNav />
  </View>;
}

const GasTaNavigationTheme = {
  ...DefaultTheme,
  dark: false,
  colors: {
    ...DefaultTheme.colors,
    primary: GasTaColors.forest,
    background: GasTaColors.white,
    card: GasTaColors.cream,
    text: GasTaColors.textPrimary,
    border: GasTaColors.glassBorderSubtle,
    notification: GasTaColors.forest,
  },
};

function RootLayoutNav() {
  return (
    <SafeAreaProvider>
      <ThemeProvider value={GasTaNavigationTheme}>
        <StatusBar style="dark" />
        <AppProviders>
          <RootStack />
        </AppProviders>
        <AppAlertHost />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
