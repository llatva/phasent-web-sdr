import wasmUrl from '../wasm/dsp.wasm?url';

/** Exports of crates/dsp-wasm. */
export interface DspExports {
  memory: WebAssembly.Memory;
  max_frames(): number;
  input_ptr(): number;
  audio_ptr(): number;
  rx_init(rate: number, outRate: number): void;
  rx_process(frames: number): number;
  rx_set_offset(hz: number): void;
  rx_set_mode(mode: number, lo: number, hi: number, pitch: number): void;
  rx_set_agc(releaseMs: number, manualDb: number): void;
  rx_set_eq(band: number, gainDb: number): void;
  rx_set_volume(v: number): void;
  rx_set_squelch(dbfs: number): void;
  rx_set_balance(auto: number, gainDb: number, phaseDeg: number): void;
  rx_balance_gain(): number;
  rx_balance_phase(): number;
  rx_set_noise(blank: number, reductionDb: number, notch: number): void;
  rx_set_trim(trim: number): void;
  rx_level(): number;
  rx_flags(): number;
  rx_set_cw_decoder(on: number): void;
  rx_text(): number;
  rx_text_ptr(): number;
  rx_cw_wpm(): number;
  rx_set_digi(kind: number, baud: number, shift: number): void;
  rx_notches_ptr(): number;
  rx_set_notches(count: number): void;
  rx_set_filter(window: number, stopDb: number, transition: number): void;
  filter_response(rate: number, mode: number, width: number, window: number, stopDb: number, transition: number, span: number, points: number): number;
  rx_set_scope(on: number, baud: number, order: number, fsk: number): void;
  rx_scope(): number;
  rx_scope_ptr(): number;
  rx_scope_carrier(): number;
  rx_scope_lock(): number;
  spec_init(n: number): void;
  spec_feed(frames: number, gain: number, phase: number): void;
  spec_compute(avg: number, decay: number, mean: number): void;
  spec_reset_mean(): void;
  spec_find(at: number, reach: number, gap: number, far: number): number;
  spec_levels(): number;
  spec_floor(): number;
  spec_columns(start: number, end: number, width: number): number;
  spec_reset_trace(): void;
}

export async function compileDsp(): Promise<WebAssembly.Module> {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error(`Could not load the DSP module (HTTP ${response.status})`);
  return WebAssembly.compile(await response.arrayBuffer());
}

export async function instantiateDsp(module: WebAssembly.Module): Promise<DspExports> {
  const instance = await WebAssembly.instantiate(module, {});
  return instance.exports as unknown as DspExports;
}
