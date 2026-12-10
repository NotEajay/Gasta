const fs = require('node:fs'), path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const migration = name => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, caller, outsider] = [1, 2, 3].map(id);
const car = id(10), fuel = id(11);
async function asUser(db, uid, callback) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
  await db.exec('set role authenticated');
  try { return await callback(); }
  finally { await db.exec('reset role; reset request.jwt.claim.sub'); }
}
async function setup(db) {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated, anon;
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
    '20261009000001_refill_split_hardening.sql', '20261130000000_account_deletion.sql',
  ]) await db.exec(migration(name));
  await db.exec(`
    grant select on public.vehicles, public.vehicle_refills, public.refill_allocations, public.vehicle_shares to authenticated;
    insert into auth.users (id) values ('${owner}'), ('${caller}'), ('${outsider}');
    insert into public.fuel_types (id, code, name) values ('${fuel}', 'gas', 'Gasoline');
    insert into public.vehicles (id, user_id, brand, model, year, fuel_type_id, fuel_efficiency_km_per_liter)
      values ('${car}', '${owner}', 'Test', 'Car', 2026, '${fuel}', 12);
    insert into public.vehicle_shares ("vehicleID", shared_by, shared_with, role)
      values ('${car}', '${owner}', '${caller}', 'Driver');
    insert into public.fuel_budgets (user_id, year, month, limit_amount)
      values ('${caller}', 2026, 11, 3000), ('${caller}', 2026, 12, 4000);
  `);
  // Actual refill date controls spending, not the allocation's creation/acceptance date.
  for (const [index, occurred, amount, status, voided] of [
    [21, '2026-11-29T23:59:59Z', 10, 'accepted', false],
    [22, '2026-11-30T00:00:00Z', 20, 'accepted', false],
    [23, '2026-12-06T23:59:59Z', 30, 'accepted', false],
    [24, '2026-12-07T00:00:00Z', 40, 'accepted', false],
    [25, '2026-12-02T00:00:00Z', 50, 'pending', false],
    [26, '2026-12-03T00:00:00Z', 60, 'rejected', false],
    [27, '2026-12-04T00:00:00Z', 70, 'accepted', true],
  ]) {
    await db.query(`insert into public.vehicle_refills
      (id, vehicle_id, total_amount, price_per_liter, liters, logged_by, paid_by, occurred_at, voided_at)
      values ($1, $2, 100, 10, 10, $3, $3, $4, $5)`, [id(index), car, owner, occurred, voided ? occurred : null]);
    await db.query(`insert into public.refill_allocations (refill_id, user_id, created_by, amount, status)
      values ($1, $2, $3, $4, $5)`, [id(index), caller, owner, amount, status]);
  }
  // An unrelated user's accepted amount must never enter the caller's totals.
  await db.query(`insert into public.refill_allocations (refill_id, user_id, created_by, amount, status)
    values ($1, $2, $3, 75, 'accepted')`, [id(22), owner, owner]);
  for (const [uid, vehicle, created, distance, cost] of [
    [caller, car, '2026-11-30T00:00:00Z', 10, 100],
    [caller, null, '2026-12-06T23:59:59Z', 20, 200],
    [caller, car, '2026-12-07T00:00:00Z', 40, 400],
    [owner, car, '2026-12-01T00:00:00Z', 999, 9999],
  ]) {
    await db.query(`insert into public.trip_records
      (user_id, vehicle_id, created_at, distance_km, mcda_weights, mode_evaluations, recommended_mode_code)
      values ($1,$2,$3,$4,'{}',$5,'OWN_VEHICLE')`, [uid, vehicle, created, distance,
        JSON.stringify([{ modeCode: 'OWN_VEHICLE', raw: { fuelCost: cost } }])]);
  }
}
const weekly = async (db, date = '2026-11-30') => (await db.query('select * from public.weekly_budget_analytics($1)', [date])).rows;

