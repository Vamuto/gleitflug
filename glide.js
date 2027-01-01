// Reine Rechenlogik ohne Browser-Abhängigkeiten (siehe test/glide.test.mjs)
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function distance(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a, b) {
  const dLng = rad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export const ratioToAngle = (ratio) => (Math.atan(1 / ratio) * 180) / Math.PI;
export const angleToRatio = (deg) => 1 / Math.tan(rad(deg));

export const lerp = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });

/** So nah (m) am vorherigen Wegpunkt gehört ein Thermikpunkt zu diesem: zieht mit und gilt mit ihm als erreicht. */
export const THERMAL_RANGE = 500;

/**
 * Gleitflug von origin {lat,lng,alt} über points bis zum letzten Punkt.
 * ground(p) liefert die Geländehöhe oder null, wenn sie (noch) unbekannt ist.
 * launch: true, wenn origin ein Startplatz ist (Kulanz auf den ersten Metern).
 * climbFirst: false im Flug, dann zählt bis zum ersten Punkt nur die echte Höhe.
 *
 * Punkte mit climbTo (m über Meer) sind Thermikpunkte: Am Punkt davor wird auf diese Höhe aufgedreht,
 * von dort geht es im Gleitflug weiter. Die geplante Höhe gilt auch, wenn der Punkt davor nicht
 * erreichbar ist; dessen eigener Status und die Lücke in gaps zeigen das Problem an.
 *
 * samples: Profilpunkte {d, alt, ground, lost}, lost = hinter einem Hindernis
 * arrivals: je Punkt {d, leg, start, gain, alt, need, ground, agl, status}
 *   start Höhe am Beginn des Abschnitts (nach dem Aufdrehen), gain erkreister Gewinn, alt Ankunftshöhe
 *   need nötige Starthöhe des Abschnitts bis zum nächsten Wegpunkt, über einen Thermikpunkt hinweg (null: unbekannt)
 * status: ok | low (unter Sicherheitshöhe) | below (unter Grund) | blocked (Gelände vorher im Weg) | unknown
 * gaps: nicht fliegbare Stücke {from, to, lat, lng, ground}, beginnend an der Geländeberührung
 */
export function glidePath({ origin, points, ratio, safety, ground, launch = true, climbFirst = true, step = 100 }) {
  const samples = [];
  const arrivals = [];
  const gaps = [];
  const g0 = ground(origin);
  samples.push({ d: 0, alt: origin.alt, ground: g0, lost: false });
  // Start vom Boden: Die Geländedaten sind auf rund 30 m gerastert, flache Startwiesen würden sonst als
  // Hindernis zählen. Geprüft wird, sobald der Pfad einmal 30 m Luft hatte, spätestens nach 500 m.
  let airborne = !launch || g0 === null || origin.alt - g0 >= 30;
  let d = 0;
  let hit = null;
  let unknown = g0 === null;
  let prev = { alt: origin.alt, ground: g0, lat: origin.lat, lng: origin.lng };
  for (const [k, p] of points.entries()) {
    const leg = distance(prev, p);
    const climbs = p.climbTo > prev.alt && (k > 0 || climbFirst);
    const start = climbs ? p.climbTo : prev.alt;
    if (climbs) {
      if (hit) gaps.push({ ...hit, to: d });
      hit = null;
      unknown = prev.ground === null;
      airborne = airborne || prev.ground === null || start - prev.ground >= 30;
      samples.push({ d, alt: start, ground: prev.ground, lost: false });
    }
    const g = ground(p);
    const n = Math.max(1, Math.ceil(leg / step));
    for (let i = 1; i <= n; i++) {
      const pos = i === n ? p : lerp(prev, p, i / n);
      const dist = d + (leg * i) / n;
      const alt = start - (leg * i) / n / ratio;
      const gr = i === n ? g : ground(pos);
      samples.push({ d: dist, alt, ground: gr, lost: Boolean(hit) });
      if ((gr !== null && alt - gr >= 30) || dist > 500) airborne = true;
      if (gr === null) unknown = true;
      else if (!hit && i < n && airborne && alt < gr) hit = { from: dist, lat: pos.lat, lng: pos.lng, ground: gr };
    }
    d += leg;
    const alt = start - leg / ratio;
    const agl = g === null ? null : alt - g;
    let status;
    if (hit) status = 'blocked';
    else if (agl !== null && agl < 0) status = 'below';
    else if (agl === null || unknown) status = 'unknown';
    else status = agl < safety ? 'low' : 'ok';
    if (!hit && agl !== null && agl < 0) hit = { from: d, lat: p.lat, lng: p.lng, ground: g };
    arrivals.push({ d, leg, start, gain: start - prev.alt, alt, need: null, ground: g, agl, status });
    prev = { alt, ground: g, lat: p.lat, lng: p.lng };
  }
  if (hit) gaps.push({ ...hit, to: d });
  arrivals.forEach((a, k) => {
    const stop = points[k].climbTo && points[k + 1] && !points[k + 1].climbTo ? k + 1 : k;
    const begin = a.d - a.leg;
    const ahead = samples.filter((s) => s.d >= begin && s.d <= arrivals[stop].d);
    if (ahead.some((s) => s.ground === null)) return;
    a.need = Math.max(
      ...ahead.map((s) => s.ground + (s.d - begin) / ratio),
      ...arrivals.slice(k, stop + 1).map((w) => w.ground + safety + (w.d - begin) / ratio),
    );
  });
  return { samples, arrivals, gaps, total: d };
}

