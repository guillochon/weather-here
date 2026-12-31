// NOAA's measured rain: MRMS "MultiSensor QPE", radar corrected with gauges, hourly on a 0.01 degree grid;
// and whether it was snow: MRMS "PrecipFlag", every two minutes on the same grid.
import { gunzip, inflate } from 'node:zlib';
import { promisify } from 'node:util';
import { fromGrid } from '../site/lib/grid.js';
import { get, runId } from '../site/lib/noaa.js';

const unzip = promisify(gunzip), unpack = promisify(inflate);
export const MRMS = 'https://noaa-mrms-pds.s3.amazonaws.com';
export const MISSING = 65535;

/** The file with the rain of the hour that ends at `end` (ms). Pass 2 has more gauges, pass 1 is sooner. */
export function mrmsUrl(end, pass) {
  const id = runId(end), p = `MultiSensor_QPE_01H_Pass${pass}_00.00`;
  return `${MRMS}/CONUS/${p}/${id.slice(0, 8)}/MRMS_${p}_${id.slice(0, 8)}-${id.slice(8)}0000.grib2.gz`;
}

/** Gray PNG of 8 or 16 bits -> numbers. */
export async function png(b) {
  if (b.toString('latin1', 1, 4) !== 'PNG') throw new Error('MRMS: not a PNG');
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), depth = b[24], kind = b[25], parts = [];
  if ((depth !== 8 && depth !== 16) || kind !== 0 || b[28] !== 0) throw new Error(`MRMS: unexpected PNG (${depth} bits, kind ${kind})`);
  for (let o = 8; o < b.length;) { const n = b.readUInt32BE(o); if (b.toString('latin1', o + 4, o + 8) === 'IDAT') parts.push(b.subarray(o + 8, o + 8 + n)); o += n + 12; }
  const raw = await unpack(Buffer.concat(parts)), s = depth / 8, row = w * s;
  if (raw.length !== (row + 1) * h) throw new Error('MRMS: PNG has the wrong size');
  let up = new Uint8Array(row), cur = new Uint8Array(row);
  const out = depth === 8 ? new Uint8Array(w * h) : new Uint16Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * (row + 1) + 1, f = raw[o - 1];
    for (let i = 0; i < row; i++) {
      const a = i >= s ? cur[i - s] : 0, u = up[i]; let p = 0;
      if (f === 1) p = a; else if (f === 2) p = u; else if (f === 3) p = (a + u) >> 1;
      else if (f === 4) { const c = i >= s ? up[i - s] : 0, t = a + u - c, pa = Math.abs(t - a), pu = Math.abs(t - u), pc = Math.abs(t - c); p = pa <= pu && pa <= pc ? a : pu <= pc ? u : c; }
      else if (f) throw new Error('MRMS: unknown PNG filter');
      cur[i] = raw[o + i] + p;
    }
    if (s === 1) out.set(cur, y * w); else for (let x = 0, q = y * w; x < w; x++, q++) out[q] = cur[2 * x] << 8 | cur[2 * x + 1];
    [up, cur] = [cur, up];
  }
  return { w, h, out };
}

/** One MRMS message -> {ni, nj, lat, lon, step, value(raw) in mm, raw}. Rows run north to south. */
export async function decodeMrms(b) {
  const at = {};
  if (b.toString('latin1', 0, 4) !== 'GRIB') throw new Error('MRMS: not GRIB');
  for (let o = 16; o < b.length - 4; o += b.readUInt32BE(o)) at[b[o + 4]] = o;
  const g = at[3], d = at[5], s16 = (o) => { const x = b.readUInt16BE(o); return x & 0x8000 ? -(x & 0x7fff) : x; };
  if (b.readUInt16BE(g + 12) !== 0 || b[g + 71] !== 0 || b.readUInt16BE(d + 9) !== 41 || b[at[6] + 5] !== 255) throw new Error('MRMS: unexpected layout');
  const R = b.readFloatBE(d + 11), E = 2 ** s16(d + 15), D = 10 ** -s16(d + 17);
  const { w, h, out } = await png(b.subarray(at[7] + 5, at[7] + b.readUInt32BE(at[7])));
  const ni = b.readUInt32BE(g + 30), nj = b.readUInt32BE(g + 34);
  if (w !== ni || h !== nj) throw new Error('MRMS: PNG does not match the grid');
  return { ni, nj, lat: b.readInt32BE(g + 46) / 1e6, lon: b.readUInt32BE(g + 50) / 1e6 - 360, step: b.readUInt32BE(g + 63) / 1e6, raw: out, value: (x) => (R + x * E) * D };
}

