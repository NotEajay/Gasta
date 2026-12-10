# GasTa — fuel prices and trip cost optimization

Philippine fuel-price monitoring, station reporting, trip comparisons, vehicles/refill sharing and personal fuel budgets. The current Expo app supplies Android, iOS and static web from mobile/; it has five main tabs and a header profile menu. The dashboard also shows Philippine Star fuel news, with safe publisher links and independently refreshed updates.

See [current project context](docs/PROJECT_CONTEXT.md) for supported behavior, price sources, verification, fare limits and the online-first test-release scope.

## Development

Install Node.js 22+ and run npm install at the root. Configure the public Supabase/Maps values in mobile/.env, then run npm start --prefix mobile. Use the [mobile guide](mobile/README.md) for app setup and the [ETL guide](etl/README.md) for DOE ingestion.

Fresh local database setup requires a supported Supabase runtime: supabase start followed by supabase db reset. Historical migration filenames were normalized without changing their SQL; see [migration history](docs/MIGRATION_HISTORY.md). Existing hosted projects receive incremental patches only, never a bootstrap replay or reset.

## Verification and testing build

- npm run typecheck --prefix mobile
- node --test mobile/tests/*.test.cjs
- npm run test:db
- From etl/: python -m pytest -q
- node scripts/build-android-local.mjs builds a testing APK in an isolated temporary project when Android Studio/SDK are installed.

EAS cloud builds require access to the configured eajay project and its public preview environment values. Local builds preserve that project identity. Android testing APKs use a testing signature; production/store builds must retain the established signing credentials. Actual device login, permissions, maps and multi-user flows still require installation tests.

Audit evidence and follow-up results are in reports/. Server-only Supabase and Google keys belong in ETL/Edge Function configuration, never the client build.

The corrected December 2 testing build is version 1.0.5 (Android build 6), available
at `artifacts/gasta-internal-android-arm64-v1.0.5.apk`; the unversioned APK path also
contains this version. It updates the prior testing APK with the same signature.
Version 1.0.4 is withdrawn because its JavaScript bundle retained older screens.
The local build helper now isolates Metro's cache and verifies bundled sources
and packaged bytes before publishing an APK.
See [the original device-test report](reports/device-test-fixes-2026-12-01/device-test-fixes.html) and [the current UI/release evidence](reports/android-ui-fixes-2026-12-01)
for the native icon, foreground permission, Near me, dashboard loading and live
Places/Routes checks.
