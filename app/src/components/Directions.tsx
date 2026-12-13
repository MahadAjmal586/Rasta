import { useQuery } from '@tanstack/react-query';
import { ArrowDownUp, Bus, Car, Footprints, X } from 'lucide-react-native';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ApiError, api } from '../api/client';
import { useLines } from '../hooks/useData';
import { fmtKm, fmtMin } from '../lib/format';
import { lineLabel, lineLetter, lineTermini } from '../lib/lines';
import { colors, num, radius, space } from '../theme';
import type { DrivePlan, Journey, Leg, LatLng, MapLine, RouteOption, TransitLine } from '../types';
import type { PlaceValue } from './SearchOverlay';
import { Badge, Banner, Bullet, Muted, Skeleton } from './ui';

export type TravelMode = 'transit' | 'drive';
const toLL = ([lat, lng]: [number, number]): LatLng => ({ lat, lng });

/** Fetches the journey for the chosen mode as soon as both ends are set; cached per (mode, from, to). */
export function useDirections(from: PlaceValue | null, to: PlaceValue | null, mode: TravelMode, selected: number) {
  const ready = !!from && !!to;
  const key = ready ? [from.lat, from.lng, to.lat, to.lng].map((n) => n.toFixed(5)) : [];
  const transit = useQuery({
    queryKey: ['dir-transit', ...key],
    queryFn: () => api.transit(from!, to!),
    enabled: ready && mode === 'transit',
    retry: false,
    staleTime: 60_000,
  });
  const drive = useQuery({
    queryKey: ['dir-drive', ...key],
    queryFn: () => api.drive(from!, to!),
    enabled: ready && mode === 'drive',
    retry: false,
    staleTime: 60_000,
  });
  const q = mode === 'transit' ? transit : drive;
  const options: RouteOption[] = useMemo(
    () => (drive.data?.primary ? [drive.data.primary, ...drive.data.alternatives] : []),
    [drive.data],
  );

  const mapLines: MapLine[] = useMemo(() => {
    if (mode === 'drive') {
      const all = options.map((r, i) => ({
        id: `r${i}`,
        color: i === selected ? colors.brand : r.blocked_by.length ? colors.danger : '#9AA79F',
        width: i === selected ? 6 : 4,
        dashed: i !== selected,
        path: r.path.map(toLL),
      }));
      return [...all.filter((_, i) => i !== selected), ...all.filter((_, i) => i === selected)];
    }
    return (transit.data?.legs ?? [])
      .filter((l) => l.path.length >= 2)
      .map((l, i) => ({
        id: `leg${i}`,
        color: l.color ?? colors.brand,
        width: 6,
        dashed: l.type !== 'ride',
        path: l.path.map(toLL),
      }));
  }, [mode, options, selected, transit.data]);

  const fitPoints = useMemo(() => {
    const pts: LatLng[] = [];
    if (from) pts.push(from);
    if (to) pts.push(to);
    mapLines.forEach((l) => pts.push(...l.path.filter((_, i) => i % 4 === 0)));
    return pts;
  }, [from, to, mapLines]);

  const error = q.error
    ? q.error instanceof ApiError && q.error.code === 'not_configured'
      ? 'Car routes are unavailable right now. Metro and bus routes still work.'
      : (q.error as Error).message
    : null;

  return {
    ready,
    loading: q.isFetching,
    error,
    journey: transit.data ?? null,
    drive: drive.data ?? null,
    options,
    mapLines,
    fitPoints,
    refetch: q.refetch,
  };
}

