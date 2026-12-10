const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../node_modules/typescript');
const { harness, find } = require('./componentHarness.cjs');
function moduleAt(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports }); return exports;
}
const theme = moduleAt('constants/Theme.ts');
const format = moduleAt('lib/format.ts');
const user = { id: 'me', email: 'alex@example.test', user_metadata: { full_name: 'Alex Rivera' } };
const baseBudget = { hasBudget: true, limitAmount: 5000, spent: 1250, estimatedTripSpend: 99999,
  remaining: 3750, overBy: 0, progress: 0.25, status: 'ok', actualUnavailable: false };
const basePrice = { price: 65.5, stationName: 'Petron', source: 'doe', regionCode: 'NCR', fuelCode: 'RON_91',
  isRegionFallback: true, isFuelFallback: true, isNearbyRecommended: false, distanceKm: null,
  bulletinDate: '2026-10-05', vsLastBulletin: -0.5, savingsOnFill: null, runnersUp: [] };
const vehicle = { id: 'car', nickname: 'Daily drive', brand: 'Toyota', model: 'Vios',
  fuel_type_id: 'gas', fuel_efficiency_km_per_liter: 14, last_refill_price: 65.5, last_refill_at: '2026-11-05T10:00:00Z' };
function setup({ budget = baseBudget, price = basePrice, vehicles = [vehicle], trips = [], desktop = false,
  platform = 'ios', fetchNews = async () => [], fetchPrice = async () => price,
  storage = new Map(), initialUser = user, location = async () => null } = {}) {
  const pushed = [], navigated = [], opened = [];
  const router = { push: value => pushed.push(value), navigate: value => navigated.push(value) };
  let currentUser = initialUser;
  const listeners = new Set();
  const newsTimers = new Set();
  const appState = { currentState: 'active', addEventListener(event, listener) {
    assert.equal(event, 'change'); listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  } };
  const h = harness(path.join(__dirname, '../app/(tabs)/home.tsx'), {
    '@/constants/Theme': theme, '@/lib/format': format,
    'expo-router': { useRouter: () => router },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 20 }) },
    '@/app/(tabs)/_layout': { floatingNavContentInset: value => 100 + value },
    '@/context/AuthProvider': { useAuth: () => ({ user: currentUser, loading: false }) },
    '@/components/ExternalLink': { ExternalLink: 'ExternalLink' },
    '@/components/FuelNewsThumbnail': 'FuelNewsThumbnail',
    '@/lib/services/fuelNews': { fetchFuelNewsPreview: fetchNews },
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async key => storage.get(key) ?? null,
      setItem: async (key, value) => { storage.set(key, value); },
    } },
    'react-native': { AppState: appState, Linking: { openURL: async url => { opened.push(url); } } },
    '@/context/TabBarVisibility': { useTabBarScrollHandler: () => () => {} },
    '@/hooks/useResponsive': { useResponsive: () => ({ width: desktop ? 1440 : 390, isDesktop: desktop, contentMaxWidth: desktop ? 1120 : 359, horizontalPadding: desktop ? 48 : 24 }) },
    '@/lib/supabase': { isSupabaseConfigured: true },
    '@/constants/regions': { DOE_REGIONS: [{ code: 'NCR', name: 'National Capital Region' }] },
    '@/constants/fuelTypes': { DOE_FUEL_TYPES: [{ code: 'RON_91', name: 'RON 91' }] },
    '@/lib/services/fuelPrices': { getBulletinFreshness: () => ({ status: 'stale', label: 'Older bulletin' }) },
    '@/lib/services/dashboard': { DASHBOARD_REGION: 'NCR', DASHBOARD_FUEL_TYPE: 'RON_91', DASHBOARD_RECO_FILL_LITERS: 40,
      fetchDashboardBudgetSummary: async () => budget, fetchDashboardPendingSummary: async () => ({ count: 1, total: 250 }),
      fetchDashboardPriceSummary: fetchPrice, fetchRecentUserReports: async () => [], resolveVehicleFuelCode: async () => 'RON_91' },
    '@/lib/services/location': { getCachedLocation: () => null, requestInitialLocationPermission: async () => {}, resolveCurrentPlace: location },
    '@/lib/services/trips': { fetchRecentTrips: async () => trips },
    '@/lib/services/vehicles': { fetchVehicles: async () => vehicles },
  }, platform, {
    setInterval(fn) { newsTimers.add(fn); return fn; },
    clearInterval(fn) { newsTimers.delete(fn); },
  }, { '@/hooks/useHomeFuelNews': path.join(__dirname, '../hooks/useHomeFuelNews.ts') });
  return { h, pushed, navigated, opened, storage, listeners, newsTimers,
    changeAppState(state) { appState.currentState = state; listeners.forEach(listener => listener(state)); },
    setUser(next) { currentUser = next; },
    async ready() { await h.flush({}); await h.flush(); },
  };
}
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' ? node : typeof node === 'function' ? text(node({ pressed: false })) : node && typeof node === 'object' ? text(node.props?.children) : '';
const byLabel = (h, label) => find(h.tree, node => node.props?.accessibilityLabel === label);

