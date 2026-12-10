import type { FareProvenance } from '@/constants/tripDefaults';

/** One-way journey inputs and clearly distinguished provider/model estimates. */
export const COMMUTE_MODES = [
  { value: 'JEEPNEY', label: 'Jeepney' },
  { value: 'TRICYCLE', label: 'Tricycle' },
  { value: 'BUS', label: 'Bus / UV' },
  { value: 'TRAIN', label: 'Train' },
  { value: 'WALKING', label: 'Walk' },
  { value: 'OTHER', label: 'Other ride' },
] as const;
export type CommuteMode = (typeof COMMUTE_MODES)[number]['value'];
export const MAX_COMMUTE_LEGS = 8;

export interface CommuteLeg { mode: CommuteMode; fare: number; minutes: number }
export interface CommuteLegDraft { id: string; mode: CommuteMode; fare: string; minutes: string }
export interface TripComparisonDraft {
  commutingEnabled: boolean;
  legs: CommuteLegDraft[];
  waitingMinutes: string;
  rideHailingEnabled: boolean;
  rideHailingFare: string;
  rideHailingMinutes: string;
}
export interface TripComparisonPlan {
  unavailable?: { commuting?: string; rideHailing?: string };
  commute?: { legs: CommuteLeg[]; waitingMinutes: number;
    estimate?: { kind: 'ltfrb_jeepney'; source: FareProvenance; distanceKm: number;
      baseFare: number; includedKm: number; perKmAfter: number; drivingMinutes: number;
      timeFactor: number; waitingMinutes: number; assumptions: string };
    automatic?: { fare: number; minutes: number; fetchedAt: string; steps: { label: string; mode: string; minutes: number }[] } };
  rideHailing?: { fare: number; minutes: number; enteredAt: string;
    model?: { baseFare: number; perKm: number; perMinute: number; effectiveDate: string; sourceUrls: string[];
      fareMin: number; fareMax: number; distanceKm: number; drivingMinutes: number; surgeMin: number; surgeMax: number; exclusions: string };
    automatic?: { fareMin: number; fareMax: number; pickupMinutes: number; serviceName: string; deepLink?: string } };
}
/** Saved routes retain commute assumptions; a booking quote must be supplied again. */
export interface SavedComparisonSetup {
  version: 1;
  commute?: { legs: CommuteLeg[]; waitingMinutes: number };
  rideHailingEnabled: boolean;
}

export function emptyTripComparison(): TripComparisonDraft {
  return { commutingEnabled: false, legs: [{ id: 'ride-1', mode: 'JEEPNEY', fare: '', minutes: '' }],
    waitingMinutes: '', rideHailingEnabled: false, rideHailingFare: '', rideHailingMinutes: '' };
}

function validMode(mode: unknown): mode is CommuteMode {
  return COMMUTE_MODES.some(option => option.value === mode);
}

export function commuteTotals(commute: NonNullable<TripComparisonPlan['commute']>) {
  if (commute.automatic) {
    const { fare, minutes, fetchedAt } = commute.automatic;
    if (!Number.isFinite(fare) || fare < 0 || !Number.isFinite(minutes) || minutes <= 0 || !Number.isFinite(Date.parse(fetchedAt))) throw new Error('Invalid automatic commute.');
    return { fare, minutes };
  }
  if (!Array.isArray(commute.legs) || !commute.legs.length || commute.legs.length > MAX_COMMUTE_LEGS ||
    !Number.isFinite(commute.waitingMinutes) || commute.waitingMinutes < 0) throw new Error('Check your commute rides and waiting time.');
  let cents = 0, minutes = commute.waitingMinutes;
  for (const leg of commute.legs) {
    if (!validMode(leg.mode) || !Number.isFinite(leg.fare) || leg.fare < 0 ||
      !Number.isFinite(leg.minutes) || leg.minutes <= 0 || (leg.mode === 'WALKING' && leg.fare !== 0)) {
      throw new Error('Each commute ride needs a valid fare and travel time.');
    }
    cents += Math.round(leg.fare * 100);
    minutes += leg.minutes;
  }
  if (!Number.isSafeInteger(cents) || !Number.isFinite(minutes)) throw new Error('Commute totals are too large.');
  return { fare: cents / 100, minutes };
}

function amount(value: string, message: string, positive = false): number {
  const text = value.trim();
  const number = Number(text);
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text) || !Number.isFinite(number) || (positive ? number <= 0 : number < 0)) throw new Error(message);
  return number;
}

export function resolveComparisonDraft(draft: TripComparisonDraft, now = new Date()): TripComparisonPlan {
  const plan: TripComparisonPlan = {};
  if (draft.commutingEnabled) {
    const legs = draft.legs.map((leg, index) => ({
      mode: leg.mode,
      fare: leg.mode === 'WALKING' ? 0 : amount(leg.fare, `Enter the fare for ride ${index + 1}. Use 0 only for a free ride.`),
      minutes: amount(leg.minutes, `Enter a travel time greater than zero for ride ${index + 1}.`, true),
    }));
    plan.commute = { legs, waitingMinutes: draft.waitingMinutes.trim() ? amount(draft.waitingMinutes, 'Enter a valid waiting and transfer time.') : 0 };
    commuteTotals(plan.commute);
  }
  if (draft.rideHailingEnabled) {
    plan.rideHailing = {
      fare: amount(draft.rideHailingFare, 'Enter the fare quoted by your ride-hailing service. Use 0 only for an actual free quote.'),
      minutes: amount(draft.rideHailingMinutes, 'Enter the total ride-hailing time, including pickup, in minutes.', true),
      enteredAt: now.toISOString(),
    };
  }
  return plan;
}

export function comparisonSetupForTemplate(draft: TripComparisonDraft): SavedComparisonSetup {
  const plan = resolveComparisonDraft(draft);
  return { version: 1, ...(plan.commute ? { commute: plan.commute } : {}), rideHailingEnabled: draft.rideHailingEnabled };
}

export function restoreComparisonSetup(raw: unknown): TripComparisonDraft {
  const draft = emptyTripComparison();
  if (!raw || typeof raw !== 'object') return draft;
  const setup = raw as SavedComparisonSetup;
  if (setup.version !== 1) return draft;
  draft.rideHailingEnabled = setup.rideHailingEnabled === true;
  if (setup.commute) {
    try {
      commuteTotals(setup.commute);
      draft.commutingEnabled = true;
      draft.legs = setup.commute.legs.map((leg, index) => ({ id: `ride-${index + 1}`, mode: leg.mode, fare: String(leg.fare), minutes: String(leg.minutes) }));
      draft.waitingMinutes = String(setup.commute.waitingMinutes);
    } catch { /* An invalid saved setup remains unselected and cannot produce a free commute. */ }
  }
  return draft;
}

export function comparisonSetupFromParam(raw?: string): TripComparisonDraft {
  if (!raw || raw.length > 8000) return emptyTripComparison();
  try { return restoreComparisonSetup(JSON.parse(raw)); } catch { return emptyTripComparison(); }
}
