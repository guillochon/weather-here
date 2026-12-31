import { nearest, mapView } from './lib/grid.js';
import { newestRun, runTime, HOURS } from './lib/noaa.js';
import { latest, rainAt, rainIn } from './lib/tiles.js';
import { drawMap, loadBase, HALF, ZOOMS } from './map.js';
import { addressBox } from './search.js';
import { toHash, fromHash } from './lib/link.js';
import { draw, hourName, running } from './chart.js';

const $ = (id) => document.getElementById(id);
const HOUR = 3600e3;
const UNITS = {
  mm: { name: 'mm', per: 1, fmt: (x) => `${x.toFixed(1)} mm` },
  in: { name: 'inches', per: 1 / 25.4, fmt: (x) => `${(x / 25.4).toFixed(2)} in` },
};
let unit = /^en-US\b/i.test(navigator.language) ? 'in' : 'mm';
let shown = null;      // {place, point, start, rain, partial}
let token = 0;         // the newest request; answers to older ones are dropped
let info = null;       // the published forecast
let direct = null;     // run read straight from NOAA, once the user asked for it
let worker = null;
let hourSet = false;  // the map's hour starts at the present one
let head = null;       // moves the tracking line in the charts
let zoom = 0;
let name = 'Downtown San Diego'; // of the place in the fields, if it has one

document.querySelector(`#units input[value=${unit}]`).checked = true;

const status = (text, bad = false) => { $('status').textContent = text; $('status').className = bad ? 'bad' : ''; };
const offer = (text) => { $('offer').hidden = !text; $('offer').firstElementChild.textContent = text || ''; };
const when = (ms, extra = {}) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', ...extra });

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

async function load() {
  const id = ++token, place = readPlace();
  if (!place) { status('Latitude must be between -90 and 90, and longitude between -180 and 180.', true); return; }
  play(false); $('result').classList.add('old');
  if (direct) return readDirect(id, place);
  status('Loading the forecast…');
  try {
    info ??= await latest();
    let got;
    try { got = await rainAt(info, place.lat, place.lon); }
    catch (e) { if (e.status !== 404) throw e; info = await latest(true); got = await rainAt(info, place.lat, place.lon); } // a new run was just published
    if (id !== token) return;
    offer('');
    if (!got) outside();
    else { shown = { place, point: got.point, start: runTime(info.run), rain: got.rain, grid: info.grid }; status(''); render(); fillMap(id); fillBase(id); }
  } catch (e) {
    if (id !== token) return;
    status(`The forecast could not be loaded: ${e.message}. Check the connection and press Show to try again.`, true);
    if (shown) $('result').hidden = true;
    shown = null; info = null;
    offer('NOAA’s own files may still work.');
    return;
  }
  lookForNewer(id);
}

// The map needs the tiles around the place too; the charts do not wait for them.
async function fillMap(id) {
  const s = shown;
  try { s.hours = await rainIn(info, mapView(s.grid, s.place.lat, s.place.lon, HALF).box); }
  catch { s.hours = null; s.mapFailed = true; }
  if (id === token) renderHour();
}
async function fillBase(id) {
  const s = shown;
  try { s.base = await loadBase(s.grid, mapView(s.grid, s.place.lat, s.place.lon, HALF).box); }
  catch { s.base = null; s.baseFailed = true; }
  if (id === token && shown) { shown.base = s.base; shown.baseFailed = s.baseFailed; renderHour(); }
}

/** The rain on the map: one hour, or everything up to and with hour k. */
function field(k, one) {
  const h = shown.hours;
  if (one) return h[k] || new Float32Array(h.find(Boolean)?.length || 0);
  // While playing, the last sum plus one hour is enough.
  let c = shown.sum;
  if (!c || shown.loading || c.k > k) c = shown.sum = { k: -1, v: new Float32Array(h.find(Boolean)?.length || 0) };
  while (c.k < k) { const a = h[++c.k]; if (a) for (let i = 0; i < a.length; i++) c.v[i] += a[i]; }
  return c.v;
}

const mode = () => document.querySelector('#mode input:checked').value;
const setMode = (m) => { document.querySelector(`#mode input[value=${m}]`).checked = true; };

