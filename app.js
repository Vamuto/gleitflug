import { distance, bearing, ratioToAngle, angleToRatio, glidePath, required, along, altitudeAt, measured, section, planClimbs, mergeThermals, offset } from './glide.js';
import { CONTESTS, bestScore, densify, thin } from './score.js';
import { DEMO_ROUTE, demoFixes } from './demo.js';
import * as windView from './wind.js';
import { clean, fileName, freeName, fromGpx, sameRoute, toGpx } from './routes.js';
import { LINKED, windStore } from './wind-sources.js';
import { KINDS, around, check, column, covered, limits, widen, inside as contains, unpack } from './airspace.js';
import { history } from './undo.js';
import { ground, preload, onTerrain, terrainFailed } from './terrain.js';

const $ = (id) => document.getElementById(id);
const KEY = 'gleitflug.v1';
const num = (v, digits = 0) => v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const metres = (v) => (v === null || v === undefined ? '–' : `${num(Math.round(v))}\u00a0m`);
const km = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${num(m / 1000, 1)} km`);

const STATUS = { ok: '✓ reicht', low: '! knapp', below: '✕ zu tief', blocked: '✕ Gelände im Weg', unknown: '? Gelände unbekannt' };

// ---------- Zustand ----------
const state = { route: [], startAlt: null, ratio: 8, safety: 150, radius: 200, layer: 'topo', flight: null, hintSeen: false, split: {}, contest: 'dhv', over: {}, kk7time: 'auto', windradius: 50, showOffset: true, compact: true, airwarn: true, airfly: true, airmax: 3000 };
try { Object.assign(state, JSON.parse(localStorage.getItem(KEY)) || {}); } catch { /* beschädigter Speicher: Standardwerte */ }
// Ein laufender Flug übersteht ein Neuladen, aber nicht den nächsten Tag.
if (state.flight && Date.now() - state.flight.started > 12 * 3600e3) state.flight = null;
let demo = null; // laufender Demoflug; keep = eigene Route, die währenddessen unverändert gespeichert bleibt
const undo = history();
const save = () => {
  // Getippte Zahlen und Namen zählen je Feld als ein Schritt
  if (!demo) undo.note(state, document.activeElement?.matches('#list input') ? document.activeElement : null);
  try { localStorage.setItem(KEY, JSON.stringify(demo ? { ...state, ...demo.keep } : state)); } catch { /* Speicher voll oder gesperrt */ }
};

// Frühere Fassungen hatten eigene Thermikpunkte: in den Wegpunkt davor übernehmen
if (state.thermals) {
  const merged = mergeThermals(state.route, state.flight?.next);
  state.route = merged.route;
  if (state.flight) state.flight.next = merged.next;
  state.auto = null;
  delete state.thermals;
  save();
}

undo.note(state); // Ausgangsstand

let mode = state.flight ? 'fly' : 'plan';
let placing = state.route.length < 2; // beim Planen: setzt ein Tipp auf die Karte einen Punkt?
let plan = null;      // geplanter Gleitpfad ab Start
let live = null;      // Gleitpfad ab aktueller Position
let fix = null;       // letzte GPS-Position {lat,lng,alt,t,acc,heading}
let fixes = [];
let simD = 0;
let playing = 0;
let follow = false;
let gpsError = '';
let watchId = null;

const nameOf = (i) => state.route[i].name || (i === 0 ? 'Start' : `Punkt ${i}`);

// ---------- Karte ----------
const map = L.map('map', { zoomControl: false, tap: false }).setView([47.45, 11.2], 9);
map.attributionControl.setPrefix(false);
const OSM = '© OpenStreetMap';
const TOPO = `${OSM}, SRTM | OpenTopoMap (CC-BY-SA)`;
const HEIGHTS = ' | Höhen: Mapzen/AWS';
const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 18, maxNativeZoom: 17, crossOrigin: 'anonymous', attribution: TOPO + HEIGHTS });
// Offener Kartendienst der Bayerischen Vermessungsverwaltung (Daten des BayernAtlas), Quellenangaben laut Nutzungshinweisen
const bavaria = (id, source, opt) => L.tileLayer(`https://wmtsod{s}.bayernwolke.de/wmts/${id}/smerc/{z}/{x}/{y}`, { subdomains: '123', maxZoom: 18, maxNativeZoom: 17, crossOrigin: 'anonymous', attribution: source && `© Datenquellen: Bayerische Vermessungsverwaltung, ${source} | außerhalb Bayerns: ${TOPO}${HEIGHTS}`, ...opt });
const byTopo = bavaria('by_amtl_karte', 'GeoBasis-DE / BKG 2021/2023 – Daten verändert');
const byWeb = bavaria('by_webkarte', 'GeoBasis-DE / BKG 2023 – Daten verändert');
const byPhoto = bavaria('by_dop', 'GeoBasis-DE / BKG 2023 – Daten verändert, Europäische Union, enthält Copernicus Sentinel-2 Daten 2018, verarbeitet durch das Bundesamt für Kartographie und Geodäsie (BKG)', { maxNativeZoom: 18 });
const byLabels = bavaria('by_label', '', { zIndex: 2 });
// eGrundkarte Tirol (CC BY 4.0, data.tirol.gv.at), enthält auch OpenStreetMap-Daten und reicht über die Landesgrenze hinaus
const tirol = (id, opt) => L.tileLayer(`https://wmts.kartetirol.at/${id}/{z}/{x}/{y}.png`, { maxZoom: 18, crossOrigin: 'anonymous', attribution: `Datenquelle: Land Tirol - data.tirol.gv.at (CC BY 4.0) | ${OSM}-Mitwirkende${HEIGHTS}`, ...opt });
// Für Ausschnitte ohne Namen liefert der Dienst ungültige Bilder: dann durchsichtig lassen
const tirolNames = () => tirol('gdi_nomenklatur', { zIndex: 2, errorTileUrl: L.Util.emptyImageUrl });
// Landeskarte der Schweiz und Plan IGN (Licence Ouverte 2.0); beide zeigen auch das grenznahe Ausland
const swiss = L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg', { maxZoom: 18, crossOrigin: 'anonymous', attribution: `© swisstopo | außerhalb: ${TOPO}${HEIGHTS}` });
const france = L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', { maxZoom: 18, crossOrigin: 'anonymous', attribution: `© IGN – Plan IGN (Licence Ouverte 2.0) | außerhalb: ${TOPO}${HEIGHTS}` });
const layers = {
  topo: { name: 'OpenTopoMap', about: 'Wanderkarte mit Höhenlinien, weltweit', parts: [topo] },
  osm: { name: 'OpenStreetMap', about: 'Straßenkarte, weltweit', parts: [L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, crossOrigin: 'anonymous', attribution: OSM + HEIGHTS })] },
  'by-tk': { name: 'BayernAtlas Topographisch', about: 'Amtliche Karte, nur Bayern', parts: [byTopo] },
  'by-web': { name: 'BayernAtlas Webkarte', about: 'Übersichtlich und hell, nur Bayern', parts: [byWeb] },
  'by-luft': { name: 'BayernAtlas Luftbild', about: 'Luftbild mit Beschriftung, nur Bayern', parts: [byPhoto, byLabels] },
  tirol: { name: 'Tirol Sommerkarte', about: 'Gelände und Gipfel, Tirol und Umgebung', parts: [tirol('gdi_summer'), tirolNames()] },
  'tirol-luft': { name: 'Tirol Luftbild', about: 'Luftbild mit Namen, Tirol und Umgebung', parts: [tirol('gdi_ortho'), tirolNames()] },
  schweiz: { name: 'Schweiz Landeskarte', about: 'Amtliche Karte mit Grenzgebieten', parts: [swiss] },
  frankreich: { name: 'Frankreich Plan IGN', about: 'Amtliche Karte mit Grenzgebieten', parts: [france] },
};
if (!layers[state.layer]) state.layer = 'topo';
if (!CONTESTS[state.contest]) state.contest = 'dhv';

