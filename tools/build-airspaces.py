#!/usr/bin/env python3
"""Erzeugt airspaces.json aus den amtlichen und offenen Luftraumdaten.

Deutschland: DFS, https://aip.dfs.de/datasets (CC BY 4.0), AIXM 5.1
Österreich:  Austro Control, freier Geodatendienst (WFS, ohne Nutzungsbeschränkung)
Schweiz:     SHV/FSVL, https://airspace.shv-fsvl.ch/doc (GeoJSON-Schnittstelle)
Umrisse:     Natural Earth (gemeinfrei), für den Hinweis „hier keine Luftraumdaten“

Aufruf: python3 tools/build-airspaces.py          (läuft täglich in .github/workflows/luftraeume.yml)
Ohne neue Daten bleibt die Datei unverändert. Weicht die Anzahl je Land um mehr als 20 % von der
bisherigen ab, bricht das Skript ab; nach eigener Prüfung mit --neue-mengen übernehmen.

Jeder Eintrag: n Name, k Art, c Klasse, lo/hi Grenzen, t zeitweise aktiv (Text), v [von, bis], p Umriss [lat, lng, …] in 1e-5 Grad
Art: CTR Kontrollzone, CD Luftraum C/D, R Beschränkungsgebiet, Q Gefahren-/Militärgebiet, TMZ, RMZ
Grenze: {m: Meter über Meer, f: Flugfläche (Meter bei Standarddruck), g: Meter über Grund}; bei zweien gilt die höhere
"""
import concurrent.futures as cf
import datetime, json, math, pathlib, re, sys, urllib.request
import xml.etree.ElementTree as ET

FT, NM = 0.3048, 1852.0
TOP = 6000            # Lufträume, die erst darüber beginnen, sind für Gleitschirme ohne Belang
DFS = 'https://aip.dfs.de/datasets/rest/'
ACG = 'https://sdigeo-free.austrocontrol.at/geoserver/free/ows?service=WFS&version=2.0.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326&typeNames=free:'
SHV = 'https://airspace.shv-fsvl.ch/api/v2/geojson/airspaces'
NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson'
N = {'a': 'http://www.aixm.aero/schema/5.1.1', 'g': 'http://www.opengis.net/gml/3.2', 'x': 'http://www.w3.org/1999/xlink'}
G = '{http://www.opengis.net/gml/3.2}'


def get(url):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'gleitflug-build'}), timeout=90) as r:
                return r.read()
        except OSError:
            if attempt == 2:
                raise


def simplify(pts, tol):
    """Douglas-Peucker in Metern; pts [(lat, lng)], geschlossen ohne doppelten Endpunkt zurück"""
    if pts[0] != pts[-1]:
        pts = pts + [pts[0]]
    kx, ky = 111195 * math.cos(math.radians(pts[0][0])), 111195
    xy = [(q[1] * kx, q[0] * ky) for q in pts]
    far = max(range(len(xy)), key=lambda i: math.dist(xy[0], xy[i]))
    keep, todo = {0, far, len(xy) - 1}, [(0, far), (far, len(xy) - 1)]
    while todo:
        a, b = todo.pop()
        (ax, ay), (bx, by) = xy[a], xy[b]
        L = math.hypot(bx - ax, by - ay)
        best, at = tol, None
        for i in range(a + 1, b):
            x, y = xy[i]
            if L:
                t = max(0, min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L ** 2))
                d = math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay))
            else:
                d = math.hypot(x - ax, y - ay)
            if d > best:
                best, at = d, i
        if at is not None:
            keep.add(at)
            todo += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)][:-1]


def entry(out, name, kind, lo, hi, ring, cls='', temp='', valid=None):
    bottom = max((v for k, v in lo.items() if k != 'g'), default=0)
    if bottom >= TOP or not lo or not hi:
        return
    p = simplify(ring, 15)
    if len(p) < 3:
        return
    e = {'n': name.strip(), 'k': kind, 'lo': {k: round(v) for k, v in lo.items()}, 'hi': {k: round(v) for k, v in hi.items()}}
    if cls: e['c'] = cls
    if temp: e['t'] = temp
    if valid: e['v'] = valid
    e['p'] = [round(v * 1e5) for q in p for v in q]
    out.append(e)


