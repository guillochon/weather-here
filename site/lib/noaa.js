// NOAA's open RRFS bucket: which runs there are, and where the rain and snow are in a file.
export const BUCKET = 'https://noaa-rrfs-ops-pds.s3.amazonaws.com';
export const HOURS = 84; // the runs of 00, 06, 12 and 18 UTC; the others stop at 18 h
const HOUR = 3600e3;
const two = (n) => String(n).padStart(2, '0');

export function runId(ms) { // e.g. 2026123112
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}`;
}
export const runTime = (id) => Date.UTC(+id.slice(0, 4), +id.slice(4, 6) - 1, +id.slice(6, 8), +id.slice(8, 10));

export const MEMBERS = 5;       // other versions of the forecast, for its range
export const MEMBER_HOURS = 60; // how far those go
/** member: 0 is the main forecast, 1 to 5 the others. */
export function fileUrl(id, h, member = 0) {
  const hh = id.slice(8), m = `m00${member}`;
  if (member) return `${BUCKET}/rrfsens.${id.slice(0, 8)}/${hh}/${m}/rrfs.t${hh}z.${m}.2dfldnomads.3km.f${String(h).padStart(3, '0')}.conus.grib2`;
  return `${BUCKET}/rrfs.${id.slice(0, 8)}/${hh}/rrfs.t${hh}z.2dfld.3km.f${String(h).padStart(3, '0')}.conus.grib2`;
}

/** The day-ahead forecast of the hour that ends at `end`: from the long run that started 24 to 29 hours before that hour. */
export function dayAhead(end) {
  const start = Math.floor((end - 25 * HOUR) / (6 * HOUR)) * 6 * HOUR;
  return { id: runId(start), h: (end - start) / HOUR };
}

/** A fresh forecast of the hour that ends at `end`: 4 to 9 hours ahead, which is out by the time that hour is measured. */
export function fresh(end) {
  const start = Math.floor((end - 4 * HOUR) / (6 * HOUR)) * 6 * HOUR;
  return { id: runId(start), h: (end - start) / HOUR };
}

/** The starts of the long runs that could be out, newest first. */
export function candidates(now, count = 6) {
  const last = Math.floor(now / (6 * HOUR)) * 6 * HOUR;
  return Array.from({ length: count }, (_, k) => runId(last - k * 6 * HOUR));
}

/** Fetch with a time limit and retries. A 404 is an answer, not a failure. */
export async function get(url, opts = {}, tries = 4) {
  for (let k = 1; ; k++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(45e3) });
      if (r.ok || r.status === 404) return r;
      throw new Error(`${r.status} from ${new URL(r.url || url).host}`);
    } catch (e) {
      if (k >= tries) throw e;
      await new Promise((ok) => setTimeout(ok, 700 * 2 ** (k - 1)));
    }
  }
}

/** The newest long run whose last file is out. `after`: only runs newer than this one. */
export async function newestRun(now = Date.now(), after = '') {
  for (const id of candidates(now)) {
    if (id <= after) return null;
    // Files come out in order, so the last hour's index means the run is whole.
    const r = await get(fileUrl(id, HOURS) + '.idx', { method: 'HEAD', cache: 'no-store' });
    if (r.ok) return id;
  }
  return null;
}

// What is read: rain with melted snow; the snow of it, as water; the air temperature, gusts and wind at the end of the hour,
// the wind along the rows (u) and columns (v) of the grid; how much of the sky is clouded; how far one sees;
// the sun's light on the ground, and what it would be without clouds; the height of the model's ground.
const FIELDS = {
  rain: (h) => ['APCP', 'surface', `${h - 1}-${h} hour acc fcst`],
  snow: (h) => ['TSNOWP', 'surface', `${h - 1}-${h} hour acc fcst`],
  temperature: (h) => ['TMP', '2 m above ground', `${h} hour fcst`],
  gust: (h) => ['GUST', 'surface', `${h} hour fcst`],
  u: (h) => ['UGRD', '10 m above ground', `${h} hour fcst`],
  v: (h) => ['VGRD', '10 m above ground', `${h} hour fcst`],
  cloud: (h) => ['TCDC', 'entire atmosphere (considered as a single layer)', `${h} hour fcst`],
  visibility: (h) => ['VIS', 'surface', `${h} hour fcst`],
  light: (h) => ['DSWRF', 'surface', `${h} hour fcst`],
  cloudless: (h) => ['CSDSF', 'surface', `${h} hour fcst`],
  height: (h) => ['HGT', 'surface', `${h} hour fcst`],
};
/** The byte range of a field of hour h (h-1 to h) in an .idx file. */
export const rainRange = (idx, h, field = 'rain') => pieceRange(idx, FIELDS[field](h), `hour ${h}`, `hourly ${field}`);
/** want: [name, level, time] as in the index. */
function pieceRange(idx, want, what, name = want.join(', ')) {
  const rows = idx.trim().split('\n').map((l) => l.split(':'));
  const k = rows.findIndex((r) => r.slice(3, 6).join() === want.join());
  if (k < 0) throw new Error(`No ${name} in the index for ${what}`);
  const start = +rows[k][1], next = rows.slice(k + 1).find((r) => +r[1] > start);
  return { start, end: next ? +next[1] - 1 : '' };
}

/** The GRIB2 messages with some fields of hour h. */
export const messages = (id, h, fields, member = 0) => pieces(fileUrl(id, h, member), fields.map((f) => FIELDS[f](h)), `hour ${h}`);
/** Some messages of a GRIB2 file with an index beside it. what: its name in errors. */
export async function pieces(url, wants, what) {
  const i = await get(url + '.idx');
  if (!i.ok) throw new Error(`${what} is not there`);
  const idx = await i.text();
  return Promise.all(wants.map(async (want) => {
    const { start, end } = pieceRange(idx, want, what);
    for (let k = 1; ; k++) {
      const r = await get(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (r.status !== 206) throw new Error(`${what}: no byte range (${r.status})`);
      try { return new Uint8Array(await r.arrayBuffer()); } catch (e) { if (k >= 3) throw e; } // broken off on the way
    }
  }));
}
/** The GRIB2 message with the rain of hour h, or another field. */
export const rainMessage = async (id, h, member = 0, field = 'rain') => (await messages(id, h, [field], member))[0];

/** Run fn over items, a few at a time. */
export async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await fn(queue.shift()); }));
}
