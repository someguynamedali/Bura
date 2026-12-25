// Кэш для игры без интернета. VERSION и FILES подставляет сборка.
/* global VERSION, FILES */
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || /^\/(api|auth)\//.test(url.pathname)) return;
  const key = e.request.mode === 'navigate' && url.pathname === '/' ? '/' : e.request;
  e.respondWith(caches.open(VERSION).then((c) => c.match(key)).then((hit) => hit || fetch(e.request)));
});
