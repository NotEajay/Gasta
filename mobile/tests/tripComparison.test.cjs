const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
const root = path.resolve(__dirname, '..'), cache = {};
function load(name) {
  if (cache[name]) return cache[name];
  const exports = cache[name] = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, name.replace('@/', '') + '.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports, require: load, Date });
  return exports;
}
const comparison = load('@/lib/tripComparison');
const calculator = load('@/lib/tripCalculator');
const now = new Date('2026-12-02T03:00:00Z');
const input = { distanceKm: 30, fuelPricePerLiter: 60, fuelEfficiencyKmPerLiter: 15,
  ownVehicleTravelTimeMinutes: 25, weights: { fuelCost: .6, travelTime: .4 } };
function draft() {
  return { ...comparison.emptyTripComparison(), commutingEnabled: true,
    legs: [{ id: 'a', mode: 'TRICYCLE', fare: '15', minutes: '8' },
      { id: 'b', mode: 'JEEPNEY', fare: '20', minutes: '20' },
      { id: 'c', mode: 'WALKING', fare: '', minutes: '5' }], waitingMinutes: '7',
    rideHailingEnabled: true, rideHailingFare: '180', rideHailingMinutes: '20' };
}

test('whole-journey comparison sums every fare, walking time and waiting time', () => {
  const plan = comparison.resolveComparisonDraft(draft(), now);
  const result = calculator.calculateTripRecommendation({ ...input, comparison: plan });
  assert.equal(result.evaluations.length, 3);
  const byMode = Object.fromEntries(result.evaluations.map(ev => [ev.modeCode, ev]));
  assert.equal(byMode.OWN_VEHICLE.raw.fuelCost, 120);
  assert.equal(byMode.COMMUTING.raw.fuelCost, 35);
  assert.equal(byMode.COMMUTING.raw.travelTime, 40);
  assert.equal(byMode.RIDE_HAILING.raw.fuelCost, 180);
  assert.equal(byMode.RIDE_HAILING.raw.travelTime, 20);
  assert(!byMode.JEEPNEY && !byMode.TRICYCLE && !byMode.WALKING);
  assert.equal(byMode.COMMUTING.journeyDetails.commute.legs.length, 3);
  assert.equal(byMode.RIDE_HAILING.journeyDetails.quote.enteredAt, now.toISOString());
});

for (const [cost, time, winner, score] of [[.8, .2, 'COMMUTING', .8], [.1, .9, 'RIDE_HAILING', .9], [.5, .5, 'OWN_VEHICLE', .5 * 60 / 145 + .5 * 15 / 20]]) {
  test(`independent SAW reference: ${cost}/${time} recommends ${winner}`, () => {
    const result = calculator.calculateTripRecommendation({ ...input, comparison: comparison.resolveComparisonDraft(draft(), now), weights: { fuelCost: cost, travelTime: time } });
    assert.equal(result.recommended.modeCode, winner);
    assert(Math.abs(result.recommended.weightedScore - score) < 1e-12);
  });
}

test('unselected alternatives remain unavailable; they never become free competitors', () => {
  const result = calculator.calculateTripRecommendation({ ...input, comparison: comparison.resolveComparisonDraft(comparison.emptyTripComparison()) });
  assert.equal(result.evaluations.length, 1);
  assert.equal(result.evaluations[0].modeCode, 'OWN_VEHICLE');
  assert(result.fares.every(fare => fare.price === null));
});

test('blank, negative, nonfinite and nonnumeric fares and missing times cannot enter a comparison', () => {
  for (const fare of ['', ' ', '-5', 'NaN', 'Infinity', '2junk', '1.999']) {
    const invalid = draft(); invalid.legs[0].fare = fare;
    assert.throws(() => comparison.resolveComparisonDraft(invalid), /fare for ride 1/);
  }
  for (const minutes of ['', '0', '-1', 'Infinity', 'abc']) {
    const invalid = draft(); invalid.rideHailingMinutes = minutes;
    assert.throws(() => comparison.resolveComparisonDraft(invalid), /total ride-hailing time/);
  }
  const invalid = draft(); invalid.rideHailingFare = '';
  assert.throws(() => comparison.resolveComparisonDraft(invalid), /fare quoted/);
});

