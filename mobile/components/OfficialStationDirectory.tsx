import { Ionicons } from '@expo/vector-icons';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from '@/components/Themed';
import { GasTaColors as C, palette } from '@/constants/Theme';
import CompanyEstimateCard from '@/components/ui/CompanyEstimateCard';
import FuelTypeBadge from '@/components/ui/FuelTypeBadge';
import { DOE_REGIONS } from '@/constants/regions';
import BrandMark from '@/components/ui/BrandMark';
import SegmentedToggle from '@/components/ui/SegmentedToggle';
import DirectoryStationMap from '@/components/prices/DirectoryStationMap';
import { isStationBrand } from '@/lib/services/googlePlacesAutocomplete';
import type { DirectoryMapPrice } from '@/lib/directoryStationMap';
import { formatCurrency, formatDate } from '@/lib/format';
import { fetchOfficialStationDirectory, fetchDirectoryDoeEstimate, fetchDirectoryNationwidePrices, directoryDoePriceForStation, fetchDirectoryVerifiedPrices, directoryVerifiedPriceIndex, filterStationGeography, isSupportedStationRegion, isSupportedStationArea, stationSearchText, type DirectoryNationwidePrices, type DirectoryDoeEstimate, type OfficialStation, type DirectoryVerifiedPrice } from '@/lib/services/stationDirectory';

const StationCard = memo(function StationCard({ station, fuelCode, verifiedPrice, doePrice, doeSource, doeLoading = false }: {
  station: OfficialStation;
  fuelCode?: string;
  verifiedPrice?: DirectoryVerifiedPrice;
  doePrice: number | null;
  doeSource: string;
  doeLoading?: boolean;
}) {
  const price = verifiedPrice?.price ?? doePrice;
  const source = verifiedPrice ? 'Community verified' : price != null ? doeSource : doeLoading ? 'Loading DOE price…' : 'No price available';
  return <View style={styles.card}>
    <View style={styles.row}>
      <View style={styles.icon}><Ionicons name="business-outline" size={19} color={C.forest} /></View>
      <Text style={[styles.name, styles.stationName]}>{station.name}</Text>
      <View style={styles.stationPrice} accessible
        accessibilityLabel={`${station.name}, ${fuelCode ?? 'fuel'}: ${price == null ? source : `${formatCurrency(price)} per liter, ${source}`}`}>
        <Text style={[styles.price, verifiedPrice && styles.verifiedPrice]}>{price == null ? '—' : formatCurrency(price)}
          {price != null ? <Text style={styles.priceUnit}>/L</Text> : null}</Text>
        <Text style={[styles.priceSource, verifiedPrice && styles.verifiedPrice]}>{source}</Text>
        {verifiedPrice ? <Text style={styles.priceDate}>Verified {formatDate(verifiedPrice.verifiedAt)}</Text> : null}
      </View>
    </View>
    {station.address ? <Text style={styles.secondary}>{station.address}</Text> : null}
    {station.operating_hours ? <View style={styles.row}>
      <Ionicons name="time-outline" size={14} color={C.forestMuted} />
      <Text style={styles.secondary}>{station.operating_hours}</Text>
    </View> : null}
    {station.fuel_types.length ? <View style={styles.chips}>
      {station.fuel_types.map((fuel, index) => <FuelTypeBadge key={`${fuel}-${index}`} fuelCode={fuel} label={fuel} />)}
    </View> : null}
    <View style={styles.chips}><Text style={styles.badge}>{station.source_url?.startsWith('https://doe.gov.ph/') ? 'DOE station register' : 'Official directory'}</Text></View>
  </View>;
});

