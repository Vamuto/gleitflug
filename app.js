import { distance, bearing, ratioToAngle, angleToRatio, glidePath, required, along, altitudeAt, measured, section, planClimbs, THERMAL_RANGE } from './glide.js';
import { ground, preload, onTerrain, terrainFailed } from './terrain.js';

const $ = (id) => document.getElementById(id);
const KEY = 'gleitflug.v1';
const num = (v, digits = 0) => v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const metres = (v) => (v === null || v === undefined ? '–' : `${num(Math.round(v))}\u00a0m`);
const km = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${num(m / 1000, 1)} km`);

const STATUS = { ok: '✓ reicht', low: '! knapp', below: '✕ zu tief', blocked: '✕ Gelände im Weg', unknown: '? Gelände unbekannt' };

// ---------- Zustand ----------
const state = { route: [], startAlt: null, ratio: 8, safety: 150, radius: 200, layer: 'topo', flight: null, hintSeen: false, split: {} };
try { Object.assign(state, JSON.parse(localStorage.getItem(KEY)) || {}); } catch { /* beschädigter Speicher: Standardwerte */ }
// Ein laufender Flug übersteht ein Neuladen, aber nicht den nächsten Tag.
if (state.flight && Date.now() - state.flight.started > 12 * 3600e3) state.flight = null;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* Speicher voll oder gesperrt */ } };

// Thermikpunkt dicht neben p, nördlich davon, damit er auf der Karte erkennbar bleibt
const beside = (p, climbTo, metresAway = 200) => ({ lat: p.lat + metresAway / 111195, lng: p.lng, name: '', climbTo });
// Ältere Routen speicherten das Aufdrehen am Wegpunkt selbst: in eigene Punkte umwandeln
if (!state.thermals) {
  const old = state.route;
  state.route = old.flatMap(({ climbTo, ...p }, i) => (climbTo && i > 0 && i < old.length - 1 ? [p, beside(p, climbTo)] : [p]));
  if (state.flight) state.flight.next += old.slice(1, state.flight.next).filter((p) => p.climbTo).length;
  state.thermals = true;
}

let mode = state.flight ? 'fly' : 'plan';
let plan = null;      // geplanter Gleitpfad ab Start
let live = null;      // Gleitpfad ab aktueller Position
let fix = null;       // letzte GPS-Position {lat,lng,alt,t,acc,heading}
let fixes = [];
let simD = 0;
let playing = 0;
let follow = false;
let gpsError = '';
let watchId = null;

const nameOf = (i) => state.route[i].name || (i === 0 ? 'Start' : state.route[i].climbTo ? 'Thermik' : `Punkt ${i}`);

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
const casing = line({ color: '#fff', weight: 8, opacity: 0.85 });
const reach = line({ color: '#b3127f', weight: 4 });
const unreach = line({ color: '#c01f1f', weight: 4, dashArray: '3 9' });
const track = line({ color: '#0a5bd6', weight: 3 });
const divIcon = (html, className = '', size = [0, 0]) => L.divIcon({ html, className, iconSize: size });
const hitIcon = divIcon('<div class="hit">✕</div>', '', [28, 28]);
const hitMarks = L.layerGroup().addTo(map);
const meMark = L.marker([0, 0], { icon: divIcon(''), interactive: false, zIndexOffset: 900 });
const simMark = L.marker([0, 0], { icon: divIcon(''), interactive: false, zIndexOffset: 1000 });
const arrowIcon = (deg, color) => divIcon(`<svg viewBox="0 0 36 36" style="transform:rotate(${Math.round(deg)}deg)"><path d="M18 3 30 32 18 25 6 32Z" fill="${color}" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg>`, 'arrow', [36, 36]);
let wpMarks = [];

function fitRoute(animate = true) {
  if (state.route.length > 1) map.fitBounds(L.latLngBounds(state.route), { paddingTopLeft: [40, 40], paddingBottomRight: [130, 50], maxZoom: 14, animate });
  else if (state.route.length) map.setView(state.route[0], 13, { animate });
}

map.on('click', (e) => {
  if (mode !== 'plan') return;
  state.route.push({ lat: e.latlng.lat, lng: e.latlng.lng, name: '' });
  routeChanged();
  $('panel').scrollTop = $('panel').scrollHeight;
});
map.on('dragstart', () => { follow = false; $('locate').classList.remove('on'); });

// ---------- Route bearbeiten ----------
function routeChanged() {
  if (state.route[0]) { delete state.route[0].climbTo; delete state.route[0].auto; } // am Start gilt die Starthöhe
  if (state.route.length < 2) { autoWaiting = false; state.auto = null; }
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
      const t = state.route[i + 1];
      if (i > 0 && t?.climbTo && distance(p, t) <= THERMAL_RANGE) { t.lat += q.lat - p.lat; t.lng += q.lng - p.lng; } // Thermikpunkt zieht mit
      p.lat = q.lat; p.lng = q.lng; if (i === 0) state.startAlt = null; save(); update(); });
    return m;
  });
  buildAddMarks();
}

// ---------- Zwischenpunkte: „+“ auf jedem Abschnitt, antippen oder an die gewünschte Stelle ziehen ----------
const addIcon = divIcon('<div class="insert"><i>+</i></div>', '', [44, 44]);
const preview = line({ color: '#b3127f', weight: 4, dashArray: '6 8' });
const stems = L.layerGroup().addTo(map); // verbindet ein verschobenes „+“ mit seinem Abschnitt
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
  stems.clearLayers();
  addMarks = mode !== 'plan' ? [] : state.route.slice(1).map((q, k) => {
    const p = state.route[k];
    const m = L.marker(p, { draggable: true, icon: addIcon, zIndexOffset: -500 });
    m.on('click', () => insertPoint(k + 1, m.onLine));
    m.on('dragstart', () => { inserting = true; stems.clearLayers(); });
    m.on('drag', () => preview.setLatLngs([p, m.getLatLng(), q]));
    m.on('dragend', () => insertPoint(k + 1, m.getLatLng()));
    return m;
  });
}

// In die Mitte des sichtbaren Abschnitts; sind dort Schilder oder Punkte im Weg, verschoben oder neben die Linie
function placeAddMarks() {
  if (inserting || !addMarks.length) return;
  const at = state.route.map((p) => map.latLngToContainerPoint(p));
  const boxes = wpMarks.flatMap((m, i) => [...(m.getElement()?.querySelectorAll('.wp i, .wp span') ?? [])].map((el) => {
    const min = at[i].add([el.offsetLeft, el.offsetTop]);
    return L.bounds(min, min.add([el.offsetWidth, el.offsetHeight]));
  }));
  const view = L.bounds([26, 26], map.getSize().subtract([26, 26]));
  const btns = $('mapbtns');
  boxes.push(L.bounds([btns.offsetLeft, btns.offsetTop], [btns.offsetLeft + btns.offsetWidth, btns.offsetTop + btns.offsetHeight]));
  stems.clearLayers();
  const taken = [];
  addMarks.forEach((m, k) => {
    const [p, q] = [state.route[k], state.route[k + 1]];
    const seen = L.LineUtil.clipSegment(at[k], at[k + 1], view);
    // Ein Thermikpunkt gehört direkt zum Wegpunkt davor: dazwischen nichts einfügen
    const fits = seen && at[k].distanceTo(at[k + 1]) >= 44 && !(q.climbTo && distance(p, q) <= THERMAL_RANGE);
    if (!fits) { m.remove(); return; }
    const dir = seen[1].subtract(seen[0]);
    const side = L.point(-dir.y, dir.x).divideBy(dir.distanceTo([0, 0]) || 1);
    const spots = [0, 30, -30, 42, -42].flatMap((off) => [0.5, 0.58, 0.42, 0.66, 0.34, 0.74, 0.26, 0.82].map((t) => {
      const on = seen[0].add(dir.multiplyBy(t));
      return { on, at: on.add(side.multiplyBy(off)) };
    }));
    const spot = spots.find((s) => view.contains(s.at) && !at.some((w) => w.distanceTo(s.at) < 36) && !taken.some((w) => w.distanceTo(s.at) < 40)
      && !boxes.some((b) => b.overlaps(L.bounds(s.at.subtract([14, 14]), s.at.add([14, 14])))));
    if (!spot) { m.remove(); return; }
    taken.push(spot.at);
    m.onLine = map.containerPointToLatLng(spot.on);
    m.setLatLng(map.containerPointToLatLng(spot.at)).addTo(map);
    if (spot.at.distanceTo(spot.on) > 1) L.polyline([m.onLine, m.getLatLng()], { color: '#b3127f', weight: 2, interactive: false }).addTo(stems);
    m.getElement().setAttribute('aria-label', `Punkt zwischen ${nameOf(k)} und ${nameOf(k + 1)} einfügen`);
  });
}
map.on('moveend resize', placeAddMarks);

let building = false;
function buildList() {
  building = true;
  $('list').replaceChildren(...state.route.map((p, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="num">${i || 'S'}</span><div class="who"><input aria-label="Name" enterkeyhint="done"><small></small></div>
      <div class="arr"><b></b><small class="st"></small></div>
      <button class="up" aria-label="Nach oben" ${i ? '' : 'disabled'}>↑</button><button class="del" aria-label="Löschen">✕</button>`;
    li.classList.toggle('thermal', Boolean(p.climbTo));
    const t = state.route[i + 1];
    if (p.climbTo) li.append(heightRow(p));
    else if (i > 0 && !t?.climbTo) li.append(addRow(p));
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
  building = false;
}

