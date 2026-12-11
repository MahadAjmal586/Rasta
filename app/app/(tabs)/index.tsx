import { router, useFocusEffect } from 'expo-router';
import { setStatusBarStyle } from 'expo-status-bar';
import { LocateFixed, Search, X } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import MapView from '../../src/components/map/MapView';
import { Badge, Banner, Bullet, Button } from '../../src/components/ui';
import { useAlerts, useMyLocation, useTransitLayers } from '../../src/hooks/useData';
import { colors, num, radius, severityColor, space } from '../../src/theme';
import type { MapMarker, TransitLine } from '../../src/types';

type Filter = 'all' | 'ebus' | string;

const shortName = (l: TransitLine) => l.name.split(' (')[0].replace(' Line Metrobus', '').replace(' Metrobus', '');

export default function MapScreen() {
  const [filter, setFilter] = useState<Filter>('all');
  const [stationId, setStationId] = useState<string | null>(null);
  const { location, request } = useMyLocation();
  const alerts = useAlerts();
  const base = useTransitLayers(null);

  // Light status bar text over the dark signage bar, only while this tab is showing.
  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle('light');
      return () => setStatusBarStyle('dark');
    }, []),
  );

  const selected = useMemo(() => {
    if (filter === 'all') return null;
    const ids = base.lines.filter((l) => (filter === 'ebus' ? l.mode !== 'metro' : l.id === filter));
    return new Set(ids.map((l) => l.id));
  }, [filter, base.lines]);
  const layers = useTransitLayers(selected);

  const incidentMarkers: MapMarker[] = (alerts.data ?? []).map((a) => ({
    id: `incident:${a.id}`,
    position: { lat: a.lat, lng: a.lng },
    color: severityColor[a.severity],
    title: a.title,
    label: '!',
    kind: 'incident',
  }));
  const markers = [
    ...layers.markers,
    ...incidentMarkers,
    ...(location ? [{ id: 'me', position: location, color: colors.info, title: 'You', kind: 'me' as const }] : []),
  ];

  const station = stationId ? base.stations.find((s) => s.id === stationId) : null;
  const stationLines = station ? base.lines.filter((l) => station.line_ids.includes(l.id)) : [];
  const metroLines = base.lines.filter((l) => l.mode === 'metro');
  const hasEbus = base.lines.some((l) => l.mode !== 'metro');

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <SafeAreaView edges={['top']} style={styles.topbar}>
        <Pressable
          style={styles.where}
          onPress={() => router.navigate('/ask')}
          accessibilityRole="search"
          accessibilityLabel="Ask where to go"
        >
          <Search color={colors.inkSoft} size={18} />
          <Text style={styles.whereText}>Kahan jana hai? Where to?</Text>
        </Pressable>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.lines}>
          <LineTab label="All" on={filter === 'all'} onPress={() => setFilter('all')} />
          {metroLines.map((l) => (
            <LineTab key={l.id} label={shortName(l)} line={l} on={filter === l.id} onPress={() => setFilter(l.id)} />
          ))}
          {hasEbus ? (
            <LineTab
              label="E-bus"
              line={{ name: 'E-bus', color: colors.brandSoft, mode: 'ebus' }}
              on={filter === 'ebus'}
              onPress={() => setFilter('ebus')}
            />
          ) : null}
        </ScrollView>
      </SafeAreaView>

      <View style={{ flex: 1 }}>
        <MapView
          lines={layers.mapLines}
          markers={markers}
          circles={(alerts.data ?? []).map((a) => ({
            id: `c${a.id}`,
            center: { lat: a.lat, lng: a.lng },
            radiusM: a.radius_m,
            color: severityColor[a.severity],
          }))}
          fitTo={location ? [location] : undefined}
          showsUserLocation
          onMarkerPress={(id) => {
            if (id.startsWith('station:')) setStationId(id.slice(8));
            if (id.startsWith('incident:')) router.navigate('/alerts');
          }}
        />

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

        <Pressable style={styles.locate} onPress={request} accessibilityLabel="Show my location">
          <LocateFixed color={colors.brand} size={20} />
        </Pressable>

        {base.error ? (
          <View style={styles.error}>
            <Banner tone="danger">Couldn’t load transit data. Is the backend running?</Banner>
          </View>
        ) : null}

        {station ? (
          <View style={[styles.sheet, { borderTopColor: stationLines[0]?.color ?? colors.ink }]}>
            <View style={styles.sign}>
              <View style={{ flex: 1 }}>
                <Text style={styles.stationName}>{station.name}</Text>
                {station.approximate ? <Badge label="Location approximate" color={colors.warning} /> : null}
              </View>
              <Pressable onPress={() => setStationId(null)} hitSlop={12} accessibilityLabel="Close">
                <X color={colors.inkSoft} size={20} />
              </Pressable>
            </View>
            {stationLines.map((l) => (
              <View key={l.id} style={styles.svc}>
                <Bullet line={l} size={22} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.svcName}>{shortName(l)}</Text>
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
            <Button
              label="Directions from here"
              style={{ borderRadius: 0 }}
              onPress={() =>
                router.navigate({
                  pathname: '/route',
                  params: { fromLat: station.lat, fromLng: station.lng, fromName: station.name },
                })
              }
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function LineTab({
  label,
  line,
  on,
  onPress,
}: {
  label: string;
  line?: Pick<TransitLine, 'name' | 'color' | 'mode'>;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      style={[styles.lineTab, on && styles.lineTabOn]}
    >
      {line ? <Bullet line={line} /> : null}
      <Text style={[styles.lineTabText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  topbar: { backgroundColor: colors.ink, paddingHorizontal: space(4), paddingTop: space(2) },
  where: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(3),
  },
  whereText: { fontSize: 15, color: colors.inkSoft },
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
    top: space(3),
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
  },
  error: { position: 'absolute', left: space(3), right: space(3), top: 64 },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.surface, borderTopWidth: 6 },
  sign: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingTop: space(3.5),
    paddingBottom: space(3),
  },
  stationName: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4, color: colors.ink },
  svc: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingVertical: space(2.75),
    borderTopWidth: 1,
    borderTopColor: colors.rule,
  },
  svcName: { fontSize: 15, fontWeight: '600', color: colors.ink },
  svcMeta: { fontSize: 13, color: colors.inkSoft, marginTop: 1 },
  every: { fontSize: 20, fontWeight: '800', color: colors.ink, lineHeight: 22 },
  everyUnit: { fontSize: 11, color: colors.inkSoft, letterSpacing: 0.5 },
});