test('weekly migration preserves monthly contracts and enforces private, accurate weekly budgets', async t => {
  const db = new PGlite();
  try {
    await setup(db);
    const monthlyBefore = await asUser(db, caller, async () => (await db.query('select * from public.monthly_budget_analytics(2026,11)')).rows);
    await db.exec(migration('20261130000001_weekly_fuel_budgets.sql'));
    await t.test('migration leaves monthly rows and monthly analytics unchanged', async () => {
      const monthlyAfter = await asUser(db, caller, async () => (await db.query('select * from public.monthly_budget_analytics(2026,11)')).rows);
      assert.deepEqual(monthlyAfter, monthlyBefore);
      const limits = (await db.query('select limit_amount from public.fuel_budgets order by month')).rows;
      assert.deepEqual(limits.map(r => Number(r.limit_amount)), [3000,4000]);
    });
    await t.test('accepted caller shares only, half-open UTC boundaries, unassigned trips and proportional litres', async () => {
      await asUser(db, caller, async () => {
        // Session timezone must not shift a weekly accounting boundary.
        await db.exec("set timezone = 'Asia/Manila'");
        const result = await weekly(db);
        const total = result.find(r => r.row_kind === 'total'), vehicle = result.find(r => r.row_kind === 'vehicle');
        assert.equal(Number(total.actual_spend), 50);
        assert.equal(Number(total.relevant_refill_count), 2);
        assert.equal(Number(total.known_attributed_liters), 5);
        assert.equal(Number(total.logged_trip_count), 2);
        assert.equal(Number(total.logged_distance_km), 30);
        assert.equal(Number(total.estimated_trip_cost), 300);
        assert.equal(Number(vehicle.logged_trip_count), 1);
        assert.equal(Number(vehicle.actual_spend), 50);
        assert.equal(Number((await weekly(db, '2026-12-07')).find(r => r.row_kind === 'total').actual_spend), 40);
        assert.equal(Number((await weekly(db, '2027-01-04')).find(r => r.row_kind === 'total').actual_spend), 0);
        await db.exec("set timezone = 'UTC'");
      });
    });
    await t.test('weekly limits are independent, unique per Monday, and protected by RLS', async () => {
      await asUser(db, caller, async () => {
        await db.query('insert into public.weekly_fuel_budgets(user_id,week_start,limit_amount) values ($1,$2,500)', [caller,'2026-11-30']);
        await assert.rejects(db.query('insert into public.weekly_fuel_budgets(user_id,week_start,limit_amount) values ($1,$2,600)', [caller,'2026-11-30']));
        await assert.rejects(db.query('insert into public.weekly_fuel_budgets(user_id,week_start,limit_amount) values ($1,$2,600)', [owner,'2026-12-07']));
        for (const [date, amount, threshold] of [['2026-12-01',100,80],['2026-12-07',0,80],['2026-12-07',100,101],['2026-12-07','NaN',80]]) {
          await assert.rejects(db.query('insert into public.weekly_fuel_budgets(user_id,week_start,limit_amount,alert_threshold_percent) values ($1,$2,$3,$4)', [caller,date,amount,threshold]));
        }
        assert.equal((await db.query('update public.weekly_fuel_budgets set limit_amount=650 returning id')).rows.length, 1);
      });
      await asUser(db, outsider, async () => {
        assert.equal((await db.query('select * from public.weekly_fuel_budgets')).rows.length, 0);
        assert.equal((await db.query('delete from public.weekly_fuel_budgets returning id')).rows.length, 0);
        assert.equal((await db.query('update public.weekly_fuel_budgets set limit_amount=1 returning id')).rows.length, 0);
        assert.equal(Number((await weekly(db)).find(r => r.row_kind === 'total').actual_spend), 0);
      });
    });
    await t.test('revoked collaborator retains own accepted-spending history even without refill SELECT access', async () => {
      await db.query('update public.vehicle_shares set revoked=true where shared_with=$1', [caller]);
      await asUser(db, caller, async () => {
        assert.equal((await db.query('select * from public.vehicle_refills')).rows.length, 0);
        const total = (await weekly(db)).find(r => r.row_kind === 'total');
        assert.equal(Number(total.actual_spend), 50);
        assert.equal(Number(total.logged_trip_count), 2);
      });
    });
    await t.test('weekly removal preserves monthly limits and recorded refills', async () => {
      await asUser(db, caller, async () => {
        assert.equal((await db.query('delete from public.weekly_fuel_budgets returning id')).rows.length, 1);
        assert.equal(Number((await weekly(db)).find(r => r.row_kind === 'total').actual_spend), 50);
      });
      assert.equal((await db.query('select * from public.fuel_budgets')).rows.length, 2);
    });
    await t.test('malformed/non-Monday inputs and anonymous reads are rejected', async () => {
      await asUser(db, caller, async () => {
        for (const date of [null,'2026-12-01','1900-01-01']) await assert.rejects(weekly(db,date));
      });
      await db.exec('set role anon');
      try {
        await assert.rejects(weekly(db));
        await assert.rejects(db.query('select * from public.weekly_fuel_budgets'));
      } finally { await db.exec('reset role'); }
    });
    await t.test('deleted account JWT cannot read retained accepted expenses; weekly limits cascade', async () => {
      await asUser(db, caller, () => db.query('insert into public.weekly_fuel_budgets(user_id,week_start,limit_amount) values ($1,$2,500)', [caller,'2026-11-30']));
      await db.query('delete from auth.users where id=$1', [caller]);
      assert.equal((await db.query('select * from public.weekly_fuel_budgets')).rows.length, 0);
      await asUser(db, caller, async () => {
        assert.deepEqual(await weekly(db), []);
        await assert.rejects(db.query('insert into public.weekly_fuel_budgets(user_id,week_start,limit_amount) values ($1,$2,500)', [caller,'2026-11-30']));
      });
    });
  } finally { await db.close(); }
});

