// GlitchGrid service worker: keeps the app shell available offline and loads fast.
// Data always comes live from Supabase (other origins are never cached here).
const CACHE = 'glitchgrid-v11';
const SHELL = ['./', 'index.html', 'styles.css?v=14', 'app.js?v=15', 'config.js?v=12', 'manifest.webmanifest',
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
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Network first (so updates appear straight away), cache as fallback when offline.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: url.pathname.endsWith('/') || url.pathname.endsWith('index.html') })
      .then((r) => r || caches.match('index.html')))
  );
});

// ---------------------------------------------------------------- push notifications
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'GlitchGrid', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'GlitchGrid', {
    body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png',
    tag: d.tag || undefined, data: { id: d.id || null, url: d.url || './' },
  }));
});

// Tapping one opens GlitchGrid on what it's about (using the open window if there is one).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const url = new URL(data.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.registration.scope));
    if (open) { open.postMessage({ gg: 'open-notification', id: data.id }); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
