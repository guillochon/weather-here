import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, find } from '../site/search.js';

const f = (properties, coordinates = [-117.16, 32.72]) => ({ properties, geometry: { coordinates } });

test('addresses read as people write them', () => {
  assert.deepEqual(describe(f({ housenumber: '202', street: 'C Street', city: 'San Diego', state: 'California', postcode: '92101', countrycode: 'US' })),
    { name: '202 C Street', more: 'San Diego, California 92101', lat: 32.72, lon: -117.16, key: '202 C Street|San Diego' });
  assert.equal(describe(f({ name: 'City Hall', housenumber: '202', street: 'C Street', city: 'San Diego' })).name, 'City Hall, 202 C Street');
  assert.deepEqual(describe(f({ name: 'Tijuana', city: 'Tijuana', state: 'Baja California', country: 'Mexico', countrycode: 'MX' })).more, 'Baja California, Mexico');
});

test('repeated answers are shown once, and only the text is sent', async (t) => {
  let url; const p = { name: 'El Cajon Boulevard', city: 'San Diego', state: 'California', countrycode: 'US' };
  t.mock.method(globalThis, 'fetch', async (u) => { url = new URL(u); return Response.json({ features: [f(p), f(p, [-117, 32.7])] }); });
  assert.equal((await find('el cajon & 5th')).length, 1);
  assert.equal(url.searchParams.get('q'), 'el cajon & 5th');
  assert.ok(!url.searchParams.has('lat') && !url.searchParams.has('lon'));
});
