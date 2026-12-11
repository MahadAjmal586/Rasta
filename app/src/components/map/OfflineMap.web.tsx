import { Text, View } from 'react-native';

import { colors, space } from '../../theme';
import type { GeoJSON } from '../../types';

export const offlineSupported = false;
export type PackStatus = { downloaded: boolean; percentage: number; sizeMb: number };
export const getPackStatus = async (): Promise<PackStatus> => ({ downloaded: false, percentage: 0, sizeMb: 0 });
export const deletePack = async () => {};
export const downloadPack = async (_maxZoom: number, _onProgress: (pct: number) => void) => {
  throw new Error('Offline maps are available in the Raasta mobile app.');
};
export const POI_CATEGORIES: Record<string, { label: string; subclasses: string[]; color: string }> = {
  hospitals: { label: 'Hospitals & clinics', subclasses: [], color: '#C8553D' },
  pharmacies: { label: 'Pharmacies', subclasses: [], color: '#B5487A' },
  police: { label: 'Police stations', subclasses: [], color: '#2E4A62' },
  fuel: { label: 'Petrol pumps', subclasses: [], color: '#D9962B' },
  atms: { label: 'ATMs & banks', subclasses: [], color: '#5B8DB8' },
  mosques: { label: 'Mosques', subclasses: [], color: '#2F6B47' },
};

export default function OfflineMap(_: { layers: Record<string, GeoJSON | undefined>; poiCategories: string[] }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6) }}>
      <Text style={{ color: colors.inkSoft, textAlign: 'center' }}>
        Offline maps are available in the Raasta mobile app (Android/iOS).
      </Text>
    </View>
  );
}