test('phone Home uses the full viewport with one gutter and prioritizes price and spending summaries before quick actions', async () => {
  const env = setup(); await env.ready();
  assert.equal(env.h.tree.type, 'ScrollView');
  const content = env.h.tree.props.contentContainerStyle;
  assert.equal(content.at(-1).maxWidth, 390); assert.equal(content.at(-1).paddingHorizontal, 20);
  const body = text(env.h.tree); assert(body.indexOf('Fuel price watch') < body.indexOf('Plan a trip'));
  assert(body.indexOf('Your spending') < body.indexOf('Plan a trip'));
  assert(body.indexOf('Quick actions') < body.indexOf('Your garage'));
  const actions = find(env.h.tree, node => node.props?.testID === 'home-quick-actions');
  assert.equal(actions.props.children.length, 2);
  assert(body.includes('₱1,250')); assert(body.includes('₱3,750')); assert(!body.includes('99,999'));
  assert(find(env.h.tree, node => node.props?.compact === true && node.props?.highlight === true));
});
test('all main shortcuts, profile, pending shares and price actions keep their routes', async () => {
  const env = setup(); await env.ready();
  for (const [label, route] of [['Log refill', '/(tabs)/vehicles'], ['Plan a trip', '/(tabs)/trip'], ['View budget', '/(tabs)/budget'], ['Review pending refill responsibility', '/(tabs)/vehicles'], ['See all fuel prices', '/(tabs)/prices']]) {
    byLabel(env.h, label).props.onPress();
    const pushed = env.pushed.at(-1);
    assert.equal(typeof pushed === 'string' ? pushed : pushed.pathname, route);
    if (label === 'View budget') {
      assert.equal(pushed.params.frequency, 'monthly'); assert.equal(pushed.params.view, 'overview');
      assert.equal(pushed.params.month, String(new Date().getUTCMonth() + 1));
    }
  }
  byLabel(env.h, 'Open your profile').props.onPress(); assert.equal(env.navigated.at(-1), '/(tabs)/profile');
});
test('insight preview still opens the selected history period', async () => {
  const env = setup(); await env.ready();
  const preview = find(env.h.tree, node => node.props?.compact === true);
  preview.props.onViewHistory(2026, 10);
  assert.equal(env.pushed[0].pathname, '/(tabs)/budget');
  assert.equal(env.pushed[0].params.view, 'history'); assert.equal(env.pushed[0].params.month, '10');
});
test('unavailable spending never becomes a displayed zero; missing prices and vehicles keep working entry points', async () => {
  const env = setup({ budget: null, price: null, vehicles: [] }); await env.ready();
  assert(text(env.h.tree).includes('Spending unavailable')); assert(!text(env.h.tree).includes('₱0'));
  byLabel(env.h, 'Browse fuel prices').props.onPress(); assert.equal(env.pushed.at(-1), '/(tabs)/prices');
  byLabel(env.h, 'Add your first vehicle').props.onPress(); assert.equal(env.pushed.at(-1), '/(tabs)/vehicles');
});
test('fuel price preview keeps source, date freshness and fallback qualifiers', async () => {
  const env = setup(); await env.ready();
  assert(!text(env.h.tree).includes('Older bulletin'));
  byLabel(env.h, 'Show price details').props.onPress();await env.h.flush();
  const body = text(env.h.tree);
  for (const expected of ['DOE bulletin estimate', 'Older bulletin', 'reference', "not your vehicle's fuel", '₱65.50']) assert(body.includes(expected));
  byLabel(env.h, 'Hide price details').props.onPress();await env.h.flush();
  assert(!text(env.h.tree).includes('Older bulletin'));
  const community = setup({ price: { ...basePrice, source: 'community', bulletinDate: null, isFuelFallback: false, isRegionFallback: false, isNearbyRecommended: true, distanceKm: 0.8 } });
  await community.ready(); assert(text(community.h.tree).includes('Verified community price')); assert.match(text(community.h.tree), /800 m\s+away/);
});
test('recent activity still expands and collapses after the layout change', async () => {
  const trips = Array.from({ length: 6 }, (_, i) => ({ id: String(i), created_at: `2026-11-0${i + 1}T10:00:00Z`,
    origin_label: `Start ${i}`, destination_label: 'Work', distance_km: 20, recommended_mode_code: 'OWN_VEHICLE' }));
  const env = setup({ trips, desktop: true }); await env.ready();
  assert(text(env.h.tree).includes('Start 5')); assert(!text(env.h.tree).includes('Start 0'));
  byLabel(env.h, 'View 4 more activities').props.onPress(); await env.h.flush(); assert(text(env.h.tree).includes('Start 0'));
  byLabel(env.h, 'Show fewer activities').props.onPress(); await env.h.flush(); assert(!text(env.h.tree).includes('Start 0'));
});


