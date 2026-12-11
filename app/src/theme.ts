// Single source of truth for the look. Direction: Metrobus wayfinding signage.
// Flat surfaces, 1px rules, square line bullets, tabular numbers. No soft shadows, no pills.
export const colors = {
  paper: '#F4F2EC', // app background
  paperDeep: '#E8E5DC', // skeletons, pressed rows, empty map
  surface: '#FFFFFF', // blocks, sheets, tab bar
  tint: '#E3EEE6', // selected rows, success notice
  brand: '#1E5A3A', // primary buttons, active tab, links
  brandSoft: '#6FA383', // secondary accents on the map
  ink: '#16201B', // body text and the signage bar
  inkSoft: '#4A5650', // secondary text
  rule: '#D9D5CA', // 1px dividers
  danger: '#C0392B', // HIGH incidents only
  warning: '#C7811A', // MEDIUM incidents only
  info: '#3F6E96',
} as const;

export const severityColor: Record<string, string> = {
  high: colors.danger,
  medium: colors.warning,
  low: colors.info,
};

/** Notice backgrounds, paired with a left rule in the tone colour. */
export const toneBg = {
  info: '#E3EBF2',
  danger: '#F7E2DD',
  warning: '#FBF1DE',
  success: colors.tint,
} as const;
export const toneFg = {
  info: colors.info,
  danger: colors.danger,
  warning: colors.warning,
  success: colors.brand,
} as const;

export const radius = { sm: 3, md: 4, lg: 6, pill: 4 } as const;
export const space = (n: number) => n * 4;

export const type = {
  title: { fontSize: 24, fontWeight: '800' as const, letterSpacing: -0.5, color: colors.ink },
  h2: { fontSize: 17, fontWeight: '700' as const, color: colors.ink },
  body: { fontSize: 15, color: colors.ink },
  small: { fontSize: 13, color: colors.inkSoft },
  tiny: { fontSize: 11, color: colors.inkSoft },
  /** Uppercase section label, e.g. "INTERESTS". */
  label: { fontSize: 11, fontWeight: '800' as const, letterSpacing: 0.6, color: colors.inkSoft, textTransform: 'uppercase' as const },
};

/** Tabular figures so times and counts line up. */
export const num = { fontVariant: ['tabular-nums' as const] };

// Islamabad/Rawalpindi
export const TWIN_CITIES = {
  center: { lat: 33.6525, lng: 73.0551 },
  bounds: { south: 33.45, west: 72.8, north: 33.8, east: 73.3 },
};
