'use strict';
importScripts('core.js');
const CACHE = 'field-v6', FILES = ['./', 'index.html', 'app.js', 'exif.js', 'video.js', 'quotes.js', 'mediabunny.js', 'core.js', 'app.css', 'logo.svg', 'bg.svg', 'heebo-hebrew-400.woff2', 'heebo-hebrew-700.woff2', 'heebo-hebrew-900.woff2', 'heebo-latin-400.woff2', 'heebo-latin-700.woff2', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('field-') && x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('/setup.html')) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, {ignoreSearch: true})).then(r => r || fetch(e.request)));
});
/* Android wakes this up when reception is back, even if the app is closed */
self.addEventListener('sync', e => {
  if (e.tag !== 'send') return;
  e.waitUntil(flush().then(async r => {
    (await self.clients.matchAll()).forEach(c => c.postMessage('sent'));
    if (r.left && r.err !== 'auth') throw new Error('try again later');
  }));
});
