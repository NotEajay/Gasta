# GasTa — contributor guide

Read [the current project context](../docs/PROJECT_CONTEXT.md). User instructions and approved changes take precedence over older scope notes.

## Application

- One TypeScript Expo / React Native app supplies Android, iOS and static web; no separate Next.js app.
- Five tabs: Home, Prices, Trip, Vehicles, Budget. Profile opens from the header.
- Preserve the established navy / blue / cream / lime branding, fuel colors and existing functionality.
- Read the installed Expo SDK documentation before native/navigation changes. Current SDK: 58.
- Never commit environment files, signing keys or server-only Supabase / Google credentials.

## Functional contracts

- DOE: five regions, seven fuels; area/regional estimates are never exact branch pump prices.
- Community: three independent confirmations within ±₱0.50/L; conflicts above ₱1/L require review. Only verified reports within seven days of observation and before a newer effective DOE week for the same region/fuel inform authoritative prices. Expired reports remain in history.
- Maps start near the selected area, preserve loaded stations and cluster when zoomed out. Bounded Google discovery is not an exhaustive national census.
- Trip SAW has exactly two cost criteria: fuel cost and time; inverted min-max normalization, full stored evaluations, initial weights 0.6 / 0.4.
- Preserve verified-community / DOE automatic prices and explicit vehicle/manual choices. Show provenance; exclude unsupported fares instead of treating them as free.
- Templates and history are separate. Done clears the next trip's inputs and stale async responses.
- Catalog model references may have unknown specifications; never guess a year, RON or km/L. User vehicle fields remain required. Google-selected report stations retain exact Place IDs and must not overwrite official directory metadata.
- Vehicle sharing roles and refill writes remain protected by database policies/RPCs.
- Weekly/monthly budgets are independent. Actual spending uses accepted, non-voided refill shares; trip estimates are separate. Failed reads are unavailable, not zero.
- Admin RPCs enforce authorization internally; hidden menus are not security. Admin user/vehicle data is unavailable to ordinary and developer callers.
- Fuel news is active again by user instruction on December 2. Keep the Philippine Star feed, safe publisher links and per-user mobile alert dismissal; keep core dashboard actions responsive and separate news from authoritative DOE prices.

## Connectivity and database

- The testing release is online-first. Auth sessions persist; price caches are in-memory. Durable offline prices and queued template/history sync are planned, not completed or advertised.
- Preserve actionable network errors, retries and unsaved drafts where applicable.
- Migrations have unique 14-digit timestamps and pass complete filename-order replay. Old names are mapped in supabase/migration-renames.json.
- Fresh local databases may use supabase db reset. Existing hosted projects receive reviewed incremental patches only; never reset or replay their bootstrap data.

## Checks

- mobile/: npm run typecheck; node --test tests/*.test.cjs
- root: npm run test:db (isolated access-control, accounting and clean-install checks)
- etl/: python -m pytest -q; dry runs do not update prices
- Exports do not replace actual native build/install checks.
