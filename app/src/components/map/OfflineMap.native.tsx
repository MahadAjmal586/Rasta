/* Offline map (Android/iOS): MapLibre + OpenStreetMap vector tiles (OpenFreeMap), downloaded as an offline pack.
   MapLibre is a native module: it is loaded lazily so Expo Go (which lacks it) shows a notice instead of crashing. */
import { Text, View } from 'react-native';

import { colors, space } from '../../theme';
import type { GeoJSON } from '../../types';
import { OPENFREEMAP_STYLE } from './types';

type MLModule = typeof import('@maplibre/maplibre-react-native');
let ML: MLModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ML = require('@maplibre/maplibre-react-native') as MLModule;
} catch {
  ML = null;
}

export const offlineSupported = ML !== null;
const PACK_NAME = 'twin-cities';
// [west, south, east, north]
const BOUNDS: [number, number, number, number] = [72.8, 33.45, 73.3, 33.8];

export type PackStatus = { downloaded: boolean; percentage: number; sizeMb: number };

async function findPack() {
  if (!ML) return null;
  const packs = await ML.OfflineManager.getPacks();
  return packs.find((p) => p.metadata?.name === PACK_NAME) ?? null;
}

export async function getPackStatus(): Promise<PackStatus> {
  const pack = await findPack();
  if (!pack) return { downloaded: false, percentage: 0, sizeMb: 0 };
  const s = await pack.status();
  return {
    downloaded: s.state === 'complete' || s.percentage >= 100,
    percentage: s.percentage,
    sizeMb: s.completedResourceSize / 1_000_000,
  };
}

export async function deletePack(): Promise<void> {
  const pack = await findPack();
  if (pack && ML) await ML.OfflineManager.deletePack(pack.id);
}

/** Download the twin-cities region. maxZoom 15 ≈ city-level detail at a moderate size. */
export function downloadPack(maxZoom: number, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!ML) return reject(new Error('Offline maps need the Raasta app build (not Expo Go).'));
    const mod = ML;
    (async () => {
      await deletePack();
      await mod.OfflineManager.createPack(
        { mapStyle: OPENFREEMAP_STYLE, bounds: BOUNDS, minZoom: 9, maxZoom, metadata: { name: PACK_NAME } },
        (_pack, status) => {
          onProgress(status.percentage);
          if (status.state === 'complete' || status.percentage >= 100) resolve();
        },
        (_pack, err) => reject(new Error(err.message ?? 'Download failed')),
      );
    })().catch(reject);
  });
}

// OpenMapTiles `poi` subclasses (raw OSM amenity values) for each user-selectable category.
export const POI_CATEGORIES: Record<string, { label: string; subclasses: string[]; color: string }> = {
  hospitals: { label: 'Hospitals & clinics', subclasses: ['hospital', 'clinic', 'doctors'], color: '#C8553D' },
  pharmacies: { label: 'Pharmacies', subclasses: ['pharmacy', 'chemist'], color: '#B5487A' },
  police: { label: 'Police stations', subclasses: ['police'], color: '#2E4A62' },
  fuel: { label: 'Petrol pumps', subclasses: ['fuel'], color: '#D9962B' },
  atms: { label: 'ATMs & banks', subclasses: ['atm', 'bank'], color: '#5B8DB8' },
  mosques: { label: 'Mosques', subclasses: ['place_of_worship', 'mosque'], color: '#2F6B47' },
};

