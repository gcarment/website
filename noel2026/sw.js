/* Cache local pour les berges : après une première ouverture, l’enquête reste disponible hors réseau. */
const CACHE = 'bobine-noel-2026-v1';

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './enigmes.json',
  './fonts/fraunces.woff2',
  './fonts/fraunces-italic.woff2',
  './fonts/nunito.woff2',
  './fonts/special-elite.woff2',
  './portraits/mina.jpg',
  './portraits/maxime.jpg',
  './portraits/jean.jpg',
  './portraits/edouard.jpg',
  './portraits/audrey.jpg',
  './portraits/margaux.jpg',
  './audio/appel-endroit.mp3',
  './audio/appel-envers.mp3'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function isApp(url) {
  return url.origin === self.location.origin && url.pathname.includes('/noel2026');
}

function networkFirst(request) {
  return fetch(request)
    .then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    })
    .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html')));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!isApp(url)) return;

  const light = /\.(html|js|css|json)$/.test(url.pathname) || url.pathname.endsWith('/noel2026/');
  if (light) {
    event.respondWith(networkFirst(request));
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
