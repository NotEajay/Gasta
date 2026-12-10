const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const migration = (name) => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [admin, target, peer, newcomer] = [1, 2, 3, 4].map(uuid);
const [refillOnly, shareOnly, peerVehicle] = [11, 12, 13].map(uuid);
const [voided, active, pendingRefill] = [21, 22, 23].map(uuid);
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;
const deleteRpc = (db, id) => db.query('select public.admin_delete_user(target_user_id => $1)', [id]);

async function setupLegacyDatabase(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated;
  `);
  for (const name of [
    '20240811000001_profiles.sql', '20240811000005_add_profile_role.sql',
    '20240812000000_initial_schema.sql', '20240812000041_admin_user_management.sql',
    '20240812000003_vehicle_last_refill.sql', '20240812000004_saved_trips.sql',
    '20240812000008_vehicle_shares.sql', '20240812000012_vehicle_shares_policies.sql',
    '20240812000013_vehicle_shares_enable_rls.sql', '20240812000014_vehicle_refills.sql',
    '20240812000015_vehicle_refills_policies.sql', '20240812000016_vehicle_refills_cache_sync.sql',
    '20240812000019_vehicle_share_roles.sql', '20240812000020_viewer_read_only.sql',
    '20240812000024_refill_allocations.sql', '20240812000025_refill_allocation_rpcs.sql',
    '20260928000001_monthly_budget_analytics.sql', '20261009000000_vehicle_archive.sql',
    '20261009000001_refill_split_hardening.sql',
  ]) await db.exec(migration(name));

  await db.exec(`
    -- Start with broad client privileges, as on Supabase, not a deny-by-default mock.
    grant select, insert, update on public.profiles to authenticated;
    grant select, update on public.vehicle_shares to authenticated;
    grant select on public.vehicles, public.vehicle_refills, public.refill_allocations to authenticated;
    insert into auth.users (id) values ('${admin}'), ('${target}'), ('${peer}');
    update public.profiles set role = 'admin' where id = '${admin}';
    insert into public.fuel_types (id, code, name) values ('${uuid(31)}', 'gas', 'Gasoline');
    insert into public.vehicles (id, user_id, brand, model, year, fuel_type_id, fuel_efficiency_km_per_liter)
      select id::uuid, owner_id::uuid, 'Test', 'Car', 2025, '${uuid(31)}', 12 from (values
        ('${refillOnly}', '${target}'), ('${shareOnly}', '${target}'), ('${peerVehicle}', '${peer}')
      ) as v(id, owner_id);
    insert into public.vehicle_shares ("vehicleID", shared_by, shared_with, role) values
      ('${shareOnly}', '${target}', '${peer}', 'Operator'),
      ('${peerVehicle}', '${peer}', '${target}', 'Driver');
    insert into public.vehicle_refills (id, vehicle_id, logged_by, paid_by, occurred_at,
      total_amount, price_per_liter, voided_at, voided_by) values
      ('${voided}', '${refillOnly}', '${target}', '${target}', '2026-10-01', 100, 50, '2026-10-02', '${target}'),
      ('${active}', '${peerVehicle}', '${target}', '${peer}', '2026-10-03', 150, 50, null, null),
      ('${pendingRefill}', '${peerVehicle}', '${peer}', '${peer}', '2026-10-04', 100, 50, null, null);
    insert into public.refill_allocations (refill_id, user_id, created_by, amount, status) values
      ('${active}', '${target}', '${peer}', 60, 'accepted'),
      ('${active}', '${peer}', '${target}', 90, 'accepted'),
      ('${pendingRefill}', '${target}', '${peer}', 30, 'pending');
    insert into public.trip_records (user_id, distance_km, mcda_weights, mode_evaluations, recommended_mode_code)
      values ('${target}', 1, '{}', '[]', 'car'), ('${peer}', 2, '{}', '[]', 'car');
    insert into public.saved_trips (user_id, name, distance_km, mcda_weights)
      values ('${target}', 'Home', 1, '{}'), ('${peer}', 'Office', 2, '{}');
    insert into public.fuel_budgets (user_id, year, month, limit_amount)
      values ('${target}', 2026, 10, 100), ('${peer}', 2026, 10, 200);
  `);
}

async function asUser(db, id, fn) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec('set role authenticated');
  try {
    await fn();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub');
  }
}

async function checkAuthorization(db) {
  await asUser(db, peer, async () => {
    assert.deepEqual(await rows(db, `
      select has_column_privilege(current_user, 'public.profiles', 'role', 'INSERT') as can_insert,
             has_column_privilege(current_user, 'public.profiles', 'role', 'UPDATE') as can_update
    `), [{ can_insert: false, can_update: false }]);
    // Prove that this caller can see and edit their own row, just not its role.
    assert.deepEqual(await rows(db, `update public.profiles set full_name = 'Peer'
      where id = auth.uid() returning id, role`), [{ id: peer, role: 'user' }]);
    await assert.rejects(db.query("update public.profiles set role = 'admin' where id = auth.uid()"));
    await assert.rejects(deleteRpc(db, target));
  });
  await asUser(db, admin, async () => {
    await assert.rejects(deleteRpc(db, admin));
    await assert.rejects(deleteRpc(db, uuid(99)));
  });
  assert.deepEqual(await rows(db, 'select id from auth.users order by id'),
    [admin, target, peer].map(id => ({ id })));
}

async function checkRegistryAndSignup(db) {
  const registry = 'gasta_private.refill_participants';
  assert.deepEqual(await rows(db, `select attname, atttypid::regtype::text as type from pg_attribute
    where attrelid = $1::regclass and attnum > 0 and not attisdropped`, [registry]),
  [{ attname: 'id', type: 'uuid' }]);
  const references = await rows(db, `
    select src.relname || '.' || a.attname as source
    from pg_constraint c join pg_class src on src.oid = c.conrelid
    join pg_attribute a on a.attrelid = src.oid and c.conkey = array[a.attnum]
    where c.contype = 'f' and c.confrelid = $1::regclass and src.relnamespace = 'public'::regnamespace
    order by source`, [registry]);
  assert.deepEqual(references.map(r => r.source), [
    'refill_allocations.created_by', 'refill_allocations.user_id', 'vehicle_refills.logged_by',
    'vehicle_refills.paid_by', 'vehicle_refills.voided_by', 'vehicle_shares.shared_by',
  ]);
  await db.query(`insert into auth.users (id, email, raw_user_meta_data)
    values ($1, 'new@example.test', '{"full_name":"New user"}')`, [newcomer]);
  assert.deepEqual(await rows(db, 'select full_name, role from public.profiles where id = $1', [newcomer]),
    [{ full_name: 'New user', role: 'user' }]);
  assert.deepEqual(await rows(db, `select id from ${registry} order by id`),
    [admin, target, peer, newcomer].map(id => ({ id })));
  await asUser(db, admin, () => deleteRpc(db, newcomer));
  assert.deepEqual(await rows(db, `select id from ${registry} order by id`),
    [admin, target, peer].map(id => ({ id })), 'prune only the UUID with no historical references');
}

const personalTotal = (db) => rows(db, `select public.my_accepted_refill_total(p_year => 2026, p_month => 10)::int as total`);
const pendingInbox = (db) => rows(db, 'select refill_id from public.my_pending_refill_allocations()');
const monthlyRows = (db) => rows(db, `select row_kind, actual_spend::int as spend
  from public.monthly_budget_analytics(p_year => 2026, p_month => 10) order by row_kind`);

async function checkDeletedSession(db) {
  // Keep the old subject and authenticated role: only the login row is gone.
  await asUser(db, target, async () => {
    assert.deepEqual(await rows(db, 'select auth.uid() as id'), [{ id: target }]);
    assert.deepEqual(await rows(db, 'select "ShareID" from public.vehicle_shares'), []);
    assert.deepEqual(await rows(db, 'select id from public.refill_allocations'), []);
    assert.deepEqual(await personalTotal(db), [{ total: 0 }]);
    assert.deepEqual(await pendingInbox(db), []);
    assert.deepEqual(await monthlyRows(db), []);
    // RLS may filter the row or explicitly deny the UPDATE. Neither may revoke it.
    const revoke = rows(db, `update public.vehicle_shares set revoked = true
      where "vehicleID" = $1 and shared_with = $2 returning "ShareID"`, [shareOnly, peer]);
    await revoke.then(result => assert.deepEqual(result, []), error => assert.equal(error.code, '42501'));
  });
  await asUser(db, peer, async () => {
    assert.deepEqual(await rows(db, `select role, revoked from public.vehicle_shares
      where "vehicleID" = $1 and shared_with = auth.uid()`, [shareOnly]), [{ role: 'Viewer', revoked: false }]);
    assert.deepEqual(await personalTotal(db), [{ total: 90 }]);
    assert.deepEqual(await monthlyRows(db), [{ row_kind: 'total', spend: 90 }, { row_kind: 'vehicle', spend: 90 }]);
  });
}

async function history(db) {
  return {
    // xmin also detects an UPDATE that changed no values or preserved updated_at.
    refills: await rows(db, 'select r.*, xmin::text as version from public.vehicle_refills r order by id'),
    allocations: await rows(db, 'select * from public.refill_allocations where refill_id = $1 order by id', [active]),
  };
}

for (const route of ['admin_delete_user', 'direct auth.users DELETE']) {
  test(`${route} deletes the login and personal data without rewriting shared history`, async (t) => {
    const db = new PGlite();
    t.after(() => db.close());
    await setupLegacyDatabase(db);
    const before = await history(db);
    if (route === 'direct auth.users DELETE') {
      await db.exec(`alter table public.vehicle_refills drop constraint vehicle_refills_logged_by_fkey,
        add constraint refill_creator_login foreign key (logged_by) references auth.users(id) on delete set null`);
      await assert.rejects(db.query('delete from auth.users where id = $1', [target]));
    }
    await db.exec(migration('20261130000000_account_deletion.sql'));
    await asUser(db, target, async () => {
      assert.deepEqual(await personalTotal(db), [{ total: 60 }]);
      assert.deepEqual(await pendingInbox(db), [{ refill_id: pendingRefill }]);
      assert.deepEqual(await rows(db, `select role from public.vehicle_shares where "vehicleID" = $1`, [shareOnly]),
        [{ role: 'Operator' }]);
      assert.deepEqual(await rows(db, `select status from public.refill_allocations
        where refill_id = $1 and user_id = auth.uid()`, [active]), [{ status: 'accepted' }]);
    });

    if (route === 'admin_delete_user') {
      await checkAuthorization(db);
      await asUser(db, admin, () => deleteRpc(db, target));
    } else {
      assert.deepEqual(await rows(db, 'delete from auth.users where id = $1 returning id', [target]),
        [{ id: target }]);
    }

    for (const table of ['auth.users', 'public.profiles']) {
      assert.deepEqual(await rows(db, `select id from ${table} order by id`), [{ id: admin }, { id: peer }], table);
    }
    for (const table of ['trip_records', 'saved_trips', 'fuel_budgets']) {
      assert.deepEqual(await rows(db, `select user_id from public.${table}`), [{ user_id: peer }], table);
    }
    assert.deepEqual(await rows(db, `select id, user_id, archived_at is not null as archived
      from public.vehicles order by id`), [
      { id: refillOnly, user_id: null, archived: true },
      { id: shareOnly, user_id: null, archived: true },
      { id: peerVehicle, user_id: peer, archived: false },
    ]);
    assert.deepEqual(await rows(db, `select "vehicleID", shared_by, shared_with, role, revoked
      from public.vehicle_shares`), [
      { vehicleID: shareOnly, shared_by: target, shared_with: peer, role: 'Viewer', revoked: false },
    ]);
    assert.deepEqual(await history(db), before);
    assert.deepEqual(await rows(db, `select user_id, created_by, status from public.refill_allocations
      where refill_id = $1`, [pendingRefill]), [{ user_id: target, created_by: peer, status: 'cancelled' }]);
    await checkDeletedSession(db);
    // Use a registered replacement and bypass RLS so only the real audit guard can reject this edit.
    await assert.rejects(db.query('update public.vehicle_refills set logged_by = $1 where id = $2', [peer, active]));
    if (route === 'admin_delete_user') await checkRegistryAndSignup(db);
  });
}
