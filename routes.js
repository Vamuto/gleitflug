// Routen sichern und importieren: GPX-Dateien (Route mit Wegpunkten) und die Liste in der App
const NS = 'https://vamuto.github.io/gleitflug/gpx/1';
const MAX_POINTS = 300;

const inRange = (v, lo, hi) => (typeof v === 'number' && v >= lo && v <= hi ? v : null);
const toNum = (s) => (s === undefined || String(s).trim() === '' ? null : Number(s));
const text = (s, max = 80) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/** Prüft und vereinheitlicht eine Route; wirft bei unbrauchbaren Daten einen Fehler mit Text für die Anzeige */
export function clean({ name, startAlt, ratio, points, saved }) {
  if (!Array.isArray(points) || !points.length) throw new Error('Die Datei enthält keine Wegpunkte.');
  if (points.length > MAX_POINTS) throw new Error(`Die Route hat ${points.length} Punkte, möglich sind höchstens ${MAX_POINTS}.`);
  return {
    name: text(name),
    saved: Number.isFinite(saved) ? saved : Date.now(),
    startAlt: inRange(startAlt, 0, 9000),
    ratio: inRange(ratio, 1, 25),
    points: points.map((p) => {
      const lat = inRange(p.lat, -85, 85), lng = inRange(p.lng, -180, 180);
      if (lat === null || lng === null) throw new Error('Die Datei enthält ungültige Koordinaten.');
      const out = { lat: +lat.toFixed(6), lng: +lng.toFixed(6), name: text(p.name) };
      const climb = inRange(p.climbTo, 1, 9000);
      if (climb !== null) { out.climbTo = climb; if (p.auto) out.auto = true; }
      return out;
    }),
  };
}
/** Gleicher Inhalt, unabhängig von Name und Datum */
export const sameRoute = (a, b) => JSON.stringify([a.points, a.startAlt, a.ratio]) === JSON.stringify([b.points, b.startAlt, b.ratio]);
/** Freier Name: „Tour“, „Tour (2)“, … */
export function freeName(name, taken) {
  for (let i = 1; ; i++) { const n = i === 1 ? name : `${name} (${i})`; if (!taken.includes(n)) return n; }
}
export const fileName = (name) => `${text(name).replace(/[\\/:*?"<>|]+/g, '-').replace(/^[. ]+|[. ]+$/g, '') || 'Route'}.gpx`;

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export function toGpx(route) {
  const r = clean(route);
  const points = r.points.map((p, i) => `    <rtept lat="${p.lat}" lon="${p.lng}">
      <name>${esc(p.name || (i ? `Punkt ${i}` : 'Start'))}</name>
      <extensions><gf:point${p.name ? '' : ' unnamed="1"'}${p.climbTo ? ` climbTo="${p.climbTo}"${p.auto ? ' auto="1"' : ''}` : ''}/></extensions>
    </rtept>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Gleitflug" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gf="${NS}">
  <rte>
    <name>${esc(r.name)}</name>
    <extensions><gf:route${r.startAlt === null ? '' : ` startAlt="${r.startAlt}"`}${r.ratio === null ? '' : ` ratio="${r.ratio}"`}/></extensions>
${points}
  </rte>
</gpx>
`;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(#x?[0-9a-f]+|\w+);/gi, (all, cdata, e) => {
  if (cdata !== undefined) return cdata;
  if (e[0] !== '#') return ENTITIES[e] ?? all;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
const elements = (xml, tag) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${tag}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}\\s*>)`, 'g'))].map((m) => ({ head: m[1] ?? '', body: m[2] ?? '' }));
const attr = (el, key) => { const m = el?.head.match(new RegExp(`\\s${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)); return m ? decode(m[1] ?? m[2]) : undefined; };
const nameIn = (body) => { const n = elements(body, 'name')[0]; return n ? decode(n.body) : ''; };

/** Liest eine Route aus GPX, auch aus anderen Programmen: erste Route, sonst die Wegpunkte in Dateireihenfolge */
export function fromGpx(source) {
  const xml = String(source).replace(/<!--[\s\S]*?-->/g, '');
  if (!/<(?:[\w-]+:)?gpx[\s>]/.test(xml)) throw new Error('Das ist keine GPX-Datei.');
  const rte = elements(xml, 'rte').find((r) => elements(r.body, 'rtept').length);
  const found = rte ? elements(rte.body, 'rtept') : elements(xml, 'wpt');
  if (!found.length && /<(?:[\w-]+:)?trkpt\s/.test(xml)) throw new Error('Die Datei enthält nur einen geflogenen Track, keine geplante Route.');
  const extra = rte && elements(rte.body, 'route')[0];
  return clean({
    name: (rte && nameIn(rte.body.replace(/<(?:[\w-]+:)?rtept[\s>][\s\S]*/, ''))) || nameIn(elements(xml, 'metadata')[0]?.body ?? ''),
    startAlt: toNum(attr(extra, 'startAlt')),
    ratio: toNum(attr(extra, 'ratio')),
    points: found.map((p) => {
      const mine = elements(p.body, 'point')[0];
      return { lat: toNum(attr(p, 'lat')), lng: toNum(attr(p, 'lon')), name: attr(mine, 'unnamed') ? '' : nameIn(p.body), climbTo: toNum(attr(mine, 'climbTo')), auto: attr(mine, 'auto') === '1' };
    }),
  });
}