test('dashboard buttons stay available while GPS is pending and on return to Home', async () => {
  const env = setup({ location: () => new Promise(() => {}) });
  await env.ready();
  assert.equal(env.h.tree.type, 'ScrollView');
  byLabel(env.h, 'Plan a trip').props.onPress();
  assert.equal(env.pushed.at(-1), '/(tabs)/trip');
  env.h.blur(); env.h.focus(); await env.h.flush();
  assert.equal(env.h.tree.type, 'ScrollView');
  byLabel(env.h, 'Log refill').props.onPress();
  assert.equal(env.pushed.at(-1), '/(tabs)/vehicles');
  env.h.unmount();
});

const story = (id, hoursAgo = 0) => ({
  id, headline: `Fuel price update ${id}`, publisher: 'The Philippine Star',
  canonicalUrl: `https://www.philstar.com/business/${id}`, publishedAt: new Date(Date.now() - hoursAgo * 3600000).toISOString(),
  imageUrl: null, isRollback: false,
});
const modal = env => find(env.h.tree, node => node.type === 'Modal');
const newsSection = env => find(env.h.tree, node => node.props?.testID === 'home-fuel-news');
const pressModal = (env, label) => find(modal(env), node => node.type === 'Pressable' && text(node).trim() === label).props.onPress();

