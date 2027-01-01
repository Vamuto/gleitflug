import test from 'node:test';
import assert from 'node:assert/strict';
import { distance, offset } from '../glide.js';

const a = { lat: 47.6, lng: 11.5 }, b = { lat: 47.6, lng: 11.7 }; // nach Osten
const near = (x, y, tol) => assert.ok(Math.abs(x - y) <= tol, `${x} statt ${y}`);

test('Abweichung: links und rechts in Flugrichtung', () => {
  const north = { lat: 47.605, lng: 11.6 };
  const d = distance(north, { lat: 47.6, lng: 11.6 });
  near(offset(a, b, north).side, -d, 1);  // nach Osten fliegend liegt Norden links
  near(offset(b, a, north).side, d, 1);   // auf dem Rückweg rechts
  near(offset(a, b, north).t, 0.5, 1e-6);
});
test('Abweichung: schräger Abschnitt, auf der Linie null', () => {
  const c = { lat: 47.9, lng: 11.9 };
  const o = offset(a, c, { lat: 47.7, lng: 11.5 + 0.4 / 3 });
  near(o.side, 0, 0.5);
  near(o.t, 1 / 3, 1e-6);
});
test('Abweichung: vor dem Anfang und hinter dem Ende', () => {
  const w = offset(a, b, { lat: 47.6, lng: 11.49 }), e = offset(a, b, { lat: 47.6, lng: 11.72 });
  near(w.before, distance(a, { lat: 47.6, lng: 11.49 }), 1);
  assert.deepEqual([w.t, w.after, e.t, e.before], [0, 0, 1, 0]);
  near(e.after, distance(b, { lat: 47.6, lng: 11.72 }), 2);
});
test('Abweichung: gleicher Ort für Anfang und Ende ergibt nichts', () => assert.equal(offset(a, a, b), null));
