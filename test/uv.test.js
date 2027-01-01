import test from 'node:test';
import assert from 'node:assert/strict';
import { overhead, height, clearSky, through, ozoneAt, word } from '../site/lib/uv.js';

test('the sun is overhead where it should be', () => {
  const june = overhead(Date.UTC(2027, 5, 21, 12)), march = overhead(Date.UTC(2027, 2, 20, 20, 25)); // solstice; equinox
  assert.ok(Math.abs(june.lat - 23.44) < 0.02); assert.ok(Math.abs(march.lat) < 0.02);
  assert.ok(Math.abs(overhead(Date.UTC(2027, 10, 3, 12)).lon + 4.11) < 0.05); // the sun is 16 min 27 s early in early November
  assert.ok(height(june, 23.44, june.lon) > 0.9999); assert.ok(height(june, 0, june.lon + 180) < 0);
});
test('the UV index is close to the Weather Service’s for Jan 1, 2027, at noon', () => { // its bulletin of Dec 31, for places without many clouds
  for (const [lat, lon, ozone, km, said] of [[25.76, -80.19, 283, 0, 5], [33.45, -112.07, 280, 0.33, 3], [39.74, -104.98, 307, 1.6, 2]]) {
    let most = 0; for (let m = 0; m < 1440; m += 10) { const t = Date.UTC(2027, 0, 1, 12, m); most = Math.max(most, clearSky(height(overhead(t), lat, lon), ozone, km)); }
    assert.ok(Math.abs(most - said) < 0.5, `${most} for ${said}`);
  }
  assert.equal(clearSky(-0.1, 300, 0), 0);
});
test('clouds let through what the Weather Service says', () => {
  for (const [c, p] of [[0, 1], [44, 0.89], [75, 0.73], [100, 0.31]]) assert.ok(Math.abs(through(c) - p) < 1e-9);
  for (let c = 5; c <= 100; c += 5) assert.ok(through(c) < through(c - 5));
  assert.deepEqual([2.4, 2.5, 5.6, 7.6, 10.6].map(word), ['low', 'moderate', 'high', 'very high', 'extreme']);
});
test('ozone is read between its points and times', () => {
  const o = { start: '2027-01-01T00:00:00Z', step: 6, lat: 20, lon: -100, d: 2, nx: 2, ny: 2, values: [[300, 320, 340, 360], [400, 420, 440, 460]] }, t = Date.UTC(2027, 0, 1);
  assert.equal(ozoneAt(o, 20, -100, t), 300); assert.equal(ozoneAt(o, 21, -99, t), 330); assert.equal(ozoneAt(o, 21, -99, t + 3 * 3600e3), 380); assert.equal(ozoneAt(o, 0, -150, t - 1e9), 300);
});
