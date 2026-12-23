export interface Theme {
  name: string;
  scheme: 'dark' | 'light';
  /** `retro` is a terminal font with square corners. Missing means normal. */
  font?: 'normal' | 'retro';
  ui: Record<'bg' | 'surface' | 'raised' | 'line' | 'text' | 'dim' | 'accent' | 'onAccent' | 'warn', string>;
  trace: string;
  /** Waterfall colours from weakest to strongest, evenly spaced. */
  gradient: string[];
}

const dark = { surface: '#0b1016', raised: '#151d26', line: '#223040', text: '#e6edf3', dim: '#8da0b3', warn: '#ffb454' };

/** The familiar SDR waterfall: blue noise, yellow and red signals. */
const CLASSIC = ['#00000f', '#000060', '#0030c8', '#10a0e0', '#f0f060', '#ff8010', '#e00000', '#ffffff'];
const highContrast = { bg: '#000000', surface: '#000000', raised: '#1c1c1c', line: '#8a8a8a', text: '#ffffff', dim: '#d0d0d0', onAccent: '#000000' };

export const THEMES = {
  phasent: {
    name: 'Phasent',
    scheme: 'dark',
    ui: { ...dark, bg: '#020406', accent: '#10b4f4', onAccent: '#00131c' },
    trace: '#19c8f2',
    gradient: ['#010204', '#031a33', '#03457d', '#0578e0', '#05b6f2', '#26f2c0', '#f4fff9'],
  },
  purple: {
    name: 'Purple',
    scheme: 'dark',
    ui: { bg: '#040206', surface: '#100b16', raised: '#1d1526', line: '#342642', text: '#eee8f4', dim: '#a996ba', warn: '#ffb454', accent: '#b770f5', onAccent: '#14001f' },
    trace: '#c585ff',
    gradient: ['#030104', '#1d0933', '#44107c', '#7a1fd8', '#ac4cf0', '#ec86e4', '#fdf5ff'],
  },
  light: {
    name: 'Light',
    scheme: 'light',
    ui: { bg: '#ffffff', surface: '#eceff3', raised: '#ffffff', line: '#74808d', text: '#05090d', dim: '#36434f', accent: '#004fa3', onAccent: '#ffffff', warn: '#8f3300' },
    trace: '#003f8a',
    gradient: CLASSIC,
  },
  classic: {
    name: 'Classic blue',
    scheme: 'dark',
    ui: { ...dark, bg: '#00000f', accent: '#4d94ff', onAccent: '#00091a' },
    trace: '#f2f2f2',
    gradient: CLASSIC,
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
    ui: { bg: '#050000', surface: '#0f0302', raised: '#1c0705', line: '#3b120d', text: '#ff7a66', dim: '#cc5847', accent: '#ff4a33', onAccent: '#150000', warn: '#ff9a5c' },
    trace: '#ff4a33',
    gradient: ['#050000', '#2a0300', '#640a02', '#a81a08', '#e53a1c', '#ff8a5c'],
  },
  contrast: {
    name: 'Contrast yellow',
    scheme: 'dark',
    ui: { ...highContrast, accent: '#ffe600', warn: '#ff9d00' },
    trace: '#ffffff',
    gradient: ['#000000', '#303030', '#808080', '#e0e0e0', '#ffffff', '#ffe600'],
  },
  contrastOrange: {
    name: 'Contrast orange',
    scheme: 'dark',
    ui: { ...highContrast, accent: '#ff8c00', warn: '#ffe600' },
    trace: '#ff8c00',
    gradient: ['#000000', '#331800', '#8a4200', '#ff8c00', '#ffd08a', '#ffffff'],
  },
  contrastGreen: {
    name: 'Contrast green',
    scheme: 'dark',
    ui: { ...highContrast, accent: '#39ff14', warn: '#ffb000' },
    trace: '#39ff14',
    gradient: ['#000000', '#052b08', '#0b7514', '#39ff14', '#c4ffb5', '#ffffff'],
  },
  retro: {
    name: 'Retro terminal',
    scheme: 'dark',
    font: 'retro',
    ui: { bg: '#010802', surface: '#04120a', raised: '#0b2614', line: '#246b3c', text: '#8dffab', dim: '#55cc7c', accent: '#33ff66', onAccent: '#001a08', warn: '#ffb000' },
    trace: '#33ff66',
    gradient: ['#010802', '#04260e', '#0a5a24', '#18a843', '#4dff80', '#e6ffec'],
  },
  retroColor: {
    name: 'Retro color',
    scheme: 'dark',
    font: 'retro',
    ui: { bg: '#0a0806', surface: '#16110c', raised: '#261e15', line: '#5f4c37', text: '#f5e6c8', dim: '#c4ad88', accent: '#ffb347', onAccent: '#1d1000', warn: '#ff8266' },
    trace: '#7fd6c2',
    // The classic colours as an old, slightly yellowed screen shows them.
    gradient: ['#0a0810', '#14104f', '#1c3ca8', '#2a98b8', '#e8d86a', '#f08a28', '#cc2a1a', '#fff0d0'],
  },
  retroBlack: {
    name: 'Retro black',
    scheme: 'dark',
    font: 'retro',
    ui: { ...highContrast, accent: '#ffffff', warn: '#ffffff' },
    trace: '#ffffff',
    gradient: ['#000000', '#1c1c1c', '#5a5a5a', '#b4b4b4', '#ffffff'],
  },
} as const satisfies Record<string, Theme>;

