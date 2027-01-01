import { nearest, mapView, fromGrid } from './lib/grid.js';
import { newestRun, runTime, HOURS } from './lib/noaa.js';
import { latest, rainAt, rainIn, rainNow } from './lib/tiles.js';
import { drawMap, loadBase, watchSize, HALF, ZOOMS } from './map.js';
import { addressBox } from './search.js';
import { toHash, fromHash, layerOf, withLayer } from './lib/link.js';
import { seriesNow, fieldNow, CLEAR } from './lib/layers.js';
import { overhead, height, clearSky, ozoneAt, ozoneNow, word } from './lib/uv.js';
import { draw, hourName, running, ticks } from './chart.js';
import { drawLines, instant, reach } from './lines.js';
import { layerSwitch } from './switch.js';

const $ = (id) => document.getElementById(id);
const HOUR = 3600e3;
const UNITS = {
  mm: { name: 'mm', per: 1, fmt: (x) => `${x.toFixed(1)} mm`, shows: (x) => x >= 0.05 },
  in: { name: 'inches', per: 1 / 25.4, fmt: (x) => `${(x / 25.4).toFixed(2)} in`, shows: (x) => x >= 0.127 },
};
const whole = (x) => String(Math.round(x) || 0); // no -0
// Temperature, wind and sky: name of the unit, from degrees C, m/s or %, and how it is written
const MORE = {
  temperature: { in: { name: '°F', of: (x) => x * 1.8 + 32, fmt: (x) => `${whole(x)}°` }, mm: { name: '°C', of: (x) => x, fmt: (x) => `${whole(x)}°` } },
  wind: { in: { name: 'mph', of: (x) => x * 2.23694, fmt: (x) => `${whole(x)} mph` }, mm: { name: 'km/h', of: (x) => x * 3.6, fmt: (x) => `${whole(x)} km/h` } },
  sky: { in: { name: '%', of: (x) => x, fmt: (x) => `${whole(x)}%` }, mm: { name: '%', of: (x) => x, fmt: (x) => `${whole(x)}%` } },
};
const SEE = { in: { name: 'mi', full: 10, of: (x) => (x > CLEAR - 0.05 ? 10 : x * 0.621371) }, mm: { name: 'km', full: CLEAR, of: (x) => x } }; // visibility, from km
for (const u of Object.values(SEE)) u.fmt = (x) => (x >= u.full ? `${u.full}+ ${u.name}` : `${x < 3 ? x.toFixed(1) : whole(x)} ${u.name}`);
const WORDS = { rain: 'rain', temperature: 'temperature', wind: 'wind', sky: 'clouds' };
const POINTS = ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'];
const MAPS = { // what the map can show of them, first one at first
  temperature: [['hour', 'Each hour'], ['max', 'Highest'], ['min', 'Lowest']],
  wind: [['gust', 'Gusts'], ['speed', 'Wind'], ['most', 'Strongest gust']],
  sky: [['cloud', 'Clouds'], ['uv', 'UV'], ['visibility', 'Visibility']],
};
let layer = 'rain';    // or 'temperature', 'wind' or 'sky'
const shows = { temperature: 'hour', wind: 'gust', sky: 'cloud' }; // on their maps
let unit = /^en-US\b/i.test(navigator.language) ? 'in' : 'mm';
// What is on show: {place, point, grid, run: {start, rain, snow, maps, snowMaps}, past: {end, rain, snow, maps, snowMaps, was, wasSnow,
// wasMaps, wasSnowMaps} or null, box (of the maps), base} and, put together by join(): {start, split, from, rain, snow, maps, snowMaps, total}
// Rain is always with melted snow; snow is the part of it that falls as snow, as water.
let shown = null;
let token = 0;         // the newest request; answers to older ones are dropped
let info = null;       // the published forecast
let direct = null;     // run read straight from NOAA, once the user asked for it
let worker = null;
let loaded = 0;        // when the forecast was looked up
let head = null;       // moves the tracking line in the charts
let half = HALF;       // grid spacings from the middle of the map to its edge
let moving = false;    // the map is being dragged or zoomed
let peak = {}, peaks = {}, least = {}; // what the scales of the charts reach, of rain, of the others and of the mini charts, kept while the map is moved
let fromDevice = false; // the place came from the device: it stays out of the link
const WIDE = 45, BEYOND = 20, NONE = []; // half the side of the area that is loaded once the map moves, or that much more than is on show
const FAR = ZOOMS[0] + BEYOND;           // the same when reading from NOAA, where zooming out later would mean reading again
let name = 'Downtown San Diego'; // of the place in the fields, if it has one

document.querySelector(`#units input[value=${unit}]`).checked = true;

const status = (text, bad = false) => { $('status').textContent = text; $('status').className = bad ? 'bad' : ''; };
const offer = (text) => { $('offer').hidden = !text; $('offer').firstElementChild.textContent = text || ''; };
const when = (ms, extra = {}) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', ...extra });

/** Which run of the forecast is on show, and when the next one should be here: long runs start every 6 hours, and are whole
 * and published about 3 and a half hours later, give or take half an hour. */
function runText(ran) {
  const next = ran + 9.5 * HOUR, now = Date.now(), t = new Date(next), other = t.toDateString() !== new Date(now).toDateString();
  return `Newest forecast: ${new Date(ran).toLocaleString(undefined, { weekday: 'short', hour: 'numeric' })} run, ${next > now ? `next one expected around ${t.toLocaleString(undefined, { ...(other ? { weekday: 'short' } : {}), hour: 'numeric', minute: '2-digit' })}` : 'next one due any time now'}.`;
}

function readPlace() {
  const lat = $('lat').valueAsNumber, lon = $('lon').valueAsNumber;
  const okLat = Math.abs(lat) <= 90, okLon = lon >= -180 && lon <= 360;
  $('lat').setAttribute('aria-invalid', !okLat); $('lon').setAttribute('aria-invalid', !okLon);
  return okLat && okLon ? { lat, lon: lon > 180 ? lon - 360 : lon, name } : null;
}

function outside() {
  play(false);
  shown = null; $('result').hidden = true;
  status('This place is outside the area of NOAA’s 3 km forecast, which covers the 48 contiguous states and nearby parts of Canada, Mexico and the sea.', true);
}

const retry = () => { for (const l in MORE) for (const set of [info?.[l], info?.[l]?.past, info?.[l]?.was, info?.[l]?.ground]) if (set) set.failed = false; };
async function load(moved = false) {
  retry();
  if (!moved) { peak = {}; peaks = {}; least = {}; } // another place: fit the charts to it
  const id = ++token, place = readPlace();
  if (!place) { status('Latitude must be between -90 and 90, and longitude between -180 and 180.', true); return; }
  play(false); $('result').classList.add('old');
  if (direct) return readDirect(id, place);
  status('Loading the forecast…');
  try {
    if (!info) { info = await latest(); loaded = Date.now(); offered(); }
    let got;
    try { got = await fetchPlace(place, false); }
    catch (e) { if (e.status !== 404) throw e; info = await latest(true); offered(); got = await fetchPlace(place, true); } // a new one was just published
    if (id !== token) return;
    offer('');
    if (!got) outside();
    else { shown = got; status(''); render(); fillMap(id); fillBase(id); }
  } catch (e) {
    if (id !== token) return;
    status(`The forecast could not be loaded: ${e.message}. Check the connection and press Show to try again.`, true);
    if (shown) $('result').hidden = true;
    shown = null; info = null; offered();
    offer('NOAA’s own files may still work.');
    return;
  }
  lookForNewer(id);
}

