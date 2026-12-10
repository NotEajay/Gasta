import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Themed';
import SelectField from '@/components/ui/SelectField';
import GoogleStationMap from '@/components/maps/GoogleStationMap';
import { colors, spacing } from '@/constants/Theme';
import { DOE_REGIONS, REGION_CENTROIDS, type DoeRegionCode } from '@/constants/regions';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { getCachedLocation, getLocationError, haversineKm, regionFromCoordinates, resolveCurrentPlace, type ResolvedPlace } from '@/lib/services/location';
import { searchPlaces } from '@/lib/services/googleGeocoding';
import { PlacesAutocompleteError, searchDirectoryFuelStations, searchNearbyFuelStations, STATION_BRANDS, STATION_BRAND_LABELS, type NearbyFuelStation, type StationBrand } from '@/lib/services/googlePlacesAutocomplete';
import { DIRECTORY_OVERVIEW_AREAS } from '@/lib/directoryStationMap';
import { publishRouteSelection } from '@/lib/services/routeSelection';

interface Props {
  brand: StationBrand;
  brandName: string;
  priceContext: string;
  priceContexts?: Partial<Record<StationBrand, string>>;
  selectedRegion?: DoeRegionCode;
  selectedArea?: string;
  onChooseArea?: () => void;
  onClose: () => void;
}

