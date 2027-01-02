import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { around, check, column, covered, widen, edge, inside, limits, unpack } from '../airspace.js';
import { glidePath } from '../glide.js';

// Quadrat 47,0–47,1 N / 11,0–11,1 O
const square = [4700000, 1100000, 4710000, 1100000, 4710000, 1110000, 4700000, 1110000];
const wide = [4600000, 1000000, 4800000, 1000000, 4800000, 1200000, 4600000, 1200000];
const make = (...list) => unpack({ list: list.map((a) => ({ n: 'X', k: 'R', p: square, ...a })), cover: [wide], from: '', until: '' }, '2027-01-01');
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} statt ${b}`);

test('innen, außen und Abstand zum Rand', () => {
  const [a] = make({ lo: { g: 0 }, hi: { m: 2000 } }).list;
  assert.ok(inside(a, { lat: 47.05, lng: 11.05 }));
  assert.ok(!inside(a, { lat: 47.05, lng: 11.11 }));
  const e = edge(a, { lat: 47.05, lng: 11.12 });
  near(e.d, 0.02 * 111195 * Math.cos(47.05 * Math.PI / 180), 5);
});

test('Grenzen: höhere von zwei Angaben, über Grund, unbekanntes Gelände vorsichtig', () => {
  assert.deepEqual(limits({ lo: { m: 2000, g: 300 }, hi: { f: 3000 } }, 1900), { lo: 2200, hi: 3000 });
  assert.equal(limits({ lo: { m: 2000, g: 300 }, hi: { f: 3000 } }, 1000).lo, 2000);
  assert.equal(limits({ lo: { g: 0 }, hi: { g: 300 } }, 800).lo, -Infinity);
  assert.equal(limits({ lo: { g: 0 }, hi: { g: 300 } }, 800).hi, 1100);
  assert.equal(limits({ lo: { g: 300 }, hi: { g: 600 } }, null).lo, -Infinity);
  assert.equal(limits({ lo: { g: 300 }, hi: { g: 600 } }, null).hi, Infinity);
});

test('Abstand in der Höhe und zur Seite', () => {
  const data = make({ n: 'oben', lo: { m: 2500 }, hi: { m: 4000 }, p: wide }, { n: 'daneben', lo: { g: 0 }, hi: { m: 2000 } });
  const r = around(data, { lat: 47.05, lng: 10.95, alt: 1800 });
  assert.equal(r.in.length, 0);
  assert.equal(r.level.a.name, 'oben');
  assert.equal(r.level.gap, 700);
  assert.equal(r.side.a.name, 'daneben');
  near(r.side.d, 3788, 15);
  near(r.side.to, 90, 0.5);
  // Über dem seitlichen Luftraum ist er kein Hindernis mehr
  assert.equal(around(data, { lat: 47.05, lng: 10.95, alt: 2100 }).side, null);
  // Darüber hinweg: negativer Abstand
  assert.equal(around(data, { lat: 47.05, lng: 11.05, alt: 2100 }).level.gap, -100);
});

test('im Luftraum: Wege hinaus', () => {
  const r = around(make({ lo: { m: 1500 }, hi: { m: 3000 } }), { lat: 47.05, lng: 11.01, alt: 1700 });
  assert.equal(r.in.length, 1);
  assert.equal(r.down, 200);
  assert.equal(r.up, 1300);
  near(r.in[0].side, 758, 10);
  near(r.in[0].to, 270, 0.5);
});

test('Weg nach oben führt nicht in den angrenzenden Luftraum', () => {
  const r = around(make({ lo: { g: 0 }, hi: { m: 2000 } }, { lo: { m: 2000 }, hi: { m: 3000 } }, { lo: { m: 3500 }, hi: { m: 4000 } }), { lat: 47.05, lng: 11.05, alt: 1900 });
  assert.equal(r.in.length, 1);
  assert.equal(r.down, Infinity);
  assert.equal(r.up, 1100);
});

test('nur Beschränkungs- und Gefahrengebiete gelten als zeitweise', () => {
  const [a, b] = make({ k: 'CTR', t: 'auf Anforderung (HX)', lo: { g: 0 }, hi: { m: 1 } }, { k: 'R', t: 'nach NOTAM', lo: { g: 0 }, hi: { m: 1 } }).list;
  assert.deepEqual([a.soft, b.soft], [false, true]);
});

const route = [{ lat: 47.05, lng: 10.95 }, { lat: 47.05, lng: 11.15 }];
const fly = (alt, r = route) => glidePath({ origin: { ...r[0], alt }, points: r.slice(1), ratio: 10, safety: 100, ground: () => 500 });

test('Route: verletzt, knapp, frei', () => {
  const at = (lo, hi = 5000) => check(make({ lo: { m: lo }, hi: { m: hi } }), route, fly(3000)).hits;
  // 3,8 km bis zum Rand, dort noch rund 2620 m
  const [hit] = at(2000);
  assert.equal(hit.near, false);
  near(hit.from, 3790, 120);
  near(hit.over, 620, 15);
  assert.equal(hit.leg, 1);
  assert.equal(at(2680)[0].near, true);
  assert.equal(at(2800).length, 0);
  assert.equal(at(500, 1000).length, 0); // darüber hinweg
});

test('Aufdrehen durch ein dünnes Band hindurch zählt', () => {
  const r = [route[0], { lat: 47.05, lng: 11.05, climbTo: 2600 }, route[1]];
  const path = glidePath({ origin: { ...r[0], alt: 2000 }, points: r.slice(1), ratio: 10, safety: 100, ground: () => 500 });
  const small = [4704900, 1104900, 4705100, 1104900, 4705100, 1105100, 4704900, 1105100];
  const { hits } = check(make({ p: small, lo: { m: 1800 }, hi: { m: 1900 } }), r, path);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].near, false);
});

test('zeitweise aktive stehen hinten, knappe zuletzt', () => {
  const data = make({ n: 'knapp', lo: { m: 2650 }, hi: { m: 5000 } }, { n: 'zeitweise', t: 'nach NOTAM', lo: { m: 1000 }, hi: { m: 5000 } }, { n: 'fest', lo: { m: 1000 }, hi: { m: 5000 } });
  assert.deepEqual(check(data, route, fly(3000)).hits.map((h) => h.a.name), ['fest', 'zeitweise', 'knapp']);
});

test('fehlende Abdeckung wird gemeldet', () => {
  const data = make();
  assert.equal(check(data, route, fly(3000)).gap, 0);
  const south = [{ lat: 45.5, lng: 11 }, { lat: 45.6, lng: 11 }];
  near(check(data, south, fly(3000, south)).gap, 11120, 50);
  assert.ok(!covered(data, south[0]));
});

test('abgelaufene Einträge entfallen', () => {
  assert.equal(make({ v: [['2020-01-01', '2026-12-31']], lo: { g: 0 }, hi: { m: 1 } }).list.length, 0);
  assert.equal(make({ v: [['', '2027-01-01']], lo: { g: 0 }, hi: { m: 1 } }).list.length, 1);
});

test('mitgelieferte Daten: bekannte Lufträume', () => {
  const data = unpack(JSON.parse(readFileSync(new URL('../airspaces.json', import.meta.url))));
  const over = (lat, lng, alt) => around(data, { lat, lng, alt });
  const ctr = over(47.26, 11.35, 1000).in.find((x) => x.a.kind === 'CTR');
  assert.match(ctr.a.name, /Innsbruck/);
  near(limits(ctr.a, 580).hi, 2134, 1); // 7000 ft
  assert.equal(ctr.a.soft, false);
  assert.match(over(48.35, 11.78, 600).in[0].a.name, /München/);
  assert.match(over(47.45, 8.55, 700).in[0].a.name, /Zurich/);
  // Brauneck: frei bis Luftraum C ab FL 130
  const b = over(47.665, 11.524, 1600);
  assert.equal(b.in.length, 0);
  near(b.level.gap, 3962 - 1600, 2);
  for (const [lat, lng] of [[47.665, 11.524], [47.26, 11.35], [46.8, 8.4], [47.14, 9.52]]) assert.ok(covered(data, { lat, lng }));
  for (const [lat, lng] of [[46.5, 11.35], [45.9, 6.4]]) assert.ok(!covered(data, { lat, lng }));
  for (const a of data.list) assert.ok(a.pts.length >= 3 && Object.keys(a.lo).length && Object.keys(a.hi).length, a.name);
});

test('Strecke lückenlos eingeteilt: frei, im Luftraum, zeitweise, ohne Daten', () => {
  const go = (data, from, to) => {
    const r = [{ lat: 47.05, lng: from }, { lat: 47.05, lng: to }];
    const path = glidePath({ origin: { ...r[0], alt: 1900 }, points: r.slice(1), ratio: 50, safety: 0, ground: () => 500 });
    const { zones } = check(data, r, path);
    assert.equal(zones[0].from, 0);
    near(zones.at(-1).to, path.total, 0.01);
    zones.slice(1).forEach((z, i) => assert.equal(z.from, zones[i].to));
    return zones.map((z) => z.level).join(' ');
  };
  const hard = { k: 'CTR', lo: { g: 0 }, hi: { m: 3000 } };
  assert.equal(go(make(hard), 10.95, 11.15), 'ok bad ok');
  assert.equal(go(make({ ...hard, k: 'R', t: 'nach NOTAM' }), 10.95, 11.15), 'ok soft ok');
  assert.equal(go(make({ ...hard, k: 'R', t: 'nach NOTAM' }, hard), 10.95, 11.15), 'ok bad ok');
  assert.equal(go(make({ ...hard, lo: { m: 2500 } }), 10.95, 11.15), 'ok');
  assert.match(go(make(hard), 11.05, 12.2), /^bad ok none$/);
});

test('Höhenschnitt: fliegbare und gesperrte Bänder lückenlos vom Boden bis oben', () => {
  const p = { lat: 47.05, lng: 11.05 };
  const show = (data, g, top = 4000) => column(data, p, g, top).map((s) => `${s.lo}-${s.hi} ${s.level}`);
  assert.deepEqual(show(make({ lo: { m: 2000 }, hi: { m: 3000 } }), 600), ['600-2000 ok', '2000-3000 bad', '3000-4000 ok']);
  assert.deepEqual(show(make({ k: 'CTR', lo: { g: 0 }, hi: { m: 2000 } }, { k: 'CD', lo: { m: 2010 }, hi: { m: 5000 } }), 600), ['600-2010 bad', '2010-4000 bad']);
  assert.deepEqual(show(make({ t: 'nach NOTAM', lo: { g: 300 }, hi: { m: 2000 } }), 600), ['600-900 ok', '900-2000 soft', '2000-4000 ok']);
  assert.deepEqual(show(make({ t: 'nach NOTAM', lo: { g: 0 }, hi: { m: 2000 } }, { k: 'CTR', lo: { m: 1000 }, hi: { m: 1500 } }), 600), ['600-1000 soft', '1000-1500 bad', '1500-2000 soft', '2000-4000 ok']);
  assert.deepEqual(show(make({ lo: { m: 100 }, hi: { m: 400 } }), 600), ['600-4000 ok']);
});

test('kurze Verletzung nach dem Aufdrehen: am Wegpunkt gemeldet und auf der Karte sichtbar', () => {
  // wie TMZ Innsbruck W: Aufdrehen auf 3390 m, Untergrenze 3353 m
  const data = make({ k: 'TMZ', lo: { m: 3353 }, hi: { m: 3810 } });
  const r = [{ lat: 47.05, lng: 11.02 }, { lat: 47.05, lng: 11.05, climbTo: 3390 }, { lat: 47.05, lng: 11.09 }];
  const path = glidePath({ origin: { ...r[0], alt: 2520 }, points: r.slice(1), ratio: 8, safety: 150, ground: () => 1900 });
  const { hits, zones, points } = check(data, r, path);
  const d = path.arrivals[0].d;
  assert.equal(hits[0].leg, 1);
  assert.equal(hits[0].climb, 3390);
  near(hits[0].over, 37, 0.01);
  assert.deepEqual(points.map((p) => [p.in, p.out]), [[undefined, undefined], [undefined, 'bad'], [undefined, undefined]]);
  assert.equal(points[1].lo, 3353);
  assert.deepEqual(zones.map((z) => z.level), ['ok', 'bad', 'ok']);
  // Kreis verdeckt 500 m: dahinter müssen 400 m rot bleiben
  const bad = widen(zones, [0, d, path.total], path.total, 400, 500).at(-1);
  assert.equal(bad.level, 'bad');
  near(bad.to, d + 900, 0.01);
  // ohne Punkt in der Nähe zu beiden Seiten, nie über die Route hinaus
  assert.deepEqual(widen([{ from: 0, to: 1000, level: 'ok' }, { from: 1000, to: 1100, level: 'bad' }], [], 1100, 300).at(-1), { from: 900, to: 1100, level: 'bad' });
});
