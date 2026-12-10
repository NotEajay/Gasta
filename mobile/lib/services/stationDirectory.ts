import { DOE_REGIONS, type DoeRegionCode } from '@/constants/regions';
import { REPORT_MAX_AGE_DAYS } from '@/constants/communityReports';
import { supabase } from '@/lib/supabase';
import { fetchLatestBulletinForRegion, fetchFuelPricesForBulletin } from '@/lib/services/fuelPrices';

export interface OfficialStation {
  id: string;
  name: string;
  address: string | null;
  operating_hours: string | null;
  fuel_types: string[];
  source_url: string | null;
  last_synced_at: string | null;
  latitude?: number | null;
  longitude?: number | null;
  google_place_id?: string | null;
  region?: { code: string } | null;
}

export interface DirectoryVerifiedPrice {
  stationId: string;
  fuelCode: string;
  price: number;
  verifiedAt: string;
  reportId: string;
  googlePlaceId?: string | null;
  stationName?: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface DirectoryDoeEstimate {
  price: number;
  areaName: string;
  bulletinDate: string;
}

export interface DirectoryRegionalPrice extends DirectoryDoeEstimate { regionCode: string }
export interface DirectoryNationwidePrices { rows: DirectoryRegionalPrice[]; failedRegions: string[] }

/** Read each region's latest week independently. Area and regional prices are
 * fetched together, by brand/fuel, rather than issuing a request per station. */
export async function fetchDirectoryNationwidePrices(slug: string, fuelCode: string): Promise<DirectoryNationwidePrices> {
  const [company, fuel, regions] = await Promise.all([
    supabase.from('oil_companies').select('id').eq('slug', slug).single(),
    supabase.from('fuel_types').select('id').eq('code', fuelCode).single(),
    supabase.from('regions').select('id, code'),
  ]);
  if (company.error) throw company.error;
  if (fuel.error) throw fuel.error;
  if (regions.error) throw regions.error;
  const reads = await Promise.allSettled(DOE_REGIONS.map(async region => {
    const regionId = regions.data.find(item => item.code === region.code)?.id;
    if (!regionId) throw new Error('Region unavailable');
    const bulletin = await fetchLatestBulletinForRegion(region.code);
    if (!bulletin) return [];
    const rows: DirectoryRegionalPrice[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase.from('fuel_prices')
        .select('price_per_liter, area_name').eq('bulletin_id', bulletin.id)
        .eq('region_id', regionId).eq('oil_company_id', company.data.id).eq('fuel_type_id', fuel.data.id)
        .order('area_name').order('id').range(offset, offset + 499);
      if (error) throw error;
      for (const row of data ?? []) {
        if (Number.isFinite(row.price_per_liter) && row.price_per_liter > 0) rows.push({
          regionCode: region.code, price: row.price_per_liter, areaName: row.area_name ?? '', bulletinDate: bulletin.bulletin_date,
        });
      }
      if (!data || data.length < 500) return rows;
    }
  }));
  return { rows: reads.flatMap(result => result.status === 'fulfilled' ? result.value : []),
    failedRegions: reads.flatMap((result, index) => result.status === 'rejected' ? [DOE_REGIONS[index].code] : []) };
}

/** Use reviewed address aliases or the stored region, never the Prices filter
 * or a nearby region's centroid. Prefer a matching area, then region-wide DOE. */
export function directoryDoePriceForStation(station: Pick<OfficialStation, 'address' | 'region'>, rows: DirectoryRegionalPrice[]): DirectoryRegionalPrice | null {
  const identity = { ...station, id: '', name: '', operating_hours: null, fuel_types: [], source_url: null, last_synced_at: null };
  const matchedRegions = DOE_REGIONS.filter(region => matchesSelectedRegion(identity, region.code));
  const stored = station.region?.code;
  if (stored && matchedRegions.length && matchedRegions[0].code !== stored) return null;
  const region = stored || (matchedRegions.length === 1 ? matchedRegions[0].code : null);
  if (!region) return null;
  const regional = rows.filter(row => row.regionCode === region);
  const areaRows = regional.filter(row => row.areaName && matchesSelectedArea(identity, row.areaName));
  const specificity = (area: string) => QUALIFIED_AREAS[normalizeArea(area)] || normalizeArea(area).endsWith(' city') ? 2 : 1;
  // A qualified city beats its province, even when the province name is longer.
  return [...(areaRows.length ? areaRows : regional.filter(row => !row.areaName))]
    .sort((a, b) => specificity(b.areaName) - specificity(a.areaName) || b.areaName.length - a.areaName.length || a.price - b.price)[0] ?? null;
}

/** A missing area quote can use the same brand/fuel's regional DOE baseline.
 * Keep this fallback in the directory; official comparison rows retain their
 * exact-area contract. Never borrow another company's price. */
export async function fetchDirectoryDoeEstimate(slug: string, fuelCode: string, regionCode: string, areaName: string): Promise<DirectoryDoeEstimate | null> {
  if (!regionCode || !fuelCode) return null;
  const bulletin = await fetchLatestBulletinForRegion(regionCode);
  if (!bulletin) return null;
  for (const area of areaName ? [areaName, ''] : ['']) {
    const rows = await fetchFuelPricesForBulletin(bulletin.id, regionCode, fuelCode, area);
    const matching = rows.filter(row => row.oil_company.slug === slug && row.region.code === regionCode &&
      row.fuel_type.code === fuelCode && row.bulletin.id === bulletin.id && row.area_name === area &&
      Number.isFinite(row.price_per_liter) && row.price_per_liter > 0);
    if (matching.length) return { price: Math.min(...matching.map(row => row.price_per_liter)), areaName: area, bulletinDate: bulletin.bulletin_date };
  }
  return null;
}

/** One brand/fuel query, paginated independently of directory size. No region
 * filter: official stations can have a reviewed address but no stored region. */
export async function fetchDirectoryVerifiedPrices(slug: string, fuelCode: string): Promise<DirectoryVerifiedPrice[]> {
  const [company, fuel] = await Promise.all([
    supabase.from('oil_companies').select('id').eq('slug', slug).single(),
    supabase.from('fuel_types').select('id').eq('code', fuelCode).single(),
  ]);
  if (company.error) throw company.error;
  if (fuel.error) throw fuel.error;
  const result: DirectoryVerifiedPrice[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from('fresh_verified_community_prices')
      .select('station_id, fuel_type_id, reported_price, verified_at, report_id, station_name, address, latitude, longitude, google_place_id')
      .eq('oil_company_id', company.data.id).eq('fuel_type_id', fuel.data.id)
      .order('station_id').order('report_id').range(offset, offset + 499);
    if (error) throw error;
    for (const row of data ?? []) {
      if (row.station_id && row.fuel_type_id === fuel.data.id && row.verified_at && row.report_id &&
        typeof row.reported_price === 'number' && Number.isFinite(row.reported_price) && row.reported_price > 0) {
        result.push({ stationId: row.station_id, fuelCode, price: row.reported_price,
          verifiedAt: row.verified_at, reportId: row.report_id, googlePlaceId: row.google_place_id, stationName: row.station_name ?? undefined,
          address: row.address, latitude: row.latitude, longitude: row.longitude });
      }
    }
    if (!data || data.length < 500) return result;
  }
}

/** Match identity and fuel exactly, using the latest fresh observation, even
 * when it is higher than DOE. Pending/conflicting reports never enter this view. */
export function directoryVerifiedPriceIndex(rows: DirectoryVerifiedPrice[], fuelCode: string, now = Date.now()): Map<string, DirectoryVerifiedPrice> {
  const result = new Map<string, DirectoryVerifiedPrice>();
  for (const row of rows) {
    const verified = Date.parse(row.verifiedAt);
    if (row.fuelCode !== fuelCode || !Number.isFinite(row.price) || row.price <= 0 ||
      !Number.isFinite(verified) || verified > now || now - verified > REPORT_MAX_AGE_DAYS * 86_400_000) continue;
    const previous = result.get(row.stationId);
    if (!previous || verified > Date.parse(previous.verifiedAt)) result.set(row.stationId, row);
  }
  return result;
}

/** Directory metadata only. Cache each brand separately and expire successful reads. */
const directoryRequests = new Map<string, { promise: Promise<OfficialStation[]>; expires: number }>();
const DIRECTORY_CACHE_MS = 5 * 60 * 1000;

export function fetchOfficialStationDirectory(slug: string): Promise<OfficialStation[]> {
  const cached = directoryRequests.get(slug);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const promise = loadOfficialStationDirectory(slug).catch((error) => {
    if (directoryRequests.get(slug)?.promise === promise) directoryRequests.delete(slug);
    throw error;
  });
  directoryRequests.set(slug, { promise, expires: Date.now() + DIRECTORY_CACHE_MS });
  return promise;
}

/** Retain the existing helper for callers that explicitly need SEAOIL. */
export function fetchSeaoilDirectory(): Promise<OfficialStation[]> {
  return fetchOfficialStationDirectory('seaoil');
}

async function loadOfficialStationDirectory(slug: string): Promise<OfficialStation[]> {
  const { data: company, error: companyError } = await supabase
    .from('oil_companies').select('id').eq('slug', slug).single();
  if (companyError) throw companyError;

  const stations: OfficialStation[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('fuel_stations')
      .select('id, name, address, operating_hours, fuel_types, source_url, last_synced_at, latitude, longitude, google_place_id, region:regions(code)')
      .eq('oil_company_id', company.id).eq('source_type', 'official_directory')
      .order('name').order('id').range(offset, offset + pageSize - 1);
    if (error) throw error;
    stations.push(...(data ?? []).map((row) => ({
      ...row,
      fuel_types: Array.isArray(row.fuel_types)
        ? row.fuel_types.filter((fuel): fuel is string => typeof fuel === 'string' && !!fuel.trim())
        : [],
    })));
    if (!data || data.length < pageSize) return stations;
  }
}

export function stationSearchText(station: OfficialStation): string {
  return `${station.name} ${station.address ?? ''}`.toLowerCase();
}

// Deliberately limited to clear DOE labels and reviewed aliases. Unknown labels
// stay unsupported; do not decode malformed DOE labels or infer stored locality.
const AREA_ALIASES: Record<string, readonly string[]> = {
  rizal: ['rizal'], laguna: ['laguna'], cavite: ['cavite'], batangas: ['batangas'],
  calabarzon: ['cavite', 'laguna', 'batangas', 'rizal', 'quezon'],
  'region iv a': ['cavite', 'laguna', 'batangas', 'rizal', 'quezon'],
  'quezon city': ['quezon city'], 'manila city': ['manila', 'manila city', 'city of manila'],
  'caloocan city': ['caloocan', 'caloocan city'], 'makati city': ['makati', 'makati city'],
  'mandaluyong city': ['mandaluyong', 'mandaluyong city'],
  'marikina city': ['marikina', 'marikina city'], 'pasay city': ['pasay', 'pasay city'],
  'pasig city': ['pasig', 'pasig city'], 'taguig city': ['taguig', 'taguig city'],
  'paranaque city': ['paranaque', 'paranaque city'], 'navotas city': ['navotas', 'navotas city'],
  'valenzuela city': ['valenzuela', 'valenzuela city'],
};
const NCR_ALIASES = [
  'ncr', 'metro manila', 'national capital region',
  ...['quezon city', 'manila city', 'caloocan city', 'makati city', 'mandaluyong city',
    'marikina city', 'pasay city', 'pasig city', 'taguig city', 'paranaque city',
    'navotas city', 'valenzuela city'].flatMap((city) => AREA_ALIASES[city]),
  'las pinas', 'las pinas city', 'malabon', 'malabon city', 'muntinlupa',
  'muntinlupa city', 'san juan city', 'pateros',
];
AREA_ALIASES.ncr = NCR_ALIASES;
AREA_ALIASES['metro manila'] = NCR_ALIASES;
AREA_ALIASES['national capital region'] = NCR_ALIASES;

const QUALIFIED_AREAS: Record<string, { city: readonly string[]; province: string }> = {
  antipolo: { city: ['antipolo', 'antipolo city'], province: 'rizal' },
  'rizal antipolo': { city: ['antipolo', 'antipolo city'], province: 'rizal' },
  calamba: { city: ['calamba', 'calamba city'], province: 'laguna' },
  cabuyao: { city: ['cabuyao', 'cabuyao city'], province: 'laguna' },
  binan: { city: ['binan', 'binan city'], province: 'laguna' },
  'b i n a n': { city: ['binan', 'binan city'], province: 'laguna' },
  'sta rosa': { city: ['sta rosa', 'santa rosa', 'santa rosa city'], province: 'laguna' },
  'san pedro': { city: ['san pedro', 'san pedro city'], province: 'laguna' },
  'san pablo': { city: ['san pablo', 'san pablo city'], province: 'laguna' },
  bacoor: { city: ['bacoor', 'bacoor city'], province: 'cavite' },
  'cavite city': { city: ['cavite city'], province: 'cavite' },
  'general trias': { city: ['general trias', 'general trias city'], province: 'cavite' },
  'tagaytay city': { city: ['tagaytay', 'tagaytay city'], province: 'cavite' },
  'cavite tagaytay city': { city: ['tagaytay', 'tagaytay city'], province: 'cavite' },
  'batangas city': { city: ['batangas city'], province: 'batangas' },
  'lipa city': { city: ['lipa', 'lipa city'], province: 'batangas' },
};
// Macro-region membership follows DOE groups in etl/src/constants.py. Province
// geography: https://psa.gov.ph/classification/psgc/provinces
// Explicit aliases only, matched at the locality end of the official address.
const REGION_LOCALITIES: Record<DoeRegionCode, readonly string[]> = {
  NCR: NCR_ALIASES,
  NORTH_LUZON: [
    'ilocos norte', 'ilocos sur', 'la union', 'pangasinan', 'batanes', 'cagayan',
    'isabela', 'nueva vizcaya', 'quirino', 'aurora', 'bataan', 'bulacan',
    'nueva ecija', 'pampanga', 'tarlac', 'zambales', 'abra', 'apayao',
    'benguet', 'ifugao', 'kalinga', 'mountain province',
    'baguio city', 'angeles city', 'olongapo city',
  ],
  SOUTH_LUZON: [
    'cavite', 'laguna', 'batangas', 'rizal', 'quezon', 'marinduque',
    'occidental mindoro', 'oriental mindoro', 'palawan', 'romblon',
    'albay', 'camarines norte', 'camarines sur', 'catanduanes', 'masbate',
    'sorsogon', 'lucena city', 'puerto princesa city', 'naga city',
  ],
  VISAYAS: [
    'aklan', 'antique', 'capiz', 'guimaras', 'iloilo', 'negros occidental',
    'negros oriental', 'neg occ', 'neg or', 'bohol', 'cebu', 'siquijor',
    'biliran', 'eastern samar', 'northern samar', 'samar', 'western samar',
    'leyte', 'western leyte', 'southern leyte', 'bacolod city', 'iloilo city',
    'cebu city', 'lapu lapu city', 'mandaue city', 'tacloban city',
  ],
  MINDANAO: [
    'zamboanga del norte', 'zamboanga del sur', 'zamboanga sibugay',
    'bukidnon', 'camiguin', 'lanao del norte', 'lanao del sur',
    'misamis occidental', 'misamis oriental', 'davao de oro', 'compostela valley',
    'davao del norte', 'davao del sur', 'davao occidental', 'davao oriental',
    'cotabato', 'north cotabato', 'south cotabato', 'sarangani', 'sultan kudarat',
    'agusan del norte', 'agusan del sur', 'surigao del norte', 'surigao del sur',
    'dinagat islands', 'basilan', 'sulu', 'tawi tawi', 'maguindanao',
    'maguindanao del norte', 'maguindanao del sur', 'zamboanga city',
    'cagayan de oro city', 'iligan city', 'davao city', 'general santos city',
    'butuan city', 'cotabato city',
  ],
};
// Expose individual provinces only when explicit province aliases are known.
for (const tokens of Object.values(REGION_LOCALITIES)) {
  for (const token of tokens) {
    if (token !== 'quezon' && !AREA_ALIASES[token]) AREA_ALIASES[token] = [token];
  }
}
Object.assign(QUALIFIED_AREAS, {
  'laoag city': { city: ['laoag', 'laoag city'], province: 'ilocos norte' },
  'batac city': { city: ['batac', 'batac city'], province: 'ilocos norte' },
  'vigan city': { city: ['vigan', 'vigan city'], province: 'ilocos sur' },
});

export function isSupportedStationRegion(region: string): boolean {
  return !region || Object.prototype.hasOwnProperty.call(REGION_LOCALITIES, region);
}
export function matchesSelectedRegion(station: OfficialStation, region: string): boolean {
  if (!region) return true;
  if (!isSupportedStationRegion(region) || !station.address) return false;
  const matchingRegions = Object.entries(REGION_LOCALITIES).filter(([, aliases]) =>
    aliases.some((alias) => localityEndsWith(station.address!, alias)));
  // Conflicting identities must be reviewed, never assigned to two groups.
  return matchingRegions.length === 1 && matchingRegions[0][0] === region;
}
export function filterStationGeography<T extends OfficialStation>(
  stations: T[], region: string, area: string
): T[] {
  if (!isSupportedStationRegion(region) || !isSupportedStationArea(area)) return [];
  return stations.filter((station) => matchesSelectedRegion(station, region))
    .filter((station) => matchesSelectedArea(station, area));
}

function normalizeArea(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[.\-]/g, ' ').replace(/\s+/g, ' ').trim();
}
// Accept a terminal locality, optionally followed by postcode / Philippines /
// Metro Manila. This excludes street and barangay references earlier in addresses.
function localityEndsWith(address: string, alias: string): boolean {
  const text = normalizeArea(address).replace(/\s*\((?:first|second|third|fourth) district\)\s*$/, '').replace(/[,]+/g, ' ')
    .replace(/\s+(?:philippines|ph)\s*$/, '').replace(/\s+\d{4}\s*$/, '')
    .replace(alias === 'metro manila' ? /$^/ : /\s+metro manila\s*$/, '').replace(/\s+/g, ' ').trim();
  const lastSegment = normalizeArea(address.split(',').pop() ?? '');
  const excludedPrefixes = alias.endsWith(' city') ? ['brgy', 'barangay']
    : ['brgy', 'barangay', 'street', 'st', 'road', 'rd', 'avenue', 'ave'];
  if (excludedPrefixes.some((prefix) =>
    lastSegment.endsWith(`${prefix} ${alias}`))) return false;
  return text === alias || text.endsWith(` ${alias}`);
}
export function isSupportedStationArea(area: string): boolean {
  const key = normalizeArea(area);
  return !key || key === 'all' || !!AREA_ALIASES[key] || !!QUALIFIED_AREAS[key];
}
export function matchesSelectedArea(station: OfficialStation, area: string): boolean {
  const key = normalizeArea(area);
  if (!key || key === 'all') return true;
  if (!station.address) return false;
  const qualified = QUALIFIED_AREAS[key];
  if (qualified) {
    if (!localityEndsWith(station.address, qualified.province)) return false;
    return qualified.city.some((city) => localityEndsWith(station.address!, `${city} ${qualified.province}`));
  }
  return (AREA_ALIASES[key] ?? []).some((alias) => localityEndsWith(station.address!, alias));
}

