/* Main map (Android/iOS): MapLibre + free OpenStreetMap vector tiles (OpenFreeMap). No API key needed.
   MapLibre is a native module: it is loaded lazily so Expo Go (which lacks it) shows a notice instead of crashing.
   Run the Raasta development build (npx expo run:android) to see the map. */
import { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, space, TWIN_CITIES } from '../../theme';
import type { LatLng } from '../../types';
import { OPENFREEMAP_STYLE, type MapCircle, type MapViewProps } from './types';

type MLModule = typeof import('@maplibre/maplibre-react-native');
let ML: MLModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ML = require('@maplibre/maplibre-react-native') as MLModule;
} catch {
  ML = null;
}

const fitKeyOf = (pts?: LatLng[]) => (pts ?? []).map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');

/** Circle of radiusM metres as a polygon ring ([lng, lat] pairs); MapLibre circle radii are in pixels. */
function circlePolygon(c: MapCircle): number[][] {
  const pts: number[][] = [];
  const dLat = c.radiusM / 111_320;
  const dLng = c.radiusM / (111_320 * Math.cos((c.center.lat * Math.PI) / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    pts.push([c.center.lng + dLng * Math.cos(a), c.center.lat + dLat * Math.sin(a)]);
  }
  return pts;
}

export default function MapView({
  lines = [],
  markers = [],
  circles = [],
  fitTo,
  padding,
  onMarkerPress,
  onLongPress,
  showsUserLocation,
  style,
}: MapViewProps) {
  const camera = useRef<import('@maplibre/maplibre-react-native').CameraRef>(null);
  const fitKey = fitKeyOf(fitTo);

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
            label: m.label ?? '',
          },
          geometry: { type: 'Point' as const, coordinates: [m.position.lng, m.position.lat] },
        })),
      },
    }),
    [lines, circles, markers],
  );

  useEffect(() => {
    if (!fitTo?.length) return;
    const lngs = fitTo.map((p) => p.lng);
    const lats = fitTo.map((p) => p.lat);
    const pad = fitTo.length === 1 ? 0.006 : 0; // a single point needs some area to fit
    camera.current?.fitBounds(
      [Math.min(...lngs) - pad, Math.min(...lats) - pad, Math.max(...lngs) + pad, Math.max(...lats) + pad],
      { padding: padding ?? { top: 80, right: 40, bottom: 80, left: 40 }, duration: 600 },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, padding?.bottom, padding?.top]);

  if (!ML) {
    return (
      <View style={[StyleSheet.absoluteFill, styles.notice, style]}>
        <Text style={{ color: colors.inkSoft, textAlign: 'center' }}>
          The map needs the Raasta development build (npx expo run:android). Expo Go can’t load MapLibre.
        </Text>
      </View>
    );
  }
  const { Map, Camera, GeoJSONSource, Layer, UserLocation } = ML;

  return (
    <Map
      style={[StyleSheet.absoluteFill, style]}
      mapStyle={OPENFREEMAP_STYLE}
      attribution
      compass={false}
      onLongPress={(e) => {
        const [lng, lat] = e.nativeEvent.lngLat;
        onLongPress?.({ lat, lng });
      }}
    >
      <Camera ref={camera} initialViewState={{ center: [TWIN_CITIES.center.lng, TWIN_CITIES.center.lat], zoom: 10.6 }} />

      <GeoJSONSource id="r-circles" data={data.circles as never}>
        <Layer id="r-circles-fill" type="fill" paint={{ 'fill-color': ['get', 'color'] as never, 'fill-opacity': 0.2 }} />
        <Layer id="r-circles-line" type="line" paint={{ 'line-color': ['get', 'color'] as never, 'line-width': 1.5 }} />
      </GeoJSONSource>

      <GeoJSONSource id="r-lines" data={data.lines as never}>
        <Layer
          id="r-lines-solid"
          type="line"
          filter={['!', ['get', 'dashed']] as never}
          layout={{ 'line-cap': 'round', 'line-join': 'round' }}
          paint={{ 'line-color': ['get', 'color'] as never, 'line-width': ['get', 'width'] as never }}
        />
        <Layer
          id="r-lines-dashed"
          type="line"
          filter={['get', 'dashed'] as never}
          paint={{
            'line-color': ['get', 'color'] as never,
            'line-width': ['get', 'width'] as never,
            'line-dasharray': [2, 1.5],
          }}
        />
      </GeoJSONSource>

      <GeoJSONSource
        id="r-markers"
        data={data.markers as never}
        onPress={(e) => {
          const id = e.nativeEvent.features?.[0]?.properties?.id;
          if (id != null) {
            e.stopPropagation();
            onMarkerPress?.(String(id));
          }
        }}
      >
        <Layer
          id="r-markers-dots"
          type="circle"
          paint={{
            'circle-color': ['get', 'color'] as never,
            'circle-radius': ['case', ['get', 'big'], 11, 5.5] as never,
            'circle-stroke-color': colors.surface,
            'circle-stroke-width': 2,
          }}
        />
        <Layer
          id="r-markers-labels"
          type="symbol"
          filter={['!=', ['get', 'label'], ''] as never}
          layout={{ 'text-field': ['get', 'label'] as never, 'text-font': ['Noto Sans Bold'] as never, 'text-size': 11, 'text-allow-overlap': true }}
          paint={{ 'text-color': colors.surface }}
        />
      </GeoJSONSource>

      {showsUserLocation ? <UserLocation /> : null}
    </Map>
  );
}

const styles = StyleSheet.create({
  notice: { alignItems: 'center', justifyContent: 'center', padding: space(6), backgroundColor: colors.surface },
});
