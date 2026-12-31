"""Check the day-ahead forecasts in site/data/ against ECMWF's eccodes, for every fifth hour, so that all six lead times are among them.
Downloads the old forecasts itself; the run is worked out here from its definition, not taken from the page."""
import gzip, json, os, sys, urllib.request as R
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Lock
import eccodes as e, numpy as np
turn = Lock()  # eccodes is not made for several threads at once
site = os.path.join(os.path.dirname(__file__), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json')))
was, nx, ny = info['was'], info['grid']['nx'], info['grid']['ny']; end = datetime.strptime(info['past']['end'][:13], '%Y-%m-%dT%H')
PLACES = {'San Diego': (32.72, -117.16), 'Palomar Mountain': (33.356, -116.865), 'Los Angeles': (34.05, -118.24), 'Mount Whitney': (36.578, -118.292), 'Seattle': (47.61, -122.33), 'Miami': (25.76, -80.19), 'Bangor': (44.80, -68.77)}
def one(k):
    t = end - timedelta(hours=was['hours'] - 1 - k)  # the end of the hour
    run = next(s for s in (t - timedelta(hours=q) for q in range(25, 31)) if s.hour % 6 == 0); h = int((t - run).total_seconds() // 3600)
    u = f'https://noaa-rrfs-ops-pds.s3.amazonaws.com/rrfs.{run:%Y%m%d}/{run:%H}/rrfs.t{run:%H}z.2dfld.3km.f{h:03d}.conus.grib2'
    rows = [l.split(':') for l in R.urlopen(u + '.idx', timeout=60).read().decode().splitlines()]
    j = next(j for j, r in enumerate(rows) if r[3] == 'APCP' and r[5] == f'{h-1}-{h} hour acc fcst')
    b = R.urlopen(R.Request(u, headers={'Range': f'bytes={rows[j][1]}-{int(rows[j+1][1])-1}'}), timeout=60).read()
    with turn:
        g = e.codes_new_from_message(b)
        valid = datetime.strptime(f"{e.codes_get(g, 'validityDate')}{e.codes_get(g, 'validityTime'):04d}", '%Y%m%d%H%M'); assert valid == t, (valid, t)
        return k, h, e.codes_get_values(g), (e.codes_get_array(g, 'latitudes'), e.codes_get_array(g, 'longitudes')) if k == hours[0] else None
hours = sorted({*range(0, was['hours'], 5), was['hours'] - 1})
with ThreadPoolExecutor(3) as pool: got = list(pool.map(one, hours))
la, lo = got[0][3]; lo = (lo + 180) % 360 - 180; worst = 0
for name, (a, o) in PLACES.items():
    i = int(np.argmin((la - a) ** 2 + ((lo - o) * np.cos(np.radians(a))) ** 2)); j, x = divmod(i, nx); tx, ty = x // 50, j // 50; w, h = min(50, nx - tx * 50), min(50, ny - ty * 50)
    v = np.frombuffer(gzip.decompress(open(os.path.join(site, was['folder'], f'{tx}-{ty}.bin'), 'rb').read()), '<u2').reshape(2, was['hours'], h, w)[0, :, j - ty * 50, x - tx * 50] / 64
    d = max(abs(v[k] - val[i]) for k, _, val, _ in got); worst = max(worst, d)
    print(f'{name:18s} 72 h total {v.sum():7.2f} mm; checked {len(got)} h, wettest {max(val[i] for _, _, val, _ in got):5.2f}, largest difference {d:.4f}')
print('leads used:', sorted({h for _, h, _, _ in got}), 'worst', worst); sys.exit(int(worst > 0))