export default function OfflineMap({
  layers,
  poiCategories,
}: {
  layers: Record<string, GeoJSON | undefined>;
  poiCategories: string[];
}) {
  if (!ML) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6) }}>
        <Text style={{ color: colors.inkSoft, textAlign: 'center' }}>
          Offline maps need the Raasta development build (npx expo run:android). Expo Go can’t load MapLibre.
        </Text>
      </View>
    );
  }
  const { Map, Camera, GeoJSONSource, Layer } = ML;
  const subclasses = poiCategories.flatMap((c) => POI_CATEGORIES[c]?.subclasses ?? []);
  const colorMatch: unknown[] = ['match', ['get', 'subclass']];
  for (const c of poiCategories) {
    const cat = POI_CATEGORIES[c];
    if (cat) colorMatch.push(cat.subclasses, cat.color);
  }
  colorMatch.push(colors.inkSoft);

  return (
    <Map style={{ flex: 1 }} mapStyle={OPENFREEMAP_STYLE} attribution compass={false}>
      <Camera initialViewState={{ center: [73.0551, 33.6525], zoom: 11 }} minZoom={9} maxBounds={BOUNDS} />

      {subclasses.length ? (
        <Layer
          id="raasta-poi"
          type="circle"
          source="openmaptiles"
          source-layer="poi"
          filter={['in', ['get', 'subclass'], ['literal', subclasses]] as never}
          paint={{
            'circle-radius': 5,
            'circle-color': colorMatch as never,
            'circle-stroke-color': colors.surface,
            'circle-stroke-width': 1.5,
          }}
        />
      ) : null}

      {layers.transit ? (
        <GeoJSONSource id="raasta-transit" data={layers.transit as never}>
          <Layer
            id="raasta-transit-lines"
            type="line"
            filter={['==', ['get', 'kind'], 'line'] as never}
            paint={{ 'line-color': ['get', 'color'] as never, 'line-width': 4 }}
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
          />
          <Layer
            id="raasta-transit-stations"
            type="circle"
            filter={['==', ['get', 'kind'], 'station'] as never}
            paint={{
              'circle-radius': 4.5,
              'circle-color': ['get', 'color'] as never,
              'circle-stroke-color': colors.surface,
              'circle-stroke-width': 1.5,
            }}
          />
        </GeoJSONSource>
      ) : null}

      {layers.attractions ? (
        <GeoJSONSource id="raasta-attractions" data={layers.attractions as never}>
          <Layer
            id="raasta-attractions-dots"
            type="circle"
            paint={{ 'circle-radius': 6, 'circle-color': colors.brandSoft, 'circle-stroke-color': colors.brand, 'circle-stroke-width': 1.5 }}
          />
        </GeoJSONSource>
      ) : null}

      {layers.incidents ? (
        <GeoJSONSource id="raasta-incidents" data={layers.incidents as never}>
          <Layer
            id="raasta-incident-dots"
            type="circle"
            paint={{
              'circle-radius': 9,
              'circle-color': [
                'match',
                ['get', 'severity'],
                'high',
                colors.danger,
                'medium',
                colors.warning,
                colors.info,
              ] as never,
              'circle-stroke-color': colors.surface,
              'circle-stroke-width': 2,
            }}
          />
          <Layer
            id="raasta-incident-mark"
            type="symbol"
            layout={{ 'text-field': '!', 'text-font': ['Noto Sans Bold'] as never, 'text-size': 12, 'text-allow-overlap': true }}
            paint={{ 'text-color': colors.surface }}
          />
        </GeoJSONSource>
      ) : null}

      {layers.attractions ? (
        <GeoJSONSource id="raasta-attraction-names" data={layers.attractions as never}>
          <Layer
            id="raasta-attraction-labels"
            type="symbol"
            minzoom={12}
            layout={{
              'text-field': ['get', 'name'] as never,
              'text-font': ['Noto Sans Bold'] as never,
              'text-size': 11,
              'text-offset': [0, 1.2] as never,
              'text-anchor': 'top',
            }}
            paint={{ 'text-color': colors.ink, 'text-halo-color': colors.surface, 'text-halo-width': 1.5 }}
          />
        </GeoJSONSource>
      ) : null}

      {layers.trip ? (
        <GeoJSONSource id="raasta-trip" data={layers.trip as never}>
          <Layer
            id="raasta-trip-dots"
            type="circle"
            paint={{ 'circle-radius': 9, 'circle-color': colors.danger, 'circle-stroke-color': colors.surface, 'circle-stroke-width': 2 }}
          />
          <Layer
            id="raasta-trip-labels"
            type="symbol"
            layout={{ 'text-field': ['get', 'label'] as never, 'text-font': ['Noto Sans Bold'] as never, 'text-size': 11, 'text-allow-overlap': true }}
            paint={{ 'text-color': colors.surface }}
          />
        </GeoJSONSource>
      ) : null}
    </Map>
  );
}
