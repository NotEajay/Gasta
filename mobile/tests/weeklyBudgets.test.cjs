const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('../node_modules/typescript');
const { harness, find } = require('./componentHarness.cjs');
const root = path.join(__dirname, '..');
function load(file, mocks = {}) {
  mocks = { '@/lib/budgetAlertEvents': { notifyBudgetChange() {} }, ...mocks };
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports, Date, require: name => {
    if (!(name in mocks)) throw Error(`Missing mock ${name}`);
    return mocks[name];
  } });
  return exports;
}
const periods = load('lib/budgetPeriod.ts');
const format = load('lib/format.ts');
const insights = load('lib/budgetInsights.ts', { '@/lib/format': format });
const selected = load('lib/selectedTripFuelCost.ts');
const budgets = load('lib/services/budgets.ts', {
  '@/lib/selectedTripFuelCost': selected,
  '@/lib/supabase': { supabase: {} }, '@/lib/services/refillAllocations': {},
});
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : node && typeof node === 'object' ? text(node.props?.children) : '';

test('weeks use Monday–Sunday UTC dates, including Sunday evening in Manila and year/leap rollover', () => {
  assert.equal(periods.weekStartFor(new Date('2026-11-30T00:00:00+08:00')), '2026-11-23');
  assert.equal(periods.weekStartFor(new Date('2026-11-30T00:00:00Z')), '2026-11-30');
  assert.equal(periods.weekStartFor(new Date('2027-01-01T12:00:00Z')), '2026-12-28');
  assert.equal(periods.shiftWeek('2026-12-28', 1), '2027-01-04');
  assert.equal(periods.shiftWeek('2024-02-26', 1), '2024-03-04');
  assert(periods.weekLabel('2026-12-28').includes('2027'));
  for (const value of ['2026-11-31', '2026-11-29', '2026-02-30', 'abc', '2026-11-30T00:00Z']) assert.equal(periods.validWeekStart(value), false);
});
test('past and future weeks have no pacing; Sunday is the last day', () => {
  assert.equal(periods.weeklyTimeContext('2026-11-30', new Date('2026-12-06T23:59Z')).daysRemaining, 0);
  assert.equal(periods.weeklyTimeContext('2026-11-30', new Date('2026-12-07T00:00Z')).kind, 'past');
  assert.equal(periods.weeklyTimeContext('2026-11-30', new Date('2026-11-29T23:59Z')).kind, 'future');
});

