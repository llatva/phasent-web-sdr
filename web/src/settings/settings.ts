import { DEFAULT_ORBIT, PITCH } from '../render/camera';
import type { Region } from './bands';
import { MAX_NOTCHES, type Mode } from '../shared/types';
import { isPredefined, isTheme, type CustomThemes, type ThemeId } from './themes';

export const SETTINGS_VERSION = 1;
const KEY = 'phasent-web-sdr';

export const AGC_MS = { off: 0, fast: 80, medium: 300, slow: 1000 } as const;
export type AgcSpeed = keyof typeof AGC_MS;
export const FFT_SIZES = [1024, 2048, 4096, 8192, 16384, 32768, 65536];
export const STEPS = [1, 10, 50, 100, 500, 1000, 5000, 9000, 10000];

/** Blanker threshold as a multiple of the average level. */
export const BLANKER = { off: 0, low: 20, medium: 10, high: 5 } as const;
export type BlankerLevel = keyof typeof BLANKER;

/** Order matches `Window` in crates/dsp/src/fir.rs. The level is the highest one outside the passband. */
export const WINDOWS = {
  kaiser: 'Kaiser',
  rectangular: 'Rectangular, −21 dB',
  hann: 'Hann, −44 dB',
  hamming: 'Hamming, −52 dB',
  blackman: 'Blackman, −74 dB',
  blackmanHarris: 'Blackman-Harris, −100 dB',
} as const;
export type WindowName = keyof typeof WINDOWS;
/** Limits of the filter's transition width in Hz. */
export const TRANSITION = { min: 10, max: 3000 } as const;

export const SCOPE_VIEWS = ['constellation', 'phasor', 'eye'] as const;
export type ScopeView = (typeof SCOPE_VIEWS)[number];
/** Phase states of the carrier recovery; 0 is off. */
export type CarrierOrder = 0 | 2 | 4 | 8;
export const BAUD = {
  min: 5,
  max: 4800,
  common: [[31.25, 'PSK31'], [45.45, 'RTTY'], [50, 'RTTY, weather'], [62.5, 'PSK63'], [125, 'PSK125'], [300, 'HF packet'], [500, ''], [1200, 'VHF packet'], [2400, 'HF modems']],
} as const;

/** Decoders of data mode. `kind` as in `rx_set_digi`; `width` is a suitable passband. */
export const DATA_DECODERS = {
  psk31: { name: 'PSK31', kind: 1, baud: 31.25, shift: 0, width: 200 },
  psk63: { name: 'PSK63', kind: 1, baud: 62.5, shift: 0, width: 200 },
  rtty45: { name: 'RTTY 45, shift 170', kind: 2, baud: 45.45, shift: 170, width: 400 },
  rtty50: { name: 'RTTY 50, shift 450', kind: 2, baud: 50, shift: 450, width: 700 },
  off: { name: 'Off', kind: 0, baud: 1, shift: 0, width: 400 },
} as const;
export type DataDecoder = keyof typeof DATA_DECODERS;

/** A notch set by hand, at a fixed radio frequency. */
export interface ManualNotch {
  hz: number;
  /** Hz between the points 3 dB down. */
  width: number;
}
export const NOTCH_WIDTHS = [20, 50, 100, 200, 400] as const;

/** What one-sided synchronous AM keeps beyond the carrier, which it needs for locking. */
export const SAM_KEEP = 100;

export interface Bookmark {
  id: string;
  name: string;
  hz: number;
  mode: Mode;
  lo: number;
  hi: number;
}

