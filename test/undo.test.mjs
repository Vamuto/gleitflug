import test from 'node:test';
import assert from 'node:assert/strict';
import { history } from '../undo.js';

const start = () => ({ route: [], startAlt: null, auto: null, routeName: '', ratio: 8, flight: null });
const at = (lat, more = {}) => ({ lat, lng: 11, name: '', ...more });
const apply = (s, h) => { const { next, ...rest } = h.undo(); Object.assign(s, rest); h.note(s); return s; };

test('setzen, verschieben und löschen schrittweise zurück', () => {
  const s = start(), h = history();
  h.note(s);
  assert.equal(h.size, 0);
  assert.equal(h.undo(), null);
  s.route.push(at(47)); h.note(s);
  s.route.push(at(48)); h.note(s);
  s.route[1].lat = 48.5; h.note(s);
  s.route.splice(0, 1); h.note(s);
  assert.equal(h.size, 4);
  assert.deepEqual(apply(s, h).route.map((p) => p.lat), [47, 48.5]);
  assert.deepEqual(apply(s, h).route.map((p) => p.lat), [47, 48]);
  assert.deepEqual(apply(s, h).route.map((p) => p.lat), [47]);
  assert.deepEqual(apply(s, h).route, []);
  assert.equal(h.size, 0);
});

test('Speichern ohne Änderung an der Route ist kein Schritt', () => {
  const s = start(), h = history();
  h.note(s);
  s.ratio = 9; h.note(s);
  s.routeName = 'Hausrunde'; h.note(s);
  s.flight = { next: 1 }; h.note(s);
  assert.equal(h.size, 0);
});

test('Tippen in einem Feld zählt als ein Schritt, nach dem Verlassen beginnt ein neuer', () => {
  const s = { ...start(), route: [at(47, { climbTo: 2000 }), at(48)] }, h = history(), field = {};
  h.note(s);
  for (const v of [3, 33, 339, 3390]) { s.route[0].climbTo = v; h.note(s, field); }
  assert.equal(h.size, 1);
  h.settle();
  s.route[0].climbTo = 3300; h.note(s, field);
  assert.equal(h.size, 2);
  assert.equal(apply(s, h).route[0].climbTo, 3390);
  assert.equal(apply(s, h).route[0].climbTo, 2000);
});

test('Gleitzahl und Name nur zusammen mit der Route zurücknehmen', () => {
  const s = { ...start(), route: [at(47), at(48)], routeName: 'A' }, h = history();
  h.note(s);
  s.route.push(at(49)); h.note(s);
  s.ratio = 9; h.note(s); // eigene Einstellung bleibt
  s.route = [at(50), at(51)]; s.routeName = 'B'; s.ratio = 7; h.note(s); // andere Route geladen
  apply(s, h);
  assert.deepEqual([s.route.length, s.routeName, s.ratio], [3, 'A', 9]);
  apply(s, h);
  assert.deepEqual([s.route.length, s.routeName, s.ratio], [2, 'A', 9]);
});

test('höchstens die letzten Schritte, spätere Änderungen verfälschen sie nicht', () => {
  const s = start(), h = history(3);
  h.note(s);
  for (let i = 0; i < 6; i++) { s.route.push(at(i)); h.note(s); }
  assert.equal(h.size, 3);
  apply(s, h);
  s.route[0].lat = 99; h.note(s);
  assert.equal(apply(s, h).route[0].lat, 0);
});
