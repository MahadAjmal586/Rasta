import { useNetInfo } from '@react-native-community/netinfo';
import { useQuery } from '@tanstack/react-query';
import {
  Banknote,
  Check,
  Compass,
  Fuel,
  HardDrive,
  Hospital,
  Landmark,
  Moon,
  Pill,
  RefreshCw,
  Shield,
  TrainFront,
  TriangleAlert,
  WifiOff,
} from 'lucide-react-native';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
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
import { Banner, Button, Label, Muted } from '../../src/components/ui';
import { storage, type OfflineData } from '../../src/lib/storage';
import { colors, num, radius, space } from '../../src/theme';
import type { GeoJSON, Itinerary } from '../../src/types';

type Icon = ComponentType<{ color?: string; size?: number }>;

/** Server layers come from /offline/layers; POI categories come from the downloaded OSM tiles; "trip" is the saved plan. */
const DATA_LAYERS: { id: string; label: string; hint: string; icon: Icon; color: string }[] = [
  { id: 'transit', label: 'Metro & bus', hint: 'Lines, stations, fares', icon: TrainFront, color: colors.brand },
  { id: 'incidents', label: 'Road alerts', hint: 'Snapshot when saved', icon: TriangleAlert, color: colors.danger },
  { id: 'attractions', label: 'Famous places', hint: 'Landmarks, food spots', icon: Landmark, color: '#6A4C93' },
  { id: 'trip', label: 'My trip plan', hint: 'From the Trip tab', icon: Compass, color: colors.info },
];
const POI_ICONS: Record<string, Icon> = {
  hospitals: Hospital,
  pharmacies: Pill,
  police: Shield,
  fuel: Fuel,
  atms: Banknote,
  mosques: Moon,
};
const DETAIL = [
  { value: '13', label: 'Light', hint: 'Main roads', mb: 15 },
  { value: '15', label: 'Standard', hint: 'Every street, recommended', mb: 60 },
  { value: '16', label: 'Detailed', hint: 'Streets and buildings', mb: 150 },
] as const;
type Zoom = (typeof DETAIL)[number]['value'];
type Step = 'ask' | 'off' | 'choose' | 'ready';

