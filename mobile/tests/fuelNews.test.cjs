const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../node_modules/typescript');

const file = path.resolve(__dirname, '../lib/services/fuelNews.ts');
const source = fs.readFileSync(file, 'utf8');

function article(overrides = {}) {
  return {
    id: 'article-a',
    source_key: 'philstar_business',
    canonical_url: 'https://www.philstar.com/business/a',
    headline: 'Fuel price hike announced',
    published_at: '2026-11-16T08:00:00Z',
    fetched_at: '2026-11-16T08:05:00Z',
    is_feed_visible: true,
    ...overrides,
  };
}

function loadService({ data = [], error = null } = {}) {
  const calls = [];
  const result = Promise.resolve({ data, error });
  const query = {
    select(value) { calls.push(['select', value]); return this; },
    in(column, values) { calls.push(['in', column, values]); return this; },
    eq(column, value) { calls.push(['eq', column, value]); return this; },
    order(column, options) { calls.push(['order', column, options]); return this; },
    limit(value) { calls.push(['limit', value]); return result; },
  };
  const supabase = {
    from(table) { calls.push(['from', table]); return query; },
  };
  const exportsObject = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports: exportsObject,
    require(name) {
      if (name === '@/lib/supabase') return { supabase };
      throw new Error(`Unexpected import: ${name}`);
    },
    URL,
    Date,
    Math,
    Number,
  });
  return { news: exportsObject, calls };
}

function comparable(value) {
  return JSON.parse(JSON.stringify(value));
}

test('safe links accept only credential-free HTTPS publisher URLs', () => {
  const { news } = loadService();
  assert.equal(news.safeHttpsUrl('https://example.com/report?id=1'), 'https://example.com/report?id=1');
  assert.equal(news.safeHttpsUrl('http://example.com/report'), null);
  assert.equal(news.safeHttpsUrl('javascript:alert(1)'), null);
  assert.equal(news.safeHttpsUrl('https://user:pass@example.com/report'), null);
  assert.equal(news.safeHttpsUrl('not a url'), null);
});

test('lead selection chooses the newest visible Philippine Star article with a safe URL', () => {
  const { news } = loadService();
  const lead = news.selectNewestVisibleArticle([
    { article: article({ id: 'old', headline: 'Older diesel rollback report', published_at: '2026-11-15T08:00:00Z' }) },
    { article: article({ id: 'hidden', headline: 'Hidden fuel price hike report', published_at: '2026-11-17T08:00:00Z', is_feed_visible: false }) },
    { article: article({ id: 'unsafe', headline: 'Unsafe fuel price hike report', published_at: '2026-11-16T10:00:00Z', canonical_url: 'http://www.philstar.com/unsafe' }) },
    { article: article({ id: 'other', source_key: 'gma_money', published_at: '2026-11-17T12:00:00Z', canonical_url: 'https://www.gmanetwork.com/news/story/' }) },
<<<<<<< Updated upstream
    { article: [article({ id: 'new', headline: 'Newest fuel price hike announced', published_at: '2026-11-16T09:00:00Z' })] },
=======
    { article: [article({ id: 'new', source_key: 'philstar_headlines', headline: 'Newest usable', published_at: '2026-11-16T09:00:00Z' })] },
>>>>>>> Stashed changes
  ]);
  assert.equal(lead.id, 'new');
  assert.equal(lead.headline, 'Newest fuel price hike announced');
});

