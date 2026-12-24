// Guarda la app (no los datos) para que funcione sin internet.
const CACHE = 'cuentas-casa-app';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'xls.js', 'manifest.webmanifest', 'portada.svg','icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Primero internet (para recibir mejoras); si no hay, la copia guardada
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
    }
    return response;
  }).catch(() => caches.match(e.request)));
});