// Ebenen über der Karte: thermal.kk7.ch, nur nichtkommerziell (CC BY-NC-SA 4.0); src verlangt der Anbieter, Vorausladen ist nicht erlaubt
const kk7 = (name, maxNativeZoom, opacity) => L.tileLayer(`https://thermal.kk7.ch/tiles/${name}/{z}/{x}/{y}.png?src=${location.hostname}`, { tms: true, maxZoom: 19, maxNativeZoom, opacity, zIndex: 10, crossOrigin: 'anonymous', errorTileUrl: L.Util.emptyImageUrl, attribution: '<a href="https://thermal.kk7.ch" target="_blank" rel="noopener">thermal.kk7.ch</a> CC BY-NC-SA 4.0' });
const DAYTIMES = { '04': 'morgens', '07': 'mittags', 10: 'abends', all: 'ganzer Tag' };
const SEASONS = { jan: 'Winter', apr: 'Frühling', jul: 'Sommer', oct: 'Herbst' };
// KK7 teilt nach Jahreszeit und nach Stunden seit Sonnenaufgang ein (0–7, 5–11, ab 7)
function thermalNow(now = new Date()) {
  const season = ['jan', 'apr', 'jul', 'oct'][Math.floor(((now.getMonth() + 1) % 12) / 3)];
  if (DAYTIMES[state.kk7time]) return [season, state.kk7time];
  const { lat, lng } = map.getCenter();
  const day = (now - Date.UTC(now.getUTCFullYear(), 0, 0)) / 864e5;
  const tilt = -0.4091 * Math.cos((2 * Math.PI * (day + 10)) / 365.25);
  const light = (Math.acos(Math.max(-1, Math.min(1, -Math.tan((lat * Math.PI) / 180) * Math.tan(tilt)))) * 24) / Math.PI;
  const sun = (now.getUTCHours() + now.getUTCMinutes() / 60 + lng / 15 + 24) % 24; // mittlere Ortszeit
  const since = sun - (12 - light / 2);
  return [season, since < 0 || since > light ? '07' : since < 5 ? '04' : since < 9 ? '07' : '10']; // nachts: Mittag, zum Planen
}
const thermalName = ([season, time]) => `${SEASONS[season]}, ${DAYTIMES[time]}`;
const overlays = {
  thermals: { name: 'KK7 Thermik', layer: kk7('thermals_all_all', 12, 0.65) },
  skyways: { name: 'KK7 Skyways', layer: kk7('skyways_all_all', 13, 0.45) },
  sites: { name: 'Start- und Landeplätze', layer: L.layerGroup([], { attribution: 'Plätze: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }) },
  wind: { name: 'Windstationen', layer: L.layerGroup([], { attribution: 'Wind: <a href="https://winds.mobi" target="_blank" rel="noopener">winds.mobi</a>, DWD, GeoSphere, LWD Tirol' }) },
  air: { name: 'Lufträume', layer: L.layerGroup([], { attribution: 'Lufträume: © DFS, Austro Control, SHV' }) },
};

// Lufträume: amtliche Daten, liegen der App bei (tools/build-airspaces.py), damit Warnungen auch ohne Netz kommen
let air = null;
let airFailed = false;
async function loadAir() {
  if (air) return;
  try { air = unpack(await (await fetch('airspaces.json')).json()); airFailed = false; } catch { airFailed = true; setTimeout(loadAir, 15000); }
  placeAir();
  update();
}
map.createPane('air').style.cssText = 'z-index:350;pointer-events:none';
const airDraw = L.svg({ pane: 'air', padding: 0.3 });
const AIR_COLOR = { CTR: '#c01f1f', R: '#c01f1f', CD: '#3b3fb5', Q: '#955600', TMZ: '#0a66d0', RMZ: '#0a66d0' };
const airStyle = (a, strong) => ({ pane: 'air', renderer: airDraw, interactive: false, color: AIR_COLOR[a.kind], weight: strong ? 4 : 2, opacity: 0.9, dashArray: a.when ? '7 5' : null, fillOpacity: strong ? 0.24 : Math.max(a.lo.m ?? 0, a.lo.f ?? 0) < 3500 ? 0.15 : 0.06 }); // hohe Lufträume decken ganze Länder ab
const airMarks = new Map();
const NO_AIR = { hits: [], gap: 0, zones: null, points: [] };
let airHits = NO_AIR; // Ergebnis für die geplante Route
let airLive = NO_AIR; // im Flug: ab der eigenen Position
const airShort = (v) => (v.g === 0 ? 'Boden' : v.m !== undefined ? num(v.m) : v.f !== undefined ? `FL ${flightLevel(v.f)}` : `${num(v.g)} ü. Gr.`);
const flightLevel = (m) => Math.round(m / 30.48 / 5) * 5;
function airLimit(v) {
  const msl = v.m !== undefined ? metres(v.m) : v.f !== undefined ? `FL\u00a0${flightLevel(v.f)} (rund ${metres(Math.round(v.f / 10) * 10)})` : '';
  if (v.g === undefined) return msl;
  return msl ? `${msl}, mindestens ${metres(v.g)} über Grund` : v.g ? `${metres(v.g)} über Grund` : 'Boden';
}
// Knöpfe auf der Karte: dort keine Schilder und „+“
const keyRects = () => [$('mapbtns'), $('planbtns')].filter((e) => e.offsetWidth).map((e) => [e.offsetLeft, e.offsetTop, e.offsetLeft + e.offsetWidth, e.offsetTop + e.offsetHeight]);
function placeAir() {
  const zoom = map.getZoom();
  const box = map.getBounds().pad(0.2);
  const seen = (a) => box.intersects([[a.box[0], a.box[1]], [a.box[2], a.box[3]]]);
  const hit = new Set(state.airwarn && mode !== 'fly' ? airHits.hits.map((h) => h.a) : []);
  const wanted = air ? air.list.filter((a) => seen(a) && (hit.has(a) || (state.over.air && zoom >= 8 && Math.max(a.lo.m ?? 0, a.lo.f ?? 0) <= state.airmax))) : [];
  const keep = new Set(wanted);
  for (const [a, m] of airMarks) if (!keep.has(a) || m.strong !== hit.has(a)) { m.shape.remove(); m.label?.remove(); airMarks.delete(a); }
  const view = map.getSize(), spots = [];
  const keys = keyRects();
  for (let y = 1; y < 8; y++) for (let x = 0; x < 5; x++) {
    const at = [85 + (x * (view.x - 170)) / 4, (y * view.y) / 8];
    if (!keys.some(([l, t, r, b]) => at[0] + 85 > l && at[0] - 85 < r && at[1] + 20 > t && at[1] - 20 < b)) spots.push(at);
  }
  const used = [], points = state.route.map((p) => map.latLngToContainerPoint(p));
  for (const a of wanted.sort((p, q) => hit.has(q) - hit.has(p))) {
    const strong = hit.has(a);
    if (!airMarks.has(a)) airMarks.set(a, { strong, shape: L.polygon(a.pts, airStyle(a, strong)).addTo(map) });
    const mark = airMarks.get(a);
    mark.label?.remove();
    mark.label = null;
    if (zoom < (strong ? 8 : 10) || used.length >= 24) continue;
    // Schild an eine freie Stelle im sichtbaren Teil; Antippen zeigt die Einzelheiten
    const free = spots.find(([x, y]) => !used.some(([u, v]) => Math.abs(u - x) < 160 && Math.abs(v - y) < 30) && !points.some((p) => Math.abs(p.x - x) < 95 && Math.abs(p.y - y) < 28) && contains(a, map.containerPointToLatLng([x, y])));
    if (!free) continue;
    used.push(free);
    const html = `<div class="airtag" style="--c:${AIR_COLOR[a.kind]}"><b>${a.kind === 'CD' ? a.cls : a.kind}${a.when ? ' ◷' : ''}</b>${airShort(a.lo)}–${airShort(a.hi)}</div>`;
    mark.label = L.marker(map.containerPointToLatLng(free), { icon: L.divIcon({ html, className: '', iconSize: [0, 0] }), zIndexOffset: -2500, alt: a.name }).on('click', () => openAir(a, mark.label.getLatLng())).addTo(map);
  }
}
// Antippen der Fläche: unterster sichtbarer Luftraum an dieser Stelle
function openAirAt(p) {
  const a = [...airMarks.keys()].filter((q) => contains(q, p)).sort((x, y) => limits(x, ground(p)).lo - limits(y, ground(p)).lo)[0];
  if (a) openAir(a, p);
}
let airShown = null; // offenes Fenster {a, at}, wird nach dem Laden des Geländes neu gezeichnet
function openAir(a, at) {
  const box = $('sitebox');
  box.replaceChildren();
  const add = (tag, text, className = '') => { const el = document.createElement(tag); el.textContent = text; el.className = className; box.append(el); };
  add('h2', a.name);
  add('p', `${KINDS[a.kind]}${a.cls && a.kind !== 'CD' ? `, Klasse ${a.cls}` : ''}`);
  const fig = document.createElement('div');
  fig.id = 'aircol';
  box.append(fig);
  add('p', '', 'free');
  add('p', `Grenzen: ${airLimit(a.lo)} bis ${airLimit(a.hi)}`);
  if (a.when) add('p', `Aktiv ${a.when}. Im Zweifel als aktiv ansehen.`, 'warn');
  add('small', `Das Diagramm gilt für die angetippte Stelle. ${airStand()}`);
  $('site').showModal();
  airShown = { a, at };
  drawColumn();
}
$('site').addEventListener('close', () => { airShown = null; });

// Höhendiagramm: was an dieser Stelle mit dem Gleitschirm frei ist
const LEVEL = { ok: '✓ Fliegbar', soft: '! Zeitweise zu', bad: '✕ Gesperrt', none: '? Keine Daten' };
function drawColumn() {
  const { a, at } = airShown;
  const g = ground(at);
  const round = (v) => num(Math.round(v));
  const name = (v, unit = ' m') => (v.g === 0 ? 'Grund' : v.g ? `${round(v.g)}${unit} ü. Gr.` : `${round(v.m)}${unit}`);
  const long = (v) => (v.g ? `${metres(v.g)} über Grund` : name(v));
  const known = covered(air, at);
  const { base, top, lowest, parts: bands } = column(air, at, g, a, TOP_AIR);
  const parts = bands.map((s) => (s.level === 'ok' && !known ? { ...s, level: 'none' } : s));
  const free = parts.filter((p) => p.level === 'ok').map((p) => (p.to ? `${p.from.g === 0 ? 'vom Grund' : long(p.from)} bis ${long(p.to)}` : `ab ${long(p.from)}`));
  $('sitebox').querySelector('.free').textContent = `${!known ? 'Hier fehlen Luftraumdaten, deshalb keine Aussage zum freien Bereich.'
    : free.length ? `Hier ohne Freigabe fliegbar: ${free.join(' und ')}.` : 'Hier ohne Freigabe nicht fliegbar.'}${g !== null && g >= lowest ? ` Das Gelände ist hier aber schon ${round(g)} m hoch.` : ''}`;
  const box = $('aircol'), W = box.clientWidth, ROW = 40, rel = parts.some((p) => p.from.g > 0), l = rel ? 76 : 50, bar = rel ? 44 : 62, t = 10, b = 30;
  const H = Math.max(230, parts.length * ROW + t + b);
  const y = (v) => t + (1 - (v - base) / (top - base)) * (H - t - b);
  // Beschriftungen neben ihr Band, bei schmalen Bändern auseinandergerückt
  const mid = parts.map((s) => (y(s.lo) + y(s.hi)) / 2);
  const at2 = mid.map((v) => Math.min(H - b - ROW / 2, Math.max(t + ROW / 2, v)));
  for (let i = 1; i < at2.length; i++) at2[i] = Math.min(at2[i], at2[i - 1] - ROW);
  for (let i = at2.length - 1; i >= 0; i--) at2[i] = Math.max(at2[i], t + ROW / 2 + (at2.length - 1 - i) * ROW);
  let s = '', lastY = Infinity;
  const tick = (v, text) => { if (lastY - y(v) < 14) return; lastY = y(v); s += `<text x="${l - 6}" y="${y(v) + 4}" text-anchor="end">${text}</text>`; };
  s += `<rect x="${l}" y="${H - b}" width="${bar}" height="${b - 12}" fill="#b9b3a4"/>`;
  parts.forEach((p, i) => {
    const mine = p.list.includes(a), h = Math.max(1, y(p.lo) - y(p.hi) - 2);
    s += `<rect class="lv-${p.level}" x="${l}" y="${y(p.hi) + 1}" width="${bar}" height="${h}"/>`;
    if (mine) s += `<rect x="${l + 1.5}" y="${y(p.hi) + 2.5}" width="${bar - 3}" height="${Math.max(1, h - 3)}" fill="none" stroke="#12202e" stroke-width="3"/>`;
    s += `<path d="M${l + bar + 1} ${mid[i]}L${l + bar + 12} ${at2[i]}" stroke="#54636f" fill="none"/>`;
    tick(p.lo, name(p.from, ''));
  });
  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}</svg>`;
  parts.forEach((p, i) => {
    const el = document.createElement('div');
    el.style.cssText = `left:${l + bar + 16}px;top:${at2[i]}px`;
    el.append(document.createElement('b'), document.createElement('span'));
    el.firstChild.textContent = LEVEL[p.level];
    const range = p.to?.g || (p.to && p.from.g) ? `bis ${name(p.to)}` : p.to ? `${name(p.from, p.from.m && p.to.m ? '' : ' m')}–${name(p.to)}` : `ab ${name(p.from)}`;
    el.lastChild.textContent = p.list.length ? `${p.list.includes(a) ? a.name : p.list[0].name}${p.list.length > 1 ? ` +${p.list.length - 1}` : ''}` : range;
    el.setAttribute('aria-label', `${LEVEL[p.level].slice(2)}: ${range}${p.list.length ? `, ${p.list.map((q) => q.name).join(', ')}` : ''}`);
    el.setAttribute('role', 'text');
    box.append(el);
  });
}
const day = (iso) => iso.split('-').reverse().map(Number).join('.');
const airOld = () => air && new Date().toISOString().slice(0, 10) >= air.until;
const airStand = () => (!air ? 'Luftraumdaten sind nicht geladen.' : `${airOld() ? 'Veraltet: ' : ''}Stand ${day(air.from)}, nächste amtliche Änderung ${day(air.until)}. Kurzfristige Sperrungen (NOTAM, DABS) sind nicht enthalten. Ohne Gewähr.`);

// Warnung zur geplanten Route
let airKey = '';
function checkAir() {
  airLive = air && live && state.airwarn ? check(air, [fix, ...state.route.slice(nextIndex())], live) : NO_AIR;
  const key = !air || !plan || !state.airwarn ? '' : JSON.stringify([state.route.map((p) => [p.lat, p.lng, p.climbTo]), state.ratio, plan.samples[0].alt, plan.samples.reduce((n, s) => n + (s.ground === null), 0)]);
  if (key === airKey) return;
  airKey = key;
  airHits = key ? check(air, state.route, plan) : NO_AIR;
  placeAir();
}
function renderAirWarn(flying) {
  const box = $('airwarn');
  const on = state.airwarn && !flying && state.route.length > 1;
  const real = airHits.hits.filter((h) => !h.near), firm = real.filter((h) => !h.a.soft);
  const main = !on ? '' : airFailed && !air ? 'Luftraumdaten nicht geladen: Route ungeprüft'
    : firm.length ? (firm.length === 1 ? `Luftraum verletzt: ${firm[0].a.name}` : `Route verletzt ${firm.length} Lufträume`)
      : real.length ? (real.length === 1 ? `Zeitweise gesperrt: ${real[0].a.name}` : `Route durch ${real.length} zeitweise aktive Lufträume`)
        : airHits.hits.length ? `Knapp unter ${airHits.hits[0].a.name}`
          : airHits.gap > 500 ? `Keine Luftraumdaten für ${km(airHits.gap)} der Route`
            : plan && airOld() ? 'Luftraumdaten sind veraltet' : '';
  const text = main + (on && airHits.hits.length ? `${airHits.gap > 500 ? '. Teils fehlen Daten' : ''}${airOld() ? '. Daten veraltet' : ''}` : '');
  box.hidden = !text;
  box.dataset.level = firm.length ? 'bad' : 'low';
  if ($('a-text').textContent !== text) $('a-text').textContent = text;
}
function renderAirList() {
  const note = (text) => { const p = document.createElement('p'); p.textContent = text; return p; };
  $('a-rows').replaceChildren(...airHits.hits.map((h) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.level = h.near || h.a.soft ? 'low' : 'bad';
    for (const tag of ['b', 'span', 'small']) b.append(document.createElement(tag));
    const [title, what, more] = b.children;
    title.textContent = h.a.name;
    what.textContent = h.near ? `Nur ${metres(Math.max(0, -h.over))} unter der Untergrenze` : `${h.a.when ? `${h.a.soft ? 'Zeitweise gesperrt' : 'Aktiv'} ${h.a.when}. ` : ''}${Number.isFinite(h.over) ? `Bis ${metres(h.over)} über der Untergrenze` : 'Beginnt am Boden'}`;
    more.textContent = `${KINDS[h.a.kind]}, ${airLimit(h.a.lo)} bis ${airLimit(h.a.hi)}. ${h.climb ? `Beginnt beim Aufdrehen auf ${metres(h.climb)} an ${nameOf(h.leg)}, auf der Route bei ${km(h.from)}` : `Auf der Route von ${km(h.from)} bis ${km(h.to)}, ab Abschnitt zu ${nameOf(h.leg)}`}`;
    b.onclick = () => { $('airlist').close(); follow = false; map.setView(h, Math.max(map.getZoom(), 12)); };
    return b;
  }), ...(airHits.gap > 500 ? [note(`Für ${km(airHits.gap)} der Route gibt es hier keine Luftraumdaten. Enthalten sind Deutschland, Österreich und die Schweiz.`)] : []));
  $('a-stand').textContent = airStand();
}

// Im Flug: nächster Luftraum in der Höhe und zur Seite
function renderAirFly() {
  const box = $('f-air');
  box.hidden = !(state.airfly && mode === 'fly' && fix);
  if (box.hidden) return;
  const set = (id, value, label, turn = null) => {
    $(id).textContent = value;
    if (turn !== null) $(id).insertAdjacentHTML('afterbegin', `<i style="transform:rotate(${Math.round(turn)}deg)">↑</i>`);
    $(`${id}lab`).textContent = label;
  };
  const head = (text) => { $('a-in').hidden = !text; $('a-in').textContent = text; };
  box.dataset.level = '';
  if (!air || fix.alt === null) {
    head(!air ? (airFailed ? 'Luftraumdaten nicht geladen' : 'Luftraumdaten werden geladen …') : 'Ohne GPS-Höhe keine Luftraumwarnung');
    set('a-level', '–', 'in der Höhe');
    set('a-side', '–', 'zur Seite');
    return;
  }
  const r = around(air, fix, ground);
  const wind8 = (b) => ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
  const far = (d) => (d < 1000 ? metres(Math.round(d / 10) * 10) : km(d));
  const turn = (to) => (fix.heading === null ? null : to - fix.heading);
  const name = (a) => `${a.soft ? 'zeitweise: ' : ''}${a.name}`;
  if (r.in.length) {
    const now = r.in.sort((x, y) => x.a.soft - y.a.soft)[0];
    box.dataset.level = now.a.soft ? 'low' : 'bad';
    head(`${now.a.soft ? '! Zeitweise gesperrt' : '✕ Im Luftraum'}: ${now.a.name}${r.in.length > 1 ? ` und ${r.in.length - 1} weitere` : ''}`);
    const below = Number.isFinite(r.down);
    below || r.up < 1000 ? set('a-level', below ? `↓ ${far(r.down)}` : `↑ ${far(r.up)}`, below ? 'nach unten hinaus' : 'nach oben hinaus') : set('a-level', '–', 'reicht bis zum Boden');
    set('a-side', `${far(now.side)} ${wind8(now.to)}`, 'zum Rand', turn(now.to));
    return;
  }
  const close = (r.level && Math.abs(r.level.gap) < 150) || (r.side && r.side.d < 500);
  box.dataset.level = close ? 'low' : '';
  head(!covered(air, fix) ? 'Hier keine oder unvollständige Luftraumdaten' : airOld() ? 'Luftraumdaten sind veraltet' : '');
  r.level ? set('a-level', `${r.level.gap > 0 ? '↑' : '↓'} ${far(Math.abs(r.level.gap))}`, name(r.level.a)) : set('a-level', '–', 'keiner über dir');
  r.side ? set('a-side', `${far(r.side.d)} ${wind8(r.side.to)}`, name(r.side.a), turn(r.side.to)) : set('a-side', '–', 'keiner bis 50 km');
}

// Windstationen im Umkreis der Kartenmitte, Quellen siehe wind-sources.js
const WIND_OLD = 1800, WIND_GONE = 10800; // Sekunden: blass, ausgeblendet
const wind = windStore(distance, (again) => { clearTimeout(windDraw); windDraw = setTimeout(placeWind, 150); if (again) setWind(); });
let windDraw = 0;
let windTimer = 0;
const windMarks = new Map();
const windAge = (t) => Math.max(0, Date.now() / 1000 - t);
function setWind() {
  placeWind();
  clearTimeout(windTimer);
  if (state.over.wind) windTimer = setTimeout(loadWind, 400);
}
function loadWind() {
  if (!document.hidden && state.over.wind) wind.load(map.getCenter(), state.windradius * 1000).catch(() => {});
}
/** Stationen im Umkreis mit brauchbarem Alter, nächste zuerst */
function windNear() {
  const center = map.getCenter();
  return [...LINKED, ...wind.stations.values()].map((s) => ({ s, d: distance(center, s), age: s.last ? windAge(s.last._id) : 0 }))
    .filter((w) => w.d <= state.windradius * 1000 && w.age <= WIND_GONE).sort((a, b) => a.d - b.d);
}
const windSvg = (last, size) => `<svg viewBox="-13 -13 26 26" width="${size}" height="${size}" aria-hidden="true">${last ? windView.arrow({ dir: last['w-dir'] ?? undefined, avg: last['w-avg'], max: last['w-max'] ?? undefined }) : '<circle r="8" fill="#fff" stroke="#12202e" stroke-width="2"/><path d="M-3 3 3-3M-1.5-3H3V1.5" fill="none" stroke="#12202e" stroke-width="2"/>'}</svg>`;
const windPair = (last) => !last ? 'Link' : `${Math.round(last['w-avg'])} | ${Number.isFinite(last['w-max']) ? Math.round(last['w-max']) : '–'}`;
function placeWind() {
  const zoom = map.getZoom();
  const near = state.over.wind ? windNear() : [];
  const box = map.getBounds().pad(0.3);
  const used = [], labels = [], keep = new Set();
  // Dicht beieinander: die höhere Station zeigen, die anderen erscheinen beim Heranzoomen
  for (const { s, age } of zoom >= 7 ? near.sort((a, b) => (b.s.alt ?? 0) - (a.s.alt ?? 0)) : []) {
    if (!box.contains(s)) continue;
    const p = map.project(s, zoom);
    if (used.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 20)) continue;
    used.push(p);
    const named = zoom >= 9 && !labels.some((q) => Math.abs(q.x - p.x) < 56 && Math.abs(q.y - p.y) < 15);
    if (named) labels.push(p);
    const html = windSvg(s.last, 34) + (named ? `<span>${windPair(s.last)}</span>` : '');
    const className = `wind${age > WIND_OLD ? ' old' : ''}`;
    keep.add(s.key);
    const mark = windMarks.get(s.key);
    if (mark?.html === html && mark.className === className) continue;
    mark?.m.remove();
    const m = L.marker(s, { icon: L.divIcon({ html, className, iconSize: [34, 34] }), zIndexOffset: -1500, alt: s.last ? `Wind ${s.name}: ${windPair(s.last)} km/h` : `Windstation ${s.name}, Werte beim Betreiber` }).on('click', () => openWind(wind.stations.get(s.key) ?? s));
    overlays.wind.layer.addLayer(m);
    windMarks.set(s.key, { m, html, className });
  }
  for (const [key, { m }] of windMarks) if (!keep.has(key)) { overlays.wind.layer.removeLayer(m); windMarks.delete(key); }
  if ($('windlist').open) renderWindList();
  if ($('layers').open) showWindRow();
}
function renderWindList() {
  const near = windNear();
  const missing = wind.missing();
  $('wl-info').textContent = `${near.length} ${near.length === 1 ? 'Station' : 'Stationen'} im Umkreis von ${state.windradius} km um die Kartenmitte${missing.length ? `. Gerade nicht erreichbar: ${missing.join(', ')}` : ''}`;
  $('wl-rows').replaceChildren(...near.map(({ s, d, age }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = age > WIND_OLD ? 'old' : '';
    const min = Math.round(age / 60);
    b.innerHTML = `${windSvg(s.last, 34)}<span><b></b><small></small></span>` + (!s.last ? '<em>Live-Seite</em>' : `<i data-level="${windView.level(s.last['w-avg'])}">${Math.round(s.last['w-avg'])}</i><i data-level="${Number.isFinite(s.last['w-max']) ? windView.level(s.last['w-max'], true) : 'calm'}">${Number.isFinite(s.last['w-max']) ? Math.round(s.last['w-max']) : '–'}</i>`);
    b.querySelector('b').textContent = s.name;
    b.querySelector('small').textContent = `${Number.isFinite(s.alt) ? `${s.alt} m, ` : ''}${km(d)} ${windView.compass(bearing(map.getCenter(), s))}${s.last ? `, vor ${min} Min` : ''}`;
    b.onclick = () => openWind(s);
    return b;
  }));
}
function showWindRow() {
  $('windrow').hidden = !state.over.wind;
  const n = windNear().length;
  $('openwindlist').textContent = `Liste: ${n} ${n === 1 ? 'Station' : 'Stationen'}`;
  if (document.activeElement !== $('windradius')) $('windradius').value = state.windradius;
}
const windClock = (t) => new Date(t * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
let windOpen = '';
async function openWind(s) {
  windOpen = s.key;
  const show = (last) => {
    const age = Math.round(windAge(last._id) / 60);
    $('w-now').className = age * 60 > WIND_OLD ? 'old' : '';
    $('w-arrow').innerHTML = windSvg(last, 54);
    $('w-dir').textContent = Number.isFinite(last['w-dir']) ? `${Math.round(last['w-dir'])}° ${windView.compass(last['w-dir'])}` : '–';
    for (const [id, v, gust] of [['w-avg', last['w-avg'], false], ['w-max', last['w-max'], true]]) {
      $(id).textContent = Number.isFinite(v) ? Math.round(v) : '–';
      $(id).dataset.level = Number.isFinite(v) ? windView.level(v, gust) : 'calm';
    }
    $('w-temp').textContent = Number.isFinite(last.temp) ? `${num(last.temp, 0)}°` : '–';
    $('w-age').textContent = age < 100 ? age : windClock(last._id);
    $('w-ageunit').textContent = age < 100 ? 'Min' : 'Uhr';
  };
  $('w-name').textContent = `${s.name}${Number.isFinite(s.alt) ? ` (${s.alt} m)` : ''}`;
  $('w-now').hidden = $('w-chart').hidden = !s.last;
  $('w-live').hidden = !!s.last;
  if (s.last) show(s.last); else $('w-live').href = s.url;
  const url = s.url || '';
  const link = $('w-source');
  link.textContent = s.source;
  $('w-via').textContent = `${s.via ? ` über ${s.via}` : ''}${s.hourly ? ', nur stündliche Werte' : ''}. Ohne Gewähr.`;
  /^https?:\/\//.test(url) ? link.setAttribute('href', url) : link.removeAttribute('href');
  $('w-plot').replaceChildren();
  $('w-scale').replaceChildren();
  $('w-state').textContent = s.history ? 'Verlauf wird geladen …' : !s.last ? 'Die Live-Werte und den Verlauf der letzten 24 Stunden zeigt der Betreiber auf seiner Seite.' : 'Für diese Station gibt es hier keinen Verlauf.';
  if (!$('wind').open) $('wind').showModal();
  $('wind').scrollTop = 0;
  if (!s.history) return;
  try {
    const list = await s.history();
    if (windOpen !== s.key) return;
    const cols = windView.columns(list, s.hourly ? 3600 : 600);
    if (!cols.length) { $('w-state').textContent = 'Kein Verlauf vorhanden.'; return; }
    if (list[0]._id >= s.last._id && Number.isFinite(list[0]['w-avg'])) show(list[0]);
    const { plot, scale } = windView.chart(cols, windClock, s.hourly ? 3600 : 600);
    $('w-plot').innerHTML = plot;
    $('w-scale').innerHTML = scale;
    $('w-state').textContent = '';
    $('w-plot').scrollLeft = $('w-plot').scrollWidth;
  } catch { if (windOpen === s.key) $('w-state').textContent = 'Verlauf nicht geladen. Bitte Internetverbindung prüfen.'; }
}

// Start- und Landeplätze aus OpenStreetMap, liegen der App bei (tools/build-sites.mjs)
let sites = null;
let sitesLoading = false;
const siteMarks = new Map();
async function loadSites() {
  if (sites || sitesLoading) return;
  sitesLoading = true;
  try { sites = (await (await fetch('sites.json')).json()).sites; } catch { /* nächster Versuch mit setOverlays */ }
  sitesLoading = false;
  placeSites();
}
const siteSvg = (type) => `<svg viewBox="0 0 24 24" aria-hidden="true">${type.includes('T') ? `<path d="M12 ${type === 'TL' ? '3l6 8' : '6l7 11'}H${type === 'TL' ? 6 : 5}z"/>` : ''}${type.includes('L') ? `<path d="M12 ${type === 'TL' ? '21l6-8' : '18l7-11'}H${type === 'TL' ? 6 : 5}z"/>` : ''}</svg>`;
function placeSites() {
  const zoom = map.getZoom();
  const show = state.over.sites && sites && zoom >= 8;
  const box = show && map.getBounds().pad(0.15);
  map.getContainer().dataset.sites = zoom < 10 ? 'dot' : zoom < 13 ? 'icon' : 'name';
  const wanted = new Set(show ? sites.filter((s) => box.contains([s[0], s[1]])) : []);
  for (const [s, m] of siteMarks) if (!wanted.has(s)) { m.remove(); overlays.sites.layer.removeLayer(m); siteMarks.delete(s); }
  for (const s of wanted) {
    if (siteMarks.has(s)) continue;
    const [lat, lng, type, name, , flags] = s;
    const label = document.createElement('div');
    label.innerHTML = `${siteSvg(type)}<span></span>`;
    label.lastChild.textContent = name;
    const m = L.marker([lat, lng], { icon: L.divIcon({ html: label, className: `site ${type}${/[ip]/.test(flags) ? ' limited' : ''}`, iconSize: [30, 30] }), zIndexOffset: -2000, alt: name || (type === 'L' ? 'Landeplatz' : 'Startplatz') });
    m.on('click', () => openSite(s));
    siteMarks.set(s, m);
    overlays.sites.layer.addLayer(m);
  }
}
function openSite([lat, lng, type, name, dirs, flags, web]) {
  const box = $('sitebox');
  box.replaceChildren();
  const add = (tag, text) => { const el = document.createElement(tag); el.textContent = text; box.append(el); return el; };
  const kind = type === 'TL' ? 'Start- und Landeplatz' : type === 'L' ? (flags.includes('t') ? 'Toplandeplatz' : 'Landeplatz') : flags.includes('u') ? 'Übungshang' : flags.includes('w') ? 'Windenstartplatz' : 'Startplatz';
  add('h2', name || kind);
  add('p', [name && kind, dirs && `Startrichtung ${dirs.replaceAll('E', 'O').split(' ').join(', ')}`].filter(Boolean).join(', '));
  if (flags.includes('i')) add('p', 'Nicht als offizieller Platz eingetragen').className = 'warn';
  if (flags.includes('p')) add('p', 'Nur mit Erlaubnis').className = 'warn';
  add('small', 'Ohne Gewähr. Regeln und Sperrzeiten beim Geländehalter prüfen.');
  if (web) Object.assign(add('a', 'Website'), { href: web, target: '_blank', rel: 'noopener' });
  if (mode === 'plan') {
    const b = add('button', state.route.length ? 'Als Wegpunkt anhängen' : 'Als Startpunkt setzen');
    b.type = 'button';
    b.className = 'primary wide';
    b.onclick = () => { $('site').close(); state.route.push({ lat, lng, name: name || kind }); routeChanged(); };
  }
  for (const p of box.querySelectorAll('p')) if (!p.textContent) p.remove();
  $('site').showModal();
}
let thermalKey = '';
function setOverlays() {
  const key = thermalNow().join('_');
  // Ohne Netz die Karte behalten, die schon geladen ist
  if (state.over.thermals && key !== thermalKey && (!thermalKey || navigator.onLine)) {
    thermalKey = key;
    overlays.thermals.layer.setUrl(`https://thermal.kk7.ch/tiles/thermals_${key}/{z}/{x}/{y}.png?src=${location.hostname}`);
  }
  for (const [id, { layer }] of Object.entries(overlays)) state.over[id] ? layer.addTo(map) : layer.remove();
  if (state.over.sites) loadSites();
  placeSites();
  placeAir();
  setWind();
}

// Fehlt eine Kachel (kein Netz, oder OpenTopoMap bricht die HTTP/2-Übertragung ab), den Ausschnitt aus einer gröberen Stufe vergrößern
function coarser(layer, { x, y, z }, up = 1) {
  if (up > 4 || z - up < 1) return Promise.reject(new Error('keine gröbere Kachel'));
  const f = 2 ** up;
  const c = { x: Math.floor(x / f), y: Math.floor(y / f), z: z - up };
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 512;
      const size = img.naturalWidth / f;
      canvas.getContext('2d').drawImage(img, (x - c.x * f) * size, (y - c.y * f) * size, size, size, 0, 0, 512, 512);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = reject;
    img.src = L.Util.template(layer._url, { ...c, s: layer._getSubdomain(c) });
  }).catch(() => coarser(layer, { x, y, z }, up + 1));
}
// Derselbe Ausschnitt von OpenTopoMap, für Gebiete außerhalb der amtlichen Karten
function topoTile(coords) {
  const direct = coords.z > topo.options.maxNativeZoom ? Promise.reject(new Error('zu fein')) : new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img.src);
    img.onerror = reject;
    img.src = L.Util.template(topo._url, { ...coords, s: topo._getSubdomain(coords) });
  });
  return direct.catch(() => coarser(topo, coords));
}
for (const layer of Object.values(layers).flatMap((l) => l.parts)) {
  layer.on('tileerror', ({ tile, coords }) => {
    if (tile.replaced || layer.options.errorTileUrl) return;
    tile.replaced = true;
    const source = layer === swiss || layer === france ? topoTile(coords).catch(() => coarser(layer, coords)) : coarser(layer, coords);
    source.then((src) => { tile.src = src; }).catch(() => {});
  });
}
// Außerhalb Bayerns sind die amtlichen Kacheln durchsichtig: dort OpenTopoMap dahinterlegen
const probe = Object.assign(document.createElement('canvas'), { width: 16, height: 16 }).getContext('2d', { willReadFrequently: true });
function pixels(img) {
  probe.clearRect(0, 0, 16, 16);
  probe.drawImage(img, 0, 0, 16, 16);
  return probe.getImageData(0, 0, 16, 16).data;
}
const hasHoles = (img) => pixels(img).some((v, i) => i % 4 === 3 && v < 250);
const isBlank = (img) => pixels(img).every((v) => v > 253);
for (const layer of [byTopo, byWeb, byPhoto]) {
  layer.on('tileload', ({ tile, coords }) => {
    if (!hasHoles(tile)) return;
    const show = (src) => { tile.style.background = `url("${src}") 0 0 / 100% 100%`; };
    topoTile(coords).then(show).catch(() => {});
  });
}
// Die Karten der Schweiz und Frankreichs sind außerhalb ihres Gebiets weiß
for (const layer of [swiss, france]) {
  layer.on('tileload', ({ tile, coords }) => {
    if (tile.replaced || !isBlank(tile)) return;
    tile.replaced = true;
    topoTile(coords).then((src) => { tile.src = src; }).catch(() => {});
  });
}
function setLayer() {
  for (const [key, { parts }] of Object.entries(layers)) for (const part of parts) key === state.layer ? part.addTo(map) : part.remove();
}
new ResizeObserver(() => { map.invalidateSize({ pan: false }); if (follow && fix) map.panTo(fix, { animate: false }); }).observe($('stage'));

