const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

test('every migration replays in filename order on an empty Supabase-compatible database', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb,
        created_at timestamptz default now());
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
      alter default privileges in schema public grant all on tables to authenticated, service_role;
      alter default privileges in schema public grant select on tables to anon;
    `);
    const dir = path.join(__dirname, '../migrations');
    const files = fs.readdirSync(dir).filter(name => name.endsWith('.sql')).sort();
    const versions = files.map(name => {
      assert.match(name, /^\d{14}_.+\.sql$/);
      return name.split('_')[0];
    });
    assert.equal(new Set(versions).size, versions.length, 'Migration versions must be unique');
    for (const file of files) {
      try { await db.exec(fs.readFileSync(path.join(dir, file), 'utf8')); }
      catch (error) { throw new Error(`${file}: ${error.message}`, { cause: error }); }
    }
    const result = await db.query(`select
      to_regclass('public.weekly_fuel_budgets') is not null as weekly,
      to_regclass('public.community_fuel_reports') is not null as reports,
      has_function_privilege('anon', 'public.get_admin_users_and_vehicles()', 'execute') as anonymous_admin_read`);
    assert.deepEqual(result.rows[0], { weekly: true, reports: true, anonymous_admin_read: false });
  } finally { await db.close(); }
});
