import type { ConfigContext, ExpoConfig } from 'expo/config';

// Maps use MapLibre + free OpenStreetMap tiles (OpenFreeMap): no map API key is needed.

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Raasta',
  slug: 'raasta',
  scheme: 'raasta',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  ios: {
    ...config.ios,
    bundleIdentifier: 'pk.raasta.app',
    infoPlist: {
      NSLocationWhenInUseUsageDescription: 'Raasta uses your location to find nearby stations and plan routes.',
    },
  },
  android: {
    ...config.android,
    package: 'pk.raasta.app',
    permissions: ['ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION', 'POST_NOTIFICATIONS'],
  },
  web: { ...config.web, bundler: 'metro', output: 'single' },
  // GitHub Pages serves the site under /<repo>/; the deploy workflow sets EXPO_BASE_URL=/Rasta. Empty locally.
  experiments: { ...config.experiments, baseUrl: process.env.EXPO_BASE_URL ?? '' },
  plugins: [
    ...(config.plugins ?? []),
    [
      'expo-location',
      { locationWhenInUsePermission: 'Raasta uses your location to find nearby stations and plan routes.' },
    ],
    'expo-notifications',
    '@maplibre/maplibre-react-native',
  ],
});