const line = (opt) => L.polyline([], { interactive: false, ...opt }).addTo(map);
const casing = line({ color: '#12202e', weight: 9, opacity: 0.9 });
// Strecke nach Luftraum: frei, zeitweise gesperrt, im Luftraum, ungeprüft. Rot ist auch breiter, damit es nicht nur an der Farbe hängt
const ZONE = { none: ['#b3127f', 4], ok: ['#00e03c', 5], soft: ['#ff9d00', 6], bad: ['#ff1a1a', 8] };
const reach = Object.fromEntries(Object.entries(ZONE).map(([k, [color, weight]]) => [k, line({ color, weight, lineCap: 'butt' })]));
const unreach = line({ color: '#12202e', weight: 4, dashArray: '3 9' });
const track = line({ color: '#0a5bd6', weight: 3 });
// Gewertetes Dreieck: unter der Route, damit rote Warnungen sichtbar bleiben
const scored = line({ color: '#0b7a3b', weight: 16, opacity: 0.4 }).bringToBack();
const divIcon = (html, className = '', size = [0, 0]) => L.divIcon({ html, className, iconSize: size });
const hitIcon = divIcon('<div class="hit">✕</div>', '', [28, 28]);
const hitMarks = L.layerGroup().addTo(map);
const meMark = L.marker([0, 0], { icon: divIcon(''), interactive: false, zIndexOffset: 900 });
const simMark = L.marker([0, 0], { icon: divIcon(''), interactive: false, zIndexOffset: 1000 });
const arrowIcon = (deg, color) => divIcon(`<svg viewBox="0 0 36 36" style="transform:rotate(${Math.round(deg)}deg)"><path d="M18 3 30 32 18 25 6 32Z" fill="${color}" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg>`, 'arrow', [36, 36]);
let wpMarks = [];

