// Make site/base/: coasts, borders, roads and towns on the RRFS grid, cut into the same tiles as
// the rain. It changes only if the grid does, so the result is committed.
//   node scripts/build-basemap.mjs FOLDER
// FOLDER holds
//   census/  cb_2023_us_county_500k.zip and tl_2024_*_prisecroads.zip  (www2.census.gov/geo/tiger)
//   coast/   coastlines-split-4326.zip  (osmdata.openstreetmap.de, from OpenStreetMap, ODbL): it follows
//            the bays and harbors, which the Census outlines treat as land
//   ne/      ne_10m_{lakes,admin_0_boundary_lines_land,admin_1_states_provinces_lines,roads}.geojson
//            (github.com/nvkelso/natural-earth-vector), for Canada, Mexico and the big lakes
//   geo/     cities5000.zip  (download.geonames.org/export/dump, CC BY 4.0)
import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { decode } from '../site/lib/grib2.js';
import { toGrid } from '../site/lib/grid.js';
import { TILE } from '../site/lib/tiles.js';
import { shapes, unzip } from './shapefile.mjs';

const dir = process.argv[2];
const Q = 40;           // steps per grid spacing: 75 m
const TOL = 0.05 * Q;   // simplification: 150 m
const { grid } = decode(new Uint8Array(readFileSync(new URL('../test/fixtures/rrfs-2026123112-h001.grb2', import.meta.url))));
const near = ([lon, lat]) => lon > -140 && lon < -55 && lat > 15 && lat < 58;
const put = ([lon, lat]) => { const p = toGrid(grid, lat, lon); return [Math.round(p.x * Q), Math.round(p.y * Q)]; };
const ne = (n) => JSON.parse(readFileSync(join(dir, 'ne', `ne_10m_${n}.geojson`))).features.filter((f) => f.geometry);
const parts = (g) => ({ LineString: [g.coordinates], MultiLineString: g.coordinates, Polygon: g.coordinates, MultiPolygon: g.coordinates?.flat?.(1) })[g.type] || [];
const layer = (n, keep = () => true) => ne(n).filter((f) => keep(f.properties)).flatMap((f) => parts(f.geometry)).filter((l) => l.some(near)).map((l) => l.map(put));