const HEIGHT_INPUT = '<input type="number" inputmode="numeric" enterkeyhint="done" min="0" max="9000" aria-label="Höhe in Meter über Meer">';
function rowWith(html) {
  const row = document.createElement('div');
  row.className = 'climb';
  row.innerHTML = html;
  return row;
}

// Auf der Karte gut einen Punktdurchmesser daneben, höchstens 400 m
function thermalGap(p) {
  const perPixel = (40075016 * Math.cos((p.lat * Math.PI) / 180)) / 2 ** (map.getZoom() + 8);
  return Math.min(400, Math.max(150, 34 * perPixel));
}

// Unter einem Wegpunkt: Höhe eingeben, danach entsteht daneben der Thermikpunkt
function addRow(p) {
  const row = rowWith('<button class="add">↻ Aufdrehen</button>');
  row.firstChild.onclick = () => {
    const a = plan?.arrivals[state.route.indexOf(p) - 1];
    if (!a) return;
    // Nur bis zum nächsten Wegpunkt, mit Sicherheitshöhe
    const q = state.route[state.route.indexOf(p) + 1];
    const need = (q && required(p, [beside(p, 0, thermalGap(p)), q], { ratio: state.ratio, safety: state.safety, ground })) ?? 0;
    row.innerHTML = `<label>↻ Aufdrehen auf ${HEIGHT_INPUT} m ü. M.</label><button aria-label="Abbrechen">✕</button><small>Return oder „Fertig“ setzt den Punkt</small>`;
    const inp = row.querySelector('input');
    // Vorschlag: was nötig ist, sonst 300 m Gewinn
    inp.value = Math.ceil(Math.max(need > a.alt ? need : a.alt + 300, 50) / 50) * 50;
    let done = false;
    const finish = (climbTo) => {
      if (done || building) return;
      done = true;
      if (climbTo > 0) {
        const at = state.route.indexOf(p) + 1;
        state.route.splice(at, 0, beside(p, climbTo, thermalGap(p)));
        if (state.flight && at <= state.flight.next) state.flight.next++;
      }
      routeChanged();
      if (climbTo > 0) $('list').children[state.route.indexOf(p) + 1].scrollIntoView({ block: 'nearest' });
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(parseFloat(inp.value)); } };
    // „Fertig“ auf dem iPhone oder Tippen daneben; nicht beim Wechsel in eine andere App
    inp.onblur = () => setTimeout(() => { if (document.hasFocus()) finish(parseFloat(inp.value)); }, 0);
    const cancel = row.querySelector('button');
    cancel.onpointerdown = (e) => e.preventDefault();
    cancel.onclick = () => finish(0);
    inp.focus();
    inp.select();
  };
  return row;
}