test('explicit free fares are distinct from blanks and currency addition uses cents', () => {
  const value = draft(); value.legs[0].fare = '.10';
  value.legs[1].fare = '0.20'; value.rideHailingFare = '0';
  const plan = comparison.resolveComparisonDraft(value, now);
  assert.equal(comparison.commuteTotals(plan.commute).fare, .3);
  const result = calculator.calculateTripRecommendation({ ...input, comparison: plan });
  assert.equal(result.evaluations.find(ev => ev.modeCode === 'RIDE_HAILING').raw.fuelCost, 0);
});

test('engine rejects invalid direct plans, empty/oversized journeys and nonzero walking fare', () => {
  for (const commute of [{ legs: [], waitingMinutes: 0 },
    { legs: Array.from({ length: 9 }, () => ({ mode: 'BUS', fare: 1, minutes: 1 })), waitingMinutes: 0 },
    { legs: [{ mode: 'WALKING', fare: 1, minutes: 5 }], waitingMinutes: 0 },
    { legs: [{ mode: 'UNKNOWN', fare: 1, minutes: 5 }], waitingMinutes: 0 },
    { legs: [{ mode: 'BUS', fare: 1, minutes: 0 }], waitingMinutes: 0 }]) {
    assert.throws(() => calculator.calculateTripRecommendation({ ...input, comparison: { commute } }));
  }
  assert.throws(() => calculator.calculateTripRecommendation({ ...input, comparison: { rideHailing: { fare: 20, minutes: 0, enteredAt: now.toISOString() } } }));
});

test('saved setup restores commute assumptions but requires a fresh ride-hailing quote', () => {
  const saved = comparison.comparisonSetupForTemplate(draft());
  const serialized = JSON.stringify(saved);
  assert(!serialized.includes('rideHailingFare') && !serialized.includes('enteredAt') && !serialized.includes('180'));
  const restored = comparison.comparisonSetupFromParam(serialized);
  assert.equal(restored.commutingEnabled, true);
  assert.equal(restored.legs[1].fare, '20');
  assert.equal(restored.waitingMinutes, '7');
  assert.equal(restored.rideHailingEnabled, true);
  assert.equal(restored.rideHailingFare, '');
  assert.equal(restored.rideHailingMinutes, '');
  assert.throws(() => comparison.resolveComparisonDraft(restored), /fare quoted/);
});

test('old, malformed and unsupported saved configurations do not invent a journey', () => {
  for (const raw of [undefined, '', '{broken', 'null', JSON.stringify({ version: 2 }), 'x'.repeat(8001), JSON.stringify({ version: 1, commute: { legs: [] } })]) {
    const restored = comparison.comparisonSetupFromParam(raw);
    assert.equal(restored.commutingEnabled, false);
    assert.equal(restored.rideHailingFare, '');
  }
});

test('each saved vehicle is independently ranked with its own fuel price and efficiency', () => {
 const vehicles=[{vehicleId:'car',label:'Family car',efficiency:10,price:70,source:'DOE gasoline'},
 {vehicleId:'motor',label:'Work motor',efficiency:40,price:70,source:'DOE gasoline'},
 {vehicleId:'truck',label:'Truck',efficiency:8,price:60,source:'DOE diesel'}];
 const result=calculator.calculateTripRecommendation({...input,vehicles,comparison:{},weights:{fuelCost:1,travelTime:0}});
 assert.equal(result.evaluations.length,3);assert.equal(result.recommended.vehicleId,'motor');
 assert.equal(result.recommended.raw.fuelCost,52.5);
 assert.equal(result.evaluations.find(e=>e.vehicleId==='truck').raw.fuelCost,225);
 assert.equal(new Set(result.evaluations.map(e=>e.vehicleId)).size,3);
});
test('automatic commute totals use the provider whole-trip fare and duration',()=>{
 const result=calculator.calculateTripRecommendation({...input,comparison:{commute:{legs:[],waitingMinutes:0,
 automatic:{fare:35,minutes:48,fetchedAt:now.toISOString(),steps:[{label:'Bus 1',mode:'TRANSIT',minutes:20}]}}}});
 const commute=result.evaluations.find(e=>e.modeCode==='COMMUTING');assert.equal(commute.raw.fuelCost,35);assert.equal(commute.raw.travelTime,48);
});