function simplify(p, tol = TOL) { // Douglas-Peucker
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length), todo = [[0, p.length - 1]]; keep[0] = keep[p.length - 1] = 1;
  while (todo.length) {
    const [a, b] = todo.pop(), [x, y] = p[a], dx = p[b][0] - x, dy = p[b][1] - y, l2 = dx * dx + dy * dy;
    let far = tol * tol, at = 0;
    for (let k = a + 1; k < b; k++) {
      const u = p[k][0] - x, v = p[k][1] - y, t = l2 ? Math.max(0, Math.min(1, (u * dx + v * dy) / l2)) : 0, d = (u - t * dx) ** 2 + (v - t * dy) ** 2;
      if (d > far) { far = d; at = k; }
    }
    if (at) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return p.filter((_, k) => keep[k]);
}
/** Points along a line, no more than `step` apart. */
function dense(l, step) {
  const out = [l[0]];
  for (let k = 1; k < l.length; k++) {
    const [a, b] = l[k - 1], [c, d] = l[k], n = Math.ceil(Math.hypot(c - a, d - b) / step);
    for (let i = 1; i <= n; i++) out.push([a + (c - a) * i / n, b + (d - b) * i / n]);
  }
  return out;
}
/** A set of small squares, to ask whether something is already there. */
class Mask {
  constructor(cell) { this.cell = cell; this.set = new Set(); }
  key(i, j) { return (i + 4000) * 200000 + j + 4000; }
  add(l) { for (const [x, y] of dense(l, this.cell / 2)) this.set.add(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell))); }
  near([x, y]) { const i = Math.floor(x / this.cell), j = Math.floor(y / this.cell); for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) if (this.set.has(this.key(i + a, j + b))) return true; return false; }
}
/** The stretches of a line for which test() is true or false. */
function split(l, test) {
  const p = dense(l, Q / 4), out = [];
  let run = [p[0]], was = test(p[0]);
  for (let k = 1; k < p.length; k++) { const is = test(p[k]); run.push(p[k]); if (is !== was) { out.push([was, run]); run = [p[k]]; was = is; } }
  out.push([was, run]);
  return out.filter(([, r]) => r.length > 1);
}
/** Cut detours that come back to within 170 m inside 3 km: piers, slips and narrow creeks. */
function noPiers(l) {
  const p = dense(l, 1), out = [p[0]];
  for (let k = 0; k < p.length - 1;) {
    let to = k + 1;
    for (let j = Math.min(p.length - 1, k + 40); j > k + 5; j--) if (Math.hypot(p[j][0] - p[k][0], p[j][1] - p[k][1]) < 2.3) { to = j; break; }
    k = to; out.push(p[k]);
  }
  return out;
}
/** Join lines that share an end, so that small islands can be told from pieces of a coast. */
function join2(lines) {
  const at = new Map(), used = new Set(), out = [], add = (q, l) => { const k = String(q); if (!at.has(k)) at.set(k, []); at.get(k).push(l); };
  for (const l of lines) if (l.length > 1) add(l[0], l);
  const ends = new Set(lines.map((l) => String(l.at(-1))));
  const go = (l) => {
    const r = [...l]; used.add(l);
    for (;;) { const n = (at.get(String(r.at(-1))) || []).find((x) => !used.has(x)); if (!n) break; used.add(n); for (let k = 1; k < n.length; k++) r.push(n[k]); }
    out.push(r);
  };
  for (const l of lines) if (l.length > 1 && !used.has(l) && !ends.has(String(l[0]))) go(l);
  for (const l of lines) if (l.length > 1 && !used.has(l)) go(l);
  return out;
}
const far = (lines, mask) => lines.flatMap((l) => split(l, (p) => mask.near(p)).filter(([on, r]) => !on && r.length > 3).map(([, r]) => r));

// Counties of the 48 states. An edge of one county is a shore or the national border, an edge
// of two is a county line, or a state line if their states differ.
const SKIP = new Set(['02', '15', '60', '66', '69', '72', '78']);
const edges = new Map();
for (const { props, parts: rings } of shapes(join(dir, 'census', 'cb_2023_us_county_500k.zip'))) {
  if (SKIP.has(props.STATEFP)) continue;
  for (const ring of rings) {
    const p = ring.map(put).filter((q, k, a) => !k || q[0] !== a[k - 1][0] || q[1] !== a[k - 1][1]).map(String);
    for (let k = 1; k < p.length; k++) {
      const key = p[k] < p[k - 1] ? `${p[k]}|${p[k - 1]}` : `${p[k - 1]}|${p[k]}`, e = edges.get(key);
      if (e) e.push(props.STATEFP); else edges.set(key, [props.STATEFP]);
    }
  }
}
function chain(keep) {
  const links = new Map(), out = [];
  for (const [key, s] of edges) if (keep(s)) { const [a, b] = key.split('|'); for (const [u, v] of [[a, b], [b, a]]) { if (!links.has(u)) links.set(u, new Set()); links.get(u).add(v); } }
  const ends = new Set([...links].filter(([, v]) => v.size !== 2).map(([k]) => k));
  const walk = (a, b) => {
    const l = [a];
    for (;;) { links.get(a).delete(b); links.get(b).delete(a); l.push(b); if (ends.has(b) || !links.get(b).size) break; a = b; [b] = links.get(b); }
    out.push(l.map((s) => s.split(',').map(Number)));
  };
  for (const k of ends) while (links.get(k).size) walk(k, [...links.get(k)][0]);
  for (const [k, v] of links) while (v.size) walk(k, [...v][0]);
  return out;
}
const outer = chain((s) => s.length === 1), usMask = new Mask(Q); for (const l of outer) usMask.add(l);
const borderNE = layer('admin_0_boundary_lines_land'), borderMask = new Mask(Q); for (const l of borderNE) borderMask.add(l);
const L = { coast: [], country: [], state: chain((s) => s.length > 1 && s.some((x) => x !== s[0])), county: chain((s) => s.length > 1 && s.every((x) => x === s[0])) };
for (const l of outer) for (const [on, r] of split(l, (p) => borderMask.near(p))) if (on) L.country.push(r);
// The sea from OpenStreetMap, the Great Lakes from the counties, other big lakes from Natural Earth
for (const { parts: ls } of shapes(join(dir, 'coast', 'coastlines-split-4326.zip'), [-140, 15, -55, 58])) for (const l of ls) L.coast.push(l.map(put));
L.coast = join2(L.coast);
const great = new Mask(Q); for (const l of layer('lakes', (p) => /^(Lake )?(Superior|Michigan|Huron|Erie|Ontario|Saint Clair|St\.? Clair)$/i.test(p.name || ''))) great.add(l);
for (const l of outer) for (const [on, r] of split(l, (p) => great.near(p) && !borderMask.near(p))) if (on) L.coast.push(r);
L.country.push(...far(borderNE, usMask));
L.coast.push(...far(layer('lakes', (p) => p.scalerank <= 6), usMask));
L.state.push(...far(layer('admin_1_states_provinces_lines', (p) => !/^US/.test(p.ADM0_A3 || p.adm0_a3)), usMask));

