import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, TWIN_CITIES } from '../../theme';
import type { LatLng } from '../../types';
import { OPENFREEMAP_STYLE, type MapCircle, type MapViewProps } from './types';

type GeoJSONSource = maplibregl.GeoJSONSource;

// MapLibre loads its tile worker from next to its own module. In an exported web build everything is bundled
// into /_expo/static/js/web/, where no worker file exists, so the base map never draws. The build copies the
// worker to public/ (served at the site root, e.g. /Rasta/maplibre-gl-worker.mjs); point MapLibre at it.
// Metro in dev serves public/ at the origin too, and MapLibre's default path doesn't exist there either.
if (typeof document !== 'undefined') {
  const bundle = document.querySelector<HTMLScriptElement>('script[src*="/_expo/static/js/"]');
  const siteRoot = bundle ? bundle.src.slice(0, bundle.src.indexOf('/_expo/')) : window.location.origin;
  maplibregl.setWorkerUrl(`${siteRoot}/maplibre-gl-worker.mjs`);
}

/** Web map: free OpenStreetMap vector tiles (OpenFreeMap) via MapLibre GL. No API key needed. */
export default function MapView(props: MapViewProps) {
  return (
    <View style={[StyleSheet.absoluteFill, props.style]}>
      <LibreWebMap {...props} />
    </View>
  );
}

function hasWebGL2(): boolean {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
}

const fitKeyOf = (pts?: LatLng[]) => (pts ?? []).map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');

// -------------------------------------------------------------- MapLibre ----
function circlePolygon(c: MapCircle): number[][] {
  const pts: number[][] = [];
  const dLat = c.radiusM / 111_320;
  const dLng = c.radiusM / (111_320 * Math.cos((c.center.lat * Math.PI) / 180));
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * 2 * Math.PI;
    pts.push([c.center.lng + dLng * Math.cos(a), c.center.lat + dLat * Math.sin(a)]);
  }
  return pts;
}

function LibreWebMap({ lines = [], markers = [], circles = [], fitTo, padding, onMarkerPress, onLongPress }: MapViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const handlers = useRef({ onMarkerPress, onLongPress });
  useEffect(() => {
    handlers.current = { onMarkerPress, onLongPress };
  });
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(() => typeof document !== 'undefined' && !hasWebGL2());
  const fitKey = fitKeyOf(fitTo);

  useEffect(() => {
    if (!container.current || failed) return;
    // MapLibre needs WebGL2. Without it (graphics acceleration off, old phones, some remote desktops) the
    // constructor throws, and an uncaught throw here blanks the whole app, so show a notice in place of the map.
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: container.current,
        style: OPENFREEMAP_STYLE,
        center: [TWIN_CITIES.center.lng, TWIN_CITIES.center.lat],
        zoom: 10.6,
        attributionControl: { compact: true },
      });
    } catch (err) {
      console.warn('map.unavailable', err);
      // WebGL2 passed the check above but MapLibre still failed to start: a one-off switch to the notice.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
      return;
    }
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      const empty = { type: 'FeatureCollection' as const, features: [] };
      for (const id of ['r-lines', 'r-circles', 'r-markers']) map.addSource(id, { type: 'geojson', data: empty });
      map.addLayer({
        id: 'r-circles-fill',
        type: 'fill',
        source: 'r-circles',
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.2 },
      });
      map.addLayer({
        id: 'r-lines-solid',
        type: 'line',
        source: 'r-lines',
        filter: ['!', ['get', 'dashed']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] },
      });
      map.addLayer({
        id: 'r-lines-dashed',
        type: 'line',
        source: 'r-lines',
        filter: ['get', 'dashed'],
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-dasharray': [2, 1.5] },
      });
      map.addLayer({
        id: 'r-markers',
        type: 'circle',
        source: 'r-markers',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['case', ['get', 'big'], 11, 5.5],
          'circle-stroke-color': colors.surface,
          'circle-stroke-width': 2,
        },
      });
      map.addLayer({
        id: 'r-marker-labels',
        type: 'symbol',
        source: 'r-markers',
        filter: ['has', 'label'],
        layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-allow-overlap': true },
        paint: { 'text-color': colors.surface },
      });
      map.on('click', 'r-markers', (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (id) handlers.current.onMarkerPress?.(String(id));
        e.preventDefault();
      });
      map.on('click', (e) => {
        if ((e as unknown as { defaultPrevented?: boolean }).defaultPrevented) return;
        handlers.current.onLongPress?.({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      });
      map.on('mouseenter', 'r-markers', () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', 'r-markers', () => (map.getCanvas().style.cursor = ''));
      setReady(true);
    });
    mapRef.current = map;
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container.current);
    return () => {
      resize.disconnect();
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const data = useMemo(
    () => ({
      lines: {
        type: 'FeatureCollection' as const,
        features: lines.map((l) => ({
          type: 'Feature' as const,
          properties: { id: l.id, color: l.color, width: l.width ?? 4, dashed: !!l.dashed },
          geometry: { type: 'LineString' as const, coordinates: l.path.map((p) => [p.lng, p.lat]) },
        })),
      },
      circles: {
        type: 'FeatureCollection' as const,
        features: circles.map((c) => ({
          type: 'Feature' as const,
          properties: { id: c.id, color: c.color },
          geometry: { type: 'Polygon' as const, coordinates: [circlePolygon(c)] },
        })),
      },
      markers: {
        type: 'FeatureCollection' as const,
        features: markers.map((m) => ({
          type: 'Feature' as const,
          properties: {
            id: m.id,
            color: m.color,
            big: !!m.label || m.kind === 'incident',
            ...(m.label ? { label: m.label } : {}),
          },
          geometry: { type: 'Point' as const, coordinates: [m.position.lng, m.position.lat] },
        })),
      },
    }),
    [lines, circles, markers],
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource('r-lines') as GeoJSONSource).setData(data.lines);
    (map.getSource('r-circles') as GeoJSONSource).setData(data.circles);
    (map.getSource('r-markers') as GeoJSONSource).setData(data.markers);
  }, [data, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !fitTo?.length) return;
    const b = new maplibregl.LngLatBounds();
    fitTo.forEach((p) => b.extend([p.lng, p.lat]));
    // One point (a place, an alert) gets a little street context rather than a building-level zoom.
    map.fitBounds(b, { padding: padding ?? 60, maxZoom: fitTo.length === 1 ? 14.5 : 15, duration: 600 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, ready, padding?.bottom, padding?.top]);

  if (failed) {
    return (
      <View style={styles.fallback}>
        <Text style={styles.fallbackTitle}>The map can’t be shown in this browser</Text>
        <Text style={styles.fallbackBody}>
          It needs WebGL2. Turn on hardware acceleration in your browser settings, or try another browser. Search,
          directions, alerts and Ask still work.
        </Text>
      </View>
    );
  }
  return <div ref={container} style={{ width: '100%', height: '100%' }} />;
}

const styles = StyleSheet.create({
  fallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: colors.paperDeep },
  fallbackTitle: { color: colors.ink, fontSize: 16, fontWeight: '700', textAlign: 'center', marginBottom: 8 },
  fallbackBody: { color: colors.inkSoft, fontSize: 14, lineHeight: 20, textAlign: 'center', maxWidth: 360 },
});
