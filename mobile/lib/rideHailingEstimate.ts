import type { TripComparisonPlan } from '@/lib/tripComparison';

/** Sedan planning model, not a Grab quotation or proof of service availability.
 * Current sedan rates: https://www.pure-ride.com/rates (checked 2026-12-02).
 * Surge structure: PCC Commission Order M-2018-001, paragraph 37.
 * 1x and 2x are scenarios, not a prediction of current supply/demand.
 */
export const RIDE_HAILING_RATES = {
  baseFare: 65, perKm: 15, perMinute: 2, effectiveDate: '2026-09-28',
  sourceUrls: [
    'https://www.pure-ride.com/rates',
    'https://www.phcc.gov.ph/storage/pdf-resources/1678156367_Commission-Order-No.-M-2018-001-dated-6April2018.pdf',
  ],
} as const;

export function estimateRideHailing(distanceKm: number, drivingMinutes: number, now = new Date()): NonNullable<TripComparisonPlan['rideHailing']> {
  if (![distanceKm, drivingMinutes].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('A valid driving distance and duration are required for the ride-hailing estimate.');
  }
  const variable = distanceKm * RIDE_HAILING_RATES.perKm + drivingMinutes * RIDE_HAILING_RATES.perMinute;
  const fareMin = Math.round((RIDE_HAILING_RATES.baseFare + variable) * 100) / 100;
  const fareMax = Math.round((RIDE_HAILING_RATES.baseFare + variable * 2) * 100) / 100;
  if (!Number.isSafeInteger(Math.round(fareMax * 100))) throw new Error('Ride-hailing estimate is too large.');
  return { fare: fareMax, minutes: drivingMinutes, enteredAt: now.toISOString(), model: {
    ...RIDE_HAILING_RATES, sourceUrls: [...RIDE_HAILING_RATES.sourceUrls], fareMin, fareMax,
    distanceKm, drivingMinutes, surgeMin: 1, surgeMax: 2,
    exclusions: 'Pickup charges and waiting time, tolls, parking and other fees excluded. Service availability is not checked.',
  } };
}
