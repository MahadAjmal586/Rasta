import AsyncStorage from '@react-native-async-storage/async-storage';

import type { GeoJSON } from '../types';

const KEYS = {
  offlinePref: 'raasta.offline.pref', // 'yes' | 'no'
  offlineLayers: 'raasta.offline.layers', // string[] of chosen layer ids
  offlineData: 'raasta.offline.data', // saved GeoJSON per layer
  savedPlaces: 'raasta.saved.places',
  lastTrip: 'raasta.trip.last',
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
export type OfflineData = { savedAt: string; layers: Record<string, GeoJSON> };

export const storage = {
  getOfflinePref: () => AsyncStorage.getItem(KEYS.offlinePref) as Promise<'yes' | 'no' | null>,
  setOfflinePref: (v: 'yes' | 'no') => AsyncStorage.setItem(KEYS.offlinePref, v),
  getOfflineLayers: () => getJSON<string[]>(KEYS.offlineLayers, []),
  setOfflineLayers: (v: string[]) => setJSON(KEYS.offlineLayers, v),
  getOfflineData: () => getJSON<OfflineData | null>(KEYS.offlineData, null),
  setOfflineData: (v: OfflineData) => setJSON(KEYS.offlineData, v),
  getSavedPlaces: () => getJSON<SavedPlace[]>(KEYS.savedPlaces, []),
  setSavedPlaces: (v: SavedPlace[]) => setJSON(KEYS.savedPlaces, v),
  getLastTrip: <T>() => getJSON<T | null>(KEYS.lastTrip, null),
  setLastTrip: (v: unknown) => setJSON(KEYS.lastTrip, v),
};
