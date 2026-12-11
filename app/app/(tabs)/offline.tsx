import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../../src/api/client';
import OfflineMap, {
  deletePack,
  downloadPack,
  getPackStatus,
  offlineSupported,
  POI_CATEGORIES,
} from '../../src/components/map/OfflineMap';
import { Banner, Block, Button, CheckBox, Label, Muted, ScreenHead, Segmented } from '../../src/components/ui';
import { storage, type OfflineData } from '../../src/lib/storage';
import { colors, num, space } from '../../src/theme';
import type { GeoJSON, Itinerary } from '../../src/types';

/** Server layers come from /offline/layers; POI categories come from the downloaded OSM tiles; "trip" is the last saved itinerary. */
const DATA_LAYERS = [
  { id: 'transit', label: 'Metro and bus lines', hint: 'Routes, stations, fares, hours' },
  { id: 'incidents', label: 'Current road alerts', hint: 'Snapshot at download time' },
  { id: 'attractions', label: 'Famous places and restaurants', hint: 'Curated landmarks and food spots' },
  { id: 'trip', label: 'My saved trip plan', hint: 'Save one from the Trip tab first' },
];
const DETAIL = [
  { value: '13', label: 'Light', hint: 'Main roads · about 15 MB' },
  { value: '15', label: 'Standard', hint: 'All streets · about 60 MB' },
  { value: '16', label: 'Detailed', hint: 'Buildings · about 150 MB' },
] as const;
type Zoom = (typeof DETAIL)[number]['value'];

type Step = 'ask' | 'choose' | 'ready';

