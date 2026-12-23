import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Commerce } from '../src/commerce.ts';
import { userStore } from '../src/users.ts';
import { createApp } from '../src/app.ts';
import { Dish, Restaurant } from '../src/domain.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const R: Restaurant[] = load('restaurants'), D: Dish[] = load('dishes');
const url = process.env.TEST_DATABASE_URL; // optional: run the same tests on a throwaway Postgres
const http = createApp(new Commerce(R, D, () => new Date('2026-12-21T07:30:00Z')), await userStore(url), R).listen(0);
const base = `http://localhost:${(http.address() as any).port}`;
const call = async (method: string, path: string, body?: object, token?: string) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() as any };
};
const run = Date.now(), pw = 'correct horse battery';
test.after(() => http.close());

test('signup, login, wrong password, duplicate email, logout', async () => {
  const profile = { email: `a${run}@x.com`, password: pw, diet: 'veg', city: 'Pune', allergens: ['Peanut'], address: '12 MG Road' };
  const up = await call('POST', '/api/auth/signup', profile);
  assert.equal(up.status, 200);
  assert.deepEqual(up.body.profile.allergens, ['peanut']);
  assert.equal((await call('POST', '/api/auth/signup', profile)).status, 409);
  assert.equal((await call('POST', '/api/auth/signup', { ...profile, email: `b${run}@x.com`, password: 'short' })).status, 400);
  assert.equal((await call('POST', '/api/auth/login', { email: profile.email, password: 'wrong password!' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: 'nobody@x.com', password: pw })).status, 401);
  const login = await call('POST', '/api/auth/login', { email: profile.email.toUpperCase(), password: pw });
  assert.equal(login.status, 200);
  assert.equal((await call('GET', '/api/me', undefined, login.body.token)).body.address, '12 MG Road');
  assert.equal((await call('GET', '/api/me')).status, 401);
  await call('POST', '/api/auth/logout', {}, login.body.token);
  assert.equal((await call('GET', '/api/me', undefined, login.body.token)).status, 401);
});

test('REST ordering flow, profile edits are enforced, users are isolated', async () => {
  const sign = async (tag: string, extra = {}) => (await call('POST', '/api/auth/signup',
    { email: `${tag}${run}@x.com`, password: pw, diet: 'veg', city: 'Pune', budget: 5000, ...extra })).body.token as string;
  const a = await sign('c'), b = await sign('d');
  const { restaurants } = (await call('GET', '/api/restaurants?veg=true&max_price=400', undefined, a)).body;
  assert.ok(restaurants.length > 0);
  const menu = (await call('GET', `/api/restaurants/${restaurants[0].restaurantId}/menu`, undefined, a)).body;
  const dish = menu.dishes[0];
  assert.equal((await call('PUT', '/api/cart/items', { dish_id: dish.dishId, quantity: 2 }, a)).body.items[0].qty, 2);
  assert.deepEqual((await call('GET', '/api/cart', undefined, b)).body.items, []); // b sees nothing of a's cart
  const prev = (await call('POST', '/api/orders/preview', {}, a)).body;
  assert.equal((await call('POST', '/api/orders', { confirmation_id: prev.confirmationId }, b)).status, 409); // b cannot use a's confirmation
  const placed = (await call('POST', '/api/orders', { confirmation_id: prev.confirmationId }, a)).body;
  assert.equal(placed.status, 'PLACED');
  assert.equal((await call('GET', `/api/orders/${placed.orderId}`, undefined, b)).status, 404);
  assert.equal((await call('POST', `/api/orders/${placed.orderId}/cancel`, {}, b)).status, 404);
  assert.equal((await call('POST', `/api/orders/${placed.orderId}/cancel`, {}, a)).body.status, 'CANCELLED');
  // editing the profile takes effect immediately: add an allergen of a dish and it is refused
  const rid = restaurants[0].restaurantId;
  const withAllergen = D.find(d => d.restaurant_id === rid && d.veg_type === 'veg' && d.allergens.length)!;
  await call('PUT', '/api/me', { allergens: [withAllergen.allergens[0]] }, a);
  const refused = await call('PUT', '/api/cart/items', { dish_id: withAllergen.id, quantity: 1 }, a);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'ALLERGEN');
  assert.equal((await call('PUT', '/api/me', { city: 'Atlantis' }, a)).status, 400);
});
