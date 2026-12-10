const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const migration = fs.readFileSync(path.join(__dirname,'../migrations/20261210000001_quarantine_development_doe.sql'),'utf8');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
test('DOE quarantine is exact, reversible, private, and repeatable; official data survives', async()=>{
 const db=new PGlite();
 try {
  await db.exec(`create role anon;create role authenticated;create schema gasta_private;
   create table public.regions(id uuid primary key,code text);
   create table public.oil_companies(id uuid primary key,slug text);
   create table public.fuel_types(id uuid primary key,code text);
   create table public.fuel_price_bulletins(id uuid primary key,bulletin_date date,notes text,source_pdf_url text);
   create table public.fuel_prices(id uuid primary key,bulletin_id uuid references public.fuel_price_bulletins(id),region_id uuid,oil_company_id uuid,fuel_type_id uuid,price_per_liter numeric,area_name text);
   insert into public.regions values('${id(1)}','NCR');
   insert into public.oil_companies values('${id(2)}','petron');
   insert into public.fuel_types values('${id(3)}','RON_91');
   insert into public.fuel_price_bulletins values
    ('${id(10)}','2026-08-05','Dev sample — current week',null),
    ('${id(11)}','2026-07-29','Dev sample — prior week for trend',null),
    ('${id(12)}','2026-12-01','DOE official','https://doe.gov.ph/official.pdf'),
    ('${id(13)}','2026-08-05','Dev sample — current week','https://doe.gov.ph/official.pdf');`);
  for(const [n,b,price,area] of [[20,10,58.5,''],[21,11,57.7,''],[22,12,58.5,''],[23,13,58.5,''],[24,10,99,''],[25,10,58.5,'Naga']]) {
   await db.query('insert into public.fuel_prices values($1,$2,$3,$4,$5,$6,$7)',[id(n),id(b),id(1),id(2),id(3),price,area]);
  }
  const originals=(await db.query('select * from public.fuel_prices where id in($1,$2) order by id',[id(20),id(21)])).rows;
  await db.exec(migration);
  assert.deepEqual((await db.query('select id from public.fuel_prices order by id')).rows.map(r=>r.id),[22,23,24,25].map(id));
  const archive=(await db.query("select row_data from gasta_private.development_doe_archive where source_table='fuel_prices' order by row_id")).rows.map(r=>r.row_data);
  assert.deepEqual(archive, originals.map(r=>({...r,price_per_liter:Number(r.price_per_liter)})));
  assert.equal((await db.query("select * from public.fuel_price_bulletins where id=$1",[id(11)])).rows.length,0);
  assert.equal((await db.query("select * from public.fuel_price_bulletins where id=$1",[id(10)])).rows.length,1); // has legitimate unmatched rows
  await db.exec(migration);
  assert.equal((await db.query('select * from gasta_private.development_doe_archive')).rows.length,3);
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from gasta_private.development_doe_archive'));
  await db.exec('reset role');
  await db.exec(`insert into public.fuel_price_bulletins select (jsonb_populate_record(null::public.fuel_price_bulletins,row_data)).* from gasta_private.development_doe_archive where source_table='fuel_price_bulletins';
    insert into public.fuel_prices select (jsonb_populate_record(null::public.fuel_prices,row_data)).* from gasta_private.development_doe_archive where source_table='fuel_prices';`);
  assert.equal((await db.query('select * from public.fuel_prices')).rows.length,6);
 } finally {await db.close();}
});
