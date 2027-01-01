import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { site } from '../tools/build-sites.mjs';

const at = (tags) => site({ lat: 47.123456, lon: 11.5, tags });
test('Art aus Merkmalen und Namen', () => {
  assert.deepEqual(at({ 'free_flying:site': 'takeoff', 'free_flying:site_orientation': 'SW S;se', name: 'A' }), [47.12346, 11.5, 'T', 'A', 'SW S SE', '', '']);
  assert.equal(at({ 'free_flying:site': 'takeoff;landing' })[2], 'TL');
  assert.equal(at({ name: 'Landeplatz Nord' })[2], 'L');
  assert.equal(at({ name: 'Drachenflieger Startplatz', access: 'private' })[5], 'p');
  assert.equal(at({ name: 'Flugschule' }), null);
});
test('Geschlossene Plätze, reine Drachenplätze und unsichere Links fallen weg', () => {
  assert.equal(at({ 'free_flying:site': 'takeoff', status: 'closed' }), null);
  assert.equal(at({ 'free_flying:site': 'takeoff', 'free_flying:paragliding': 'no' }), null);
  assert.equal(at({ 'free_flying:site': 'landing', website: 'javascript:alert(1)' })[6], '');
});
test('sites.json ist vollständig', async () => {
  const { sites, date } = JSON.parse(await readFile(new URL('../sites.json', import.meta.url), 'utf8'));
  assert.match(date, /^\d{4}-\d\d-\d\d$/);
  assert.ok(sites.length > 2000);
  assert.ok(sites.every((s) => s.length === 7 && Math.abs(s[0]) < 90 && /^(T|L|TL)$/.test(s[2])));
});
