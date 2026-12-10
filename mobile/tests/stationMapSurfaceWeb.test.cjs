const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { harness } = require('./componentHarness.cjs');
const file = path.resolve(__dirname, '../components/maps/StationMapSurface.web.tsx');
function setup() {
  const listeners = new Map(), posts = [], writes = [], messages = [], errors = [];
  const window = { addEventListener: (event, fn) => listeners.set(event, fn), removeEventListener: event => listeners.delete(event) };
  const h = harness(file, {}, 'web', { window });
  const target = { postMessage: (...args) => posts.push(args) };
  const document = { open() {}, write: html => writes.push(html), close() {} };
  const props = { html: '<html>map</html>', update: 'first stations', onMessage: m => messages.push(m), onError: () => errors.push('error') };
  return { h, props, listeners, posts, writes, messages, errors, target, document,
    attach() { h.tree.props.ref.current = { contentWindow: target, contentDocument: document }; } };
}
test('web map uses an actual hosted URL and installs the trusted document once', async () => {
  const s = setup(); await s.h.flush(s.props); s.attach();
  assert.equal(s.h.tree.props.src, '/station-map');
  assert.equal(s.h.tree.props.srcDoc, undefined);
  assert(fs.existsSync(path.resolve(__dirname, '../public/station-map.html')));
  s.document.close = () => s.h.tree.props.onLoad();
  s.h.tree.props.onLoad();
  assert.deepEqual(s.writes, [s.props.html]);
  s.h.tree.props.onLoad(); assert.equal(s.writes.length, 1);
  s.h.unmount();
});
test('station updates and SDK readiness reuse the existing map instead of reloading scripts', async () => {
  const s = setup(); await s.h.flush(s.props); s.attach(); s.h.tree.props.onLoad();
  await s.h.flush({ ...s.props, update: 'new stations' });
  s.listeners.get('message')({ source: s.target, data: { type: 'ready' } });
  assert.deepEqual(s.posts.at(-1), ['new stations', '*']);
  assert.equal(s.writes.length, 1); assert.equal(s.messages.at(-1).type, 'ready');
  const count = s.messages.length;
  s.listeners.get('message')({ source: {}, data: { type: 'error' } });
  assert.equal(s.messages.length, count);
  s.h.unmount(); assert.equal(s.listeners.size, 0);
});
test('retry document is installed once, retaining the latest data update', async () => {
  const s = setup(); await s.h.flush(s.props); s.attach(); s.h.tree.props.onLoad();
  await s.h.flush({ ...s.props, html: '<html>retry</html>', update: 'retry stations' });
  s.h.tree.props.ref.current = { contentWindow: s.target, contentDocument: { ...s.document } };
  s.h.tree.props.onLoad(); s.h.tree.props.onLoad();
  assert.deepEqual(s.writes, [s.props.html, '<html>retry</html>']);
  assert.deepEqual(s.posts.at(-1), ['retry stations', '*']); s.h.unmount();
});
test('unavailable frame reports failure without an uncaught exception', async () => {
  const s = setup(); await s.h.flush(s.props); s.h.tree.props.onLoad();
  assert.equal(s.errors.length, 1); s.h.unmount();
});
