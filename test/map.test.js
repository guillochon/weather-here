import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decode } from '../site/lib/grib2.js';
import { mapView, fromGrid, toGrid } from '../site/lib/grid.js';

const { grid } = decode(new Uint8Array(readFileSync(new URL('./fixtures/rrfs-2026123112-h001.grb2', import.meta.url))));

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

const index = JSON.parse(readFileSync(new URL('../site/base/index.json', import.meta.url)));
const tileAt = (p) => JSON.parse(readFileSync(new URL(`../site/base/${Math.floor((p.x + 0.5) / 50)}-${Math.floor((p.y + 0.5) / 50)}.json`, import.meta.url)));
function distance(lines, p) { // in km
  let best = 1e9; const [px, py] = [p.x * index.q, p.y * index.q];
  for (const l of lines) for (let k = 2, x = l[0], y = l[1]; k < l.length; k += 2) {
    const [dx, dy] = [l[k], l[k + 1]], t = Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(px - x - t * dx, py - y - t * dy)); x += dx; y += dy;
  }
  return best / index.q * 3;
}
test('coasts, roads, borders and towns are where they should be', () => {
  assert.deepEqual(index.grid, grid);
  for (const [what, layers, lat, lon] of [
    ['Point Loma, San Diego', ['coast'], 32.665, -117.242],
    ['Coronado, on San Diego Bay', ['coast'], 32.699, -117.168],
    ['Embarcadero, San Francisco', ['coast'], 37.795, -122.392],
    ['Battery Park, New York', ['coast'], 40.7010, -74.0165],
    ['Navy Pier, Chicago', ['coast'], 41.8917, -87.6050],
    ['I-5 at I-8, San Diego', ['main'], 32.7600, -117.2045],
    ['I-90 at I-94, Chicago', ['main'], 41.8757, -87.6455],
    ['Golden Gate Bridge', ['main', 'minor'], 37.8199, -122.4783],
    ['San Ysidro crossing', ['country'], 32.5427, -117.0296],
    ['Four Corners', ['state'], 36.9990, -109.0452]]) {
    const p = toGrid(grid, lat, lon), t = tileAt(p), km = distance(layers.flatMap((l) => t[l]), p);
    assert.ok(km < 0.6, `${what}: ${km.toFixed(2)} km away`);
  }
  for (const [name, lat, lon] of [['San Diego', 32.72, -117.16], ['Boston', 42.36, -71.06], ['Tijuana', 32.53, -117.02]]) {
    const p = toGrid(grid, lat, lon), t = tileAt(p).towns.find((x) => x[0] === name);
    assert.ok(t && Math.hypot(t[1] / index.q - p.x, t[2] / index.q - p.y) < 3, name);
  }
});
