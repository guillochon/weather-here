import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { png, mrmsUrl } from '../scripts/mrms.mjs';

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