// Beim Thermikpunkt selbst: Höhe nachträglich ändern
function heightRow(p) {
  const row = rowWith(`<label class="edit">↻ Aufgedreht auf ${HEIGHT_INPUT} m ü. M.</label><small></small>`);
  const inp = row.querySelector('input');
  inp.value = p.climbTo;
  inp.oninput = () => { const v = parseFloat(inp.value); if (v > 0) { p.climbTo = v; delete p.auto; save(); update(); } }; // ab jetzt von Hand gesetzt
  inp.onblur = () => { inp.value = p.climbTo; };
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
  return row;
}

// ---------- Aufdrehen berechnen ----------
// Wofür das Ergebnis gilt: ändert sich davon etwas, ist es veraltet
const autoKey = () => JSON.stringify([state.route.map((p) => [p.lat, p.lng, p.climbTo ?? 0]), startAltitude(), state.ratio, state.safety]);
let autoUndo = null;     // Route vor der letzten Berechnung
let autoWaiting = false; // gedrückt, aber Geländedaten fehlen noch

function runAuto() {
  const startAlt = startAltitude();
  const result = state.route.length > 1 && startAlt !== null
    ? planClimbs({ route: state.route, startAlt, ratio: state.ratio, safety: state.safety, ground, offset: thermalGap }) : null;
  autoWaiting = !result;
  if (!result) { update(); return; }
  const before = { route: state.route, auto: state.auto };
  state.route = result.route;
  state.auto = { key: autoKey(), count: result.count, gain: result.gain };
  autoUndo = { ...before, key: state.auto.key };
  routeChanged();
}
$('auto').onclick = runAuto;
$('autoundo').onclick = () => {
  state.route = autoUndo.route;
  state.auto = autoUndo.auto;
  autoUndo = null;
  routeChanged();
};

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
  $('autoundo').hidden = old || autoUndo?.key !== state.auto.key;
}

