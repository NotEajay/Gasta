const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
function service(fetch) {
  const exports = {}, timers = new Map(); let id = 0;
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/readFetch.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports, URL, AbortController, fetch,
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id) });
  return { ...exports, timers };
}
test('a hanging database read aborts with retry guidance, never an endless busy state', async () => {
  const s = service((_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const read = s.fetchWithReadTimeout('https://example.test/rest/v1/fuel_prices');
  assert.equal([...s.timers.values()][0].ms, 12000);
  [...s.timers.values()][0].fn();
  await assert.rejects(read, /took too long.*connection/); assert.equal(s.timers.size, 0);
});
test('writes, authentication and function calls retain their original request and signal', async () => {
  const calls = []; const s = service(async (...args) => { calls.push(args); return 'response'; });
  for (const [url, method] of [['/rest/v1/vehicles', 'POST'], ['/rest/v1/vehicles?id=eq.car', 'PATCH'], ['/auth/v1/token', 'POST'], ['/functions/v1/google-directions', 'POST']]) {
    const options = { method, signal: new AbortController().signal };
    assert.equal(await s.fetchWithReadTimeout('https://example.test' + url, options), 'response');
    assert.equal(calls.at(-1)[1], options);
    assert.equal(s.timers.size, 0);
  }
});
test('successful reads clear timers and caller cancellation still aborts the read', async () => {
  const fast = service(async () => 'response');
  await fast.fetchWithReadTimeout('https://example.test/rest/v1/regions'); assert.equal(fast.timers.size, 0);
  const caller = new AbortController();
  const s = service((_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('caller cancelled')));
  }));
  const read = s.fetchWithReadTimeout('https://example.test/rest/v1/fuel_prices', { signal: caller.signal });
  caller.abort(); await assert.rejects(read, /caller cancelled/); assert.equal(s.timers.size, 0);
});
