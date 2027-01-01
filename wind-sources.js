// Datenquellen der Windstationen. Jede Station: {key, name, alt, lat, lng, last, source, url, via?, hourly?, history}
// last und Verlauf einheitlich: {_id: Sekunden, 'w-dir', 'w-avg', 'w-max', temp}, Geschwindigkeiten in km/h
const MOBI = 'https://winds.mobi/api/2.3/stations/';
const SKY = 'https://api.brightsky.dev/';
const GEO = 'https://dataset.api.hub.geosphere.at/v1/station/';
const TIROL = 'https://static.avalanche.report/weather_stations/stations.geojson';
const MOBI_KEYS = ['pv-name', 'name', 'alt', 'loc', 'url', 'last._id', 'last.w-dir', 'last.w-avg', 'last.w-max', 'last.temp'].map((k) => `&keys=${k}`).join('');
const HOURS = 12;

/** Manche Verbindungen hängen beim ersten Aufbau: nach 6 Sekunden abbrechen und einmal wiederholen */
export async function get(url, headers, waits = [6000, 20000]) {
  for (const [i, wait] of waits.entries()) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(wait) });
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return await res.json();
    } catch (e) {
      if (e.name !== 'TimeoutError' || i === waits.length - 1) throw e;
    }
  }
}
const mobi = (path) => get(MOBI + path, { 'Winds-Mobi-Client': 'gleitflug-web (+https://vamuto.github.io/gleitflug/)' });
const secs = (iso) => Date.parse(iso) / 1000;
const isNum = Number.isFinite;
const ago = (hours) => new Date(Date.now() - hours * 3600000).toISOString().slice(0, 16) + 'Z';
const valid = (m) => isNum(m['w-avg']);

/** Stationen, deren Werte nicht übernommen werden dürfen: nur Ort und Link zur Live-Seite des Betreibers */
export const LINKED = [
  { key: 'link-wallberg', name: 'Wallberg Hintermaueralm', alt: 1660, lat: 47.6635, lng: 11.7941, source: 'Fliegerclub Tegernsee (DGCTT)', url: 'https://dgctt.kittel.it/', last: null, history: null },
];

export function fromMobi(list) {
  return list.filter((s) => s.loc && s.last && valid(s.last)).map((s) => ({
    key: s._id, name: s.name, alt: s.alt, lat: s.loc.coordinates[1], lng: s.loc.coordinates[0], last: s.last,
    source: s['pv-name'], url: s.url?.de || s.url?.default || '', via: 'winds.mobi',
    history: () => mobi(`${encodeURIComponent(s._id)}/historic/?duration=${HOURS * 3600}&keys=w-dir&keys=w-avg&keys=w-max&keys=temp`),
  }));
}
/** Bright Sky: 's' alle 10 Minuten, 'w' stündlich. Stündliche Abrufe enthalten auch Vorhersagen: nur echte Messungen übernehmen. */
export function fromSky(kind, { weather = [], sources = [] }, now = Date.now() / 1000) {
  const measured = new Set(sources.filter((s) => s.observation_type === (kind === 's' ? 'synop' : 'current')).map((s) => s.id));
  // Einzelne Felder kann Bright Sky aus einer anderen Quelle ergänzen, auch aus Vorhersagen
  const pick = (w, key) => (measured.has(w.fallback_source_ids?.[key] ?? w.source_id) ? w[key] : null);
  const x = kind === 's' ? '_10' : '';
  return weather.filter((w) => secs(w.timestamp) <= now)
    .map((w) => ({ _id: secs(w.timestamp), 'w-dir': pick(w, `wind_direction${x}`), 'w-avg': pick(w, `wind_speed${x}`), 'w-max': pick(w, `wind_gust_speed${x}`), temp: pick(w, 'temperature') }))
    .filter(valid).sort((a, b) => b._id - a._id);
}
const skyLoad = async (kind, id, hours) => fromSky(kind, await get(`${SKY}${kind === 's' ? `synop?dwd_station_id=${id}` : `weather?wmo_station_id=${id}`}&date=${ago(hours)}&last_date=${ago(0)}`));

const geoParams = 'parameters=DD,FFAM,FFX,TL';
/** GeoSphere Austria: Messreihen je Station, m/s nach km/h */
export function fromGeo({ timestamps, features }) {
  return new Map(features.map(({ properties: { station, parameters: p } }) => {
    const at = (key, i, f = 1) => { const v = p[key]?.data[i]; return isNum(v) ? v * f : null; };
    return [station, timestamps.map((t, i) => ({ _id: secs(t), 'w-dir': at('DD', i), 'w-avg': at('FFAM', i, 3.6), 'w-max': at('FFX', i, 3.6), temp: at('TL', i) })).filter(valid).reverse()];
  }));
}
/** Lawinenwarndienst Tirol: nur eigene Stationen sind frei lizenziert */
export function fromTirol({ features }) {
  return features.filter((f) => f.properties.operator === 'LWD Tirol' && isNum(f.properties.WG)).map(({ id, geometry: { coordinates: c }, properties: p }) => ({
    key: `tirol-${id}`, name: p.name, alt: isNum(c[2]) ? Math.round(c[2]) : undefined, lat: c[1], lng: c[0],
    last: { _id: secs(p.date), 'w-dir': p.WR ?? null, 'w-avg': p.WG, 'w-max': p.WG_BOE ?? null, temp: p.LT ?? null },
    source: 'Lawinenwarndienst des Landes Tirol', url: 'https://lawinen.report/weather/stations', history: null,
  }));
}

