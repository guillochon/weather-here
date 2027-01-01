"""Check the past temperature and wind in site/data/ (RTMA's estimates, and the day-ahead forecasts) against ECMWF's eccodes,
for some hours at 400 points. The nearest RTMA point is looked for among all its latitudes and longitudes, and the turn to
true north comes from those too, not from the page's own map projection."""
import gzip, json, os, sys, urllib.request as R
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Lock
import eccodes as e, numpy as np
turn = Lock()  # eccodes is not made for several threads at once
site = os.path.join(os.path.dirname(__file__), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json'))); nx, ny = info['grid']['nx'], info['grid']['ny']
past = info['temperature']['past']; N = past['hours']; end = datetime.strptime(past['end'][:13], '%Y-%m-%dT%H'); HOURS = [0, 31, 58, N - 1]
NAMES = {'temperature': 'TMP', 'gust': 'GUST', 'u': 'UGRD', 'v': 'VGRD'}
def read(job):
    kind, k, name = job; t = end - timedelta(hours=N - 1 - k)
    if kind == 'past': u, when = f'https://noaa-rtma-pds.s3.amazonaws.com/rtma2p5.{t:%Y%m%d}/rtma2p5.t{t:%H}z.2dvaranl_ndfd.grb2_wexp', 'anl'
    else:
        run = next(s for s in (t - timedelta(hours=q) for q in range(25, 31)) if s.hour % 6 == 0); h = int((t - run).total_seconds() // 3600)
        u, when = f'https://noaa-rrfs-ops-pds.s3.amazonaws.com/rrfs.{run:%Y%m%d}/{run:%H}/rrfs.t{run:%H}z.2dfld.3km.f{h:03d}.conus.grib2', f'{h} hour fcst'
    level = {'temperature': '2 m above ground', 'gust': '10 m above ground' if kind == 'past' else 'surface'}.get(name, '10 m above ground')
    rows = [l.split(':') for l in R.urlopen(u + '.idx', timeout=60).read().decode().splitlines()]; j = next(j for j, r in enumerate(rows) if r[3:6] == [NAMES[name], level, when])
    b = R.urlopen(R.Request(u, headers={'Range': f'bytes={rows[j][1]}-{int(rows[j+1][1])-1}'}), timeout=60).read()
    with turn:
        g = e.codes_new_from_message(b); valid = datetime.strptime(f"{e.codes_get(g, 'validityDate')}{e.codes_get(g, 'validityTime'):04d}", '%Y%m%d%H%M'); assert valid == t, (valid, t)
        shape = (e.codes_get(g, 'Ny'), e.codes_get(g, 'Nx')); v = e.codes_get_values(g).reshape(shape)
        at = tuple(e.codes_get_array(g, a).reshape(shape) for a in ('latitudes', 'longitudes')) if (k, name) == (HOURS[0], 'temperature') else None
        e.codes_release(g); return job, v, at
with ThreadPoolExecutor(3) as pool: got = list(pool.map(read, [(kind, k, f) for kind in ('past', 'was') for k in HOURS for f in NAMES]))
value = {j: v for j, v, _ in got}; at = {j[0]: a for j, _, a in got if a}
pick = np.random.default_rng(1).choice(nx * ny, 400, replace=False); J, I = np.divmod(pick, nx); la, lo = (a[J, I] for a in at['was'])
def ball(la, lo): la, lo = np.radians(la), np.radians(lo); return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1)
far = ball(*at['past']).reshape(-1, 3).astype(np.float32); near = np.zeros(400, int); tie = np.zeros(400, bool); gone = np.zeros(400, bool)
for q, p in enumerate(ball(la, lo).astype(np.float32)):
    d = np.sqrt(((far - p) ** 2).sum(1)) * 6371.2; a, b = np.argpartition(d, 2)[:2]; a, b = (a, b) if d[a] <= d[b] else (b, a); near[q] = a; tie[q] = d[b] - d[a] < 0.02; gone[q] = d[a] > 2  # km; a point within the area is at most 1.8 away
def angle(la, lo): return np.arctan2(np.radians(np.gradient(la, axis=1)), np.radians(np.gradient(np.unwrap(lo, period=360, axis=1), axis=1)) * np.cos(np.radians(la)))
where = {'past': np.unravel_index(near, at['past'][0].shape), 'was': (J, I)}; turned = {k: angle(*at[k])[where[k]] for k in at}
tiles = {}
def ours(layer, kind, slot):
    s = info[layer][kind]; n = s['hours'] * (3 if layer == 'wind' else 1); out = np.zeros(400)
    for q, (i, j) in enumerate(zip(I, J)):
        tx, ty = i // 50, j // 50; w, h = min(50, nx - tx * 50), min(50, ny - ty * 50); key = (s['folder'], tx, ty)
        if key not in tiles: tiles[key] = gzip.decompress(open(os.path.join(site, s['folder'], f'{tx}-{ty}.bin'), 'rb').read()); assert len(tiles[key]) == n * (2 + w * h)
        d = np.frombuffer(tiles[key], 'i1', w * h, 2 * n + slot * w * h).reshape(h, w).astype(int); y, x = j - ty * 50, i - tx * 50; miss = d[y, x] == -128; d = np.where(d == -128, 0, d)
        out[q] = np.nan if miss else np.frombuffer(tiles[key], '<i2', n)[slot] + d[:y + 1, 0].sum() + d[y, 1:x + 1].sum()
    return out
bad = 0
for kind in ('past', 'was'):
    skip = (tie | gone) if kind == 'past' else np.zeros(400, bool)
    for k in HOURS:
        v = {f: value[kind, k, f][where[kind]] for f in NAMES}; t = ours('temperature', kind, k) * 0.25; gust, speed, sector = (ours('wind', kind, q * N + k) for q in range(3)); miss = np.isnan(t)
        if kind == 'past': bad += bool((miss != gone).sum())
        s = np.hypot(v['u'], v['v']); dt = np.abs(t - v['temperature'] + 273.15)[~skip].max(); ds = np.abs(speed * .5 - s)[~skip].max(); up = v['gust'] > speed * .5; dg = np.abs(gust * .5 - v['gust'])[~skip & up].max()
        a = turned[kind]; true = np.degrees(np.arctan2(-(v['u'] * np.cos(a) - v['v'] * np.sin(a)), -(v['u'] * np.sin(a) + v['v'] * np.cos(a)))) % 360; off = np.abs((sector * 22.5 - true + 180) % 360 - 180)[~skip & (s > .2)].max()
        ok = dt <= .126 and ds <= .251 and dg <= .251 and off <= 11.5; bad += not ok
        print(f"{kind:4s} hour {k:2d}: {(~skip).sum()} points, {miss.sum()} missing ({gone.sum() if kind == 'past' else 0} outside RTMA); largest difference {dt:.3f} C, wind {ds:.3f}, gusts {dg:.3f} m/s, direction {off:.2f} degrees {'ok' if ok else 'WRONG'}")
sys.exit(bad)
