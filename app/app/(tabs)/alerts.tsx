import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Map as MapIcon, Plus } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Linking, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, api } from '../../src/api/client';
import MapView from '../../src/components/map/MapView';
import { Badge, Banner, Button, Chip, EmptyState, H2, Muted, Row, Segmented, Skeleton } from '../../src/components/ui';
import { useAlerts, useMyLocation } from '../../src/hooks/useData';
import { useVote } from '../../src/hooks/useVote';
import { fmtKm, KIND_LABEL, SOURCE_LABEL, timeAgo } from '../../src/lib/format';
import { storage } from '../../src/lib/storage';
import { colors, num, radius, severityColor, space } from '../../src/theme';
import type { Incident, IncidentKind, LatLng } from '../../src/types';

const REPORT_KINDS: IncidentKind[] = ['closure', 'accident', 'protest', 'vip_movement', 'flooding', 'construction'];
const SEVERITIES = ['high', 'medium', 'low'] as const;
const RANK = { high: 0, medium: 1, low: 2 } as const;
type Sev = (typeof SEVERITIES)[number];

const distM = (a: LatLng, b: LatLng) => {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function AlertsScreen() {
  const [scope, setScope] = useState<'confirmed' | 'all'>('confirmed');
  const [sev, setSev] = useState<Sev | null>(null);
  const [sort, setSort] = useState<'newest' | 'nearest'>('newest');
  const [reporting, setReporting] = useState(false);
  const [sent, setSent] = useState(false);
  const [pulling, setPulling] = useState(false);
  const { location, request } = useMyLocation();
  const alerts = useAlerts(scope === 'all');
  const updated = alerts.dataUpdatedAt
    ? new Date(alerts.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  const all = useMemo(() => alerts.data ?? [], [alerts.data]);
  const counts = useMemo(
    () => Object.fromEntries(SEVERITIES.map((s) => [s, all.filter((a) => a.severity === s).length])) as Record<Sev, number>,
    [all],
  );
  const list = useMemo(() => {
    const rows = all.filter((a) => !sev || a.severity === sev);
    if (sort === 'nearest' && location) return [...rows].sort((a, b) => distM(location, a) - distM(location, b));
    return [...rows].sort(
      (a, b) =>
        (RANK[a.severity as Sev] ?? 3) - (RANK[b.severity as Sev] ?? 3) || b.created_at.localeCompare(a.created_at),
    );
  }, [all, sev, sort, location]);

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <FlatList
        data={reporting ? [] : list}
        keyExtractor={(a) => String(a.id)}
        contentContainerStyle={{ paddingBottom: space(6) }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={async () => {
              setPulling(true);
              await alerts.refetch();
              setPulling(false);
            }}
          />
        }
        ListHeaderComponent={
          <View>
            <View style={styles.head}>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>Road alerts</Text>
                <Muted style={[{ fontSize: 12 }, num]}>
                  {updated ? `Updated ${updated} · refreshes every minute` : 'Loading…'}
                </Muted>
              </View>
              {!reporting ? (
                <Pressable
                  onPress={() => {
                    setReporting(true);
                    setSent(false);
                  }}
                  style={styles.reportBtn}
                  accessibilityRole="button"
                >
                  <Plus color="#fff" size={16} />
                  <Text style={styles.reportBtnText}>Report</Text>
                </Pressable>
              ) : null}
            </View>

            {reporting ? (
              <ReportForm
                onCancel={() => setReporting(false)}
                onSent={() => {
                  setReporting(false);
                  setSent(true);
                  setScope('all');
                }}
              />
            ) : (
              <>
                {sent ? (
                  <Banner tone="success" style={styles.inset}>
                    Report sent. It shows under “All reports” now, and for everyone once 2 people confirm it.
                  </Banner>
                ) : null}

                <Banner tone="info" style={styles.inset}>
                  Coming soon: send road updates to Raasta on WhatsApp, and get alerts from official traffic police
                  Instagram accounts. Both are not set up yet.
                </Banner>

                <View style={styles.counts}>
                  {SEVERITIES.map((s) => (
                    <Pressable
                      key={s}
                      onPress={() => setSev((cur) => (cur === s ? null : s))}
                      style={[
                        styles.count,
                        sev === s && { backgroundColor: severityColor[s], borderColor: severityColor[s] },
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: sev === s }}
                      accessibilityLabel={`${counts[s]} ${s} alerts${sev === s ? ', filtered' : ''}`}
                    >
                      <Text style={[styles.countNum, num, { color: sev === s ? '#fff' : severityColor[s] }]}>
                        {counts[s]}
                      </Text>
                      <Text style={[styles.countLabel, sev === s && { color: '#fff' }]}>{s.toUpperCase()}</Text>
                    </Pressable>
                  ))}
                </View>

                <View style={styles.controls}>
                  <Segmented
                    style={{ flex: 1 }}
                    value={scope}
                    onChange={setScope}
                    options={[
                      { value: 'confirmed', label: 'Confirmed' },
                      { value: 'all', label: 'All reports' },
                    ]}
                  />
                  <Segmented
                    style={{ flex: 1 }}
                    value={sort}
                    onChange={async (v) => {
                      if (v === 'nearest' && !location && !(await request())) return;
                      setSort(v);
                    }}
                    options={[
                      { value: 'newest', label: 'Worst first' },
                      { value: 'nearest', label: 'Near me' },
                    ]}
                  />
                </View>

                {alerts.error ? (
                  <View style={[styles.inset, { gap: space(2) }]}>
                    <Banner tone="danger">{(alerts.error as Error).message}</Banner>
                    <Button label="Try again" variant="secondary" onPress={() => void alerts.refetch()} />
                  </View>
                ) : null}
                {alerts.isLoading ? (
                  <View style={[styles.inset, { gap: space(2) }]}>
                    <Skeleton />
                    <Skeleton />
                  </View>
                ) : null}
                <View style={styles.listTop} />
              </>
            )}
          </View>
        }
        ListEmptyComponent={
          alerts.isLoading || reporting || alerts.error ? undefined : (
            <EmptyState
              title={sev ? `No ${sev} alerts` : 'Roads look clear'}
              body={
                sev
                  ? 'Tap the filter again to see everything.'
                  : scope === 'confirmed'
                    ? 'No confirmed alerts right now. “All reports” shows unconfirmed ones too.'
                    : 'Nothing reported right now. Pull down to refresh.'
              }
            />
          )
        }
        renderItem={({ item }) => <AlertRow incident={item} here={location} />}
      />
    </SafeAreaView>
  );
}

function AlertRow({ incident: a, here }: { incident: Incident; here: LatLng | null }) {
  const { mine, vote, error } = useVote(a.id);
  const sev = severityColor[a.severity];
  const source = [SOURCE_LABEL[a.source] ?? a.source, a.reports > 1 ? `${a.reports} reports` : null]
    .filter(Boolean)
    .join(' · ');
  const far = here ? distM(here, a) : null;

  return (
    <View style={styles.row}>
      <View style={[styles.sev, { backgroundColor: sev }]} />
      <View style={styles.body}>
        <View style={styles.kicker}>
          <Text style={[styles.kickerText, { color: sev }]}>
            {a.severity.toUpperCase()} · {(KIND_LABEL[a.kind] ?? a.kind).toUpperCase()}
          </Text>
          <Text style={[styles.age, num]}>{timeAgo(a.created_at)}</Text>
        </View>
        <Text style={styles.rowTitle}>{a.title}</Text>
        {a.summary ? <Text style={styles.summary}>{a.summary}</Text> : null}
        <Muted style={[{ marginTop: 3 }, num]}>
          {a.area_name}
          {far != null ? ` · ${fmtKm(far)} away` : ''} · clears ~{clock(a.expires_at)}
        </Muted>
        <View style={styles.meta}>
          <Muted style={{ flexShrink: 1, fontSize: 12 }}>{source}</Muted>
          {!a.confirmed ? <Badge label="Unconfirmed" color={colors.warning} /> : null}
          {a.source_url ? (
            <Pressable onPress={() => Linking.openURL(a.source_url!)} hitSlop={8} accessibilityRole="link">
              <Text style={styles.link}>Source</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.foot}>
          <VoteBtn label="Still there" n={a.upvotes} on={mine === 'up'} onPress={() => vote(true)} />
          <VoteBtn label="Cleared" n={a.downvotes} on={mine === 'down'} onPress={() => vote(false)} />
          <View style={{ flex: 1 }} />
          <Pressable
            onPress={() => router.navigate({ pathname: '/', params: { incident: String(a.id) } })}
            style={styles.mapBtn}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Show on map"
          >
            <MapIcon color={colors.brand} size={15} />
            <Text style={styles.link}>Map</Text>
          </Pressable>
        </View>
        {error ? <Text style={styles.voteErr}>Couldn’t send your vote. Try again.</Text> : null}
      </View>
    </View>
  );
}

function VoteBtn({ label, n, on, onPress }: { label: string; n: number; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.vote, on && styles.voteOn]}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
    >
      <Text style={[styles.voteText, on && { color: '#fff' }, num]}>
        {label} {n}
      </Text>
    </Pressable>
  );
}

