import { createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { MIN_SPAN, type App } from '../app';
import { bandsIn } from '../settings/bands';
import { rgb, waterfallMarks } from '../settings/themes';
import type { Bookmark } from '../settings/settings';
import { camera, DEFAULT_ORBIT, ROWS_3D, turn, type Camera } from '../render/camera';
import { HEADROOM_DB, Stat } from '../shared/types';
import { formatHz, tickStep } from './format';

const EDGE_PX = 6;
/** Reach of the border below the spectrum. */
const BORDER_PX = 4;
/** The same reaches, and the least movement of a drag, for a mouse and for a finger. */
const REACH = {
  mouse: { edge: EDGE_PX, border: BORDER_PX, slip: 3 },
  touch: { edge: 16, border: 14, slip: 8 },
};
const isTouch = (e: MouseEvent) => (e as PointerEvent).pointerType === 'touch';
const reach = (e: MouseEvent) => REACH[isTouch(e) ? 'touch' : 'mouse'];
const NORMAL = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const RETRO = `"Phasent Retro", ${NORMAL}`;
const FONTS = {
  normal: { label: `11px ${NORMAL}`, axis: `bold 13px ${NORMAL}`, bandY: 31 },
  // It has no bold, so the axis gets a larger size instead.
  retro: { label: `13px ${RETRO}`, axis: `16px ${RETRO}`, bandY: 30 },
} as const;

export function Waterfall(props: { app: App }) {
  // The app object never changes; reading it once is intentional.
  const app = props.app;
  let host!: HTMLDivElement;
  let glCanvas!: HTMLCanvasElement;
  let overlay!: HTMLCanvasElement;
  const [size, setSize] = createSignal({ w: 1, h: 1, dpr: 1 });
  const [hover, setHover] = createSignal<number>();
  const [onBorder, setOnBorder] = createSignal(false);
  /** Range being chosen with Shift + drag, in pixels. */
  const [range, setRange] = createSignal<[number, number]>();
  const [cursor, setCursor] = createSignal('crosshair');

  const hzPerPx = () => app.view().span / size().w;
  const f0 = () => app.centre() + app.view().mid - app.view().span / 2;
  const xOf = (hz: number) => (hz - f0()) / hzPerPx();
  const hzAt = (x: number) => f0() + x * hzPerPx();
  const edges = () => {
    const f = app.filter();
    return [xOf(app.settings.dialHz + f.lo), xOf(app.settings.dialHz + f.hi)] as const;
  };

  /** The 3D view covers the whole plot. Undefined in the flat view. */
  const cam = createMemo((): Camera | undefined => {
    if (!app.settings.view3d || !app.running()) return undefined;
    const { w, h } = size();
    // Room for the labels, the buttons in the corner and decoded Morse.
    const side = w < 500 ? 38 : 56;
    const bottom = (h < 300 ? 42 : 62) + (app.settings.mode === 'cw' && app.settings.cwDecode ? 40 : 0);
    return camera(app.settings.orbitYaw, app.settings.orbitPitch, w, h, { left: side, right: side, top: 14, bottom });
  });
  createEffect(() => {
    const c = cam();
    if (!c) return app.engine.setScene3d(null);
    const { dialHz, scopeOpen } = app.settings;
    const { lo, hi } = app.filter();
    const marks = waterfallMarks(app.theme());
    const unit = (colour: string) => rgb(colour).map((v) => v / 255) as [number, number, number];
    const hx = hover();
    app.engine.setScene3d({
      matrix: c.matrix,
      box: c.box,
      passband: [dialHz + lo, dialHz + hi],
      dial: dialHz,
      hover: hx === undefined ? null : hzAt(hx),
      carrier: scopeOpen ? dialHz + (lo + hi) / 2 : null,
      dialColour: unit(marks.dial),
      plainColour: unit(marks.plain),
    });
  });

  onMount(() => {
    void app.engine.attachCanvas(glCanvas);
    const measure = () => {
      const r = host.getBoundingClientRect();
      const dpr = devicePixelRatio;
      const next = { w: Math.max(1, r.width), h: Math.max(1, r.height), dpr };
      setSize(next);
      app.setPlotHeight(next.h);
      app.engine.setSize(Math.round(next.w * dpr), Math.round(next.h * dpr), dpr);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();
    // The automatic range drifts slowly; twice a second is enough for labels.
    const timer = setInterval(() => app.running() && draw(), 500);
    onCleanup(() => {
      observer.disconnect();
      clearInterval(timer);
    });
  });

  function draw(): void {
    const { w, h, dpr } = size();
    const s = app.settings;
    const { ui, scheme } = app.theme();
    const marks = waterfallMarks(app.theme());
    const SCALE_HEIGHT = app.scaleHeight();
    const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
    if (overlay.width !== pw || overlay.height !== ph) [overlay.width, overlay.height] = [pw, ph];
    const c = overlay.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const font = FONTS[app.theme().font ?? 'normal'];
    c.font = font.axis;
    const c3 = cam();
    if (c3) return draw3d(c, c3);
    const top = app.traceHeight();

    // Level grid of the trace, 20 dB apart.
    const min = app.engine.stats[Stat.RangeMin];
    const max = app.engine.stats[Stat.RangeMax] + HEADROOM_DB;
    if (top > 60 && app.running() && max > min) {
      c.textAlign = 'left';
      c.textBaseline = 'bottom';
      for (let db = Math.ceil(min / 20) * 20; db < max; db += 20) {
        const y = Math.round(((max - db) / (max - min)) * top) + 0.5;
        if (y < 16 || y > top - 4) continue;
        c.globalAlpha = 0.5;
        c.fillStyle = ui.line;
        c.fillRect(0, y, w, 1);
        c.globalAlpha = 1;
        c.fillStyle = ui.dim;
        c.fillText(`${db} dBFS`, 6, y);
      }
    }

    // Passband and dial line.
    const [a, b] = edges();
    c.fillStyle = scheme === 'dark' ? '#ffffff' : '#000000';
    c.globalAlpha = 0.11;
    c.fillRect(a, 0, Math.max(1, b - a), top);
    c.fillStyle = marks.plain;
    c.globalAlpha = 0.09;
    c.fillRect(a, top + SCALE_HEIGHT, Math.max(1, b - a), h);
    c.fillStyle = ui.accent;
    c.globalAlpha = 0.6;
    for (const x of [a, b]) c.fillRect(Math.round(x), 0, 1, top);
    c.globalAlpha = 1;
    const dial = xOf(s.dialHz);
    c.fillRect(Math.round(dial), 0, 1, top);
    c.fillStyle = marks.dial;
    c.fillRect(Math.round(dial), top + SCALE_HEIGHT, 1, h);

    // Middle of the passband: the signal view takes this as the carrier.
    if (s.scopeOpen && app.running()) {
      const x = Math.round((a + b) / 2) + 0.5;
      c.lineWidth = 1;
      c.setLineDash([5, 4]);
      for (const [y0, y1, colour] of [[0, top, ui.warn], [top + SCALE_HEIGHT, h, marks.plain]] as const) {
        c.strokeStyle = colour;
        c.beginPath();
        c.moveTo(x, y0);
        c.lineTo(x, y1);
        c.stroke();
      }
      c.setLineDash([]);
    }

    // Frequency scale.
    c.fillStyle = ui.surface;
    c.fillRect(0, top, w, SCALE_HEIGHT);
    const step = tickStep(hzPerPx(), w < 500 ? 70 : 90);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let f = Math.ceil(f0() / step) * step; f < f0() + app.view().span; f += step) {
      const x = xOf(f);
      c.fillStyle = ui.line;
      c.fillRect(Math.round(x), top, 1, 5);
      c.fillStyle = ui.dim;
      if (x > 38 && x < w - 38) c.fillText((f / 1000).toFixed(step < 100 ? 2 : step < 1000 ? 1 : 0), x, top + 14);
    }
    c.font = font.label;
    // Amateur bands below the scale.
    for (const b of bandsIn(s.bandRegion, f0(), f0() + app.view().span)) {
      const x0 = Math.max(0, xOf(b.lo));
      const x1 = Math.min(w, xOf(b.hi));
      c.globalAlpha = 0.28;
      c.fillStyle = ui.accent;
      c.fillRect(x0, top + 24, Math.max(2, x1 - x0), 13);
      c.globalAlpha = 1;
      if (x1 - x0 > 40) {
        c.fillStyle = ui.text;
        c.textAlign = 'left';
        c.fillText(b.name, x0 + 6, top + font.bandY);
        c.textAlign = 'center';
      }
    }

    drawBookmarks(c, w, top);
    c.fillStyle = ui.accent;
    c.beginPath();
    c.moveTo(dial - 6, top);
    c.lineTo(dial + 6, top);
    c.lineTo(dial, top + 7);
    c.fill();

    if (onBorder()) {
      c.fillStyle = ui.accent;
      c.fillRect(0, Math.max(0, top - 1), w, 3);
    }

    const chosen = range();
    if (chosen) {
      const [x0, x1] = [Math.min(...chosen), Math.max(...chosen)];
      c.fillStyle = marks.plain;
      c.globalAlpha = 0.2;
      c.fillRect(x0, 0, x1 - x0, h);
      c.globalAlpha = 1;
      for (const x of [x0, x1]) c.fillRect(Math.round(x), 0, 1, h);
    }

    const hx = hover();
    if (hx !== undefined) {
      c.globalAlpha = 0.5;
      c.fillStyle = ui.text;
      c.fillRect(Math.round(hx), 0, 1, top);
      c.fillStyle = marks.plain;
      c.fillRect(Math.round(hx), top + SCALE_HEIGHT, 1, h);
      c.globalAlpha = 1;
      const text = formatHz(hzAt(hx));
      const tw = c.measureText(text).width + 12;
      const tx = Math.min(w - tw - 4, hx + 8);
      c.fillStyle = ui.raised;
      c.fillRect(tx, top + SCALE_HEIGHT + 6, tw, 20);
      c.fillStyle = ui.text;
      c.textAlign = 'left';
      c.fillText(text, tx + 6, top + SCALE_HEIGHT + 16);
    }
  }

  /** Labels around the 3D view. The surface and the lines on it are the renderer's. */
  function draw3d(c: CanvasRenderingContext2D, { box, near, project }: Camera): void {
    labels = [];
    const { w } = size();
    const s = app.settings;
    const { ui } = app.theme();
    const font = FONTS[app.theme().font ?? 'normal'];
    const [zn, xn] = [near.z * box.z, near.x * box.x];
    const middle = project(0, 0, 0);
    type P = [number, number];
    const stroke = (colour: string, ...points: P[]) => {
      c.strokeStyle = colour;
      c.lineWidth = 1;
      c.beginPath();
      points.forEach((p, k) => (k ? c.lineTo(...p) : c.moveTo(...p)));
      c.stroke();
    };
    const taken: [number, number, number, number][] = [];
    /** Writes a text centred on a point unless it would touch another one or the edge. */
    const write = (text: string, x: number, y: number, colour: string): boolean => {
      const half = c.measureText(text).width / 2;
      if (x - half < 2 || x + half > w - 2) return false;
      const r = [x - half - 5, y - 8, x + half + 5, y + 8] as [number, number, number, number];
      if (taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1])) return false;
      taken.push(r);
      c.fillStyle = colour;
      c.fillText(text, x, y);
      return true;
    };
    /** Tick from the floor's edge outwards, and the place for its label beyond the tick. */
    const tick = (at: P, out: P, length: number, text: string): P => {
      const d = Math.max(1, Math.hypot(out[0] - at[0], out[1] - at[1]));
      const [dx, dy] = [(out[0] - at[0]) / d, (out[1] - at[1]) / d];
      stroke(ui.dim, at, [at[0] + dx * length, at[1] + dy * length]);
      const far = length + 5 + Math.abs(dx) * (c.measureText(text).width / 2) + Math.abs(dy) * 8;
      return [at[0] + dx * far, at[1] + dy * far];
    };
    c.textAlign = 'center';
    c.textBaseline = 'middle';

    // Floor edges nearest to the viewer.
    const xAt = (hz: number) => (2 * ((hz - f0()) / app.view().span) - 1) * box.x;
    stroke(ui.dim, project(-xn, 0, zn), project(xn, 0, zn), project(xn, 0, -zn));

    // Amateur bands along the frequency edge.
    const strip = 1.05 * zn;
    for (const b of bandsIn(s.bandRegion, f0(), f0() + app.view().span)) {
      const [x0, x1] = [Math.max(-box.x, xAt(b.lo)), Math.min(box.x, xAt(b.hi))];
      c.globalAlpha = 0.45;
      c.fillStyle = ui.accent;
      c.beginPath();
      for (const p of [project(x0, 0, zn), project(x1, 0, zn), project(x1, 0, strip), project(x0, 0, strip)]) c.lineTo(...p);
      c.fill();
      c.globalAlpha = 1;
    }

    // The frequency under the pointer goes first, so that the scale makes room for it.
    const hx = hover();
    if (hx !== undefined) {
      const x = ((2 * hx) / w - 1) * box.x;
      const at = project(x, 0, zn);
      const text = formatHz(hzAt(hx));
      const [lx, ly] = tick(at, project(x, 0, 2 * zn), 12, text);
      const half = c.measureText(text).width / 2 + 6;
      const tx = Math.min(w - half - 2, Math.max(half + 2, lx));
      c.fillStyle = ui.raised;
      c.fillRect(tx - half, ly - 9, 2 * half, 19);
      write(text, tx, ly, ui.text);
    }
    const dx = xAt(s.dialHz);
    if (Math.abs(dx) <= box.x) {
      const [a, b] = [project(dx - 0.012 * box.x, 0, 1.09 * zn), project(dx + 0.012 * box.x, 0, 1.09 * zn)];
      c.fillStyle = ui.accent;
      c.beginPath();
      for (const p of [project(dx, 0, zn), a, b]) c.lineTo(...p);
      c.fill();
    }
    const [e0, e1] = [project(-box.x, 0, zn), project(box.x, 0, zn)];
    const edge = Math.max(60, Math.hypot(e1[0] - e0[0], e1[1] - e0[1]));
    const step = tickStep(app.view().span / edge, w < 500 ? 70 : 90);
    for (let f = Math.ceil(f0() / step) * step; f < f0() + app.view().span; f += step) {
      const x = xAt(f);
      const text = (f / 1000).toFixed(step < 100 ? 2 : step < 1000 ? 1 : 0);
      write(text, ...tick(project(x, 0, zn), project(x, 0, 2 * zn), 12, text), ui.dim);
    }

    // Age in seconds along the side.
    const rate = app.rate();
    const seconds = (ROWS_3D * Math.max(1024, Math.round(rate / s.rowsPerSecond))) / rate;
    const every = [1, 2, 5, 10, 20, 50].find((v) => seconds / v <= 5) ?? 100;
    for (let t = every; t < seconds; t += every) {
      const z = box.z * (1 - (2 * t) / seconds);
      write(`−${t} s`, ...tick(project(xn, 0, z), project(2 * xn, 0, z), 6, `−${t} s`), ui.dim);
    }

    // Levels on a post at the free corner furthest from the middle.
    const min = app.engine.stats[Stat.RangeMin];
    const max = app.engine.stats[Stat.RangeMax] + HEADROOM_DB;
    const post = ([[xn, -zn], [-xn, zn]] as const).reduce((a, b) =>
      Math.abs(project(b[0], 0, b[1])[0] - middle[0]) > Math.abs(project(a[0], 0, a[1])[0] - middle[0]) ? b : a);
    const [foot, head] = [project(post[0], 0, post[1]), project(post[0], box.y, post[1])];
    if (max > min && foot[1] - head[1] > 50) {
      stroke(ui.line, foot, head);
      const outward = foot[0] < middle[0] ? -1 : 1;
      for (let db = Math.ceil(min / 20) * 20; db < max; db += 20) {
        const [x, y] = project(post[0], ((db - min) / (max - min)) * box.y, post[1]);
        stroke(ui.dim, [x, y], [x + outward * 5, y]);
        write(`${db}`, x + outward * (9 + c.measureText(`${db}`).width / 2), y, ui.dim);
      }
    }

    // Bookmarks stand on the far edge, above the surface.
    c.font = font.label;
    c.textAlign = 'left';
    for (const b of s.bookmarks) {
      const x = xAt(b.hz);
      if (Math.abs(x) > box.x) continue;
      const [bottom, top] = [project(x, 0, -zn), project(x, box.y, -zn)];
      const text = b.name.length > 24 ? `${b.name.slice(0, 23)}…` : b.name;
      const tw = c.measureText(text).width + 12;
      const x0 = Math.min(top[0], w - tw);
      const y = Math.max(2, top[1] - 8);
      const busy = labels.some((l) => x0 < l.x1 + 4 && x0 + tw > l.x0 - 4 && Math.abs(l.y - y) < 19);
      stroke(ui.warn, bottom, busy ? [top[0], (top[1] + bottom[1]) / 2] : top);
      if (busy) continue;
      c.fillStyle = ui.raised;
      c.fillRect(x0, y, tw, 17);
      c.fillStyle = ui.warn;
      c.fillText(text, x0 + 6, y + 9);
      labels.push({ x0, x1: x0 + tw, y, bookmark: b });
    }
  }

  let labels: { x0: number; x1: number; y: number; bookmark: Bookmark }[] = [];

  /** Labels in up to three rows; where they do not fit, only the tick stays. */
  function drawBookmarks(c: CanvasRenderingContext2D, w: number, top: number): void {
    labels = [];
    if (!app.running()) return;
    const { ui } = app.theme();
    // Without a trace the labels move to the top of the waterfall.
    const y0 = top >= 40 ? 4 : top + app.scaleHeight() + 4;
    const rows = top >= 40 ? Math.min(3, Math.floor((top - 8) / 20)) : 2;
    const ends = Array<number>(rows).fill(0);
    c.textAlign = 'left';
    for (const b of app.settings.bookmarks) {
      const x = xOf(b.hz);
      if (x < 0 || x > w) continue;
      c.fillStyle = ui.warn;
      c.fillRect(Math.round(x), top, 1, 8);
      const text = b.name.length > 24 ? `${b.name.slice(0, 23)}…` : b.name;
      const tw = c.measureText(text).width + 12;
      const x0 = Math.min(x, w - tw);
      const row = ends.findIndex((end) => x0 >= end);
      if (row < 0) continue;
      ends[row] = x0 + tw + 4;
      const y = y0 + row * 20;
      if (top >= 40) c.fillRect(Math.round(x), y, 1, top - y);
      c.fillStyle = ui.raised;
      c.fillRect(x0, y, tw, 17);
      c.fillStyle = ui.warn;
      c.fillText(text, x0 + 6, y + 9);
      labels.push({ x0, x1: x0 + tw, y, bookmark: b });
    }
  }

  const labelAt = (e: MouseEvent) => {
    const box = host.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    return labels.find((l) => x >= l.x0 && x <= l.x1 && y >= l.y && y <= l.y + 17)?.bookmark;
  };

  createEffect(draw);
  // A canvas does not redraw by itself when its font has loaded.
  createEffect(() => {
    if (app.theme().font === 'retro') void document.fonts.load(FONTS.retro.axis).then(draw, () => {});
  });

  type Drag = { kind: 'lo' | 'hi' | 'pan' | 'border' | 'range'; x: number; clientX: number; y: number; mid: number; trace: number; moved: boolean };
  let drag: Drag | undefined;
  /** Right button in the 3D view: the direction when it went down. */
  let rotation: { x: number; y: number; yaw: number; pitch: number; moved: boolean } | undefined;
  /** Time of the last right click that did not rotate; a second one resets the direction. */
  let rightClick = -Infinity;
  const look = (o: { yaw: number; pitch: number }) => app.setSettings({ orbitYaw: o.yaw, orbitPitch: o.pitch });

  function edgeAt(e: MouseEvent): 'lo' | 'hi' | undefined {
    const x = localX(e);
    const near = reach(e).edge;
    const [a, b] = edges();
    // When zoomed far out the edges overlap; then a click should tune.
    if (b - a < 3 * near) return undefined;
    return Math.abs(x - a) <= near ? 'lo' : Math.abs(x - b) <= near ? 'hi' : undefined;
  }

  /**
   * Horizontal position in the flat view. In the 3D view the frequency under
   * the pointer gives it, so everything below works in both.
   */
  const localX = (e: MouseEvent) => flatX(e.clientX, e.clientY);
  function flatX(clientX: number, clientY: number): number {
    const box = host.getBoundingClientRect();
    const c = cam();
    return c ? c.across(clientX - box.left, clientY - box.top) * size().w : clientX - box.left;
  }
  const inside = (x: number) => x >= 0 && x <= size().w;
  const isBorder = (e: MouseEvent) => !cam() && Math.abs(e.clientY - host.getBoundingClientRect().top - app.traceHeight()) <= reach(e).border;

  /** Fingers on the waterfall, by pointer id, and the state when the second one came down. */
  const fingers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; span: number; rel: number; at: number; x: number; y: number; yaw: number; pitch: number } | undefined;

  function spread(): { distance: number; at: number; x: number; y: number } {
    const [a, b] = [...fingers.values()];
    const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    return { distance: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), at: Math.max(-0.5, Math.min(0.5, flatX(x, y) / size().w - 0.5)), x, y };
  }

  function lift(e: PointerEvent): void {
    fingers.delete(e.pointerId);
    if (fingers.size < 2) pinch = undefined;
  }

  function down(e: PointerEvent): void {
    if (!app.running()) return;
    if (cam() && (e.button === 2 || (e.button === 0 && e.ctrlKey))) {
      overlay.setPointerCapture(e.pointerId);
      drag = undefined;
      setRange(undefined);
      setHover(undefined);
      setCursor('move');
      rotation = { x: e.clientX, y: e.clientY, yaw: app.settings.orbitYaw, pitch: app.settings.orbitPitch, moved: false };
      return;
    }
    if (e.button !== 0) return;
    overlay.setPointerCapture(e.pointerId);
    const x = localX(e);
    if (isTouch(e)) {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size > 1) {
        // No drag any more, so lifting the fingers does not tune.
        drag = undefined;
        const at = spread();
        const { mid, span } = app.view();
        pinch = fingers.size === 2 ? { ...at, span, rel: mid + at.at * span, yaw: app.settings.orbitYaw, pitch: app.settings.orbitPitch } : undefined;
        return;
      }
    }
    const kind = isBorder(e) ? 'border' : e.shiftKey && !cam() ? 'range' : ((labelAt(e) ? undefined : edgeAt(e)) ?? 'pan');
    drag = { kind, x, clientX: e.clientX, y: e.clientY, mid: app.view().mid, trace: app.traceHeight(), moved: false };
  }

  function move(e: PointerEvent): void {
    const x = localX(e);
    if (rotation) {
      const [dx, dy] = [e.clientX - rotation.x, e.clientY - rotation.y];
      if (Math.hypot(dx, dy) > 3) rotation.moved = true;
      if (rotation.moved) look(turn(rotation, dx, dy));
      return;
    }
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      // The frequency between the fingers stays between them.
      const { distance, at, x, y } = spread();
      const span = Math.min(app.rate(), Math.max(MIN_SPAN, (pinch.span * pinch.distance) / distance));
      // In the 3D view moving both fingers rotates instead.
      app.setView(pinch.rel - (cam() ? pinch.at : at) * span, span);
      if (cam()) look(turn(pinch, x - pinch.x, y - pinch.y));
      return;
    }
    if (!drag) {
      // A finger does not hover.
      if (isTouch(e)) return;
      const border = !!app.running() && isBorder(e);
      setOnBorder(border);
      setHover(app.running() && !border && inside(x) ? x : undefined);
      setCursor(!app.running() ? 'default' : border ? 'ns-resize' : labelAt(e) ? 'pointer' : edgeAt(e) ? 'ew-resize' : 'crosshair');
      return;
    }
    if (drag.kind === 'border') {
      if (e.clientY !== drag.y) app.setTraceHeight(drag.trace + e.clientY - drag.y);
      return;
    }
    if (cam() ? Math.hypot(e.clientX - drag.clientX, e.clientY - drag.y) > reach(e).slip : Math.abs(x - drag.x) > reach(e).slip) drag.moved = true;
    if (!drag.moved) return;
    setHover(undefined);
    if (drag.kind === 'range') {
      setRange([drag.x, Math.max(0, Math.min(size().w, x))]);
    } else if (drag.kind === 'pan') {
      setCursor('grabbing');
      app.setView(drag.mid - (x - drag.x) * hzPerPx(), app.view().span);
    } else {
      const f = app.filter();
      const rel = hzAt(x) - app.settings.dialHz;
      app.setFilter(drag.kind === 'lo' ? rel : f.lo, drag.kind === 'hi' ? rel : f.hi, drag.kind);
    }
  }

  function up(e: PointerEvent): void {
    lift(e);
    if (rotation) {
      if (!rotation.moved && e.timeStamp - rightClick < 400) look(DEFAULT_ORBIT);
      rightClick = rotation.moved ? -Infinity : e.timeStamp;
      rotation = undefined;
      return move(e);
    }
    const chosen = range();
    setRange(undefined);
    // A few pixels are a slip of the hand, not a range.
    if (chosen && Math.abs(chosen[1] - chosen[0]) >= 8)
      app.setView((hzAt(chosen[0]) + hzAt(chosen[1])) / 2 - app.centre(), Math.abs(chosen[1] - chosen[0]) * hzPerPx());
    if (drag && drag.kind !== 'border' && !drag.moved) {
      const { step } = app.settings;
      const b = labelAt(e);
      if (b) app.recall(b);
      else if (inside(localX(e))) app.tune(Math.round(hzAt(localX(e)) / step) * step);
    }
    drag = undefined;
    move(e);
  }

  function wheel(e: WheelEvent): void {
    e.preventDefault();
    if (!app.running()) return;
    const delta = e.deltaY || e.deltaX;
    if (e.shiftKey) {
      app.tune(app.settings.dialHz - Math.sign(delta) * app.settings.step);
      return;
    }
    // Zoom around the pointer.
    const { mid, span } = app.view();
    const rel = Math.max(0, Math.min(1, localX(e) / size().w)) - 0.5;
    const next = Math.min(app.rate(), Math.max(MIN_SPAN, span * Math.exp(Math.max(-1, Math.min(1, delta / 300)))));
    app.setView(mid + rel * (span - next), next);
  }

  return (
    <div class="waterfall" ref={host}>
      <canvas ref={glCanvas} />
      <canvas
        ref={overlay}
        style={{ cursor: cursor() }}
        aria-label={cam()
          ? '3D view of the spectrum over time. Click to tune, drag to pan, scroll or pinch to zoom, drag with the right button or two fingers to rotate.'
          : 'Spectrum and waterfall. Click to tune, drag to pan, scroll, pinch or Shift + drag to zoom.'}
        onContextMenu={(e) => cam() && e.preventDefault()}
        role="img"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={(e) => {
          lift(e);
          drag = undefined;
          rotation = undefined;
          setRange(undefined);
        }}
        onPointerLeave={() => {
          setHover(undefined);
          if (!drag) setOnBorder(false);
        }}
        onDblClick={(e) => app.running() && isBorder(e) && app.setSettings('traceShare', null)}
        onWheel={wheel}
      />
    </div>
  );
}
