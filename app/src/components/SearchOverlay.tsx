import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Clock, LocateFixed, MapPin, MessageSquare, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../api/client';
import { useLines, useMyLocation, useStations } from '../hooks/useData';
import { lineLetter } from '../lib/lines';
import { storage, type RecentPlace } from '../lib/storage';
import { colors, radius, space } from '../theme';
import type { LatLng, TransitLine } from '../types';
import { Bullet } from './ui';

export type PlaceValue = LatLng & { name: string; detail?: string; stationId?: string };

type Row =
  | { kind: 'here' }
  | { kind: 'recent'; place: RecentPlace }
  | { kind: 'station'; id: string; name: string; lat: number; lng: number; lines: TransitLine[] }
  | { kind: 'place'; id: string; text: string }
  | { kind: 'ask'; q: string }
  | { kind: 'head'; label: string };

/**
 * Full-screen place search, like a maps app: type to search stations and OpenStreetMap places, with recent places
 * and (when choosing a start or end) "Your location". The last row hands the question to the assistant.
 */
export function SearchOverlay({
  placeholder = 'Search a place or station',
  offerHere = false,
  onPick,
  onAsk,
  onClose,
}: {
  placeholder?: string;
  offerHere?: boolean;
  onPick: (p: PlaceValue) => void;
  onAsk?: (q: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [recent, setRecent] = useState<RecentPlace[]>([]);
  const [resolving, setResolving] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const stations = useStations();
  const lines = useLines();
  const { request, denied } = useMyLocation();

  useEffect(() => {
    storage.getRecentPlaces().then(setRecent);
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 280);
    return () => clearTimeout(t);
  }, [q]);

  const search = useQuery({
    queryKey: ['autocomplete', debounced],
    queryFn: () => api.autocomplete(debounced),
    enabled: debounced.length >= 2,
    retry: false,
    staleTime: 5 * 60_000,
  });

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    const term = debounced.toLowerCase();
    if (offerHere) out.push({ kind: 'here' });
    if (!term) {
      if (recent.length) {
        out.push({ kind: 'head', label: 'Recent' });
        recent.forEach((p) => out.push({ kind: 'recent', place: p }));
      }
      return out;
    }
    const lineById = new Map((lines.data ?? []).map((l) => [l.id, l]));
    const hits = (stations.data ?? [])
      .filter((s) => s.name.toLowerCase().includes(term))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(term)) - Number(!b.name.toLowerCase().startsWith(term)))
      .slice(0, 5);
    if (hits.length) {
      out.push({ kind: 'head', label: 'Stations' });
      hits.forEach((s) =>
        out.push({
          kind: 'station',
          id: s.id,
          name: s.name,
          lat: s.lat,
          lng: s.lng,
          lines: s.line_ids.map((id) => lineById.get(id)).filter((l): l is TransitLine => !!l),
        }),
      );
    }
    // OSM often returns the same place twice (a node and a building way); keep the first of each text.
    const seen = new Set<string>();
    const places = (search.data ?? []).filter((p) => {
      if (hits.some((h) => p.text.startsWith(h.name)) || seen.has(p.text)) return false;
      seen.add(p.text);
      return true;
    });
    if (places.length) {
      out.push({ kind: 'head', label: 'Places' });
      places.forEach((p) => out.push({ kind: 'place', id: p.place_id, text: p.text }));
    }
    if (onAsk) out.push({ kind: 'ask', q: debounced });
    return out;
  }, [debounced, offerHere, recent, stations.data, lines.data, search.data, onAsk]);

  const pick = (p: PlaceValue) => {
    void storage.addRecentPlace({ name: p.name, lat: p.lat, lng: p.lng, detail: p.detail });
    onPick(p);
  };

  const press = async (r: Row) => {
    setFailed(false);
    if (r.kind === 'here') {
      const here = await request();
      if (here) onPick({ ...here, name: 'My location' });
    } else if (r.kind === 'recent') {
      pick(r.place);
    } else if (r.kind === 'station') {
      pick({ lat: r.lat, lng: r.lng, name: `${r.name} station`, stationId: r.id, detail: 'Metro / bus station' });
    } else if (r.kind === 'place') {
      setResolving(r.id);
      try {
        const d = await api.place(r.id);
        const [name, ...rest] = r.text.split(',');
        pick({ lat: d.lat, lng: d.lng, name: name.trim(), detail: rest.join(',').trim() || undefined });
      } catch {
        setFailed(true);
      } finally {
        setResolving(null);
      }
    } else if (r.kind === 'ask') {
      onAsk?.(r.q);
    }
  };

  const searching = debounced.length >= 2 && search.isFetching;

  return (
    <View style={StyleSheet.absoluteFill}>
      <SafeAreaView edges={['top']} style={styles.screen}>
        <View style={styles.bar}>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Back">
            <ArrowLeft color={colors.ink} size={22} />
          </Pressable>
          <TextInput
            autoFocus
            value={q}
            onChangeText={setQ}
            placeholder={placeholder}
            placeholderTextColor={colors.inkSoft}
            style={styles.input}
            returnKeyType="search"
            onSubmitEditing={() => {
              const first = rows.find((r) => r.kind === 'station' || r.kind === 'place');
              if (first) void press(first);
            }}
          />
          {searching ? <ActivityIndicator color={colors.brand} size="small" /> : null}
          {q ? (
            <Pressable onPress={() => setQ('')} hitSlop={10} accessibilityLabel="Clear search">
              <X color={colors.inkSoft} size={20} />
            </Pressable>
          ) : null}
        </View>
        {failed ? <Text style={styles.fail}>Couldn’t open that place. Try another result.</Text> : null}
        {search.error && debounced.length >= 2 ? (
          <Text style={styles.fail}>Place search is unavailable right now; stations still work.</Text>
        ) : null}
        <FlatList
          data={rows}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(r, i) => `${r.kind}-${i}`}
          ListEmptyComponent={
            debounced.length >= 2 && !searching ? (
              <Text style={styles.empty}>No matches for “{debounced}”.</Text>
            ) : !offerHere && !recent.length ? (
              <Text style={styles.empty}>Search for a station, sector, market or landmark.</Text>
            ) : undefined
          }
          renderItem={({ item: r }) => {
            if (r.kind === 'head') return <Text style={styles.head}>{r.label.toUpperCase()}</Text>;
            if (r.kind === 'here')
              return (
                <Option
                  icon={<LocateFixed color={colors.info} size={18} />}
                  title={denied ? 'Location permission denied' : 'Your location'}
                  onPress={() => press(r)}
                />
              );
            if (r.kind === 'recent')
              return (
                <Option
                  icon={<Clock color={colors.inkSoft} size={18} />}
                  title={r.place.name}
                  sub={r.place.detail}
                  onPress={() => press(r)}
                />
              );
            if (r.kind === 'station')
              return (
                <Option
                  icon={
                    <View style={styles.bullets}>
                      {r.lines.slice(0, 2).map((l) => (
                        <Bullet key={l.id} line={l} letter={lineLetter(l)} size={16} />
                      ))}
                    </View>
                  }
                  title={r.name}
                  sub={`Station · ${r.lines.map((l) => l.short_name).slice(0, 3).join(', ')}`}
                  onPress={() => press(r)}
                />
              );
            if (r.kind === 'place') {
              const [name, ...rest] = r.text.split(',');
              return (
                <Option
                  icon={
                    resolving === r.id ? (
                      <ActivityIndicator size="small" color={colors.brand} />
                    ) : (
                      <MapPin color={colors.inkSoft} size={18} />
                    )
                  }
                  title={name}
                  sub={rest.join(',').trim()}
                  onPress={() => press(r)}
                />
              );
            }
            return (
              <Option
                icon={<MessageSquare color={colors.brand} size={18} />}
                title={`Ask Raasta: “${r.q}”`}
                sub="Routes, fares, alerts or a trip plan"
                onPress={() => press(r)}
                brand
              />
            );
          }}
        />
      </SafeAreaView>
    </View>
  );
}