/** A predefined name, or a key of `customThemes`. */
export type ThemeId = string;
export type CustomThemes = Record<string, Theme>;

export const isPredefined = (id: string): id is keyof typeof THEMES => Object.hasOwn(THEMES, id);

export function findTheme(id: string, custom: CustomThemes): Theme {
  return isPredefined(id) ? THEMES[id] : (custom[id] ?? THEMES.phasent);
}

const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
export const GRADIENT_STOPS = { min: 2, max: 12 } as const;

export function isTheme(v: unknown): v is Theme {
  if (typeof v !== 'object' || v === null) return false;
  const t = v as Record<string, any>;
  return (
    typeof t.name === 'string' && t.name.trim().length > 0 && t.name.length <= 60 &&
    (t.scheme === 'dark' || t.scheme === 'light') &&
    (t.font === undefined || t.font === 'normal' || t.font === 'retro') &&
    typeof t.ui === 'object' && t.ui !== null &&
    Object.keys(THEMES.phasent.ui).every((k) => isColour(t.ui[k])) &&
    isColour(t.trace) &&
    Array.isArray(t.gradient) && t.gradient.length >= GRADIENT_STOPS.min && t.gradient.length <= GRADIENT_STOPS.max && t.gradient.every(isColour)
  );
}

export const themeToJson = (theme: Theme) => JSON.stringify({ app: 'phasent-web-sdr', version: 1, theme }, null, 2);

export function themeFromJson(text: string): Theme {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (raw?.app !== 'phasent-web-sdr' || !raw.theme) throw new Error('This is not a PhasentRX Web SDR theme file.');
  if (!isTheme(raw.theme)) throw new Error('The theme has missing or invalid values.');
  // Copy known fields only, so that nothing else ends up in the settings.
  const { name, scheme, font, ui, trace, gradient } = raw.theme as Theme;
  const known = Object.keys(THEMES.phasent.ui) as (keyof Theme['ui'])[];
  return { name, scheme, ...(font && { font }), trace, gradient: [...gradient], ui: Object.fromEntries(known.map((k) => [k, ui[k]])) as Theme['ui'] };
}

/** WCAG contrast ratio, 1 to 21. Normal text needs 4.5. */
export function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = rgb(c).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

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
  root.dataset.font = theme.font ?? 'normal';
  for (const [k, v] of Object.entries(theme.ui)) root.style.setProperty(`--${k}`, v);
}

/** Colours for lines over the waterfall, which can be dark in a light theme. */
export function waterfallMarks(t: Theme): { dial: string; plain: string } {
  // The second colour is roughly that of the background noise.
  const noise = t.gradient[1];
  const plain = contrast('#ffffff', noise) >= contrast('#000000', noise) ? '#ffffff' : '#000000';
  return { plain, dial: contrast(t.ui.accent, noise) >= 3 ? t.ui.accent : plain };
}
