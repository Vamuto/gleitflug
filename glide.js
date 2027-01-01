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

/** So nah (m) am vorherigen Wegpunkt gilt ein Thermikpunkt als dort erkreist, nicht als angeflogen. */
export const THERMAL_RANGE = 500;

/**
 * Gleitflug von origin {lat,lng,alt} über points bis zum letzten Punkt.
 * ground(p) liefert die Geländehöhe oder null, wenn sie (noch) unbekannt ist.
 * launch: true, wenn origin ein Startplatz ist (Kulanz auf den ersten Metern).
 *
 * Punkte mit climbTo (m über Meer) sind Thermikpunkte: Sie werden auf dieser Höhe verlassen.
 * Liegt einer direkt neben dem vorherigen Wegpunkt, wird zwischen beiden gekreist statt geglitten.
 *
 * samples: Profilpunkte {d, alt, ground}
 * arrivals: je Punkt {d, leg, low, alt, gain, circled, need, ground, agl, status, hit}
 *   low Höhe ohne Aufdrehen, alt Höhe am Punkt (nach dem Aufdrehen), gain erkreister Höhengewinn, agl = alt über Grund
 *   need nötige Höhe am Punkt bis zum nächsten Aufdrehen bzw. Ziel (null: unbekannt)
 * status: ok | low (unter Sicherheitshöhe) | below (unter Grund) | blocked (Gelände vorher im Weg) | unknown
 * hit: erste Stelle, an der der Gleitpfad das Gelände berührt, oder null
 */
export function glidePath({ origin, points, ratio, safety, ground, launch = true, step = 100 }) {
  const samples = [];
  const arrivals = [];
  const g0 = ground(origin);
  samples.push({ d: 0, alt: origin.alt, ground: g0 });
  // Start vom Boden: Die Geländedaten sind auf rund 30 m gerastert, flache Startwiesen würden sonst als
  // Hindernis zählen. Geprüft wird, sobald der Pfad einmal 30 m Luft hatte, spätestens nach 500 m.
  let airborne = !launch || g0 === null || origin.alt - g0 >= 30;
  let d = 0;
  let hit = null;
  let gap = g0 === null;
  let prev = origin;
  let from = origin.alt; // Höhe am Beginn des Abschnitts
  for (const [k, p] of points.entries()) {
    const leg = distance(prev, p);
    const low = from - leg / ratio;
    const g = ground(p);
    const climbs = !hit && p.climbTo > low;
    const circled = climbs && k > 0 && leg <= THERMAL_RANGE;
    if (!circled) {
      const n = Math.max(1, Math.ceil(leg / step));
      for (let i = 1; i <= n; i++) {
        const pos = i === n ? p : lerp(prev, p, i / n);
        const dist = d + (leg * i) / n;
        const alt = from - (leg * i) / n / ratio;
        const gr = i === n ? g : ground(pos);
        samples.push({ d: dist, alt, ground: gr });
        if ((gr !== null && alt - gr >= 30) || dist > 500) airborne = true;
        if (gr === null) gap = true;
        else if (!hit && i < n && airborne && alt < gr) hit = { d: dist, lat: pos.lat, lng: pos.lng, ground: gr };
      }
    } else if (g === null) gap = true;
    d += leg;
    const reached = !hit && (circled || g === null || low >= g);
    const alt = climbs && reached ? p.climbTo : low;
    if (alt > low) samples.push({ d, alt, ground: g });
    // Ein angeflogener Thermikpunkt muss schon vor dem Aufdrehen sicher erreicht werden
    const margin = g === null ? null : (circled ? alt : low) - g;
    let status;
    if (hit) status = 'blocked';
    else if (margin !== null && margin < 0) status = 'below';
    else if (margin === null || gap) status = 'unknown';
    else status = margin < safety ? 'low' : 'ok';
    const gain = alt - (circled ? from : low);
    arrivals.push({ d, leg, low, alt, gain, circled, need: null, ground: g, agl: g === null ? null : alt - g, status, hit });
    if (!hit && margin !== null && margin < 0) hit = { d, lat: p.lat, lng: p.lng, ground: g };
    from = alt;
    prev = p;
  }
  const last = points.length - 1;
  arrivals.forEach((a, k) => {
    if (k === last) return;
    // Bis dahin muss die Höhe reichen: nächster Thermikpunkt oder der Wegpunkt direkt davor
    const climbsAt = (i) => points[i].climbTo || (points[i + 1].climbTo && arrivals[i + 1].leg <= THERMAL_RANGE);
    let stop = k + 1;
    while (stop < last && !climbsAt(stop)) stop++;
    const end = arrivals[stop].d;
    const ahead = samples.filter((s) => s.d >= a.d && s.d <= end);
    if (ahead.some((s) => s.ground === null)) return;
    a.need = Math.max(
      ...ahead.map((s) => s.ground + (s.d - a.d) / ratio),
      ...arrivals.slice(k + 1, stop + 1).map((w) => w.ground + safety + (w.d - a.d) / ratio),
    );
  });
  return { samples, arrivals, hit, total: d };
}

/** Höhe auf dem Flugweg nach dist Metern; an einem angeflogenen Thermikpunkt gilt noch die Ankunftshöhe. */
export function altitudeAt(path, dist) {
  let d = 0;
  let alt = path.samples[0].alt;
  for (const a of path.arrivals) {
    if (dist <= a.d) return a.leg ? alt + (((a.circled ? a.alt : a.low) - alt) * (dist - d)) / a.leg : alt;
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
