import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { decode } from '../site/lib/grib2.js';
import { nearest, fromGrid } from '../site/lib/grid.js';

const dir = new URL('./fixtures/', import.meta.url);
const expected = JSON.parse(readFileSync(new URL('expected.json', dir)));
const load = (f) => new Uint8Array(readFileSync(new URL(f, dir)));

for (const [file, want] of Object.entries(expected)) {
  test(`${file} decodes as eccodes does (${want.packing}, order ${want.order})`, () => {
    const { values, grid } = decode(load(file));
    assert.equal(values.length, want.n);
    for (const [i, x] of want.points) assert.ok(Math.abs(values[i] - x) < 1e-4, `${i}: ${values[i]} and ${x}`);
    // Real rain comes in steps of 1/16 mm, so every value must be the same to the bit.
    if (file.startsWith('rrfs')) assert.equal(createHash('sha256').update(Buffer.from(values.buffer)).digest('hex'), want.sha256_float32);
    else assert.ok(Math.abs(values.reduce((a, b) => a + b, 0) - want.sum) < 0.05);
    for (const [i, , lat, lon] of want.points) {
      const p = nearest(grid, lat, lon), q = fromGrid(grid, i % grid.nx, Math.floor(i / grid.nx));
      assert.equal(p.index, i); assert.ok(p.km < 0.01);
      assert.ok(Math.abs(q.lat - lat) < 1e-4 && Math.abs(q.lon - lon) < 1e-4);
    }
  });
}

test('damaged messages are refused', () => {
  const b = load('rrfs-2026123112-h001.grb2');
  assert.throws(() => decode(b.subarray(0, 5000)), /cut short/);
  assert.throws(() => decode(new TextEncoder().encode('<html>an error page</html>')), /Not a GRIB2/);
});

test('places outside the area have no grid point', () => {
  const { grid } = decode(load('rrfs-2026123112-h001.grb2'));
  assert.ok(nearest(grid, 32.72, -117.16));
  assert.deepEqual(nearest(grid, 32.72, -117.16), nearest(grid, 32.72, 242.84));
  for (const [lat, lon] of [[21.3, -157.86], [61.2, -149.9], [51.5, -0.1], [-33, 151], [90, 0], [-90, 0], [32.7, 63]])
    assert.equal(nearest(grid, lat, lon), null, `${lat}, ${lon}`);
});
