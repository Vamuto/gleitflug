const SHELL = 'shell-v2', TILES = 'tiles-v1', MAX_TILES = 2500;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'glide.js', 'terrain.js', 'manifest.webmanifest',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const TILE_HOSTS = /(^|\.)(opentopomap\.org|tile\.openstreetmap\.org|s3\.amazonaws\.com|bayernwolke\.de|kartetirol\.at|wmts\.geo\.admin\.ch|data\.geopf\.fr)$/;

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== SHELL && k !== TILES) await caches.delete(k);
  await self.clients.claim();
})()));

let puts = 0;
async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req.url, res.clone()).catch(() => {});
    if (++puts % 100 === 0) {
      const keys = await cache.keys();
      // Älteste Kartenbilder zuerst löschen, Geländedaten behalten
      const maps = keys.filter((k) => !k.url.includes('elevation-tiles'));
      for (const k of maps.slice(0, Math.max(0, maps.length - MAX_TILES))) await cache.delete(k);
    }
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (TILE_HOSTS.test(url.hostname)) { e.respondWith(tile(e.request)); return; }
  if (url.origin !== location.origin) return;
  // Sofort aus dem Speicher, im Hintergrund erneuern: startet auch mit schlechtem Empfang.
  e.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request, { cache: 'no-cache' }).then(async (r) => { if (r.ok) await cache.put(e.request, r.clone()); return r; });
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  })());
});