const runSet = () => ({ folder: info.folder, hours: info.hours, snow: info.snow });
async function fetchPlace(place, again) {
  const point = nearest(info.grid, place.lat, place.lon);
  if (!point) return null;
  const [run, past] = await Promise.all([rainAt(info.grid, runSet(), point), fetchPast(point, again)]);
  return { place, point, grid: info.grid, run: { start: runTime(info.run), ...run }, past };
}
// The page still works without the measured rain.
async function fetchPast(point, again) {
  if (!info?.past) return null;
  const was = info.was ? rainAt(info.grid, info.was, point).catch(() => null) : null; // what had been forecast; can be missing
  try { const fell = await rainAt(info.grid, info.past, point), said = await was; return { end: Date.parse(info.past.end), ...fell, was: said && said.rain, wasSnow: said && said.snow }; }
  catch (e) { if (e.status === 404 && !again) throw e; return null; }
}

/** The lowest and highest running totals of all versions of the forecast, for the n hours on show; null where there are none. */
function band(n) {
  const s = shown, lo = new Array(n).fill(null), hi = new Array(n).fill(null);
  if (!info?.past || Date.parse(info.past.end) !== s.past.end) return null;
  const { point } = s, come = () => { if (s === shown && s.point === point && s.rain) refresh(); };
  const fill = (set, from, base) => {
    const v = set && rainNow(info.grid, set, point, come); if (!v) return 0;
    const m = v.length / 2; let a = base, b = base;
    for (let k = 0; k < m && from + k < n; k++) { lo[from + k] = a += v[k]; hi[from + k] = b += v[m + k]; }
    return set.count;
  };
  const was = fill(info.wasRange, 0, 0), next = runTime(info.run) === s.run.start ? fill(info.range, s.split, s.total[s.split - 1] ?? 0) : 0;
  // The other versions end before the main forecast. From there the range is carried on with the main forecast's rain.
  let end = n;
  if (next) { end = lo.findLastIndex((x) => x !== null) + 1; for (let k = end; k < n && s.rain[k] !== null; k++) { lo[k] = lo[k - 1] + s.rain[k]; hi[k] = hi[k - 1] + s.rain[k]; } }
  return was || next ? { lo, hi, end, was, next, count: next || was } : null;
}
async function pastMaps(past, box) {
  if (!past) return {};
  const [fell, said] = await Promise.all([rainIn(info.grid, info.past, box), past.was ? rainIn(info.grid, info.was, box) : null]);
  return { ...fell, wasMaps: said?.maps, wasSnowMaps: said?.snowMaps };
}

/** Measured rain up to the newest measured hour, and the forecast after it, as one row of hours. */
function join() {
  const { run, past } = shown, start = past ? past.end - past.rain.length * HOUR : run.start, split = past ? past.rain.length : 0;
  const shift = Math.round((run.start - start) / HOUR), n = Math.max(split, shift + run.rain.length);
  const row = (a, b) => Array.from({ length: n }, (_, k) => (k < split ? a?.[k] : b?.[k - shift]) ?? null);
  Object.assign(shown, { start, split, rain: row(past?.rain, run.rain), snow: row(past?.snow, run.snow), maps: row(past?.maps, run.maps), snowMaps: row(past?.snowMaps, run.snowMaps) });
  shown.was = past?.was || null; // of the first `split` hours, as are the maps
  shown.wasTotal = shown.was && running(shown.was, split); shown.wasMaps = shown.was && past.wasMaps; shown.wasSnowMaps = shown.was && past.wasSnowMaps;
  if (!moving) shown.sum = null;
  shown.from = split || Math.max(0, Math.min(n, Math.floor((Date.now() - start) / HOUR))); // where "still to come" begins
  shown.total = running(shown.rain, split);
  shown.band = split ? band(n) : null;
}

// The map needs the tiles around the place too; the charts do not wait for them.
async function fillMap(id) {
  const s = shown, box = around(s, Math.max(HALF, half));
  const [run, past] = await Promise.allSettled([rainIn(info.grid, runSet(), box), pastMaps(s.past, box)]);
  if (id !== token || s.box) return; // widen() may have been faster
  if (run.value) { Object.assign(s.run, run.value); s.box = box; } else s.mapFailed = true;
  if (s.past && past.value) Object.assign(s.past, past.value);
  s.sum = null; refresh();
}
async function fillBase(id) {
  const s = shown;
  try { const b = await loadBase(s.grid, around(s, Math.max(HALF, half))); s.base ??= b; } catch { s.baseFailed = true; }
  if (id === token) renderHour();
}

const within = (a, b) => a.i0 >= b.i0 && a.j0 >= b.j0 && a.i0 + a.w <= b.i0 + b.w && a.j0 + a.h <= b.j0 + b.h;
const around = (s, r) => mapView(s.grid, s.place.lat, s.place.lon, r).box;
/** Load a wider area around the place, when the map comes near the edge of what is there. */
async function widen() {
  const s = shown;
  if (!s || s.widening || s.direct || (s.box && within(around(s, Math.max(HALF, half) + 8), s.box))) return;
  s.widening = true;
  const box = around(s, Math.max(WIDE, half + BEYOND));
  try {
    const [run, past, base] = await Promise.all([rainIn(info.grid, runSet(), box), pastMaps(s.past, box), loadBase(s.grid, box).catch(() => null)]);
    if (s !== shown) return;
    Object.assign(s.run, run); if (s.past) Object.assign(s.past, past); if (base) s.base = base;
    s.box = box; s.sum = null; s.mapFailed = false; s.widening = false;
    refresh(); widen(); // it may have moved on meanwhile
  } catch (e) {
    if (s !== shown) return;
    if (e.status === 404) { info = null; load(true); return; } // a newer one was published since: start again with that, here
    s.widening = false; s.mapFailed = true; renderHour();
  }
}

/** The hourly rain at the place, from what the map has. False when the map does not have it. */
function take() {
  const { box, point, run, past } = shown;
  if (!box || !run.maps || (past && !past.maps)) return false;
  const i = point.i - box.i0, j = point.j - box.j0;
  if (i < 0 || j < 0 || i >= box.w || j >= box.h) return false;
  const at = (maps) => maps.map((m) => { const x = m ? m[j * box.w + i] : -1; return x < 0 ? null : x; });
  run.rain = at(run.maps); run.snow = at(run.snowMaps);
  if (past) { past.rain = at(past.maps); past.snow = at(past.snowMaps); if (past.wasMaps) { past.was = at(past.wasMaps); past.wasSnow = at(past.wasSnowMaps); } }
  return true;
}
/** After the place or the maps changed. */
function refresh() {
  const known = take() || !shown.moved;
  $('result').classList.toggle('wait', !known);
  if (known || layer !== 'rain') render(); else { join(); whereabouts(); renderHour(); }
}

/** Move the map's middle, and with it the place, by some pixels. */
function moveBy(dx, dy) {
  const s = shown, v = mapView(s.grid, s.place.lat, s.place.lon, HALF), per = 2 * half / ($('map').clientWidth || 340), e = -dx * per, n = dy * per;
  const x = Math.max(0, Math.min(s.grid.nx - 1, v.x + e * v.cos - n * v.sin)), y = Math.max(0, Math.min(s.grid.ny - 1, v.y + e * v.sin + n * v.cos));
  const { lat, lon } = fromGrid(s.grid, x, y);
  if (name || $('address').value) { name = ''; address.clear(); $('address').value = ''; }
  s.place = { lat, lon, name: '' }; s.point = nearest(s.grid, lat, lon); s.moved = true;
  $('lat').value = lat.toFixed(4); $('lon').value = lon.toFixed(4);
  refresh(); widen();
}

/** The rain on the map from hour a to hour b, -1 where nothing is known. name: which of the maps in `shown`. */
function field(a, b, name) {
  const maps = shown[name], size = maps.find(Boolean)?.length;
  if (!size) return null;
  if (a === b) return maps[a] || new Float32Array(size).fill(-1);
  // While playing, the last sum plus one hour is enough.
  const kept = shown.sum ??= {}; let c = kept[name];
  if (!c || c.a !== a || c.k > b) c = kept[name] = { a, k: a - 1, v: new Float32Array(size).fill(-1) };
  while (c.k < b) { const m = maps[++c.k]; if (m) for (let i = 0; i < size; i++) if (m[i] >= 0) c.v[i] = Math.max(0, c.v[i]) + m[i]; }
  return c.v;
}

