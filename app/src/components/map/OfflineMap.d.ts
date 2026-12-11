// Type surface for OfflineMap.native.tsx / OfflineMap.web.tsx.
import type { GeoJSON } from '../../types';

export type PackStatus = { downloaded: boolean; percentage: number; sizeMb: number };
export const offlineSupported: boolean;
export function getPackStatus(): Promise<PackStatus>;
export function deletePack(): Promise<void>;
export function downloadPack(maxZoom: number, onProgress: (pct: number) => void): Promise<void>;
export const POI_CATEGORIES: Record<string, { label: string; subclasses: string[]; color: string }>;
export default function OfflineMap(props: {
  layers: Record<string, GeoJSON | undefined>;
  poiCategories: string[];
}): JSX.Element;
