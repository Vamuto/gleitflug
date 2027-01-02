const SHELL = 'shell-v16', TILES = 'tiles-v1', MAX_TILES = 2500;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'glide.js', 'score.js', 'routes.js', 'demo.js', 'undo.js', 'wind.js', 'wind-sources.js', 'wind-stations.json', 'terrain.js', 'sites.json', 'airspace.js', 'airspaces.json', 'manifest.webmanifest',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const TILE_HOSTS = /(^|\.)(opentopomap\.org|tile\.openstreetmap\.org|s3\.amazonaws\.com|bayernwolke\.de|kartetirol\.at|wmts\.geo\.admin\.ch|data\.geopf\.fr|thermal\.kk7\.ch)$/;

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== SHELL && k !== TILES) await caches.delete(k);
  await self.clients.claim();
})()));

let puts = 0;
async function store(cache, key, res) {
  await cache.put(key, res).catch(() => {});
  if (++puts % 100) return;
  const keys = await cache.keys();
  // Älteste Kartenbilder zuerst löschen, Geländedaten behalten
  const maps = keys.filter((k) => !k.url.includes('elevation-tiles'));
  for (const k of maps.slice(0, Math.max(0, maps.length - MAX_TILES))) await cache.delete(k);
}
// KK7 bietet HTTP/3 an, das in manchen Netzen hängen bleibt: nach 5 s abbrechen und noch einmal versuchen
async function patient(req) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 5000);
  try { return await fetch(req, { signal: stop.signal }); } catch { return await fetch(req); } finally { clearTimeout(timer); }
}
async function tile(req, e) {
  const cache = await caches.open(TILES);
  // KK7 erneuert seine Karten: je Monat neu laden, ohne Netz die ältere Fassung zeigen
  const monthly = req.url.includes('//thermal.kk7.ch/');
  const key = monthly ? `${req.url}&month=${new Date().toISOString().slice(0, 7)}` : req.url;
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await (monthly ? patient(req) : fetch(req)).catch(async (err) => {
    const old = monthly && await cache.match(req.url, { ignoreSearch: true });
    if (old) return old;
    throw err;
  });
  // Erst ausliefern, nebenbei speichern: auf das Speichern zu warten blockiert große Kacheln
  if (res.ok) e.waitUntil(store(cache, key, res.clone()));
  return res;
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (TILE_HOSTS.test(url.hostname)) { e.respondWith(tile(e.request, e)); return; }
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
