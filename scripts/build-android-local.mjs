#!/usr/bin/env node
// Build an internal-testing APK without changing the source tree or EAS project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyBundledSources } from './verify-android-bundle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'mobile');
const required = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_GOOGLE_MAPS_API_KEY', 'EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY', 'EXPO_PUBLIC_SITE_URL'];
const publicEnv = {};
for (const filename of ['.env', '.env.local']) {
  const file = path.join(source, filename);
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*(EXPO_PUBLIC_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if (/^["']/.test(value) && value.at(-1) === value[0]) value = value.slice(1, -1);
    publicEnv[match[1]] = value;
  }
}
for (const name of new Set([...Object.keys(publicEnv), ...required])) {
  if (process.env[name] !== undefined) publicEnv[name] = process.env[name];
}
const missing = required.filter(name => !publicEnv[name]?.trim());
if (missing.length) throw new Error(`Missing public build configuration: ${missing.join(', ')}`);
for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SITE_URL']) {
  if (!['http:', 'https:'].includes(new URL(publicEnv[name]).protocol)) throw new Error(`Invalid ${name}`);
}
if (Object.keys(publicEnv).some(name => /SERVICE_ROLE|SECRET|PRIVATE/i.test(name))) {
  throw new Error('Server secrets must not be included in public build configuration.');
}
const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Library/Android/sdk');
const studioJava = '/Applications/Android Studio.app/Contents/jbr/Contents/Home';
const java = process.env.JAVA_HOME || (fs.existsSync(studioJava) ? studioJava : null);
if (!fs.existsSync(sdk)) throw new Error('Set ANDROID_HOME to an installed Android SDK.');
if (!java) throw new Error('Set JAVA_HOME to a supported JDK (Android Studio includes one).');
if (!fs.existsSync(path.join(source, 'node_modules/expo/bin/cli'))) throw new Error('Install mobile dependencies first.');

const build = fs.mkdtempSync(path.join(os.tmpdir(), 'gasta-android-'));
const excluded = new Set(['node_modules', '.expo', 'android', 'ios', 'dist', 'web-build', 'tests', '.git']);
fs.cpSync(source, build, { recursive: true, filter: file => {
  const first = path.relative(source, file).split(path.sep)[0];
  return !excluded.has(first) && !first.startsWith('.env');
} });
fs.symlinkSync(path.join(source, 'node_modules'), path.join(build, 'node_modules'), 'dir');
// Expo export:embed disables --reset-cache under CI. Give each snapshot its own
// transform cache as well, so a shared expo-router entry cannot reuse old routes.
const metroConfig = path.join(build, 'metro.config.js');
let baseMetro = "require('expo/metro-config').getDefaultConfig(__dirname)";
if (fs.existsSync(metroConfig)) {
  fs.renameSync(metroConfig, path.join(build, 'metro.config.source.cjs'));
  baseMetro = "require('./metro.config.source.cjs')";
}
fs.writeFileSync(metroConfig, `const path = require('node:path');
const { FileStore } = require('metro-cache');
const config = ${baseMetro};
config.cacheVersion = __dirname;
config.cacheStores = [new FileStore({ root: path.join(__dirname, '.metro-cache') })];
module.exports = config;
`);
fs.writeFileSync(path.join(build, '.env'), Object.entries(publicEnv)
  .map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
const env = { ...process.env, ...publicEnv, CI: '1', NODE_ENV: 'production',
  JAVA_HOME: java, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Build step failed (${path.basename(command)}, exit ${result.status}). Temporary project: ${build}`);
}
console.log(`Isolated Android project: ${build}`);
run(process.execPath, [path.join(source, 'node_modules/expo/bin/cli'), 'prebuild',
  '--platform', 'android', '--no-install'], build);
// Shared node_modules can otherwise retain an Expo Router context from an older
// temporary project. Always rebuild Metro's graph for this source snapshot.
const gradleFile = path.join(build, 'android/app/build.gradle');
fs.writeFileSync(gradleFile, fs.readFileSync(gradleFile, 'utf8')
  .replace('bundleCommand = "export:embed"', 'bundleCommand = "export:embed"\n    extraPackagerArgs = ["--reset-cache"]'));
if (process.argv.includes('--prepare-only')) process.exit(0);
run(path.join(build, 'android/gradlew'), [':app:assembleRelease', '--no-daemon', '--max-workers=2',
  '-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m',
  `-PreactNativeArchitectures=${process.env.GASTA_ANDROID_ARCHITECTURES || 'arm64-v8a'}`], path.join(build, 'android'));
const apk = path.join(build, 'android/app/build/outputs/apk/release/app-release.apk');
const sourceMap = JSON.parse(fs.readFileSync(path.join(build,
  'android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map'), 'utf8'));
console.log(`Verified ${verifyBundledSources(sourceMap, build)} bundled app sources.`);
const packagedBundle = spawnSync('unzip', ['-p', apk, 'assets/index.android.bundle'],
  { maxBuffer: 64 * 1024 * 1024 });
const generatedBundle = fs.readFileSync(path.join(build,
  'android/app/build/generated/assets/react/release/index.android.bundle'));
if (packagedBundle.status !== 0 || !packagedBundle.stdout.equals(generatedBundle)) {
  throw new Error('APK does not contain the verified generated bundle. Refusing to publish.');
}
const output = path.join(root, 'artifacts/gasta-internal-android-arm64.apk');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.copyFileSync(apk, output);
const version = JSON.parse(fs.readFileSync(path.join(build, 'app.json'), 'utf8')).expo.version;
const versionedOutput = path.join(root, `artifacts/gasta-internal-android-arm64-v${version}.apk`);
fs.copyFileSync(apk, versionedOutput);
console.log(`Internal-testing APK: ${output}`);
console.log(`Versioned APK: ${versionedOutput}`);
console.log('Uses the template testing signature. Use the established signing credentials for store releases.');