function api({ fail = false, noTotal = false, spend = 320, stored = true } = {}) {
  const calls = [];
  const budget = stored ? { id: 'weekly', user_id: 'me', week_start: '2026-11-30', limit_amount: 400, alert_threshold_percent: 80 } : null;
  const client = { from: table => {
    calls.push({ table }); const query = {};
    for (const method of ['select', 'eq', 'delete', 'upsert', 'order', 'limit', 'gte', 'lte']) query[method] = (...args) => { calls.push({ method, args }); return query; };
    query.maybeSingle = query.single = async () => ({ data: budget, error: fail ? { message: 'private details' } : null });
    query.then = (ok, bad) => Promise.resolve({ data: budget ? [budget] : [], error: fail ? { message: 'private' } : null }).then(ok,bad);
    return query;
  }, rpc: async (name, args) => {
    calls.push({ name, args });
    return { error: fail ? { code: '42883', message: 'private' } : null, data: noTotal ? [] : [{
      row_kind: 'total', actual_spend: spend, relevant_refill_count: 1,
      logged_trip_count: 2, logged_distance_km: 25, estimated_trip_cost: 9999,
    }] };
  } };
  const analytics = load('lib/services/budgetAnalytics.ts', { '@/lib/supabase': { supabase: client } });
  const service = load('lib/services/weeklyBudgets.ts', {
    '@/lib/budgetPeriod': periods, '@/lib/supabase': { supabase: client },
    '@/lib/services/budgets': budgets, '@/lib/services/budgetAnalytics': analytics,
  });
  return { ...service, calls, budget };
}
test('weekly overview uses only accepted spending for status, without adding trip estimates', async () => {
  const env = api(); const { overview, analytics } = await env.getWeeklyBudgetOverview('me', '2026-11-30');
  assert.equal(overview.actualRefillSpend, 320); assert.equal(overview.remaining, 80);
  assert.equal(overview.status, 'warning'); assert.equal(overview.estimatedTripFuelCost, 9999);
  assert.equal(analytics.loggedTripCount, 2);
  const rpc = env.calls.find(c => c.name); assert.equal(rpc.name, 'weekly_budget_analytics');
  assert.deepEqual(Object.keys(rpc.args), ['p_week_start']);
  assert(env.calls.filter(c => c.table).every(c => c.table === 'weekly_fuel_budgets'));
});
test('weekly budgets distinguish real zero, no budget, over budget, and unavailable data', async () => {
  assert.equal((await api({ spend: 0 }).getWeeklyBudgetOverview('me', '2026-11-30')).overview.actualRefillSpend, 0);
  const noBudget = (await api({ stored: false }).getWeeklyBudgetOverview('me', '2026-11-30')).overview;
  assert.equal(noBudget.status, 'unset'); assert.equal(noBudget.overBy, 0);
  const over = (await api({ spend: 500 }).getWeeklyBudgetOverview('me', '2026-11-30')).overview;
  assert.equal(over.status, 'exceeded'); assert.equal(over.remaining, 0); assert.equal(over.overBy, 100);
  for (const config of [{ fail: true }, { noTotal: true }, { spend: NaN }]) {
    await assert.rejects(api(config).getWeeklyBudgetOverview('me', '2026-11-30'), error => !/private/.test(error.message));
  }
});
test('weekly save and delete use separate records and reject invalid dates/amounts before querying', async () => {
  const env = api();
  for (const extra of [{ weekStart: '2026-11-29' }, { limitAmount: NaN }, { limitAmount: -1 }, { alertThresholdPercent: 1.5 }]) {
    await assert.rejects(env.upsertWeeklyBudget({ userId: 'me', weekStart: '2026-11-30', limitAmount: 100, alertThresholdPercent: 80, ...extra }));
  }
  assert.equal(env.calls.length, 0);
  await env.upsertWeeklyBudget({ userId: 'me', weekStart: '2026-11-30', limitAmount: 100, alertThresholdPercent: 80 });
  const upsert = env.calls.find(c => c.method === 'upsert');
  assert.equal(upsert.args[1].onConflict, 'user_id,week_start');
  assert.equal(upsert.args[0].year, undefined); assert.equal(upsert.args[0].month, undefined);
  await env.deleteWeeklyBudget('weekly');
  assert(env.calls.filter(c => c.table).every(c => c.table === 'weekly_fuel_budgets'));
});

const vehicle = { vehicleId: 'v', label: 'Car', actualSpend: 400, loggedTripCount: 2, loggedDistanceKm: 20,
  relevantRefillCount: 1, refillsWithLitersCount: 0, attributedLiters: null };
const analytics = { vehicles: [vehicle], actualRefillSpend: 400, refillCount: 1, loggedTripCount: 2, loggedDistanceKm: 20, estimatedTripCost: 100 };
const overview = (id, amount = 1000) => ({ budget: { id, limit_amount: amount, alert_threshold_percent: 80 },
  actualRefillSpend: 400, limitAmount: amount, thresholdPercent: 80, remaining: amount - 400,
  overBy: 0, progress: 400 / amount, status: 'ok', actualUnavailable: false, estimatedTripFuelCost: 100 });
