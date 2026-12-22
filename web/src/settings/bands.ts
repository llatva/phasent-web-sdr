import type { Mode } from '../shared/types';

/**
 * Amateur bands in Hz for the three ITU regions, from 160 m to 4 m. National
 * rules differ, especially on 160, 80, 60, 6 and 4 m: these are orientation
 * marks, not permission to transmit.
 */
export interface Band {
  name: string;
  lo: number;
  hi: number;
  /** Where to start on the first visit. */
  start: { hz: number; mode: Mode };
}

type Edges = [number, number];
const band = (name: string, khz: number, mode: Mode, r1: Edges | null, r2: Edges | null = r1, r3: Edges | null = r1) => ({ name, start: { hz: khz * 1000, mode }, regions: [r1, r2, r3] });

const TABLE = [
  band('160 m', 1840, 'lsb', [1810, 2000], [1800, 2000], [1800, 2000]),
  band('80 m', 3700, 'lsb', [3500, 3800], [3500, 4000], [3500, 3900]),
  band('60 m', 5354, 'usb', [5351.5, 5366.5]),
  band('40 m', 7100, 'lsb', [7000, 7200], [7000, 7300], [7000, 7200]),
  band('30 m', 10120, 'cw', [10100, 10150]),
  band('20 m', 14200, 'usb', [14000, 14350]),
  band('17 m', 18130, 'usb', [18068, 18168]),
  band('15 m', 21250, 'usb', [21000, 21450]),
  band('12 m', 24950, 'usb', [24890, 24990]),
  band('10 m', 28500, 'usb', [28000, 29700]),
  band('6 m', 50150, 'usb', [50000, 52000], [50000, 54000], [50000, 54000]),
  band('4 m', 70200, 'usb', [70000, 70500], null, null),
];

export type Region = 0 | 1 | 2 | 3;

/** The usual short name in MHz: 1.8, 3.5, 7, 14, 50. */
export const bandMhz = (b: Band) => String(b.lo < 4e6 ? Math.floor(b.lo / 1e5) / 10 : Math.floor(b.lo / 1e6));

/** Bands overlapping a range; region 0 means none. */
export function bandsIn(region: Region, f0: number, f1: number): Band[] {
  if (region === 0) return [];
  return TABLE.flatMap(({ name, start, regions }) => {
    const e = regions[region - 1];
    return e && e[1] * 1000 > f0 && e[0] * 1000 < f1 ? [{ name, start, lo: e[0] * 1000, hi: e[1] * 1000 }] : [];
  });
}
