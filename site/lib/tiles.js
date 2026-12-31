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

export async function rainAt(info, lat, lon) {
  const p = nearest(info.grid, lat, lon);
  if (!p) return null;
  const t = tileOf(info.grid, p), r = await fetch(tilePath(info.run, t.tx, t.ty));
  if (!r.ok) throw Object.assign(new Error(`The prepared forecast is not there (${r.status})`), { status: r.status });
  const raw = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return { point: p, rain: pointRain(raw, t, info.hours) };
}