async function within<T>(operation: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Google place details stay in memory for this picker and route handoff. */
export default function NearbyStationPicker({ brand, brandName, priceContext, priceContexts, selectedRegion, selectedArea, onChooseArea, onClose }: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [selectedBrand, setSelectedBrand] = useState<StationBrand>(brand);
  const activeBrandName = selectedBrand === brand ? brandName : STATION_BRAND_LABELS[selectedBrand];
  const activePriceContext = selectedBrand === brand ? priceContext : selectedBrand === 'all'
    ? 'Choose a station to plan your drive. Fuel prices may be unavailable.'
    : priceContexts?.[selectedBrand] ?? `Price unavailable for ${activeBrandName} in this selection. You can still plan your drive.`;
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<ResolvedPlace | null>(null);
  const originRef = useRef<ResolvedPlace | null>(null);
  const originSourceRef = useRef<'current' | 'area' | 'region'>('current');
  const originContextRef = useRef(`${selectedRegion ?? ''}:${selectedArea ?? ''}`);
  const [originSource, setOriginSource] = useState<'current' | 'area' | 'region'>('current');
  const regionLabel = DOE_REGIONS.find(region => region.code === selectedRegion)?.name ?? 'selected region';
  const browseLabel = originSource === 'area' ? selectedArea : `${regionLabel} approximate center`;
  const [resultsBrand, setResultsBrand] = useState<StationBrand | null>(null);
  const [stations, setStations] = useState<NearbyFuelStation[]>([]);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const selectedStation = resultsBrand === selectedBrand ? stations.find((station) => station.placeId === selectedStationId) ?? null : null;
  const selectedDistanceKm = origin && selectedStation
    ? haversineKm(origin.latitude, origin.longitude, selectedStation.latitude, selectedStation.longitude) : null;

  const [searchCenter, setSearchCenter] = useState<{ latitude: number; longitude: number } | null>(null);
  const [overviewRequested, setOverviewRequested] = useState(false);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const discovered = useRef({ brand: selectedBrand, rows: new Map<string, NearbyFuelStation>(), areas: new Set<string>() });
  const areaKey = (latitude: number, longitude: number) => `${Math.floor(latitude / 0.02)}:${Math.floor(longitude / 0.02)}`;
  useEffect(() => () => { if (viewportTimer.current) clearTimeout(viewportTimer.current); }, []);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const context = `${selectedRegion ?? ''}:${selectedArea ?? ''}`;
    if (originContextRef.current !== context) {
      if (originSourceRef.current !== 'current') {
        originRef.current = null;
        originSourceRef.current = 'current';
        setOrigin(null);
      }
      originContextRef.current = context;
    }
    if (discovered.current.brand !== selectedBrand) {
      discovered.current = { brand: selectedBrand, rows: new Map(), areas: new Set() };
      setSearchCenter(null); setOverviewRequested(false);
    }
    setLoading(true); setError(null); setSelectedStationId(null);
    void (async () => {
      try {
        let place = originRef.current ?? getCachedLocation() ?? await within(
          resolveCurrentPlace({ requestIfNeeded: true }).catch(() => null), 6000, null,
        );
        if (cancelled) return;
        if (!place && selectedRegion && REGION_CENTROIDS[selectedRegion]) {
          // A selected area is a browsing center, never a substitute GPS fix.
          if (selectedArea?.trim()) {
            const matches = await within(searchPlaces(`${selectedArea}, Philippines`, controller.signal).catch(() => []), 3000, []);
            if (cancelled) return;
            const match = matches.find(point => Number.isFinite(point.latitude) && Number.isFinite(point.longitude) &&
              point.latitude >= 4 && point.latitude <= 22.5 && point.longitude >= 116 && point.longitude <= 127 &&
              regionFromCoordinates(point.latitude, point.longitude) === selectedRegion);
            if (match) {
              place = { latitude: match.latitude, longitude: match.longitude, city: selectedArea, regionCode: selectedRegion };
              originSourceRef.current = 'area';
            }
          }
          if (!place) {
            place = { ...REGION_CENTROIDS[selectedRegion], regionCode: selectedRegion, city: null };
            originSourceRef.current = 'region';
          }
        }
        if (!place) { setOrigin(null); setError(getLocationError() ?? 'Allow location access to find stations near you.'); return; }
        originRef.current = place;
        setOriginSource(originSourceRef.current);
        setOrigin(place); setStations([...discovered.current.rows.values()]); setResultsBrand(selectedBrand);
        const center = searchCenter ?? place;
        const publish = (rows: NearbyFuelStation[]) => {
          if (cancelled) return;
          for (const station of rows) discovered.current.rows.set(station.placeId, station);
          setStations([...discovered.current.rows.values()]);
        };
        const results = await searchDirectoryFuelStations(selectedBrand, center.latitude, center.longitude, controller.signal, publish);
        if (cancelled) return;
        publish(results); discovered.current.areas.add(areaKey(center.latitude, center.longitude));
      } catch (reason) {
        if (!cancelled) setError(reason instanceof PlacesAutocompleteError ? reason.userMessage : 'Could not find stations in this area. Please try again.');
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [selectedBrand, attempt, searchCenter?.latitude, searchCenter?.longitude, selectedRegion, selectedArea]);

  useEffect(() => {
    if (!overviewRequested) return;
    let cancelled = false, next = 0;
    const controller = new AbortController();
    const cache = discovered.current;
    setOverviewLoading(true);
    const worker = async () => {
      while (!cancelled && next < DIRECTORY_OVERVIEW_AREAS.length) {
        const area = DIRECTORY_OVERVIEW_AREAS[next++];
        if (cache.areas.has(areaKey(area.latitude, area.longitude))) continue;
        try {
          const rows = await searchNearbyFuelStations(selectedBrand, area.latitude, area.longitude, controller.signal);
          if (cancelled) return;
          for (const station of rows) cache.rows.set(station.placeId, station);
          cache.areas.add(areaKey(area.latitude, area.longitude));
          setStations([...cache.rows.values()]);
        } catch { /* A failed discovery area must not hide already loaded stations. */ }
      }
    };
    void Promise.all([worker(), worker()]).finally(() => { if (!cancelled) setOverviewLoading(false); });
    return () => { cancelled = true; controller.abort(); };
  }, [overviewRequested, selectedBrand]);

  const explore = (view: { latitude: number; longitude: number; zoom: number }) => {
    if (viewportTimer.current) clearTimeout(viewportTimer.current);
    if (view.zoom < 10) { setOverviewRequested(true); return; }
    if (loading || selectedStationId || view.latitude < 4 || view.latitude > 22.5 || view.longitude < 116 || view.longitude > 127) return;
    if (discovered.current.areas.has(areaKey(view.latitude, view.longitude))) return;
    viewportTimer.current = setTimeout(() => setSearchCenter({ latitude: view.latitude, longitude: view.longitude }), 700);
  };

  function choose(station: NearbyFuelStation) {
    if (!origin || loading || resultsBrand !== selectedBrand) return;
    publishRouteSelection({
      origin: originSource === 'current' ? { displayName: origin.city ? `Current location · ${origin.city}` : 'Current location',
        latitude: origin.latitude, longitude: origin.longitude, directionsValue: `${origin.latitude},${origin.longitude}` } : null,
      destination: { displayName: `${station.name} · ${station.address}`, latitude: station.latitude, longitude: station.longitude,
        directionsValue: `${station.latitude},${station.longitude}` },
    });
    onClose();
    router.navigate('/(tabs)/trip');
  }

  return <Modal transparent visible animationType={reduced ? 'none' : 'fade'} onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close nearby stations" onPress={onClose} />
      <View accessibilityViewIsModal style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
        <View style={styles.header}>
          <View style={styles.copy}><Text accessibilityRole="header" style={styles.title}>{selectedBrand === 'all' ? 'Fuel stations' : `${activeBrandName} stations`}</Text>
            <Text style={styles.subtitle}>Choose a station to plan your drive.</Text></View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close station search" onPress={onClose} style={styles.close}>
            <MaterialCommunityIcons name="close" size={22} color={colors.navy} />
          </Pressable>
        </View>
        <View style={styles.companySelector}>
          <SelectField label="Company" value={selectedBrand} onChange={setSelectedBrand}
            options={STATION_BRANDS.map((value) => ({ value, label: STATION_BRAND_LABELS[value] }))} appearance="standard" />
        </View>
        <Text style={styles.context}>{activePriceContext}</Text>
        {origin && originSource !== 'current' ? <View style={styles.locationFallback}>
          <Text style={styles.subtitle}>Location unavailable · Browsing {browseLabel}. Move the map to explore.</Text>
          <View style={styles.locationActions}>
            <Pressable accessibilityRole="button" accessibilityLabel="Retry current location" style={styles.retry}
              onPress={() => { originRef.current = null; originSourceRef.current = 'current'; setOrigin(null); setSearchCenter(null); setAttempt(n => n + 1); }}>
              <Text style={styles.retryText}>Use my location</Text>
            </Pressable>
            {onChooseArea ? <Pressable accessibilityRole="button" accessibilityLabel="Choose station search area" style={styles.retry} onPress={onChooseArea}>
              <Text style={styles.retryText}>Change area</Text>
            </Pressable> : null}
          </View>
        </View> : null}
        {(!origin || resultsBrand !== selectedBrand) && !error ? <View style={styles.status} accessibilityLiveRegion="polite"><ActivityIndicator color={colors.primary} /><Text style={styles.subtitle}>{selectedBrand === 'all' ? 'Finding nearby stations…' : `Finding nearby ${activeBrandName} stations…`}</Text></View>
          : error && !origin ? <View style={styles.status}><Text accessibilityRole="alert" style={styles.message}>{error}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Retry nearby station search" onPress={() => setAttempt((n) => n + 1)} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable></View>
          : origin ? <View style={styles.mapContent}>
            <GoogleStationMap origin={origin} stations={stations} nationwide focusArea onSelect={setSelectedStationId}
              onClearSelection={() => setSelectedStationId(null)} onViewportChange={explore}
              onSearchArea={center => setSearchCenter(center)} />
            {loading || overviewLoading ? <Text style={styles.mapStatus}>{overviewLoading ? 'Loading stations in other regions…' : 'Finding stations in this area…'}</Text> : null}
            {error ? <Pressable accessibilityRole="button" accessibilityLabel="Retry nearby station search" onPress={() => setAttempt(n => n + 1)} style={styles.mapHint}><Text style={styles.subtitle}>{error} Tap to retry.</Text></Pressable> : null}
            {selectedStation ? <View style={styles.selectedCard} testID="selected-map-station">
              <View style={styles.selectedHeading}><MaterialCommunityIcons name="gas-station-outline" size={19} color={colors.primary} />
                <Text style={styles.name}>{selectedStation.name}</Text></View>
              <Text style={styles.address} numberOfLines={2}>{selectedStation.address}</Text>
              <View style={styles.selectedActions}>
                <Text style={styles.distance}>{selectedDistanceKm == null ? 'Distance unavailable' : `${selectedDistanceKm < 1 ? `${Math.round(selectedDistanceKm * 1000)} m` : `${selectedDistanceKm.toFixed(1)} km`} ${originSource === 'current' ? 'away' : 'from browsing center'} · straight-line`}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={`Plan trip to ${selectedStation.name}, ${selectedStation.address}`}
                  onPress={() => choose(selectedStation)} style={({ pressed }) => [styles.planButton, pressed && styles.pressed]}>
                  <Text style={styles.planText}>Plan trip</Text><MaterialCommunityIcons name="arrow-right" size={16} color={colors.onPrimary} />
                </Pressable>
              </View>
            </View> : <View style={styles.mapHint}><Text style={styles.subtitle}>{stations.length ? `${stations.length} stations loaded · Tap a pump pin · Move the map to explore` : selectedBrand === 'all' ? 'No stations found within 30 km.' : `No matching ${activeBrandName} stations found within 30 km.`}</Text></View>}
            {Array.from(new Map(stations.flatMap((station) => station.attributions).map((a) => [a.name + a.uri, a])).values()).map((a, index) => a.uri ? <Text key={index} accessibilityRole="link" onPress={() => void Linking.openURL(a.uri!)} style={styles.provider}>{a.name}</Text> : <Text key={index} style={styles.provider}>{a.name}</Text>)}
          </View> : null}
        <View style={styles.attribution}><Text style={styles.google}>Google Maps</Text></View>
      </View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(25,45,66,0.45)' },
  sheet: { height: '88%', maxHeight: '92%', backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 20, paddingRight: 8, paddingTop: 12 },
  copy: { flex: 1, minWidth: 0 },
  title: { fontSize: 17, lineHeight: 23, fontWeight: '700', color: colors.navy },
  subtitle: { fontSize: 12, lineHeight: 18, color: colors.muted },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  companySelector: { paddingHorizontal: 20, paddingTop: 12 },
  context: { marginHorizontal: 20, marginTop: 10, marginBottom: 12, fontSize: 12, lineHeight: 18, color: colors.muted },
  locationFallback: { paddingHorizontal: 20, paddingBottom: 10, gap: 6 },
  locationActions: { flexDirection: 'row', gap: 8 },
  status: { flex: 1, justifyContent: 'center', padding: 24, gap: 12, alignItems: 'center' },
  message: { fontSize: 14, lineHeight: 21, color: colors.navy, textAlign: 'center' },
  retry: { minHeight: 44, paddingHorizontal: 16, backgroundColor: colors.primarySoft, borderRadius: 12, justifyContent: 'center' },
  retryText: { color: colors.primary, fontWeight: '600' },
  mapContent: { flex: 1, minHeight: 160 },
  mapStatus: { fontSize: 11, lineHeight: 16, color: colors.muted, paddingHorizontal: 14, paddingTop: 6 },
  mapHint: { paddingHorizontal: 20, paddingTop: 12 },
  selectedCard: { paddingHorizontal: 20, paddingTop: 12 },
  selectedHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  selectedActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 },
  name: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.navy },
  address: { fontSize: 12, lineHeight: 18, marginTop: 4, color: colors.muted },
  distance: { flex: 1, fontSize: 11, color: colors.muted },
  planButton: { minHeight: 44, paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  planText: { fontSize: 13, fontWeight: '600', color: colors.onPrimary },
  provider: { fontSize: 12, color: colors.muted, paddingBottom: 8 },
  attribution: { paddingHorizontal: 20, paddingTop: 12 },
  google: { fontSize: 12, fontWeight: '400', color: '#5E5E5E' },
  pressed: { opacity: 0.75 },
});
