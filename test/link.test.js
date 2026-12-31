import test from 'node:test';
import assert from 'node:assert/strict';
import { toHash, fromHash } from '../site/lib/link.js';

test('a place survives the trip through a link', () => {
  for (const p of [{ lat: 32.72, lon: -117.16, name: '' }, { lat: 40.7484, lon: -73.9857, name: '350 5th Ave, #2 & "50%", Peña' }]) assert.deepEqual(fromHash(toHash(p)), p);
  assert.deepEqual(fromHash('#32.72%2C-117.16%2CA%2C%20B'), { lat: 32.72, lon: -117.16, name: 'A, B' }); // some apps escape the commas
});
test('links without a usable place are ignored', () => {
  for (const h of ['', '#', '#map', '#95,10', '#10,999', '#1', '#a,b']) assert.equal(fromHash(h), null);
  assert.equal(fromHash('#1,2,%E0%A4').name, '');
});
