import type { TransportModeCode } from '@/constants/transportModes';
import {
  OWN_VEHICLE_DEFAULTS,
  TRANSPORT_MODE_DEFAULTS,
  estimateModeTravelTime,
  isModeEligibleForDistance,
  travelTimeMinutes,
} from '@/constants/tripDefaults';
import { resolveTripFare, type TripFareContext, type TripFareEstimate } from '@/lib/tripFares';
import { commuteTotals, type TripComparisonPlan } from '@/lib/tripComparison';
import { evaluateModes, type ModeRawScores } from '@/lib/mcda';
import type { MCDAWeights } from '@/types/mcda';

export interface TripCalculationInput {
  unavailableVehicles?: string[];
  vehicles?: { vehicleId: string; label: string; efficiency: number; price: number; source: string }[];
  distanceKm: number;
  fuelPricePerLiter: number;
  fuelEfficiencyKmPerLiter: number;
  weights: MCDAWeights;
  fareContext?: TripFareContext | null;
  /** Optional route-derived driving duration. Falls back to the documented average speed. */
  ownVehicleTravelTimeMinutes?: number;
  /** Supplied by the new UI; omitted only when evaluating legacy single-mode inputs. */
  comparison?: TripComparisonPlan;
}

/**
 * Builds raw SAW inputs (cost + travel time) for each transport mode.
 *
 * Only eligible alternatives participate in normalization. A hidden walking
 * option on a long trip must not compress the time differences of the options
 * the user can actually choose.
 */
export function buildModeRawScores(input: TripCalculationInput): ModeRawScores[] {
  const { distanceKm, fuelPricePerLiter, fuelEfficiencyKmPerLiter, ownVehicleTravelTimeMinutes } =
    input;

  if (![distanceKm, fuelPricePerLiter, fuelEfficiencyKmPerLiter].every((value) => Number.isFinite(value) && value > 0) ||
      (ownVehicleTravelTimeMinutes != null && (!Number.isFinite(ownVehicleTravelTimeMinutes) || ownVehicleTravelTimeMinutes <= 0))) {
    throw new Error('Enter a valid distance, fuel price, efficiency and travel time.');
  }
  const ownFuelCost = (distanceKm / fuelEfficiencyKmPerLiter) * fuelPricePerLiter;

  const ownTravelTime =
    ownVehicleTravelTimeMinutes != null && ownVehicleTravelTimeMinutes > 0
      ? ownVehicleTravelTimeMinutes
      : travelTimeMinutes(distanceKm, OWN_VEHICLE_DEFAULTS.avgSpeedKmh);

  const modes: ModeRawScores[] = [
    {
      modeCode: 'OWN_VEHICLE',
      fuelCost: ownFuelCost,
      travelTime: ownTravelTime,
    },
  ];

  if (input.comparison) {
    if (input.comparison.commute) {
      const totals = commuteTotals(input.comparison.commute);
      modes.push({ modeCode: 'COMMUTING', fuelCost: totals.fare, travelTime: totals.minutes });
    }
    const quote = input.comparison.rideHailing;
    if (quote) {
      if (!Number.isFinite(quote.fare) || quote.fare < 0 || !Number.isFinite(quote.minutes) || quote.minutes <= 0 ||
        !Number.isFinite(Date.parse(quote.enteredAt))) throw new Error('Enter a valid ride-hailing quote and total travel time.');
      modes.push({ modeCode: 'RIDE_HAILING', fuelCost: quote.fare, travelTime: quote.minutes });
    }
    return modes;
  }

  (Object.keys(TRANSPORT_MODE_DEFAULTS) as Exclude<TransportModeCode, 'OWN_VEHICLE' | 'COMMUTING'>[]).forEach(
    (code) => {
      const defaults = TRANSPORT_MODE_DEFAULTS[code];
      if (!isModeEligibleForDistance(defaults, distanceKm)) {
        return;
      }

      const fare = resolveTripFare(code, distanceKm, input.fareContext);
      if (fare.price == null) return;
      modes.push({
        modeCode: code,
        fuelCost: fare.price,
        travelTime: estimateModeTravelTime(
          distanceKm,
          defaults,
          ownVehicleTravelTimeMinutes,
        ),
      });
    },
  );

  return modes;
}

