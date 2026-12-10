import { createClient } from 'npm:@supabase/supabase-js@2';

// Official contracts: developers.google.com/maps/documentation/routes/transit-route
// and developer.grab.com/docs/partner-farefeed/. All credentials stay on the server.
const cors = { 'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const unavailable = (reason: string, message: string) => ({ status: 'unavailable', reason, message });
const record = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const seconds = (value: unknown): number => typeof value === 'string' && /^\d+(?:\.\d+)?s$/.test(value) ? Number(value.slice(0, -1)) : NaN;
function point(value: unknown): value is { latitude: number; longitude: number } {
  return record(value) && typeof value.latitude === 'number' && Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90 &&
    typeof value.longitude === 'number' && Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;
}
function waypoint(value: string) {
  if (value.startsWith('place_id:')) return { placeId: value.slice(9) };
  const parts = value.split(',');
  const location = { latitude: Number(parts[0]), longitude: Number(parts[1]) };
  return parts.length === 2 && parts.every(part => part.trim()) && point(location)
    ? { location: { latLng: location } } : { address: value };
}
async function providerRequest(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try { return await fetch(url, { ...init, signal: controller.signal, redirect: 'error' }); }
  finally { clearTimeout(timer); }
}
const noTransit = () => unavailable('no_route', 'No public-transport route is available for this journey.');
const noFare = () => unavailable('no_complete_fare', 'A commute route was found, but its full fare is unavailable.');

async function transit(origin: string, destination: string) {
  const routesKey = Deno.env.get('GOOGLE_ROUTES_API_KEY')?.trim();
  const key = routesKey || Deno.env.get('GOOGLE_DIRECTIONS_API_KEY')?.trim() || Deno.env.get('GOOGLE_MAPS_API_KEY')?.trim();
  if (!key) return unavailable('not_configured', 'Automatic commuting is not connected yet.');
  try {
    let fare: unknown, currency: unknown, duration: number, steps: Array<{ label: string; mode: string; minutes: number }>;
    if (routesKey) {
      const response = await providerRequest('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'routes.duration,routes.travelAdvisory.transitFare,routes.legs.steps.travelMode,routes.legs.steps.staticDuration,routes.legs.steps.transitDetails.transitLine.name,routes.legs.steps.transitDetails.transitLine.nameShort,routes.legs.steps.transitDetails.transitLine.vehicle.type' },
        body: JSON.stringify({ origin: waypoint(origin), destination: waypoint(destination), travelMode: 'TRANSIT',
          languageCode: 'en', regionCode: 'PH', units: 'METRIC' }),
      });
      if (!response.ok) return unavailable('provider_error', 'Commute fares could not be loaded. Try comparing again.');
      const payload = await response.json();
      const route = record(payload) && Array.isArray(payload.routes) ? payload.routes[0] : null;
      if (!record(route)) return noTransit();
      duration = seconds(route.duration) / 60;
      const money = route.travelAdvisory?.transitFare;
      currency = money?.currencyCode;
      const units = typeof money?.units === 'string' && /^\d+$/.test(money.units) ? Number(money.units) : money?.units === undefined ? 0 : NaN;
      const nanos = money?.nanos ?? 0;
      fare = nonnegative(units) && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9 ? units + nanos / 1e9 : NaN;
      steps = (Array.isArray(route.legs) ? route.legs : []).flatMap((leg: any) => Array.isArray(leg?.steps) ? leg.steps : []).slice(0, 80)
        .map((step: any) => ({ mode: step?.travelMode === 'WALK' ? 'WALKING' : 'TRANSIT',
          label: step?.travelMode === 'WALK' ? 'Walk' : String(step?.transitDetails?.transitLine?.nameShort || step?.transitDetails?.transitLine?.name || 'Public transport').slice(0, 160),
          minutes: seconds(step?.staticDuration) / 60 }));
    } else {
      const query = new URLSearchParams({ origin, destination, mode: 'transit', departure_time: 'now', region: 'ph', key });
      const response = await providerRequest(`https://maps.googleapis.com/maps/api/directions/json?${query}`, { method: 'GET' });
      if (!response.ok) return unavailable('provider_error', 'Commute fares could not be loaded. Try comparing again.');
      const payload = await response.json();
      if (payload?.status === 'ZERO_RESULTS' || payload?.status === 'NOT_FOUND') return noTransit();
      if (payload?.status !== 'OK') return unavailable('provider_error', 'Commute fares could not be loaded. Try comparing again.');
      const route = payload.routes?.[0];
      if (!record(route) || !Array.isArray(route.legs)) return noTransit();
      duration = route.legs.reduce((total: number, leg: any) => total + (positive(leg?.duration?.value) ? leg.duration.value : NaN), 0) / 60;
      fare = route.fare?.value;
      currency = route.fare?.currency;
      steps = route.legs.flatMap((leg: any) => Array.isArray(leg?.steps) ? leg.steps : []).slice(0, 80)
        .map((step: any) => ({ mode: step?.travel_mode === 'WALKING' ? 'WALKING' : 'TRANSIT',
          label: step?.travel_mode === 'WALKING' ? 'Walk' : String(step?.transit_details?.line?.short_name || step?.transit_details?.line?.name || 'Public transport').slice(0, 160),
          minutes: positive(step?.duration?.value) ? step.duration.value / 60 : NaN }));
    }
    // Missing/partial or non-PHP fares never become zero-priced alternatives.
    if (currency !== 'PHP' || !nonnegative(fare)) return noFare();
    if (!positive(duration)) return unavailable('invalid_response', 'The commute travel time is unavailable.');
    return { status: 'ok', fare, minutes: duration, provider: 'google_maps', fetchedAt: new Date().toISOString(),
      steps: steps.filter(step => nonnegative(step.minutes)) };
  } catch {
    return unavailable('provider_error', 'Commute fares could not be loaded. Try comparing again.');
  }
}

