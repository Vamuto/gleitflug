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

/**
 * Gleitflug von origin {lat,lng,alt} über points bis zum letzten Punkt.
 * ground(p) liefert die Geländehöhe oder null, wenn sie (noch) unbekannt ist.
 * launch: true, wenn origin ein Startplatz ist (Kulanz auf den ersten Metern).
 *
 * Punkte (auch origin) mit climbTo (m über Meer): Dort wird nach der Ankunft auf diese Höhe aufgedreht, von
 * dort geht es im Gleitflug weiter. Die geplante Höhe gilt auch, wenn der Punkt selbst nicht erreichbar ist;
 * dessen Status und die Lücke in gaps zeigen das Problem an. Am letzten Punkt hat climbTo keine Wirkung.
 *
 * samples: Profilpunkte {d, alt, ground, lost}, lost = hinter einem Hindernis
 * arrivals: je Punkt {d, leg, start, gain, alt, ground, agl, status}
 *   start Abflughöhe am Punkt davor (nach dem Aufdrehen), gain dort erkreister Gewinn, alt Ankunftshöhe
 * status: ok | low (unter Sicherheitshöhe) | below (unter Grund) | blocked (Gelände vorher im Weg) | unknown
 * gaps: nicht fliegbare Stücke {from, to, lat, lng, ground}, beginnend an der Geländeberührung
 */
export function glidePath({ origin, points, ratio, safety, ground, launch = true, step = 100 }) {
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
  let prev = { alt: origin.alt, ground: g0, lat: origin.lat, lng: origin.lng, climbTo: origin.climbTo };
  for (const p of points) {
    const leg = distance(prev, p);
    const climbs = prev.climbTo > prev.alt;
    const start = climbs ? prev.climbTo : prev.alt;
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
    arrivals.push({ d, leg, start, gain: start - prev.alt, alt, ground: g, agl, status });
    prev = { alt, ground: g, lat: p.lat, lng: p.lng, climbTo: p.climbTo };
  }
  if (hit) gaps.push({ ...hit, to: d });
  return { samples, arrivals, gaps, total: d };
}

/** Abflughöhe, die bei p nötig ist, um q überall mit safety Metern Luft zu erreichen; null bei fehlenden Geländedaten. */
export function required(p, q, { ratio, safety, ground, skip = 0, step = 100 }) {
  const leg = distance(p, q);
  const n = Math.max(1, Math.ceil(leg / step));
  let need = -Infinity;
  for (let i = 0; i <= n; i++) {
    const g = ground(i === n ? q : lerp(p, q, i / n));
    if (g === null) return null;
    const d = (leg * i) / n;
    if (d >= skip || i === n) need = Math.max(need, g + safety + d / ratio);
  }
  return need;
}

/**
 * Setzt climbTo an jedem Punkt, an dem die Höhe bis zum nächsten nicht reicht: die kleinste nötige Höhe, auf
 * 10 m aufgerundet, nie für spätere Punkte mit. Bisherige Werte werden ersetzt.
 * Liefert {route, count, gain} oder null, solange Geländedaten fehlen.
 */
export function planClimbs({ route, startAlt, ratio, safety, ground }) {
  const opt = { ratio, safety, ground };
  const out = route.map(({ climbTo, auto, ...p }) => p);
  let alt = startAlt;
  let count = 0;
  let gain = 0;
  for (let i = 1; i < out.length; i++) {
    const [p, q] = [out[i - 1], out[i]];
    // Direkt nach dem Start ist man zwangsläufig nah am Gelände: dort gilt nur die Prüfung von glidePath
    const need = required(p, q, { ...opt, skip: i === 1 ? 500 : 0 });
    if (need === null) return null;
    const reaches = alt >= need && (i > 1 || glidePath({ origin: { ...p, alt }, points: [q], ...opt }).arrivals[0].status === 'ok');
    if (!reaches) {
      p.climbTo = Math.ceil(required(p, q, opt) / 10) * 10;
      p.auto = true;
      count++;
      gain += p.climbTo - alt;
      alt = p.climbTo;
    }
    alt -= distance(p, q) / ratio;
  }
  return { route: out, count, gain };
}

/**
 * Frühere Fassungen speicherten das Aufdrehen als eigenen Punkt (climbTo) hinter dem Wegpunkt. Überträgt die Höhe
 * auf den Wegpunkt davor; unbenannte Punkte bis 500 m daneben entfallen. next: Ziel des laufenden Flugs.
 */
export function mergeThermals(route, next = 0) {
  const out = [];
  let target = next;
  route.forEach(({ climbTo, auto, ...p }, i) => {
    const before = out.at(-1);
    if (climbTo && before) before.climbTo = climbTo;
    if (climbTo && before && !p.name && distance(before, p) <= 500) { if (i < next) target--; } else out.push(p);
  });
  return { route: out, next: Math.max(1, Math.min(out.length - 1, target)) };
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

/**
 * Lage von pos zum Abschnitt a → b, in Flugrichtung der Route gesehen.
 * side: Meter neben der Linie (rechts positiv, links negativ), t: Stelle auf dem Abschnitt (0 bis 1),
 * before/after: Meter vor dem Anfang oder hinter dem Ende. null, wenn a und b zusammenfallen.
 */
export function offset(a, b, pos) {
  const ky = rad(1) * R;
  const kx = ky * Math.cos(rad((a.lat + b.lat) / 2));
  const [dx, dy] = [(b.lng - a.lng) * kx, (b.lat - a.lat) * ky];
  const [x, y] = [(pos.lng - a.lng) * kx, (pos.lat - a.lat) * ky];
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const on = (x * dx + y * dy) / len;
  return { side: (x * dy - y * dx) / len, t: Math.max(0, Math.min(1, on / len)), before: Math.max(0, -on), after: Math.max(0, on - len) };
}
