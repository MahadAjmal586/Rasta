import { router } from 'expo-router';
import { Bus, Car, Footprints, Navigation, Share2, UtensilsCrossed } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../../src/api/client';
import MapView from '../../src/components/map/MapView';
import { PlaceInput, type PlaceValue } from '../../src/components/PlaceInput';
import { Banner, Block, Button, CheckBox, Label, Muted, ScreenHead, Segmented, Skeleton } from '../../src/components/ui';
import { addDays, isoDate, prettyDate } from '../../src/lib/format';
import { storage } from '../../src/lib/storage';
import { colors, num, radius, space, type } from '../../src/theme';
import type { DayPlan, Interest, Itinerary, MapLine, MapMarker, Place, Travel } from '../../src/types';

const INTERESTS: { id: Interest; label: string; hint: string }[] = [
  { id: 'history', label: 'History', hint: 'Forts, monuments' },
  { id: 'nature', label: 'Nature', hint: 'Hills, lakes, trails' },
  { id: 'food', label: 'Food', hint: 'Food streets, bazaars' },
  { id: 'religious', label: 'Religious', hint: 'Mosques, shrines' },
  { id: 'culture', label: 'Culture', hint: 'Museums, crafts' },
  { id: 'shopping', label: 'Shopping', hint: 'Markets, malls' },
  { id: 'family', label: 'Family', hint: 'Parks, zoo, fun' },
];
const DAY_COLORS = ['#1E5A3A', '#C0392B', '#3F6E96', '#C7811A', '#6A4C93', '#2E7D7D', '#8A4B2A', '#4E6B2F', '#8B3A62', '#2E4A62'];
const MAX_DAYS = 10;
const dayColor = (d: number) => DAY_COLORS[(d - 1) % DAY_COLORS.length];
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const dayCount = (a: string, b: string) =>
  Math.round((new Date(`${b}T12:00`).getTime() - new Date(`${a}T12:00`).getTime()) / 86400000) + 1;

type Saved = { plan: Itinerary; start: string; end: string; from?: PlaceValue | null };