def title(s):
    s = re.sub(r'\s+', ' ', s).strip().removesuffix('/ALPINE AREA').removesuffix('/GERMANY WITHOUT ALPINE AREA')
    s = re.sub(r'(?<=[A-Za-z]{3})(\d)', r' \1', s)
    for a, b in (('MUENCHEN', 'MÜNCHEN'), ('KOELN', 'KÖLN'), ('NUERNBERG', 'NÜRNBERG'), ('DUESSELDORF', 'DÜSSELDORF'), ('SAARBRUECKEN', 'SAARBRÜCKEN'), ('OEST', 'ÖST'), ('MUENSTER', 'MÜNSTER'), ('OSNABRUECK', 'OSNABRÜCK'), ('ZWEIBRUECKEN', 'ZWEIBRÜCKEN'), ('GRAFENWOEHR', 'GRAFENWÖHR')):
        s = s.replace(a, b)
    return re.sub(r"[A-Za-zÄÖÜäöüß]{3,}", lambda m: m.group(0).capitalize() if m.group(0) not in ('TMA', 'CTR', 'TMZ', 'RMZ') else m.group(0), s)


# ---------- Deutschland ----------
def arc(c, radius, a0, a1):
    kx, ky = 111195 * math.cos(math.radians(c[0])), 111195
    n = max(2, math.ceil(abs(a1 - a0) / 5))
    return [(c[0] + radius * math.cos(math.radians(a0 + (a1 - a0) * i / n)) / ky, c[1] + radius * math.sin(math.radians(a0 + (a1 - a0) * i / n)) / kx) for i in range(n + 1)]


def ring_of(vol):
    pts = []
    for seg in vol.find('.//g:segments', N):
        tag = seg.tag.replace(G, '')
        nums = [float(x) for e in seg if e.tag in (G + 'pos', G + 'posList') for x in e.text.split()]
        coords = list(zip(nums[::2], nums[1::2]))
        if tag in ('GeodesicString', 'LineStringSegment'):
            part = coords
        else:
            r = seg.find('g:radius', N)
            assert r.get('uom') == '[nmi_i]', r.get('uom')
            a0, a1 = (0, 360) if tag == 'CircleByCenterPoint' else (float(seg.findtext('g:startAngle', None, N)), float(seg.findtext('g:endAngle', None, N)))
            part = arc(coords[0], float(r.text) * NM, a0, a1)
        # Aufeinanderfolgende Stücke müssen zusammenpassen (sonst wäre die Bogenrichtung falsch gelesen)
        if pts and tag == 'ArcByCenterPoint' and math.dist(pts[-1], part[0]) > 0.02:
            raise ValueError(f'Bogen schließt nicht an: {pts[-1]} {part[0]}')
        pts += part
    return pts


def limit_de(vol, which):
    e = vol.find(f'a:{which}Limit', N)
    ref = vol.findtext(f'a:{which}LimitReference', '', N)
    v = float(e.text) * {'FL': 100 * FT, 'FT': FT, 'M': 1}[e.get('uom')]
    return {{'STD': 'f', 'MSL': 'm', 'SFC': 'g'}[ref]: v}


