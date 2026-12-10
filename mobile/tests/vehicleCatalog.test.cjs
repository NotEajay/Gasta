const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const ts = require('../node_modules/typescript');
function load(file, mocks = {}) { const exports = {}; vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports, require: key => mocks[key] ?? {}, Date }); return exports; }
const api = load('lib/vehicleCatalog.ts');
const unknown = { id: 'ref', brand: 'Honda', model: 'TMX125 Alpha', year: null, fuel_type_id: null, fuel_efficiency_km_per_liter: null };
test('catalog combined searches match brand/model/punctuation without inventing specs', () => {
  assert.equal(api.searchVehicleCatalog([unknown], 'honda tmx125')[0].id, unknown.id);
  assert.equal(api.searchVehicleCatalog([unknown], 'not present').length, 0);
  assert.equal(api.searchVehicleCatalog([unknown], '').length, 0);
  assert.equal(api.catalogVehicleLabel(unknown), 'Honda TMX125 Alpha');
  assert.equal(api.catalogEfficiencyLabel(unknown), 'Enter your year, fuel and km/L');
});
test('catalog paginates beyond API limits, shares in-flight work, and caches successful reads', async () => {
  const calls = []; const all = Array.from({ length: 1003 }, (_, i) => ({ ...unknown, id: String(i) }));
  const supabase = { from() { const q = { select() { return q; }, order() { return q; }, async range(a, b) { calls.push([a, b]); return { data: all.slice(a, b + 1), error: null }; } }; return q; } };
  const service = load('lib/services/vehicles.ts', { '@/lib/supabase': { supabase } });
  const [a, b] = await Promise.all([service.fetchVehicleCatalog(), service.fetchVehicleCatalog()]);
  assert.equal(a.length, 1003); assert.equal(a, b); assert.equal(calls.length, 3);
  assert.equal((await service.fetchVehicleCatalog()).length, 1003); assert.equal(calls.length, 3);
});
test('failed catalog page is not cached as a partial catalog and can be retried', async () => {
  let fail = true;
  const supabase = { from() { const q = { select() { return q; }, order() { return q; }, async range() { return fail ? { data: null, error: Error('offline') } : { data: [unknown], error: null }; } }; return q; } };
  const service = load('lib/services/vehicles.ts', { '@/lib/supabase': { supabase } });
  await assert.rejects(() => service.fetchVehicleCatalog(), /offline/); fail = false;
  assert.equal((await service.fetchVehicleCatalog()).length, 1);
});