const mode = () => (layer === 'rain' ? document.querySelector('#mode input:checked').value : shows[layer]);
const setMode = (m) => { document.querySelector(`${layer === 'rain' ? '#mode' : '#mode2'} input[value=${m}]`).checked = true; if (layer !== 'rain') shows[layer] = m; };
const byHour = () => ['hour', 'sofar', 'gust', 'speed', 'cloud', 'uv', 'visibility'].includes(mode()); // the modes that follow the player
/** The hours of the chart and the player. For temperature and wind the value of an hour is that at its end;
 * those before `split` are estimates, and the forecast begins at hour `shift`. */
function axis(l = layer) {
  if (l === 'rain') return { start: shown.start, n: shown.rain.length };
  const ran = runTime(info.run), past = before(l), start = past ? Date.parse(past.end) - past.hours * HOUR : ran, shift = (ran - start) / HOUR;
  return { start, n: shift + info[l].hours, split: past ? past.hours : 0, shift };
}
const before = (l = layer) => { const p = info?.[l]?.past; return p && !p.failed ? p : null; };

// Everything that follows the chosen hour: the tracking line, the text beside the player and the map
function renderHour() {
  if (!shown?.rain) return; // nothing put together yet
  if (layer !== 'rain') { renderLayerHour(); return; }
  const { rain, snow, total, split, from, start } = shown, n = rain.length, m = mode(), u = UNITS[unit], k = Math.min(n, +$('hour').value) - 1;
  const sum = (a, b) => rain.slice(a, b).reduce((s, x) => s + (x ?? 0), 0), is = k < split ? 'measured' : 'forecast';
  head?.(byHour() ? k : null);
  $('hour').setAttribute('aria-valuetext', `${hourName(start, k)}, ${is}`);
  let title, here, a = k, b = k;
  if (m === 'past') { [a, b] = [0, split - 1]; title = `Fell in ${split} hours to ${when(start + split * HOUR)}`; here = total[b] === null ? 'not measured here' : u.fmt(total[b]); }
  else if (m === 'total') { [a, b] = [Math.min(from, n - 1), n - 1]; title = `Expected from ${when(start + from * HOUR)}`; here = u.fmt(sum(from, n)); }
  else {
    if (m === 'sofar') a = 0;
    title = `${hourName(start, k)}, ${is}`;
    here = `${rain[k] === null ? (k < split ? 'not measured' : 'missing') : u.fmt(rain[k])}${u.shows(snow[k] ?? 0) ? ` (${u.fmt(snow[k])} as snow)` : ''} this hour, ${total[k] === null ? 'total not known' : `${u.fmt(total[k])} ${k < split ? 'fell so far' : 'total by then'}`}`;
  }
  // The hours that are over can also be looked at as they had been forecast
  const { was, wasTotal } = shown, before = !!was && b < split, old = before && !!shown.wasMaps && document.querySelector('#source input:checked').value === 'was';
  const { band } = shown, span = (a, b) => `${u.fmt(a).split(' ')[0]} to ${u.fmt(b)}`;
  $('source').classList.toggle('off', !before);
  $('then').textContent = !before ? (byHour() && band?.next && band.lo[k] !== null ? `${k < band.end ? `${band.next} forecasts` : 'Range carried on'}: ${span(band.lo[k], band.hi[k])}` : '') : m === 'past' ? `Day-ahead forecast: ${wasTotal[b] === null ? 'missing' : u.fmt(wasTotal[b])}` : `Day-ahead: ${was[k] === null ? 'missing' : u.fmt(was[k])}, ${wasTotal[k] === null ? '–' : u.fmt(wasTotal[k])} so far`;
  const white = snow.slice(a, b + 1).reduce((s, x) => s + (x ?? 0), 0); // over the time on the map
  if (m !== 'hour' && u.shows(white)) here += `, ${u.fmt(white)} of it as snow`;
  $('hourname').textContent = title; $('here').textContent = here;
  if ($('result').classList.contains('wait')) { $('here').textContent = 'Loading…'; $('then').textContent = ''; }
  const ready = !!shown.box && shown.maps.some(Boolean);
  let note = shown.mapFailed ? 'The map could not be loaded. Press Show to try again.' : shown.baseFailed ? 'Roads and borders could not be loaded.' : '';
  $('map').classList.toggle('old', !ready);
  if (ready) {
    $('map').setAttribute('aria-label', `Map of the rain and snow within about ${Math.round(half * 3)} km. The arrow keys move it. ${title}. At the marker: ${here}. ${$('then').textContent}${old ? '. The map shows the day-ahead forecast.' : ''}`);
    const view = mapView(shown.grid, shown.place.lat, shown.place.lon, half);
    const gaps = drawMap($('map'), $('legend'), { view, half, moving, values: field(a, b, old ? 'wasMaps' : 'maps'), snow: field(a, b, old ? 'wasSnowMaps' : 'snowMaps'), box: shown.box, base: shown.base || NONE, grid: shown.grid, unit, one: m === 'hour' });
    if (!note && shown.widening && !within(view.box, shown.box)) note = 'Loading the rest of the map…';
    if (gaps && !note) note = b < split && !old ? 'Gray: out of reach of the radars and gauges.' : 'Gray: missing.';
  }
  $('mapnote').textContent = note;
}

// Temperature and wind
let due = 0, again = 0;
/** A tile of them has come, or not. */
function arrived(e) {
  if (e?.status === 404 && Date.now() - again > 60e3) { again = Date.now(); info = null; load(true); return; } // a newer one was published since
  if (e) for (const l in MORE) if (info?.[l]) info[l].failed = true;
  soonRender();
}
/** The same for a tile of the past hours, which the page can do without. */
const arrivedOf = (set) => (e) => { if (e && e.status !== 404) { set.failed = true; soonRender(); } else arrived(e); };
function soonRender() {
  due ||= requestAnimationFrame(() => { due = 0; if (shown) render(); });
}
/** Their values at the place, for all hours of axis(), in the unit on show, or null while they are on the way.
 * For the sky: main is the clouds; seen, uv, clear (the UV index without clouds), and wasSeen, wasUv. was, wasSecond: what had been forecast for the past ones, a day ahead; null when it is not there, or not asked for (said). */
