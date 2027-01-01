// The rain and snow around a place, north up, over coasts, borders, roads and towns.
// The rain comes from the same numbers as the charts; the rest from base/ (scripts/build-basemap.mjs).
import { TILE } from './lib/tiles.js';

export const HALF = 25;                 // grid spacings from the centre to the edge at first: 75 km
export const ZOOMS = [50, 25, 12.5, 6]; // and after zooming
const SCALES = { // lower ends of the classes, in the unit on show
  mm: { total: [1, 10, 25, 50, 75, 125, 200], one: [0.2, 1, 2, 4, 8, 15, 25] },
  in: { total: [0.05, 0.5, 1, 2, 3, 5, 8], one: [0.01, 0.05, 0.1, 0.2, 0.3, 0.6, 1] },
};
// One blue, near zero closest to the background.
const LIGHT = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const DARK = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'];
// Snow is a purple laid over the blue, denser the more there is.
const SNOW = { light: '#5a1fae', dark: '#b266ff' }, COVER = [0.28, 0.42, 0.55, 0.67, 0.78, 0.88, 0.96];
const rgb = (c) => { const h = c.length === 4 ? [...c.slice(1)].map((x) => x + x).join('') : c.slice(1); return [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16)); };
/** The color `over` laid on `under`, as one solid color: see-through squares would show seams. */
export function laid(under, over, cover) { const a = rgb(under), b = rgb(over); return `rgb(${a.map((x, k) => Math.round(x + (b[k] - x) * cover)).join(' ')})`; }
// Temperature, in degrees C: two hues that meet at freezing, in a gray close to the background.
const WARMTH = {
  light: [[-30, '#4a1d8c'], [-18, '#3b4cc0'], [-8, '#5b93e0'], [-1, '#cfe0ee'], [1, '#ebe8e1'], [8, '#f5cf86'], [16, '#f0a04b'], [24, '#e0662f'], [32, '#b8301f'], [42, '#6b0f1e']],
  dark: [[-30, '#c9b0ff'], [-18, '#8f9bff'], [-8, '#4d83d6'], [-1, '#34506e'], [1, '#4a4844'], [8, '#8a6420'], [16, '#b9701f'], [24, '#e0662f'], [32, '#ff8a63'], [42, '#ffd0b8']],
};
/** The color of a temperature, in steps of half a degree. */
export function warmth(c, dark) {
  const a = WARMTH[dark ? 'dark' : 'light'], t = Math.max(a[0][0], Math.min(a.at(-1)[0], Math.round(c * 2) / 2)), k = Math.max(1, a.findIndex(([x]) => x >= t));
  return laid(a[k - 1][1], a[k][1], (t - a[k - 1][0]) / (a[k][0] - a[k - 1][0]));
}
const TEAL = ['#d3f0ec', '#a5ddd6', '#70c4bb', '#3ba69d', '#1d857e', '#0f655f', '#084641'];
const LAYER = {
  temperature: {
    title: 'Temperature', road: ['#ffffff', '#5d5d5d'], darkRoad: ['#c9c9c9', '#191919'],
    marks: { in: [0, 15, 30, 45, 60, 75, 90, 105], mm: [-20, -10, 0, 10, 20, 30, 40] }, unit: { in: '°F', mm: '°C' },
    shade: (dark) => { const kept = new Map(); return (v) => kept.get(v) ?? kept.set(v, warmth(v, dark)).get(v); },
    cells: (marks, dark, unit) => { const c = (v) => warmth(unit === 'in' ? (v - 32) / 1.8 : v, dark), w = marks[1] - marks[0]; return marks.map((m) => `linear-gradient(90deg, ${[0, 1, 2, 3].map((q) => c(m + q * w / 3)).join(', ')})`); },
  },
  wind: {
    title: 'Speed', marks: { in: [5, 10, 15, 25, 35, 50, 70], mm: [10, 20, 30, 40, 60, 80, 110] }, unit: { in: 'mph', mm: 'km/h' },
    shade: (dark, unit, marks) => { const r = dark ? [...TEAL].reverse() : TEAL, per = unit === 'in' ? 2.23694 : 3.6; return (v) => { let k = -1; while (k < marks.length - 1 && v * per >= marks[k + 1]) k++; return k < 0 ? null : r[k]; }; },
    cells: (marks, dark) => (dark ? [...TEAL].reverse() : TEAL),
  },
};
const white = { road: ['#ffffff', '#5d5d5d'], darkRoad: ['#c9c9c9', '#191919'] };
/** Classes with a color each: marks are their lower ends; of(v, unit): the number they are compared with; none: nothing is drawn below the first one. */
const classes = (marks, unit, [light, dark], of = (v) => v) => ({
  marks: { in: marks.in ?? marks, mm: marks.mm ?? marks }, unit: { in: unit.in ?? unit, mm: unit.mm ?? unit },
  shade: (isDark, u, m) => { const r = isDark ? dark : light; return (v) => { const x = of(v, u); let k = -1; while (k < m.length - 1 && x >= m[k + 1]) k++; return k < 0 || r[k] === 'transparent' ? null : r[k]; }; },
  cells: (m, isDark) => (isDark ? dark : light),
});
const GRAYS = ['#e3e5f0', '#c3c7de', '#a1a6c8', '#7f85b1', '#5e6494'], SEEN = ['#4a3416', '#6f5020', '#94702f', '#b8934f', '#d6ba85', '#ecdcc0', 'transparent'], INDEX = ['#3c9a3a', '#f2cf1d', '#ee7a1a', '#d42a2a', '#7a4fc9'];
Object.assign(LAYER, {
  cloud: { title: 'Sky covered by clouds', ...classes([10, 30, 50, 70, 90], '%', [GRAYS, ['#33364a', '#50547a', '#747aa6', '#9ca2cb', '#cdd1ec']]) },
  // The colors everyone uses for it: low, moderate, high, very high, extreme
  uv: { title: 'UV index', ...white, ...classes([1, 3, 6, 8, 11], '', [INDEX, INDEX], Math.round) },
  visibility: { title: 'Visibility', ...white, ...classes({ in: [0, 0.25, 0.5, 1, 3, 5, 10], mm: [0, 0.5, 1, 2, 5, 10, 16] }, { in: ' mi', mm: ' km' }, [SEEN, ['#f6e7c8', '#dcc28e', '#b8965a', '#8f7040', '#66502f', '#413626', 'transparent']],
    (v, u) => (v >= 15.95 ? 99 : u === 'in' ? v * 0.621371 + 0.005 : v + 0.005)) },
});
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
// Roads, coasts and names are drawn once, on a canvas wider than the map, and then only moved along
// with it, so that playing and dragging are light and the names stay where they are.
const WIDE = 1.7;
let over = null, drawn = null; // drawn: the view it was drawn for
let chosen = { s: 0, towns: new Set(), refs: new Set() }; // what it names, and at which scale

