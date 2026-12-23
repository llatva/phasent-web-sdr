import { Scene } from '../render/gl';
import { instantiateDsp, type DspExports } from '../shared/dsp-module';
import { RingReader } from '../shared/ring';
import { Stat, type RenderConfig, type RenderEvent, type RenderMessage, type Scene3d, type Signal } from '../shared/types';

const BLOCK = 1024;
/** Time constant of the average in which signals are found, and how much of the band around one gives its noise. */
const MEAN_SECONDS = 0.7;
const NOISE_HZ = 10_000;

let canvas: OffscreenCanvas;
let gl: WebGL2RenderingContext;
let scene: Scene | undefined;
let dsp: DspExports;
let stats: Float64Array;
let config: RenderConfig | undefined;
let iq: RingReader | undefined;
let rate = 1;
let view = { f0: 0, f1: 1 };
let dpr = 1;
let scene3d: Scene3d | null = null;
let input: Float32Array;
let levels: Uint8Array;
let sinceRow = 0;
let dirty = true;
let min = -120;
let max = -60;
let settled = false;
/** Rows since the worker started, the last whole second marked, and the centre of the last row. */
let rows = 0;
let second = NaN;
let centre = NaN;

const post = (e: RenderEvent) => self.postMessage(e);

/** Tells the page that the rows it knows are gone. */
function cleared(): void {
  second = NaN;
  if (scene && config) post({ type: 'cleared', capacity: scene.capacity });
}

function buildScene(): void {
  scene = new Scene(gl);
  if (config) {
    scene.setFftSize(config.fftSize);
    scene.setGradient(config.gradient);
    cleared();
  }
  dirty = true;
}

function setConfig(next: RenderConfig): void {
  const resize = next.fftSize !== config?.fftSize;
  config = next;
  if (resize) {
    dsp.spec_init(next.fftSize);
    // Allocation can move WASM memory, so take the views again.
    input = new Float32Array(dsp.memory.buffer, dsp.input_ptr(), BLOCK * 2);
    levels = new Uint8Array(dsp.memory.buffer, dsp.spec_levels(), next.fftSize * 2);
    scene?.setFftSize(next.fftSize);
    cleared();
    settled = false;
  }
  scene?.setGradient(next.gradient);
  dirty = true;
}

/** Turns waiting I/Q into rows. Returns true if there is anything to draw. */
function consume(): boolean {
  if (!iq || !config || !scene) return false;
  const hop = Math.max(BLOCK, Math.round(rate / config.rowsPerSecond));
  const have = iq.available();
  // After a pause (hidden tab) do not replay history: jump to the present.
  if (have > 6 * hop + config.fftSize) iq.skip(have - config.fftSize - hop);
  let added = false;
  while (iq.available() >= BLOCK) {
    iq.read(input, BLOCK);
    dsp.spec_feed(BLOCK, stats[Stat.BalanceGain] || 1, stats[Stat.BalancePhase]);
    sinceRow += BLOCK;
    if (sinceRow < hop) continue;
    sinceRow -= hop;
    const t0 = performance.now();
    if (centre !== stats[Stat.CentreHz]) dsp.spec_reset_mean();
    centre = stats[Stat.CentreHz];
    dsp.spec_compute(config.averaging, config.peakHold ? 6 / config.rowsPerSecond : 100, 1 - Math.exp(-hop / rate / MEAN_SECONDS));
    scene.addRow(levels, centre);
    stats[Stat.Rows] = ++rows;
    // Samples still waiting are newer than this row.
    const time = Date.now() + stats[Stat.Clock] - (1000 * iq.available()) / rate;
    if (Math.floor(time / 1000) !== second) {
      second = Math.floor(time / 1000);
      post({ type: 'second', row: rows, time });
    }
    if (config.autoRange) {
      const floor = dsp.spec_floor();
      const lo = floor - 4;
      min = settled ? min + 0.03 * (lo - min) : lo;
      max = min + (config.max - config.min);
      settled = true;
    } else ({ min, max } = config);
    stats[Stat.RowMs] += 0.1 * (performance.now() - t0 - stats[Stat.RowMs]);
    stats[Stat.RangeMin] = min;
    stats[Stat.RangeMax] = max;
    added = true;
  }
  return added;
}

function find(m: Extract<RenderMessage, { type: 'find' }>): Signal | undefined {
  if (!config || !iq || centre !== stats[Stat.CentreHz]) return undefined;
  const bin = rate / config.fftSize;
  const zero = centre - rate / 2;
  const at = dsp.spec_find((m.hz - zero) / bin, m.reach / bin, m.gap / bin, NOISE_HZ / bin);
  if (!at) return undefined;
  const [peak, lo, hi, level, noise] = new Float64Array(dsp.memory.buffer, at, 5);
  return { hz: zero + peak * bin, lo: zero + lo * bin, hi: zero + hi * bin, level, snr: level - noise - 10 * Math.log10(2500 / bin) };
}

let frames = 0;
let since = 0;

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (consume()) dirty = true;
  frames++;
  if (now - since > 1000) {
    stats[Stat.Fps] = (frames * 1000) / (now - since);
    frames = 0;
    since = now;
  }
  if (!dirty || !scene || !config || !canvas.width || !canvas.height) return;
  dirty = false;
  if (scene3d) {
    scene.draw3d({ width: canvas.width, height: canvas.height, dpr, ...view, rate, min, max, config, scene: scene3d });
    return;
  }
  const lo = stats[Stat.CentreHz] - rate / 2;
  const width = canvas.width;
  const ptr = dsp.spec_columns((view.f0 - lo) / rate, (view.f1 - lo) / rate, width);
  scene.draw({
    width,
    height: canvas.height,
    dpr,
    ...view,
    rate,
    min,
    max,
    config,
    columns: new Float32Array(dsp.memory.buffer, ptr, width * 2),
  });
}

async function init(m: Extract<RenderMessage, { type: 'init' }>): Promise<void> {
  canvas = m.canvas;
  stats = new Float64Array(m.stats);
  const context = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
  if (!context) throw new Error('WebGL2 is not available. Check that hardware acceleration is turned on.');
  gl = context;
  dsp = await instantiateDsp(m.module);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    scene = undefined;
  });
  canvas.addEventListener('webglcontextrestored', buildScene);
  buildScene();
  requestAnimationFrame(frame);
}

// Messages are handled strictly in order, also while initialising.
let queue: Promise<void> = Promise.resolve();
self.onmessage = (ev: MessageEvent<RenderMessage>) => {
  queue = queue.then(() => handle(ev.data)).catch((e) => post({ type: 'error', message: String(e?.message ?? e) }));
};

async function handle(m: RenderMessage): Promise<void> {
  switch (m.type) {
    case 'init':
      return init(m);
    case 'source':
      iq = new RingReader(m.iq);
      rate = m.rate;
      // The first row waits until the FFT window is full.
      sinceRow = -(config?.fftSize ?? 0);
      settled = false;
      scene?.clear();
      cleared();
      dsp.spec_reset_trace();
      break;
    case 'config':
      setConfig(m.config);
      break;
    case 'size':
      canvas.width = Math.min(8192, m.width);
      canvas.height = m.height;
      dpr = m.dpr;
      break;
    case 'find':
      return post({ type: 'found', id: m.id, signal: find(m) });
    case 'scene3d':
      scene3d = m.scene;
      if (!scene3d) scene?.release3d();
      break;
    case 'view':
      view = { f0: m.f0, f1: m.f1 };
      break;
  }
  dirty = true;
}