// Everything that follows the chosen hour: the tracking line, the text beside the player and the map
function renderHour() {
  if (!shown) return;
  const n = shown.rain.length, m = mode(), k = m === 'total' ? n - 1 : Math.min(n, +$('hour').value) - 1, u = UNITS[unit], rain = shown.rain, total = shown.total ?? running(rain);
  head?.(m === 'total' ? null : k);
  $('hour').setAttribute('aria-valuetext', hourName(shown.start, +$('hour').value - 1));
  $('hourname').textContent = m === 'total' ? `All ${n} hours` : hourName(shown.start, k);
  const upto = total[k] === null ? 'total not known' : `total ${u.fmt(total[k])}`;
  $('here').textContent = m === 'total' ? upto : `${rain[k] === null ? 'missing' : u.fmt(rain[k])} this hour, ${upto}`;
  $('mapnote').textContent = shown.mapFailed ? 'The map could not be loaded. Press Show to try again.' : shown.baseFailed ? 'Roads and borders could not be loaded.' : '';
  const ready = !!shown.hours?.some(Boolean);
  $('map').classList.toggle('old', !ready);
  if (!ready) return;
  $('map').setAttribute('aria-label', `Map of the rain within about ${ZOOMS[zoom] * 3} km. ${$('hourname').textContent}. At the marker: ${$('here').textContent}.`);
  drawMap($('map'), $('legend'), { key: `${shown.place.lat},${shown.place.lon}`, view: mapView(shown.grid, shown.place.lat, shown.place.lon, HALF), half: ZOOMS[zoom], values: field(k, m === 'hour'), base: shown.base || [], grid: shown.grid, unit, one: m === 'hour' });
}

