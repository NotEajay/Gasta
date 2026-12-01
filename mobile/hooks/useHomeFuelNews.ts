import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { fetchFuelNewsPreview, type FuelNewsPreviewItem } from '@/lib/services/fuelNews';

const NEWS_REFRESH_MS = 5 * 60 * 1000;
const ALERT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SEEN_EVENTS = 32;
const storageKey = (userId: string) => `gasta:fuel-news:seen:${userId}`;

type SeenNews = { through: number; ids: string[] };
type PendingAlert = { item: FuelNewsPreviewItem; published: number; seen: SeenNews };
type Preview = { userId: string; items: FuelNewsPreviewItem[]; unavailable: boolean; alert: PendingAlert | null };

async function readSeen(userId: string): Promise<SeenNews> {
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(storageKey(userId))) ?? 'null');
    if (Number.isFinite(saved?.through) && Array.isArray(saved.ids)) {
      return { through: saved.through, ids: saved.ids.filter((id: unknown) => typeof id === 'string').slice(0, MAX_SEEN_EVENTS) };
    }
  } catch {
    // Storage may be unavailable; keep deduplication for the active Home session.
  }
  return { through: 0, ids: [] };
}

export function useHomeFuelNews(userId: string | undefined) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const seenThisSession = useRef(new Map<string, SeenNews>());

  useFocusEffect(useCallback(() => {
    if (!userId) return;
    const native = Platform.OS !== 'web';
    let focused = true;
    let revision = 0;
    const isActive = () => !native || AppState.currentState == null || AppState.currentState === 'active';

    async function refresh() {
      if (!userId || !isActive()) return;
      const request = ++revision;
      try {
        const items = await fetchFuelNewsPreview();
        let alert: PendingAlert | null = null;
        if (native && items.length > 0) {
          const now = Date.now();
          const latest = items.reduce<{ item: FuelNewsPreviewItem; published: number } | null>((best, item) => {
            const published = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
            return published <= now && published >= now - ALERT_MAX_AGE_MS && (!best || published > best.published)
              ? { item, published } : best;
          }, null);
          if (latest) {
            const seen = seenThisSession.current.get(userId) ?? await readSeen(userId);
            const current = seenThisSession.current.get(userId) ?? seen;
            // Event IDs are stable even if another publisher becomes the lead story.
            if (latest.published >= current.through && !current.ids.includes(latest.item.id)) {
              alert = { ...latest, seen: current };
            }
          }
        }
        if (focused && revision === request && isActive()) setPreview({ userId, items, unavailable: false, alert });
      } catch {
        if (focused && revision === request && isActive()) {
          setPreview((current) => ({ userId, items: current?.userId === userId ? current.items : [], unavailable: true, alert: null }));
        }
      }
    }

    void refresh();
    const timer = setInterval(() => void refresh(), NEWS_REFRESH_MS);
    const subscription = native ? AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    }) : null;
    return () => {
      focused = false;
      clearInterval(timer);
      subscription?.remove();
      setPreview((current) => current?.alert ? { ...current, alert: null } : current);
    };
  }, [userId]));

  const current = preview?.userId === userId ? preview : null;
  function dismissAlert() {
    if (!userId || !current?.alert) return;
    const { item, published, seen } = current.alert;
    const next = { through: published, ids: [item.id, ...seen.ids].slice(0, MAX_SEEN_EVENTS) };
    seenThisSession.current.set(userId, next);
    setPreview({ ...current, alert: null });
    void AsyncStorage.setItem(storageKey(userId), JSON.stringify(next)).catch(() => {});
  }

  return { preview: current, dismissAlert };
}