export function calculateTripRecommendation(input: TripCalculationInput) {
  const rawScores = buildModeRawScores(input);
  if (input.vehicles?.some(vehicle => !Number.isFinite(vehicle.price) || vehicle.price <= 0 || !Number.isFinite(vehicle.efficiency) || vehicle.efficiency <= 0)) throw new Error('Saved vehicle price and efficiency must be positive.');
  const vehicleScores = (input.vehicles ?? []).map(vehicle => ({ modeCode: 'OWN_VEHICLE' as const,
    fuelCost: input.distanceKm / vehicle.efficiency * vehicle.price,
    travelTime: rawScores[0].travelTime }));
  if (input.vehicles?.length) rawScores.splice(0, 1, ...vehicleScores);
  const evaluations = evaluateModes(rawScores, input.weights).map((evaluation, index) => {
    if (evaluation.modeCode === 'OWN_VEHICLE' && input.vehicles?.[index]) {
      const vehicle = input.vehicles[index];
      return { ...evaluation, vehicleId: vehicle.vehicleId, label: vehicle.label,
        vehicleDetails: { efficiency: vehicle.efficiency, price: vehicle.price, source: vehicle.source } };
    }
    if (evaluation.modeCode === 'COMMUTING' && input.comparison?.commute) {
      return { ...evaluation, ...(input.comparison.commute.estimate ? { label: 'Commuting · jeepney estimate' } : {}),
        journeyDetails: { kind: 'commuting' as const, commute: input.comparison.commute, travelers: 1 as const } };
    }
    if (evaluation.modeCode === 'RIDE_HAILING' && input.comparison?.rideHailing) {
      return { ...evaluation, journeyDetails: { kind: 'ride_hailing' as const, quote: input.comparison.rideHailing, travelers: 1 as const } };
    }
    return evaluation;
  });

  const sorted = [...evaluations].sort((a, b) => b.weightedScore - a.weightedScore);
  const recommended = sorted[0] ?? null;
  const fares: (TripFareEstimate & { mode: TransportModeCode })[] = input.comparison ? [
    { mode: 'COMMUTING', price: input.comparison.commute ? commuteTotals(input.comparison.commute).fare : null,
      source: input.comparison.commute?.estimate?.source,
      note: input.comparison.commute?.estimate
        ? `LTFRB traditional jeepney planning estimate · one passenger, one boarding. ${input.comparison.commute.estimate.assumptions}`
        : input.comparison.commute?.automatic ? 'Google Maps complete transit fare and journey duration · one traveler'
        : input.comparison.commute
        ? `${input.comparison.commute.legs.length} journey legs · complete journey fare and duration · ${input.comparison.commute.waitingMinutes} min waiting/transfers included`
        : input.comparison.unavailable?.commuting || 'Commuting fare unavailable.' },
    { mode: 'RIDE_HAILING', price: input.comparison.rideHailing?.fare ?? null,
      note: input.comparison.rideHailing?.model ? 'Sedan planning estimate · 2× surge scenario used · pickup charges/waiting, tolls and other fees excluded · service availability not checked' : input.comparison.rideHailing ? 'Grab upper fare estimate · Google driving duration plus pickup · fare may change before booking'
        : input.comparison.unavailable?.rideHailing || 'Grab fare estimate unavailable.' },
  ] : (Object.keys(TRANSPORT_MODE_DEFAULTS) as Exclude<TransportModeCode, 'OWN_VEHICLE' | 'COMMUTING'>[])
    .map(mode => ({ mode, ...resolveTripFare(mode, input.distanceKm, input.fareContext) }));
  return { evaluations: sorted, recommended, fares, unavailableVehicles: input.unavailableVehicles, groupedComparison: input.comparison != null };
}
