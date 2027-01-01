import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_ROUTE, demoFixes } from '../demo.js';
import { distance, glidePath, offset } from '../glide.js';

const r = DEMO_ROUTE.points;
const path = (ratio = 8) => glidePath({ origin: { ...r[0], alt: DEMO_ROUTE.startAlt }, points: r.slice(1), ratio, safety: 150, ground: () => null });

test('Demoflug zeigt auf jedem Abschnitt alle vier Abweichungen', () => {
  const { arrivals } = path();
  const list = demoFixes(r, arrivals);
  for (let i = 1; i < r.length; i++) {
    const seen = new Set();
    for (const f of list) {
      const o = offset(r[i - 1], r[i], f);
      const a = arrivals[i - 1];
      if (o.t < 0.05 || o.t > 0.95 || Math.abs(o.side) > 700) continue;
      const up = f.alt - (a.start + (a.alt - a.start) * o.t);
      if (Math.abs(o.side) > 50 && Math.abs(up) > 20) seen.add(`${o.side < 0 ? 'links' : 'rechts'} ${up < 0 ? 'unter' : 'über'}`);
    }
    for (const k of ['links über', 'links unter', 'rechts über', 'rechts unter']) assert.ok(seen.has(k), `Abschnitt ${i}: ${k}`);
  }
});
test('Demoflug trifft jeden Wegpunkt, endet am Ziel auf Planhöhe, und die Zeit läuft vorwärts', () => {
  const { arrivals } = path();
  const list = demoFixes(r, arrivals);
  for (const p of r) assert.ok(list.some((f) => distance(f, p) < 1), p.name);
  assert.ok(Math.abs(list.at(-1).alt - arrivals.at(-1).alt) < 0.01);
  assert.ok(list.some((f) => f.alt === r[1].climbTo));
  for (let i = 1; i < list.length; i++) { const dt = list[i].t - list[i - 1].t; assert.ok(dt > 0 && dt <= 15.01, String(dt)); }
  assert.ok(list.length < 400);
});
test('Demoflug bleibt über dem Gelände', () => {
  assert.ok(demoFixes(r, path(3).arrivals, () => 900).every((f) => f.alt >= 900));
});