// Roads: motorways first, so that they win where two names share a road, and one line for both carriageways.
const roads = { main: [], minor: [] }, laid = new Mask(2), names = [];
const rank = (p) => (p.MTFCC === 'S1100' ? 0 : 3) + ({ I: 0, U: 1, S: 2 }[p.RTTYP] ?? 2.5);
const all = [];
for (const f of readdirSync(join(dir, 'census')).filter((n) => n.endsWith('prisecroads.zip')).sort()) for (const { props, parts: ls } of shapes(join(dir, 'census', f)))
  for (const l of ls) all.push([rank(props), props, l.map(put)]);
all.sort((a, b) => a[0] - b[0]);
const usRoads = new Mask(Q / 2);
const lay = (l, kind, ref) => {
  // A stretch that runs beside a line already laid is dropped, but a crossing is not: it is short
  // and part of a longer line. What is kept reaches a little into the dropped stretch, to join up.
  const p = dense(l, 2), covered = p.map((q) => laid.near(q)), kept = [];
  if (covered.every(Boolean)) return;
  let from = 0;
  for (let a = 0, k = 1; k <= p.length; k++) if (k === p.length || covered[k] !== covered[a]) {
    if (covered[a] && k - a > 10) { if (a > 0) kept.push(p.slice(from, a + 3)); from = k - 3; }
    if (k === p.length && !(covered[a] && k - a > 10)) kept.push(p.slice(Math.max(0, from)));
    a = k;
  }
  for (const r of kept) { laid.add(r); roads[kind].push(r); if (ref) names.push([ref, r]); }
};
for (const [r, p, l] of all) {
  const m = /^(I-|US Hwy|State (?:Rte|Hwy|Rd)|[A-Z]{2} Hwy|.* Hwy)\s*(\d+[A-Z]?)$/.exec(p.FULLNAME || '');
  const ref = m && p.RTTYP === 'I' ? `I-${m[2]}` : m && p.RTTYP === 'U' ? `US ${m[2]}` : m && p.RTTYP === 'S' ? m[2] : '';
  lay(l, r < 3 ? 'main' : 'minor', ref); usRoads.add(l);
}
// Canada and Mexico
for (const f of ne('roads').filter((g) => !/^(USA?|United States)/.test(g.properties.sov_a3 || '') && ['Major Highway', 'Secondary Highway', 'Beltway'].includes(g.properties.type)))
  for (const l of parts(f.geometry)) if (l.some(near)) for (const r of far([l.map(put)], usRoads)) lay(r, f.properties.type === 'Secondary Highway' ? 'minor' : 'main', '');