function screen(options = {}) {
  const monthlySaves = [], weeklySaves = [], deletes = [], alerts = [], reads = [];
  let user = { id: 'me' }; const params = options.params ?? {};
  const theme = load('constants/Theme.ts');
  const monthly = () => { reads.push('monthly'); return options.monthly ? options.monthly() : Promise.resolve(overview('monthly')); };
  const weekly = (...args) => { reads.push(args); return options.weekly ? options.weekly(...args) : Promise.resolve({ overview: overview('weekly', 500), analytics }); };
  const h = harness(path.join(root, 'app/(tabs)/budget.tsx'), {
    'expo-router': { useLocalSearchParams: () => params, useRouter: () => ({ push() {} }) },
    'react-native': { Alert: { alert: (...args) => alerts.push(args) } },
    '@/constants/Theme': theme, '@/lib/format': format, '@/lib/budgetPeriod': periods,
    '@/lib/fuelInsights': { parseInsightPeriod: (y,m) => y && m ? { year: Number(y), month: Number(m) } : null },
    '@/lib/budgetInsights': insights,
    '@/context/AuthProvider': { useAuth: () => ({ user, loading: false }) },
    '@/context/TabBarVisibility': { useTabBarScrollHandler: () => () => {} },
    '@/lib/supabase': { isSupabaseConfigured: true },
    '@/lib/services/budgets': { ...budgets, getMonthlyBudgetOverview: monthly,
      fetchMonthBudgetSummaries: async () => options.months ?? [],
      upsertBudget: async value => monthlySaves.push(value), deleteBudget: async id => deletes.push(['monthly', id]),
    },
    '@/lib/services/weeklyBudgets': { getWeeklyBudgetOverview: weekly, fetchWeekBudgetSummaries: async () => options.weeks ?? [],
      upsertWeeklyBudget: async value => { weeklySaves.push(value); if (options.save) return options.save(value); },
      deleteWeeklyBudget: async id => { deletes.push(['weekly', id]); if (options.remove) return options.remove(); },
    },
    '@/lib/services/budgetAnalytics': { fetchMonthlyBudgetAnalytics: async () => { if (options.analytics) return options.analytics(); return analytics; },
      unassignedLoggedTravel: () => ({ tripCount: 0, distanceKm: 0 }), describeLiters: () => ({ kind: 'none' }),
    },
    '@/lib/services/refillAllocations': { fetchMyPendingAllocations: async () => [] },
  }, options.platform ?? 'ios', { Error });
  const frequency = () => find(h.tree, n => n.props?.options?.some(o => o.value === 'weekly'));
  const view = () => find(h.tree, n => n.props?.options?.some(o => o.value === 'history'));
  const button = label => find(h.tree, n => n.props?.label === label || n.props?.accessibilityLabel === label);
  return { h, reads, monthlySaves, weeklySaves, deletes, alerts, params, button, frequency, view, setUser: value => { user = value; },
    async mount() { await h.flush({}); }, async weekly() { frequency().props.onChange('weekly'); await h.flush(); },
  };
}
test('screen defaults to monthly, retains monthly save contract, and switches weekly amounts and labels', async () => {
  const s = screen(); await s.mount(); assert.equal(s.frequency().props.value, 'monthly');
  assert(text(s.h.tree).includes('Spent this month'));
  s.button("Edit this month's budget").props.onPress(); await s.h.flush();
  await s.button('Save budget').props.onPress(); await s.h.flush();
  assert.equal(s.monthlySaves.length, 1); assert.equal(s.weeklySaves.length, 0);
  await s.weekly(); assert(text(s.h.tree).includes('Spent this week'));
  assert(text(s.h.tree).includes('Monday–Sunday')); assert(text(s.h.tree).includes('Travel this week'));
  assert(!text(s.h.tree).includes("this month's budget"));
  s.button("Edit this week's budget").props.onPress(); await s.h.flush();
  const input = s.button('Weekly budget (₱)'); assert(input); input.props.onChangeText('750'); await s.h.flush();
  await s.button('Save budget').props.onPress(); await s.h.flush();
  assert.equal(s.weeklySaves.length, 1); assert.equal(s.weeklySaves[0].limitAmount, 750);
  assert(periods.validWeekStart(s.weeklySaves[0].weekStart));
  s.frequency().props.onChange('monthly'); await s.h.flush();
  assert(text(s.h.tree).includes('Spent this month')); s.h.unmount();
});
test('weekly removal requires confirmation, targets only the weekly record, and does not delete refills', async () => {
  const s = screen(); await s.mount(); await s.weekly();
  s.button("Edit this week's budget").props.onPress(); await s.h.flush();
  s.button('Remove budget').props.onPress();
  assert.equal(s.deletes.length, 0);
  await s.alerts[0][2].find(b => b.text === 'Remove').onPress(); await s.h.flush();
  assert.deepEqual(s.deletes, [['weekly', 'weekly']]); s.h.unmount();
});
test('weekly week navigation changes period by seven days and monthly history keeps its original drill-down', async () => {
  const s = screen(); await s.mount(); await s.weekly();
  const first = s.reads.at(-1)[1]; s.button('Previous week').props.onPress(); await s.h.flush();
  assert.equal(s.reads.at(-1)[1], periods.shiftWeek(first, -1));
  s.button('Next week').props.onPress(); await s.h.flush(); assert.equal(s.reads.at(-1)[1], first);
  s.view().props.onChange('history'); await s.h.flush();
  const panel = find(s.h.tree, n => n.props?.mode === 'history'); assert(panel);
  panel.props.onSelectMonth(2026, 9); await s.h.flush();
  assert.equal(s.frequency().props.value, 'monthly'); assert(text(s.h.tree).includes('September 2026'));
  s.h.unmount();
});
test('late monthly requests cannot overwrite a newer weekly selection', async () => {
  const old = deferred(); const s = screen({ monthly: () => old.promise }); await s.mount();
  await s.weekly(); assert(text(s.h.tree).includes('Spent this week'));
  old.resolve(overview('monthly', 999999)); await s.h.flush();
  assert(text(s.h.tree).includes('Spent this week')); assert(!text(s.h.tree).includes('999,999'));
  s.h.unmount();
});
test('missing weekly backend shows an unavailable state and disables editing, without a fabricated zero spend', async () => {
  const s = screen({ weekly: async () => { throw Error('Weekly budgets are unavailable. Please try again later.'); } });
  await s.mount(); await s.weekly();
  assert(text(s.h.tree).includes('Unable to load your weekly budget'));
  assert.equal(s.button("Edit this week's budget").props.disabled, true);
  assert(find(s.h.tree, n => n.props?.children === '—')); s.h.unmount();
});
test('weekly save failures preserve input and permit retry; simultaneous taps cannot double save', async () => {
  const pending = deferred(); const s = screen({ save: () => pending.promise }); await s.mount(); await s.weekly();
  s.button("Edit this week's budget").props.onPress(); await s.h.flush();
  s.button('Weekly budget (₱)').props.onChangeText('650'); await s.h.flush();
  const save = s.button('Save budget').props.onPress;
  const first = save(); const second = save();
  s.frequency().props.onChange('monthly'); await s.h.flush();
  assert.equal(s.frequency().props.value, 'weekly'); assert.equal(s.weeklySaves.length, 1);
  pending.reject(Error('Please try again.')); await Promise.all([first,second]); await s.h.flush();
  assert.equal(s.button('Weekly budget (₱)').props.value, '650');
  assert(find(s.h.tree, n => n.type === 'Modal' && n.props.visible));
  assert.equal(s.button('Save budget').props.disabled, false); s.h.unmount();
});
test('insight wording follows weekly selection while monthly defaults are preserved', () => {
  const input = { analytics, actualSpend: 400, estimatedTripCost: 100, budgetUsedPercent: 80, daysRemaining: 0 };
  const month = insights.buildBudgetInsights(input).map(i => i.text).join(' ');
  const week = insights.buildBudgetInsights({ ...input, periodLabel: 'week' }).map(i => i.text).join(' ');
  assert(month.includes("this month's budget")); assert(week.includes("this week's budget"));
  assert(week.includes('last day of the week')); assert(!week.includes('month'));
});

