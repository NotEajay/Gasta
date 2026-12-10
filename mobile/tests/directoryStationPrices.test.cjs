const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
const { harness, find } = require('./componentHarness.cjs');
const root = path.join(__dirname, '..');
const constants = { REPORT_MAX_AGE_DAYS: 7 };
function load(file, mocks = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports, Date, require: name => {
    if(name==='@/constants/regions' && !(name in mocks)) return load('constants/regions.ts');
    if (!(name in mocks)) throw Error(`Missing mock ${name}`);
    return mocks[name];
  } });
  return exports;
}
const pure = load('lib/services/stationDirectory.ts', { '@/lib/services/fuelPrices': {}, '@/constants/communityReports': constants, '@/lib/supabase': { supabase: {} } });
const format = load('lib/format.ts');
const now = Date.now(), stamp = offset => new Date(now + offset).toISOString();
const observed = (stationId, price, extra = {}) => ({ stationId, price, fuelCode: 'DIESEL', verifiedAt: stamp(-1000), reportId: 'report-'+stationId, ...extra });
const station = (id, address = 'Calamba City, Laguna') => ({ id, name: 'Shell '+id, address, fuel_types: ['Diesel'], source_url: 'https://example.test/stations', operating_hours: null });
const deferred = () => { let resolve,reject; const promise = new Promise((a,b) => { resolve=a;reject=b; }); return {promise,resolve,reject}; };
const text = n => Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' || typeof n === 'number' ? String(n) : n && typeof n === 'object' ? text(n.props?.children) : '';

function service({ failPage = false, rows = 1201 } = {}) {
  const calls=[];
  const supabase = { from(table) {
    const filters={},q={ select(fields) { calls.push({table,fields}); return q; }, eq(key,value) { filters[key]=value; return q; },order(){ return q; },
      async single(){ return {data:{id: table==='oil_companies' ? filters.slug+'-id' : 'fuel-'+filters.code},error:null}; },
      async range(start,end){ calls.push({table,start,end,filters:{...filters}});
        if(failPage && start>0)return{data:null,error:Error('later page failed')};
        return{error:null,data:Array.from({length:rows},(_,i)=>({station_id:'s'+i,fuel_type_id:'fuel-DIESEL',reported_price:70+i/100,verified_at:stamp(-1000),report_id:'r'+i})).slice(start,end+1)};
      },
    }; return q;
  }};
  const api=load('lib/services/stationDirectory.ts',{'@/lib/services/fuelPrices':{},'@/constants/communityReports':constants,'@/lib/supabase':{supabase}});
  return{...api,calls};
}
test('directory price reads use the trusted view, exact brand/fuel filters, all pages, and no region requirement', async()=>{
  const env=service(); const result=await env.fetchDirectoryVerifiedPrices('shell','DIESEL');
  assert.equal(result.length,1201); assert.equal(result.at(-1).stationId,'s1200');
  const pages=env.calls.filter(c=>c.start!=null);
  assert.deepEqual(pages.map(c=>c.start),[0,500,1000]);
  assert(pages.every(c=>c.table==='fresh_verified_community_prices' && c.filters.oil_company_id==='shell-id' && c.filters.fuel_type_id==='fuel-DIESEL'));
  assert(pages.every(c=>!('region_id' in c.filters)));
  assert(env.calls.every(c=>c.table!=='community_fuel_reports'));
});
test('a failed later price page rejects instead of publishing a partial trusted price list',async()=>{
  await assert.rejects(service({failPage:true}).fetchDirectoryVerifiedPrices('shell','DIESEL'),/later page failed/);
});
test('the latest exact-station and exact-fuel observation wins even when higher, while stale/future/invalid prices are excluded',()=>{
  const index=pure.directoryVerifiedPriceIndex([
    observed('A',60,{verifiedAt:stamp(-5000)}),observed('A',80),
    observed('B',1,{fuelCode:'RON_91'}),observed('C',2,{verifiedAt:stamp(-8*86400000)}),
    observed('D',3,{verifiedAt:stamp(1000)}),observed('E',NaN),observed('F',0),
    observed('G',5,{verifiedAt:'bad'}),observed('H',6,{verifiedAt:stamp(-7*86400000)}),
  ],'DIESEL',now);
  assert.equal(index.get('A').price,80); assert.equal(index.size,2);assert.equal(index.get('H').price,6);
  assert.equal(index.get('B'),undefined); assert.equal(index.get('A').reportId,'report-A');
});