export default function OfflineScreen() {
  const [step, setStep] = useState<Step | null>(null);
  const [chosen, setChosen] = useState<string[]>(['transit', 'attractions', 'hospitals', 'pharmacies']);
  const [zoom, setZoom] = useState<Zoom>('15');
  const [progress, setProgress] = useState<{ stage: string; pct: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<OfflineData | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const net = useNetInfo();
  const offline = net.isConnected === false || net.isInternetReachable === false;

  const pack = useQuery({ queryKey: ['offline-pack'], queryFn: getPackStatus, enabled: offlineSupported });

  useEffect(() => {
    (async () => {
      const [pref, layers, saved, z] = await Promise.all([
        storage.getOfflinePref(),
        storage.getOfflineLayers(),
        storage.getOfflineData(),
        storage.getOfflineZoom(),
      ]);
      if (layers.length) setChosen(layers);
      if (z && DETAIL.some((d) => d.value === z)) setZoom(z as Zoom);
      setData(saved);
      setStep(saved ? 'ready' : pref === 'yes' ? 'choose' : pref === 'no' ? 'off' : 'ask');
    })();
  }, []);

  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const detail = DETAIL.find((d) => d.value === zoom)!;

  const download = async () => {
    setError(null);
    setProgress({ stage: 'Saving metro lines and places…', pct: 0 });
    try {
      await Promise.all([storage.setOfflineLayers(chosen), storage.setOfflineZoom(zoom)]);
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
        const trip = await storage.getLastTrip<{ plan: Itinerary } | Itinerary>();
        const plan = trip && 'plan' in trip ? trip.plan : trip;
        if (plan?.days?.length) layers.trip = tripToGeoJSON(plan);
      }
      const saved = { savedAt: new Date().toISOString(), layers };
      await storage.setOfflineData(saved);
      setData(saved);
      if (offlineSupported) {
        setProgress({ stage: 'Downloading the map', pct: 0 });
        await downloadPack(Number(zoom), (p) => setProgress({ stage: 'Downloading the map', pct: p }));
      }
      await pack.refetch();
      setHidden([]);
      setStep('ready');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setProgress(null);
    }
  };

  const remove = async () => {
    await deletePack();
    await storage.clearOfflineData();
    setData(null);
    await pack.refetch();
    setStep('choose');
  };

  const poiCats = useMemo(() => chosen.filter((c) => c in POI_CATEGORIES && !hidden.includes(c)), [chosen, hidden]);
  const shownLayers = useMemo(
    () => Object.fromEntries(Object.entries(data?.layers ?? {}).filter(([k]) => !hidden.includes(k))),
    [data, hidden],
  );

  if (step === null) return <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }} />;

  // ---- Saved: the map, with each saved layer as a toggle -------------------
  if (step === 'ready' && data) {
    const savedIds = [
      ...DATA_LAYERS.filter((l) => data.layers[l.id]).map((l) => l.id),
      ...chosen.filter((c) => c in POI_CATEGORIES),
    ];
    return (
      <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.ink }}>
        <StatusPanel
          state={offline ? 'using' : 'ready'}
          savedAt={data.savedAt}
          sizeMb={pack.data?.downloaded ? pack.data.sizeMb : null}
          layers={savedIds.length}
          onEdit={() => setStep('choose')}
        />
        <View style={{ flex: 1, backgroundColor: colors.paper }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.toggleBar}
            contentContainerStyle={styles.toggleRow}
          >
            {savedIds.map((id) => {
              const meta = DATA_LAYERS.find((l) => l.id === id);
              const poi = POI_CATEGORIES[id];
              const IconC = meta?.icon ?? POI_ICONS[id] ?? Landmark;
              const color = meta?.color ?? poi?.color ?? colors.inkSoft;
              const on = !hidden.includes(id);
              return (
                <Pressable
                  key={id}
                  onPress={() => setHidden((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]))}
                  style={[styles.toggle, on && { borderColor: color, backgroundColor: colors.surface }]}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: on }}
                >
                  <IconC color={on ? color : colors.inkSoft} size={14} />
                  <Text style={[styles.toggleText, !on && styles.toggleOff]}>
                    {meta?.label ?? poi?.label.split(' ')[0] ?? id}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.mapBox}>
            <OfflineMap layers={shownLayers} poiCategories={poiCats} />
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.ink }}>
      <ScrollView style={{ backgroundColor: colors.paper }} contentContainerStyle={{ paddingBottom: space(8) }}>
        <StatusPanel
          state={progress ? 'downloading' : data || pack.data?.downloaded ? 'ready' : 'none'}
          savedAt={data?.savedAt ?? null}
          sizeMb={pack.data?.downloaded ? pack.data.sizeMb : null}
          layers={chosen.length}
          progress={progress}
          onView={data ? () => setStep('ready') : undefined}
        />
        {offline ? (
          <Banner tone="warning" style={styles.inset}>
            You’re offline. Connect to the internet to download.
          </Banner>
        ) : null}

        {step === 'ask' || step === 'off' ? (
          <View style={{ paddingTop: space(2) }}>
            <Label>Why save it</Label>
            <View style={styles.why}>
              <Why icon={WifiOff} title="Works with no signal" body="Map, metro lines and stations stay on your phone." />
              <Why icon={Hospital} title="Help nearby" body="Hospitals, pharmacies, police and petrol pumps." />
              <Why icon={Compass} title="Your trip, in your pocket" body="Your saved plan shows on the offline map." />
              <Why icon={HardDrive} title="About 60 MB" body="Free OpenStreetMap data. Use Wi-Fi if you can." />
            </View>
            <View style={{ paddingHorizontal: space(4), gap: space(2.5), marginTop: space(4) }}>
              <Button
                label="Set up offline map"
                onPress={async () => {
                  await storage.setOfflinePref('yes');
                  setStep('choose');
                }}
              />
              {step === 'ask' ? (
                <Button
                  label="Not now"
                  variant="ghost"
                  onPress={async () => {
                    await storage.setOfflinePref('no');
                    setStep('off');
                  }}
                />
              ) : (
                <Muted style={{ textAlign: 'center' }}>You can set it up any time.</Muted>
              )}
            </View>
          </View>
        ) : (
          <>
            <Label>What to keep</Label>
            <View style={styles.grid}>
              {DATA_LAYERS.map((l) => (
                <Tile
                  key={l.id}
                  icon={l.icon}
                  color={l.color}
                  label={l.label}
                  hint={l.hint}
                  on={chosen.includes(l.id)}
                  onPress={() => toggle(l.id)}
                />
              ))}
            </View>

            <Label>Places on the map</Label>
            <View style={styles.grid}>
              {Object.entries(POI_CATEGORIES).map(([id, c]) => (
                <Tile
                  key={id}
                  icon={POI_ICONS[id] ?? Landmark}
                  color={c.color}
                  label={c.label}
                  on={chosen.includes(id)}
                  onPress={() => toggle(id)}
                  compact
                />
              ))}
            </View>

            <Label>Map detail</Label>
            <View style={styles.detail}>
              {DETAIL.map((d, i) => {
                const on = d.value === zoom;
                return (
                  <Pressable
                    key={d.value}
                    onPress={() => setZoom(d.value)}
                    style={[styles.detailRow, i > 0 && styles.detailDivider, on && styles.detailOn]}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                  >
                    <View style={[styles.radio, on && styles.radioOn]}>{on ? <View style={styles.radioDot} /> : null}</View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.detailLabel}>{d.label}</Text>
                      <Muted style={{ fontSize: 12 }}>{d.hint}</Muted>
                    </View>
                    <Text style={[styles.detailMb, num]}>~{d.mb} MB</Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ paddingHorizontal: space(4), gap: space(3), marginTop: space(4) }}>
              {!offlineSupported ? (
                <Banner tone="info">
                  Map tiles download in the phone app. Here, only the information you picked is saved.
                </Banner>
              ) : null}
              {error ? <Banner tone="danger">{error}</Banner> : null}
              <Button
                label={
                  progress
                    ? 'Downloading…'
                    : `${data ? 'Update' : 'Download'} · ${chosen.length} item${chosen.length === 1 ? '' : 's'}${
                        offlineSupported ? ` · ~${detail.mb} MB` : ''
                      }`
                }
                icon={data && !progress ? <RefreshCw color="#fff" size={16} /> : undefined}
                onPress={download}
                loading={progress !== null}
                disabled={!chosen.length || offline}
              />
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

/** Dark signage band at the top: what is saved and how fresh it is. */
function StatusPanel({
  state,
  savedAt,
  sizeMb,
  layers,
  progress,
  onEdit,
  onView,
}: {
  state: 'none' | 'ready' | 'using' | 'downloading';
  savedAt: string | null;
  sizeMb: number | null;
  layers: number;
  progress?: { stage: string; pct: number } | null;
  onEdit?: () => void;
  onView?: () => void;
}) {
  const title = {
    none: 'Not saved yet',
    ready: 'Ready offline',
    using: 'No signal: using saved map',
    downloading: progress?.stage ?? 'Downloading…',
  }[state];
  const markBg =
    state === 'none' ? 'rgba(255,255,255,0.15)' : state === 'using' ? colors.warning : colors.brandSoft;
  const MarkIcon = state === 'none' ? HardDrive : state === 'using' ? WifiOff : Check;
  return (
    <View style={styles.status}>
      <View style={styles.statusTop}>
        <View style={[styles.statusMark, { backgroundColor: markBg }]}>
          <MarkIcon color="#fff" size={18} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.statusKicker}>OFFLINE MAP</Text>
          <Text style={styles.statusTitle} numberOfLines={1}>
            {title}
          </Text>
        </View>
        {onEdit || onView ? (
          <Pressable onPress={onEdit ?? onView} hitSlop={8} accessibilityRole="button" style={styles.statusBtn}>
            <Text style={styles.statusBtnText}>{onEdit ? 'Change' : 'Open map'}</Text>
          </Pressable>
        ) : null}
      </View>
      {state === 'downloading' && progress ? (
        <View style={{ gap: space(1.5), marginTop: space(3) }}>
          <View style={styles.barBg}>
            <View style={[styles.bar, { width: `${Math.max(3, Math.min(100, progress.pct))}%` }]} />
          </View>
          <Text style={[styles.statusMeta, num]}>{progress.pct.toFixed(0)}% · keep the app open</Text>
        </View>
      ) : savedAt || sizeMb ? (
        <View style={styles.stats}>
          <Stat value={savedAt ? ageText(savedAt) : '—'} label="SAVED" />
          <Stat value={sizeMb ? `${sizeMb.toFixed(0)} MB` : offlineSupported ? '—' : 'Info only'} label="MAP" />
          <Stat value={String(layers)} label="LAYERS" />
        </View>
      ) : (
        <Text style={[styles.statusMeta, { marginTop: space(2) }]}>
          Islamabad and Rawalpindi, on your phone, for when the signal drops.
        </Text>
      )}
    </View>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, num]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function Tile({
  icon: IconC,
  color,
  label,
  hint,
  on,
  onPress,
  compact,
}: {
  icon: Icon;
  color: string;
  label: string;
  hint?: string;
  on: boolean;
  onPress: () => void;
  compact?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.tile, compact && styles.tileCompact, on && { borderColor: color, backgroundColor: colors.surface }]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
    >
      <View style={[styles.tileIcon, { backgroundColor: on ? color : colors.paperDeep }]}>
        <IconC color={on ? '#fff' : colors.inkSoft} size={compact ? 15 : 18} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.tileLabel, !on && { color: colors.inkSoft }]} numberOfLines={2}>
          {label}
        </Text>
        {hint ? (
          <Text style={styles.tileHint} numberOfLines={1}>
            {hint}
          </Text>
        ) : null}
      </View>
      {on ? (
        <View style={[styles.tick, { backgroundColor: color }]}>
          <Check color="#fff" size={11} />
        </View>
      ) : null}
    </Pressable>
  );
}