// Playing: four hours of forecast a second
let playing = 0, last = 0;
function play(on) {
  cancelAnimationFrame(playing); playing = 0;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play the forecast'); $('play').title = on ? 'Pause' : 'Play the forecast';
  $('playicon').setAttribute('d', on ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M7 4.5v15l13-7.5z');
  if (!on || !shown) return;
  if (mode() === 'total') setMode('hour');
  if (+$('hour').value >= shown.rain.length) $('hour').value = nowHour() + 1;
  renderHour(); last = performance.now();
  const step = (t) => {
    if (t - last >= 250) {
      last = t - last > 500 ? t : last + 250;
      if (!shown || +$('hour').value >= shown.rain.length) { play(false); return; }
      $('hour').value = +$('hour').value + 1; renderHour();
    }
    playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}
/** The hour going on now, or the first one when the forecast is over. */
function nowHour() { const k = Math.floor((Date.now() - shown.start) / HOUR); return k >= 0 && k < shown.rain.length ? k : 0; }
function pick(k) { play(false); $('hour').value = k + 1; if (mode() === 'total') setMode('hour'); renderHour(); }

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
  const rain = new Array(HOURS).fill(null), hours = new Array(HOURS).fill(null);
  let missing = 0, got = 0, due = 0;
  status('Asking NOAA for the newest forecast…');
  worker.onerror = () => { if (id === token) status('This browser could not start the reader for NOAA’s files.', true); };
  worker.onmessage = ({ data: m }) => {
    if (m.id !== token) return;
    if (m.type === 'outside') outside();
    else if (m.type === 'error') { status(`NOAA’s files could not be read: ${m.error}. Press Show to try again.`, true); direct = null; }
    else if (m.type === 'missing') missing++;
    else if (m.type === 'hour') {
      rain[m.h - 1] = m.mm; hours[m.h - 1] = m.patch; got++; direct = m.run;
      const first = got === 1;
      shown = { place, point: m.point, start: runTime(m.run), rain, hours, grid: m.grid, base: first ? null : shown.base, baseFailed: !first && shown.baseFailed, loading: true };
      if (first) fillBase(id);
      status(`Reading from NOAA: ${got} of ${HOURS} hours…`);
      if (!due) due = setTimeout(() => { due = 0; if (id === token && shown) render(); }, 150);
    } else if (m.type === 'done') {
      if (!got) { status('NOAA’s files could not be read. Press Show to try again.', true); direct = null; return; }
      shown.loading = false; shown.sum = null; render();
      status(missing ? `${missing} of ${HOURS} hours could not be read (gray), so the amounts are too low. Press Show to try those again.` : '', !!missing);
    }
  };
  worker.postMessage({ id, run: typeof direct === 'string' ? direct : null, half: HALF, ...place });
}

function render() {
  if (!shown) return;
  const { place, point, start, rain } = shown, u = UNITS[unit], other = UNITS[unit === 'mm' ? 'in' : 'mm'], now = Date.now();
  const n = rain.length, end = start + n * HOUR, sum = (a) => a.reduce((s, x) => s + (x ?? 0), 0);
  $('result').hidden = false; $('result').classList.remove('old');
  const deg = (x, pos, neg) => `${Math.abs(x).toFixed(3).replace(/0$/, '')}°\u00a0${x < 0 ? neg : pos}`;
  $('where').textContent = `${place.name ? `${place.name} · ` : ''}${deg(place.lat, 'N', 'S')}, ${deg(place.lon, 'E', 'W')}`;
  $('run').textContent = `Forecast started ${when(start, { timeZoneName: 'short' })} (${new Date(start).getUTCHours().toString().padStart(2, '0')} UTC) and runs ${n} hours. Model point ${point.km.toFixed(1)} km from here.`;

  const amount = (dd, mm) => { const s = document.createElement('small'); s.textContent = ` ${other.fmt(mm)}`; dd.replaceChildren(u.fmt(mm), s); };
  const first = Math.max(0, Math.floor((now - start) / HOUR)), over = now >= end;
  if (!hourSet) { $('hour').max = n; $('hour').value = nowHour() + 1; hourSet = true; }
  $('k0').textContent = over ? 'This forecast has ended' : 'Still to come';
  amount($('v0'), sum(rain.slice(first)));
  $('n0').textContent = over ? 'Look for a newer one' : `from this hour to ${when(end)}`;
  const top = rain.reduce((b, x, k) => ((x ?? 0) > (rain[b] ?? 0) ? k : b), 0), most = rain[top] ?? 0;
  amount($('v1'), most); $('n1').textContent = most >= 0.05 ? hourName(start, top) : 'no rain expected';
  amount($('v2'), sum(rain)); $('n2').textContent = `all ${n} hours`;

  $('svg').setAttribute('aria-label', `Rain each hour and running total. ${u.fmt(sum(rain))} in ${n} hours; heaviest hour ${u.fmt(most)}. Use the arrow keys, or the table below.`);
  head = draw($('svg'), $('tip'), { start, rain, unit: u, now, onpick: pick });
  $('zone').textContent = `Times are in this device’s time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ')}).`;

  $('th1').textContent = `Rain (${u.name})`; $('th2').textContent = `Total (${u.name})`;
  const total = shown.total = running(rain), cell = (mm) => (mm === null ? '–' : u.fmt(mm).split(' ')[0]);
  $('rows').replaceChildren(...rain.map((r, k) => {
    const tr = document.createElement('tr'), th = document.createElement('th'); th.scope = 'row'; th.textContent = hourName(start, k); tr.append(th);
    for (const v of [r, total[k]]) { const td = document.createElement('td'); td.textContent = cell(v); tr.append(td); }
    return tr;
  }));
  renderHour();
}

const address = addressBox($('address'), $('found'), (d) => {
  name = [d.name, d.more].filter(Boolean).join(', ');
  $('lat').value = d.lat.toFixed(4); $('lon').value = d.lon.toFixed(4); keepLink(); load();
}, () => status('The address search is not answering. You can type the latitude and longitude instead.', true));
$('place').addEventListener('submit', (e) => { e.preventDefault(); if (address.pending) address.submit(); else { keepLink(); load(); } });
// An entered place goes into the page's link, to bookmark or share. A position from the device
// does not, unless Show is pressed.
function keepLink() { const p = readPlace(); if (p) history.replaceState(null, '', toHash(p)); }
function openLink() {
  const p = fromHash(location.hash); if (!p) return false;
  $('lat').value = p.lat; $('lon').value = p.lon; name = p.name; address.clear(); $('address').value = name;
  return true;
}
addEventListener('hashchange', () => { if (openLink()) load(); });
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
    name = 'Your location'; address.clear(); history.replaceState(null, '', location.pathname + location.search); load();
  }, (e) => {
    $('locate').disabled = false;
    status(e.code === 1 ? 'Location is not allowed for this page. You can type the latitude and longitude instead.' : 'The location could not be found. You can type the latitude and longitude instead.', true);
  }, { timeout: 20e3, maximumAge: 600e3 });
});
$('mode').addEventListener('change', () => { if (mode() === 'total') play(false); renderHour(); });
$('hour').addEventListener('input', () => { play(false); if (mode() === 'total') setMode('hour'); renderHour(); });
$('play').addEventListener('click', () => play(!playing));
for (const [b, by] of [['in', 1], ['out', -1]]) $(b).addEventListener('click', () => {
  zoom += by; $('in').disabled = zoom === ZOOMS.length - 1; $('out').disabled = zoom === 0; renderHour();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderHour);
let width = 0;
new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (w && w !== width) { width = w; if (shown) render(); } }).observe($('chart'));
setInterval(() => { if (!playing) render(); }, 5 * 60e3); // moves the marker for now
openLink();
load();
