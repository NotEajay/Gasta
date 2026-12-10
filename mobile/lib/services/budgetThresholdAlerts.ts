import AsyncStorage from '@react-native-async-storage/async-storage';
import { weekStartFor, weekLabel } from '@/lib/budgetPeriod';
import { buildBudgetThresholdAlert, type BudgetThresholdAlert } from '@/lib/budgetThresholdAlert';
import { supabase } from '@/lib/supabase';
import { fetchMyAcceptedRefillTotal } from '@/lib/services/refillAllocations';
import { fetchWeeklyBudgetAnalytics } from '@/lib/services/budgetAnalytics';

const storageKey = (userId: string) => `gasta:budget-alerts:v1:${userId}`;
export async function readBudgetAlertReceipts(userId: string): Promise<string[]> {
  try {
    const value: unknown = JSON.parse(await AsyncStorage.getItem(storageKey(userId)) ?? '[]');
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string' && key.length < 1000).slice(-96) : [];
  } catch { return []; }
}
export async function saveBudgetAlertReceipts(userId: string, keys: string[]): Promise<void> {
  try { await AsyncStorage.setItem(storageKey(userId), JSON.stringify([...new Set(keys)].slice(-96))); }
  catch { /* The monitor retains the acknowledgement for this session. */ }
}

/** Current periods only, actual accepted/non-voided spending only. No trip estimates. */
export async function fetchBudgetThresholdAlerts(userId: string, now = new Date()): Promise<BudgetThresholdAlert[]> {
  const year = now.getUTCFullYear(), month = now.getUTCMonth() + 1, weekStart = weekStartFor(now);
  const monthPeriod = `${year}-${String(month).padStart(2, '0')}`;
  const monthly = async () => {
    const { data: budget, error } = await supabase.from('fuel_budgets')
      .select('id, limit_amount, alert_threshold_percent').eq('user_id', userId).eq('year', year).eq('month', month).maybeSingle();
    if (error) throw error;
    if (!budget) return null;
    const spent = await fetchMyAcceptedRefillTotal(year, month);
    return buildBudgetThresholdAlert({ budgetId: budget.id, frequency: 'monthly', period: monthPeriod,
      label: now.toLocaleDateString('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      year, month, weekStart, spent, limit: budget.limit_amount, thresholdPercent: budget.alert_threshold_percent });
  };
  const weekly = async () => {
    const { data: budget, error } = await supabase.from('weekly_fuel_budgets')
      .select('id, limit_amount, alert_threshold_percent').eq('user_id', userId).eq('week_start', weekStart).maybeSingle();
    if (error) throw error;
    if (!budget) return null;
    const analytics = await fetchWeeklyBudgetAnalytics(weekStart);
    return buildBudgetThresholdAlert({ budgetId: budget.id, frequency: 'weekly', period: weekStart,
      label: weekLabel(weekStart), year, month, weekStart, spent: analytics.actualRefillSpend,
      limit: budget.limit_amount, thresholdPercent: budget.alert_threshold_percent });
  };
  const results = await Promise.allSettled([monthly(), weekly()]);
  // A failed read is unavailable, never zero and never an alert. A healthy
  // independent period can still notify if the other read fails.
  return results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
    .sort((a, b) => Number(b.stage === 'limit') - Number(a.stage === 'limit'));
}
