const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
function service(options = {}) {
  let status = options.status ?? 'undetermined';
  const calls = { prompt: 0, gps: 0, last: 0 };
  const timers = new Map(); let id = 0;
  const exports = {};
  const position = { coords: { latitude: 13.6218, longitude: 123.1948 } };
  const Location = {
    PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
    Accuracy: { High: 4 },
    getForegroundPermissionsAsync: async () => options.permissionHang ? new Promise(()=>{}) : ({ status }),
    requestForegroundPermissionsAsync: async () => { calls.prompt++; if(options.promptHang)return new Promise(()=>{});status = options.deny ? 'denied' : 'granted'; return { status }; },
    hasServicesEnabledAsync: async () => options.enabled !== false,
    getLastKnownPositionAsync: async () => { calls.last++; return options.recent ? position : null; },
    getCurrentPositionAsync: async request => { calls.gps++; assert.equal(request.accuracy, 4); return options.gps ? options.gps(calls.gps) : options.hang ? new Promise(() => {}) : position; },
    reverseGeocodeAsync: async () => options.geocoderHang ? new Promise(() => {}) : [{ city: 'Naga City' }],
  };
  const source = fs.readFileSync(path.join(__dirname, '../lib/services/location.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports, require: name => name === 'expo-location' ? Location : {
      DOE_REGIONS: [{ code: 'SOUTH_LUZON' }], REGION_CENTROIDS: { SOUTH_LUZON: position.coords },
    }, setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
  });
  return { ...exports, calls, async tick(ms) {
    for (let n = 0; n < 20; n++) await Promise.resolve();
    for (const [key, timer] of [...timers]) if (timer.ms === ms) { timers.delete(key); timer.fn(); }
    for (let n = 0; n < 20; n++) await Promise.resolve();
  } };
}
test('initial foreground permission requests collapse and a prior refusal is respected', async () => {
  const s = service();
  await Promise.all([s.requestInitialLocationPermission(), s.requestInitialLocationPermission()]);
  assert.equal(s.calls.prompt, 1); assert.equal(s.calls.gps, 1);
  assert.equal(s.getCachedLocation().city, 'Naga City');
  await s.requestInitialLocationPermission(); assert.equal(s.calls.prompt, 1);
  for (const status of ['granted', 'denied']) {
    const existing = service({ status }); await existing.requestInitialLocationPermission();
    assert.equal(existing.calls.prompt, 0);
  }
});
test('Near me uses a recent position immediately and caches its real area', async () => {
  const s = service({ status: 'granted', recent: true });
  const place = await s.resolveCurrentPlace({ requestIfNeeded: true, force: true });
  assert.equal(place.regionCode, 'SOUTH_LUZON'); assert.equal(place.city, 'Naga City');
  assert.equal(s.calls.gps, 0); assert.equal(s.calls.last, 1);
  await s.resolveCurrentPlace(); assert.equal(s.calls.last, 1);
});
test('permission denial and disabled phone location have distinct actionable errors', async () => {
  const denied = service({ deny: true });
  assert.equal(await denied.resolveCurrentPlace({ requestIfNeeded: true }), null);
  assert.match(denied.getLocationError(), /permission is off/);
  const disabled = service({ status: 'granted', enabled: false });
  assert.equal(await disabled.resolveCurrentPlace({ requestIfNeeded: true }), null);
  assert.match(disabled.getLocationError(), /Location service/); assert.equal(disabled.calls.gps, 0);
});
test('a stuck GPS request finishes with retry guidance and does not block the next attempt', async () => {
  const s = service({ status: 'granted', hang: true });
  const result = s.resolveCurrentPlace({ requestIfNeeded: true, force: true });
  await s.tick(8000);
  assert.equal(await result, null); assert.match(s.getLocationError(), /location fix/);
  const retry = s.resolveCurrentPlace({ requestIfNeeded: true, force: true });
  await s.tick(8000); await retry; assert.equal(s.calls.gps, 2);
});

test('a stuck permission read clears the shared location request so retries can run',async()=>{
 const options={permissionHang:true};const s=service(options);
 const first=s.resolveCurrentPlace({requestIfNeeded:true});await s.tick(2000);
 assert.equal(await first,null);assert.match(s.getLocationError(),/check location permission/);
 options.permissionHang=false;assert.equal((await s.resolveCurrentPlace({requestIfNeeded:true})).city,'Naga City');
});

test('an unanswered permission prompt finishes with retry guidance instead of hanging all callers',async()=>{
 const options={promptHang:true};const s=service(options);
 const first=s.resolveCurrentPlace({requestIfNeeded:true});await s.tick(15000);
 assert.equal(await first,null);assert.match(s.getLocationError(),/permission was not returned/);
 options.promptHang=false;assert.equal((await s.resolveCurrentPlace({requestIfNeeded:true})).city,'Naga City');
});
test('slow reverse geocoding keeps valid coordinates and the region available', async () => {
  const s = service({ status: 'granted', recent: true, geocoderHang: true });
  const result = s.resolveCurrentPlace(); await s.tick(2000);
  const place = await result;
  assert.equal(place.city, null); assert.equal(place.regionCode, 'SOUTH_LUZON'); assert.equal(place.latitude, 13.6218);
});

test('a late one-shot GPS fix updates subscribers after the busy deadline', async () => {
  let finish; const gps = new Promise(resolve => { finish = resolve; });
  const s = service({ status: 'granted', gps: () => gps }); const events=[];
  const unsubscribe=s.subscribeLocation(place=>events.push(place));
  const request=s.resolveCurrentPlace();await s.tick(8000);assert.equal(await request,null);
  finish({coords:{latitude:13.6218,longitude:123.1948}});await s.tick(0);
  assert.equal(events.length,1);assert.equal(s.getCachedLocation().city,'Naga City');
  assert.equal(s.getLocationError(),null);unsubscribe();
});
test('a newer location retry wins over an older GPS result that arrives late', async () => {
  let finish;const old=new Promise(resolve=>{finish=resolve;});
  const s=service({status:'granted',gps:count=>count===1?old:Promise.resolve({coords:{latitude:13.6218,longitude:123.1948}})});
  const first=s.resolveCurrentPlace();await s.tick(8000);await first;
  await s.resolveCurrentPlace({force:true});
  finish({coords:{latitude:14.6,longitude:121}});await s.tick(0);
  assert.equal(s.getCachedLocation().latitude,13.6218);
});
