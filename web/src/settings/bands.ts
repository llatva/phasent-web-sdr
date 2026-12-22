/**
 * Amateur bands in Hz for the three ITU regions, from 160 m to 4 m. National
 * rules differ, especially on 160, 80, 60, 6 and 4 m: these are orientation
 * marks, not permission to transmit.
 */
export interface Band {
  name: string;
  lo: number;
  hi: number;
}

type Edges = [number, number];
const band = (name: string, r1: Edges | null, r2: Edges | null = r1, r3: Edges | null = r1) => ({ name, regions: [r1, r2, r3] });

const TABLE = [
  band('160 m', [1810, 2000], [1800, 2000], [1800, 2000]),
  band('80 m', [3500, 3800], [3500, 4000], [3500, 3900]),
  band('60 m', [5351.5, 5366.5]),
  band('40 m', [7000, 7200], [7000, 7300], [7000, 7200]),
  band('30 m', [10100, 10150]),
  band('20 m', [14000, 14350]),
  band('17 m', [18068, 18168]),
  band('15 m', [21000, 21450]),
  band('12 m', [24890, 24990]),
  band('10 m', [28000, 29700]),
  band('6 m', [50000, 52000], [50000, 54000], [50000, 54000]),
  band('4 m', [70000, 70500], null, null),
];

export type Region = 0 | 1 | 2 | 3;

/** Bands overlapping a range; region 0 means none. */
export function bandsIn(region: Region, f0: number, f1: number): Band[] {
  if (region === 0) return [];
  return TABLE.flatMap(({ name, regions }) => {
    const e = regions[region - 1];
    return e && e[1] * 1000 > f0 && e[0] * 1000 < f1 ? [{ name, lo: e[0] * 1000, hi: e[1] * 1000 }] : [];
  });
}
