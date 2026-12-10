const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../node_modules/typescript');
const source = fs.readFileSync(path.join(__dirname, '../../supabase/functions/google-geocode/index.ts'), 'utf8');

function backend(options = {}) {
  let handler;
  const calls = [];
  const env = { SUPABASE_URL: 'https://example.test', SUPABASE_ANON_KEY: 'public',
    GOOGLE_MAPS_API_KEY: 'legacy-server-key', ...options.env };
  const code = ts.transpileModule(source.replace(/^import[^\n]+\n/, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(code, { Error, URLSearchParams, AbortController, Request, Response, setTimeout, clearTimeout,
    exports: {}, Deno: { env: { get: name => env[name] }, serve: fn => { handler = fn; } },
    createClient: () => ({ auth: { getUser: async () => ({ data: { user: options.authorized === false ? null : { id: 'caller' } }, error: null }) } }),
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (options.failure) throw options.failure;
      return new Response(JSON.stringify(options.payload ?? { status: 'OK', results: [{
        formatted_address: 'Naga City, Camarines Sur, Philippines', place_id: 'place-naga',
        geometry: { location: { lat: 13.6218, lng: 123.1948 } },
      }] }), { status: options.status ?? 200 });
    },
  });
  return { calls, request: (body = { latitude: 13.6218, longitude: 123.1948 }) => handler(new Request('https://example.test/geocode', {
    method: 'POST', headers: { Authorization: 'Bearer caller', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })) };
}

test('dedicated geocoding secret takes precedence without leaking provider credentials', async () => {
  const env = backend({ env: { GOOGLE_GEOCODING_API_KEY: 'dedicated-server-key' } });
  const response = await env.request();
  assert.equal(response.status, 200);
  assert.equal(new URL(env.calls[0].url).searchParams.get('key'), 'dedicated-server-key');
  const text = await response.text();
  assert(!text.includes('server-key'));
  assert.equal(JSON.parse(text).results[0].latitude, 13.6218);
});
test('existing server key remains the backward-compatible default', async () => {
  const env = backend({ env: { GOOGLE_GEOCODING_API_KEY: '  ', GOOGLE_PLACES_API_KEY: 'places-key' } });
  assert.equal((await env.request({ query: 'Naga City' })).status, 200);
  const query = new URL(env.calls[0].url).searchParams;
  assert.equal(query.get('key'), 'legacy-server-key');
  assert.equal(query.get('address'), 'Naga City');
});
test('unauthorized callers are rejected before Google is requested', async () => {
  const env = backend({ authorized: false });
  assert.equal((await env.request()).status, 401);
  assert.equal(env.calls.length, 0);
});
test('missing keys and invalid coordinates fail before any provider call', async () => {
  const missing = backend({ env: { GOOGLE_MAPS_API_KEY: '' } });
  assert.equal((await missing.request()).status, 500);
  assert.equal(missing.calls.length, 0);
  const invalid = backend();
  assert.equal((await invalid.request({ latitude: 999, longitude: 123 })).status, 400);
  assert.equal(invalid.calls.length, 0);
});
test('Google permission errors stay distinct and do not expose provider details', async () => {
  const env = backend({ payload: { status: 'REQUEST_DENIED', error_message: 'private provider explanation' } });
  const response = await env.request();
  assert.equal(response.status, 403);
  const text = await response.text();
  assert.equal(JSON.parse(text).error.code, 'request_denied');
  assert(!text.includes('private provider explanation'));
});
test('no results and timeout retain their existing response contracts', async () => {
  const empty = await backend({ payload: { status: 'ZERO_RESULTS' } }).request();
  assert.deepEqual(await empty.json(), { results: [] });
  const timed = await backend({ failure: Object.assign(new Error('aborted'), { name: 'AbortError' }) }).request();
  assert.equal(timed.status, 504);
  assert.equal((await timed.json()).error.code, 'timeout');
});
