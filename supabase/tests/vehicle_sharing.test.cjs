const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = uuid(1), recipient = uuid(2), outsider = uuid(3), vehicle = uuid(10);
const fix = '20261210000002_vehicle_share_grant_policy.sql';
async function asUser(db, id, fn) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec('set role authenticated');
  try { return await fn(); } finally { await db.exec('reset role; reset request.jwt.claim.sub'); }
}
const grant = (db, role = 'Viewer', by = owner, to = recipient) => db.query(`
  insert into public.vehicle_shares ("vehicleID", shared_by, shared_with, role)
  values ($1,$2,$3,$4) returning *`, [vehicle, by, to, role]);

test('authenticated vehicle-sharing grants, reads, revocation and restoration remain secure', async t => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to anon, authenticated;
      alter default privileges in schema public grant all on tables to authenticated, service_role;
      alter default privileges in schema public grant select on tables to anon;
    `);
    const dir = path.join(__dirname, '../migrations');
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.sql') && n < fix).sort()) {
      await db.exec(fs.readFileSync(path.join(dir, name), 'utf8'));
    }
    await db.exec(`
      insert into auth.users(id) values ('${owner}'),('${recipient}'),('${outsider}'),('${uuid(4)}');
      insert into public.fuel_types(id,code,name) values ('${uuid(20)}','TEST','Test fuel');
      insert into public.vehicles(id,user_id,brand,model,year,fuel_type_id,fuel_efficiency_km_per_liter)
        values ('${vehicle}','${owner}','DEMO','Test car',2026,'${uuid(20)}',12);
    `);
    await t.test('reproduces the previous real owner INSERT recursion', async () => {
      await asUser(db, owner, () => assert.rejects(grant(db), e => e.code === '42P17'));
    });
    await db.exec(fs.readFileSync(path.join(dir, fix), 'utf8'));
    let shareId;
    await t.test('owner grants with returned row for every supported role', async () => {
      for (const role of ['Member','Driver','Operator','Viewer']) {
        await db.query('delete from public.vehicle_shares where "vehicleID"=$1', [vehicle]);
        const result = await asUser(db, owner, () => grant(db, role));
        assert.equal(result.rows[0].role, role);
        assert.equal(result.rows[0].revoked, false);
        shareId = result.rows[0].ShareID;
      }
    });
    await t.test('recipient sees shared vehicle but unrelated account cannot', async () => {
      assert.equal((await asUser(db, recipient, () => db.query('select id from public.vehicles'))).rows.length, 1);
      assert.equal((await asUser(db, outsider, () => db.query('select id from public.vehicles'))).rows.length, 0);
      assert.equal((await asUser(db, outsider, () => db.query('select * from public.vehicle_shares'))).rows.length, 0);
    });
    await t.test('outsider and Viewer cannot grant even with spoofed owner identity', async () => {
      for (const user of [outsider, recipient]) {
        for (const by of [owner, user]) {
          await asUser(db, user, () => assert.rejects(grant(db, 'Driver', by, uuid(4)), e => e.code === '42501'));
        }
      }
    });
    await t.test('duplicates, self-sharing and unsupported roles are rejected', async () => {
      await asUser(db, owner, async () => {
        await assert.rejects(grant(db), e => e.code === '23505');
        await assert.rejects(grant(db, 'Viewer', owner, owner));
        await assert.rejects(grant(db, 'Owner', owner, outsider));
      });
    });
    await t.test('owner revokes immediately and restores the same row with chosen role', async () => {
      await asUser(db, owner, () => db.query('update public.vehicle_shares set revoked=true where "ShareID"=$1 returning *', [shareId]));
      assert.equal((await asUser(db, recipient, () => db.query('select id from public.vehicles'))).rows.length, 0);
      await asUser(db, outsider, () => assert.rejects(db.query('select public.restore_vehicle_share($1,$2,$3)', [vehicle, recipient, 'Driver'])));
      const restored = await asUser(db, owner, () => db.query('select * from public.restore_vehicle_share($1,$2,$3)', [vehicle, recipient, 'Driver']));
      assert.equal(restored.rows[0].ShareID, shareId);
      assert.equal(restored.rows[0].role, 'Driver');
      assert.equal(restored.rows[0].revoked, false);
      assert.equal((await asUser(db, recipient, () => db.query('select id from public.vehicles'))).rows.length, 1);
    });
    await t.test('owner helper is unavailable anonymously and scoped to caller', async () => {
      assert.equal((await db.query("select has_function_privilege('anon','public.is_vehicle_owner(uuid)','execute') as allowed")).rows[0].allowed, false);
      for (const [user, expected] of [[owner,true],[recipient,false],[outsider,false]]) {
        assert.equal((await asUser(db, user, () => db.query('select public.is_vehicle_owner($1) as owned', [vehicle]))).rows[0].owned, expected);
      }
    });
  } finally { await db.close(); }
});