function fitRoute(animate = true) {
  if (state.route.length > 1) map.fitBounds(L.latLngBounds(state.route), { paddingTopLeft: [40, 40], paddingBottomRight: [130, mode === 'plan' && map.getSize().y > 350 ? 80 : 50], maxZoom: 14, animate });
  else if (state.route.length) map.setView(state.route[0], 13, { animate });
}

map.on('contextmenu', (e) => openAirAt(e.latlng)); // langes Drücken, auch beim Planen
map.on('click', (e) => {
  if (mode !== 'plan' || !placing) { openAirAt(e.latlng); return; }
  state.route.push({ lat: e.latlng.lat, lng: e.latlng.lng, name: '' });
  routeChanged();
  $('panel').scrollTop = $('panel').scrollHeight;
});
map.on('dragstart', () => { follow = false; $('locate').classList.remove('on'); });

// ---------- Route bearbeiten ----------
function routeChanged() {
  if (state.route.length < 2) { autoWaiting = false; state.auto = null; }
  if (!state.route.length) { state.routeName = ''; placing = true; }
  save();
  buildList();
  buildMarks();
  update();
}

function buildMarks() {
  wpMarks.forEach((m) => m.remove());
  wpMarks = state.route.map((p, i) => {
    const m = L.marker(p, { draggable: mode === 'plan', icon: divIcon('') }).addTo(map);
    m.on('dragend', () => { const q = m.getLatLng();
      p.lat = q.lat; p.lng = q.lng; if (i === 0) state.startAlt = null; save(); update(); });
    return m;
  });
  buildAddMarks();
}

// ---------- Punkte setzen an/aus, Rückgängig ----------
function setPlacing(on) { placing = on; update(); }
$('placing').onclick = () => setPlacing(!placing);
$('undo').onclick = () => {
  const empty = state.route.length < 2;
  const step = undo.undo();
  if (!step) return;
  const { next, ...rest } = step;
  Object.assign(state, rest);
  if (state.flight) state.flight.next = Math.max(1, Math.min(next ?? state.flight.next, state.route.length - 1));
  autoWaiting = false;
  if (empty && state.route.length > 2) placing = false; // gelöschte Route ist wieder da
  routeChanged();
  if (state.route.length && !state.route.some((p) => map.getBounds().contains(p))) fitRoute();
};
$('list').addEventListener('focusout', () => undo.settle());
// Über der Quellenangabe, die je nach Karte mehrere Zeilen hat
new ResizeObserver(([e]) => { $('planbtns').style.bottom = `${Math.ceil(e.target.offsetHeight) + 8}px`; }).observe(map.attributionControl.getContainer());

// ---------- Zwischenpunkte: „+“ auf jedem Abschnitt, antippen oder an die gewünschte Stelle ziehen ----------
const addIcon = divIcon('<div class="insert"><i>+</i></div>', '', [44, 44]);
const preview = line({ color: '#b3127f', weight: 4, dashArray: '6 8' });
let addMarks = [];
let inserting = false;

function insertPoint(at, { lat, lng }) {
  state.route.splice(at, 0, { lat, lng, name: '' });
  // Auf dem gerade geflogenen Abschnitt ist der neue Punkt das nächste Ziel
  if (state.flight && at < state.flight.next) state.flight.next++;
  routeChanged();
  $('list').children[at].scrollIntoView({ block: 'nearest' });
}

function buildAddMarks() {
  addMarks.forEach((m) => m.remove());
  inserting = false;
  preview.setLatLngs([]);
  addMarks = mode !== 'plan' ? [] : state.route.slice(1).map((q, k) => {
    const p = state.route[k];
    const m = L.marker(p, { draggable: true, icon: addIcon, zIndexOffset: -500 });
    m.on('click', () => insertPoint(k + 1, m.getLatLng()));
    m.on('dragstart', () => { inserting = true; });
    m.on('drag', () => preview.setLatLngs([p, m.getLatLng(), q]));
    m.on('dragend', () => insertPoint(k + 1, m.getLatLng()));
    return m;
  });
}

// Höhenschilder rund um den Punkt: dorthin, wo am wenigsten verdeckt wird
function placeLabels() {
  const shared = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const size = map.getSize();
  const at = state.route.map((p) => map.latLngToContainerPoint(p));
  const busy = at.map(({ x, y }) => [x - 15, y - 15, x + 15, y + 15]);
  for (const m of addMarks) if (map.hasLayer(m)) { const { x, y } = map.latLngToContainerPoint(m.getLatLng()); busy.push([x - 14, y - 14, x + 14, y + 14]); }
  const dots = busy.length; // Punkte und „+“ zu verdecken wiegt schwerer als Schilder
  busy.push(...keyRects());
  const labels = wpMarks.map((m) => m.getElement()?.querySelector('.wp span'));
  const sizes = labels.map((el) => el && [el.offsetWidth, el.offsetHeight]);
  labels.forEach((el, i) => {
    if (!el) return;
    const [w, h] = sizes[i];
    let best = null;
    for (const [dx, dy] of [[18, -h / 2], [-18 - w, -h / 2], [-w / 2, -19 - h], [-w / 2, 19], [12, -12 - h], [12, 12], [-12 - w, -12 - h], [-12 - w, 12]]) {
      const box = [at[i].x + dx, at[i].y + dy, at[i].x + dx + w, at[i].y + dy + h];
      const cost = busy.reduce((sum, b, n) => sum + shared(box, b) * (n < dots ? 5 : 1), 0) + w * h - shared(box, [0, 0, size.x, size.y]);
      if (!best || cost < best.cost - 1) best = { cost, dx, dy, box };
    }
    el.style.left = `${best.dx}px`;
    el.style.top = `${best.dy}px`;
    busy.push(best.box);
  });
}

// In die Mitte des sichtbaren Abschnitts, mit Abstand zu Punkten und Knöpfen. Die Schilder weichen danach aus.
// Auf sehr kurzen Abschnitten ist kein Platz: dafür gibt es das „+“ in der Liste.
function placeAddMarks() {
  if (inserting || !addMarks.length) return;
  const at = state.route.map((p) => map.latLngToContainerPoint(p));
  const view = L.bounds([16, 16], map.getSize().subtract([16, 16]));
  const keys = keyRects().map(([l, t, r, b]) => L.bounds([l - 14, t - 14], [r + 14, b + 14]));
  const taken = [];
  addMarks.forEach((m, k) => {
    const seen = L.LineUtil.clipSegment(at[k], at[k + 1], view);
    const spot = seen && [0.5, 0.58, 0.42, 0.66, 0.34, 0.74, 0.26].map((t) => seen[0].add(seen[1].subtract(seen[0]).multiplyBy(t)))
      .find((s) => !keys.some((k) => k.contains(s)) && !at.some((w) => w.distanceTo(s) < 22) && !taken.some((w) => w.distanceTo(s) < 28));
    if (!spot) { m.remove(); return; }
    taken.push(spot);
    m.setLatLng(map.containerPointToLatLng(spot)).addTo(map);
    m.getElement().setAttribute('aria-label', `Punkt zwischen ${nameOf(k)} und ${nameOf(k + 1)} einfügen`);
  });
}
map.on('zoomend', () => { if (state.route.length > 1) update(); }); // Mindestlänge kurzer Verletzungen hängt am Maßstab
map.on('moveend resize', () => { placeAddMarks(); placeLabels(); placeSites(); placeAir(); setWind(); });

