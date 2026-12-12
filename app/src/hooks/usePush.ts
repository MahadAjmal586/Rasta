import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { api } from '../api/client';

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/** Registers this device for HIGH-severity alert pushes. Silent no-op on web, simulators or without an EAS project. */
export function usePushRegistration() {
  useEffect(() => {
    if (Platform.OS === 'web' || !Device.isDevice) return;
    (async () => {
      try {
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('alerts', {
            name: 'Road alerts',
            // Re-exported from a .d.ts barrel that eslint-plugin-import can't follow; tsc resolves it fine.
            // eslint-disable-next-line import/namespace
            importance: Notifications.AndroidImportance.HIGH,
          });
        }
        const { status } = await Notifications.requestPermissionsAsync();
        if (status !== 'granted') return;
        const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
        if (!projectId) return; // needs `eas init` for real push tokens
        const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
        await api.registerDevice(data);
      } catch {
        // push is optional; the alerts tab still polls
      }
    })();
  }, []);
}