// The canvas gets exactly the pixels it covers on the screen. Rounding its size in the page's units is not
// enough when the screen is scaled (125 %, 150 %): the browser would stretch the picture, and blur it.
const exact = new WeakMap();
/** Keep to the real size of the canvas; then() is called when it changes. */
export function watchSize(canvas, then) {
  const take = ([e]) => { const b = e.devicePixelContentBoxSize?.[0]; if (!b) return; exact.set(canvas, [b.inlineSize, b.blockSize]); then(); };
  try { new ResizeObserver(take).observe(canvas, { box: 'device-pixel-content-box' }); } catch { /* not in this browser: the rounded size is used */ }
}

function overlay(d, g, colors, dark) {
  const { surface, ink } = colors, { dpr, s, half } = g, { x, y, cos, sin } = d.view, n = 2 * Math.round(g.px * WIDE / 2) + g.px % 2, size = n / dpr, m = size / 2; // even or odd as the map is, so that whole pixels fall on whole pixels
  const snap = (v) => Math.round(v * dpr) / dpr; // letters are sharpest on whole pixels
  over ??= document.createElement('canvas'); over.width = over.height = n;
  const c = over.getContext('2d'), wide = half > 20;
  const flat = () => c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = (i, j) => [m + s * ((i - x) * cos + (j - y) * sin), m + s * ((i - x) * sin - (j - y) * cos)];
  c.lineJoin = c.lineCap = 'round'; g.turn(c, m);
  const [road, edge] = colors.road;
  const far = half > 35, zoom = far ? 0.6 : wide ? 1 : half > 8 ? 1.5 : 2.1;
  // [layer, width, color, casing width, casing color, opacity]
  for (const [k, w, col, cw, cc, a] of [
    ['county', 1, ink, 0, '', 0.35], ['state', 1.5, ink, 3, surface, 0.8],
    ['minor', 1.1 * zoom, road, 1.1 * zoom + 1, edge, far ? 0.45 : wide ? 0.7 : 0.9], ['main', 2.2 * zoom, road, 2.2 * zoom + 1.6, edge, 1],
    ['coast', 1.4, ink, 2.8, surface, 1], ['country', 2.2, ink, 4, surface, 1]]) {
    c.globalAlpha = a;
    if (cw) { c.strokeStyle = cc; c.lineWidth = cw / s; for (const t of d.base) c.stroke(t[k]); }
    c.strokeStyle = col; c.lineWidth = w / s; for (const t of d.base) c.stroke(t[k]);
  }
  c.globalAlpha = 1; flat();

  const e = (size - g.size) / 2; // the edge of the map itself
  const taken = [[m - 11, m - 11, m + 11, m + 11], [e, size - e - 32, e + 100, size - e], [size - e - 44, e, size - e, e + 84]];
  const free = (r) => r[0] > 2 && r[2] < size - 2 && r[1] > 2 && r[3] < size - 2 && !taken.some((t) => r[0] < t[2] + 3 && r[2] > t[0] - 3 && r[1] < t[3] + 2 && r[3] > t[1] - 2);
  const label = (t, tx, ty) => { c.lineWidth = 3.5; c.strokeStyle = surface; c.strokeText(t, tx, ty); c.fillStyle = ink; c.fillText(t, tx, ty); };
  // At the same scale, what was named stays named
  const before = Math.abs(chosen.s / s - 1) < 1e-6 ? chosen : { towns: new Set(), refs: new Set() }, named = new Set(), numbered = new Set();
  const towns = d.base.flatMap((t) => t.towns).sort((a, b) => before.towns.has(b) - before.towns.has(a) || b[3] - a[3]), refs = d.base.flatMap((t) => t.refs);
  const place = (list, limit) => {
    c.font = `12px ${FONT}`;
    for (const town of list) {
      const [name, i, j] = town; if (limit <= 0) return; if (named.has(town)) continue;
      const [px, py] = at(i, j).map(snap); if (px < 4 || py < 10 || px > size - 4 || py > size - 6 || !free([px - 3, py - 3, px + 3, py + 3])) continue;
      const w = Math.ceil(c.measureText(name).width);
      const spot = [px + 6, px - 6 - w].map((l) => [l, py - 7, l + w, py + 7]).find(free);
      if (!spot) continue;
      taken.push(spot, [px - 3, py - 3, px + 3, py + 3]); limit--; named.add(town);
      c.beginPath(); c.arc(px, py, 2.5, 0, 7); c.lineWidth = 2; c.strokeStyle = surface; c.stroke(); c.fillStyle = ink; c.fill();
      label(name, spot[0], py + 4);
    }
  };
  const many = Math.round(g.size / 40 * WIDE ** 2);
  place(towns.slice(0, 100), many);
  // Road numbers: interstates first, then US and state routes
  c.font = `600 10px ${FONT}`; c.textAlign = 'center';
  const order = (r) => (r[0] === 'I' ? 0 : r[0] === 'U' ? 1 : 2), shown = [];
  let left = Math.round(g.size / 24 * WIDE ** 2);
  for (const ref of refs.sort((a, b) => before.refs.has(b) - before.refs.has(a) || order(a[0]) - order(b[0]))) {
    if (!left) break;
    const [r, i, j] = ref, [px, py] = at(i, j).map((v) => snap(v) + 0.5 / dpr), w = snap(c.measureText(r).width / 2 + 4), box = [px - w, py - 7, px + w, py + 7];
    if (shown.some(([q, a, b]) => q === r && Math.hypot(a - px, b - py) < g.size / 2.5) || !free(box)) continue;
    taken.push(box); shown.push([r, px, py]); numbered.add(ref); left--;
    c.beginPath(); c.roundRect(px - w, py - 7, 2 * w, 14, 4); c.fillStyle = surface; c.fill(); c.lineWidth = 1; c.strokeStyle = road; c.stroke();
    c.fillStyle = ink; c.fillText(r, px, snap(py + 3.5));
  }
  c.textAlign = 'left';
  place(towns, many);
  chosen = { s, towns: named, refs: numbered };
}