function series(l = layer, said = true) {
  const set = info?.[l]; if (!set || set.failed || !shown) return null;
  const wind = l === 'wind', sky = l === 'sky', { of } = MORE[l][unit], past = before(l), first = wind ? 'gust' : sky ? 'cloud' : 'temperature', { n, split, shift } = axis(l), same = (x) => x;
  const at = (s, what, then) => seriesNow(shown.grid, s, l, what, shown.point, then), ahead = at(set, first, arrived), near = past && at(past, first, arrivedOf(past));
  if (!ahead || (past && !near)) return null;
  const row = (what, f) => { const a = past && at(past, what, arrivedOf(past)), b = at(set, what, arrived); return Array.from({ length: n }, (_, k) => { const v = k < split ? a[k] : b[k - shift] ?? null; return v === null ? null : f(v); }); };
  const old = said && past && set.was && !set.was.failed ? set.was : null, then = (what, f = of) => at(old, what, arrivedOf(old))?.map((v) => (v === null ? null : f(v))) ?? null;
  if (sky) {
    const main = row(first, of), was = old && then(first), see = SEE[unit].of; if (!said) return { main }; // the mini charts need no more
    const clear = clearAt(n), dim = (c) => c && clear && c.map((x, k) => (x === null ? null : clear[k] * x));
    const part = (x) => x / 100; return { main, was, clear, uv: dim(row('sun', part)), wasUv: dim(old && then('sun', part)), seen: row('visibility', see), wasSeen: old && then('visibility', see) };
  }
  return { main: row(first, of), second: wind ? row('speed', of) : null, from: wind ? row('from', same) : null, was: old && then(first), wasSecond: old && wind ? then('speed') : null };
}
/** What the UV index needs besides the clouds: the ozone, and the ground in a box of grid points; null while they are on the way. */
function forUv(box) {
  const { ground, ozone } = info.sky; if (!ground || !ozone || ground.failed) return null;
  const o = ozoneNow(ozone, arrivedOf(ground)), z = fieldNow(shown.grid, ground, 'ground', 'height', 'hour', 0, box, arrivedOf(ground));
  return o && z.whole ? { o, z: z.values } : null;
}
/** The UV index under a clear sky at the place, for the n hours of the sky, or null. */
function clearAt(n) {
  const { point: { i, j }, grid } = shown, f = forUv({ i0: i, j0: j, w: 1, h: 1 }); if (!f) return null;
  const { start } = axis('sky'), { lat, lon } = fromGrid(grid, i, j);
  return Array.from({ length: n }, (_, k) => { const t = start + (k + 1) * HOUR; return clearSky(height(overhead(t), lat, lon), ozoneAt(f.o, lat, lon, t), f.z[0]); });
}
/** The UV index on the map at the time t, from what the clouds let through there (%); null while something is on the way. */
function uvField(sunny, box, t) {
  const f = forUv(box), { grid } = shown; if (!f) return null;
  const sun = overhead(t), out = new Float32Array(sunny.length), m = fromGrid(grid, box.i0 + box.w / 2, box.j0 + box.h / 2), ozone = ozoneAt(f.o, m.lat, m.lon, t); // over the map it is nearly the same
  const night = height(sun, m.lat, m.lon) < -0.15;
  for (let j = 0, q = 0; j < box.h; j++) for (let i = 0; i < box.w; i++, q++) {
    const c = sunny[q]; if (c !== c) { out[q] = NaN; continue; } if (night) continue;
    const p = fromGrid(grid, box.i0 + i, box.j0 + j); out[q] = clearSky(height(sun, p.lat, p.lon), ozone, f.z[q]) * c / 100;
  }
  return out;
}
/** What the page is not about, for the n hours from `start`, as mini charts; and what they say of hour k. */
function others(start, n) {
  const rainUnit = UNITS[unit], minis = [], says = [];
  least.moving = moving; least.time = performance.now();
  for (const l of ['rain', 'temperature', 'wind', 'sky']) {
    if (l === layer || (l !== 'rain' && !info?.[l])) continue;
    if (l === 'rain') {
      const shift = Math.round((start - shown.start) / HOUR), known = !shown.moved || take(), of = (row) => Array.from({ length: n }, (_, k) => (known ? row[k + shift] : null) ?? null);
      const rain = of(shown.rain), snow = of(shown.snow), most = Math.max(0, ...rain.map((x) => x ?? 0));
      minis.push({ kind: l, rain, snow, title: most > 0 ? `Rain and snow${snow.some((x) => rainUnit.shows(x ?? 0)) ? ' (purple)' : ''}, heaviest hour ${rainUnit.fmt(most)}` : 'Rain and snow: none' });
      says.push((k) => (rain[k] === null ? null : [rainUnit.fmt(rain[k]), rainUnit.shows(snow[k] ?? 0) ? `rain and snow in the hour before, ${rainUnit.fmt(snow[k])} of it snow` : 'rain in the hour before']));
      continue;
    }
    const s = series(l, false), wind = l === 'wind', sky = l === 'sky', title = wind ? 'Gusts' : sky ? 'Clouds' : 'Temperature', u = MORE[l][unit], write = (x) => (wind || sky ? u.fmt(x) : `${whole(x)}${u.name}`);
    if (!s) { minis.push({ kind: l, title: `${title}: ${info[l].failed ? 'not available' : 'loading…'}`, values: null }); continue; }
    const a = axis(l), shift = Math.round((start - a.start) / HOUR), values = Array.from({ length: n }, (_, k) => s.main[k + shift] ?? null), all = values.filter((x) => x !== null);
    if (!all.length) { minis.push({ kind: l, title: `${title}: missing`, values: null }); continue; }
    const cut = Math.max(0, Math.min(n, a.split - shift));
    if (sky) {
      minis.push({ kind: l, title: `Clouds, ${write(all.reduce((p, x) => p + x, 0) / all.length)} of the sky on average`, values, lo: 0, hi: 100, split: cut });
      says.push((k) => (values[k] === null ? null : [write(values[k]), 'of the sky clouded'])); continue;
    }
    const from = Math.min(...all), to = Math.max(...all), floor = wind ? (unit === 'in' ? 20 : 30) : unit === 'in' ? 20 : 10;
    let { lo, hi } = reach(least, l + unit, wind ? 0 : from, to); if (hi - lo < floor) { lo = wind ? 0 : (lo + hi - floor) / 2; hi = lo + floor; }
    minis.push({ kind: l, title: wind ? `Gusts, up to ${write(to)}` : `Temperature, ${whole(from)} to ${write(to)}`, values, lo, hi, split: cut, level: wind ? null : unit === 'in' ? 32 : 0 });
    says.push((k) => (values[k] === null ? null : [write(values[k]), wind ? 'gusts' : 'temperature']));
  }
  return { minis, more: (k) => says.map((f) => f(k)).filter(Boolean) };
}
/** The value nearest to now, from 0. */
const soonest = ({ start, n }) => Math.max(0, Math.min(n - 1, Math.round((Date.now() - start) / HOUR) - 1));
const ends = (v, from, to, sign) => { let b = from; for (let k = from; k < to; k++) if (v[k] !== null && (v[b] === null || sign * v[k] > sign * v[b])) b = k; return b; };

