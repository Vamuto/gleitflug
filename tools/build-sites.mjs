// Erzeugt sites.json (Start- und Landeplätze) aus OpenStreetMap, © OpenStreetMap-Mitwirkende, ODbL 1.0
// Aufruf: node tools/build-sites.mjs [gespeicherte-overpass-antwort.json]
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const BOX = '41.2,-5.5,55.2,17.3';
const QUERY = `[out:json][timeout:55];(nwr["free_flying:site"](${BOX});nwr["sport"~"free_flying|paragliding"](${BOX}););out center tags;`;
const TAKEOFF = /\b(start(platz|platz\w*)?|startowisko|take[- ]?off|d[ée]co(llage)?|decollo|launch|vzletiště)\b|startplatz/i;
const LANDING = /\b(landing|landung|land(e|ungs)?(platz|wiese|feld)|att[eé]r(rissage|ro)?|atterraggio|lądowisko)\b|landeplatz|landewiese/i;

/** Ein OSM-Objekt als [lat, lng, art, name, richtungen, hinweise, website] oder null. art: 'T' Start, 'L' Landung, 'TL' beides. */
export function site({ lat, lon, center, tags: t = {} }) {
  lat ??= center?.lat;
  lon ??= center?.lon;
  if (lat === undefined || /^(inactive|closed)$/.test(t.status) || t['free_flying:paragliding'] === 'no') return null;
  const kinds = (t['free_flying:site'] || '').toLowerCase().split(/[;,\s]+/);
  const name = (t.name || t.official_name || '').trim().slice(0, 60);
  const dirs = (t['free_flying:site_orientation'] || t['direction:ideal'] || t.direction || '').toUpperCase().split(/[;,/\s]+/).filter((d) => /^[NESW]{1,3}(-[NESW]{1,3})?$/.test(d));
  let start = kinds.some((k) => ['takeoff', 'training', 'towing'].includes(k)) || t['free_flying:takeoff'] === 'yes';
  let land = kinds.some((k) => ['landing', 'toplanding'].includes(k)) || t['free_flying:landing'] === 'yes' || t.free_flying === 'landing' || t['aeroway:paragliding'] === 'landing';
  if (!start && !land) {
    if (kinds.includes('packing')) return null;
    const text = `${name} ${t.description || ''}`;
    land = LANDING.test(text);
    start = TAKEOFF.test(text) || (!land && Boolean(t['free_flying:site_orientation']));
  }
  if (!start && !land) return null;
  const flags = [
    t['free_flying:official']?.toLowerCase() === 'no' && 'i', // nicht offiziell
    /^(private|no|permit|members|customers)$/.test(t.access) && 'p', // nur mit Erlaubnis
    kinds.includes('training') && 'u',
    kinds.includes('towing') && 'w',
    kinds.includes('toplanding') && 't',
  ].filter(Boolean).join('');
  const web = [t.website, t['contact:website'], t['operator:website']].find((u) => /^https?:\/\/[^\s"<>]+$/.test(u || '')) || '';
  return [+lat.toFixed(5), +lon.toFixed(5), (start ? 'T' : '') + (land ? 'L' : ''), name, start ? dirs.join(' ') : '', flags, web];
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const data = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8'))
    : await (await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: QUERY }), headers: { 'User-Agent': 'gleitflug-build-sites' } })).json();
  if (data.remark || data.elements.length < 2000) throw new Error(`Unvollständige Antwort: ${data.remark || data.elements.length}`);
  const seen = new Set();
  const sites = data.elements.map(site).filter((s) => {
    const key = s && `${s[0].toFixed(3)} ${s[1].toFixed(3)} ${s[2]} ${s[3]}`;
    return s && !seen.has(key) && seen.add(key);
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const date = data.osm3s.timestamp_osm_base.slice(0, 10);
  await writeFile(new URL('../sites.json', import.meta.url), `{"source":"© OpenStreetMap-Mitwirkende, ODbL 1.0","date":"${date}","sites":[\n${sites.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`);
  console.log(`${sites.length} Plätze, Stand ${date}`);
}
