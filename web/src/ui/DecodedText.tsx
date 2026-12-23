import { createEffect, createSignal, on, Show } from 'solid-js';
import type { App } from '../app';

/** Decoded Morse or digital text over the newest end of the page: it grows upwards from the status row. */
export function DecodedText(props: { app: App }) {
  const app = props.app;
  let box!: HTMLDivElement;
  // Scrolling back to read must not be undone by new text.
  const [follow, setFollow] = createSignal(true);
  const [copied, setCopied] = createSignal(false);

  createEffect(on([app.text, follow], () => {
    setCopied(false);
    if (follow()) box.scrollTop = box.scrollHeight;
  }));

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(app.text());
      setCopied(true);
    } catch {
      app.setMessage('The browser did not allow copying. Select the text and copy it instead.');
    }
  }

  return (
    <section class="cw" aria-label={`Decoded ${app.decoding()}`}>
      <div class="cw-text" ref={box} role="log" tabIndex={0} onScroll={() => setFollow(box.scrollHeight - box.scrollTop - box.clientHeight < 8)}>
        {app.text() || <span class="dim">Listening for {app.decoding()}…</span>}
      </div>
      <div class="cw-side">
        <span>{app.settings.mode === 'data' ? `${app.decoding()} ${app.locked() ? 'locked' : 'searching'}` : app.cwWpm() ? `${app.cwWpm()} WPM` : '– WPM'}</span>
        <Show when={app.text()}>
          <button onClick={() => void copy()}>{copied() ? 'Copied' : 'Copy'}</button>
          <button onClick={app.clearText}>Clear</button>
        </Show>
      </div>
    </section>
  );
}
