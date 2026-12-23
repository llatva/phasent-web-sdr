import { instantiateDsp, type DspExports } from '../shared/dsp-module';
import { RingReader, RingWriter } from '../shared/ring';
import { MAX_NOTCHES, MODES, SCOPE_ROW, Stat, type DspMessage, type DspParams, type TextEvent } from '../shared/types';

/** Frames per DSP call: about 5 ms at 93.75 kHz. */
const BLOCK = 512;
/** Audio kept queued for the sound card. */
const TARGET_MS = 60;

let dsp: DspExports | undefined;
/** The newest settings. They can change while the module is still starting. */
let params: DspParams;
let generation = 0;

function apply(d: DspExports, p: DspParams): void {
  d.rx_set_filter(p.shape.window, p.shape.stopDb, p.shape.transition);
  d.rx_set_mode(MODES.indexOf(p.mode), p.lo, p.hi, p.pitch);
  d.rx_set_offset(p.offset);
  d.rx_set_scope(p.scope ? 1 : 0, p.scope?.baud ?? 1, p.scope?.order ?? 0, p.scope?.fsk ? 1 : 0);
  d.rx_set_cw_decoder(p.cwDecode ? 1 : 0);
  d.rx_set_digi(p.digi.kind, p.digi.baud, p.digi.shift);
  new Float64Array(d.memory.buffer, d.rx_notches_ptr(), 2 * MAX_NOTCHES).set(p.notches.flatMap((n) => [n.offset, n.width]));
  d.rx_set_notches(p.notches.length);
  d.rx_set_agc(p.agcMs, p.manualDb);
  d.rx_set_volume(p.volume);
  d.rx_set_squelch(p.squelchDbfs);
  d.rx_set_balance(p.autoBalance ? 1 : 0, p.balanceGainDb, p.balancePhase);
  d.rx_set_noise(p.blank, p.reductionDb, p.notch ? 1 : 0);
  p.eq.forEach((g, b) => d.rx_set_eq(b, g));
}

self.onmessage = async (ev: MessageEvent<DspMessage>) => {
  const m = ev.data;
  if (m.type === 'params') {
    params = m.params;
    if (dsp) apply(dsp, params);
    return;
  }
  const mine = ++generation;
  dsp = undefined;
  if (m.type === 'stop') return;
  params = m.params;
  const d = await instantiateDsp(m.module);
  if (mine !== generation) return;
  d.rx_init(m.rate, m.outRate);
  apply(d, params);
  dsp = d;

  const stats = new Float64Array(m.stats);
  const iq = new RingReader(m.iq);
  const audio = new RingWriter(m.audio);
  const scope = new RingWriter(m.scope);
  let rows = new Float32Array(0);
  let input = new Float32Array(0);
  let output = input;
  const target = (TARGET_MS / 1000) * m.outRate;
  let fill = target;
  let drift = 0;
  let busy = 0;
  let since = performance.now();

  /** Growing WASM memory detaches earlier views. */
  const views = () => {
    if (input.buffer === d.memory.buffer) return;
    input = new Float32Array(d.memory.buffer, d.input_ptr(), BLOCK * 2);
    output = new Float32Array(d.memory.buffer, d.audio_ptr(), 32768);
    rows = new Float32Array(d.memory.buffer, d.rx_scope_ptr(), BLOCK * SCOPE_ROW);
  };
  let wpm = 0;
  let locked = false;
  const decoder = new TextDecoder();
  const reportText = () => {
    const n = d.rx_text();
    const now = Math.round(d.rx_cw_wpm());
    const held = (d.rx_flags() & 4) !== 0;
    if (!n && now === wpm && held === locked) return;
    [wpm, locked] = [now, held];
    const text = decoder.decode(new Uint8Array(d.memory.buffer, d.rx_text_ptr(), n));
    self.postMessage({ text, wpm, locked } satisfies TextEvent);
  };
  self.postMessage({ text: '', wpm, locked } satisfies TextEvent);

  while (mine === generation) {
    if (iq.available() < BLOCK) {
      await iq.wait(50);
      continue;
    }
    views(); // A mode change may have allocated.
    const t0 = performance.now();
    iq.read(input, BLOCK);
    const n = d.rx_process(BLOCK);
    const seen = d.rx_scope();
    views(); // So may the text decoders.
    audio.write(output, n);
    if (seen) scope.write(rows, seen);

    // Follow the sound card's clock: a fuller queue means slightly less output.
    fill += 0.01 * (Math.min(audio.fill(), 4 * target) - fill);
    // The integral part learns the constant clock difference; its gain gives
    // critical damping with the proportional part's 15 s time constant.
    const error = Math.max(-1, Math.min(1, (target - fill) / target));
    drift = Math.max(-0.002, Math.min(0.002, drift + (error * 6.7e-5 * BLOCK) / m.rate));
    const trim = 1 + error * 0.004 + drift;
    d.rx_set_trim(trim);
    reportText();

    const t1 = performance.now();
    busy += t1 - t0;
    stats[Stat.LevelDbfs] = d.rx_level();
    stats[Stat.Flags] = d.rx_flags();
    stats[Stat.BalanceGain] = d.rx_balance_gain();
    stats[Stat.BalancePhase] = d.rx_balance_phase();
    stats[Stat.ScopeCarrier] = d.rx_scope_carrier();
    stats[Stat.ScopeLock] = d.rx_scope_lock();
    if (t1 - since > 500) {
      stats[Stat.DspLoad] = busy / (t1 - since);
      stats[Stat.AudioFillMs] = (fill / m.outRate) * 1000;
      stats[Stat.LostFrames] = iq.lost;
      stats[Stat.Trim] = trim;
      busy = 0;
      since = t1;
      // Let parameter messages in even when catching up.
      await new Promise((r) => setTimeout(r));
    }
  }
};
