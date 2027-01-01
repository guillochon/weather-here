"""Check the tiles of temperature and wind in site/data/ against ECMWF's eccodes, at every point of the map, for some hours.
Works out where the wind comes from with the latitudes and longitudes that eccodes gives, not with the page's own map projection."""
import gzip, json, os, sys, urllib.request as R
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
import eccodes as e, numpy as np
turn = Lock()  # eccodes is not made for several threads at once
site = os.path.join(os.path.dirname(__file__), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json'))); nx, ny = info['grid']['nx'], info['grid']['ny']
HOURS = [1, 13, 48, 84]; FIELDS = {'temperature': ('TMP', '2 m above ground'), 'gust': ('GUST', 'surface'), 'u': ('UGRD', '10 m above ground'), 'v': ('VGRD', '10 m above ground')}
def noaa(job):
    h, name = job; run = info['temperature']['run']; u = f'https://noaa-rrfs-ops-pds.s3.amazonaws.com/rrfs.{run[:8]}/{run[8:]}/rrfs.t{run[8:]}z.2dfld.3km.f{h:03d}.conus.grib2'
    rows = [l.split(':') for l in R.urlopen(u + '.idx', timeout=60).read().decode().splitlines()]
    j = next(j for j, r in enumerate(rows) if (r[3], r[4]) == FIELDS[name] and r[5] == f'{h} hour fcst')
    b = R.urlopen(R.Request(u, headers={'Range': f'bytes={rows[j][1]}-{int(rows[j+1][1])-1}'}), timeout=60).read()
    with turn:
        g = e.codes_new_from_message(b); assert e.codes_get(g, 'step') == h and (name in ('temperature', 'gust') or e.codes_get(g, 'uvRelativeToGrid') == 1)
        v = e.codes_get_values(g).reshape(ny, nx); at = (e.codes_get_array(g, 'latitudes').reshape(ny, nx), e.codes_get_array(g, 'longitudes').reshape(ny, nx)) if job == (1, 'temperature') else None
        e.codes_release(g); return job, v, at
def tiles(name, slots):
    out = np.zeros((len(slots), ny, nx), np.int32); n = info[name]['hours'] * (3 if name == 'wind' else 1)
    for ty in range(-(-ny // 50)):
        for tx in range(-(-nx // 50)):
            w, h = min(50, nx - tx * 50), min(50, ny - ty * 50); b = gzip.decompress(open(os.path.join(site, info[name]['folder'], f'{tx}-{ty}.bin'), 'rb').read())
            first = np.frombuffer(b, '<i2', n); d = np.frombuffer(b, 'i1', offset=2 * n).reshape(n, h, w)[slots].astype(np.int32); assert len(b) == n * (2 + w * h)
            d[:, 0, 0] = first[slots]; d[:, :, 0] = np.cumsum(d[:, :, 0], axis=1); out[:, ty * 50:ty * 50 + h, tx * 50:tx * 50 + w] = np.cumsum(d, axis=2)
    return out
with ThreadPoolExecutor(4) as pool: got = list(pool.map(noaa, [(h, f) for h in HOURS for f in FIELDS]))
value = {j: v for j, v, _ in got}; la, lo = next(a for _, _, a in got if a)
# The direction on the ground of a step along a row, from the neighbours' places
dlo = np.radians(np.gradient(np.unwrap(lo, period=360, axis=1), axis=1)) * np.cos(np.radians(la)); dla = np.radians(np.gradient(la, axis=1)); angle = np.arctan2(dla, dlo)
warm = tiles('temperature', [h - 1 for h in HOURS]) * 0.25; n = info['wind']['hours']; wind = tiles('wind', [q * n + h - 1 for q in range(3) for h in HOURS]); bad = 0
for k, h in enumerate(HOURS):
    dt = np.abs(warm[k] - (value[h, 'temperature'] - 273.15)).max(); u, v = value[h, 'u'], value[h, 'v']; s = np.hypot(u, v)
    gust, speed, sector = (wind[q * len(HOURS) + k] for q in range(3))
    ds = np.abs(speed * 0.5 - s).max(); dg = np.abs(gust * 0.5 - np.maximum(value[h, 'gust'], speed * 0.5))[value[h, 'gust'] > speed * 0.5].max()
    east, north = u * np.cos(angle) - v * np.sin(angle), u * np.sin(angle) + v * np.cos(angle); true = np.degrees(np.arctan2(-east, -north)) % 360
    off = np.abs((sector * 22.5 - true + 180) % 360 - 180)[s > 0.2].max()
    ok = dt <= 0.126 and ds <= 0.251 and dg <= 0.251 and off <= 11.4; bad += not ok
    print(f'hour {h:2d}: largest difference {dt:.3f} C (allowed 0.125), wind {ds:.3f} and gusts {dg:.3f} m/s (0.25), direction {off:.2f} degrees (11.25); {nx * ny} points {"ok" if ok else "WRONG"}')
sys.exit(bad)
