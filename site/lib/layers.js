// Temperature, wind and sky: small tiles made by scripts/build-tiles.mjs, read where they are shown.
// A tile is gzip of whole steps. For each slot (an hour of one quantity) first its first number, 16 bits with sign, little-endian;
// then, slot after slot, for each row (south to north) and column the difference from the point to the west, or at the
// start of a row from the point to the south, as 8 bits with sign. That takes half the room of the numbers themselves.
// -128 is a missing number; the next difference is then from the last one before it.
import { TILE, tileOf, tilePath } from './tiles.js';

// What each layer holds, slot after slot: all hours of the first quantity, then all of the second...
export const LAYERS = { temperature: ['temperature'], wind: ['gust', 'speed', 'from'], sky: ['cloud', 'visibility', 'sun'], ground: ['height'] };
// The size of a step: degrees C; m/s; m/s; sixteenths of a turn (where the wind comes from, clockwise from north);
// % of the sky; km, up to CLEAR; % of the sun's light that the clouds let through; km above the sea
export const STEPS = { temperature: 0.25, gust: 0.5, speed: 0.5, from: 1, cloud: 5, visibility: 0.2, sun: 5, height: 0.05 };
export const CLEAR = 16; // km, 10 miles: RTMA goes no further, and the forecast is cut there

export const MISSED = -32768, GAP = -128;

export function pack(slots, w, h) {
  const size = w * h, out = new Uint8Array(slots.length * (2 + size)), view = new DataView(out.buffer);
  slots.forEach((v, k) => {
    const first = v[0] === MISSED ? v.find((x) => x !== MISSED) ?? 0 : v[0]; view.setInt16(2 * k, first, true);
    for (let i = 0, o = 2 * slots.length + k * size, row = first, last = first; i < size; i++) {
      if (i % w === 0) last = row;
      if (v[i] === MISSED) { view.setInt8(o + i, GAP); continue; }
      const d = v[i] - last; last = v[i]; if (i % w === 0) row = last;
      if (d <= GAP || d > 127) throw new Error(`A step of ${d} between neighbours does not fit`);
      view.setInt8(o + i, d);
    }
  });
  return out;
}
/** -> Int16Array, slot after slot */
export function unpack(buffer, slots, w, h) {
  const size = w * h; if (buffer.byteLength !== slots * (2 + size)) throw new Error('The tile has the wrong size');
  const view = new DataView(buffer), d = new Int8Array(buffer, 2 * slots), out = new Int16Array(slots * size);
  for (let k = 0; k < slots; k++) {
    for (let j = 0, o = k * size, row = view.getInt16(2 * k, true); j < h; j++) for (let i = 0, last = row; i < w; i++, o++) {
      if (d[o] === GAP) { out[o] = MISSED; continue; }
      last += d[o]; out[o] = last; if (!i) row = last;
    }
  }
  return out;
}

/** Where a wind along the rows (u) and columns (v) of the grid comes from: 0 (north) to 15, clockwise. cos, sin: how far east is turned from the rows (see mapView). */
export const windFrom = (u, v, cos, sin) => (Math.round(Math.atan2(-u * cos - v * sin, u * sin - v * cos) / Math.PI * 8) + 16) % 16;

const kept = new Map(); // tiles of this visit: a promise, with the tile in it once it is there
function tile(grid, set, name, tx, ty, then) {
  const path = tilePath(set.folder, tx, ty); let p = kept.get(path);
  if (p) { kept.delete(path); kept.set(path, p); } // the one used last goes last
  else {
    const t = tileOf(grid, { i: tx * TILE, j: ty * TILE });
    p = (async () => {
      const r = await fetch(path);
      if (!r.ok) throw Object.assign(new Error(`The prepared forecast is not there (${r.status})`), { status: r.status });
      const b = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      return { ...t, v: unpack(b, LAYERS[name].length * set.hours, t.w, t.h), ends: new Map() };
    })();
    p.then((x) => { p.tile = x; }, () => {});
    kept.set(path, p); p.catch(() => kept.delete(path)); // so that it can be tried again
    if (kept.size > 72) kept.delete(kept.keys().next().value); // about 80 MB
    p.then(() => then(null), then);
  }
  return p.tile;
}

/** One quantity at a grid point, hour by hour (null where it is missing), or null while its tile is on the way; then(error or null) is called when it has come. */
export function seriesNow(grid, set, name, what, p, then) {
  const t = tileOf(grid, p), x = tile(grid, set, name, t.tx, t.ty, then); if (!x) return null;
  const size = x.w * x.h, o = LAYERS[name].indexOf(what) * set.hours;
  return Array.from({ length: set.hours }, (_, k) => { const v = x.v[(o + k) * size + t.offset]; return v === MISSED ? null : v * STEPS[what]; });
}

/** One quantity in a box of grid points, rows south to north; NaN where it is missing or its tile still on the way (then `whole` is false). how: 'hour' (a), or 'max' or 'min' from hour a to the last. */
export function fieldNow(grid, set, name, what, how, a, { i0, j0, w, h }, then) {
  const values = new Float32Array(w * h).fill(NaN), n = LAYERS[name].indexOf(what) * set.hours, step = STEPS[what]; let whole = true;
  for (let ty = Math.floor(j0 / TILE); ty * TILE < j0 + h; ty++) for (let tx = Math.floor(i0 / TILE); tx * TILE < i0 + w; tx++) {
    const t = tile(grid, set, name, tx, ty, then); if (!t) { whole = false; continue; }
    const size = t.w * t.h; let v, o = 0;
    if (how === 'hour') { v = t.v; o = (n + a) * size; } else {
      const key = `${what} ${how} ${a}`; v = t.ends.get(key);
      if (!v) {
        v = t.v.slice((n + a) * size, (n + a + 1) * size); const most = how === 'max';
        for (let k = n + a + 1; k < n + set.hours; k++) for (let i = 0, q = k * size; i < size; i++, q++) if (most ? t.v[q] > v[i] : t.v[q] < v[i]) v[i] = t.v[q];
        t.ends.set(key, v);
      }
    }
    const x0 = Math.max(i0, tx * TILE), x1 = Math.min(i0 + w, tx * TILE + t.w), y0 = Math.max(j0, ty * TILE), y1 = Math.min(j0 + h, ty * TILE + t.h);
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const q = v[o + (j - ty * TILE) * t.w + i - tx * TILE]; if (q !== MISSED) values[(j - j0) * w + i - i0] = q * step; }
  }
  return { values, whole };
}