// ---------- Berechnen ----------
const startAltitude = () => (state.route.length ? state.startAlt ?? ground(state.route[0]) : null);
const nextIndex = () => Math.min(state.flight?.next ?? 1, state.route.length - 1);

function compute() {
  const { route, ratio, safety } = state;
  const alt = startAltitude();
  plan = route.length > 1 && alt !== null ? glidePath({ origin: { ...route[0], alt }, points: route.slice(1), ratio, safety, ground }) : null;
  live = mode === 'fly' && state.flight && route.length > 1 && fix && fix.alt !== null
    ? glidePath({ origin: fix, points: route.slice(nextIndex()), ratio, safety, ground, launch: distance(fix, route[0]) < 200, climbFirst: false }) : null;
}

let queued = false;
function update() {
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; compute(); render(); }, 20);
}

// ---------- Anzeigen ----------
const aglText = (a) => (a.agl === null ? '' : a.agl < 0 ? `${metres(-a.agl)} unter Grund` : `${metres(a.agl)} über Grund`);

function render() {
  const { route } = state;
  const flying = mode === 'fly' && state.flight;
  const next = nextIndex();

  // Liste und Wegpunkt-Schilder
  route.forEach((p, i) => {
    const li = $('list').children[i];
    const passed = Boolean(flying && i < next);
    let a = null;
    if (flying) a = passed ? null : live?.arrivals[i - next];
    else if (i > 0) a = plan?.arrivals[i - 1];
    let alt = flying ? a?.alt : i === 0 ? startAltitude() : a?.alt;
    if (a?.status === 'blocked' && a.agl !== null && a.agl < 0) alt = null; // hinter dem Hindernis und unter Grund: Zahl wäre sinnlos
    li.dataset.status = a?.status ?? '';
    li.hidden = passed;
    const leg = i ? `+${km(distance(route[i - 1], p))}` : '';
    li.querySelector('.who small').textContent = flying && a ? `noch ${km(a.d)}` : i ? leg : 'Startplatz';
    li.querySelector('.arr b').textContent = passed ? '' : metres(alt);
    const gain = a?.gain ?? 0;
    const icon = a ? STATUS[a.status][0] : '';
    li.querySelector('.st').textContent = !a ? '' : a.status === 'blocked' || a.status === 'unknown' ? STATUS[a.status]
      : `${icon} ${aglText(a).replace('über', 'ü.')}`;
    const info = p.climbTo && li.querySelector('.climb small');
    if (info) {
      const need = a?.need == null || a.need <= 0 ? null : Math.ceil(a.need / 10) * 10;
      const before = (flying ? live?.arrivals[i - next - 1] : plan?.arrivals[i - 2])?.status;
      const lost = before === 'blocked' || before === 'below';
      const short = Boolean(a && need !== null && a.start < need);
      const needed = need !== null && (short || !p.auto) ? `, nötig sind ${metres(need)}` : '';
      // Im Flug ohne Aufdrehen davor zählt schon die echte Höhe
      info.textContent = !a || (flying && i === next) ? '' : lost ? `✕ ${nameOf(i - 1)} davor ist nicht erreichbar`
        : gain > 0 ? `${short ? '!' : '✓'} +${metres(gain)}, dann −${metres(a.start - a.alt)} bis hier${needed}`
          : `${short ? '! ' : ''}Ohne Wirkung: ${nameOf(i - 1)} schon auf ${metres(a.start)}${short ? needed : ''}`;
      info.className = short || lost ? 'short' : '';
    }
    wpMarks[i].setLatLng(p);
    const html = `<div class="wp${passed ? ' passed' : ''}${p.climbTo ? ' thermal' : ''}"><i>${i || 'S'}</i>${passed || alt === null || alt === undefined ? '' : `<span>${icon} ${gain > 0 ? '↻ ' : ''}${metres(alt)}</span>`}</div>`;
    if (wpMarks[i].lastHtml !== html) { wpMarks[i].lastHtml = html; wpMarks[i].setIcon(divIcon(html)); }
    wpMarks[i].getElement()?.setAttribute('aria-label', nameOf(i));
  });

  placeAddMarks();

  // Routenlinie: ab der Geländeberührung rot gestrichelt
  const active = flying ? live : plan;
  const pts = flying && fix ? [fix, ...route.slice(next)] : route;
  casing.setLatLngs(route.length > 1 ? pts : []);
  const parts = { ok: [], lost: [] };
  if (active) {
    let at = 0;
    for (const g of active.gaps) {
      parts.ok.push(section(pts, at, g.from));
      parts.lost.push(section(pts, g.from, g.to));
      at = g.to;
    }
    parts.ok.push(section(pts, at, active.total));
  } else if (route.length > 1) parts.ok.push(pts);
  reach.setLatLngs(parts.ok);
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
  $('planhint').textContent = route.length === 0 ? 'Tippe auf die Karte, um den Startplatz zu setzen.'
    : route.length === 1 ? 'Tippe weiter, um Wegpunkte anzuhängen. Zum Verschieben Punkt ziehen.'
      : `${route.length - 1} ${route.length === 2 ? 'Wegpunkt' : 'Wegpunkte'}, ${plan ? km(total) : '…'}${plan ? `, Höhenverlust ${metres(total / state.ratio)}` : ''}${climbs > 0 ? `, aufdrehen ${metres(climbs)}` : ''}`;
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
  renderSim();
  renderFly(flying, next);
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
  chart(plan, simD, 1);
}