function renderLayer() {
  const s = series(), a = axis(), { start, n, split } = a, u = MORE[layer][unit], now = Date.now(), wind = layer === 'wind', sky = layer === 'sky', rainUnit = UNITS[unit], ran = runTime(info.run), { was: had } = info[layer];
  $('run').textContent = `${runText(ran)} ${split ? `Past hours estimated from ${sky ? 'satellites and ' : ''}weather stations, up to ${when(start + split * HOUR)}.` : `The past ${WORDS[layer]} could not be loaded.`} Model point ${shown.point.km.toFixed(1)} km from here.`;
  $('hour').max = n; $('hour').value = (hourAt === null ? nowHour() : Math.max(0, Math.min(n - 1, Math.round((hourAt - start) / HOUR)))) + 1; // the chosen time stays as it is, for the rain
  if (hourAt === null) hourAt = start + ($('hour').value - 1) * HOUR;
  const card = (k, ...text) => ['a', 'b', 'c'].forEach((c, q) => { $(c + k).textContent = text[q]; });
  $('nearkey').hidden = $('before').hidden = !split; $('saidkey').hidden = $('source').hidden = $('then').hidden = !split || !had || had.failed;
  const i = soonest(a), over = now > start + n * HOUR, at = (k) => instant(start, k), day = Math.min(n, i + 25);
  $('result').classList.toggle('wait', !s);
  if (!s) {
    for (const [k, name] of (wind ? ['Wind now', 'Strongest gust', 'Strongest wind'] : sky ? ['Clouds now', 'Highest UV, next 24 h', 'Lowest visibility, 24 h'] : ['Now', 'High, next 24 hours', 'Low, next 24 hours']).entries()) card(k, name, '–', '');
    $('before').hidden = true;
    renderHour(); return;
  }
  const other = MORE[layer][unit === 'in' ? 'mm' : 'in'], back = (x) => (wind ? x / (unit === 'in' ? 2.23694 : 3.6) : unit === 'in' ? (x - 32) / 1.8 : x);
  const amount = (id, x) => { const q = document.createElement('small'); q.textContent = ` ${wind ? other.fmt(other.of(back(x))) : `${whole(other.of(back(x)))}${other.name}`}`; $(id).replaceChildren(wind ? u.fmt(x) : `${whole(x)}${u.name}`, q); };
  let peak = null; const see = SEE[unit];
  if (sky) {
    peak = false;
    card(0, over ? 'This forecast has ended' : 'Clouds now', u.fmt(s.main[i]), `of the sky, ${i < split ? 'estimated' : 'forecast'} for ${at(i)}`);
    if (s.uv) { const h = ends(s.uv, i, day, 1), c = Math.max(...s.clear.slice(i, day)); card(1, 'Highest UV, next 24 h', '', `${at(h)}${Math.round(c) > Math.round(s.uv[h]) ? `; ${whole(c)} if the sky were clear` : ''}`); const q = document.createElement('small'); q.textContent = ` ${word(s.uv[h])}`; $('b1').replaceChildren(whole(s.uv[h]), q); }
    else card(1, 'Highest UV, next 24 h', '–', info.sky.ozone && info.sky.ground && !info.sky.ground.failed ? 'loading…' : 'not available');
    const low = ends(s.seen, i, day, -1); card(2, 'Lowest visibility, 24 h', see.fmt(s.seen[low]), s.seen[low] >= see.full ? 'clear all the time' : at(low));
  } else if (wind) {
    const g = ends(s.main, i, n, 1), w = ends(s.second, i, n, 1); peak = g;
    card(0, over ? 'This forecast has ended' : 'Wind now', '', `from the ${POINTS[s.from[i]]}, gusts ${u.fmt(s.main[i])}`); amount('b0', s.second[i]);
    card(1, 'Strongest gust', '', at(g)); amount('b1', s.main[g]); card(2, 'Strongest wind', '', `${at(w)}, from the ${POINTS[s.from[w]]}`); amount('b2', s.second[w]);
  } else {
    const h = ends(s.main, i, day, 1), l = ends(s.main, i, day, -1);
    card(0, over ? 'This forecast has ended' : 'Now', '', `${i < split ? 'estimated' : 'forecast'} for ${at(i)}`); amount('b0', s.main[i]);
    card(1, 'High, next 24 hours', '', at(h)); amount('b1', s.main[h]); card(2, 'Low, next 24 hours', '', at(l)); amount('b2', s.main[l]);
  }
  if (split) {
    const off = s.was && s.was.flatMap((x, k) => (x === null || s.main[k] === null ? [] : Math.abs(x - s.main[k]))), mean = off?.length >= 24 ? (off.reduce((p, x) => p + x, 0) / off.length).toFixed(1) : null;
    const g = ends(s.main, 0, split, 1), day = Math.max(0, split - 24), known = s.main.slice(day, split).filter((x) => x !== null);
    $('a3').textContent = sky ? 'Clouds, past 24 hours' : wind ? `Strongest gust, past ${split / 24} days` : 'Past 24 hours';
    if (!known.length || s.main[g] === null) { $('b3').textContent = '–'; $('c3').textContent = 'not known here'; }
    else if (sky) { $('b3').textContent = u.fmt(known.reduce((p, x) => p + x, 0) / known.length); $('c3').textContent = 'of the sky on average, estimated'; }
    else if (wind) { amount('b3', s.main[g]); $('c3').textContent = `${at(g)}, estimated`; }
    else { $('b3').textContent = `${whole(Math.min(...known))} to ${whole(Math.max(...known))}${u.name}`; $('c3').textContent = 'estimated from weather stations'; }
    $('d3').textContent = mean === null ? '' : `day-ahead forecast${wind ? ' of gusts' : ''} off by ${sky ? `${whole(mean)} points` : `${mean}${wind ? ` ${u.name}` : u.name}`} on average`;
  }
  // The rain and the rest of the same hours, where they are known
  const { minis, more } = others(start, n), { rain } = minis[0];
  $('svg').setAttribute('aria-label', `${sky ? 'Clouds, UV index and visibility' : wind ? 'Wind and gusts' : 'Temperature'} hour by hour. ${[0, 1, 2].map((k) => `${$('a' + k).textContent}: ${$('b' + k).firstChild.textContent}, ${$('c' + k).textContent}.`).join(' ')} ${split ? `${$('a3').textContent}: ${$('b3').textContent}.` : ''} Use the arrow keys, or the table below.`);
  peaks.moving = moving; peaks.time = performance.now();
  const panels = !sky ? [] : [
    ...(s.uv ? [{ title: 'UV index', values: s.uv, was: s.wasUv, second: s.clear, ticks: ticks(Math.max(4, reach(peaks, 'uv', 0, Math.max(...s.clear)).hi), 2), name: (v) => (v >= 0.5 ? whole(v) : '') }] : []),
    { title: `Visibility (${unit === 'in' ? 'miles, up to 10' : `km, up to ${CLEAR}`})`, values: s.seen, was: s.wasSeen, second: null, ticks: [0, see.full / 2, see.full], name: null }];
  head = drawLines($('svg'), $('tip'), {
    least: peaks, name: layer + unit, title: sky ? 'Clouds' : wind ? 'Gusts and wind' : 'Temperature', start, unit: sky ? '% of the sky' : u.name, fmt: wind ? whole : u.fmt, low: wind || sky, floor: sky ? 100 : wind ? (unit === 'in' ? 20 : 30) : unit === 'in' ? 20 : 10,
    split, was: s.was, lines: [{ values: s.main, kind: 'main' }, ...(wind ? [{ values: s.second, kind: 'second' }] : [])], from: s.from, peak,
    panels, level: wind || sky ? null : { value: unit === 'in' ? 32 : 0, label: 'Freezing' }, minis,
    tips: (k) => {
      const is = k < split ? 'estimated' : 'forecast', said = s.was?.[k] ?? null, old = said === null ? [] : [[wind ? u.fmt(said) : `${whole(said)}${u.name}`, `day-ahead forecast${wind ? ' of gusts' : sky ? ' of clouds' : ''}`]];
      if (sky && s.main[k] !== null) return [[u.fmt(s.main[k]), `of the sky clouded, ${is}`], ...(s.uv ? [[whole(s.uv[k]), `UV index, ${word(s.uv[k])}`]] : []), [s.seen[k] === null ? '–' : see.fmt(s.seen[k]), 'visibility'], ...old, ...more(k)];
      if (s.main[k] === null) return [['–', 'missing'], ...old, ...more(k)];
      return wind ? [[u.fmt(s.main[k]), `gusts, ${is}`], [u.fmt(s.second[k]), `wind from the ${POINTS[s.from[k]]}`], ...old, ...more(k)] : [[`${whole(s.main[k])}${u.name}`, is], ...old, ...more(k)];
    }, now, onpick: pick,
  });
  if (!moving) {
    const names = [...(sky ? ['Clouds (%)', 'UV index', `Visibility (${see.name})`] : wind ? [`Gusts (${u.name})`, `Wind (${u.name})`, 'From the'] : [`Temperature (${u.name})`]), `Rain and snow (${rainUnit.name})`, ...(s.was ? [`Day-ahead forecast${wind ? ' of gusts' : sky ? ' of clouds' : ''} (${u.name})`] : [])];
    ['th1', 'ths', 'th2', 'th3', 'th4'].forEach((id, k) => { $(id).hidden = !names[k]; $(id).textContent = names[k] ?? ''; });
    const num = (x) => (x === null ? '–' : whole(x)), rows = s.main.map((x, k) => {
      const tr = document.createElement('tr'), th = document.createElement('th'); th.scope = 'row'; th.textContent = at(k); tr.append(th);
      const wetness = rain[k] === null ? '–' : rainUnit.fmt(rain[k]).split(' ')[0];
      for (const v of [num(x), ...(sky ? [s.uv ? num(s.uv[k]) : '–', s.seen[k] === null ? '–' : see.fmt(s.seen[k]).split(' ')[0]] : wind ? [num(s.second[k]), POINTS[s.from[k]] ?? '–'] : []), wetness, ...(s.was && k < split ? [num(s.was[k])] : [])]) { const td = document.createElement('td'); td.textContent = v; tr.append(td); }
      return tr;
    });
    $('rows').replaceChildren(...(split ? [group('Estimated'), ...rows.slice(0, split), group('Forecast'), ...rows.slice(split)] : rows));
  }
  renderHour();
}

