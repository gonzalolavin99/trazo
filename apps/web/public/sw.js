/**
 * App shell service worker (TZ-36, PLAN §8.2): lets the app start with no
 * network. The board itself comes from IndexedDB, so only the shell is
 * cached here: index.html and the hashed /assets/ files.
 *
 * - Navigations: network first (to pick up new releases), cached shell when offline.
 * - /assets/*: cache first; file names carry a content hash, so they never change.
 * - Everything else (the API, the WebSocket, other origins) is left alone.
 *
 * It is registered as /sw.js?v=<release>: a new release is a new script, which
 * installs a new cache and deletes the old ones.
 */
/// <reference lib="webworker" />

const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev';
const CACHE = `trazo-shell-${VERSION}`;
const SHELL = '/index.html';

/** The shell and the assets it references, found in the HTML itself. */
async function precache() {
  const cache = await caches.open(CACHE);
  const response = await fetch(SHELL, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`Shell fetch failed: ${response.status}`);
  const html = await response.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await cache.put(SHELL, response);
  await cache.addAll(assets);
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith('trazo-shell-') && n !== CACHE)
          .map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // Every route is the single-page app: /, /b/<id>.
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(SHELL, { ignoreVary: true });
        return cached || Response.error();
      }),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        // Hashed assets never change: ignore `Vary` (e.g. Origin on module scripts).
        const cached = await caches.match(request, { ignoreVary: true });
        if (cached) return cached;
        const response = await fetch(request);
        // Lazy chunks loaded later are kept too.
        if (response.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      })(),
    );
  }
});