export interface ReportStation extends OfficialStation {
  source_type: 'community' | 'official_directory';
  brand_label: string | null;
  company: { id: string; name: string; slug: string };
}

const REPORT_STATION_FIELDS = 'id, brand_label, name, address, operating_hours, fuel_types, source_url, last_synced_at, source_type, latitude, longitude, google_place_id, region:regions(code)';
function reportStation(row: {
  id: string; name: string; address: string | null; operating_hours: string | null;
  fuel_types: unknown; source_url: string | null; last_synced_at: string | null;
  source_type: 'community' | 'official_directory';
  brand_label: string | null;
}, company: ReportStation['company']): ReportStation {
  return { ...row, company, fuel_types: Array.isArray(row.fuel_types)
    ? row.fuel_types.filter((fuel): fuel is string => typeof fuel === 'string') : [] };
}

/** Read existing physical station records only; DOE rows are never stations. */
export async function fetchCompanyReportStations(slug: string): Promise<ReportStation[]> {
  const { data: company, error: companyError } = await supabase.from('oil_companies')
    .select('id, name, slug').eq('slug', slug).single();
  if (companyError) throw companyError;
  const result: ReportStation[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from('fuel_stations').select(REPORT_STATION_FIELDS)
      .eq('oil_company_id', company.id).order('name').order('id').range(offset, offset + 499);
    if (error) throw error;
    result.push(...(data ?? []).map((row) => reportStation(row, company)));
    if (!data || data.length < 500) return result;
  }
}

/** Re-read route-selected identity rather than trusting editable route metadata. */
export async function fetchReportStation(id: string): Promise<ReportStation> {
  const { data: station, error } = await supabase.from('fuel_stations')
    .select(`${REPORT_STATION_FIELDS}, oil_company_id`).eq('id', id).single();
  if (error) throw error;
  const { data: company, error: companyError } = await supabase.from('oil_companies')
    .select('id, name, slug').eq('id', station.oil_company_id).single();
  if (companyError) throw companyError;
  return reportStation(station, company);
}

/** Approved address aliases for geography selection; not inferred locality data. */
export function supportedStationAreas(region: string): string[] {
  if (!isSupportedStationRegion(region) || !region) return [];
  const provinces = REGION_LOCALITIES[region as DoeRegionCode];
  const qualified = Object.entries(QUALIFIED_AREAS).filter(([, location]) => provinces.includes(location.province)).map(([area]) => area);
  return [...new Set([...provinces, ...qualified])]
    .filter((area) => isSupportedStationArea(area))
    .map((area) => area.replace(/\b\w/g, (letter) => letter.toUpperCase()));
}
