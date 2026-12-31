// The rain around a place, north up, over coasts, borders, roads and towns.
// The rain comes from the same numbers as the charts; the rest from base/ (scripts/build-basemap.mjs).
import { TILE } from './lib/tiles.js';

export const HALF = 25;             // grid spacings from the centre to the edge: 75 km
export const ZOOMS = [25, 12.5, 6]; // what the map can show of that
const SCALES = { // lower ends of the classes, in the unit on show
  mm: { total: [1, 10, 25, 50, 75, 125, 200], one: [0.2, 1, 2, 4, 8, 15, 25] },
  in: { total: [0.05, 0.5, 1, 2, 3, 5, 8], one: [0.01, 0.05, 0.1, 0.2, 0.3, 0.6, 1] },
};
// One blue, near zero closest to the background.
const LIGHT = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const DARK = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'];
const LINES = ['county', 'state', 'minor', 'main', 'coast', 'country'];

const VERSION = new URL(import.meta.url).search; // ?v=... on the published page, see scripts/stamp.mjs
let index = null;
const kept = new Map();
const json = async (f) => { const r = await fetch(`base/${f}.json${VERSION}`); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.json(); };
/** The base tiles under a box of grid points. */
export async function loadBase(grid, { i0, j0, w, h }) {
  index ??= await json('index');
  if (JSON.stringify(index.grid) !== JSON.stringify(grid)) throw new Error('the base map is for another grid');
  const jobs = [];
  for (let ty = Math.floor(j0 / TILE); ty * TILE < j0 + h; ty++) for (let tx = Math.floor(i0 / TILE); tx * TILE < i0 + w; tx++) {
    const k = `${tx}-${ty}`; if (!index.tiles.includes(k)) continue;
    if (!kept.has(k)) { const p = json(k).then((t) => prepare(t, index.q)); p.catch(() => kept.delete(k)); kept.set(k, p); }
    jobs.push(kept.get(k));
  }
  return Promise.all(jobs);
}
function prepare(t, q) {
  const out = { refs: t.refs.map(([r, x, y]) => [r, x / q, y / q]), towns: t.towns.map(([n, x, y, p]) => [n, x / q, y / q, p]) };
  for (const k of LINES) {
    const p = out[k] = new Path2D();
    for (const l of t[k]) { let x = 0, y = 0; for (let i = 0; i < l.length; i += 2) { x += l[i]; y += l[i + 1]; if (i) p.lineTo(x / q, y / q); else p.moveTo(x / q, y / q); } }
  }
  return out;
}

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
let over = null, overKey = ''; // everything above the rain, drawn once for a view so that playing is light

function overlay(d, g, colors, dark) {
  const { surface, ink, ink2 } = colors, { size, dpr, s, m, half } = g, { x, y, cos, sin } = d.view;
  over ??= document.createElement('canvas'); over.width = over.height = Math.round(size * dpr);
  const c = over.getContext('2d'), wide = half > 20;
  const flat = () => c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = (i, j) => [m + s * ((i - x) * cos + (j - y) * sin), m + s * ((i - x) * sin - (j - y) * cos)];
  c.lineJoin = c.lineCap = 'round'; g.turn(c);
  const road = dark ? '#d28e05' : '#f2a600', edge = dark ? '#191919' : '#5a3d00';
  const zoom = wide ? 1 : half > 8 ? 1.5 : 2.1;
  // [layer, width, color, casing width, casing color, opacity]
  for (const [k, w, col, cw, cc, a] of [
    ['county', 1, ink, 0, '', 0.35], ['state', 1.5, ink, 3, surface, 0.8],
    ['minor', 1.1 * zoom, road, 1.1 * zoom + 1, edge, wide ? 0.7 : 0.9], ['main', 2.2 * zoom, road, 2.2 * zoom + 1.6, edge, 1],
    ['coast', 1.4, ink, 2.8, surface, 1], ['country', 2.2, ink, 4, surface, 1]]) {
    c.globalAlpha = a;
    if (cw) { c.strokeStyle = cc; c.lineWidth = cw / s; for (const t of d.base) c.stroke(t[k]); }
    c.strokeStyle = col; c.lineWidth = w / s; for (const t of d.base) c.stroke(t[k]);
  }
  c.globalAlpha = 1; flat();

  const taken = [[m - 11, m - 11, m + 11, m + 11], [0, size - 32, 100, size], [size - 44, 0, size, 84]];
  const free = (r) => r[0] > 2 && r[2] < size - 2 && r[1] > 2 && r[3] < size - 2 && !taken.some((t) => r[0] < t[2] + 3 && r[2] > t[0] - 3 && r[1] < t[3] + 2 && r[3] > t[1] - 2);
  const label = (t, tx, ty) => { c.lineWidth = 3.5; c.strokeStyle = surface; c.strokeText(t, tx, ty); c.fillStyle = ink; c.fillText(t, tx, ty); };
  const towns = d.base.flatMap((t) => t.towns).sort((a, b) => b[3] - a[3]), refs = d.base.flatMap((t) => t.refs);
  const named = new Set();
  const place = (list, limit) => {
    c.font = `12px ${FONT}`;
    for (const town of list) {
      const [name, i, j] = town; if (limit <= 0) return; if (named.has(town)) continue;
      const [px, py] = at(i, j); if (px < 4 || py < 10 || px > size - 4 || py > size - 6 || !free([px - 3, py - 3, px + 3, py + 3])) continue;
      const w = c.measureText(name).width;
      const spot = [px + 6, px - 6 - w].map((l) => [l, py - 7, l + w, py + 7]).find(free);
      if (!spot) continue;
      taken.push(spot, [px - 3, py - 3, px + 3, py + 3]); limit--; named.add(town);
      c.beginPath(); c.arc(px, py, 2.5, 0, 7); c.lineWidth = 2; c.strokeStyle = surface; c.stroke(); c.fillStyle = ink; c.fill();
      label(name, spot[0], py + 4);
    }
  };
  const many = Math.round(size / 40);
  place(towns.slice(0, 60), many);
  // Road numbers: interstates first, then US and state routes
  c.font = `600 10px ${FONT}`; c.textAlign = 'center';
  const order = (r) => (r[0] === 'I' ? 0 : r[0] === 'U' ? 1 : 2), shown = [];
  let left = Math.round(size / 24);
  for (const [r, i, j] of refs.sort((a, b) => order(a[0]) - order(b[0]))) {
    if (!left) break;
    const [px, py] = at(i, j), w = c.measureText(r).width / 2 + 4, box = [px - w, py - 7, px + w, py + 7];
    if (shown.some(([q, a, b]) => q === r && Math.hypot(a - px, b - py) < size / 2.5) || !free(box)) continue;
    taken.push(box); shown.push([r, px, py]); left--;
    c.beginPath(); c.roundRect(px - w, py - 7, 2 * w, 14, 4); c.fillStyle = surface; c.fill(); c.lineWidth = 1; c.strokeStyle = road; c.stroke();
    c.fillStyle = ink; c.fillText(r, px, py + 3.5);
  }
  c.textAlign = 'left';
  place(towns, many);

  for (const [r, w, col] of [[8, 5, surface], [8, 2.5, ink]]) { c.beginPath(); c.arc(m, m, r, 0, 7); c.lineWidth = w; c.strokeStyle = col; c.stroke(); }
  c.beginPath(); c.arc(m, m, 2.5, 0, 7); c.fillStyle = ink; c.fill();
  const km = wide ? 50 : half > 8 ? 20 : 10, bar = km * 1e3 / d.grid.dx * s;
  for (const [w, col] of [[5, surface], [2, ink2]]) { c.lineWidth = w; c.strokeStyle = col; c.beginPath(); c.moveTo(10, size - 10); c.lineTo(10 + bar, size - 10); c.stroke(); }
  c.font = `12px ${FONT}`; label(`${km} km`, 10, size - 16);
}

