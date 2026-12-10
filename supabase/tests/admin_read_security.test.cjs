const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const migration = name => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('admin reads reject anonymous, ordinary and developer callers while preserving admin results', async t => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
    `);
    for (const name of ['20240811000001_profiles.sql', '20240811000005_add_profile_role.sql',
      '20240812000000_initial_schema.sql', '20240812000040_admin_users_rpc.sql',
      '20240812000041_admin_user_management.sql']) await db.exec(migration(name));
    await db.exec(`
      insert into auth.users (id, email) values
        ('${uuid(1)}', 'admin@example.test'), ('${uuid(2)}', 'ordinary@example.test'),
        ('${uuid(3)}', 'developer@example.test');
      update public.profiles set role = 'admin' where id = '${uuid(1)}';
      update public.profiles set role = 'developer' where id = '${uuid(3)}';
      insert into public.fuel_types (id, code, name) values ('${uuid(10)}', 'DIESEL', 'Diesel');
      insert into public.vehicles (id, user_id, brand, model, year, fuel_type_id, fuel_efficiency_km_per_liter)
        values ('${uuid(20)}', '${uuid(2)}', 'Test', 'Car', 2026, '${uuid(10)}', 12);
    `);
    await db.exec(migration('20261201000000_admin_read_security.sql'));
    // Repeat application must not alter contracts or re-open privileges.
    await db.exec(migration('20261201000000_admin_read_security.sql'));
    async function as(role, user, callback) {
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ? uuid(user) : '']);
      await db.exec(`set role ${role}`);
      try { return await callback(); } finally { await db.exec('reset role'); }
    }
    const readUsers = () => db.query('select * from public.get_admin_users_and_vehicles()');
    const readVehicles = () => db.query('select * from public.admin_get_user_vehicles($1)', [uuid(2)]);
    for (const [role, user, label] of [['anon', null, 'anonymous'], ['authenticated', null, 'missing identity'],
      ['authenticated', 2, 'ordinary user'], ['authenticated', 3, 'developer']]) {
      await t.test(`${label} cannot read admin data`, () => as(role, user, async () => {
        for (const read of [readUsers, readVehicles]) {
          await assert.rejects(read, error => error.code === '42501');
        }
      }));
    }
    await t.test('admin retains full user list and exact target vehicle', () => as('authenticated', 1, async () => {
      const users = (await readUsers()).rows;
      assert.equal(users.length, 3);
      assert.equal(Number(users.find(row => row.user_id === uuid(2)).vehicle_count), 1);
      const vehicles = (await readVehicles()).rows;
      assert.equal(vehicles.length, 1);
      assert.equal(vehicles[0].id, uuid(20));
      assert.equal(Number(vehicles[0].fuel_efficiency_km_per_liter), 12);
    }));
    await t.test('unknown target returns empty only after admin authorization', () => as('authenticated', 1, async () => {
      assert.equal((await db.query('select * from public.admin_get_user_vehicles($1)', [uuid(99)])).rows.length, 0);
    }));
  } finally { await db.close(); }
});
