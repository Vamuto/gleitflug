// Windstationen: Farben, Pfeile und Verlauf, ohne Browser-Abhängigkeiten (siehe test/wind.test.mjs)

// Obergrenzen in km/h für Mittelwind und Böen
const LEVELS = [
  ['calm', 7, 15], ['green', 15, 23], ['yellow', 25, 33], ['orange', 31, 39], ['red', 37, 46], ['black', Infinity, Infinity],
];
export const COLORS = { calm: '#ffffff', green: '#5fe05a', yellow: '#ffe63b', orange: '#f57c28', red: '#bd2419', black: '#111111' };
export const level = (v, gust = false) => LEVELS.find((l) => v < l[gust ? 2 : 1])[0];

const POINTS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg) => POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

/** Pfeil in Windrichtung (zeigt dorthin, wohin der Wind weht). Füllung: Mittelwind, Rand: Böen. Mitte bei 0,0, Größe rund 20. */
export function arrow({ dir, avg, max }) {
  const fill = COLORS[level(avg)];
  const edge = COLORS[level(max ?? avg, true)];
  // Weiß auf heller Karte braucht immer einen dunklen Rand
  const stroke = edge === COLORS.calm || (edge === fill && fill !== COLORS.black) ? '#3a4752' : edge;
  const width = edge === fill || edge === COLORS.calm ? 0.8 : 2;
  if (!Number.isFinite(dir)) return `<circle r="6" fill="${fill}" stroke="${stroke}" stroke-width="${width}"/>`;
  return `<path d="M0-11L9 10 0 5.5-9 10z" transform="rotate(${Math.round(dir + 180) % 360})" fill="${fill}" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="miter"/>`;
}

/** Messwerte zu Spalten von step Sekunden: [{t, avg, max, dir}], älteste zuerst; Lücken fehlen. */
export function columns(measures, step = 600) {
  const groups = new Map();
  for (const m of measures) {
    if (!Number.isFinite(m['w-avg'])) continue;
    const t = Math.floor(m._id / step) * step;
    (groups.get(t) ?? groups.set(t, []).get(t)).push(m);
  }
  return [...groups].sort((a, b) => a[0] - b[0]).map(([t, list]) => {
    const gusts = list.map((m) => m['w-max']).filter(Number.isFinite);
    const dirs = list.map((m) => m['w-dir']).filter(Number.isFinite).map((d) => (d * Math.PI) / 180);
    const [x, y] = [dirs.reduce((s, d) => s + Math.sin(d), 0), dirs.reduce((s, d) => s + Math.cos(d), 0)];
    return {
      t,
      avg: list.reduce((s, m) => s + m['w-avg'], 0) / list.length,
      max: gusts.length ? Math.max(...gusts) : null,
      dir: dirs.length ? ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360 : null,
    };
  });
}

const BANDS = [[7, 15, '#98d98e'], [15, 25, '#ffec8b'], [25, 31, '#f8b07c'], [31, 37, '#d67a70'], [37, Infinity, '#666666']];
const TOP = 26, PLOT = 190, ROW = 30;

/** Verlauf als zwei SVG: breites Diagramm zum Schieben und feste Skala rechts. */
export function chart(cols, clock, step = 600) {
  const COL = step > 600 ? 46 : 34;
  const first = cols[0].t;
  const width = ((cols.at(-1).t - first) / step + 1) * COL;
  const x = (t) => ((t - first) / step + 0.5) * COL;
  const peak = Math.max(...cols.map((c) => c.max ?? c.avg));
  const tick = peak > 75 ? 50 : 20;
  const top = Math.max(50, Math.ceil((peak * 1.12) / 10) * 10);
  const y = (v) => TOP + PLOT * (1 - v / top);
  const base = TOP + PLOT;
  const rows = [base + 14, base + 44, base + 44 + ROW]; // Pfeile, Wind, Böen
  const height = rows[2] + ROW + 20;
  let s = '';
  for (const [a, b, c] of BANDS) if (a < top) s += `<rect x="0" width="${width}" y="${y(Math.min(b, top))}" height="${y(a) - y(Math.min(b, top))}" fill="${c}"/>`;
  for (let v = 0; v <= top; v += tick) s += `<path d="M0 ${y(v)}H${width}" stroke="#0005"/>`;
  for (let t = Math.ceil(first / 3600) * 3600; x(t) <= width; t += 3600) {
    s += `<path d="M${x(t)} ${TOP - 6}V${base + 6}" stroke="#0005"/>`;
    for (const at of [TOP - 11, height - 4]) s += `<text x="${Math.max(18, Math.min(width - 18, x(t)))}" y="${at}" text-anchor="middle">${clock(t)}</text>`;
  }
  const trace = (key, w) => {
    let d = '', dots = '', last = null;
    for (const c of cols) {
      if (c[key] === null) continue;
      // Bei mehr als 70 Minuten ohne Messung die Linie unterbrechen
      d += `${last !== null && c.t - last <= 4200 ? 'L' : 'M'}${x(c.t)} ${y(c[key]).toFixed(1)}`;
      dots += `<circle cx="${x(c.t)}" cy="${y(c[key]).toFixed(1)}" r="${w + 0.6}"/>`;
      last = c.t;
    }
    return `<path d="${d}" fill="none" stroke="#000" stroke-width="${w}" stroke-linejoin="round"/>${dots}`;
  };
  s += trace('avg', 1.8) + trace('max', 2.8);
  const cell = (v, t, at, gust) => {
    if (v === null) return '';
    const l = level(v, gust);
    return `<rect x="${x(t) - COL / 2 + 1}" y="${at}" width="${COL - 2}" height="${ROW - 2}" fill="${COLORS[l]}"/><text class="cell" x="${x(t)}" y="${at + 19}" text-anchor="middle" fill="${l === 'red' || l === 'black' ? '#fff' : '#111'}">${Math.round(v)}</text>`;
  };
  for (const c of cols) s += `<g transform="translate(${x(c.t)} ${rows[0] + 12})">${arrow(c)}</g>${cell(c.avg, c.t, rows[1], false)}${cell(c.max, c.t, rows[2], true)}`;
  let scale = `<text x="4" y="${rows[1] + 19}">Wind</text><text x="4" y="${rows[2] + 19}">Böen</text><text x="4" y="${base + 20}">km/h</text>`;
  for (let v = 0; v <= top; v += tick) scale += `<text x="4" y="${y(v) + 4}">${v}</text>`;
  const svg = (w, body) => `<svg viewBox="0 0 ${w} ${height}" width="${w}" height="${height}">${body}</svg>`;
  return { plot: svg(width, s), scale: svg(44, scale) };
}
