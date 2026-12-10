import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Themed';
import { GasTaColors as C } from '@/constants/Theme';
import { useAuth } from '@/context/AuthProvider';
import { budgetAlertReceiptKeys, type BudgetThresholdAlert as ThresholdAlert } from '@/lib/budgetThresholdAlert';
import { subscribeBudgetChanges } from '@/lib/budgetAlertEvents';
import { formatPeso } from '@/lib/format';
import { isSupabaseConfigured } from '@/lib/supabase';
import { fetchBudgetThresholdAlerts, readBudgetAlertReceipts, saveBudgetAlertReceipts } from '@/lib/services/budgetThresholdAlerts';

/** Foreground in-app alert. No background-location or push permissions needed. */
export default function BudgetThresholdAlert() {
  const { user, canAccessApp, isLoading } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [pending, setPending] = useState<{ userId: string; items: ThresholdAlert[] } | null>(null);
  const receipts = useRef(new Map<string, Set<string>>());
  const refresh = useRef<() => void>(() => {});
  const publicRoute = pathname === '/' || pathname.startsWith('/auth/') ||
    ['/login', '/verify-email', '/forgot-password'].includes(pathname);
  const enabled = Boolean(isSupabaseConfigured && user && canAccessApp && !isLoading && !publicRoute);
  useEffect(() => {
    if (!enabled || !user) { setPending(null); return; }
    const userId = user.id;
    let cancelled = false, busy = false, rerun = false;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let cancelPending: (() => void) | undefined;
    const active = () => AppState.currentState == null || AppState.currentState === 'active';
    async function check() {
      if (cancelled || !active()) return;
      if (busy) { rerun = true; return; }
      busy = true;
      try {
        const result = await Promise.race([
          Promise.all([fetchBudgetThresholdAlerts(userId), receipts.current.has(userId)
            ? Promise.resolve([...receipts.current.get(userId)!]) : readBudgetAlertReceipts(userId)]),
          new Promise<null>(resolve => {
            cancelPending = () => resolve(null);
            deadline = setTimeout(cancelPending, 15_000);
          }),
        ]);
        if (!result || cancelled || !active()) return;
        const [items, saved] = result;
        // A dismissal during this read wins over the older persisted snapshot.
        const seen = receipts.current.get(userId) ?? new Set(saved);
        receipts.current.set(userId, seen);
        const unseen = items.filter(item => !seen.has(item.key));
        setPending(unseen.length ? { userId, items: unseen } : null);
      } catch { /* Missing/offline data must never raise a false budget warning. */ }
      finally {
        clearTimeout(deadline);
        busy = false;
        if (rerun && !cancelled) { rerun = false; schedule(); }
      }
    }
    function schedule() {
      clearTimeout(debounce);
      debounce = setTimeout(() => { void check(); }, 500);
    }
    refresh.current = schedule;
    schedule();
    // Other users/devices can change accepted allocations. Recheck only while
    // foregrounded; local successful writes and navigation also trigger checks.
    const interval = setInterval(() => { void check(); }, 30_000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') schedule();
      else setPending(null);
    });
    const unsubscribe = subscribeBudgetChanges(schedule);
    return () => {
      cancelled = true;
      cancelPending?.();
      clearTimeout(debounce); clearTimeout(deadline); clearInterval(interval);
      subscription.remove(); unsubscribe(); refresh.current = () => {};
    };
  }, [enabled, user?.id]);
  useEffect(() => { refresh.current(); }, [pathname]);

  const current = enabled && pending?.userId === user?.id ? pending : null;
  const dismiss = useCallback(() => {
    if (!current) return;
    const seen = receipts.current.get(current.userId) ?? new Set<string>();
    budgetAlertReceiptKeys(current.items).forEach(key => seen.add(key));
    receipts.current.set(current.userId, seen);
    setPending(null);
    void saveBudgetAlertReceipts(current.userId, [...seen]);
  }, [current]);
  if (!current) return null;
  const first = current.items[0];
  const viewBudget = () => {
    dismiss();
    router.navigate({ pathname: '/(tabs)/budget', params: { view: 'overview', frequency: first.frequency,
      year: String(first.year), month: String(first.month), weekStart: first.weekStart } });
  };
  return <Modal transparent visible animationType="fade" onRequestClose={dismiss}>
    <View style={styles.backdrop}>
      <View style={styles.card} accessibilityViewIsModal testID="budget-threshold-alert">
        <View style={styles.icon}><Ionicons name="notifications-outline" size={25} color={C.forestDark} /></View>
        <Text accessibilityRole="header" style={styles.title}>{first.stage === 'limit' ? 'Budget limit reached' : 'Budget threshold reached'}</Text>
        <Text style={styles.description}>A quick heads-up on your fuel spending.</Text>
        <ScrollView style={styles.details} bounces={false}>
          {current.items.map(item => <View key={item.key} style={styles.item}>
            <Text style={styles.period}>{item.frequency === 'weekly' ? 'Weekly' : 'Monthly'} · {item.label}</Text>
            <Text style={styles.amount}>{formatPeso(item.spent)} <Text style={styles.description}>of {formatPeso(item.limit)}</Text></Text>
            <Text style={styles.copy}>{item.stage === 'limit'
              ? item.spent > item.limit ? `You are ${formatPeso(item.spent - item.limit)} over your budget.` : 'You have used your full fuel budget.'
              : `You reached your ${item.thresholdPercent}% alert threshold. ${formatPeso(item.limit - item.spent)} remains.`}</Text>
          </View>)}
        </ScrollView>
        <Text style={styles.note}>Based on your accepted refill shares. Trip estimates are separate.</Text>
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss budget alert" onPress={dismiss} style={[styles.button, styles.secondary]}>
            <Text style={styles.secondaryText}>Got it</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="View alerted budget" onPress={viewBudget} style={[styles.button, styles.primary]}>
            <Text style={styles.primaryText}>View budget</Text>
          </Pressable>
        </View>
      </View>
    </View>
  </Modal>;
}
const styles = StyleSheet.create({
  backdrop: { flex: 1, padding: 24, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(25,45,66,0.45)' },
  card: { width: '100%', maxWidth: 420, maxHeight: '85%', borderRadius: 24, borderWidth: 1, borderColor: C.glassBorderSubtle, backgroundColor: C.white, padding: 22 },
  icon: { width: 48, height: 48, borderRadius: 16, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  title: { fontSize: 21, lineHeight: 28, fontWeight: '700', color: C.forestDark },
  description: { fontSize: 13, lineHeight: 20, color: C.textMuted, marginTop: 5 },
  details: { flexGrow: 0, marginTop: 16 },
  item: { padding: 14, borderRadius: 14, backgroundColor: C.cream, marginBottom: 8 },
  period: { fontSize: 12, lineHeight: 18, fontWeight: '600', color: C.textMuted },
  amount: { fontSize: 23, lineHeight: 31, color: C.forestDark, fontWeight: '700', marginTop: 5 },
  copy: { fontSize: 13, lineHeight: 20, color: C.textPrimary, marginTop: 5 },
  note: { fontSize: 11, lineHeight: 17, color: C.textMuted, marginTop: 6 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 20 },
  button: { flex: 1, minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  primary: { backgroundColor: C.forest }, secondary: { borderWidth: 1, borderColor: C.glassBorderSubtle, backgroundColor: C.cream },
  primaryText: { fontSize: 13, fontWeight: '600', color: C.white }, secondaryText: { fontSize: 13, fontWeight: '600', color: C.forestDark },
});
