const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs');
const {PGlite}=require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const root=require('path').join(__dirname,'../migrations/');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
test('community reports: actual migrated SQL, isolated database',async t=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to authenticated;`);
 for(const name of ['20240812000000_initial_schema.sql','20240812000001_seed_reference_data.sql','20240812000005_community_fuel_stations.sql','20240812000029_region_scoped_stations.sql','20260928000000_delete_community_fuel_report.sql','20261008000000_community_reports_historical_read.sql','20261009000002_official_station_directory.sql','20261111000001_multi_brand_station_identity.sql','20261201000001_community_report_expiry.sql','20261201000003_google_report_station_identity.sql','20261211000001_community_review.sql','20261214000001_price_disputes.sql'])await db.exec(fs.readFileSync(root+name,'utf8'));
 await db.exec(`grant select on public.fuel_prices,public.fuel_price_bulletins,public.community_fuel_reports,public.community_fuel_report_confirmations,public.fuel_stations,public.regions,public.fuel_types,public.oil_companies to authenticated;
 insert into auth.users(id) values('${id(1)}'),('${id(2)}'),('${id(3)}'),('${id(4)}');
 insert into public.oil_companies(id,name,slug) values('${id(10)}','Audit Oil','audit-oil');`);
 const region=(await db.query("select id from public.regions where code='NCR'")).rows[0].id;
 const fuel=(await db.query("select id from public.fuel_types where code='DIESEL'")).rows[0].id;
 const as=async(n,fn)=>{await db.query("select set_config('request.jwt.claim.sub',$1,false)",[n?id(n):'']);await db.exec('set role authenticated');try{return await fn()}finally{await db.exec('reset role')}};
 const submit=price=>db.query('select public.submit_community_fuel_report($1,$2,$3) as id',[station,fuel,price]);
 const confirm=(report,price)=>db.query('select public.confirm_community_fuel_report($1,$2)',[report,price]);
 let station,report,conflict,other;
 await t.test('create exact station then pending report',async()=>{station=(await as(1,()=>db.query('select public.create_fuel_station($1,$2,$3,$4,$5,$6,$7) as id',['Audit Station',id(10),region,14.6,121,'Audit Address',null]))).rows[0].id;report=(await as(1,()=>submit(65))).rows[0].id;assert.equal((await db.query('select status from public.community_fuel_reports where id=$1',[report])).rows[0].status,'pending')});
 await t.test('author cannot confirm own report',()=>as(1,()=>assert.rejects(()=>confirm(report,65),/Authors cannot/)));
 await t.test('outside ±0.50 rejected; boundary accepted',async()=>{await as(2,()=>assert.rejects(()=>confirm(report,65.51),/within/));await as(2,()=>confirm(report,65.50))});
 await t.test('duplicate user cannot confirm twice',()=>as(2,()=>assert.rejects(()=>confirm(report,65),/duplicate key/)));
 await t.test('two independent confirmations remain pending',async()=>{await as(3,()=>confirm(report,64.50));assert.equal((await db.query('select status from public.community_fuel_reports where id=$1',[report])).rows[0].status,'pending')});
 await t.test('third independent confirmation verifies and enters fresh view',async()=>{await as(4,()=>confirm(report,65));const r=(await db.query('select status,confirmation_count from public.community_fuel_reports where id=$1',[report])).rows[0];assert.equal(r.status,'verified');assert.equal(r.confirmation_count,3);assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[report])).rows.length,1)});
 await t.test('verified report cannot be deleted by author',()=>as(1,()=>assert.rejects(()=>db.query('select public.delete_community_fuel_report($1)',[report]),/pending/i)));
 await t.test('older than seven days excluded from fresh prices',async()=>{await db.query("update public.community_fuel_reports set verified_at=now()-interval '8 days' where id=$1",[report]);assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[report])).rows.length,0)});
 await t.test('old observation cannot be made fresh by a late verification',async()=>{
  await db.query("update public.community_fuel_reports set created_at=now()-interval '8 days',verified_at=now() where id=$1",[report]);
  assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[report])).rows.length,0);
 });
 await t.test('expired pending observations cannot be confirmed or block new prices',async()=>{
  const old=(await as(1,()=>submit(65))).rows[0].id;
  await db.query("update public.community_fuel_reports set created_at=now()-interval '8 days' where id=$1",[old]);
  await as(2,()=>assert.rejects(()=>confirm(old,65),/expired/));
  const next=(await as(1,()=>submit(80))).rows[0].id;
  assert.equal((await db.query('select status from public.community_fuel_reports where id=$1',[next])).rows[0].status,'pending');
  await as(1,()=>db.query('select public.delete_community_fuel_report($1)',[next]));
 });
 await t.test('new effective DOE week supersedes same region/fuel only; same-week rerun does not',async()=>{
  await db.query("update public.community_fuel_reports set created_at=now()-interval '2 days',verified_at=now() where id=$1",[report]);
  const original=(await db.query('select public.community_report_expires_at(r) as expiry from public.community_fuel_reports r where id=$1',[report])).rows[0].expiry;
  const add=async(n,days,reg=region,ft=fuel)=>{
   const bulletin=(await db.query("insert into public.fuel_price_bulletins(id,bulletin_date,source_pdf_url) values($1,(now() at time zone 'Asia/Manila')::date + $2::int,'https://doe.gov.ph/audit.pdf') on conflict(bulletin_date) do update set source_pdf_url=excluded.source_pdf_url returning id",[id(n),days])).rows[0].id;
   await db.query('insert into public.fuel_prices(bulletin_id,region_id,oil_company_id,fuel_type_id,price_per_liter) values($1,$2,$3,$4,65)',[bulletin,reg,id(10),ft]);
  };
  await add(100,-3); // same/older week, newly re-imported
  await add(101,1); // future bulletin must not prematurely expire observations
  const otherRegion=(await db.query("select id from public.regions where code<>'NCR' limit 1")).rows[0].id;
  const otherFuel=(await db.query("select id from public.fuel_types where code<>'DIESEL' limit 1")).rows[0].id;
  await add(102,0,otherRegion); await add(103,0,region,otherFuel);
  assert.equal(String((await db.query('select public.community_report_expires_at(r) as expiry from public.community_fuel_reports r where id=$1',[report])).rows[0].expiry),String(original));
  await add(104,0);
  assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[report])).rows.length,0);
  assert.equal((await db.query('select id from public.community_fuel_reports where id=$1',[report])).rows.length,1);
  // A fresh observation after that week's bulletin remains eligible.
  const fresh=(await as(1,()=>submit(65))).rows[0].id;
  assert((await db.query('select public.community_report_expires_at(r)>now() as current from public.community_fuel_reports r where id=$1',[fresh])).rows[0].current);
  await as(1,()=>db.query('select public.delete_community_fuel_report($1)',[fresh]));
 });
 await t.test('conflicting reports over ₱1 both need review',async()=>{conflict=(await as(1,()=>submit(65))).rows[0].id;other=(await as(2,()=>submit(66.01))).rows[0].id;assert.deepEqual((await db.query('select status from public.community_fuel_reports where id=any($1::uuid[])',[[conflict,other]])).rows.map(r=>r.status),['needs_review','needs_review'])});
 await t.test('other drivers can see and resolve active conflicting prices',async()=>{
  const visible=()=>db.query('select id,status from public.community_fuel_reports where id=any($1::uuid[])',[[conflict,other]]);
  assert.equal((await as(3,visible)).rows.length,2);
  await as(1,()=>assert.rejects(()=>confirm(conflict,65),/Authors cannot/));
  await as(3,()=>assert.rejects(()=>confirm(conflict,66.01),/within/));
  await as(3,()=>confirm(conflict,65));
  await as(3,()=>assert.rejects(()=>confirm(conflict,65),/duplicate key/));
  await as(4,()=>confirm(conflict,65));
  assert.ok((await as(2,visible)).rows.every(r=>r.status==='needs_review'));
  await as(2,()=>confirm(conflict,65));
  assert.deepEqual((await as(3,visible)).rows,[{id:conflict,status:'verified'}]);
  assert.ok((await as(2,visible)).rows.some(r=>r.id===other && r.status==='rejected'));
  await as(3,()=>assert.rejects(()=>confirm(other,66.01),/Only pending/));
 });
 await t.test('other user cannot delete pending; author can',async()=>{const pending=(await as(1,()=>submit(65.5))).rows[0].id;await as(2,()=>assert.rejects(()=>db.query('select public.delete_community_fuel_report($1)',[pending]),/own|author/i));await as(1,()=>db.query('select public.delete_community_fuel_report($1)',[pending]));assert.equal((await db.query('select id from public.community_fuel_reports where id=$1',[pending])).rows.length,0)});
 await t.test('Google-selected reports reuse exact place IDs without merging same-named branches',async()=>{
  const pick=(place,name='Audit Branch',company=id(10))=>db.query('select public.get_or_create_google_fuel_station($1,$2,$3,$4,$5,$6,$7) as id',[place,name,company,region,14.6,121,'Exact address']);
  const first=(await as(1,()=>pick('places/ChIJ-audit-A'))).rows[0].id;
  const repeated=(await as(2,()=>pick('ChIJ-audit-A','Changed display name'))).rows[0].id;
  assert.equal(first,repeated);
  const other=(await as(1,()=>pick('ChIJ-audit-B'))).rows[0].id;assert.notEqual(first,other);
  assert.equal((await db.query('select name from public.fuel_stations where id=$1',[first])).rows[0].name,'Audit Branch');
  const secondCompany=(await db.query("select id from public.oil_companies where id<>$1 limit 1",[id(10)])).rows[0].id;
  await as(2,()=>assert.rejects(()=>pick('ChIJ-audit-A','Hijacked',secondCompany),/company does not match/));
  const manual=(await as(1,()=>db.query('select public.create_fuel_station($1,$2,$3,$4,$5,$6,$7) as id',['Audit Branch',id(10),region,14.6,121,'Manual address',null]))).rows[0].id;
  assert.notEqual(manual,first);assert.notEqual(manual,other);
  await as(null,()=>assert.rejects(()=>pick('ChIJ-audit-C'),/permission denied|Not authenticated/));
  await as(1,()=>assert.rejects(()=>pick('bad/identity'),/Invalid Google/));
  await as(1,()=>assert.rejects(()=>db.query('select public.get_or_create_google_fuel_station($1,$2,$3,$4,$5,$6,$7)',['ChIJ-invalid-coordinates','Bad',id(10),region,0,0,'Address']),/valid Philippine/));
  await db.exec('grant insert,update on public.fuel_stations to authenticated');
  const changed=await as(1,()=>db.query("update public.fuel_stations set google_place_id='ChIJ-hijacked' where id=$1 returning id",[first]));assert.equal(changed.rows.length,0);
  await as(1,()=>assert.rejects(()=>db.query("update public.fuel_stations set google_place_id='ChIJ-hijacked' where id=$1",[manual]),/row-level security/));
  await as(1,()=>assert.rejects(()=>db.query("insert into public.fuel_stations(name,oil_company_id,region_id,latitude,longitude,created_by,google_place_id) values('Direct spoof',$1,$2,14.6,121,$3,'ChIJ-spoof')",[id(10),region,id(1)]),/row-level security/));
  // Verified view carries Place ID for an exact map join on subsequent visits.
  await db.query("insert into public.community_fuel_reports(station_id,fuel_type_id,reported_price,reported_by,status,verified_at) values($1,$2,65,$3,'verified',now())",[first,fuel,id(1)]);
  assert.equal((await db.query('select google_place_id from public.fresh_verified_community_prices where station_id=$1',[first])).rows[0].google_place_id,'ChIJ-audit-A');
 });
 await t.test('dispute a verified price, replace a mistaken vote and reject at three',async()=>{
  const x=(await as(1,()=>submit(65))).rows[0].id;
  const vote=()=>db.query('select public.dispute_community_price($1)',[x]);
  const state=async()=> (await db.query('select status,confirmation_count,dispute_count from public.community_fuel_reports where id=$1',[x])).rows[0];
  await as(1,()=>assert.rejects(vote,/Authors/));
  for(const n of [2,3,4]) await as(n,()=>confirm(x,65));
  assert.equal((await state()).status,'verified');
  await as(2,vote);
  assert.deepEqual(await state(),{status:'needs_review',confirmation_count:2,dispute_count:1});
  assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[x])).rows.length,0);
  await as(2,()=>assert.rejects(vote,/duplicate/));
  await as(2,()=>assert.rejects(()=>confirm(x,65),/already disputed/));
  await as(3,vote); await as(4,vote);
  assert.equal((await state()).status,'rejected');
 });
 await t.test('one dispute requires four confirmations and expired prices cannot receive votes',async()=>{
  await db.query('insert into auth.users(id) values ($1), ($2)',[id(5),id(6)]);
  const x=(await as(1,()=>submit(67))).rows[0].id;
  const vote=()=>db.query('select public.dispute_community_price($1)',[x]);
  await as(2,vote);
  for(const n of [3,4,5]) await as(n,()=>confirm(x,67));
  const state=async()=> (await db.query('select status from public.community_fuel_reports where id=$1',[x])).rows[0].status;
  assert.equal(await state(),'needs_review');
  await as(6,()=>confirm(x,67));
  assert.equal(await state(),'verified');
  await db.query("update public.community_fuel_reports set created_at=now()-interval '8 days' where id=$1",[x]);
  await as(3,()=>assert.rejects(vote,/expired/));
 });
 await t.test('arrow voting supports switching, undo and re-verification', async()=>{
  const x=(await as(1,()=>submit(70))).rows[0].id;
  const vote=(n,v)=>as(n,()=>db.query('select public.set_price_vote($1,$2)',[x,v]));
  const state=n=>as(n,async()=> (await db.query('select status,confirmation_count-dispute_count as score, public.my_price_vote(r) as mine from public.community_fuel_reports r where id=$1',[x])).rows[0]);
  await assert.rejects(vote(1,1),/Authors/);
  await assert.rejects(vote(2,2),/Invalid vote/);
  await vote(2,1);await vote(2,1);assert.equal((await state(3)).mine,0);
  assert.equal((await state(2)).score,1);
  await vote(2,-1);assert.equal((await state(2)).score,-1);
  await vote(2,0);assert.equal((await state(2)).mine,0);
  await vote(2,-1);await vote(2,1);await vote(3,1);await vote(4,1);
  assert.equal((await state(2)).status,'verified');
  await vote(2,0);assert.equal((await state(3)).status,'needs_review');
  await vote(2,1);await vote(5,-1);await vote(5,0);
  assert.equal((await state(5)).status,'verified');
 });
 // Exercise upgrade from the previous voting rules, including existing records.
 await db.exec(fs.readFileSync(root+'20261215000001_net_price_votes.sql','utf8'));
 await t.test('5-5 remains open, 8-5 verifies without another report and 5-8 rejects',async()=>{
  for(let n=200;n<=214;n++) await db.query('insert into auth.users(id) values ($1)',[id(n)]);
  for(const dir of [1,-1]){
   const price=dir===1?85:95;
   const x=(await as(1,()=>submit(price))).rows[0].id;
   const vote=(n,v)=>as(n,()=>db.query('select public.set_price_vote($1,$2)',[x,v]));
   const status=async()=> (await db.query('select status from public.community_fuel_reports where id=$1',[x])).rows[0].status;
   for(let n=200;n<203;n++) await vote(n,1);
   assert.equal(await status(),'verified');
   assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[x])).rows.length,1);
   await vote(202,0);
   assert.notEqual(await status(),'verified');
   for(let n=202;n<205;n++) await vote(n,1);
   for(let n=205;n<207;n++) await vote(n,-1);
   assert.equal(await status(),'verified');
   for(let n=207;n<210;n++) await vote(n,-1);
   assert.equal(await status(),'needs_review');
   assert.equal((await db.query('select * from public.fresh_verified_community_prices where report_id=$1',[x])).rows.length,0);
   for(let n=210;n<213;n++) await vote(n,dir);
   assert.equal(await status(),dir===1?'verified':'rejected');
  }
 });
 await db.exec(fs.readFileSync(root+'20261215000002_screen_price_votes.sql','utf8'));
 const cast=(n,x,v=1)=>as(n,()=>db.query('select public.set_price_vote($1,$2)',[x,v]));
 const tally=async x=>(await db.query('select confirmation_count,held_upvotes,status from public.community_fuel_reports where id=$1',[x])).rows[0];
 const make=async n=>(await as(n,()=>submit(77))).rows[0].id;
 await t.test('five rapid votes are excluded and undo cannot launder them',async()=>{
  const x=await make(214);
  for(let n=200;n<205;n++)await cast(n,x);
  assert.deepEqual(await tally(x),{confirmation_count:0,held_upvotes:5,status:'needs_review'});
  await cast(200,x,0);await cast(200,x);
  assert.equal((await tally(x)).held_upvotes,5);
  await as(200,()=>assert.rejects(()=>db.query('select * from public.community_vote_holds'),/permission denied/));
  await db.query("update public.community_fuel_report_confirmations set created_at=now()-interval '3 minutes' where report_id=$1",[x]);
  for(let n=205;n<208;n++)await cast(n,x);
  assert.equal((await tally(x)).status,'verified');
  await cast(207,x,0);assert.equal((await tally(x)).status,'needs_review');
 });
 await t.test('same trio across five consecutive reports',async()=>{
  let x;
  for(let i=0;i<5;i++){x=await make(213);for(let n=200;n<203;n++)await cast(n,x);}
  assert.equal((await tally(x)).held_upvotes,3);
 });
 await t.test('three reciprocal votes each way',async()=>{
  for(let i=0;i<3;i++)await cast(210,await make(211));
  let x;for(let i=0;i<3;i++){x=await make(210);await cast(211,x);}
  assert.equal((await tally(x)).held_upvotes,1);
 });
 await t.test('unauthenticated submission rejected',()=>as(null,()=>assert.rejects(()=>submit(65),/Not authenticated/)));
 }finally{await db.close()}
});
