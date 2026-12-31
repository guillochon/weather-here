import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decode } from '../site/lib/grib2.js';
import { mapView, fromGrid, toGrid } from '../site/lib/grid.js';

const { grid } = decode(new Uint8Array(readFileSync(new URL('./fixtures/rrfs-2026123112-h001.grb2', import.meta.url))));
const base = JSON.parse(readFileSync(new URL('../site/basemap.json', import.meta.url)));

test('north is up on the map', () => {
  for (const [lat, lon] of [[32.72, -117.16], [44.8, -68.77], [39, -97.5]]) {
    const v = mapView(grid, lat, lon, 25);
    const north = fromGrid(grid, v.x - 10 * v.sin, v.y + 10 * v.cos), east = fromGrid(grid, v.x + 10 * v.cos, v.y + 10 * v.sin);
    assert.ok(north.lat > lat + 0.2 && Math.abs(north.lon - lon) < 0.002);
    assert.ok(east.lon > lon + 0.2 && Math.abs(east.lat - lat) < 0.01);
    const { i0, j0, w, h } = v.box;
    for (const [a, b] of [[25, 25], [25, -25], [-25, 25], [-25, -25]]) {
      const i = v.x + a * v.cos - b * v.sin, j = v.y + a * v.sin + b * v.cos;
      assert.ok(i >= i0 && i <= i0 + w - 1 && j >= j0 && j <= j0 + h - 1);
    }
  }
});

test('the box stays on the grid at its edge', () => {
  const p = fromGrid(grid, 3, 1055), b = mapView(grid, p.lat, p.lon, 25).box;
  assert.ok(b.i0 === 0 && b.j0 + b.h === grid.ny && b.w > 25);
});

test('towns and the coast are where they should be', () => {
  assert.deepEqual(base.grid, grid);
  for (const [name, lat, lon] of [['San Diego', 32.72, -117.16], ['Boston', 42.36, -71.06], ['Miami', 25.77, -80.19]]) {
    const t = base.towns.find((x) => x[0] === name), p = toGrid(grid, lat, lon);
    assert.ok(t && Math.hypot(t[1] / base.q - p.x, t[2] / base.q - p.y) < 5, name);
  }
  // Point Loma's tip, San Diego
  const p = toGrid(grid, 32.665, -117.242); let best = 99;
  for (const l of base.coast) { let x = 0, y = 0; for (let k = 0; k < l.length; k += 2) { x += l[k]; y += l[k + 1]; best = Math.min(best, Math.hypot(x / base.q - p.x, y / base.q - p.y)); } }
  assert.ok(best < 2, `coast is ${best} grid spacings away`);
});
