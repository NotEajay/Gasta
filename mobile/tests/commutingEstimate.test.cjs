const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('../node_modules/typescript');
function modules(mocks={},globals={}){const cache={};return function load(name){if(name in mocks)return mocks[name];if(cache[name])return cache[name];const exports=cache[name]={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',name.replace('@/','')+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports,require:load,Date,Error,Number,setTimeout,clearTimeout,...globals});return exports}}
const load=modules(),estimate=load('@/lib/commutingEstimate').estimateCommuting,totals=load('@/lib/tripComparison').commuteTotals;
const input={origin:'13.6218,123.1948',destination:'13.5853,123.2868',pickUp:{latitude:13.6218,longitude:123.1948},dropOff:{latitude:13.5853,longitude:123.2868},distanceKm:10,drivingMinutes:20};
test('LTFRB fallback uses ₱14 first 4 km then ₱2/km and separates modeled driving/wait time',()=>{
 for(const [distance,fare]of [[1,14],[4,14],[4.25,14.5],[10,26]]){const plan=estimate({...input,distanceKm:distance});assert.equal(totals(plan).fare,fare);assert.equal(totals(plan).minutes,33);assert.equal(plan.legs[0].minutes,27);assert.equal(plan.waitingMinutes,6)}
 const plan=estimate(input);assert.equal(plan.automatic,undefined);assert.equal(plan.legs.length,1);assert.equal(plan.legs[0].mode,'JEEPNEY');assert.equal(plan.estimate.source.authority,'LTFRB fare guide');assert.equal(plan.estimate.source.effectiveDate,'2026-09-28');assert(plan.estimate.source.sourceUrls.some(url=>url.startsWith('https://pia.gov.ph/')));assert.match(plan.estimate.assumptions,/transfers/);assert.match(plan.estimate.assumptions,/not verified/);
});
test('unsupported geography, unknown endpoints, invalid routes and overflow never invent a fare',()=>{
 for(const change of [{pickUp:{latitude:1.3,longitude:103.8}},{dropOff:{latitude:NaN,longitude:123}},{distanceKm:0},{distanceKm:Infinity},{drivingMinutes:-1},{distanceKm:1e308},{drivingMinutes:1e308},{pickUp:undefined,origin:'Unknown place'}])assert.equal(estimate({...input,...change}),null);
 assert(estimate({...input,pickUp:undefined,dropOff:undefined}),'Explicit valid coordinate strings support fallback');
});
function client(response,globals={}){const calls=[];const m=modules({'@/lib/supabase':{supabase:{functions:{invoke:async(...args)=>{calls.push(args);return typeof response==='function'?response():response}}}}},globals);return{...m('@/lib/services/automaticTripComparison'),calls}}
const provider={status:'ok',fare:35,minutes:40,fetchedAt:'2026-12-10T12:00:00Z',steps:[]};
test('complete Google transit fare wins over the LTFRB planning scenario',async()=>{
 const c=client({data:{commuting:provider}});const plan=await c.automaticTripComparison(input);assert.equal(plan.commute.automatic.fare,35);assert.equal(plan.commute.estimate,undefined);assert(plan.rideHailing.model);assert.equal(c.calls[0][1].body.includeRideHailing,false);assert.equal(c.calls[0][1].timeout,7500);
});
for(const reason of ['no_route','no_complete_fare','provider_error'])test(`Google ${reason} falls back to a labeled estimate without asking for more inputs`,async()=>{
 const c=client({data:{commuting:{status:'unavailable',reason,message:'Unavailable'}}});const plan=await c.automaticTripComparison(input);assert.equal(plan.commute.estimate.kind,'ltfrb_jeepney');assert.equal(totals(plan.commute).fare,26);assert.equal(plan.unavailable,undefined);assert(plan.rideHailing.model);
});
test('network/backend failures and malformed provider values preserve a valid local estimate',async()=>{
 for(const response of [{error:{context:{status:404}}},()=>{throw Error('offline')},{data:{commuting:{...provider,fetchedAt:'bad'}}},{data:{commuting:{...provider,steps:[null]}}},{data:{commuting:{...provider,fare:NaN}}}]){
  const plan=await client(response).automaticTripComparison(input);assert.equal(plan.commute.estimate.kind,'ltfrb_jeepney');assert.equal(totals(plan.commute).fare,26);
 }
});
test('the full auth/provider chain has an eight-second deadline and late replies cannot replace the estimate',async()=>{
 const timers=new Map();let finish;const pending=new Promise(r=>finish=r);const c=client(()=>pending,{setTimeout:(fn,ms)=>{timers.set(1,{fn,ms});return 1},clearTimeout:id=>timers.delete(id)});
 const promise=c.automaticTripComparison(input);assert.equal(timers.get(1).ms,8000);timers.get(1).fn();const plan=await promise;assert.equal(plan.commute.estimate.kind,'ltfrb_jeepney');finish({data:{commuting:provider}});await Promise.resolve();assert.equal(plan.commute.automatic,undefined);assert.equal(timers.size,0);
});
test('cancelled comparisons do not introduce an estimated commute',async()=>{
 const controller=new AbortController();controller.abort();const c=client({});const plan=await c.automaticTripComparison(input,controller.signal);assert.equal(plan.commute,undefined);assert.equal(c.calls.length,0);
});
test('missing endpoints preserve unavailable-data handling instead of applying Philippine fares blindly',async()=>{
 const plan=await client({error:{context:{status:404}}}).automaticTripComparison({...input,pickUp:undefined,dropOff:undefined,origin:'A',destination:'B'});assert.equal(plan.commute,undefined);assert.match(plan.unavailable.commuting,/not connected/);
});
test('modeled commute enters SAW with actual fare/time inputs and retains source metadata through history JSON',()=>{
 const comparison={commute:estimate(input)};const result=load('@/lib/tripCalculator').calculateTripRecommendation({distanceKm:10,fuelPricePerLiter:70,fuelEfficiencyKmPerLiter:14,ownVehicleTravelTimeMinutes:20,weights:{fuelCost:1,travelTime:0},comparison,vehicles:[{vehicleId:'sedan',label:'Sedan',efficiency:14,price:70,source:'DOE'},{vehicleId:'suv',label:'SUV',efficiency:10,price:70,source:'DOE'}]});
 const commute=result.evaluations.find(e=>e.modeCode==='COMMUTING');assert.equal(commute.raw.fuelCost,26);assert.equal(commute.raw.travelTime,33);assert.equal(commute.label,'Commuting · jeepney estimate');assert.equal(result.recommended.modeCode,'COMMUTING');assert.equal(result.evaluations.filter(e=>e.modeCode==='OWN_VEHICLE').length,2);
 assert.equal(result.fares.find(f=>f.mode==='COMMUTING').source.authority,'LTFRB fare guide');assert(!result.fares.find(f=>f.mode==='COMMUTING').note.includes('complete journey'));
 const history=JSON.parse(JSON.stringify(result.evaluations));assert.equal(history.find(e=>e.modeCode==='COMMUTING').journeyDetails.commute.estimate.source.effectiveDate,'2026-09-28');
 const selected=load('@/lib/selectedTripFuelCost').selectedTripFuelCost;assert.equal(selected({vehicle_id:null,recommended_mode_code:'COMMUTING',mode_evaluations:history}),null);
});
