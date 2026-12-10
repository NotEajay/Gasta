const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../node_modules/typescript');
const { harness, find } = require('./componentHarness.cjs');
const root = path.resolve(__dirname, '..');
function modules(mocks = {}) {
  const cache = {};
  function load(name) {
    if (name in mocks) return mocks[name];
    if (name in cache) return cache[name];
    const file = path.join(root, name.replace(/^@\//, '') + '.ts');
    const exports = cache[name] = {};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText, { exports, require: load, Date, console, Number, Error });
    return exports;
  }
  return load;
}
const load = modules();
const mcda = load('@/lib/mcda');
const calculator = load('@/lib/tripCalculator');
const weights = { fuelCost: .6, travelTime: .4 };
const input = { distanceKm: 28, fuelPricePerLiter: 70, fuelEfficiencyKmPerLiter: 14, weights, ownVehicleTravelTimeMinutes: 40 };
test('fuel units, unrounded formula, route duration, ranking and vehicle change', () => {
  const result = calculator.calculateTripRecommendation(input);
  const own = result.evaluations.find(row => row.modeCode === 'OWN_VEHICLE');
  assert.equal(own.raw.fuelCost, 140); assert.equal(own.raw.travelTime, 40);
  assert.equal(result.recommended, result.evaluations[0]);
  const next = calculator.calculateTripRecommendation({ ...input, distanceKm: 29, fuelEfficiencyKmPerLiter: 12 });
  assert.equal(next.evaluations.find(row => row.modeCode === 'OWN_VEHICLE').raw.fuelCost, 29 / 12 * 70);
  assert(result.evaluations.every(row => Number.isFinite(row.weightedScore)));
});
test('equal criteria and single mode normalize without division by zero; ties stay stable', () => {
  const modes = ['OWN_VEHICLE', 'JEEPNEY'].map(modeCode => ({ modeCode, fuelCost: 50, travelTime: 10 }));
  const scores = mcda.evaluateModes(modes, weights);
  assert(scores.every(row => row.weightedScore === 1));
  assert.equal(mcda.getRecommendedMode(scores), 'OWN_VEHICLE');
  assert.equal(mcda.evaluateModes([modes[0]], weights)[0].weightedScore, 1);
  assert.equal(mcda.normalizeCriterion(20, 10, 30), .5);
});
test('invalid/zero efficiency, non-finite numbers, overflow and malformed weights fail safely', () => {
  for (const value of [0, -1, NaN, Infinity]) {
    assert.throws(() => calculator.calculateTripRecommendation({ ...input, fuelEfficiencyKmPerLiter: value }));
  }
  assert.throws(() => calculator.calculateTripRecommendation({ ...input, fuelPricePerLiter: Infinity }));
  assert.throws(() => calculator.calculateTripRecommendation({ ...input, fuelEfficiencyKmPerLiter: 1e-308, fuelPricePerLiter: 1e308 }));
  for (const invalid of [{ fuelCost: -1, travelTime: 2 }, { fuelCost: .8, travelTime: .8 }, { fuelCost: NaN, travelTime: 1 }]) {
    assert.equal(mcda.weightsSumToOne(invalid), false);
    assert.throws(() => calculator.calculateTripRecommendation({ ...input, weights: invalid }));
  }
});
function priceResolver({ bulletin = { id: 'week', bulletin_date: '2026-10-05' }, bulletinError = false, verified = [], area = [75], region = [60] } = {}) {
  const calls = [];
  const resolve = modules({
    '@/lib/supabase': { supabase: { from: table => { assert.equal(table, 'fuel_types'); return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { code: 'RON_91', name: 'Gasoline' }, error: null }) }) }) }; } } },
    '@/lib/services/communityReports': { fetchFreshVerifiedPrices: async (...args) => { calls.push(['verified', ...args]); return verified; } },
    '@/lib/services/fuelPrices': {
      fetchLatestBulletinForRegion: async () => { if (bulletinError) throw Error('raw DB error'); return bulletin; },
      fetchFuelPricesForBulletin: async (id, regionCode, fuel, areaName) => { calls.push(['doe', id, regionCode, fuel, areaName]); return (areaName ? area : region).map(price_per_liter => ({ price_per_liter })); },
    },
  })('@/lib/services/tripFuelPrice').resolveTripFuelPrice;
  return { resolve: () => resolve({ fuelTypeId: 'fuel', regionCode: 'NCR', areaName: 'Quezon City', now: new Date('2026-10-09T00:00:00Z') }), calls };
}
test('DOE area beats region; invalid prices cannot become estimates', async () => {
  assert.equal((await priceResolver().resolve()).price.pricePerLiter, 75);
  const regional = await priceResolver({ area: [NaN, Infinity, 0] }).resolve();
  assert.equal(regional.price.source, 'doe_region'); assert.equal(regional.price.pricePerLiter, 60);
});
for (const [name, overrides] of [['normal', {}], ['no bulletin', { bulletin: null }], ['bulletin failure', { bulletinError: true }]]) {
  test(`fresh verified community beats DOE (${name}), without claiming an exact branch/locality`, async () => {
    const result = await priceResolver({ ...overrides, verified: [{ reported_price: 80, verified_at: '2026-10-08T00:00:00Z', station_name: 'Quezon City Road' }] }).resolve();
    assert.equal(result.price.source, 'community_verified'); assert.equal(result.price.pricePerLiter, 80);
    assert.equal(result.price.locality, 'region'); assert.equal(result.price.areaName, null);
    assert.equal(result.price.bulletinDate, null); assert.match(result.price.detail, /verified Oct 8/);
  });
}
test('pending and stale reports stay outside the trusted view; empty trusted view falls back to DOE', async () => {
  const sql = fs.readFileSync(path.resolve(root, '../supabase/migrations/20240812000005_community_fuel_stations.sql'), 'utf8');
  const view = sql.slice(sql.indexOf('create or replace view public.fresh_verified_community_prices'), sql.indexOf('--', sql.indexOf("and r.verified_at >= now() - interval '7 days'")));
  assert.match(view, /r.status = 'verified'/); assert.match(view, /r.verified_at >= now\(\) - interval '7 days'/);
  const empty = priceResolver({ verified: [] });
  assert.equal((await empty.resolve()).price.source, 'doe_area');
  assert.deepEqual(empty.calls.find(c => c[0] === 'verified'), ['verified', 'NCR', 'RON_91']);
});
test('no trusted price is unavailable, with no fabricated fallback', async () => {
  const result = await priceResolver({ area: [], region: [], verified: [{ reported_price: Infinity }] }).resolve();
  assert.equal(result.status, 'unavailable'); assert.equal(result.reason, 'no_doe_price');
  assert.equal((await priceResolver({ bulletin: null }).resolve()).reason, 'no_bulletin');
});
function savedService(vehicle = { id: 'v1', archived_at: null }, error = null) {
  let inserts = [];
  const supabase = { from: table => table === 'vehicles' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: vehicle, error }) }) }) } : {
    insert: data => { inserts.push({ table, data }); return { select: () => ({ single: async () => ({ data: { id: 'saved', ...data }, error: null }) }) }; },
  } };
  const loader = modules({ '@/lib/supabase': { supabase } });
  return { ...loader('@/lib/services/savedTrips'), history: loader('@/lib/services/trips').logTripToHistory, inserts };
}
const saveInput = { userId: 'user', name: 'Commute', vehicleId: 'v1', distanceKm: 28, weights, originLabel: 'Start', destinationLabel: 'End' };
test('saved templates preserve route setup, while history preserves evaluations', async () => {
  const service = savedService();
  await service.createSavedTrip(saveInput);
  await service.history({ ...saveInput, evaluations: calculator.calculateTripRecommendation(input).evaluations, recommendedModeCode: 'OWN_VEHICLE' });
  assert.equal(service.inserts[0].table, 'saved_trips'); assert.equal(service.inserts[0].data.distance_km, 28);
  assert.equal(service.inserts[0].data.vehicle_id, 'v1'); assert.equal(service.inserts[0].data.origin_label, 'Start');
  assert.equal(service.inserts[1].table, 'trip_records'); assert(service.inserts[1].data.mode_evaluations.length > 0);
});
for (const [name, vehicle, error] of [['archived', { id: 'v1', archived_at: '2026-10-09' }, null], ['missing/revoked', null, null], ['read failure', null, { code: 'network', message: 'secret DB text' }]]) {
  test(`${name} vehicle blocks template and history writes before insert`, async () => {
    const service = savedService(vehicle, error);
    await assert.rejects(service.createSavedTrip(saveInput), /vehicle.*(archived|unavailable)/);
    await assert.rejects(service.history({ ...saveInput, evaluations: [] }), /vehicle.*(archived|unavailable)/);
    assert.equal(service.inserts.length, 0);
  });
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function tripScreen(options = {}) {
  const timers = new Map(); let timerId = 0;
  let vehicles = options.vehicles ?? [{ id: 'v1', nickname: 'Car', brand: 'Toyota', model: 'Vios', fuel_type_id: 'gas', fuel_efficiency_km_per_liter: 14, last_refill_price: 1 }, { id: 'v2', nickname: 'Truck', brand: 'Toyota', model: 'Hilux', fuel_type_id: 'diesel', fuel_efficiency_km_per_liter: 7 }];
  const params = options.params ?? { origin: 'Start', destination: 'End', vehicleId: 'v1', templateName: 'Commute' };
  let transportPlan = {};
  const user = { id: 'user' }, alerts = [], saves = [], logs = [], routes = [], prices = [], pushes = [], calculations = [], originRestores = [];
  const navigation = { navigate: value => pushes.push(value), push: value => pushes.push(value), setParams: updates => { if (!options.retainParams) Object.assign(params, updates); } };
  const mocks = {
    'expo-router': { useLocalSearchParams: () => params, useRouter: () => navigation },
    'react-native': { Alert: { alert: (...args) => alerts.push(args) }, Keyboard: { dismiss() {} } },
    '@/context/AuthProvider': { useAuth: () => ({ user }) },
    '@/context/TabBarVisibility': { useTabBarScrollHandler: () => () => {} },
    '@/lib/useTheme': { useTheme: () => ({}) },
    '@/lib/supabase': { isSupabaseConfigured: true },
    '@/lib/format': { formatPeso: n => `₱${n.toFixed(2)}`, transportModeLabel: code => code },
    '@/lib/services/vehicles': { fetchVehicleCatalog: async () => [], fetchTripVehicles: async () => vehicles },
    ...(options.vehicleDraft ? {'@/lib/services/tripVehicleDraft': options.vehicleDraft} : {}),
    '@/lib/services/routeSelection': { consumeRouteSelection: options.consumeRouteSelection ?? (() => null) },
    '@/lib/services/savedTrips': { createSavedTrip: async value => { saves.push(value); return options.save ? options.save(value) : {}; } },
    '@/lib/services/trips': { logTripToHistory: async value => { logs.push(value); return options.history ? options.history(value) : {}; } },
    '@/lib/services/googleGeocoding': { getReadableAddress: value => value, searchPlaces: async () => { throw Error('Legacy geocoding endpoint must not be used'); } },
    '@/lib/services/savedTripOrigin': { restoreSavedTripOrigin: async (...args) => { originRestores.push(args); return options.restoreOrigin ? options.restoreOrigin(...args) : { displayName: args[0], latitude: 14.6, longitude: 121 }; }, SavedTripOriginError: class extends Error {} },
    '@/lib/services/googlePlacesAutocomplete': { searchPlaceSuggestions: async () => [{ placeId: 'new', description: 'New origin' }], resolvePlaceSuggestion: options.resolvePlace ?? (async () => ({ description: 'New origin', latitude: 15, longitude: 120 })), PlacesAutocompleteError: class extends Error {} },
    '@/lib/services/automaticTripComparison': { automaticTripComparison: options.transport ?? (async () => transportPlan) },
    '@/lib/services/googleMaps': { DirectionsError: class extends Error {}, getDrivingRoute: async (...args) => { routes.push(args); return options.route ? options.route(...args) : { distanceKm: 28, durationMinutes: 40, coordinates: [] }; } },
    '@/lib/services/location': { regionFromCoordinates: lat => lat < 15 ? 'NCR' : 'NORTH_LUZON', reverseGeocodeCityOnly: options.city ?? (async () => 'Quezon City'), matchBulletinArea: city => city },
    '@/lib/services/fuelPrices': { fetchLatestBulletinForRegion: async () => ({ id: 'week' }), fetchBulletinAreas: async () => ['Quezon City'] },
    '@/lib/services/tripFuelPrice': { resolveTripFuelPrice: async value => { prices.push(value); if (options.price) return options.price(value); return { status: 'ok', price: { pricePerLiter: value.fuelTypeId === 'diesel' ? 60 : 70, sourceLabel: 'DOE bulletin', detail: 'DOE area estimate' } }; } },
  };
  for (const name of ['@/constants/Theme', '@/constants/home', '@/constants/mcda', '@/constants/tripDefaults', '@/lib/tripFares', '@/lib/mcda', '@/lib/tripCalculator']) mocks[name] = load(name);
  mocks['@/lib/tripCalculator'] = { calculateTripRecommendation: value => { calculations.push(value); return calculator.calculateTripRecommendation(value); } };
  const h = harness(path.join(root, 'app/(tabs)/trip/index.tsx'), mocks, 'ios', {
    AbortController, console: { log() {}, warn() {} },
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
  });
  return { h, setTransport: value => { transportPlan = value; }, params, alerts, saves, logs, routes, prices, pushes, calculations, originRestores, setVehicles: value => { vehicles = value; },
    async settle() { await h.flush({}); for (let i = 0; i < 3; i++) { const batch = [...timers.values()]; timers.clear(); batch.forEach(fn => fn()); await h.flush(); } },
    async compareAndSave() {
      await find(h.tree,n=>n.props?.label==='Compare trip costs').props.onPress();
      await h.flush();
      const footer=find(h.tree,n=>n.props?.testID==='trip-summary-footer');
      const save=footer && find(footer,n=>n.props?.label==='Save to history');
      if(save) await save.props.onPress();
      await h.flush();
    },
    button: label => find(h.tree, n => n.props?.label === label),
    textField: placeholder => find(h.tree, n => n.props?.placeholder === placeholder),
    own: () => logs.at(-1)?.evaluations.find(row => row.modeCode === 'OWN_VEHICLE' && (!row.vehicleId || find(h.tree, n => n.props?.accessibilityLabel === `${vehicles.find(v=>v.id===row.vehicleId)?.nickname}, ${vehicles.find(v=>v.id===row.vehicleId)?.fuel_efficiency_km_per_liter} kilometers per liter` && n.props.accessibilityState?.selected))),
  };
}
test('station handoff overrides old route text with exact endpoints and retains optimizer pricing', async () => {
  let pending = { origin: { displayName: 'Current location', latitude: 15.1, longitude: 120.6, directionsValue: '15.1,120.6' },
    destination: { displayName: 'Caltex Naga branch', latitude: 13.63, longitude: 123.19, directionsValue: '13.63,123.19' } };
  const s = tripScreen({ consumeRouteSelection: () => { const next = pending; pending = null; return next; } });
  await s.settle();
  assert.equal(s.textField('Search starting point').props.value, 'Current location');
  assert.equal(s.textField('Search destination').props.value, 'Caltex Naga branch');
  assert.deepEqual(s.routes.at(-1), ['15.1,120.6', '13.63,123.19']);
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.own().raw.fuelCost, 140);
  s.h.focus(); await s.settle();
  assert.equal(s.textField('Search destination').props.value, 'Caltex Naga branch');
  s.h.unmount();
});
test('complete route + active vehicle + DOE comparison uses the shown metrics, not last-refill price', async () => {
  const s = tripScreen(); await s.settle(); await s.compareAndSave(); await s.h.flush();
  assert.equal(s.own().raw.fuelCost, 140); assert.equal(s.own().raw.travelTime, 40);
  assert.equal(s.logs.length, 1); assert.equal(s.logs[0].distanceKm, 28); assert.equal(s.logs[0].vehicleId, 'v1');
  assert.deepEqual({ ...s.prices.find(p=>p.fuelTypeId==='gas' && p.areaName==='Quezon City') }, { fuelTypeId: 'gas', regionCode: 'NCR', areaName: 'Quezon City' });
  s.h.unmount();
});
test('manual override is trip-only; invalid suffix is rejected; switching off restores DOE', async () => {
  const s = tripScreen(); await s.settle(); s.button('Use my own price').props.onPress(); await s.h.flush();
  s.textField('Enter price per liter').props.onChangeText('80junk'); await s.h.flush();
  await s.compareAndSave(); assert.equal(s.logs.length, 0);
  s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  await s.compareAndSave(); await s.h.flush(); assert.equal(s.own().raw.fuelCost, 160);
  s.button('Use automatic price').props.onPress(); await s.h.flush();
  await s.compareAndSave(); await s.h.flush(); assert.equal(s.own().raw.fuelCost, 140);
  assert.equal(s.saves.length, 0); s.h.unmount();
});
test('Other/manual vehicle price input actually feeds calculation', async () => {
  const s = tripScreen({ vehicles: [], params: { origin: 'Start', destination: 'End', vehicleId: 'manual' } });
  await s.settle(); s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.own().raw.fuelCost, 160); assert.equal(s.logs[0].vehicleId, null); s.h.unmount();
});
test('vehicle switch recalculates efficiency, fuel and cost', async () => {
  const s = tripScreen(); await s.settle();
  find(s.h.tree, n => n.props?.accessibilityLabel === 'Truck, 7 kilometers per liter').props.onPress(); await s.h.flush();
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.own().raw.fuelCost, 240); assert(s.prices.some(p=>p.fuelTypeId==='diesel')); s.h.unmount();
});
test('failed replacement route cannot reuse old metrics or save a stale comparison', async () => {
  let fail = false; const s = tripScreen({ route: async () => { if (fail) throw Error('raw Google secret'); return { distanceKm: 28, durationMinutes: 40 }; } });
  await s.settle(); fail = true; s.textField('Search destination').props.onChangeText('Missing road'); await s.settle();
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.logs.length, 0); assert.equal(s.own(), undefined);
  assert(find(s.h.tree, n => typeof n.props?.children === 'string' && /Couldn.t retrieve a route/.test(n.props.children)));
  assert(!find(s.h.tree, n => n.props?.children === 'raw Google secret')); s.h.unmount();
});
test('successful route replacement and fresh comparison use new distance/time', async () => {
  const s = tripScreen({ route: async (_origin, dest) => ({ distanceKm: dest === 'New end' ? 42 : 28, durationMinutes: dest === 'New end' ? 60 : 40 }) });
  await s.settle(); s.textField('Search destination').props.onChangeText('New end'); await s.settle();
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.own().raw.fuelCost, 210); assert.equal(s.own().raw.travelTime, 60); assert.equal(s.logs[0].distanceKm, 42); s.h.unmount();
});
test('save success captures correct setup and blocks duplicate taps before rerender', async () => {
  const pending = deferred(); const s = tripScreen({ save: () => pending.promise }); await s.settle();
  await s.compareAndSave(); await s.h.flush();
  const button = s.button('Save as template'); const first = button.props.onPress(); const second = button.props.onPress();
  assert.equal(s.saves.length, 1); assert.equal(s.saves[0].vehicleId, 'v1'); assert.equal(s.saves[0].distanceKm, 28);
  await s.h.flush(); assert.equal(s.button('Saving…').props.disabled, true);
  pending.resolve({}); await Promise.all([first, second]); await s.h.flush();
  assert(find(s.h.tree, n => n.props?.children === 'Route saved'));
  assert(find(s.h.tree, n => n.props?.testID === 'template-save-feedback'));
  assert.equal(s.alerts.length, 0); s.h.unmount();
});
test('save failure remains friendly and permits retry; compare double tap cannot double-log', async () => {
  const history = deferred(); const s = tripScreen({ save: async () => { throw Error('private Postgres constraint'); }, history: () => history.promise }); await s.settle();
  const compare = s.button('Compare trip costs'); const first = compare.props.onPress(); const second = compare.props.onPress();
  await s.h.flush(); await s.h.flush();
  assert.equal(s.logs.length, 0); await Promise.all([first, second]); await s.h.flush();
  const saving=s.button('Save to history').props.onPress();
  assert.equal(s.logs.length,1); history.resolve({}); await saving; await s.h.flush();
  await s.button('Save as template').props.onPress(); await s.h.flush();
  assert.equal(s.saves.length, 1); assert(find(s.h.tree, n => typeof n.props?.children === 'string' && /Check your connection and try again/.test(n.props.children)));
  assert(!find(s.h.tree, n => n.props?.children === 'private Postgres constraint'));
  assert.equal(s.button('Save as template').props.disabled, false); s.h.unmount();
});
test('focus refresh removes a missing/archived vehicle without silently selecting a different one', async () => {
  const s = tripScreen(); await s.settle(); s.setVehicles([{ id: 'v2', nickname: 'Truck', brand: 'Toyota', model: 'Hilux', fuel_type_id: 'diesel', fuel_efficiency_km_per_liter: 7 }]);
  s.h.focus(); await s.h.flush();
  assert(find(s.h.tree, n => n.props?.accessibilityLabel === 'Other vehicle, enter details manually' && n.props.accessibilityState.selected));
  await s.compareAndSave(); assert.equal(s.logs.length, 0); s.h.unmount();
});
test('typing while a place detail request is pending cannot restore the old location', async () => {
  const detail = deferred(); const s = tripScreen({ resolvePlace: () => detail.promise }); await s.settle();
  s.textField('Search starting point').props.onChangeText('New origin'); await s.settle();
  const select = find(s.h.tree, n => n.props?.accessibilityLabel === 'Use New origin').props.onPress();
  await s.h.flush(); s.textField('Search starting point').props.onChangeText('Different origin'); await s.h.flush();
  detail.resolve({ description: 'Old selection', latitude: 15, longitude: 120 }); await select; await s.h.flush();
  assert.equal(s.textField('Search starting point').props.value, 'Different origin'); s.h.unmount();
});
test('moving origins changes region immediately while city lookup is pending, without the old area', async () => {
  const city = deferred(); const s = tripScreen({ city: lat => lat < 15 ? Promise.resolve('Quezon City') : city.promise }); await s.settle();
  s.textField('Search starting point').props.onChangeText('New origin'); await s.settle();
  await find(s.h.tree, n => n.props?.accessibilityLabel === 'Use New origin').props.onPress(); await s.h.flush();
  assert.equal(s.prices.at(-1).regionCode, 'NORTH_LUZON'); assert.equal(s.prices.at(-1).areaName, null);
  city.resolve('Baguio'); await s.h.flush(); assert.equal(s.prices.at(-1).areaName, 'Baguio'); s.h.unmount();
});
test('focusing a resolved origin preserves coordinates and map navigation carries both point identities', async () => {
  const s = tripScreen(); await s.settle(); const before = s.prices.length;
  s.textField('Search starting point').props.onFocus(); await s.h.flush(); assert.equal(s.prices.length, before);
  s.textField('Search destination').props.onChangeText('New origin'); await s.settle();
  await find(s.h.tree, n => n.props?.accessibilityLabel === 'Use New origin').props.onPress(); await s.h.flush();
  find(s.h.tree, n => n.props?.accessibilityLabel === 'Choose origin and destination on a map').props.onPress();
  assert.equal(s.pushes.at(-1).params.originLatitude, '14.6'); assert.equal(s.pushes.at(-1).params.destinationLatitude, '15'); s.h.unmount();
});
function mapScreen(options = {}) {
  const params = options.params ?? { origin: 'Start', destination: 'End', originLatitude: '14.6', originLongitude: '121', destinationLatitude: '15', destinationLongitude: '120' };
  const published = [], routes = []; const pendingTimers = new Map(); let timerId = 0;
  const h = harness(path.join(root, 'app/(tabs)/trip/pick-map.tsx'), {
    'expo-router': { useLocalSearchParams: () => params, useRouter: () => ({ back() {} }) },
    '@/lib/services/location': { resolveCurrentPlace: async () => null, getLocationError: () => 'Location permission was not granted. You can still tap the map.' },
    'expo-location': { requestForegroundPermissionsAsync: async () => ({ status: 'denied' }), reverseGeocodeAsync: async () => [], Accuracy: { Balanced: 'balanced' } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '@/hooks/useResponsive': { useResponsive: () => ({ width: 375, scale: n => n, horizontalPadding: 16, isLandscape: false }) },
    '@/lib/useTheme': { useTheme: () => ({}) },
    '@/lib/supabase': { isSupabaseConfigured: true },
    '@/components/maps/TripMap': { MapView: 'MapView', Marker: 'Marker', Polyline: 'Polyline' },
    '@/lib/services/routeSelection': { publishRouteSelection: value => published.push(value) },
    '@/lib/services/automaticTripComparison': { automaticTripComparison: options.transport ?? (async () => transportPlan) },
    '@/lib/services/googleMaps': { DirectionsError: class extends Error {}, getDrivingRoute: async (...args) => { routes.push(args); return options.route ? options.route(...args) : { distanceKm: 28, durationMinutes: 40, coordinates: [] }; } },
    '@/lib/services/googleGeocoding': { GeocodingError: class extends Error {}, getReadableAddress: value => value, reverseGeocode: options.reverse ?? (async lat => ({ formattedAddress: `Location ${lat}` })) },
    '@/lib/services/googlePlacesAutocomplete': { PlacesAutocompleteError: class extends Error {}, searchPlaceSuggestions: async () => [] },
    '@/constants/regions': load('@/constants/regions'), '@/constants/Theme': load('@/constants/Theme'),
  }, 'ios', { AbortController, setTimeout: fn => { pendingTimers.set(++timerId, fn); return timerId; }, clearTimeout: id => pendingTimers.delete(id) });
  return { h, routes, published, apply: () => find(h.tree, n => n.props?.label === 'Use this route'), map: () => find(h.tree, n => n.type === 'MapView') };
}
test('map picker reopens with both coordinates and returns matching display names/coordinates', async () => {
  const s = mapScreen(); await s.h.flush({}); assert(s.apply()); s.apply().props.onPress();
  assert.equal(s.published[0].origin.displayName, 'Start'); assert.equal(s.published[0].origin.latitude, 14.6);
  assert.equal(s.published[0].destination.displayName, 'End'); assert.equal(s.published[0].destination.longitude, 120);
  assert.equal(s.routes[0][0], '14.6,121'); assert.equal(s.routes[0][1], '15,120'); s.h.unmount();
});
test('two rapid map taps keep the most recent address, even if the first geocode resolves last', async () => {
  const first = deferred(), second = deferred();
  const s = mapScreen({ reverse: lat => lat === 16 ? first.promise : second.promise }); await s.h.flush({});
  const one = s.map().props.onPress({ nativeEvent: { coordinate: { latitude: 16, longitude: 121 } } });
  const two = s.map().props.onPress({ nativeEvent: { coordinate: { latitude: 17, longitude: 122 } } });
  second.resolve({ formattedAddress: 'Latest tap' }); await two; await s.h.flush();
  first.resolve({ formattedAddress: 'Old tap' }); await one; await s.h.flush();
  assert.equal(find(s.h.tree, n => n.props?.placeholder === 'Search start location...').props.value, 'Latest tap');
  s.apply().props.onPress(); assert.equal(s.published[0].origin.latitude, 17); s.h.unmount();
});
test('clearing a map endpoint invalidates a late Directions response', async () => {
  const request = deferred(); const s = mapScreen({ route: () => request.promise }); await s.h.flush({});
  find(s.h.tree, n => n.props?.placeholder === 'Search destination...').props.onChangeText(''); await s.h.flush();
  request.resolve({ distanceKm: 999, durationMinutes: 999, coordinates: [] }); await s.h.flush();
  assert.equal(s.apply(), null); assert(!find(s.h.tree, n => n.props?.distanceKm === 999)); s.h.unmount();
});
test('Directions service rejects malformed metrics and converts raw failures into friendly messages', async () => {
  for (const data of [{ distanceKm: Infinity, durationMinutes: 40 }, { distanceKm: 28, durationMinutes: NaN }, { distanceKm: 0, durationMinutes: 40 }]) {
    const service = modules({ '@/lib/supabase': { supabase: { functions: { invoke: async () => ({ data, error: null }) } } } })('@/lib/services/googleMaps');
    await assert.rejects(service.getDrivingRoute('Start', 'End'), error => error.code === 'invalid_response');
  }
  const service = modules({ '@/lib/supabase': { supabase: { functions: { invoke: async () => { throw Error('raw Google token'); } } } } })('@/lib/services/googleMaps');
  await assert.rejects(service.getDrivingRoute('Start', 'End'), error => error.code === 'network' && !error.message.includes('token'));
});
test('trip vehicle catalog includes owned and active shared profiles, excluding archived/revoked shares', async () => {
  const rows = [{ id: 'own', user_id: 'user', archived_at: null }, { id: 'shared', user_id: 'owner', archived_at: null, fuel_type_id: 'diesel', fuel_efficiency_km_per_liter: 8 }, { id: 'archived', user_id: 'owner', archived_at: '2026-10-01' }, { id: 'revoked', user_id: 'owner', archived_at: null }];
  const shares = [{ vehicleID: 'shared', shared_with: 'user', role: 'Driver', revoked: false }, { vehicleID: 'archived', shared_with: 'user', role: 'Member', revoked: false }, { vehicleID: 'revoked', shared_with: 'user', role: 'Viewer', revoked: true }];
  const supabase = { from: table => {
    let filters = [], ids = null;
    const query = { select() { return query; }, eq(key, value) { filters.push(row => row[key] === value); return query; }, is(key, value) { filters.push(row => row[key] === value); return query; }, in(key, values) { ids = values; filters.push(row => values.includes(row[key])); return query; },
      order: async () => ({ data: (table === 'vehicles' ? rows : shares).filter(row => filters.every(fn => fn(row))), error: null }),
      then(resolve) { return query.order().then(resolve); },
    }; return query;
  } };
  const service = modules({ '@/lib/supabase': { supabase } })('@/lib/services/vehicles');
  const result = await service.fetchTripVehicles('user');
  assert.deepEqual(Array.from(result, row => row.id), ['own', 'shared']);
  assert.equal(result[1].fuel_type_id, 'diesel'); assert.equal(result[1].fuel_efficiency_km_per_liter, 8);
});
for (const [screen, serviceName, method, empty] of [['saved', 'savedTrips', 'fetchSavedTrips', 'No saved trips yet. Save a template from New trip.'], ['history', 'trips', 'fetchRecentTrips', 'No trip history yet. Compare a trip, then choose Save to history to keep it.']]) {
  test(`${screen} refreshes on focus and shows a friendly retry state on query failure`, async () => {
    let fail = true, calls = 0; const user = { id: 'user' };
    const h = harness(path.join(root, `app/(tabs)/trip/${screen}.tsx`), {
      'expo-router': { useRouter: () => ({ push() {} }) },
      '@/context/AuthProvider': { useAuth: () => ({ user, loading: false }) },
      '@/context/TabBarVisibility': { useTabBarScrollHandler: () => () => {} },
      '@/lib/useTheme': { useTheme: () => ({}) }, '@/constants/Theme': load('@/constants/Theme'),
      '@/lib/supabase': { isSupabaseConfigured: true },
      [`@/lib/services/${serviceName}`]: { [method]: async () => { calls++; if (fail) throw Error('raw SQL text'); return []; } },
    });
    await h.flush({}); assert(find(h.tree, n => n.props?.label === 'Try again')); assert(!find(h.tree, n => n.props?.children === 'raw SQL text'));
    fail = false; h.focus(); await h.flush(); assert.equal(calls, 2); assert(find(h.tree, n => n.props?.children === empty)); h.unmount();
  });
}
test('history write failure does not block the comparison and no longer falsely claims it was recorded', async () => {
  const s = tripScreen({ history: async () => { throw Error('raw SQL write'); } }); await s.settle();
  await s.compareAndSave(); await s.h.flush();
  assert(find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  assert(find(s.h.tree, n => typeof n.props?.children === 'string' && n.props.children.includes('could not be saved to Trip History')));
  s.h.unmount();
});
test('map current-location permission denial preserves the previous origin identity', async () => {
  const s = mapScreen(); await s.h.flush({});
  const locate = find(s.h.tree, n => n.props?.onPress && find(n.props.children, child => child.props?.name === 'navigation-variant'));
  assert(locate); await locate.props.onPress(); await s.h.flush();
  assert.equal(find(s.h.tree, n => n.props?.placeholder === 'Search start location...').props.value, 'Start');
  s.apply().props.onPress(); assert.equal(s.published[0].origin.latitude, 14.6); s.h.unmount();
});
test('native geocoding failure preserves real pin coordinates with a readable fallback', async () => {
  const s = mapScreen({ reverse: async () => { throw Error('API failure'); } }); await s.h.flush({});
  await s.map().props.onPress({ nativeEvent: { coordinate: { latitude: 16, longitude: 121 } } }); await s.h.flush();
  assert.match(find(s.h.tree, n => n.props?.placeholder === 'Search start location...').props.value, /Pinned location/);
  s.apply().props.onPress(); assert.equal(s.published[0].origin.latitude, 16); s.h.unmount();
});
test('route selection is delivered once, without losing display names or coordinates', () => {
  const service = modules()('@/lib/services/routeSelection');
  const origin = { displayName: 'Start', latitude: 14.6, longitude: 121 }, destination = { displayName: 'End', latitude: 15, longitude: 120, directionsValue: '15,120' };
  service.publishRouteSelection({ origin, destination }); const received = service.consumeRouteSelection();
  assert.equal(received.origin, origin); assert.equal(received.destination, destination); assert.equal(service.consumeRouteSelection(), null);
});
test('late save completion after unmount does not show save feedback on another screen', async () => {
  const pending = deferred(); const s = tripScreen({ save: () => pending.promise }); await s.settle();
  await s.compareAndSave(); await s.h.flush();
  const save = s.button('Save as template').props.onPress(); s.h.unmount(); pending.resolve({}); await save;
  await s.h.flush();
  assert.equal(s.alerts.length, 0);
  assert(!find(s.h.tree, n => n.props?.testID === 'template-save-feedback'));
});
test('manual override stays accessible when automatic prices are unavailable, with accurate UI provenance', async () => {
  const s = tripScreen({ price: async () => ({ status: 'unavailable', reason: 'no_doe_price', message: 'No current fuel price.' }) }); await s.settle();
  assert(s.button('Use my own price')); s.button('Use my own price').props.onPress(); await s.h.flush();
  s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  assert(find(s.h.tree, n => n.props?.children === 'Entered for this trip only'));
  assert(!find(s.h.tree, n => n.props?.children === 'Current fuel price unavailable'));
  await s.compareAndSave(); await s.h.flush(); assert.equal(s.own().raw.fuelCost, 160); s.h.unmount();
});
function priorityBar(value = .5, delayedMeasure = false) {
  const changes = [], measurements = [];
  const props = { value, onChange: next => changes.push(next), estimatedCost: null, estimatedTimeMinutes: null, costFormatter: String };
  const h = harness(path.join(root, 'components/ui/PriorityBalanceBar.tsx'), {
    '@/constants/Theme': load('@/constants/Theme'), '@/constants/home': load('@/constants/home'),
    'react-native': { PanResponder: { create: callbacks => ({ panHandlers: callbacks }) } },
    '@/lib/mcda': mcda,
  });
  return { h, props, changes, measurements, async mount() {
    await h.flush(props); const track = find(h.tree, n => n.props?.onLayout);
    track.props.ref.current = { measureInWindow: fn => delayedMeasure ? measurements.push(fn) : fn(100) };
    track.props.onLayout({ nativeEvent: { layout: { width: 200 } } }); await h.flush();
    if (delayedMeasure) measurements.shift()(100);
  }, track: () => find(h.tree, n => n.props?.onPanResponderMove) };
}
test('slider rapid 50 → 90 → 10 → 50 retains the final gesture before React rerenders', async () => {
  const s = priorityBar(); await s.mount();
  for (const pageX of [280, 120, 200]) s.track().props.onPanResponderMove({ nativeEvent: { pageX } });
  assert.equal(s.changes.at(-1), .5); s.h.unmount();
});
test('delayed native track measurement cannot replay an old touch after a newer move', async () => {
  const s = priorityBar(.5, true); await s.mount();
  s.track().props.onPanResponderGrant({ nativeEvent: { pageX: 200 } });
  s.track().props.onPanResponderMove({ nativeEvent: { pageX: 280 } });
  await s.h.flush({ ...s.props, value: .9 }); s.measurements.shift()(100);
  assert.equal(s.changes.at(-1), .9); s.h.unmount();
});
test('SAW normalization uses only eligible displayed alternatives, without hidden walking anchors', () => {
  const result = calculator.calculateTripRecommendation({ ...input, distanceKm: 10, ownVehicleTravelTimeMinutes: 20 });
  assert(!result.evaluations.some(row => row.modeCode === 'WALKING'));
  const slowest = result.evaluations.reduce((a, b) => b.raw.travelTime > a.raw.travelTime ? b : a);
  const cheapest = result.evaluations.reduce((a, b) => b.raw.fuelCost < a.raw.fuelCost ? b : a);
  assert.equal(slowest.normalized.travelTime, 0); assert.equal(cheapest.normalized.fuelCost, 1);
  assert.equal(result.recommended.modeCode, 'JEEPNEY');
  assert(!result.evaluations.some(row => row.modeCode === 'RIDE_HAILING'));
});
test('priority defaults, endpoints, midpoint and quarter positions use complementary full-precision weights', () => {
  assert.deepEqual({ ...load('@/constants/mcda').DEFAULT_MCDA_WEIGHTS }, { fuelCost: .6, travelTime: .4 });
  for (const p of [0, .25, .5, .75, 1, .123456789]) {
    const weights = mcda.weightsForTimePriority(p);
    assert.equal(weights.travelTime, p); assert.equal(weights.fuelCost, 1 - p);
    assert.equal(weights.fuelCost + weights.travelTime, 1);
  }
});
test('malformed and out-of-range priorities cannot produce invalid weights', () => {
  for (const [value, expected] of [[-1, 0], [2, 1], [-Infinity, 0], [Infinity, 1], [NaN, .4], [undefined, .4], [null, .4], ['90', .4]]) {
    const weights = mcda.weightsForTimePriority(value);
    assert.equal(weights.travelTime, expected); assert(mcda.weightsSumToOne(weights));
  }
});
function scoredPriority(options, p) {
  return Array.from(mcda.evaluateModes(options, mcda.weightsForTimePriority(p))).sort((a, b) => b.weightedScore - a.weightedScore);
}
test('conflicting A ₱100/60min and B ₱150/30min switch winner at 50%; tied scores use stable input order', () => {
  const options = [{ modeCode: 'OWN_VEHICLE', fuelCost: 100, travelTime: 60 }, { modeCode: 'JEEPNEY', fuelCost: 150, travelTime: 30 }];
  const money = scoredPriority(options, .1), time = scoredPriority(options, .9), balanced = scoredPriority(options, .5);
  assert.equal(money[0].modeCode, 'OWN_VEHICLE'); assert.equal(money[0].weightedScore, .9);
  assert.equal(time[0].modeCode, 'JEEPNEY'); assert.equal(time[0].weightedScore, .9);
  assert.equal(balanced[0].modeCode, 'OWN_VEHICLE'); assert.equal(balanced[0].weightedScore, .5); assert.equal(balanced[1].weightedScore, .5);
  assert.equal(scoredPriority(options, .49)[0].modeCode, 'OWN_VEHICLE'); assert.equal(scoredPriority(options, .51)[0].modeCode, 'JEEPNEY');
});
test('three conflicting options mathematically transition cheapest → balanced → fastest', () => {
  const options = [{ modeCode: 'OWN_VEHICLE', fuelCost: 100, travelTime: 60 }, { modeCode: 'JEEPNEY', fuelCost: 120, travelTime: 35 }, { modeCode: 'RIDE_HAILING', fuelCost: 150, travelTime: 30 }];
  assert.equal(scoredPriority(options, .1)[0].modeCode, 'OWN_VEHICLE');
  const balanced = scoredPriority(options, .5);
  assert.equal(balanced[0].modeCode, 'JEEPNEY'); assert(Math.abs(balanced[0].weightedScore - (.6 * .5 + 25 / 30 * .5)) < 1e-12);
  assert.equal(scoredPriority(options, .9)[0].modeCode, 'RIDE_HAILING');
});
test('equal travel time retains neutral normalization without destabilizing cost ranking', () => {
  const options = [{ modeCode: 'OWN_VEHICLE', fuelCost: 100, travelTime: 30 }, { modeCode: 'JEEPNEY', fuelCost: 150, travelTime: 30 }];
  for (const p of [0, .1, .5, .9, 1]) {
    const result = scoredPriority(options, p);
    assert(result.every(row => row.normalized.travelTime === 1 && Number.isFinite(row.weightedScore)));
    assert.equal(result[0].modeCode, 'OWN_VEHICLE');
  }
  for (const p of [0, .5, 1]) {
    const result = scoredPriority(options.map(row => ({ ...row, fuelCost: 100 })), p);
    assert(result.every(row => row.weightedScore === 1)); assert.equal(result[0].modeCode, 'OWN_VEHICLE');
  }
});
test('slider feedback shows actual percentage weights and accessibility adjustment moves toward time', async () => {
  const s = priorityBar(.4); await s.mount();
  const adjustable = find(s.h.tree, n => n.props?.accessibilityRole === 'adjustable');
  assert.equal(adjustable.props.accessibilityValue.now, 40);
  assert(find(s.h.tree, n => n.props?.children === 'Save money')); assert(find(s.h.tree, n => n.props?.children === 'Save time'));
  adjustable.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
  assert.equal(s.changes.at(-1), .45); s.h.unmount();
});
const screenPriority = s => find(s.h.tree, n => n.props?.onChange && 'estimatedTimeMinutes' in n.props);
const comparisonInputs = s => find(s.h.tree, n => n.props?.value && typeof n.props.value === 'object' && 'commutingEnabled' in n.props.value && n.props.onChange);
async function setCommute(s, fare='26', minutes='33') {
  s.setTransport({commute:{legs:[{mode:'JEEPNEY',fare:Number(fare),minutes:Number(minutes)}],waitingMinutes:0}});
  await s.h.flush();
}
test('priority changes wait for Compare, then use the selected weights without refetching route or price', async () => {
  const s = tripScreen({ route: async () => ({ distanceKm: 10, durationMinutes: 20 }) }); await s.settle();
  const routeCount = s.routes.length, priceCount = s.prices.length;
  assert.equal(screenPriority(s).props.value, .4);
  await setCommute(s);
  const expected = [[.5, 'OWN_VEHICLE'], [.9, 'OWN_VEHICLE'], [.1, 'COMMUTING'], [.5, 'OWN_VEHICLE']];
  let initialScore;
  for (const [p, winner] of expected) {
    screenPriority(s).props.onChange(p); await s.h.flush();
    const live = screenPriority(s).props;
    assert.equal(live.value, p); assert.equal(live.recommendedModeLabel, null);
    assert.equal(live.estimatedCost, null); assert.equal(live.estimatedTimeMinutes, null);
    assert(!find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
    assert(!find(s.h.tree, n => n.props?.accessibilityLabel === 'Show last trip comparison'));
    const count = s.calculations.length;
    await s.compareAndSave(); await s.h.flush();
    assert.equal(s.calculations.length, count + 1);
    const compared = screenPriority(s).props;
    assert.equal(compared.recommendedModeLabel, winner === 'OWN_VEHICLE' ? 'Car' : winner);
    assert.equal(compared.estimatedCost, winner === 'OWN_VEHICLE' ? 50 : 26);
    assert.equal(compared.estimatedTimeMinutes, winner === 'OWN_VEHICLE' ? 20 : 33);
    assert.equal(s.textField('Search starting point').props.value, 'Start'); assert.equal(s.textField('Search destination').props.value, 'End');
    assert(find(s.h.tree, n => n.props?.accessibilityLabel === 'Car, 14 kilometers per liter' && n.props.accessibilityState.selected));
    assert.equal(s.routes.length, routeCount); assert.equal(s.prices.length, priceCount + count + 1);
    assert(find(s.h.tree, n => n.props?.accessibilityLabel === 'Show last trip comparison'));
    if (initialScore == null) initialScore = compared.estimatedCost;
    else if (p === .5) assert.equal(compared.estimatedCost, initialScore);
  }
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.logs[0].distanceKm, 10); assert.equal(s.logs[0].evaluations[0].raw.travelTime, 20);
  assert(find(s.h.tree, n => n.props?.children === 'Recommended'));
  s.h.unmount();
});
test('actual drag callbacks feed the parent’s SAW result correctly even when rapid updates are batched', async () => {
  const s = tripScreen({ route: async () => ({ distanceKm: 10, durationMinutes: 20 }) }); await s.settle();
  screenPriority(s).props.onChange(.5); await s.h.flush(); const bar = priorityBar(.5);
  bar.props.onChange = p => { bar.changes.push(p); screenPriority(s).props.onChange(p); }; await bar.mount();
  const routeCount = s.routes.length;
  for (const pageX of [280, 120, 200]) bar.track().props.onPanResponderMove({ nativeEvent: { pageX } });
  await s.h.flush(); assert.equal(screenPriority(s).props.value, .5); assert.equal(screenPriority(s).props.recommendedModeLabel, null);
  assert.equal(s.calculations.length, 0);
  await s.compareAndSave(); await s.h.flush();
  assert.equal(screenPriority(s).props.recommendedModeLabel, 'Car');
  assert.equal(s.routes.length, routeCount); bar.h.unmount(); s.h.unmount();
});
test('current full-precision priorities are saved with their corresponding evaluations; historical runs stay immutable', async () => {
  const s = tripScreen({ route: async () => ({ distanceKm: 10, durationMinutes: 20 }) }); await s.settle();await setCommute(s);
  await s.compareAndSave(); await s.h.flush(); const original = JSON.stringify(s.logs[0]);
  const p = .9123456789; screenPriority(s).props.onChange(p); await s.h.flush();
  assert.equal(s.logs.length, 1); assert.equal(JSON.stringify(s.logs[0]), original);
  assert.equal(s.button('Save as template').props.disabled, true);
  await s.compareAndSave(); await s.h.flush();
  await s.button('Save as template').props.onPress(); await s.h.flush();
  assert.equal(s.saves[0].weights.travelTime, p); assert.equal(s.saves[0].weights.fuelCost, 1 - p);
  assert.equal(s.logs[1].weights.travelTime, p);
  const expected = calculator.calculateTripRecommendation({ ...input, distanceKm: 10, ownVehicleTravelTimeMinutes: 20, weights: mcda.weightsForTimePriority(p), comparison: {commute:{legs:[{mode:'JEEPNEY',fare:26,minutes:33}],waitingMinutes:0}}, vehicles:s.calculations.at(-1).vehicles });
  assert.equal(JSON.stringify(s.logs[1].evaluations), JSON.stringify(expected.evaluations));
  assert.equal(JSON.stringify(s.logs[0]), original); s.h.unmount();
});
test('priority changes retain manual fuel override and do not trigger network requests', async () => {
  const s = tripScreen(); await s.settle(); s.button('Use my own price').props.onPress(); await s.h.flush();
  s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  const routeCount = s.routes.length, priceCount = s.prices.length;
  for (const p of [0, 1, .5]) { screenPriority(s).props.onChange(p); await s.h.flush(); }
  assert.equal(s.textField('Enter price per liter').props.value, '80'); assert.equal(s.routes.length, routeCount); assert.equal(s.prices.length, priceCount);
  await s.compareAndSave(); await s.h.flush(); assert.equal(s.own().raw.fuelCost, 160); s.h.unmount();
});

test('selecting endpoints loads route metrics without calculating costs, recommending a mode, or recording history', async () => {
  const s = tripScreen(); await s.settle();
  assert(s.routes.length > 0);
  assert(find(s.h.tree, n => n.props?.children?.[0] === '28.0'));
  assert.equal(s.calculations.length, 0);
  assert.equal(s.logs.length, 0);
  assert.equal(screenPriority(s).props.estimatedCost, null);
  assert.equal(screenPriority(s).props.recommendedModeLabel, null);
  assert(!find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  const routeCount = s.routes.length;
  screenPriority(s).props.onChange(1); await s.h.flush();
  assert.equal(s.calculations.length, 0);
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.calculations.length, 1);
  assert.equal(s.calculations[0].weights.travelTime, 1);
  assert.equal(s.routes.length, routeCount);
  assert.equal(s.logs.length, 1);
  assert(find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  s.h.unmount();
});

test('changing a route clears the previous comparison and waits for another Compare press', async () => {
  const s = tripScreen(); await s.settle();
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.calculations.length, 1);
  s.textField('Search destination').props.onChangeText('New destination'); await s.settle();
  assert.equal(s.calculations.length, 1);
  assert.equal(s.logs.length, 1);
  assert.equal(screenPriority(s).props.recommendedModeLabel, null);
  assert.equal(s.button('Save as template').props.disabled, true);
  assert(!find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.calculations.length, 2);
  assert.equal(s.logs.length, 2);
  assert.equal(s.logs[1].destinationLabel, 'New destination');
  s.h.unmount();
});

test('changing priorities during an in-flight comparison discards the old result and history write', async () => {
  const pending = deferred(); let calls = 0;
  const s = tripScreen({ route: async () => {
    calls += 1;
    return calls === 2 ? pending.promise : { distanceKm: 28, durationMinutes: 40 };
  } });
  await s.settle();
  s.textField('Search destination').props.onChangeText('Changed destination'); await s.h.flush();
  const comparison = s.compareAndSave(); await s.h.flush();
  assert.equal(calls, 2);
  screenPriority(s).props.onChange(.1); await s.h.flush();
  pending.resolve({ distanceKm: 999, durationMinutes: 999 }); await comparison; await s.h.flush();
  assert.equal(s.calculations.length, 0);
  assert.equal(s.logs.length, 0);
  assert.equal(screenPriority(s).props.recommendedModeLabel, null);
  assert(!find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  await s.settle(); await s.compareAndSave(); await s.h.flush();
  assert.equal(s.logs.length, 1);
  assert.equal(s.logs[0].weights.travelTime, .1);
  assert.equal(s.logs[0].distanceKm, 28);
  s.h.unmount();
});

test('guided steps preserve route and priorities and do not calculate while continuing or editing', async () => {
  const s = tripScreen(); await s.settle();
  const step = n => find(s.h.tree, node => node.props?.accessibilityLabel?.startsWith(`Step ${n},`));
  assert.equal(step(1).props.accessibilityState.expanded, true);
  assert.equal(step(2).props.accessibilityState.expanded, false);
  assert.equal(s.button('Continue to vehicle').props.disabled, false);
  s.button('Continue to vehicle').props.onPress(); await s.h.flush();
  assert.equal(step(1).props.accessibilityState.expanded, false);
  assert.equal(step(2).props.accessibilityState.expanded, true);
  assert.equal(s.button('Continue to priorities').props.disabled, false);
  s.button('Continue to priorities').props.onPress(); await s.h.flush();
  assert.equal(step(3).props.accessibilityState.expanded, true);
  screenPriority(s).props.onChange(.7); await s.h.flush();
  step(1).props.onPress(); await s.h.flush();
  assert.equal(step(1).props.accessibilityState.expanded, true);
  assert.equal(s.textField('Search starting point').props.value, 'Start');
  assert.equal(s.textField('Search destination').props.value, 'End');
  assert.equal(screenPriority(s).props.value, .7);
  assert.equal(s.calculations.length, 0);
  assert.equal(s.logs.length, 0);
  step(3).props.onPress(); await s.h.flush();
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.logs[0].weights.travelTime, .7);
  s.h.unmount();
});

test('guided continue buttons expose missing route and fuel inputs without losing manual entry', async () => {
  const s = tripScreen({ params: { vehicleId: 'manual' }, vehicles: [] }); await s.settle();
  assert.equal(s.button('Continue to vehicle').props.disabled, true);
  assert.equal(s.button('Continue to priorities').props.disabled, true);
  s.textField('Search starting point').props.onChangeText('Start');
  s.textField('Search destination').props.onChangeText('End'); await s.settle();
  assert.equal(s.button('Continue to vehicle').props.disabled, false);
  s.button('Continue to vehicle').props.onPress(); await s.h.flush();
  s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  assert.equal(s.button('Continue to priorities').props.disabled, false);
  assert.equal(s.calculations.length, 0);
  s.h.unmount();
});

test('save failure preserves entered details, retry succeeds, and the success action opens Saved trips', async () => {
  let attempts = 0;
  const s = tripScreen({ save: async () => { if (++attempts === 1) throw Error('private server error'); return {}; } });
  await s.settle(); await s.compareAndSave(); await s.h.flush();
  await s.button('Save as template').props.onPress(); await s.h.flush();
  assert(find(s.h.tree, n => n.props?.children === 'Couldn’t save route'));
  assert.equal(s.textField('e.g. Work commute').props.value, 'Commute');
  assert.equal(s.textField('Search starting point').props.value, 'Start');
  assert.equal(s.textField('Search destination').props.value, 'End');
  await s.button('Try again').props.onPress(); await s.h.flush();
  assert.equal(attempts, 2);
  assert.equal(s.logs.length, 1);
  assert(find(s.h.tree, n => n.props?.children === 'Route saved'));
  assert(find(s.h.tree, n => n.props?.children === 'Commute'));
  s.button('View saved trips').props.onPress(); await s.h.flush();
  assert.equal(s.pushes.at(-1), '/(tabs)/trip/saved');
  assert(!find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  assert(!find(s.h.tree, n => n.props?.testID === 'template-save-feedback'));
  s.h.unmount();
});

test('saved origin restoration loads DOE geography through Places and rehydrates another template with the same origin', async () => {
  const s = tripScreen(); await s.settle();
  assert.equal(s.originRestores[0][0], 'Start');
  assert.equal(s.prices.at(-1).regionCode, 'NCR');
  assert.equal(s.button('Continue to priorities').props.disabled, false);
  const count = s.originRestores.length;
  s.params.vehicleId = 'v2'; s.params.templateName = 'Second commute';
  await s.settle();
  assert(s.originRestores.length > count);
  assert(s.prices.some(p=>p.fuelTypeId==='diesel'));
  assert.equal(s.prices.at(-1).regionCode, 'NCR');
  assert.equal(s.button('Continue to priorities').props.disabled, false);
  assert.equal(s.calculations.length, 0);
  s.h.unmount();
});

test('saved origin lookup failure is visible and retry restores current DOE prices without manual price entry', async () => {
  let fail = true;
  const s = tripScreen({ restoreOrigin: async label => {
    if (fail) throw Error('private server failure');
    return { displayName: label, latitude: 14.6, longitude: 121 };
  } }); await s.settle();
  assert.equal(s.prices.length, 0);
  assert(find(s.h.tree, n => n.props?.children === 'Saved origin needs attention'));
  assert(!find(s.h.tree, n => n.props?.children === 'private server failure'));
  fail = false; s.button('Retry origin lookup').props.onPress(); await s.settle();
  assert.equal(s.prices.at(-1).regionCode, 'NCR');
  assert.equal(s.button('Continue to priorities').props.disabled, false);
  await s.compareAndSave(); await s.h.flush();
  assert.equal(s.own().raw.fuelCost, 140);
  s.h.unmount();
});

test('editing a destination does not cancel the saved origin lookup; editing an origin prevents a late restore', async () => {
  const pending = deferred();
  const s = tripScreen({ restoreOrigin: () => pending.promise }); await s.settle();
  assert(find(s.h.tree, n => n.props?.children === 'Restoring saved origin…'));
  s.textField('Search destination').props.onChangeText('New destination'); await s.h.flush();
  pending.resolve({ displayName: 'Start', latitude: 14.6, longitude: 121 }); await s.settle();
  assert.equal(s.prices.at(-1).regionCode, 'NCR');
  s.h.unmount();
  const late = deferred();
  const changed = tripScreen({ restoreOrigin: () => late.promise }); await changed.settle();
  changed.textField('Search starting point').props.onChangeText('Edited origin'); await changed.h.flush();
  late.resolve({ displayName: 'Start', latitude: 14.6, longitude: 121 }); await changed.settle();
  assert.equal(changed.prices.length, 0);
  assert.equal(changed.textField('Search starting point').props.value, 'Edited origin');
  changed.h.unmount();
});

function savedOriginResolver({ suggestions = [{ placeId: 'naga', description: 'Naga City' }], point = { latitude: 13.62, longitude: 123.19 }, error } = {}) {
  const calls = [];
  const service = modules({ '@/lib/services/googlePlacesAutocomplete': {
    PlacesAutocompleteError: class extends Error {},
    searchPlaceSuggestions: async (...args) => { calls.push(['search', ...args]); if (error) throw error; return suggestions; },
    resolvePlaceSuggestion: async (...args) => { calls.push(['details', ...args]); return point; },
  } })('@/lib/services/savedTripOrigin');
  return { ...service, calls };
}
test('saved address resolver uses Places suggestions/details and preserves the saved label and abort signal', async () => {
  const s = savedOriginResolver(); const controller = new AbortController();
  const point = await s.restoreSavedTripOrigin('Del Rosario, Naga City', controller.signal);
  assert.equal(point.displayName, 'Del Rosario, Naga City');
  assert.equal(point.latitude, 13.62); assert.equal(point.longitude, 123.19);
  assert.equal(s.calls[0][1], 'Del Rosario, Naga City');
  assert.equal(s.calls[0][3], controller.signal); assert.equal(s.calls[1][2], controller.signal);
});
test('saved pinned coordinates restore exactly while old generic current-location labels never guess geography', async () => {
  const s = savedOriginResolver();
  const point = await s.restoreSavedTripOrigin('Pinned location (13.62180, 123.19480)');
  assert.equal(point.latitude, 13.6218); assert.equal(point.longitude, 123.1948);
  for (const label of ['Current location', 'Current location · Naga City', 'Pinned location (90, 180)']) {
    await assert.rejects(s.restoreSavedTripOrigin(label), error => error instanceof s.SavedTripOriginError && !error.canRetry);
  }
  assert.equal(s.calls.length, 0);
});
test('missing or invalid Places results do not fabricate a DOE pricing region', async () => {
  for (const options of [{ suggestions: [] }, { point: { latitude: NaN, longitude: 123 } }, { point: { latitude: 40, longitude: -73 } }]) {
    const s = savedOriginResolver(options);
    await assert.rejects(s.restoreSavedTripOrigin('Saved address'), error => error instanceof s.SavedTripOriginError && !error.canRetry);
  }
});

test('re-running an identical template clears edited origin state and restores its saved location again', async () => {
  const s = tripScreen(); await s.settle();
  s.textField('Search starting point').props.onChangeText('Unsaved change'); await s.settle();
  const count = s.originRestores.length;
  s.params.templateRunId = 'same-template:new-run'; await s.settle();
  assert.equal(s.textField('Search starting point').props.value, 'Start');
  assert(s.originRestores.length > count);
  assert.equal(s.prices.at(-1).regionCode, 'NCR');
  assert.equal(s.button('Continue to priorities').props.disabled, false);
  assert.equal(s.calculations.length, 0);
  s.h.unmount();
});

const summaryDone = s => find(find(s.h.tree, n => n.props?.testID === 'trip-summary-footer'), n => n.props?.label === 'Done');
test('Done clears saved-template inputs, coordinates, overrides, catalog selection and priorities without changing saved records', async () => {
  const s = tripScreen({ params: {origin:'Start',destination:'End',vehicleId:'v1',templateName:'Commute',fuelCostWeight:'.2',travelTimeWeight:'.8',templateRunId:'saved:1'} });
  await s.settle(); s.button('Use my own price').props.onPress(); await s.h.flush();
  s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  await s.compareAndSave(); await s.h.flush();
  await s.button('Save as template').props.onPress(); await s.h.flush();
  find(s.h.tree,n=>n.type==='Pressable'&&find(n.props.children,child=>child.props?.children==='Back to summary')).props.onPress();await s.h.flush();
  const snapshot=JSON.stringify({saves:s.saves,logs:s.logs});
  summaryDone(s).props.onPress(); await s.settle();
  assert.equal(s.textField('Search starting point').props.value, '');
  assert.equal(s.textField('Search destination').props.value, '');
  assert.equal(s.textField('e.g. Work commute').props.value, '');
  assert.equal(s.textField('Type brand or model…').props.value, '');
  assert.equal(s.textField('14.0').props.value, '');
  assert.equal(s.textField('Enter price per liter').props.value, '');
  assert.equal(screenPriority(s).props.value, .4);
  assert.equal(screenPriority(s).props.estimatedCost, null);
  assert.equal(s.button('Continue to vehicle').props.disabled, true);
  assert.equal(find(s.h.tree,n=>n.props?.accessibilityLabel==='Step 1, Route').props.accessibilityState.expanded,true);
  assert(!find(s.h.tree,n=>n.type==='Modal'&&n.props.visible));
  assert(!find(s.h.tree,n=>n.props?.testID==='template-save-feedback'));
  assert(!find(s.h.tree,n=>n.props?.accessibilityLabel==='Show last trip comparison'));
  assert(Object.values(s.params).every(value=>value===undefined));
  assert.equal(JSON.stringify({saves:s.saves,logs:s.logs}),snapshot);
  const restored=s.originRestores.length;s.h.focus();await s.settle();
  assert.equal(s.originRestores.length,restored);
  assert.equal(s.textField('Search starting point').props.value,'');
  s.h.unmount();
});

test('Done ignores a pending save response while preserving its already submitted payload', async () => {
  const pending=deferred();const s=tripScreen({save:()=>pending.promise});await s.settle();
  await s.compareAndSave();await s.h.flush();
  const saving=s.button('Save as template').props.onPress();await s.h.flush();
  assert.equal(s.saves.length,1);
  summaryDone(s).props.onPress();await s.settle();
  pending.resolve({});await saving;await s.settle();
  assert.equal(s.saves[0].name,'Commute');
  assert.equal(s.textField('e.g. Work commute').props.value,'');
  assert.equal(s.textField('Search starting point').props.value,'');
  assert(!find(s.h.tree,n=>n.props?.testID==='template-save-feedback'));
  assert(!find(s.h.tree,n=>n.type==='Modal'&&n.props.visible));
  s.h.unmount();
});

test('Done prevents a late place-detail response and history error from repopulating the next trip', async () => {
  const history=deferred(), place=deferred();
  const s=tripScreen({history:()=>history.promise,resolvePlace:()=>place.promise});await s.settle();
  await s.button('Compare trip costs').props.onPress();await s.h.flush();
  const comparing=s.button('Save to history').props.onPress();await s.h.flush();
  s.textField('Search starting point').props.onChangeText('Another origin');await s.settle();
  const selecting=find(s.h.tree,n=>n.props?.accessibilityLabel==='Use New origin').props.onPress();await s.h.flush();
  summaryDone(s).props.onPress();await s.settle();
  place.resolve({description:'Late origin',latitude:15,longitude:120});await selecting;
  history.reject(Error('late failure'));await comparing;await s.settle();
  assert.equal(s.textField('Search starting point').props.value,'');
  assert.equal(s.textField('Search destination').props.value,'');
  assert(!find(s.h.tree,n=>typeof n.props?.children==='string'&&n.props.children.includes('could not be saved to Trip History')));
  s.h.unmount();
});

test('Done stays reset if native navigation retains or partially clears old template parameters', async () => {
  const s=tripScreen({retainParams:true,params:{origin:'Start',destination:'End',vehicleId:'v1',templateName:'Commute',templateRunId:'original-run'}});
  await s.settle();await s.compareAndSave();await s.h.flush();
  summaryDone(s).props.onPress();await s.settle();
  assert.equal(s.textField('Search starting point').props.value,'');
  s.params.vehicleId=undefined;s.params.templateName=undefined;await s.settle();
  assert.equal(s.textField('Search starting point').props.value,'');
  assert.equal(s.textField('Search destination').props.value,'');
  assert.equal(s.button('Continue to vehicle').props.disabled,true);
  const restores=s.originRestores.length;s.h.focus();await s.settle();
  assert.equal(s.originRestores.length,restores);
  s.params.templateRunId='explicit-new-run';s.params.vehicleId='v1';s.params.templateName='Commute';await s.settle();
  assert.equal(s.textField('Search starting point').props.value,'Start');
  assert.equal(s.button('Continue to priorities').props.disabled,false);
  s.h.unmount();
});

const fareRules = load('@/lib/tripFares');
const nagaPoint = { city: 'Naga City', latitude: 13.6218, longitude: 123.1948 };
const nagaContext = { origin: nagaPoint, destination: { ...nagaPoint, latitude: 13.63 } };
test('Naga regular tricycle fares use the sourced minimum only within verified initial coverage', () => {
 for(const distance of [.1,1,2.99,3]) {
  const fare=fareRules.resolveTripFare('TRICYCLE',distance,nagaContext);
  assert.equal(fare.price,15);assert(fare.source.authority.includes('2024-002'));assert.equal(fare.source.effectiveDate,null);
  assert(fare.source.sourceUrls.every(url=>url.startsWith('https://www2.naga.gov.ph/')));
 }
 assert.equal(fareRules.resolveTripFare('TRICYCLE',3.01,nagaContext).price,null);
});
test('Naga fares never leak to Cebu, another municipality, a cross-city route, or an unresolved endpoint', () => {
 const cases=[undefined,{origin:nagaPoint,destination:null},{origin:null,destination:nagaPoint},
  {origin:nagaPoint,destination:{...nagaPoint,city:'Pili'}},
  {origin:{...nagaPoint,latitude:10.2,longitude:123.75},destination:{...nagaPoint,latitude:10.2,longitude:123.75}},
  {origin:{...nagaPoint,city:null},destination:nagaPoint},
  {origin:{...nagaPoint,latitude:NaN},destination:nagaPoint}];
 for(const context of cases)assert.equal(fareRules.resolveTripFare('TRICYCLE',2,context).price,null);
});
test('unknown fares are omitted from SAW rather than treated as free journeys', () => {
 const unknown=calculator.calculateTripRecommendation({...input,distanceKm:2});
 assert(!unknown.evaluations.some(row=>['TRICYCLE','RIDE_HAILING'].includes(row.modeCode)));
 assert(unknown.fares.filter(row=>['TRICYCLE','RIDE_HAILING'].includes(row.mode)).every(row=>row.price===null));
 const naga=calculator.calculateTripRecommendation({...input,distanceKm:2,fareContext:nagaContext});
 assert.equal(naga.evaluations.find(row=>row.modeCode==='TRICYCLE').raw.fuelCost,15);
 assert(naga.evaluations.every(row=>Number.isFinite(row.weightedScore)));
 assert.throws(()=>load('@/constants/tripDefaults').estimateModeCost(2,load('@/constants/tripDefaults').TRANSPORT_MODE_DEFAULTS.TRICYCLE),/verified local fare/);
});
test('jeepney fare provenance reflects resumed implementation and everyday student discount eligibility', () => {
 const jeep=load('@/constants/tripDefaults').TRANSPORT_MODE_DEFAULTS.JEEPNEY;
 assert.equal(jeep.fareSource.effectiveDate,'2026-09-28');assert.equal(jeep.fare.baseFare,14);
 assert.match(jeep.fareDiscounts.find(item=>item.audience==='Students').condition,/Every day/);
 assert.equal(fareRules.resolveTripFare('JEEPNEY',5).price,16);
});
test('automatic comparison uses a complete transit journey and all saved vehicles', async () => {
 const s=tripScreen({transport:async()=>({commute:{legs:[],waitingMinutes:0,automatic:{fare:35,minutes:28,fetchedAt:'2026-12-02T01:00:00Z',steps:[]}}})});
 await s.settle();assert.equal(comparisonInputs(s),null);
 await s.compareAndSave();await s.h.flush();
 const rows=s.logs.at(-1).evaluations;
 assert.equal(rows.find(e=>e.modeCode==='COMMUTING').raw.fuelCost,35);
 assert.equal(rows.filter(e=>e.vehicleId).map(e=>e.vehicleId).sort().join(','),'v1,v2');s.h.unmount();
});
test('editing an endpoint invalidates automatic results',async()=>{
 const s=tripScreen();await s.settle();await s.compareAndSave();await s.h.flush();
 s.textField('Search destination').props.onChangeText('Different stop');await s.h.flush();
 assert.equal(screenPriority(s).props.estimatedCost,null);assert.equal(s.button('Save as template').props.disabled,true);s.h.unmount();
});
test('changing priority while provider lookup is pending discards the stale comparison',async()=>{
 const pending=deferred();const s=tripScreen({transport:()=>pending.promise});await s.settle();
 const compare=s.compareAndSave();await s.h.flush();
 screenPriority(s).props.onChange(.8);await s.h.flush();pending.resolve({});await compare;await s.h.flush();
 assert.equal(s.logs.length,0);assert.equal(screenPriority(s).props.estimatedCost,null);s.h.unmount();
});

for (const count of [0, 1]) test(`Other vehicle can open Vehicles for saving with ${count} existing vehicles and retain trip fields`, async () => {
  const stages=[];
  const s=tripScreen({ params:{origin:'Start',destination:'End'},vehicles:count?[{id:'owned',nickname:'Car',fuel_type_id:'gas',fuel_efficiency_km_per_liter:14}]:[],
    vehicleDraft:{consumeTripSavedVehicle:()=>null,stageTripVehicleDraft:(...args)=>stages.push(args)} });
  await s.settle();
  if(count) { find(s.h.tree,n=>n.props?.accessibilityLabel==='Other vehicle, enter details manually').props.onPress(); await s.h.flush(); }
  s.textField('Enter price per liter').props.onChangeText('80'); await s.h.flush();
  s.button('Save vehicle to Vehicles').props.onPress();
  assert.equal(stages.length,1);assert.equal(stages[0][0],'user');
  assert.equal(s.pushes.at(-1),'/(tabs)/vehicles');
  assert.equal(s.textField('Search starting point').props.value,'Start');
  assert.equal(s.textField('Search destination').props.value,'End');
  assert(!JSON.stringify(stages[0][1]).includes('price')); s.h.unmount();
});
test('returning after saving a vehicle selects it without clearing the route or explicit trip price', async () => {
  let saved=null;
  const handoff={stageTripVehicleDraft(){},consumeTripSavedVehicle:()=>{const value=saved;saved=null;return value;}};
  const s=tripScreen({params:{origin:'Start',destination:'End'},vehicles:[],vehicleDraft:handoff});await s.settle();
  s.textField('Enter price per liter').props.onChangeText('80');await s.h.flush();s.h.blur();
  saved={id:'new-car',nickname:'New car',user_id:'user',fuel_type_id:'gas',fuel_efficiency_km_per_liter:17};
  s.setVehicles([saved]);s.h.focus();await s.h.flush();await s.h.flush();
  assert.equal(s.textField('Search starting point').props.value,'Start');
  assert.equal(s.textField('Search destination').props.value,'End');
  assert.equal(s.textField('Enter price per liter').props.value,'80');
  assert(find(s.h.tree,n=>n.props?.accessibilityLabel==='New car, 17 kilometers per liter').props.accessibilityState.selected);s.h.unmount();
});

test('unavailable commuting is excluded without asking the user to supply fares',async()=>{
 const s=tripScreen({transport:async()=>({unavailable:{commuting:'No complete fare'}})});await s.settle();
 await s.compareAndSave();await s.h.flush();
 assert.equal(comparisonInputs(s),null);assert.equal(s.logs.length,1);
 assert(find(s.h.tree,n=>n.props?.testID==='commuting-unavailable'));
 assert(find(s.h.tree,n=>n.props?.children==='No complete fare'));
 assert(!s.logs[0].evaluations.some(e=>e.modeCode==='COMMUTING'));s.h.unmount();
});
test('Done clears routes and automatic comparison results',async()=>{
 const s=tripScreen();await s.settle();await s.compareAndSave();await s.h.flush();
 s.button('Done').props.onPress();await s.h.flush();
 assert.equal(s.textField('Search destination').props.value,'');assert.equal(screenPriority(s).props.estimatedCost,null);
 assert.equal(s.params.comparisonSetup,undefined);s.h.unmount();
});
test('template service stores commute assumptions in existing JSON without storing a volatile quote', async () => {
 const service=savedService();const comparison=load('@/lib/tripComparison');
 const setup=comparison.comparisonSetupForTemplate({...comparison.emptyTripComparison(),commutingEnabled:true,
  legs:[{id:'a',mode:'JEEPNEY',fare:'20',minutes:'15'},{id:'b',mode:'TRICYCLE',fare:'15',minutes:'8'}],waitingMinutes:'5',
  rideHailingEnabled:true,rideHailingFare:'180',rideHailingMinutes:'20'});
 await service.createSavedTrip({...saveInput,comparisonSetup:setup});
 const stored=service.inserts[0].data.mcda_weights;
 assert.equal(stored.fuelCost,.6);assert.equal(stored.travelTime,.4);
 assert.equal(stored.comparisonSetup.commute.legs.length,2);
 assert.equal(stored.comparisonSetup.rideHailingEnabled,true);
 assert(!JSON.stringify(stored).includes('180'));
});
test('legacy template journey inputs do not block automatic comparison or reuse old quotes',async()=>{
 const setup={version:1,commute:{legs:[{mode:'JEEPNEY',fare:999,minutes:15}],waitingMinutes:5},rideHailingEnabled:true};
 const s=tripScreen({params:{origin:'Start',destination:'End',vehicleId:'v1',comparisonSetup:JSON.stringify(setup)}});await s.settle();
 await s.compareAndSave();await s.h.flush();
 assert.equal(comparisonInputs(s),null);assert.equal(s.logs.length,1);
 assert(!s.logs[0].evaluations.some(e=>e.raw.fuelCost===999));s.h.unmount();
});


const historyFeedback = s => find(s.h.tree,n=>n.props?.testID==='trip-history-feedback');
const feedbackButton = (s,label) => find(historyFeedback(s),n=>n.props?.label===label);
async function compareOnly(s) { await s.button('Compare trip costs').props.onPress(); await s.h.flush(); }

test('calculating opens the summary first with Done and Save to history and no history write',async()=>{
 const s=tripScreen();await s.settle();await compareOnly(s);
 assert.equal(s.logs.length,0);assert.equal(historyFeedback(s),null);
 const footer=find(s.h.tree,n=>n.props?.testID==='trip-summary-footer');
 assert(find(footer,n=>n.props?.label==='Done'));assert(find(footer,n=>n.props?.label==='Save to history'));s.h.unmount();
});
test('Done closes the estimate and resets fields without saving history or templates',async()=>{
 const s=tripScreen();await s.settle();await compareOnly(s);
 summaryDone(s).props.onPress();await s.h.flush();
 assert.equal(s.logs.length,0);assert.equal(s.saves.length,0);
 assert.equal(s.textField('Search destination').props.value,'');assert.equal(historyFeedback(s),null);s.h.unmount();
});
test('footer Save to history confirms success only after the write and prevents duplicate taps',async()=>{
 const pending=deferred();const s=tripScreen({history:()=>pending.promise});await s.settle();await compareOnly(s);
 const button=s.button('Save to history');const first=button.props.onPress(),second=button.props.onPress();
 assert.equal(s.logs.length,1);await s.h.flush();assert(s.button('Saving…').props.disabled);assert.equal(historyFeedback(s),null);
 pending.resolve({});await Promise.all([first,second]);await s.h.flush();
 assert(find(historyFeedback(s),n=>n.props?.children==='Saved to Trip History'));
 await button.props.onPress();assert.equal(s.logs.length,1);
 feedbackButton(s,'View summary').props.onPress();await s.h.flush();assert(s.button('Saved').props.disabled);s.h.unmount();
});
test('a history failure retains the estimate and allows an explicit retry',async()=>{
 let fail=true;const s=tripScreen({history:async()=>{if(fail)throw Error('private database detail');}});await s.settle();await compareOnly(s);
 await s.button('Save to history').props.onPress();await s.h.flush();
 assert(find(historyFeedback(s),n=>n.props?.children==='Couldn’t save trip'));
 assert(!find(s.h.tree,n=>n.props?.children==='private database detail'));
 fail=false;await feedbackButton(s,'Retry saving to history').props.onPress();await s.h.flush();
 assert.equal(s.logs.length,2);assert(find(historyFeedback(s),n=>n.props?.children==='Saved to Trip History'));s.h.unmount();
});
test('a rejected history save can return to the summary without retrying',async()=>{
 const s=tripScreen({history:async()=>{throw Error('offline');}});await s.settle();await compareOnly(s);
 await s.button('Save to history').props.onPress();await s.h.flush();
 feedbackButton(s,'Back to summary').props.onPress();await s.h.flush();assert.equal(s.logs.length,1);
 assert.equal(historyFeedback(s),null);assert(s.button('Save to history'));s.h.unmount();
});
test('closing and reopening an unsaved summary never saves implicitly',async()=>{
 const s=tripScreen();await s.settle();await compareOnly(s);
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Close trip summary').props.onPress();await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Show last trip comparison').props.onPress();await s.h.flush();
 assert.equal(historyFeedback(s),null);assert.equal(s.logs.length,0);summaryDone(s).props.onPress();await s.h.flush();
 assert.equal(s.logs.length,0);assert.equal(s.textField('Search destination').props.value,'');s.h.unmount();
});
test('late history save completion after Done cannot show a stale success popup',async()=>{
 const pending=deferred();const s=tripScreen({history:()=>pending.promise});await s.settle();await compareOnly(s);
 const saving=s.button('Save to history').props.onPress();await s.h.flush();
 summaryDone(s).props.onPress();await s.h.flush();pending.resolve({});await saving;await s.h.flush();
 assert.equal(historyFeedback(s),null);assert.equal(s.textField('Search destination').props.value,'');
 assert(!find(s.h.tree,n=>n.type==='Modal'&&n.props.visible));s.h.unmount();
});
test('late history failure after input changes cannot replace the next comparison',async()=>{
 const pending=deferred();const s=tripScreen({history:()=>pending.promise});await s.settle();await compareOnly(s);
 const saving=s.button('Save to history').props.onPress();await s.h.flush();
 s.textField('Search destination').props.onChangeText('Another place');await s.settle();
 pending.reject(Error('old failure'));await saving;await s.h.flush();assert.equal(historyFeedback(s),null);
 assert(!find(s.h.tree,n=>n.props?.children==='Couldn’t save trip'));s.h.unmount();
});
test('saving a route template remains separate from opting into history',async()=>{
 const s=tripScreen();await s.settle();await compareOnly(s);
 await s.button('Save as template').props.onPress();await s.h.flush();assert.equal(s.saves.length,1);assert.equal(s.logs.length,0);s.h.unmount();
});
test('a new comparison remains unsaved after a previously saved result',async()=>{
 const s=tripScreen();await s.settle();await compareOnly(s);await s.button('Save to history').props.onPress();await s.h.flush();
 await compareOnly(s);assert.equal(s.logs.length,1);assert(s.button('Save to history'));assert.equal(historyFeedback(s),null);
 summaryDone(s).props.onPress();await s.h.flush();assert.equal(s.logs.length,1);s.h.unmount();
});

test('station browsing without GPS clears an old trip origin and keeps only the chosen destination', async () => {
  let pending = null;
  const s = tripScreen({ consumeRouteSelection: () => { const next = pending; pending = null; return next; } });
  await s.settle();
  assert.equal(s.textField('Search starting point').props.value, 'Start');
  pending = { origin: null, destination: { displayName: 'Caltex Naga branch', latitude: 13.63, longitude: 123.19, directionsValue: '13.63,123.19' } };
  s.h.focus(); await s.settle();
  assert.equal(s.textField('Search starting point').props.value, '');
  assert.equal(s.textField('Search destination').props.value, 'Caltex Naga branch');
  assert.equal(s.logs.length, 0); assert.equal(s.calculations.length, 0);
  s.h.unmount();
});

test('automatic LTFRB fallback is labeled as a jeepney estimate in the summary and keeps history opt-in',async()=>{
 const commute=load('@/lib/commutingEstimate').estimateCommuting({origin:'14.6,121',destination:'14.5,121',distanceKm:28,drivingMinutes:40});
 const s=tripScreen({vehicles:[{id:'v1',nickname:'Car',brand:'Toyota',model:'Vios',fuel_type_id:'gas',fuel_efficiency_km_per_liter:14,last_refill_price:1}],transport:async()=>({commute})});
 await s.settle();await s.button('Compare trip costs').props.onPress();await s.h.flush();
 assert(find(s.h.tree,n=>n.props?.children==='Commuting · jeepney estimate'));
 assert(find(s.h.tree,n=>n.props?.children==='LTFRB fare guide · traditional jeepney · one boarding'));
 assert(find(s.h.tree,n=>n.props?.children==='Commuting · LTFRB jeepney estimate'));
 assert(!find(s.h.tree,n=>n.props?.children==='Commuting · Google Maps journey'));
 assert(find(s.h.tree,n=>n.props?.children===commute.estimate.assumptions));
 assert.equal(s.logs.length,0);assert(s.button('Save to history'));s.h.unmount();
});
