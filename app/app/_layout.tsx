import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { usePushRegistration } from '../src/hooks/usePush';
import { colors } from '../src/theme';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

export default function RootLayout() {
  usePushRegistration();
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        {/* No fixed style here: the Map tab sets light text while focused and dark when it loses focus.
            A root <StatusBar/> would run its effect after the screen's and override it. */}
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
          <Stack.Screen name="(tabs)" />
        </Stack>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