test('Home places the latest news story above the price card without embedding news in the price card', async t => {
  const item = { ...story('one', 2.5), imageUrl: 'https://news.example/preview.jpg' };
  const next = story('two', 3);
  const third = story('three', 4);
  const rollback = { ...story('rollback', 5), isRollback: true };
  const env = setup({ platform: 'web', desktop: true, fetchNews: async () => [item, next, third, rollback] });
  t.after(() => env.h.unmount());
  await env.ready();
  const list = newsSection(env).props.children[1];
  assert(list.props.style.padding > 0);
  assert.match(text(newsSection(env)), /Fuel price update one +The Philippine Star . 2h ago/);
  assert.match(text(env.h.tree), /Alex .*Fuel news.*Fuel price watch/);
  {
    const article = item;
    const link = find(newsSection(env), node => node.props?.href === article.canonicalUrl);
    assert.equal(link.props.asChild, true);
    assert.equal(link.props.style.width, '100%');
    const pressable = link.props.children;
    assert.equal(pressable.props.accessibilityRole, 'link');
    assert.equal(pressable.props.style, undefined);
    const card = pressable.props.children({ pressed: false });
    const layout = Object.assign({}, ...card.props.style);
    assert.equal(layout.overflow, 'hidden');
    assert.equal(layout.justifyContent, 'flex-end');
    assert.ok(layout.borderRadius > 0);
    assert.equal(card.props.children[0].type, 'FuelNewsThumbnail');
    assert.ok(card.props.children[1].props.style.paddingHorizontal > 0);
    const headline = find(card, node => node.props?.children === article.headline);
    assert.equal(headline.props.numberOfLines, undefined);
    assert.equal(headline.props.style.fontWeight, '700');
    assert.equal(find(card, node => node.props?.name === 'open-outline'), null);
    assert.equal(text(card).includes('Price news'), article.isRollback);
  }
  const banner = find(env.h.tree, node => node.props?.testID === 'home-fuel-feature');
  assert.doesNotMatch(text(banner), /Fuel rollback reported|Read story|Fuel news/);
  assert.equal(find(banner, node => node.props?.href === rollback.canonicalUrl), null);
  for (const article of [next, third, rollback]) {
    assert.equal(find(newsSection(env), node => node.props?.href === article.canonicalUrl), null);
  }
  assert.equal(byLabel(env.h, 'View all fuel news'), null);
  assert.equal(modal(env), null);
  assert.equal(env.listeners.size, 0);
  assert.equal(env.storage.size, 0);
});

test('a stale rollback keeps its tag but does not show a Price Watch banner', async t => {
  const env = setup({ platform: 'web', fetchNews: async () => [{ ...story('old-rollback', 200), isRollback: true }] });
  t.after(() => env.h.unmount());
  await env.ready();
  assert.match(text(newsSection(env)), /Price news/);
  assert.doesNotMatch(text(env.h.tree), /Fuel rollback reported/);
  assert.equal(byLabel(env.h, 'View all fuel news'), null);
});

test('news artwork displays a decorative Philstar watermark over a blue gradient', async t => {
  const file = path.join(__dirname, '../components/FuelNewsThumbnail.tsx');
  const logo = 'philstar-logo.png';
  const thumb = harness(file, {
    'expo-linear-gradient': { LinearGradient: 'LinearGradient' },
    '../assets/images/philstar-logo.png': logo,
  });
  t.after(() => thumb.unmount());
  await thumb.flush();
  assert.equal(thumb.tree.props.pointerEvents, 'none');
  assert.equal(thumb.tree.props['aria-hidden'], true);
  assert.ok(find(thumb.tree, node => node.type === 'LinearGradient'));
  const image = find(thumb.tree, node => node.type === 'Image');
  assert.equal(image.props.source, logo);
  assert.equal(image.props.resizeMode, 'stretch');
  const watermark = thumb.tree.props.children[1];
  assert.equal(watermark.props.style.overflow, 'hidden');

});

test('news time shows compact ages without inventing a missing or future published date', () => {
  const now = Date.parse('2026-11-29T08:00:00Z');
  assert.equal(format.formatNewsAge('2026-11-29T07:59:59Z', now), 'Just now');
  assert.equal(format.formatNewsAge('2026-11-29T07:50:00Z', now), '10m ago');
  assert.equal(format.formatNewsAge('2026-11-29T05:30:00Z', now), '2h ago');
  assert.equal(format.formatNewsAge('2026-11-26T08:00:00Z', now), '3d ago');
  for (const date of [null, 'bad date', '2026-11-29T08:00:01Z']) assert.equal(format.formatNewsAge(date, now), null);
});

