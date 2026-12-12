import { useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { setStatusBarStyle } from 'expo-status-bar';
import { LocateFixed, Navigation, Search, X } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { DirectionsBar, DirectionsResults, useDirections, type TravelMode } from '../../src/components/Directions';
import MapView from '../../src/components/map/MapView';
import { SearchOverlay, type PlaceValue } from '../../src/components/SearchOverlay';
import { Badge, Banner, Bullet, Button, Muted, Sheet } from '../../src/components/ui';
import { useAlerts, useMyLocation, useTransitLayers } from '../../src/hooks/useData';
import { useVote } from '../../src/hooks/useVote';
import { fmtKm, KIND_LABEL, SOURCE_LABEL, timeAgo } from '../../src/lib/format';
import { families, lineEnds, lineLabel, lineLetter, lineMeta, type Family } from '../../src/lib/lines';
import { colors, num, radius, severityColor, space } from '../../src/theme';
import type { Incident, LatLng, MapMarker, Station, TransitLine } from '../../src/types';

type Selection =
  | { kind: 'station'; id: string }
  | { kind: 'place'; place: PlaceValue }
  | { kind: 'incident'; id: number }
  | null;
type SearchTarget = 'place' | 'from' | 'to' | null;
type Params = {
  toLat?: string;
  toLng?: string;
  toName?: string;
  fromLat?: string;
  fromLng?: string;
  fromName?: string;
  incident?: string;
};

const haversine = (a: LatLng, b: LatLng) => {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

export default function MapScreen() {
  const params = useLocalSearchParams<Params>();
  const [familyKey, setFamilyKey] = useState<string>('all');
  const [lineId, setLineId] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(null);
  const [searchFor, setSearchFor] = useState<SearchTarget>(null);
  const [dir, setDir] = useState<{ from: PlaceValue | null; to: PlaceValue | null } | null>(null);
  const [mode, setMode] = useState<TravelMode>('transit');
  const [option, setOption] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [mapH, setMapH] = useState(600);
  const { location, request } = useMyLocation();
  const alerts = useAlerts();
  const base = useTransitLayers(null);
  const fams = useMemo(() => families(base.lines), [base.lines]);
  const family = fams.find((f) => f.key === familyKey) ?? null;

  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle('light');
      return () => setStatusBarStyle('dark');
    }, []),
  );

  // Links from other tabs: Trip "Directions" (to…), a station (from…), an alert ("Show on map").
  const paramKey = JSON.stringify(params);
  const [seenParams, setSeenParams] = useState<string | null>(null);
  if (paramKey !== seenParams) {
    setSeenParams(paramKey);
    const from =
      params.fromLat && params.fromLng
        ? { lat: Number(params.fromLat), lng: Number(params.fromLng), name: params.fromName ?? 'Start' }
        : null;
    if (params.toLat && params.toLng) {
      const to = { lat: Number(params.toLat), lng: Number(params.toLng), name: params.toName ?? 'Destination' };
      setDir({ from: from ?? (location ? { ...location, name: 'My location' } : null), to });
      setSel(null);
      setCollapsed(false);
    } else if (from) {
      setDir({ from, to: null });
      setSel(null);
    } else if (params.incident) {
      setDir(null);
      setSel({ kind: 'incident', id: Number(params.incident) });
    }
  }

  const selectedIds = useMemo(() => {
    if (!family) return null;
    return new Set(lineId ? [lineId] : family.lines.map((l) => l.id));
  }, [family, lineId]);
  const layers = useTransitLayers(selectedIds);
  const directions = useDirections(dir?.from ?? null, dir?.to ?? null, mode, option);

  // The map shows confirmed alerts; one opened from the Alerts tab may be unconfirmed, so look in that tab's list too.
  const qc = useQueryClient();
  const confirmed = alerts.data ?? [];
  const incident =
    sel?.kind === 'incident'
      ? (confirmed.find((a) => a.id === sel.id) ??
        qc.getQueryData<Incident[]>(['alerts', true])?.find((a) => a.id === sel.id))
      : undefined;
  const incidents = incident && !confirmed.includes(incident) ? [...confirmed, incident] : confirmed;
  const station = sel?.kind === 'station' ? base.stations.find((s) => s.id === sel.id) : undefined;
  const place = sel?.kind === 'place' ? sel.place : undefined;

  const markers: MapMarker[] = [
    ...(dir ? [] : layers.markers),
    ...incidents.map((a) => ({
      id: `incident:${a.id}`,
      position: { lat: a.lat, lng: a.lng },
      color: severityColor[a.severity],
      title: a.title,
      label: '!',
      kind: 'incident' as const,
    })),
    ...(place ? [{ id: 'place', position: place, color: colors.danger, label: '●', title: place.name }] : []),
    ...(dir?.from && dir.from.name !== 'My location'
      ? [{ id: 'from', position: dir.from, color: colors.brand, label: 'A', title: dir.from.name }]
      : []),
    ...(dir?.to ? [{ id: 'to', position: dir.to, color: colors.danger, label: 'B', title: dir.to.name }] : []),
    ...(location ? [{ id: 'me', position: location, color: colors.info, title: 'You', kind: 'me' as const }] : []),
  ];

  const fitTo = useMemo((): LatLng[] | undefined => {
    if (dir) return directions.fitPoints.length ? directions.fitPoints : undefined;
    if (place) return [place];
    if (incident) return [{ lat: incident.lat, lng: incident.lng }];
    if (station) return undefined;
    if (family) return layers.mapLines.flatMap((l) => l.path.filter((_, i) => i % 6 === 0));
    return location ? [location] : undefined;
  }, [dir, directions.fitPoints, place, incident, station, family, layers.mapLines, location]);

  const sheetOpen = !!(dir || station || place || incident);
  const padding = { top: 40, right: 40, left: 40, bottom: sheetOpen ? Math.round(mapH * 0.45) : 60 };

  const startDirections = async (to: PlaceValue) => {
    const here = location ?? (await request());
    setDir({ from: here ? { ...here, name: 'My location' } : null, to });
    setSel(null);
    setOption(0);
    setCollapsed(false);
  };

  const onPick = (p: PlaceValue) => {
    const target = searchFor;
    setSearchFor(null);
    if (target === 'from' || target === 'to') {
      setDir((d) => ({ from: d?.from ?? null, to: d?.to ?? null, [target]: p }));
      setOption(0);
      return;
    }
    setSel(p.stationId ? { kind: 'station', id: p.stationId } : { kind: 'place', place: p });
  };

  const onMarkerPress = (id: string) => {
    if (dir) return;
    if (id.startsWith('station:')) setSel({ kind: 'station', id: id.split(':')[1] });
    else if (id.startsWith('incident:')) setSel({ kind: 'incident', id: Number(id.slice(9)) });
  };

  const nearby = useMemo(() => {
    if (!place) return [];
    return base.stations
      .map((s) => ({ s, d: haversine(place, s) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 2);
  }, [place, base.stations]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <SafeAreaView edges={['top']} style={styles.topbar}>
        {dir ? (
          <DirectionsBar
            from={dir.from}
            to={dir.to}
            mode={mode}
            onMode={(m) => {
              setMode(m);
              setOption(0);
            }}
            onEdit={setSearchFor}
            onSwap={() => setDir({ from: dir.to, to: dir.from })}
            onClose={() => setDir(null)}
          />
        ) : (
          <>
            <View style={styles.where}>
              <Pressable
                style={styles.whereTap}
                onPress={() => setSearchFor('place')}
                accessibilityRole="search"
                accessibilityLabel="Search places and stations"
              >
                <Search color={colors.inkSoft} size={18} />
                <Text style={[styles.whereText, place && { color: colors.ink }]} numberOfLines={1}>
                  {place?.name ?? 'Kahan jana hai? Where to?'}
                </Text>
              </Pressable>
              {place ? (
                <Pressable onPress={() => setSel(null)} hitSlop={10} style={styles.whereBtn} accessibilityLabel="Clear">
                  <X color={colors.inkSoft} size={18} />
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => setDir({ from: location ? { ...location, name: 'My location' } : null, to: null })}
                  hitSlop={6}
                  accessibilityLabel="Directions"
                  style={[styles.whereBtn, styles.dirBtn]}
                >
                  <Navigation color="#fff" size={15} />
                </Pressable>
              )}
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.lines}>
              <LineTab
                label="All"
                on={familyKey === 'all'}
                onPress={() => {
                  setFamilyKey('all');
                  setLineId(null);
                }}
              />
              {fams.map((f) => (
                <LineTab
                  key={f.key}
                  label={f.label}
                  family={f}
                  on={familyKey === f.key}
                  onPress={() => {
                    setFamilyKey(f.key);
                    setLineId(null);
                    setSel(null);
                  }}
                />
              ))}
            </ScrollView>
          </>
        )}
      </SafeAreaView>

      {!dir && family && family.lines.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.routeRow}>
          <RouteChip
            refText="All routes"
            ends={family.key === 'feeder' || family.key === 'rwp' ? family.label : `${family.label} Line`}
            meta={`${family.lines.length} routes`}
            on={!lineId}
            onPress={() => setLineId(null)}
          />
          {family.lines.map((l) => (
            <RouteChip
              key={l.id}
              refText={l.ref ?? lineLabel(l)}
              ends={lineEnds(l)}
              meta={lineMeta(l)}
              on={lineId === l.id}
              color={l.color}
              onPress={() => setLineId(l.id)}
            />
          ))}
        </ScrollView>
      ) : null}

      <View style={{ flex: 1 }} onLayout={(e: LayoutChangeEvent) => setMapH(e.nativeEvent.layout.height)}>
        <MapView
          lines={dir ? directions.mapLines : layers.mapLines}
          markers={markers}
          circles={incidents.map((a) => ({
            id: `c${a.id}`,
            center: { lat: a.lat, lng: a.lng },
            radiusM: a.radius_m,
            color: severityColor[a.severity],
          }))}
          fitTo={fitTo}
          padding={padding}
          showsUserLocation
          onMarkerPress={onMarkerPress}
          onLongPress={
            Platform.OS === 'web' || dir
              ? undefined
              : (p) =>
                  setSel({
                    kind: 'place',
                    place: { ...p, name: 'Dropped pin', detail: `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` },
                  })
          }
        />

        {!dir && !sheetOpen ? (
          <View style={styles.legend} pointerEvents="none">
            <View style={styles.legendItem}>
              <View style={styles.legendLine} />
              <Text style={styles.legendText}>Confirmed</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={styles.legendDashRow}>
                {[0, 1, 2].map((i) => (
                  <View key={i} style={styles.legendDash} />
                ))}
              </View>
              <Text style={styles.legendText}>Unconfirmed</Text>
            </View>
          </View>
        ) : null}

        <Pressable
          // With a sheet open the button moves to the top; on web it goes below MapLibre's zoom buttons there.
          style={[styles.locate, sheetOpen && { bottom: undefined, top: Platform.OS === 'web' ? 84 : space(3) }]}
          onPress={request}
          accessibilityLabel="Show my location"
        >
          <LocateFixed color={colors.brand} size={20} />
        </Pressable>

        {base.error ? (
          <View style={styles.error}>
            <Banner tone="danger">Couldn’t load transit data. Check your connection.</Banner>
          </View>
        ) : null}

        {dir ? (
          <Sheet collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} maxHeight={mapH * 0.6}>
            <ScrollView bounces={false} contentContainerStyle={{ paddingBottom: space(3) }}>
              <DirectionsResults
                dir={directions}
                mode={mode}
                selected={option}
                onSelect={setOption}
                collapsed={collapsed}
              />
            </ScrollView>
          </Sheet>
        ) : station ? (
          <StationSheet
            station={station}
            lines={base.lines.filter((l) => station.line_ids.includes(l.id))}
            onClose={() => setSel(null)}
            onTo={() => startDirections({ lat: station.lat, lng: station.lng, name: `${station.name} station` })}
            onFrom={() => {
              setDir({ from: { lat: station.lat, lng: station.lng, name: `${station.name} station` }, to: null });
              setSel(null);
            }}
            maxHeight={mapH * 0.6}
          />
        ) : place ? (
          <Sheet accent={colors.danger}>
            <View style={styles.sign}>
              <View style={{ flex: 1 }}>
                <Text style={styles.placeName} numberOfLines={2}>
                  {place.name}
                </Text>
                {place.detail ? (
                  <Muted numberOfLines={2} style={{ marginTop: 2, writingDirection: 'ltr', textAlign: 'left' }}>
                    {place.detail}
                  </Muted>
                ) : null}
              </View>
              <Pressable onPress={() => setSel(null)} hitSlop={12} accessibilityLabel="Close">
                <X color={colors.inkSoft} size={20} />
              </Pressable>
            </View>
            {nearby.length ? (
              <View style={styles.nearby}>
                <Text style={styles.nearHead}>NEAREST STATIONS</Text>
                {nearby.map(({ s, d }) => (
                  <Pressable key={s.id} style={styles.nearRow} onPress={() => setSel({ kind: 'station', id: s.id })}>
                    <Text style={styles.nearName} numberOfLines={1}>
                      {s.name}
                    </Text>
                    <Muted style={num}>{fmtKm(d)}</Muted>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View style={styles.actions}>
              <Button label="Directions" style={{ flex: 1 }} onPress={() => startDirections(place)} />
              <Button
                label="Start here"
                variant="secondary"
                style={{ flex: 1 }}
                onPress={() => {
                  setDir({ from: place, to: null });
                  setSel(null);
                }}
              />
            </View>
          </Sheet>
        ) : incident ? (
          <IncidentSheet incident={incident} onClose={() => setSel(null)} />
        ) : null}
      </View>

      {searchFor ? (
        <SearchOverlay
          placeholder={
            searchFor === 'from' ? 'Choose start' : searchFor === 'to' ? 'Choose destination' : 'Search a place or station'
          }
          offerHere={searchFor !== 'place'}
          onPick={onPick}
          onClose={() => setSearchFor(null)}
          onAsk={
            searchFor === 'place'
              ? (q) => {
                  setSearchFor(null);
                  router.navigate({ pathname: '/ask', params: { q } });
                }
              : undefined
          }
        />
      ) : null}
    </View>
  );
}

function LineTab({ label, family, on, onPress }: { label: string; family?: Family; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      style={[styles.lineTab, on && styles.lineTabOn]}
    >
      {family ? <Bullet line={{ name: family.label, color: family.color, mode: 'metro' }} letter={family.letter} /> : null}
      <Text style={[styles.lineTabText, on && { color: '#fff' }]}>{label}</Text>
      {family && family.lines.length > 1 ? <Text style={[styles.count, num]}>{family.lines.length}</Text> : null}
    </Pressable>
  );
}

function RouteChip({
  refText,
  ends,
  meta,
  on,
  color,
  onPress,
}: {
  refText: string;
  ends: string;
  meta: string;
  on: boolean;
  color?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.route, on && styles.routeOn]}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
    >
      <Text style={[styles.routeRef, on && { color: color ?? colors.brand }]}>{refText.toUpperCase()}</Text>
      <Text style={styles.routeEnds}>{ends}</Text>
      <Text style={[styles.routeMeta, num]}>{meta}</Text>
    </Pressable>
  );
}

