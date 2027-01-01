import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, lerp } from '../glide.js';
import { CONTESTS, bestScore, densify, thin } from '../score.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b} ±${tol}`);
const lat = 1 / 111.195;
const at = (x, y) => ({ lat: 47 + y * lat, lng: 11 + (x * lat) / Math.cos((47 * Math.PI) / 180) });
const plan = (...pts) => densify(pts);

test('Freie Strecke: bis zu drei Wendepunkte', () => {
  const s = bestScore(plan(at(0, 0), at(20, 0), at(40, 10)), CONTESTS.dhv);
  assert.equal(s.type, 'free');
  near(s.km, 20 + Math.hypot(20, 10), 0.1);
  near(s.points, s.km * 1.5, 1e-9);
  // Zickzack mit sechs Abschnitten zu 10 km quer: nur vier Abschnitte zählen
  const zig = bestScore(plan(at(0, 0), at(1, 10), at(2, 0), at(3, 10), at(4, 0), at(5, 10), at(6, 0)), { ...CONTESTS.dhv, flat: 0, fai: 0, closed: { flat: 0, fai: 0 } });
  near(zig.km, 4 * Math.hypot(1, 10), 0.4);
});
test('Geschlossenes gleichseitiges Dreieck ist ein FAI-Dreieck', () => {
  const route = plan(at(0, 0), at(20, 0), at(10, 17.32), at(0, 0));
  const s = bestScore(route, CONTESTS.dhv);
  assert.equal(s.type, 'fai');
  near(s.km, 60, 0.2);
  near(s.points, 120, 0.4);
  near(bestScore(route, CONTESTS.xcontest).points, 96, 0.4); // unter 5 % offen: 1,6
});
test('Schmales Dreieck ist flach', () => {
  const s = bestScore(plan(at(0, 0), at(20, 0), at(10, 3), at(0, 0)), CONTESTS.dhv);
  assert.equal(s.type, 'flat');
  near(s.points, s.km * 1.75, 1e-9);
});
test('Offenes Dreieck: Abstand wird abgezogen, ab 20 % zählt es nicht', () => {
  const a = at(0, 0), b = at(20, 0), c = at(10, 17.32);
  const s = bestScore(plan(a, b, c, lerp(c, a, 0.6)), CONTESTS.xcontest); // 8 km offen = 13 %
  assert.equal(s.type, 'fai');
  near(s.points, s.km * 1.4, 1e-9);
  near(s.km, 52, 0.6);
  assert.equal(bestScore(plan(a, b, c, lerp(c, a, 0.2)), CONTESTS.xcontest).type, 'free');
});
test('Langer Flugweg mit Kreisen: schnell vereinfacht, Ergebnis bleibt', () => {
  const corners = [at(0, 0), at(20, 0), at(10, 17.32), at(0, 0)];
  const track = [];
  for (let l = 0; l < 3; l++) for (let i = 0; i < 3000; i++) {
    const p = lerp(corners[l], corners[l + 1], i / 3000);
    track.push({ lat: p.lat + 0.0006 * Math.sin(i / 4), lng: p.lng + 0.0009 * Math.cos(i / 4) });
  }
  const t0 = performance.now();
  const small = thin(track);
  assert.ok(small.length <= 130);
  const s = bestScore(small, CONTESTS.dhv);
  assert.equal(s.type, 'fai');
  near(s.km, 60, 1);
  assert.ok(performance.now() - t0 < 1000);
});
test('Zu kurze Wege', () => {
  assert.equal(bestScore([at(0, 0)], CONTESTS.dhv), null);
  assert.equal(bestScore([at(0, 0), at(0, 0)], CONTESTS.dhv).points, 0);
  near(distance(at(0, 0), at(20, 0)), 20000, 20);
});
