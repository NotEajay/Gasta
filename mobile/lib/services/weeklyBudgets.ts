import { notifyBudgetChange } from '@/lib/budgetAlertEvents';
import { validWeekStart } from '@/lib/budgetPeriod';
import { supabase } from '@/lib/supabase';
import { budgetAlertStatus, type MonthlyBudgetOverview, type UpsertBudgetInput } from '@/lib/services/budgets';
import { fetchWeeklyBudgetAnalytics, type BudgetAnalytics } from '@/lib/services/budgetAnalytics';
import type { WeeklyFuelBudget } from '@/types';

export type WeeklyBudgetOverview = Omit<MonthlyBudgetOverview, 'budget'> & { budget: WeeklyFuelBudget | null };

export async function fetchWeeklyBudgets(userId: string, oldest?: string, newest?: string): Promise<WeeklyFuelBudget[]> {
  if (!userId) throw new Error('Sign in to view your budgets.');
  let query = supabase.from('weekly_fuel_budgets').select('*').eq('user_id', userId);
  if (oldest) { requireWeek(oldest); query = query.gte('week_start', oldest); }
  if (newest) { requireWeek(newest); query = query.lte('week_start', newest); }
  const { data, error } = await query.order('week_start', { ascending: false }).limit(6);
  if (error) throw new Error('Weekly budgets are unavailable. Please try again later.');
  return data ?? [];
}

export interface WeekBudgetSummary {
  weekStart: string;
  limitAmount: number;
  actualRefillSpend: number | null;
  status: WeeklyBudgetOverview['status'] | null;
}

export async function fetchWeekBudgetSummaries(userId: string): Promise<WeekBudgetSummary[]> {
  const budgets = await fetchWeeklyBudgets(userId);
  return Promise.all(budgets.map(async budget => {
    const actual = await fetchWeeklyBudgetAnalytics(budget.week_start).then(data => data.actualRefillSpend!).catch(() => null);
    return { weekStart: budget.week_start, limitAmount: budget.limit_amount, actualRefillSpend: actual,
      status: actual == null ? null : budgetAlertStatus(actual, budget.limit_amount, budget.alert_threshold_percent) };
  }));
}

function requireWeek(start: string) {
  if (!validWeekStart(start)) throw new Error('Choose a valid week.');
}

export async function upsertWeeklyBudget(
  input: Omit<UpsertBudgetInput, 'year' | 'month'> & { weekStart: string }
): Promise<WeeklyFuelBudget> {
  requireWeek(input.weekStart);
  if (!input.userId || !Number.isFinite(input.limitAmount) || input.limitAmount <= 0 ||
    !Number.isInteger(input.alertThresholdPercent) || input.alertThresholdPercent < 1 || input.alertThresholdPercent > 100) {
    throw new Error('Enter a positive budget and an alert percentage between 1 and 100.');
  }
  const { data, error } = await supabase.from('weekly_fuel_budgets').upsert({
    user_id: input.userId, week_start: input.weekStart, limit_amount: input.limitAmount,
    alert_threshold_percent: input.alertThresholdPercent,
  }, { onConflict: 'user_id,week_start' }).select('*').single();
  if (error) throw new Error('Could not save your weekly budget. Please try again.');
  notifyBudgetChange();
  return data;
}

export async function deleteWeeklyBudget(id: string): Promise<void> {
  const { error } = await supabase.from('weekly_fuel_budgets').delete().eq('id', id);
  if (error) throw new Error('Could not remove your weekly budget. Please try again.');
  notifyBudgetChange();
}

/** One caller-scoped RPC supplies both the headline and per-vehicle figures. */
export async function getWeeklyBudgetOverview(userId: string, weekStart: string): Promise<{
  overview: WeeklyBudgetOverview; analytics: BudgetAnalytics;
}> {
  requireWeek(weekStart);
  if (!userId) throw new Error('Sign in to view your budgets.');
  const [budgetResult, analytics] = await Promise.all([
    supabase.from('weekly_fuel_budgets').select('*').eq('user_id', userId).eq('week_start', weekStart).maybeSingle(),
    fetchWeeklyBudgetAnalytics(weekStart),
  ]);
  if (budgetResult.error) throw new Error('Weekly budgets are unavailable. Please try again later.');
  const budget = budgetResult.data;
  const spent = analytics.actualRefillSpend!;
  const limit = budget?.limit_amount ?? 0;
  const threshold = budget?.alert_threshold_percent ?? 80;
  return { analytics, overview: {
    budget, limitAmount: limit, thresholdPercent: threshold, actualRefillSpend: spent,
    estimatedTripFuelCost: analytics.estimatedTripCost,
    remaining: budget ? Math.max(limit - spent, 0) : 0,
    overBy: budget ? Math.max(spent - limit, 0) : 0,
    progress: limit > 0 ? Math.min(spent / limit, 1) : 0,
    status: budget ? budgetAlertStatus(spent, limit, threshold) : 'unset', actualUnavailable: false,
  } };
}
