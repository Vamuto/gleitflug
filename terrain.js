// Geländehöhen aus den freien Terrarium-Kacheln (AWS Open Data / Mapzen Terrain Tiles)
const Z = 12, SIZE = 256;
const tiles = new Map(); // "x/y" -> Float32Array | 'loading' | {retry: ms}
let changed = () => {};
export const onTerrain = (fn) => { changed = fn; };

function pixel(p) {
  const n = 2 ** Z * SIZE;
  const s = Math.sin((p.lat * Math.PI) / 180);
  return [((p.lng + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

function load(x, y) {
  const key = `${x}/${y}`;
  const cur = tiles.get(key);
  if (cur && (cur === 'loading' || cur instanceof Float32Array || cur.retry > Date.now())) return;
  tiles.set(key, 'loading');
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = c.height = SIZE;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
    const out = new Float32Array(SIZE * SIZE);
    for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
    tiles.set(key, out);
    changed();
  };
  img.onerror = () => { tiles.set(key, { retry: Date.now() + 15000 }); changed(); };
  img.src = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`;
}

/** Geländehöhe in m, oder null solange die Kachel fehlt (wird dann nachgeladen). */
export function ground(p) {
  const [px, py] = pixel(p);
  const x = Math.floor(px / SIZE), y = Math.floor(py / SIZE);
  const t = tiles.get(`${x}/${y}`);
  if (!(t instanceof Float32Array)) { load(x, y); return null; }
  return t[Math.floor(py - y * SIZE) * SIZE + Math.floor(px - x * SIZE)];
}

/** Lädt auch die Nachbarkacheln (je rund 7 km), damit Umwege ohne Netz abgedeckt sind. */
export function preload(points) {
  for (const p of points) {
    const [px, py] = pixel(p);
    const x = Math.floor(px / SIZE), y = Math.floor(py / SIZE);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) load(x + dx, y + dy);
  }
}

export const terrainFailed = () => [...tiles.values()].some((t) => t.retry);