/**
 * Hält alle geladenen Stationen. load() fragt nur ab, was im Umkreis fehlt oder veraltet ist.
 * dist(a, b) in Metern; changed(again) nach jeder Quelle, again: inzwischen wurde ein anderer Ausschnitt verlangt.
 */
export function windStore(dist, changed) {
  const stations = new Map();
  const tried = new Map(); // Quelle oder Station → Zeitpunkt des letzten Versuchs
  const failed = new Set();
  const busy = new Set();
  let again = false;
  let queue = []; // DWD: ein Abruf je Station, höchstens 6 gleichzeitig
  let workers = 0;
  let box = null;
  let fixed = null;
  const due = (key, minutes) => Date.now() - (tried.get(key) ?? 0) > (failed.has(key) ? 0.5 : minutes) * 60000;
  const attempt = async (key, run) => {
    if (busy.has(key)) { again = true; return; }
    busy.add(key);
    tried.set(key, Date.now());
    try { await run(); failed.delete(key); } catch { failed.add(key); }
    busy.delete(key);
    const more = again;
    again = false;
    changed(more);
  };
  const put = (list) => { for (const s of list) stations.set(s.key, s); };

  async function load(center, radius) {
    const jobs = [];
    const dLat = radius / 111195;
    const dLng = dLat / Math.cos((center.lat * Math.PI) / 180);
    const inBox = box && center.lat - dLat >= box.s && center.lat + dLat <= box.n && center.lng - dLng >= box.w && center.lng + dLng <= box.e;
    if (due('winds.mobi', 2) || (!inBox && !failed.has('winds.mobi'))) {
      const next = { s: center.lat - dLat * 1.3, n: center.lat + dLat * 1.3, w: center.lng - dLng * 1.3, e: center.lng + dLng * 1.3 };
      jobs.push(attempt('winds.mobi', async () => {
        put(fromMobi(await mobi(`?within-pt1-lat=${next.n.toFixed(3)}&within-pt1-lon=${next.e.toFixed(3)}&within-pt2-lat=${next.s.toFixed(3)}&within-pt2-lon=${next.w.toFixed(3)}&is-highest-duplicates-rating=true&limit=1000${MOBI_KEYS}`)));
        box = next;
      }));
    }
    if (due('Lawinenwarndienst Tirol', 5) && dist(center, { lat: 47.2, lng: 11.4 }) < radius + 130000) jobs.push(attempt('Lawinenwarndienst Tirol', async () => put(fromTirol(await get(TIROL)))));
    try { fixed ??= await get('wind-stations.json'); } catch { /* nächster Versuch beim nächsten Laden */ }
    const near = (lat, lng) => dist(center, { lat, lng }) <= radius;
    const geo = (fixed?.geosphere ?? []).filter(([, , lat, lng]) => near(lat, lng));
    if (geo.length && (due('GeoSphere', 5) || (!failed.has('GeoSphere') && geo.some(([id]) => !tried.has(`geo-${id}`))))) {
      jobs.push(attempt('GeoSphere', async () => {
        const series = fromGeo(await get(`${GEO}current/tawes-v1-10min?${geoParams}&station_ids=${geo.map((g) => g[0]).join(',')}`));
        for (const [id, name, lat, lng, alt] of geo) {
          tried.set(`geo-${id}`, Date.now());
          const last = series.get(id)?.[0];
          if (last) put([{ key: `geo-${id}`, name, alt, lat, lng, last, source: 'GeoSphere Austria', url: 'https://data.hub.geosphere.at/dataset/tawes-v1-10min', history: async () => fromGeo(await get(`${GEO}historical/tawes-v1-10min?${geoParams}&station_ids=${id}&start=${ago(HOURS)}&end=${ago(0)}`)).get(id) ?? [] }]);
        }
      }));
    }
    queue = (fixed?.dwd ?? []).filter(([kind, id, , lat, lng]) => near(lat, lng) && due(`dwd-${id}`, kind === 's' ? 10 : 15));
    const fetchDwd = ([kind, id, name, lat, lng, alt]) => attempt(`dwd-${id}`, async () => {
      const [last] = await skyLoad(kind, id, kind === 's' ? 2 : 4);
      if (last) put([{ key: `dwd-${id}`, name, alt, lat, lng, last, hourly: kind === 'w', source: kind === 'w' ? 'Lawinenwarndienst Bayern' : 'Deutscher Wetterdienst', url: kind === 'w' ? 'https://lawinenwarndienst.bayern.de/schnee-wetter-bayern/wetter-schnee-messstationen/' : 'https://www.dwd.de', via: kind === 'w' ? 'Deutscher Wetterdienst' : 'Bright Sky', history: () => skyLoad(kind, id, kind === 's' ? HOURS : 24) }]);
    });
    while (workers < 6 && workers < queue.length) {
      workers++;
      jobs.push((async () => { while (queue.length) await fetchDwd(queue.shift()); workers--; })());
    }
    await Promise.all(jobs);
  }
  /** Namen der Quellen, die zuletzt nicht erreichbar waren */
  const missing = () => [...new Set([...failed].map((k) => (k.startsWith('dwd-') ? 'DWD' : k)))];
  return { stations, load, missing };
}
