import type { VehicleCatalogEntry } from '@/types';

/** Search brand + model together, ignoring punctuation and accents. */
const searchable = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function searchVehicleCatalog(rows: VehicleCatalogEntry[], query: string): VehicleCatalogEntry[] {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return rows.filter(row => { const text = searchable(`${row.brand} ${row.model} ${row.year ?? ''}`); return words.every(word => text.includes(word)); });
}
export const catalogVehicleLabel = (entry: VehicleCatalogEntry) => `${entry.brand} ${entry.model}${entry.year == null ? '' : ` (${entry.year})`}`;
export const catalogEfficiencyLabel = (entry: VehicleCatalogEntry) => entry.fuel_efficiency_km_per_liter == null ? 'Enter your year, fuel and km/L' : `${entry.fuel_efficiency_km_per_liter} km/L · review for your vehicle`;
