// Lufträume: Lage, Abstände und Verletzungen. Daten aus airspaces.json (tools/build-airspaces.py), ohne Browser-Abhängigkeiten
import { bearing, lerp } from './glide.js';

const DEG = 111195; // Meter je Breitengrad
export const KINDS = { CTR: 'Kontrollzone', CD: 'Kontrollierter Luftraum', R: 'Flugbeschränkungsgebiet', Q: 'Gefahren- oder Militärgebiet', TMZ: 'Transponderpflicht', RMZ: 'Funkpflicht' };

/**
 * Datei aufbereiten: Umrisse in Grad, umschließendes Rechteck, abgelaufene Einträge weg.
 * soft: nur zeitweise gesperrt. Kontrollzonen und Luftraum C/D gelten immer als aktiv, auch mit Betriebszeiten oder HX.
 */
export function unpack(data, today = new Date().toISOString().slice(0, 10)) {
  const ring = (p) => { const pts = []; for (let i = 0; i < p.length; i += 2) pts.push({ lat: p[i] / 1e5, lng: p[i + 1] / 1e5 }); return { pts, box: boxOf(pts) }; };
  const list = data.list.filter((a) => !a.v || a.v.some(([from, to]) => (!from || from <= today) && (!to || to >= today)))
    .map((a, id) => ({ id, name: fullName(a), kind: a.k, cls: a.c || '', lo: a.lo, hi: a.hi, when: a.t || '', soft: Boolean(a.t) && (a.k === 'R' || a.k === 'Q'), ...ring(a.p) }));
  return { list, cover: data.cover.map(ring), from: data.from, until: data.until };
}
const fullName = (a) => (a.k !== 'CD' || !a.c ? a.n : /^(TMA|CTA|AWY|LTA|MATZ)\b/.test(a.n) ? `${a.n} (${a.c})` : `Luftraum ${a.c} ${a.n}`);
const boxOf = (pts) => pts.reduce((b, p) => [Math.min(b[0], p.lat), Math.min(b[1], p.lng), Math.max(b[2], p.lat), Math.max(b[3], p.lng)], [90, 180, -90, -180]);

export function inside({ pts, box }, p) {
  if (p.lat < box[0] || p.lng < box[1] || p.lat > box[2] || p.lng > box[3]) return false;
  let is = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) is = !is;
  }
  return is;
}

/** Nächste Stelle des Umrisses: {d, lat, lng} */
export function edge({ pts }, p) {
  const kx = DEG * Math.cos((p.lat * Math.PI) / 180);
  let best = { d: Infinity };
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = (pts[j].lng - p.lng) * kx, ay = (pts[j].lat - p.lat) * DEG;
    const dx = (pts[i].lng - pts[j].lng) * kx, dy = (pts[i].lat - pts[j].lat) * DEG;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, ...lerp(pts[j], pts[i], t) };
  }
  return best;
}
/** Mindestens so weit ist das umschließende Rechteck entfernt */
function boxGap({ box }, p) {
  const kx = DEG * Math.cos((p.lat * Math.PI) / 180);
  return Math.hypot(Math.max(0, box[0] - p.lat, p.lat - box[2]) * DEG, Math.max(0, box[1] - p.lng, p.lng - box[3]) * kx) * 0.98;
}

/**
 * Unter- und Obergrenze in m über Meer. g: Geländehöhe oder null, dann im Zweifel der größere Luftraum.
 * Flugflächen gelten bei Standarddruck: Bei tiefem Luftdruck liegen sie in Wirklichkeit tiefer.
 */
export function limits(a, g) {
  const value = (v, unknown) => Math.max(v.m ?? -Infinity, v.f ?? -Infinity, v.g === undefined ? -Infinity : v.g === 0 ? -Infinity : g === null ? unknown : g + v.g);
  return { lo: value(a.lo, -Infinity), hi: value(a.hi, Infinity) };
}

/** false, wenn es für den Ort keine Luftraumdaten gibt (2 km Spielraum, weil die Landesgrenzen vereinfacht sind) */
export const covered = (data, p) => data.cover.some((c) => inside(c, p)) || data.cover.some((c) => boxGap(c, p) < 2000 && edge(c, p).d < 2000);

/**
 * Lage einer Position zu den Lufträumen.
 * in: Lufträume, in denen sie liegt {a, side, to}: Meter und Richtung zum Rand
 * down/up: Meter, bis man nach unten/oben aus allen direkt aneinander grenzenden Lufträumen heraus ist
 * level: nächster Luftraum direkt darüber oder darunter {a, gap}, positiv = darüber
 * side: nächster Luftraum auf der eigenen Höhe {a, d, to} mit Richtung in Grad
 */
