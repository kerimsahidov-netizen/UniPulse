const CACHE = 'unipulse-pages-shell-v2';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'pages-analysis.js', 'reports.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'appeals_demo.csv', 'departments_demo.csv'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('unipulse-pages-shell-') && key !== CACHE).map(key => caches.delete(key)))));
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(request).then(response => {
    if (response.ok && SHELL.some(path => new URL(path, self.registration.scope).href === request.url)) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  }).catch(() => caches.match(request).then(cached => cached ||
    (request.mode === 'navigate' ? caches.match(new URL('./', self.registration.scope)) : Response.error()))));
});
