import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FlatList, Linking, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, api } from '../../src/api/client';
import MapView from '../../src/components/map/MapView';
import { Badge, Banner, Button, Chip, EmptyState, H2, Muted, Row, ScreenHead, Segmented, Skeleton } from '../../src/components/ui';
import { useAlerts, useMyLocation } from '../../src/hooks/useData';
import { KIND_LABEL, SOURCE_LABEL, timeAgo } from '../../src/lib/format';
import { colors, num, radius, severityColor, space } from '../../src/theme';
import type { Incident, IncidentKind, LatLng } from '../../src/types';

const REPORT_KINDS: IncidentKind[] = ['closure', 'accident', 'protest', 'vip_movement', 'flooding', 'construction'];

export default function AlertsScreen() {
  const [scope, setScope] = useState<'confirmed' | 'all'>('confirmed');
  const [reporting, setReporting] = useState(false);
  const alerts = useAlerts(scope === 'all');
  const updated = alerts.dataUpdatedAt
    ? new Date(alerts.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <FlatList
        data={alerts.data ?? []}
        keyExtractor={(a) => String(a.id)}
        contentContainerStyle={{ paddingBottom: space(6) }}
        refreshControl={<RefreshControl refreshing={alerts.isRefetching} onRefresh={() => void alerts.refetch()} />}
        ListHeaderComponent={
          <View>
            <ScreenHead title="Road alerts" aside={updated ? `Updated ${updated}` : undefined} />
            <Segmented
              style={{ marginHorizontal: space(4) }}
              value={scope}
              onChange={setScope}
              options={[
                { value: 'confirmed', label: 'Confirmed' },
                { value: 'all', label: 'All reports' },
              ]}
            />
            {alerts.error ? (
              <Banner tone="danger" style={styles.inset}>
                {(alerts.error as Error).message}
              </Banner>
            ) : null}
            {alerts.isLoading ? (
              <View style={[styles.inset, { gap: space(2) }]}>
                <Skeleton />
                <Skeleton />
              </View>
            ) : null}
            <View style={styles.listTop} />
          </View>
        }
        ListEmptyComponent={
          alerts.isLoading ? undefined : (
            <EmptyState title="Roads look clear" body="No active alerts right now. Pull down to refresh." />
          )
        }
        renderItem={({ item }) => <AlertRow incident={item} />}
        ListFooterComponent={
          <View style={{ padding: space(4), gap: space(3) }}>
            {reporting ? (
              <ReportForm onDone={() => setReporting(false)} />
            ) : (
              <Button label="Report a blockage" variant="secondary" onPress={() => setReporting(true)} />
            )}
          </View>
        }
      />
    </SafeAreaView>
  );
}

function AlertRow({ incident: a }: { incident: Incident }) {
  const qc = useQueryClient();
  const [voted, setVoted] = useState<boolean | null>(null);
  const sev = severityColor[a.severity];
  const vote = async (up: boolean) => {
    setVoted(up);
    try {
      await api.vote(a.id, up);
      qc.invalidateQueries({ queryKey: ['alerts'] });
    } catch {
      setVoted(null);
    }
  };
  const source = [SOURCE_LABEL[a.source] ?? a.source, a.reports > 1 ? `${a.reports} reports` : null]
    .filter(Boolean)
    .join(' · ');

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
        <Text style={styles.title}>{a.title}</Text>
        {a.summary ? <Text style={styles.summary}>{a.summary}</Text> : null}
        <Muted style={{ marginTop: 2 }}>{a.area_name}</Muted>
        <View style={styles.foot}>
          <Muted style={{ flexShrink: 1 }}>{source}</Muted>
          {!a.confirmed ? <Badge label="Unconfirmed" color={colors.warning} /> : null}
          {a.source_url ? (
            <Pressable onPress={() => Linking.openURL(a.source_url!)} hitSlop={8} accessibilityRole="link">
              <Text style={styles.link}>Source</Text>
            </Pressable>
          ) : null}
          <View style={{ flex: 1 }} />
          <Pressable onPress={() => vote(true)} disabled={voted !== null} hitSlop={6} accessibilityRole="button">
            <Text style={[styles.vote, voted === true && styles.voted, num]}>Still there {a.upvotes}</Text>
          </Pressable>
          <Pressable onPress={() => vote(false)} disabled={voted !== null} hitSlop={6} accessibilityRole="button">
            <Text style={[styles.vote, { color: colors.inkSoft }, voted === false && styles.voted, num]}>
              Cleared {a.downvotes}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function ReportForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const { request } = useMyLocation();
  const [kind, setKind] = useState<IncidentKind>('closure');
  const [note, setNote] = useState('');
  const [point, setPoint] = useState<LatLng | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!point) return setError('Tap the map or use your location to set where it is.');
    setBusy(true);
    setError(null);
    try {
      await api.report({ ...point, kind, note });
      qc.invalidateQueries({ queryKey: ['alerts'] });
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not send the report');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space(3) }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <H2>What’s happening?</H2>
        <Pressable onPress={onDone} hitSlop={8}>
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
      <Muted>{point ? 'Location set. Long-press the map to move it.' : 'Long-press (tap on web) the map to mark the spot.'}</Muted>
      <Button
        label="Use my location"
        variant="secondary"
        onPress={async () => {
          const here = await request();
          if (here) setPoint(here);
        }}
      />
      <TextInput
        value={note}
        onChangeText={setNote}
        maxLength={280}
        placeholder="Optional details (e.g. containers at Faizabad towards Murree Road)"
        placeholderTextColor={colors.inkSoft}
        multiline
        style={styles.note}
      />
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <Button label="Send report" onPress={submit} loading={busy} />
      <Muted style={{ fontSize: 11 }}>Reports appear for everyone once 2 people confirm them.</Muted>
    </View>
  );
}

const styles = StyleSheet.create({
  inset: { marginHorizontal: space(4), marginTop: space(3) },
  listTop: { height: space(3.5), borderBottomWidth: 1, borderBottomColor: colors.rule },
  row: { flexDirection: 'row', backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.rule },
  sev: { width: 4 },
  body: { flex: 1, paddingLeft: space(3), paddingRight: space(4), paddingTop: space(3), paddingBottom: space(2.5) },
  kicker: { flexDirection: 'row', justifyContent: 'space-between' },
  kickerText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  age: { fontSize: 11, fontWeight: '600', color: colors.inkSoft },
  title: { fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 3, lineHeight: 21 },
  summary: { fontSize: 14, color: colors.inkSoft, marginTop: 3, lineHeight: 20 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: space(3), marginTop: space(2) },
  link: { color: colors.brand, fontWeight: '700', fontSize: 13 },
  vote: { fontSize: 13, fontWeight: '700', color: colors.brand, paddingVertical: space(1) },
  voted: { textDecorationLine: 'underline' },
  miniMap: { height: 200, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: colors.rule },
  note: {
    minHeight: 64,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    padding: space(3),
    color: colors.ink,
    backgroundColor: colors.surface,
    textAlignVertical: 'top',
  },
});
