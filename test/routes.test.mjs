import test from 'node:test';
import assert from 'node:assert/strict';
import { clean, fileName, freeName, fromGpx, sameRoute, toGpx } from '../routes.js';

const route = { name: 'Föhn & <Süd> "Tour"', startAlt: 1555, ratio: 8.5, points: [
  { lat: 47.67, lng: 11.52, name: 'Brauneck' }, { lat: 47.6, lng: 11.6, name: '', climbTo: 1800, auto: true }, { lat: 47.61, lng: 11.7, name: 'A&B', climbTo: 2100 }, { lat: 47.7, lng: 11.8, name: '' }] };

test('Sichern und Importieren: alles kommt unverändert zurück', () => {
  const back = fromGpx(toGpx(route));
  assert.equal(back.name, route.name);
  assert.ok(sameRoute(back, clean(route)));
  assert.equal(back.points[1].auto, true);
  assert.equal(back.points[2].auto, undefined);
});
test('Auf der Karte getippte Punkte mit vielen Nachkommastellen gelten nach dem Import als gleich', () => {
  const tapped = clean({ name: '', points: [{ lat: 47.123456789, lng: 11.987654321, name: '' }, { lat: -0.00000012, lng: 11, name: '' }] });
  assert.ok(sameRoute(fromGpx(toGpx(tapped)), tapped));
});
test('Ohne eigene Starthöhe und Gleitzahl bleiben beide leer', () => {
  const back = fromGpx(toGpx({ name: '', points: route.points }));
  assert.deepEqual([back.startAlt, back.ratio], [null, null]);
});
test('GPX aus anderen Programmen: Route vor Wegpunkten, CDATA, Kommentare, Namensraum', () => {
  const r = fromGpx(`<?xml version="1.0"?><g:gpx xmlns:g="x"><g:metadata><g:name>Datei</g:name></g:metadata><g:wpt lat="1" lon="1"/>
    <!-- <g:rte><g:rtept lat="9" lon="9"/></g:rte> --><g:rte><g:rtept lon='11.5' lat='47.5'><g:ele>900</g:ele><g:name><![CDATA[A & B]]></g:name></g:rtept><g:rtept lat="47.6" lon="11.6"/></g:rte></g:gpx>`);
  assert.equal(r.name, 'Datei');
  assert.deepEqual(r.points, [{ lat: 47.5, lng: 11.5, name: 'A & B' }, { lat: 47.6, lng: 11.6, name: '' }]);
  assert.equal(fromGpx('<gpx><wpt lat="47" lon="11"><name>W&#xFC;</name></wpt><wpt lat="47.1" lon="11"></wpt></gpx>').points[0].name, 'Wü');
});
test('Unbrauchbare Dateien werden mit verständlichem Text abgelehnt', () => {
  assert.throws(() => fromGpx('{"a":1}'), /keine GPX-Datei/);
  assert.throws(() => fromGpx('<gpx></gpx>'), /keine Wegpunkte/);
  assert.throws(() => fromGpx('<gpx><trk><trkseg><trkpt lat="47" lon="11"/></trkseg></trk></gpx>'), /nur einen geflogenen Track/);
  assert.throws(() => fromGpx('<gpx><wpt lat="abc" lon="11"/></gpx>'), /ungültige Koordinaten/);
  assert.throws(() => fromGpx('<gpx><wpt lon="11"/></gpx>'), /ungültige Koordinaten/);
  assert.throws(() => fromGpx(`<gpx>${'<wpt lat="47" lon="11"/>'.repeat(301)}</gpx>`), /301 Punkte/);
});
test('Namen: frei und als Dateiname erlaubt', () => {
  assert.equal(freeName('Tour', ['Tour', 'Tour (2)']), 'Tour (3)');
  assert.equal(fileName('Brauneck/Wallberg: 1'), 'Brauneck-Wallberg- 1.gpx');
  assert.equal(fileName(' ..'), 'Route.gpx');
});
