"""Check the snow in site/data/ against ECMWF's eccodes, at every point of the map for some of the hours.
Downloads NOAA's files itself and works the snow out again from its definition in the README.
  python scripts/compare_snow.py [forecast | said | fell]   (all three without a name)"""
import gzip, json, os, sys, urllib.request as R
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Lock
import eccodes as e, numpy as np
turn = Lock()  # eccodes is not made for several threads at once
site = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json')))
nx, ny = info['grid']['nx'], info['grid']['ny']; at = lambda s: datetime.strptime(s[:13], '%Y-%m-%dT%H')
end, start = at(info['past']['end']), at(info['start'])
def values(b, valid=None):
    with turn:
        g = e.codes_new_from_message(b)
        if valid: assert datetime.strptime(f"{e.codes_get(g, 'validityDate')}{e.codes_get(g, 'validityTime'):04d}", '%Y%m%d%H%M') == valid
        v = e.codes_get_values(g); xy = (e.codes_get_array(g, 'latitudes'), e.codes_get_array(g, 'longitudes')) if valid else None; e.codes_release(g); return v, xy
def rrfs(run, h, *names):
    u = f'https://noaa-rrfs-ops-pds.s3.amazonaws.com/rrfs.{run:%Y%m%d}/{run:%H}/rrfs.t{run:%H}z.2dfld.3km.f{h:03d}.conus.grib2'; out = []
    rows = [l.split(':') for l in R.urlopen(u + '.idx', timeout=60).read().decode().splitlines()]
    for name in names:
        want = ('TMP', '2 m above ground', f'{h} hour fcst') if name == 'TMP' else (name, 'surface', f'{h-1}-{h} hour acc fcst')
        j = next(j for j, r in enumerate(rows) if tuple(r[3:6]) == want)
        out.append(values(R.urlopen(R.Request(u, headers={'Range': f'bytes={rows[j][1]}-{int(rows[j+1][1])-1}'}), timeout=60).read(), run + timedelta(hours=h)))
    return out
def before(t, lead): return next(s for s in (t - timedelta(hours=q) for q in range(lead, lead + 6)) if s.hour % 6 == 0)
half_up = lambda x: np.floor(x + .5)
def page(s, hours):
    """Rain and snow of some hours, put together from all the tiles, in steps of 1/64 mm."""
    n = s['hours']; out = np.zeros((2, len(hours), ny, nx), 'u2')
    for ty in range(0, ny, 50):
        for tx in range(0, nx, 50):
            w, h = min(50, nx - tx), min(50, ny - ty)
            with open(os.path.join(site, s['folder'], f'{tx // 50}-{ty // 50}.bin'), 'rb') as f: v = np.frombuffer(gzip.decompress(f.read()), '<u2').reshape(2, n, h, w)
            out[:, :, ty:ty + h, tx:tx + w] = v[:, hours]
    return out.reshape(2, len(hours), -1)
def model(run, h):
    (rain, _), (snow, _) = rrfs(run, h, 'APCP', 'TSNOWP'); return np.minimum(half_up(snow * 64), half_up(rain * 64))
def forecast(k): return model(start, k + 1)
def said(k): t = end - timedelta(hours=71 - k); run = before(t, 25); return model(run, int((t - run).total_seconds() // 3600))
def fell(k):
    t = end - timedelta(hours=71 - k); run = before(t, 4); (cold, (la, lo)), = rrfs(run, int((t - run).total_seconds() // 3600), 'TMP')
    y, x = np.floor((54.995 - la) / .01 + .5).astype(int), np.floor(((lo + 180) % 360 - 180 + 129.995) / .01 + .5).astype(int); inside = (y > 0) & (x > 0) & (y < 3499) & (x < 6999)
    wet = np.zeros(len(la)); white = np.zeros(len(la))
    for m in (8, 22, 38, 52):
        s = t - timedelta(minutes=60 - m); b = gzip.decompress(R.urlopen(f'https://noaa-mrms-pds.s3.amazonaws.com/CONUS/PrecipFlag_00.00/{s:%Y%m%d}/MRMS_PrecipFlag_00.00_{s:%Y%m%d-%H%M}00.grib2.gz', timeout=60).read())
        v = np.rint(values(b)[0].reshape(3500, 7000)).astype(int)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1): c = v[y[inside] + dy, x[inside] + dx]; wet[inside] += c > 0; white[inside] += c == 3
    return np.where(wet > 0, half_up(white / np.maximum(wet, 1) * 200) / 200, cold <= 273.6501)  # the share of snow; the page has the temperature in single precision
def check(name):
    s, one, hours = {'forecast': (info, forecast, range(2, 84, 9)), 'said': (info['was'], said, range(3, 72, 10)), 'fell': (info['past'], fell, range(5, 72, 11))}[name]; hours = list(hours)
    with ThreadPoolExecutor(3) as pool: got = pool.submit(page, s, hours); want = list(pool.map(one, hours))
    rain, snow = got.result(); bad = 0
    for q, k in enumerate(hours):
        r, w = rain[q].astype(float), snow[q].astype(float); known = r < 65535
        x = half_up(r * want[q]) if name == 'fell' else want[q]
        assert (w[known] < 65535).all() and (w[known] <= r[known]).all(), 'snow missing, or more than all rain'
        # A few points lie on the edge between two radar cells, where rounding decides
        d = np.abs(w - x)[known]; off = int((d > 0).sum()); bad += off if name != 'fell' or off > 5 else 0
        print(f'{name:9s} hour {k:2d}: {known.sum()} points, {(w[known] > 0).sum():7d} with snow, {w[known].sum() / max(1, r[known].sum()) * 100:4.1f}% of the rain; {off} differ, largest {d.max() / 64:.4f} mm', flush=True)
    return bad
if __name__ == '__main__':
    bad = sum(check(n) for n in (sys.argv[1:] or ['forecast', 'said', 'fell'])); print('wrong:', bad); sys.exit(int(bad > 0))
