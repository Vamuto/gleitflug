import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, bearing, ratioToAngle, angleToRatio, glidePath, along, measured, altitudeAt } from '../glide.js';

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
  near(r.hit.d, 5850, 100);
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
test('Aufdrehen am Wegpunkt hebt nur die folgenden Ankunftshöhen', () => {
  const run = (climbTo) => glidePath({ origin: { ...A, alt: 1500 }, points: [{ ...north(4), climbTo }, north(12)], ratio: 8, safety: 100, ground: () => 500 });
  const ohne = run(undefined), mit = run(2000);
  near(ohne.arrivals[1].alt, 0, 2);
  assert.equal(ohne.arrivals[1].status, 'blocked');
  near(mit.arrivals[0].alt, 1000, 1);
  assert.equal(mit.arrivals[0].dep, 2000);
  near(mit.arrivals[1].alt, 1000, 1);
  assert.equal(mit.arrivals[1].status, 'ok');
  near(altitudeAt(mit, 4000, 8), 1000, 2);
  near(altitudeAt(mit, 8000, 8), 1500, 2);
  assert.equal(run(800).arrivals[0].dep, run(800).arrivals[0].alt); // schon höher: kein Sinken auf climbTo
});
test('Nötige Abflughöhe reicht genau, etwas weniger nicht', () => {
  const ridge = (p) => (Math.abs(p.lat - north(8).lat) < 0.2 * km ? 1400 : 500);
  const run = (climbTo) => glidePath({ origin: { ...A, alt: 1500 }, points: [{ ...north(4), climbTo }, north(12)], ratio: 8, safety: 100, ground: ridge });
  const { need } = run(1100).arrivals[0];
  near(need, 1400 + 4200 / 8, 15);
  assert.equal(run(need + 1).arrivals[1].status, 'ok');
  assert.equal(run(need - 5).arrivals[1].status, 'blocked');
});
test('Nötige Höhe zählt nur bis zum nächsten Aufdrehen; am Ziel wird nicht aufgedreht', () => {
  const r = glidePath({ origin: { ...A, alt: 1500 }, points: [{ ...north(4), climbTo: 1500 }, { ...north(8), climbTo: 1500 }, { ...north(12), climbTo: 3000 }], ratio: 8, safety: 100, ground: () => 500 });
  near(r.arrivals[0].need, 1100, 1);
  assert.equal(r.arrivals[2].dep, r.arrivals[2].alt);
});
test('Wer nicht ankommt, kann dort nicht aufdrehen', () => {
  const r = glidePath({ origin: { ...A, alt: 900 }, points: [{ ...north(8), climbTo: 3000 }, north(9)], ratio: 8, safety: 100, ground: () => 500 });
  assert.deepEqual(r.arrivals.map((a) => a.status), ['blocked', 'blocked']);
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
