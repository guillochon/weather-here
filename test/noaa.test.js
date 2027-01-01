import test from 'node:test';
import assert from 'node:assert/strict';
import { hourLabels, running, scale } from '../site/chart.js';
import { dayAhead, fresh, rainRange, candidates, fileUrl, runTime, runId, newestRun } from '../site/lib/noaa.js';

test('the hourly rain is found, not the running total', () => {
  const idx = ['96:100:d=2026123112:TMP:surface:24 hour fcst:', '97:200:d=2026123112:APCP:surface:23-24 hour acc fcst:',
    '98:350:d=2026123112:APCP:surface:0-1 day acc fcst:', '99:900:d=2026123112:X:surface:24 hour fcst:'].join('\n');
  assert.deepEqual(rainRange(idx, 24), { start: 200, end: 349 });
  assert.throws(() => rainRange(idx, 23), /No hourly rain/);
  const one = '97:200:d=2026123112:APCP:surface:0-1 hour acc fcst:\n';
  assert.deepEqual(rainRange(one, 1), { start: 200, end: '' });
});

test('long runs, newest first, across a new year', () => {
  assert.deepEqual(candidates(Date.UTC(2027, 0, 1, 7), 3), ['2027010106', '2027010100', '2026123118']);
  assert.equal(runId(runTime('2026123118')), '2026123118');
  assert.ok(fileUrl('2026123112', 7).endsWith('/rrfs.20261231/12/rrfs.t12z.2dfld.3km.f007.conus.grib2'));
});

test('a run still being published is passed over', async (t) => {
  t.mock.method(globalThis, 'fetch', async (u) => new Response(null, { status: u.includes('20261231/18') ? 404 : 200 }));
  const now = Date.UTC(2026, 11, 31, 20);
  assert.equal(await newestRun(now), '2026123112');
  assert.equal(await newestRun(now, '2026123112'), null);
  assert.equal(await newestRun(now, '2026123106'), '2026123112');
});

test('the day-ahead forecast is from a long run that started at least a day before the hour', () => {
  const t = (d, h) => Date.UTC(2026, 11, d, h), seen = new Set();
  assert.deepEqual(dayAhead(t(31, 1)), { id: '2026123000', h: 25 });
  assert.deepEqual(dayAhead(t(31, 6)), { id: '2026123000', h: 30 });
  assert.deepEqual(dayAhead(t(31, 7)), { id: '2026123006', h: 25 });
  for (let k = 0; k < 24; k++) { const { id, h } = dayAhead(t(30, k)); assert.equal(runTime(id) + h * 3600e3, t(30, k)); seen.add(h); }
  assert.deepEqual([...seen].sort(), [25, 26, 27, 28, 29, 30]);
});

test('snow and temperature are found by name, surface and hour', () => {
  const idx = ['1:0:d=x:TSNOWP:surface:0-24 hour acc fcst:', '2:50:d=x:TMP:surface:24 hour fcst:', '3:70:d=x:TMP:2 m above ground:24 hour fcst:', '4:90:d=x:TSNOWP:surface:23-24 hour acc fcst:', '5:120:d=x:APCP:surface:23-24 hour acc fcst:'].join('\n');
  assert.deepEqual(rainRange(idx, 24, 'snow'), { start: 90, end: 119 });
  assert.deepEqual(rainRange(idx, 24, 'temperature'), { start: 70, end: 89 });
  assert.throws(() => rainRange(idx, 23, 'snow'), /No hourly snow/);
});

test('the fresh forecast of an hour is 4 to 9 hours old', () => {
  const at = (h) => Date.UTC(2026, 11, 31, h);
  assert.deepEqual(fresh(at(16)), { id: '2026123112', h: 4 });
  assert.deepEqual(fresh(at(15)), { id: '2026123106', h: 9 });
});

test('the scale grows at once, shrinks late while moving, and never at rest', () => {
  const s = {}, at = (time, moving, v, hold = false) => scale(Object.assign(s, { time, moving, hold }), 'sum', v);
  assert.equal(at(0, false, 4), 4);
  assert.equal(at(10, true, 10), 11.5);
  assert.equal(at(20, true, 1), 11.5);
  assert.equal(at(500, true, 9), 11.5); // not low for long enough
  assert.equal(at(600, true, 1), 11.5);
  assert.equal(at(1400, true, 2), 2.3);
  assert.equal(at(1500, true, 0.1), 2.3);
  assert.equal(at(9000, false, 0.1), 2.3);
  assert.equal(at(9100, true, 0.1, true), 2.3);
});

test('totals: the forecast carries on from the measured hours', () => {
  assert.deepEqual(running([1, null, 2, 3, 4], 3), [1, 1, 3, 6, 10]);
  assert.deepEqual(running([null, null, 3, null, 4], 2), [null, null, 3, null, null]);
  assert.deepEqual(running([1, 2]), [1, 3]);
});

test('a failed request is tried again, then reported', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: ++n < 3 ? 503 : 200 }));
  assert.equal(await newestRun(Date.UTC(2026, 11, 31, 20)), '2026123118');
  assert.equal(n, 3);
});

test('the names of the hours get shorter, then fewer, where there is less room', () => {
  const all = (room, locale = 'en-US') => { const f = hourLabels(room, locale); return [0, 6, 12, 18].map((h) => f(new Date(2026, 11, 31, h)).replace(/\s/g, ' ')); };
  assert.deepEqual(all(60), ['12 AM', '6 AM', '12 PM', '6 PM']);
  assert.deepEqual(all(28), ['12a', '6a', '12p', '6p']);
  assert.deepEqual(all(21), ['12 AM', '', '12 PM', '']);
  assert.deepEqual(all(10), ['', '', '12 PM', '']);
  assert.deepEqual(all(2), ['', '', '', '']);
  assert.deepEqual(all(28, 'en-GB'), ['00', '06', '12', '18']);
});
