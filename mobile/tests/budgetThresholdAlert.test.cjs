const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
const { harness, find } = require('./componentHarness.cjs');
const { theme } = require('./currentLowestHarness.cjs');
const root = path.resolve(__dirname, '..');
function load(file, mocks = {}) {
 const exports = {};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,
  { exports, Date, __DEV__: false, require: name => { if(!(name in mocks)) throw Error('Missing mock '+name); return mocks[name]; } });
 return exports;
}
const domain=load('lib/budgetThresholdAlert.ts'),periods=load('lib/budgetPeriod.ts');
const input={budgetId:'monthly-budget',frequency:'monthly',period:'2026-12',label:'December 2026',year:2026,month:12,weekStart:'2026-12-07',spent:800,limit:1000,thresholdPercent:80};
const alert=(changes={})=>domain.buildBudgetThresholdAlert({...input,...changes});
const text=n=>Array.isArray(n)?n.map(text).join(''):typeof n==='string'||typeof n==='number'?String(n):n&&typeof n==='object'?text(n.props?.children):'';

test('budget alert fires at the exact threshold and escalates only at the full limit',()=>{
 assert.equal(alert({spent:799.99}),null);assert.equal(alert().stage,'threshold');assert.equal(alert({spent:999.99}).stage,'threshold');
 assert.equal(alert({spent:1000}).stage,'limit');assert.equal(alert({spent:1200}).stage,'limit');
 assert.equal(alert({thresholdPercent:100,spent:999.99}),null);assert.equal(alert({thresholdPercent:100,spent:1000}).stage,'limit');
 assert.equal(alert({limit:0.3,thresholdPercent:100,spent:0.1+0.2}).stage,'limit');
});
test('invalid, missing, zero-budget and unavailable spending never generate a warning',()=>{
 for(const change of [{spent:null},{spent:undefined},{spent:NaN},{spent:Infinity},{spent:-1},{limit:0},{limit:-1},{limit:NaN},{thresholdPercent:0},{thresholdPercent:101},{thresholdPercent:80.5},{spent:Number.MAX_VALUE}])assert.equal(alert(change),null);
});
test('receipts separate periods, budget settings and escalation; acknowledging a limit suppresses a lower reminder',()=>{
 const warning=alert(),limit=alert({spent:1000});assert.notEqual(warning.key,limit.key);
 assert.notEqual(warning.key,alert({period:'2027-01'}).key);assert.notEqual(warning.key,alert({limit:900}).key);
 assert.notEqual(warning.key,alert({frequency:'weekly',period:'2026-12-07'}).key);
 assert.deepEqual(Array.from(domain.budgetAlertReceiptKeys([warning])),[warning.key]);
 assert.deepEqual(Array.from(domain.budgetAlertReceiptKeys([limit])),[limit.key,warning.key]);
});
function service(options={}){
 const calls=[],saved=new Map();
 const budget={id:'budget',limit_amount:1000,alert_threshold_percent:80};
 const supabase={from:table=>{
  const query={};for(const method of ['select','eq'])query[method]=(...args)=>{calls.push({table,method,args});return query};
  query.maybeSingle=async()=>({data:options.noBudget?null:budget,error:options.failTable===table?Error('unavailable'):null});return query;
 }};
 const storage={getItem:async key=>{if(options.storageFailure)throw Error('unavailable');return saved.get(key)??null},setItem:async(key,value)=>{if(options.storageFailure)throw Error('unavailable');saved.set(key,value)}};
 const api=load('lib/services/budgetThresholdAlerts.ts',{
  '@react-native-async-storage/async-storage':{__esModule:true,default:storage},'@/lib/budgetPeriod':periods,'@/lib/budgetThresholdAlert':domain,'@/lib/supabase':{supabase},
  '@/lib/services/refillAllocations':{fetchMyAcceptedRefillTotal:async(...args)=>{calls.push({rpc:'monthly accepted actual',args});if(options.failActual)throw Error('unavailable');return options.monthlySpend??800}},
  '@/lib/services/budgetAnalytics':{fetchWeeklyBudgetAnalytics:async(...args)=>{calls.push({rpc:'weekly analytics',args});return {actualRefillSpend:options.weeklySpend??200,estimatedTripCost:999999}}},
 });return{...api,calls,saved};
}
test('only the current UTC week and month and accepted actuals are queried; estimates do not trigger alerts',async()=>{
 const s=service();const items=await s.fetchBudgetThresholdAlerts('me',new Date('2026-12-10T15:00:00Z'));
 assert.equal(items.length,1);assert.equal(items[0].frequency,'monthly');assert.equal(items[0].spent,800);
 assert.deepEqual(Array.from(s.calls.find(c=>c.rpc==='monthly accepted actual').args),[2026,12]);
 assert.deepEqual(Array.from(s.calls.find(c=>c.rpc==='weekly analytics').args),['2026-12-07']);
 assert(s.calls.some(c=>c.table==='fuel_budgets'&&c.method==='eq'&&c.args[0]==='user_id'&&c.args[1]==='me'));
 assert(s.calls.some(c=>c.table==='weekly_fuel_budgets'&&c.method==='eq'&&c.args[0]==='week_start'&&c.args[1]==='2026-12-07'));
 assert(!s.calls.some(c=>/trip/i.test(c.table??'')));
});
test('missing budgets skip actual reads, failed reads do not become zero, and healthy periods still alert',async()=>{
 const absent=service({noBudget:true});assert.equal((await absent.fetchBudgetThresholdAlerts('me')).length,0);assert(!absent.calls.some(c=>c.rpc));
 for(const options of [{failActual:true},{failTable:'fuel_budgets'}]){
  const s=service({...options,weeklySpend:1100});const rows=await s.fetchBudgetThresholdAlerts('me');assert.equal(rows.length,1);assert.equal(rows[0].frequency,'weekly');assert.equal(rows[0].stage,'limit');
 }
 const s=service({failActual:true,failTable:'weekly_fuel_budgets'});assert.equal((await s.fetchBudgetThresholdAlerts('me')).length,0);
});
test('acknowledgements persist per account, deduplicate and tolerate unavailable or corrupt storage',async()=>{
 const s=service();await s.saveBudgetAlertReceipts('a',['one','one','two']);assert.deepEqual(Array.from(await s.readBudgetAlertReceipts('a')),['one','two']);assert.equal((await s.readBudgetAlertReceipts('b')).length,0);
 s.saved.set('gasta:budget-alerts:v1:a','bad JSON');assert.equal((await s.readBudgetAlertReceipts('a')).length,0);
 const offline=service({storageFailure:true});await offline.saveBudgetAlertReceipts('a',['one']);assert.equal((await offline.readBudgetAlertReceipts('a')).length,0);
});
function monitor(options={}){
 let items=options.items??[alert()],path='/home',subscriber=null,appListener=null,reads=0;
 const auth={user:{id:'a'},canAccessApp:true,isLoading:false,...options.auth};
 const timers=new Map(),intervals=new Map(),navigations=[],saved=[];let id=0;
 const app={currentState:'active',addEventListener:(_event,fn)=>{appListener=fn;return{remove(){appListener=null}}}};
 const h=harness(pathModule('components/BudgetThresholdAlert.tsx'),{
  '@/constants/Theme':theme,'@/context/AuthProvider':{useAuth:()=>auth},'expo-router':{usePathname:()=>path,useRouter:()=>({navigate:to=>navigations.push(to)})},
  'react-native':{AppState:app},'@/lib/format':{formatPeso:n=>'₱'+n.toFixed(2)},'@/lib/supabase':{isSupabaseConfigured:true},
  '@/lib/budgetThresholdAlert':domain,'@/lib/budgetAlertEvents':{subscribeBudgetChanges:fn=>{subscriber=fn;return()=>{subscriber=null}}},
  '@/lib/services/budgetThresholdAlerts':{fetchBudgetThresholdAlerts:async user=>{reads++;return options.fetch?options.fetch(user):items},readBudgetAlertReceipts:async user=>options.receipts?.[user]??[],saveBudgetAlertReceipts:async(...args)=>saved.push(args)},
 },'web',{setTimeout:(fn,ms)=>{timers.set(++id,{fn,ms});return id},clearTimeout:id=>timers.delete(id),setInterval:(fn,ms)=>{intervals.set(++id,{fn,ms});return id},clearInterval:id=>intervals.delete(id)});
 return{h,auth,saved,navigations,async start(){await h.flush({});await this.expire(500)},async expire(ms){for(const [key,t]of [...timers])if(t.ms===ms){timers.delete(key);t.fn()}for(const t of intervals.values())if(t.ms===ms)t.fn();await h.flush();await h.flush()},get reads(){return reads},setItems:next=>{items=next},invalidate(){subscriber?.()},async navigate(next){path=next;await h.flush({})},async state(next){app.currentState=next;appListener?.(next);await h.flush()},get subscriptions(){return{subscriber:!!subscriber,appListener:!!appListener,intervals:intervals.size}}};
}
function pathModule(file){return path.join(root,file)}
const action=(s,name)=>find(s.h.tree,n=>n.props?.accessibilityLabel===name);