function Why({ icon: IconC, title, body }: { icon: Icon; title: string; body: string }) {
  return (
    <View style={styles.whyRow}>
      <View style={styles.whyIcon}>
        <IconC color={colors.brand} size={18} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.whyTitle}>{title}</Text>
        <Muted style={{ fontSize: 13 }}>{body}</Muted>
      </View>
    </View>
  );
}

function ageText(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return mins <= 1 ? 'Just now' : `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d > 1 ? 's' : ''} ago`;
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
  inset: { marginHorizontal: space(4), marginTop: space(3) },
  status: { backgroundColor: colors.ink, paddingHorizontal: space(4), paddingTop: space(3), paddingBottom: space(4) },
  statusTop: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
  statusMark: { width: 38, height: 38, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  statusKicker: { fontSize: 11, fontWeight: '800', letterSpacing: 0.8, color: 'rgba(255,255,255,0.55)' },
  statusTitle: { fontSize: 20, fontWeight: '800', letterSpacing: -0.3, color: '#fff', marginTop: 1 },
  statusMeta: { fontSize: 13, color: 'rgba(255,255,255,0.7)' },
  statusBtn: {
    paddingHorizontal: space(3),
    paddingVertical: space(1.75),
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  statusBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  stats: { flexDirection: 'row', marginTop: space(3.5), borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.15)' },
  stat: { flex: 1, paddingTop: space(3) },
  statValue: { fontSize: 17, fontWeight: '800', color: '#fff' },
  statLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 0.8, color: 'rgba(255,255,255,0.5)', marginTop: 2 },
  barBg: { height: 6, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 1, overflow: 'hidden' },
  bar: { height: 6, backgroundColor: colors.brandSoft },
  why: { backgroundColor: colors.surface, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.rule },
  whyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(3),
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  whyIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.tint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  whyTitle: { fontSize: 15, fontWeight: '700', color: colors.ink },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2.5), paddingHorizontal: space(4) },
  tile: {
    flexBasis: '47%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    padding: space(3),
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.rule,
    backgroundColor: colors.paper,
    minHeight: 64,
  },
  tileCompact: { minHeight: 52, paddingVertical: space(2.5) },
  tileIcon: { width: 32, height: 32, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  tileLabel: { fontSize: 14, fontWeight: '700', color: colors.ink, paddingRight: space(3) },
  tileHint: { fontSize: 11, color: colors.inkSoft, marginTop: 1 },
  tick: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 16,
    height: 16,
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detail: {
    marginHorizontal: space(4),
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(3),
    paddingHorizontal: space(3.5),
    paddingVertical: space(3),
  },
  detailDivider: { borderTopWidth: 1, borderTopColor: colors.rule },
  detailOn: { backgroundColor: colors.tint },
  detailLabel: { fontSize: 15, fontWeight: '700', color: colors.ink },
  detailMb: { fontSize: 14, fontWeight: '700', color: colors.ink },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.inkSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: colors.brand },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.brand },
  toggleBar: { flexGrow: 0, borderBottomWidth: 1, borderBottomColor: colors.rule },
  toggleRow: { gap: space(2), paddingHorizontal: space(3), paddingVertical: space(2.5) },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    paddingHorizontal: space(2.5),
    paddingVertical: space(1.5),
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.rule,
  },
  toggleText: { fontSize: 13, fontWeight: '700', color: colors.ink },
  toggleOff: { color: colors.inkSoft, textDecorationLine: 'line-through' },
  mapBox: { flex: 1 },
});