async function grab(pickUp: unknown, dropOff: unknown, origin: string, destination: string) {
  // A valid partner OAuth access token with scope ride.estimate is required.
  // No private consumer API, browser cookie, or invented tariff is used.
  const token = Deno.env.get('GRAB_FAREFEED_ACCESS_TOKEN')?.trim();
  if (!token) return unavailable('not_connected', 'Grab fare estimates are not connected yet.');
  if (!point(pickUp) || !point(dropOff)) return unavailable('no_coordinates', 'Exact pickup and drop-off locations are unavailable for Grab.');
  const staging = Deno.env.get('GRAB_FAREFEED_ENVIRONMENT') === 'staging';
  // Staging prices are test data and must never enter a user comparison.
  if (staging) return unavailable('staging', 'Grab is in test mode; live fare estimates are unavailable.');
  try {
    const response = await providerRequest('https://partner-api.grab.com/farefeed/v1/estimate', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'cache-control': 'no-cache' },
      body: JSON.stringify({ pickUp: { ...pickUp, address: origin }, dropOff: { ...dropOff, address: destination } }),
    });
    if (response.status === 404) return unavailable('not_served', 'Grab has no available service for these locations.');
    if (response.status === 401 || response.status === 403) return unavailable('not_authorized', 'Grab fare estimates are temporarily unavailable.');
    if (!response.ok) return unavailable('provider_error', 'Grab could not return a fare estimate. Try comparing again.');
    const payload = await response.json();
    const services = (record(payload) && Array.isArray(payload.services) ? payload.services : []).filter((service: any) =>
      record(service) && typeof service.serviceName === 'string' && service.serviceName.trim() &&
      service.fare?.currency === 'PHP' && nonnegative(service.fare.minFare) && nonnegative(service.fare.maxFare) &&
      service.fare.maxFare >= service.fare.minFare && nonnegative(service.eta))
      .sort((a: any, b: any) => a.fare.maxFare - b.fare.maxFare || a.eta - b.eta);
    const service = services[0];
    if (!service) return unavailable('no_quote', 'No PHP fare estimate is available from Grab for this journey.');
    const link = typeof service.deepLink === 'string' && service.deepLink.startsWith('https://grab.onelink.me/') ? service.deepLink : undefined;
    return { status: 'ok', provider: 'grab', serviceName: service.serviceName.slice(0, 120),
      fareMin: service.fare.minFare, fareMax: service.fare.maxFare, pickupMinutes: service.eta,
      fetchedAt: new Date().toISOString(), ...(link ? { deepLink: link } : {}) };
  } catch {
    return unavailable('provider_error', 'Grab could not return a fare estimate. Try comparing again.');
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return json({ error: 'Invalid request.' }, 405);
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const url = Deno.env.get('SUPABASE_URL');
  let key = Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY');
  if (!key) { try { key = Object.values(JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}')).find(value => typeof value === 'string' && value) as string; } catch { /* no key */ } }
  if (!token || !url || !key) return json({ error: 'Sign in to compare transport options.' }, 401);
  try {
    const { data, error } = await createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).auth.getUser(token);
    if (error || !data.user) return json({ error: 'Sign in to compare transport options.' }, 401);
  } catch { return json({ error: 'Sign in to compare transport options.' }, 401); }
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid locations.' }, 400); }
  if (!record(body) || typeof body.origin !== 'string' || typeof body.destination !== 'string' ||
    !body.origin.trim() || !body.destination.trim() || body.origin.length > 500 || body.destination.length > 500) return json({ error: 'Invalid locations.' }, 400);
  const [commuting, rideHailing] = await Promise.all([
    transit(body.origin.trim(), body.destination.trim()), body.includeRideHailing === false
      ? Promise.resolve(unavailable('not_requested', 'Ride-hailing uses the local planning model.'))
      : grab(body.pickUp, body.dropOff, body.origin.trim(), body.destination.trim()),
  ]);
  return json({ commuting, rideHailing });
});
