// Keeps a copy of the app on the tablet so it opens without internet.
// Change the number whenever any other file here changes, or tablets keep the old version.
const CACHE = 'meal-tracker-11';
const FILES = ['./', 'app.js', 'scan.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('meal-tracker-') && k !== CACHE).map(k => caches.delete(k))))));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).origin !== location.origin) return e.respondWith(Response.error()); // the app has no business with other sites
  if (e.request.method === 'GET') e.respondWith((async () => {
    const cache = await caches.open(CACHE), hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const answer = await fetch(e.request);
    // The card reader is large, so it is kept only once someone uses it.
    if (answer.ok && e.request.url.includes('/ocr/')) await cache.put(e.request, answer.clone()).catch(() => {});
    return answer;
  })());
});