test('Home fetches a bounded list with the lead article’s thumbnail and event direction', async () => {
  const rows = Array.from({ length: 4 }, (_, index) => ({
    id: `event-${index + 1}`,
    direction: index === 0 ? 'rollback' : 'hike',
    fuel_news_event_articles: [{
      article: article({
        id: `article-${index + 1}`,
        headline: `Fuel price hike ${index + 1}`,
        canonical_url: `https://www.philstar.com/business/${index + 1}`,
        image_url: index === 0 ? 'https://www.philstar.com/thumbnail.jpg?w=640' : 'http://www.philstar.com/insecure.jpg',
      }),
    }],
  }));
  rows[0].fuel_news_event_articles.push({ article: article({
    id: 'older-article',
    published_at: '2026-11-14T08:00:00Z',
    image_url: 'https://old.example/alternate.jpg',
  }) });
  const { news, calls } = loadService({ data: rows });
  const result = await news.fetchFuelNewsPreview();

  assert.deepEqual(comparable(result), rows.map((row, index) => ({
    id: row.id,
    headline: `Fuel price hike ${index + 1}`,
    publisher: 'The Philippine Star',
    canonicalUrl: `https://www.philstar.com/business/${index + 1}`,
    publishedAt: '2026-11-16T08:00:00Z',
    imageUrl: index === 0 ? 'https://www.philstar.com/thumbnail.jpg?w=640' : null,
    isRollback: index === 0,
  })));
  assert.deepEqual(comparable(calls.filter(([kind]) => kind === 'order')), [
    ['order', 'published_at', { ascending: false, nullsFirst: false }],
    ['order', 'last_seen_at', { ascending: false }],
    ['order', 'id', { ascending: false }],
  ]);
  assert.deepEqual(comparable(calls.find(([kind]) => kind === 'limit')), ['limit', 12]);

  const select = calls.find(([kind]) => kind === 'select')[1];
  assert.match(select, /fuel_news_event_articles!inner\s*\(/);
  assert.match(select, /article:fuel_news_articles!inner\s*\(/);
  assert.match(select, /image_url:parse_result->>image_url/);
  assert.deepEqual(comparable(calls.slice(2, 4)), [
    ['in', 'fuel_news_event_articles.article.source_key', ['philstar_business', 'philstar_headlines']],
    ['eq', 'fuel_news_event_articles.article.is_feed_visible', true],
  ]);
  for (const field of ['id', 'direction', 'headline', 'source_key', 'canonical_url', 'published_at', 'fetched_at', 'is_feed_visible']) {
    assert(select.includes(field));
  }
  for (const forbidden of ['excerpt', 'summary', 'adjustments', 'source_state', 'confidence', 'parse_status']) {
    assert(!select.includes(forbidden));
  }
});

test('Home skips other outlets and events with no usable Philippine Star link', async () => {
  const otherOutlet = { article: article({ source_key: 'inquirer_business', canonical_url: 'https://business.inquirer.net/report' }) };
  const rows = [
    { id: 'other-outlet', fuel_news_event_articles: [otherOutlet] },
    { id: 'unsafe', fuel_news_event_articles: [otherOutlet, { article: article({ canonical_url: 'http://www.philstar.com/no' }) }] },
    { id: 'hidden', fuel_news_event_articles: [otherOutlet, { article: article({ is_feed_visible: false }) }] },
    ...Array.from({ length: 4 }, (_, index) => ({
      id: `good-${index + 1}`,
      fuel_news_event_articles: [{ article: article({
        id: `good-article-${index + 1}`,
        headline: `Diesel rollback ${index + 1}`,
        canonical_url: `https://publisher.example/good-${index + 1}`,
      }) }],
    })),
  ];
  const loaded = loadService({ data: rows });
  assert.deepEqual(
    comparable(await loaded.news.fetchFuelNewsPreview()).map((item) => item.id),
    ['good-1', 'good-2', 'good-3', 'good-4'],
  );
});

test('Home preview drops events without a visible safe article and propagates query failures', async () => {
  const rows = [
    { id: 'unsafe', fuel_news_event_articles: [{ article: article({ canonical_url: 'http://publisher.example/no' }) }] },
    { id: 'hidden', fuel_news_event_articles: [{ article: article({ is_feed_visible: false }) }] },
    { id: 'good', fuel_news_event_articles: [{ article: article({ headline: 'Diesel rollback announced' }) }] },
  ];
  const loaded = loadService({ data: rows });
  assert.deepEqual(comparable(await loaded.news.fetchFuelNewsPreview()), [{
    id: 'good',
    headline: 'Diesel rollback announced',
    publisher: 'The Philippine Star',
    canonicalUrl: 'https://www.philstar.com/business/a',
    publishedAt: '2026-11-16T08:00:00Z',
    imageUrl: null,
    isRollback: false,
  }]);

  const failure = new Error('fuel_news_events is missing');
  const failed = loadService({ error: failure });
  await assert.rejects(failed.news.fetchFuelNewsPreview(), /missing/);
});

test('service exposes one Home API and no feed, detail, health, or pagination exports', () => {
  const { news } = loadService();
  const publicApi = Object.keys(news).sort();
  assert.deepEqual(publicApi, [
    'fetchFuelNewsPreview',
    'safeHttpsUrl',
    'selectNewestVisibleArticle',
  ]);
  for (const stale of ['fetchFuelNewsPage', 'fetchFuelNewsDetail', 'fetchFuelNewsSourceState', 'FUEL_NEWS_PAGE_SIZE']) {
    assert.equal(news[stale], undefined);
  }
});

test('Home ranks events by the date of their displayed Philippine Star article', async () => {
  const { news } = loadService({ data: [
    { id: 'older-lead', fuel_news_event_articles: [{ article: article({ published_at: '2026-11-14T08:00:00Z' }) }] },
    { id: 'newer-lead', fuel_news_event_articles: [{ article: article({ published_at: '2026-11-16T08:00:00Z' }) }] },
  ] });
  assert.deepEqual(comparable(await news.fetchFuelNewsPreview()).map(item => item.id), ['newer-lead', 'older-lead']);
});

const topicCases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/fuel-news-topics.json'), 'utf8'));
for (const sample of topicCases) test(`Home topic filter: ${sample.headline}`, async () => {
  // Deliberately tag every historical row as a hike: stale metadata must not
  // admit an unrelated headline, and missing amounts must not hide a real forecast.
  const { news } = loadService({ data: [{ id: 'topic', direction: 'hike',
    fuel_news_event_articles: [{ article: article({ headline: sample.headline }) }] }] });
  assert.equal((await news.fetchFuelNewsPreview()).length, sample.expected ? 1 : 0);
});
test('an irrelevant newer article cannot displace a qualifying linked hike/rollback report', async () => {
  const { news } = loadService({ data: [{ id: 'mixed-links', direction: 'rollback', fuel_news_event_articles: [
    { article: article({ id:'bad', headline:'BSP considers interest rate hike', published_at:'2026-12-02T10:00:00Z' }) },
    { article: article({ id:'good', headline:'Diesel rollback announced', published_at:'2026-12-01T10:00:00Z' }) },
  ] }] });
  const rows=await news.fetchFuelNewsPreview();assert.equal(rows.length,1);assert.equal(rows[0].headline,'Diesel rollback announced');
});