export interface Settings {
  dialHz: number;
  mode: Mode;
  step: number;
  /** Passband edges relative to the dial, for each mode. */
  filters: Record<Mode, { lo: number; hi: number }>;
  filterWindow: WindowName;
  /** Stopband attenuation of the Kaiser window in dB. */
  filterStopDb: number;
  /** Hz from passband to stopband; 0 is automatic. */
  filterTransition: number;
  cwPitch: number;
  cwDecode: boolean;
  dataDecoder: DataDecoder;
  /** RTTY with mark and space exchanged. */
  dataReverse: boolean;
  /** Tune a click to the signal itself where the mode has a definite centre. */
  snap: boolean;
  agc: AgcSpeed;
  manualGainDb: number;
  volume: number;
  /** dBFS; the lowest value means off. */
  squelch: number;
  autoBalance: boolean;
  balanceGainDb: number;
  /** Degrees. */
  balancePhase: number;
  /** Error of the radio's oscillator in millionths; positive if it runs fast. */
  correctionPpm: number;
  /** Where the user last was on each band. */
  bandMemory: Record<string, BandMemory>;
  swapIq: boolean;
  eq: number[];
  blanker: BlankerLevel;
  /** Noise reduction in dB; 0 is off. */
  reductionDb: number;
  notch: boolean;
  notches: ManualNotch[];
  outputDevice: string;
  gainDb: number;
  radio: RadioKind;
  /** Name of the audio input, which unlike its id is the same in every browser. */
  customInput: string;
  /** 0: whatever the browser offers. */
  customRate: number;
  customControl: RadioControl;
  /** Centre of the I/Q signal when nothing reports it. */
  customCentreHz: number;
  customBaud: number;
  /** Dial minus local oscillator, for a radio with CAT. */
  customOffsetHz: number;
  /** dBm at 0 dBFS with 0 dB ADC gain. */
  smeterOffset: number;
  recordBits: 16 | 24;
  /** The spectrum's history as a landscape, and the direction it is seen from in degrees. */
  view3d: boolean;
  orbitYaw: number;
  orbitPitch: number;
  /** Short guide to the controls, shown in the 3D view until it is closed. */
  hint3d: boolean;
  scopeOpen: boolean;
  /** Times beside the waterfall. */
  timeScale: boolean;
  /** Measure the signal under a resting pointer. */
  measure: boolean;
  scopeView: ScopeView;
  scopeBaud: number;
  scopeCarrier: CarrierOrder;
  /** What the eye and the symbol timing use: level and phase, or frequency. */
  scopeSignal: 'iq' | 'fm';
  bookmarks: Bookmark[];
  bandRegion: Region;
  theme: ThemeId;
  customThemes: CustomThemes;
  fftSize: number;
  rowsPerSecond: number;
  autoRange: boolean;
  rangeMin: number;
  rangeMax: number;
  averaging: number;
  peakHold: boolean;
  /** Spectrum height as a share of spectrum and waterfall together. Null: chosen by the app. */
  traceShare: number | null;
  /** Left panel: receiving. Right panel: look and feel, and the app itself. */
  leftOpen: boolean;
  rightOpen: boolean;
  /** Panel widths in CSS pixels. */
  leftWidth: number;
  rightWidth: number;
  openSections: SectionTitle[];
}

export interface BandMemory {
  hz: number;
  mode: Mode;
}

export type RadioKind = 'phasent' | 'custom';
export type RadioControl = 'none' | 'cat';
export const INPUT_RATES = [0, 44_100, 48_000, 96_000, 192_000] as const;
export const BAUD_RATES = [4800, 9600, 19_200, 38_400, 57_600, 115_200] as const;

export const PANEL_WIDTH = { min: 240, max: 600 } as const;

export const SECTIONS = ['Filter', 'Filter design', 'Audio', 'Noise', 'Radio', 'Bookmarks', 'Record', 'Display', 'Theme', 'Settings file', 'Diagnostics'] as const;
export type SectionTitle = (typeof SECTIONS)[number];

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
    data: { lo: -100, hi: 100 },
  },
  filterWindow: 'kaiser',
  filterStopDb: 80,
  filterTransition: 0,
  cwPitch: 700,
  cwDecode: true,
  dataDecoder: 'psk31',
  dataReverse: false,
  snap: true,
  agc: 'medium',
  manualGainDb: 40,
  volume: 0.5,
  squelch: SQUELCH_OFF,
  autoBalance: true,
  balanceGainDb: 0,
  balancePhase: 0,
  correctionPpm: 0,
  bandMemory: {},
  swapIq: false,
  eq: [0, 0, 0, 0, 0],
  blanker: 'off',
  reductionDb: 0,
  notch: false,
  notches: [],
  outputDevice: '',
  gainDb: 0,
  radio: 'phasent',
  customInput: '',
  customRate: 0,
  customControl: 'none',
  customCentreHz: 7_050_000,
  customBaud: 38_400,
  customOffsetHz: 0,
  smeterOffset: 0,
  recordBits: 16,
  view3d: false,
  orbitYaw: DEFAULT_ORBIT.yaw,
  orbitPitch: DEFAULT_ORBIT.pitch,
  hint3d: true,
  scopeOpen: false,
  timeScale: true,
  measure: true,
  scopeView: 'constellation',
  scopeBaud: 31.25,
  scopeCarrier: 2,
  scopeSignal: 'iq',
  bookmarks: [],
  bandRegion: 1,
  theme: 'phasent',
  customThemes: {},
  fftSize: 8192,
  rowsPerSecond: 30,
  autoRange: true,
  rangeMin: -120,
  rangeMax: -60,
  averaging: 0.3,
  peakHold: false,
  traceShare: null,
  leftOpen: true,
  rightOpen: true,
  leftWidth: 280,
  rightWidth: 280,
  openSections: ['Filter', 'Audio', 'Noise', 'Display', 'Theme'],
};

