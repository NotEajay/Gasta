const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const ts = require('../node_modules/typescript');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/selectedTripFuelCost.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: exportsObject });
const { selectedTripFuelCost } = exportsObject;
const own = (fuelCost, vehicleId) => ({ modeCode: 'OWN_VEHICLE', vehicleId, raw: { fuelCost } });
const trip = (evaluations, vehicle = null, mode = 'OWN_VEHICLE') => ({ mode_evaluations: evaluations, vehicle_id: vehicle, recommended_mode_code: mode });
test('one legacy vehicle is counted once', () => assert.equal(selectedTripFuelCost(trip([own(100)])), 100));
test('saved vehicle wins regardless of evaluation order or other alternative prices', () => {
  assert.equal(selectedTripFuelCost(trip([own(100, 'sedan'), own(140, 'suv')], 'suv')), 140);
  assert.equal(selectedTripFuelCost(trip([own(140, 'suv'), own(100, 'sedan')], 'sedan')), 100);
});
test('manual recommendation can coexist with saved vehicles', () => assert.equal(selectedTripFuelCost(trip([own(100, ''), own(140, 'suv')])), 100));
test('commuting and ride hailing recommendations do not become fuel expense', () => {
  for (const mode of ['COMMUTING', 'RIDE_HAILING', 'JEEPNEY']) assert.equal(selectedTripFuelCost(trip([own(100)], null, mode)), null);
});
test('unknown, missing, malformed and ambiguous historical data are excluded', () => {
  for (const record of [trip([own(100, 'sedan')], 'missing'), trip([own(100), own(140)]),
    trip([own(100, 'sedan'), own(140, 'sedan')], 'sedan'), trip(null), trip({}),
    trip([null]), trip([own(-1)]), trip([own('NaN')]), trip([own(Infinity)]), trip([own(true)]), trip([own(Number.MAX_SAFE_INTEGER + 1)])]) {
    assert.equal(selectedTripFuelCost(record), null);
  }
});
test('zero and decimal prices are handled without string concatenation', () => {
  assert.equal(selectedTripFuelCost(trip([own(0)])), 0);
  assert.equal(selectedTripFuelCost(trip([own('105.50')])), 105.5);
});
