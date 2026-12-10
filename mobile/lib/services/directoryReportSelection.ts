/** In-memory handoff of the server-returned map branch, never editable URL metadata. */
export interface DirectoryReportSelection {
  placeId: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  companySlug: string;
}

let pending: { token: string; station: DirectoryReportSelection } | null = null;

export function stageDirectoryReport(station: DirectoryReportSelection): string {
  const token = `station-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  pending = { token, station: { ...station } };
  return token;
}

export function readDirectoryReport(token: string): DirectoryReportSelection | null {
  return pending?.token === token ? { ...pending.station } : null;
}
