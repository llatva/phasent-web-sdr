/** Installing the app, updating the copy kept for offline use, and starting on hosts without special headers. */
import { createSignal } from 'solid-js';

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>;
}

const [waiting, setWaiting] = createSignal<ServiceWorker>();
const [prompt, setPrompt] = createSignal<InstallPrompt>();

/** A new version has been stored and can be started. */
export const updateReady = () => waiting() !== undefined;
/** The browser offers to install the app, and it is not installed yet. */
export const canInstall = () => prompt() !== undefined;

export async function install(): Promise<void> {
  const p = prompt();
  setPrompt(undefined); // Each prompt works once.
  await p?.prompt();
}

export function update(): void {
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waiting()?.postMessage('update');
}

const register = () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
const available = () => import.meta.env.PROD && 'serviceWorker' in navigator;
const RELOADED = 'phasent-web-sdr-reloaded';

/**
 * On a host that does not send the COOP and COEP headers, the service worker
 * adds them, but only to pages loaded after it has started. So the first visit
 * needs one reload. Resolves to false if that cannot help.
 */
export async function reloadIsolated(): Promise<boolean> {
  const again = sessionStorage.getItem(RELOADED) !== null;
  sessionStorage.removeItem(RELOADED);
  if (again || !available()) return false;
  try {
    const r = await register();
    await new Promise<void>((resolve, reject) => {
      const w = r.active ?? r.waiting ?? r.installing;
      const check = () => (w?.state === 'activated' ? resolve() : w?.state === 'redundant' && reject(new Error('Installation failed')));
      w?.addEventListener('statechange', check);
      check();
    });
  } catch {
    return false;
  }
  sessionStorage.setItem(RELOADED, '1');
  location.reload();
  return true;
}

export function startOffline(): void {
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // Shown as a button on the start page instead.
    setPrompt(e as InstallPrompt);
  });
  addEventListener('appinstalled', () => setPrompt(undefined));
  if (!available()) return;
  register().then(
    (r) => {
      // Without a controller this is the first visit, not an update.
      const check = (w: ServiceWorker | null) => w?.state === 'installed' && navigator.serviceWorker.controller && setWaiting(w);
      check(r.waiting);
      r.addEventListener('updatefound', () => {
        const w = r.installing;
        w?.addEventListener('statechange', () => check(w));
      });
    },
    (e) => console.warn('Offline use is not available:', e), // For example in a private window.
  );
}
