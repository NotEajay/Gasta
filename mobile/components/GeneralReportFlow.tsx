import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from '@/components/Themed';
import BrandMark from '@/components/ui/BrandMark';
import ReportStationSelector, { type ReportStationContext } from '@/components/ReportStationSelector';
import { GasTaColors as C, radii, spacing } from '@/constants/Theme';
import { fetchOilCompanies } from '@/lib/services/communityReports';
import { getCachedLocation, regionFromCoordinates } from '@/lib/services/location';

type Company = { id: string; name: string; slug: string };
export default function GeneralReportFlow({ open, onClose, initial }: {
  open: boolean; onClose: () => void;
  initial?: { company: string; region: string; area: string };
}) {
  const [visible, setVisible] = useState(false);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [context, setContext] = useState<ReportStationContext | null>(null);
  const transition = useRef<{ context: ReportStationContext | null } | null>(null);
  const region = () => {
    const location = getCachedLocation();
    return initial?.region || (location ? regionFromCoordinates(location.latitude, location.longitude) : '');
  };
  const finishClose = () => {
    const next = transition.current;
    if (!next) return;
    transition.current = null;
    if (next.context) setContext(next.context);
    else onClose();
  };
  useEffect(() => {
    if (visible || Platform.OS === 'ios' || !transition.current) return;
    const frame = requestAnimationFrame(finishClose);
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  const close = (next: ReportStationContext | null = null) => {
    if (transition.current) return;
    transition.current = { context: next }; setVisible(false);
  };
  const choose = (company: Company) => close({ company: company.name, slug: company.slug, region: region(),
    area: initial?.area ?? '', fuelType: 'RON_91', doeContext: '', source: 'community-general' });
  useEffect(() => {
    if (!open) return;
    setVisible(true); setContext(null); setQuery(''); setStatus('loading'); transition.current = null;
    let cancelled = false;
    void fetchOilCompanies().then(rows => {
      if (cancelled) return;
      setCompanies(rows); setStatus('ready');
      const resumed = rows.find(row => row.slug === initial?.company);
      if (resumed) choose(resumed);
    }).catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, [open, initial, attempt]);
  const matches = companies.filter(company => company.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <Modal visible={visible} animationType="none" onDismiss={finishClose} onRequestClose={() => close()}>
      {visible ? <SafeAreaView style={styles.screen}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}><Text style={styles.eyebrow}>REPORT A PRICE · 1 OF 2</Text><Text style={styles.title}>Which fuel company?</Text><Text style={styles.meta}>Next, find the exact station on the map.</Text></View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close reporting flow" hitSlop={12} onPress={() => close()}><Ionicons name="close" size={24} color={C.forest} /></Pressable>
        </View>
        <View style={styles.search}><Ionicons name="search-outline" size={18} color={C.forestMuted} /><TextInput accessibilityLabel="Search fuel companies" value={query} onChangeText={setQuery} placeholder="Search company" placeholderTextColor={C.forestMuted} autoCorrect={false} style={styles.input} /></View>
        {status === 'loading' ? <View style={styles.empty}><ActivityIndicator color={C.forest} /><Text style={styles.meta}>Loading companies…</Text></View> : status === 'error' ? <View style={styles.empty}><Text style={styles.meta}>Couldn't load companies.</Text><Pressable accessibilityRole="button" style={styles.primary} onPress={() => setAttempt(value => value + 1)}><Text style={styles.primaryText}>Try again</Text></Pressable></View> :
          <FlatList data={matches} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled" initialNumToRender={12} contentContainerStyle={styles.content} renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityLabel={`Choose ${item.name}`} style={({ pressed }) => [styles.company, pressed && { opacity: 0.7 }]} onPress={() => choose(item)}>
            <BrandMark brand={item.name} slug={item.slug} size="sm" /><Text style={[styles.name, { flex: 1 }]}>{item.name}</Text><Ionicons name="chevron-forward" size={18} color={C.forest} />
          </Pressable>} ListEmptyComponent={<View style={styles.empty}><Text style={styles.meta}>No matching companies.</Text></View>} />}
      </SafeAreaView> : null}
    </Modal>
    <ReportStationSelector context={context} onClose={() => { setContext(null); onClose(); }} />
  </>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.creamLight }, header: { flexDirection: 'row', gap: 12, alignItems: 'center', padding: spacing.lg },
  eyebrow: { color: C.forest, fontSize: 10, letterSpacing: 1, fontWeight: '700', marginBottom: 8 },
  title: { color: C.forestDark, fontSize: 23, fontWeight: '700', marginBottom: 6 }, meta: { color: C.forestMuted, fontSize: 12, lineHeight: 18 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: spacing.lg, marginBottom: 16, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: C.forestBorder, backgroundColor: C.white },
  input: { flex: 1, minHeight: 46, color: C.forestDark },
  name: { color: C.forestDark, fontSize: 14, fontWeight: '600' }, content: { padding: spacing.lg, paddingTop: 0 },
  company: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, marginBottom: 10, borderRadius: radii.md, borderWidth: 1, borderColor: C.forestBorder, backgroundColor: C.white },
  primary: { alignItems: 'center', borderRadius: 14, backgroundColor: C.forest, padding: 14 }, primaryText: { color: C.white, fontWeight: '600' },
  empty: { alignItems: 'center', gap: 12, padding: 24 },
});
