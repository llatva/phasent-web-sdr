import { createEffect, createResource, createSignal, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '../app';
import { DEFAULTS, TRANSITION, WINDOWS, type WindowName } from '../settings/settings';
import { Section, Select, Slider } from './controls';

/** Lowest level in the plot, in dB. */
const BOTTOM = -120;
const HEIGHT = 96;

/** Window and steepness of the channel filter, with its true response. */
export function FilterDesign(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const set = app.setSettings;
  const [response] = createResource(() => app.filterDesign(), (d) => app.engine.filterResponse(d));
  const info = () => {
    const r = response.latest;
    if (!r) return '';
    return `${r.taps} taps, ${((1000 * (r.taps - 1)) / 2 / r.rate).toFixed(0)} ms delay`;
  };

  return (
    <Section app={app} title="Filter design">
      <Select label="Window" value={s.filterWindow} onChange={(v: WindowName) => set('filterWindow', v)}
        options={(Object.keys(WINDOWS) as WindowName[]).map((w) => [w, WINDOWS[w]] as const)} />
      <Show when={s.filterWindow === 'kaiser'}>
        <Slider label="Stopband" min={30} max={100} value={s.filterStopDb} text={`−${s.filterStopDb} dB`} reset={DEFAULTS.filterStopDb}
          onInput={(v) => set('filterStopDb', v)} />
      </Show>
      <label class="select">
        <span>Transition (Hz)</span>
        <input inputMode="decimal" placeholder="Automatic" value={s.filterTransition || ''}
          title={`From passband to stopband, ${TRANSITION.min} to ${TRANSITION.max} Hz. Narrower separates closer signals but adds delay and ringing. Empty: automatic`}
          onChange={(e) => {
            const text = e.currentTarget.value.trim().replace(',', '.');
            const hz = Number(text);
            if (!text) set('filterTransition', 0);
            else if (hz > 0) set('filterTransition', Math.min(TRANSITION.max, Math.max(TRANSITION.min, hz)));
            e.currentTarget.value = String(s.filterTransition || '');
          }} />
      </label>
      <Show when={response.latest}>{(r) => <Plot app={app} db={r().db} span={r().span} />}</Show>
      <p class="note" data-testid="filter-info">{info()}</p>
    </Section>
  );
}

function Plot(props: { app: App; db: Float32Array; span: number }) {
  let canvas!: HTMLCanvasElement;
  const [width, setWidth] = createSignal(0);
  onMount(() => {
    const observer = new ResizeObserver(() => setWidth(canvas.clientWidth));
    observer.observe(canvas);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    const w = width();
    if (!w) return;
    const { ui } = props.app.theme();
    const { lo, hi } = props.app.filter();
    const dpr = devicePixelRatio;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
    const c = canvas.getContext('2d')!;
    c.scale(dpr, dpr);
    c.font = '11px ui-monospace, Consolas, monospace';
    const y = (db: number) => 4 + ((HEIGHT - 20) * Math.min(0, Math.max(BOTTOM, db))) / BOTTOM;
    for (let db = 0; db >= BOTTOM; db -= 40) {
      c.fillStyle = ui.line;
      c.fillRect(0, Math.round(y(db)), w, 1);
      c.fillStyle = ui.dim;
      if (db) c.fillText(String(db), 2, y(db) - 2);
    }
    const { db, span } = props;
    const half = w / 2;
    c.beginPath();
    for (let x = 0; x <= w; x++) {
      const at = (Math.abs(x - half) / half) * (db.length - 1);
      c.lineTo(x, y(db[Math.round(at)]));
    }
    c.strokeStyle = ui.accent;
    c.lineWidth = 1.5;
    c.stroke();
    // The band edges relative to the dial, where the filter is at -6 dB.
    c.fillStyle = ui.dim;
    c.textAlign = 'center';
    for (const hz of [lo, hi]) {
      const x = half + ((hz - (lo + hi) / 2) / span) * half;
      c.fillRect(Math.round(x), y(0), 1, y(BOTTOM) - y(0));
      c.fillText(String(hz), x, HEIGHT - 3);
    }
  });
  return <canvas ref={canvas} class="response" style={{ height: `${HEIGHT}px` }} role="img" aria-label="Frequency response of the filter, 0 to −120 dB" />;
}
