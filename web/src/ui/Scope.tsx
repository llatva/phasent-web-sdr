import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '../app';
import { BAUD, SCOPE_VIEWS, type CarrierOrder, type ScopeView } from '../settings/settings';
import { RingReader } from '../shared/ring';
import { SCOPE_ROW, Stat } from '../shared/types';
import { Select } from './controls';

const NAMES: Record<ScopeView, [string, string]> = {
  constellation: ['Constellation', 'I against Q at the middle of each symbol'],
  phasor: ['Phasor', 'The signal as a rotating arrow, with the path it has taken'],
  eye: ['Eye', 'Many pairs of symbols on top of each other. The more open the eye, the safer the reading'],
};
const SYMBOLS = 400;
const PATH = 1600;
const TRACES = 60;
/** Points drawn per symbol of the eye; more are not visible. */
const EYE_POINTS = 48;
/** Radius of the drawing, relative to the signal's average level. */
const REACH = 1.8;
const FRAME_MS = 33;

/** Constellation, phasor and eye diagram of the filtered signal. */
export function Scope(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const set = app.setSettings;
  let canvas!: HTMLCanvasElement;
  const [readout, setReadout] = createSignal({ locked: false, carrier: 0, magnitude: 0, degrees: 0 });

  const symbols: [number, number][] = [];
  const path: [number, number][] = [];
  type Trace = { x: number; i: number; q: number; hz: number }[];
  const traces: Trace[] = [];
  let count = 0;
  let last = 0;

  /** Files one row: a sample, and sometimes a symbol with it. */
  function take(row: Float32Array, k: number, every: number): void {
    const [i, q, phase, hz, si, sq] = row.subarray(k, k + SCOPE_ROW);
    path.push([i, q]);
    if (!Number.isNaN(si)) symbols.push([si, sq]);
    // The eye shows two symbols; their best instants are at 1/4 and 3/4.
    if (last - phase > 0.5) count++;
    last = phase;
    const x = (count + phase + 0.5) % 2;
    const trace = traces.at(-1);
    const before = trace?.at(-1)?.x ?? 9;
    // The timing may step back a little; only a real wrap starts a new trace.
    if (!trace || x < before - 1) traces.push([{ x, i, q, hz }]);
    else if (x >= before + every) trace.push({ x, i, q, hz });
  }

  onMount(() => {
    const reader = new RingReader(app.engine.scopeRing);
    let row = new Float32Array(0);
    let frame = 0;
    let drawn = 0;
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (now - drawn < FRAME_MS) return;
      drawn = now;
      const n = reader.available();
      if (row.length < n * SCOPE_ROW) row = new Float32Array(n * SCOPE_ROW);
      reader.read(row, n);
      for (let k = 0; k < n; k++) take(row, k * SCOPE_ROW, 1 / EYE_POINTS);
      symbols.splice(0, symbols.length - SYMBOLS);
      path.splice(0, path.length - PATH);
      traces.splice(0, traces.length - TRACES);
      const { stats } = app.engine;
      const [i, q] = path.at(-1) ?? [0, 0];
      setReadout({ locked: stats[Stat.ScopeLock] > 0.6, carrier: stats[Stat.ScopeCarrier], magnitude: Math.hypot(i, q), degrees: (Math.atan2(q, i) * 180) / Math.PI });
      draw();
    };
    frame = requestAnimationFrame(loop);
    onCleanup(() => cancelAnimationFrame(frame));
  });

  /** After a change of the settings the old points mean something else. */
  const clear = () => {
    symbols.length = path.length = traces.length = 0;
  };

  function draw(): void {
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const dpr = devicePixelRatio;
    const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
    if (canvas.width !== pw || canvas.height !== ph) [canvas.width, canvas.height] = [pw, ph];
    const c = canvas.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.font = '11px ui-monospace, Consolas, monospace';
    if (s.scopeView === 'eye') drawEye(c, w, h);
    else drawPlane(c, w, h);
  }

  function drawPlane(c: CanvasRenderingContext2D, w: number, h: number): void {
    const { ui } = app.theme();
    const r = Math.min(w, h) / 2 - 14;
    const [cx, cy, unit] = [w / 2, h / 2, r / REACH];
    const polar = s.scopeView === 'phasor';
    c.strokeStyle = ui.line;
    c.lineWidth = 1;
    c.beginPath();
    for (const m of polar ? [0.5, 1, 1.5] : [1]) {
      c.moveTo(cx + m * unit, cy);
      c.arc(cx, cy, m * unit, 0, 2 * Math.PI);
    }
    const spokes = polar ? 6 : 2;
    for (let k = 0; k < spokes; k++) {
      const [x, y] = [r * Math.cos((k * Math.PI) / spokes), r * Math.sin((k * Math.PI) / spokes)];
      c.moveTo(cx - x, cy - y);
      c.lineTo(cx + x, cy + y);
    }
    c.stroke();
    c.fillStyle = ui.dim;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const labels = polar ? ['0°', '90°', '180°', '270°'] : ['I', 'Q', '', ''];
    labels.forEach((t, k) => c.fillText(t, cx + (r + (k % 2 ? 7 : -6)) * Math.cos((k * Math.PI) / 2) + (k ? 0 : 6), cy - (r + 7) * Math.sin((k * Math.PI) / 2)));

    if (!polar) {
      c.fillStyle = ui.accent;
      symbols.forEach(([i, q], k) => {
        c.globalAlpha = 0.15 + 0.85 * ((k + 1) / symbols.length) ** 2;
        c.beginPath();
        c.arc(cx + i * unit, cy - q * unit, 2.2, 0, 2 * Math.PI);
        c.fill();
      });
      c.globalAlpha = 1;
      return;
    }
    // The path fades in steps: one stroke per step is much faster than one per sample.
    c.strokeStyle = ui.accent;
    c.lineWidth = 1.2;
    const steps = 8;
    for (let k = 0; k < steps; k++) {
      const from = Math.floor((path.length * k) / steps);
      const to = Math.min(path.length - 1, Math.floor((path.length * (k + 1)) / steps));
      c.globalAlpha = ((k + 1) / steps) ** 1.5;
      c.beginPath();
      for (let n = from; n <= to; n++) c.lineTo(cx + path[n][0] * unit, cy - path[n][1] * unit);
      c.stroke();
    }
    c.globalAlpha = 1;
    const end = path.at(-1);
    if (!end) return;
    const [x, y] = [cx + end[0] * unit, cy - end[1] * unit];
    c.strokeStyle = c.fillStyle = ui.warn;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(cx, cy);
    c.lineTo(x, y);
    c.stroke();
    c.beginPath();
    c.arc(x, y, 4, 0, 2 * Math.PI);
    c.fill();
  }

  function drawEye(c: CanvasRenderingContext2D, w: number, h: number): void {
    const { ui } = app.theme();
    const f = app.filter();
    const rows = s.scopeSignal === 'fm'
      ? [{ name: `± ${Math.round((f.hi - f.lo) / 2)} Hz`, of: (p: Trace[0]) => (2 * p.hz) / (f.hi - f.lo) }]
      : [{ name: 'I', of: (p: Trace[0]) => p.i / REACH }, { name: 'Q', of: (p: Trace[0]) => p.q / REACH }];
    const height = h / rows.length;
    rows.forEach((row, n) => {
      const mid = height * (n + 0.5);
      const size = height / 2 - 6;
      c.fillStyle = ui.line;
      c.fillRect(0, Math.round(mid), w, 1);
      // The best instants to read a symbol.
      for (const x of [0.25, 0.75]) c.fillRect(Math.round(x * w), mid - size, 1, 2 * size);
      c.strokeStyle = ui.accent;
      c.lineWidth = 1.2;
      c.globalAlpha = 0.35;
      for (const t of traces) {
        c.beginPath();
        for (const p of t) c.lineTo((p.x / 2) * w, mid - size * Math.max(-1, Math.min(1, row.of(p))));
        c.stroke();
      }
      c.globalAlpha = 1;
      c.fillStyle = ui.dim;
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillText(row.name, 6, mid - size);
    });
  }

  const change = <T,>(apply: (v: T) => void) => (v: T) => {
    apply(v);
    clear();
  };
  const width = () => app.filter().hi - app.filter().lo;
  const sign = (hz: number) => `${hz < 0 ? '−' : '+'}${Math.abs(hz).toFixed(1)}`;

  return (
    <section class="scope" aria-label="Signal view">
      <div class="scope-head">
        <div class="joined" role="group" aria-label="Diagram">
          <For each={SCOPE_VIEWS}>
            {(v) => <button aria-pressed={s.scopeView === v} title={NAMES[v][1]} onClick={() => set('scopeView', v)}>{NAMES[v][0]}</button>}
          </For>
        </div>
        <button class="icon" aria-label="Close" title="Close (key S)" onClick={() => set('scopeOpen', false)}>✕</button>
      </div>
      <canvas ref={canvas} role="img" aria-label={`${NAMES[s.scopeView][0]} diagram of the filtered signal`} />
      <div class="section">
        <label class="select">
          <span>Symbols per second</span>
          <input inputMode="decimal" list="baud-rates" value={s.scopeBaud}
            onChange={(e) => {
              const v = Number(e.currentTarget.value.trim().replace(',', '.'));
              if (v >= BAUD.min && v <= BAUD.max) change((x: number) => set('scopeBaud', x))(v);
              e.currentTarget.value = String(s.scopeBaud);
            }} />
          <datalist id="baud-rates">
            <For each={BAUD.common}>{([v, use]) => <option value={v}>{use}</option>}</For>
          </datalist>
        </label>
        <Select label="Signal" value={s.scopeSignal} onChange={change((v: 'iq' | 'fm') => set('scopeSignal', v))}
          options={[['iq', 'Phase, level'], ['fm', 'Frequency (FSK)']]} />
        <Show when={s.scopeSignal === 'iq'}>
          <Select label="Carrier recovery" value={s.scopeCarrier} onChange={change((v: CarrierOrder) => set('scopeCarrier', v))}
            options={[[0, 'Off'], [2, 'BPSK'], [4, 'QPSK'], [8, '8PSK']]} />
        </Show>
        <p class="note" data-testid="scope-info">
          <Show when={s.scopeView === 'phasor'}>
            {readout().magnitude.toFixed(2)} ∠ {readout().degrees.toFixed(0)}°{' · '}
          </Show>
          <Show when={s.scopeSignal === 'iq' && s.scopeCarrier} fallback="Tune the dashed line to the middle of the signal.">
            <Show when={readout().locked} fallback="No lock. Tune the dashed line to the middle of the signal.">
              Locked, {sign(readout().carrier)} Hz
            </Show>
          </Show>
        </p>
        <Show when={s.scopeSignal === 'iq' && width() < s.scopeBaud}>
          <p class="note warn">The filter ({width()} Hz) is narrower than the signal. Use at least {Math.ceil((1.2 * s.scopeBaud) / 10) * 10} Hz.</p>
        </Show>
      </div>
    </section>
  );
}
