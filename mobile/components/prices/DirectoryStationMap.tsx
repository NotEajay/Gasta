import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import GoogleStationMap from '@/components/maps/GoogleStationMap';
import PrimaryButton from '@/components/ui/PrimaryButton';
import SegmentedToggle from '@/components/ui/SegmentedToggle';
import { GasTaColors as C } from '@/constants/Theme';
import { REGION_CENTROIDS, type DoeRegionCode } from '@/constants/regions';
import { buildDirectoryMapStations, DIRECTORY_OVERVIEW_AREAS, type DirectoryMapPrice, type DirectoryMapStation } from '@/lib/directoryStationMap';
import { formatCurrency, formatDate } from '@/lib/format';
import { PlacesAutocompleteError, isStationBrand, searchNearbyFuelStations, searchDirectoryFuelStations, type NearbyFuelStation } from '@/lib/services/googlePlacesAutocomplete';
import { getCachedLocation, resolveCurrentPlace, regionFromCoordinates, type ResolvedPlace } from '@/lib/services/location';
import { stageDirectoryReport } from '@/lib/services/directoryReportSelection';
import { publishRouteSelection } from '@/lib/services/routeSelection';
import type { OfficialStation } from '@/lib/services/stationDirectory';

interface Props {
  slug: string;
  stations: OfficialStation[];
  verifiedIds: ReadonlySet<string>;
  getPrice: (stationId: string | null, location?: { address: string | null }) => DirectoryMapPrice;
  onViewList: () => void;
  onClose: () => void;
  selectedRegion?: string;
  preferredCenter?: { latitude?: number | null; longitude?: number | null };
  fuelCode?: string;
  onPickStation?: (station: DirectoryMapStation) => void;
  onNavigate?: (action: () => void) => void;
}
const PHILIPPINES_CENTER = { latitude: 12.5, longitude: 122 };
type Discovery = { slug: string; stations: Map<string, NearbyFuelStation>; areas: Set<string>; overviewAreas: Set<string>; expires: number };
const brandDiscovery = new Map<string, Discovery>();
function discoveryFor(slug: string): Discovery {
  const cached = brandDiscovery.get(slug);
  if (cached && cached.expires > Date.now()) return cached;
  const next: Discovery = { slug, stations: new Map(), areas: new Set(), overviewAreas: new Set(), expires: Date.now() + 5 * 60_000 };
  brandDiscovery.set(slug, next);
  return next;
}

/** Use the same foreground location, protected Places search, and map renderer
 * as Find nearby. Provider locations stay in memory; prices remain app data. */