export default function OfficialStationDirectory({
  slug = 'seaoil', company = 'SEAOIL', fuelCode, selectedArea = '', selectedRegion = '', doeSummary, unavailableLabel, expanded, onToggle,
}: {
  slug?: string;
  company?: string;
  fuelCode?: string;
  selectedArea?: string;
  selectedRegion?: string;
  unavailableLabel?: string;
  doeSummary?: { price: number | null; sourceLabel: string };
  onReport?: () => void;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const afterClose = useRef<(() => void) | null>(null);
  const finishClose = () => { const action = afterClose.current; afterClose.current = null; action?.(); };
  const closeDirectory = (action?: () => void) => { afterClose.current = action ?? null; setVisible(false); };
  useEffect(() => {
    if (visible || Platform.OS === 'ios') return;
    const frame = requestAnimationFrame(finishClose);
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  const [viewMode, setViewMode] = useState<'map' | 'list'>('map');
  const mapAvailable = !!fuelCode && isStationBrand(slug);
  const showMap = mapAvailable && viewMode === 'map';
  const [directory, setDirectory] = useState<{ slug: string; stations: OfficialStation[]; status: 'loading' | 'ready' | 'error' }>({ slug: '', stations: [], status: 'loading' });
  const stations = directory.slug === slug ? directory.stations : [];
  const status = directory.slug === slug ? directory.status : 'loading';
  const [query, setQuery] = useState('');
  const [showAllLocations, setShowAllLocations] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const priceKey = `${slug}:${fuelCode ?? ''}`;
  const [priceAttempt, setPriceAttempt] = useState(0);
  const [nationalAttempt, setNationalAttempt] = useState(0);
  const [national, setNational] = useState<{ key: string; loading: boolean; data: DirectoryNationwidePrices }>({
    key: '', loading: false, data: { rows: [], failedRegions: [] },
  });
  useEffect(() => {
    if (!visible || !fuelCode) return;
    let cancelled = false;
    setNational({ key: priceKey, loading: true, data: { rows: [], failedRegions: [] } });
    void fetchDirectoryNationwidePrices(slug, fuelCode).then(data => {
      if (!cancelled) setNational({ key: priceKey, loading: false, data });
    }).catch(() => {
      if (!cancelled) setNational({ key: priceKey, loading: false, data: { rows: [], failedRegions: DOE_REGIONS.map(region => region.code) } });
    });
    return () => { cancelled = true; };
  }, [visible, slug, fuelCode, priceKey, nationalAttempt]);
  const doeKey = `${slug}:${fuelCode ?? ''}:${selectedRegion}:${selectedArea}`;
  const suppliedDoe = typeof doeSummary?.price === 'number' && Number.isFinite(doeSummary.price) && doeSummary.price > 0 ? doeSummary.price : null;
  const [doeFallback, setDoeFallback] = useState<{ key: string; estimate: DirectoryDoeEstimate | null; status: 'loading' | 'ready' | 'error' }>({ key: '', estimate: null, status: 'ready' });
  useEffect(() => {
    if (!visible || !fuelCode || !selectedRegion || suppliedDoe != null) return;
    let cancelled = false;
    setDoeFallback(previous => ({ key: doeKey, estimate: previous.key === doeKey ? previous.estimate : null, status: 'loading' }));
    void fetchDirectoryDoeEstimate(slug, fuelCode, selectedRegion, selectedArea).then(estimate => {
      if (!cancelled) setDoeFallback({ key: doeKey, estimate, status: 'ready' });
    }).catch(() => { if (!cancelled) setDoeFallback({ key: doeKey, estimate: null, status: 'error' }); });
    return () => { cancelled = true; };
  }, [visible, slug, fuelCode, selectedRegion, selectedArea, doeKey, suppliedDoe, priceAttempt]);

  const [showPriceInfo, setShowPriceInfo] = useState(false);
  const [stationPrices, setStationPrices] = useState<{
    key: string; status: 'loading' | 'ready' | 'error'; rows: DirectoryVerifiedPrice[];
  }>({ key: '', status: 'ready', rows: [] });
  useEffect(() => {
    if (!visible || !fuelCode) return;
    let cancelled = false;
    setStationPrices(previous => ({ key: priceKey, status: 'loading', rows: previous.key === priceKey ? previous.rows : [] }));
    void fetchDirectoryVerifiedPrices(slug, fuelCode).then(rows => {
      if (!cancelled) setStationPrices({ key: priceKey, status: 'ready', rows });
    }).catch(() => {
      if (!cancelled) setStationPrices({ key: priceKey, status: 'error', rows: [] });
    });
    return () => { cancelled = true; };
  }, [visible, slug, fuelCode, priceKey, priceAttempt]);
  // Recheck while viewing so newly verified reports and expired prices update.
  useEffect(() => {
    if (!visible || !fuelCode) return;
    const timer = setInterval(() => setPriceAttempt(value => value + 1), 60_000);
    return () => clearInterval(timer);
  }, [visible, fuelCode]);
  const verifiedPrices = useMemo(() => directoryVerifiedPriceIndex(
    stationPrices.key === priceKey ? stationPrices.rows : [], fuelCode ?? ''
  ), [stationPrices, priceKey, fuelCode]);
  const priceStatus = stationPrices.key === priceKey ? stationPrices.status : 'loading';

  useEffect(() => {
    if (!visible && !expanded) return;
    let cancelled = false;
    setDirectory({ slug, stations: [], status: 'loading' });
    fetchOfficialStationDirectory(slug).then((rows) => {
      if (cancelled) return;
      setDirectory({ slug, stations: rows, status: 'ready' });
    }).catch(() => { if (!cancelled) setDirectory({ slug, stations: [], status: 'error' }); });
    return () => { cancelled = true; };
  }, [slug, attempt, visible, expanded]);
  useEffect(() => { setQuery(''); setShowAllLocations(false); }, [selectedArea, selectedRegion, slug]);
  const areaSupported = isSupportedStationArea(selectedArea) && isSupportedStationRegion(selectedRegion);
  const regionLabel = DOE_REGIONS.find((item) => item.code === selectedRegion)?.name ?? '';
  const scopeLabel = areaSupported ? [regionLabel, selectedArea].filter(Boolean).join(' • ') : '';
  const fallback = doeFallback.key === doeKey ? doeFallback.estimate : null;
  const doePrice = suppliedDoe ?? fallback?.price ?? null;
  const doeArea = suppliedDoe != null ? selectedArea : fallback?.areaName ?? '';
  const doeScope = doeArea || regionLabel || selectedRegion;
  const doeLoading = suppliedDoe == null && !!fuelCode && !!selectedRegion && (doeFallback.key !== doeKey || doeFallback.status === 'loading');

  const areaStations = useMemo(() => filterStationGeography(stations, selectedRegion, selectedArea), [stations, selectedRegion, selectedArea]);
  const doeStationIds = useMemo(() => new Set(areaStations.map(station => station.id)), [areaStations]);
  const doeSourceFor = useCallback((stationId: string | null) => stationId && doeStationIds.has(stationId) && doeArea === selectedArea
    ? `${doeArea ? 'DOE area estimate' : 'DOE regional estimate'}${doeScope ? ` · ${doeScope}` : ''}`
    : `DOE reference${doeScope ? ` · ${doeScope}` : ''}`, [doeStationIds, doeArea, selectedArea, doeScope]);
  const stationIndex = useMemo(() => new Map(stations.map(station => [station.id, station])), [stations]);
  // Repeated viewport updates reuse address estimates instead of re-scanning
  // all regional aliases for every station on the JS thread.
  const estimateCache = useMemo(() => new Map<string, ReturnType<typeof directoryDoePriceForStation>>(), [national, priceKey]);
  const getMapPrice = useCallback((stationId: string | null, location?: { address: string | null }): DirectoryMapPrice => {
    const verified = stationId ? verifiedPrices.get(stationId) : undefined;
    if (verified) return { price: verified.price, source: 'Community verified', kind: 'verified', verifiedAt: verified.verifiedAt };
    const station: Pick<OfficialStation, 'address' | 'region'> | undefined = (stationId ? stationIndex.get(stationId) : undefined) ?? location;
    const addressKey = `${station?.region?.code ?? ''}|${station?.address ?? ''}`;
    let estimate = estimateCache.get(addressKey);
    if (estimate === undefined) {
      estimate = station && national.key === priceKey ? directoryDoePriceForStation(station, national.data.rows) : null;
      estimateCache.set(addressKey, estimate);
    }
    const region = estimate ? DOE_REGIONS.find(item => item.code === estimate.regionCode)?.name ?? estimate.regionCode : '';
    return estimate ? { price: estimate.price, source: `DOE ${estimate.areaName ? 'area' : 'regional'} estimate · ${estimate.areaName || region}`, kind: 'doe' }
      : { price: null, source: national.key !== priceKey || national.loading ? 'Loading DOE price…' : 'No DOE price for this location', kind: 'unavailable' };
  }, [verifiedPrices, stationIndex, estimateCache, national, priceKey]);
  const verifiedIds = useMemo(() => new Set(verifiedPrices.keys()), [verifiedPrices]);
  const mapDirectory = useMemo(() => {
    const records = new Map(stations.map(station => [station.id, station]));
    for (const report of verifiedPrices.values()) {
      if (report.stationName && report.latitude != null && report.longitude != null) {
        records.set(report.stationId, { ...records.get(report.stationId), id: report.stationId, name: report.stationName, address: report.address ?? null,
          latitude: report.latitude, longitude: report.longitude, google_place_id: report.googlePlaceId ?? records.get(report.stationId)?.google_place_id, operating_hours: null, fuel_types: fuelCode ? [fuelCode] : [],
          source_url: null, last_synced_at: null });
      }
    }
    return Array.from(records.values());
  }, [stations, verifiedPrices, fuelCode]);
  const visibleStations = showAllLocations ? stations : areaStations;
  const indexed = useMemo(() => visibleStations.map((station) => ({ station, text: stationSearchText(station) })), [visibleStations]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return indexed.filter(({ text }) => !needle || text.includes(needle)).map(({ station }) => station);
  }, [indexed, query]);
  const countLabel = status === 'ready'
    ? areaSupported
      ? `${areaStations.length} official stations${selectedArea || regionLabel ? ` in ${selectedArea || regionLabel}` : ''}`
      : "Station filtering isn't available for this area yet."
    : status === 'error' ? 'Directory unavailable · Tap View stations to retry' : 'Browse station locations';
  return <>
    <CompanyEstimateCard company={company} slug={slug} fuelCode={fuelCode}
      price={doeSummary?.price} unavailableLabel={unavailableLabel} sourceLabel={doeSummary?.sourceLabel ?? 'Official station directory'}
      subtitle={countLabel} expanded={expanded} onToggle={onToggle} children={null}
      onViewStations={() => {
        setStationPrices({ key: priceKey, status: fuelCode ? 'loading' : 'ready', rows: [] });
        setShowAllLocations(!!fuelCode);
        setViewMode(mapAvailable ? 'map' : 'list'); setVisible(true); if (status === 'error') setAttempt((value) => value + 1);
      }} />
    {visible || afterClose.current ? <Modal visible={visible} animationType="none" onDismiss={finishClose} onRequestClose={() => closeDirectory()}>
      {visible ? <SafeAreaView style={styles.screen}>
        <View style={styles.heading}>
          <BrandMark brand={company} slug={slug} size="sm" />
          <View style={{ flex: 1 }}><Text style={styles.title}>{company} Stations</Text>{!showMap && scopeLabel && !showAllLocations ? <Text style={styles.name}>{scopeLabel}</Text> : null}<Text style={styles.secondary}>{showMap ? 'Explore stations on Google Maps' : status === 'ready' ? `${visibleStations.length} official locations` : 'Official station directory'}</Text></View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close station directory" hitSlop={12} onPress={() => closeDirectory()}><Ionicons name="close" size={24} color={C.forest} /></Pressable>
        </View>
        <View style={styles.explanation}>
          <View style={styles.priceInfoRow}>
            {fuelCode ? <View style={styles.selectedFuel}><FuelTypeBadge fuelCode={fuelCode} /></View> : null}
            <Pressable accessibilityRole="button" accessibilityLabel="About station prices" accessibilityState={{ expanded: showPriceInfo }}
              onPress={() => setShowPriceInfo(value => !value)} style={styles.priceInfoButton}>
              <Ionicons name="information-circle-outline" size={18} color={C.forestMuted} /><Text style={styles.secondary}>Price info</Text>
            </Pressable>
          </View>
          {showPriceInfo ? <Text style={styles.secondary}>Verified prices apply to the exact station. DOE figures are area or regional estimates; pump prices may differ.</Text> : null}
          {visible && fuelCode && national.key === priceKey && national.data.failedRegions.length ? <Pressable
            accessibilityRole="button" accessibilityLabel="Retry nationwide DOE prices" style={styles.priceRetry} onPress={() => setNationalAttempt(value => value + 1)}>
            <Text style={styles.priceRetryText}>Some regional prices could not load. Retry</Text>
          </Pressable> : null}
          {visible && !showMap && !showAllLocations && doeLoading ? <Text style={styles.priceNotice}>Loading DOE reference…</Text> : null}
          {visible && !showMap && !showAllLocations && !doeLoading && suppliedDoe == null && doeFallback.key === doeKey && doeFallback.status === 'error' ? <View>
            <Text style={styles.priceNotice}>DOE prices could not be loaded.</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Retry DOE prices" onPress={() => setPriceAttempt(value => value + 1)} style={styles.priceRetry}>
              <Text style={styles.priceRetryText}>Retry DOE prices</Text>
            </Pressable>
          </View> : null}
          {visible && fuelCode && priceStatus === 'loading' ? <Text style={styles.priceNotice}>Checking verified station prices…</Text> : null}
          {visible && fuelCode && priceStatus === 'error' ? <View>
            <Text style={styles.priceNotice}>Community prices could not be checked. Available DOE references are shown.</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Retry station prices" onPress={() => setPriceAttempt(value => value + 1)} style={styles.priceRetry}>
              <Text style={styles.priceRetryText}>Retry station prices</Text>
            </Pressable>
          </View> : null}
        </View>
        {mapAvailable ? <View style={styles.viewToggle}><SegmentedToggle compact accessibilityLabel="Station directory view"
          options={[{ value: 'map', label: 'Map' }, { value: 'list', label: 'List' }]} value={viewMode} onChange={setViewMode} /></View> : null}
        {showMap && visible ? <DirectoryStationMap key={slug} slug={slug} stations={mapDirectory} verifiedIds={verifiedIds} selectedRegion={selectedRegion} fuelCode={fuelCode}
          preferredCenter={selectedArea ? areaStations.find(station => station.latitude != null && station.longitude != null) : undefined}
          getPrice={getMapPrice} onClose={() => closeDirectory()} onNavigate={closeDirectory} onViewList={() => setViewMode('list')} /> : <>
        {selectedRegion || selectedArea ? <View style={styles.scopeToggle}>
          {[{ label: 'Selected area', all: false }, { label: 'All locations', all: true }].map((item) => (
            <Pressable key={item.label} accessibilityRole="button" accessibilityLabel={item.label}
              accessibilityState={{ selected: showAllLocations === item.all }} onPress={() => { setShowAllLocations(item.all); setQuery(''); }}
              style={[styles.scopeButton, showAllLocations === item.all && styles.scopeActive]}>
              <Text style={[styles.scopeLabel, showAllLocations === item.all && styles.scopeActiveLabel]}>{item.label}</Text>
            </Pressable>
          ))}
        </View> : null}
        <View style={styles.search}>
          <Ionicons name="search-outline" size={19} color={C.forestMuted} />
          <TextInput accessibilityLabel="Search station name or address" placeholder="Station name or address" placeholderTextColor={C.forestMuted} value={query} onChangeText={setQuery} autoCorrect={false} autoCapitalize="none" style={styles.input} />
          {query ? <Pressable accessibilityRole="button" accessibilityLabel="Clear station search" hitSlop={8} onPress={() => setQuery('')}><Ionicons name="close-circle" size={19} color={C.forestMuted} /></Pressable> : null}
        </View>
        {status === 'loading' ? <View style={styles.empty}><ActivityIndicator color={C.forest} /><Text style={styles.secondary}>Loading stations…</Text></View> : null}
        {status === 'error' ? <View style={styles.empty}><Text style={styles.name}>Couldn't load stations</Text><Text style={styles.secondary}>Please check your connection and try again.</Text><Pressable accessibilityRole="button" onPress={() => setAttempt((value) => value + 1)} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable></View> : null}
        {status === 'ready' ? <>
          <Text style={styles.count}>{filtered.length} station{filtered.length === 1 ? '' : 's'}</Text>
          <FlatList data={filtered} keyExtractor={(station) => station.id} extraData={[stationPrices, doeFallback, suppliedDoe, national, showAllLocations]} renderItem={({ item }) => <StationCard station={item} fuelCode={fuelCode}
            verifiedPrice={verifiedPrices.get(item.id)}
            doePrice={fuelCode ? showAllLocations ? getMapPrice(item.id).price : doePrice : null} doeLoading={showAllLocations ? national.key !== priceKey || national.loading : doeLoading}
            doeSource={showAllLocations ? getMapPrice(item.id).source : doeSourceFor(item.id)} />} refreshing={visible && !!fuelCode && (priceStatus === 'loading' || doeLoading || national.loading)} onRefresh={() => { setPriceAttempt(value => value + 1); setNationalAttempt(value => value + 1); }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={10} maxToRenderPerBatch={10} contentContainerStyle={styles.list} ListEmptyComponent={<View style={styles.empty}><Text style={styles.name}>No stations found</Text><Text style={styles.secondary}>{query.trim() ? 'Try a different station name or address.' : selectedArea || selectedRegion ? (areaSupported ? `No official ${company} stations found for this area.` : "Station filtering isn't available for this area yet.") : 'Official stations will appear here when available.'}</Text></View>} />
        </> : null}
        </>}
      </SafeAreaView> : null}
    </Modal> : null}
  </>;
}

const styles = StyleSheet.create({
  viewToggle: { marginHorizontal: 14 },
  stationName: { flex: 1, minWidth: 0 },
  stationPrice: { alignItems: 'flex-end', maxWidth: '46%', minWidth: 88, gap: 2 },
  price: { fontSize: 19, lineHeight: 25, fontWeight: '700', color: C.forestDark },
  priceUnit: { fontSize: 11, fontWeight: '500' },
  priceSource: { fontSize: 11, lineHeight: 16, color: C.forestMuted, textAlign: 'right' },
  priceDate: { fontSize: 10, lineHeight: 15, color: C.forestMuted, textAlign: 'right' },
  verifiedPrice: { color: C.forest },
  selectedFuel: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  priceNotice: { color: C.forestMuted, fontSize: 12, lineHeight: 18, marginTop: 8 },
  priceRetry: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  priceRetryText: { color: C.forest, fontSize: 12, fontWeight: '600' },
  scopeToggle: { flexDirection: 'row', gap: 8, marginHorizontal: 20, marginBottom: 14 },
  scopeButton: { paddingHorizontal: 14, minHeight: 40, justifyContent: 'center', borderRadius: 12, backgroundColor: C.cream },
  scopeActive: { backgroundColor: C.forestDark },
  scopeLabel: { color: C.textMuted, fontSize: 12, fontWeight: '600' },
  scopeActiveLabel: { color: C.white },
  screen: { flex: 1, backgroundColor: C.creamLight },
  heading: { flexDirection: 'row', alignItems: 'center', padding: 14, paddingBottom: 8, gap: 10 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', color: C.forestDark },
  priceInfoRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  priceInfoButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  explanation: { marginHorizontal: 14, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  icon: { width: 36, height: 36, borderRadius: 12, backgroundColor: C.forestGlow, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.forestDark, fontSize: 15, fontWeight: '600' },
  secondary: { color: C.forestMuted, fontSize: 12, lineHeight: 18, flexShrink: 1 },
  search: { marginHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 46, borderRadius: 14, backgroundColor: C.white, borderWidth: 1, borderColor: C.forestBorder },
  input: { flex: 1, minWidth: 0, color: C.forestDark, paddingVertical: 12, fontSize: 14 },
  count: { marginHorizontal: 20, marginVertical: 12, fontSize: 12, color: C.forestMuted },
  list: { paddingHorizontal: 20, paddingBottom: 24 },
  card: { backgroundColor: C.glassFillStrong, borderColor: C.glassBorderSubtle, borderWidth: 1, borderRadius: 18, padding: 14, gap: 10, marginBottom: 12, shadowColor: C.forest, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 5 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  fuel: { backgroundColor: C.cream, color: C.forest, borderRadius: 9, paddingHorizontal: 8, paddingVertical: 4, fontSize: 11 },
  badge: { backgroundColor: palette.primarySoft, color: C.forestMuted, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4, fontSize: 10 },
  empty: { padding: 24, gap: 12, alignItems: 'center' },
  retry: { backgroundColor: C.forest, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 12 },
  retryText: { color: C.creamLight, fontWeight: '600' },
});
