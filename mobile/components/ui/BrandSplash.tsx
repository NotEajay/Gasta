import { Image, Platform, StyleSheet, View } from 'react-native';
import { GasTaColors } from '@/constants/Theme';

export const brandSplashImage = require('@/assets/images/splash-brand.png');

/** Matches the native launch artwork while the initial session resolves. */
export default function BrandSplash() {
  return <View style={styles.screen} accessible accessibilityRole="progressbar" accessibilityLabel="Starting GasTa">
    <Image source={brandSplashImage} resizeMode="contain" fadeDuration={0} style={styles.logo} />
  </View>;
}

const width = Platform.OS === 'android' ? 192 : 240;
const styles = StyleSheet.create({
  screen: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: GasTaColors.cream },
  logo: { width, height: width / 3 },
});
