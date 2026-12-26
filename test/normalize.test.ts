import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Commerce } from '../src/commerce.ts';
import { userStore } from '../src/users.ts';
import { createApp } from '../src/app.ts';
import { dayPart, isYes } from '../src/genie.ts';
import { canonCity, expandAllergens, Dish, Restaurant } from '../src/domain.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));

test('allergen names and city names are forgiving', () => {
  assert.deepEqual(expandAllergens(['Peanuts', 'milk', 'Tree nut', 'Shrimp', 'EGGS', ' ']).sort(), ['dairy', 'egg', 'peanut', 'shellfish', 'tree_nut']);
  assert.deepEqual(expandAllergens(['nuts']).sort(), ['peanut', 'tree_nut']); // ambiguous, so both are blocked
  assert.deepEqual(expandAllergens(['sesame']), ['sesame']); // unknown words pass through
  assert.equal(canonCity(' Bangalore '), 'bengaluru');
  assert.equal(canonCity('Bombay'), 'mumbai');
});

test('day part follows Indian time', () => {
  assert.equal(dayPart(new Date('2026-12-21T07:30:00Z')), 'lunch time'); // 13:00 IST
  assert.equal(dayPart(new Date('2026-12-21T03:00:00Z')), 'morning (breakfast time)'); // 08:30 IST
  assert.equal(dayPart(new Date('2026-12-21T21:30:00Z')), 'late night'); // 03:00 IST
});

test('profiles are normalised, and coordinates are used only near the city', async t => {
  const R: Restaurant[] = load('restaurants'), D: Dish[] = load('dishes');
  const server = createApp(new Commerce(R, D), await userStore(), R).listen(0);
  t.after(() => { server.close() });
  const base = `http://localhost:${(server.address() as any).port}`;
  const call = async (method: string, path: string, body?: object, token?: string) => (await fetch(base + path, { method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) })).json() as any;
  const { token } = await call('POST', '/api/eval/token', { diet: 'veg', allergens: ['Peanuts', 'milk'], city: 'Bangalore', budget: 300 });
  const me = await call('GET', '/api/me', undefined, token);
  assert.equal(me.city, 'Bengaluru');
  assert.deepEqual(me.allergens.sort(), ['dairy', 'peanut']);
  const centre = (await call('POST', '/api/eval/token', { diet: 'veg', city: 'Pune' }).then(x => call('GET', '/api/me', undefined, x.token)));
  const near = await call('POST', '/api/auth/signup', { email: `n${Date.now()}@x.com`, password: 'long enough pw', diet: 'veg', city: 'Pune', lat: centre.lat + 0.02, lng: centre.lng + 0.02 });
  assert.equal(near.profile.lat, centre.lat + 0.02); // a nearby position is kept
  const far = await call('POST', '/api/auth/signup', { email: `f${Date.now()}@x.com`, password: 'long enough pw', diet: 'veg', city: 'Pune', lat: 28.6, lng: 77.2 });
  assert.equal(far.profile.lat, centre.lat); // Delhi coordinates for a Pune account are ignored
});

test('only a short, exact yes confirms, in English or Hindi', () => {
  for (const ok of ['yes', 'Yes.', ' YES! ', 'haan', 'Haan kar do', 'येस?', 'हाँ', 'हां जी', 'ठीक है।']) assert.equal(isYes(ok), true, ok);
  for (const no of ['no', 'yes but make it two', 'maybe', 'नहीं', 'yes and add a drink', '']) assert.equal(isYes(no), false, no);
});
