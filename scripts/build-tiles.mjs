// Write the newest whole RRFS run, and the measured rain and estimated temperature, wind and sky of the last three days, as small tiles
// into site/data/.
//   node scripts/build-tiles.mjs [--unless ID] [--run RUN]
// --unless ID: do nothing when ID (the "id" in latest.json) is still the newest.
// Downloads are kept in cache/, so that an hourly job only reads what is new.
import { mkdir, writeFile, readFile, readdir, rm, appendFile } from 'node:fs/promises';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { decode } from '../site/lib/grib2.js';
import { fromGrid, mapView } from '../site/lib/grid.js';
import { LAYERS, STEPS, CLEAR, MISSED, pack, unpack, windFrom } from '../site/lib/layers.js';
import { through } from '../site/lib/uv.js';
import { newestRun, messages, rainMessage, runTime, runId, dayAhead, fresh, HOURS, MEMBERS, MEMBER_HOURS, pool } from '../site/lib/noaa.js';
import { TILE, STEP, tilePath } from '../site/lib/tiles.js';
import { measured, measuredSnow, mrmsUrl, MISSING, ALL, UNKNOWN } from './mrms.mjs';
import { estimate, newestEstimate } from './rtma.mjs';
import { ozone } from './ozone.mjs';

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

// Temperature, wind and sky. Of the newest forecast the tiles are kept, not the downloads, which are 20 times those of the rain.
const corners = range(Math.ceil(grid.ny / TILE)).flatMap((ty) => range(Math.ceil(grid.nx / TILE)).map((tx) => [tx, ty]));
/** slots: whole maps of steps -> all tiles in a row, each with its length before it */
async function tiled(slots, level) {
  const out = new Array(corners.length);
  await pool(corners.keys(), 8, async (q) => {
    const [tx, ty] = corners[q], w = Math.min(TILE, grid.nx - tx * TILE), h = Math.min(TILE, grid.ny - ty * TILE);
    const z = await zip(pack(slots.map((s) => { const t = new Int16Array(w * h); for (let j = 0; j < h; j++) { const a = (ty * TILE + j) * grid.nx + tx * TILE; t.set(s.subarray(a, a + w), j * w); } return t; }), w, h), { level });
    const n = Buffer.alloc(4); n.writeUInt32LE(z.length); out[q] = Buffer.concat([n, z]);
  });
  return Buffer.concat(out);
}
async function put(folder, all) {
  await mkdir(new URL(`data/${folder}/`, site), { recursive: true });
  let o = 0, big = 0;
  for (const [tx, ty] of corners) { const n = all.readUInt32LE(o); await writeFile(new URL(tilePath(folder, tx, ty), site), all.subarray(o + 4, o += 4 + n)); big = Math.max(big, n); }
  console.log(`${folder}: ${corners.length} tiles, ${(all.length / 1e6).toFixed(1)} MB, biggest ${(big / 1e3).toFixed(0)} kB`);
}
const east = { cos: null, sin: null }; // of every grid point, for the wind
function turns() {
  if (east.sin) return east;
  east.cos = new Float32Array(grid.nx * grid.ny); east.sin = new Float32Array(east.cos.length);
  for (let j = 0, i = 0; j < grid.ny; j++) for (let x = 0; x < grid.nx; x++, i++) { const p = fromGrid(grid, x, j), m = mapView(grid, p.lat, p.lon, 1); east.cos[i] = m.cos; east.sin[i] = m.sin; }
  return east;
}
/** Some fields of hour h of a run, as estimate() gives them. */
async function forecastOf(from, h, fields) {
  const got = (await messages(from, h, fields)).map((m) => decode(m));
  if (got.some((d) => JSON.stringify(d.grid) !== JSON.stringify(grid))) throw new Error(`${from} hour ${h} has another grid`);
  return { values: got.map((d) => d.values), ...(fields.includes('u') ? turns() : {}) };
}
const sane = (x, lo, hi, what) => { if (!(x >= lo && x <= hi)) throw new Error(`Impossible ${what}, ${x}`); return x; };
const KINDS = {
  temperature: { fields: ['temperature'], read: ({ values: [t] }, [q]) => { for (let i = 0; i < t.length; i++) q[i] = Math.round(sane(t[i] - 273.15, -90, 70, 'temperature') / STEPS.temperature); } },
  wind: { fields: ['gust', 'u', 'v'], read: ({ values: [g, u, v], cos, sin }, [gust, speed, from]) => {
    for (let i = 0; i < g.length; i++) {
      speed[i] = Math.round(sane(Math.hypot(u[i], v[i]), 0, 120, 'wind') / STEPS.speed); from[i] = windFrom(u[i], v[i], cos[i], sin[i]);
      gust[i] = Math.max(speed[i], Math.round(sane(g[i], 0, 150, 'gust') / STEPS.gust)); // at 3 points in 10,000 the model's gust is a little less than its wind
    }
  } },
  // The forecast says how much light comes through its clouds: nearly all of it through high, thin ones. For the past only their amount is known.
  sky: { fields: ['cloud', 'visibility', 'light', 'cloudless'], known: ['cloud', 'visibility'], read: ({ values: [c, v, light, full] }, [cloud, far, sun]) => {
    for (let i = 0; i < c.length; i++) {
      sun[i] = Math.round(100 * (!light ? through(c[i]) : full[i] < 20 ? 1 : Math.min(1, sane(light[i], 0, 1500, 'light') / full[i])) / STEPS.sun); // W/m2; 20: the sun is at the horizon
      cloud[i] = Math.round(sane(c[i], -0.01, 100.01, 'cloud') / STEPS.cloud); far[i] = Math.round(Math.min(CLEAR, sane(v[i], 0, 2e5, 'visibility') / 1e3) / STEPS.visibility);
    }
  } },
};
const empty = (n) => Array.from({ length: n }, () => new Int16Array(grid.nx * grid.ny));
async function layer(name) {
  const folder = `${name}-${run}`, what = LAYERS[name], { fields, read } = KINDS[name];
  await put(folder, await keep(folder, async () => {
    const slots = empty(what.length * HOURS);
    await pool(range(HOURS), 4, async (k) => read(await forecastOf(run, k + 1, fields), what.map((_, q) => slots[q * HOURS + k])));
    return tiled(slots, 9);
  }));
  info[name] = { folder, run, hours: HOURS };
}
/** The PAST hours up to `end`: get(ms) gives the fields of one. Each hour is kept in the cache by its own name; the tiles change every hour. */
async function before(name, folder, end, file, get) {
  const what = LAYERS[name], n = what.length, slots = empty(n * PAST); let gone = 0;
  await pool(range(PAST), 4, async (k) => {
    const at = end - (PAST - 1 - k) * HOUR, mine = what.map((_, q) => slots[q * PAST + k]);
    try {
      const b = await keep(file(at), async () => {
        const got = await get(at), out = empty(n); KINDS[name].read(got, out);
        if (got.outside) for (const q of out) for (let i = 0; i < q.length; i++) if (got.outside[i]) q[i] = MISSED;
        return bytes(pack(out, grid.nx, grid.ny));
      });
      const all = unpack(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), n, grid.nx, grid.ny), size = grid.nx * grid.ny;
      mine.forEach((s, q) => s.set(all.subarray(q * size, (q + 1) * size)));
    } catch (e) { gone++; for (const s of mine) s.fill(MISSED); console.warn(`::warning::${file(at)}: ${e.message}`); }
  });
  if (gone === PAST) return null;
  await put(folder, await tiled(slots, 6));
  return { folder, hours: PAST };
}
// The page must not wait for these either.
const attempt = async (what, fn) => { try { return await fn(); } catch (e) { console.warn(`::warning::${what}: ${e.message}`); return null; } };
const nearEnd = await attempt('RTMA', () => newestEstimate(obsEnd ?? Math.floor(Date.now() / HOUR) * HOUR));
for (const name in KINDS) {
  await attempt(name, () => layer(name)); if (!info[name] || !nearEnd) continue;
  const end = runId(nearEnd), { fields, known = fields } = KINDS[name];
  const near = await attempt(`${name}, past`, () => before(name, `${name}-near-${end}`, nearEnd, (at) => `near-${name}-${runId(at)}`, (at) => estimate(grid, at, known)));
  if (!near) continue;
  info[name].past = { ...near, end: new Date(nearEnd).toISOString() };
  const said = await attempt(`${name}, day-ahead`, () => before(name, `${name}-said-${end}`, nearEnd, (at) => { const d = dayAhead(at); return `said-${name}-${d.id}-${d.h}`; }, (at) => { const d = dayAhead(at); return forecastOf(d.id, d.h, fields); }));
  if (said) info[name].was = said;
}
// For the UV index: the height of the model's ground, and the ozone
if (info.sky) {
  const ground = `ground-${run}`, from = info.sky.past ? nearEnd - (PAST - 1) * HOUR : runTime(run);
  await attempt('Ground', async () => {
    await put(ground, await keep(ground, async () => { const [q] = empty(1), { values: [z] } = await forecastOf(run, 1, ['height']); for (let i = 0; i < q.length; i++) q[i] = Math.round(sane(z[i], -500, 5000, 'height') / 1e3 / STEPS.height); return tiled([q], 9); }));
    info.sky.ground = { folder: ground, hours: 1 };
  });
  await attempt('Ozone', async () => { const o = await ozone(run, from, runTime(run) + HOURS * HOUR, keep), file = `ozone-${id}.json`; await writeFile(new URL(`data/${file}`, site), JSON.stringify(o)); info.sky.ozone = file; });
}
for (const f of await readdir(cache)) if (!used.has(f)) await rm(new URL(f, cache));
await writeFile(new URL('data/latest.json', site), JSON.stringify(info));
await say(true);
console.log(`${id}: ${read} new downloads, ${gaps} measured and ${lost} day-ahead hours missing; ${info.wasRange?.count ?? 0} and ${info.range?.count ?? 0} forecasts in the ranges`);
