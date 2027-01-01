import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, bearing, ratioToAngle, angleToRatio, glidePath, along, measured, altitudeAt, section, planClimbs, required, mergeThermals } from '../glide.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b} ±${tol}`);
const A = { lat: 47, lng: 11 };
const km = 1 / 111.195; // Grad Breite je km
const north = (n) => ({ lat: 47 + n * km, lng: 11 });

test('Distanz und Peilung', () => {
  near(distance(A, north(8)), 8000, 5);
  near(bearing(A, north(1)), 0, 0.01);
  near(bearing(A, { lat: 47, lng: 11.1 }), 90, 0.1);
});
test('Gleitzahl <-> Gleitwinkel', () => {
  near(ratioToAngle(8), 7.125, 0.001);
  near(angleToRatio(ratioToAngle(9.3)), 9.3, 1e-9);
});
test('8 km bei Gleitzahl 8 kosten 1000 m, über mehrere Wegpunkte summiert', () => {
  const r = glidePath({ origin: { ...A, alt: 2000 }, points: [north(4), north(8)], ratio: 8, safety: 100, ground: () => 500 });
  near(r.arrivals[0].alt, 1500, 1);
  near(r.arrivals[1].alt, 1000, 1);
  near(r.arrivals[1].agl, 500, 1);
  assert.equal(r.arrivals[1].status, 'ok');
});
test('Status knapp / unter Grund / unbekannt', () => {
  const s = (g) => glidePath({ origin: { ...A, alt: 2000 }, points: [north(8)], ratio: 8, safety: 100, ground: g }).arrivals[0].status;
  assert.equal(s(() => 950), 'low');
  assert.equal(s((p) => (p.lat > north(7.99).lat ? 1100 : 500)), 'below');
  assert.equal(s(() => null), 'unknown');
  assert.equal(s((p) => (Math.abs(p.lat - north(4).lat) < km ? null : 500)), 'unknown');
});
test('Grat zwischen Wegpunkten blockiert auch alles danach', () => {
  const ridge = (p) => (Math.abs(p.lat - north(6).lat) < 0.2 * km ? 1900 : 300);
  const r = glidePath({ origin: { ...A, alt: 2000 }, points: [north(4), north(8), north(9)], ratio: 8, safety: 100, ground: ridge });
  assert.deepEqual(r.arrivals.map((a) => a.status), ['ok', 'blocked', 'blocked']);
  near(r.gaps[0].from, 5850, 100);
});
test('Nach Wegpunkt unter Grund ist alles Weitere blockiert', () => {
  const r = glidePath({ origin: { ...A, alt: 1000 }, points: [north(8), north(9)], ratio: 8, safety: 100, ground: (p) => (p.lat > north(7.99).lat && p.lat < north(8.01).lat ? 200 : -500) });
  assert.deepEqual(r.arrivals.map((a) => a.status), ['below', 'blocked']);
});
test('Startplatzrauschen zählt nicht als Hindernis, in der Luft schon', () => {
  const bump = (p) => (p.lat > A.lat && p.lat < north(0.15).lat ? 2010 : p.lat === A.lat ? 2000 : 500);
  const go = (alt, g) => glidePath({ origin: { ...A, alt }, points: [north(4)], ratio: 8, safety: 100, ground: g }).arrivals[0].status;
  assert.equal(go(2000, bump), 'ok');
  assert.equal(go(2000, (p) => (p.lat === A.lat ? 1900 : bump(p))), 'blocked');
});
test('Flache Startwiese blockiert nicht, ein Plateau über 500 m schon', () => {
  const go = (len) => glidePath({ origin: { ...A, alt: 1500 }, points: [north(4)], ratio: 8, safety: 100, ground: (p) => (p.lat < north(len).lat ? 1500 : 500) }).arrivals[0].status;
  assert.equal(go(0.35), 'ok');
  assert.equal(go(0.9), 'blocked');
});
test('Im Flug tief über dem Grat gibt es keine Startkulanz', () => {
  const go = (launch) => glidePath({ origin: { ...A, alt: 1510 }, points: [north(4)], ratio: 8, safety: 100, launch, ground: (p) => (p.lat < north(0.35).lat ? 1500 : 500) }).arrivals[0].status;
  assert.equal(go(true), 'ok');
  assert.equal(go(false), 'blocked');
});
const top = (n, climbTo) => ({ ...north(n), climbTo });
const fly = (alt, points, ground = () => 500, origin = A) => glidePath({ origin: { ...origin, alt }, points, ratio: 8, safety: 100, ground });
const ridgeAt = (km0, height) => (p) => (Math.abs(p.lat - north(km0).lat) < 0.2 * km ? height : 500);
test('Aufdrehen am Wegpunkt: Ankunft, Gewinn und Abflug', () => {
  const r = fly(1500, [top(4, 1800), north(12)]);
  near(r.arrivals[0].alt, 1000, 1);
  near(r.arrivals[1].start, 1800, 0);
  near(r.arrivals[1].gain, 800, 1);
  near(r.arrivals[1].alt, 800, 1);
  near(altitudeAt(r, 4000), 1000, 2);
  near(altitudeAt(r, 8000), 1300, 2);
  assert.equal(r.gaps.length, 0);
});
test('Aufdrehen am Start', () => near(fly(1000, [north(8)], undefined, top(0, 1800)).arrivals[0].alt, 800, 1));
test('Geplante Höhe gilt auch, wenn der Wegpunkt nicht erreichbar ist', () => {
  const r = fly(1500, [top(4, 1800), north(8)], ridgeAt(2, 1600));
  assert.deepEqual(r.arrivals.map((a) => a.status), ['blocked', 'ok']);
  near(r.arrivals[1].alt, 1300, 1);
  assert.equal(r.gaps.length, 1);
  near(r.gaps[0].from, 1850, 100);
  near(r.gaps[0].to, 4000, 5);
});
test('Nach dem Aufdrehen wird Gelände weiter geprüft', () => {
  assert.deepEqual(fly(1500, [top(4, 1800), north(8)], ridgeAt(6, 1700)).arrivals.map((a) => a.status), ['ok', 'blocked']);
});
test('Zu niedrige Eingabe senkt die Höhe nicht', () => {
  const a = fly(1500, [top(4, 800), north(5)]).arrivals[1];
  assert.equal(a.gain, 0);
  near(a.alt, 875, 1);
});
test('Nötige Höhe: überall mit Sicherheitshöhe', () => {
  const opt = { ratio: 8, safety: 100, ground: () => 500 };
  near(required(north(4), north(12), opt), 1600, 1);
  near(required(north(4), north(12), { ...opt, ground: ridgeAt(8, 1400) }), 1500 + 4200 / 8, 15);
  assert.equal(required(north(4), north(12), { ...opt, ground: () => null }), null);
});
const auto = (route, startAlt, ground = () => 500) => planClimbs({ route, startAlt, ratio: 8, safety: 100, ground });
const check = (r, startAlt, ground) => fly(startAlt, r.route.slice(1), ground, r.route[0]).arrivals;
test('Aufdrehen berechnen: nur wo nötig, kleinste Höhe, keine neuen Punkte', () => {
  const r = auto([A, north(4), north(12), north(13)], 1500);
  assert.equal(r.count, 2);
  assert.equal(r.route.length, 4);
  assert.deepEqual(r.route.map((p) => Boolean(p.climbTo)), [false, true, true, false]);
  near(r.route[1].climbTo, 1605, 6);
  near(r.route[2].climbTo, 730, 6);
  assert.ok(check(r, 1500).every((a) => a.status === 'ok'));
  assert.equal(auto([A, north(4)], 1500).count, 0);
  assert.equal(auto([A, north(4)], 1500, () => null), null);
});
test('Aufdrehen berechnen: jede Höhe reicht nur bis zum nächsten Wegpunkt, alte Werte werden ersetzt', () => {
  for (const old of [undefined, 4000, 700]) {
    const r = auto([A, top(4, old), north(12), north(20), north(28)], 1500);
    for (const k of [1, 2, 3]) near(r.route[k].climbTo, 1605, 6);
    for (const k of [1, 2, 3]) near(check(r, 1500)[k].agl, 100, 11);
  }
});
test('Aufdrehen berechnen: Grat dazwischen, Wiederholung ändert nichts', () => {
  const ridge = ridgeAt(8, 1400);
  const r = auto([A, north(4), north(12)], 1500, ridge);
  near(r.route[1].climbTo, 1500 + 4200 / 8, 15);
  assert.deepEqual(auto(r.route, 1500, ridge).route, r.route);
});
test('Aufdrehen berechnen: schon am Start, wenn es bis zum ersten Punkt nicht reicht', () => {
  const r = auto([A, north(8)], 1000);
  near(r.route[0].climbTo, 1605, 6);
  assert.ok(check(r, 1000).every((a) => a.status === 'ok'));
});
test('Alte Routen: Thermikpunkte gehen in den Wegpunkt davor über', () => {
  const old = [{ ...A, name: 'S' }, { ...north(4), name: 'a' }, { ...top(4.2, 1800), name: '', auto: true }, { ...north(12), name: 'b' }, { ...top(14, 2000), name: '' }, { ...north(20), name: 'c' }];
  const r = mergeThermals(old, 3);
  assert.deepEqual(r.route.map((p) => [p.name, p.climbTo]), [['S', undefined], ['a', 1800], ['b', 2000], ['', undefined], ['c', undefined]]);
  assert.equal(r.next, 2);
  assert.equal(mergeThermals(old, 2).next, 2);
});
test('Teilstück der Route', () => {
  const s = section([A, north(2), north(4)], 1000, 3000);
  assert.equal(s.length, 3);
  near(distance(A, s[0]), 1000, 5);
  near(distance(A, s[2]), 3000, 5);
});
test('Position entlang der Route', () => {
  const p = along([A, north(2), north(4)], 3000);
  assert.equal(p.leg, 2);
  near(distance(A, p), 3000, 5);
});
test('Gemessene Gleitzahl, im Steigen keine', () => {
  const fl = (v) => Array.from({ length: 31 }, (_, i) => ({ ...north(i * 0.01), alt: 1500 + v * i, t: i * 1000 }));
  near(measured(fl(-1.25)).ratio, 8, 0.05);
  near(measured(fl(-1.25)).vario, -1.25, 0.01);
  assert.equal(measured(fl(1)).ratio, null);
  assert.equal(measured(fl(1).slice(0, 5)), null);
});