function StationSheet({
  station,
  lines,
  onClose,
  onTo,
  onFrom,
  maxHeight,
}: {
  station: Station;
  lines: TransitLine[];
  onClose: () => void;
  onTo: () => void;
  onFrom: () => void;
  maxHeight: number;
}) {
  return (
    <Sheet accent={lines[0]?.color ?? colors.ink} maxHeight={maxHeight}>
      <View style={styles.sign}>
        <View style={{ flex: 1 }}>
          <Text style={styles.stationName}>{station.name}</Text>
          {station.approximate ? <Badge label="Location approximate" color={colors.warning} /> : null}
        </View>
        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
          <X color={colors.inkSoft} size={20} />
        </Pressable>
      </View>
      <ScrollView bounces={false} style={{ flexGrow: 0 }}>
        {lines.map((l) => (
          <View key={l.id} style={styles.svc}>
            <Bullet line={l} letter={lineLetter(l)} size={22} />
            <View style={{ flex: 1 }}>
              <Text style={styles.svcName}>
                {lineLabel(l)} <Text style={styles.svcEnds}>{lineEnds(l)}</Text>
              </Text>
              <Text style={[styles.svcMeta, num]}>
                {l.hours ?? 'Hours: check operator'}
                {l.fare_pkr ? ` · Rs ${l.fare_pkr}` : ''}
              </Text>
              {!l.verified ? <Badge label="Unconfirmed" color={colors.warning} /> : null}
            </View>
            {l.headway_min ? (
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={[styles.every, num]}>~{l.headway_min}</Text>
                <Text style={styles.everyUnit}>MIN</Text>
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
      <View style={styles.actions}>
        <Button label="Directions here" style={{ flex: 1 }} onPress={onTo} />
        <Button label="From here" variant="secondary" style={{ flex: 1 }} onPress={onFrom} />
      </View>
    </Sheet>
  );
}

function IncidentSheet({ incident: a, onClose }: { incident: Incident; onClose: () => void }) {
  const { mine, vote, busy } = useVote(a.id);
  const sev = severityColor[a.severity];
  return (
    <Sheet accent={sev}>
      <View style={styles.sign}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.kicker, { color: sev }]}>
            {a.severity.toUpperCase()} · {(KIND_LABEL[a.kind] ?? a.kind).toUpperCase()}
          </Text>
          <Text style={styles.placeName}>{a.title}</Text>
          {a.summary ? <Text style={styles.summary}>{a.summary}</Text> : null}
          <Muted style={[{ marginTop: space(1) }, num]}>
            {a.area_name} · {timeAgo(a.created_at)} · {SOURCE_LABEL[a.source] ?? a.source}
            {!a.confirmed ? ' · unconfirmed' : ''}
          </Muted>
        </View>
        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
          <X color={colors.inkSoft} size={20} />
        </Pressable>
      </View>
      <View style={styles.actions}>
        <Button
          label={`Still there · ${a.upvotes}`}
          variant={mine === 'up' ? 'primary' : 'secondary'}
          style={{ flex: 1 }}
          loading={busy && mine === 'up'}
          onPress={() => vote(true)}
        />
        <Button
          label={`Cleared · ${a.downvotes}`}
          variant={mine === 'down' ? 'primary' : 'secondary'}
          style={{ flex: 1 }}
          loading={busy && mine === 'down'}
          onPress={() => vote(false)}
        />
      </View>
      <Pressable onPress={() => router.navigate('/alerts')} style={styles.allLink} accessibilityRole="link">
        <Text style={styles.link}>All road alerts</Text>
      </Pressable>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  topbar: { backgroundColor: colors.ink, paddingHorizontal: space(4), paddingTop: space(2) },
  where: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingRight: space(1.5),
    minHeight: 46,
  },
  whereTap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space(2.5), paddingLeft: space(3), paddingVertical: space(3) },
  whereText: { flex: 1, fontSize: 15, color: colors.inkSoft },
  whereBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  dirBtn: { borderRadius: radius.md, backgroundColor: colors.brand },
  lines: { marginTop: space(2) },
  lineTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  lineTabOn: { borderBottomColor: '#fff' },
  lineTabText: { fontSize: 13, fontWeight: '600', color: 'rgba(255,255,255,0.7)' },
  count: { fontSize: 11, fontWeight: '500', color: 'rgba(255,255,255,0.5)' },
  routeRow: {
    flexGrow: 0,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  route: {
    gap: 3,
    paddingHorizontal: space(3.5),
    paddingTop: space(2.5),
    paddingBottom: space(2.5) - 3,
    borderRightWidth: 1,
    borderRightColor: colors.rule,
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  routeOn: { backgroundColor: colors.tint, borderBottomColor: colors.brand },
  routeRef: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6, color: colors.inkSoft },
  routeEnds: { fontSize: 13, color: colors.ink },
  routeMeta: { fontSize: 11, color: colors.inkSoft },
  legend: {
    position: 'absolute',
    left: space(3),
    top: space(3),
    flexDirection: 'row',
    gap: space(2.5),
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    paddingHorizontal: space(2),
    paddingVertical: space(1.5),
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
  legendLine: { width: 18, borderTopWidth: 3, borderTopColor: colors.inkSoft },
  legendDashRow: { flexDirection: 'row', gap: 3 },
  legendDash: { width: 4, height: 3, backgroundColor: colors.inkSoft },
  legendText: { fontSize: 11, color: colors.inkSoft },
  locate: {
    position: 'absolute',
    right: space(3),
    bottom: space(4),
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
  },
  error: { position: 'absolute', left: space(3), right: space(3), top: 64 },
  sign: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingTop: space(3.5),
    paddingBottom: space(3),
  },
  stationName: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4, color: colors.ink },
  placeName: { fontSize: 19, fontWeight: '800', letterSpacing: -0.3, color: colors.ink },
  kicker: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5, marginBottom: 3 },
  summary: { fontSize: 14, color: colors.inkSoft, marginTop: 3, lineHeight: 20 },
  nearby: { borderTopWidth: 1, borderTopColor: colors.rule },
  nearHead: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    color: colors.inkSoft,
    paddingHorizontal: space(4),
    paddingTop: space(2.5),
  },
  nearRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: space(4),
    paddingVertical: space(2.5),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  nearName: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.ink },
  svc: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingVertical: space(2.75),
    borderTopWidth: 1,
    borderTopColor: colors.rule,
  },
  svcName: { fontSize: 15, fontWeight: '700', color: colors.ink },
  svcEnds: { fontSize: 13, fontWeight: '400', color: colors.inkSoft },
  svcMeta: { fontSize: 13, color: colors.inkSoft, marginTop: 1 },
  every: { fontSize: 20, fontWeight: '800', color: colors.ink, lineHeight: 22 },
  everyUnit: { fontSize: 11, color: colors.inkSoft, letterSpacing: 0.5 },
  actions: { flexDirection: 'row', gap: space(2.5), padding: space(3), borderTopWidth: 1, borderTopColor: colors.rule },
  allLink: { alignItems: 'center', paddingBottom: space(3) },
  link: { color: colors.brand, fontWeight: '700', fontSize: 14 },
});