/** From / To fields, swap, close and the travel mode, in the dark bar at the top of the map. */
export function DirectionsBar({
  from,
  to,
  mode,
  onMode,
  onEdit,
  onSwap,
  onClose,
}: {
  from: PlaceValue | null;
  to: PlaceValue | null;
  mode: TravelMode;
  onMode: (m: TravelMode) => void;
  onEdit: (which: 'from' | 'to') => void;
  onSwap: () => void;
  onClose: () => void;
}) {
  return (
    <View>
      <View style={styles.fieldsRow}>
        <View style={styles.dots}>
          <View style={[styles.dot, { backgroundColor: colors.surface }]} />
          <View style={styles.dotRail} />
          <View style={[styles.dot, styles.dotEnd]} />
        </View>
        <View style={{ flex: 1, gap: space(1.5) }}>
          <Field label="From" value={from?.name} onPress={() => onEdit('from')} />
          <Field label="To" value={to?.name} onPress={() => onEdit('to')} />
        </View>
        <View style={styles.sideBtns}>
          <Pressable onPress={onClose} hitSlop={8} style={styles.sideBtn} accessibilityLabel="Close directions">
            <X color="#fff" size={20} />
          </Pressable>
          <Pressable onPress={onSwap} hitSlop={8} style={styles.sideBtn} accessibilityLabel="Swap start and destination">
            <ArrowDownUp color="#fff" size={18} />
          </Pressable>
        </View>
      </View>
      <View style={styles.modes} role="tablist">
        <ModeTab icon={Bus} label="Metro & bus" on={mode === 'transit'} onPress={() => onMode('transit')} />
        <ModeTab icon={Car} label="Car" on={mode === 'drive'} onPress={() => onMode('drive')} />
      </View>
    </View>
  );
}

