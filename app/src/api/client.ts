import { Platform } from 'react-native';

import type {
  DrivePlan,
  GeoJSON,
  Incident,
  IncidentKind,
  Interest,
  Itinerary,
  Journey,
  LatLng,
  Station,
  TransitLine,
} from '../types';

const RAW_API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8000').replace(/\/$/, '');
// In the Android emulator, "localhost" is the emulator itself; 10.0.2.2 is the host computer.
// (A physical phone needs EXPO_PUBLIC_API_URL set to the computer's LAN IP instead.)
export const API_URL =
  Platform.OS === 'android' ? RAW_API_URL.replace(/\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/, '//10.0.2.2') : RAW_API_URL;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiError(0, 'network', "Can't reach the Raasta server. Check your connection.");
  }
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // An HTML error page from a proxy or host: report the status instead of a JSON parse error.
    if (!res.ok) throw new ApiError(res.status, 'error', `The server returned an error (${res.status}).`);
    throw new ApiError(res.status, 'bad_response', 'The server sent something unexpected.');
  }
  if (!res.ok) {
    const err = body?.error;
    const detail = Array.isArray(body?.detail) ? body.detail[0]?.msg : undefined;
    throw new ApiError(res.status, err?.code ?? 'error', friendly(err?.code, err?.message) ?? detail ?? `Request failed (${res.status})`);
  }
  return body as T;
}

/** Plain words for server errors that would otherwise show raw upstream text. */
function friendly(code?: string, message?: string): string | undefined {
  if (code !== 'upstream_error' || !message) return message;
  const service = message.split(':')[0];
  const what: Record<string, string> = {
    gemini: 'The assistant',
    osm_places: 'Place search',
    osm_routes: 'Car routing',
    osrm_routes: 'Car routing',
  };
  return `${what[service] ?? 'An online service'} isn’t reachable right now. Please try again in a minute.`;
}

const post = <T>(path: string, data: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(data) });

export const api = {
  health: () => request<{ status: string; maps_provider: string; gemini: boolean }>('/health'),
  lines: () => request<TransitLine[]>('/transit/lines'),
  stations: () => request<Station[]>('/transit/stations'),
  transitGeojson: () => request<GeoJSON>('/transit/geojson'),
  alerts: (includeUnconfirmed = false) =>
    request<Incident[]>(`/alerts?include_unconfirmed=${includeUnconfirmed}`),
  report: (r: { lat: number; lng: number; kind: IncidentKind; note: string; reporter?: string }) =>
    post<Incident>('/alerts/report', r),
  vote: (id: number, up: boolean, voter?: string) => post<Incident>(`/alerts/${id}/vote`, { up, voter }),
  drive: (origin: LatLng, destination: LatLng) => post<DrivePlan>('/routes/drive', { origin, destination }),
  transit: (origin: LatLng, destination: LatLng) => post<Journey>('/routes/transit', { origin, destination }),
  autocomplete: (q: string) =>
    request<{ place_id: string; text: string }[]>(`/places/autocomplete?q=${encodeURIComponent(q)}`),
  place: (id: string) => request<{ name: string; lat: number; lng: number }>(`/places/${encodeURIComponent(id)}`),
  planTrip: (body: {
    start_date: string;
    end_date: string;
    interests: Interest[];
    budget: 'low' | 'mid' | 'high';
    pace: 'relaxed' | 'normal' | 'packed';
    start_location?: LatLng;
  }) => post<Itinerary>('/trips/plan', body),
  chat: (messages: { role: 'user' | 'assistant'; text: string }[], location?: LatLng) =>
    post<{ answer: string; tools: string[] }>('/agent/chat?stream=false', { messages, location }),
  offlineLayers: (types: string[]) =>
    request<{ generated_at: string; transit?: GeoJSON; incidents?: GeoJSON; attractions?: GeoJSON }>(
      `/offline/layers?types=${types.join(',')}`,
    ),
  registerDevice: (token: string) => post<{ registered: boolean }>('/devices', { token }),
};
