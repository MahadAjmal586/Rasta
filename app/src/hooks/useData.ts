import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import { API_URL, api } from '../api/client';
import { colors } from '../theme';
import type { LatLng, MapLine, MapMarker, Station, TransitLine } from '../types';

const HOUR = 60 * 60 * 1000;

export function useLines() {
  return useQuery({ queryKey: ['lines'], queryFn: api.lines, staleTime: HOUR });
}

export function useStations() {
  return useQuery({ queryKey: ['stations'], queryFn: api.stations, staleTime: HOUR });
}

/** Polylines + station dots for the transit map, filtered by the selected line ids. */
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
    const visibleIds = new Set(visible.flatMap((l) => l.station_ids));
    const lineColor = new Map(visible.map((l) => [l.id, l.color]));
    const markers: MapMarker[] = (stations.data ?? [])
      .filter((s) => visibleIds.has(s.id))
      .map((s) => ({
        id: `station:${s.id}`,
        position: { lat: s.lat, lng: s.lng },
        color: s.line_ids.map((id) => lineColor.get(id)).find(Boolean) ?? colors.brand,
        title: s.name,
        kind: 'station' as const,
      }));
    return {
      lines: lines.data ?? ([] as TransitLine[]),
      stations: stations.data ?? ([] as Station[]),
      mapLines,
      markers,
      isLoading: lines.isLoading || stations.isLoading,
      error: lines.error ?? stations.error,
      refetch: () => Promise.all([lines.refetch(), stations.refetch()]),
    };
  }, [lines.data, stations.data, lines.isLoading, stations.isLoading, lines.error, stations.error, selected]);
}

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
    const es = new EventSource(`${API_URL}/alerts/stream`);
    es.addEventListener('incident', () => qc.invalidateQueries({ queryKey: ['alerts'] }));
    return () => es.close();
  }, [qc]);
  return query;
}

export function useMyLocation() {
  const [location, setLocation] = useState<LatLng | null>(null);
  const [denied, setDenied] = useState(false);
  const request = useCallback(async (): Promise<LatLng | null> => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setDenied(true);
        return null;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      setLocation(here);
      return here;
    } catch {
      setDenied(true);
      return null;
    }
  }, []);
  return { location, denied, request };
}

export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: api.health, staleTime: 5 * 60_000, retry: 1 });
}
