import { shiftWeek, validWeekStart, weeklyTimeContext } from '@/lib/budgetPeriod';
import { fetchWeeklyBudgets } from '@/lib/services/weeklyBudgets';
import { recentMonths, type InsightMonth } from '@/lib/fuelInsights';
import { fetchMonthlyBudgetAnalytics, fetchWeeklyBudgetAnalytics, type BudgetAnalytics } from '@/lib/services/budgetAnalytics';
import { fetchBudgets } from '@/lib/services/budgets';

/** Bounded monthly RPC reads retain revoked collaborators' own spending history.
 * A client-side join would silently lose those refills under the existing RLS.
 */
export async function fetchFuelInsightHistory(
  userId: string,
  year: number,
  month: number,
  count = 6,
  now = new Date(),
): Promise<InsightMonth[]> {
  if (!userId || !Number.isInteger(year) || year < 1900 || year > 9999 ||
    !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('Choose a valid month to view fuel history.');
  }
  const periods = recentMonths(year, month, count);
  const [budgets, analytics] = await Promise.all([
    fetchBudgets(userId).catch(() => null),
    Promise.all(periods.map(async (period) => {
      try { return await fetchMonthlyBudgetAnalytics(period.year, period.month); }
      catch { return null; }
    })),
  ]);
  const currentKey = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return periods.map((period, index) => {
    const data = analytics[index];
    const amount = data?.actualRefillSpend;
    const refills = data?.refillCount;
    const available = usableHistory(data);
    const key = period.year * 12 + period.month - 1;
    const budget = budgets?.find((row) => row.year === period.year && row.month === period.month) ?? null;
    return {
      ...period,
      period: key === currentKey ? 'current' : key > currentKey ? 'future' : 'complete',
      available,
      actualSpend: available ? amount! : null,
      refillCount: available ? refills! : null,
      vehicles: available ? data!.vehicles : [],
      budget,
      budgetAvailable: budgets !== null && (!budget || (Number.isFinite(budget.limit_amount) && budget.limit_amount > 0)),
    };
  });
}

/** Same accepted-share accounting, bounded to six caller-scoped weeks. */
export async function fetchWeeklyFuelInsightHistory(
  userId: string, weekStart: string, count = 6, now = new Date(),
): Promise<InsightMonth[]> {
  if (!userId || !validWeekStart(weekStart)) throw new Error('Choose a valid week to view fuel history.');
  const starts = Array.from({ length: Math.min(6, Math.max(1, count)) }, (_, index) => shiftWeek(weekStart, -index))
    .filter(validWeekStart);
  const [budgets, analytics] = await Promise.all([
    fetchWeeklyBudgets(userId, starts[starts.length - 1], starts[0]).catch(() => null),
    Promise.all(starts.map(start => fetchWeeklyBudgetAnalytics(start).catch(() => null))),
  ]);
  return starts.map((start, index) => {
    const date = new Date(`${start}T00:00:00Z`);
    const data = analytics[index];
    const available = usableHistory(data);
    const context = weeklyTimeContext(start, now);
    const budget = budgets?.find(row => row.week_start === start) ?? null;
    return {
      year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, weekStart: start,
      period: context.kind === 'past' ? 'complete' : context.kind,
      available, actualSpend: available ? data!.actualRefillSpend! : null,
      refillCount: available ? data!.refillCount! : null, vehicles: available ? data!.vehicles : [],
      budget, budgetAvailable: budgets !== null && (!budget || (Number.isFinite(budget.limit_amount) && budget.limit_amount > 0)),
    };
  });
}

function usableHistory(data: BudgetAnalytics | null | undefined): boolean {
  if (!data || data.actualRefillSpend == null || !Number.isFinite(data.actualRefillSpend) || data.actualRefillSpend < 0 ||
    !Number.isInteger(data.refillCount) || data.refillCount! < 0) return false;
  const validRows = data.vehicles.every(row => Number.isFinite(row.actualSpend) && row.actualSpend >= 0 &&
    Number.isInteger(row.relevantRefillCount) && row.relevantRefillCount >= 0);
  const sum = data.vehicles.reduce((total, row) => total + row.actualSpend, 0);
  const count = data.vehicles.reduce((total, row) => total + row.relevantRefillCount, 0);
  return validRows && Math.abs(sum - data.actualRefillSpend) < 0.02 && count === data.refillCount &&
    (data.refillCount! > 0 || data.actualRefillSpend === 0);
}
