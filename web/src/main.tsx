import { render } from 'solid-js/web';
import './style.css';
import { makeApp } from './app';
import { Shell } from './ui/Shell';

const root = document.getElementById('app')!;
const missing = [
  !crossOriginIsolated && 'The server must send the COOP and COEP headers (see PLAN.md, section 14), over HTTPS or on localhost.',
  typeof AudioWorkletNode === 'undefined' && 'This browser has no AudioWorklet.',
  typeof OffscreenCanvas === 'undefined' && 'This browser has no OffscreenCanvas.',
  !('waitAsync' in Atomics) && 'This browser has no Atomics.waitAsync.',
].filter((m): m is string => m !== false);

if (missing.length) {
  render(
    () => (
      <main class="unsupported">
        <h1>PhasentRX Web SDR can’t start here</h1>
        <ul>{missing.map((m) => <li>{m}</li>)}</ul>
        <p>Use a current desktop version of Chrome, Edge or Chromium.</p>
      </main>
    ),
    root,
  );
} else {
  const app = makeApp();
  // For the browser tests and for debugging from the console.
  Object.assign(globalThis, { phasent: app });
  render(() => <Shell app={app} />, root);
}
