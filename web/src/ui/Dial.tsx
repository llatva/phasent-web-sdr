import { createSignal, Index, Show } from 'solid-js';
import type { App } from '../app';
import { formatHz, parseKhz } from './format';

const DIGITS = 8;

/** Frequency display. Every digit can be scrolled, clicked or typed over. */
export function Dial(props: { app: App }) {
  const [editing, setEditing] = createSignal<string>();
  const digits = () => String(Math.max(0, props.app.settings.dialHz)).padStart(DIGITS, '0').split('');
  const change = (k: number, dir: number) => props.app.tune(props.app.settings.dialHz + dir * 10 ** (digits().length - 1 - k));
  const leading = (k: number) => digits().slice(0, k + 1).every((d) => d === '0');
  const separator = (k: number) => k > 0 && (digits().length - k) % 3 === 0;

  function commit(text: string): void {
    const hz = parseKhz(text);
    setEditing(undefined);
    if (hz) props.app.tune(hz);
  }

  return (
    <Show
      when={editing() !== undefined}
      fallback={
        <div
          class="dial"
          role="spinbutton"
          tabIndex={0}
          aria-label="Frequency in hertz. Type a number for direct entry in kilohertz."
          aria-valuenow={props.app.settings.dialHz}
          aria-valuetext={`${formatHz(props.app.settings.dialHz)} hertz`}
          title="Scroll or click a digit to change it. Double-click to type a frequency."
          onDblClick={() => setEditing('')}
          onKeyDown={(e) => {
            if (/^\d$/.test(e.key)) {
              e.preventDefault();
              e.stopPropagation();
              setEditing(e.key);
            } else if (e.key === 'Enter') setEditing('');
          }}
        >
          <Index each={digits()}>
            {(d, k) => (
              <>
                <Show when={separator(k)}>
                  <i classList={{ off: leading(k - 1) }}>.</i>
                </Show>
                <b
                  classList={{ off: leading(k) }}
                  onWheel={(e) => {
                    e.preventDefault();
                    change(k, e.deltaY < 0 ? 1 : -1);
                  }}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    // A finger covers several digits, so a tap opens the editor.
                    if ((e as unknown as PointerEvent).pointerType === 'touch') return void setEditing('');
                    // The second click of a double-click opens the editor.
                    if (e.detail < 2) change(k, e.clientY < r.top + r.height / 2 ? 1 : -1);
                  }}
                >
                  {d()}
                </b>
              </>
            )}
          </Index>
        </div>
      }
    >
      <input
        class="dial-input"
        inputMode="decimal"
        aria-label="Frequency in kilohertz"
        placeholder="kHz"
        value={editing()}
        ref={(el) => queueMicrotask(() => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(e.currentTarget.value);
          if (e.key === 'Escape') setEditing(undefined);
        }}
        onBlur={() => setEditing(undefined)}
      />
    </Show>
  );
}
