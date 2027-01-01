import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { png, mrmsUrl, snowShare, UNKNOWN } from '../scripts/mrms.mjs';
import { onto as estimateOnto } from '../scripts/rtma.mjs';
import { fromGrid, nearest } from '../site/lib/grid.js';

// A 16-bit gray PNG whose rows use each of the five filters in turn
function make(w, h, value) {
  const row = w * 2, raw = Buffer.alloc((row + 1) * h), px = Buffer.alloc(row * h);
  for (let k = 0; k < w * h; k++) px.writeUInt16BE(value(k), k * 2);
  for (let y = 0; y < h; y++) {
    const f = y % 5; raw[y * (row + 1)] = f;
    for (let i = 0; i < row; i++) {
      const a = i > 1 ? px[y * row + i - 2] : 0, u = y ? px[(y - 1) * row + i] : 0, c = i > 1 && y ? px[(y - 1) * row + i - 2] : 0;
      const t = a + u - c, d = [a, u, c].map((v) => Math.abs(t - v)), paeth = d[0] <= d[1] && d[0] <= d[2] ? a : d[1] <= d[2] ? u : c;
      raw[y * (row + 1) + 1 + i] = px[y * row + i] - [0, a, u, (a + u) >> 1, paeth][f];
    }
  }
  const chunk = (name, d) => { const b = Buffer.alloc(d.length + 12); b.writeUInt32BE(d.length); b.write(name, 4); d.copy(b, 8); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 16;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('PNG: every row filter is undone', async () => {
  const f = (k) => (k * 7919 + (k >> 3) * 131) & 0xffff, p = await png(make(13, 11, f));
  assert.deepEqual([p.w, p.h], [13, 11]);
  assert.deepEqual([...p.out], Array.from({ length: 143 }, (_, k) => f(k)));
});

test('the file of a measured hour is named by its end', () => {
  assert.equal(mrmsUrl(Date.UTC(2027, 0, 1), 2), 'https://noaa-mrms-pds.s3.amazonaws.com/CONUS/MultiSensor_QPE_01H_Pass2_00.00/20270101/MRMS_MultiSensor_QPE_01H_Pass2_00.00_20270101-000000.grib2.gz');
});

test('the share of snow counts only cells with rain or snow', () => {
  const grid = { nx: 1, ny: 1, lat1: 40, lon1: 260, lov: 260, dx: 3000, dy: 3000, latin1: 38.5, latin2: 38.5, radius: 6371229 };
  const m = (raw) => ({ ni: 5, nj: 5, lat: 40.02, lon: -100.02, step: 0.01, raw: Uint8Array.from(raw), value: (x) => x - 3 }); // 0: out of reach, 3: dry
  const all = (v) => new Array(25).fill(v), some = all(3); some[12] = 6; some[13] = 4; some[0] = 4; // snow in the middle, rain beside it, rain out of reach
  assert.deepEqual([...snowShare(grid, [m(all(3)), m(all(0))])], [UNKNOWN]);
  assert.deepEqual([...snowShare(grid, [m(some), m(all(3))])], [100]);
  assert.deepEqual([...snowShare(grid, [m(some), m(all(6))])], [Math.round(10 / 11 * 200)]);
});
test('each forecast point gets the nearest point of RTMA, and knows when it lies outside', () => {
  const g = { nx: 2345, ny: 1597, lat1: 19.228976, lon1: 233.723448, lov: 265, dx: 2539.703, dy: 2539.703, latin1: 25, latin2: 25, radius: 6371200 };
  const grid = { nx: 1799, ny: 1059, lat1: 21.138123, lon1: 237.280472, lov: 262.5, dx: 3000, dy: 3000, latin1: 38.5, latin2: 38.5, radius: 6371229 }, w = estimateOnto(grid, g);
  for (const [lat, lon] of [[32.72, -117.16], [39.74, -104.98], [44.8, -68.77]]) {
    const k = nearest(grid, lat, lon).index, a = fromGrid(g, w.at[k] % g.nx, Math.floor(w.at[k] / g.nx)), b = fromGrid(grid, k % grid.nx, Math.floor(k / grid.nx));
    assert.equal(w.outside[k], 0); assert.ok(Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos(lat * Math.PI / 180)) < 1.81);
  }
  assert.equal(w.outside[0], 0); assert.equal(w.outside.at(-1), 1); // the northeast corner, off Newfoundland
});
