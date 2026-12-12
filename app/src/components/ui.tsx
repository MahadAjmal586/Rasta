import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { colors, radius, space, toneBg, toneFg, type } from '../theme';
import type { TransitLine } from '../types';

export function Screen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.screen, style]}>{children}</View>;
}

/** Full-width white band with 1px rules top and bottom. */
export function Block({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.block, style]}>{children}</View>;
}

/** Inset white panel with a 1px border, for content that should not touch the screen edge. */
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Title({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[type.title, style]}>{children}</Text>;
}

export function H2({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[type.h2, style]}>{children}</Text>;
}

export function Muted({
  children,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  return (
    <Text style={[type.small, style]} numberOfLines={numberOfLines}>
      {children}
    </Text>
  );
}

/** Uppercase section label: "INTERESTS", "BEST JOURNEY". */
export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[type.label, styles.label, style]}>{children}</Text>;
}

/** Screen heading row: big title on the left, a short status on the right. */
export function ScreenHead({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <View style={styles.head}>
      <Title>{title}</Title>
      {typeof aside === 'string' ? <Muted style={{ fontSize: 12 }}>{aside}</Muted> : aside}
    </View>
  );
}

/** Square line marker like station signage: "R" on red. Pass the letter from lib/lines (G for Green, F for feeders). */
export function Bullet({
  line,
  size = 18,
  letter,
}: {
  line: Pick<TransitLine, 'name' | 'color' | 'mode'>;
  size?: number;
  letter?: string;
}) {
  const shown = letter ?? (line.mode === 'metro' ? line.name.trim()[0]?.toUpperCase() : 'E');
  return (
    <View style={[styles.bullet, { width: size, height: size, backgroundColor: line.color }]}>
      <Text style={{ color: '#fff', fontSize: size * 0.6, fontWeight: '800' }}>{shown}</Text>
    </View>
  );
}

/** Panel over the bottom of the map: a grab bar that folds it down to its first rows, then the content. */
export function Sheet({
  children,
  accent,
  collapsed,
  onToggle,
  maxHeight,
  style,
}: {
  children: ReactNode;
  accent?: string;
  collapsed?: boolean;
  onToggle?: () => void;
  maxHeight?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        styles.sheet,
        accent ? { borderTopColor: accent, borderTopWidth: 5 } : null,
        maxHeight ? { maxHeight } : null,
        style,
      ]}
    >
      {onToggle ? (
        <Pressable
          onPress={onToggle}
          style={styles.grab}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={collapsed ? 'Show more' : 'Show less'}
        >
          <View style={styles.grabBar} />
        </Pressable>
      ) : null}
      {children}
    </View>
  );
}

/** Joined buttons with one selected (ink fill). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  style,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.seg, style]} accessibilityRole="tablist">
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            style={[styles.segItem, i > 0 && styles.segDivider, on && { backgroundColor: colors.ink }]}
          >
            <Text style={[styles.segText, on && { color: '#fff' }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Square-cornered toggle for wrapping multi-select lists (report kinds). */
export function Chip({
  label,
  selected,
  onPress,
  color,
  icon,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  color?: string;
  icon?: ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      style={({ pressed }) => [styles.chip, selected && styles.chipSelected, pressed && { opacity: 0.8 }]}
    >
      {color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
      {icon}
      <Text style={[styles.chipText, selected && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

/** Square checkbox drawn in the list rows. */
export function CheckBox({ checked }: { checked: boolean }) {
  return <View style={[styles.box, checked && styles.boxOn]}>{checked ? <View style={styles.tick} /> : null}</View>;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  loading,
  disabled,
  icon,
  style,
}: {
  label: string;
  onPress?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost';
  loading?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const isPrimary = variant === 'primary';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        isPrimary ? styles.buttonPrimary : variant === 'secondary' ? styles.buttonSecondary : styles.buttonGhost,
        (disabled || loading) && { opacity: 0.55 },
        pressed && { opacity: 0.85 },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={isPrimary ? '#fff' : colors.brand} /> : icon}
      <Text style={[styles.buttonText, { color: isPrimary ? '#fff' : colors.brand }]}>{label}</Text>
    </Pressable>
  );
}

/** Notice with a coloured left rule. */
export function Banner({
  tone = 'info',
  children,
  style,
}: {
  tone?: 'info' | 'danger' | 'warning' | 'success';
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.banner, { backgroundColor: toneBg[tone], borderLeftColor: toneFg[tone] }, style]}>
      <Text style={{ color: colors.ink, fontSize: 14, lineHeight: 20 }}>{children}</Text>
    </View>
  );
}

/** Small uppercase status text with no fill: "UNCONFIRMED", "DETOUR". */
export function Badge({ label, color = colors.brand }: { label: string; color?: string }) {
  return <Text style={[styles.badge, { color }]}>{label.toUpperCase()}</Text>;
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <View style={styles.empty}>
      <H2 style={{ textAlign: 'center' }}>{title}</H2>
      {body ? <Muted style={{ textAlign: 'center', marginTop: space(1) }}>{body}</Muted> : null}
      {action ? <View style={{ marginTop: space(4) }}>{action}</View> : null}
    </View>
  );
}

export function Skeleton({ height = 64, style }: { height?: number; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ height, borderRadius: radius.md, backgroundColor: colors.paperDeep }, style]} />;
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: space(2) }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  block: { backgroundColor: colors.surface, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.rule },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: space(4),
    borderWidth: 1,
    borderColor: colors.rule,
  },
  label: { paddingHorizontal: space(4), paddingTop: space(4.5), paddingBottom: space(1.5) },
  head: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    paddingHorizontal: space(4),
    paddingTop: space(4.5),
    paddingBottom: space(2),
  },
  bullet: { borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.rule,
  },
  grab: { alignItems: 'center', paddingTop: space(2), paddingBottom: space(1) },
  grabBar: { width: 36, height: 4, borderRadius: 2, backgroundColor: colors.rule },
  seg: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  segItem: { flex: 1, paddingVertical: space(2.5), alignItems: 'center' },
  segDivider: { borderLeftWidth: 1, borderLeftColor: colors.rule },
  segText: { fontSize: 14, fontWeight: '600', color: colors.inkSoft },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    paddingHorizontal: space(3),
    paddingVertical: space(2),
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.rule,
  },
  chipSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.ink },
  dot: { width: 10, height: 10, borderRadius: 2 },
  box: {
    width: 18,
    height: 18,
    borderRadius: 3,
    borderWidth: 2,
    borderColor: colors.inkSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  tick: {
    width: 9,
    height: 5,
    borderLeftWidth: 2,
    borderBottomWidth: 2,
    borderColor: '#fff',
    transform: [{ rotate: '-45deg' }, { translateY: -1 }],
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space(2),
    paddingVertical: space(3.5),
    paddingHorizontal: space(4),
    borderRadius: radius.md,
  },
  buttonPrimary: { backgroundColor: colors.brand },
  buttonSecondary: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.brand },
  buttonGhost: { backgroundColor: 'transparent' },
  buttonText: { fontSize: 15, fontWeight: '700' },
  banner: { borderLeftWidth: 4, paddingHorizontal: space(3), paddingVertical: space(2.5) },
  badge: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  empty: { alignItems: 'center', justifyContent: 'center', padding: space(8) },
});
