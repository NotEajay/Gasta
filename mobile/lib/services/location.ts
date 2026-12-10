import * as Location from 'expo-location';

import { DOE_REGIONS, REGION_CENTROIDS, type DoeRegionCode } from '@/constants/regions';

/**
 * Foreground location, shared by Prices and Trip.
 *
 * Reuses `expo-location`, which the app already ships and already uses in
 * /trip/pick-map. No second geolocation library is introduced, and nothing here
 * is background location, continuous tracking, geofencing or a location store --
 * there is no Supabase write anywhere in this file.
 *
 * Everything is opt-in and cached for the session. Permission is never
 * required: a refusal leaves the app exactly as usable as before, and the user
 * can retry later from a `Near me` control rather than being nagged.
 */

export type LocationPermissionState = 'granted' | 'denied' | 'undetermined';

export interface ResolvedPlace {
  latitude: number;
  longitude: number;
  /** Nearest DOE pricing area, from coordinates alone. */
  regionCode: DoeRegionCode;
  /**
   * Best-effort city / municipality, from reverse geocoding.
   *
   * `null` when geocoding is unavailable. Callers must treat this as optional
   * and degrade to region-only rather than failing.
   */
  city: string | null;
}

const PERMISSION_COPY = 'Use your location to show fuel prices near your area.';

/** Session cache so a re-render or tab switch never re-asks the GPS. */
let cachedPlace: ResolvedPlace | null = null;
let cachedPermission: LocationPermissionState | null = null;
let inFlight: Promise<ResolvedPlace | null> | null = null;
let inFlightRequestsPermission = false;
let locationError: string | null = null;
let initialPermissionRequest: Promise<void> | null = null;
let locationVersion = 0;
const placeListeners = new Set<(place: ResolvedPlace) => void>();

export function subscribeLocation(listener: (place: ResolvedPlace) => void): () => void {
  placeListeners.add(listener);
  return () => { placeListeners.delete(listener); };
}

function within<T>(promise: Promise<T>, milliseconds: number, fallback: T): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), milliseconds);
    promise.then(value => { clearTimeout(timer); resolve(value); }, () => {
      clearTimeout(timer); resolve(fallback);
    });
  });
}

export function getLocationError(): string | null { return locationError; }

/** Ask once on the first signed-in native visit; an earlier refusal is respected. */
export function requestInitialLocationPermission(): Promise<void> {
  if (initialPermissionRequest) return initialPermissionRequest;
  initialPermissionRequest = (async () => {
    try {
      const status = await within(Location.getForegroundPermissionsAsync(), 2000, null);
      if (status?.status === Location.PermissionStatus.UNDETERMINED) {
        await resolveCurrentPlace({ requestIfNeeded: true, force: true });
      }
    } catch { /* Manual selection and the explicit Near me retry remain available. */ }
  })().finally(() => { initialPermissionRequest = null; });
  return initialPermissionRequest;
}

export function clearLocationCache(): void {
  locationVersion++;
  cachedPlace = null;
  cachedPermission = null;
  inFlight = null;
  locationError = null;
}

export function getCachedLocation(): ResolvedPlace | null {
  return cachedPlace;
}

/** The explanation shown alongside the OS prompt. */
export const LOCATION_PERMISSION_REASON = PERMISSION_COPY;

function mapPermission(status: Location.PermissionStatus): LocationPermissionState {
  if (status === Location.PermissionStatus.GRANTED) return 'granted';
  if (status === Location.PermissionStatus.DENIED) return 'denied';
  return 'undetermined';
}

/**
 * Great-circle distance in kilometres (Haversine).
 *
 * Used by Home to rank verified stations within `NEARBY_STATION_RADIUS_KM`.
 * Returns null when either coordinate pair is incomplete or non-finite, so
 * callers can skip distance ranking without inventing a zero.
 */
