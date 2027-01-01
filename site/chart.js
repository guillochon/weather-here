// Two charts over one time axis: rain in each hour with the snow of it on top (bars), and the running total (line).
// Snow is counted as the water it melts to, so that rain and snow add up.
const NS = 'http://www.w3.org/2000/svg';
const HOUR = 3600e3;
export const el = (tag, attrs = {}, text) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== undefined) e.textContent = text;
  return e;
};

/** Round axis steps: 0 ... top, about n of them. */
export function ticks(max, n = 4) {
  const raw = max / n, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw - 1e-12);
  const out = [];
  for (let k = 0; ; k++) { out.push(+(k * step).toPrecision(6)); if (k * step >= max - 1e-9) return out; }
}

/** Days, and every sixth hour, in the time of the device: lines through the charts, hours above and days below.
 * rows: [[top, height]...] of the charts; x(ms): where a time is. */
export function timeAxis(add, { start, n, slot, x, W, rows }) {
  const end = start + n * HOUR, a = new Date(start), names = hourLabels(6 * slot), T = rows[0][0], foot = rows.at(-1)[0] + rows.at(-1)[1];
  const day = (k) => new Date(a.getFullYear(), a.getMonth(), a.getDate() + k);
  for (let k = 0; +day(k) <= end; k++) {
    const m = day(k);
    for (const h of [0, 6, 12, 18]) {
      const t = new Date(m.getFullYear(), m.getMonth(), m.getDate(), h), tx = x(+t), name = names(t);
      if (+t < start || +t > end) continue;
      add('line', { x1: tx, x2: tx, y1: T - 6, y2: T, class: 'axis' });
      if (+t > start && +t < end) for (const [top, tall] of rows) add('line', { x1: tx, x2: tx, y1: top, y2: top + tall + (!h && top + tall === foot ? 6 : 0), class: h ? 'hour' : 'day' });
      if (name && tx + name.length * 3.5 <= W) add('text', { x: tx, y: T - 11, 'text-anchor': 'middle' }, name);
    }
    if (+m >= end) break;
    const x0 = x(Math.max(+m, start)), x1 = x(Math.min(+day(k + 1), end));
    const long = m.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }), short = m.toLocaleDateString(undefined, { weekday: 'short' });
    const text = x1 - x0 > long.length * 7 + 6 ? long : x1 - x0 > 32 ? short : '';
    if (text) add('text', { x: (x0 + x1) / 2, y: foot + 20, 'text-anchor': 'middle' }, text);
  }
}
/** The line at the present time. */
export function nowLine(add, x, W, L, rows) {
  const anchor = x > W - 60 ? 'end' : x < L + 20 ? 'start' : 'middle';
  for (const [t, h] of rows) add('line', { class: 'now', x1: x, x2: x, y1: t - 4, y2: t + h });
  add('text', { class: 'nowtext', x, y: rows[0][0] - 27, 'text-anchor': anchor }, 'Now');
}

/** The runs of hours from a to b where v has a number. */
export const pieces = (v, a, b) => { const out = []; let now = null; for (let k = a; k < b; k++) if (v[k] === null) now = null; else { if (!now) out.push(now = []); now.push(k); } return out; };
/** Where the mini charts go: [top, height] of each, under a chart that ends at `foot`. */
export const miniRows = (minis, foot, small) => minis.map((_, q) => { const h = small ? 30 : 38; return [foot + 34 + q * (h + 32), h]; });
/** Mini charts of what the page is not about, each in its own color, whatever page it is on.
 * minis: [{kind: 'rain' | 'temperature' | 'wind' | 'sky', title, rain, snow (mm | null), or values (null where missing, or null while they are on the way), lo, hi, split (see drawLines), level}] */
