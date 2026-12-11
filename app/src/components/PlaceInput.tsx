import { useQuery } from '@tanstack/react-query';
import { LocateFixed, MapPin, TrainFront } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { api } from '../api/client';
import { useMyLocation, useStations } from '../hooks/useData';
import { colors, space, type } from '../theme';
import type { LatLng } from '../types';

export type PlaceValue = LatLng & { name: string };

/**
 * One row of a form block: "FROM  Saddar station". Tapping opens a picker below it with the current location,
 * metro/bus stations (no API key needed) and OpenStreetMap search results.
 */
export function PlaceInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: PlaceValue | null;
  onChange: (v: PlaceValue) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const stations = useStations();
  const { request, denied } = useMyLocation();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const search = useQuery({
    queryKey: ['autocomplete', debounced],
    queryFn: () => api.autocomplete(debounced),
    enabled: open && debounced.length >= 2,
    retry: false,
    staleTime: 5 * 60_000,
  });

  const stationHits = (stations.data ?? [])
    .filter((s) => !debounced || s.name.toLowerCase().includes(debounced.toLowerCase()))
    .slice(0, debounced ? 6 : 4);

  const pick = (v: PlaceValue) => {
    onChange(v);
    setOpen(false);
    setQ('');
  };

  return (
    <View>
      <Pressable
        style={styles.field}
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value?.name ?? 'choose a place'}`}
      >
        <Text style={[type.label, styles.label]}>{label.toUpperCase()}</Text>
        <Text style={[styles.value, !value && { color: colors.inkSoft }]} numberOfLines={1}>
          {value?.name ?? 'Choose a place'}
        </Text>
      </Pressable>
      {open ? (
        <View style={styles.panel}>
          <TextInput
            autoFocus
            value={q}
            onChangeText={setQ}
            placeholder="Search a place or station"
            placeholderTextColor={colors.inkSoft}
            style={styles.input}
          />
          <Option
            icon={<LocateFixed color={colors.info} size={16} />}
            text={denied ? 'Location permission denied' : 'Use my current location'}
            onPress={async () => {
              const here = await request();
              if (here) pick({ ...here, name: 'My location' });
            }}
          />
          {stationHits.map((s) => (
            <Option
              key={s.id}
              icon={<TrainFront color={colors.brand} size={16} />}
              text={`${s.name} station`}
              onPress={() => pick({ lat: s.lat, lng: s.lng, name: `${s.name} station` })}
            />
          ))}
          {(search.data ?? []).map((p) => (
            <Option
              key={p.place_id}
              icon={<MapPin color={colors.inkSoft} size={16} />}
              text={p.text}
              onPress={async () => {
                try {
                  const d = await api.place(p.place_id);
                  pick({ lat: d.lat, lng: d.lng, name: p.text.split(',')[0] });
                } catch {
                  /* keep panel open */
                }
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Option({ icon, text, onPress }: { icon: React.ReactNode; text: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.tint }]}>
      {icon}
      <Text style={{ color: colors.ink, flex: 1, fontSize: 15 }} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', minHeight: 50 },
  label: { width: 64, paddingLeft: space(4) },
  value: { flex: 1, fontSize: 16, color: colors.ink, paddingRight: space(12) },
  panel: { backgroundColor: colors.paper, borderTopWidth: 1, borderTopColor: colors.rule },
  input: {
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    fontSize: 15,
    color: colors.ink,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
});
