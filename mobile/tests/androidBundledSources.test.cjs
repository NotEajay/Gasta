const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Android release verification rejects cached router screens and missing news modules', async () => {
  const { verifyBundledSources } = await import('../../scripts/verify-android-bundle.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gasta-bundle-test-'));
  const required = ['app/(tabs)/home.tsx', 'app/(tabs)/budget.tsx',
    'app/(tabs)/vehicles.tsx', 'app/(tabs)/trip/index.tsx',
    'hooks/useHomeFuelNews.ts', 'lib/services/fuelNews.ts', 'components/ui/SuccessMessage.tsx'];
  try {
    for (const name of required) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), `current ${name}`);
    }
    const sections = required.map(name => ({ map: {
      sources: [`../old-project/${name}`], sourcesContent: [`current ${name}`],
    } }));
    assert.equal(verifyBundledSources({ sections }, root), required.length);
    sections[0].map.sourcesContent[0] = 'cached dashboard without news';
    assert.throws(() => verifyBundledSources({ sections }, root), /Stale Android bundle source: app\/\(tabs\)\/home.tsx/);
    sections[0].map.sourcesContent[0] = `current ${required[0]}`;
    assert.throws(() => verifyBundledSources({ sections: sections.slice(0, 4) }, root), /missing current module: hooks\/useHomeFuelNews.ts/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