function screen(options={}){
  const calls=[],timers=new Map();let timerId=0;
  const h=harness(path.join(root,'components/OfficialStationDirectory.tsx'),{
    '@/constants/Theme':load('constants/Theme.ts'),'@/constants/regions':{DOE_REGIONS:[{code:'SOUTH_LUZON',name:'South Luzon'}]},
    '@/lib/format':format,
    '@/lib/services/stationDirectory':{...pure,fetchDirectoryNationwidePrices:async()=>({rows:[{price:72,areaName:'Laguna',regionCode:'SOUTH_LUZON',bulletinDate:'2026-11-24'},{price:83,areaName:'',regionCode:'MINDANAO',bulletinDate:'2026-11-24'}],failedRegions:[]}),fetchDirectoryDoeEstimate:async(...args)=>options.doe?options.doe(...args):null,fetchOfficialStationDirectory:async()=>options.stations??[station('A'),station('B'),station('outside','Davao City'),station('unknown','Unconfirmed locality')],
      fetchDirectoryVerifiedPrices:async(...args)=>{calls.push(args);return options.prices?options.prices(...args):[observed('A',78)];}},
  },'ios',{setInterval(fn){timers.set(++timerId,fn);return timerId;},clearInterval(id){timers.delete(id);}});
  const props={slug:'shell',company:'Shell',fuelCode:'DIESEL',selectedRegion:'SOUTH_LUZON',selectedArea:'Laguna',doeSummary:{price:72,sourceLabel:'DOE Area/Brand Estimate'}};
  const list=()=>find(h.tree,n=>n.type==='FlatList');
  const card=id=>{const element=list().props.renderItem({item:list().props.data.find(row=>row.id===id)});return element.type(element.props);};
  return{h,calls,timers,props,list,card,async mount(extra={}){await h.flush({...props,...extra});},async open(){find(h.tree,n=>n.props?.onViewStations).props.onViewStations();await h.flush();const tabs=find(h.tree,n=>n.props?.options?.some(item=>item.value==='list'));if(tabs){tabs.props.onChange('list');await h.flush();find(h.tree,n=>n.props?.accessibilityLabel==='Selected area').props.onPress();await h.flush();}},async all(){find(h.tree,n=>n.props?.accessibilityLabel==='All locations').props.onPress();await h.flush();}};
}
test('each station shows its own verified price or matching DOE estimate beside the name, without changing the company DOE card',async()=>{
  const s=screen();await s.mount();assert.equal(s.calls.length,0);await s.open();
  assert(text(s.card('A')).includes('₱78.00/L'));assert(text(s.card('A')).includes('Community verified'));
  assert(text(s.card('B')).includes('₱72.00/L'));assert(text(s.card('B')).includes('DOE area estimate'));
  const company=find(s.h.tree,n=>n.props?.onViewStations);assert.equal(company.props.price,72);
  assert.equal(s.calls.length,1);s.h.unmount();assert.equal(s.timers.size,0);
});
test('All locations uses each station’s DOE region and leaves unknown locations unpriced',async()=>{
  const s=screen();await s.mount();await s.open();await s.all();
  assert(text(s.card('outside')).includes('₱83'));assert(text(s.card('outside')).includes('DOE regional estimate'));assert(text(s.card('unknown')).includes('No price available'));
  assert(text(s.card('B')).includes('₱72'));s.h.unmount();
});
test('a verified price works without a DOE price or a station region ID, and duplicate names never share prices',async()=>{
  const s=screen({stations:[{...station('A'),name:'Same name'},{...station('B'),name:'Same name'}]});
  await s.mount({doeSummary:{price:null,sourceLabel:'DOE Area/Brand Estimate'}});await s.open();
  assert(text(s.card('A')).includes('₱78'));assert(text(s.card('B')).includes('No price available'));s.h.unmount();
});
test('changing fuel discards late verified prices for the previous fuel and cannot retain an old override',async()=>{
  const old=deferred();const s=screen({prices:(_slug,fuel)=>fuel==='DIESEL'?old.promise:Promise.resolve([observed('B',65,{fuelCode:'RON_91'})])});
  await s.mount();await s.open();await s.h.flush({...s.props,fuelCode:'RON_91',doeSummary:{price:90,sourceLabel:'DOE Area/Brand Estimate'}});
  assert(text(s.card('B')).includes('₱65'));assert(text(s.card('A')).includes('₱90'));
  old.resolve([observed('A',78)]);await s.h.flush();assert(!text(s.card('A')).includes('₱78'));assert(text(s.card('B')).includes('₱65'));s.h.unmount();
});
test('verified price failures preserve station browsing with honest DOE labels and a retry',async()=>{
  let fails=true;const s=screen({prices:async()=>{if(fails)throw Error('private');return[observed('A',78)];}});
  await s.mount();await s.open();assert(text(s.h.tree).includes('Community prices could not be checked'));
  assert(text(s.card('A')).includes('₱72'));assert(!text(s.card('A')).includes('Community verified'));
  fails=false;find(s.h.tree,n=>n.props?.accessibilityLabel==='Retry station prices').props.onPress();await s.h.flush();
  assert(text(s.card('A')).includes('₱78'));s.h.unmount();
});
test('refresh and open-directory polling pick up verification changes while removed/stale overrides fall back',async()=>{
  let prices=[observed('A',78)];const s=screen({prices:async()=>prices});await s.mount();await s.open();
  prices=[observed('B',75)];s.list().props.onRefresh();await s.h.flush();
  assert(text(s.card('A')).includes('₱72'));assert(text(s.card('B')).includes('₱75'));
  prices=[observed('A',99,{verifiedAt:stamp(-8*86400000)})];[...s.timers.values()][0]();await s.h.flush();
  assert(text(s.card('A')).includes('₱72'));assert(text(s.card('B')).includes('₱72'));s.h.unmount();assert.equal(s.timers.size,0);
});
test('reopening checks reports afresh and cannot show the previous successful override during the new request',async()=>{
  let response=[observed('A',78)];const s=screen({prices:async()=>response});await s.mount();await s.open();
  find(s.h.tree,n=>n.props?.accessibilityLabel==='Close station directory').props.onPress();await s.h.flush();assert.equal(s.timers.size,0);
  const pending=deferred();response=pending.promise;await s.open();
  assert(!text(s.card('A')).includes('₱78'));pending.resolve([]);await s.h.flush();assert(text(s.card('A')).includes('₱72'));s.h.unmount();
});