test('final regression: weekly/monthly selected-vehicle estimates and accepted-only actual responsibility', async t => {
  const db = new PGlite();
  try {
    await setup(db);
    await db.exec(migration('20261130000001_weekly_fuel_budgets.sql'));
    await db.exec(migration('20261210000000_selected_trip_budget_estimates.sql'));
    await db.exec('delete from public.trip_records');
    const own = (fuelCost, vehicleId) => ({ modeCode: 'OWN_VEHICLE', vehicleId, raw: { fuelCost } });
    const totals = async () => asUser(db, caller, async () => {
      const month = (await db.query('select * from public.monthly_budget_analytics(2026,12)')).rows;
      const week = await weekly(db, '2026-12-07');
      return [month, week];
    });
    const add = async (evaluations, vehicle = car, recommended = 'OWN_VEHICLE', uid = caller) => db.query(`
      insert into public.trip_records (user_id,vehicle_id,created_at,distance_km,mcda_weights,mode_evaluations,recommended_mode_code)
      values ($1,$2,'2026-12-08T10:00:00Z',10,'{}',$3,$4)`, [uid,vehicle,JSON.stringify(evaluations),recommended]);
    let expected = 0;
    for (const [name, evaluations, vehicle, mode, contribution] of [
      ['single legacy own vehicle', [own(100)], car, 'OWN_VEHICLE', 100],
      ['multiple alternatives count selected vehicle only', [own(100,id(99)), own(140,car)], car, 'OWN_VEHICLE', 140],
      ['reversed array order keeps selected cost', [own(140,car), own(100,id(99))], car, 'OWN_VEHICLE', 140],
      ['manual vehicle with saved alternatives', [own(80,''),own(140,car)], null,'OWN_VEHICLE',80],
      ['commuting recommendation does not count private alternatives', [own(200,car)], null,'COMMUTING',0],
      ['ride hailing recommendation does not count private alternatives', [own(200,car)], null,'RIDE_HAILING',0],
      ['unmatched vehicle excluded', [own(999,id(99))], car,'OWN_VEHICLE',0],
      ['ambiguous legacy alternatives excluded', [own(999),own(888)], car,'OWN_VEHICLE',0],
      ['malformed evaluation array excluded', {},car,'OWN_VEHICLE',0],
      ['negative cost excluded', [own(-50,car)],car,'OWN_VEHICLE',0],
      ['duplicate selected entries excluded', [own(100,car),own(140,car)],car,'OWN_VEHICLE',0],
    ]) await t.test(name, async () => {
      await add(evaluations,vehicle,mode); expected += contribution;
      for (const rows of await totals()) {
        const total=rows.find(r=>r.row_kind==='total');
        assert.equal(Number(total.estimated_trip_cost),expected);
        assert.ok([40, 70].includes(Number(total.actual_spend)));
      }
    });
    await t.test('accepted allocations only; pending/rejected/cancelled/voided refills excluded in both periods', async () => {
      // Dec 7-13 already has one accepted PHP40 share. Add each non-counting state.
      for (const [i,status,voided] of [[60,'pending',false],[61,'rejected',false],[62,'cancelled',false],[63,'accepted',true]]) {
        await db.query(`insert into public.vehicle_refills(id,vehicle_id,total_amount,price_per_liter,logged_by,paid_by,occurred_at,voided_at)
          values($1,$2,500,65,$3,$3,'2026-12-08', $4)`,[id(i),car,owner,voided?'2026-12-08':null]);
        await db.query(`insert into public.refill_allocations(refill_id,user_id,created_by,amount,status)
          values($1,$2,$3,500,$4)`,[id(i),caller,owner,status]);
      }
      const [month,week]=await totals();
      assert.equal(Number(month.find(r=>r.row_kind==='total').actual_spend),70);
      assert.equal(Number(week.find(r=>r.row_kind==='total').actual_spend),40);
      for(const rows of [month,week]) assert.equal(Number(rows.find(r=>r.row_kind==='total').estimated_trip_cost),expected);
    });
    await t.test('shared vehicle owner trips never leak into collaborator estimates and revocation preserves own history', async () => {
      await add([own(9999,car)],car,'OWN_VEHICLE',owner);
      await db.query('update public.vehicle_shares set revoked=true where shared_with=$1',[caller]);
      for (const rows of await totals()) assert.equal(Number(rows.find(r=>r.row_kind==='total').estimated_trip_cost),expected);
      await asUser(db,outsider,async()=>assert.equal(Number((await weekly(db,'2026-12-07')).find(r=>r.row_kind==='total').estimated_trip_cost),0));
    });
    await t.test('deleted-account guards and private helper permissions remain enforced',async()=>{
      await asUser(db,caller,()=>assert.rejects(db.query(`select gasta_private.selected_trip_fuel_cost('[]',null,'OWN_VEHICLE')`)));
      await db.query('delete from auth.users where id=$1',[caller]);
      await asUser(db,caller,async()=>{
        assert.deepEqual(await weekly(db,'2026-12-07'),[]);
        assert.deepEqual((await db.query('select * from public.monthly_budget_analytics(2026,12)')).rows,[]);
      });
    });
  } finally { await db.close(); }
});
