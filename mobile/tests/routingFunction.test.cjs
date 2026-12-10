const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
const polyline = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
function backend(options = {}) {
  let handler; const calls = [];
  const env = { SUPABASE_URL: 'https://example.test', SUPABASE_ANON_KEY: 'public',
    GOOGLE_ROUTES_API_KEY: 'routes-server-key', GOOGLE_MAPS_API_KEY: 'old-server-key', ...options.env };
  const source = fs.readFileSync(path.join(__dirname, '../../supabase/functions/google-directions/index.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: {}, require: () => ({ createClient: () => ({ auth: { getUser: async () => ({
      data: { user: options.authorized === false ? null : { id: 'caller' } }, error: null,
    }) } }) }), Deno: { env: { get: name => env[name] }, serve: fn => { handler = fn; } },
    Error, Request, Response, URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch: async (url, init) => { calls.push({ url, init });
      if (options.failure) throw options.failure;
      return new Response(JSON.stringify(options.payload ?? { routes: [{ distanceMeters: 1500,
        duration: '180s', polyline: { encodedPolyline: polyline } }] }), { status: options.status ?? 200 });
    },
  });
  return { calls, request: (body = { origin: '13.6218,123.1948', destination: 'place_id:destination' }) => handler(new Request('https://example.test', {
    method: 'POST', headers: { Authorization: 'Bearer caller' }, body: JSON.stringify(body),
  })) };
}
test('Routes API key calls computeRoutes with coordinate/place identity and preserves the mobile contract', async () => {
  const s = backend(); const response = await s.request(); const data = await response.json();
  assert.equal(response.status, 200); assert.equal(data.distanceKm, 1.5); assert.equal(data.durationMinutes, 3);
  assert.equal(data.coordinates.length, 3); assert.equal(data.coordinates[0].latitude, 38.5);
  assert(!JSON.stringify(data).includes('server-key'));
  assert.equal(s.calls[0].url, 'https://routes.googleapis.com/directions/v2:computeRoutes');
  assert.equal(s.calls[0].init.headers['X-Goog-Api-Key'], 'routes-server-key');
  const body = JSON.parse(s.calls[0].init.body);
  assert.deepEqual(body.origin, { location: { latLng: { latitude: 13.6218, longitude: 123.1948 } } });
  assert.deepEqual(body.destination, { placeId: 'destination' }); assert.equal(body.travelMode, 'DRIVE');
});
test('address waypoints stay supported and legacy deployments still use their original endpoint', async () => {
  const s = backend(); await s.request({ origin: 'Naga City', destination: 'Pili, Camarines Sur' });
  assert.deepEqual(JSON.parse(s.calls[0].init.body).origin, { address: 'Naga City' });
  const legacy = backend({ env: { GOOGLE_ROUTES_API_KEY: '' }, payload: { status: 'OK', routes: [{
    legs: [{ distance: { value: 1500 }, duration: { value: 180 } }], overview_polyline: { points: polyline },
  }] } });
  assert.equal((await legacy.request()).status, 200);
  assert.equal(new URL(legacy.calls[0].url).pathname, '/maps/api/directions/json');
});
test('route authentication, provider denial, empty routes and unreadable data stay distinct', async () => {
  const denied = backend({ authorized: false }); assert.equal((await denied.request()).status, 401); assert.equal(denied.calls.length, 0);
  const provider = await backend({ status: 403, payload: { error: { message: 'private key details' } } }).request();
  assert.equal(provider.status, 403); assert(!JSON.stringify(await provider.json()).includes('private key details'));
  assert.equal((await backend({ payload: { routes: [] } }).request()).status, 404);
  assert.equal((await backend({ payload: { routes: [{ distanceMeters: 'bad', duration: '180s' }] } }).request()).status, 502);
  assert.equal((await backend({ failure: Object.assign(new Error('abort'), { name: 'AbortError' }) }).request()).status, 504);
});
