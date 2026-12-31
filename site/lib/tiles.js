// Small tiles of the forecast, made by scripts/build-tiles.mjs.
// A tile is gzip of 16-bit little-endian numbers in steps of 1/64 mm:
// for each hour 1..hours, for each row (south to north), for each column. A set with snow has
// the rain (with melted snow) of all hours first, then the snow of it, as water.

export const TILE = 50;   // grid points along a side, about 150 km
export const STEP = 1 / 64; // mm
const MISSING = 65535;

export function tileOf(grid, p) {
  const tx = Math.floor(p.i / TILE), ty = Math.floor(p.j / TILE);
  const w = Math.min(TILE, grid.nx - tx * TILE), h = Math.min(TILE, grid.ny - ty * TILE);
  return { tx, ty, w, h, offset: (p.j - ty * TILE) * w + p.i - tx * TILE };
}
export const tilePath = (folder, tx, ty) => `data/${folder}/${tx}-${ty}.bin`;

/** The hourly rain (mm) at one point of a tile; null where it was not measured. */
export function pointRain(buffer, tile, hours, step = STEP) {
  if (buffer.byteLength !== tile.w * tile.h * hours * 2) throw new Error('The tile has the wrong size');
  const v = new DataView(buffer), size = tile.w * tile.h;
  return Array.from({ length: hours }, (_, h) => { const x = v.getUint16((h * size + tile.offset) * 2, true); return x === MISSING ? null : x * step; });
}

export async function latest(fresh = false) {
  const r = await fetch('data/latest.json' + (fresh ? `?t=${Date.now()}` : ''), { cache: 'no-cache' });
  if (!r.ok) throw new Error(`The prepared forecast is not there (${r.status})`);
  return r.json();
}

const kept = new Map(); // tiles of this visit
function load(folder, tx, ty) {
  const path = tilePath(folder, tx, ty);
  const p0 = kept.get(path);
  if (p0) { kept.delete(path); kept.set(path, p0); } // the one used last goes last
  else {
    const p = (async () => {
      const r = await fetch(path);
      if (!r.ok) throw Object.assign(new Error(`The prepared forecast is not there (${r.status})`), { status: r.status });
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    })();
    p.then((b) => { p.buffer = b; }, () => {});
    p.catch(() => kept.delete(path)); // so that it can be tried again
    kept.set(path, p);
    if (kept.size > 80) kept.delete(kept.keys().next().value); // about 60 MB
  }
  return kept.get(path);
}

const slots = (set) => set.hours * (set.snow ? 2 : 1);

/** set: {folder, hours, snow}, the forecast or the measured rain. -> {rain, snow}, hour by hour */
export async function rainAt(grid, set, p) {
  const t = tileOf(grid, p), v = pointRain(await load(set.folder, t.tx, t.ty), t, slots(set));
  return { rain: v.slice(0, set.hours), snow: v.slice(set.hours) };
}

/** The same at once when the tile is here already; if not, null, and `then` is called when it has come. */
export function rainNow(grid, set, p, then) {
  if (set.failed) return null;
  const t = tileOf(grid, p), tile = load(set.folder, t.tx, t.ty);
  if (tile.buffer) return pointRain(tile.buffer, t, set.hours, set.step);
  tile.then(then, () => { set.failed = true; });
  return null;
}

/** The rain (mm) in a box of grid points, {maps, snowMaps}: one array for each hour, rows south to north; -1 where not measured. */
export async function rainIn(grid, set, { i0, j0, w, h }) {
  const n = slots(set), out = Array.from({ length: n }, () => new Float32Array(w * h)), jobs = [];
  for (let ty = Math.floor(j0 / TILE); ty * TILE < j0 + h; ty++) for (let tx = Math.floor(i0 / TILE); tx * TILE < i0 + w; tx++) {
    jobs.push(load(set.folder, tx, ty).then((buffer) => {
      const t = tileOf(grid, { i: tx * TILE, j: ty * TILE }), v = new DataView(buffer), size = t.w * t.h;
      if (buffer.byteLength !== size * n * 2) throw new Error('The tile has the wrong size');
      const a0 = Math.max(i0, tx * TILE), a1 = Math.min(i0 + w, tx * TILE + t.w), b0 = Math.max(j0, ty * TILE), b1 = Math.min(j0 + h, ty * TILE + t.h);
      for (let k = 0; k < n; k++) for (let j = b0; j < b1; j++) for (let i = a0; i < a1; i++) {
        const x = v.getUint16((k * size + (j - ty * TILE) * t.w + i - tx * TILE) * 2, true);
        out[k][(j - j0) * w + i - i0] = x === MISSING ? -1 : x * STEP;
      }
    }));
  }
  await Promise.all(jobs);
  return { maps: out.slice(0, set.hours), snowMaps: out.slice(set.hours) };
}