export function drawMinis(add, minis, rows, { L, R, W, n, slot }) {
  minis.forEach((m, q) => {
    const [T, H] = rows[q], foot = T + H;
    add('text', { x: 0, y: T - 8 }, m.title); add('line', { class: 'axis', x1: L, x2: W - R, y1: foot, y2: foot });
    if (m.kind === 'rain') { // against its own highest hour, or 1/20 inch
      const top = Math.max(1.27, ...m.rain.map((v) => v ?? 0)), bw = Math.max(1, slot - (slot > 5 ? 2 : 0.6));
      m.rain.forEach((v, k) => {
        if (!(v > 0)) return;
        const h = v / top * H, w = Math.min(v, m.snow[k] ?? 0) / v * h, at = { x: L + k * slot + (slot - bw) / 2, width: bw };
        if (h - w > 0.3) add('rect', { ...at, class: 'drop', y: foot - h + w, height: h - w });
        if (w > 0.3) add('rect', { ...at, class: 'flake', y: foot - h, height: w });
      });
      return;
    }
    if (!m.values) return;
    const px = (k) => (L + (k + 1) * slot).toFixed(1), y = (v) => (foot - 2 - (v - m.lo) / (m.hi - m.lo) * (H - 4)).toFixed(1);
    if (m.level > m.lo && m.level < m.hi) add('line', { class: 'level', x1: L, x2: W - R, y1: y(m.level), y2: y(m.level) });
    for (const ks of [...pieces(m.values, 0, m.split), ...pieces(m.values, m.split, n)]) {
      const p = `M${ks.map((k) => `${px(k)},${y(m.values[k])}`).join('L')}`;
      add('path', { class: `mini fill ${m.kind}`, d: `${p}V${foot}H${px(ks[0])}z` }); add('path', { class: `mini ${m.kind}`, d: p });
    }
  });
}

/** Pointer and keys. index(x): the hour at a place in the chart; show(k), hide(k); onpick(k): the tracking line goes to k; from: where the keys begin. */
export function control(svg, { W, n, index, show, hide, onpick, from }) {
  let at = null, drag = null;
  const off = () => { if (at !== null) hide(at); at = null; };
  const on = (k) => { off(); at = Math.max(0, Math.min(n - 1, k)); show(at); };
  const move = (e) => { const b = svg.getBoundingClientRect(); on(index((e.clientX - b.left) * W / b.width)); };
  // Press and drag moves the tracking line. A finger must first go sideways, as it may be scrolling the page.
  svg.onpointerdown = (e) => {
    move(e); if (e.button) return;
    drag = { x: e.clientX, on: e.pointerType === 'mouse' }; svg.setPointerCapture(e.pointerId);
    if (drag.on) onpick(at);
  };
  svg.onpointermove = (e) => {
    const was = at; move(e); if (!drag) return;
    if (!drag.on && Math.abs(e.clientX - drag.x) > 5) drag.on = true; else if (!drag.on || at === was) return;
    onpick(at);
  };
  svg.onpointerup = () => { if (drag && !drag.on) onpick(at); drag = null; }; // a tap
  svg.onpointercancel = () => { drag = null; off(); };
  svg.onpointerleave = (e) => { if (e.pointerType === 'mouse') off(); };
  svg.onblur = off;
  svg.onkeydown = (e) => {
    const k = at ?? from, to = { ArrowRight: at === null ? k : k + 1, ArrowLeft: at === null ? k : k - 1, Home: 0, End: n - 1 }[e.key];
    if (e.key === 'Escape') off();
    if (e.key === 'Enter' && at !== null) onpick(at);
    if (to !== undefined) { e.preventDefault(); on(to); }
  };
}
/** A line of the box beside the pointer. */
export const tipLine = (value, label) => { const p = document.createElement('div'), b = document.createElement('b'); b.textContent = value; p.append(b, ` ${label}`); return p; };
export function putTip(tip, x, W, top) {
  tip.hidden = false; const tw = tip.offsetWidth, left = x + 12 + tw > W ? x - 12 - tw : x + 12;
  tip.style.transform = `translate(${Math.max(0, left)}px, ${top}px)`;
}

/** Running total: the measured hours (before `split`), carried on by the forecast.
 * A measured hour that is missing is passed over; at a missing forecast hour the total stops (null). */
export function running(rain, split = 0) {
  let s = 0, known = false, ok = true;
  return rain.map((x, k) => {
    if (k < split) { if (x !== null) { s += x; known = true; } return known ? s : null; }
    if (x === null) ok = false;
    return ok ? (s += x) : null;
  });
}

/** What a scale must reach. It grows at once. While the place is moved it shrinks only after little of it
 * was in use for a while, as neighbouring places can differ a lot; at rest it never shrinks, so that nothing
 * jumps when the map is let go. least: {moving, hold (values are still missing), time (ms), and what is kept here}. */
export function scale(least, name, ...values) {
  const now = Math.max(...values), before = least[name], low = `${name}Low`, room = least.moving ? 1.15 : 1;
  if (before === undefined) least[name] = now;
  else if (now > before) { least[name] = now * room; least[low] = null; }
  else if (!least.moving || least.hold || now > 0.35 * before) least[low] = null;
  else if ((least[low] ??= least.time) + 700 < least.time) { least[name] = now * room; least[low] = null; }
  return least[name];
}

