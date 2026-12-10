# Migration history and clean installations

Twenty early SQL files used short versions such as `001` and `007`. Supabase sorted these before the timestamped initial schema, causing new setup to fail on a missing `fuel_stations` table. They now have unique 14-digit timestamps in dependency order; their SQL content is unchanged. [The rename manifest](../supabase/migration-renames.json) preserves their old and new names.

Profiles/roles precede the application schema. Legacy station, area, operational-history and admin patches follow their dependencies. `supabase/tests/clean_migrations.test.cjs` replays every migration in actual filename order.

For a **new local database**, run `supabase start` and `supabase db reset` using the supported local Supabase runtime. `npm run test:db` supplies an isolated PostgreSQL-compatible replay check without resetting any project.

For an **existing hosted database**, do not replay bootstrap schema, seeds or normalized historical files. The linked project inspected on December 1 had no CLI migration ledger; its schema was applied independently. The security correction is the incremental, transactional `20261201000000_admin_read_security.sql`, applied with `supabase db query --linked --file ...`.

Before adopting CLI migration tracking on an existing project, reconcile its actual schema against the historical files. If another environment has old versions recorded, use the rename manifest to reconcile those entries deliberately. Do not blindly mark an unverified schema migrated or run `db push` over an unbaselined hosted project. Building the app requires neither a production reset nor rewriting its migration history.
