// The chart of temperature or wind: lines over the hours, with the rain and snow of the same hours in a strip below.
import { el, timeAxis, nowLine, control, tipLine, putTip } from './chart.js';
const HOUR = 3600e3;

/** Round steps that cover lo ... hi, about n of them. */
export function steps(lo, hi, n = 4) {
  const raw = Math.max(hi - lo, 1e-9) / n, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw - 1e-12), out = [];
  for (let k = Math.floor(lo / step + 1e-9); ; k++) { out.push(+(k * step).toPrecision(6)); if (k * step >= hi - 1e-9) return out; }
}

/** The lowest and highest value a scale must hold. It grows at once; while the place is moved it shrinks only after
 * it was much too wide for a while; at rest never, so that nothing jumps when the map is let go. least: as for scale() in chart.js. */
export function reach(least, name, lo, hi) {
  const r = least[name];
  if (!r) return least[name] = { lo, hi, since: null };
  if (lo < r.lo) r.lo = lo; if (hi > r.hi) r.hi = hi;
  if (!least.moving || hi - lo > 0.5 * (r.hi - r.lo)) r.since = null;
  else if ((r.since ??= least.time) + 700 < least.time) { r.lo = lo; r.hi = hi; r.since = null; }
  return r;
}

/** The highest and lowest hour of each day that are real turning points, not just where the day is cut. */
export function turns(values, start) {
  const days = new Map(), out = [];
  values.forEach((v, k) => { const t = new Date(start + (k + 1) * HOUR), d = `${t.getMonth()}-${t.getDate()}`; if (!days.has(d)) days.set(d, []); days.get(d).push(k); });
  for (const ks of days.values()) for (const sign of [1, -1]) {
    const k = ks.reduce((b, q) => (sign * values[q] > sign * values[b] ? q : b), ks[0]), near = [values[k - 1], values[k + 1]];
    if (near.every((x) => x !== undefined && sign * x <= sign * values[k])) out.push({ k, high: sign > 0 });
  }
  // Of two alike that are close, as around midnight, only the more extreme
  return out.filter((a) => !out.some((b) => b !== a && b.high === a.high && Math.abs(b.k - a.k) < 7 && ((a.high ? 1 : -1) * (values[b.k] - values[a.k]) || a.k - b.k) > 0));
}

