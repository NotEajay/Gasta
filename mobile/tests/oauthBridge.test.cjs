const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'mobile/public/oauth-bridge.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function bridge(query = '', hash = '') {
  let destination = null;
  const message = { textContent: '' };
  vm.runInNewContext(script, {
    URL, window: { location: { href: 'https://gasta-kappa.vercel.app/oauth-bridge.html' + query + hash,
      hash, replace: value => { destination = new URL(value); } } },
    document: { getElementById: () => message },
  });
  return { destination, message: message.textContent };
}
test('installed APK legacy return URL has an explicit clean-URL compatibility redirect', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const route = config.redirects.find(r => r.source === '/oauth-bridge.html');
  assert.deepEqual(route, { source: '/oauth-bridge.html', destination: '/oauth-bridge', permanent: false });
});
for (const native of ['gasta://auth/callback', 'exp://127.0.0.1:8081/--/auth/callback']) {
  test(`bridge forwards encoded PKCE code to ${native.split(':')[0]} app without truncation`, () => {
    const code = 'test+code/with=symbols';
    const result = bridge('?' + new URLSearchParams({ native, code }));
    assert.equal(result.destination.protocol, new URL(native).protocol);
    assert.equal(result.destination.searchParams.get('code'), code);
    assert.equal(result.destination.searchParams.has('native'), false);
  });
}
test('provider error returns to app for display instead of silently dropping it', () => {
  const result = bridge('?' + new URLSearchParams({ native: 'gasta://auth/callback', error: 'access_denied', error_description: 'Sign-in cancelled' }));
  assert.equal(result.destination.searchParams.get('error'), 'access_denied');
  assert.equal(result.destination.searchParams.get('error_description'), 'Sign-in cancelled');
});
test('legacy token hash is retained when returning to app', () => {
  const hash = '#access_token=TEST_TOKEN&refresh_token=TEST_REFRESH';
  assert.equal(bridge('?native=gasta%3A%2F%2Fauth%2Fcallback', hash).destination.hash, hash);
});
test('missing or malformed return links show a message rather than navigating', () => {
  for (const query of ['', '?native=invalid']) {
    const result = bridge(query); assert.equal(result.destination, null); assert(result.message.length > 0);
  }
});