function renderLayerHour() {
  const s = series(), set = info?.[layer], a = axis(), { start, n, split, shift } = a, m = mode(), u = MORE[layer][unit], k = Math.min(n, +$('hour').value) - 1, i = soonest(a), wind = layer === 'wind', sky = layer === 'sky';
  const all = (c, uv, seen) => `${u.fmt(c)} clouds${uv ? `, UV ${whole(uv[k])}` : ''}${seen?.[k] == null ? '' : `, visibility ${SEE[unit].fmt(seen[k])}`}`;
  const write = (x) => (wind ? u.fmt(x) : `${whole(x)}${u.name}`), each = byHour();
  head?.(s && each ? k : null);
  let title, here = s ? '' : 'Loading…';
  const gone = each && k < split, said = gone ? s?.was?.[k] ?? null : null, old = gone && !!set.was && !set.was.failed && document.querySelector('#source input:checked').value === 'was';
  $('source').classList.toggle('off', !gone);
  if (each) {
    title = `${instant(start, k)}${split ? (gone ? ', estimated' : ', forecast') : ''}`;
    if (s) here = s.main[k] === null ? 'missing' : sky ? all(s.main[k], s.uv, s.seen) : wind ? `gusts ${write(s.main[k])}, wind ${write(s.second[k])} from the ${POINTS[s.from[k]]}` : write(s.main[k]);
  }
  else {
    const q = s && ends(s.main, i, n, m === 'min' ? -1 : 1);
    title = `${wind ? 'Strongest gust' : m === 'min' ? 'Lowest' : 'Highest'} from ${instant(start, i)} to ${instant(start, n - 1)}`; if (s) here = `${write(s.main[q])} here, ${instant(start, q)}`;
  }
  $('hour').setAttribute('aria-valuetext', each ? `${title}, ${here}` : title); $('hourname').textContent = title; $('here').textContent = here; $('then').textContent = said === null ? '' : `Day-ahead: ${sky ? all(said, s.wasUv, s.wasSeen) : wind ? `gusts ${write(said)}, wind ${write(s.wasSecond[k])}` : write(said)}`;
  const view = mapView(shown.grid, shown.place.lat, shown.place.lon, half), { box } = view, what = sky ? (m === 'uv' ? 'sun' : m) : wind ? (m === 'speed' ? 'speed' : 'gust') : 'temperature', how = each ? 'hour' : m === 'min' ? 'min' : 'max';
  let note = shown.baseFailed ? 'Roads and borders could not be loaded.' : '';
  const of = old ? set.was : gone ? before() : set, then = of === set ? arrived : arrivedOf(of);
  const get = (w) => fieldNow(shown.grid, of, layer, w, how, gone ? k : Math.max(0, (each ? k : i) - shift), box, then), got = set && !set.failed ? get(what) : null;
  if (got && m === 'uv') { const uv = uvField(got.values, box, start + (k + 1) * HOUR); if (uv) got.values = uv; else { got.values.fill(NaN); got.whole = false; if (!set.ozone || !set.ground || set.ground.failed) note = 'The UV index is not available.'; } }
  if (playing && gone) fieldNow(shown.grid, set, layer, what, 'hour', 0, box, arrived); // the forecast comes next
  $('map').classList.toggle('old', !got);
  if (!got) note = `The ${WORDS[layer]} could not be loaded. Press Show to try again.`;
  else {
    const gaps = drawMap($('map'), $('legend'), { view, half, moving, layer: sky ? m : layer, values: got.values, from: wind && each ? get('from').values : null, box, base: shown.base || NONE, grid: shown.grid, unit });
    if (!note) note = !got.whole ? 'Loading the map…' : gaps ? 'Gray: missing.' : '';
  }
  if (!set || set.failed) $('here').textContent = 'not available';
  $('map').setAttribute('aria-label', `Map of the ${sky ? { cloud: 'clouds', uv: 'UV index', visibility: 'visibility' }[m] : wind ? (what === 'speed' ? 'wind' : 'gusts') : 'temperature'} within about ${Math.round(half * 3)} km. The arrow keys move it. ${title}. At the marker: ${here}. ${$('then').textContent}${old ? '. The map shows the day-ahead forecast.' : ''}`);
  $('mapnote').textContent = note;
}

/** Change what the page shows. */
function setLayer(l) {
  play(false); layer = l; retry(); document.documentElement.dataset.layer = l; const rain = l === 'rain';
  for (const id of ['tiles', 'mode']) $(id).hidden = !rain;
  for (const id of ['cards', 'mode2']) $(id).hidden = rain;
  $('key2').hidden = rain; if (!rain) $('key').hidden = true;
  for (const e of document.querySelectorAll('.windy')) e.hidden = l !== 'wind';
  for (const e of document.querySelectorAll('.skyish')) e.hidden = l !== 'sky';
  const of = l === 'wind' ? 'Gusts, ' : ''; for (const [id, text] of [['nearkey', `estimated from ${l === 'sky' ? 'satellites and ' : ''}weather stations`], ['aheadkey', 'forecast']]) $(id).lastChild.textContent = of ? of + text : text[0].toUpperCase() + text.slice(1);
  $('sourcename').textContent = rain ? 'Measured' : 'Estimated';
  $('maptitle').textContent = `${{ rain: 'Rain and snow', temperature: 'Temperature', wind: 'Wind', sky: 'Sky' }[l]} around this place`;
  if (!rain) $('mode2').replaceChildren($('mode2').firstElementChild, ...MAPS[l].map(([value, text]) => {
    const label = document.createElement('label'), input = document.createElement('input'), span = document.createElement('span');
    Object.assign(input, { type: 'radio', name: 'mode2', value, checked: shows[l] === value }); span.textContent = text; label.append(input, span); return label;
  }));
  head = null; $('result').classList.remove('wait');
}
/** Only what the newest forecast has can be chosen. */
function offered() {
  layers.allow((l) => l === 'rain' || !!info?.[l]);
  if (layer !== 'rain' && !info?.[layer]) { setLayer('rain'); layers.set('rain', false); }
}
// The title goes with the switch, already while it is dragged
const TITLES = {
  rain: ['Rain', 'Hour by hour: what fell and what is forecast'],
  temperature: ['Temperature', 'Hour by hour: how warm or cold it was and will get'],
  wind: ['Wind', 'Hour by hour: how hard it blew and will blow, and from where'],
  sky: ['Sky', 'Hour by hour: clouds, UV and visibility'],
};
function entitle(l) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const [k, id] of ['word', 'tagline'].entries()) {
    const e = $(id); for (const a of e.getAnimations()) a.cancel();
    e.textContent = TITLES[l][k];
    if (!calm) e.animate([{ opacity: 0, transform: 'translateY(.45em)', filter: 'blur(3px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: 320, delay: 60 * k, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' });
  }
  document.title = `${TITLES[l][0]} here`;
}
const layers = layerSwitch($('layers'), (l) => {
  setLayer(l); history.replaceState(null, '', withLayer(location.hash, l) || location.pathname + location.search);
  requestAnimationFrame(() => setTimeout(render)); // the switch moves first
}, entitle);

