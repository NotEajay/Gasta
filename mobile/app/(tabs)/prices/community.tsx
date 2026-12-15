import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { floatingNavContentInset } from '@/app/(tabs)/_layout';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, FlatList, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import AuthPrompt from '@/components/AuthPrompt';
import SupabaseSetupBanner from '@/components/SupabaseSetupBanner';
import CommunityReportCard from '@/components/CommunityReportCard';
import GeneralReportFlow from '@/components/GeneralReportFlow';
import EmptyState from '@/components/ui/EmptyState';
import LoadingState from '@/components/ui/LoadingState';
import { VERIFY_CONFIRMATIONS_REQUIRED } from '@/constants/communityReports';
import { GasTaColors as C, colors, palette, radii, spacing } from '@/constants/Theme';
import { useAuth } from '@/context/AuthProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { formatCurrency } from '@/lib/format';
import {
  canDeleteCommunityReport, communityReportMatchesRecency, setPriceVote, isExpiredCommunityReport,
  deleteCommunityReport, fetchCommunityReports,
  fetchMyCommunityReports, fetchPendingReports,
  type CommunityRecency, type PendingCommunityReport, type CommunityReport,
} from '@/lib/services/communityReports';
import { isSupabaseConfigured } from '@/lib/supabase';
import { Text } from '@/components/Themed';

