/**
 * Service worker: keeps the whole app in the browser, so that it starts
 * without a network. The build fills in the two constants (vite.config.ts).
 *
 * A new version is stored next to the old one and takes over when the user
 * agrees or when all windows are closed, never in the middle of reception.
 */
const VERSION = '__SW_VERSION__';
const FILES = ['__SW_FILES__'];
const PREFIX = 'phasent-web-sdr-';

/** Adds the headers that SharedArrayBuffer needs, for hosts that cannot send them. */
function isolated(res) {
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(PREFIX + VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith(PREFIX) && name !== PREFIX + VERSION) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'update') void self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(PREFIX + VERSION);
      return isolated((await cache.match(e.request, { ignoreSearch: true, ignoreVary: true })) ?? (await fetch(e.request)));
    })(),
  );
});