def germany():
    meta = json.loads(get(DFS))
    now = next(a for a in meta['Amdts'] if a['Amdt'] == 0)
    names = re.findall(r'ED_Airspace_StrokedBorders[^"]*\.xml', json.dumps(now))
    root = ET.fromstring(get(f'{DFS}0/{names[0]}'))
    until = root.find('.//a:AirspaceTimeSlice/g:validTime//g:endPosition', N).text[:10]
    spaces = {s.findtext('g:identifier', '', N): s for s in root.iter('{%s}Airspace' % N['a'])}
    kinds = {('CTR', ''): 'CTR', ('CTR_P', ''): 'CTR', ('CLASS', ''): 'CD', ('R', ''): 'R', ('OTHER:R_AMC', ''): 'R', ('OTHER:D_AMC', ''): 'Q', ('D_OTHER', ''): 'Q', ('RAS', 'TMZ'): 'TMZ', ('RAS', 'RMZ'): 'RMZ'}
    def field(s, f): return s.findtext(f'.//a:{f}', '', N) or ''
    def kind(s):
        k = kinds.get((field(s, 'type'), field(s, 'localType')))
        return None if k == 'CD' and field(s, 'classification') not in ('C', 'D') else k
    out = []
    for s in spaces.values():
        k = kind(s)
        if not k:
            continue
        cls = field(s, 'classification')
        ident, name = field(s, 'designator'), title(field(s, 'name'))
        if k in ('R', 'Q') and re.match(r'ED[RD]\d', ident):
            name = f'ED-{ident[2]} {ident[3:]} {name}'
        elif k in ('CTR', 'TMZ', 'RMZ') and not name.upper().startswith(k):
            name = f'{k} {name}'
        notes = ' '.join((n.text or '').strip() for n in s.iterfind('.//a:note', N))
        always = re.search(r'\bH24\b', notes) or (not re.search(r'\b(HX|NOTAM|TIMSH)\b', notes))
        temp = '' if always else 'auf Anforderung (HX)' if re.search(r'\bHX\b', notes) else 'nach NOTAM' if 'NOTAM' in notes and 'TIMSH' not in notes else 'zu festen Zeiten'
        for v in s.iterfind('.//a:AirspaceVolume', N):
            use = v
            if v.find('a:lowerLimit', N) is None:
                ref = v.find('.//a:theAirspace', N)
                other = spaces.get(ref.get('{%s}href' % N['x']).removeprefix('urn:uuid:')) if ref is not None else None
                # Teile, die selbst in der Liste stehen, nicht doppelt aufnehmen
                if other is None or kind(other):
                    continue
                use = next((w for w in other.iterfind('.//a:AirspaceVolume', N) if w.find('a:lowerLimit', N) is not None), None)
                if use is None:
                    print('  ohne Umriss:', name, field(other, 'designator'))
                    continue
            entry(out, name, k, limit_de(use, 'lower'), limit_de(use, 'upper'), ring_of(use), cls, temp)
    return out, {'from': now['AmdtNumeric'][:4] + '-' + now['AmdtNumeric'][4:6] + '-' + now['AmdtNumeric'][6:], 'until': until}


# ---------- Österreich ----------
def limit_at(p, which):
    v, unit, ref = (p.get(f'{which}_{x}') for x in ('value', 'unit', 'reference'))
    if v is None:
        return None
    return {{'STD': 'f', 'AMSL': 'm', 'AGL': 'g'}[ref]: v * {'FL': 100 * FT, 'FT': FT, 'M': 1}[unit]}