type Check<T> = (v: unknown) => v is T;
const num = (min: number, max: number): Check<number> => (v): v is number => typeof v === 'number' && v >= min && v <= max;
const bool: Check<boolean> = (v): v is boolean => typeof v === 'boolean';
const oneOf = <T>(list: readonly T[]): Check<T> => (v): v is T => list.includes(v as T);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Widest passband edge each mode's sample rate allows. */
export const EDGE_LIMIT: Record<Mode, number> = { usb: 6000, lsb: 6000, cw: 1000, am: 7500, sam: 7500, nfm: 7500, data: 1000 };
/** Widths to choose with one click. One of each mode's is the default. */
export function filterPresets(mode: Mode): { name: string; lo: number; hi: number }[] {
  const around = (hz: number, name: string) => ({ name, lo: -hz / 2, hi: hz / 2 });
  switch (mode) {
    case 'usb':
    case 'lsb': {
      const usb = [['1.8k', 400, 2200], ['2.2k', 300, 2500], ['2.6k', 200, 2800], ['3.5k', 100, 3600]] as const;
      return usb.map(([name, lo, hi]) => (mode === 'usb' ? { name, lo, hi } : { name, lo: -hi, hi: -lo }));
    }
    case 'cw':
      return [around(100, '100'), around(250, '250'), around(500, '500')];
    case 'data':
      return [around(200, '200'), around(400, '400'), around(700, '700')];
    case 'nfm':
      return [around(8000, '8k'), around(12_000, '12k'), around(15_000, '15k')];
    default:
      return [around(6000, '6k'), around(9000, '9k'), around(12_000, '12k'), around(15_000, '15k')];
  }
}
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

const bookmarks = (v: unknown): v is Bookmark[] =>
  Array.isArray(v) &&
  v.length <= 2000 &&
  new Set(v.map((b) => b?.id)).size === v.length &&
  v.every(
    (b) =>
      isObject(b) &&
      typeof b.id === 'string' &&
      typeof b.name === 'string' &&
      b.name.length <= 100 &&
      num(0, 2e9)(b.hz) &&
      oneOf(Object.keys(DEFAULTS.filters))(b.mode) &&
      typeof b.lo === 'number' &&
      typeof b.hi === 'number' &&
      validFilter(b.mode as Mode, b.lo, b.hi),
  );

