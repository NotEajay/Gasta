import type { BudgetFrequency } from '@/lib/budgetPeriod';

export interface BudgetThresholdAlert {
  key: string;
  thresholdKey: string;
  frequency: BudgetFrequency;
  period: string;
  label: string;
  year: number;
  month: number;
  weekStart: string;
  spent: number;
  limit: number;
  thresholdPercent: number;
  percent: number;
  stage: 'threshold' | 'limit';
}
export function buildBudgetThresholdAlert(input: {
  budgetId: string; frequency: BudgetFrequency; period: string; label: string;
  year: number; month: number; weekStart: string;
  spent: number | null | undefined; limit: number; thresholdPercent: number;
}): BudgetThresholdAlert | null {
  const { spent, limit, thresholdPercent } = input;
  if (spent == null || !Number.isFinite(spent) || spent < 0 || !Number.isFinite(limit) || limit <= 0 ||
    !Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100) return null;
  const cents = Math.round(spent * 100), limitCents = Math.round(limit * 100);
  if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(limitCents) || limitCents <= 0 ||
    cents < Math.ceil(limitCents * thresholdPercent / 100)) return null;
  const stage = cents >= limitCents ? 'limit' : 'threshold';
  const base = JSON.stringify([1, input.budgetId, input.frequency, input.period, limitCents, thresholdPercent]);
  return { ...input, spent, percent: Math.round(cents / limitCents * 100), stage,
    key: `${base}:${stage}`, thresholdKey: `${base}:threshold` };
}
export function budgetAlertReceiptKeys(alerts: BudgetThresholdAlert[]): string[] {
  // Acknowledging 100% also acknowledges the lower threshold, preventing a
  // later void/reduction from showing an obsolete lower-severity reminder.
  return [...new Set(alerts.flatMap(alert => [alert.key, alert.thresholdKey]))];
}