const editor = s => find(s.h.tree, node => node.type === 'Modal' && node.props.visible);
const editorPeriod = s => find(editor(s), node => node.props?.options?.some(option => option.value === 'weekly'));
test('budget editor offers both periods, loads their separate limits, and saves the selected period', async () => {
  const s = screen(); await s.mount();
  s.button("Edit this month's budget").props.onPress(); await s.h.flush();
  assert.equal(editorPeriod(s).props.value, 'monthly');
  assert.equal(s.button('Monthly budget (₱)').props.value, '1000');
  editorPeriod(s).props.onChange('weekly'); await s.h.flush();
  assert(editor(s)); assert.equal(editorPeriod(s).props.value, 'weekly');
  assert.equal(s.button('Weekly budget (₱)').props.value, '500');
  s.button('Weekly budget (₱)').props.onChangeText('700'); await s.h.flush();
  editorPeriod(s).props.onChange('weekly'); await s.h.flush();
  assert.equal(s.button('Weekly budget (₱)').props.value, '700');
  await s.button('Save budget').props.onPress(); await s.h.flush();
  assert.equal(s.weeklySaves.length, 1); assert.equal(s.weeklySaves[0].limitAmount, 700);
  assert.equal(s.monthlySaves.length, 0);
  s.button("Edit this week's budget").props.onPress(); await s.h.flush();
  editorPeriod(s).props.onChange('monthly'); await s.h.flush();
  assert.equal(s.button('Monthly budget (₱)').props.value, '1000');
  await s.button('Save budget').props.onPress(); await s.h.flush();
  assert.equal(s.monthlySaves.length, 1); assert.equal(s.monthlySaves[0].limitAmount, 1000);
  assert.equal(s.weeklySaves.length, 1); s.h.unmount();
});
test('changing the period in the editor blocks stale saves and removal until the target budget loads', async () => {
  const pending = deferred(); const s = screen({ weekly: () => pending.promise }); await s.mount();
  s.button("Edit this month's budget").props.onPress(); await s.h.flush();
  const staleSave = s.button('Save budget').props.onPress;
  editorPeriod(s).props.onChange('weekly');
  await staleSave(); await s.h.flush();
  assert.equal(s.monthlySaves.length, 0); assert.equal(s.weeklySaves.length, 0);
  assert(editor(s)); assert.equal(s.button('Save budget').props.disabled, true);
  assert.equal(s.button('Weekly budget (₱)').props.editable, false);
  assert.equal(s.button('Remove budget'), null);
  pending.resolve({ overview: overview('weekly', 550), analytics }); await s.h.flush();
  assert.equal(s.button('Weekly budget (₱)').props.value, '550');
  assert.equal(s.button('Weekly budget (₱)').props.editable, true);
  assert.equal(s.button('Save budget').props.disabled, false); s.h.unmount();
});
test('failed editor period load can recover to monthly without closing or changing existing budgets', async () => {
  const s = screen({ weekly: async () => { throw Error('Weekly budgets are unavailable.'); } }); await s.mount();
  s.button("Edit this month's budget").props.onPress(); await s.h.flush();
  editorPeriod(s).props.onChange('weekly'); await s.h.flush();
  assert(editor(s)); assert(s.button('Retry budget')); assert.equal(s.button('Save budget').props.disabled, true);
  editorPeriod(s).props.onChange('monthly'); await s.h.flush();
  assert(editor(s)); assert.equal(s.button('Monthly budget (₱)').props.value, '1000');
  assert.equal(s.button('Save budget').props.disabled, false);
  s.button('Close budget editor').props.onPress(); await s.h.flush();
  assert.equal(s.weeklySaves.length, 0); assert.equal(s.monthlySaves.length, 0); s.h.unmount();
});

