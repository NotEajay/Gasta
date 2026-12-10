import type { Vehicle, VehicleCatalogEntry } from '@/types';

export interface TripVehicleDraft {
  efficiency: string;
  catalog: VehicleCatalogEntry | null;
}
let draft: { userId: string; value: TripVehicleDraft; expires: number } | null = null;
let saved: { userId: string; vehicle: Vehicle } | null = null;

/** Session-only handoff. Trip prices are deliberately excluded from refill history. */
export function stageTripVehicleDraft(userId: string, value: TripVehicleDraft): void {
  draft = { userId, value: { ...value }, expires: Date.now() + 10 * 60_000 };
  saved = null;
}
export function consumeTripVehicleDraft(userId: string): TripVehicleDraft | null {
  if (!draft || draft.userId !== userId || draft.expires < Date.now()) return null;
  const value = draft.value;
  draft = null;
  return value;
}
export function completeTripVehicleDraft(userId: string, vehicle: Vehicle): void {
  if (vehicle.user_id === userId) saved = { userId, vehicle };
}
export function consumeTripSavedVehicle(userId: string): Vehicle | null {
  if (!saved || saved.userId !== userId) return null;
  const vehicle = saved.vehicle;
  saved = null;
  return vehicle;
}
