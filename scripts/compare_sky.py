"""Check clouds, visibility, the light they let through, ground and ozone in site/data/ against ECMWF's eccodes: two hours each of the forecast, the past and the
day-ahead forecast, at 300 points. The nearest RTMA point is looked for among all its latitudes and longitudes."""
import gzip, json, os, sys, urllib.request as R
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Lock
import eccodes as e, numpy as np
turn = Lock()  # eccodes is not made for several threads at once
site = os.path.join(os.path.dirname(__file__), '..', 'site', 'data'); info = json.load(open(os.path.join(site, 'latest.json'))); nx, ny = info['grid']['nx'], info['grid']['ny']; sky = info['sky']
run = datetime.strptime(sky['run'], '%Y%m%d%H'); end = datetime.strptime(sky['past']['end'][:13], '%Y-%m-%dT%H'); N = sky['past']['hours']
AIR = 'entire atmosphere (considered as a single layer)'; WHAT = {'cloud': ('TCDC', AIR), 'seen': ('VIS', 'surface'), 'light': ('DSWRF', 'surface'), 'full': ('CSDSF', 'surface'), 'ground': ('HGT', 'surface'), 'ozone': ('TOZNE', AIR)}
rrfs = lambda r, h: (f'https://noaa-rrfs-ops-pds.s3.amazonaws.com/rrfs.{r:%Y%m%d}/{r:%H}/rrfs.t{r:%H}z.2dfld.3km.f{h:03d}.conus.grib2', f'{h} hour fcst')
def source(kind, k):
    if kind == 'ahead': return *rrfs(run, k + 1), run + timedelta(hours=k + 1)
    if kind == 'ozone': r = run - timedelta(hours=6); return f'https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.{r:%Y%m%d}/{r:%H}/atmos/gfs.t{r:%H}z.pgrb2.1p00.f{k:03d}', f'{k} hour fcst', r + timedelta(hours=k)
    t = end - timedelta(hours=N - 1 - k)
    if kind == 'past': return f'https://noaa-rtma-pds.s3.amazonaws.com/rtma2p5.{t:%Y%m%d}/rtma2p5.t{t:%H}z.2dvaranl_ndfd.grb2_wexp', 'anl', t
    r = next(s for s in (t - timedelta(hours=q) for q in range(25, 31)) if s.hour % 6 == 0); return *rrfs(r, int((t - r).total_seconds() // 3600)), t
def read(job):
    kind, k, name = job; u, when, t = source(kind, k); rows = [l.split(':') for l in R.urlopen(u + '.idx', timeout=60).read().decode().splitlines()]; j = next(j for j, r in enumerate(rows) if r[3:6] == [*WHAT[name], when])
    b = R.urlopen(R.Request(u, headers={'Range': f'bytes={rows[j][1]}-' + (str(int(rows[j + 1][1]) - 1) if j + 1 < len(rows) else '')}), timeout=60).read()
    with turn:
        g = e.codes_new_from_message(b); valid = datetime.strptime(f"{e.codes_get(g, 'validityDate')}{e.codes_get(g, 'validityTime'):04d}", '%Y%m%d%H%M'); assert valid == t, (valid, t)
        v = e.codes_get_values(g); at = [e.codes_get_array(g, a) for a in ('latitudes', 'longitudes')] if job in (('past', 5, 'cloud'), ('ahead', 5, 'cloud'), ('ozone', 30, 'ozone')) else None; e.codes_release(g); return job, v, at
with ThreadPoolExecutor(4) as pool: got = list(pool.map(read, [(kind, k, f) for kind, ks in (('ahead', (5, 60)), ('past', (5, N - 1)), ('was', (5, N - 1))) for k in ks for f in (('cloud', 'seen') if kind == 'past' else ('cloud', 'seen', 'light', 'full'))] + [('ahead', 0, 'ground'), ('ozone', 30, 'ozone')]))
value = {j: v for j, v, _ in got}; at = {j[0]: a for j, _, a in got if a}
pick = np.random.default_rng(2).choice(nx * ny, 300, replace=False); J, I = np.divmod(pick, nx)
def ball(la, lo): la, lo = np.radians(la), np.radians(lo); return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1).astype(np.float32)
far = ball(*at['past']); near = np.zeros(300, int); skip = np.zeros(300, bool); gone = np.zeros(300, bool)
for q, p in enumerate(ball(at['ahead'][0][pick], at['ahead'][1][pick])):
    d = np.sqrt(((far - p) ** 2).sum(1)) * 6371.2; a, b = np.argpartition(d, 2)[:2]; a, b = (a, b) if d[a] <= d[b] else (b, a); near[q] = a; gone[q] = d[a] > 2; skip[q] = gone[q] or d[b] - d[a] < 0.02
tiles = {}
def ours(s, parts, slot):
    n = s['hours'] * parts; out = np.zeros(300)
    for q, (i, j) in enumerate(zip(I, J)):
        tx, ty = i // 50, j // 50; w, h = min(50, nx - tx * 50), min(50, ny - ty * 50); key = (s['folder'], tx, ty)
        if key not in tiles: tiles[key] = gzip.decompress(open(os.path.join(site, s['folder'], f'{tx}-{ty}.bin'), 'rb').read()); assert len(tiles[key]) == n * (2 + w * h)
        d = np.frombuffer(tiles[key], 'i1', w * h, 2 * n + slot * w * h).reshape(h, w).astype(int); y, x = j - ty * 50, i - tx * 50; miss = d[y, x] == -128; d = np.where(d == -128, 0, d)
        out[q] = np.nan if miss else np.frombuffer(tiles[key], '<i2', n)[slot] + d[:y + 1, 0].sum() + d[y, 1:x + 1].sum()
    return out
bad = 0
for (kind, k, name), v in value.items():
    if name == 'full': continue
    if name == 'ozone':
        o = json.load(open(os.path.join(site, sky['ozone']))); t = run - timedelta(hours=6) + timedelta(hours=k); q = int((t - datetime.strptime(o['start'][:13], '%Y-%m-%dT%H')).total_seconds() // 3600 // o['step']); la, lo = np.round(at['ozone'], 3); worst = 0
        for c, x in enumerate(o['values'][q]): worst = max(worst, abs(x - v[(la == o['lat'] + o['d'] * (c // o['nx'])) & (lo == (o['lon'] + o['d'] * (c % o['nx'])) % 360)][0]))
        ok = worst <= 0.51; print(f'ozone at {t}: largest difference {worst:.2f} {"ok" if ok else "WRONG"}'); bad += not ok; continue
    s = sky['ground'] if name == 'ground' else sky if kind == 'ahead' else sky[kind]; x = ours(s, 1 if name == 'ground' else 3, k + s['hours'] * {'seen': 1, 'light': 2}.get(name, 0)); past = kind == 'past'
    want = v[near if past else pick]
    if name == 'light': full = value[kind, k, 'full'][pick]; want = np.where(full < 20, 100, np.minimum(100, 100 * want / np.maximum(full, 20)))
    step, want = {'light': (5, want), 'cloud': (5, want), 'seen': (.2, np.minimum(want / 1e3, 16)), 'ground': (.05, want / 1e3)}[name]; use = ~skip if past else np.ones(300, bool); d = np.abs(x * step - want)[use].max(); miss = np.isnan(x).sum()
    ok = d <= step / 2 + 1e-3 and miss == (gone.sum() if past else 0); bad += not ok
    print(f'{kind:5s} hour {k:2d} {name:6s}: {use.sum()} points, {miss} missing; largest difference {d:.3f} (step {step}) {"ok" if ok else "WRONG"}')
sys.exit(bad)