// Returns whether some of the values are missing.
// d: {key, view (mapView), half, values (mm in view.box, -1 where missing), base (tiles), grid, unit, one}
export function drawMap(canvas, legend, d) {
  const css = getComputedStyle(canvas), color = (n) => css.getPropertyValue(n).trim();
  const dark = matchMedia('(prefers-color-scheme: dark)').matches, ramp = dark ? DARK : LIGHT;
  const colors = { surface: color('--surface'), ink: color('--ink'), ink2: color('--ink2') };
  const size = canvas.clientWidth || 340, dpr = window.devicePixelRatio || 1, { x, y, cos, sin, box } = d.view;
  const g = { size, dpr, half: d.half, s: size / (2 * d.half), m: size / 2 };
  g.turn = (c) => { c.setTransform(dpr, 0, 0, dpr, 0, 0); c.transform(cos * g.s, sin * g.s, sin * g.s, -cos * g.s, g.m - g.s * (x * cos + y * sin), g.m - g.s * (x * sin - y * cos)); };
  const px = Math.round(size * dpr); if (canvas.width !== px) canvas.width = canvas.height = px;
  const c = canvas.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = colors.surface; c.fillRect(0, 0, px, px);

  const bins = SCALES[d.unit][d.one ? 'one' : 'total'], per = d.unit === 'in' ? 1 / 25.4 : 1;
  let gaps = false; const blank = color('--grid');
  g.turn(c);
  for (let j = 0; j < box.h; j++) for (let i = 0; i < box.w; i++) {
    const v = d.values[j * box.w + i] * per; if (v < 0) { gaps = true; c.fillStyle = blank; c.fillRect(box.i0 + i - 0.53, box.j0 + j - 0.53, 1.06, 1.06); continue; }
    let k = -1; while (k < bins.length - 1 && v >= bins[k + 1]) k++;
    if (k < 0) continue;
    c.fillStyle = ramp[k]; c.fillRect(box.i0 + i - 0.53, box.j0 + j - 0.53, 1.06, 1.06); // a little over, to hide seams
  }
  const key = [d.key, x, y, size, dpr, dark, d.half, d.base.length].join();
  if (key !== overKey) { overlay(d, g, colors, dark); overKey = key; }
  c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(over, 0, 0);

  const lk = `${d.unit}${d.one}${dark}`; if (legend.dataset.key === lk) return gaps; legend.dataset.key = lk;
  legend.replaceChildren(...bins.map((b, k) => {
    const li = document.createElement('li'), i = document.createElement('i'); i.style.background = ramp[k];
    li.append(i, k === bins.length - 1 ? `${b}+` : k === 0 ? `${b} ${d.unit}` : String(b)); return li;
  }));
  return gaps;
}