function buildList() {
  $('list').replaceChildren(...state.route.map((p, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="num">${i || 'S'}</span><div class="who"><input aria-label="Name" enterkeyhint="done"><small></small></div>
      <div class="arr"><span class="what">${i ? 'Ankunft' : 'Start'}</span><b></b><small class="st"></small></div>
      <button class="up" aria-label="Nach oben" ${i ? '' : 'disabled'}>↑</button><button class="del" aria-label="Löschen">✕</button>`;
    li.classList.toggle('climbs', Boolean(p.climbTo && i < state.route.length - 1));
    if (i < state.route.length - 1) {
      li.append(p.climbTo ? climbRow(p) : addRow(p));
      const q = state.route[i + 1];
      const ins = document.createElement('button');
      ins.className = 'ins';
      ins.innerHTML = '<i>+</i>';
      ins.setAttribute('aria-label', `Punkt zwischen ${nameOf(i)} und ${nameOf(i + 1)} einfügen`);
      ins.onclick = () => insertPoint(i + 1, { lat: (p.lat + q.lat) / 2, lng: (p.lng + q.lng) / 2 });
      li.append(ins);
    }
    const inp = li.querySelector('input');
    inp.value = p.name;
    inp.placeholder = nameOf(i);
    if (p.name) inp.placeholder = '';
    inp.oninput = () => { p.name = inp.value.trim(); save(); update(); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
    li.querySelector('.up').onclick = () => {
      const r = state.route;
      [r[i - 1], r[i]] = [r[i], r[i - 1]];
      if (i === 1) state.startAlt = null;
      routeChanged();
    };
    li.querySelector('.del').onclick = () => { state.route.splice(i, 1); if (i === 0) state.startAlt = null; routeChanged(); };
    return li;
  }));
}

// Pfeile als Grafik, weil iOS die Schriftzeichen als Emoji zeigt
const arrow = (path, label) => `<svg class="ar" viewBox="0 0 16 16" role="img" aria-label="${label}"><path d="${path}"/></svg>`;
const IN = arrow('M3 3 12 12M12 5.5V12H5.5', 'Ankunft');
const OUT = arrow('M3 13 12 4M5.5 4H12V10.5', 'Abflug');

function rowWith(html) {
  const row = document.createElement('div');
  row.className = 'climb';
  row.innerHTML = html;
  return row;
}

// Wegpunkt ohne Aufdrehen: Antippen trägt eine Abflughöhe ein, die gleich geändert werden kann
function addRow(p) {
  const row = rowWith('<button class="add">↻ Aufdrehen</button>');
  row.firstChild.onclick = () => {
    const i = state.route.indexOf(p);
    const alt = i ? plan?.arrivals[i - 1]?.alt : startAltitude();
    if (alt === undefined || alt === null) return;
    // Vorschlag: was bis zum nächsten Wegpunkt mit Sicherheitshöhe nötig ist, sonst 300 m Gewinn
    const need = required(p, state.route[i + 1], { ratio: state.ratio, safety: state.safety, ground }) ?? 0;
    p.climbTo = Math.ceil(Math.max(need > alt ? need : alt + 300, 50) / 50) * 50;
    routeChanged();
    const inp = $('list').children[i].querySelector('.climb input');
    inp.focus();
    inp.select();
  };
  return row;
}

// Wegpunkt mit Aufdrehen: Abflughöhe ändern oder Aufdrehen entfernen
function climbRow(p) {
  const row = rowWith(`<label><span class="what">Abflug</span> ${OUT} <input type="number" inputmode="numeric" enterkeyhint="done" min="0" max="9000" aria-label="Abflughöhe in Meter über Meer"> m</label>
    <div class="dep"><span class="what">Abflug</span> ${OUT}<b></b></div><span class="gain"></span><button aria-label="Aufdrehen entfernen">✕</button><small></small>`);
  const inp = row.querySelector('input');
  inp.value = p.climbTo;
  inp.oninput = () => { const v = parseFloat(inp.value); if (v > 0) { p.climbTo = v; delete p.auto; save(); update(); } }; // ab jetzt von Hand gesetzt
  inp.onblur = () => { inp.value = p.climbTo; };
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
  row.querySelector('button').onclick = () => { delete p.climbTo; delete p.auto; routeChanged(); };
  return row;
}

// ---------- Aufdrehen berechnen ----------
// Wofür das Ergebnis gilt: ändert sich davon etwas, ist es veraltet
const autoKey = () => JSON.stringify([state.route.map((p) => [p.lat, p.lng, p.climbTo ?? 0]), startAltitude(), state.ratio, state.safety]);
let autoWaiting = false; // gedrückt, aber Geländedaten fehlen noch

function runAuto() {
  const startAlt = startAltitude();
  const result = state.route.length > 1 && startAlt !== null
    ? planClimbs({ route: state.route, startAlt, ratio: state.ratio, safety: state.safety, ground }) : null;
  autoWaiting = !result;
  if (!result) { update(); return; }
  state.route = result.route;
  state.auto = { key: autoKey(), count: result.count, gain: result.gain };
  routeChanged();
}
$('auto').onclick = runAuto;

function renderAuto() {
  $('autobox').hidden = state.route.length < 2 || Boolean(state.flight);
  const old = state.auto && state.auto.key !== autoKey();
  const mine = state.route.some((p) => p.auto);
  const btn = $('auto');
  btn.disabled = autoWaiting;
  btn.textContent = autoWaiting ? 'Geländedaten werden geladen …' : mine && old ? '↻ Aufdrehen neu berechnen' : '↻ Aufdrehen berechnen';
  const show = state.auto && !autoWaiting && (!old || mine);
  $('autorow').hidden = !show;
  if (!show) return;
  const { count, gain } = state.auto;
  $('autoinfo').textContent = old ? '! Geändert: bitte neu berechnen' : count ? `✓ ${count}× aufdrehen, zusammen ${metres(gain)}` : '✓ Reicht ohne Aufdrehen';
  $('autoinfo').className = old ? 'old' : '';
}

// ---------- Berechnen ----------
const startAltitude = () => (state.route.length ? state.startAlt ?? ground(state.route[0]) : null);
const nextIndex = () => Math.min(state.flight?.next ?? 1, state.route.length - 1);

function compute() {
  const { route, ratio, safety } = state;
  const alt = startAltitude();
  plan = route.length > 1 && alt !== null ? glidePath({ origin: { ...route[0], alt }, points: route.slice(1), ratio, safety, ground }) : null;
  live = mode === 'fly' && state.flight && route.length > 1 && fix && fix.alt !== null
    ? glidePath({ origin: fix, points: route.slice(nextIndex()), ratio, safety, ground, launch: distance(fix, route[0]) < 200 }) : null;
}

// ---------- Geflogene Strecke und Streckenflug-Punkte ----------
const TRACK_KEY = 'gleitflug.track.v1';
let flown = []; // Flugweg des laufenden oder letzten Flugs: [{lat,lng}]
let flownDist = 0;
let trackSaved = 0;
try {
  flown = (JSON.parse(localStorage.getItem(TRACK_KEY)) || []).map(([lat, lng]) => ({ lat, lng }));
  flownDist = flown.slice(1).reduce((sum, p, i) => sum + distance(flown[i], p), 0);
  track.setLatLngs(flown);
} catch { flown = []; }
function saveTrack() {
  if (demo) return;
  trackSaved = Date.now();
  try { localStorage.setItem(TRACK_KEY, JSON.stringify(flown.map((p) => [+p.lat.toFixed(5), +p.lng.toFixed(5)]))); } catch { /* Speicher voll */ }
}
function resetTrack() {
  flown = [];
  flownDist = 0;
  scoreCache = { key: '', at: 0, value: null };
  track.setLatLngs([]);
  saveTrack();
}
function record(p) {
  const last = flown.at(-1);
  const step = last ? distance(last, p) : 0;
  if (last && step < Math.max(15, p.acc)) return; // GPS-Zittern am Boden zählt nicht
  flown.push({ lat: p.lat, lng: p.lng });
  flownDist += step;
  track.addLatLng(p);
  if (Date.now() - trackSaved > 15000) saveTrack();
}

let scoreCache = { key: '', at: 0, value: null };
function score(path, key) {
  const fresh = scoreCache.key === key;
  // Im Flug wächst der Weg ständig: höchstens alle 10 s neu rechnen
  if (fresh || (mode === 'fly' && scoreCache.key.startsWith(`fly ${state.contest}`) && flown.length > 20 && Date.now() - scoreCache.at < 10000)) return scoreCache.value;
  scoreCache = { key, at: Date.now(), value: bestScore(path(), CONTESTS[state.contest]) };
  return scoreCache.value;
}
function renderScore() {
  const fly = mode === 'fly';
  fly ? track.addTo(map) : track.remove(); // beim Planen würde die Spur rote Warnungen verdecken
  const show = fly ? flown.length > 1 || Boolean(state.flight) : mode === 'plan' && state.route.length > 1;
  $('score').hidden = !show;
  const s = !show ? null : fly ? flown.length > 1 && score(() => thin(flown), `fly ${state.contest} ${flown.length}`)
    : score(() => densify(state.route), `plan ${state.contest} ${state.route.map((p) => [p.lat, p.lng])}`);
  const dist = fly ? flownDist : state.route.slice(1).reduce((sum, p, i) => sum + distance(state.route[i], p), 0);
  $('x-lab').textContent = fly ? (state.flight ? 'geflogen' : 'letzter Flug') : 'Route';
  $('x-dist').textContent = km(dist);
  $('x-type').textContent = s ? { free: 'Freie Strecke', flat: 'Flaches Dreieck', fai: 'FAI-Dreieck' }[s.type] : 'Wertung';
  $('x-km').textContent = s ? `${num(s.km, 1)} km` : '–';
  $('x-contest').textContent = `Punkte ${CONTESTS[state.contest].name}`;
  $('x-points').textContent = s ? num(s.points, 1) : '–';
  $('score').dataset.type = s ? s.type : '';
  scored.setLatLngs(s && s.type !== 'free' ? [...s.turns, s.turns[0]] : []);
}

let queued = false;
function update() {
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; compute(); checkAir(); render(); }, 20);
}

// ---------- Anzeigen ----------
const aglText = (a) => (a.agl === null ? '' : a.agl < 0 ? `${metres(-a.agl)} unter Grund` : `${metres(a.agl)} über Grund`);

const perPixel = () => (40075016 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (256 * 2 ** map.getZoom()); // Meter
function render() {
  const { route } = state;
  const flying = mode === 'fly' && state.flight;
  const next = nextIndex();

  // Liste und Wegpunkt-Schilder
  route.forEach((p, i) => {
    const li = $('list').children[i];
    const passed = Boolean(flying && i < next);
    let a = null;
    const airAt = (flying ? airLive.points[i - next + 1] : airHits.points[i]) ?? {};
    const airLevel = passed ? '' : [airAt.in, airAt.out].find((l) => l === 'bad') ?? airAt.in ?? airAt.out ?? '';
    const lock = (l) => (l ? ` <b class="lock" data-level="${l}" aria-label="${l === 'bad' ? 'im Luftraum' : 'zeitweise gesperrt'}">✕</b>` : '');
    if (flying) a = passed ? null : live?.arrivals[i - next];
    else if (i > 0) a = plan?.arrivals[i - 1];
    let alt = flying ? a?.alt : i === 0 ? startAltitude() : a?.alt;
    if (a?.status === 'blocked' && a.agl !== null && a.agl < 0) alt = null; // hinter dem Hindernis und unter Grund: Zahl wäre sinnlos
    li.dataset.status = a?.status ?? '';
    li.dataset.air = airLevel;
    li.hidden = passed;
    const leg = i ? `+${km(distance(route[i - 1], p))}` : '';
    li.querySelector('.who small').textContent = flying && a ? `noch ${km(a.d)}` : i ? leg : 'Startplatz';
    // Abflug nach dem Aufdrehen: steht im Abschnitt zum nächsten Punkt
    const out = p.climbTo && !passed ? (flying ? live?.arrivals[i - next + 1] : plan?.arrivals[i]) : null;
    const climbing = out?.gain > 0;
    li.querySelector('.arr b').innerHTML = passed ? '' : `${climbing && i ? IN : ''}${metres(alt)}`;
    const icon = a ? STATUS[a.status][0] : '';
    li.querySelector('.st').textContent = !a ? '' : a.status === 'blocked' || a.status === 'unknown' ? STATUS[a.status]
      : `${icon} ${aglText(a).replace('über', 'ü.')}`;
    const row = p.climbTo && li.querySelector('.climb .gain');
    if (row) {
      row.textContent = climbing ? `↻ +${metres(out.gain)}` : '';
      li.querySelector('.dep').hidden = !climbing;
      li.querySelector('.dep b').textContent = climbing ? metres(out.start) : '';
      const info = li.querySelector('.climb small');
      const q = route[i + 1];
      const short = out && q && ['low', 'below', 'blocked'].includes(out.status);
      const need = short ? required(p, q, { ratio: state.ratio, safety: state.safety, ground }) : null;
      info.textContent = need !== null && need > out.start ? `! Bis ${nameOf(i + 1)} nötig: ${metres(Math.ceil(need / 10) * 10)}`
        : out && !climbing ? `Ohne Wirkung: Ankunft schon auf ${metres(out.start)}` : '';
      const wall = climbing && !airAt.in && airAt.out ? `Ab ${metres(airAt.lo)} ${airAt.out === 'soft' ? 'zeitweise gesperrt' : 'Luftraum'}: ${airAt.a.name}` : '';
      if (wall) info.textContent = `${info.textContent ? `${info.textContent}. ` : '! '}${wall}`;
      info.className = short || wall ? 'short' : '';
    }
    wpMarks[i].setLatLng(p);
    const known = !passed && alt !== null && alt !== undefined;
    const label = climbing ? `<span class="two"><em class="out">${OUT}${metres(out.start)}${lock(airAt.out)}</em>${known ? `<em>${i ? IN : ''}${metres(alt)} ${icon}</em>` : ''}</span>`
      : known ? `<span>${icon} ${metres(alt)}</span>` : '';
    const html = `<div class="wp${passed ? ' passed' : ''}" data-air="${airLevel}"><i>${i || 'S'}</i>${label}</div>`;
    if (wpMarks[i].lastHtml !== html) { wpMarks[i].lastHtml = html; wpMarks[i].setIcon(divIcon(html)); }
    wpMarks[i].getElement()?.setAttribute('aria-label', nameOf(i));
  });

  placeAddMarks();
  placeLabels();

  // Routenlinie: Farbe nach Luftraum, ab der Geländeberührung gestrichelt
  const active = flying ? live : plan;
  const pts = flying && fix ? [fix, ...route.slice(next)] : route;
  casing.setLatLngs(route.length > 1 ? pts : []);
  const parts = { none: [], ok: [], soft: [], bad: [], lost: [] };
  const zones = (flying ? airLive : airHits).zones;
  if (active) {
    const px = perPixel();
    for (const z of zones ? widen(zones, [0, ...active.arrivals.map((a) => a.d)], active.total, 16 * px, 17 * px) : [{ from: 0, to: active.total, level: 'none' }]) {
      let at = z.from;
      for (const g of active.gaps) {
        if (g.to <= at || g.from >= z.to) continue;
        if (g.from > at) parts[z.level].push(section(pts, at, g.from));
        // Nicht fliegbare Stücke nie grün; ein Luftraum bleibt auch dort sichtbar
        if (z.level === 'bad' || z.level === 'soft') parts[z.level].push(section(pts, Math.max(at, g.from), Math.min(z.to, g.to)));
        at = Math.min(z.to, g.to);
      }
      if (at < z.to) parts[z.level].push(section(pts, at, z.to));
    }
    for (const g of active.gaps) parts.lost.push(section(pts, g.from, g.to));
  } else if (route.length > 1) parts.none.push(pts);
  for (const k of Object.keys(reach)) reach[k].setLatLngs(parts[k]);
  casing.setStyle({ color: parts.lost.length ? '#fff' : '#12202e' });
  const has = new Set(zones?.map((z) => z.level));
  $('zonekey').hidden = flying || mode === 'fly' || !active || !has.size;
  for (const el of $('zonekey').children) el.hidden = el.dataset.z === 'lost' ? !active?.gaps.length : !has.has(el.dataset.z);
  unreach.setLatLngs(parts.lost);
  hitMarks.clearLayers();
  for (const g of active?.gaps ?? []) L.marker(g, { icon: hitIcon, interactive: false }).addTo(hitMarks);

  if (fix) {
    meMark.setLatLng(fix).addTo(map);
    const key = fix.heading === null ? 'dot' : Math.round(fix.heading);
    if (meMark.key !== key) { meMark.key = key; meMark.setIcon(fix.heading === null ? divIcon('<div class="dot"></div>', '', [22, 22]) : arrowIcon(fix.heading, '#0a5bd6')); }
  }

  // Planen
  const total = plan?.total ?? 0;
  const climbs = plan ? plan.arrivals.reduce((sum, a) => sum + a.gain, 0) : 0;
  $('openroutes').textContent = route.length ? 'Route sichern oder öffnen' : 'Gesicherte Route öffnen oder importieren';
  $('placing').setAttribute('aria-pressed', placing);
  $('placing').querySelector('b').textContent = placing ? 'an' : 'aus';
  $('undo').hidden = !undo.size;
  $('taphint').hidden = placing && route.length < 2;
  $('taphint').textContent = placing ? 'Ein Tipp auf die Karte setzt einen Punkt.' : 'Ein Tipp auf einen Luftraum zeigt seine Höhen.';
  $('planhint').textContent = route.length < 2 && !placing ? 'Schalte „Punkte setzen“ ein, um die Route anzulegen.'
    : route.length === 0 ? 'Tippe auf die Karte, um den Startplatz zu setzen.'
    : route.length === 1 ? 'Tippe weiter, um Wegpunkte anzuhängen. Zum Verschieben Punkt ziehen.'
      : `${route.length - 1} ${route.length === 2 ? 'Wegpunkt' : 'Wegpunkte'}${plan ? `, Höhenverlust ${metres(total / state.ratio)}` : ''}${climbs > 0 ? `, aufdrehen ${metres(climbs)}` : ''}`;
  $('planhead').hidden = !route.length;
  if (route.length && document.activeElement !== $('startalt')) {
    const g = ground(route[0]);
    $('startalt').placeholder = g === null ? '…' : Math.round(g);
    $('startalt').value = state.startAlt ?? '';
  }
  $('r-val').textContent = num(state.ratio, 1);
  $('r-ang').textContent = `${num(ratioToAngle(state.ratio), 1)}°`;
  $('ratiorow').hidden = route.length < 2;

  renderAuto();
  renderScore();
  renderSim();
  renderFly(flying, next);
  renderAirWarn(flying);
  renderAirFly();
  notice();
  drawScrollbar();
}

// Nicht fliegbare Stücke überspringt die Simulation; ohne weiteres Aufdrehen endet sie am Hindernis
const simEnd = () => { const g = plan.gaps.at(-1); return g && g.to >= plan.total ? g.from : plan.total; };
function simSnap(d, forward) {
  const g = plan.gaps.find((q) => d > q.from && d <= q.to);
  if (!g || g.to >= plan.total) return Math.min(d, simEnd());
  return forward || d - g.from > g.to - d ? g.to + 0.5 : g.from;
}

function renderSim() {
  $('simbox').hidden = mode === 'sim' && !plan;
  if (mode !== 'sim' || !plan) {
    simMark.remove();
    if (mode === 'sim') $('chart').replaceChildren();
    return;
  }
  simD = simSnap(simD, Boolean(playing));
  const p = along(state.route, simD);
  const alt = altitudeAt(plan, simD);
  const g = ground(p);
  $('s-alt').textContent = metres(alt);
  $('s-agl').textContent = g === null ? '–' : metres(Math.max(0, alt - g));
  $('s-dist').textContent = km(simD);
  $('scrub').value = (simD / plan.total) * 1000;
  $('play').textContent = playing ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Simulation abspielen');
  simMark.setLatLng(p).setIcon(arrowIcon(bearing(state.route[p.leg - 1], state.route[p.leg]), '#12202e')).addTo(map);
  chart(plan, simD, 1, airHits.zones);
}

function renderFly(flying, next) {
  if (mode !== 'fly') return;
  $('flybox').hidden = !flying || state.route.length < 2;
  const btn = $('flytoggle');
  btn.textContent = flying ? 'Flug beenden' : 'Flug starten';
  btn.classList.toggle('stop', Boolean(flying));
  btn.disabled = !flying && state.route.length < 2;
  btn.hidden = Boolean(demo);
  $('demo').hidden = Boolean(flying);
  $('demobar').hidden = !demo;
  const g = fix ? ground(fix) : null;
  $('f-alt').textContent = metres(fix?.alt);
  $('f-gnd').textContent = g === null || fix.alt === null ? '–' : metres(Math.max(0, fix.alt - g));
  const m = measured(fixes);
  $('f-vario').textContent = m ? (m.vario > 0 ? '+' : '') + num(m.vario, 1) : '–';
  $('f-ratio').textContent = m?.ratio && m.ratio < 100 ? num(m.ratio, 1) : '–';
  if (!flying || state.route.length < 2) { $('chart').replaceChildren(); return; }

  $('prev').disabled = next <= 1;
  $('skip').disabled = next >= state.route.length - 1;
  $('f-name').textContent = nameOf(next);
  if (fix) {
    const b = bearing(fix, state.route[next]);
    const dir = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
    $('f-nav').innerHTML = `${fix.heading === null ? '' : `<i style="transform:rotate(${Math.round(b - fix.heading)}deg)">↑</i>`}${km(distance(fix, state.route[next]))}, ${dir} ${Math.round(b)}°`;
  } else $('f-nav').textContent = 'Warte auf GPS …';
  const a = live?.arrivals[0];
  $('hero').dataset.status = a?.status ?? 'unknown';
  $('f-arr').textContent = a?.status === 'blocked' && a.agl < 0 ? '–' : metres(a?.alt);
  $('f-status').textContent = a ? STATUS[a.status] : fix ? 'keine GPS-Höhe' : '';
  $('f-agl').textContent = a && a.status !== 'blocked' && a.agl !== null ? aglText(a) : '';
  const planned = plan?.arrivals[next - 1];
  const diff = a && planned ? Math.round(a.alt - planned.alt) : null;
  $('f-plan').textContent = diff === null ? '' : `${diff >= 0 ? '+' : '−'}${metres(Math.abs(diff))} zum Plan`;
  // In der Thermik am gerade erreichten Wegpunkt: wie viel fehlt noch?
  const near = (p) => fix && fix.alt !== null && distance(fix, p) < Math.max(1500, 2 * state.radius);
  const r = state.route;
  const target = r[next - 1].climbTo && near(r[next - 1]) ? r[next - 1].climbTo : 0;
  const missing = target ? target - fix.alt : 0;
  $('f-climb').hidden = !(missing > 0);
  $('f-climb').textContent = missing > 0 ? `↻ Aufdrehen auf ${metres(target)}: noch ${metres(missing)}` : '';
  renderOffset(next);
  live ? chart(live, 0, next, airLive.zones) : $('chart').replaceChildren();
}

// Abweichung von der geplanten Route: Blick in Flugrichtung, Kreuz = Route, Punkt = eigene Position
function renderOffset(next) {
  const r = state.route;
  const o = state.showOffset && fix ? offset(r[next - 1], r[next], fix) : null;
  $('f-off').hidden = !o;
  if (!o) return;
  const round = (v) => (Math.abs(v) < 1000 ? Math.round(v / 10) * 10 : v);
  const size = (v) => (Math.abs(v) < 1000 ? metres(Math.abs(round(v))) : km(Math.abs(v)));
  const leg = plan?.arrivals[next - 1];
  const up = leg && fix.alt !== null ? fix.alt - (leg.start + (leg.alt - leg.start) * o.t) : null;
  // Unter 20 m ist die Abweichung im GPS-Rauschen nicht erkennbar
  $('o-side').textContent = Math.abs(o.side) < 20 ? '✓' : size(o.side);
  $('o-sidelab').textContent = Math.abs(o.side) < 20 ? 'auf der Route' : `${o.side < 0 ? 'links' : 'rechts'} der Route`;
  $('o-up').textContent = up === null ? '–' : Math.abs(up) < 20 ? '✓' : metres(Math.abs(round(up)));
  $('o-uplab').textContent = up === null ? 'Planhöhe unbekannt' : Math.abs(up) < 20 ? 'auf Planhöhe' : `${up < 0 ? 'unter' : 'über'} der Route`;
  const far = o.before > state.radius ? `${size(o.before)} vor ${nameOf(next - 1)}` : o.after > state.radius ? `${size(o.after)} hinter ${nameOf(next)}` : '';
  $('o-far').hidden = !far;
  $('o-far').textContent = far && `Du bist ${far}`;
  // Nahe Abweichungen groß, weite zum Rand hin gestaucht
  const at = (v, half, soft) => (half * v) / (Math.abs(v) + soft);
  const x = at(o.side, 38, 200), y = up === null ? 0 : -at(up, 24, 150);
  $('o-view').innerHTML = `<path d="M-38 0H38M0-24V24" stroke="#b3127f" stroke-width="2"/><circle r="4" fill="#b3127f"/>${up === null ? `<path d="M${x.toFixed(1)}-24V24" stroke="#0a5bd6" stroke-width="5"/>` : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" fill="#0a5bd6" stroke="#fff" stroke-width="2"/>`}`;
}

function chart(path, cursor, firstIndex, zones) {
  const box = $('chart');
  box.style.display = '';
  const W = box.clientWidth || $('panel').clientWidth - 34, H = box.clientHeight || 132;
  const l = 46, r = 10, t = 18, b = 18;
  const seen = path.samples.filter((s) => !s.lost);
  const known = path.samples.filter((s) => s.ground !== null);
  let lo = Math.min(...known.map((s) => s.ground), ...seen.map((s) => s.alt));
  let hi = Math.max(...known.map((s) => s.ground), ...seen.map((s) => s.alt));
  const step = [100, 200, 500, 1000, 2000].find((s) => (hi - lo) / s <= 3.5) ?? 5000;
  lo = Math.floor(lo / step) * step;
  hi = Math.max(hi + (hi - lo) * 0.06, lo + step);
  const x = (d) => l + (d / (path.total || 1)) * (W - l - r);
  const y = (v) => t + (1 - (v - lo) / (hi - lo)) * (H - t - b);
  const pt = (d, v) => `${x(d).toFixed(1)},${y(v).toFixed(1)}`;
  let s = '';
  for (let v = lo; v <= hi; v += step) s += `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" stroke="#e1e6e9"/><text x="${l - 6}" y="${y(v) + 4}" text-anchor="end">${num(v)}</text>`;
  // Gelände in zusammenhängenden Stücken, Datenlücken bleiben leer
  let run = [];
  const flush = () => { if (run.length > 1) s += `<path d="M${pt(run[0].d, lo)}L${run.map((q) => pt(q.d, q.ground)).join('L')}L${pt(run.at(-1).d, lo)}Z" fill="#b9b3a4"/>`; run = []; };
  for (const q of path.samples) q.ground === null ? flush() : run.push(q);
  flush();
  let lastX = -99;
  path.arrivals.forEach((a, i) => {
    s += `<line x1="${x(a.d)}" x2="${x(a.d)}" y1="${t}" y2="${H - b}" stroke="#54636f" stroke-dasharray="2 3"/>`;
    if (x(a.d) - lastX > 16) { s += `<text x="${x(a.d)}" y="${t - 6}" text-anchor="middle">${firstIndex + i}</text>`; lastX = x(a.d); }
  });
  let stretch = [];
  const wide = zones && widen(zones, [], path.total, (6 * path.total) / (W - l - r)); // mindestens 6 Pixel
  const draw = () => {
    for (const z of stretch.length > 1 ? wide ?? [{ from: 0, to: path.total, level: 'none' }] : []) {
      const part = stretch.filter((q) => q.d >= z.from - 0.01 && q.d <= z.to + 0.01).map((q) => pt(q.d, q.alt)).join(' ');
      s += `<polyline points="${part}" fill="none" stroke="#12202e" stroke-width="5"/><polyline points="${part}" fill="none" stroke="${ZONE[z.level][0]}" stroke-width="3"/>`;
    }
    stretch = [];
  };
  for (const q of path.samples) q.lost ? draw() : stretch.push(q);
  draw();
  for (const g of path.gaps) s += `<circle cx="${x(g.from)}" cy="${y(g.ground)}" r="6" fill="#c01f1f" stroke="#fff" stroke-width="2"/>`;
  const alt = altitudeAt(path, cursor);
  s += `<circle cx="${x(cursor)}" cy="${y(alt)}" r="6" fill="#12202e" stroke="#fff" stroke-width="2"/>`;
  s += `<text x="${l}" y="${H - 4}">Gelände (grau), Gleitpfad (Linie)</text><text x="${W - r}" y="${H - 4}" text-anchor="end">${km(path.total)}</text>`;
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${s}</svg>`;
  box.scale = { l, w: W - l - r, total: path.total };
}

const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
function notice() {
  const stale = fix ? (Date.now() - fix.t) / 1000 : 0;
  const flying = mode === 'fly' && state.flight;
  document.body.classList.toggle('stale', Boolean(flying && stale > 10));
  let msg = '';
  if (gpsError && !demo) msg = gpsError;
  else if (flying && stale > 10) msg = `Seit ${Math.round(stale)} s kein GPS-Signal. Werte sind veraltet.`;
  else if (mode === 'fly' && fix && fix.alt === null) msg = 'Das Gerät liefert keine GPS-Höhe.';
  else if (mode !== 'plan' && state.route.length < 2) msg = 'Lege zuerst unter „Planen“ eine Route mit mindestens zwei Punkten an.';
  else if (terrainFailed()) msg = 'Geländedaten konnten nicht geladen werden. Neuer Versuch, sobald Netz da ist.';
  else if (isIOS && !installed && !state.hintSeen) msg = 'Zum Installieren: Teilen-Symbol, dann „Zum Home-Bildschirm“. (Antippen schließt)';
  $('notice').hidden = !msg;
  if ($('notice').textContent !== msg) $('notice').textContent = msg;
}
$('notice').onclick = () => { if ($('notice').textContent.startsWith('Zum Installieren')) { state.hintSeen = true; save(); } gpsError = ''; notice(); };

// ---------- GPS ----------
function startGps() {
  if (watchId !== null) return;
  if (!navigator.geolocation) { gpsError = 'Dieser Browser unterstützt kein GPS.'; notice(); return; }
  watchId = navigator.geolocation.watchPosition((p) => { if (!demo) onFix(p); }, (e) => {
    if (e.code === 1) {
      gpsError = 'Kein Zugriff auf den Standort. Erlaube ihn in den iPhone-Einstellungen unter Datenschutz > Ortungsdienste.';
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    } else if (!fix) gpsError = 'Noch kein GPS-Empfang.';
    notice();
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}

/** clock: Flugzeit in ms, falls sie im Demoflug schneller läuft als die Uhr */
function onFix({ coords: c, timestamp }, clock = timestamp) {
  gpsError = '';
  const first = !fix;
  const heading = c.speed > 1 && Number.isFinite(c.heading) ? c.heading : null;
  fix = { lat: c.latitude, lng: c.longitude, alt: Number.isFinite(c.altitude) ? c.altitude : null, acc: c.accuracy, heading, t: timestamp };
  if (fix.alt !== null && fix.acc <= 100) {
    fixes.push({ ...fix, t: clock });
    fixes = fixes.filter((f) => clock - f.t <= 60000);
  }
  if (state.flight && fix.acc <= 100) {
    record(fix);
    const n = nextIndex();
    if (n < state.route.length - 1 && distance(fix, state.route[n]) <= state.radius) setNext(n + 1);
  }
  if (follow) first ? map.setView(fix, Math.max(map.getZoom(), 13)) : map.panTo(fix);
  update();
}

function setNext(n) {
  state.flight.next = Math.max(1, Math.min(state.route.length - 1, n));
  save();
  update();
}

$('locate').onclick = () => {
  follow = true;
  $('locate').classList.add('on');
  gpsError = '';
  startGps();
  if (fix) map.setView(fix, Math.max(map.getZoom(), 13));
};
// Ohne erneute Nachfrage gleich anzeigen, wenn der Zugriff schon erlaubt ist
navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') startGps(); }).catch(() => {});

let lock = null;
async function keepAwake(on) {
  try {
    if (on && !lock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
    else if (!on && lock) await lock.release();
  } catch { /* nicht unterstützt: Anleitung empfiehlt, die automatische Sperre abzuschalten */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) setWind(); });
document.addEventListener('visibilitychange', () => { if (!state.flight) return; document.hidden ? saveTrack() : keepAwake(true); });

// ---------- Bedienung ----------
function setMode(m) {
  if (demo && m !== 'fly') endDemo();
  mode = m;
  stopPlay();
  document.body.dataset.mode = m;
  document.body.classList.toggle('compact', m === 'fly' && state.compact);
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-current', b.dataset.to === m));
  buildMarks();
  placeAir();
  applySplit();
  $('panel').scrollTop = 0;
  if (m === 'fly') startGps();
  update();
}
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => { setMode(b.dataset.to); if (b.dataset.to === 'sim') requestAnimationFrame(() => setTimeout(() => fitRoute(), 60)); }; });
$('fit').onclick = () => { follow = false; $('locate').classList.remove('on'); fitRoute(); };
$('clear').onclick = () => { if (confirm('Ganze Route löschen?')) { state.route = []; state.startAlt = null; state.flight = null; state.auto = null; state.routeName = ''; autoWaiting = false; keepAwake(false); simD = 0; routeChanged(); } };
$('startalt').onchange = (e) => { const v = parseFloat(e.target.value); state.startAlt = Number.isFinite(v) ? v : null; save(); update(); };

const setRatio = (v) => { state.ratio = Math.min(25, Math.max(1, v)); save(); update(); };
$('r-minus').onclick = () => setRatio(Math.ceil(state.ratio * 2 - 1.0001) / 2);
$('r-plus').onclick = () => setRatio(Math.floor(state.ratio * 2 + 1.0001) / 2);

function stopPlay() { cancelAnimationFrame(playing); playing = 0; }
$('play').onclick = () => {
  if (!plan) return;
  if (playing) { stopPlay(); renderSim(); return; }
  if (simD >= simEnd() - 1) simD = 0;
  let last = performance.now();
  const frame = (now) => {
    if (!plan) { stopPlay(); return; }
    simD += (Math.max(0, now - last) / 20000) * plan.total; // ganze Route in 20 s
    last = now;
    simD = simSnap(simD, true);
    playing = simD >= simEnd() ? 0 : requestAnimationFrame(frame);
    renderSim();
  };
  playing = requestAnimationFrame(frame);
  renderSim();
};
const scrubTo = (t) => { stopPlay(); if (plan) { simD = Math.max(0, Math.min(1, t)) * plan.total; renderSim(); } };
$('scrub').oninput = (e) => scrubTo(e.target.value / 1000);
const chartScrub = (e) => {
  if (mode !== 'sim' || !$('chart').scale || (e.type === 'pointermove' && !e.buttons)) return;
  const { l, w } = $('chart').scale;
  scrubTo((e.clientX - $('chart').getBoundingClientRect().left - l) / w);
};
$('chart').addEventListener('pointerdown', chartScrub);
$('chart').addEventListener('pointermove', chartScrub);

$('flytoggle').onclick = () => {
  if (state.flight) {
    if (!confirm('Flug beenden?')) return;
    state.flight = null;
    saveTrack();
    keepAwake(false);
  } else {
    state.flight = { next: 1, started: Date.now() };
    resetTrack();
    fixes = [];
    follow = true;
    $('locate').classList.add('on');
    startGps();
    if (fix) map.setView(fix, Math.max(map.getZoom(), 13));
    keepAwake(true);
  }
  save();
  update();
};
// ---------- Demoflug ----------
function startDemo() {
  const own = state.route.length > 1;
  const alt = own ? startAltitude() : DEMO_ROUTE.startAlt;
  if (alt === null) { alert('Die Geländedaten für deine Route werden noch geladen. Versuche es gleich noch einmal.'); return; }
  const { route, startAlt, auto, routeName } = state;
  demo = { keep: { route, startAlt, auto, routeName, flight: null }, flown, flownDist, timer: 0, i: 0, paused: false, list: [] };
  state.route = (own ? route : DEMO_ROUTE.points).map((p) => ({ ...p }));
  state.startAlt = alt;
  compute();
  demo.list = demoFixes(state.route, plan.arrivals, ground);
  follow = true;
  $('locate').classList.add('on');
  keepAwake(true);
  buildList();
  buildMarks();
  rewindDemo();
  demo.timer = setInterval(stepDemo, 400);
  $('panel').scrollTop = 0;
}
function rewindDemo() {
  state.flight = { next: 1, started: Date.now() };
  fix = null;
  fixes = [];
  resetTrack();
  demo.i = 0;
  demo.paused = false;
  stepDemo();
}
function stepDemo() {
  const f = demo.list[demo.i];
  if (demo.paused || !f) { fix.t = Date.now(); } // Position bleibt stehen, gilt aber nicht als veraltet
  else {
    demo.i++;
    onFix({ coords: { latitude: f.lat, longitude: f.lng, altitude: f.alt, accuracy: 5, speed: 10, heading: f.heading }, timestamp: Date.now() }, f.t * 1000);
  }
  const over = demo.i >= demo.list.length;
  $('demotext').textContent = over ? 'Demoflug zu Ende' : 'Demoflug: Position simuliert, im Zeitraffer';
  $('demopause').textContent = over ? 'Nochmal' : demo.paused ? 'Weiter' : 'Pause';
}
function endDemo() {
  clearInterval(demo.timer);
  Object.assign(state, demo.keep);
  ({ flown, flownDist } = demo);
  demo = null;
  track.setLatLngs(flown);
  scoreCache = { key: '', at: 0, value: null };
  fix = null;
  fixes = [];
  meMark.remove();
  keepAwake(false);
  save();
  buildList();
  buildMarks();
  update();
  fitRoute();
  if (mode === 'fly') startGps();
}
$('demo').onclick = startDemo;
$('demoend').onclick = endDemo;
$('demopause').onclick = () => { if (demo.i >= demo.list.length) rewindDemo(); else { demo.paused = !demo.paused; stepDemo(); } };
$('prev').onclick = () => setNext(nextIndex() - 1);
$('skip').onclick = () => setNext(nextIndex() + 1);

// ---------- Trennlinie zwischen Karte und unterem Bereich ----------
const MIN_PANEL = 90, MIN_MAP = 130;
// Je Modus gemerkt, als Anteil der Bildschirmhöhe
const splitKey = () => (mode === 'fly' && state.compact ? 'flyCompact' : mode);
function applySplit() {
  const part = state.split[splitKey()];
  if (part) {
    const max = innerHeight - MIN_MAP - $('tabs').offsetHeight - $('splitter').offsetHeight;
    $('sheet').style.setProperty('--limit', `${Math.max(MIN_PANEL, Math.min(max, part * innerHeight))}px`);
  } else $('sheet').style.removeProperty('--limit');
}
function setSplit(px) {
  // Nicht über den Inhalt hinaus merken, sonst schrumpft die Karte bei neuen Wegpunkten wieder
  state.split[splitKey()] = Math.max(MIN_PANEL, Math.min($('panel').scrollHeight, px)) / innerHeight;
  applySplit();
}
let grab = null;
$('splitter').onpointerdown = (e) => {
  grab = { y: e.clientY, h: $('sheet').offsetHeight, moved: false };
  $('splitter').setPointerCapture(e.pointerId);
  $('splitter').classList.add('drag');
};
$('splitter').onpointermove = (e) => {
  if (!grab) return;
  const dy = grab.y - e.clientY;
  if (Math.abs(dy) > 4) grab.moved = true;
  if (grab.moved) setSplit(grab.h + dy);
};
$('splitter').onpointerup = $('splitter').onpointercancel = () => {
  if (grab?.moved) save();
  grab = null;
  $('splitter').classList.remove('drag');
};
$('splitter').onkeydown = (e) => {
  const dir = { ArrowUp: 1, ArrowDown: -1 }[e.key];
  if (!dir) return;
  e.preventDefault();
  setSplit($('sheet').offsetHeight + dir * 30);
  save();
};
addEventListener('resize', applySplit);

function drawScrollbar() {
  const p = $('panel'), bar = $('sbar'), thumb = bar.firstElementChild;
  bar.hidden = p.scrollHeight - p.clientHeight < 2;
  if (bar.hidden) return;
  const track = bar.clientHeight;
  const h = Math.max(28, (track * p.clientHeight) / p.scrollHeight);
  thumb.style.height = `${h}px`;
  thumb.style.transform = `translateY(${(Math.max(0, Math.min(1, p.scrollTop / (p.scrollHeight - p.clientHeight)))) * (track - h)}px)`;
}
$('panel').addEventListener('scroll', drawScrollbar, { passive: true });
new ResizeObserver(drawScrollbar).observe($('panel'));
let barGrab = null;
$('sbar').onpointerdown = (e) => { barGrab = { y: e.clientY, top: $('panel').scrollTop }; $('sbar').setPointerCapture(e.pointerId); };
$('sbar').onpointermove = (e) => {
  if (!barGrab) return;
  const p = $('panel');
  const room = $('sbar').clientHeight - $('sbar').firstElementChild.offsetHeight;
  if (room > 0) p.scrollTop = barGrab.top + ((e.clientY - barGrab.y) / room) * (p.scrollHeight - p.clientHeight);
};
$('sbar').onpointerup = $('sbar').onpointercancel = () => { barGrab = null; };

// Einstellungen
const TOP_AIR = 6000;
const parse = (el) => parseFloat(el.value.replace(',', '.'));
function fillSettings() {
  $('set-ratio').value = num(state.ratio, 1);
  $('set-angle').value = num(ratioToAngle(state.ratio), 1);
  $('set-safety').value = state.safety;
  $('set-radius').value = state.radius;
  $('set-contest').value = state.contest;
  $('set-offset').checked = state.showOffset;
  $('set-compact').checked = state.compact;
  $('set-air').checked = Boolean(state.over.air);
  $('set-airmax').value = state.airmax;
  $('set-airwarn').checked = state.airwarn;
  $('set-airfly').checked = state.airfly;
}
$('openset').onclick = () => { fillSettings(); $('settings').showModal(); };
$('openlicenses').onclick = () => { $('licenses').showModal(); $('licenses').scrollTop = 0; };
const bind = (id, apply) => { $(id).onchange = () => { const v = parse($(id)); if (Number.isFinite(v) && v > 0) apply(v); save(); fillSettings(); update(); }; };
bind('set-ratio', setRatio);
bind('set-angle', (v) => { if (v < 45) setRatio(angleToRatio(v)); });
bind('set-safety', (v) => { state.safety = Math.min(2000, v); });
bind('set-radius', (v) => { state.radius = Math.min(5000, v); });
$('set-contest').onchange = () => { state.contest = $('set-contest').value; save(); update(); };

$('set-compact').onchange = () => {
  state.compact = $('set-compact').checked;
  save();
  document.body.classList.toggle('compact', mode === 'fly' && state.compact);
  applySplit();
  update();
};
bind('set-airmax', (v) => { state.airmax = Math.min(TOP_AIR, v); placeAir(); });
$('set-air').onchange = () => { state.over = { ...state.over, air: $('set-air').checked }; save(); setOverlays(); };
$('set-airwarn').onchange = () => { state.airwarn = $('set-airwarn').checked; save(); update(); };
$('set-airfly').onchange = () => { state.airfly = $('set-airfly').checked; save(); update(); };
$('airwarn').onclick = () => { setPlacing(false); renderAirList(); $('airlist').showModal(); $('airlist').scrollTop = 0; };
$('set-offset').onchange = () => { state.showOffset = $('set-offset').checked; save(); update(); };

// ---------- Routen sichern und importieren ----------
const ROUTES_KEY = 'gleitflug.routes.v1';
let saved = [];
try {
  for (const r of JSON.parse(localStorage.getItem(ROUTES_KEY)) || []) try { saved.push(clean(r)); } catch { /* beschädigter Eintrag */ }
} catch { /* beschädigter Speicher */ }
const currentRoute = (name) => clean({ name, startAlt: state.startAlt, ratio: state.ratio, points: state.route });
const isSaved = () => { const now = currentRoute(''); return saved.some((r) => sameRoute(r, now)); };
function storeRoutes(list) {
  try { localStorage.setItem(ROUTES_KEY, JSON.stringify(list)); } catch { routeMsg('Nicht gesichert: Der Speicher ist voll oder gesperrt. Sichere die Route als Datei.', true); return false; }
  saved = list;
  return true;
}
function routeMsg(msg, bad = false) { $('r-msg').textContent = msg; $('r-msg').className = bad ? 'bad' : ''; }
function suggestName() {
  if (state.routeName) return state.routeName;
  const first = state.route[0]?.name, last = state.route.at(-1)?.name;
  return first && last && state.route.length > 1 ? `${first} – ${last}` : `Route ${new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
}
const typedName = () => $('r-name').value.trim() || suggestName();
function renderRoutes() {
  $('r-now').hidden = !state.route.length;
  const empty = document.createElement('p');
  empty.textContent = 'Noch keine.';
  $('r-list').replaceChildren(...(saved.length ? [...saved].sort((a, b) => b.saved - a.saved).map((r) => {
    const row = document.createElement('div');
    const open = document.createElement('button'), del = document.createElement('button');
    open.type = del.type = 'button';
    open.append(document.createElement('b'), document.createElement('small'));
    open.firstChild.textContent = r.name;
    const length = r.points.slice(1).reduce((sum, p, i) => sum + distance(r.points[i], p), 0);
    open.lastChild.textContent = `${r.points.length} ${r.points.length === 1 ? 'Punkt' : 'Punkte'}, ${km(length)}, ${new Date(r.saved).toLocaleDateString('de-DE')}`;
    open.onclick = () => { if (openRoute(r)) $('routes').close(); };
    del.textContent = '✕';
    del.setAttribute('aria-label', `${r.name} löschen`);
    del.onclick = () => { if (confirm(`Gesicherte Route „${r.name}“ löschen?`) && storeRoutes(saved.filter((x) => x !== r))) { routeMsg(''); renderRoutes(); } };
    row.append(open, del);
    return row;
  }) : [empty]));
}
function openRoute(r) {
  if (state.flight) { routeMsg('Während eines Flugs lässt sich keine andere Route öffnen. Beende zuerst den Flug.', true); return false; }
  if (state.route.length && !isSaved() && !confirm(`Die aktuelle Route ist nicht gesichert. Durch „${r.name}“ ersetzen?`)) return false;
  state.route = r.points.map((p) => ({ ...p }));
  state.startAlt = r.startAlt;
  if (r.ratio !== null) state.ratio = r.ratio;
  state.routeName = r.name;
  state.auto = null;
  autoWaiting = false;
  placing = false;
  simD = 0;
  routeChanged();
  fitRoute();
  return true;
}
$('openroutes').onclick = () => { routeMsg(''); $('r-name').value = state.route.length ? suggestName() : ''; renderRoutes(); $('routes').showModal(); $('routes').scrollTop = 0; };
$('r-close').onclick = () => $('routes').close();
$('r-name').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('r-name').blur(); } };
$('r-save').onclick = () => {
  const r = currentRoute(typedName());
  const old = saved.find((x) => x.name === r.name);
  if (old && !sameRoute(old, r) && !confirm(`„${r.name}“ gibt es schon. Ersetzen?`)) return;
  if (!storeRoutes([...saved.filter((x) => x !== old), r])) return;
  state.routeName = $('r-name').value = r.name;
  save();
  routeMsg(`✓ „${r.name}“ gesichert`);
  renderRoutes();
};
$('r-file').onclick = async () => {
  const r = currentRoute(typedName());
  const file = new File([toGpx(r)], fileName(r.name), { type: 'application/gpx+xml' });
  // Am Handy über das Teilen-Menü („In Dateien sichern“, AirDrop, Nachricht), sonst als Download
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  routeMsg(`✓ Datei „${file.name}“ erstellt`);
};
$('r-import').onclick = () => $('r-pick').click();
$('r-pick').onchange = async () => {
  const file = $('r-pick').files[0];
  if (!file) return;
  try {
    if (file.size > 5e6) throw new Error('Die Datei ist zu groß.');
    const r = fromGpx(await file.text());
    let entry = saved.find((x) => sameRoute(x, r));
    if (!entry) {
      entry = { ...r, name: freeName(r.name || file.name.replace(/\.\w+$/, '') || 'Route', saved.map((x) => x.name)), saved: Date.now() };
      if (!storeRoutes([...saved, entry])) return;
    }
    renderRoutes();
    routeMsg(`✓ „${entry.name}“ importiert`);
    if (openRoute(entry)) $('routes').close();
  } catch (e) { routeMsg(`Import nicht möglich: ${e.message}`, true); } finally { $('r-pick').value = ''; }
};

// Kartenauswahl
$('openlayers').onclick = () => {
  $('layerlist').replaceChildren(...Object.entries(layers).map(([key, { name, about }]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', key === state.layer);
    b.innerHTML = '<b></b><small></small>';
    b.firstChild.textContent = name;
    b.lastChild.textContent = about;
    b.onclick = () => { state.layer = key; save(); setLayer(); $('layers').close(); };
    return b;
  }));
  showOverlays();
  $('layers').showModal();
  $('layers').scrollTop = 0;
};
function showOverlays() {
  $('overlist').replaceChildren(...Object.entries(overlays).map(([id, { name }]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', Boolean(state.over[id]));
    b.innerHTML = '<b></b><small></small>';
    b.firstChild.textContent = name;
    b.lastChild.textContent = id === 'thermals' ? `Wahrscheinliche Thermik: ${thermalName(thermalNow())}` : id === 'sites' ? '▲ Start, ▼ Landung, hell: nur eingeschränkt' : id === 'wind' ? (state.over.wind && wind.missing().length ? `Gerade nicht erreichbar: ${wind.missing().join(', ')}` : 'Wind | Böen in km/h, blass: älter als 30 Minuten') : id === 'air' ? `Untergrenze bis ${metres(state.airmax)}, gestrichelt: zeitweise aktiv` : 'Häufig geflogene Strecken';
    b.onclick = () => { state.over = { ...state.over, [id]: !state.over[id] }; save(); setOverlays(); showOverlays(); };
    return b;
  }));
  $('kk7time').value = state.kk7time;
  $('kk7timerow').hidden = !state.over.thermals;
  showWindRow();
}
$('windradius').onchange = () => {
  const v = parse($('windradius'));
  if (Number.isFinite(v)) state.windradius = Math.round(Math.max(5, Math.min(200, v)));
  $('windradius').value = state.windradius;
  save();
  setWind();
};
$('openwindlist').onclick = () => { $('layers').close(); $('windlist').showModal(); renderWindList(); $('windlist').scrollTop = 0; };
$('kk7time').onchange = () => { state.kk7time = $('kk7time').value; save(); setOverlays(); showOverlays(); };

// ---------- Start ----------
let preTimer = 0;
onTerrain(() => {
  if (airShown) drawColumn();
  autoWaiting && !state.flight ? runAuto() : update();
  clearTimeout(preTimer);
  preTimer = setTimeout(() => { if (plan) for (let d = 0; d <= plan.total; d += 3000) preload([along(state.route, d)]); }, 1500);
});
setInterval(() => { if (terrainFailed() && navigator.onLine) update(); notice(); }, 1000);
setLayer();
setOverlays();
loadAir();
setInterval(setOverlays, 60000);
buildList();
setMode(mode);
map.invalidateSize({ pan: false });
fitRoute(false);
if (state.flight) { follow = true; $('locate').classList.add('on'); keepAwake(true); }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
