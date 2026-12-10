const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('release prebuild preserves the WorkManager database reflection constructor', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8')).expo;
  const build = config.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties');
  assert(build, 'The fix must survive local and EAS native generation');
  const rule = build[1].android.extraProguardRules;
  assert.match(rule, /-keep class androidx\.work\.impl\.WorkDatabase_Impl\s*\{\s*public <init>\(\);\s*\}/);
  assert(!rule.includes('class **'), 'Keep the workaround specific to the reflected class');
  assert.equal(build[1].android.enableMinifyInReleaseBuilds, undefined, 'Preserve the release optimizer');
  const packages = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
  assert(packages.dependencies['expo-build-properties']);
});

test('Android SDK receives its own key while preserving the browser display key', () => {
  const config = require('../app.config.js');
  const names = ['EXPO_PUBLIC_GOOGLE_MAPS_API_KEY', 'EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY = 'browser-key';
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY = 'android-key';
    const result = config({ config: { plugins: ['expo-router'] } });
    assert.equal(result.plugins.find(p => Array.isArray(p) && p[0] === 'react-native-maps')[1].androidGoogleMapsApiKey, 'android-key');
    assert.equal(process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY, 'browser-key');
    assert(result.plugins.includes('expo-router'));
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});
