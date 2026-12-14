// GlitchGrid service worker: keeps the app shell available offline and loads fast.
// Data always comes live from the backend; the app keeps its own last-synced copy.
const CACHE = 'glitchgrid-v1';
const SHELL = ['./', 'index.html', 'styles.css?v=1', 'app.js?v=1', 'config.js?v=1', 'manifest.webmanifest',
  'icons/logo.png', 'icons/icon-192.png', 'icons/favicon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // backend + Google sign-in go straight to the network
  // Network first (so updates appear straight away), cache as fallback when offline.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: url.pathname.endsWith('/') || url.pathname.endsWith('index.html') })
      .then((r) => r || caches.match('index.html')))
  );
});