// d: {least (see scale), start (ms), split (hours before it are measured, not forecast), rain: [mm | null], with melted snow, snow: [mm | null], the part of it that is snow, band ({lo, hi, end}: the range of the running total, null where there is none; from hour `end` on it is only carried on), was (what had been forecast for the measured hours, or null), unit: {name, per (units in a mm), fmt}, minis (see drawMinis), more(k): [[value, label]...] for the box beside the pointer, now (ms), onpick(hour)}
// Returns head(k): puts the tracking line at the end of hour k in both charts, or hides it (null).
export function draw(svg, tip, d) {
  const W = Math.max(280, svg.parentNode.clientWidth), L = 40, R = 14, w = W - L - R, n = d.rain.length;
  const small = W < 480, T1 = 62, H1 = small ? 115 : 170, T2 = T1 + H1 + 48, H2 = small ? 80 : 120, minis = miniRows(d.minis, T2 + H2, small), rows = [[T1, H1], [T2, H2], ...minis], foot = rows.at(-1)[0] + rows.at(-1)[1], H = foot + 28;
  const slot = w / n, x = (t) => L + (t - d.start) / HOUR * slot;
  const u = d.unit, split = d.split || 0, total = running(d.rain, split), was = d.was, wasTotal = was && running(was, split);
  let s = 0; const snow = d.rain.map((r, k) => Math.min(r ?? 0, d.snow?.[k] ?? 0)), snowTotal = snow.map((x) => (s += x));
  const least = d.least || {};
  const tall = scale(least, 'tall', ...d.rain.map((r) => r ?? 0), ...(was || []).map((r) => r ?? 0)), sum = scale(least, 'sum', 0, ...total.filter((t) => t !== null), ...(wasTotal || []), ...(d.band?.hi || []));
  svg.replaceChildren(); tip.hidden = true;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('height', H);
  const add = (...a) => svg.appendChild(el(...a));

  const panel = (title, at, top, h, max) => {
    const tk = ticks(max), y = (v) => top + h - v / tk.at(-1) * h;
    add('text', { x: 0, y: at, class: 'title' }, title);
    for (const t of tk) {
      add('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), class: t ? 'grid' : 'axis' });
      add('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, String(t));
    }
    return y;
  };
  // Small floors keep drizzle from looking like a storm.
  const y1 = panel(`Rain and snow each hour (${u.name})`, 16, T1, H1, Math.max(tall * u.per, 1 * u.per));
  const y2 = panel(`Running total (${u.name})`, T2 - 26, T2, H2, Math.max(sum * u.per, 2 * u.per));

  const end = d.start + n * HOUR;
  timeAxis(add, { start: d.start, n, slot, x, W, rows }); drawMinis(add, d.minis, minis, { L, R, W, n, slot });

  const gap = slot > 5 ? 2 : slot > 3 ? 1 : 0.4, bw = Math.min(24, slot - gap), bars = [];
  d.rain.forEach((r, k) => {
    const bx = L + k * slot + (slot - bw) / 2;
    if (r === null) { add('rect', { x: L + k * slot, y: T1, width: slot, height: H1, class: 'gap' }); return; }
    const h = y1(0) - y1(r * u.per);
    if (h < 0.3) return;
    // From the bottom: rain, a small gap, snow. Only the top is round.
    const top = y1(0) - h, hs = snow[k] / r * h, both = hs >= 0.5 && h - hs >= 0.5, cut = both ? top + hs : hs >= 0.5 ? y1(0) : top;
    const block = (c, a, b, round) => { const q = round ? Math.min(4, bw / 2, b - a) : 0; return add('path', { class: c, d: `M${bx},${b}V${a + q}q0,${-q} ${q},${-q}h${bw - 2 * q}q${q},0 ${q},${q}V${b}z` }); };
    bars[k] = [];
    if (cut < y1(0)) bars[k].push(block(k < split ? 'bar past' : 'bar', cut, y1(0), !both));
    if (cut > top) bars[k].push(block('bar snow', top, both ? Math.max(top + 0.5, cut - (hs > 3 ? 1 : 0)) : cut, true));
  });

  // The range of all versions of the forecast, under the lines
  if (d.band) for (const [a, b, zero] of [[0, split, 0], [split, d.band.end, split ? total[split - 1] ?? 0 : 0], [d.band.end, n]]) {
    const { lo, hi } = d.band, up = [], down = [], from = zero === undefined ? [lo[a - 1], hi[a - 1]] : [zero, zero];
    if (a >= b || from[0] === null) continue;
    for (let k = a; k < b && d.band.lo[k] !== null; k++) { const px = (L + (k + 1) * slot).toFixed(1); up.push(`${px},${y2(d.band.hi[k] * u.per).toFixed(1)}`); down.unshift(`${px},${y2(d.band.lo[k] * u.per).toFixed(1)}`); }
    if (up.length) add('path', { class: zero === undefined ? 'band on' : 'band', d: `M${(L + a * slot).toFixed(1)},${y2(from[0] * u.per).toFixed(1)}V${y2(from[1] * u.per).toFixed(1)}L${up.join('L')}L${down.join('L')}z` });
  }

  // The snow in the running total: its top part, down from the line
  if (snowTotal[n - 1] > 0) {
    const up = [], down = [];
    total.forEach((t, k) => { if (t === null) return; const px = (L + (k + 1) * slot).toFixed(1); up.push(`${px},${y2(t * u.per).toFixed(1)}`); down.unshift(`${px},${y2(Math.max(0, t - snowTotal[k]) * u.per).toFixed(1)}`); });
    if (up.length) add('path', { class: 'snowarea', d: `M${L},${y2(0)}L${up.join('L')}L${down.join('L')}z` });
  }

  // What had been forecast: an outline of its bars, and a broken line
  let said = null;
  if (was) {
    let p = '', q = '', on = false;
    was.forEach((r, k) => {
      const x0 = L + k * slot, x1 = x0 + slot;
      if (r === null) { on = false; return; }
      const y = y1(r * u.per).toFixed(1); p += `${on ? 'V' : `M${x0.toFixed(1)},`}${y}H${x1.toFixed(1)}`; on = true;
    });
    wasTotal.forEach((t, k) => { if (t === null) return; if (!q) q = `M${L + k * slot},${y2(0)}`; q += `L${(L + (k + 1) * slot).toFixed(1)},${y2(t * u.per).toFixed(1)}`; said = t; });
    add('path', { class: 'was', d: p }); add('path', { class: 'was broken', d: q });
  }

  const labels = [];
  for (const [a, b, c, word] of [[0, split, ' past', ' fell'], [split, n, '', split ? ' total' : '']]) {
    const x0 = L + a * slot, pts = [[x0, y2(a ? (total[a - 1] ?? 0) * u.per : 0)]]; let last = null;
    for (let k = a; k < b && total[k] !== null; k++) { pts.push([L + (k + 1) * slot, y2(total[k] * u.per)]); last = total[k]; }
    if (pts.length < 2) continue;
    const p = pts.map((q) => q.map((v) => v.toFixed(1)).join(',')).join('L'), e = pts.at(-1);
    if (c || !d.band?.next) add('path', { class: `area${c}`, d: `M${p}L${e[0]},${y2(0)}L${x0},${y2(0)}z` });
    add('path', { class: `line${c}`, d: `M${p}` });
    add('circle', { class: `dot${c}`, cx: e[0], cy: e[1], r: 5 });
    if (last > 0) labels.push({ x: e[0] - 2, y: e[1] - 10, text: u.fmt(last) + word });
    if (c && said) labels.push({ x: e[0] - 2, y: y2(said * u.per) - 10, text: `${u.fmt(said)} forecast` });
  }
  // The two at the end of the measured hours: when they are close, both go above the higher line, clear of it
  const pair = labels.filter((l) => split && l.x < L + split * slot).sort((a, b) => b.y - a.y);
  if (pair.length === 2 && pair[0].y - pair[1].y < 32) { pair[0].y = pair[1].y; pair[1].y -= 14; }
  for (const l of labels) add('text', { class: 'value', x: l.x, y: l.y, 'text-anchor': 'end' }, l.text);

  if (d.now > d.start && d.now < end) nowLine(add, x(d.now), W, L, rows);

  // The tracking line, shared by both charts
  const track = add('g', { class: 'track', visibility: 'hidden' });
  for (const [t, h] of [[T1, H1], [T2, H2]]) track.append(el('line', { x1: 0, x2: 0, y1: t - 6, y2: t + h }), el('path', { d: `M-5,${t - 8}h10l-5,7z` }));
  for (const [t, h] of minis) track.append(el('line', { x1: 0, x2: 0, y1: t, y2: t + h }));
  const spot = track.appendChild(el('circle', { class: 'dot', r: 5 }));
  let lit = null;
  const mark = (k, c, on) => { for (const b of bars[k] || []) b.classList.toggle(c, on); };
  const head = (k) => {
    if (lit !== null) mark(lit, 'at', false);
    lit = k; track.setAttribute('visibility', k === null ? 'hidden' : 'visible');
    if (k === null) return;
    mark(k, 'at', true); track.setAttribute('transform', `translate(${L + (k + 1) * slot},0)`);
    spot.setAttribute('visibility', total[k] === null ? 'hidden' : 'inherit');
    if (total[k] !== null) spot.setAttribute('cy', y2(total[k] * u.per));
  };

  // Pointer and keyboard
  const cross = add('line', { class: 'cross', y1: T1, y2: foot, visibility: 'hidden' });
  const dot = add('circle', { class: 'dot', r: 5, visibility: 'hidden' });
  const hide = (k) => { mark(k, 'on', false); tip.hidden = true; for (const e of [cross, dot]) e.setAttribute('visibility', 'hidden'); };
  const show = (k) => {
    mark(k, 'on', true);
    const cx = L + (k + 0.5) * slot, line = tipLine;
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    if (total[k] !== null) { dot.setAttribute('cx', L + (k + 1) * slot); dot.setAttribute('cy', y2(total[k] * u.per)); dot.setAttribute('visibility', 'visible'); }
    const head = document.createElement('div'); head.textContent = hourName(d.start, k);
    tip.replaceChildren(head, line(d.rain[k] === null ? 'missing' : u.fmt(d.rain[k]), k < split ? 'measured this hour' : 'forecast this hour'), line(total[k] === null ? '–' : u.fmt(total[k]), k < split ? 'fell so far' : 'total by then'));
    if (total[k] !== null && u.shows(snowTotal[k])) tip.append(line(`${u.fmt(snow[k])}, ${u.fmt(snowTotal[k])}`, 'of these as snow'));
    if (was && k < split && was[k] !== null) tip.append(line(u.fmt(was[k]), 'day-ahead forecast'), line(u.fmt(wasTotal[k]), 'forecast so far'));
    if (d.band && d.band.lo[k] !== null) tip.append(line(`${u.fmt(d.band.lo[k]).split(' ')[0]} to ${u.fmt(d.band.hi[k])}`, k < d.band.end ? 'range of the total' : 'range, carried on'));
    tip.append(...d.more(k).map(([v, t]) => line(v, t))); putTip(tip, cx, W, T1 + 6);
  };
  control(svg, { W, n, index: (px) => Math.floor((px - L) / slot), show, hide, onpick: d.onpick, from: Math.max(0, Math.floor((d.now - d.start) / HOUR)) });
  return head;
}

/** Names for the hours 0, 6, 12 and 18 that stand `room` pixels apart: "6 PM", or "6p" where that is too wide.
 * Where even these do not fit, only midnight and noon are named, or only noon. Returns name(date), '' for none. */
export function hourLabels(room, locale) {
  const long = (t) => t.toLocaleTimeString(locale, { hour: 'numeric' });
  const short = (t) => { const p = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).formatToParts(t), get = (k) => p.find((q) => q.type === k)?.value ?? ''; return get('hour') + (/^[ap]/i.exec(get('dayPeriod'))?.[0].toLowerCase() ?? ''); };
  for (const step of [6, 12, 24]) for (const name of [long, short]) {
    const widest = Math.max(...[0, 6, 12, 18].map((h) => name(new Date(2026, 0, 1, h)).length));
    if (widest * 7 + 5 <= room * step / 6) return (t) => ((t.getHours() + (step === 24 ? 12 : 0)) % step ? '' : name(t));
  }
  return () => '';
}

/** "Thu, Dec 31, 4 PM – 5 PM" for hour k (0 = the first hour after the start). */
export function hourName(start, k) {
  const a = new Date(start + k * HOUR), b = new Date(start + (k + 1) * HOUR), h = { hour: 'numeric', ...(a.getMinutes() ? { minute: '2-digit' } : {}) };
  return `${a.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, ${a.toLocaleTimeString(undefined, h)} – ${b.toLocaleTimeString(undefined, h)}`;
}
