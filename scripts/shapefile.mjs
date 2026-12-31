// Just enough to read the Census Bureau's zipped shapefiles.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

export function unzip(file) {
  const b = readFileSync(file), out = {};
  let e = b.length - 22; while (b.readUInt32LE(e) !== 0x06054b50) e--;
  for (let n = b.readUInt16LE(e + 10), o = b.readUInt32LE(e + 16); n--;) {
    const size = b.readUInt32LE(o + 20), nl = b.readUInt16LE(o + 28), at = b.readUInt32LE(o + 42), name = b.toString('utf8', o + 46, o + 46 + nl);
    const d = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(d, d + size);
    out[name.split('.').pop()] = () => (b.readUInt16LE(at + 8) ? inflateRawSync(raw) : raw);
    o += 46 + nl + b.readUInt16LE(o + 30) + b.readUInt16LE(o + 32);
  }
  return out;
}

/** Records as {props, parts: [[ [lon, lat], ... ], ...]} for lines and polygons, if they touch
 * box: [west, south, east, north]. */
export function* shapes(file, box = [-181, -91, 181, 91]) {
  const z = unzip(file), s = z.shp(), t = z.dbf();
  const head = t.readUInt16LE(8), row = t.readUInt16LE(10), fields = [];
  for (let o = 32, at = 1; t[o] !== 13; o += 32) { const name = t.toString('latin1', o, o + 11).replace(/\0.*/, ''); fields.push([name, at, t[o + 16]]); at += t[o + 16]; }
  for (let o = 100, k = 0; o < s.length; k++) {
    const len = s.readInt32BE(o + 4) * 2, c = o + 8;
    const type = s.readInt32LE(c);
    if ((type === 3 || type === 5) && s.readDoubleLE(c + 4) < box[2] && s.readDoubleLE(c + 20) > box[0] && s.readDoubleLE(c + 12) < box[3] && s.readDoubleLE(c + 28) > box[1]) {
      const props = {};
      for (const [n, at, w] of fields) props[n] = t.toString('utf8', head + k * row + at, head + k * row + at + w).trim();
      const np = s.readInt32LE(c + 36), n = s.readInt32LE(c + 40), p0 = c + 44 + 4 * np, parts = [];
      for (let p = 0; p < np; p++) {
        const a = s.readInt32LE(c + 44 + 4 * p), b = p + 1 < np ? s.readInt32LE(c + 48 + 4 * p) : n, l = [];
        for (let q = a; q < b; q++) l.push([s.readDoubleLE(p0 + 16 * q), s.readDoubleLE(p0 + 16 * q + 8)]);
        parts.push(l);
      }
      yield { props, parts };
    }
    o = c + len;
  }
}