export default function OfflineScreen() {
  const [step, setStep] = useState<Step | null>(null);
  const [chosen, setChosen] = useState<string[]>(['transit', 'attractions', 'hospitals']);
  const [zoom, setZoom] = useState<Zoom>('15');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<OfflineData | null>(null);

  const pack = useQuery({ queryKey: ['offline-pack'], queryFn: getPackStatus, enabled: offlineSupported });

  useEffect(() => {
    (async () => {
      const [pref, layers, saved] = await Promise.all([
        storage.getOfflinePref(),
        storage.getOfflineLayers(),
        storage.getOfflineData(),
      ]);
      if (layers.length) setChosen(layers);
      setData(saved);
      setStep(saved ? 'ready' : pref === 'yes' ? 'choose' : 'ask');
    })();
  }, []);

  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const download = async () => {
    setError(null);
    setProgress(0);
    try {
      await storage.setOfflineLayers(chosen);
      const serverTypes = chosen.filter((c) => ['transit', 'incidents', 'attractions'].includes(c));
      const layers: Record<string, GeoJSON> = {};
      if (serverTypes.length) {
        const res = await api.offlineLayers(serverTypes);
        for (const t of serverTypes) {
          const g = res[t as 'transit' | 'incidents' | 'attractions'];
          if (g) layers[t] = g;
        }
      }
      if (chosen.includes('trip')) {
        const trip = await storage.getLastTrip<Itinerary>();
        if (trip) layers.trip = tripToGeoJSON(trip);
      }
      const saved = { savedAt: new Date().toISOString(), layers };
      await storage.setOfflineData(saved);
      setData(saved);
      if (offlineSupported) await downloadPack(Number(zoom), (p) => setProgress(p));
      await pack.refetch();
      setStep('ready');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setProgress(null);
    }
  };

  const remove = async () => {
    await deletePack();
    await storage.setOfflineData({ savedAt: '', layers: {} });
    setData(null);
    await pack.refetch();
    setStep('choose');
  };

  const poiCats = useMemo(() => chosen.filter((c) => c in POI_CATEGORIES), [chosen]);

  if (step === null) return <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }} />;

  if (step === 'ready' && data) {
    return (
      <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
        <ScreenHead
          title="Offline map"
          aside={
            <Pressable onPress={() => setStep('choose')} hitSlop={8} accessibilityRole="button">
              <Text style={styles.link}>Edit</Text>
            </Pressable>
          }
        />
        <Muted style={[styles.lede, num]}>
          Saved {new Date(data.savedAt).toLocaleString()}
          {pack.data?.downloaded ? ` · ${pack.data.sizeMb.toFixed(0)} MB of map tiles` : ''}
        </Muted>
        <View style={styles.mapBox}>
          <OfflineMap layers={data.layers} poiCategories={poiCats} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <ScrollView contentContainerStyle={{ paddingBottom: space(8) }}>
        <ScreenHead title="Offline map" aside={data || pack.data?.downloaded ? 'Saved' : 'Not downloaded'} />

        {step === 'ask' ? (
          <View style={{ paddingHorizontal: space(4), gap: space(3) }}>
            <Text style={styles.question}>Use the map without internet?</Text>
            <Muted style={{ lineHeight: 19 }}>
              Save a free OpenStreetMap map of Islamabad and Rawalpindi on your phone, plus the information you choose:
              metro lines, hospitals, petrol pumps and more.
            </Muted>
            <Button
              label="Yes, set up offline map"
              onPress={async () => {
                await storage.setOfflinePref('yes');
                setStep('choose');
              }}
            />
            <Button
              label="Not now"
              variant="ghost"
              onPress={async () => {
                await storage.setOfflinePref('no');
              }}
            />
          </View>
        ) : (
          <>
            <Muted style={styles.lede}>
              Keep the map, metro lines and your saved places on the phone, so they work with no signal.
            </Muted>

            <Label>Information</Label>
            <Block>
              {DATA_LAYERS.map((l, i) => (
                <CheckRow
                  key={l.id}
                  first={i === 0}
                  label={l.label}
                  hint={l.hint}
                  checked={chosen.includes(l.id)}
                  onPress={() => toggle(l.id)}
                />
              ))}
            </Block>

            <Label>Places on the map</Label>
            <Block>
              {Object.entries(POI_CATEGORIES).map(([id, c], i) => (
                <CheckRow
                  key={id}
                  first={i === 0}
                  label={c.label}
                  color={c.color}
                  checked={chosen.includes(id)}
                  onPress={() => toggle(id)}
                />
              ))}
            </Block>

            <Label>Map detail</Label>
            <Segmented
              style={{ marginHorizontal: space(4) }}
              value={zoom}
              onChange={setZoom}
              options={DETAIL.map((d) => ({ value: d.value, label: d.label }))}
            />
            <Muted style={[styles.lede, { paddingTop: space(1.5) }]}>{DETAIL.find((d) => d.value === zoom)?.hint}</Muted>

            <View style={{ paddingHorizontal: space(4), gap: space(3) }}>
              {!offlineSupported ? (
                <Banner tone="warning">
                  Map tiles download in the mobile app. Here, only the information you picked is saved.
                </Banner>
              ) : (
                <Banner tone="warning">Use Wi-Fi if you can. The download can take a few minutes.</Banner>
              )}
              {error ? <Banner tone="danger">{error}</Banner> : null}
              {progress !== null ? (
                <View style={{ gap: space(1) }}>
                  <View style={styles.barBg}>
                    <View style={[styles.bar, { width: `${Math.min(100, progress)}%` }]} />
                  </View>
                  <Muted style={num}>Downloading… {progress.toFixed(0)}%</Muted>
                </View>
              ) : null}
              <Button label="Download for offline" onPress={download} loading={progress !== null} disabled={!chosen.length} />
              {data || pack.data?.downloaded ? (
                <Pressable onPress={remove} style={{ alignSelf: 'center', padding: space(2) }} accessibilityRole="button">
                  <Text style={{ color: colors.danger, fontWeight: '700' }}>Delete offline data</Text>
                </Pressable>
              ) : null}
              <Muted style={{ fontSize: 11, textAlign: 'center' }}>
                Map data © OpenStreetMap contributors · tiles by OpenFreeMap
              </Muted>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function CheckRow({
  label,
  hint,
  color,
  checked,
  first,
  onPress,
}: {
  label: string;
  hint?: string;
  color?: string;
  checked: boolean;
  first?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.check, !first && styles.checkDivider]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <CheckBox checked={checked} />
      {color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.ink, fontSize: 15, fontWeight: '600' }}>{label}</Text>
        {hint ? <Muted style={{ fontSize: 12, marginTop: 1 }}>{hint}</Muted> : null}
      </View>
    </Pressable>
  );
}

function tripToGeoJSON(trip: Itinerary): GeoJSON {
  return {
    type: 'FeatureCollection',
    features: trip.days.flatMap((d) =>
      d.stops.map((s, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [s.place.lng, s.place.lat] },
        properties: { label: `${d.day}.${i + 1}`, name: s.place.name, day: d.day },
      })),
    ),
  };
}

const styles = StyleSheet.create({
  lede: { paddingHorizontal: space(4), paddingBottom: space(2), lineHeight: 19 },
  question: { fontSize: 18, fontWeight: '800', color: colors.ink },
  link: { color: colors.brand, fontWeight: '700', fontSize: 15 },
  check: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingHorizontal: space(4), paddingVertical: space(3) },
  checkDivider: { borderTopWidth: 1, borderTopColor: colors.rule },
  dot: { width: 10, height: 10, borderRadius: 2 },
  barBg: { height: 6, backgroundColor: colors.paperDeep, overflow: 'hidden' },
  bar: { height: 6, backgroundColor: colors.brand },
  mapBox: { flex: 1, borderTopWidth: 1, borderTopColor: colors.rule },
});