test('history keeps the selected frequency and week drill-down uses the exact selected week', async () => {
  const s = screen(); await s.mount(); await s.weekly();
  const selected = s.reads.at(-1)[1]; s.view().props.onChange('history'); await s.h.flush();
  let panel = find(s.h.tree, n => n.props?.mode === 'history');
  assert.equal(panel.props.frequency, 'weekly'); assert.equal(panel.props.weekStart, selected);
  s.frequency().props.onChange('monthly'); await s.h.flush();
  panel = find(s.h.tree, n => n.props?.mode === 'history'); assert.equal(panel.props.frequency, 'monthly');
  s.frequency().props.onChange('weekly'); await s.h.flush();
  panel = find(s.h.tree, n => n.props?.mode === 'history');
  panel.props.onSelectWeek(periods.shiftWeek(selected, -1)); await s.h.flush();
  assert.equal(s.frequency().props.value, 'weekly'); assert.equal(s.view().props.value, 'overview');
  assert(text(s.h.tree).includes('Spent in selected week')); assert(text(s.h.tree).includes('Week completed'));
  s.h.unmount();
});
test('canceling an editor period change restores the original dashboard without changing either budget', async () => {
  const s = screen(); await s.mount();
  s.button("Edit this month's budget").props.onPress(); await s.h.flush();
  editorPeriod(s).props.onChange('weekly'); await s.h.flush();
  s.button('Weekly budget (₱)').props.onChangeText('950'); await s.h.flush();
  s.button('Close budget editor').props.onPress(); await s.h.flush();
  assert.equal(s.frequency().props.value, 'monthly'); assert(text(s.h.tree).includes('Spent this month'));
  assert.equal(s.weeklySaves.length, 0); assert.equal(s.monthlySaves.length, 0);
  s.button("Edit this month's budget").props.onPress(); await s.h.flush();
  assert.equal(s.button('Monthly budget (₱)').props.value, '1000'); s.h.unmount();
});
test('over-limit spending shows the real percentage and exact-limit spending says Budget reached', async () => {
  const s = screen({ weekly: async () => ({ overview: { ...overview('weekly', 200), overBy: 200, status: 'exceeded' }, analytics }) });
  await s.mount(); await s.weekly();
  assert(text(s.h.tree).includes('200%')); assert(text(s.h.tree).includes('Over budget'));
  s.h.unmount();
  const exact = screen({ weekly: async () => ({ overview: { ...overview('weekly', 400), status: 'exceeded' }, analytics }) });
  await exact.mount(); await exact.weekly(); assert(text(exact.h.tree).includes('Budget reached')); exact.h.unmount();
});
test('saved alert thresholds control insight tone; multiple trip-only vehicles are counted honestly', () => {
  const input = { analytics, actualSpend: 400, estimatedTripCost: 100, budgetUsedPercent: 85, daysRemaining: 4, alertThresholdPercent: 90 };
  assert.equal(insights.buildBudgetInsights(input).find(i => i.key === 'pace').tone, 'info');
  assert.equal(insights.buildBudgetInsights({ ...input, alertThresholdPercent: 60 }).find(i => i.key === 'pace').tone, 'caution');
  const rows = [{ ...vehicle, actualSpend: 0, loggedTripCount: 2 }, { ...vehicle, vehicleId: 'v2', label: 'Van', actualSpend: 0, loggedTripCount: 3 }];
  const note = insights.buildBudgetInsights({ ...input, analytics: { ...analytics, vehicles: rows }, actualSpend: 0 }).find(i => i.key === 'no-responsibility');
  assert.match(note.text, /2 vehicles have 5 logged trips/);
});
test('monthly time context uses UTC and correctly distinguishes leap-month, past, and future periods', () => {
  assert.equal(periods.monthlyTimeContext(2024, 2, new Date('2024-02-28T23:59Z')).daysRemaining, 1);
  assert.equal(periods.monthlyTimeContext(2026, 11, new Date('2026-12-01T00:01+08:00')).kind, 'current');
  assert.equal(periods.monthlyTimeContext(2026, 10, new Date('2026-11-30T12:00Z')).kind, 'past');
  assert.equal(periods.monthlyTimeContext(2026, 12, new Date('2026-11-30T12:00Z')).kind, 'future');
});
test('failed optional analytics and failed other-budget reads are unavailable instead of real zeroes', async () => {
  const s = screen({ analytics: async () => { throw Error('private'); }, months: [{ year: 2025, month: 12, limitAmount: 1000, actualRefillSpend: null, status: null }] });
  await s.mount(); assert(text(s.h.tree).includes('Unavailable / ₱1,000'));
  assert(text(s.h.tree).includes('Per-vehicle breakdown is unavailable'));
  assert(!text(s.h.tree).includes('private')); s.h.unmount();
});
test('save feedback remains visible after closing, while refresh failure does not imply the write failed', async () => {
  let calls = 0;
  const s = screen({ weekly: async () => { if (++calls > 1) throw Error('private'); return { overview: overview('weekly',500), analytics }; } });
  await s.mount(); await s.weekly();
  s.button("Edit this week's budget").props.onPress(); await s.h.flush();
  await s.button('Save budget').props.onPress(); await s.h.flush();
  assert.equal(s.weeklySaves.length, 1); assert.equal(editor(s), null);
  assert(text(s.h.tree).includes('saved. Refresh to reload spending.'));
  assert(text(s.h.tree).includes('Unable to load your weekly budget')); s.h.unmount();
});
test('web removal confirms, preserves accepted spending, and closes the editor after success', async () => {
  const s = screen({ platform: 'web' }); await s.mount(); await s.weekly();
  s.button("Edit this week's budget").props.onPress(); await s.h.flush();
  s.button('Remove budget').props.onPress(); await s.h.flush();
  assert.equal(s.deletes.length,0); assert(s.button('Confirm removal')); assert.equal(s.button('Save budget').props.disabled,true);
  s.button('Keep budget').props.onPress(); await s.h.flush(); assert.equal(s.deletes.length,0);
  s.button('Remove budget').props.onPress(); await s.h.flush();
  await s.button('Confirm removal').props.onPress(); await s.h.flush();
  assert.deepEqual(s.deletes,[['weekly','weekly']]); assert.equal(editor(s),null);
  assert(text(s.h.tree).includes('removed. Refill history is kept.')); s.h.unmount();
});
test('late native confirmation cannot remove a budget after its period changes, and duplicate confirms do not double-delete', async () => {
  const pending = deferred(); const s = screen({ remove: () => pending.promise }); await s.mount(); await s.weekly();
  s.button("Edit this week's budget").props.onPress(); await s.h.flush(); s.button('Remove budget').props.onPress();
  const stale = s.alerts[0][2].find(b=>b.text==='Remove').onPress;
  editorPeriod(s).props.onChange('monthly'); await s.h.flush(); await stale(); assert.equal(s.deletes.length,0);
  editorPeriod(s).props.onChange('weekly'); await s.h.flush(); s.button('Remove budget').props.onPress();
  const remove = s.alerts[1][2].find(b=>b.text==='Remove').onPress; const first=remove(), second=remove();
  await s.h.flush(); assert.equal(s.deletes.length,1); assert.equal(s.button('Saving…').props.disabled,true);
  pending.resolve(); await Promise.all([first,second]); await s.h.flush(); assert.equal(editor(s),null); s.h.unmount();
});
test('an account switch clears editor drafts and prevents late saves from appearing under the new account', async () => {
  const pending = deferred(); const s = screen({ save: () => pending.promise }); await s.mount(); await s.weekly();
  s.button("Edit this week's budget").props.onPress(); await s.h.flush(); const saving=s.button('Save budget').props.onPress();
  s.setUser({id:'someone-else'}); await s.h.flush(); assert.equal(editor(s),null);
  pending.resolve(); await saving; await s.h.flush(); assert(!text(s.h.tree).includes('saved.')); s.h.unmount();
});
test('weekly history deep links preserve their period and legacy monthly links still work', async () => {
  const weekly=screen({params:{view:'history',frequency:'weekly',weekStart:'2026-11-23'}}); await weekly.mount();
  let panel=find(weekly.h.tree,n=>n.props?.mode==='history'); assert.equal(panel.props.frequency,'weekly'); assert.equal(panel.props.weekStart,'2026-11-23'); weekly.h.unmount();
  const monthly=screen({params:{view:'history',year:'2026',month:'9'}}); await monthly.mount();
  panel=find(monthly.h.tree,n=>n.props?.mode==='history'); assert.equal(panel.props.frequency,'monthly'); assert.equal(panel.props.month,9); monthly.h.unmount();
});

