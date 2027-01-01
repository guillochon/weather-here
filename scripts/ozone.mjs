// The ozone over the area, for the UV index: from NOAA's global forecast (GFS), every 6 hours, thinned to 2 degrees. It changes slowly.
import { decode } from '../site/lib/grib2.js';
import { pieces, pool, runId, runTime } from '../site/lib/noaa.js';

const GFS = 'https://noaa-gfs-bdp-pds.s3.amazonaws.com', HOUR = 3600e3, STEP = 6, LAT = 20, LON = -136, D = 2, NX = 40, NY = 18; // 20 to 54 N, 136 to 58 W
/** From `from` to `to` (ms) or a little beyond; run: the forecast it goes with. keep(name, make): the cache. */
export async function ozone(run, from, to, keep) {
  const last = runTime(run) - STEP * HOUR, start = Math.floor(from / (STEP * HOUR)) * STEP * HOUR, n = Math.ceil((to - start) / (STEP * HOUR)) + 1, values = new Array(n); // the GFS comes out later: the run before is surely there
  await pool(Array.from({ length: n }, (_, k) => k), 4, async (k) => {
    const at = start + k * STEP * HOUR, id = runId(Math.min(at, last)), h = (at - runTime(id)) / HOUR, hh = id.slice(8);
    const b = await keep(`ozone-${id}-${h}`, async () => Buffer.from((await pieces(`${GFS}/gfs.${id.slice(0, 8)}/${hh}/atmos/gfs.t${hh}z.pgrb2.1p00.f${String(h).padStart(3, '0')}`, [['TOZNE', 'entire atmosphere (considered as a single layer)', h ? `${h} hour fcst` : 'anl']], `GFS ${id}, hour ${h}`))[0]));
    const { grid: g, values: v } = decode(new Uint8Array(b));
    values[k] = Array.from({ length: NX * NY }, (_, q) => {
      const x = Math.round((LON + 360 + D * (q % NX) - g.lon1) / g.di), y = Math.round((g.lat1 - LAT - D * Math.floor(q / NX)) / g.dj), o = Math.round(v[y * g.nx + x]);
      if (!(o > 80 && o < 700)) throw new Error(`Impossible ozone, ${o}`);
      return o;
    });
  });
  return { start: new Date(start).toISOString(), step: STEP, lat: LAT, lon: LON, d: D, nx: NX, ny: NY, values };
}
