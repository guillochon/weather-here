// The UV index, worked out here: NOAA's 3 km forecast has none. As the National Weather Service does it, from the height of the sun,
// the ozone (from NOAA's global forecast, GFS), the height of the ground and what the clouds let through. Without haze, and without what snow throws back.
const RAD = Math.PI / 180, DAY = 86400e3;

/** Where the sun is overhead at a time: {lat, lon}, in degrees. Good to about 0.02 degrees. */
export function overhead(ms) {
  const d = ms / DAY - 10957.5, g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d; // days since noon, Jan 1, 2000
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = (23.439 - 3.6e-7 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) / RAD, gmst = 280.46062 + 360.98564737 * d;
  return { lat: Math.asin(Math.sin(e) * Math.sin(l)) / RAD, lon: (((ra - gmst + 180) % 360) + 360) % 360 - 180 };
}
/** The sine of the sun's height over the horizon; sun: see overhead() */
export const height = (sun, lat, lon) => Math.sin(lat * RAD) * Math.sin(sun.lat * RAD) + Math.cos(lat * RAD) * Math.cos(sun.lat * RAD) * Math.cos((lon - sun.lon) * RAD);
/** Under a clear sky: Madronich (2007), and 6% more for each km of height. up: see height(); ozone in Dobson units; km: height of the ground */
export const clearSky = (up, ozone, km) => (up > 0 ? 12.5 * up ** 2.42 * (ozone / 300) ** -1.23 * (1 + 0.06 * Math.max(0, km)) : 0);
// What clouds let through where only their amount is known, as the Weather Service counts it: scattered 89%, broken 73%, overcast 31%; straight lines between these
const THROUGH = [[0, 1], [44, 0.89], [75, 0.73], [100, 0.31]];
export function through(cloud) {
  const k = Math.max(1, THROUGH.findIndex(([c]) => c >= cloud)), [a, p] = THROUGH[k - 1], [b, q] = THROUGH[k];
  return p + (q - p) * (cloud - a) / (b - a);
}
export const word = (uv) => { const x = Math.round(uv); return x < 3 ? 'low' : x < 6 ? 'moderate' : x < 8 ? 'high' : x < 11 ? 'very high' : 'extreme'; };

/** o: {start (ISO), step (h), lat, lon (of the first value, southwest), d (degrees), nx, ny, values: [[...]...]}, one map for each time, rows south to north */
export function ozoneAt(o, lat, lon, ms) {
  const fit = (x, n) => { x = Math.max(0, Math.min(n - 1, x)); const k = Math.min(n - 2, Math.floor(x)); return [k, x - k]; };
  const [t, a] = fit((ms - Date.parse(o.start)) / 3600e3 / o.step, o.values.length), [i, b] = fit((lon - o.lon) / o.d, o.nx), [j, c] = fit((lat - o.lat) / o.d, o.ny);
  const at = (v) => { const k = j * o.nx + i; return (v[k] * (1 - b) + v[k + 1] * b) * (1 - c) + (v[k + o.nx] * (1 - b) + v[k + o.nx + 1] * b) * c; };
  return at(o.values[t]) * (1 - a) + at(o.values[t + 1]) * a;
}

const kept = new Map();
/** The ozone of a forecast, or null while it is on the way; then(error or null) is called when it has come. */
export function ozoneNow(file, then) {
  let p = kept.get(file);
  if (!p) {
    p = (async () => { const r = await fetch(`data/${file}`); if (!r.ok) throw Object.assign(new Error(`The ozone is not there (${r.status})`), { status: r.status }); p.got = await r.json(); })();
    kept.set(file, p); p.catch(() => kept.delete(file)); p.then(() => then(null), then);
  }
  return p.got ?? null;
}