function ReportForm({ onCancel, onSent }: { onCancel: () => void; onSent: () => void }) {
  const qc = useQueryClient();
  const { request } = useMyLocation();
  const [kind, setKind] = useState<IncidentKind>('closure');
  const [note, setNote] = useState('');
  const [point, setPoint] = useState<LatLng | null>(null);
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Start at the reporter's position when we can; they can move the pin.
  useEffect(() => {
    let live = true;
    request().then((here) => {
      if (live && here) setPoint((p) => p ?? here);
    });
    return () => {
      live = false;
    };
  }, [request]);

  const submit = async () => {
    if (!point) return setError('Mark the spot on the map, or use your location.');
    setBusy(true);
    setError(null);
    try {
      await api.report({ ...point, kind, note: note.trim(), reporter: await storage.deviceId() });
      await qc.invalidateQueries({ queryKey: ['alerts'] });
      onSent();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not send the report. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space(3), paddingHorizontal: space(4), paddingTop: space(1) }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <H2>What’s happening?</H2>
        <Pressable onPress={onCancel} hitSlop={8}>
          <Text style={styles.link}>Cancel</Text>
        </Pressable>
      </Row>
      <Row style={{ flexWrap: 'wrap' }}>
        {REPORT_KINDS.map((k) => (
          <Chip key={k} label={KIND_LABEL[k]} selected={kind === k} onPress={() => setKind(k)} />
        ))}
      </Row>
      <View style={styles.miniMap}>
        <MapView
          markers={point ? [{ id: 'pin', position: point, color: colors.danger, label: '!', kind: 'incident' }] : []}
          onLongPress={setPoint}
          fitTo={point ? [point] : undefined}
        />
      </View>
      <Muted>
        {point
          ? 'Pin set. Long-press (click on web) the map to move it.'
          : 'Long-press (click on web) the map to mark the spot.'}
      </Muted>
      <Button
        label={locating ? 'Finding you…' : 'Use my location'}
        variant="secondary"
        loading={locating}
        onPress={async () => {
          setLocating(true);
          const here = await request();
          setLocating(false);
          if (here) setPoint(here);
          else setError('Location is off. Mark the spot on the map instead.');
        }}
      />
      <TextInput
        value={note}
        onChangeText={setNote}
        maxLength={280}
        placeholder="Details, e.g. containers at Faizabad towards Murree Road"
        placeholderTextColor={colors.inkSoft}
        multiline
        style={styles.note}
      />
      <Muted style={[{ fontSize: 11, textAlign: 'right', marginTop: -space(2) }, num]}>{note.length}/280</Muted>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <Button label="Send report" onPress={submit} loading={busy} />
      <Muted style={{ fontSize: 12 }}>
        Your report shows for everyone once 2 other people confirm it. Reports clear themselves after a few hours.
      </Muted>
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(3),
    paddingHorizontal: space(4),
    paddingTop: space(4.5),
    paddingBottom: space(3),
  },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.5, color: colors.ink },
  reportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    backgroundColor: colors.danger,
    paddingHorizontal: space(3.5),
    paddingVertical: space(2.5),
    borderRadius: radius.md,
  },
  reportBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  inset: { marginHorizontal: space(4), marginTop: space(3) },
  counts: { flexDirection: 'row', gap: space(2), paddingHorizontal: space(4) },
  count: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: space(1.5),
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  countNum: { fontSize: 22, fontWeight: '800' },
  countLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6, color: colors.inkSoft },
  controls: { flexDirection: 'row', gap: space(2), paddingHorizontal: space(4), marginTop: space(3) },
  listTop: { height: space(3.5), borderBottomWidth: 1, borderBottomColor: colors.rule },
  row: { flexDirection: 'row', backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.rule },
  sev: { width: 4 },
  body: { flex: 1, paddingLeft: space(3), paddingRight: space(4), paddingTop: space(3), paddingBottom: space(3) },
  kicker: { flexDirection: 'row', justifyContent: 'space-between' },
  kickerText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  age: { fontSize: 11, fontWeight: '600', color: colors.inkSoft },
  rowTitle: { fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 3, lineHeight: 21 },
  summary: { fontSize: 14, color: colors.inkSoft, marginTop: 3, lineHeight: 20 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: space(3), marginTop: space(1.5) },
  foot: { flexDirection: 'row', alignItems: 'center', gap: space(2), marginTop: space(2.5) },
  vote: {
    paddingHorizontal: space(2.5),
    paddingVertical: space(1.5),
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.rule,
  },
  voteOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  voteText: { fontSize: 13, fontWeight: '700', color: colors.ink },
  voteErr: { fontSize: 12, color: colors.danger, marginTop: space(1.5) },
  mapBtn: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
  link: { color: colors.brand, fontWeight: '700', fontSize: 13 },
  miniMap: { height: 220, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: colors.rule },
  note: {
    minHeight: 72,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    padding: space(3),
    color: colors.ink,
    backgroundColor: colors.surface,
    textAlignVertical: 'top',
    fontSize: 15,
  },
});