// Playing: four hours a second
let playing = 0, last = 0;
function play(on) {
  cancelAnimationFrame(playing); playing = 0;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play'); $('play').title = on ? 'Pause' : 'Play';
  $('playicon').setAttribute('d', on ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M7 4.5v15l13-7.5z');
  if (!on || !shown) return;
  if (!byHour()) setMode(eachHour());
  if (+$('hour').value >= axis().n) setHour(1); // from the start
  renderHour(); last = performance.now();
  const step = (t) => {
    if (t - last >= 250) {
      last = t - last > 500 ? t : last + 250;
      if (!shown || +$('hour').value >= axis().n) { play(false); return; }
      setHour(+$('hour').value + 1); renderHour();
    }
    playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}
/** The hour going on now, or the first one when the forecast is over. */
function nowHour() { const { start, n } = axis(), k = Math.floor((Date.now() - start) / HOUR); return k >= 0 && k < n ? k : 0; }
const setHour = (v) => { $('hour').value = v; hourAt = axis().start + (v - 1) * HOUR; };
function pick(k) { play(false); setHour(k + 1); if (!byHour()) setMode(eachHour()); renderHour(); }
const eachHour = () => ({ wind: 'gust', sky: 'cloud' }[layer] ?? 'hour');

// Tiles are published on a schedule, which can lag. Ask NOAA only once a newer whole run is due.
async function lookForNewer(id) {
  if (Date.now() < runTime(info.run) + 8.75 * HOUR) return;
  try {
    const run = await newestRun(Date.now(), info.run);
    if (run && id === token) offer(`A newer forecast is out (started ${when(runTime(run))}), but not prepared here yet.`);
  } catch { /* the forecast on show is still good */ }
}

function readDirect(id, place) {
  offer('');
  if (info && !nearest(info.grid, place.lat, place.lon)) { outside(); return; }
  worker ??= new Worker('direct-worker.js', { type: 'module' });
  const [rain, snow, maps, snowMaps] = [1, 2, 3, 4].map(() => new Array(HOURS).fill(null));
  let missing = 0, got = 0, due = 0;
  const later = () => { if (!due) due = setTimeout(() => { due = 0; if (id === token && shown) render(); }, 150); };
  status('Asking NOAA for the newest forecast…');
  worker.onerror = () => { if (id === token) status('This browser could not start the reader for NOAA’s files.', true); };
  worker.onmessage = ({ data: m }) => {
    if (m.id !== token) return;
    if (m.type === 'outside') outside();
    else if (m.type === 'error') { status(`NOAA’s files could not be read: ${m.error}. Press Show to try again.`, true); direct = null; }
    else if (m.type === 'missing') missing++;
    else if (m.type === 'hour') {
      rain[m.h - 1] = m.mm; maps[m.h - 1] = m.patch; snow[m.h - 1] = m.snow; snowMaps[m.h - 1] = m.snowPatch; direct = m.run;
      if (!got++) {
        const s = shown = { place, point: m.point, grid: m.grid, run: { start: runTime(m.run), rain, snow, maps, snowMaps }, past: null, direct: true, loading: true };
        s.box = around(s, FAR);
        fillBase(id);
        // The measured rain comes from the prepared tiles, if they can be had.
        if (info?.past) fetchPast(m.point, true).then(async (p) => {
          if (!p) return;
          try { Object.assign(p, await pastMaps(p, s.box)); } catch { /* the charts are enough */ }
          s.past = p; if (id === token) { hourAt = null; if (s.moved) take(); later(); }
        });
      }
      status(`Reading from NOAA: ${got} of ${HOURS} hours…`);
      later();
    } else if (m.type === 'done') {
      if (!got) { status('NOAA’s files could not be read. Press Show to try again.', true); direct = null; return; }
      shown.loading = false;
      render();
      status(missing ? `${missing} of ${HOURS} hours could not be read (gray), so the amounts are too low. Press Show to try those again.` : '', !!missing);
    }
  };
  worker.postMessage({ id, run: typeof direct === 'string' ? direct : null, half: FAR, ...place });
}

const group = (text) => { const tr = document.createElement('tr'), th = document.createElement('th'); th.colSpan = 6; th.scope = 'rowgroup'; th.className = 'group'; th.textContent = text; tr.append(th); return tr; }; // in the table
let hourAt = null; // the time the player is at, kept when the row of hours changes
function whereabouts() {
  const { place } = shown, deg = (x, pos, neg) => `${Math.abs(x).toFixed(3).replace(/0$/, '')}°\u00a0${x < 0 ? neg : pos}`;
  $('where').textContent = `${place.name ? `${place.name} · ` : ''}${deg(place.lat, 'N', 'S')}, ${deg(place.lon, 'E', 'W')}`;
}
function render() {
  if (!shown) return;
  join();
  const { point, start, split, from, rain, total, run } = shown, u = UNITS[unit], other = UNITS[unit === 'mm' ? 'in' : 'mm'], now = Date.now();
  const n = rain.length, end = start + n * HOUR, sum = (a) => a.reduce((s, x) => s + (x ?? 0), 0);
  $('result').hidden = false; $('result').classList.remove('old', 'wait');
  whereabouts();
  if (layer !== 'rain') { renderLayer(); return; }
  $('ths').hidden = $('th2').hidden = false; $('th4').hidden = true;
  $('run').textContent = `${runText(run.start)} ${split ? `Rain measured up to ${when(start + split * HOUR)}.` : 'The measured rain could not be loaded.'} Model point ${point.km.toFixed(1)} km from here.`;

  const amount = (dd, mm) => { const s = document.createElement('small'); s.textContent = ` ${other.fmt(mm)}`; dd.replaceChildren(u.fmt(mm), s); };
  const white = (a, b) => { const x = sum(shown.snow.slice(a, b)); return u.shows(x) ? `${u.fmt(x)} of it as snow` : ''; };
  $('s0').textContent = white(from, n); $('s2').textContent = white(0, split);
  const ahead = rain.slice(from), over = now >= end;
  $('hour').max = n; $('hour').value = (hourAt === null ? nowHour() : Math.max(0, Math.min(n - 1, Math.round((hourAt - start) / HOUR)))) + 1; hourAt = start + ($('hour').value - 1) * HOUR;
  $('k0').textContent = over ? 'This forecast has ended' : 'Still to come';
  amount($('v0'), sum(ahead));
  $('n0').textContent = over ? 'Look for a newer one' : `forecast, ${when(start + from * HOUR)} to ${when(end)}`;
  const top = ahead.reduce((b, x, k) => ((x ?? 0) > (ahead[b] ?? 0) ? k : b), 0), most = ahead[top] ?? 0;
  amount($('v1'), most); $('n1').textContent = most >= 0.05 ? hourName(start, from + top) : 'nothing expected';
  const fell = split ? total[split - 1] : null, lost = rain.slice(0, split).filter((x) => x === null).length;
  $('fell').hidden = !split;
  if (fell === null) $('v2').textContent = '–'; else amount($('v2'), fell);
  $('n2').textContent = fell === null ? 'not measured here' : `measured, last ${split} hours${lost ? `, ${lost} missing` : ''}`;
  const said = shown.wasTotal?.[split - 1] ?? null;
  const { band } = shown, span = (a, b) => `${u.fmt(a).split(' ')[0]} to ${u.fmt(b)}`;
  $('n3').textContent = said === null ? '' : `forecast: ${u.fmt(said)}${band?.was ? ` (${span(band.lo[split - 1], band.hi[split - 1])})` : ''}`;
  const last = band?.next ? band.end - 1 : -1, base = fell ?? 0; // the range ends before the main forecast does
  $('r0').textContent = last < split ? '' : `${band.next} forecasts: ${span(Math.max(0, band.lo[last] - base), band.hi[last] - base)} by ${new Date(start + (last + 1) * HOUR).toLocaleString(undefined, { weekday: 'short', hour: 'numeric' })}`;
  $('rangekey').hidden = !band; $('rangekey').lastChild.textContent = `Range of ${band?.count} forecasts`;
  $('key').hidden = !split; $('waskey').hidden = $('th3').hidden = $('source').hidden = $('then').hidden = !shown.was; $('pastmode').hidden = !split;
  if (!split && mode() === 'past') setMode('total');

  $('svg').setAttribute('aria-label', `Rain and snow each hour and running total. ${fell === null ? '' : `${u.fmt(fell)} fell in the last ${split} hours. `}${u.fmt(sum(ahead))} still expected; heaviest hour ${u.fmt(most)}. Use the arrow keys, or the table below.`);
  peak.moving = moving; peak.time = performance.now(); peak.hold = !!info?.range && !info.range.failed && split > 0 && !shown.direct && !shown.band?.next; // the range is still coming
  head = draw($('svg'), $('tip'), { start, split, rain, snow: shown.snow, was: shown.was, band, unit: u, ...others(start, n), now, onpick: pick, least: peak });
  $('zone').textContent = `Times are in this device’s time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ')}).`;

  if (moving) { renderHour(); return; } // the table follows when the map rests
  $('th1').textContent = `Rain and snow (${u.name})`; $('ths').textContent = `Snow (${u.name})`; $('th2').textContent = `Total (${u.name})`; $('th3').textContent = `Day-ahead forecast (${u.name})`;
  const cell = (mm) => (mm === null ? '–' : u.fmt(mm).split(' ')[0]);
  const rows = rain.map((r, k) => {
    const tr = document.createElement('tr'), th = document.createElement('th'); th.scope = 'row'; th.textContent = hourName(start, k); tr.append(th);
    for (const v of shown.was && k < split ? [r, shown.snow[k], total[k], shown.was[k]] : [r, shown.snow[k], total[k]]) { const td = document.createElement('td'); td.textContent = cell(v); tr.append(td); }
    return tr;
  });
  $('rows').replaceChildren(...(split ? [group('Measured'), ...rows.slice(0, split), group('Forecast'), ...rows.slice(split)] : rows));
  renderHour();
}

const address = addressBox($('address'), $('found'), (d) => {
  name = [d.name, d.more].filter(Boolean).join(', ');
  fromDevice = false; $('lat').value = d.lat.toFixed(4); $('lon').value = d.lon.toFixed(4); keepLink(); load();
}, () => status('The address search is not answering. You can type the latitude and longitude instead.', true));
$('place').addEventListener('submit', (e) => { fromDevice = false; e.preventDefault(); if (address.pending) address.submit(); else { keepLink(); load(); } });
// An entered place, or one the map was moved to, goes into the page's link, to bookmark or share. A position from the device
// does not, nor does the map moved from there, unless Show is pressed.
function keepLink() { const p = readPlace(); if (p) history.replaceState(null, '', withLayer(toHash(p), layer)); }
function openLink() {
  const l = layerOf(location.hash); if (l !== layer) { setLayer(l); layers.set(l, false); }
  const p = fromHash(location.hash); if (!p) return false;
  fromDevice = false;
  $('lat').value = p.lat; $('lon').value = p.lon; name = p.name; address.clear(); $('address').value = name;
  return true;
}
addEventListener('hashchange', () => { if (openLink()) load(); else render(); });
for (const f of ['lat', 'lon']) $(f).addEventListener('input', () => { name = ''; address.clear(); });
$('units').addEventListener('change', (e) => { unit = e.target.value; render(); });
$('direct').addEventListener('click', () => { direct = true; load(); });
$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) { status('This browser cannot give a location.', true); return; }
  $('locate').disabled = true; status('Asking your browser for the location…');
  navigator.geolocation.getCurrentPosition((p) => {
    $('locate').disabled = false;
    // Three decimals, about 100 m, are plenty for a 3 km grid.
    $('lat').value = p.coords.latitude.toFixed(3); $('lon').value = p.coords.longitude.toFixed(3);
    fromDevice = true; name = 'Your location'; address.clear(); history.replaceState(null, '', withLayer('', layer) || location.pathname + location.search); load();
  }, (e) => {
    $('locate').disabled = false;
    status(e.code === 1 ? 'Location is not allowed for this page. You can type the latitude and longitude instead.' : 'The location could not be found. You can type the latitude and longitude instead.', true);
  }, { timeout: 20e3, maximumAge: 600e3 });
});
$('source').addEventListener('change', renderHour);
$('mode').addEventListener('change', () => { if (!byHour()) play(false); renderHour(); });
$('mode2').addEventListener('change', (e) => { shows[layer] = e.target.value; if (!byHour()) play(false); renderHour(); });
$('hour').addEventListener('input', () => { play(false); hourAt = axis().start + ($('hour').value - 1) * HOUR; if (!byHour()) setMode(eachHour()); renderHour(); });
$('play').addEventListener('click', () => play(!playing));

