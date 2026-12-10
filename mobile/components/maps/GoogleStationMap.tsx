import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Themed';
import { colors } from '@/constants/Theme';
import StationMapSurface from './StationMapSurface';
import { createStationMapHtml, createStationMapUpdate, readStationMapMessage, type StationMapProps } from './stationMapDocument';

export default function GoogleStationMap({ origin, stations, onSelect, nationwide = false, focusArea = false, viewRequest, onSearchArea, onViewportChange, onClearSelection }: StationMapProps) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const apiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() ?? '';
  const mapId = process.env.EXPO_PUBLIC_GOOGLE_MAP_ID?.trim() || 'DEMO_MAP_ID';
  const viewport = useRef<StationMapProps['initialView']>(undefined);
  // Reload only for a real retry, provider configuration or coverage change.
  // Station discovery, prices and search centers update the existing map.
  const channel = useMemo(() => `gasta-stations-${Math.random().toString(36).slice(2)}`, [attempt, apiKey, mapId, nationwide]);
  const html = useMemo(() => createStationMapHtml({ origin, stations, apiKey, mapId, channel, nationwide, focusArea,
    initialView: nationwide ? viewport.current : undefined }), [apiKey, mapId, channel]);
  const update = useMemo(() => createStationMapUpdate({ origin, stations, channel, nationwide, focusArea, viewRequest }),
    [origin.latitude, origin.longitude, stations, channel, nationwide, focusArea, viewRequest]);
  useEffect(() => setStatus(apiKey ? 'loading' : 'error'), [html, apiKey]);
  const knownStationIds = useMemo(() => new Set(stations.map(station => station.placeId)), [stations]);
  const message = useCallback((raw: unknown) => {
    const value = readStationMapMessage(raw, channel, knownStationIds);
    if (value?.type === 'ready') setStatus('ready');
    if (value?.type === 'error') setStatus('error');
    if (value?.type === 'select') onSelect(value.placeId);
    if (value?.type === 'clear-selection') onClearSelection?.();
    if (value?.type === 'viewport') {
      viewport.current = { latitude: value.latitude, longitude: value.longitude, zoom: value.zoom };
      onViewportChange?.(viewport.current);
    }
    if (value?.type === 'search-area' && nationwide) onSearchArea?.({ latitude: value.latitude, longitude: value.longitude });
  }, [channel, knownStationIds, onSelect, nationwide, onSearchArea, onViewportChange, onClearSelection]);

  return <View style={styles.frame} testID="station-google-map">
    {apiKey ? <StationMapSurface html={html} update={update} onMessage={message} onError={() => setStatus('error')} /> : null}
    {status !== 'ready' ? <View style={styles.overlay} accessibilityLiveRegion="polite">
      {status === 'loading' ? <><ActivityIndicator color={colors.primary} /><Text style={styles.message}>Loading Google Maps…</Text></>
        : <><Text style={styles.message}>Google Maps couldn’t load.</Text><Pressable accessibilityRole="button" accessibilityLabel="Retry Google Maps" onPress={() => setAttempt((n) => n + 1)} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable></>}
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, minHeight: 160, overflow: 'hidden', backgroundColor: colors.navySoft },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 16 },
  message: { fontSize: 13, color: colors.muted, textAlign: 'center' },
  retry: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, backgroundColor: colors.surface, justifyContent: 'center' },
  retryText: { fontSize: 13, fontWeight: '600', color: colors.primary },
});
