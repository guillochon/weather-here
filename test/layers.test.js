import test from 'node:test';
import assert from 'node:assert/strict';
import { pack, unpack, MISSED, windFrom, seriesNow, fieldNow } from '../site/lib/layers.js';
import { steps, turns, reach } from '../site/lines.js';
import { layerOf, withLayer, fromHash, toHash } from '../site/lib/link.js';
import { gzipSync } from 'node:zlib';

test('tiles of temperature and wind survive packing', () => {
  const w = 7, h = 5, slots = [0, 1, 2].map((s) => Int16Array.from({ length: w * h }, (_, i) => -230 + s * 200 + ((i * 37 + s) % 120)));
  const b = pack(slots, w, h); assert.deepEqual([...unpack(b.buffer, 3, w, h)], slots.flatMap((s) => [...s]));
  assert.throws(() => pack([Int16Array.from([0, 200])], 2, 1)); assert.throws(() => unpack(b.buffer, 2, w, h));
});
test('missing numbers survive packing', () => {
  const M = MISSED, all = [[M, 250, 251, 249, M, 260, M, M, M, 255, 256, 250], [1, 2, 3, M, M, M, 4, 5, 6, 7, 8, 9], Array(12).fill(M)].map((a) => Int16Array.from(a));
  assert.deepEqual([...unpack(pack(all, 3, 4).buffer, 3, 3, 4)], all.flatMap((s) => [...s]));
});
test('the wind is named by where it comes from', () => {
  assert.equal(windFrom(0, -5, 1, 0), 0); assert.equal(windFrom(-5, 0, 1, 0), 4); assert.equal(windFrom(0, 5, 1, 0), 8); assert.equal(windFrom(5, 0, 1, 0), 12);
  const a = Math.PI / 8; assert.equal(windFrom(5, 0, Math.cos(a), Math.sin(a)), 13); // east lies 22.5 degrees to the left of the rows: blowing along them is from the west-northwest
});
test('a tile is read once and gives the series, the map and the extremes', async (t) => {
  const grid = { nx: 60, ny: 50 }, set = { folder: 'x', hours: 3 }; let asked = 0, came; const there = new Promise((ok) => { came = ok; });
  t.mock.method(globalThis, 'fetch', async (p) => { asked++; const w = p.includes('/0-') ? 50 : 10; return new Response(gzipSync(pack([4, 8, -4].map((v, k) => new Int16Array(w * 50).fill(v).map((x, i) => x + (k === 1 && i === 51 ? 4 : 0))), w, 50))); });
  assert.equal(seriesNow(grid, set, 'temperature', 'temperature', { i: 1, j: 1 }, came), null); await there;
  assert.deepEqual(seriesNow(grid, set, 'temperature', 'temperature', { i: 1, j: 1 }), [1, 3, -1]);
  const f = fieldNow(grid, set, 'temperature', 'temperature', 'max', 0, { i0: 49, j0: 1, w: 2, h: 1 }, () => {});
  assert.equal(f.whole, false); assert.equal(f.values[0], 2); assert.ok(Number.isNaN(f.values[1])); // the tile to the east is still coming
  assert.equal(fieldNow(grid, set, 'temperature', 'temperature', 'min', 1, { i0: 1, j0: 1, w: 1, h: 1 }).values[0], -1); assert.equal(asked, 2);
});
test('the scale covers the values, also below zero, and rests when the map does', () => {
  assert.deepEqual(steps(-7, 12), [-10, -5, 0, 5, 10, 15]); assert.deepEqual(steps(0, 20), [0, 5, 10, 15, 20]);
  const l = { moving: true, time: 0 }; reach(l, 'a', 0, 40); reach(l, 'a', 10, 15); l.time = 600; assert.equal(reach(l, 'a', 10, 15).hi, 40);
  l.moving = false; l.time = 2000; assert.equal(reach(l, 'a', 10, 15).hi, 40); l.moving = true; reach(l, 'a', 10, 15); l.time = 3000; assert.equal(reach(l, 'a', 10, 15).hi, 15);
});
test('only real highs and lows of a day are named', () => {
  const start = +new Date(2027, 0, 1), v = Array.from({ length: 60 }, (_, k) => 10 - 5 * Math.cos((k + 1 - 3) / 12 * Math.PI)); // lowest at 3, highest at 15
  assert.deepEqual(turns(v, start).map(({ k, high }) => [(k + 1) % 24, high]), [[15, true], [3, false], [15, true], [3, false], [3, false]].slice(0, 5));
  assert.deepEqual(turns([1, 2, 3, 4], start), []);
  const night = Array(48).fill(20); night[21] = 10; night[25] = 9; night[10] = night[35] = 30; // 10 PM and 2 AM
  assert.deepEqual(turns(night, start).filter((t) => !t.high).map((t) => t.k), [25]);
});
test('the link says what is shown, unless it is the rain', () => {
  const p = { lat: 32.72, lon: -117.16, name: 'Wind & rain' }, h = withLayer(toHash(p), 'wind');
  assert.equal(layerOf(h), 'wind'); assert.deepEqual(fromHash(h), p); assert.equal(withLayer(h, 'rain'), toHash(p));
  assert.equal(withLayer('', 'temperature'), '#temperature'); assert.equal(layerOf('#temperature'), 'temperature'); assert.equal(fromHash('#temperature'), null);
  assert.equal(layerOf(toHash(p)), 'rain'); assert.equal(withLayer('#wind', 'rain'), '');
});
