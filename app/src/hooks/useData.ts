import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { API_URL, api } from '../api/client';
import type { LatLng, MapLine, MapMarker, Station, TransitLine } from '../types';

const HOUR = 60 * 60 * 1000;

export function useLines() {
  return useQuery({ queryKey: ['lines'], queryFn: api.lines, staleTime: HOUR });
}

export function useStations() {
  return useQuery({ queryKey: ['stations'], queryFn: api.stations, staleTime: HOUR });
}

/** Polylines + station dots for the transit map, filtered by the selected line ids. Dots sit on their line. */
export function useTransitLayers(selected: Set<string> | null) {
  const lines = useLines();
  const stations = useStations();
  return useMemo(() => {
    const byId = new Map<string, Station>((stations.data ?? []).map((s) => [s.id, s]));
    const visible = (lines.data ?? []).filter((l) => !selected || selected.has(l.id));
    const mapLines: MapLine[] = visible
      .map((l) => ({
        id: l.id,
        color: l.color,
        width: l.mode === 'metro' ? 5 : 3,
        dashed: !l.verified,
        path:
          l.path?.length >= 2
            ? l.path.map(([lat, lng]) => ({ lat, lng }))
            : l.station_ids
                .map((id) => byId.get(id))
                .filter((s): s is Station => !!s)
                .map((s) => ({ lat: s.lat, lng: s.lng })),
      }))
      .filter((l) => l.path.length >= 2);
    // One dot per stop per line, on that line's shape; a shared stop where lines meet shows once.
    const markers: MapMarker[] = [];
    const placed = new Map<string, LatLng[]>();
    for (const l of [...visible].sort((a, b) => Number(b.mode === 'metro') - Number(a.mode === 'metro'))) {
      l.station_ids.forEach((sid, i) => {
        const s = byId.get(sid);
        if (!s) return;
        const [lat, lng] = l.stop_points?.[i] ?? [s.lat, s.lng];
        const seen = placed.get(sid) ?? [];
        if (seen.some((p) => Math.abs(p.lat - lat) < 0.0004 && Math.abs(p.lng - lng) < 0.0004)) return;
        seen.push({ lat, lng });
        placed.set(sid, seen);
        markers.push({
          id: `station:${sid}:${l.id}`,
          position: { lat, lng },
          color: l.color,
          title: s.name,
          kind: 'station' as const,
        });
      });
    }
    return {
      lines: lines.data ?? ([] as TransitLine[]),
      stations: stations.data ?? ([] as Station[]),
      mapLines,
      markers,
      isLoading: lines.isLoading || stations.isLoading,
      error: lines.error ?? stations.error,
      refetch: () => Promise.all([lines.refetch(), stations.refetch()]),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the query objects change every render; their fields are listed
  }, [lines.data, stations.data, lines.isLoading, stations.isLoading, lines.error, stations.error, selected]);
}

// One live connection for the whole app, however many components read alerts (web only).
let alertStream: { es: EventSource; users: number } | null = null;

export function useAlerts(includeUnconfirmed = false) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['alerts', includeUnconfirmed],
    queryFn: () => api.alerts(includeUnconfirmed),
    refetchInterval: 60_000,
  });
  // Web: live updates over Server-Sent Events. Native relies on polling + push notifications.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof EventSource === 'undefined') return;
    if (!alertStream) {
      const es = new EventSource(`${API_URL}/alerts/stream`);
      es.addEventListener('incident', () => qc.invalidateQueries({ queryKey: ['alerts'] }));
      alertStream = { es, users: 0 };
    }
    alertStream.users += 1;
    return () => {
      if (!alertStream) return;
      alertStream.users -= 1;
      if (alertStream.users <= 0) {
        alertStream.es.close();
        alertStream = null;
      }
    };
  }, [qc]);
  return query;
}

// ---- Location ---------------------------------------------------------------
// One shared, live position for the whole app: every screen sees the same fix, and it keeps updating while
// someone is looking at it (the blue dot follows you), instead of each screen taking a single stale reading.
type LocState = { location: LatLng | null; accuracy: number | null; denied: boolean };
let loc: LocState = { location: null, accuracy: null, denied: false };
const locListeners = new Set<() => void>();
let watcher: Location.LocationSubscription | null = null;
let watchStarting = false;

function setLoc(next: Partial<LocState>) {
  loc = { ...loc, ...next };
  locListeners.forEach((l) => l());
}

function fromPos(pos: Location.LocationObject) {
  setLoc({
    location: { lat: pos.coords.latitude, lng: pos.coords.longitude },
    accuracy: pos.coords.accuracy ?? null,
    denied: false,
  });
}

async function startWatch() {
  if (watcher || watchStarting || !locListeners.size) return;
  watchStarting = true;
  try {
    watcher = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, distanceInterval: 10, timeInterval: 5000 },
      fromPos,
    );
    if (!locListeners.size) stopWatch(); // everyone left while it was starting
  } catch {
    // GPS unavailable: the one-off fix in requestLocation still works
  } finally {
    watchStarting = false;
  }
}

function stopWatch() {
  watcher?.remove();
  watcher = null;
}

/** Ask for permission (once), make sure location is on, and get an accurate fix. */
async function requestLocation(): Promise<LatLng | null> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      setLoc({ denied: true });
      return null;
    }
    if (Platform.OS === 'android' && !(await Location.hasServicesEnabledAsync().catch(() => true))) {
      // Shows Android's "turn on location" dialog; ignore a refusal and use whatever we can get.
      await Location.enableNetworkProviderAsync().catch(() => undefined);
    }
    // GPS-level accuracy (Balanced uses Wi-Fi/cell towers and can be 100 m+ off). A recent last-known
    // fix shows something at once; a fresh GPS fix replaces it, with a timeout so we never hang.
    const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000, requiredAccuracy: 100 }).catch(
      () => null,
    );
    if (last) fromPos(last);
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
    ]).catch(() => null);
    if (fresh) fromPos(fresh);
    void startWatch();
    return loc.location; // null: GPS off or no fix yet, which is not the same as permission denied
  } catch {
    return loc.location;
  }
}

function subscribeLoc(listener: () => void) {
  locListeners.add(listener);
  // Already allowed? Follow the user without asking again.
  Location.getForegroundPermissionsAsync()
    .then((p) => {
      if (p.status === 'granted') void startWatch();
    })
    .catch(() => undefined);
  return () => {
    locListeners.delete(listener);
    if (!locListeners.size) stopWatch();
  };
}

export function useMyLocation() {
  const state = useSyncExternalStore(subscribeLoc, () => loc, () => loc);
  return { location: state.location, accuracy: state.accuracy, denied: state.denied, request: requestLocation };
}

export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: api.health, staleTime: 5 * 60_000, retry: 1 });
}
