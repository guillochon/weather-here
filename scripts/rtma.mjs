// NOAA's hourly estimate of temperature, wind, gusts, clouds and visibility: RTMA (Real-Time Mesoscale Analysis), a short forecast
// corrected with weather stations, and for the clouds satellites, on a 2.5 km grid of its own. Each hour is out about 50 minutes after it.
import { decode } from '../site/lib/grib2.js';
import { fromGrid, toGrid, mapView } from '../site/lib/grid.js';
import { get, pieces, runId } from '../site/lib/noaa.js';

export const RTMA = 'https://noaa-rtma-pds.s3.amazonaws.com';
const FIELDS = { temperature: ['TMP', '2 m above ground', 'anl'], gust: ['GUST', '10 m above ground', 'anl'], u: ['UGRD', '10 m above ground', 'anl'], v: ['VGRD', '10 m above ground', 'anl'],
  cloud: ['TCDC', 'entire atmosphere (considered as a single layer)', 'anl'], visibility: ['VIS', 'surface', 'anl'] };
export function rtmaUrl(at) { const id = runId(at); return `${RTMA}/rtma2p5.${id.slice(0, 8)}/rtma2p5.t${id.slice(8)}z.2dvaranl_ndfd.grb2_wexp`; }

/** The newest full hour that is out, `last` (ms) at most. */
export async function newestEstimate(last) {
  for (let k = 0; k < 7; k++) if ((await get(`${rtmaUrl(last - k * 3600e3)}.idx`, { method: 'HEAD' })).ok) return last - k * 3600e3;
  return null;
}

let where = null;
/** For each point of the forecast grid: the nearest point of the grid g, or at its edge, whether it lies outside, and how east is turned there from the rows of g. */
export function onto(grid, g) {
  const key = JSON.stringify([grid, g]); if (where?.key === key) return where;
  const size = grid.nx * grid.ny, at = new Int32Array(size), outside = new Uint8Array(size), cos = new Float32Array(size), sin = new Float32Array(size);
  for (let j = 0, k = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++, k++) {
    const p = fromGrid(grid, i, j), q = toGrid(g, p.lat, p.lon), m = mapView(g, p.lat, p.lon, 1), x = Math.round(q.x), y = Math.round(q.y);
    outside[k] = x < 0 || y < 0 || x >= g.nx || y >= g.ny; cos[k] = m.cos; sin[k] = m.sin;
    at[k] = Math.max(0, Math.min(g.ny - 1, y)) * g.nx + Math.max(0, Math.min(g.nx - 1, x));
  }
  return where = { key, at, outside, cos, sin };
}

/** Some fields at the time `at`, on the forecast grid -> {values: [Float32Array...], outside, cos, sin} */
export async function estimate(grid, at, fields) {
  const got = (await pieces(rtmaUrl(at), fields.map((f) => FIELDS[f]), `RTMA ${runId(at)}`)).map((b) => decode(b)), w = onto(grid, got[0].grid);
  if (got.some((d) => JSON.stringify(d.grid) !== JSON.stringify(got[0].grid))) throw new Error('RTMA: fields on different grids');
  return { ...w, values: got.map(({ values }) => { const v = new Float32Array(w.at.length); for (let k = 0; k < v.length; k++) v[k] = values[w.at[k]]; return v; }) };
}
