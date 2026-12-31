// The rain around a place, north up, from the same forecast numbers as the chart.
export const HALF = 25; // grid spacings from the centre to the edge: 75 km
const SCALES = { // lower ends of the classes, in the unit on show
  mm: { total: [1, 10, 25, 50, 75, 125, 200], one: [0.2, 1, 2, 4, 8, 15, 25] },
  in: { total: [0.05, 0.5, 1, 2, 3, 5, 8], one: [0.01, 0.05, 0.1, 0.2, 0.3, 0.6, 1] },
};
// One blue, near zero closest to the background.
const LIGHT = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const DARK = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd'];

let path = null; // the lines as paths, made once
function paths(base) {
  if (path?.base === base) return path;
  path = { base };
  for (const k of ['coast', 'country', 'state', 'county']) {
    path[k] = base[k].map((l) => {
      let x = 0, y = 0, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; const p = new Path2D();
      for (let i = 0; i < l.length; i += 2) {
        x += l[i]; y += l[i + 1];
        const a = x / base.q, b = y / base.q;
        if (i) p.lineTo(a, b); else p.moveTo(a, b);
        x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b);
      }
      return { p, x0, x1, y0, y1 };
    });
  }
  return path;
}

// d: {view (mapView), hours: arrays of mm to add up, base, grid, unit, one}
export function drawMap(canvas, legend, d) {
  const css = getComputedStyle(canvas), color = (n) => css.getPropertyValue(n).trim();
  const dark = matchMedia('(prefers-color-scheme: dark)').matches, ramp = dark ? DARK : LIGHT;
  const surface = color('--surface'), ink = color('--ink'), ink2 = color('--ink2');
  const size = canvas.clientWidth || 340, dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(size * dpr);
  const c = canvas.getContext('2d'), { x, y, cos, sin, half, box } = d.view, s = size / (2 * half), m = size / 2;
  const flat = () => c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const turned = () => { flat(); c.transform(cos * s, sin * s, sin * s, -cos * s, m - s * (x * cos + y * sin), m - s * (x * sin - y * cos)); };
  const at = (i, j) => [m + s * ((i - x) * cos + (j - y) * sin), m + s * ((i - x) * sin - (j - y) * cos)];
  flat(); c.fillStyle = surface; c.fillRect(0, 0, size, size);

  const bins = SCALES[d.unit][d.one ? 'one' : 'total'], per = d.unit === 'in' ? 1 / 25.4 : 1;
  const have = d.hours.filter(Boolean);
  turned();
  for (let j = 0; j < box.h; j++) for (let i = 0; i < box.w; i++) {
    let v = 0; for (const a of have) v += a[j * box.w + i];
    const k = bins.findLastIndex((b) => v * per >= b);
    if (k < 0) continue;
    c.fillStyle = ramp[k]; c.fillRect(box.i0 + i - 0.53, box.j0 + j - 0.53, 1.06, 1.06); // a little over, to hide seams
  }

  const base = d.base && JSON.stringify(d.base.grid) === JSON.stringify(d.grid) ? d.base : null, taken = [[m - 12, m - 12, m + 12, m + 12]];
  if (base) {
    const P = paths(base), seen = (l) => l.x1 > box.i0 && l.x0 < box.i0 + box.w && l.y1 > box.j0 && l.y0 < box.j0 + box.h;
    c.lineJoin = 'round';
    // A thin halo under each line keeps it visible on light and dark blue alike.
    for (const [k, w, a] of [['county', 1, 0.45], ['state', 1.5, 0.9], ['coast', 1.5, 0.9], ['country', 2, 1]]) for (const pass of [0, 1]) {
      c.strokeStyle = pass ? ink : surface; c.globalAlpha = pass ? a : a * 0.5; c.lineWidth = (pass ? w : w + 2) / s;
      for (const l of P[k]) if (seen(l)) c.stroke(l.p);
    }
    c.globalAlpha = 1;
  }
  flat();
  c.font = '12px system-ui, -apple-system, "Segoe UI", sans-serif'; c.lineJoin = 'round';
  const label = (t, tx, ty) => { c.lineWidth = 3.5; c.strokeStyle = surface; c.strokeText(t, tx, ty); c.fillStyle = ink; c.fillText(t, tx, ty); };
  taken.push([0, size - 30, 100, size]);
  if (base) for (const [name, qx, qy] of base.towns) {
    const [px, py] = at(qx / base.q, qy / base.q);
    if (px < 4 || py < 10 || px > size - 4 || py > size - 6) continue;
    const w = c.measureText(name).width;
    // To the right of the dot, or to the left; the biggest towns come first
    const spot = [px + 6, px - 6 - w].map((l) => [l, py - 7, l + w, py + 7]).find((r) => r[0] > 2 && r[2] < size - 2 && !taken.some((t) => r[0] < t[2] + 4 && r[2] > t[0] - 4 && r[1] < t[3] + 2 && r[3] > t[1] - 2));
    if (!spot) continue;
    taken.push(spot, [px - 3, py - 3, px + 3, py + 3]);
    c.beginPath(); c.arc(px, py, 2.5, 0, 7); c.lineWidth = 2; c.strokeStyle = surface; c.stroke(); c.fillStyle = ink; c.fill();
    label(name, spot[0], py + 4);
  }

  // The place
  for (const [r, w, col] of [[8, 5, surface], [8, 2.5, ink]]) { c.beginPath(); c.arc(m, m, r, 0, 7); c.lineWidth = w; c.strokeStyle = col; c.stroke(); }
  c.beginPath(); c.arc(m, m, 2.5, 0, 7); c.fillStyle = ink; c.fill();
  // Scale
  const bar = (50e3 / d.grid.dx) * s;
  for (const [w, col] of [[5, surface], [2, ink2]]) { c.lineWidth = w; c.strokeStyle = col; c.beginPath(); c.moveTo(10, size - 10); c.lineTo(10 + bar, size - 10); c.stroke(); }
  label('50 km', 10, size - 16);

  legend.replaceChildren(...bins.map((b, k) => {
    const li = document.createElement('li'), i = document.createElement('i'); i.style.background = ramp[k];
    li.append(i, k === bins.length - 1 ? `${b}+` : k === 0 ? `${b} ${d.unit}` : String(b)); return li;
  }));
}
