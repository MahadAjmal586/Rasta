import { Tabs } from 'expo-router';
import { Compass, Download, Map as MapIcon, MessageSquare, Navigation, TriangleAlert } from 'lucide-react-native';
import type { ComponentProps, ComponentType } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAlerts } from '../../src/hooks/useData';
import { colors, num, space } from '../../src/theme';

type Icon = ComponentType<{ color?: string; size?: number }>;
/** Props Tabs passes to a custom tab bar (the type itself is not exported from the package root). */
type BottomTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];
const TABS: { name: string; title: string; icon: Icon }[] = [
  { name: 'index', title: 'Map', icon: MapIcon },
  { name: 'alerts', title: 'Alerts', icon: TriangleAlert },
  { name: 'ask', title: 'Ask', icon: MessageSquare },
  { name: 'route', title: 'Route', icon: Navigation },
  { name: 'trip', title: 'Trip', icon: Compass },
  { name: 'offline', title: 'Offline', icon: Download },
];

export default function TabsLayout() {
  return (
    <Tabs
      tabBar={(props) => <SignTabBar {...props} />}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}
    >
      {TABS.map((t) => (
        <Tabs.Screen key={t.name} name={t.name} options={{ title: t.title }} />
      ))}
    </Tabs>
  );
}

/** Flat tab bar: the active tab gets a brand-coloured bar along its top edge. HIGH alerts show a square count. */
function SignTabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const alerts = useAlerts();
  const high = (alerts.data ?? []).filter((a) => a.severity === 'high').length;

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, space(2)) }]} role="tablist">
      {state.routes.map((route, index) => {
        const focused = index === state.index;
        const meta = TABS.find((t) => t.name === route.name);
        const title = (descriptors[route.key]?.options.title as string | undefined) ?? meta?.title ?? route.name;
        const Icon = meta?.icon ?? MapIcon;
        const color = focused ? colors.brand : colors.inkSoft;
        const onPress = () => {
          const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!focused && !event.defaultPrevented) navigateToTab(route.key);
        };
        return (
          <Pressable
            key={route.key}
            onPress={onPress}
            role="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={route.name === 'alerts' && high ? `${title}, ${high} high alerts` : title}
            style={[styles.tab, focused && styles.tabOn]}
          >
            <Icon color={color} size={22} />
            <Text style={[styles.label, { color }]}>{title}</Text>
            {route.name === 'alerts' && high > 0 ? (
              <View style={styles.count}>
                <Text style={[styles.countText, num]}>{high}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.rule,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    gap: 3,
    paddingTop: space(2),
    paddingBottom: space(1),
    borderTopWidth: 3,
    borderTopColor: 'transparent',
    marginTop: -1,
  },
  tabOn: { borderTopColor: colors.brand },
  label: { fontSize: 11, fontWeight: '600' },
  count: {
    position: 'absolute',
    top: 4,
    left: '55%',
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 2,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: { color: '#fff', fontSize: 10, fontWeight: '800' },
});
