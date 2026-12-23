import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Commerce } from '../src/commerce.ts';
import { pgStore } from '../src/store.ts';
import { Profile, Dish, Restaurant } from '../src/domain.ts';

// Runs only when TEST_DATABASE_URL points at a throwaway Postgres.
const url = process.env.TEST_DATABASE_URL;
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));

test('postgres store: persists, and one confirmation places exactly one order', { skip: !url }, async () => {
  const R: Restaurant[] = load('restaurants'), D: Dish[] = load('dishes');
  const clock = () => new Date('2026-12-21T07:30:00Z');
  const r = R.find(x => x.is_open)!;
  const p: Profile = { userId: `u-${Date.now()}`, diet: 'veg', allergens: [], city: r.city, budget: 5000, lat: r.lat, lng: r.lng };
  const shop = new Commerce(R, D, clock, await pgStore(url!));
  await shop.setItem(p, shop.search(p)[0].dishId, 2);
  const again = new Commerce(R, D, clock, await pgStore(url!)); // a "restarted" server
  assert.equal((await again.view(p)).items[0].qty, 2);
  const { confirmationId } = await again.preview(p);
  const results = await Promise.allSettled([shop.place(p, confirmationId), again.place(p, confirmationId)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  const done = (results.find(x => x.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
  assert.equal((await shop.track(p, done.orderId)).status, 'PLACED');
  assert.equal((await again.cancel(p, done.orderId)).status, 'CANCELLED');
  assert.deepEqual((await again.view(p)).items, []);
});
