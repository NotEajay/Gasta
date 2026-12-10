import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Text } from '@/components/Themed';
import BrandMark from '@/components/ui/BrandMark';
import SegmentedToggle from '@/components/ui/SegmentedToggle';
import DirectoryStationMap from '@/components/prices/DirectoryStationMap';
import { GasTaColors as C, radii, spacing } from '@/constants/Theme';
import { fetchCompanyReportStations, stationSearchText, type ReportStation } from '@/lib/services/stationDirectory';
import { isStationBrand } from '@/lib/services/googlePlacesAutocomplete';
import { regionFromCoordinates } from '@/lib/services/location';
import { stageDirectoryReport } from '@/lib/services/directoryReportSelection';
import type { DirectoryMapStation } from '@/lib/directoryStationMap';

export type ReportStationContext = {
  company: string; slug: string; region: string; area: string; fuelType: string;
  doeContext: string; source?: 'community-general';
};
const NO_VERIFIED_IDS = new Set<string>();
const selectionPrice = () => ({ price: null, source: 'Report the price you observed', kind: 'unavailable' as const });
export default function ReportStationSelector({ context, onClose }: {
  context: ReportStationContext | null; onClose: () => void;
}) {
  const router = useRouter();
  const [visible, setVisible] = useState(false);
  const [rows, setRows] = useState<ReportStation[]>([]);
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'map' | 'list'>('map');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<Record<string, string> | null>(null);
  const closing = useRef(false);
  const mapped = !!context && isStationBrand(context.slug);
  useEffect(() => {
    if (!context) return;
    closing.current = false; pending.current = null;
    setVisible(true); setQuery(''); setView(isStationBrand(context.slug) ? 'map' : 'list'); setRows([]); setStatus('loading');
    let cancelled = false;
    void fetchCompanyReportStations(context.slug).then(stations => {
      if (!cancelled) { setRows(stations); setStatus('ready'); }
    }).catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, [context, attempt]);
  const indexed = useMemo(() => rows.map(station => ({ station, text: stationSearchText(station) })), [rows]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return indexed.filter(({ text }) => !needle || text.includes(needle)).map(({ station }) => station);
  }, [indexed, query]);
  const finishClose = () => {
    if (!closing.current) return;
    closing.current = false;
    const params = pending.current; pending.current = null;
    onClose();
    if (params) router.push({ pathname: '/(tabs)/prices/report', params });
  };
  // Dismiss the native modal before navigating, so it cannot cover the form.
  useEffect(() => {
    if (visible || Platform.OS === 'ios' || !closing.current) return;
    const frame = requestAnimationFrame(finishClose);
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  const close = (identity?: Record<string, string>) => {
    if (closing.current || !context) return;
    pending.current = identity ? {
      region: context.region, fuel_type: context.fuelType, ...identity,
      source: context.source ?? 'directory-map', company_slug: context.slug, area: context.area,
    } : null;
    closing.current = true; setVisible(false);
  };
  const pick = (station: DirectoryMapStation) => {
    if (!context) return;
    const stored = rows.find(row => row.id === station.directoryStationId);
    const region = stored?.region?.code ?? regionFromCoordinates(station.latitude, station.longitude);
    close({ region, ...(station.directoryStationId ? { station_id: station.directoryStationId } : {
      map_selection: stageDirectoryReport({ placeId: station.placeId, name: station.name, address: station.address,
        latitude: station.latitude, longitude: station.longitude, companySlug: context.slug }),
    }) });
  };
  return <Modal visible={visible} animationType="none" onDismiss={finishClose} onRequestClose={() => close()}>
    {visible && context ? <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <BrandMark brand={context.company} slug={context.slug} size="sm" />
        <View style={{ flex: 1 }}><Text style={styles.title}>Choose your station</Text><Text style={styles.meta}>{context.company} · Report the pump price you saw</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close station selector" hitSlop={12} onPress={() => close()}><Ionicons name="close" size={24} color={C.forest} /></Pressable>
      </View>
      {mapped ? <View style={styles.toggle}><SegmentedToggle compact accessibilityLabel="Reporting station view" options={[{ value: 'map', label: 'Map' }, { value: 'list', label: 'List' }]} value={view} onChange={setView} /></View> : null}
      {mapped && view === 'map' ? <DirectoryStationMap slug={context.slug} stations={rows} verifiedIds={NO_VERIFIED_IDS}
        selectedRegion={context.region} fuelCode={context.fuelType} getPrice={selectionPrice}
        onPickStation={pick} onClose={() => close()} onViewList={() => setView('list')} /> : <>
        <View style={styles.search}><Ionicons name="search-outline" size={18} color={C.forestMuted} /><TextInput accessibilityLabel="Search station or address" placeholder="Search station or address" placeholderTextColor={C.forestMuted} autoCorrect={false} value={query} onChangeText={setQuery} style={styles.input} /></View>
        {status === 'loading' ? <View style={styles.emptyWrap}><ActivityIndicator color={C.forest} /><Text style={styles.meta}>Loading stations…</Text></View> : status === 'error' ? <View style={styles.emptyWrap}><Text style={styles.title}>Couldn't load the list</Text><Pressable accessibilityRole="button" onPress={() => setAttempt(value => value + 1)} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable></View> :
          <FlatList data={matches} keyExtractor={station => station.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={10} maxToRenderPerBatch={10} contentContainerStyle={styles.list} renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityLabel={`Report a price at ${item.name}`} onPress={() => close({ station_id: item.id, region: item.region?.code ?? context.region })} style={({ pressed }) => [styles.card, pressed && { opacity: 0.7 }]}>
            <Ionicons name="location-outline" size={20} color={C.forest} /><View style={{ flex: 1 }}><Text style={styles.name}>{item.name}</Text>{item.address ? <Text style={styles.meta}>{item.address}</Text> : null}</View><Ionicons name="chevron-forward" size={18} color={C.forest} />
          </Pressable>} ListEmptyComponent={<View style={styles.emptyWrap}><Text style={styles.title}>No stations found</Text><Text style={styles.meta}>{query.trim() ? 'Try a different name or address.' : 'Try the map to discover nearby stations.'}</Text></View>} />}
      </>}
      <Pressable accessibilityRole="button" accessibilityLabel="Station missing? Enter its details" onPress={() => close({ brand: context.company })} style={styles.manual}><Text style={styles.meta}>Station missing? Enter its details</Text><Ionicons name="chevron-forward" size={15} color={C.forestMuted} /></Pressable>
    </SafeAreaView> : null}
  </Modal>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.creamLight },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  toggle: { marginHorizontal: spacing.md }, title: { color: C.forestDark, fontSize: 18, fontWeight: '700' },
  name: { color: C.forestDark, fontSize: 14, fontWeight: '600' }, meta: { color: C.forestMuted, fontSize: 12, lineHeight: 18 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, margin: spacing.md, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: C.forestBorder, backgroundColor: C.white },
  input: { flex: 1, color: C.forestDark, paddingVertical: 12, minHeight: 46 },
  list: { padding: spacing.md, paddingTop: 0 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: radii.md, borderWidth: 1, borderColor: C.glassBorderSubtle, backgroundColor: C.glassFillStrong, marginBottom: 10 },
  emptyWrap: { alignItems: 'center', gap: 12, padding: 24 },
  retry: { backgroundColor: C.forest, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12 }, retryText: { color: C.creamLight, fontWeight: '600' },
  manual: { flexDirection: 'row', minHeight: 44, alignItems: 'center', justifyContent: 'center', gap: 6, padding: 10 },
});