/** Arrows that show where the wind blows to, at the same grid points wherever the map is moved. from: as `values` of the map, 0 to 15. */
function arrows(c, d, g, { surface, ink }) {
  const { s, m, dpr } = g, { x, y, cos, sin, box } = d.view, every = [2, 3, 4, 6, 8, 12, 16].find((k) => k * s >= 40) ?? 24;
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.lineCap = c.lineJoin = 'round'; c.beginPath();
  for (let j = Math.ceil(box.j0 / every) * every; j < box.j0 + box.h; j += every) for (let i = Math.ceil(box.i0 / every) * every; i < box.i0 + box.w; i += every) {
    const f = d.from[(j - box.j0) * box.w + i - box.i0]; if (!(f >= 0)) continue;
    const px = m + s * ((i - x) * cos + (j - y) * sin), py = m + s * ((i - x) * sin - (j - y) * cos), a = (f / 8 + 1) * Math.PI, e = Math.sin(a), n = -Math.cos(a); // e, n: along the arrow, right and down
    const at = (along, side) => [px + along * e - side * n, py + along * n + side * e];
    c.moveTo(...at(-8, 0)); c.lineTo(...at(8, 0)); c.moveTo(...at(3, -4)); c.lineTo(...at(8, 0)); c.lineTo(...at(3, 4));
  }
  for (const [w, col, a] of [[3.5, surface, 0.55], [1.5, ink, 0.85]]) { c.globalAlpha = a; c.lineWidth = w; c.strokeStyle = col; c.stroke(); }
  c.globalAlpha = 1;
}