export function around(data, p, ground = () => null, range = 50000) {
  const g = ground(p);
  const out = { in: [], down: 0, up: 0, level: null, side: null };
  const beside = [], column = [];
  for (const a of data.list) {
    const gap = boxGap(a, p);
    if (gap > range) continue;
    if (gap > 0 || !inside(a, p)) { beside.push({ a, gap }); continue; }
    const { lo, hi } = limits(a, g);
    column.push({ lo, hi });
    if (p.alt >= lo && p.alt <= hi) {
      const e = edge(a, p);
      out.in.push({ a, side: e.d, to: bearing(p, e) });
    } else {
      const dz = p.alt < lo ? lo - p.alt : hi - p.alt;
      if (!out.level || Math.abs(dz) < Math.abs(out.level.gap)) out.level = { a, gap: dz };
    }
  }
  if (out.in.length) {
    let lo = p.alt, hi = p.alt;
    // Lücken unter 30 m (Rundung) bieten keinen Ausweg
    for (let more = true; more;) {
      more = false;
      for (const c of column) if (c.lo <= hi + 30 && c.hi >= lo - 30 && (c.lo < lo || c.hi > hi)) { lo = Math.min(lo, c.lo); hi = Math.max(hi, c.hi); more = true; }
    }
    out.down = p.alt - lo;
    out.up = hi - p.alt;
  }
  beside.sort((x, y) => x.gap - y.gap);
  for (const { a, gap } of beside) {
    if (gap > (out.side?.d ?? range)) break;
    const e = edge(a, p);
    if (e.d >= (out.side?.d ?? range)) continue;
    // Gelände nur abfragen, wo es auf die Höhe über Grund ankommt und die Daten ohnehin geladen sind
    const { lo, hi } = limits(a, (a.lo.g || a.hi.g) && e.d < 8000 ? ground(e) : null);
    if (p.alt >= lo && p.alt <= hi) out.side = { a, d: e.d, to: bearing(p, e) };
  }
  return out;
}

/**
 * Prüft einen Gleitpfad (glidePath) entlang route.
 * hits: je berührtem Luftraum {a, from, to, leg, lat, lng, over, near}. from/to in m ab Start, leg = Ziel des Abschnitts,
 *   over = größte Eindringtiefe ab Untergrenze in m (Infinity ab Boden), near = nur knapp darunter vorbei
 * gap: Meter der Route ohne Luftraumdaten
 * zones: Route lückenlos in Stücken {from, to, level}: ok frei | soft zeitweise gesperrt | bad im Luftraum | none ohne Daten
 * points: je Punkt der route {in, out, lo, a}: Stufe bei Ankunft und Abflug (undefined = frei), dazu der Luftraum und seine Untergrenze
 * hits[].climb: Abflughöhe, wenn die Verletzung mit dem Aufdrehen am Punkt leg beginnt
 */
export function check(data, route, path, margin = 100) {
  const spots = [];
  let leg = 1, start = 0, prev = null;
  for (const s of path.samples) {
    while (leg < route.length - 1 && s.d > path.arrivals[leg - 1].d + 1e-6) { start = path.arrivals[leg - 1].d; leg++; }
    const len = path.arrivals[leg - 1].leg;
    const at = lerp(route[leg - 1], route[leg], len ? Math.max(0, Math.min(1, (s.d - start) / len)) : 0);
    // Hinter einem Hindernis läge der Pfad unter Grund: dort zählt die Geländehöhe
    const alt = s.ground !== null ? Math.max(s.alt, s.ground) : s.alt;
    // Beim Aufdrehen zwei Werte am selben Ort: die ganze Spanne dazwischen zählt
    const climb = prev && Math.abs(s.d - prev.d) < 0.01;
    spots.push({ ...at, d: s.d, leg, climb: Boolean(climb), ground: s.ground, lo: climb ? Math.min(prev.alt, alt) : alt, hi: climb ? Math.max(prev.alt, alt) : alt });
    prev = { d: s.d, alt };
  }
  const box = boxOf(spots);
  const hits = [];
  for (const a of data.list) {
    if (a.box[0] > box[2] || a.box[2] < box[0] || a.box[1] > box[3] || a.box[3] < box[1]) continue;
    let hit = null, near = null;
    for (const s of spots) {
      if (!inside(a, s)) continue;
      const { lo, hi } = limits(a, s.ground);
      if (s.lo > hi || s.hi < lo - margin) continue;
      const real = s.hi >= lo;
      if (real && s.level !== 'bad' && !(a.soft && s.level)) Object.assign(s, { level: a.soft ? 'soft' : 'bad', a, limit: lo });
      let h = real ? hit : near;
      if (!h) {
        h = { a, from: s.d, to: s.d, leg: s.leg, lat: s.lat, lng: s.lng, over: -Infinity, near: !real, climb: real && s.climb ? s.hi : null };
        if (s.climb && s.d < 0.01) h.leg = 0;
        if (real) hit = h; else near = h;
      }
      h.to = s.d;
      h.over = Math.max(h.over, s.hi - lo);
    }
    if (hit || near) hits.push(hit || near);
  }
  let gap = 0;
  for (let i = 1, last = 0; i < spots.length; i++) {
    if (i < spots.length - 1 && spots[i].d - spots[last].d < 1000) continue;
    if (!covered(data, spots[i])) {
      gap += spots[i].d - spots[last].d;
      for (let k = last + 1; k <= i; k++) spots[k].none = true;
    }
    last = i;
  }
  const zones = [];
  for (let i = 1; i < spots.length; i++) {
    const [p, s] = [spots[i - 1], spots[i]];
    if (s.d - p.d < 0.01) continue;
    // Zwischen zwei Messpunkten zählt der ungünstigere
    const level = ['bad', 'soft'].find((l) => p.level === l || s.level === l) ?? (s.none ? 'none' : 'ok');
    if (zones.at(-1)?.level === level) zones.at(-1).to = s.d; else zones.push({ from: p.d, to: s.d, level });
  }
  const points = route.map((_, i) => {
    const d = i ? path.arrivals[i - 1].d : 0;
    const here = spots.filter((s) => Math.abs(s.d - d) < 0.01);
    const arrive = here.find((s) => !s.climb), leave = here.find((s) => s.climb);
    const spot = [arrive, leave].find((s) => s?.level === 'bad') ?? [arrive, leave].find((s) => s?.level);
    return { in: arrive?.level, out: leave?.level, a: spot?.a, lo: spot?.limit };
  });
  return { hits: hits.sort((x, y) => x.near - y.near || x.a.soft - y.a.soft || x.from - y.from), gap, zones, points };
}

