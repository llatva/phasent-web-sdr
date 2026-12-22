export interface Theme {
  name: string;
  scheme: 'dark' | 'light';
  ui: Record<'bg' | 'surface' | 'raised' | 'line' | 'text' | 'dim' | 'accent' | 'onAccent' | 'warn', string>;
  trace: string;
  /** Waterfall colours from weakest to strongest, evenly spaced. */
  gradient: string[];
}

const dark = { surface: '#0b1016', raised: '#151d26', line: '#223040', text: '#e6edf3', dim: '#8da0b3', warn: '#ffb454' };

export const THEMES = {
  phasent: {
    name: 'Phasent',
    scheme: 'dark',
    ui: { ...dark, bg: '#020406', accent: '#10b4f4', onAccent: '#00131c' },
    trace: '#19c8f2',
    gradient: ['#010204', '#031a33', '#03457d', '#0578e0', '#05b6f2', '#26f2c0', '#f4fff9'],
  },
  light: {
    name: 'Light',
    scheme: 'light',
    ui: { bg: '#ffffff', surface: '#f3f5f7', raised: '#e4e8ec', line: '#c5cdd5', text: '#16202a', dim: '#526170', accent: '#0068b5', onAccent: '#ffffff', warn: '#a34e00' },
    trace: '#0068b5',
    gradient: ['#ffffff', '#d5e8f7', '#8fc3ea', '#3d8fd0', '#1b5aa6', '#3a2a7c', '#1b0b33'],
  },
  classic: {
    name: 'Classic blue',
    scheme: 'dark',
    ui: { ...dark, bg: '#00000f', accent: '#ffd84d', onAccent: '#1d1600' },
    trace: '#f2f2f2',
    gradient: ['#00000f', '#000060', '#0030c8', '#10a0e0', '#f0f060', '#ff8010', '#e00000', '#ffffff'],
  },
  viridis: {
    name: 'Viridis',
    scheme: 'dark',
    ui: { ...dark, bg: '#0c0312', accent: '#4ac16d', onAccent: '#02140a' },
    trace: '#a0da39',
    gradient: ['#440154', '#46327e', '#365c8d', '#277f8e', '#1fa187', '#4ac16d', '#a0da39', '#fde725'],
  },
  night: {
    name: 'Night red',
    scheme: 'dark',
    ui: { bg: '#050000', surface: '#0f0302', raised: '#1c0705', line: '#3b120d', text: '#ff7a66', dim: '#c0503f', accent: '#ff4a33', onAccent: '#150000', warn: '#ff9a5c' },
    trace: '#ff4a33',
    gradient: ['#050000', '#2a0300', '#640a02', '#a81a08', '#e53a1c', '#ff8a5c'],
  },
  contrast: {
    name: 'High contrast',
    scheme: 'dark',
    ui: { bg: '#000000', surface: '#000000', raised: '#1c1c1c', line: '#8a8a8a', text: '#ffffff', dim: '#d0d0d0', accent: '#ffe600', onAccent: '#000000', warn: '#ff9d00' },
    trace: '#ffffff',
    gradient: ['#000000', '#303030', '#808080', '#e0e0e0', '#ffffff', '#ffe600'],
  },
} as const satisfies Record<string, Theme>;

export type ThemeId = keyof typeof THEMES;

export function rgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [v >> 16, (v >> 8) & 255, v & 255];
}

export function gradientTexture(stops: readonly string[]): Uint8Array {
  const out = new Uint8Array(1024);
  const c = stops.map(rgb);
  for (let k = 0; k < 256; k++) {
    const p = (k / 255) * (c.length - 1);
    const i = Math.min(Math.floor(p), c.length - 2);
    for (let j = 0; j < 3; j++) out[4 * k + j] = Math.round(c[i][j] + (p - i) * (c[i + 1][j] - c[i][j]));
    out[4 * k + 3] = 255;
  }
  return out;
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.style.colorScheme = theme.scheme;
  for (const [k, v] of Object.entries(theme.ui)) root.style.setProperty(`--${k}`, v);
}