function Option({
  icon,
  title,
  sub,
  onPress,
  brand,
}: {
  icon: React.ReactNode;
  title: string;
  sub?: string;
  onPress: () => void;
  brand?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.tint }]}
      accessibilityRole="button"
    >
      <View style={styles.icon}>{icon}</View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, brand && { color: colors.brand }]} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={styles.sub} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(3),
    paddingHorizontal: space(4),
    paddingVertical: space(2),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  input: {
    flex: 1,
    fontSize: 16,
    color: colors.ink,
    paddingVertical: space(2.5),
    paddingHorizontal: space(3),
    backgroundColor: colors.paper,
    borderRadius: radius.md,
  },
  head: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    color: colors.inkSoft,
    paddingHorizontal: space(4),
    paddingTop: space(4),
    paddingBottom: space(1.5),
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(3),
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  icon: { width: 36, alignItems: 'center' },
  bullets: { flexDirection: 'row', gap: 2 },
  title: { fontSize: 15, fontWeight: '600', color: colors.ink },
  // Addresses often start in Urdu; keep them left-to-right so the clipped end is the country, not the street.
  sub: { fontSize: 13, color: colors.inkSoft, marginTop: 1, writingDirection: 'ltr', textAlign: 'left' },
  empty: { padding: space(6), textAlign: 'center', color: colors.inkSoft },
  fail: { paddingHorizontal: space(4), paddingTop: space(3), color: colors.danger, fontSize: 13 },
});
