#!/usr/bin/env python3
"""Erzeugt wind-stations.json: Stationen von DWD (über Bright Sky) und GeoSphere Austria, die Wind messen.
Aufruf: python3 tools/build-wind-stations.py   (rund 1600 kleine Abrufe, etwa eine Minute)"""
import concurrent.futures, datetime as dt, json, os, re, time, urllib.error, urllib.request

SKY = 'https://api.brightsky.dev/'
GEO = 'https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min'
# Stationen des Lawinenwarndienstes Bayern im DWD-Netz: lesbare Namen
NAMES = {'PUERSCHLING': 'Pürschling', 'KUEHROINT': 'Kühroint', 'FUNTENSEETAUERN': 'Funtenseetauern', 'TEGELBERGBAHN': 'Tegelberg',
         'HERZOGSTANDBAHN': 'Herzogstand', 'HOCHGRATBAHN': 'Hochgrat', 'KANZELWAND': 'Fellhorn/Kanzelwand', 'WARTSTEINKOPF': 'Reiteralpe Wartsteinkopf'}

def get(url, tries=3):
    for i in range(tries):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'gleitflug-build'}), timeout=25))
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
        except OSError: pass
        time.sleep(2 + 2 * i)
    raise SystemExit(f'Kein Ergebnis: {url}')

now = dt.datetime.now(dt.timezone.utc)
since, until = (now - dt.timedelta(hours=8)).strftime('%Y-%m-%dT%H:00Z'), now.strftime('%Y-%m-%dT%H:%MZ')
fresh = (now - dt.timedelta(hours=4)).isoformat()
sources = [s for s in get(SKY + 'sources?lat=51.0&lon=10.4&max_dist=480000')['sources'] if (s['last_record'] or '') >= fresh]
candidates = [('s', s) for s in sources if s['observation_type'] == 'synop' and s['dwd_station_id']]
candidates += [('w', s) for s in sources if s['observation_type'] == 'current' and (s['wmo_station_id'] or '').startswith('Z9')]

def measures_wind(item):
    kind, s = item
    path, key = ('synop', 'wind_speed_10') if kind == 's' else ('weather', 'wind_speed')
    rows = (get(f"{SKY}{path}?source_id={s['id']}&date={since}&last_date={until}") or {}).get('weather', [])
    return any(r.get(key) is not None for r in rows)

def nice(name):
    name = re.sub(r' \([^)]*$', '', name)  # auf 20 Zeichen gekappte Klammern
    return NAMES.get(name) or (name.title() if name.isupper() else name).replace('Muenchen', 'München').replace('peissenberg', 'peißenberg')

with concurrent.futures.ThreadPoolExecutor(8) as pool:
    wind = [c for c, ok in zip(candidates, pool.map(measures_wind, candidates)) if ok]
dwd = sorted([kind, s['dwd_station_id'] if kind == 's' else s['wmo_station_id'], nice(s['station_name']), round(s['lat'], 4), round(s['lon'], 4), round(s['height'])] for kind, s in wind)

meta = [s for s in get(GEO + '/metadata')['stations'] if s['is_active']]
values = get(f"{GEO}?parameters=FFAM&station_ids={','.join(s['id'] for s in meta)}")['features']
ok = {f['properties']['station'] for f in values if f['properties']['parameters']['FFAM']['data'][-1] is not None}
geo = sorted([s['id'], s['name'].title(), round(s['lat'], 4), round(s['lon'], 4), round(s['altitude'])] for s in meta if s['id'] in ok)
if len(dwd) < 200 or len(geo) < 150: raise SystemExit(f'Zu wenige Stationen: {len(dwd)} DWD, {len(geo)} GeoSphere')
lines = lambda rows: '[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False) for r in rows) + '\n]'
with open(os.path.join(os.path.dirname(__file__), '..', 'wind-stations.json'), 'w') as f:
    f.write(f'{{"date":"{now.date()}","dwd":{lines(dwd)},"geosphere":{lines(geo)}}}\n')
print(len(dwd), 'DWD, davon Lawinenwarndienst Bayern', sum(r[0] == 'w' for r in dwd), '|', len(geo), 'GeoSphere')
