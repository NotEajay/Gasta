const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { harness, find } = require('./componentHarness.cjs');
const { theme } = require('./currentLowestHarness.cjs');
const recipient = { id: 'recipient', full_name: 'Demo collaborator' };
const baseShare = { ShareID: 'share', vehicleID: 'car', shared_by: 'owner', shared_with: 'recipient', role: 'Viewer', revoked: false };
function setup(options = {}) {
  const calls = [];
  const h = harness(path.resolve(__dirname, '../components/VehicleSharePanel.tsx'), {
    '@/constants/Theme': theme,
    '@/types': { VEHICLE_SHARE_ROLE_DESCRIPTIONS: { Viewer: 'View information only', Driver: 'Log refills' } },
    'react-native': {
      Animated: { Value: class { setValue() {} interpolate() { return 0; } }, View: 'Animated.View', timing: () => ({ start() {}, stop() {} }) },
      Easing: { out: x => x, cubic: 0 },
    },
    '@/lib/services/vehicleRefills': { fetchVehicleMembers: async () => [] },
    '@/lib/services/vehicles': {
      fetchUserProfileById: async () => null,
      fetchVehicleShares: async () => options.shares ?? [],
      findUserByEmail: async () => options.profile === undefined ? recipient : options.profile,
      createVehicleShare: async input => { calls.push(['create', input]); if (options.error) throw options.error; return baseShare; },
      restoreVehicleShare: async (...args) => { calls.push(['restore', ...args]); return { ...baseShare, revoked: false }; },
    },
  });
  return { h, calls };
}
const button = (h, label) => find(h.tree, n => n.props?.label === label || n.props?.accessibilityLabel === label);
const input = h => find(h.tree, n => n.props?.label === 'GasTa account email');
async function lookup(h) {
  await h.flush({ vehicleId: 'car', ownerId: 'owner', expanded: true, onToggle() {} });
  input(h).props.onChangeText('collaborator@example.test'); await h.flush();
  await button(h, 'Look up account').props.onPress(); await h.flush();
}

test('exact email result enables grant after role choice without a second account-selection tap', async () => {
  const { h, calls } = setup(); await lookup(h);
  assert.equal(button(h, 'Give access').props.disabled, true);
  button(h, 'Viewer').props.onPress(); await h.flush();
  assert.equal(button(h, 'Give access').props.disabled, false);
  await button(h, 'Give access').props.onPress(); await h.flush();
  assert.equal(calls.length, 1); assert.equal(calls[0][0], 'create');
  assert.equal(calls[0][1].sharedWith, 'recipient');
  assert(find(h.tree, n => n.type === 'Modal' && n.props.visible));
  h.unmount();
});
test('changing email clears the selected account and disables granting', async () => {
  const { h, calls } = setup(); await lookup(h);
  button(h, 'Viewer').props.onPress(); await h.flush();
  input(h).props.onChangeText('different@example.test'); await h.flush();
  assert.equal(button(h, 'Give access').props.disabled, true); assert.equal(calls.length, 0); h.unmount();
});
test('revoked account restores its existing share rather than inserting a duplicate', async () => {
  const { h, calls } = setup({ shares: [{ ...baseShare, revoked: true }] }); await lookup(h);
  assert.equal(button(h, 'Restore access').props.disabled, false);
  await button(h, 'Restore access').props.onPress(); await h.flush();
  assert.deepEqual(calls, [['restore', 'car', 'recipient', 'Viewer']]); h.unmount();
});
for (const [name, options] of [
  ['self', { profile: { id: 'owner' } }],
  ['already active', { shares: [baseShare] }],
  ['not found', { profile: null }],
]) test(`${name} cannot grant access`, async () => {
  const { h, calls } = setup(options); await lookup(h);
  button(h, 'Viewer').props.onPress(); await h.flush();
  const action = button(h, 'Give access');
  assert(action?.props.disabled); assert.equal(calls.length, 0); h.unmount();
});