test('popup shows actual amount, threshold and remaining; dismissal prevents refresh/navigation spam',async()=>{
 const s=monitor();await s.start();assert(text(s.h.tree).includes('Budget threshold reached'));assert(text(s.h.tree).includes('₱800.00'));assert(text(s.h.tree).includes('80%'));assert(text(s.h.tree).includes('₱200.00 remains'));
 action(s,'Dismiss budget alert').props.onPress();await s.h.flush();assert.equal(s.h.tree,null);assert.equal(s.saved[0][0],'a');
 await s.expire(30000);assert.equal(s.h.tree,null);await s.navigate('/vehicles');await s.expire(500);assert.equal(s.h.tree,null);
 s.h.unmount();assert.deepEqual(s.subscriptions,{subscriber:false,appListener:false,intervals:0});
});
test('a later full-limit crossing alerts once, but reductions do not replay lower alerts',async()=>{
 const s=monitor();await s.start();action(s,'Dismiss budget alert').props.onPress();await s.h.flush();
 s.setItems([alert({spent:1100})]);s.invalidate();await s.expire(500);assert(text(s.h.tree).includes('Budget limit reached'));assert(text(s.h.tree).includes('₱100.00 over'));
 action(s,'Dismiss budget alert').props.onPress();await s.h.flush();s.setItems([alert({spent:850})]);s.invalidate();await s.expire(500);assert.equal(s.h.tree,null);s.h.unmount();
});
test('weekly and monthly notices share one popup; View budget opens the alert period and acknowledges both',async()=>{
 const weekly=alert({budgetId:'weekly-budget',frequency:'weekly',period:'2026-12-07',label:'Dec 7–13',spent:1000});
 const s=monitor({items:[weekly,alert()]});await s.start();assert(text(s.h.tree).includes('Weekly'));assert(text(s.h.tree).includes('Monthly'));
 action(s,'View alerted budget').props.onPress();await s.h.flush();assert.equal(s.h.tree,null);assert.equal(s.navigations[0].params.frequency,'weekly');assert.equal(s.navigations[0].params.weekStart,'2026-12-07');
 assert.equal(s.saved[0][1].length,3);s.h.unmount();
});
test('background checks pause and unacknowledged alerts return on foreground; local writes are debounced',async()=>{
 const s=monitor();await s.start();await s.state('background');assert.equal(s.h.tree,null);const before=s.reads;await s.expire(30000);assert.equal(s.reads,before);
 await s.state('active');s.invalidate();s.invalidate();await s.expire(500);assert.equal(s.reads,before+1);assert(s.h.tree);s.h.unmount();
});
test('late results after sign-out or account change cannot display another account spending',async()=>{
 let finish;const old=new Promise(r=>finish=r);const s=monitor({fetch:user=>user==='a'?old:Promise.resolve([])});await s.start();s.auth.user={id:'b'};await s.h.flush({});await s.expire(500);finish([alert()]);await s.h.flush();assert.equal(s.h.tree,null);s.h.unmount();
});
test('persisted receipt suppresses startup popup and an expired request can retry',async()=>{
 const stored=monitor({receipts:{a:[alert().key]}});await stored.start();assert.equal(stored.h.tree,null);stored.h.unmount();
 let calls=0;const s=monitor({fetch:async()=>++calls===1?new Promise(()=>{}):[alert()]});await s.start();await s.expire(15000);s.invalidate();await s.expire(500);assert(s.h.tree);s.h.unmount();
});
test('unverified, signed-out and loading accounts do not read budgets or show alerts',async()=>{
 for(const auth of [{user:null},{canAccessApp:false},{isLoading:true}]){const s=monitor({auth});await s.start();assert.equal(s.reads,0);assert.equal(s.h.tree,null);s.h.unmount()}
});
test('budget invalidation cannot make a successful save fail if a subscriber throws',()=>{
 const events=load('lib/budgetAlertEvents.ts');let calls=0;events.subscribeBudgetChanges(()=>{throw Error('listener')});const remove=events.subscribeBudgetChanges(()=>calls++);
 events.notifyBudgetChange();assert.equal(calls,1);remove();events.notifyBudgetChange();assert.equal(calls,1);
});


