"""Expected values for the tests, decoded with ECMWF's eccodes (pip install eccodes numpy)."""
import glob, hashlib, json, os
import eccodes as e, numpy as np
D = os.path.join(os.path.dirname(__file__), '..', 'test', 'fixtures')
out = {}
def small(name, packing, vals, **kw):
    g = e.codes_grib_new_from_samples('GRIB2')
    for k, v in dict(gridType='lambert', shapeOfTheEarth=6, Nx=40, Ny=30, latitudeOfFirstGridPointInDegrees=21.138123,
                     longitudeOfFirstGridPointInDegrees=237.280472, LoVInDegrees=262.5, LaDInDegrees=38.5, Latin1InDegrees=38.5,
                     Latin2InDegrees=38.5, DxInMetres=3000, DyInMetres=3000, jScansPositively=1).items(): e.codes_set(g, k, v)
    e.codes_set(g, 'packingType', packing)
    for k, v in kw.items(): e.codes_set(g, k, v)
    e.codes_set_values(g, vals)
    with open(os.path.join(D, name), 'wb') as f: e.codes_write(g, f)
r = np.random.default_rng(1); wave = (np.sin(np.arange(1200) / 30) * 50 + r.normal(size=1200)).round(2)
for n, p, v, kw in [('simple', 'grid_simple', wave, dict(bitsPerValue=16)), ('constant', 'grid_simple', wave * 0 + 2.5, {}),
                    ('order1', 'grid_complex_spatial_differencing', wave, dict(orderOfSpatialDifferencing=1, bitsPerValue=14)),
                    ('order2', 'grid_complex_spatial_differencing', wave, dict(orderOfSpatialDifferencing=2, bitsPerValue=14))]:
    try: small(f'small-{n}.grb2', p, v, **kw)
    except Exception as x: print('not written:', n, x)
for p in sorted(glob.glob(os.path.join(D, '*.grb2'))):
    with open(p, 'rb') as f: g = e.codes_grib_new_from_file(f)
    v = e.codes_get_values(g); la = e.codes_get_array(g, 'latitudes'); lo = (e.codes_get_array(g, 'longitudes') + 180) % 360 - 180
    k = np.unique(np.concatenate([np.linspace(0, len(v) - 1, 40).astype(int), np.argsort(v)[-10:]]))
    out[os.path.basename(p)] = dict(n=len(v), sum=float(v.sum()), packing=e.codes_get(g, 'packingType'), order=e.codes_get(g, 'orderOfSpatialDifferencing') if 'complex' in e.codes_get(g, 'packingType') else None,
        sha256_float32=hashlib.sha256(v.astype('<f4').tobytes()).hexdigest(), points=[[int(i), float(v[i]), round(float(la[i]), 6), round(float(lo[i]), 6)] for i in k])
    print(os.path.basename(p), len(v), v.min(), v.max(), out[os.path.basename(p)]['packing'], out[os.path.basename(p)]['order'])
json.dump(out, open(os.path.join(D, 'expected.json'), 'w'), indent=0)