test('mobile Home shows news and its popup while the dashboard is still loading', async t => {
  const item = story('entry');
  let finishPrice;
  const priceResult = new Promise(resolve => { finishPrice = resolve; });
  let finishNews;
  const newsResult = new Promise(resolve => { finishNews = resolve; });
  const env = setup({ fetchNews: () => newsResult, fetchPrice: () => priceResult });
  t.after(() => env.h.unmount());
  await env.ready();
  assert.match(text(newsSection(env)), /Loading fuel news/);
  finishNews([item]);
  await env.ready();
  assert.match(text(newsSection(env)), /Fuel price update entry +The Philippine Star/);
  assert.match(text(modal(env)), /Fuel price update entry/);
  assert.ok(byLabel(env.h, 'Log refill'));
  pressModal(env, 'Dismiss');
  finishPrice(basePrice);
  await env.ready();
  assert.match(text(env.h.tree), /Fuel news.*Fuel price watch/);
  assert.ok(byLabel(env.h, 'Log refill'));
  assert.equal(modal(env), null);
});

test('mobile popup opens the newest article, remembers it across launches, and shows a newer event on resume', async t => {
  const first = story('first', 2);
  const latest = story('latest', 1);
  const storage = new Map();
  let items = [first, latest];
  const env = setup({ platform: 'android', storage, fetchNews: async () => items });
  await env.ready();
  assert.match(text(modal(env)), /Fuel price update latest +The Philippine Star/);
  pressModal(env, 'Read article'); await env.ready();
  assert.deepEqual(env.opened, [latest.canonicalUrl]);
  assert.equal(modal(env), null);
  env.h.unmount();

  const reopened = setup({ storage, fetchNews: async () => items });
  t.after(() => reopened.h.unmount());
  await reopened.ready(); assert.equal(modal(reopened), null);
  items = [{ ...latest, publisher: 'Another outlet' }, first];
  reopened.h.focus(); await reopened.ready(); assert.equal(modal(reopened), null);
  items = [first];
  reopened.h.focus(); await reopened.ready(); assert.equal(modal(reopened), null);

  reopened.changeAppState('background');
  const next = story('newest');
  items = [next, latest];
  reopened.changeAppState('active'); await reopened.ready();
  assert.match(text(modal(reopened)), /Fuel price update newest/);
  modal(reopened).props.onRequestClose(); await reopened.ready();
  assert.equal(modal(reopened), null);
  assert.match(text(newsSection(reopened)), /Fuel price update newest/);
});

test('pops up only for recent dated headlines; failures do not hide Home', async t => {
  let items = [story('old', 200), { ...story('undated'), publishedAt: null }, story('future', -1)];
  const env = setup({ fetchNews: async () => {
    if (!items) throw Error('Offline');
    return items;
  } });
  t.after(() => env.h.unmount());
  await env.ready();
  assert.equal(modal(env), null);
  assert.match(text(newsSection(env)), /Fuel price update old/);
  items = []; env.h.focus(); await env.ready();
  assert.match(text(newsSection(env)), /No fuel-price hike or rollback news yet/);
  items = null; env.h.focus(); await env.ready();
  assert.match(text(newsSection(env)), /Fuel news unavailable/);
  assert.match(text(env.h.tree), /Log refill/);
});

test('ignores a late fetch after blur and scopes dismissal to the signed-in account', async t => {
  const item = story('shared');
  let finish;
  let fetchResult = new Promise(resolve => { finish = resolve; });
  const env = setup({ fetchNews: () => fetchResult });
  t.after(() => env.h.unmount());
  await env.ready();
  env.h.blur(); finish([item]); await env.ready();
  assert.equal(modal(env), null);
  fetchResult = Promise.resolve([item]);
  env.h.focus(); await env.ready();
  pressModal(env, 'Dismiss'); await env.ready();
  assert.equal(modal(env), null);
  env.setUser({ ...user, id: 'second' }); await env.ready();
  assert.match(text(modal(env)), /Fuel price update shared/);
});

test('Home refreshes the lead news story while focused and clears its timer on blur', async () => {
  let latest = story('initial', 2);
  const env = setup({ platform: 'web', fetchNews: async () => [latest] });
  await env.ready();
  assert.match(text(newsSection(env)), /Fuel price update initial/);
  latest = story('newest', 1);
  assert.equal(env.newsTimers.size, 1);
  env.newsTimers.forEach(refresh => refresh());
  await env.ready();
  assert.match(text(newsSection(env)), /Fuel price update newest/);
  env.h.unmount();
  assert.equal(env.newsTimers.size, 0);
});
