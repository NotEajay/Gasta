const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const migration = name => fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8');
test('expanded catalog preserves existing specifications, is repeatable, and keeps user-vehicle requirements', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$select null::uuid$$; create role anon; create role authenticated;`);
    for (const name of ['20240812000000_initial_schema.sql', '20240812000001_seed_reference_data.sql', '20240812000002_seed_dev_fuel_data.sql']) await db.exec(migration(name));
    const original = (await db.query('select * from public.vehicle_catalog order by id')).rows;
    const sql = migration('20261201000002_expand_vehicle_catalog.sql');
    await db.exec(sql); await db.exec(sql);
    const after = (await db.query('select * from public.vehicle_catalog order by id')).rows;
    assert.equal(after.length, original.length + 218);
    for (const before of original) {
      const row = after.find(row => row.id === before.id);
      for (const key of Object.keys(before)) assert.deepEqual(row[key], before[key], key);
    }
    const additions = after.filter(row => row.source_url);
    assert(additions.every(row => row.year === null && row.fuel_type_id === null && row.fuel_efficiency_km_per_liter === null && row.source_url.startsWith('https://')));
    const required = (await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='vehicles' and is_nullable='NO'")).rows.map(row => row.column_name);
    for (const key of ['brand', 'model', 'year', 'fuel_type_id', 'fuel_efficiency_km_per_liter']) assert(required.includes(key));
    await db.exec('grant select,insert,update,delete on public.vehicle_catalog to authenticated;set role authenticated');
    assert.equal((await db.query('select * from public.vehicle_catalog')).rows.length, after.length);
    await assert.rejects(() => db.query("insert into public.vehicle_catalog(brand,model) values('Fake','Unreviewed')"), /row-level security/);
    assert.equal((await db.query("update public.vehicle_catalog set brand='Fake' returning id")).rows.length, 0);
  } finally { await db.close(); }
});