function monthlyApi({actual=400,failActual=false,stored=true}={}){
  const calls=[]; const row={id:'monthly',year:2026,month:11,limit_amount:1000,alert_threshold_percent:80};
  const supabase={from:table=>{const q={};calls.push({table});
    for(const method of ['select','eq','order','gte','lt','upsert'])q[method]=(...args)=>{calls.push({method,args});return q;};
    const data=table==='fuel_budgets'?(stored?[row]:[]):[{recommended_mode_code:'OWN_VEHICLE',vehicle_id:null,mode_evaluations:[{modeCode:'OWN_VEHICLE',raw:{fuelCost:105.5}},{modeCode:'JEEPNEY',raw:{fuelCost:999}}]}];
    q.single=async()=>({data:row,error:null});q.then=(ok,bad)=>Promise.resolve({data,error:null}).then(ok,bad);return q;}};
  const service=load('lib/services/budgets.ts',{'@/lib/selectedTripFuelCost':selected,'@/lib/supabase':{supabase},'@/lib/services/refillAllocations':{fetchMyAcceptedRefillTotal:async()=>{if(failActual)throw Error('private');return actual;}}});
  return{...service,calls};
}
test('monthly estimates use half-open UTC month boundaries and preserve the own-vehicle estimate only',async()=>{
  const env=monthlyApi();assert.equal(await env.estimateMonthlyFuelSpend('me',2026,11),105.5);
  assert.equal(env.calls.find(c=>c.method==='gte').args[1],'2026-11-01T00:00:00.000Z');
  assert.equal(env.calls.find(c=>c.method==='lt').args[1],'2026-12-01T00:00:00.000Z');
});
test('monthly overview and other-month summaries preserve real zeroes and mark read failures as unavailable',async()=>{
  const zero=await monthlyApi({actual:0}).getMonthlyBudgetOverview('me',2026,11);assert.equal(zero.actualRefillSpend,0);
  const unset=await monthlyApi({stored:false}).getMonthlyBudgetOverview('me',2026,11);assert.equal(unset.status,'unset');assert.equal(unset.overBy,0);
  for(const config of [{failActual:true},{actual:NaN}]){
    const env=monthlyApi(config);await assert.rejects(env.getMonthlyBudgetOverview('me',2026,11),e=>e.name==='ActualSpendUnavailableError');
    const [summary]=await env.fetchMonthBudgetSummaries('me',2026,11);assert.equal(summary.actualRefillSpend,null);assert.equal(summary.status,null);
  }
});
test('monthly save preserves its original conflict key and validates schema bounds before sending a write',async()=>{
  const env=monthlyApi(), input={userId:'me',year:2026,month:11,limitAmount:500,alertThresholdPercent:80};
  for(const extra of [{year:2101},{month:13},{limitAmount:NaN},{alertThresholdPercent:100.5}])await assert.rejects(env.upsertBudget({...input,...extra}));
  assert.equal(env.calls.length,0);await env.upsertBudget(input);
  assert.equal(env.calls.find(c=>c.method==='upsert').args[1].onConflict,'user_id,year,month');
});
