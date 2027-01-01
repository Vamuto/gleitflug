// Streckenflug-Wertung, ohne Browser-Abhängigkeiten (siehe test/score.test.mjs)
import { distance, lerp } from './glide.js';

/**
 * Punkte je km. closed: Faktoren, wenn Anfang und Ende weniger als 5 % der Dreiecksstrecke auseinanderliegen.
 * DHV-XC: Ausschreibung 2026/2027, 6.2 und 6.3. XContest: World XContest Rules, 4.1 und 4.2.
 */
export const CONTESTS = {
  dhv: { name: 'DHV-XC', free: 1.5, flat: 1.75, fai: 2, closed: { flat: 1.75, fai: 2 } },
  xcontest: { name: 'XContest', free: 1, flat: 1.2, fai: 1.4, closed: { flat: 1.4, fai: 1.6 } },
};
const FAI_SHARE = 0.28;  // kürzester Schenkel
const MAX_GAP = 0.2;     // Abstand Anfang–Ende

const MAX_POINTS = 130;

/** Geplante Route: Zwischenpunkte einfügen, weil Wertungspunkte überall auf dem Flugweg liegen dürfen. */
export function densify(route, count = MAX_POINTS) {
  const legs = route.slice(1).map((q, i) => distance(route[i], q));
  const total = legs.reduce((a, b) => a + b, 0);
  const out = [route[0]];
  legs.forEach((leg, i) => {
    const n = Math.max(1, Math.floor((leg / (total || 1)) * (count - route.length)));
    for (let k = 1; k <= n; k++) out.push(k === n ? route[i + 1] : lerp(route[i], route[i + 1], k / n));
  });
  return out;
}

/** Aufgezeichneter Flugweg: auf höchstens count Punkte vereinfachen (Douglas-Peucker). */
export function thin(track, count = MAX_POINTS) {
  if (track.length <= count) return track;
  const cos = Math.cos((track[0].lat * Math.PI) / 180);
  const xy = track.map((p) => [p.lng * cos * 111195, p.lat * 111195]);
  const off = (p, a, b) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  for (let tolerance = 30; ; tolerance *= 1.5) {
    const keep = new Set([0, track.length - 1]);
    const stack = [[0, track.length - 1]];
    while (stack.length && keep.size <= count) {
      const [a, b] = stack.pop();
      let far = 0;
      let at = -1;
      for (let i = a + 1; i < b; i++) { const d = off(xy[i], xy[a], xy[b]); if (d > far) { far = d; at = i; } }
      if (far > tolerance) { keep.add(at); stack.push([a, at], [at, b]); }
    }
    if (keep.size <= count) return [...keep].sort((a, b) => a - b).map((i) => track[i]);
  }
}

/**
 * Beste Wertung eines Flugwegs aus höchstens rund 150 Punkten: Anfang, bis zu drei Wendepunkte, Ende.
 * Liefert {type: 'free'|'flat'|'fai', km, points, turns} (turns: die drei Wendepunkte oder der freie Streckenzug) oder null.
 */
export function bestScore(path, contest) {
  const n = path.length;
  if (n < 2) return null;
  const d = path.map((p) => path.map((q) => distance(p, q)));

  // Freie Strecke: längster Streckenzug mit höchstens vier Abschnitten
  let reach = new Array(n).fill(0);
  const from = [];
  for (let leg = 0; leg < 4; leg++) {
    const next = [...reach];
    const back = reach.map((_, i) => i);
    for (let j = 1; j < n; j++) for (let i = 0; i < j; i++) if (reach[i] + d[i][j] > next[j]) { next[j] = reach[i] + d[i][j]; back[j] = i; }
    from.push(back);
    reach = next;
  }
  let end = reach.indexOf(Math.max(...reach));
  const line = [end];
  for (let leg = 3; leg >= 0; leg--) { end = from[leg][end]; if (end !== line[0]) line.unshift(end); }
  let best = { type: 'free', m: Math.max(...reach), points: (Math.max(...reach) / 1000) * contest.free, turns: line.map((i) => path[i]) };

  // Kleinster Abstand zwischen einem Punkt bis i und einem Punkt ab k
  const gap = path.map(() => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let k = n - 1; k >= i; k--) gap[i][k] = Math.min(d[i][k], i ? gap[i - 1][k] : Infinity, k < n - 1 ? gap[i][k + 1] : Infinity);

  for (let i = 0; i < n - 2; i++) for (let k = i + 2; k < n; k++) {
    const open = gap[i][k];
    for (let j = i + 1; j < k; j++) {
      const [a, b, c] = [d[i][j], d[j][k], d[i][k]];
      const sum = a + b + c;
      if (open >= MAX_GAP * sum) continue;
      const type = Math.min(a, b, c) >= FAI_SHARE * sum ? 'fai' : 'flat';
      const points = ((sum - open) / 1000) * (open < 0.05 * sum ? contest.closed : contest)[type];
      if (points > best.points) best = { type, m: sum - open, points, turns: [path[i], path[j], path[k]] };
    }
  }
  const { m, ...rest } = best;
  return { ...rest, km: m / 1000 };
}
