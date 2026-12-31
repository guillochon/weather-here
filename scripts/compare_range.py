"""Check the ranges in site/data/ (lowest and highest running total of the six forecasts) with ECMWF's eccodes.
Reads the messages that scripts/build-tiles.mjs left in cache/, and checks in each that it is the right version and hour."""
import gzip, json, os, sys
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta
import eccodes as e, numpy as np
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'); site = os.path.join(root, 'site', 'data')
PLACES = {'San Diego': (32.72, -117.16), 'Palomar Mountain': (33.356, -116.865), 'Los Angeles': (34.05, -118.24), 'Mount Whitney': (36.578, -118.292), 'Seattle': (47.61, -122.33), 'Miami': (25.76, -80.19), 'Bangor': (44.80, -68.77)}
def message(run, h, m): return e.codes_new_from_message(gzip.decompress(open(os.path.join(root, 'cache', f'rrfs-{run:%Y%m%d%H}' + (f'-m{m}' if m else '') + f'-{h}'), 'rb').read()))
def one(job):
    run, h, m, at = job; g = message(run, h, m)
    valid = datetime.strptime(f"{e.codes_get(g, 'validityDate')}{e.codes_get(g, 'validityTime'):04d}", '%Y%m%d%H%M')
    assert valid == run + timedelta(hours=h) and e.codes_get(g, 'lengthOfTimeRange') == 1, (job[:3], valid)
    if m: assert e.codes_get(g, 'perturbationNumber') == m, job[:3]
    v = e.codes_get_values(g)[at]; e.codes_release(g); return v
def main():
    info = json.load(open(os.path.join(site, 'latest.json'))); nx, ny = info['grid']['nx'], info['grid']['ny']; t = '%Y-%m-%dT%H'
    end, start = datetime.strptime(info['past']['end'][:13], t), datetime.strptime(info['start'][:13], t)
    g = message(start, 1, 0); la, lo = e.codes_get_array(g, 'latitudes'), (e.codes_get_array(g, 'longitudes') + 180) % 360 - 180
    at = [int(np.argmin((la - a) ** 2 + ((lo - o) * np.cos(np.radians(a))) ** 2)) for a, o in PLACES.values()]
    past = []
    for k in range(info['past']['hours']):
        end_k = end - timedelta(hours=info['past']['hours'] - 1 - k); run = next(s for s in (end_k - timedelta(hours=q) for q in range(25, 31)) if s.hour % 6 == 0); past.append((run, int((end_k - run).total_seconds() // 3600)))
    first = int((end - start).total_seconds() // 3600) + 1; bad = 0
    with ProcessPoolExecutor(4) as pool:
        for name, hours in (('wasRange', past), ('range', [(start, h) for h in range(first, 61)])):
            r = info[name]; assert r['count'] == 6 and r['hours'] == 2 * len(hours)
            v = np.array(list(pool.map(one, [(run, h, m, at) for m in range(6) for run, h in hours], chunksize=8))).reshape(6, len(hours), len(at)).cumsum(axis=1)
            for q, place in enumerate(PLACES):
                j, x = divmod(at[q], nx); tx, ty = x // 50, j // 50; w, h = min(50, nx - tx * 50), min(50, ny - ty * 50)
                p = np.frombuffer(gzip.decompress(open(os.path.join(site, r['folder'], f'{tx}-{ty}.bin'), 'rb').read()), '<u2').reshape(2, len(hours), h, w)[:, :, j - ty * 50, x - tx * 50].cumsum(axis=1) * r['step']
                low, high = v[:, :, q].min(axis=0) - p[0], p[1] - v[:, :, q].max(axis=0)  # rounded outwards, to steps of 1/4 mm
                ok = low.min() > -.001 and high.min() > -.001 and max(low.max(), high.max()) < .251; bad += not ok
                print(f"{name:9s}{place:17s}{len(hours)} h  main {v[0, -1, q]:7.2f}  versions {' '.join(f'{z:6.1f}' for z in v[1:, -1, q])}  page {p[0, -1]:7.2f} to {p[1, -1]:7.2f}  {'ok' if ok else 'WRONG'}")
    print('wrong:', bad); return bad
if __name__ == '__main__': sys.exit(int(main() > 0))