const towns = unzip(join(dir, 'geo', 'cities5000.zip')).txt().toString('utf8').trim().split('\n').map((l) => l.split('\t'))
  .filter((t) => ['US', 'CA', 'MX', 'CU', 'BS'].includes(t[8]) && !['PPLX', 'PPLQ', 'PPLH'].includes(t[7]) && near([+t[5], +t[4]]))
  .map((t) => [t[1], ...put([+t[5], +t[4]]), +t[14]]).sort((a, b) => b[3] - a[3]);

// Cut into tiles. A line that leaves a tile keeps its next point, so that nothing is missing at the seam.
const tiles = new Map(), T = TILE * Q;
const tile = (x, y) => { // tiles meet half-way between grid points
  const tx = Math.floor((x + Q / 2) / T), ty = Math.floor((y + Q / 2) / T);
  if (tx < 0 || ty < 0 || tx * TILE >= grid.nx || ty * TILE >= grid.ny) return null;
  const k = `${tx}-${ty}`; if (!tiles.has(k)) tiles.set(k, { coast: [], country: [], state: [], county: [], main: [], minor: [], refs: [], towns: [] });
  return tiles.get(k);
};
const delta = (s) => s.flatMap((q, k) => (k ? [q[0] - s[k - 1][0], q[1] - s[k - 1][1]] : q));
for (const [name, lines] of Object.entries({ ...L, ...roads })) for (const line of lines) {
  const shut = line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1];
  if (name === 'coast' && shut && Math.abs(line.reduce((t, q, k) => (k ? t + line[k - 1][0] * q[1] - q[0] * line[k - 1][1] : 0), 0)) / 2 < 36) continue; // islets under 0.2 km2
  const s = simplify(name === 'coast' ? noPiers(line) : line, name === 'coast' ? 1.2 : TOL).map((q) => q.map(Math.round)); if (s.length < 2) continue;
  if (s.length < 5 && Math.hypot(s[0][0] - s.at(-1)[0], s[0][1] - s.at(-1)[1]) < 2 * TOL) continue; // specks
  const p = dense(s, T / 4).map((q) => q.map(Math.round)); // long straight lines must not jump over a tile
  let run = [p[0]], t = tile(...p[0]);
  const flush = () => { if (t && run.length > 1) t[name].push(delta(simplify(run, 0.7))); };
  for (let k = 1; k < p.length; k++) { run.push(p[k]); const u = tile(...p[k]); if (u !== t) { flush(); run = [p[k - 1], p[k]]; t = u; } }
  flush();
}
// Road numbers, about one every 15 km of each road
const placed = new Map();
for (const [ref, l] of names) {
  const p = dense(l, Q / 2), seen = placed.get(ref) || []; placed.set(ref, seen);
  for (let k = Math.min(10, p.length >> 1); k < p.length; k += 4) {
    const [x, y] = p[k]; if (seen.some(([a, b]) => Math.hypot(a - x, b - y) < 5 * Q)) continue;
    seen.push([x, y]); tile(x, y)?.refs.push([ref, Math.round(x), Math.round(y)]);
  }
}
for (const t of towns) tile(t[1], t[2])?.towns.push(t);

const out = new URL('../site/base/', import.meta.url); rmSync(out, { recursive: true, force: true }); mkdirSync(out);
const sizes = [];
for (const [k, t] of tiles) { const s = JSON.stringify(t); sizes.push(s.length); writeFileSync(new URL(`${k}.json`, out), s); }
writeFileSync(new URL('index.json', out), JSON.stringify({ q: Q, grid, tiles: [...tiles.keys()] }));
sizes.sort((a, b) => a - b);
for (const n of ['coast', 'country', 'state', 'county', 'main', 'minor', 'refs', 'towns']) console.log(n, Math.round([...tiles.values()].reduce((s, t) => s + JSON.stringify(t[n]).length, 0) / 1e3), 'kB');
console.log(tiles.size, 'tiles, kB: total', Math.round(sizes.reduce((a, b) => a + b, 0) / 1e3), 'median', sizes[sizes.length >> 1] / 1e3, 'largest', sizes.at(-1) / 1e3);
