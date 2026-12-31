"""Check the measured rain in site/data/ against ECMWF's eccodes, for every sixth hour.
Downloads the MRMS files itself and takes the mean of the 3 x 3 cells around the forecast's grid point."""
import gzip, json, os, sys, urllib.request as R, urllib.error
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Lock
import eccodes as e, numpy as np
turn = Lock()  # eccodes is not made for several threads at once
site = os.path.join(os.path.dirname(__file__), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json')))
past, g0 = info['past'], info['grid']; end = datetime.strptime(past['end'][:13], '%Y-%m-%dT%H')
PLACES = {'San Diego': (32.72, -117.16), 'Palomar Mountain': (33.356, -116.865), 'Big Bear Lake': (34.244, -116.911), 'Los Angeles': (34.05, -118.24), 'Mount Whitney': (36.578, -118.292), 'Seattle': (47.61, -122.33), 'Miami': (25.76, -80.19), 'Bangor': (44.80, -68.77), 'Pacific, 500 km out': (31.0, -123.0)}
# The forecast's grid points, from eccodes too
with open(os.path.join(os.path.dirname(__file__), '..', 'test', 'fixtures', 'rrfs-2026123112-h001.grb2'), 'rb') as f: g = e.codes_grib_new_from_file(f)
la, lo = e.codes_get_array(g, 'latitudes'), (e.codes_get_array(g, 'longitudes') + 180) % 360 - 180
at = {k: int(np.argmin((la - a) ** 2 + ((lo - o) * np.cos(np.radians(a))) ** 2)) for k, (a, o) in PLACES.items()}
def one(k):
    t = end - timedelta(hours=past['hours'] - 1 - k); out = {}
    for p in (2, 1):
        n = f'MultiSensor_QPE_01H_Pass{p}_00.00'
        try: b = gzip.decompress(R.urlopen(f'https://noaa-mrms-pds.s3.amazonaws.com/CONUS/{n}/{t:%Y%m%d}/MRMS_{n}_{t:%Y%m%d-%H}0000.grib2.gz', timeout=60).read()); break
        except urllib.error.HTTPError: b = None
    with turn: m = e.codes_new_from_message(b); v = e.codes_get_values(m).reshape(3500, 7000); e.codes_release(m)
    for name, i in at.items():
        y, x = int(np.floor((54.995 - la[i]) / .01 + .5)), int(np.floor((lo[i] + 129.995) / .01 + .5)); c = v[y-1:y+2, x-1:x+2]; c = c[c >= 0]
        out[name] = c.mean() if len(c) else None
    return k, out
hours = list(range(5, past['hours'], 6)); tiles, worst = {}, 0
with ThreadPoolExecutor(3) as pool: ref = dict(pool.map(one, hours))
for name, i in at.items():
    j, x = divmod(i, g0['nx']); tx, ty = x // 50, j // 50; w, h = min(50, g0['nx'] - tx * 50), min(50, g0['ny'] - ty * 50)
    a = np.frombuffer(gzip.decompress(open(os.path.join(site, past['folder'], f'{tx}-{ty}.bin'), 'rb').read()), '<u2').reshape(2, past['hours'], h, w)[0, :, j - ty * 50, x - tx * 50]
    got = [None if a[k] == 65535 else a[k] / 64 for k in hours]; want = [ref[k][name] for k in hours]
    assert [q is None for q in got] == [q is None for q in want], name
    d = max([abs(p - q) for p, q in zip(got, want) if p is not None] or [0]); worst = max(worst, d); ok = a[a < 65535]
    print(f'{name:20s} 72 h total {ok.sum() / 64:7.2f} mm, {(a == 65535).sum():2d} h missing; checked {len(hours)} h, wettest {max([q for q in want if q is not None] or [0]):5.2f}, largest difference {d:.4f}')
print('ready-made check: worst', round(worst, 4), 'mm; rounding allows 0.0078'); sys.exit(int(worst > 0.0085))
