const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
const { harness, find } = require('./componentHarness.cjs');
const root = path.resolve(__dirname, '..');
function load(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports });
  return exports;
}
const catalog = { id: 'catalog-car', brand: 'Toyota', model: 'Vios', year: 2024,
  fuel_type: { code: 'RON_95' }, fuel_efficiency_km_per_liter: 15 };
test('vehicle drafts and completed saves are one-use and isolated to their owner', () => {
  const s = load('lib/services/tripVehicleDraft.ts');
  s.stageTripVehicleDraft('owner', { efficiency: '15', catalog });
  assert.equal(s.consumeTripVehicleDraft('other'), null);
  assert.equal(s.consumeTripVehicleDraft('owner').catalog.id, catalog.id);
  assert.equal(s.consumeTripVehicleDraft('owner'), null);
  s.completeTripVehicleDraft('owner', { id: 'wrong', user_id: 'other' });
  assert.equal(s.consumeTripSavedVehicle('owner'), null);
  s.completeTripVehicleDraft('owner', { id: 'saved', user_id: 'owner' });
  assert.equal(s.consumeTripSavedVehicle('other'), null);
  assert.equal(s.consumeTripSavedVehicle('owner').id, 'saved');
  assert.equal(s.consumeTripSavedVehicle('owner'), null);
});
for (const existing of [[], [{ id: 'existing', user_id: 'owner', nickname: 'Current car', brand: 'Honda', model: 'City', year: 2023, fuel_efficiency_km_per_liter: 12 }]]) {
  test(`Trip can save a reviewed vehicle with ${existing.length} existing vehicles, without inventing a refill`, async () => {
    const transfer = load('lib/services/tripVehicleDraft.ts');
    transfer.stageTripVehicleDraft('owner', { efficiency: '17', catalog });
    const writes = [], navigated = [];
    const h = harness(path.join(root, 'app/(tabs)/vehicles.tsx'), {
      '@/lib/services/tripVehicleDraft': transfer,
      '@/constants/Theme': load('constants/Theme.ts'), '@/constants/fuelTypes': load('constants/fuelTypes.ts'),
      '@/constants/fuelTypePresentation': { getFuelTypePresentation: code => ({ primaryLabel: code }) },
      '@/context/AuthProvider': { useAuth: () => ({ user: { id: 'owner' }, loading: false }) },
      '@/context/TabBarVisibility': { useTabBarScrollHandler: () => () => {} },
      '@/lib/supabase': { isSupabaseConfigured: true },
      '@/lib/format': { formatCurrency: value => `₱${value}`, formatDate: () => '' },
      'expo-router': { useRouter: () => ({ navigate: route => navigated.push(route) }) },
      'react-native': { Alert: { alert() {} } },
      '@/lib/services/vehicles': {
        fetchVehicles: async () => existing, fetchArchivedVehicles: async () => [], fetchSharedVehicles: async () => [],
        fetchVehicleCatalog: async () => [catalog], fetchFuelTypeIdByCode: async code => code,
        createVehicle: async input => { writes.push(input); return { ...input, user_id: input.userId, id: 'new-car' }; },
      },
    });
    await h.flush({}); await h.flush();
    const input = label => find(h.tree, n => n.props?.label === label);
    assert.equal(input('Brand').props.value, 'Toyota');
    assert.equal(input('Fuel efficiency (km/L)').props.value, '17');
    assert.equal(input('Last refill price (₱/L, optional)').props.value, '');
    await find(h.tree, n => n.props?.label === 'Add vehicle').props.onPress(); await h.flush();
    assert.equal(writes.length, 1); assert.equal(writes[0].userId, 'owner');
    assert.equal(writes[0].fuelTypeId, 'RON_95'); assert.equal(writes[0].fuelEfficiencyKmPerLiter, 17);
    assert.equal(writes[0].catalogId, catalog.id); assert.equal(writes[0].lastRefillPrice, undefined);
    assert.equal(navigated.at(-1), '/(tabs)/trip');
    assert.equal(transfer.consumeTripSavedVehicle('owner').id, 'new-car'); h.unmount();
  });
}

test('model-only reference requires reviewed year, fuel and efficiency before it can become a saved vehicle',async()=>{
 const transfer=load('lib/services/tripVehicleDraft.ts');
 const reference={...catalog,id:'model-reference',year:null,fuel_type:null,fuel_type_id:null,fuel_efficiency_km_per_liter:null};
 transfer.stageTripVehicleDraft('owner',{efficiency:'',catalog:reference});const writes=[];
 const h=harness(path.join(root,'app/(tabs)/vehicles.tsx'),{
  '@/lib/services/tripVehicleDraft':transfer,'@/constants/Theme':load('constants/Theme.ts'),'@/constants/fuelTypes':load('constants/fuelTypes.ts'),
  '@/constants/fuelTypePresentation':{getFuelTypePresentation:code=>({primaryLabel:code})},
  '@/context/AuthProvider':{useAuth:()=>({user:{id:'owner'},loading:false})},'@/context/TabBarVisibility':{useTabBarScrollHandler:()=>()=>{}},
  '@/lib/supabase':{isSupabaseConfigured:true},'@/lib/format':{formatCurrency:()=>'',formatDate:()=>''},'react-native':{Alert:{alert(){}}},
  'expo-router':{useRouter:()=>({navigate(){}})},
  '@/lib/services/vehicles':{fetchVehicles:async()=>[],fetchArchivedVehicles:async()=>[],fetchSharedVehicles:async()=>[],fetchVehicleCatalog:async()=>[reference],fetchFuelTypeIdByCode:async code=>code,createVehicle:async input=>{writes.push(input);return{...input,id:'saved',user_id:'owner'}}},
 });
 await h.flush({});const input=label=>find(h.tree,n=>n.props?.label===label);
 assert.equal(input('Year').props.value,'');assert.equal(input('Fuel type').props.value,'');assert.equal(input('Fuel efficiency (km/L)').props.value,'');
 await input('Add vehicle').props.onPress();await h.flush();assert.equal(writes.length,0);
 input('Year').props.onChangeText('2024');input('Fuel type').props.onChange('DIESEL');input('Fuel efficiency (km/L)').props.onChangeText('14.5');await h.flush();
 await input('Add vehicle').props.onPress();assert.equal(writes.length,1);assert.equal(writes[0].catalogId,'model-reference');assert.equal(writes[0].fuelEfficiencyKmPerLiter,14.5);h.unmount();
});
