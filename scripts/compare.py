"""Check the page's numbers against ECMWF's eccodes, for the run in site/data/.
Downloads the hourly rain itself, and reads the tiles as the page does.
  python scripts/compare.py [folder for the downloads]"""
import gzip, json, os, struct, sys, urllib.request as R
from concurrent.futures import ThreadPoolExecutor
import eccodes as e, numpy as np
site = os.path.join(os.path.dirname(__file__), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json')))
run, n, nx, ny = info['run'], info['hours'], info['grid']['nx'], info['grid']['ny']
tmp = os.path.join(sys.argv[1] if len(sys.argv) > 1 else 'grib', run); os.makedirs(tmp, exist_ok=True)
PLACES = {'San Diego': (32.72, -117.16), 'Palomar Mountain': (33.356, -116.865), 'Big Bear Lake': (34.244, -116.911), 'Los Angeles': (34.05, -118.24),
          'Mount Whitney': (36.578, -118.292), 'Seattle': (47.61, -122.33), 'Miami': (25.76, -80.19), 'Bangor': (44.80, -68.77)}
def fetch(h):
    p = os.path.join(tmp, f'{h}.grb')
    if not os.path.exists(p):
        u = f'https://noaa-rrfs-ops-pds.s3.amazonaws.com/rrfs.{run[:8]}/{run[8:]}/rrfs.t{run[8:]}z.2dfld.3km.f{h:03d}.conus.grib2'
        rows = [l.split(':') for l in R.urlopen(u + '.idx', timeout=60).read().decode().splitlines()]
        k = next(k for k, r in enumerate(rows) if r[3] == 'APCP' and r[5] == f'{h-1}-{h} hour acc fcst')
        b = R.urlopen(R.Request(u, headers={'Range': f'bytes={rows[k][1]}-{int(rows[k+1][1])-1}'}), timeout=60).read()
        open(p, 'wb').write(b)
    return p
with ThreadPoolExecutor(4) as pool: files = list(pool.map(fetch, range(1, n + 1)))
at, ref = {}, {k: [] for k in PLACES}
for h, p in enumerate(files, 1):
    with open(p, 'rb') as f: g = e.codes_grib_new_from_file(f)
    assert e.codes_get(g, 'stepRange') in (f'{h-1}-{h}',), e.codes_get(g, 'stepRange')
    if not at:
        la, lo = np.radians(e.codes_get_array(g, 'latitudes')), np.radians(e.codes_get_array(g, 'longitudes'))
        for k, (a, o) in PLACES.items():  # great-circle distance to every point
            a, o = np.radians(a), np.radians(o)
            at[k] = int(np.argmin(np.sin((la - a) / 2) ** 2 + np.cos(a) * np.cos(la) * np.sin((lo - o) / 2) ** 2))
    v = e.codes_get_values(g); e.codes_release(g)
    for k in PLACES: ref[k].append(v[at[k]])
bad = 0
for k in PLACES:
    j, i = divmod(at[k], nx); tx, ty = i // 50, j // 50; w, t = min(50, nx - tx * 50), min(50, ny - ty * 50)
    a = np.frombuffer(gzip.decompress(open(os.path.join(site, info['folder'], f'{tx}-{ty}.bin'), 'rb').read()), '<u2').reshape(2, n, t, w)[0, :, j - ty * 50, i - tx * 50] / 64
    d = np.abs(a - np.array(ref[k])).max(); bad += d > 0
    print(f'{k:17s} total {a.sum():7.2f} mm  largest hour {a.max():6.2f}  largest difference {d:.4f}')
json.dump({k: list(map(float, v)) for k, v in ref.items()}, open(os.path.join(tmp, 'eccodes.json'), 'w'))
sys.exit(bad > 0)
