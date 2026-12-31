// Decode the newest whole RRFS run and write it as small tiles into site/data/.
//   node scripts/build-tiles.mjs [--unless RUN] [--run RUN]
// --unless RUN: do nothing when RUN is still the newest (exit code 0, no site/data).
import { mkdir, writeFile, rm, appendFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { decode } from '../site/lib/grib2.js';
import { newestRun, rainMessage, runTime, HOURS, pool } from '../site/lib/noaa.js';
import { TILE, STEP, tilePath } from '../site/lib/tiles.js';

const arg = (n) => { const k = process.argv.indexOf(n); return k > 0 ? process.argv[k + 1] : ''; };
const say = async (built) => { if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `built=${built}\n`); };

const run = arg('--run') || await newestRun();
if (!run) throw new Error('No whole run found in the NOAA bucket');
if (run === arg('--unless')) { console.log(`${run} is already published`); await say(false); process.exit(0); }

const site = new URL('../site/', import.meta.url);
let grid, bytes = 0;
const hours = new Array(HOURS);
await pool(Array.from({ length: HOURS }, (_, k) => k + 1), 6, async (h) => {
  const msg = await rainMessage(run, h), d = decode(msg);
  bytes += msg.length;
  if (grid && JSON.stringify(grid) !== JSON.stringify(d.grid)) throw new Error(`Hour ${h} has another grid`);
  grid = d.grid;
  const q = new Uint16Array(d.values.length);
  for (let i = 0; i < q.length; i++) {
    const x = Math.round(d.values[i] / STEP);
    if (!(x >= 0 && x <= 65535)) throw new Error(`Hour ${h}: impossible rain, ${d.values[i]} mm`);
    q[i] = x;
  }
  hours[h - 1] = q;
});

await rm(new URL('data/', site), { recursive: true, force: true });
await mkdir(new URL(`data/${run}/`, site), { recursive: true });
let count = 0, out = 0, biggest = 0;
for (let ty = 0; ty * TILE < grid.ny; ty++) for (let tx = 0; tx * TILE < grid.nx; tx++) {
  const w = Math.min(TILE, grid.nx - tx * TILE), h = Math.min(TILE, grid.ny - ty * TILE);
  const buf = Buffer.alloc(w * h * HOURS * 2);
  let o = 0;
  for (const q of hours) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++, o += 2) buf.writeUInt16LE(q[(ty * TILE + j) * grid.nx + tx * TILE + i], o);
  const z = gzipSync(buf, { level: 9 });
  await writeFile(new URL(tilePath(run, tx, ty), site), z);
  count++; out += z.length; biggest = Math.max(biggest, z.length);
}
await writeFile(new URL('data/latest.json', site), JSON.stringify({ run, start: new Date(runTime(run)).toISOString(), hours: HOURS, grid }));
await say(true);
console.log(`${run}: read ${(bytes / 1e6).toFixed(1)} MB, wrote ${count} tiles, ${(out / 1e6).toFixed(1)} MB; biggest ${(biggest / 1e3).toFixed(0)} kB`);