const RECENCY_OPTIONS: { value: CommunityRecency; label: string }[] = [
  { value: 'recent', label: 'Recent' }, { value: '7days', label: 'Last 7 Days' },
  { value: '30days', label: 'Last 30 Days' }, { value: 'past', label: 'Past' },
];
type Result = { type: 'confirmation' | 'success' | 'error'; operation: 'confirm' | 'delete'; title: string; message: string };
export default function CommunityPricesScreen() {
  const router = useRouter();
  const { contentMaxWidth } = useResponsive();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ report_flow?: string; report_company?: string; report_region?: string; report_area?: string; report_request?: string }>();
  const { user, loading: authLoading } = useAuth();
  const [reports, setReports] = useState<CommunityReport[]>([]);
  const [pendingAwaiting, setPendingAwaiting] = useState<PendingCommunityReport[]>([]);
  const [mine, setMine] = useState<PendingCommunityReport[]>([]);
  useEffect(() => setMine([]), [user?.id]);
  const [recency, setRecency] = useState<CommunityRecency>('recent');
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState<'community' | 'pending' | 'mine'>('community');
  const [clock, setClock] = useState(() => new Date());
  const [busyFeeds, setBusyFeeds] = useState({ community: true, pending: true, mine: true });
  useEffect(() => { const timer = setInterval(() => setClock(new Date()), 60_000); return () => clearInterval(timer); }, []);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingCommunityReport | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const actionBusy = useRef(false);
  const loadSequence = useRef(0);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportInitial, setReportInitial] = useState<{ company: string; region: string; area: string } | undefined>();
  const lastResume = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (params.report_flow !== 'community-general' || !params.report_request || lastResume.current === params.report_request) return;
    lastResume.current = params.report_request;
    setReportInitial({ company: params.report_company ?? '', region: params.report_region ?? '', area: params.report_area ?? '' });
    setReportOpen(true);
  }, [params.report_flow, params.report_request, params.report_company, params.report_region, params.report_area]);

  const load = useCallback(async () => {
    if (!isSupabaseConfigured) { setLoading(false); return; }
    const sequence = ++loadSequence.current;
    setLoadError(null);
    setBusyFeeds({ community: true, pending: true, mine: true });
    const read = async (key: 'community' | 'pending' | 'mine', fetch: () => Promise<PendingCommunityReport[]>, save: (rows: PendingCommunityReport[]) => void) => {
      try {
        const rows = await fetch();
        if (sequence === loadSequence.current) save(rows);
      } catch {
        if (sequence === loadSequence.current) setLoadError("Some prices couldn't load. Pull to refresh or try again.");
      } finally {
        if (sequence === loadSequence.current) { setBusyFeeds(previous => ({ ...previous, [key]: false })); setLoading(false); }
      }
    };
    await Promise.allSettled([
      read('community', () => fetchCommunityReports(200, { recency }), setReports),
      read('pending', () => fetchPendingReports(50), setPendingAwaiting),
      read('mine', () => user ? fetchMyCommunityReports(user.id) : Promise.resolve([]), setMine),
    ]);
    if (sequence === loadSequence.current) setRefreshing(false);
  }, [user, recency]);
  useFocusEffect(useCallback(() => { void load(); return () => { loadSequence.current++; }; }, [load]));
  const displayedReports = useMemo(() => reports.filter((report) => communityReportMatchesRecency(report.created_at, recency)), [reports, recency]);

  const handleVote = async (report: PendingCommunityReport, direction: 1 | -1) => {
    if (!user || actionBusy.current || report.reported_by === user.id) return;
    actionBusy.current = true;
    setConfirmingId(report.id);
    try {
      await setPriceVote(report.id, report.my_price_vote === direction ? 0 : direction);
      await load();
    } catch {
      setResult({ type: 'error', operation: 'confirm', title: "Couldn't save vote",
        message: 'Refresh the feed and check whether this price is still active.' });
    } finally { actionBusy.current = false; setConfirmingId(null); }
  };
  const requestDelete = (report: PendingCommunityReport) => {
    if (actionBusy.current || !canDeleteCommunityReport(report.status) || report.reported_by !== user?.id) return;
    setPendingDelete(report);
    setResult({ type: 'confirmation', operation: 'delete', title: 'Delete price report?', message: `Your ${formatCurrency(report.reported_price)}/L report for ${report.station?.name ?? 'this station'} will be removed.` });
  };
  const runDelete = async () => {
    const report = pendingDelete;
    if (!report || actionBusy.current || !canDeleteCommunityReport(report.status) || report.reported_by !== user?.id) return;
    actionBusy.current = true; setDeletingId(report.id);
    try {
      await deleteCommunityReport(report.id);
      setMine((rows) => rows.filter((row) => row.id !== report.id));
      void load();
      setResult({ type: 'success', operation: 'delete', title: 'Report deleted', message: 'Your reported price was removed.' });
    } catch {
      setResult({ type: 'error', operation: 'delete', title: "Couldn't delete report", message: "Couldn't delete this report. Please try again." });
    } finally { actionBusy.current = false; setDeletingId(null); }
  };
  const closeResult = () => { if (!actionBusy.current) { setResult(null); setPendingDelete(null); } };
  if (!isSupabaseConfigured) return <View style={styles.flex}><SupabaseSetupBanner /></View>;
  if (authLoading) return <LoadingState message="Loading your account…" />;
  const awaiting = pendingAwaiting.filter(report => !isExpiredCommunityReport(report, clock));
  const data = panel === 'community' ? displayedReports : panel === 'pending' ? awaiting : mine;
  const actionFor = (report: PendingCommunityReport) => panel === 'mine'
    ? canDeleteCommunityReport(report.status) ? <Pressable accessibilityRole="button" accessibilityLabel={`Delete your report at ${report.station?.name ?? 'this station'}`} disabled={deletingId !== null || confirmingId !== null} onPress={() => requestDelete(report)} style={styles.deleteButton}><Ionicons name="trash-outline" size={14} color={C.error} /><Text style={styles.deleteText}>{deletingId === report.id ? 'Deleting…' : 'Delete report'}</Text></Pressable>
      : <Text style={styles.meta}>This report stays in your history.</Text>
    : user && report.reported_by !== user.id && !isExpiredCommunityReport(report, clock)
      && ['pending', 'needs_review', 'verified'].includes(report.status)
      ? <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center',
          backgroundColor: C.cream, borderRadius: 14, borderWidth: 1, borderColor: C.glassBorderSubtle, padding: 3 }}>
          {([1, -1] as const).map(direction => {
            const up = direction === 1;
            const selected = report.my_price_vote === direction;
            const color = up ? '#9A3412' : '#1D4ED8';
            const tint = up ? '#FFEDD5' : '#DBEAFE';
            const score = report.confirmation_count - (report.dispute_count ?? 0);
            return <View key={direction} style={{ flexDirection: 'row', alignItems: 'center' }}>
              {!up && <View style={{ minWidth: 43, paddingHorizontal: 5, alignItems: 'center' }}>
                <Text accessibilityLiveRegion="polite" accessibilityLabel={`Vote score ${score}`}
                  style={{ color: C.forestDark, fontSize: 17, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                  {score > 0 ? `+${score}` : score}
                </Text>
                <Text style={{ color: C.forestMuted, fontSize: 10 }}>Score</Text>
              </View>}
              <Pressable accessibilityRole="button"
                accessibilityLabel={up ? 'Upvote accurate price' : 'Downvote inaccurate price'}
                accessibilityHint={selected ? 'Tap to remove your vote' : 'Tap to select this vote'}
                accessibilityState={{ selected, busy: confirmingId === report.id }}
                disabled={confirmingId !== null || deletingId !== null}
                onPress={() => void handleVote(report, direction)}
                style={({ pressed }) => ({ minWidth: 66, minHeight: 48, paddingHorizontal: 6, borderRadius: 10,
                  alignItems: 'center', justifyContent: 'center', gap: 2,
                  opacity: pressed || confirmingId === report.id ? 0.65 : 1,
                  backgroundColor: selected ? tint : 'transparent' })}>
                <Ionicons name={up ? 'arrow-up' : 'arrow-down'} size={20} color={selected ? color : C.forestMuted} />
                <Text style={{ color: selected ? color : C.forestMuted, fontSize: 10, lineHeight: 14, fontWeight: selected ? '700' : '500' }}>
                  {up ? 'Accurate' : 'Not accurate'}
                </Text>
              </Pressable>
            </View>;
          })}
        </View>
    : undefined;
  return <>
    <FlatList style={styles.flex} data={!user && panel !== 'community' ? [] : data} keyExtractor={report => report.id}
      extraData={[panel, confirmingId, deletingId, clock]} initialNumToRender={6} maxToRenderPerBatch={6} windowSize={5}
      contentContainerStyle={[styles.padding, { maxWidth: contentMaxWidth, alignSelf: 'center', width: '100%', paddingBottom: floatingNavContentInset(insets.bottom) }]}
      keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={C.forest} />}
      renderItem={({ item }) => <CommunityReportCard report={item} own={panel === 'mine'} awaiting={panel === 'pending'} action={actionFor(item)} />}
      ListHeaderComponent={<>
        <Pressable accessibilityLabel="Go back" accessibilityRole="button" hitSlop={8} onPress={() => router.back()} style={styles.back}><Ionicons name="chevron-back" size={18} color={C.forest} /><Text style={styles.backText}>Prices</Text></Pressable>
        <View style={styles.hero}>
          <View style={styles.heroTop}><View style={styles.heroIcon}><Ionicons name="people-outline" size={21} color={C.forestDark} /></View><Text style={styles.heroEyebrow}>FROM THE COMMUNITY</Text></View>
          <Text style={styles.heroTitle}>A better price starts with you.</Text><Text style={styles.heroCopy}>Share a pump price. Help drivers make their next stop.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Report a price" onPress={() => { setReportInitial(undefined); setReportOpen(true); }} style={({ pressed }) => [styles.reportButton, pressed && styles.pressed]}><Ionicons name="add" size={18} color={C.white} /><Text style={styles.reportText}>Report a price</Text><Ionicons name="arrow-forward" size={16} color={C.white} /></Pressable>
        </View>
        <View style={styles.feedTabs}>{([{ value: 'community', label: 'Community' }, { value: 'pending', label: 'Confirm' }, { value: 'mine', label: 'My reports' }] as const).map(tab => <Pressable key={tab.value} accessibilityRole="tab" accessibilityLabel={tab.label} accessibilityState={{ selected: panel === tab.value }} style={[styles.feedTab, panel === tab.value && styles.feedTabActive]} onPress={() => setPanel(tab.value)}><Text style={[styles.feedTabText, panel === tab.value && { color: C.forestDark }]}>{tab.label}</Text></Pressable>)}</View>
        {panel === 'community' ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>{RECENCY_OPTIONS.map(option => <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected: recency === option.value }} onPress={() => setRecency(option.value)} style={[styles.chip, recency === option.value && styles.chipActive]}><Text style={[styles.chipText, recency === option.value && styles.chipTextActive]}>{option.label}</Text></Pressable>)}</ScrollView> : null}
        <Text style={styles.feedNote}>{panel === 'mine' ? 'Track your price reports.' : `Upvote accurate prices. Downvote inaccurate prices. Tap again to undo. Only eligible votes count. Coordinated upvotes may be excluded. +${VERIFY_CONFIRMATIONS_REQUIRED} verifies, -3 rejects. Ties stay open.`}</Text>
        {loadError ? <View style={styles.notice}><Text style={styles.meta}>{loadError}</Text><Pressable accessibilityRole="button" onPress={() => void load()}><Text style={styles.link}>Try again</Text></Pressable></View> : null}
      </>}
      ListEmptyComponent={!user && panel !== 'community' ? <AuthPrompt message="Sign in to report or confirm station prices." onSignIn={() => router.push('/login')} /> : busyFeeds[panel] ? <View style={styles.emptyLoading}><ActivityIndicator color={C.forest} /><Text style={styles.meta}>Loading prices…</Text></View> : loadError ? <EmptyState variant="canonical" title="Prices unavailable" message="Try refreshing to load this feed." /> : <EmptyState variant="canonical" title={panel === 'pending' ? 'All caught up' : panel === 'mine' ? 'Your first report starts here' : 'No reports for this period'} message={panel === 'pending' ? 'No current reports need confirmation.' : panel === 'mine' ? 'Choose a station on the map to share its pump price.' : 'Try another period or report a price.'} />}
    />
    <GeneralReportFlow open={reportOpen} initial={reportInitial} onClose={() => setReportOpen(false)} />
    <Modal visible={result !== null} transparent animationType="fade" onRequestClose={closeResult}>
      <Pressable style={styles.backdrop} onPress={closeResult}><Pressable style={styles.modalCard} onPress={(event) => event.stopPropagation()}>
        <View style={[styles.resultIcon, result?.type === 'confirmation' || result?.type === 'error' ? { backgroundColor: palette.dangerSoft } : null]}><Ionicons name={result?.type === 'confirmation' ? 'trash-outline' : result?.type === 'error' ? 'alert-circle-outline' : 'checkmark-circle-outline'} size={27} color={result?.type === 'confirmation' || result?.type === 'error' ? C.error : C.forest} /></View>
        <Text style={styles.modalTitle}>{result?.title}</Text><Text style={styles.modalMessage}>{result?.message}</Text>
        <View style={styles.modalActions}>
          {result?.type === 'confirmation' ? <Pressable accessibilityRole="button" disabled={deletingId !== null} onPress={closeResult} style={styles.cancel}><Text style={styles.link}>Cancel</Text></Pressable> : null}
          <Pressable accessibilityRole="button" disabled={deletingId !== null} onPress={() => result?.type === 'confirmation' ? void runDelete() : closeResult()} style={[styles.modalPrimary, result?.type === 'confirmation' && { backgroundColor: C.error }]}>{deletingId ? <ActivityIndicator color={C.white} /> : <Text style={styles.confirmText}>{result?.type === 'confirmation' ? 'Delete' : result?.type === 'error' ? 'Try again' : 'Done'}</Text>}</Pressable>
        </View>
      </Pressable></Pressable>
    </Modal>
  </>;
}
const styles = StyleSheet.create({
  hero: { backgroundColor: C.forestDark, borderRadius: 22, padding: 20, marginBottom: 22, gap: 12 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  heroIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  heroEyebrow: { color: C.creamLight, fontSize: 10, fontWeight: '600', letterSpacing: 1 },
  heroTitle: { color: C.white, fontSize: 24, lineHeight: 30, fontWeight: '700', maxWidth: 310 },
  heroCopy: { color: C.creamLight, fontSize: 12, lineHeight: 18 },
  feedTabs: { flexDirection: 'row', padding: 4, gap: 4, borderRadius: 14, backgroundColor: C.creamDark, marginBottom: 16 },
  feedTab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  feedTabActive: { backgroundColor: C.white }, feedTabText: { fontSize: 12, color: C.forestMuted, fontWeight: '600' },
  feedNote: { color: C.forestMuted, fontSize: 11, lineHeight: 17, marginBottom: 16 },
  emptyLoading: { padding: 24, alignItems: 'center', gap: 12 },
  flex: { flex: 1, backgroundColor: C.creamLight }, padding: { padding: spacing.lg, paddingBottom: spacing.xxl, maxWidth: 660, width: '100%', alignSelf: 'center' },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', marginBottom: 12 }, backText: { color: C.forest, fontSize: 14, fontWeight: '600' },
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 20 }, title: { color: C.forestDark, fontSize: 24, fontWeight: '700' }, meta: { color: C.forestMuted, fontSize: 12, lineHeight: 18 },
  reportButton: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: C.forest, borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 12, alignSelf: 'flex-start', minHeight: 44 }, reportText: { color: C.white, fontSize: 12, fontWeight: '600' },
  filterLabel: { color: C.forestMuted, fontSize: 10, fontWeight: '600', marginBottom: 8 }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 20 }, chip: { borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: C.forestBorder, backgroundColor: C.white }, chipActive: { backgroundColor: C.forest }, chipText: { color: C.forest, fontSize: 11, fontWeight: '600' }, chipTextActive: { color: C.creamLight },
  section: { color: C.forestDark, fontSize: 17, fontWeight: '700', marginBottom: 10 }, sectionTop: { color: C.forestDark, fontSize: 17, fontWeight: '700', marginTop: 24, marginBottom: 10 },
  notice: { backgroundColor: C.cream, borderRadius: 12, padding: 12, gap: 8, marginBottom: 16 }, link: { color: C.forest, fontSize: 12, fontWeight: '600' },
  deleteButton: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 5, paddingVertical: 6, paddingHorizontal: 10, borderRadius: radii.pill, borderWidth: 1, borderColor: C.glassBorderSubtle }, deleteText: { color: C.error, fontSize: 11, fontWeight: '600' },
  confirmButton: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, backgroundColor: C.forest, borderRadius: radii.pill, paddingHorizontal: 14, paddingVertical: 9 }, confirmText: { color: C.white, fontSize: 12, fontWeight: '600' }, pressed: { opacity: 0.75 },
  backdrop: { flex: 1, backgroundColor: C.forestMuted, justifyContent: 'center', padding: 24 }, modalCard: { backgroundColor: C.creamLight, borderRadius: 22, padding: 24, maxWidth: 420, width: '100%', alignSelf: 'center', gap: 14 }, resultIcon: { width: 52, height: 52, borderRadius: 26, backgroundColor: C.forestGlow, alignItems: 'center', justifyContent: 'center' }, modalTitle: { color: C.forestDark, fontSize: 20, fontWeight: '700' }, modalMessage: { color: C.forestMuted, fontSize: 14, lineHeight: 21 }, modalActions: { flexDirection: 'row', alignItems: 'center', gap: 12 }, modalPrimary: { flex: 1, minHeight: 46, backgroundColor: C.forest, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }, cancel: { paddingHorizontal: 12, paddingVertical: 12 },
});
