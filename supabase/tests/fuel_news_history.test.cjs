const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

test('fuel-news history upgrade preserves legacy callers, metadata, retention and write permissions', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create function public.is_developer_or_admin() returns boolean language sql as $$ select false $$;`);
    for (const name of ['20240812000042_etl_run_history.sql',
      '20261106000000_doe_etl_run_history_retention.sql',
      '20261106000001_doe_etl_region_results.sql',
      '20261211000000_fuel_news_run_history.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', name), 'utf8'));
    }
    await db.exec('set role service_role');
    const save = (workflow, i, metadata = false) => db.query(`select (public.save_doe_etl_run(
      $1,'success',$2::timestamptz,$2::timestamptz,'test',$3,1,0,0,0,0,null,null
      ${metadata ? ",null,123,'master'" : ''})).*`,
      [workflow, `2026-12-11T00:${String(i).padStart(2, '0')}:00Z`, `${workflow}-${i}`]);
    for (const workflow of ['weekly', 'pending-retry', 'fuel-news']) {
      for (let i = 0; i < 12; i++) await save(workflow, i, true);
    }
    const counts = (await db.query('select workflow,count(*)::int n from public.doe_etl_runs group by workflow')).rows;
    assert.equal(counts.length, 3);
    assert(counts.every(row => row.n === 10));
    const before = (await save('fuel-news', 11)).rows[0];
    assert.equal(Number(before.github_run_number), 123);
    assert.equal(before.github_branch, 'master');
    assert.equal((await db.query("select count(*)::int n from public.doe_etl_runs where workflow='fuel-news'")).rows[0].n, 10);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`reset role; set role ${role}`);
      await assert.rejects(save('fuel-news', 12), /permission denied/);
    }
  } finally { await db.close(); }
});
