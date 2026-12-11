import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../../src/api/client';
import MapView from '../../src/components/map/MapView';
import { Banner, Block, Button, CheckBox, Label, Muted, ScreenHead, Segmented, Skeleton } from '../../src/components/ui';
import { addDays, isoDate, prettyDate } from '../../src/lib/format';
import { storage } from '../../src/lib/storage';
import { colors, num, radius, space, type } from '../../src/theme';
import type { DayPlan, Interest, Itinerary, MapMarker } from '../../src/types';

const INTERESTS: Interest[] = ['history', 'nature', 'food', 'religious', 'culture', 'shopping', 'family'];
const DAY_COLORS = ['#1E5A3A', '#C0392B', '#3F6E96', '#C7811A', '#6A4C93', '#2E7D7D', '#8A4B2A', '#4E6B2F', '#8B3A62', '#2E4A62'];
const MAX_DAYS = 10;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export default function TripScreen() {
  const today = isoDate(new Date());
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDays(today, 1));
  const [interests, setInterests] = useState<Interest[]>(['history', 'food']);
  const [budget, setBudget] = useState<'low' | 'mid' | 'high'>('mid');
  const [pace, setPace] = useState<'relaxed' | 'normal' | 'packed'>('normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Itinerary | null>(null);
  const [saved, setSaved] = useState(false);

  const days = Math.round((new Date(`${end}T12:00`).getTime() - new Date(`${start}T12:00`).getTime()) / 86400000) + 1;

  const shiftStart = (n: number) => {
    const s = addDays(start, n);
    if (s < today) return;
    setStart(s);
    if (end < s) setEnd(s);
  };
  const shiftEnd = (n: number) => {
    const e = addDays(end, n);
    if (e < start) return;
    if (Math.round((new Date(`${e}T12:00`).getTime() - new Date(`${start}T12:00`).getTime()) / 86400000) + 1 > MAX_DAYS) return;
    setEnd(e);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      setPlan(await api.planTrip({ start_date: start, end_date: end, interests, budget, pace }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not plan the trip');
    } finally {
      setBusy(false);
    }
  };

  const markers: MapMarker[] = useMemo(
    () =>
      (plan?.days ?? []).flatMap((d) =>
        d.stops.map((s, i) => ({
          id: `${d.day}-${s.place.id}`,
          position: { lat: s.place.lat, lng: s.place.lng },
          color: DAY_COLORS[(d.day - 1) % DAY_COLORS.length],
          label: String(i + 1),
          title: `Day ${d.day}: ${s.place.name}`,
          kind: 'stop' as const,
        })),
      ),
    [plan],
  );

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <ScrollView contentContainerStyle={{ paddingBottom: space(8) }}>
        <ScreenHead title="Plan a trip" />
        <Muted style={styles.lede}>Landmarks and good food in the twin cities, day by day. Only real places from OpenStreetMap.</Muted>

        <Block style={styles.dates}>
          <DateStepper label="Start" value={start} onMinus={() => shiftStart(-1)} onPlus={() => shiftStart(1)} />
          <View style={styles.vrule} />
          <DateStepper label="End" value={end} onMinus={() => shiftEnd(-1)} onPlus={() => shiftEnd(1)} />
        </Block>
        <Muted style={[styles.lede, { paddingTop: space(1.5), paddingBottom: 0 }, num]}>
          {days} day{days > 1 ? 's' : ''} · up to {MAX_DAYS}
        </Muted>

        <Label>Interests</Label>
        <Block style={styles.checks}>
          {INTERESTS.map((i, idx) => {
            const on = interests.includes(i);
            return (
              <Pressable
                key={i}
                onPress={() => setInterests((cur) => (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]))}
                style={[styles.check, idx % 2 === 0 && styles.checkLeft]}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
              >
                <CheckBox checked={on} />
                <Text style={styles.checkText}>{cap(i)}</Text>
              </Pressable>
            );
          })}
        </Block>

        <Label>Budget</Label>
        <Segmented
          style={styles.segInset}
          value={budget}
          onChange={setBudget}
          options={[
            { value: 'low', label: 'Budget' },
            { value: 'mid', label: 'Mid-range' },
            { value: 'high', label: 'Premium' },
          ]}
        />
        <Label>Pace</Label>
        <Segmented
          style={styles.segInset}
          value={pace}
          onChange={setPace}
          options={(['relaxed', 'normal', 'packed'] as const).map((p) => ({ value: p, label: cap(p) }))}
        />

        <View style={{ padding: space(4), gap: space(3) }}>
          <Button label="Plan my trip" onPress={submit} loading={busy} disabled={!interests.length} />
          {error ? <Banner tone="danger">{error}</Banner> : null}
          {busy ? (
            <>
              <Skeleton height={180} />
              <Skeleton height={120} />
            </>
          ) : null}
        </View>

        {plan && !busy ? (
          <>
            {plan.days.length ? (
              <View style={styles.mapBox}>
                <MapView markers={markers} fitTo={markers.map((m) => m.position)} />
              </View>
            ) : null}
            {plan.notes.map((n) => (
              <Banner key={n} tone="success" style={styles.inset}>
                {n}
              </Banner>
            ))}
            {plan.days.map((d) => (
              <DaySection key={d.day} day={d} color={DAY_COLORS[(d.day - 1) % DAY_COLORS.length]} />
            ))}
            {plan.days.length ? (
              <View style={{ padding: space(4) }}>
                <Button
                  label={saved ? 'Saved for offline' : 'Save to offline map'}
                  variant="secondary"
                  disabled={saved}
                  onPress={async () => {
                    await storage.setLastTrip(plan);
                    setSaved(true);
                  }}
                />
              </View>
            ) : null}
            <Muted style={{ textAlign: 'center', fontSize: 11 }}>
              {plan.generated_by === 'gemini'
                ? 'Order and notes by Gemini · places from OpenStreetMap'
                : 'Places from OpenStreetMap · check opening hours'}
            </Muted>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function DateStepper({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <View style={styles.date}>
      <Text style={type.label}>{label.toUpperCase()}</Text>
      <View style={styles.dateRow}>
        <Pressable style={styles.step} onPress={onMinus} accessibilityLabel={`${label} one day earlier`}>
          <Text style={styles.stepText}>−</Text>
        </Pressable>
        <Text style={[styles.dateText, num]} numberOfLines={1}>
          {prettyDate(value)}
        </Text>
        <Pressable style={styles.step} onPress={onPlus} accessibilityLabel={`${label} one day later`}>
          <Text style={styles.stepText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

function DaySection({ day, color }: { day: DayPlan; color: string }) {
  const meals = (
    [
      ['Lunch', day.lunch],
      ['Dinner', day.dinner],
    ] as const
  ).filter(([, p]) => p && typeof p !== 'string');

  return (
    <View style={{ marginTop: space(5) }}>
      <View style={styles.dayHead}>
        <View style={[styles.dayNum, { backgroundColor: color }]}>
          <Text style={styles.dayNumText}>{day.day}</Text>
        </View>
        <Text style={styles.dayTitle}>{day.area}</Text>
        <Muted style={num}>{prettyDate(day.date)}</Muted>
      </View>
      <Block>
        {day.stops.map((s, i) => (
          <View key={s.place.id} style={[styles.stop, i > 0 && styles.stopDivider]}>
            <Text style={[styles.time, num]}>{s.time}</Text>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.stopName}>{s.place.name}</Text>
              <Muted style={num}>
                ~{s.duration_min} min{s.place.rating ? ` · ★ ${s.place.rating}` : ''}
              </Muted>
              {s.note ? <Text style={styles.note}>{s.note}</Text> : null}
            </View>
          </View>
        ))}
        {meals.map(([label, p]) =>
          p && typeof p !== 'string' ? (
            <View key={label} style={[styles.stop, styles.stopDivider]}>
              <Text style={[styles.time, styles.food]}>{label.toUpperCase()}</Text>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.stopName}>{p.name}</Text>
                <Muted>Near today’s stops{p.rating ? ` · ★ ${p.rating}` : ''}</Muted>
              </View>
            </View>
          ) : null,
        )}
      </Block>
    </View>
  );
}

const styles = StyleSheet.create({
  lede: { paddingHorizontal: space(4), paddingBottom: space(3), lineHeight: 19 },
  inset: { marginHorizontal: space(4), marginTop: space(3) },
  segInset: { marginHorizontal: space(4) },
  dates: { flexDirection: 'row' },
  vrule: { width: 1, backgroundColor: colors.rule },
  date: { flex: 1, paddingHorizontal: space(4), paddingVertical: space(2.5), gap: space(1) },
  dateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space(1) },
  dateText: { flex: 1, textAlign: 'center', fontSize: 15, fontWeight: '700', color: colors.ink },
  step: {
    width: 30,
    height: 30,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    backgroundColor: colors.paper,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { fontSize: 17, fontWeight: '700', color: colors.brand, lineHeight: 19 },
  checks: { flexDirection: 'row', flexWrap: 'wrap', borderBottomWidth: 0 },
  check: {
    width: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  checkLeft: { borderRightWidth: 1, borderRightColor: colors.rule },
  checkText: { fontSize: 15, color: colors.ink },
  mapBox: { height: 240, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.rule },
  dayHead: { flexDirection: 'row', alignItems: 'center', gap: space(2), paddingHorizontal: space(4), paddingBottom: space(2) },
  dayNum: { width: 22, height: 22, borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
  dayNumText: { color: '#fff', fontWeight: '800', fontSize: 12 },
  dayTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: colors.ink },
  stop: { flexDirection: 'row', gap: space(2.5), paddingHorizontal: space(4), paddingVertical: space(3) },
  stopDivider: { borderTopWidth: 1, borderTopColor: colors.rule },
  time: { width: 52, fontSize: 13, fontWeight: '700', color: colors.inkSoft, paddingTop: 2 },
  food: { color: colors.warning, fontSize: 11, letterSpacing: 0.5, fontWeight: '800' },
  stopName: { fontSize: 15, fontWeight: '700', color: colors.ink },
  note: { color: colors.ink, lineHeight: 19, marginTop: 2 },
});
