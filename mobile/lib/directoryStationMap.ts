import { haversineKm } from '@/lib/services/location';
import type { NearbyFuelStation } from '@/lib/services/googlePlacesAutocomplete';
import type { OfficialStation } from '@/lib/services/stationDirectory';

export interface DirectoryMapStation extends NearbyFuelStation {
  directoryStationId: string | null;
}

export interface DirectoryMapPrice {
  price: number | null;
  source: string;
  kind: 'verified' | 'doe' | 'unavailable';
  verifiedAt?: string;
}

const normalizedPlaceId = (id: string) => id.trim().replace(/^places\//, '');

/** Bounded discovery anchors for the zoomed-out overview, not invented stations. */
export const DIRECTORY_OVERVIEW_AREAS = [
  { latitude: 18.1978, longitude: 120.5936 }, // Laoag
  { latitude: 16.4023, longitude: 120.5960 }, // Baguio
  { latitude: 14.5995, longitude: 120.9842 }, // Metro Manila
  { latitude: 13.6218, longitude: 123.1948 }, // Naga
  { latitude: 9.7392, longitude: 118.7353 }, // Puerto Princesa
  { latitude: 10.7202, longitude: 122.5621 }, // Iloilo
  { latitude: 10.3157, longitude: 123.8854 }, // Cebu
  { latitude: 11.2445, longitude: 125.0037 }, // Tacloban
  { latitude: 8.4542, longitude: 124.6319 }, // Cagayan de Oro
  { latitude: 6.9214, longitude: 122.0790 }, // Zamboanga
  { latitude: 7.1907, longitude: 125.4553 }, // Davao
  { latitude: 6.1164, longitude: 125.1716 }, // General Santos
] as const;

/** Never attach a verified price by a similar station name. Google branches
 * match only an existing Place ID; known verified directory locations can also
 * appear on their own saved coordinates, retaining their original record ID. */
export function buildDirectoryMapStations(
  googleStations: NearbyFuelStation[], directory: OfficialStation[],
  verifiedIds: ReadonlySet<string>, origin: { latitude: number; longitude: number },
  nationwide = false,
): DirectoryMapStation[] {
  const byGoogleId = new Map<string, string[]>();
  for (const station of directory) {
    if (!station.google_place_id?.trim()) continue;
    const id = normalizedPlaceId(station.google_place_id);
    byGoogleId.set(id, [...byGoogleId.get(id) ?? [], station.id]);
  }
  const covered = new Set<string>();
  const result: DirectoryMapStation[] = googleStations.map(station => {
    const ids = byGoogleId.get(normalizedPlaceId(station.placeId));
    const directoryStationId = ids?.length === 1 ? ids[0] : null;
    if (directoryStationId) covered.add(directoryStationId);
    return { ...station, directoryStationId };
  });
  const registered: DirectoryMapStation[] = [];
  for (const station of directory) {
    const lat = station.latitude, lng = station.longitude;
    if (covered.has(station.id) || (!nationwide && !verifiedIds.has(station.id)) || lat == null || lng == null ||
      !Number.isFinite(lat) || !Number.isFinite(lng) || lat < 4 || lat > 22.5 || lng < 116 || lng > 127) continue;
    const distanceKm = haversineKm(origin.latitude, origin.longitude, lat, lng);
    if (distanceKm == null || (!nationwide && distanceKm > 30)) continue;
    registered.push({ placeId: `directory:${station.id}`, directoryStationId: station.id,
      name: station.name, address: station.address ?? 'Address unavailable', latitude: lat, longitude: lng,
      distanceKm, attributions: [] });
  }
  return [...result, ...registered.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, nationwide ? undefined : 20)]
    .sort((a, b) => a.distanceKm - b.distanceKm || a.name.localeCompare(b.name));
}