// d: {least, name, title, start (ms; value k is for k + 1 hours later), unit (name of it), fmt, low (the scale begins at 0), floor (least height of the scale),
//     lines: [{values, label, kind: 'main' | 'second'}], in the unit, main one first; level: {value, label} or null; from: [0-15] or null,
//     peak: the hour to name, or null for the turning points of every day; rain, snow: [mm | null], amount(mm), shows(mm), strip (title), tips(k): [[value, label]], now, onpick}
// Returns head(k), as draw() in chart.js.
export function drawLines(svg, tip, d) {
  const W = Math.max(280, svg.parentNode.clientWidth), L = 40, R = 14, main = d.lines[0].values, n = main.length, slot = (W - L - R) / n;
  const small = W < 480, T1 = 62, H1 = small ? 150 : 220, room = d.from ? 30 : 0, T2 = T1 + H1 + room + 34, H2 = small ? 30 : 38, H = T2 + H2 + 28;
  const x = (t) => L + (t - d.start) / HOUR * slot, px = (k) => L + (k + 1) * slot, rows = [[T1, H1], [T2, H2]];
  svg.replaceChildren(); tip.hidden = true;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
  const add = (...a) => svg.appendChild(el(...a));

  const all = d.lines.flatMap((l) => l.values), r = reach(d.least, d.name, d.low ? 0 : Math.min(...all), Math.max(...all));
  let { lo, hi } = r; if (hi - lo < d.floor) { const m = d.low ? 0 : (hi + lo - d.floor) / 2; lo = m; hi = m + d.floor; }
  if (!d.low) { const room = 0.1 * (hi - lo); lo -= room; hi += room / 2; } // for the numbers below and above the line
  const tk = steps(lo, hi), y = (v) => T1 + H1 - (v - tk[0]) / (tk.at(-1) - tk[0]) * H1;
  add('text', { x: 0, y: 16, class: 'title' }, `${d.title} (${d.unit})`);
  tk.forEach((t, k) => { add('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), class: k ? 'grid' : 'axis' }); add('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, String(t)); });
  timeAxis(add, { start: d.start, n, slot, x, W, rows });

  if (d.level && d.level.value > tk[0] && d.level.value < tk.at(-1)) {
    const at = y(d.level.value); add('line', { class: 'level', x1: L, x2: W - R, y1: at, y2: at }); const wide = Math.ceil(56 / slot), far = (k) => Math.min(...main.slice(k, k + wide).map((v) => Math.abs(v - d.level.value)));
    let best = n - wide; for (let k = n - wide; k >= 0; k--) if (far(k) > far(best) + 1e-6) best = k; // where the line is farthest from it
    add('text', { class: 'leveltext', x: px(best), y: at - 5 }, d.level.label);
  }

  // The strip of rain and snow, against its own highest hour, or 1/20 inch
  add('text', { x: 0, y: T2 - 8 }, d.strip); add('line', { class: 'axis', x1: L, x2: W - R, y1: T2 + H2, y2: T2 + H2 });
  const top = Math.max(1.27, ...d.rain.map((v) => v ?? 0)), bw = Math.max(1, slot - (slot > 5 ? 2 : 0.6));
  d.rain.forEach((v, k) => {
    if (!(v > 0)) return;
    const h = v / top * H2, w = Math.min(v, d.snow[k] ?? 0) / v * h, at = { x: L + k * slot + (slot - bw) / 2, width: bw };
    if (h - w > 0.3) add('rect', { ...at, class: 'drop', y: T2 + H2 - h + w, height: h - w });
    if (w > 0.3) add('rect', { ...at, class: 'flake', y: T2 + H2 - h, height: w });
  });

  const path = (v) => v.map((q, k) => `${px(k).toFixed(1)},${y(q).toFixed(1)}`).join('L');
  for (const l of [...d.lines].reverse()) {
    if (d.low) add('path', { class: `area ${l.kind}`, d: `M${path(l.values)}L${px(n - 1)},${y(0)}L${px(0)},${y(0)}z` });
    add('path', { class: `line ${l.kind}`, d: `M${path(l.values)}` });
  }

  // Where the wind blows to, at every 3rd or 6th hour
  if (d.from) for (let k = 0, every = [3, 6, 12].find((q) => q * slot >= 17) ?? 24; k < n; k++) {
    if (new Date(d.start + (k + 1) * HOUR).getHours() % every) continue;
    add('path', { class: 'vane', d: 'M0,7V-6M-4,-2L0,-7L4,-2', transform: `translate(${px(k).toFixed(1)},${T1 + H1 + 18}) rotate(${d.from[k] * 22.5 + 180})` });
  }

  const name = (k, high) => {
    const v = main[k], text = d.fmt(v), half = text.length * 3.6, cx = Math.max(L + half, Math.min(W - half, px(k)));
    add('circle', { class: 'dot', cx: px(k), cy: y(v), r: 3.5 }); add('text', { class: 'value', x: cx, y: high ? Math.max(T1 + 10, y(v) - 9) : Math.min(T1 + H1 - 3, y(v) + 18), 'text-anchor': 'middle' }, text);
  };
  if (d.peak !== null && d.peak !== undefined) name(d.peak, true);
  else if (!small || slot * 24 > 60) for (const t of turns(main, d.start)) name(t.k, t.high);
  if (d.now > d.start && d.now < d.start + n * HOUR) nowLine(add, x(d.now), W, L, rows);

  const marks = (c) => d.lines.map((l) => el('circle', { class: `dot ${l.kind}`, r: c }));
  const track = add('g', { class: 'track', visibility: 'hidden' }), spots = marks(5);
  track.append(el('line', { x1: 0, x2: 0, y1: T1 - 6, y2: T1 + H1 }), el('line', { x1: 0, x2: 0, y1: T2, y2: T2 + H2 }), el('path', { d: `M-5,${T1 - 8}h10l-5,7z` }), ...spots);
  const head = (k) => {
    track.setAttribute('visibility', k === null ? 'hidden' : 'visible'); if (k === null) return;
    track.setAttribute('transform', `translate(${px(k)},0)`); spots.forEach((s, q) => s.setAttribute('cy', y(d.lines[q].values[k])));
  };
  const cross = add('line', { class: 'cross', y1: T1, y2: T2 + H2, visibility: 'hidden' }), dots = marks(5); for (const c of dots) { c.setAttribute('visibility', 'hidden'); svg.append(c); }
  const hide = () => { tip.hidden = true; for (const e of [cross, ...dots]) e.setAttribute('visibility', 'hidden'); };
  const show = (k) => {
    cross.setAttribute('x1', px(k)); cross.setAttribute('x2', px(k));
    dots.forEach((c, q) => { c.setAttribute('cx', px(k)); c.setAttribute('cy', y(d.lines[q].values[k])); });
    for (const e of [cross, ...dots]) e.setAttribute('visibility', 'visible');
    const at = document.createElement('div'); at.textContent = instant(d.start, k);
    tip.replaceChildren(at, ...d.tips(k).map(([v, t]) => tipLine(v, t))); putTip(tip, px(k), W, T1 + 6);
  };
  control(svg, { W, n, index: (p) => Math.round((p - L) / slot) - 1, show, hide, onpick: d.onpick, from: Math.max(0, Math.round((d.now - d.start) / HOUR) - 1) });
  return head;
}

/** "Fri, Jan 1, 3 PM", the time of value k. */
export const instant = (start, k) => new Date(start + (k + 1) * HOUR).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' });