def rings(geometry):
    polys = [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']
    return [[(q[1], q[0]) for q in poly[0]] for poly in polys]


def austria():
    out = []
    for layer, kind in {'CTR': 'CTR', 'MCTR': 'CTR', 'MATZ': 'CD', 'TMA': 'CD', 'MTMA': 'CD', 'CTA': 'CD', 'R': 'R', 'D': 'Q', 'RAS-MTA': 'Q', 'TRA': 'Q', 'RAS-TMZ': 'TMZ', 'RAS-RMZ': 'RMZ'}.items():
        for f in json.loads(get(ACG + layer))['features']:
            p = f['properties']
            if layer == 'TRA' and p['control_type'] != 'MIL':
                continue  # Segelflug-, Gleitschirm- und Sprunggebiete sind keine Sperren
            name = title(p['name'])
            if re.match(r'LO[WX][A-Z]\b', p['name']): name = {'LOWI': 'Innsbruck', 'LOWS': 'Salzburg', 'LOWW': 'Wien', 'LOWL': 'Linz', 'LOWG': 'Graz', 'LOWK': 'Klagenfurt', 'LOXZ': 'Zeltweg', 'LOXT': 'Tulln', 'LOXN': 'Wiener Neustadt'}.get(p['name'][:4], p['name'][:4]) + ' ' + title(p['name'][4:]).strip()
            name = re.sub(r'^(CTR|TMA) ', '', name)
            prefix = {'CTR': 'CTR', 'MCTR': 'CTR', 'MATZ': 'MATZ', 'TMA': 'TMA', 'MTMA': 'TMA', 'CTA': 'CTA', 'RAS-TMZ': 'TMZ', 'RAS-RMZ': 'RMZ', 'RAS-MTA': 'MTA', 'TRA': 'TRA'}.get(layer)
            num = re.match(r'LO([RD])(\w+)', p['designator'] or '')
            name = f'LO-{num[1]} {num[2]} {name}' if layer in ('R', 'D') and num else f'{prefix} {name}' if prefix else name
            hours = f"{p['working_hours'] or ''}"
            hx = 'HX' in f"{p['remark'] or ''} {p['working_hours_remark'] or ''}"
            temp = 'nach NOTAM' if 'NOTAM' in hours else 'auf Anforderung (HX)' if hx else '' if not hours or 'H24' in hours else 'zu festen Zeiten'
            floor = limit_at(p, 'minimum_limit') or {}
            bands = [('', limit_at(p, 'lower_limit'), limit_at(p, 'upper_limit'))]
            if p.get('class_1'):
                bands = [(p[f'class_{i}'], limit_at(p, f'class_{i}_lower_limit') or bands[0][1], limit_at(p, f'class_{i}_upper_limit') or bands[0][2]) for i in (1, 2, 3) if p.get(f'class_{i}')]
            for cls, lo, hi in bands:
                if kind == 'CD' and cls not in ('C', 'D'):
                    continue
                for ring in rings(f['geometry']):
                    entry(out, name, kind, {**floor, **lo} if 'g' not in lo else lo, hi, ring, cls if kind in ('CD', 'CTR') else '', temp)
    return out


# ---------- Schweiz ----------
def limit_ch(s):
    out = {}
    for a in (s.get('Metric') or s['Imperial']).values():
        unit, ref = a['Type'].split(' ') if a['Type'] != 'FL' else ('FL', 'STD')
        out[{'STD': 'f', 'QNH': 'm', 'AGL': 'g'}[ref]] = a['Altitude'] * {'FL': 100 * FT, 'ft': FT, 'm': 1}[unit]
    return out


def switzerland():
    out = []
    today = datetime.date.today().isoformat()
    for f in json.loads(get(SHV))['features']:
        p = f['properties']
        kind = {'CTR': 'CTR', 'TMA': 'CD', 'CTA': 'CD', 'AWY': 'CD', 'R': 'R', 'Q': 'Q', 'RMZ': 'RMZ', 'FIZ': 'RMZ'}.get(p['ASType'])
        if not kind or p['InactiveByAgreement'] or p['Informational']:
            continue
        valid = [[v.get('ValidFrom') or '', v.get('ValidTo') or ''] for v in p.get('Validity') or []]
        if valid and all(b and b < today for _, b in valid):
            continue
        name = re.sub(r'^LS-?([RD])', r'LS-\1 ', p['Name'])
        temp = 'nach DABS' if p['DABS'] else 'auf Anforderung (HX)' if p['HX'] else ''
        for ring in rings(f['geometry']):
            entry(out, re.sub(r'\s+', ' ', name), kind, limit_ch(p['Lower']), limit_ch(p['Upper']), ring, p.get('ASClass') or '', temp, valid or None)
    return out


def cover():
    out = []
    for f in json.loads(get(NE))['features']:
        if f['properties']['ADM0_A3'] in ('DEU', 'AUT', 'CHE', 'LIE'):
            for ring in rings(f['geometry']):
                p = simplify(ring, 400)
                if len(p) > 8:
                    out.append([round(v * 1e5) for q in p for v in q])
    return out


with cf.ThreadPoolExecutor(4) as pool:
    de, at, ch, area = (pool.submit(f) for f in (germany, austria, switzerland, cover))
    (german, span), austrian, swiss, area = de.result(), at.result(), ch.result(), area.result()
target = pathlib.Path(__file__).resolve().parent.parent / 'airspaces.json'
old = json.loads(target.read_text(encoding='utf-8')) if target.exists() else {}
today = datetime.date.today().isoformat()
count = {'Deutschland': len(german), 'Österreich': len(austrian), 'Schweiz': len(swiss)}
errors = []
for label, n in count.items():
    before = old.get('count', {}).get(label)
    print(label, n, f'(bisher {before})')
    if n <= 50:
        errors.append(f'{label}: nur {n} Lufträume')
    elif before and abs(n - before) > 0.2 * before and '--neue-mengen' not in sys.argv:
        errors.append(f'{label}: {n} statt bisher {before} Lufträume')
if not span['from'] < span['until'] or span['until'] < today:
    errors.append(f'Daten sind abgelaufen: {span}')
if span['from'] < old.get('from', ''):
    errors.append(f"Daten sind älter als die vorhandenen: {span['from']} statt {old['from']}")
if errors:
    sys.exit('Abbruch, airspaces.json bleibt unverändert:\n' + '\n'.join(errors))

data = {**span, 'built': today, 'count': count, 'cover': area, 'list': german + austrian + swiss}
if {**data, 'built': ''} == {**old, 'built': ''}:
    print('Keine neuen Daten, airspaces.json bleibt unverändert')
else:
    target.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(span, len(data['list']), 'Lufträume,', target.stat().st_size // 1024, 'KB')