/** Höhe, die bei from nötig ist, um über points überall safety Meter Luft zu haben; null bei fehlenden Geländedaten. */
export function required(from, points, { ratio, safety, ground, skip = 0, step = 100 }) {
  let need = -Infinity;
  let d = 0;
  let prev = from;
  for (const p of points) {
    const leg = distance(prev, p);
    const n = Math.max(1, Math.ceil(leg / step));
    for (let i = d ? 1 : 0; i <= n; i++) {
      const g = ground(i === n ? p : lerp(prev, p, i / n));
      if (g === null) return null;
      const at = d + (leg * i) / n;
      if (at >= skip || i === n) need = Math.max(need, g + safety + at / ratio);
    }
    d += leg;
    prev = p;
  }
  return need;
}

/**
 * Setzt Thermikpunkte dort, wo die Höhe bis zum nächsten Wegpunkt nicht reicht, jeweils mit der kleinsten
 * nötigen Höhe (auf 10 m aufgerundet), nie für spätere Wegpunkte mit. Vorhandene Thermikpunkte werden ersetzt;
 * benannte oder weiter entfernte bleiben an ihrem Ort, nur ihre Höhe wird neu berechnet.
 * offset(p): Abstand (m) des neuen Punkts vom Wegpunkt, in Flugrichtung.
 * Liefert {route, count, gain} oder null, solange Geländedaten fehlen.
 */
export function planClimbs({ route, startAlt, ratio, safety, ground, offset = () => 200 }) {
  const pts = route.filter((p, i) => !(p.auto || (i && p.climbTo && !p.name && distance(route[i - 1], p) <= THERMAL_RANGE)));
  const opt = { ratio, safety, ground };
  const up = (v) => Math.ceil(v / 10) * 10;
  const out = [pts[0]];
  let alt = startAlt;
  let count = 0;
  let gain = 0;
  const climb = (to) => { if (to > alt) { count++; gain += to - alt; alt = to; } };
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i];
    const leg = distance(p, q);
    if (q.climbTo) {
      const after = pts[i + 1] && !pts[i + 1].climbTo ? [pts[i + 1]] : [];
      const need = required(p, [q, ...after], opt);
      if (need === null) return null;
      const climbTo = up(need);
      climb(climbTo);
      out.push({ ...q, climbTo });
    } else {
      // Direkt nach dem Start ist man zwangsläufig nah am Gelände: dort gilt nur die Prüfung von glidePath
      const need = required(p, [q], { ...opt, skip: i === 1 ? 500 : 0 });
      if (need === null) return null;
      const reaches = alt >= need - 0.01 && (i > 1 || glidePath({ origin: { ...p, alt }, points: [q], ...opt }).arrivals[0].status === 'ok');
      if (!reaches) {
        const t = lerp(p, q, leg ? Math.min(0.5, offset(p) / leg) : 0);
        const from = required(p, [t, q], opt);
        if (from === null) return null;
        const climbTo = up(from);
        climb(climbTo);
        out.push({ ...t, name: '', climbTo, auto: true });
      }
      out.push(q);
    }
    alt -= leg / ratio;
  }
  return { route: out, count, gain };
}

/** Höhe auf dem Flugweg nach dist Metern; an einem Punkt gilt die Ankunftshöhe vor dem Aufdrehen. */
export function altitudeAt(path, dist) {
  let d = 0;
  let alt = path.samples[0].alt;
  if (dist <= 0) return alt;
  for (const a of path.arrivals) {
    if (dist <= a.d) return a.leg ? a.start + ((a.alt - a.start) * (dist - d)) / a.leg : alt;
    d = a.d;
    alt = a.alt;
  }
  return alt;
}

/** Position auf der Route nach dist Metern. */
export function along(route, dist) {
  let rest = dist;
  for (let i = 1; i < route.length; i++) {
    const leg = distance(route[i - 1], route[i]);
    if (rest <= leg) return { ...lerp(route[i - 1], route[i], leg ? rest / leg : 0), leg: i };
    rest -= leg;
  }
  const last = route[route.length - 1];
  return { lat: last.lat, lng: last.lng, leg: route.length - 1 };
}

/** Erflogene Werte aus den letzten Sekunden. fixes: [{lat,lng,alt,t(ms)}], älteste zuerst. */
export function measured(fixes, windowMs = 30000) {
  if (fixes.length < 2) return null;
  const end = fixes[fixes.length - 1];
  const win = fixes.filter((f) => end.t - f.t <= windowMs);
  const start = win[0];
  const dt = (end.t - start.t) / 1000;
  if (dt < 10) return null;
  let dist = 0;
  for (let i = 1; i < win.length; i++) dist += distance(win[i - 1], win[i]);
  const dAlt = end.alt - start.alt;
  // Weniger als 5 m Höhenverlust geht im GPS-Rauschen unter.
  return { vario: dAlt / dt, speed: dist / dt, ratio: dAlt < -5 && dist > 50 ? dist / -dAlt : null };
}

/** Teilstück der Route zwischen zwei Entfernungen vom Anfang. */
export function section(route, from, to) {
  const out = [along(route, from)];
  let d = 0;
  for (let i = 1; i < route.length; i++) {
    d += distance(route[i - 1], route[i]);
    if (d > from && d < to) out.push(route[i]);
  }
  return [...out, along(route, to)];
}