/** The mark in the middle and the scale. */
function marks(c, d, g, { surface, ink, ink2 }) {
  const { size, m, s, dpr } = g; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.lineCap = 'round'; c.lineJoin = 'round';
  for (const [r, w, col] of [[8, 5, surface], [8, 2.5, ink]]) { c.beginPath(); c.arc(m, m, r, 0, 7); c.lineWidth = w; c.strokeStyle = col; c.stroke(); }
  c.beginPath(); c.arc(m, m, 2.5, 0, 7); c.fillStyle = ink; c.fill();
  const long = (km) => km * 1e3 / d.grid.dx * s, km = [100, 50, 20, 10].find((k) => long(k) <= size * 0.35) ?? 5, bar = long(km);
  for (const [w, col] of [[5, surface], [2, ink2]]) { c.lineWidth = w; c.strokeStyle = col; c.beginPath(); c.moveTo(10, size - 10); c.lineTo(10 + bar, size - 10); c.stroke(); }
  c.font = `12px ${FONT}`; c.lineWidth = 3.5; c.strokeStyle = surface; c.strokeText(`${km} km`, 10, size - 16); c.fillStyle = ink; c.fillText(`${km} km`, 10, size - 16);
}

// Returns whether some of the values are missing.
// d: {view (mapView), half, moving, layer (one of LAYER, not for rain; values are then degrees C, m/s, %, the UV index or km, NaN where missing), from (of the wind, see arrows),
// values (mm in box, -1 where missing), snow (the part of it that is snow, or null), box, base (tiles), grid, unit, one}
export function drawMap(canvas, legend, d) {
  const css = getComputedStyle(canvas), color = (n) => css.getPropertyValue(n).trim();
  const dark = matchMedia('(prefers-color-scheme: dark)').matches, ramp = dark ? DARK : LIGHT;
  const layer = LAYER[d.layer], orange = dark ? ['#d28e05', '#191919'] : ['#f2a600', '#5a3d00'];
  const colors = { surface: color('--surface'), ink: color('--ink'), ink2: color('--ink2'), road: (dark ? layer?.darkRoad : layer?.road) ?? orange };
  const dpr = window.devicePixelRatio || 1, guess = Math.round((canvas.clientWidth || 340) * dpr), real = exact.get(canvas), [px, py] = real && Math.abs(real[0] - guess) <= 2 ? real : [guess, guess];
  const size = px / dpr, { x, y, cos, sin } = d.view, { box } = d, see = d.view.box;
  const g = { size, px, dpr, half: d.half, s: size / (2 * d.half), m: size / 2 };
  g.turn = (c, m = g.m) => { c.setTransform(dpr, 0, 0, dpr, 0, 0); c.transform(cos * g.s, sin * g.s, sin * g.s, -cos * g.s, m - g.s * (x * cos + y * sin), m - g.s * (x * sin - y * cos)); };
  if (canvas.width !== px) canvas.width = px; if (canvas.height !== py) canvas.height = py;
  const c = canvas.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = colors.surface; c.fillRect(0, 0, px, py);

  const bins = SCALES[d.unit][d.one ? 'one' : 'total'], per = d.unit === 'in' ? 1 / 25.4 : 1;
  const classOf = (v) => { let k = -1; while (k < bins.length - 1 && v >= bins[k + 1]) k++; return k; };
  const purple = dark ? SNOW.dark : SNOW.light, table = [colors.surface, ...ramp].map((under) => [under, ...COVER.map((q) => laid(under, purple, q))]); // [rain class + 1][snow class + 1]
  let gaps = false; const blank = color('--grid');
  g.turn(c); const r0 = 0.5 + 0.5 / g.s; // half a square, and half a pixel over to hide the seams
  const i0 = Math.max(0, see.i0 - box.i0), i1 = Math.min(box.w, see.i0 + see.w - box.i0), j0 = Math.max(0, see.j0 - box.j0), j1 = Math.min(box.h, see.j0 + see.h - box.j0);
  // What is not loaded yet is gray, not dry
  if (see.i0 < box.i0 || see.j0 < box.j0 || see.i0 + see.w > box.i0 + box.w || see.j0 + see.h > box.j0 + box.h) {
    c.fillStyle = blank; c.fillRect(see.i0 - 0.5, see.j0 - 0.5, see.w, see.h);
    c.fillStyle = colors.surface; c.fillRect(box.i0 - 0.5, box.j0 - 0.5, box.w, box.h);
  }
  const marked = layer?.marks[d.unit], tint = layer?.shade(dark, d.unit, marked);
  const shade = layer ? (at) => { const v = d.values[at]; if (v !== v) { gaps = true; return blank; } return tint(v); } : (at) => {
    const v = d.values[at] * per; if (v < 0) { gaps = true; return blank; }
    const white = d.snow ? Math.max(0, d.snow[at]) * per : 0, r = classOf(v - white) + 1, w = classOf(white) + 1;
    return r || w ? table[r][w] : null;
  };
  // Neighbours of one color in a row are one rectangle
  for (let j = j0; j < j1; j++) for (let i = i0, from = i0, now = null; i <= i1; i++) {
    const next = i < i1 ? shade(j * box.w + i) : null; if (next === now) continue;
    if (now) { c.fillStyle = now; c.fillRect(box.i0 + from - r0, box.j0 + j - r0, i - from - 1 + 2 * r0, 2 * r0); }
    from = i; now = next;
  }
  if (d.from) arrows(c, d, g, colors);
  // From the wide canvas to the map: moved, turned (north turns a little from place to place) and scaled
  const fit = () => {
    const o = drawn, z = g.s / o.s, a = x - o.x, b = y - o.y, turn = [cos * o.cos + sin * o.sin, sin * o.cos - cos * o.sin];
    return { z, turn, e: g.m - g.s * (a * cos + b * sin), f: g.m - g.s * (a * sin - b * cos) };
  };
  const key = [size, dpr, dark, colors.road].join();
  let t = drawn?.key === key && drawn.base === d.base ? fit() : null;
  const reach = t && size * WIDE / 2 * t.z - 6; // how far the wide canvas goes from its middle
  if (!t || t.z < 0.7 || t.z > 1.5 || (!d.moving && (Math.abs(t.z - 1) > 1e-6 || Math.abs(t.turn[1]) * px > 0.5)) || Math.max(Math.abs(t.e - g.m), Math.abs(t.f - g.m)) + size / 2 > reach) {
    overlay(d, g, colors, dark); drawn = { key, base: d.base, x, y, cos, sin, s: g.s }; t = fit();
  }
  const half = over.width / 2;
  // At rest it is only moved, by whole pixels: anything else would blur it
  if (!d.moving) { c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(over, Math.round(t.e * dpr - half), Math.round(t.f * dpr - half)); }
  else { c.setTransform(t.z * t.turn[0], t.z * t.turn[1], -t.z * t.turn[1], t.z * t.turn[0], t.e * dpr, t.f * dpr); c.drawImage(over, -half, -half); }
  marks(c, d, g, colors);

  const lk = `${d.unit}${d.one}${dark}${d.layer ?? ''}`; if (legend.dataset.key === lk) return gaps; legend.dataset.key = lk;
  const scales = layer ? [[layer.title, layer.cells(marked, dark, d.unit), marked, layer.unit[d.unit]]] : [['Rain', ramp, bins, ` ${d.unit}`], ['Snow, as water', table[0].slice(1), bins, ` ${d.unit}`]];
  legend.replaceChildren(...scales.flatMap(([name, shades, lows, unit]) => {
    const p = document.createElement('p'), ul = document.createElement('ul'); p.textContent = name;
    ul.append(...lows.map((b, k) => {
      const li = document.createElement('li'), i = document.createElement('i'); i.style.background = shades[k];
      li.append(i, k === lows.length - 1 ? `${b}+` : k === 0 ? `${b}${unit.length > 2 && unit[0] !== ' ' ? ' ' : ''}${unit}` : String(b)); return li;
    }));
    return [p, ul];
  }));
  return gaps;
}
