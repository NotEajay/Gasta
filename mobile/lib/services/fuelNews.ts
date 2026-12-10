import type { SupabaseClient } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

export interface FuelNewsPreviewItem {
  id: string;
  headline: string;
  publisher: string;
  canonicalUrl: string;
  publishedAt: string | null;
  imageUrl: string | null;
  isRollback: boolean;
}

type ArticleRow = {
  id: string;
  source_key: string;
  canonical_url: string;
  headline: string;
  published_at: string | null;
  fetched_at: string;
  is_feed_visible: boolean;
  image_url: string | null;
};

type EventArticleRow = {
  article: ArticleRow | ArticleRow[] | null;
};

type EventRow = {
  id: string;
  direction: string;
  fuel_news_event_articles: EventArticleRow[] | null;
};

/** Local read-only schema for the one query Home needs. */
interface FuelNewsPreviewDatabase {
  public: {
    Tables: {
      fuel_news_articles: {
        Row: ArticleRow;
        Insert: Partial<ArticleRow>;
        Update: Partial<ArticleRow>;
        Relationships: [];
      };
      fuel_news_events: {
        Row: {
          id: string;
          direction: string;
          published_at: string | null;
          last_seen_at: string;
        };
        Insert: Partial<{
          id: string;
          published_at: string | null;
          last_seen_at: string;
        }>;
        Update: Partial<{
          id: string;
          published_at: string | null;
          last_seen_at: string;
        }>;
        Relationships: [];
      };
      fuel_news_event_articles: {
        Row: { event_id: string; article_id: string };
        Insert: { event_id: string; article_id: string };
        Update: Partial<{ event_id: string; article_id: string }>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

const db = supabase as unknown as SupabaseClient<FuelNewsPreviewDatabase>;
const HOME_NEWS_LIMIT = 12;
const HOME_NEWS_SOURCE_KEYS = ['philstar_business', 'philstar_headlines'];
const HOME_NEWS_PUBLISHER = 'The Philippine Star';

const HOME_NEWS_SELECT = `
  id,
  direction,
  fuel_news_event_articles!inner (
    article:fuel_news_articles!inner (
      id,
      source_key,
      canonical_url,
      headline,
      published_at,
      fetched_at,
      is_feed_visible,
      image_url:parse_result->>image_url
    )
  )
`;

/** Accept only browser-safe publisher URLs; credentials must never reach Home. */
export function safeHttpsUrl(value: string | null): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function articleTime(article: ArticleRow): number {
  for (const value of [article.published_at, article.fetched_at]) {
    if (!value) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return -Infinity;
}

/** Gate old stored articles too: event direction or an excerpt alone is insufficient. */
function isFuelPriceAdjustmentHeadline(headline: string): boolean {
  return headline.split(/[,;:]|\b(?:but|while|despite|amid|as|although|whereas)\b/i).some(isFuelPriceAdjustmentClause);
}

function isFuelPriceAdjustmentClause(headline: string): boolean {
  const movement = /\b(?:rollback(?:s)?|roll(?:ed|s|ing)?\s+back|hike(?:d|s)?|increase(?:d|s)?|decrease(?:d|s)?|rise(?:s|n)?|rose|raise(?:d|s)?|raised|reduce(?:d|s)?|cut(?:s|ting)?|slash(?:ed|es)?|drop(?:ped|s)?|decline(?:d|s)?|fall(?:s|ing)?|fell|lower(?:ed|s)?|ease(?:d|s|ing)?|higher|up|down)\b/i;
  if (!movement.test(headline)) return false;
  const priceContext = /\bprices?\b|\bper\s+lit(?:er|re)\b|\/\s*l(?:it(?:er|re))?\b|₱\s*\d|\bP(?:HP)?\s*\d/i.test(headline);
  if (/\b(?:fuel|pump|gasoline|diesel|kerosene|petrol)\s+prices?\b/i.test(headline)) return true;
  if (/\b(?:gasoline|petrol|diesel)\s+(?:engines?|vehicles?|cars?|trucks?|generators?)\b/i.test(headline)) return false;
  if (/\b(?:gasoline|petrol|diesel|kerosene)\b/i.test(headline)) {
    return priceContext || /\b(?:rollback|roll\s+back|hike|price\s+cut)\b/i.test(headline) || /\b(?:gasoline|petrol|diesel|kerosene)\s+(?:up|down)\b/i.test(headline);
  }
  if (/\boil\s+(?:firms?|companies)\b/i.test(headline) && priceContext) return true;
  return /\boil\s+prices?\b/i.test(headline)
    && !/\b(?:world|global|crude|brent|wti)\b/i.test(headline)
    && /\b(?:rollback|roll\s+back|hike|price\s+cut|pump|per\s+lit(?:er|re)|oil\s+(?:firms?|companies))\b/i.test(headline);
}

/** Choose the newest usable article from the visible links attached to one event. */
export function selectNewestVisibleArticle(
  links: readonly EventArticleRow[] | null | undefined,
): ArticleRow | null {
  let newest: ArticleRow | null = null;

  for (const link of links ?? []) {
    const articles = Array.isArray(link.article) ? link.article : [link.article];
    for (const article of articles) {
      if (
        !article
        || !HOME_NEWS_SOURCE_KEYS.includes(article.source_key)
        || !article.is_feed_visible
        || !article.headline.trim()
        || !isFuelPriceAdjustmentHeadline(article.headline)
        || !safeHttpsUrl(article.canonical_url)
      ) {
        continue;
      }

      if (
        !newest
        || articleTime(article) > articleTime(newest)
        || (articleTime(article) === articleTime(newest) && article.id > newest.id)
      ) {
        newest = article;
      }
    }
  }

  return newest;
}

function mapPreview(row: EventRow): FuelNewsPreviewItem | null {
  const article = selectNewestVisibleArticle(row.fuel_news_event_articles);
  if (!article) return null;

  const canonicalUrl = safeHttpsUrl(article.canonical_url);
  if (!canonicalUrl) return null;

  return {
    id: row.id,
    headline: article.headline.trim(),
    publisher: HOME_NEWS_PUBLISHER,
    canonicalUrl,
    publishedAt: article.published_at,
    imageUrl: safeHttpsUrl(article.image_url),
    isRollback: row.direction === 'rollback',
  };
}

function publishedTime(item: FuelNewsPreviewItem): number {
  const timestamp = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
  return Number.isFinite(timestamp) ? timestamp : -Infinity;
}

/** Fetch recent events and rank them by the publisher article Home will show. */
export async function fetchFuelNewsPreview(): Promise<FuelNewsPreviewItem[]> {
  const { data, error } = await db
    .from('fuel_news_events')
    .select(HOME_NEWS_SELECT)
    .in('fuel_news_event_articles.article.source_key', HOME_NEWS_SOURCE_KEYS)
    .eq('fuel_news_event_articles.article.is_feed_visible', true)
    .order('published_at', { ascending: false, nullsFirst: false })
    .order('last_seen_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(HOME_NEWS_LIMIT);

  if (error) throw error;

  return ((data ?? []) as unknown as EventRow[])
    .map(mapPreview)
    .filter((item): item is FuelNewsPreviewItem => item !== null)
    .sort((left, right) => publishedTime(right) - publishedTime(left));
}
