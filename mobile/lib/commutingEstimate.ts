import { TRANSPORT_MODE_DEFAULTS, estimateModeCost } from '@/constants/tripDefaults';
import type { TripComparisonPlan } from '@/lib/tripComparison';

type Point = { latitude: number; longitude: number };
export interface CommuteEstimateInput {
  origin: string; destination: string; pickUp?: Point; dropOff?: Point;
  distanceKm: number; drivingMinutes: number;
}
function coveredPoint(point: Point | undefined, value: string): boolean {
  if (!point) {
    const parts = value.split(',');
    if (parts.length !== 2 || parts.some(part => !part.trim())) return false;
    point = { latitude: Number(parts[0]), longitude: Number(parts[1]) };
  }
  return Number.isFinite(point.latitude) && Number.isFinite(point.longitude) &&
    point.latitude >= 4 && point.latitude <= 22.5 && point.longitude >= 116 && point.longitude <= 127;
}

/** A direct traditional-jeepney planning scenario, not a verified route/quote.
 * Never invent transfers, tricycle fares, or a Google whole-journey fare.
 */
export function estimateCommuting(input: CommuteEstimateInput): TripComparisonPlan['commute'] | null {
  if (![input.distanceKm, input.drivingMinutes].every(value => Number.isFinite(value) && value > 0)) return null;
  if (!coveredPoint(input.pickUp, input.origin) || !coveredPoint(input.dropOff, input.destination)) return null;
  const defaults = TRANSPORT_MODE_DEFAULTS.JEEPNEY;
  if (!defaults.fare || !defaults.fareSource) return null;
  const fare = Math.round(estimateModeCost(input.distanceKm, defaults) * 100) / 100;
  const movingMinutes = input.drivingMinutes * defaults.drivingTimeFactor;
  if (!Number.isSafeInteger(Math.round(fare * 100)) || !Number.isFinite(movingMinutes) || movingMinutes <= 0 ||
    !Number.isSafeInteger(Math.round((movingMinutes + defaults.timeBufferMinutes) * 60))) return null;
  return { legs: [{ mode: 'JEEPNEY', fare, minutes: movingMinutes }], waitingMinutes: defaults.timeBufferMinutes,
    estimate: { kind: 'ltfrb_jeepney', source: { ...defaults.fareSource, sourceUrls: [...(defaults.fareSource.sourceUrls ?? [])] },
      ...defaults.fare, distanceKm: input.distanceKm, drivingMinutes: input.drivingMinutes,
      timeFactor: defaults.drivingTimeFactor, waitingMinutes: defaults.timeBufferMinutes,
      assumptions: 'Assumes one direct traditional jeepney ride over the driving-route distance. Actual jeepney routes and availability are not verified. Extra tricycle rides, transfers and discounts are not included. Time is modeled from driving time, not a transit timetable.' } };
}
