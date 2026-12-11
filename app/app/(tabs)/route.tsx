import { useLocalSearchParams } from 'expo-router';
import { ArrowDownUp } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, api } from '../../src/api/client';
import MapView from '../../src/components/map/MapView';
import { PlaceInput, type PlaceValue } from '../../src/components/PlaceInput';
import { Badge, Banner, Block, Bullet, Button, Label, Muted, Segmented } from '../../src/components/ui';
import { useAlerts, useLines } from '../../src/hooks/useData';
import { fmtKm, fmtMin } from '../../src/lib/format';
import { colors, num, radius, severityColor, space } from '../../src/theme';
import type { DrivePlan, Journey, Leg, LatLng, MapLine, RouteOption, TransitLine } from '../../src/types';

type Mode = 'drive' | 'transit';
const toLL = ([lat, lng]: [number, number]): LatLng => ({ lat, lng });

export default function RouteScreen() {
  const params = useLocalSearchParams<{ fromLat?: string; fromLng?: string; fromName?: string }>();
  const [from, setFrom] = useState<PlaceValue | null>(null);
  const [to, setTo] = useState<PlaceValue | null>(null);
  const [mode, setMode] = useState<Mode>('transit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drive, setDrive] = useState<DrivePlan | null>(null);
  const [selected, setSelected] = useState<number>(0);
  const [journey, setJourney] = useState<Journey | null>(null);
  const alerts = useAlerts();
  const lines = useLines();

  // "Directions from here" on the map passes a station; prefill From whenever a new one arrives.
  const paramKey = params.fromLat && params.fromLng ? `${params.fromLat},${params.fromLng},${params.fromName ?? ''}` : null;
  const [seenParamKey, setSeenParamKey] = useState<string | null>(null);
  if (paramKey && paramKey !== seenParamKey) {
    setSeenParamKey(paramKey);
    setFrom({ lat: Number(params.fromLat), lng: Number(params.fromLng), name: params.fromName ?? 'Selected station' });
  }

  const search = async () => {
    if (!from || !to) return setError('Choose both a start and a destination.');
    setBusy(true);
    setError(null);
    setDrive(null);
    setJourney(null);
    try {
      if (mode === 'drive') {
        const plan = await api.drive(from, to);
        setDrive(plan);
        setSelected(0);
      } else {
        setJourney(await api.transit(from, to));
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_configured') {
        setError('Driving routes are unavailable right now. Transit routing still works.');
      } else {
        setError(e instanceof Error ? e.message : 'Something went wrong');
      }
    } finally {
      setBusy(false);
    }
  };

  const driveOptions: RouteOption[] = useMemo(
    () => (drive?.primary ? [drive.primary, ...drive.alternatives] : []),
    [drive],
  );
  const shown = driveOptions[selected];

  const mapLines: MapLine[] = useMemo(() => {
    if (driveOptions.length) {
      const all = driveOptions.map((r, i) => ({
        id: `r${i}`,
        color: i === selected ? colors.brand : r.blocked_by.length ? colors.danger : '#9AA79F',
        width: i === selected ? 6 : 4,
        dashed: i !== selected,
        path: r.path.map(toLL),
      }));
      // Draw the selected route last so it sits on top.
      return [...all.filter((l) => l.id !== `r${selected}`), ...all.filter((l) => l.id === `r${selected}`)];
    }
    if (journey) {
      return journey.legs
        .filter((l) => l.path.length >= 2)
        .map((l, i) => ({ id: `leg${i}`, color: l.color ?? colors.brand, width: 6, path: l.path.map(toLL) }));
    }
    return [];
  }, [driveOptions, journey, selected]);

  const fitTo = useMemo(() => {
    const pts: LatLng[] = [];
    if (from) pts.push(from);
    if (to) pts.push(to);
    if (shown) pts.push(...shown.path.map(toLL));
    return pts.length ? pts : undefined;
  }, [from, to, shown]);

  const lineById = (id: string | null) => (lines.data ?? []).find((l) => l.id === id);

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={styles.mapBox}>
        <MapView
          lines={mapLines}
          fitTo={fitTo}
          circles={(alerts.data ?? []).map((a) => ({
            id: `c${a.id}`,
            center: { lat: a.lat, lng: a.lng },
            radiusM: Math.max(a.radius_m, 300),
            color: severityColor[a.severity],
          }))}
          markers={[
            ...(from ? [{ id: 'from', position: from, color: colors.brand, label: 'A', title: from.name }] : []),
            ...(to ? [{ id: 'to', position: to, color: colors.danger, label: 'B', title: to.name }] : []),
          ]}
        />
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: space(8) }} keyboardShouldPersistTaps="handled">
        <Block>
          <PlaceInput label="From" value={from} onChange={setFrom} />
          <View style={styles.divider} />
          <PlaceInput label="To" value={to} onChange={setTo} />
          <Pressable
            style={styles.swap}
            onPress={() => {
              setFrom(to);
              setTo(from);
            }}
            accessibilityLabel="Swap start and destination"
          >
            <ArrowDownUp color={colors.brand} size={16} />
          </Pressable>
        </Block>
        <View style={{ padding: space(4), paddingBottom: 0, gap: space(3) }}>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'transit', label: 'Metro & bus' },
              { value: 'drive', label: 'Car' },
            ]}
          />
          <Button label="Find route" onPress={search} loading={busy} />
          {error ? <Banner tone="danger">{error}</Banner> : null}
        </View>

        {drive ? (
          <>
            {drive.blocked_by.length ? (
              <Banner tone={drive.rerouted ? 'warning' : 'danger'} style={styles.inset}>
                {drive.reason}
              </Banner>
            ) : null}
            <Label>
              {driveOptions.length} route{driveOptions.length === 1 ? '' : 's'}
            </Label>
            <Block>
              {driveOptions.map((r, i) => (
                <Pressable
                  key={`${r.index}-${i}`}
                  onPress={() => setSelected(i)}
                  style={[styles.opt, i > 0 && styles.optDivider, i === selected && styles.optOn]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: i === selected }}
                >
                  <View style={styles.optTop}>
                    <Text style={[styles.optTime, num]}>{fmtMin(r.duration_s / 60)}</Text>
                    <Text style={[styles.optDist, num]}>{fmtKm(r.distance_m)}</Text>
                  </View>
                  <Muted>via {r.description || 'main roads'}</Muted>
                  <View style={styles.flags}>
                    {i === 0 ? <Badge label={drive.rerouted ? 'Recommended · avoids blockage' : 'Fastest'} /> : null}
                    {r.via_detour ? <Badge label="Detour" color={colors.inkSoft} /> : null}
                    {r.blocked_by.length ? <Badge label="Passes blockage" color={colors.danger} /> : null}
                  </View>
                </Pressable>
              ))}
            </Block>
          </>
        ) : null}

        {journey ? (
          <>
            <Label>
              Best journey ·{' '}
              {journey.transfers ? `${journey.transfers} change${journey.transfers > 1 ? 's' : ''}` : 'direct'}
            </Label>
            <Block>
              <View style={[styles.opt, styles.optOn]}>
                <Text style={[styles.optTime, num]}>{fmtMin(journey.total_minutes)}</Text>
              </View>
              <View style={styles.legs}>
                {journey.legs.map((leg, i) => (
                  <LegRow key={i} leg={leg} line={lineById(leg.line_id)} last={i === journey.legs.length - 1} />
                ))}
              </View>
            </Block>
            {journey.warnings.map((w) => (
              <Banner key={w} tone="warning" style={styles.inset}>
                {w}
              </Banner>
            ))}
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

/** One leg of a transit journey, drawn like a line diagram: marker on the left, a rail down to the next leg. */
function LegRow({ leg, line, last }: { leg: Leg; line?: TransitLine; last: boolean }) {
  const ride = leg.type === 'ride';
  const railColor = leg.color ?? line?.color ?? colors.brand;
  const what = ride
    ? `${leg.line_name ?? 'Ride'} to ${leg.to_name}`
    : leg.type === 'taxi'
      ? `Taxi / rickshaw to ${leg.to_name}`
      : `Walk to ${leg.to_name}`;
  const sub = ride ? `From ${leg.from_name} · ${leg.stops.length - 1} stops` : fmtKm(leg.distance_m);

  return (
    <View style={styles.leg}>
      <View style={styles.legMark}>
        {ride ? (
          <Bullet line={line ?? { name: leg.line_name ?? '?', color: railColor, mode: 'metro' }} size={20} />
        ) : (
          <View style={styles.walk}>
            <Text style={styles.walkText}>{leg.type === 'taxi' ? 'T' : 'W'}</Text>
          </View>
        )}
        {!last ? <View style={ride ? [styles.rail, { backgroundColor: railColor }] : styles.railWalk} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: space(3) }}>
        <Text style={styles.legTitle}>{what}</Text>
        <Muted style={num}>{sub}</Muted>
      </View>
      <Text style={[styles.legMin, num]}>{Math.round(leg.minutes)} min</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  mapBox: { height: '32%', backgroundColor: colors.paperDeep, borderBottomWidth: 1, borderBottomColor: colors.rule },
  divider: { height: 1, backgroundColor: colors.rule },
  swap: {
    position: 'absolute',
    right: space(4),
    top: 34,
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  inset: { marginHorizontal: space(4), marginTop: space(3) },
  opt: { paddingHorizontal: space(4), paddingVertical: space(3), gap: 2 },
  optDivider: { borderTopWidth: 1, borderTopColor: colors.rule },
  optOn: { borderLeftWidth: 4, borderLeftColor: colors.brand, paddingLeft: space(3) },
  optTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  optTime: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4, color: colors.ink },
  optDist: { fontSize: 14, color: colors.inkSoft },
  flags: { flexDirection: 'row', flexWrap: 'wrap', gap: space(3), marginTop: 2 },
  legs: { paddingHorizontal: space(4), paddingTop: space(1), paddingBottom: space(1) },
  leg: { flexDirection: 'row', gap: space(2.5) },
  legMark: { width: 22, alignItems: 'center', paddingTop: 1 },
  rail: { flex: 1, width: 6, marginTop: 2, borderRadius: 1 },
  railWalk: { flex: 1, width: 0, marginTop: 2, borderLeftWidth: 2, borderStyle: 'dotted', borderLeftColor: colors.inkSoft },
  walk: {
    width: 20,
    height: 20,
    borderRadius: 3,
    borderWidth: 2,
    borderColor: colors.inkSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  walkText: { fontSize: 10, fontWeight: '800', color: colors.inkSoft },
  legTitle: { fontSize: 15, fontWeight: '600', color: colors.ink },
  legMin: { fontSize: 14, fontWeight: '700', color: colors.ink },
});
