// Small tiles of the forecast, made by scripts/build-tiles.mjs.
// A tile is gzip of 16-bit little-endian numbers in steps of 1/64 mm:
// for each hour 1..hours, for each row (south to north), for each column.
import { nearest } from './grid.js';

export const TILE = 50;   // grid points along a side, about 150 km
export const STEP = 1 / 64; // mm

export function tileOf(grid, p) {
  const tx = Math.floor(p.i / TILE), ty = Math.floor(p.j / TILE);
  const w = Math.min(TILE, grid.nx - tx * TILE), h = Math.min(TILE, grid.ny - ty * TILE);
  return { tx, ty, w, h, offset: (p.j - ty * TILE) * w + p.i - tx * TILE };
}
export const tilePath = (run, tx, ty) => `data/${run}/${tx}-${ty}.bin`;

/** The hourly rain (mm) at one point of a tile. */
export function pointRain(buffer, tile, hours) {
  if (buffer.byteLength !== tile.w * tile.h * hours * 2) throw new Error('The tile has the wrong size');
  const v = new DataView(buffer), size = tile.w * tile.h;
  return Array.from({ length: hours }, (_, h) => v.getUint16((h * size + tile.offset) * 2, true) * STEP);
}

export async function latest(fresh = false) {
  const r = await fetch('data/latest.json' + (fresh ? `?t=${Date.now()}` : ''), { cache: 'no-cache' });
  if (!r.ok) throw new Error(`The prepared forecast is not there (${r.status})`);
  return r.json();
}

const kept = new Map(); // tiles of this visit
function load(info, tx, ty) {
  const path = tilePath(info.run, tx, ty);
  if (!kept.has(path)) {
    const p = (async () => {
      const r = await fetch(path);
      if (!r.ok) throw Object.assign(new Error(`The prepared forecast is not there (${r.status})`), { status: r.status });
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    })();
    p.catch(() => kept.delete(path)); // so that it can be tried again
    kept.set(path, p);
  }
  return kept.get(path);
}

export async function rainAt(info, lat, lon) {
  const p = nearest(info.grid, lat, lon);
  if (!p) return null;
  const t = tileOf(info.grid, p);
  return { point: p, rain: pointRain(await load(info, t.tx, t.ty), t, info.hours) };
}

/** The rain (mm) in a box of grid points: one array for each hour, rows south to north. */
export async function rainIn(info, { i0, j0, w, h }) {
  const out = Array.from({ length: info.hours }, () => new Float32Array(w * h)), jobs = [];
  for (let ty = Math.floor(j0 / TILE); ty * TILE < j0 + h; ty++) for (let tx = Math.floor(i0 / TILE); tx * TILE < i0 + w; tx++) {
    jobs.push(load(info, tx, ty).then((buffer) => {
      const t = tileOf(info.grid, { i: tx * TILE, j: ty * TILE }), v = new DataView(buffer), size = t.w * t.h;
      if (buffer.byteLength !== size * info.hours * 2) throw new Error('The tile has the wrong size');
      const a0 = Math.max(i0, tx * TILE), a1 = Math.min(i0 + w, tx * TILE + t.w), b0 = Math.max(j0, ty * TILE), b1 = Math.min(j0 + h, ty * TILE + t.h);
      for (let k = 0; k < info.hours; k++) for (let j = b0; j < b1; j++) for (let i = a0; i < a1; i++)
        out[k][(j - j0) * w + i - i0] = v.getUint16((k * size + (j - ty * TILE) * t.w + i - tx * TILE) * 2, true) * STEP;
    }));
  }
  await Promise.all(jobs);
  return out;
}
