// Make site/basemap.json: coasts, borders and towns on the RRFS grid, from Natural Earth 1:10m
// (public domain). It changes only if the grid does, so the result is committed.
//   node scripts/build-basemap.mjs FOLDER   with the ne_10m_*.geojson files of
//   https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decode } from '../site/lib/grib2.js';
import { toGrid } from '../site/lib/grid.js';

const Q = 10;          // steps per grid spacing: 300 m
const TOL = 0.15 * Q;  // simplification, about one pixel on the page
const read = (n) => JSON.parse(readFileSync(join(process.argv[2], `ne_10m_${n}.geojson`))).features.filter((f) => f.geometry);
const { grid } = decode(new Uint8Array(readFileSync(new URL('../test/fixtures/rrfs-2026123112-h001.grb2', import.meta.url))));

const near = ([lon, lat]) => lon > -140 && lon < -55 && lat > 15 && lat < 58;
const put = ([lon, lat]) => { const p = toGrid(grid, lat, lon); return [Math.round(p.x * Q), Math.round(p.y * Q)]; };
const inside = ([x, y]) => x >= -Q && y >= -Q && x <= grid.nx * Q && y <= grid.ny * Q;
const lines = (g) => ({ LineString: [g.coordinates], MultiLineString: g.coordinates, Polygon: g.coordinates, MultiPolygon: g.coordinates?.flat?.(1) })[g.type] || [];

function simplify(p) { // Douglas-Peucker
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length), todo = [[0, p.length - 1]]; keep[0] = keep[p.length - 1] = 1;
  while (todo.length) {
    const [a, b] = todo.pop(), [x, y] = p[a], dx = p[b][0] - x, dy = p[b][1] - y, l2 = dx * dx + dy * dy;
    let far = TOL * TOL, at = 0;
    for (let k = a + 1; k < b; k++) {
      const u = p[k][0] - x, v = p[k][1] - y, t = l2 ? Math.max(0, Math.min(1, (u * dx + v * dy) / l2)) : 0, d = (u - t * dx) ** 2 + (v - t * dy) ** 2;
      if (d > far) { far = d; at = k; }
    }
    if (at) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return p.filter((_, k) => keep[k]);
}
// Cut to the grid, simplify, and store as x, y, then steps.
function pack(list) {
  const out = [];
  const flush = (run) => {
    const s = simplify(run); if (s.length < 2) return;
    if (s.length < 4 && Math.hypot(s[0][0] - s.at(-1)[0], s[0][1] - s.at(-1)[1]) < 2 * TOL) return; // specks
    out.push(s.flatMap((q, k) => (k ? [q[0] - s[k - 1][0], q[1] - s[k - 1][1]] : q)));
  };
  for (const l of list) {
    let run = [];
    for (const q of l) { if (inside(q)) run.push(q); else { if (run.length > 1) flush(run); run = []; } }
    if (run.length > 1) flush(run);
  }
  return out;
}
const layer = (name, keep = () => true) => read(name).filter((f) => keep(f.properties)).flatMap((f) => lines(f.geometry)).filter((l) => l.some(near)).map((l) => l.map(put));

// Counties: keep each edge that two counties of one state share, once, and join the edges into lines.
function counties() {
  const edges = new Map(), links = new Map();
  for (const f of read('admin_2_counties')) for (const ring of lines(f.geometry)) {
    if (!ring.some(near)) continue;
    const p = ring.map(put).map(String);
    for (let k = 1; k < p.length; k++) if (p[k] !== p[k - 1]) {
      const key = p[k] < p[k - 1] ? `${p[k]}|${p[k - 1]}` : `${p[k - 1]}|${p[k]}`;
      const e = edges.get(key) || []; e.push(f.properties.REGION); edges.set(key, e);
    }
  }
  for (const [key, s] of edges) if (s.length === 2 && s[0] === s[1]) {
    const [a, b] = key.split('|');
    for (const [u, v] of [[a, b], [b, a]]) { if (!links.has(u)) links.set(u, new Set()); links.get(u).add(v); }
  }
  const out = [];
  const walk = (a, b) => {
    const l = [a];
    for (;;) {
      links.get(a).delete(b); links.get(b).delete(a); l.push(b);
      if (links.get(b).size !== 1 || ends.has(b)) break;
      a = b; [b] = links.get(b);
    }
    out.push(l.map((s) => s.split(',').map(Number)));
  };
  const ends = new Set([...links].filter(([, v]) => v.size !== 2).map(([k]) => k));
  for (const k of ends) while (links.get(k).size) walk(k, [...links.get(k)][0]);
  for (const [k, v] of links) while (v.size) walk(k, [...v][0]);
  return out;
}
const towns = read('populated_places_simple').filter((f) => near(f.geometry.coordinates)).map((f) => [f.properties.name, ...put(f.geometry.coordinates), f.properties.pop_max])
  .filter((t) => inside(t.slice(1, 3))).sort((a, b) => b[3] - a[3]).map((t) => t.slice(0, 3)); // biggest first
const out = {
  q: Q, grid,
  coast: pack([...layer('coastline'), ...layer('lakes', (p) => p.scalerank <= 6)]),
  country: pack(layer('admin_0_boundary_lines_land')), state: pack(layer('admin_1_states_provinces_lines')), county: pack(counties()), towns,
};
const text = JSON.stringify(out);
writeFileSync(new URL('../site/basemap.json', import.meta.url), text);
for (const k of ['coast', 'country', 'state', 'county', 'towns']) console.log(k, out[k].length, JSON.stringify(out[k]).length);
console.log('bytes', text.length);