function renderFly(flying, next) {
  if (mode !== 'fly') return;
  $('flybox').hidden = !flying || state.route.length < 2;
  const btn = $('flytoggle');
  btn.textContent = flying ? 'Flug beenden' : 'Flug starten';
  btn.classList.toggle('stop', Boolean(flying));
  btn.disabled = !flying && state.route.length < 2;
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
  const target = r[next].climbTo && near(r[next - 1]) ? r[next].climbTo : next > 1 && r[next - 1].climbTo && near(r[next - 1]) ? r[next - 1].climbTo : 0;
  const missing = target ? target - fix.alt : 0;
  $('f-climb').hidden = !(missing > 0);
  $('f-climb').textContent = missing > 0 ? `↻ Aufdrehen auf ${metres(target)}: noch ${metres(missing)}` : '';
  live ? chart(live, 0, next) : $('chart').replaceChildren();
}

function chart(path, cursor, firstIndex) {
  const box = $('chart');
  box.style.display = '';
  const W = box.clientWidth || $('panel').clientWidth - 34, H = 132;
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
  const draw = () => { if (stretch.length > 1) s += `<polyline points="${stretch.map((q) => pt(q.d, q.alt)).join(' ')}" fill="none" stroke="#b3127f" stroke-width="2.5" stroke-linecap="round"/>`; stretch = []; };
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
  if (gpsError) msg = gpsError;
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
  watchId = navigator.geolocation.watchPosition(onFix, (e) => {
    if (e.code === 1) {
      gpsError = 'Kein Zugriff auf den Standort. Erlaube ihn in den iPhone-Einstellungen unter Datenschutz > Ortungsdienste.';
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    } else if (!fix) gpsError = 'Noch kein GPS-Empfang.';
    notice();
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}

function onFix({ coords: c, timestamp }) {
  gpsError = '';
  const first = !fix;
  const heading = c.speed > 1 && Number.isFinite(c.heading) ? c.heading : null;
  fix = { lat: c.latitude, lng: c.longitude, alt: Number.isFinite(c.altitude) ? c.altitude : null, acc: c.accuracy, heading, t: timestamp };
  if (fix.alt !== null && fix.acc <= 100) {
    fixes.push(fix);
    fixes = fixes.filter((f) => fix.t - f.t <= 60000);
  }
  if (state.flight && fix.acc <= 100) {
    track.addLatLng(fix);
    const n = nextIndex();
    if (n < state.route.length - 1 && distance(fix, state.route[n]) <= state.radius) {
      // Der Thermikpunkt daneben ist damit auch erreicht: Ankunftshöhe gilt ab jetzt für den Punkt danach
      const t = state.route[n + 1];
      const beside = t.climbTo && n + 1 < state.route.length - 1 && distance(state.route[n], t) <= THERMAL_RANGE;
      setNext(n + (beside ? 2 : 1));
    }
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
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.flight) keepAwake(true); });

// ---------- Bedienung ----------
function setMode(m) {
  mode = m;
  stopPlay();
  document.body.dataset.mode = m;
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-current', b.dataset.to === m));
  buildMarks();
  applySplit();
  $('panel').scrollTop = 0;
  if (m === 'fly') startGps();
  update();
}
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => { setMode(b.dataset.to); if (b.dataset.to === 'sim') requestAnimationFrame(() => setTimeout(() => fitRoute(), 60)); }; });
$('fit').onclick = () => { follow = false; $('locate').classList.remove('on'); fitRoute(); };
$('clear').onclick = () => { if (confirm('Ganze Route löschen?')) { state.route = []; state.startAlt = null; state.flight = null; state.auto = null; autoWaiting = false; keepAwake(false); simD = 0; routeChanged(); } };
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
    keepAwake(false);
  } else {
    state.flight = { next: 1, started: Date.now() };
    track.setLatLngs([]);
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
$('prev').onclick = () => setNext(nextIndex() - 1);
$('skip').onclick = () => setNext(nextIndex() + 1);

// ---------- Trennlinie zwischen Karte und unterem Bereich ----------
const MIN_PANEL = 90, MIN_MAP = 130;
// Je Modus gemerkt, als Anteil der Bildschirmhöhe
function applySplit() {
  const part = state.split[mode];
  if (part) {
    const max = innerHeight - MIN_MAP - $('tabs').offsetHeight - $('splitter').offsetHeight;
    $('sheet').style.setProperty('--limit', `${Math.max(MIN_PANEL, Math.min(max, part * innerHeight))}px`);
  } else $('sheet').style.removeProperty('--limit');
}
function setSplit(px) {
  // Nicht über den Inhalt hinaus merken, sonst schrumpft die Karte bei neuen Wegpunkten wieder
  state.split[mode] = Math.max(MIN_PANEL, Math.min($('panel').scrollHeight, px)) / innerHeight;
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
const parse = (el) => parseFloat(el.value.replace(',', '.'));
function fillSettings() {
  $('set-ratio').value = num(state.ratio, 1);
  $('set-angle').value = num(ratioToAngle(state.ratio), 1);
  $('set-safety').value = state.safety;
  $('set-radius').value = state.radius;
}
$('openset').onclick = () => { fillSettings(); $('settings').showModal(); };
$('openlicenses').onclick = () => { $('licenses').showModal(); $('licenses').scrollTop = 0; };
const bind = (id, apply) => { $(id).onchange = () => { const v = parse($(id)); if (Number.isFinite(v) && v > 0) apply(v); save(); fillSettings(); update(); }; };
bind('set-ratio', setRatio);
bind('set-angle', (v) => { if (v < 45) setRatio(angleToRatio(v)); });
bind('set-safety', (v) => { state.safety = Math.min(2000, v); });
bind('set-radius', (v) => { state.radius = Math.min(5000, v); });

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
  $('layers').showModal();
};

// ---------- Start ----------
let preTimer = 0;
onTerrain(() => {
  autoWaiting && !state.flight ? runAuto() : update();
  clearTimeout(preTimer);
  preTimer = setTimeout(() => { if (plan) for (let d = 0; d <= plan.total; d += 3000) preload([along(state.route, d)]); }, 1500);
});
setInterval(() => { if (terrainFailed() && navigator.onLine) update(); notice(); }, 1000);
setLayer();
buildList();
setMode(mode);
map.invalidateSize({ pan: false });
fitRoute(false);
if (state.flight) { follow = true; $('locate').classList.add('on'); keepAwake(true); }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
