import { createEffect, createSignal, on, Show } from 'solid-js';
import type { App } from '../app';

/** Decoded Morse over the newest end of the page: it grows upwards from the status row. */
export function CwText(props: { app: App }) {
  const app = props.app;
  let box!: HTMLDivElement;
  // Scrolling back to read must not be undone by new text.
  const [follow, setFollow] = createSignal(true);
  const [copied, setCopied] = createSignal(false);

  createEffect(on([app.cwText, follow], () => {
    setCopied(false);
    if (follow()) box.scrollTop = box.scrollHeight;
  }));

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(app.cwText());
      setCopied(true);
    } catch {
      app.setMessage('The browser did not allow copying. Select the text and copy it instead.');
    }
  }

  return (
    <section class="cw" aria-label="Decoded Morse">
      <div class="cw-text" ref={box} role="log" tabIndex={0} onScroll={() => setFollow(box.scrollHeight - box.scrollTop - box.clientHeight < 8)}>
        {app.cwText() || <span class="dim">Listening for Morse…</span>}
      </div>
      <div class="cw-side">
        <span>{app.cwWpm() ? `${app.cwWpm()} WPM` : '– WPM'}</span>
        <Show when={app.cwText()}>
          <button onClick={() => void copy()}>{copied() ? 'Copied' : 'Copy'}</button>
          <button onClick={app.clearCwText}>Clear</button>
        </Show>
      </div>
    </section>
  );
}
