import { nearest, mapView } from './lib/grid.js';
import { newestRun, runTime, HOURS } from './lib/noaa.js';
import { latest, rainAt, rainIn } from './lib/tiles.js';
import { drawMap, HALF } from './map.js';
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
let base = null;       // coasts, borders and towns, the same file for every place

document.querySelector(`#units input[value=${unit}]`).checked = true;

const status = (text, bad = false) => { $('status').textContent = text; $('status').className = bad ? 'bad' : ''; };
const offer = (text) => { $('offer').hidden = !text; $('offer').firstElementChild.textContent = text || ''; };
const when = (ms, extra = {}) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', ...extra });

function readPlace() {
  const lat = $('lat').valueAsNumber, lon = $('lon').valueAsNumber;
  const okLat = Math.abs(lat) <= 90, okLon = lon >= -180 && lon <= 360;
  $('lat').setAttribute('aria-invalid', !okLat); $('lon').setAttribute('aria-invalid', !okLon);
  return okLat && okLon ? { lat, lon: lon > 180 ? lon - 360 : lon } : null;
}

function outside() {
  shown = null; $('result').hidden = true;
  status('This place is outside the area of NOAA’s 3 km forecast, which covers the 48 contiguous states and nearby parts of Canada, Mexico and the sea.', true);
}

async function load() {
  const id = ++token, place = readPlace();
  if (!place) { status('Latitude must be between -90 and 90, and longitude between -180 and 180.', true); return; }
  $('result').classList.add('old');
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
    else { shown = { place, point: got.point, start: runTime(info.run), rain: got.rain, grid: info.grid }; status(''); render(); fillMap(id); }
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

// The map needs the tiles around the place too; the chart does not wait for them.
async function fillMap(id) {
  const s = shown;
  try { s.hours = await rainIn(info, mapView(s.grid, s.place.lat, s.place.lon, HALF).box); }
  catch { s.hours = null; s.mapFailed = true; }
  if (id === token) renderMap();
}

function renderMap() {
  if (!shown) return;
  const ready = !!shown.hours;
  $('map').classList.toggle('old', !ready); $('mapnote').textContent = shown.mapFailed ? 'The map could not be loaded. Press Show to try again.' : '';
  const one = document.querySelector('#mode input:checked').value === 'hour', k = +$('hour').value - 1, u = UNITS[unit];
  $('hour').max = shown.rain.length;
  const text = one ? hourName(shown.start, k) : `All ${shown.rain.length} hours`;
  $('hourname').textContent = text; $('hour').setAttribute('aria-valuetext', hourName(shown.start, k));
  if (!ready) return;
  const mm = one ? shown.rain[k] : shown.rain.reduce((s, x) => s + (x ?? 0), 0);
  $('here').textContent = mm === null ? 'This hour is missing.' : `${u.fmt(mm)} at the marker`;
  $('map').setAttribute('aria-label', `Map of the rain within about 75 km, ${text}. ${$('here').textContent}.`);
  drawMap($('map'), $('legend'), { view: mapView(shown.grid, shown.place.lat, shown.place.lon, HALF), hours: one ? [shown.hours[k]] : shown.hours, base, grid: shown.grid, unit, one });
}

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
      shown = { place, point: m.point, start: runTime(m.run), rain, hours, grid: m.grid };
      status(`Reading from NOAA: ${got} of ${HOURS} hours…`);
      if (!due) due = setTimeout(() => { due = 0; if (id === token && shown) render(); }, 150);
    } else if (m.type === 'done') {
      if (!got) { status('NOAA’s files could not be read. Press Show to try again.', true); direct = null; return; }
      render();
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
  const home = place.lat === 32.72 && place.lon === -117.16;
  $('where').textContent = `${home ? 'Downtown San Diego · ' : ''}${deg(place.lat, 'N', 'S')}, ${deg(place.lon, 'E', 'W')}`;
  $('run').textContent = `Forecast started ${when(start, { timeZoneName: 'short' })} (${new Date(start).getUTCHours().toString().padStart(2, '0')} UTC) and runs ${n} hours. Model point ${point.km.toFixed(1)} km from here.`;

  const amount = (dd, mm) => { const s = document.createElement('small'); s.textContent = ` ${other.fmt(mm)}`; dd.replaceChildren(u.fmt(mm), s); };
  const first = Math.max(0, Math.floor((now - start) / HOUR)), over = now >= end;
  if (!hourSet) { $('hour').value = Math.min(n, first + 1); hourSet = true; }
  $('k0').textContent = over ? 'This forecast has ended' : 'Still to come';
  amount($('v0'), sum(rain.slice(first)));
  $('n0').textContent = over ? 'Look for a newer one' : `from this hour to ${when(end)}`;
  const top = rain.reduce((b, x, k) => ((x ?? 0) > (rain[b] ?? 0) ? k : b), 0), most = rain[top] ?? 0;
  amount($('v1'), most); $('n1').textContent = most >= 0.05 ? hourName(start, top) : 'no rain expected';
  amount($('v2'), sum(rain)); $('n2').textContent = `all ${n} hours`;

  $('svg').setAttribute('aria-label', `Rain each hour and running total. ${u.fmt(sum(rain))} in ${n} hours; heaviest hour ${u.fmt(most)}. Use the arrow keys, or the table below.`);
  draw($('svg'), $('tip'), { start, rain, unit: u, now });
  $('zone').textContent = `Times are in this device’s time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ')}).`;

  $('th1').textContent = `Rain (${u.name})`; $('th2').textContent = `Total (${u.name})`;
  const total = running(rain), cell = (mm) => (mm === null ? '–' : u.fmt(mm).split(' ')[0]);
  $('rows').replaceChildren(...rain.map((r, k) => {
    const tr = document.createElement('tr'), th = document.createElement('th'); th.scope = 'row'; th.textContent = hourName(start, k); tr.append(th);
    for (const v of [r, total[k]]) { const td = document.createElement('td'); td.textContent = cell(v); tr.append(td); }
    return tr;
  }));
  renderMap();
}

$('place').addEventListener('submit', (e) => { e.preventDefault(); load(); });
$('units').addEventListener('change', (e) => { unit = e.target.value; render(); });
$('direct').addEventListener('click', () => { direct = true; load(); });
$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) { status('This browser cannot give a location.', true); return; }
  $('locate').disabled = true; status('Asking your browser for the location…');
  navigator.geolocation.getCurrentPosition((p) => {
    $('locate').disabled = false;
    // Three decimals, about 100 m, are plenty for a 3 km grid.
    $('lat').value = p.coords.latitude.toFixed(3); $('lon').value = p.coords.longitude.toFixed(3);
    load();
  }, (e) => {
    $('locate').disabled = false;
    status(e.code === 1 ? 'Location is not allowed for this page. You can type the latitude and longitude instead.' : 'The location could not be found. You can type the latitude and longitude instead.', true);
  }, { timeout: 20e3, maximumAge: 600e3 });
});
$('mode').addEventListener('change', renderMap);
$('hour').addEventListener('input', () => { document.querySelector('#mode input[value=hour]').checked = true; renderMap(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderMap);
fetch('basemap.json').then((r) => (r.ok ? r.json() : null)).then((b) => { base = b; renderMap(); }).catch(() => { /* the rain is drawn without borders */ });
let width = 0;
new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (w && w !== width) { width = w; if (shown) render(); } }).observe($('chart'));
setInterval(render, 5 * 60e3); // moves the marker for now
load();
