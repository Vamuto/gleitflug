// Demoflug: simulierte Positionen entlang der Route, mit Absicht neben, über und unter dem Plan
import { bearing, distance, lerp } from './glide.js';

/** Beispielroute, falls noch keine geplant ist */
export const DEMO_ROUTE = { startAlt: 1560, points: [
  { lat: 47.6653, lng: 11.5236, name: 'Brauneck' },
  { lat: 47.68, lng: 11.575, name: 'Lenggries', climbTo: 1700 },
  { lat: 47.742, lng: 11.58, name: 'Richtung Bad Tölz' },
] };
const SPEED = 10; // m/s
const CLIMB = 2.5; // m/s
const SECONDS = 15; // höchstens so viel Flugzeit zwischen zwei Positionen, damit Steigen und Gleitzahl messbar bleiben

/**
 * route: Wegpunkte, arrivals: geplante Höhen aus glidePath. Liefert [{lat, lng, alt, heading, t}], t in Sekunden.
 * Je Abschnitt der Reihe nach: links über, links unter, rechts über, rechts unter der Route; an den Wegpunkten genau auf dem Plan.
 */
export function demoFixes(route, arrivals, ground = () => null) {
  const total = arrivals.at(-1).d;
  const step = Math.max(5, Math.min(SPEED * SECONDS, total / 200));
  const out = [];
  let t = 0;
  const push = (p, alt) => { const g = ground(p); out.push({ lat: p.lat, lng: p.lng, alt: g === null ? alt : Math.max(alt, g), t }); };
  push(route[0], arrivals[0].start);
  arrivals.forEach((a, i) => {
    const p = route[i], q = route[i + 1];
    if (a.gain > 0) {
      const seconds = a.gain / CLIMB, n = Math.ceil(seconds / SECONDS);
      for (let k = 1; k <= n; k++) {
        t += seconds / n;
        const turn = (k / n) * 2 * Math.PI * Math.ceil(n / 8);
        const r = k === n ? 0 : 80;
        push({ lat: p.lat + (r * Math.sin(turn)) / 111195, lng: p.lng + (r * Math.cos(turn)) / (111195 * Math.cos((p.lat * Math.PI) / 180)) }, a.start - a.gain * (1 - k / n));
      }
    }
    if (a.leg < 1) return;
    const wide = Math.min(600, a.leg * 0.12), high = Math.min(120, a.leg * 0.03);
    const cos = Math.cos((((p.lat + q.lat) / 2) * Math.PI) / 180);
    const [x, y] = [(q.lng - p.lng) * cos, q.lat - p.lat];
    const len = Math.hypot(x, y);
    const n = Math.max(8, Math.ceil(a.leg / step));
    for (let k = 1; k <= n; k++) {
      const s = k / n;
      t += a.leg / n / SPEED;
      const side = k === n ? 0 : -wide * Math.sin(2 * Math.PI * s); // links negativ
      const on = lerp(p, q, s);
      push({ lat: on.lat - (side * x) / len / 111195, lng: on.lng + (side * y) / len / (111195 * cos) }, a.start + (a.alt - a.start) * s + (k === n ? 0 : high * Math.sin(4 * Math.PI * s)));
    }
  });
  return out.map((f, i) => ({ ...f, heading: i < out.length - 1 ? bearing(f, out[i + 1]) : i ? bearing(out[i - 1], f) : 0 }));
}