export function haversineKm(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number | null {
  if (
    ![fromLat, fromLng, toLat, toLng].every((value) => Number.isFinite(value))
  ) {
    return null;
  }

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(toLat - fromLat);
  const dLng = toRad(toLng - fromLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(fromLat)) * Math.cos(toRad(toLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Nearest DOE pricing area from coordinates.
 *
 * Reuses the same REGION_CENTROIDS the rest of the app already trusts, so no
 * new geography is introduced. This is a FALLBACK: a reverse-geocoded city is
 * preferred when available, because a centroid is a coarse point and pricing
 * area borders do not follow it exactly.
 */
export function regionFromCoordinates(
  latitude: number,
  longitude: number
): DoeRegionCode {
  let best: DoeRegionCode = 'NCR';
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const region of DOE_REGIONS) {
    const centroid = REGION_CENTROIDS[region.code];
    const dLat = latitude - centroid.latitude;
    const dLng = (longitude - centroid.longitude) * Math.cos((latitude * Math.PI) / 180);
    const distance = dLat * dLat + dLng * dLng;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = region.code;
    }
  }
  return best;
}

/**
 * Reverse geocode to a city / municipality name.
 *
 * Platform geocoder only. Any failure returns null -- the caller carries on with
 * the region it already has, because a missing city name must never take the
 * Prices screen down.
 */
async function reverseGeocodeCity(
  latitude: number,
  longitude: number
): Promise<string | null> {
  try {
    const places = await within(Location.reverseGeocodeAsync({ latitude, longitude }), 2000, []);
    const place = places?.[0];
    const city = place?.city ?? place?.subregion ?? place?.district ?? null;
    return city ? city.trim() || null : null;
  } catch {
    return null;
  }
}

/**
 * Reverse geocode coordinates to a city / municipality name.
 *
 * Exposed separately from `resolveCurrentPlace` so a screen that already HAS
 * coordinates -- because its map picker returned an origin, for instance -- can
 * resolve a city without ever asking the OS for a GPS fix it does not need.
 *
 * Platform geocoder only. Any failure returns null; callers must degrade to
 * region-only rather than failing.
 */
export async function reverseGeocodeCityOnly(
  latitude: number,
  longitude: number
): Promise<string | null> {
  return reverseGeocodeCity(latitude, longitude);
}

/**
 * Resolve the user's current place, asking for permission if needed.
 *
 * `requestIfNeeded: false` is the non-nagging path used on first paint: it reads
 * the existing grant without prompting. A `Near me` tap passes `true` to
 * actively request.
 */
export async function resolveCurrentPlace(options?: {
  requestIfNeeded?: boolean;
  force?: boolean;
}): Promise<ResolvedPlace | null> {
  const requestIfNeeded = options?.requestIfNeeded ?? false;
  const force = options?.force ?? false;

  if (!force && cachedPlace) return cachedPlace;
  // Collapse concurrent callers onto one GPS request.
  if (inFlight && (!requestIfNeeded || inFlightRequestsPermission)) return inFlight;
  inFlightRequestsPermission = requestIfNeeded;
  locationError = null;
  const version = ++locationVersion;
  const publishPosition = async (position: Location.LocationObject): Promise<ResolvedPlace | null> => {
    const { latitude, longitude } = position.coords;
    if (version !== locationVersion || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const city = await reverseGeocodeCity(latitude, longitude);
    if (version !== locationVersion) return null;
    cachedPlace = { latitude, longitude, regionCode: regionFromCoordinates(latitude, longitude), city };
    locationError = null;
    for (const listener of placeListeners) listener(cachedPlace);
    return cachedPlace;
  };

  const run = (async (): Promise<ResolvedPlace | null> => {
    try {
      let status = await within(Location.getForegroundPermissionsAsync(), 2000, null);
      if (!status) {
        locationError = 'Could not check location permission. Try Near me again or choose your area manually.';
        return null;
      }
      if (status.status !== Location.PermissionStatus.GRANTED) {
        if (!requestIfNeeded) {
          cachedPermission = mapPermission(status.status);
          return null;
        }
        status = await within(Location.requestForegroundPermissionsAsync(), 15_000, null);
        if (!status) {
          locationError = 'Location permission was not returned. Try Near me again or choose your area manually.';
          return null;
        }
      }

      cachedPermission = mapPermission(status.status);
      if (status.status !== Location.PermissionStatus.GRANTED) {
        locationError = 'Location permission is off. Enable it in your phone settings or choose an area manually.';
        return null;
      }

      if (!(await within(Location.hasServicesEnabledAsync(), 1500, true))) {
        locationError = 'Turn on your phone’s Location service, then try Near me again.';
        return null;
      }

      const recent = await within(Location.getLastKnownPositionAsync({ maxAge: 60000, requiredAccuracy: 1000 }), 1000, null);
      const freshPosition = recent ? null : Location.getCurrentPositionAsync({
        // A cold Android fused provider may never acquire GPS at Balanced.
        // This is a bounded one-shot request; recent positions remain preferred.
        accuracy: Location.Accuracy.High, mayShowUserSettingsDialog: true,
      });
      const position = recent ?? await within(freshPosition!, 8000, null);
      if (!position) {
        // Let this one-shot GPS result improve the area if it arrives late.
        // Controls have already resumed; manual filters and newer requests win.
        void freshPosition?.then(publishPosition).catch(() => {});
        locationError = 'Could not get a location fix. Move near a window or choose your area manually, then retry.';
        return null;
      }
      return await publishPosition(position);
    } catch {
      locationError = 'Could not read your location. Check your phone’s Location settings and try again.';
      return null;
    }
  })();

  inFlight = run;
  try { return await run; }
  finally { if (inFlight === run) inFlight = null; }
}

export function getLocationPermissionState(): LocationPermissionState | null {
  return cachedPermission;
}

/**
 * Match a free-text city against the area names a bulletin actually publishes.
 *
 * Bulletin areas are real DOE strings such as "Naga City", so matching is
 * normalised case/whitespace and suffix-insensitive. It NEVER invents an area:
 * when nothing matches it returns null and the caller keeps Region + "All
 * areas".
 */
export function matchBulletinArea(city: string | null, areas: string[]): string | null {
  if (!city) return null;
  const normalise = (value: string) =>
    value
      .toLowerCase()
      .replace(/[.,]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const target = normalise(city);
  if (!target) return null;

  // Drop the generic suffix so "Naga City" also matches a bare "Naga" row.
  const stem = target.replace(/\s+(city|municipality|province)$/i, '').trim();

  for (const area of areas) {
    const candidate = normalise(area);
    if (!candidate) continue;
    const candidateStem = candidate
      .replace(/\s+(city|municipality|province)$/i, '')
      .trim();
    if (candidate === target || candidateStem === stem) return area;
    if (candidate.includes(target) || target.includes(candidate)) return area;
    if (stem && (candidateStem.includes(stem) || stem.includes(candidateStem))) return area;
  }
  return null;
}
