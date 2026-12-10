import type { TransportModeCode } from './transportModes';

/**
 * Assumptions for non-owned transport modes used by the Trip Cost Optimizer.
 *
 * Travel times for motorized modes are preferably derived from the Google
 * driving duration (factor + buffer) so alternatives stay comparable to the
 * real route. Absolute avgSpeedKmh is the fallback when no driving duration
 * is available, and is always used for walking.
 */
/**
 * Provenance for a fare that came from an official fare guide.
 *
 * Rendered in the Trip result so a regulated figure is never confused with a
 * locally-guessed one. Absent for modes with no authoritative source, which is
 * itself the important signal.
 */
export interface FareProvenance {
  /** Issuing body, e.g. "LTFRB fare guide". */
  authority: string;
  /** Which class within that guide, e.g. "Traditional PUJ". */
  className: string;
  /** ISO implementation date; null when approval/publication date is unverified. */
  effectiveDate: string | null;
  sourceUrls?: string[];
  checkedDate?: string;
  /** Plain-language note about what the figure does and does not cover. */
  note?: string;
}

export interface TransportModeDefaults {
  /** Legacy flat ₱/km used only when `fare` is omitted. */
  costPerKm: number;
  avgSpeedKmh: number;
  /** Multiply driving duration; 1 = same road time as a private car. */
  drivingTimeFactor: number;
  /** Fixed minutes added for waiting / pickup / transfers. */
  timeBufferMinutes: number;
  /** When set, the mode is omitted from SAW above this distance. */
  maxDistanceKm: number | null;
  /** LTFRB-style base + per-km fare. Prefer this over flat costPerKm. */
  fare?: {
    baseFare: number;
    includedKm: number;
    perKmAfter: number;
  };
  /**
   * Official provenance for configured fares. LGU rules live in tripFares;
   * missing fares stay unavailable and never become zero-cost alternatives.
   */
  fareSource?: FareProvenance;
  /**
   * Documented discounts. Reported, never silently applied -- the app has no
   * way to know whether this particular rider qualifies.
   */
  fareDiscounts?: { audience: string; percent: number; condition?: string }[];
}

export const TRANSPORT_MODE_DEFAULTS: Record<
  Exclude<TransportModeCode, 'OWN_VEHICLE' | 'COMMUTING'>,
  TransportModeDefaults
> = {
  // Traditional PUJ: March approval was suspended; implementation resumed
  // September 28, 2026. The amount remains an estimate for one boarding,
  // not proof that a specific route or modern PUJ uses this fare.
  JEEPNEY: {
    costPerKm: 2.5,
    avgSpeedKmh: 18,
    drivingTimeFactor: 1.35,
    timeBufferMinutes: 6,
    maxDistanceKm: null,
    fare: { baseFare: 14, includedKm: 4, perKmAfter: 2.0 },
    fareSource: {
      authority: 'LTFRB fare guide',
      className: 'Traditional PUJ',
      effectiveDate: '2026-09-28',
      checkedDate: '2026-12-10',
      sourceUrls: [
        'https://pia.gov.ph/news/luzon/car/fare-hike-eases-puj-drivers-rising-operating-costs-in-benguet/',
        'https://pia.gov.ph/news/luzon/ncr/ltfrb-reminds-puv-operators-drivers-to-display-updated-fare-matrix/',
        'https://www.pna.gov.ph/index.php/articles/1271201',
      ],
      note: 'Modern and aircon PUJ carry a higher regulated base fare.',
    },
    fareDiscounts: [
      { audience: 'Senior citizens and persons with disabilities', percent: 20 },
      { audience: 'Students', percent: 20, condition: 'Every day, including weekends and holidays; valid student identification required' },
    ],
  },
  // No national tricycle fare: tripFares resolves verified LGU coverage.
  // This entry supplies only travel-time and distance eligibility defaults.
  TRICYCLE: {
    costPerKm: 0,
    avgSpeedKmh: 22,
    drivingTimeFactor: 1.2,
    timeBufferMinutes: 3,
    maxDistanceKm: 8,
  },
  // No connected provider quote. Never rank an invented booking price.
  RIDE_HAILING: {
    costPerKm: 0,
    avgSpeedKmh: 30,
    drivingTimeFactor: 1.0,
    timeBufferMinutes: 5,
    maxDistanceKm: null,
  },
  // Walking is free but only practical for short distances.
  WALKING: {
    costPerKm: 0,
    avgSpeedKmh: 5,
    drivingTimeFactor: 0,
    timeBufferMinutes: 0,
    maxDistanceKm: 2.5,
  },
};

/** Own-vehicle assumptions when computing travel time without a live route. */
export const OWN_VEHICLE_DEFAULTS = {
  avgSpeedKmh: 40,
};

export function travelTimeMinutes(distanceKm: number, avgSpeedKmh: number): number {
  if (avgSpeedKmh <= 0) {
    return 0;
  }
  return (distanceKm / avgSpeedKmh) * 60;
}

/** Estimated fare for a mode (base + per-km when configured). */
export function estimateModeCost(
  distanceKm: number,
  defaults: TransportModeDefaults,
): number {
  if (defaults.fare) {
    const { baseFare, includedKm, perKmAfter } = defaults.fare;
    if (distanceKm <= includedKm) return baseFare;
    return baseFare + (distanceKm - includedKm) * perKmAfter;
  }
  if (defaults.costPerKm <= 0 && defaults.drivingTimeFactor > 0) {
    throw new Error('A verified local fare or provider quote is required.');
  }
  return defaults.costPerKm * distanceKm;
}

/**
 * Estimated travel time for a non-owned mode.
 * Motorized modes prefer the live driving duration so SAW compares like-for-like.
 */
export function estimateModeTravelTime(
  distanceKm: number,
  defaults: TransportModeDefaults,
  drivingDurationMinutes?: number | null,
): number {
  // Walking (and any mode with factor 0) always uses walking/absolute speed.
  if (defaults.drivingTimeFactor <= 0) {
    return travelTimeMinutes(distanceKm, defaults.avgSpeedKmh);
  }

  if (drivingDurationMinutes != null && drivingDurationMinutes > 0) {
    return (
      drivingDurationMinutes * defaults.drivingTimeFactor + defaults.timeBufferMinutes
    );
  }

  return (
    travelTimeMinutes(distanceKm, defaults.avgSpeedKmh) + defaults.timeBufferMinutes
  );
}

export function isModeEligibleForDistance(
  defaults: TransportModeDefaults,
  distanceKm: number,
): boolean {
  if (defaults.maxDistanceKm == null) return true;
  return distanceKm <= defaults.maxDistanceKm;
}