test('successful budget/refill mutations trigger a check; failed writes never do',async()=>{
 let fail=false,changes=0;
 const result=()=>({data:{id:'saved'},error:fail?{message:'write failed',code:'TEST'}:null});
 const client={rpc:async()=>result(),from:()=>{const q={};for(const name of ['select','eq','insert','update','upsert','delete','order'])q[name]=()=>q;q.single=q.maybeSingle=async()=>result();q.then=(ok,bad)=>Promise.resolve(result()).then(ok,bad);return q;}};
 const mocks={'@/lib/supabase':{supabase:client},'@/lib/budgetAlertEvents':{notifyBudgetChange:()=>changes++},'@/lib/selectedTripFuelCost':{},'@/lib/services/refillAllocations':{},'@/lib/budgetPeriod':periods,'@/lib/services/budgets':{},'@/lib/services/budgetAnalytics':{}};
 const refills=load('lib/services/vehicleRefills.ts',mocks),splits=load('lib/services/refillAllocations.ts',mocks),monthly=load('lib/services/budgets.ts',mocks),weekly=load('lib/services/weeklyBudgets.ts',mocks);
 const operations=[()=>refills.createVehicleRefill({vehicleId:'vehicle'}),()=>refills.updateVehicleRefill({refillId:'refill'}),()=>refills.voidVehicleRefill('refill'),()=>splits.saveRefillSplit('refill',[{userId:'me',amount:100}]),()=>splits.respondToRefillAllocation('allocation',true),()=>splits.respondToRefillAllocation('allocation',false),()=>splits.cancelRefillAllocation('allocation'),()=>monthly.upsertBudget({userId:'me',year:2026,month:12,limitAmount:1000,alertThresholdPercent:80}),()=>monthly.deleteBudget('budget'),()=>weekly.upsertWeeklyBudget({userId:'me',weekStart:'2026-12-07',limitAmount:500,alertThresholdPercent:80}),()=>weekly.deleteWeeklyBudget('weekly')];
 for(const operation of operations){fail=false;const before=changes;await operation();assert.equal(changes,before+1);fail=true;await assert.rejects(operation());assert.equal(changes,before+1)}
});
