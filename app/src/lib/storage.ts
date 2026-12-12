import AsyncStorage from '@react-native-async-storage/async-storage';

import type { GeoJSON } from '../types';

const KEYS = {
  offlinePref: 'raasta.offline.pref', // 'yes' | 'no'
  offlineLayers: 'raasta.offline.layers', // string[] of chosen layer ids
  offlineData: 'raasta.offline.data', // saved GeoJSON per layer
  offlineZoom: 'raasta.offline.zoom',
  savedPlaces: 'raasta.saved.places',
  recentPlaces: 'raasta.recent.places',
  lastTrip: 'raasta.trip.last',
  deviceId: 'raasta.device.id',
  votes: 'raasta.alerts.votes', // { [incidentId]: 'up' | 'down' }
};

async function getJSON<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const setJSON = (key: string, value: unknown) => AsyncStorage.setItem(key, JSON.stringify(value));

export type SavedPlace = { id: string; name: string; lat: number; lng: number };
export type RecentPlace = { name: string; lat: number; lng: number; detail?: string };
export type OfflineData = { savedAt: string; layers: Record<string, GeoJSON> };
export type MyVote = 'up' | 'down';

let deviceId: Promise<string> | null = null;

export const storage = {
  getOfflinePref: () => AsyncStorage.getItem(KEYS.offlinePref) as Promise<'yes' | 'no' | null>,
  setOfflinePref: (v: 'yes' | 'no') => AsyncStorage.setItem(KEYS.offlinePref, v),
  getOfflineLayers: () => getJSON<string[]>(KEYS.offlineLayers, []),
  setOfflineLayers: (v: string[]) => setJSON(KEYS.offlineLayers, v),
  getOfflineZoom: () => AsyncStorage.getItem(KEYS.offlineZoom),
  setOfflineZoom: (v: string) => AsyncStorage.setItem(KEYS.offlineZoom, v),
  getOfflineData: async () => {
    const d = await getJSON<OfflineData | null>(KEYS.offlineData, null);
    return d && d.savedAt ? d : null; // older builds wrote an empty record on delete
  },
  setOfflineData: (v: OfflineData) => setJSON(KEYS.offlineData, v),
  clearOfflineData: () => AsyncStorage.removeItem(KEYS.offlineData),
  getSavedPlaces: () => getJSON<SavedPlace[]>(KEYS.savedPlaces, []),
  setSavedPlaces: (v: SavedPlace[]) => setJSON(KEYS.savedPlaces, v),
  getRecentPlaces: () => getJSON<RecentPlace[]>(KEYS.recentPlaces, []),
  addRecentPlace: async (p: RecentPlace) => {
    if (p.name === 'My location') return;
    const cur = await getJSON<RecentPlace[]>(KEYS.recentPlaces, []);
    const next = [p, ...cur.filter((c) => c.name !== p.name)].slice(0, 6);
    await setJSON(KEYS.recentPlaces, next);
  },
  getLastTrip: <T>() => getJSON<T | null>(KEYS.lastTrip, null),
  setLastTrip: (v: unknown) => setJSON(KEYS.lastTrip, v),
  /** Random id for this install, so the server counts one vote / report per person. Not linked to anything else. */
  deviceId: () => {
    deviceId ??= (async () => {
      const have = await AsyncStorage.getItem(KEYS.deviceId);
      if (have) return have;
      const id = `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      await AsyncStorage.setItem(KEYS.deviceId, id);
      return id;
    })();
    return deviceId;
  },
  getVotes: () => getJSON<Record<string, MyVote>>(KEYS.votes, {}),
  setVote: async (id: number, v: MyVote) => {
    const cur = await getJSON<Record<string, MyVote>>(KEYS.votes, {});
    await setJSON(KEYS.votes, { ...cur, [id]: v });
  },
};
