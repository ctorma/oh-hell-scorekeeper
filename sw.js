// Offline support. Pages (the scorekeeper and the online table) and the shared rules file are
// fetched fresh when there's a connection and served from the cache when there isn't. Other static
// files come from the cache. The video streams from the network and isn't cached.
const VERSION = 'v8';
const CACHE = 'oh-hell-' + VERSION;
const SHELL = [
  './',
  'index.html',
  'play/index.html',
  'lib/rules.js',
  'manifest.webmanifest',
  'fonts/bricolage.woff2',
  'fonts/atkinson-400.woff2',
  'fonts/atkinson-700.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'media/poster-rules.jpg',
  'media/poster-app.jpg',
  'media/poster-host.jpg',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('oh-hell-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('.mp4')) return;
  // The pages' update checks must see the live copy, never this cache.
  if (req.cache === 'no-store') return;

  // Each page is cached under its own name, so visiting one never replaces the other offline.
  const fresh = req.mode === 'navigate' || url.pathname.startsWith('/lib/');
  if (fresh) {
    const key = req.mode !== 'navigate' ? url.pathname.slice(1)
      : url.pathname.startsWith('/play') ? 'play/index.html' : 'index.html';
    event.respondWith(
      fetch(req)
        .then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)); } return res; })
        .catch(() => caches.match(key))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }))
  );
});