test('the DOE price is visible immediately during verification and remains when no verified report exists',async()=>{
  const pending=deferred();const s=screen({prices:()=>pending.promise});await s.mount();await s.open();
  assert(text(s.card('A')).includes('₱72'));assert(text(s.card('B')).includes('₱72'));
  pending.resolve([]);await s.h.flush();assert(text(s.card('A')).includes('₱72'));assert(!text(s.card('A')).includes('No price available'));s.h.unmount();
});
test('a missing company-card area quote loads its regional DOE fallback and still allows an exact verified override',async()=>{
  const pending=deferred();const s=screen({doe:()=>pending.promise});
  await s.mount({doeSummary:{price:null,sourceLabel:'DOE Area/Brand Estimate'}});await s.open();
  assert(text(s.card('B')).includes('Loading DOE price'));assert(!text(s.card('B')).includes('No price available'));
  pending.resolve({price:73,areaName:'',bulletinDate:'2026-11-24'});await s.h.flush();
  assert(text(s.card('A')).includes('₱78'));assert(text(s.card('A')).includes('Community verified'));
  assert(text(s.card('B')).includes('₱73'));assert(text(s.card('B')).includes('DOE reference · South Luzon'));
  s.h.unmount();
});
test('a late DOE fallback for a previous fuel cannot replace the new fuel reference',async()=>{
  const old=deferred();const s=screen({prices:async()=>[],doe:(_slug,fuel)=>fuel==='DIESEL'?old.promise:Promise.resolve({price:90,areaName:'',bulletinDate:'2026-11-24'})});
  const props={...s.props,doeSummary:{price:null,sourceLabel:'DOE Area/Brand Estimate'}};await s.mount(props);await s.open();
  await s.h.flush({...props,fuelCode:'RON_91'});assert(text(s.card('B')).includes('₱90'));
  old.resolve({price:50,areaName:'',bulletinDate:'2026-11-24'});await s.h.flush();assert(!text(s.card('B')).includes('₱50'));s.h.unmount();
});
test('DOE lookup falls back from area to region for the same brand/fuel and never uses another brand or bulletin',async()=>{
  const calls=[];const price=(slug,area,extra={})=>({price_per_liter:74,oil_company:{slug},area_name:area,region:{code:'SOUTH_LUZON'},fuel_type:{code:'DIESEL'},bulletin:{id:'latest'},...extra});
  const api=load('lib/services/stationDirectory.ts',{'@/constants/communityReports':constants,'@/lib/supabase':{supabase:{}},
    '@/lib/services/fuelPrices':{fetchLatestBulletinForRegion:async()=>({id:'latest',bulletin_date:'2026-11-24'}),
      fetchFuelPricesForBulletin:async(id,region,fuel,area)=>{calls.push({id,region,fuel,area});return area?[price('other-brand',area)]:[price('shell',''),price('shell','',{price_per_liter:1,bulletin:{id:'old'}})];}},
  });
  const result=await api.fetchDirectoryDoeEstimate('shell','DIESEL','SOUTH_LUZON','Laguna');assert.equal(result.price,74);assert.equal(result.areaName,'');
  assert.deepEqual(calls.map(c=>c.area),['Laguna','']);assert(calls.every(c=>c.fuel==='DIESEL'&&c.region==='SOUTH_LUZON'&&c.id==='latest'));
  assert.equal(await api.fetchDirectoryDoeEstimate('missing-brand','DIESEL','SOUTH_LUZON','Laguna'),null);
});

