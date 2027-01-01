// Write the newest whole RRFS run, and the measured rain of the last three days, as small tiles
// into site/data/.
//   node scripts/build-tiles.mjs [--unless ID] [--run RUN]
// --unless ID: do nothing when ID (the "id" in latest.json) is still the newest.
// Downloads are kept in cache/, so that an hourly job only reads what is new.
import { mkdir, writeFile, readFile, readdir, rm, appendFile } from 'node:fs/promises';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { decode } from '../site/lib/grib2.js';
import { fromGrid, mapView } from '../site/lib/grid.js';
import { LAYERS, STEPS, pack, windFrom } from '../site/lib/layers.js';
import { newestRun, messages, rainMessage, runTime, runId, dayAhead, fresh, HOURS, MEMBERS, MEMBER_HOURS, pool } from '../site/lib/noaa.js';
import { TILE, STEP, tilePath } from '../site/lib/tiles.js';
import { measured, measuredSnow, mrmsUrl, MISSING, ALL, UNKNOWN } from './mrms.mjs';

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

/** The snow in the rain q, both in steps. The model works out its snow a little differently, so that it can be more than all the rain. */
function part(values, q) {
  const s = new Uint16Array(q.length);
  for (let i = 0; i < q.length; i++) { const x = Math.round(values[i] / STEP); if (!(x >= 0)) throw new Error(`Impossible snow, ${values[i]} mm`); s[i] = Math.min(x, q[i]); }
  return s;
}
const nothing = () => new Uint16Array(grid.nx * grid.ny).fill(MISSING);
async function snowOf(from, h, q) {
  const d = decode(new Uint8Array(await keep(`snow-${from}-${h}`, async () => Buffer.from(await rainMessage(from, h, 0, 'snow')))));
  if (JSON.stringify(grid) !== JSON.stringify(d.grid)) throw new Error('Snow on another grid');
  return part(d.values, q);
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
// How much of it was snow. Where the radar saw no rain or snow although some was measured, often behind mountains,
// it is snow when the air was at 0.5 degrees C or less in a fresh forecast; where the radar does see, that agrees with it at 94% of the points.
const COLD = 273.65;
async function pastSnow(k) {
  const end = obsEnd - (PAST - 1 - k) * HOUR, q = past[k], s = nothing();
  try {
    const share = await keep(`share-${runId(end)}`, async () => {
      const a = await measuredSnow(grid, end), { id: from, h } = fresh(end), t = decode(await rainMessage(from, h, 0, 'temperature'));
      if (JSON.stringify(grid) !== JSON.stringify(t.grid)) throw new Error('temperature on another grid');
      for (let i = 0; i < a.length; i++) if (a[i] === UNKNOWN) a[i] = t.values[i] <= COLD ? ALL : 0;
      return bytes(a);
    });
    for (let i = 0; i < s.length; i++) if (q[i] !== MISSING) s[i] = Math.round(q[i] * share[i] / ALL);
  } catch (e) { console.warn(`::warning::Measured snow, ${runId(end)}: ${e.message}`); }
  return s;
}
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
/** Tiles of the rain of all hours, followed by its snow if there is any: snow(k) gives that of hour k. */
async function cut(folder, rain, snow) {
  const hours = [...rain];
  if (snow) await pool(range(rain.length), 4, async (k) => { hours[rain.length + k] = await snow(k); });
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
const folder = `rain-${run}`;
await cut(folder, forecast, (k) => snowOf(run, k + 1, forecast[k]));
const info = { id, run, folder, snow: true, start: new Date(runTime(run)).toISOString(), hours: HOURS, grid };
if (obsEnd && gaps < PAST) {
  const end = runId(obsEnd);
  info.past = { folder: `fell-${end}`, end: new Date(obsEnd).toISOString(), hours: PAST, snow: true }; await cut(info.past.folder, past, pastSnow); past.length = 0;
  if (lost < PAST) { info.was = { folder: `said-${end}`, hours: PAST, snow: true };
    await cut(info.was.folder, was, async (k) => {
      const { id: from, h } = dayAhead(obsEnd - (PAST - 1 - k) * HOUR);
      try { return await snowOf(from, h, was[k]); } catch (e) { console.warn(`::warning::Day-ahead snow, ${from} hour ${h}: ${e.message}`); return nothing(); }
    });
  }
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

// Temperature and wind. Their tiles are kept whole, not the downloads, which are 20 times those of the rain.
const corners = range(Math.ceil(grid.ny / TILE)).flatMap((ty) => range(Math.ceil(grid.nx / TILE)).map((tx) => [tx, ty]));
async function layer(name, fields, read) {
  const folder = `${name}-${run}`, what = LAYERS[name], size = grid.nx * grid.ny;
  const all = await keep(folder, async () => {
    const slots = Array.from({ length: what.length * HOURS }, () => new Int16Array(size));
    await pool(range(HOURS), 4, async (k) => {
      const got = (await messages(run, k + 1, fields)).map((m) => decode(m));
      if (got.some((d) => JSON.stringify(d.grid) !== JSON.stringify(grid))) throw new Error(`hour ${k + 1} has another grid`);
      read(got.map((d) => d.values), what.map((_, q) => slots[q * HOURS + k]));
    });
    const out = new Array(corners.length);
    await pool(corners.keys(), 8, async (q) => {
      const [tx, ty] = corners[q], w = Math.min(TILE, grid.nx - tx * TILE), h = Math.min(TILE, grid.ny - ty * TILE);
      const z = await zip(pack(slots.map((s) => { const t = new Int16Array(w * h); for (let j = 0; j < h; j++) { const a = (ty * TILE + j) * grid.nx + tx * TILE; t.set(s.subarray(a, a + w), j * w); } return t; }), w, h), { level: 9 });
      const n = Buffer.alloc(4); n.writeUInt32LE(z.length); out[q] = Buffer.concat([n, z]);
    });
    return Buffer.concat(out);
  });
  await mkdir(new URL(`data/${folder}/`, site), { recursive: true });
  let o = 0, big = 0;
  for (const [tx, ty] of corners) { const n = all.readUInt32LE(o); await writeFile(new URL(tilePath(folder, tx, ty), site), all.subarray(o + 4, o += 4 + n)); big = Math.max(big, n); }
  info[name] = { folder, run, hours: HOURS };
  console.log(`${folder}: ${corners.length} tiles, ${(all.length / 1e6).toFixed(1)} MB, biggest ${(big / 1e3).toFixed(0)} kB`);
}
const sane = (x, lo, hi, what) => { if (!(x >= lo && x <= hi)) throw new Error(`Impossible ${what}, ${x}`); return x; };
const east = { cos: null, sin: null }; // of every grid point, for the wind
function turns() {
  east.cos = new Float32Array(grid.nx * grid.ny); east.sin = new Float32Array(east.cos.length);
  for (let j = 0, i = 0; j < grid.ny; j++) for (let x = 0; x < grid.nx; x++, i++) { const p = fromGrid(grid, x, j), m = mapView(grid, p.lat, p.lon, 1); east.cos[i] = m.cos; east.sin[i] = m.sin; }
}
// The page must not wait for these either.
for (const [name, fields, read] of [
  ['temperature', ['temperature'], ([t], [q]) => { for (let i = 0; i < t.length; i++) q[i] = Math.round(sane(t[i] - 273.15, -90, 70, 'temperature') / STEPS.temperature); }],
  ['wind', ['gust', 'u', 'v'], ([g, u, v], [gust, speed, from]) => {
    if (!east.sin) turns();
    for (let i = 0; i < g.length; i++) {
      speed[i] = Math.round(sane(Math.hypot(u[i], v[i]), 0, 120, 'wind') / STEPS.speed); from[i] = windFrom(u[i], v[i], east.cos[i], east.sin[i]);
      gust[i] = Math.max(speed[i], Math.round(sane(g[i], 0, 150, 'gust') / STEPS.gust)); // at 3 points in 10,000 the model's gust is a little less than its wind
    }
  }]]) {
  try { await layer(name, fields, read); } catch (e) { console.warn(`::warning::${name}: ${e.message}`); }
}
for (const f of await readdir(cache)) if (!used.has(f)) await rm(new URL(f, cache));
await writeFile(new URL('data/latest.json', site), JSON.stringify(info));
await say(true);
console.log(`${id}: ${read} new downloads, ${gaps} measured and ${lost} day-ahead hours missing; ${info.wasRange?.count ?? 0} and ${info.range?.count ?? 0} forecasts in the ranges`);
