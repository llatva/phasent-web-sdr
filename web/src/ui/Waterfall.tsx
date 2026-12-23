import { createEffect, createSignal, onCleanup, onMount } from 'solid-js';
import { MIN_SPAN, type App } from '../app';
import { bandsIn } from '../settings/bands';
import { waterfallMarks } from '../settings/themes';
import type { Bookmark } from '../settings/settings';
import { Stat } from '../shared/types';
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
    const top = app.traceHeight();
    const font = FONTS[app.theme().font ?? 'normal'];
    c.font = font.axis;

    // Level grid of the trace, 20 dB apart.
    const min = app.engine.stats[Stat.RangeMin];
    const max = app.engine.stats[Stat.RangeMax] + 10;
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
    const y = e.clientY - host.getBoundingClientRect().top;
    const x = localX(e);
    return labels.find((l) => x >= l.x0 && x <= l.x1 && y >= l.y && y <= l.y + 17)?.bookmark;
  };

  createEffect(draw);
  // A canvas does not redraw by itself when its font has loaded.
  createEffect(() => {
    if (app.theme().font === 'retro') void document.fonts.load(FONTS.retro.axis).then(draw, () => {});
  });

  type Drag = { kind: 'lo' | 'hi' | 'pan' | 'border' | 'range'; x: number; y: number; mid: number; trace: number; moved: boolean };
  let drag: Drag | undefined;

  function edgeAt(e: MouseEvent): 'lo' | 'hi' | undefined {
    const x = localX(e);
    const near = reach(e).edge;
    const [a, b] = edges();
    // When zoomed far out the edges overlap; then a click should tune.
    if (b - a < 3 * near) return undefined;
    return Math.abs(x - a) <= near ? 'lo' : Math.abs(x - b) <= near ? 'hi' : undefined;
  }

  const localX = (e: MouseEvent) => e.clientX - host.getBoundingClientRect().left;
  const isBorder = (e: MouseEvent) => Math.abs(e.clientY - host.getBoundingClientRect().top - app.traceHeight()) <= reach(e).border;

  /** Fingers on the waterfall, by pointer id, and the state when the second one came down. */
  const fingers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; span: number; rel: number } | undefined;

  function spread(): { distance: number; at: number } {
    const [a, b] = [...fingers.values()];
    return { distance: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), at: (a.x + b.x) / 2 / size().w - 0.5 };
  }

  function lift(e: PointerEvent): void {
    fingers.delete(e.pointerId);
    if (fingers.size < 2) pinch = undefined;
  }

  function down(e: PointerEvent): void {
    if (e.button !== 0 || !app.running()) return;
    overlay.setPointerCapture(e.pointerId);
    const x = localX(e);
    if (isTouch(e)) {
      fingers.set(e.pointerId, { x, y: e.clientY });
      if (fingers.size > 1) {
        // No drag any more, so lifting the fingers does not tune.
        drag = undefined;
        const { distance, at } = spread();
        const { mid, span } = app.view();
        pinch = fingers.size === 2 ? { distance, span, rel: mid + at * span } : undefined;
        return;
      }
    }
    const kind = isBorder(e) ? 'border' : e.shiftKey ? 'range' : ((labelAt(e) ? undefined : edgeAt(e)) ?? 'pan');
    drag = { kind, x, y: e.clientY, mid: app.view().mid, trace: app.traceHeight(), moved: false };
  }

  function move(e: PointerEvent): void {
    const x = localX(e);
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x, y: e.clientY });
    if (pinch) {
      // The frequency between the fingers stays between them.
      const { distance, at } = spread();
      const span = Math.min(app.rate(), Math.max(MIN_SPAN, (pinch.span * pinch.distance) / distance));
      app.setView(pinch.rel - at * span, span);
      return;
    }
    if (!drag) {
      // A finger does not hover.
      if (isTouch(e)) return;
      const border = !!app.running() && isBorder(e);
      setOnBorder(border);
      setHover(app.running() && !border ? x : undefined);
      setCursor(!app.running() ? 'default' : border ? 'ns-resize' : labelAt(e) ? 'pointer' : edgeAt(e) ? 'ew-resize' : 'crosshair');
      return;
    }
    if (drag.kind === 'border') {
      if (e.clientY !== drag.y) app.setTraceHeight(drag.trace + e.clientY - drag.y);
      return;
    }
    if (Math.abs(x - drag.x) > reach(e).slip) drag.moved = true;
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
    const chosen = range();
    setRange(undefined);
    // A few pixels are a slip of the hand, not a range.
    if (chosen && Math.abs(chosen[1] - chosen[0]) >= 8)
      app.setView((hzAt(chosen[0]) + hzAt(chosen[1])) / 2 - app.centre(), Math.abs(chosen[1] - chosen[0]) * hzPerPx());
    if (drag && drag.kind !== 'border' && !drag.moved) {
      const { step } = app.settings;
      const b = labelAt(e);
      if (b) app.recall(b);
      else app.tune(Math.round(hzAt(localX(e)) / step) * step);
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
    const rel = localX(e) / size().w - 0.5;
    const next = Math.min(app.rate(), Math.max(MIN_SPAN, span * Math.exp(Math.max(-1, Math.min(1, delta / 300)))));
    app.setView(mid + rel * (span - next), next);
  }

  return (
    <div class="waterfall" ref={host}>
      <canvas ref={glCanvas} />
      <canvas
        ref={overlay}
        style={{ cursor: cursor() }}
        aria-label="Spectrum and waterfall. Click to tune, drag to pan, scroll, pinch or Shift + drag to zoom."
        role="img"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={(e) => {
          lift(e);
          drag = undefined;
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
