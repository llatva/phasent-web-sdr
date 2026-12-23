import type { Ring } from './ring';

export type Mode = 'usb' | 'lsb' | 'cw' | 'am' | 'sam' | 'nfm';
/** Order matches `Mode` in crates/dsp/src/receiver.rs. */
export const MODES: readonly Mode[] = ['usb', 'lsb', 'cw', 'am', 'sam', 'nfm'];

/** Slots of the shared Float64Array that workers and worklets report into. */
export const Stat = {
  /** Set by the main thread: frequency at the centre of the I/Q stream. */
  CentreHz: 0,
  LevelDbfs: 1,
  Flags: 2,
  DspLoad: 3,
  AudioFillMs: 4,
  Underruns: 5,
  LostFrames: 6,
  InputRate: 7,
  RowMs: 8,
  Fps: 9,
  RangeMin: 10,
  RangeMax: 11,
  Trim: 12,
  SourceGaps: 13,
  /** I/Q correction in use, for the waterfall. A gain of 0 means none yet. */
  BalanceGain: 14,
  BalancePhase: 15,
  /** Signal view: carrier in Hz from the middle of the passband, and how well it is held, 0 to 1. */
  ScopeCarrier: 16,
  ScopeLock: 17,
  COUNT: 18,
} as const;

/** Values per frame of the signal-view ring; see crates/dsp/src/scope.rs. */
export const SCOPE_ROW = 6;

/** The channel filter apart from its edges. `window` is an index in the order of `Window` in crates/dsp/src/fir.rs. */
export interface FilterShape {
  window: number;
  stopDb: number;
  /** Hz; 0 = automatic. */
  transition: number;
}

export interface FilterDesign extends FilterShape {
  rate: number;
  mode: Mode;
  width: number;
}

export interface FilterResponse {
  taps: number;
  /** Sample rate of the filter. */
  rate: number;
  /** Gain from the middle of the passband to `span` Hz away. */
  db: Float32Array;
  span: number;
}

export interface DspParams {
  /** Dial minus stream centre. */
  offset: number;
  mode: Mode;
  lo: number;
  hi: number;
  pitch: number;
  agcMs: number;
  manualDb: number;
  volume: number;
  squelchDbfs: number;
  autoBalance: boolean;
  /** Fixed I/Q correction, used without the automatic one. */
  balanceGainDb: number;
  balancePhase: number;
  eq: number[];
  /** Noise blanker threshold, 0 = off. */
  blank: number;
  /** Noise reduction in dB, 0 = off. */
  reductionDb: number;
  notch: boolean;
  /** Decode Morse to text; only works in CW. */
  cwDecode: boolean;
  shape: FilterShape;
  /** Signal view, or undefined while it is closed. */
  scope: { baud: number; order: number; fsk: boolean } | undefined;
}

export type DspMessage =
  | { type: 'start'; module: WebAssembly.Module; iq: Ring; audio: Ring; scope: Ring; stats: SharedArrayBuffer; rate: number; outRate: number; params: DspParams }
  | { type: 'params'; params: DspParams }
  | { type: 'stop' };

/** DSP worker to main thread: newly decoded Morse, and the speed or 0. */
export interface CwEvent {
  text: string;
  wpm: number;
}

export interface RenderConfig {
  fftSize: number;
  rowsPerSecond: number;
  autoRange: boolean;
  min: number;
  max: number;
  averaging: number;
  peakHold: boolean;
  /** Heights in CSS pixels. */
  traceHeight: number;
  scaleHeight: number;
  /** 256 RGBA entries. */
  gradient: Uint8Array;
  background: [number, number, number];
  /** Where the waterfall has no data. */
  waterfallBackground: [number, number, number];
  trace: [number, number, number];
}

/** Headroom of the trace and the 3D view above the waterfall's range, so that peaks stay visible. */
export const HEADROOM_DB = 10;

/** The 3D view: where to look from, and what to mark on the surface. Frequencies in Hz. */
export interface Scene3d {
  /** Column-major, from the box to clip coordinates. */
  matrix: number[];
  box: { x: number; y: number; z: number };
  passband: [number, number];
  dial: number;
  /** Frequency under the pointer, and the carrier of the signal view. */
  hover: number | null;
  carrier: number | null;
  dialColour: [number, number, number];
  plainColour: [number, number, number];
}

export type RenderMessage =
  | { type: 'init'; canvas: OffscreenCanvas; module: WebAssembly.Module; stats: SharedArrayBuffer }
  | { type: 'source'; iq: Ring; rate: number }
  | { type: 'config'; config: RenderConfig }
  | { type: 'size'; width: number; height: number; dpr: number }
  | { type: 'view'; f0: number; f1: number }
  | { type: 'scene3d'; scene: Scene3d | null };

export type SourceMessage =
  | { type: 'generator'; iq: Ring; stats: SharedArrayBuffer; rate: number }
  | { type: 'file'; iq: Ring; stats: SharedArrayBuffer; file: File; info: WavInfo; swap: boolean }
  | { type: 'webusb'; iq: Ring; stats: SharedArrayBuffer; serialNumber: string | undefined; rate: number; swap: boolean }
  | { type: 'stop' };

/** Source worker to main thread. */
export type SourceEvent = { type: 'error'; message: string } | { type: 'centre'; hz: number };

export interface WavInfo {
  rate: number;
  bits: 16 | 24 | 32;
  float: boolean;
  dataStart: number;
  frames: number;
  /** From the `auxi` chunk of SDR recordings. */
  centreHz?: number;
}

export type RecordKind = 'iq' | 'audio';
export type RecordMessage =
  | { type: 'start'; what: RecordKind; ring: Ring; stats: SharedArrayBuffer; dir: FileSystemDirectoryHandle; rate: number; bits: 16 | 24; dialHz: number; mode: Mode }
  | { type: 'stop' };
export type RecordEvent =
  | { type: 'progress'; seconds: number; bytes: number; lost: number }
  | { type: 'done'; files: string[]; seconds: number; lost: number }
  | { type: 'error'; message: string };
