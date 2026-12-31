// Write the newest whole RRFS run, and the measured rain of the last three days, as small tiles
// into site/data/.
//   node scripts/build-tiles.mjs [--unless ID] [--run RUN]
// --unless ID: do nothing when ID (the "id" in latest.json) is still the newest.
// Downloads are kept in cache/, so that an hourly job only reads what is new.
import { mkdir, writeFile, readFile, readdir, rm, appendFile } from 'node:fs/promises';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { decode } from '../site/lib/grib2.js';
import { newestRun, rainMessage, runTime, runId, dayAhead, HOURS, MEMBERS, MEMBER_HOURS, pool } from '../site/lib/noaa.js';
import { TILE, STEP, tilePath } from '../site/lib/tiles.js';
import { measured, mrmsUrl, MISSING } from './mrms.mjs';

const zip = promisify(gzip), unzip = promisify(gunzip), HOUR = 3600e3, PAST = 72;
const arg = (n) => { const k = process.argv.indexOf(n); return k > 0 ? process.argv[k + 1] : ''; };
const say = async (built) => { if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `built=${built}\n`); };
const root = new URL('../', import.meta.url), site = new URL('site/', root), cache = new URL('cache/', root);
await mkdir(cache, { recursive: true });
const range = (n) => Array.from({ length: n }, (_, k) => k);

const run = arg('--run') || await newestRun();
if (!run) throw new Error('No whole run found in the NOAA bucket');

/** The end of the newest measured hour, looking back a few hours. */
async function newestMeasured() {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  for (let k = 0; k < 8; k++) {
    const r = await fetch(mrmsUrl(now - k * HOUR, 1), { method: 'HEAD', signal: AbortSignal.timeout(30e3) });
    if (r.ok) return now - k * HOUR;
  }
  return null;
}
// The forecast must not wait for the measurements: without them it is published alone.
let obsEnd = null;
try { obsEnd = await newestMeasured(); } catch (e) { console.warn('::warning::Measured rain:', e.message); }
const id = `${run}-${obsEnd ? runId(obsEnd) : 'none'}`, live = arg('--unless');
if (id === live || (!obsEnd && live.startsWith(run))) { console.log(`${id}: nothing newer than ${live}`); await say(false); process.exit(0); }

let read = 0;
const used = new Set();
/** From the cache, or made and put there. */
async function keep(name, make) {
  used.add(name);
  try { return await unzip(await readFile(new URL(name, cache))); } catch { /* not there yet */ }
  const b = await make();
  if (b) { read++; await writeFile(new URL(name, cache), await zip(b, { level: 3 })); } else used.delete(name);
  return b;
}
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const numbers = (b) => new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));

// The forecast
let grid;
const forecast = new Array(HOURS);
await pool(range(HOURS).map((k) => k + 1), 6, async (h) => {
  const d = decode(new Uint8Array(await keep(`rrfs-${run}-${h}`, async () => Buffer.from(await rainMessage(run, h)))));
  if (grid && JSON.stringify(grid) !== JSON.stringify(d.grid)) throw new Error(`Hour ${h} has another grid`);
  grid = d.grid;
  forecast[h - 1] = steps(d.values, `Hour ${h}`);
});
function steps(values, what) {
  const q = new Uint16Array(values.length);
  for (let i = 0; i < q.length; i++) {
    const x = Math.round(values[i] / STEP);
    if (!(x >= 0 && x < MISSING)) throw new Error(`${what}: impossible rain, ${values[i]} mm`);
    q[i] = x;
  }
  return q;
}

// The measurements. An hour from pass 1 is read again until pass 2 is out.
const past = new Array(PAST);
let gaps = 0;
if (obsEnd) await pool(range(PAST), 4, async (k) => {
  const end = obsEnd - (PAST - 1 - k) * HOUR, name = `mrms-${runId(end)}`;
  let b = null;
  try {
    b = await keep(`${name}-2`, async () => { const m = await measured(grid, end, [2]); return m && bytes(m.data); })
      || await keep(`${name}-1`, async () => { const m = await measured(grid, end, [1]); return m && bytes(m.data); });
  } catch (e) { console.warn(`::warning::Measured rain, ${name}: ${e.message}`); }
  if (b) past[k] = numbers(b); else { gaps++; past[k] = new Uint16Array(grid.nx * grid.ny).fill(MISSING); }
});
// What had been forecast for the measured hours, a day ahead
const was = new Array(PAST);
let lost = 0;
if (obsEnd) await pool(range(PAST), 6, async (k) => {
  const { id: from, h } = dayAhead(obsEnd - (PAST - 1 - k) * HOUR);
  try {
    const d = decode(new Uint8Array(await keep(`rrfs-${from}-${h}`, async () => Buffer.from(await rainMessage(from, h)))));
    if (JSON.stringify(grid) !== JSON.stringify(d.grid)) throw new Error('another grid');
    was[k] = steps(d.values, 'Day-ahead');
  } catch (e) { console.warn(`::warning::Day-ahead forecast, ${from} hour ${h}: ${e.message}`); lost++; was[k] = new Uint16Array(grid.nx * grid.ny).fill(MISSING); }
});