let where = null; // for each forecast point, the MRMS cell it is in
function cells(grid, m) {
  const key = [m.ni, m.nj, m.lat, m.lon, m.step].join();
  if (where?.key !== key) {
    const at = new Int32Array(grid.nx * grid.ny);
    for (let j = 0, k = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++, k++) {
      const p = fromGrid(grid, i, j), x = Math.round((p.lon - m.lon) / m.step), y = Math.round((m.lat - p.lat) / m.step);
      at[k] = x < 1 || y < 1 || x > m.ni - 2 || y > m.nj - 2 ? -1 : y * m.ni + x;
    }
    where = { key, at };
  }
  return where.at;
}
/** The mean of the 3 x 3 cells (about 3 km) around each forecast point, in steps of 1/64 mm. */
export function onto(grid, m) {
  const at = cells(grid, m);
  const top = m.raw.BYTES_PER_ELEMENT === 1 ? 256 : 65536, mm = new Float32Array(top), out = new Uint16Array(at.length);
  for (let x = 0; x < top; x++) { const v = m.value(x); mm[x] = v < 0 ? -1 : v; } // -3: no radar or gauge sees it
  for (let k = 0; k < out.length; k++) {
    const c = at[k]; let s = 0, n = 0;
    if (c >= 0) for (let y = -m.ni; y <= m.ni; y += m.ni) for (let x = -1; x < 2; x++) { const v = mm[m.raw[c + y + x]]; if (v >= 0) { s += v; n++; } }
    out[k] = n ? Math.min(MISSING - 1, Math.round(s / n * 64)) : MISSING;
  }
  return out;
}

/** The measured hour that ends at `end` on the forecast grid: {pass, data}, or null when it is not out. */
export async function measured(grid, end, passes = [2, 1]) {
  for (const pass of passes) {
    const r = await get(mrmsUrl(end, pass));
    if (r.ok) return { pass, data: onto(grid, await decodeMrms(await unzip(Buffer.from(await r.arrayBuffer())))) };
  }
  return null;
}

export const ALL = 200, UNKNOWN = 255; // shares of snow are in steps of 1/200
/** maps: some moments of PrecipFlag. For each forecast point, how much of the time it was snow among the cells
 * around it with rain or snow; UNKNOWN where the radar saw neither. */
export function snowShare(grid, maps) {
  const wet = new Uint8Array(grid.nx * grid.ny), snow = new Uint8Array(wet.length);
  for (const m of maps) {
    const at = cells(grid, m), kind = new Uint8Array(256); // 0: nothing seen, 1: rain or hail, 2: snow
    if (m.raw.BYTES_PER_ELEMENT !== 1) throw new Error('MRMS: unexpected kinds of rain');
    for (let x = 0; x < 256; x++) { const v = Math.round(m.value(x)); kind[x] = v === 3 ? 2 : v > 0 ? 1 : 0; }
    for (let k = 0; k < wet.length; k++) {
      const c = at[k]; if (c < 0) continue;
      for (let y = -m.ni; y <= m.ni; y += m.ni) for (let x = -1; x < 2; x++) { const q = kind[m.raw[c + y + x]]; if (q) { wet[k]++; if (q === 2) snow[k]++; } }
    }
  }
  return wet.map((n, k) => (n ? Math.round(snow[k] / n * ALL) : UNKNOWN));
}

export const MOMENTS = [8, 22, 38, 52]; // minutes into the hour
/** The share of snow in the hour that ends at `end`. */
export async function measuredSnow(grid, end) {
  const maps = [], id = runId(end - 3600e3), p = 'PrecipFlag_00.00';
  for (const min of MOMENTS) {
    const r = await get(`${MRMS}/CONUS/${p}/${id.slice(0, 8)}/MRMS_${p}_${id.slice(0, 8)}-${id.slice(8)}${String(min).padStart(2, '0')}00.grib2.gz`);
    if (r.ok) maps.push(await decodeMrms(await unzip(Buffer.from(await r.arrayBuffer()))));
  }
  if (maps.length < 2) throw new Error('the kind of rain is not there');
  return snowShare(grid, maps);
}
