// A small GRIB2 reader: just what NOAA's RRFS and RTMA messages use, and the ozone of its GFS.
// Grid: Lambert conformal (template 3.30), rows west to east, south to north; or latitudes and longitudes (3.0), rows north to south.
// Packing: simple (5.0) and complex with spatial differencing (5.3).

const s16 = (v, o) => { const x = v.getUint16(o); return x & 0x8000 ? -(x & 0x7fff) : x; };
const s32 = (v, o) => { const x = v.getUint32(o); return x >= 0x80000000 ? -(x - 0x80000000) : x; };

class Bits {
  constructor(bytes, pos) { this.b = bytes; this.p = pos; this.acc = 0; this.n = 0; }
  // At most 24 bits at a time, so that the accumulator stays inside 32 bits.
  read(w) {
    while (this.n < w) {
      if (this.p >= this.b.length) throw new Error('GRIB: data section ended early');
      this.acc = ((this.acc << 8) | this.b[this.p++]) >>> 0; this.n += 8;
    }
    this.n -= w;
    const x = this.acc >>> this.n;
    this.acc = this.n ? this.acc & ((1 << this.n) - 1) : 0;
    return x;
  }
  align() { this.acc = 0; this.n = 0; }
}

function uint(b, o, n) { let x = 0; for (let i = 0; i < n; i++) x = x * 256 + b[o + i]; return x; }
// GRIB writes negative numbers as a sign bit and a magnitude.
function sint(b, o, n) {
  if (!n) return 0;
  const x = uint(b, o, n), half = 2 ** (8 * n - 1);
  return x >= half ? half - x : x;
}

/** Decode one GRIB2 message. Returns {grid, values: Float32Array}. */
export function decode(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || v.getUint32(0) !== 0x47524942 || bytes[7] !== 2) throw new Error('Not a GRIB2 message');
  const total = v.getUint32(8) * 2 ** 32 + v.getUint32(12);
  if (total > bytes.length) throw new Error('GRIB: message is cut short');
  const at = {};
  for (let o = 16; o < total - 4;) {
    const len = v.getUint32(o);
    if (len < 5) throw new Error('GRIB: bad section length');
    at[bytes[o + 4]] = o; o += len;
  }
  for (const s of [3, 5, 6, 7]) if (at[s] === undefined) throw new Error(`GRIB: section ${s} is missing`);
  if (bytes[at[6] + 5] !== 255) throw new Error('GRIB: bitmaps are not supported');
  const grid = readGrid(v, at[3]);
  const values = readValues(bytes, v, at[5], at[7]);
  if (values.length !== grid.nx * grid.ny) throw new Error('GRIB: number of values does not match the grid');
  return { grid, values };
}

function readGrid(v, o) {
  if (v.getUint16(o + 12) === 0) {
    if (v.getUint8(o + 71) !== 0) throw new Error('GRIB: unexpected scanning order');
    return { nx: v.getUint32(o + 30), ny: v.getUint32(o + 34), lat1: s32(v, o + 46) / 1e6, lon1: s32(v, o + 50) / 1e6, di: v.getUint32(o + 63) / 1e6, dj: v.getUint32(o + 67) / 1e6 };
  }
  if (v.getUint16(o + 12) !== 30) throw new Error('GRIB: not a Lambert grid');
  const shape = v.getUint8(o + 14), scan = v.getUint8(o + 64);
  if (shape !== 6 && (shape !== 1 || v.getUint8(o + 15))) throw new Error('GRIB: unexpected Earth shape'); // 1: a sphere of the radius given, in whole meters
  if (scan !== 64) throw new Error('GRIB: unexpected scanning order');
  const deg = (p) => s32(v, o + p) / 1e6;
  return {
    nx: v.getUint32(o + 30), ny: v.getUint32(o + 34),
    lat1: deg(38), lon1: deg(42), lov: deg(51),
    dx: v.getUint32(o + 55) / 1e3, dy: v.getUint32(o + 59) / 1e3,
    latin1: deg(65), latin2: deg(69), radius: shape === 1 ? v.getUint32(o + 16) : 6371229,
  };
}

function readValues(bytes, v, s5, s7) {
  const n = v.getUint32(s5 + 5), template = v.getUint16(s5 + 9);
  const R = v.getFloat32(s5 + 11), D = 10 ** -s16(v, s5 + 17), E = 2 ** s16(v, s5 + 15) * D, base = R * D;
  const nbits = bytes[s5 + 19], out = new Float32Array(n), p0 = s7 + 5;
  const end = s7 + v.getUint32(s7);
  const data = bytes.subarray(0, end);

  if (template === 0) {
    if (!nbits) return out.fill(base);
    const r = new Bits(data, p0);
    for (let i = 0; i < n; i++) out[i] = base + r.read(nbits) * E;
    return out;
  }
  if (template !== 3) throw new Error(`GRIB: packing 5.${template} is not supported`);
  if (bytes[s5 + 22] !== 0) throw new Error('GRIB: missing-value codes are not supported');

  const ng = v.getUint32(s5 + 31);
  const widthRef = bytes[s5 + 35], widthBits = bytes[s5 + 36];
  const lenRef = v.getUint32(s5 + 37), lenInc = bytes[s5 + 41], lastLen = v.getUint32(s5 + 42), lenBits = bytes[s5 + 46];
  const order = bytes[s5 + 47], extra = bytes[s5 + 48];
  if (order !== 1 && order !== 2) throw new Error('GRIB: unexpected differencing order');
  if (!ng) return out.fill(base);

  const first = [], q0 = p0 + (order + 1) * extra;
  for (let k = 0; k < order; k++) first.push(sint(bytes, p0 + k * extra, extra));
  const minDiff = sint(bytes, p0 + order * extra, extra);

  const r = new Bits(data, q0);
  const list = (bits) => { const a = new Uint32Array(ng); for (let g = 0; g < ng; g++) a[g] = r.read(bits); r.align(); return a; };
  const refs = list(nbits), widths = list(widthBits), lens = list(lenBits);

  let i = 0, y1 = 0, y2 = 0; // the last value and the one before it
  for (let g = 0; g < ng; g++) {
    const w = widthRef + widths[g], ref = refs[g];
    const len = g === ng - 1 ? lastLen : lenRef + lenInc * lens[g];
    if (i + len > n) throw new Error('GRIB: groups hold too many values');
    for (let k = 0; k < len; k++, i++) {
      const d = ref + (w ? r.read(w) : 0);
      let y;
      if (i < order) y = first[i];
      else y = order === 1 ? d + minDiff + y1 : d + minDiff + 2 * y1 - y2;
      y2 = y1; y1 = y;
      out[i] = base + y * E;
    }
  }
  if (i !== n) throw new Error('GRIB: groups hold too few values');
  return out;
}