export default function TripScreen() {
  const today = isoDate(new Date());
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDays(today, 1));
  const [from, setFrom] = useState<PlaceValue | null>(null);
  const [interests, setInterests] = useState<Interest[]>(['history', 'food']);
  const [budget, setBudget] = useState<'low' | 'mid' | 'high'>('mid');
  const [pace, setPace] = useState<'relaxed' | 'normal' | 'packed'>('normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Itinerary | null>(null);
  const [planFrom, setPlanFrom] = useState<PlaceValue | null>(null);
  const [day, setDay] = useState<number | 'all'>('all');
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState(true);

  // Reopen the last saved trip.
  useEffect(() => {
    storage.getLastTrip<Saved | Itinerary>().then((s) => {
      if (!s) return;
      const saved: Saved = 'plan' in s ? s : { plan: s, start: s.days[0]?.date ?? '', end: s.days.at(-1)?.date ?? '' };
      if (!saved.plan?.days?.length) return;
      setPlan(saved.plan);
      setPlanFrom(saved.from ?? null);
      setSaved(true);
      setEditing(false);
    });
  }, []);

  const days = dayCount(start, end);
  const shiftStart = (n: number) => {
    const s = addDays(start, n);
    if (s < today) return;
    setStart(s);
    if (end < s) setEnd(s);
    else if (dayCount(s, end) > MAX_DAYS) setEnd(addDays(s, MAX_DAYS - 1));
  };
  const shiftEnd = (n: number) => {
    const e = addDays(end, n);
    if (e < start || dayCount(start, e) > MAX_DAYS) return;
    setEnd(e);
  };
  const quick = (s: string, e: string) => {
    setStart(s);
    setEnd(e);
  };
  const dow = new Date(`${today}T12:00`).getDay(); // 0 Sun … 6 Sat
  const sat = addDays(today, (6 - dow + 7) % 7);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const it = await api.planTrip({
        start_date: start,
        end_date: end,
        interests,
        budget,
        pace,
        start_location: from ? { lat: from.lat, lng: from.lng } : undefined,
      });
      setPlan(it);
      setPlanFrom(from);
      setDay('all');
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not plan the trip');
    } finally {
      setBusy(false);
    }
  };

  const shownDays = useMemo(() => (plan?.days ?? []).filter((d) => day === 'all' || d.day === day), [plan, day]);

  const { markers, lines } = useMemo(() => {
    const ms: MapMarker[] = [];
    const ls: MapLine[] = [];
    for (const d of shownDays) {
      const pts = d.stops.map((s) => ({ lat: s.place.lat, lng: s.place.lng }));
      if (planFrom) pts.unshift({ lat: planFrom.lat, lng: planFrom.lng });
      if (pts.length >= 2) ls.push({ id: `d${d.day}`, color: dayColor(d.day), width: 3, dashed: true, path: pts });
      d.stops.forEach((s, i) =>
        ms.push({
          id: `${d.day}-${s.place.id}`,
          position: { lat: s.place.lat, lng: s.place.lng },
          color: dayColor(d.day),
          label: day === 'all' ? `${d.day}` : String(i + 1),
          title: `Day ${d.day}: ${s.place.name}`,
          kind: 'stop' as const,
        }),
      );
    }
    if (planFrom) ms.push({ id: 'start', position: planFrom, color: colors.ink, label: 'S', title: planFrom.name });
    return { markers: ms, lines: ls };
  }, [shownDays, planFrom, day]);

  const share = async () => {
    if (!plan) return;
    const text = plan.days
      .map((d) =>
        [
          `Day ${d.day} · ${prettyDate(d.date)} · ${d.area}`,
          ...d.stops.map(
            (s) => `  ${s.time}  ${s.place.name}${s.travel ? `  (${s.travel.summary}, ${s.travel.minutes} min)` : ''}`,
          ),
          d.lunch ? `  ${d.lunch_time ?? ''}  Lunch: ${d.lunch.name}` : null,
          d.dinner ? `  ${d.dinner_time ?? ''}  Dinner: ${d.dinner.name}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .join('\n\n');
    try {
      await Share.share({ message: `My Islamabad–Rawalpindi trip (Raasta)\n\n${text}` });
    } catch {
      /* share sheet dismissed or unsupported */
    }
  };

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <ScrollView contentContainerStyle={{ paddingBottom: space(8) }} keyboardShouldPersistTaps="handled">
        <ScreenHead
          title="Plan a trip"
          aside={
            plan && !editing ? (
              <Pressable onPress={() => setEditing(true)} hitSlop={8} accessibilityRole="button">
                <Text style={styles.link}>Change plan</Text>
              </Pressable>
            ) : undefined
          }
        />

        {editing ? (
          <>
            <Muted style={styles.lede}>
              Landmarks and good food in the twin cities, day by day, with how to get between them by metro, bus or
              taxi. Only real places from OpenStreetMap.
            </Muted>

            <Label>Starting from</Label>
            <Block>
              <PlaceInput label="From" value={from} onChange={setFrom} />
            </Block>
            <Muted style={[styles.lede, { paddingTop: space(1.5), paddingBottom: 0 }]}>
              Your hotel or home. Optional; travel times start here each morning.
            </Muted>

            <Label>Dates</Label>
            <View style={styles.quickRow}>
              <QuickChip label="Today" on={start === today && end === today} onPress={() => quick(today, today)} />
              <QuickChip
                label="Tomorrow"
                on={start === addDays(today, 1) && end === start}
                onPress={() => quick(addDays(today, 1), addDays(today, 1))}
              />
              <QuickChip
                label="Weekend"
                on={start === sat && end === addDays(sat, 1)}
                onPress={() => quick(sat, addDays(sat, 1))}
              />
              <QuickChip
                label="3 days"
                on={start === today && end === addDays(today, 2)}
                onPress={() => quick(today, addDays(today, 2))}
              />
            </View>
            <Block style={styles.dates}>
              <DateStepper label="Start" value={start} onMinus={() => shiftStart(-1)} onPlus={() => shiftStart(1)} />
              <View style={styles.vrule} />
              <DateStepper label="End" value={end} onMinus={() => shiftEnd(-1)} onPlus={() => shiftEnd(1)} />
            </Block>
            <Muted style={[styles.lede, { paddingTop: space(1.5), paddingBottom: 0 }, num]}>
              {days} day{days > 1 ? 's' : ''} · plans up to {MAX_DAYS} days
            </Muted>

            <Label>Interests</Label>
            <Block style={styles.checks}>
              {INTERESTS.map((it, idx) => {
                const on = interests.includes(it.id);
                return (
                  <Pressable
                    key={it.id}
                    onPress={() =>
                      setInterests((cur) => (cur.includes(it.id) ? cur.filter((x) => x !== it.id) : [...cur, it.id]))
                    }
                    style={[styles.check, idx % 2 === 0 && styles.checkLeft, on && { backgroundColor: colors.tint }]}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                  >
                    <CheckBox checked={on} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.checkText}>{it.label}</Text>
                      <Text style={styles.checkHint}>{it.hint}</Text>
                    </View>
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
              options={[
                { value: 'relaxed', label: 'Relaxed · 2' },
                { value: 'normal', label: 'Normal · 3' },
                { value: 'packed', label: 'Packed · 5' },
              ]}
            />
            <Muted style={[styles.lede, { paddingTop: space(1.5) }]}>Places per day.</Muted>

            <View style={{ paddingHorizontal: space(4), gap: space(3) }}>
              <Button
                label={interests.length ? 'Plan my trip' : 'Pick at least one interest'}
                onPress={submit}
                loading={busy}
                disabled={!interests.length}
              />
              {plan && !busy ? <Button label="Back to my plan" variant="ghost" onPress={() => setEditing(false)} /> : null}
              {error ? <Banner tone="danger">{error}</Banner> : null}
            </View>
          </>
        ) : null}

        {busy ? (
          <View style={{ padding: space(4), gap: space(3) }}>
            <Muted>Finding places, grouping them by area and working out the travel…</Muted>
            <Skeleton height={200} />
            <Skeleton height={120} />
          </View>
        ) : null}

        {plan && !busy && !editing ? (
          <>
            {plan.days.length ? (
              <>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dayTabs}>
                  <DayTab label="All days" on={day === 'all'} onPress={() => setDay('all')} />
                  {plan.days.map((d) => (
                    <DayTab
                      key={d.day}
                      label={`Day ${d.day}`}
                      color={dayColor(d.day)}
                      on={day === d.day}
                      onPress={() => setDay(d.day)}
                    />
                  ))}
                </ScrollView>
                <View style={styles.mapBox}>
                  <MapView markers={markers} lines={lines} fitTo={markers.map((m) => m.position)} />
                </View>
              </>
            ) : null}
            {plan.notes.map((n) => (
              <Banner key={n} tone="success" style={styles.inset}>
                {n}
              </Banner>
            ))}
            {shownDays.map((d) => (
              <DaySection key={d.day} day={d} color={dayColor(d.day)} from={planFrom} />
            ))}
            {plan.days.length ? (
              <View style={styles.footer}>
                <Button
                  label={saved ? 'Saved' : 'Save offline'}
                  variant="secondary"
                  style={{ flex: 1 }}
                  disabled={saved}
                  onPress={async () => {
                    await storage.setLastTrip({ plan, start, end, from: planFrom } satisfies Saved);
                    setSaved(true);
                  }}
                />
                <Button
                  label="Share"
                  variant="secondary"
                  style={{ flex: 1 }}
                  icon={<Share2 color={colors.brand} size={16} />}
                  onPress={share}
                />
              </View>
            ) : null}
            <Muted style={{ textAlign: 'center', fontSize: 11, paddingHorizontal: space(4) }}>
              {plan.generated_by === 'gemini'
                ? 'Order and notes by Gemini · places from OpenStreetMap · check opening hours'
                : 'Places from OpenStreetMap · check opening hours'}
            </Muted>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function QuickChip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.quick, on && styles.quickOn]}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
    >
      <Text style={[styles.quickText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

function DayTab({ label, color, on, onPress }: { label: string; color?: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.dayTab, on && { borderBottomColor: color ?? colors.ink }]}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
    >
      {color ? <View style={[styles.daySwatch, { backgroundColor: color }]} /> : null}
      <Text style={[styles.dayTabText, on && { color: colors.ink }]}>{label}</Text>
    </Pressable>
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

/** Directions on the Map tab; from the previous stop of the day when there is one, else from the user's location. */
const directionsTo = (p: Place, prev?: { lat: number; lng: number; name: string } | null) =>
  router.navigate({
    pathname: '/',
    params: {
      toLat: String(p.lat),
      toLng: String(p.lng),
      toName: p.name,
      ...(prev ? { fromLat: String(prev.lat), fromLng: String(prev.lng), fromName: prev.name } : {}),
    },
  });

function TravelRow({ travel }: { travel: Travel }) {
  const Icon = travel.mode === 'walk' ? Footprints : travel.mode === 'taxi' ? Car : Bus;
  return (
    <View style={styles.travel}>
      <View style={styles.travelRail}>
        <View style={styles.travelLine} />
      </View>
      <Icon color={travel.mode === 'transit' ? colors.brand : colors.inkSoft} size={14} />
      <Text style={[styles.travelText, travel.mode === 'transit' && { color: colors.brand }]} numberOfLines={2}>
        {travel.summary}
      </Text>
      <Text style={[styles.travelMin, num]}>{travel.minutes} min</Text>
    </View>
  );
}

function MealRow({ label, time, place }: { label: string; time: string | null; place: Place }) {
  return (
    <Pressable
      style={[styles.stop, styles.stopDivider, styles.meal]}
      onPress={() => directionsTo(place)}
      accessibilityRole="button"
      accessibilityHint="Opens directions on the map"
    >
      <Text style={[styles.time, styles.food, num]}>{time ?? label.toUpperCase()}</Text>
      <View style={styles.mealIcon}>
        <UtensilsCrossed color={colors.warning} size={14} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.stopName}>
          {label}: {place.name}
        </Text>
        <Muted>Near the day’s stops{place.rating ? ` · ★ ${place.rating}` : ''}</Muted>
      </View>
      <Navigation color={colors.brand} size={16} />
    </Pressable>
  );
}

function DaySection({ day, color, from }: { day: DayPlan; color: string; from: PlaceValue | null }) {
  const first = day.stops[0]?.time;
  // Lunch goes after the last stop that ends by lunch time.
  const lunchAt = day.lunch_time ? toMin(day.lunch_time) : null;
  const lunchAfter =
    lunchAt == null ? -1 : day.stops.reduce((at, s, i) => (toMin(s.time) + s.duration_min <= lunchAt ? i : at), -1);

  return (
    <View style={{ marginTop: space(5) }}>
      <View style={styles.dayHead}>
        <View style={[styles.dayNum, { backgroundColor: color }]}>
          <Text style={styles.dayNumText}>{day.day}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.dayTitle} numberOfLines={1}>
            {day.area}
          </Text>
          <Muted style={num}>
            {prettyDate(day.date)}
            {first && day.end_time ? ` · ${first}–${day.end_time}` : ''}
            {day.total_km ? ` · ${day.total_km.toFixed(0)} km travel` : ''}
          </Muted>
        </View>
      </View>
      <Block>
        {from && day.stops[0]?.travel ? (
          <View style={[styles.stop, { paddingBottom: space(2) }]}>
            <Text style={[styles.time, num]}>START</Text>
            <Text style={[styles.stopName, { flex: 1, fontWeight: '600' }]} numberOfLines={1}>
              {from.name}
            </Text>
          </View>
        ) : null}
        {day.stops.map((s, i) => (
          <View key={s.place.id}>
            {s.travel ? <TravelRow travel={s.travel} /> : null}
            <Pressable
              style={[styles.stop, i > 0 && !s.travel && styles.stopDivider]}
              onPress={() => directionsTo(s.place, i > 0 ? day.stops[i - 1].place : from)}
              accessibilityRole="button"
              accessibilityHint="Opens directions on the map"
            >
              <Text style={[styles.time, num]}>{s.time}</Text>
              <View style={[styles.stopNum, { backgroundColor: color }]}>
                <Text style={styles.stopNumText}>{i + 1}</Text>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.stopName}>{s.place.name}</Text>
                <Muted style={num}>
                  ~{s.duration_min} min{s.place.rating ? ` · ★ ${s.place.rating}` : ''}
                </Muted>
                {s.note ? <Text style={styles.note}>{s.note}</Text> : null}
              </View>
              <Navigation color={colors.brand} size={16} />
            </Pressable>
            {i === lunchAfter && day.lunch ? <MealRow label="Lunch" time={day.lunch_time} place={day.lunch} /> : null}
          </View>
        ))}
        {lunchAfter < 0 && day.lunch ? <MealRow label="Lunch" time={day.lunch_time} place={day.lunch} /> : null}
        {day.dinner ? <MealRow label="Dinner" time={day.dinner_time} place={day.dinner} /> : null}
      </Block>
    </View>
  );
}

const styles = StyleSheet.create({
  lede: { paddingHorizontal: space(4), paddingBottom: space(3), lineHeight: 19 },
  link: { color: colors.brand, fontWeight: '700', fontSize: 14 },
  inset: { marginHorizontal: space(4), marginTop: space(3) },
  segInset: { marginHorizontal: space(4) },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2), paddingHorizontal: space(4), paddingBottom: space(2.5) },
  quick: {
    paddingHorizontal: space(3),
    paddingVertical: space(1.75),
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  quickOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  quickText: { fontSize: 13, fontWeight: '600', color: colors.ink },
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
    paddingVertical: space(2.75),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  checkLeft: { borderRightWidth: 1, borderRightColor: colors.rule },
  checkText: { fontSize: 15, fontWeight: '600', color: colors.ink },
  checkHint: { fontSize: 12, color: colors.inkSoft, marginTop: 1 },
  dayTabs: { paddingHorizontal: space(2), borderBottomWidth: 1, borderBottomColor: colors.rule, flexGrow: 1 },
  dayTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    paddingHorizontal: space(3),
    paddingVertical: space(2.75),
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  daySwatch: { width: 10, height: 10, borderRadius: 2 },
  dayTabText: { fontSize: 14, fontWeight: '700', color: colors.inkSoft },
  mapBox: { height: 260, borderBottomWidth: 1, borderColor: colors.rule },
  dayHead: { flexDirection: 'row', alignItems: 'center', gap: space(2.5), paddingHorizontal: space(4), paddingBottom: space(2) },
  dayNum: { width: 26, height: 26, borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
  dayNumText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  dayTitle: { fontSize: 18, fontWeight: '800', color: colors.ink },
  stop: { flexDirection: 'row', gap: space(2.5), paddingHorizontal: space(4), paddingVertical: space(3), alignItems: 'flex-start' },
  stopDivider: { borderTopWidth: 1, borderTopColor: colors.rule },
  stopNum: { width: 20, height: 20, borderRadius: 3, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  stopNumText: { color: '#fff', fontWeight: '800', fontSize: 11 },
  time: { width: 46, fontSize: 13, fontWeight: '700', color: colors.inkSoft, paddingTop: 2 },
  food: { color: colors.warning },
  meal: { backgroundColor: '#FDF8EE' },
  mealIcon: { width: 20, alignItems: 'center', paddingTop: 2 },
  stopName: { fontSize: 15, fontWeight: '700', color: colors.ink },
  note: { color: colors.ink, lineHeight: 19, marginTop: 2 },
  travel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2),
    paddingHorizontal: space(4),
    paddingVertical: space(1.5),
    backgroundColor: colors.paper,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.rule,
  },
  travelRail: { width: 46, alignItems: 'center' },
  travelLine: { width: 0, height: 16, borderLeftWidth: 2, borderStyle: 'dotted', borderLeftColor: colors.inkSoft },
  travelText: { flex: 1, fontSize: 13, color: colors.inkSoft, fontWeight: '600' },
  travelMin: { fontSize: 13, fontWeight: '700', color: colors.ink },
  footer: { padding: space(4), gap: space(2.5), flexDirection: 'row' },
});