// The other versions of the forecast: how far apart their running totals are. For every hour, the
// lowest and the highest total so far, counted from the first hour, in steps of 1/4 mm.
const WIDE_STEP = 0.25;
const file = (from, h, m) => `rrfs-${from}-m${m}-${h}`;
/** Of the members, those with every hour there. */
async function whole(hours) {
  const bad = new Set();
  await pool(range(MEMBERS).flatMap((m) => hours.map((x) => [m + 1, x])), 6, async ([m, [from, h]]) => {
    if (bad.has(m)) return;
    try { await keep(file(from, h, m), async () => Buffer.from(await rainMessage(from, h, m))); }
    catch (e) { bad.add(m); console.warn(`::warning::Version ${m} of ${from}, hour ${h}: ${e.message}`); }
  });
  return range(MEMBERS).map((m) => m + 1).filter((m) => !bad.has(m));
}
/** hours: [[run, hour]...]; main: the same hours of the main forecast, as steps. -> {count, slots}, slots: the
 * growth of the lowest total in every hour, then that of the highest. */
async function spread(hours, main) {
  const members = await whole(hours);
  if (members.length < 3) return null;
  const size = grid.nx * grid.ny, sums = [...members, 0].map(() => new Float32Array(size)), n = hours.length, slots = new Array(2 * n);
  let lo = new Uint16Array(size), hi = new Uint16Array(size);
  for (let k = 0; k < n; k++) {
    const [from, h] = hours[k];
    for (const [q, m] of members.entries()) {
      const d = decode(new Uint8Array(await keep(file(from, h, m)))), s = sums[q];
      if (JSON.stringify(grid) !== JSON.stringify(d.grid)) throw new Error(`Version ${m} has another grid`);
      for (let i = 0; i < size; i++) s[i] += d.values[i];
    }
    const s = sums.at(-1), v = main[k];
    for (let i = 0; i < size; i++) if (v[i] !== MISSING) s[i] += v[i] * STEP;
    const low = slots[k] = new Uint16Array(size), high = slots[n + k] = new Uint16Array(size);
    for (let i = 0; i < size; i++) {
      let a = Infinity, b = 0;
      for (const s of sums) { const x = s[i]; if (x < a) a = x; if (x > b) b = x; }
      a = Math.floor(a / WIDE_STEP); b = Math.ceil(b / WIDE_STEP);
      low[i] = a - lo[i]; high[i] = b - hi[i]; lo[i] = a; hi[i] = b;
    }
  }
  return { count: sums.length, slots };
}

await rm(new URL('data/', site), { recursive: true, force: true });
async function cut(folder, hours) {
  await mkdir(new URL(`data/${folder}/`, site), { recursive: true });
  let size = 0, big = 0;
  const all = range(Math.ceil(grid.ny / TILE)).flatMap((ty) => range(Math.ceil(grid.nx / TILE)).map((tx) => [tx, ty]));
  await pool(all, 8, async ([tx, ty]) => {
    const w = Math.min(TILE, grid.nx - tx * TILE), h = Math.min(TILE, grid.ny - ty * TILE), v = new Uint16Array(w * h * hours.length); // little-endian, as on every machine here
    let o = 0;
    for (const q of hours) for (let j = 0; j < h; j++, o += w) { const a = (ty * TILE + j) * grid.nx + tx * TILE; v.set(q.subarray(a, a + w), o); }
    const z = await zip(bytes(v), { level: 9 });
    await writeFile(new URL(tilePath(folder, tx, ty), site), z); size += z.length; big = Math.max(big, z.length);
  });
  console.log(`${folder}: ${all.length} tiles, ${(size / 1e6).toFixed(1)} MB, biggest ${(big / 1e3).toFixed(0)} kB`);
}
await cut(run, forecast);
const info = { id, run, start: new Date(runTime(run)).toISOString(), hours: HOURS, grid };
if (obsEnd && gaps < PAST) {
  const end = runId(obsEnd);
  info.past = { folder: `past-${end}`, end: new Date(obsEnd).toISOString(), hours: PAST }; await cut(info.past.folder, past); past.length = 0;
  if (lost < PAST) { info.was = { folder: `was-${end}`, hours: PAST }; await cut(info.was.folder, was); }
  // The ranges begin where the running totals on the page do: with the first measured hour, and after the last.
  const first = (obsEnd - runTime(run)) / HOUR + 1;
  const range1 = async (name, hours, main) => {
    if (!hours.length) return;
    try {
      const s = await spread(hours, main);
      if (s) { info[name] = { folder: `${name}-${id}`, hours: 2 * hours.length, step: WIDE_STEP, count: s.count }; await cut(info[name].folder, s.slots); }
    } catch (e) { console.warn(`::warning::Range, ${name}: ${e.message}`); }
  };
  if (!lost) await range1('wasRange', range(PAST).map((k) => { const d = dayAhead(obsEnd - (PAST - 1 - k) * HOUR); return [d.id, d.h]; }), was);
  if (first >= 1) await range1('range', range(Math.max(0, MEMBER_HOURS - first + 1)).map((k) => [run, first + k]), forecast.slice(first - 1));
}
for (const f of await readdir(cache)) if (!used.has(f)) await rm(new URL(f, cache));
await writeFile(new URL('data/latest.json', site), JSON.stringify(info));
await say(true);
console.log(`${id}: ${read} new downloads, ${gaps} measured and ${lost} day-ahead hours missing; ${info.wasRange?.count ?? 0} and ${info.range?.count ?? 0} forecasts in the ranges`);
