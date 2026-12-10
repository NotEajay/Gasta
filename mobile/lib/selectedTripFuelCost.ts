/** Match Trip History's saved recommendation; alternatives are mutually exclusive.
 * A single untagged legacy own-vehicle evaluation is supported. Ambiguous or
 * malformed records are excluded rather than assigned an invented expense.
 * Keep in sync with gasta_private.selected_trip_fuel_cost in the database.
 */
export function selectedTripFuelCost(trip: {
  mode_evaluations: unknown;
  vehicle_id?: string | null;
  recommended_mode_code?: string;
}): number | null {
  if (trip.recommended_mode_code !== 'OWN_VEHICLE' || !Array.isArray(trip.mode_evaluations)) return null;
  const own = trip.mode_evaluations.filter(e => e?.modeCode === 'OWN_VEHICLE');
  const matched = own.filter(e => e.vehicleId
    ? e.vehicleId === trip.vehicle_id
    : !trip.vehicle_id || own.length === 1);
  if (matched.length !== 1) return null;
  const value = matched[0]?.raw?.fuelCost;
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^[0-9]+(\.[0-9]+)?$/.test(String(value))) return null;
  const cost = Number(value);
  return Number.isFinite(cost) && cost <= Number.MAX_SAFE_INTEGER ? cost : null;
}