const CHECKS: { [K in keyof Settings]: Check<Settings[K]> } = {
  dialHz: num(0, 2e9),
  mode: oneOf(Object.keys(DEFAULTS.filters) as Mode[]),
  step: oneOf(STEPS),
  filters,
  filterWindow: oneOf(Object.keys(WINDOWS) as WindowName[]),
  filterStopDb: num(30, 100),
  filterTransition: (v): v is number => v === 0 || num(TRANSITION.min, TRANSITION.max)(v),
  cwPitch: num(300, 1200),
  cwDecode: bool,
  dataDecoder: oneOf(Object.keys(DATA_DECODERS) as DataDecoder[]),
  dataReverse: bool,
  snap: bool,
  agc: oneOf(Object.keys(AGC_MS) as AgcSpeed[]),
  manualGainDb: num(0, 100),
  volume: num(0, 1),
  squelch: num(SQUELCH_OFF, 0),
  autoBalance: bool,
  balanceGainDb: num(-3, 3),
  balancePhase: num(-15, 15),
  correctionPpm: num(-500, 500),
  bandMemory: (v): v is Record<string, BandMemory> =>
    isObject(v) && Object.values(v).every((m) => isObject(m) && num(0, 2e9)(m.hz) && oneOf(Object.keys(DEFAULTS.filters))(m.mode as string)),
  swapIq: bool,
  eq: (v): v is number[] => Array.isArray(v) && v.length === 5 && v.every(num(-15, 15)),
  blanker: oneOf(Object.keys(BLANKER) as BlankerLevel[]),
  reductionDb: num(0, 30),
  notch: bool,
  notches: (v): v is ManualNotch[] => Array.isArray(v) && v.length <= MAX_NOTCHES && v.every((n) => isObject(n) && num(0, 2e9)(n.hz) && oneOf(NOTCH_WIDTHS as readonly number[])(n.width as number)),
  outputDevice: (v): v is string => typeof v === 'string' && v.length < 200,
  gainDb: num(0, 24),
  radio: oneOf(['phasent', 'custom'] as const),
  customInput: (v): v is string => typeof v === 'string' && v.length < 200,
  customRate: oneOf(INPUT_RATES as readonly number[]),
  customControl: oneOf(['none', 'cat'] as const),
  customCentreHz: num(1, 2e9),
  customBaud: oneOf(BAUD_RATES as readonly number[]),
  customOffsetHz: num(-100_000, 100_000),
  smeterOffset: num(-150, 150),
  recordBits: oneOf([16, 24] as const),
  view3d: bool,
  orbitYaw: num(-180, 180),
  orbitPitch: num(PITCH.min, PITCH.max),
  hint3d: bool,
  scopeOpen: bool,
  timeScale: bool,
  measure: bool,
  scopeView: oneOf(SCOPE_VIEWS),
  scopeBaud: num(BAUD.min, BAUD.max),
  scopeCarrier: oneOf([0, 2, 4, 8] as const),
  scopeSignal: oneOf(['iq', 'fm'] as const),
  bookmarks,
  bandRegion: oneOf([0, 1, 2, 3] as const),
  theme: (v): v is string => typeof v === 'string',
  customThemes: (v): v is CustomThemes => isObject(v) && Object.entries(v).every(([id, t]) => !isPredefined(id) && isTheme(t)),
  fftSize: oneOf(FFT_SIZES),
  rowsPerSecond: num(5, 60),
  autoRange: bool,
  rangeMin: num(-160, 0),
  rangeMax: num(-150, 20),
  averaging: num(0.02, 1),
  peakHold: bool,
  traceShare: (v): v is number | null => v === null || num(0, 1)(v),
  leftOpen: bool,
  rightOpen: bool,
  leftWidth: num(PANEL_WIDTH.min, PANEL_WIDTH.max),
  rightWidth: num(PANEL_WIDTH.min, PANEL_WIDTH.max),
  openSections: (v): v is SectionTitle[] => Array.isArray(v) && new Set(v).size === v.length && v.every(oneOf(SECTIONS)),
};

/** Checks each value; missing values take their default. */
function check(raw: Record<string, unknown>): { settings: Settings; problems: string[] } {
  const settings = structuredClone(DEFAULTS) as unknown as Record<string, unknown>;
  const problems: string[] = [];
  // Before the panel was split in two, one setting covered both.
  if (raw.panelOpen === false) raw = { leftOpen: false, rightOpen: false, ...raw };
  // Modes added later take their default filter.
  if (isObject(raw.filters)) raw = { ...raw, filters: { ...DEFAULTS.filters, ...raw.filters } };
  // It was a height in pixels before; only hiding the spectrum carries over.
  if (raw.traceHeight === 0) raw = { traceShare: 0, ...raw };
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
  if (!isPredefined(settings.theme as string) && !Object.hasOwn(settings.customThemes as object, settings.theme as string)) {
    problems.push('theme');
    settings.theme = DEFAULTS.theme;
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
