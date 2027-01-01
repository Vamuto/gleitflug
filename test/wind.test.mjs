import test from 'node:test';
import assert from 'node:assert/strict';
import { arrow, chart, columns, compass, level } from '../wind.js';

test('Farbstufen wie in der Vorlage', () => {
  const wind = { 4: 'calm', 13: 'green', 16: 'yellow', 24: 'yellow', 26: 'orange', 30: 'orange', 31: 'red', 36: 'red', 37: 'black', 46: 'black' };
  const gust = { 13: 'calm', 32: 'yellow', 37: 'orange', 39: 'red', 43: 'red', 49: 'black' };
  for (const [v, l] of Object.entries(wind)) assert.equal(level(+v), l, `Wind ${v}`);
  for (const [v, l] of Object.entries(gust)) assert.equal(level(+v, true), l, `Böen ${v}`);
});
test('Himmelsrichtung und Pfeil', () => {
  assert.equal(compass(213), 'SSW');
  assert.equal(compass(168), 'SSO');
  assert.equal(compass(359), 'N');
  assert.match(arrow({ dir: 180, avg: 10, max: 20 }), /rotate\(0\)/); // Südwind zeigt nach Norden
  assert.match(arrow({ dir: undefined, avg: 1, max: 2 }), /circle/);
});
test('10-Minuten-Spalten: Mittel, stärkste Böe, Richtung über Nord', () => {
  const c = columns([
    { _id: 6000, 'w-avg': 10, 'w-max': 20, 'w-dir': 350 }, { _id: 6300, 'w-avg': 20, 'w-max': 40, 'w-dir': 10 },
    { _id: 3000, 'w-avg': 5, 'w-max': null, 'w-dir': null }, { _id: 9000, 'w-avg': null },
  ]);
  assert.deepEqual(c.map((v) => [v.t, v.avg, v.max]), [[3000, 5, null], [6000, 15, 40]]);
  assert.ok(Math.min(c[1].dir, 360 - c[1].dir) < 1e-6);
});
test('Diagramm enthält nur gültige Zahlen', () => {
  for (const list of [[{ _id: 6000, 'w-avg': 0 }], [{ _id: 6000, 'w-avg': 10, 'w-max': 120, 'w-dir': 3 }, { _id: 60000, 'w-avg': 30, 'w-max': 40, 'w-dir': 3 }]]) {
    const { plot, scale } = chart(columns(list), String);
    assert.doesNotMatch(plot + scale, /NaN|undefined|Infinity|null/);
  }
});
