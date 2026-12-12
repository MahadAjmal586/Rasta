import type { StyleProp, ViewStyle } from 'react-native';

import type { LatLng, MapLine, MapMarker } from '../../types';

export type MapCircle = { id: string; center: LatLng; radiusM: number; color: string };

export type MapViewProps = {
  lines?: MapLine[];
  markers?: MapMarker[];
  circles?: MapCircle[];
  /** Fit the camera to these points whenever the list changes. */
  fitTo?: LatLng[];
  /** Screen space (px) kept clear when fitting, e.g. for a panel over the bottom of the map. */
  padding?: { top: number; right: number; bottom: number; left: number };
  onMarkerPress?: (id: string) => void;
  onLongPress?: (point: LatLng) => void;
  showsUserLocation?: boolean;
  style?: StyleProp<ViewStyle>;
};

export const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
