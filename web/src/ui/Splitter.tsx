import { createSignal } from 'solid-js';
import type { App } from '../app';
import { DEFAULTS, PANEL_WIDTH } from '../settings/settings';

/** Dragged narrower than this, a panel snaps closed. */
const SNAP_PX = 130;
const KEY_STEP = 20;

/** The draggable border of a side panel. It stays at the window edge when the panel is closed. */
export function Splitter(props: { app: App; side: 'left' | 'right' }) {
  const { settings, setSettings } = props.app;
  // Each splitter keeps its side for life.
  const { side } = props;
  const open = `${side}Open` as const;
  const width = `${side}Width` as const;
  const sign = side === 'left' ? 1 : -1;
  const [dragging, setDragging] = createSignal(false);
  let from = { x: 0, shown: 0, width: 0 };

  // style.css limits the shown width in the same way.
  const max = () => Math.max(PANEL_WIDTH.min, Math.min(PANEL_WIDTH.max, Math.floor(innerWidth * 0.4)));
  const shown = () => (settings[open] ? Math.min(settings[width], max()) : 0);

  function resize(px: number, whenClosed: number): void {
    if (px < SNAP_PX) setSettings({ [open]: false, [width]: whenClosed });
    else setSettings({ [open]: true, [width]: Math.round(Math.max(PANEL_WIDTH.min, Math.min(max(), px))) });
  }

  function down(e: PointerEvent & { currentTarget: HTMLElement }): void {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    from = { x: e.clientX, shown: shown(), width: settings[width] };
    setDragging(true);
  }

  function move(e: PointerEvent): void {
    // A closed panel must not open from a click that shakes a little.
    if (dragging() && e.clientX !== from.x) resize(from.shown + sign * (e.clientX - from.x), from.width);
  }

  function key(e: KeyboardEvent): void {
    const direction = e.key === 'ArrowRight' ? sign : e.key === 'ArrowLeft' ? -sign : 0;
    if (!direction || e.ctrlKey || e.metaKey || e.altKey) return;
    // Elsewhere the arrow keys tune.
    e.preventDefault();
    e.stopPropagation();
    if (!settings[open]) {
      if (direction > 0) setSettings(open, true);
    } else if (direction < 0 && shown() <= PANEL_WIDTH.min) setSettings(open, false);
    else resize(shown() + direction * KEY_STEP, settings[width]);
  }

  return (
    <div class={`splitter ${side}-edge`} classList={{ dragging: dragging() }} role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={side === 'left' ? 'Width of the receiver panel' : 'Width of the view panel'}
      aria-valuenow={shown()} aria-valuemin={0} aria-valuemax={max()} title="Drag to resize, double-click to reset"
      onPointerDown={down} onPointerMove={move} onPointerUp={() => setDragging(false)} onPointerCancel={() => setDragging(false)}
      onDblClick={() => setSettings({ [open]: true, [width]: DEFAULTS[width] })} on:keydown={key} />
  );
}
