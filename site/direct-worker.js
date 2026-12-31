// Reads the hourly rain and snow straight from NOAA's bucket and decodes it here.
import { decode } from './lib/grib2.js';
import { nearest, mapView } from './lib/grid.js';
import { newestRun, rainMessage, HOURS, pool } from './lib/noaa.js';

const kept = { run: null, messages: new Map() }; // so that another place needs no new download
let current = 0;

onmessage = async ({ data: { id, run, lat, lon, half } }) => {
  current = id;
  const say = (m) => { if (id === current) postMessage({ id, ...m }); };
  try {
    run ||= await newestRun();
    if (!run) throw new Error('no whole forecast is in NOAA’s bucket');
    if (kept.run !== run) { kept.run = run; kept.messages.clear(); }
    let outside = false;
    const one = async (h) => {
      if (id !== current || outside) return;
      try {
        let msg = kept.messages.get(h);
        if (!msg) { msg = await Promise.all([rainMessage(run, h), rainMessage(run, h, 0, 'snow')]); if (kept.run === run) kept.messages.set(h, msg); }
        if (id !== current) return;
        const { grid, values } = decode(msg[0]), white = decode(msg[1]).values, point = nearest(grid, lat, lon);
        if (!point) { outside = true; say({ type: 'outside' }); return; }
        for (let i = 0; i < white.length; i++) white[i] = Math.min(white[i], values[i]); // as in scripts/build-tiles.mjs
        const { i0, j0, w, h: rows } = mapView(grid, lat, lon, half).box;
        const [patch, snowPatch] = [values, white].map((v) => { const p = new Float32Array(w * rows); for (let j = 0; j < rows; j++) p.set(v.subarray((j0 + j) * grid.nx + i0, (j0 + j) * grid.nx + i0 + w), j * w); return p; });
        say({ type: 'hour', run, h, point, grid, patch, snowPatch, mm: values[point.index], snow: white[point.index] });
      } catch (e) { say({ type: 'missing', h, error: String(e.message || e) }); }
    };
    await one(1); // tells whether the place is on the map before the rest is read
    await pool(Array.from({ length: HOURS - 1 }, (_, k) => k + 2), 4, one);
    if (!outside) say({ type: 'done', run });
  } catch (e) { say({ type: 'error', error: String(e.message || e) }); }
};
