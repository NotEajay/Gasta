const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { harness } = require('./componentHarness.cjs');
const root = path.resolve(__dirname, '..');

function splash(platform = 'ios') {
  const calls = [];
  let fonts = false, assets;
  const h = harness(path.join(root, 'app/_layout.tsx'), {
    'expo-font': { useFonts: () => [fonts, null] },
    'expo-asset': { useAssets: () => [assets, null] },
    'expo-router': { DefaultTheme: { colors: {} }, ThemeProvider: 'ThemeProvider' },
    '@/constants/Theme': { GasTaColors: { cream: '#F5F6F7' } },
    '@/components/ui/BrandSplash': { brandSplashImage: 'brand-logo' },
    'expo-splash-screen': {
      preventAutoHideAsync: async () => { calls.push('prevent'); },
      setOptions: options => calls.push(options),
      hideAsync: async () => { calls.push('hide'); },
    },
    'react-native-reanimated': {},
  }, platform);
  return { h, calls, fontsReady() { fonts = true; }, assetsReady() { assets = [{}]; } };
}

test('native launch waits for fonts, logo and first layout, then hides once without a timer', async () => {
  const s = splash();await s.h.flush({});assert.equal(s.h.tree, null);
  s.fontsReady();await s.h.flush({});assert.equal(s.h.tree, null);
  s.assetsReady();await s.h.flush({});assert(s.h.tree);
  assert.equal(s.calls.filter(call => call === 'hide').length, 0);
  s.h.tree.props.onLayout();s.h.tree.props.onLayout();
  assert.equal(s.calls.filter(call => call === 'hide').length, 1);
  s.h.unmount();
});
test('public web layout mounts without awaiting the native splash asset', async () => {
  const s = splash('web');s.fontsReady();await s.h.flush({});
  assert(s.h.tree);assert(!s.calls.some(call => typeof call === 'object'));
  s.h.unmount();
});
