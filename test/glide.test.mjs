import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, bearing, ratioToAngle, angleToRatio, glidePath, along, measured, altitudeAt, section, planClimbs } from '../glide.js';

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
const fly = (alt, points, ground = () => 500) => glidePath({ origin: { ...A, alt }, points, ratio: 8, safety: 100, ground });
test('Thermikpunkt: eingegebene Höhe abzüglich Sinken bis dorthin', () => {
  const r = fly(1500, [north(4), top(4.2, 1800), north(12.2)]);
  near(r.arrivals[0].alt, 1000, 1);
  near(r.arrivals[1].alt, 1800 - 200 / 8, 1);
  near(r.arrivals[1].gain, 800, 1);
  near(r.arrivals[2].alt, 1775 - 1000, 1);
  near(altitudeAt(r, 4000), 1000, 2);
  near(altitudeAt(r, 4100), 1787, 2);
  near(altitudeAt(r, 8200), 1275, 2);
  assert.equal(r.gaps.length, 0);
});
test('Geplante Höhe gilt auch, wenn der Wegpunkt davor nicht erreichbar ist', () => {
  const ridge = (p) => (Math.abs(p.lat - north(2).lat) < 0.2 * km ? 1600 : 500);
  const r = fly(1500, [north(4), top(4.2, 1800), north(8.2)], ridge);
  assert.deepEqual(r.arrivals.map((a) => a.status), ['blocked', 'ok', 'ok']);
  near(r.arrivals[1].alt, 1775, 1);
  assert.equal(r.gaps.length, 1);
  near(r.gaps[0].from, 1850, 100);
  near(r.gaps[0].to, 4000, 5);
  const tief = fly(900, [north(8), top(8.2, 1800), north(9)]);
  near(tief.arrivals[1].alt, 1775, 1);
  assert.equal(tief.arrivals[0].status, 'blocked');
});
test('Nach dem Aufdrehen wird Gelände weiter geprüft', () => {
  const ridge = (p) => (Math.abs(p.lat - north(6).lat) < 0.2 * km ? 1700 : 500);
  assert.deepEqual(fly(1500, [north(4), top(4.2, 1800), north(8)], ridge).arrivals.map((a) => a.status), ['ok', 'ok', 'blocked']);
});
test('Zu niedrige Eingabe senkt die Höhe nicht', () => {
  const a = fly(1500, [north(4), top(4.2, 800), north(5)]).arrivals[1];
  assert.equal(a.gain, 0);
  near(a.alt, 975, 1);
});
test('Im Flug zählt bis zum nächsten Punkt nur die echte Höhe', () => {
  const r = glidePath({ origin: { ...A, alt: 1500 }, points: [top(2, 2500), north(4), top(4.2, 2000)], ratio: 8, safety: 100, ground: () => 500, climbFirst: false });
  near(r.arrivals[0].alt, 1250, 1);
  near(r.arrivals[2].alt, 1975, 1);
});
test('Nötige Höhe reicht genau, etwas weniger nicht', () => {
  const ridge = (p) => (Math.abs(p.lat - north(8).lat) < 0.2 * km ? 1400 : 500);
  const run = (c) => fly(1500, [north(4), top(4.2, c), north(12)], ridge).arrivals;
  const { need } = run(1100)[1];
  near(need, 1400 + 4200 / 8, 15);
  assert.equal(run(need + 1)[2].status, 'ok');
  assert.equal(run(need - 5)[2].status, 'blocked');
});
test('Nötige Höhe zählt nur bis zum nächsten Aufdrehen', () => {
  const r = fly(1500, [north(4), top(4.2, 1500), north(8.2), top(8.4, 1500), north(12)]);
  near(r.arrivals[1].need, 600 + 4200 / 8, 1);
});
const auto = (route, startAlt, ground = () => 500, extra = {}) => planClimbs({ route, startAlt, ratio: 8, safety: 100, ground, ...extra });
const check = (r, startAlt, ground = () => 500) => glidePath({ origin: { ...r.route[0], alt: startAlt }, points: r.route.slice(1), ratio: 8, safety: 100, ground }).arrivals;
test('Aufdrehen berechnen: nur wo nötig, kleinste Höhe', () => {
  const r = auto([A, north(4), north(12), north(13)], 1500);
  assert.equal(r.count, 2); // bei 4 km auf 600 + 1000, bei 12 km auf 600 + 125
  assert.deepEqual(r.route.map((p) => Boolean(p.climbTo)), [false, false, true, false, true, false]);
  near(r.route[2].climbTo, 1605, 6);
  near(r.route[4].climbTo, 730, 6);
  assert.ok(check(r, 1500).every((a) => a.status === 'ok'));
  near(check(r, 1500)[2].agl, 100, 10);
  assert.equal(auto([A, north(4)], 1500).count, 0);
  assert.equal(auto([A, north(4)], 1500, () => null), null);
});
test('Aufdrehen berechnen: Grat dazwischen mit Sicherheitshöhe, Wiederholung ändert nichts', () => {
  const ridge = (p) => (Math.abs(p.lat - north(8).lat) < 0.2 * km ? 1400 : 500);
  const r = auto([A, north(4), north(12)], 1500, ridge);
  near(r.route[2].climbTo, 1500 + 4200 / 8, 15);
  assert.deepEqual(auto(r.route, 1500, ridge).route, r.route);
  // Ohne Grat verschwindet der berechnete Überschuss wieder
  assert.ok(auto(r.route, 1500).route[2].climbTo < 1620);
});
test('Aufdrehen berechnen: jede Höhe reicht nur bis zum nächsten Wegpunkt, auch bei vorhandenen Thermikpunkten', () => {
  const want = [1605, 1605, 1605];
  for (const t of [[], [top(4.2, 4000)], [top(4.2, 700)]]) {
    const r = auto([A, north(4), ...t, north(12), north(20), north(28)], 1500);
    const climbs = r.route.filter((p) => p.climbTo).map((p) => p.climbTo);
    assert.equal(climbs.length, 3);
    climbs.forEach((c, i) => near(c, want[i], 6));
    for (const k of [3, 5, 7]) near(check(r, 1500)[k - 1].agl, 100, 11);
  }
  // Benannter Thermikpunkt bleibt, seine Höhe wird neu berechnet
  const named = auto([A, north(4), { ...top(4.2, 4000), name: 'Hausbart' }, north(12)], 1500);
  assert.equal(named.route[2].name, 'Hausbart');
  near(named.route[2].climbTo, 1605, 6);
});
test('Nötige Höhe gilt nur bis zum nächsten Wegpunkt', () => {
  const r = fly(1500, [north(4), top(4.2, 1500), north(8.2), north(20)]);
  near(r.arrivals[1].need, 600 + 4200 / 8, 1);
});
test('Aufdrehen berechnen: schon am Start, wenn es bis zum ersten Punkt nicht reicht', () => {
  const r = auto([A, north(8)], 1000);
  near(r.route[1].climbTo, 1605, 6);
  assert.ok(check(r, 1000).every((a) => a.status === 'ok'));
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
