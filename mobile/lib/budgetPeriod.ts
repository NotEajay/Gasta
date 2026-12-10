/** Budget periods follow the existing refill accounting convention: UTC dates. */
export type BudgetFrequency = 'monthly' | 'weekly';

export function validBudgetMonth(year: number, month: number): boolean {
  return Number.isInteger(year) && year >= 2020 && year <= 2100 &&
    Number.isInteger(month) && month >= 1 && month <= 12;
}

export function monthlyTimeContext(year: number, month: number, now = new Date()): {
  kind: 'current' | 'past' | 'future'; daysRemaining: number | null;
} {
  const selected = year * 12 + month - 1;
  const current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return selected === current
    ? { kind: 'current', daysRemaining: new Date(Date.UTC(year, month, 0)).getUTCDate() - now.getUTCDate() }
    : { kind: selected < current ? 'past' : 'future', daysRemaining: null };
}

export function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function weekStartFor(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return dateKey(day);
}

export function validWeekStart(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && dateKey(date) === value && date.getUTCDay() === 1 &&
    date.getUTCFullYear() >= 2020 && date.getUTCFullYear() <= 2100;
}

export function shiftWeek(start: string, delta: number): string {
  if (!validWeekStart(start) || !Number.isInteger(delta)) throw new Error('Choose a valid week.');
  const date = new Date(`${start}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta * 7);
  return dateKey(date);
}

export function weekLabel(start: string): string {
  const end = new Date(`${start}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const options = { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } as const;
  return `${new Date(`${start}T00:00:00Z`).toLocaleDateString('en-PH', options)} – ${end.toLocaleDateString('en-PH', options)}`;
}

export function weeklyTimeContext(start: string, now = new Date()): {
  kind: 'current' | 'past' | 'future'; daysRemaining: number | null;
} {
  const current = weekStartFor(now);
  return start === current
    ? { kind: 'current', daysRemaining: 6 - (now.getUTCDay() + 6) % 7 }
    : { kind: start < current ? 'past' : 'future', daysRemaining: null };
}
