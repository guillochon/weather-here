// The RRFS map: a Lambert conformal grid on a sphere.
const RAD = Math.PI / 180;

function cone(g) {
  const a = g.latin1 * RAD, b = g.latin2 * RAD, t = (x) => Math.tan(Math.PI / 4 + x / 2);
  const n = Math.abs(a - b) < 1e-9 ? Math.sin(a) : Math.log(Math.cos(a) / Math.cos(b)) / Math.log(t(b) / t(a));
  const F = g.radius * Math.cos(a) * t(a) ** n / n;
  return { n, F, rho: (lat) => F / t(lat * RAD) ** n };
}
const wrap = (d) => ((d + 180) % 360 + 360) % 360 - 180;

/** Longitude, latitude -> fractional grid position (x along rows, y north). */
export function toGrid(g, lat, lon) {
  const c = cone(g);
  const xy = (la, lo) => { const r = c.rho(la), th = c.n * wrap(lo - g.lov) * RAD; return [r * Math.sin(th), -r * Math.cos(th)]; };
  const [x0, y0] = xy(g.lat1, g.lon1), [x, y] = xy(lat, lon);
  return { x: (x - x0) / g.dx, y: (y - y0) / g.dy };
}

/** Grid position -> {lat, lon}. */
export function fromGrid(g, i, j) {
  const c = cone(g), r0 = c.rho(g.lat1), t0 = c.n * wrap(g.lon1 - g.lov) * RAD;
  const x = r0 * Math.sin(t0) + i * g.dx, y = r0 * Math.cos(t0) - j * g.dy; // y towards the equator
  const r = Math.hypot(x, y);
  return {
    lat: 2 * Math.atan((c.F / r) ** (1 / c.n)) / RAD - 90,
    lon: wrap(g.lov + Math.atan2(x, y) / c.n / RAD),
  };
}

/** The grid point nearest a place, or null when the place is outside the area. */
export function nearest(g, lat, lon) {
  const p = toGrid(g, lat, lon), i = Math.round(p.x), j = Math.round(p.y);
  if (!(i >= 0 && j >= 0 && i < g.nx && j < g.ny)) return null;
  return { i, j, index: j * g.nx + i, km: Math.hypot((p.x - i) * g.dx, (p.y - j) * g.dy) / 1000 };
}

/** The square map around a place: its centre on the grid, the turn of north there, and the grid points it needs. */
export function mapView(g, lat, lon, half) {
  const c = toGrid(g, lat, lon), a = cone(g).n * wrap(lon - g.lov) * RAD, cos = Math.cos(a), sin = Math.sin(a);
  const r = half * (Math.abs(cos) + Math.abs(sin)) + 1; // the corners of the turned square
  const i0 = Math.max(0, Math.floor(c.x - r)), j0 = Math.max(0, Math.floor(c.y - r));
  const w = Math.min(g.nx - 1, Math.ceil(c.x + r)) - i0 + 1, h = Math.min(g.ny - 1, Math.ceil(c.y + r)) - j0 + 1;
  // East and north on the ground are (cos, sin) and (-sin, cos) on the grid.
  return { x: c.x, y: c.y, cos, sin, half, box: { i0, j0, w, h } };
}
