import { Scene } from '../render/gl';
import { instantiateDsp, type DspExports } from '../shared/dsp-module';
import { RingReader } from '../shared/ring';
import { Stat, type RenderConfig, type RenderMessage, type Scene3d } from '../shared/types';

const BLOCK = 1024;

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

function buildScene(): void {
  scene = new Scene(gl);
  if (config) {
    scene.setFftSize(config.fftSize);
    scene.setGradient(config.gradient);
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
    dsp.spec_compute(config.averaging, config.peakHold ? 6 / config.rowsPerSecond : 100);
    scene.addRow(levels, stats[Stat.CentreHz]);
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
  queue = queue.then(() => handle(ev.data)).catch((e) => self.postMessage({ type: 'error', message: String(e?.message ?? e) }));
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
