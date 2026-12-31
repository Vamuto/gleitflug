import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, bearing, ratioToAngle, angleToRatio, glidePath, along, measured } from '../glide.js';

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
