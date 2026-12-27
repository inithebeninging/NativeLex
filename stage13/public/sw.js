/** Stage 13 service worker. Two strategies, deliberately NOT one hardcoded precache list --
 * Vite's build output has content-hashed filenames that change every build, so a hand-written
 * ASSETS array (like Stage1's simpler app used) would silently go stale. Instead:
 *
 * 1. App shell (navigations, /assets/*): cache-first, falling back to network, under a
 *    VERSIONED cache name (SHELL_CACHE) that must be bumped by hand on a real app update --
 *    this is the standard "atomic app update" PWA pattern.
 * 2. Content chunks (/data/*, /config/*): stale-while-revalidate -- serve the cached copy
 *    instantly if present, but always re-fetch in the background and update the cache, so a
 *    bumped contentVersion in manifest.json is picked up automatically next time the device is
 *    online, with no service-worker version bump required.
 *
 * IndexedDB (all learning records: FSRS cards, mastery, waves, lexicon entries) is a completely
 * separate browser storage mechanism from the Cache Storage API this file uses -- bumping
 * SHELL_CACHE and deleting old caches below NEVER touches IndexedDB. Records are not deleted by
 * an app update by construction, not by carefulness alone.
 */
const SHELL_CACHE = 'nativelex-shell-v1';
const CONTENT_CACHE = 'nativelex-content-v1';
const SHELL_ASSETS = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => (k.startsWith('nativelex-shell-') && k !== SHELL_CACHE) || (k.startsWith('nativelex-content-') && k !== CONTENT_CACHE))
        .map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

function isContentRequest(url) {
  return url.pathname.includes('/data/') || url.pathname.includes('/config/');
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok) caches.open(SHELL_CACHE).then((cache) => cache.put('./index.html', response.clone()));
          return response;
        })
        .catch(async () => (await caches.match('./index.html')) || (await caches.match('./')))
    );
    return;
  }

  if (isContentRequest(url)) {
    event.respondWith(
      caches.open(CONTENT_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        const network = fetch(event.request)
          .then((response) => {
            if (response.ok) cache.put(event.request, response.clone());
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  if (url.pathname.includes('/assets/') || SHELL_ASSETS.some((asset) => new URL(asset, self.location.href).href === url.href)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const response = await fetch(event.request);
        if (response.ok) cache.put(event.request, response.clone());
        return response;
      })
    );
  }
});
