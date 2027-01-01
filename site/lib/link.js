// The place in the page's link, and what is shown there if it is not the rain, after the #: that part is never sent to a server.
//   #32.7174,-117.1634,202%20C%20Street&wind
const LAYER = /[#&](temperature|wind|sky)$/;
/** 'rain', 'temperature', 'wind' or 'sky' */
export const layerOf = (hash) => LAYER.exec(hash)?.[1] ?? 'rain';
/** The same link with another layer. */
export function withLayer(hash, layer) { const h = hash.replace(LAYER, ''); return layer === 'rain' ? h : `${h.length > 1 ? `${h}&` : '#'}${layer}`; }
export function toHash({ lat, lon, name }) {
  return `#${+lat.toFixed(4)},${+lon.toFixed(4)}${name ? `,${encodeURIComponent(name)}` : ''}`;
}
/** {lat, lon, name} or null when there is no usable place. */
export function fromHash(hash) {
  hash = hash.replace(LAYER, ''); const m = /^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(.*))?$/.exec(hash.replace(/%2C/gi, (c, k) => (hash.slice(0, k).split(/,|%2C/i).length < 3 ? ',' : c)));
  if (!m || Math.abs(+m[1]) > 90 || +m[2] < -180 || +m[2] > 360) return null;
  let name = '';
  try { name = decodeURIComponent(m[3] || '').slice(0, 150); } catch { /* a damaged name is left out */ }
  return { lat: +m[1], lon: +m[2], name };
}