// Moving and zooming the map. Everything between two frames is taken together.
let ask = 0, ox = 0, oy = 0, rest = 0;
const quiet = () => !shown?.rain || shown.loading || $('result').classList.contains('old'); // another place is on its way
function step() {
  cancelAnimationFrame(ask); ask = 0;
  const [dx, dy] = [ox, oy]; ox = oy = 0;
  if (quiet()) return;
  if (dx || dy) moveBy(dx, dy); else renderHour();
}
function shift(dx, dy, z = 1) {
  if (!moving) { moving = true; $('result').classList.add('moving'); }
  ox += dx; oy += dy; setZoom(half * z); ask ||= requestAnimationFrame(step);
}
function setZoom(h) {
  half = Math.max(ZOOMS.at(-1), Math.min(ZOOMS[0], h));
  $('in').disabled = half <= ZOOMS.at(-1); $('out').disabled = half >= ZOOMS[0];
  widen();
}
function settle() {
  clearTimeout(rest); if (!moving) return;
  if (ox || oy) step(); else { cancelAnimationFrame(ask); ask = 0; }
  moving = false; $('result').classList.remove('moving');
  if (!shown) return;
  if (shown.moved && !fromDevice) keepLink();
  if (shown.direct && !within(around(shown, half), shown.box)) load(true); // NOAA's files are still at hand
  else if ($('result').classList.contains('wait')) renderHour(); else render();
}
const soon = () => { clearTimeout(rest); rest = setTimeout(settle, 250); };

const fingers = new Map(); // or the mouse
let from = null;           // where a press began, until it has gone far enough to be a drag
const hold = () => { const p = [...fingers.values()], x = p.reduce((s, q) => s + q.x, 0) / p.length, y = p.reduce((s, q) => s + q.y, 0) / p.length; return { x, y, r: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 }; };
$('map').addEventListener('pointerdown', (e) => {
  if (e.button || quiet()) return;
  clearTimeout(rest); if (!fingers.size) from = { x: e.clientX, y: e.clientY };
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); $('map').setPointerCapture(e.pointerId); widen();
});
$('map').addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId)) return;
  if (from && fingers.size === 1 && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4) return;
  from = null;
  const a = hold(); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); const b = hold();
  shift(b.x - a.x, b.y - a.y, a.r && b.r ? a.r / b.r : 1);
});
for (const t of ['pointerup', 'pointercancel']) $('map').addEventListener(t, (e) => { if (fingers.delete(e.pointerId) && !fingers.size) settle(); });
$('mapframe').addEventListener('wheel', (e) => {
  if (quiet()) return;
  e.preventDefault();
  const line = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1; let dx = e.deltaX * line, dy = e.deltaY * line;
  if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
  if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy)) shift(-dx, 0); else shift(0, 0, Math.exp(dy * (e.ctrlKey ? 0.01 : 0.003))); // ctrl: a pinch on a touchpad
  if (!fingers.size) soon();
}, { passive: false });
$('map').addEventListener('keydown', (e) => {
  const by = { ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30] }[e.key];
  if (!by || quiet() || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault(); shift(...by); soon();
});
const jump = (z) => { setZoom(z ?? half); if (shown?.direct && !shown.loading && !within(around(shown, half), shown.box)) load(true); else renderHour(); };
$('in').addEventListener('click', () => jump(ZOOMS.find((z) => z < half - 0.1)));
$('out').addEventListener('click', () => jump(ZOOMS.findLast((z) => z > half + 0.1)));
watchSize($('map'), renderHour);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderHour);
let width = 0;
new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (w && w !== width) { width = w; if (shown) render(); } }).observe($('chart'));
setInterval(() => { if (!playing) render(); }, 5 * 60e3); // moves the marker for now
// A page left open looks for newer numbers when it is looked at again.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !direct && !playing && Date.now() - loaded > 45 * 60e3) { info = null; hourAt = null; load(); }
});
openLink();
load();
