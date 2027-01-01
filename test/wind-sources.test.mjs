import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { distance } from '../glide.js';
import { LINKED, fromGeo, fromMobi, fromSky, fromTirol, get, windStore } from '../wind-sources.js';

test('DWD stündlich: Vorhersagen und künftige Werte sind keine Messungen', () => {
  const row = (h, source_id, extra) => ({ timestamp: `2027-01-01T${h}:00:00+00:00`, source_id, wind_speed: 40, wind_direction: 170, wind_gust_speed: 50, temperature: -2, ...extra });
  const data = {
    sources: [{ id: 1, observation_type: 'current' }, { id: 2, observation_type: 'forecast' }],
    weather: [row('13', 1), row('14', 1, { wind_speed: 42, fallback_source_ids: { wind_gust_speed: 2 } }), row('15', 2), row('15', 1, { fallback_source_ids: { wind_speed: 2 } }), row('20', 1)],
  };
  const list = fromSky('w', data, Date.parse('2027-01-01T15:30:00Z') / 1000);
  assert.deepEqual(list.map((m) => [m._id, m['w-avg'], m['w-max']]), [[Date.parse('2027-01-01T14:00:00Z') / 1000, 42, null], [Date.parse('2027-01-01T13:00:00Z') / 1000, 40, 50]]);
});
test('GeoSphere: m/s werden km/h, fehlende Werte fallen weg', () => {
  const p = (data) => ({ data });
  const m = fromGeo({ timestamps: ['2027-01-01T15:40+00:00', '2027-01-01T15:50+00:00'], features: [{ properties: { station: '11126', parameters: { DD: p([160, 169]), FFAM: p([null, 10]), FFX: p([12, 20]), TL: p([-9, null]) } } }] }).get('11126');
  assert.equal(m.length, 1);
  assert.deepEqual([m[0]['w-avg'], m[0]['w-max'], m[0].temp], [36, 72, null]);
});
test('Tirol: nur eigene Stationen des Lawinenwarndienstes mit Wind', () => {
  const f = (operator, WG) => ({ id: operator, geometry: { coordinates: [11, 47, 2000] }, properties: { operator, WG, name: 'X', date: '2027-01-01T16:30:00+01:00' } });
  const list = fromTirol({ features: [f('LWD Tirol', 20), f('HD Tirol', 20), f('LWD Tirol', undefined)] });
  assert.equal(list.length, 1);
  assert.equal(list[0].last._id, Date.parse('2027-01-01T15:30:00Z') / 1000);
});
test('winds.mobi: Stationen ohne Messung fallen weg', () => {
  assert.equal(fromMobi([{ _id: 'a', loc: { coordinates: [11, 47] } }, { _id: 'b', loc: { coordinates: [11, 47] }, last: { _id: 1, 'w-avg': 0 } }]).length, 1);
});
test('wind-stations.json enthält die Stationen des Lawinenwarndienstes Bayern', async () => {
  const { dwd, geosphere } = JSON.parse(await readFile(new URL('../wind-stations.json', import.meta.url), 'utf8'));
  const names = dwd.filter((s) => s[0] === 'w').map((s) => s[2]);
  for (const n of ['Brauneck', 'Brecherspitze', 'Herzogstand', 'Kampenwand']) assert.ok(names.includes(n), n);
  assert.ok(geosphere.length > 150);
});
test('Hängende Verbindung: abbrechen und wiederholen; andere Fehler nicht wiederholen', async (t) => {
  let calls = 0;
  const real = globalThis.fetch;
  const alive = setInterval(() => {}, 20);
  t.after(() => { globalThis.fetch = real; clearInterval(alive); });
  globalThis.fetch = (url, { signal }) => (++calls === 1
    ? new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); })
    : Promise.resolve({ ok: true, json: async () => 'da' }));
  assert.equal(await get('x', undefined, [30, 1000]), 'da');
  assert.equal(calls, 2);
  globalThis.fetch = async () => { calls++; throw new TypeError('offline'); };
  await assert.rejects(get('x'));
  assert.equal(calls, 3);
});
test('Anderer Umkreis während des Ladens: wird gemeldet und danach nachgeladen', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    await new Promise((r) => { setTimeout(r, 20); });
    return { ok: true, json: async () => (url === 'wind-stations.json' ? { dwd: [['w', 'Z1', 'A', 47.6, 11.5, 1000]], geosphere: [] } : /winds.mobi/.test(url) ? [] : { features: [], weather: [], sources: [] }) };
  };
  let again = 0;
  const store = windStore(distance, (more) => { if (more) again++; });
  const at = { lat: 47.6, lng: 11.5 };
  await Promise.all([store.load(at, 10000), store.load(at, 50000)]);
  assert.equal(again, 1);
  await store.load(at, 50000);
  assert.equal(urls.filter((u) => /winds.mobi/.test(u)).length, 2);
  assert.equal(urls.filter((u) => /brightsky/.test(u)).length, 1);
  await store.load(at, 50000);
  assert.equal(urls.filter((u) => /winds.mobi/.test(u)).length, 2);
});
test('Verlinkte Stationen: Ort und Live-Seite, aber keine Messwerte', () => {
  assert.ok(LINKED.some((s) => s.name.startsWith('Wallberg')));
  for (const s of LINKED) { assert.equal(s.last, null); assert.match(s.url, /^https:/); assert.ok(s.lat > 45 && s.lng > 5); }
});
