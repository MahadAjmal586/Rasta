import { colors } from '../theme';
import type { TransitLine } from '../types';

/** How the map groups lines: one tab per line people know (Red, Orange…), then the feeder and Pindi e-buses. */
export type Family = { key: string; label: string; letter: string; color: string; lines: TransitLine[] };

const NAMED: Record<string, { label: string; letter: string }> = {
  red: { label: 'Red', letter: 'R' },
  orange: { label: 'Orange', letter: 'O' },
  green: { label: 'Green', letter: 'G' },
  blue: { label: 'Blue', letter: 'B' },
};
const GROUPS: Record<string, { label: string; letter: string; color: string }> = {
  feeder: { label: 'Feeders', letter: 'F', color: colors.brandSoft },
  rwp: { label: 'Pindi e-bus', letter: 'E', color: '#0097A7' },
};
const ORDER = ['red', 'orange', 'green', 'blue', 'feeder', 'rwp'];

export function familyKey(l: Pick<TransitLine, 'id'>): string {
  const base = l.id.split('-')[0];
  if (base in NAMED) return base;
  return l.id.startsWith('rwp-') ? 'rwp' : 'feeder';
}

/** Letter in the square line bullet: R, O, G, B for the named lines, F for feeders, E for Pindi e-buses. */
export function lineLetter(l: Pick<TransitLine, 'id'>): string {
  const k = familyKey(l);
  return NAMED[k]?.letter ?? GROUPS[k]?.letter ?? 'E';
}

/** "Orange O-4", "Red Line", "FR-8A" (from the server; falls back to the long name). */
export const lineLabel = (l: Pick<TransitLine, 'short_name' | 'name'>) => l.short_name || l.name.split(' (')[0];

/** The two ends of a route, e.g. "N-5 → New Islamabad Airport", from "Orange Line Route 04: N-5–New Islamabad Airport". */
/** The two terminals in a line name like "Feeder FR-8C: PIMS–Tramri (via Faizabad)", or null if it has none. */
export function lineTermini(name: string): [string, string] | null {
  // "Route 04: N-5–New Islamabad Airport" / "FR-11: Golra Mor–Noon (I-16)" / "Red Line Metrobus (Saddar–Pak Secretariat)"
  const colon = name.lastIndexOf(':');
  const body =
    colon >= 0
      ? name.slice(colon + 1).replace(/\s*\([^()]*\)\s*$/, '')
      : (name.match(/\(([^()]+)\)\s*$/)?.[1] ?? '');
  // En dashes separate stops; plain hyphens are part of names like N-5 or G-10.
  const parts = body.split('–').map((p) => p.trim()).filter(Boolean);
  return parts.length >= 2 ? [parts[0], parts[parts.length - 1]] : null;
}

export function lineEnds(l: Pick<TransitLine, 'name'>): string {
  const t = lineTermini(l.name);
  return t ? `${t[0]} → ${t[1]}` : l.name.replace(/^[^:]*:\s*/, '');
}

/** "Every 10 min · Rs 90 · 24 h" with whatever the line data has. */
export function lineMeta(l: TransitLine): string {
  const parts = [
    l.headway_min ? `every ${l.headway_min} min` : null,
    l.fare_pkr ? `Rs ${l.fare_pkr}` : null,
    l.hours && /24/.test(l.hours) ? '24 h' : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'check operator';
}

export function families(lines: TransitLine[]): Family[] {
  const by = new Map<string, TransitLine[]>();
  for (const l of lines) {
    const k = familyKey(l);
    by.set(k, [...(by.get(k) ?? []), l]);
  }
  return ORDER.filter((k) => by.has(k)).map((k) => {
    const ls = by.get(k)!.sort((a, b) => (a.ref ?? a.id).localeCompare(b.ref ?? b.id, undefined, { numeric: true }));
    const named = NAMED[k];
    return {
      key: k,
      label: named?.label ?? GROUPS[k].label,
      letter: named?.letter ?? GROUPS[k].letter,
      color: named ? ls[0].color : GROUPS[k].color,
      lines: ls,
    };
  });
}
