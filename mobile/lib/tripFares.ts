import type { TransportModeCode } from '@/constants/transportModes';
import { TRANSPORT_MODE_DEFAULTS, estimateModeCost, type FareProvenance } from '@/constants/tripDefaults';

export interface FareLocality {
  city: string | null;
  latitude: number;
  longitude: number;
}
export interface TripFareContext {
  origin: FareLocality | null;
  destination: FareLocality | null;
}
export interface TripFareEstimate {
  price: number | null;
  note: string;
  source?: FareProvenance;
}

export const NAGA_TRICYCLE_SOURCE: FareProvenance = {
  authority: 'Naga City ordinances 2024-002 and 2022-071',
  className: 'Regular trimobile · one passenger',
  // The 2024 ordinance depends on approval/publication; do not invent a date.
  effectiveDate: null,
  sourceUrls: [
    'https://www2.naga.gov.ph/wp-content/uploads/2024/01/Ordno-2024-002-Trimobile-Fare-P15.00.pdf',
    'https://www2.naga.gov.ph/wp-content/uploads/2022/09/ord2022-071.pdf',
  ],
  checkedDate: '2026-12-01',
  note: '₱15 regular minimum per passenger, within the initial 3 km. Longer and special routes require the local fare matrix. Discounts are not applied automatically.',
};

function isNagaCamarinesSur(place: FareLocality | null | undefined): boolean {
  if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) return false;
  const city = place.city?.trim().toLowerCase().replace(/\s+/g, ' ');
  // City comes from reverse geocoding, never a typed address or a DOE region.
  // Coordinates disambiguate Naga, Cebu; this box does not establish city limits.
  return (city === 'naga' || city === 'naga city' || city === 'city of naga') &&
    place.latitude >= 13.4 && place.latitude <= 13.8 && place.longitude >= 123 && place.longitude <= 123.5;
}

export function resolveTripFare(
  mode: Exclude<TransportModeCode, 'OWN_VEHICLE' | 'COMMUTING'>,
  distanceKm: number,
  context?: TripFareContext | null,
): TripFareEstimate {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) throw new Error('Enter a valid fare distance.');
  if (mode === 'WALKING') return { price: 0, note: 'No fare' };
  if (mode === 'TRICYCLE') {
    if (isNagaCamarinesSur(context?.origin) && isNagaCamarinesSur(context?.destination) && distanceKm <= 3) {
      return { price: 15, source: NAGA_TRICYCLE_SOURCE,
        note: `Naga City regular fare · ₱15 per passenger · first 3 km. ${NAGA_TRICYCLE_SOURCE.authority}. Discounts and special trips are not included.` };
    }
    return { price: null, note: 'Tricycle not compared: a verified local fare matrix is not available for this route. Naga’s ₱15 minimum only covers verified local trips within 3 km.' };
  }
  if (mode === 'RIDE_HAILING') {
    return { price: null, note: 'Ride-hailing not compared: an actual provider quote is required. No live booking fare is connected.' };
  }
  const defaults = TRANSPORT_MODE_DEFAULTS[mode];
  return { price: estimateModeCost(distanceKm, defaults), source: defaults.fareSource,
    note: 'Traditional jeepney estimate · ₱14 first 4 km, then ₱2/km, per passenger for one boarding. LTFRB adjustment implemented September 28, 2026. Actual route matrices, transfers and modern PUJ fares may differ; discounts are not applied automatically.' };
}
