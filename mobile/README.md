# GasTa! Mobile

Android app for **GasTa!** — a transportation cost decision support system for fuel price monitoring and trip optimization in the Philippines.

## Stack

- **TypeScript** — domain types for fuel records, vehicles, and SAW trip evaluation
- **React Native + Expo** (managed) — Android target
- **Expo Router** — file-based navigation (five main tabs; profile in the header)
- **Supabase** — Postgres, Auth, RLS

## Prerequisites

- Node.js 22+ (current local validation uses Node 24)
- Android Studio emulator or physical Android device
- [Supabase CLI](https://supabase.com/docs/guides/cli) for local database

## Setup

```bash
# From repo root — start local Supabase and apply schema
supabase start
supabase db reset

# Mobile app
cd mobile
cp .env.example .env
# Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY
npm install
npm run android
```

## Environment variables

| Variable | Description |
|----------|-------------|
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/public key (safe for client) |
| `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` | Browser/WebView map display key |
| `EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY` | Android SDK key authorized for the package and signing certificate |
| `EXPO_PUBLIC_SITE_URL` | HTTPS OAuth bridge / map origin |

Google service requests run in authenticated Supabase Edge Functions. Configure
`GOOGLE_PLACES_API_KEY` for Places API (New), `GOOGLE_ROUTES_API_KEY` for Routes API,
and `GOOGLE_GEOCODING_API_KEY` for Geocoding API in Supabase secrets. These server
keys must not use browser referrer or Android package restrictions and must never
be added to `EXPO_PUBLIC_*` variables. The Routes key uses `computeRoutes`; older
deployments without it retain the legacy Directions endpoint and dedicated
`GOOGLE_DIRECTIONS_API_KEY` / shared `GOOGLE_MAPS_API_KEY` fallback.

On the first signed-in native visit, GasTa requests foreground location access.
An existing refusal is respected; Near me remains an explicit retry. Recent
positions are reused, GPS waits are bounded, and manual area selection remains
available. The dashboard loads independently of GPS and refreshes its prices
when a usable location arrives.

## Project layout

```
app/(tabs)/
  home.tsx       Dashboard
  prices/        Fuel Price Monitoring
  trip/          Trip Cost Optimizer
  vehicles.tsx   Module 3 — Vehicle Profile Management
  budget.tsx     Module 4 — Fuel Budget Planner
components/      Reusable UI (ModuleScreen placeholder, Themed, etc.)
constants/       DOE regions, fuel types, transport modes, SAW defaults
lib/
  supabase.ts    Typed Supabase client
  mcda.ts        Weighted-sum SAW engine (2 criteria)
types/           Domain + database types
```

## SAW (Trip Cost Optimizer)

Two cost-type criteria — lower raw value is better:

1. Fuel cost (verified-community / DOE automatic price or an explicit vehicle/manual choice)
2. Travel time

Normalization: inverted min-max `(max - x) / (max - min)`. User weights must sum to 1. Full per-mode breakdown is stored in `trip_records.mode_evaluations`.

Default weights: fuel 0.6, time 0.4 (`constants/mcda.ts`).

## Fuel data source

**Official price baseline:** DOE weekly bulletins (loaded via `etl/`). No live or
intra-week official pricing. Fresh verified community observations provide
station-specific prices alongside that baseline.

**Trip optimizer:** preserve automatic fresh verified-community / DOE prices and explicit vehicle/refill/manual choices. Every comparison identifies its selected price source.

- **Regions:** NCR, North Luzon, South Luzon, Visayas, Mindanao
- **Fuel types:** RON 91/95/97/100, Diesel, Diesel Plus, Kerosene

View stations opens a calm Google map near the selected/user area. Loaded stations
are clustered when zoomed out, and exploration adds results across the Philippines.
Google discovery is bounded, rather than an exhaustive national station census.
It does not request GPS permission. Zoom in and use **Search this area** to find
Google branches anywhere in the country; **Near me** retains foreground nearby
search. Some directory records lack coordinates and remain available in List.
Plan trip resolves the real user location on demand, never the browsing center.
The List tab opens All locations and preserves search and Selected area filters,
including when location or Google Maps is unavailable.
Google provides locations; displayed prices come from DOE and verified reports.
Google branches match reports only by an existing exact Place ID, never names.
Fresh verified registered stations also appear at their saved coordinates.
Nationwide pins and All locations rows resolve each station's own area/region
against that region's latest DOE bulletin, falling back from a matching area to
its regional quote. Unknown geography or missing regional prices stay unpriced;
the currently selected area's price is never copied across the country.
Station directory rows show the price beside each branch.
Fresh verified community reports override the matching station's DOE estimate
for seven days after verification. DOE fallbacks stay labeled with their
reference area or region. In Selected area, a missing area quote can
fall back to the same brand and fuel in the latest regional DOE bulletin. Open directories
recheck verified prices every minute and support pull-to-refresh.

## Personal fuel budgets

Budget opens in **Monthly** mode. Choose Monthly or Weekly in the overview or
budget editor. Select **Weekly** to set an independent limit
for a Monday–Sunday week, move between weeks, and review its spending, remaining
budget, alert threshold, logged travel, and vehicle breakdown. Weekly periods use
UTC refill dates, matching the existing monthly accounting convention.

Both periods count only the user's **accepted shares of non-voided refills**.
Pending requests and trip estimates remain separate. Monthly limits and Home's
monthly budget summary retain their existing accounting. Fuel history supports
six months or six weeks, with comparisons of completed periods and links back
to the selected overview. Canceling an edit restores the original period.
Weekly records use `weekly_fuel_budgets` and the caller-scoped
`weekly_budget_analytics` RPC, introduced in migration
`20261130000001_weekly_fuel_budgets.sql` after the account-deletion migration.

## Scripts

```bash
npm start       # Expo dev server
npm run android # Launch on Android emulator/device
```

## Related

- Spec: [../docs/PROJECT_CONTEXT.md](../docs/PROJECT_CONTEXT.md)
- Schema: `../supabase/migrations/`
- ETL pipeline: `../etl/`
- Contributor guide: [AGENTS.md](./AGENTS.md)

## Testing build and connectivity

The internal-testing release is online-first. Durable offline prices and queued trip/template sync remain future work; auth sessions persist. See the current [project context](../docs/PROJECT_CONTEXT.md).

From the repository root, `node scripts/build-android-local.mjs` creates an isolated Android project and builds an arm64 testing APK under `artifacts/`. Android Studio/JDK and Android SDK are required. Source files and the EAS project are preserved. The generated APK uses a testing signature; store releases must retain the established signing identity.

Local builds isolate Metro's transform cache because shared dependencies can retain an Expo Router context from an older temporary project, and Expo skips cache resets in CI mode. Before publishing an APK, the helper checks bundled first-party sources against the build snapshot, requires the current dashboard/news modules, and checks the packaged bundle against the verified generated bundle. Both versioned and latest APK paths are written only after these checks pass.

For EAS, the configured project owner must grant the current account access. Set the five EXPO_PUBLIC values from mobile/.env in the EAS preview environment; ignored local .env files are not automatically included in cloud jobs. Never upload ETL/service-role keys.

Both package manifests use targeted overrides for patched glob, minimatch, uuid, diff and ts-deepmerge tooling dependencies. Revalidate Expo/EAS, tests and native prebuild when updating these overrides. Do not use an automatic forced SDK downgrade to address advisory output.

## Android release startup fixes

The managed build configuration retains the no-argument constructor of WorkManager's generated WorkDatabase_Impl, required by the currently resolved Room 2.5 runtime during optimized startup. The keep rule is narrowly scoped and emitted by expo-build-properties; shrinking remains enabled. Remove this workaround only after upgrading the affected native dependency and testing an installed optimized build.

React Native supplies a global window object without browser location/localStorage. Auth startup, the entry route and OAuth callbacks explicitly gate browser APIs on Platform.OS; keep the native-window regression tests.

Standalone Android maps require Maps SDK for Android and an Android-authorized key. Keep the WebView/browser key separate. Package com.gasta.app and each signing certificate must be permitted by the Android key. The local testing signature and EAS/store signatures can differ; configure the actual certificate used for each distributed build.