function Field({ label, value, onPress }: { label: string; value?: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={styles.field}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value ?? 'choose a place'}`}
    >
      <Text style={[styles.fieldText, !value && { color: colors.inkSoft }]} numberOfLines={1}>
        {value ?? (label === 'From' ? 'Choose start' : 'Choose destination')}
      </Text>
    </Pressable>
  );
}

function ModeTab({
  icon: Icon,
  label,
  on,
  onPress,
}: {
  icon: typeof Bus;
  label: string;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.modeTab, on && styles.modeTabOn]}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
    >
      <Icon color={on ? '#fff' : 'rgba(255,255,255,0.7)'} size={16} />
      <Text style={[styles.modeText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

/** The result under the map: the best metro/bus journey leg by leg, or the car routes to pick from. */
export function DirectionsResults({
  dir,
  mode,
  selected,
  onSelect,
  collapsed,
}: {
  dir: ReturnType<typeof useDirections>;
  mode: TravelMode;
  selected: number;
  onSelect: (i: number) => void;
  collapsed: boolean;
}) {
  const lines = useLines();
  const lineById = (id: string | null) => (lines.data ?? []).find((l) => l.id === id);

  if (!dir.ready) {
    return <Muted style={styles.pad}>Choose where you’re starting from and where you’re going.</Muted>;
  }
  if (dir.loading) {
    return (
      <View style={[styles.pad, { gap: space(2) }]}>
        <Skeleton height={28} style={{ width: '45%' }} />
        <Skeleton height={56} />
      </View>
    );
  }
  if (dir.error) {
    return (
      <View style={styles.pad}>
        <Banner tone="danger">{dir.error}</Banner>
      </View>
    );
  }

  if (mode === 'transit' && dir.journey) {
    return <JourneyView journey={dir.journey} lineById={lineById} collapsed={collapsed} />;
  }
  if (mode === 'drive' && dir.drive) {
    return <DriveView plan={dir.drive} options={dir.options} selected={selected} onSelect={onSelect} collapsed={collapsed} />;
  }
  return null;
}

function arriveAt(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function JourneyView({
  journey,
  lineById,
  collapsed,
}: {
  journey: Journey;
  lineById: (id: string | null) => TransitLine | undefined;
  collapsed: boolean;
}) {
  const rides = journey.legs.filter((l) => l.type === 'ride');
  const fares = rides.map((l) => lineById(l.line_id)?.fare_pkr);
  const fare = rides.length && fares.every((f) => f != null) ? fares.reduce((a, b) => a! + b!, 0) : null;
  const walkM = journey.legs.filter((l) => l.type === 'walk').reduce((a, l) => a + l.distance_m, 0);

  return (
    <View>
      <View style={[styles.pad, styles.summary]}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.big, num]}>{fmtMin(journey.total_minutes)}</Text>
          <Muted style={num}>
            Arrive ~{arriveAt(journey.total_minutes)} ·{' '}
            {rides.length === 0
              ? journey.legs.some((l) => l.type === 'taxi')
                ? 'no bus this way · taxi or rickshaw'
                : 'walk only'
              : journey.transfers
                ? `${journey.transfers} change${journey.transfers > 1 ? 's' : ''}`
                : 'direct'}
            {walkM ? ` · ${fmtKm(walkM)} walk` : ''}
          </Muted>
        </View>
        {fare != null ? (
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={[styles.fare, num]}>Rs {fare}</Text>
            <Muted style={{ fontSize: 11 }}>FARE</Muted>
          </View>
        ) : null}
      </View>
      <View style={styles.strip}>
        {journey.legs.map((leg, i) => {
          const line = lineById(leg.line_id);
          return (
            <View key={i} style={styles.stripItem}>
              {i > 0 ? <Text style={styles.chev}>›</Text> : null}
              {leg.type === 'ride' && line ? (
                <>
                  <Bullet line={line} letter={lineLetter(line)} size={18} />
                  <Text style={styles.stripText}>{lineLabel(line)}</Text>
                </>
              ) : (
                <>
                  {leg.type === 'taxi' ? <Car color={colors.inkSoft} size={16} /> : <Footprints color={colors.inkSoft} size={16} />}
                  <Text style={[styles.stripText, num, { color: colors.inkSoft }]}>{Math.round(leg.minutes)}</Text>
                </>
              )}
            </View>
          );
        })}
      </View>
      {collapsed ? null : (
        <>
          <View style={styles.legs}>
            {journey.legs.map((leg, i) => (
              <LegRow
                key={i}
                leg={leg}
                line={lineById(leg.line_id)}
                next={journey.legs[i + 1]}
                last={i === journey.legs.length - 1}
              />
            ))}
          </View>
          {journey.warnings.map((w) => (
            <Banner key={w} tone="warning" style={{ marginHorizontal: space(4), marginBottom: space(2) }}>
              {w}
            </Banner>
          ))}
        </>
      )}
    </View>
  );
}

/** One leg drawn like a line diagram: marker on the left, a rail down to the next leg. */
function LegRow({ leg, line, next, last }: { leg: Leg; line?: TransitLine; next?: Leg; last: boolean }) {
  const ride = leg.type === 'ride';
  const railColor = leg.color ?? line?.color ?? colors.brand;
  const towards = ride && line && line.station_ids.length ? towardsEnd(line, leg) : null;
  const title = ride
    ? `${line ? lineLabel(line) : (leg.line_name ?? 'Ride')} to ${leg.to_name}`
    : leg.type === 'taxi'
      ? `Taxi / rickshaw to ${leg.to_name === 'Destination' ? 'your destination' : leg.to_name}`
      : `Walk to ${leg.to_name === 'Destination' ? 'your destination' : leg.to_name}`;
  const n = leg.stops.length - 1;
  const sub = ride
    ? `Board at ${leg.from_name}${towards ? ` · towards ${towards}` : ''} · ${n} stop${n === 1 ? '' : 's'}`
    : `${fmtKm(leg.distance_m)}${next?.type === 'ride' ? ' · then wait for the bus' : ''}`;

  return (
    <View style={styles.leg}>
      <View style={styles.legMark}>
        {ride ? (
          <Bullet line={line ?? { name: leg.line_name ?? '?', color: railColor, mode: 'metro' }} letter={line ? lineLetter(line) : undefined} size={20} />
        ) : (
          <View style={styles.walk}>
            {leg.type === 'taxi' ? <Car color={colors.inkSoft} size={12} /> : <Footprints color={colors.inkSoft} size={12} />}
          </View>
        )}
        {!last ? <View style={ride ? [styles.rail, { backgroundColor: railColor }] : styles.railWalk} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: space(3.5) }}>
        <Text style={styles.legTitle}>{title}</Text>
        <Muted style={num}>{sub}</Muted>
        {ride && n > 1 ? (
          <Text style={styles.via} numberOfLines={2}>
            via {leg.stops.slice(1, -1).join(' · ')}
          </Text>
        ) : null}
      </View>
      <Text style={[styles.legMin, num]}>{Math.round(leg.minutes)} min</Text>
    </View>
  );
}

/** Which terminal the bus is heading for, so riders board on the right side. */
function towardsEnd(line: TransitLine, leg: Leg): string | null {
  const names = leg.stops;
  if (names.length < 2) return null;
  const ids = line.station_ids;
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const a = ids.indexOf(slug(names[0]));
  const b = ids.indexOf(slug(names[names.length - 1]));
  if (a < 0 || b < 0) return null;
  const end = b > a ? ids[ids.length - 1] : ids[0];
  const ends = lineTermini(line.name);
  if (ends) return b > a ? ends[1] : ends[0];
  return end.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function DriveView({
  plan,
  options,
  selected,
  onSelect,
  collapsed,
}: {
  plan: DrivePlan;
  options: RouteOption[];
  selected: number;
  onSelect: (i: number) => void;
  collapsed: boolean;
}) {
  if (!options.length) return <Muted style={styles.pad}>No car route found.</Muted>;
  const shown = collapsed ? options.filter((_, i) => i === selected) : options;
  return (
    <View>
      {plan.blocked_by.length && !collapsed ? (
        <Banner tone={plan.rerouted ? 'warning' : 'danger'} style={{ marginHorizontal: space(4), marginTop: space(2) }}>
          {plan.reason}
        </Banner>
      ) : null}
      {shown.map((r) => {
        const i = options.indexOf(r);
        return (
          <Pressable
            key={`${r.index}-${i}`}
            onPress={() => onSelect(i)}
            style={[styles.opt, i > 0 && !collapsed && styles.optDivider, i === selected && styles.optOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: i === selected }}
          >
            <View style={styles.optTop}>
              <Text style={[styles.big, num]}>{fmtMin(r.duration_s / 60)}</Text>
              <Text style={[styles.optDist, num]}>{fmtKm(r.distance_m)}</Text>
            </View>
            <Muted>
              via {r.description || 'main roads'} · arrive ~{arriveAt(r.duration_s / 60)}
            </Muted>
            <View style={styles.flags}>
              {i === 0 ? <Badge label={plan.rerouted ? 'Recommended · avoids blockage' : 'Fastest'} /> : null}
              {r.via_detour ? <Badge label="Detour" color={colors.inkSoft} /> : null}
              {r.blocked_by.length ? <Badge label="Passes blockage" color={colors.danger} /> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { paddingHorizontal: space(4), paddingVertical: space(3) },
  fieldsRow: { flexDirection: 'row', alignItems: 'center', gap: space(2.5) },
  dots: { width: 12, alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: '#fff' },
  dotEnd: { borderRadius: 2, backgroundColor: colors.danger, borderColor: colors.danger },
  dotRail: { width: 2, height: 22, backgroundColor: 'rgba(255,255,255,0.4)', marginVertical: 3 },
  field: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
  },
  fieldText: { fontSize: 15, color: colors.ink },
  sideBtns: { gap: space(3), alignItems: 'center' },
  sideBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  modes: { flexDirection: 'row', marginTop: space(1.5) },
  modeTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  modeTabOn: { borderBottomColor: '#fff' },
  modeText: { fontSize: 13, fontWeight: '600', color: 'rgba(255,255,255,0.7)' },
  summary: { flexDirection: 'row', alignItems: 'center' },
  big: { fontSize: 24, fontWeight: '800', letterSpacing: -0.5, color: colors.ink },
  fare: { fontSize: 18, fontWeight: '800', color: colors.ink },
  strip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space(1),
    paddingHorizontal: space(4),
    paddingBottom: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  stripItem: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
  stripText: { fontSize: 13, fontWeight: '700', color: colors.ink },
  chev: { fontSize: 16, color: colors.inkSoft, marginHorizontal: space(0.5) },
  legs: { paddingHorizontal: space(4), paddingTop: space(3) },
  leg: { flexDirection: 'row', gap: space(2.5) },
  legMark: { width: 22, alignItems: 'center', paddingTop: 1 },
  rail: { flex: 1, width: 6, marginTop: 2, borderRadius: 1 },
  railWalk: { flex: 1, width: 0, marginTop: 2, borderLeftWidth: 2, borderStyle: 'dotted', borderLeftColor: colors.inkSoft },
  walk: {
    width: 20,
    height: 20,
    borderRadius: 3,
    borderWidth: 1.5,
    borderColor: colors.inkSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  legTitle: { fontSize: 15, fontWeight: '600', color: colors.ink },
  via: { fontSize: 12, color: colors.inkSoft, marginTop: 2, lineHeight: 17 },
  legMin: { fontSize: 14, fontWeight: '700', color: colors.ink },
  opt: { paddingHorizontal: space(4), paddingVertical: space(3), gap: 2 },
  optDivider: { borderTopWidth: 1, borderTopColor: colors.rule },
  optOn: { borderLeftWidth: 4, borderLeftColor: colors.brand, paddingLeft: space(3) },
  optTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  optDist: { fontSize: 14, color: colors.inkSoft },
  flags: { flexDirection: 'row', flexWrap: 'wrap', gap: space(3), marginTop: 2 },
});