/**
 * Kurze Verletzungen für die Zeichnung auf die sichtbare Länge min (m) bringen; was näher als hide an einem Punkt liegt, verdeckt dessen Kreis.
 * Gesperrte Stücke stehen danach hinten, damit sie über den freien liegen.
 */
export function widen(zones, points, total, min, hide = 0) {
  const red = (z) => z.level === 'bad' || z.level === 'soft';
  const out = zones.map((z) => {
    if (!red(z)) return z;
    let { from, to } = z;
    const start = points.find((d) => Math.abs(d - from) < hide), end = points.find((d) => Math.abs(d - to) < hide);
    if (start !== undefined) to = Math.max(to, start + hide + min);
    else if (end !== undefined) from = Math.min(from, end - hide - min);
    else if (to - from < min) { const more = (min - to + from) / 2; from -= more; to += more; }
    return { ...z, from: Math.max(0, from), to: Math.min(total, to) };
  });
  const order = { none: 0, ok: 0, soft: 1, bad: 2 };
  return out.sort((x, y) => order[x.level] - order[y.level] || x.from - y.from);
}

/**
 * Höhenschnitt an einer Stelle, von unten nach oben: {base, top, parts: [{lo, hi, from, to, list, level}]}.
 * Feste Grenzen gelten unabhängig vom Gelände; eine zusätzliche Mindesthöhe über Grund bleibt dabei außer Acht.
 * from/to: Beschriftung, {m} über Meer oder {g} über Grund ({g: 0} = Grund). lo/hi/base/top dienen nur der Zeichnung.
 * g: Geländehöhe oder null, zählt nur zum Einordnen von Grenzen, die es allein über Grund gibt.
 * list: Lufträume in diesem Höhenband, level: ok frei | soft nur zeitweise gesperrt | bad gesperrt
 */
export function column(data, p, g, own, ceiling = 6000) {
  const here = data.list.filter((a) => inside(a, p));
  const fixed = (v) => v.m ?? v.f;
  const all = here.flatMap((a) => [a.lo, a.hi]);
  const lowest = Math.min(...all.map(fixed).filter((v) => v !== undefined));
  const overGround = all.some((v) => fixed(v) === undefined && v.g > 0);
  const base = !Number.isFinite(lowest) ? g ?? 0 : overGround && g !== null ? Math.min(g, lowest - 300) : Math.min(Math.max(0, lowest - 1000), lowest - 300);
  const label = new Map([[base, { g: 0 }]]);
  const at = (v) => {
    const h = fixed(v) ?? base + v.g;
    if (!label.has(h)) label.set(h, fixed(v) === undefined ? { g: v.g } : { m: h });
    return h;
  };
  const spans = here.map((a) => ({ a, lo: at(a.lo), hi: at(a.hi) }));
  const mine = spans.find((c) => c.a === own);
  const top = Math.min(Math.max(ceiling, base + 1000), Math.ceil(Math.max(base + 1500, mine ? mine.hi + 500 : 0) / 100) * 100);
  // Lücken unter 30 m entstehen durch Rundung und sind nicht fliegbar
  const cuts = [...new Set([base, top, ...spans.flatMap((c) => [c.lo, c.hi])])].filter((v) => v >= base && v <= top).sort((x, y) => x - y);
  const parts = [];
  for (let i = 1; i < cuts.length; i++) {
    const [lo, hi] = [cuts[i - 1], cuts[i]];
    const list = spans.filter((c) => c.lo <= lo && c.hi >= hi).map((c) => c.a).sort((x, y) => x.soft - y.soft);
    const last = parts.at(-1);
    if (last && ((hi - lo < 30 && hi < top) || (last.list.length === list.length && list.every((a) => last.list.includes(a))))) { last.hi = hi; continue; }
    parts.push({ lo, hi, list, level: !list.length ? 'ok' : list[0].soft ? 'soft' : 'bad' });
  }
  for (const s of parts) { s.from = label.get(s.lo); s.to = label.get(s.hi) ?? null; } // null: oberes Ende der Zeichnung
  return { base, top, lowest, parts };
}