test('View stations opens the map with exact-station prices and keeps the searchable list available',async()=>{
  const s=screen();await s.mount();find(s.h.tree,n=>n.props?.onViewStations).props.onViewStations();await s.h.flush();
  const map=find(s.h.tree,n=>n.props?.verifiedIds&&n.props?.getPrice);
  assert(map);assert.equal(map.props.getPrice('A').price,78);assert.equal(map.props.getPrice('B').price,72);
  assert.equal(map.props.getPrice(null).kind,'unavailable');assert.equal(map.props.getPrice('A').kind,'verified');
  assert.equal(s.list(),null);map.props.onViewList();await s.h.flush();assert(s.list());assert(text(s.card('A')).includes('₱78'));
  s.h.unmount();assert.equal(s.timers.size,0);
});

test('nationwide DOE lookup uses station geography and never borrows the selected region or another area',()=>{
 const rows=[{regionCode:'NCR',price:70,areaName:''},{regionCode:'MINDANAO',price:80,areaName:''},
 {regionCode:'SOUTH_LUZON',price:75,areaName:''},{regionCode:'SOUTH_LUZON',price:76,areaName:'Laguna'},
 {regionCode:'SOUTH_LUZON',price:77,areaName:'Calamba'},{regionCode:'NCR',price:1,areaName:'Quezon City'}];
 assert.equal(pure.directoryDoePriceForStation(station('a','Davao City'),rows).price,80);
 assert.equal(pure.directoryDoePriceForStation(station('a','Main Road, Manila City'),rows).price,70);
 assert.equal(pure.directoryDoePriceForStation(station('a'),rows).price,77);
 assert.equal(pure.directoryDoePriceForStation(station('a','Unconfirmed locality'),rows),null);
 assert.equal(pure.directoryDoePriceForStation({...station('a','Davao City'),region:{code:'NCR'}},rows),null);
 assert.equal(pure.directoryDoePriceForStation({...station('a','Unconfirmed locality'),region:{code:'MINDANAO'}},rows).price,80);
 assert.equal(pure.directoryDoePriceForStation(station('a','Cebu City'),rows),null);
 assert.equal(pure.directoryDoePriceForStation(station('a','Bacoor, Cavite'),[{regionCode:'SOUTH_LUZON',areaName:'Cavite',price:70},{regionCode:'SOUTH_LUZON',areaName:'Bacoor',price:80}]).price,80);
});
function nationwideService(failedRegion=null){
 const calls=[];const regions=load('constants/regions.ts').DOE_REGIONS.map(r=>({...r,id:r.code}));
 const supabase={from(table){const filters={};const q={select(){return q},eq(k,v){filters[k]=v;return q},order(){return q},
 single:async()=>({data:{id:table==='oil_companies'?'shell':'DIESEL'},error:null}),
 then(resolve,reject){return Promise.resolve({data:regions,error:null}).then(resolve,reject)},
 async range(start,end){calls.push({table,filters:{...filters},start});
 if(filters.region_id===failedRegion && start>0)return{data:null,error:Error('later page failed')};
 return{error:null,data:Array.from({length:501},(_,i)=>({area_name:i?'Laguna':'',price_per_liter:70+i})).slice(start,end+1)};
 }};return q}};
 const api=load('lib/services/stationDirectory.ts',{'@/lib/supabase':{supabase},'@/constants/communityReports':constants,
 '@/lib/services/fuelPrices':{fetchLatestBulletinForRegion:async code=>({id:'latest-'+code,bulletin_date:'2026-11-24'})}});
 return{api,calls};
}
test('nationwide prices paginate all five latest regional bulletins with exact company and fuel filters',async()=>{
 const s=nationwideService();const result=await s.api.fetchDirectoryNationwidePrices('shell','DIESEL');
 assert.equal(result.rows.length,2505);assert.equal(result.failedRegions.length,0);assert.equal(s.calls.length,10);
 for(const call of s.calls){assert.equal(call.filters.oil_company_id,'shell');assert.equal(call.filters.fuel_type_id,'DIESEL');assert.equal(call.filters.bulletin_id,'latest-'+call.filters.region_id);}
});
test('a failed regional page discards that region’s partial prices and keeps other regions available',async()=>{
 const s=nationwideService('MINDANAO');const result=await s.api.fetchDirectoryNationwidePrices('shell','DIESEL');
 assert.equal(result.rows.length,2004);assert.equal(result.failedRegions[0],'MINDANAO');assert(!result.rows.some(r=>r.regionCode==='MINDANAO'));
});
