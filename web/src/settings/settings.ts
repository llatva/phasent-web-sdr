import type { Mode } from '../shared/types';
import { THEMES, type ThemeId } from './themes';

export const SETTINGS_VERSION = 1;
const KEY = 'phasent-web-sdr';

export const AGC_MS = { off: 0, fast: 80, medium: 300, slow: 1000 } as const;
export type AgcSpeed = keyof typeof AGC_MS;
export const FFT_SIZES = [1024, 2048, 4096, 8192, 16384, 32768, 65536];
export const STEPS = [1, 10, 50, 100, 500, 1000, 5000, 9000, 10000];

export interface Settings {
  dialHz: number;
  mode: Mode;
  step: number;
  /** Passband edges relative to the dial, for each mode. */
  filters: Record<Mode, { lo: number; hi: number }>;
  cwPitch: number;
  agc: AgcSpeed;
  manualGainDb: number;
  volume: number;
  /** dBFS; the lowest value means off. */
  squelch: number;
  autoBalance: boolean;
  swapIq: boolean;
  eq: number[];
  outputDevice: string;
  gainDb: number;
  /** dBm at 0 dBFS with 0 dB ADC gain. */
  smeterOffset: number;
  theme: ThemeId;
  fftSize: number;
  rowsPerSecond: number;
  autoRange: boolean;
  rangeMin: number;
  rangeMax: number;
  averaging: number;
  peakHold: boolean;
  traceHeight: number;
  panelOpen: boolean;
}

export const SQUELCH_OFF = -140;

export const DEFAULTS: Settings = {
  dialHz: 14_110_000,
  mode: 'usb',
  step: 100,
  filters: {
    usb: { lo: 200, hi: 2800 },
    lsb: { lo: -2800, hi: -200 },
    cw: { lo: -250, hi: 250 },
    am: { lo: -4500, hi: 4500 },
    sam: { lo: -4500, hi: 4500 },
    nfm: { lo: -6000, hi: 6000 },
  },
  cwPitch: 700,
  agc: 'medium',
  manualGainDb: 40,
  volume: 0.5,
  squelch: SQUELCH_OFF,
  autoBalance: true,
  swapIq: false,
  eq: [0, 0, 0, 0, 0],
  outputDevice: '',
  gainDb: 0,
  smeterOffset: 0,
  theme: 'phasent',
  fftSize: 8192,
  rowsPerSecond: 30,
  autoRange: true,
  rangeMin: -120,
  rangeMax: -60,
  averaging: 0.3,
  peakHold: false,
  traceHeight: 160,
  panelOpen: true,
};

type Check<T> = (v: unknown) => v is T;
const num = (min: number, max: number): Check<number> => (v): v is number => typeof v === 'number' && v >= min && v <= max;
const bool: Check<boolean> = (v): v is boolean => typeof v === 'boolean';
const oneOf = <T>(list: readonly T[]): Check<T> => (v): v is T => list.includes(v as T);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Widest passband edge each mode's sample rate allows. */
export const EDGE_LIMIT: Record<Mode, number> = { usb: 6000, lsb: 6000, cw: 1000, am: 7500, sam: 7500, nfm: 7500 };
export const MIN_WIDTH = 50;
/** The decimators are alias-free only up to this passband width. */
export const maxWidth = (mode: Mode) => (mode === 'usb' || mode === 'lsb' ? 7000 : 2 * EDGE_LIMIT[mode]);

export function validFilter(mode: Mode, lo: number, hi: number): boolean {
  const m = EDGE_LIMIT[mode];
  return lo >= -m && hi <= m && hi - lo >= MIN_WIDTH && hi - lo <= maxWidth(mode);
}

const filters = (v: unknown): v is Settings['filters'] =>
  isObject(v) &&
  (Object.keys(DEFAULTS.filters) as Mode[]).every((m) => {
    const f = v[m];
    return isObject(f) && typeof f.lo === 'number' && typeof f.hi === 'number' && validFilter(m, f.lo, f.hi);
  });

const CHECKS: { [K in keyof Settings]: Check<Settings[K]> } = {
  dialHz: num(0, 2e9),
  mode: oneOf(Object.keys(DEFAULTS.filters) as Mode[]),
  step: oneOf(STEPS),
  filters,
  cwPitch: num(300, 1200),
  agc: oneOf(Object.keys(AGC_MS) as AgcSpeed[]),
  manualGainDb: num(0, 100),
  volume: num(0, 1),
  squelch: num(SQUELCH_OFF, 0),
  autoBalance: bool,
  swapIq: bool,
  eq: (v): v is number[] => Array.isArray(v) && v.length === 5 && v.every(num(-15, 15)),
  outputDevice: (v): v is string => typeof v === 'string' && v.length < 200,
  gainDb: num(0, 24),
  smeterOffset: num(-150, 150),
  theme: oneOf(Object.keys(THEMES) as ThemeId[]),
  fftSize: oneOf(FFT_SIZES),
  rowsPerSecond: num(5, 60),
  autoRange: bool,
  rangeMin: num(-160, 0),
  rangeMax: num(-150, 20),
  averaging: num(0.02, 1),
  peakHold: bool,
  traceHeight: num(0, 400),
  panelOpen: bool,
};

/** Checks each value; missing values take their default. */
function check(raw: Record<string, unknown>): { settings: Settings; problems: string[] } {
  const settings = structuredClone(DEFAULTS) as unknown as Record<string, unknown>;
  const problems: string[] = [];
  for (const [key, valid] of Object.entries(CHECKS)) {
    if (!(key in raw)) continue;
    if ((valid as Check<unknown>)(raw[key])) settings[key] = structuredClone(raw[key]);
    else problems.push(key);
  }
  if ((settings.rangeMax as number) - (settings.rangeMin as number) < 10) {
    problems.push('rangeMax');
    settings.rangeMin = DEFAULTS.rangeMin;
    settings.rangeMax = DEFAULTS.rangeMax;
  }
  return { settings: settings as unknown as Settings, problems };
}

export function toJson(settings: Settings): string {
  return JSON.stringify({ app: KEY, version: SETTINGS_VERSION, settings }, null, 2);
}

/** Reads an exported file. Throws a readable error instead of guessing. */
export function fromJson(text: string): Settings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!isObject(raw) || raw.app !== KEY || !isObject(raw.settings)) throw new Error('This is not a PhasentRX Web SDR settings file.');
  if (typeof raw.version !== 'number' || raw.version > SETTINGS_VERSION)
    throw new Error('The file was saved by a newer version of the app.');
  const { settings, problems } = check(raw.settings);
  if (problems.length) throw new Error(`These settings have invalid values: ${problems.join(', ')}.`);
  return settings;
}

/** Stored settings, keeping every value that is still valid. */
export function load(): Settings {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (isObject(raw) && isObject(raw.settings)) return check(raw.settings).settings;
  } catch {
    // Unreadable or blocked storage: start with defaults.
  }
  return structuredClone(DEFAULTS);
}

export function save(settings: Settings): void {
  try {
    localStorage.setItem(KEY, toJson(settings));
  } catch {
    // Storage full or blocked; the app still works for this session.
  }
}
