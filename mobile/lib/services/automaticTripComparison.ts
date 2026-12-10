import { supabase } from '@/lib/supabase';
import type { TripComparisonPlan } from '@/lib/tripComparison';
import { estimateRideHailing } from '@/lib/rideHailingEstimate';
import { estimateCommuting, type CommuteEstimateInput } from '@/lib/commutingEstimate';

function commuteFailure(error: unknown): string {
  const status = (error as { context?: { status?: number } } | null)?.context?.status;
  if (status === 404) return 'Automatic commuting is not connected yet.';
  if (status === 401) return 'Sign in again to load commuting fares.';
  return 'Commute fares could not be loaded. Try comparing again.';
}

export async function automaticTripComparison(input: CommuteEstimateInput, signal?: AbortSignal): Promise<TripComparisonPlan> {
  const rideHailing = estimateRideHailing(input.distanceKm, input.drivingMinutes);
  const fallback = (message: string): TripComparisonPlan => {
    if (signal?.aborted) return { rideHailing, unavailable: { commuting: 'Comparison cancelled.' } };
    const commute = estimateCommuting(input);
    return commute ? { commute, rideHailing } : { rideHailing, unavailable: { commuting: message } };
  };
  if (signal?.aborted) return fallback('Comparison cancelled.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The provider allows 6.5s; the old 5s client limit could discard its reply.
    // Bound the complete session/provider chain, including a stalled auth read.
    const response = await Promise.race([
      supabase.functions.invoke('trip-transport-options', { body: { ...input, includeRideHailing: false }, signal, timeout: 7500 }),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 8000); }),
    ]);
    if (!response) return fallback('Commute fares took too long to load.');
    if (signal?.aborted) return fallback('Comparison cancelled.');
    const { data, error } = response;
    if (error || !data) return fallback(commuteFailure(error));
    const transit = data.commuting;
    if (transit?.status === 'ok' && Number.isFinite(transit.fare) && transit.fare >= 0 &&
      Number.isFinite(transit.minutes) && transit.minutes > 0 && Number.isFinite(Date.parse(transit.fetchedAt)) &&
      Array.isArray(transit.steps) && transit.steps.every((step: { label?: unknown; mode?: unknown; minutes?: unknown } | null) => step &&
        typeof step.label === 'string' && typeof step.mode === 'string' && typeof step.minutes === 'number' && Number.isFinite(step.minutes) && step.minutes >= 0)) {
      return { rideHailing, commute: { legs: [], waitingMinutes: 0, automatic: transit } };
    }
    return fallback(transit?.message || 'The complete commute fare is unavailable.');
  } catch { return fallback('Commute fares could not be loaded. Try comparing again.'); }
  finally { clearTimeout(timer); }
}