export default function DirectoryStationMap({ slug, stations, verifiedIds, getPrice, onViewList, onClose, selectedRegion, preferredCenter, fuelCode, onPickStation, onNavigate }: Props) {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [scope, setScope] = useState<'nationwide' | 'nearby'>('nationwide');
  const [searchCenter, setSearchCenter] = useState<{ latitude: number; longitude: number } | null>(null);
  const nationwide = scope === 'nationwide';
  const [planning, setPlanning] = useState(false);
  const [tripError, setTripError] = useState<string | null>(null);
  const planVersion = useRef(0);
  const originCache = useRef<ResolvedPlace | null>(null);
  const discovered = useRef(discoveryFor(slug));
  const viewRevision = useRef(0);
  const [viewRequest, setViewRequest] = useState<{ key: number; latitude: number; longitude: number; zoom: number }>();
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const areaKey = (latitude: number, longitude: number) => `${Math.floor(latitude / 0.02)}:${Math.floor(longitude / 0.02)}`;
  useEffect(() => () => { if (viewportTimer.current) clearTimeout(viewportTimer.current); }, [slug, scope]);
  const [initialArea, setInitialArea] = useState<{ latitude: number; longitude: number } | null>(() => getCachedLocation() ?? (preferredCenter?.latitude != null && preferredCenter.longitude != null ? { latitude: preferredCenter.latitude, longitude: preferredCenter.longitude } : REGION_CENTROIDS[selectedRegion as DoeRegionCode] ?? null));
  const [locating, setLocating] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const fallback = preferredCenter?.latitude != null && preferredCenter.longitude != null
      ? { latitude: preferredCenter.latitude, longitude: preferredCenter.longitude }
      : REGION_CENTROIDS[selectedRegion as DoeRegionCode] ?? null;
    const timer = setTimeout(() => {
      cancelled = true;
      setInitialArea(fallback);
      setLocating(false);
    }, 6000);
    void resolveCurrentPlace({ requestIfNeeded: false }).then(place => {
      if (cancelled) return;
      clearTimeout(timer);
      if (place) originCache.current = place;
      setInitialArea(place ?? fallback);
      setLocating(false);
    }).catch(() => {
      if (!cancelled) { clearTimeout(timer); setInitialArea(fallback); setLocating(false); }
    });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [selectedRegion, preferredCenter?.latitude, preferredCenter?.longitude]);
  const [state, setState] = useState<{
    slug: string; loading: boolean; origin: ResolvedPlace | null; results: NearbyFuelStation[]; error: string | null;
  }>({ slug: '', loading: true, origin: null, results: [], error: null });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [overviewRequested, setOverviewRequested] = useState(false);
  const [overviewAttempt, setOverviewAttempt] = useState(0);
  const [overviewStatus, setOverviewStatus] = useState<'idle' | 'loading' | 'ready' | 'partial'>('idle');
  const providerCenter = searchCenter ?? initialArea;
  useEffect(() => {
    setPlanning(false); setTripError(null);
    return () => { planVersion.current++; };
  }, [slug, scope, selectedId]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (discovered.current.slug !== slug) discovered.current = discoveryFor(slug);
    setTripError(null);
    if (nationwide && !providerCenter) {
      setState({ slug, loading: false, origin: null, results: [], error: null });
      return () => { cancelled = true; controller.abort(); };
    }
    setState(previous => ({ slug, loading: true, origin: previous.slug === slug ? previous.origin : null,
      results: nationwide ? [...discovered.current.stations.values()] : [], error: null }));
    let requestOrigin: ResolvedPlace | null = null;
    let publishedRows: NearbyFuelStation[] = [];
    // Cover the complete location/session/provider chain, including a stalled
    // auth refresh before the Edge Function's own HTTP timeout can start.
    const deadline = setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      controller.abort();
      setState({ slug, loading: false, origin: requestOrigin,
        results: nationwide ? [...discovered.current.stations.values()] : publishedRows,
        error: 'Station search took too long. Check your connection, retry, or use the directory list.' });
    }, 18_000);
    void (async () => {
      try {
        if (!isStationBrand(slug)) throw new Error('Use the list to view this company’s stations.');
        const origin = nationwide ? providerCenter : originCache.current ?? await resolveCurrentPlace({ requestIfNeeded: true, force: true });
        if (cancelled) return;
        if (!origin) {
          setState({ slug, loading: false, origin: null, results: [], error: 'Allow location access to see stations near you, or use the directory list.' });
          return;
        }
        if (!nationwide) {
          requestOrigin = origin as ResolvedPlace;
          originCache.current = requestOrigin;
          setState(previous => ({ ...previous, origin: requestOrigin }));
        }
        const publish = (rows: NearbyFuelStation[]) => {
          if (cancelled) return;
          publishedRows = rows;
          if (nationwide) for (const station of rows) discovered.current.stations.set(station.placeId.replace(/^places\//, ''), station);
          setState({ slug, loading: true, origin: nationwide ? null : origin as ResolvedPlace,
            results: nationwide ? [...discovered.current.stations.values()] : rows, error: null });
        };
        const results = nationwide
          ? await searchDirectoryFuelStations(slug, origin.latitude, origin.longitude, controller.signal, publish)
          : await searchNearbyFuelStations(slug, origin.latitude, origin.longitude, controller.signal);
        if (!cancelled) {
          if (nationwide) {
            for (const station of results) discovered.current.stations.set(station.placeId.replace(/^places\//, ''), station);
            discovered.current.areas.add(areaKey(origin.latitude, origin.longitude));
          }
          setState({ slug, loading: false, origin: nationwide ? null : origin as ResolvedPlace,
            results: nationwide ? [...discovered.current.stations.values()] : results, error: null });
        }
      } catch (reason) {
        if (!cancelled) setState({ slug, loading: false, origin: requestOrigin, results: nationwide ? [...discovered.current.stations.values()] : publishedRows,
          error: reason instanceof PlacesAutocompleteError ? reason.userMessage : 'Could not load nearby stations. Try again or use the directory list.' });
      } finally {
        clearTimeout(deadline);
      }
    })();
    return () => { cancelled = true; clearTimeout(deadline); controller.abort(); };
  }, [slug, attempt, nationwide, providerCenter?.latitude, providerCenter?.longitude]);

  useEffect(() => {
    if (!nationwide || !overviewRequested || !isStationBrand(slug)) return;
    let cancelled = false;
    const controller = new AbortController();
    const cache = discovered.current;
    const areas = DIRECTORY_OVERVIEW_AREAS.filter(area => !cache.overviewAreas.has(areaKey(area.latitude, area.longitude)) && !cache.areas.has(areaKey(area.latitude, area.longitude)));
    setOverviewStatus('loading');
    let next = 0, failures = 0, completed = 0;
    const deadline = setTimeout(() => {
      cancelled = true;
      controller.abort();
      setState(previous => previous.slug === slug ? { ...previous, results: [...cache.stations.values()] } : previous);
      setOverviewStatus('partial');
    }, 30_000);
    const worker = async () => {
      while (!cancelled && next < areas.length) {
        const area = areas[next++];
        try {
          // One overview page per region. Local exploration fetches the rest.
          const rows = await searchNearbyFuelStations(slug, area.latitude, area.longitude, controller.signal);
          if (cancelled) return;
          for (const station of rows) cache.stations.set(station.placeId.replace(/^places\//, ''), station);
          cache.overviewAreas.add(areaKey(area.latitude, area.longitude));
          if (++completed % 2 === 0) setState(previous => previous.slug === slug ? { ...previous, results: [...cache.stations.values()] } : previous);
        } catch { if (!cancelled) failures++; }
      }
    };
    // Keep provider traffic bounded; publish once so the map does not reload
    // for every regional response while the user is zooming.
    void Promise.all([worker(), worker()]).then(() => {
      clearTimeout(deadline);
      if (cancelled) return;
      setState(previous => previous.slug === slug ? { ...previous, results: [...cache.stations.values()] } : previous);
      setOverviewStatus(failures ? 'partial' : 'ready');
    });
    return () => { cancelled = true; clearTimeout(deadline); controller.abort(); };
  }, [slug, nationwide, overviewRequested, overviewAttempt]);

  const exploreViewport = (view: { latitude: number; longitude: number; zoom: number }) => {
    if (viewportTimer.current) clearTimeout(viewportTimer.current);
    if (!nationwide || state.loading) return;
    if (view.zoom < 10) {
      setOverviewRequested(true);
      return;
    }
    if (selectedId) return;
    if (view.latitude < 4 || view.latitude > 22.5 || view.longitude < 116 || view.longitude > 127) return;
    if (discovered.current.areas.has(areaKey(view.latitude, view.longitude))) return;
    // Wait for the gesture to settle. A refreshed map reports the same center;
    // successful area keys prevent it from creating a search/reload loop.
    viewportTimer.current = setTimeout(() => {
      setSearchCenter({ latitude: view.latitude, longitude: view.longitude });
    }, 800);
  };

  const current = state.slug === slug;
  const mapOrigin = nationwide ? searchCenter ?? initialArea ?? PHILIPPINES_CENTER : state.origin;
  const points = useMemo(() => current && mapOrigin
    ? buildDirectoryMapStations(state.results, stations, verifiedIds, mapOrigin, nationwide) : [],
  [current, mapOrigin?.latitude, mapOrigin?.longitude, state.results, stations, verifiedIds, nationwide]);
  const mapPoints = useMemo(() => points.map(station => {
    const price = getPrice(station.directoryStationId, station);
    return { ...station, priceLabel: price.price == null ? '—' : formatCurrency(price.price), priceSource: price.source, priceKind: price.kind };
  }), [points, getPrice]);
  const selected = points.find(station => station.placeId === selectedId) ?? null;
  const selectedPrice = selected ? getPrice(selected.directoryStationId, selected) : null;
  const navigate = (action: () => void) => {
    if (onNavigate) onNavigate(action);
    else { onClose(); action(); }
  };
  const reportPrice = () => {
    if (!selected || !current) return;
    if (onPickStation) { onPickStation(selected); return; }
    const stored = stations.find(station => station.id === selected.directoryStationId);
    const region = stored?.region?.code ?? regionFromCoordinates(selected.latitude, selected.longitude);
    const identity = selected.directoryStationId ? { station_id: selected.directoryStationId }
      : { map_selection: stageDirectoryReport({ placeId: selected.placeId, name: selected.name, address: selected.address,
        latitude: selected.latitude, longitude: selected.longitude, companySlug: slug }) };
    navigate(() => router.push({ pathname: '/(tabs)/prices/report', params: { ...identity, fuel_type: fuelCode, region, source: 'directory-map' } }));
  };

  const planTrip = async () => {
    if (!selected || !current || planning) return;
    const version = planVersion.current;
    setPlanning(true); setTripError(null);
    let origin: ResolvedPlace | null;
    try { origin = state.origin ?? originCache.current ?? await resolveCurrentPlace({ requestIfNeeded: true, force: true }); }
    catch { origin = null; }
    if (planVersion.current !== version) return;
    if (!origin) { setPlanning(false); setTripError('Allow location access to plan a trip from your current location.'); return; }
    originCache.current = origin;
    publishRouteSelection({
      origin: { displayName: origin.city ? `Current location · ${origin.city}` : 'Current location',
        latitude: origin.latitude, longitude: origin.longitude,
        directionsValue: `${origin.latitude},${origin.longitude}` },
      destination: { displayName: `${selected.name} · ${selected.address}`, latitude: selected.latitude, longitude: selected.longitude,
        directionsValue: `${selected.latitude},${selected.longitude}` },
    });
    navigate(() => router.navigate('/(tabs)/trip'));
  };

  const scopeToggle = <View style={styles.scope}><SegmentedToggle compact accessibilityLabel="Station map coverage"
    options={[{ value: 'nationwide', label: 'Nationwide' }, { value: 'nearby', label: 'Near me' }]} value={scope}
    onChange={value => {
      setScope(value); setSearchCenter(null);
      if (value === 'nationwide') {
        setOverviewRequested(true);
        setViewRequest({ key: ++viewRevision.current, ...PHILIPPINES_CENTER, zoom: 6 });
      } else {
        originCache.current = null;
        setAttempt(value => value + 1);
      }
    }} /></View>;
  if (!current || (state.loading && !nationwide && !state.origin)) return <View style={styles.content}>{scopeToggle}<View style={styles.status}>
    <ActivityIndicator color={C.forest} /><Text style={styles.note}>Finding nearby stations on Google Maps…</Text>
    <PrimaryButton label="View directory list" variant="secondary" onPress={onViewList} />
  </View></View>;
  if (locating && !initialArea) return <View style={styles.status}><ActivityIndicator color={C.forest} /><Text style={styles.note}>Opening your area…</Text></View>;
  if (!nationwide && !state.origin) return <View style={styles.content}>{scopeToggle}<View style={styles.status}>
    <Text accessibilityRole="alert" style={styles.note}>{state.error}</Text>
    <PrimaryButton label="Retry station map" variant="secondary" onPress={() => setAttempt(value => value + 1)} />
    <PrimaryButton label="View directory list" variant="secondary" onPress={onViewList} />
  </View></View>;

  return <View style={styles.content} testID="directory-map-view">
    {scopeToggle}
    <GoogleStationMap origin={mapOrigin!} stations={mapPoints} onSelect={setSelectedId} nationwide={nationwide} focusArea={!!searchCenter || !!initialArea}
      viewRequest={viewRequest} onViewportChange={exploreViewport}
      onClearSelection={() => setSelectedId(null)}
      onSearchArea={center => { setSearchCenter(center); setAttempt(value => value + 1); }} />
    {state.loading ? <Text style={styles.hint}>Searching this area…</Text> : null}
    {nationwide && overviewStatus === 'loading' ? <Text style={styles.hint}>Loading stations in other regions…</Text> : null}
    {nationwide && overviewStatus === 'partial' ? <View style={styles.scope}>
      <Text style={styles.note}>Some regions could not load. Existing markers are still available.</Text>
      <PrimaryButton label="Retry other regions" variant="secondary" size="sm" onPress={() => setOverviewAttempt(value => value + 1)} />
    </View> : null}
    {state.error ? <View style={styles.scope}><Text accessibilityRole="alert" style={styles.note}>{state.error}</Text>
      <PrimaryButton label="Retry station map" variant="secondary" onPress={() => setAttempt(value => value + 1)} />
      <PrimaryButton label="View directory list" variant="secondary" onPress={onViewList} /></View> : null}
    {selected && selectedPrice ? <View style={styles.popup} accessibilityViewIsModal testID="directory-map-selected-station">
      <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close station actions" onPress={() => setSelectedId(null)} />
      <View style={styles.selected}>
      <View style={styles.popupHeader}><Text style={styles.popupTitle}>{onPickStation ? 'Report at this station' : 'Station options'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss station options" hitSlop={10} onPress={() => setSelectedId(null)}><Ionicons name="close" size={21} color={C.forest} /></Pressable>
      </View>
      <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
      <View style={styles.selectedHeading}>
        <View style={styles.copy}><Text style={styles.name}>{selected.name}</Text>
          <Text style={styles.note}>{selected.address}</Text></View>
        {!onPickStation ? <View style={styles.priceColumn}>
          <Text style={styles.price}>{selectedPrice.price == null ? '—' : `${formatCurrency(selectedPrice.price)}/L`}</Text>
          <Text style={[styles.source, selectedPrice.kind === 'verified' && styles.verified]}>{selectedPrice.source}</Text>
        </View> : null}
      </View>
      {selectedPrice.verifiedAt ? <Text style={styles.note}>Verified {formatDate(selectedPrice.verifiedAt)}</Text> : null}
      {tripError ? <Text accessibilityRole="alert" style={styles.note}>{tripError}</Text> : null}
      {!nationwide ? <Text style={styles.note}>{selected.distanceKm.toFixed(1)} km away · straight-line</Text> : null}
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Report price at ${selected.name}`} onPress={reportPrice} style={styles.report}>
          <Ionicons name="create-outline" size={17} color={C.forest} /><Text style={styles.reportText}>Report price</Text>
        </Pressable>
        {!onPickStation ? <Pressable accessibilityRole="button" accessibilityLabel={`Plan trip to ${selected.name}`} disabled={planning} style={styles.plan} onPress={() => { void planTrip(); }}>
          <Text style={styles.planText}>{planning ? 'Locating…' : 'Plan trip'}</Text><Ionicons name="arrow-forward" size={16} color={C.white} />
        </Pressable> : null}</View>
      </ScrollView></View>
    </View> : <Text style={styles.hint}>{nationwide ? 'Counts show loaded stations · Zoom in to discover more.' : points.length ? 'Tap a station for price details.' : 'No nearby stations found. Try the directory list.'}</Text>}
    {Array.from(new Map(state.results.flatMap(station => station.attributions).map(item => [item.name + item.uri, item])).values()).map((item, index) => (
      <Text key={index} style={styles.note} accessibilityRole={item.uri ? 'link' : undefined}
        onPress={item.uri ? () => { void Linking.openURL(item.uri!); } : undefined}>{item.name}</Text>
    ))}
  </View>;
}

const styles = StyleSheet.create({
  scope: { paddingHorizontal: 14 },
  content: { flex: 1, minHeight: 160 },
  status: { flex: 1, padding: 20, alignItems: 'center', justifyContent: 'center', gap: 12 },
  note: { color: C.forestMuted, fontSize: 12, lineHeight: 18 },
  hint: { color: C.forestMuted, fontSize: 12, lineHeight: 18, paddingHorizontal: 14, paddingVertical: 8 },
  popup: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(24,43,63,0.32)', justifyContent: 'center', alignItems: 'center', padding: 18, zIndex: 20 },
  selected: { width: '100%', maxWidth: 380, maxHeight: '90%', padding: 18, gap: 14, borderRadius: 22, backgroundColor: C.white },
  popupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  popupTitle: { color: C.forestMuted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1 },
  selectedHeading: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  copy: { flex: 1, minWidth: 0 },
  name: { color: C.forestDark, fontSize: 14, lineHeight: 20, fontWeight: '700' },
  priceColumn: { maxWidth: '45%', alignItems: 'flex-end' },
  price: { color: C.forestDark, fontSize: 17, lineHeight: 23, fontWeight: '700' },
  source: { color: C.forestMuted, fontSize: 11, lineHeight: 16, textAlign: 'right' },
  verified: { color: C.forest, fontWeight: '600' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  report: { flex: 1, minHeight: 44, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1, borderColor: C.forestBorder, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' },
  reportText: { color: C.forest, fontSize: 13, fontWeight: '600' },
  plan: { flex: 1, minHeight: 44, paddingHorizontal: 10, borderRadius: 12, backgroundColor: C.forest, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  planText: { color: C.white, fontSize: 13, fontWeight: '600' },
});
