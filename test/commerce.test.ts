import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Commerce } from '../src/commerce.ts';
import { Profile, Dish, Restaurant, isOpen } from '../src/domain.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const R: Restaurant[] = load('restaurants'), D: Dish[] = load('dishes');
let clock = new Date('2026-12-21T07:30:00Z'); // 13:00 IST
const shop = new Commerce(R, D, () => clock);
const r = R.find(x => isOpen(x, clock))!;
const p: Profile = { userId: 'a', diet: 'veg', allergens: ['peanut'], city: r.city, budget: 1000, lat: r.lat, lng: r.lng };
const mine = D.filter(d => d.restaurant_id === r.id);
const ok = shop.search(p)[0];
const code = (c: string) => (e: any) => e.code === c;

test('blocks allergen and diet', async () => {
  for (const d of mine) {
    const bad = d.allergens.includes('peanut') ? 'ALLERGEN' : d.veg_type !== 'veg' ? 'DIET' : null;
    if (bad) await assert.rejects(() => shop.setItem(p, d.id, 1), code(bad));
  }
});
test('closed restaurants are refused', async () => {
  const c = R.find(x => !x.is_open)!;
  const d = D.find(x => x.restaurant_id === c.id)!;
  await assert.rejects(() => shop.setItem({ ...p, city: c.city, diet: 'nonveg', allergens: [] }, d.id, 1), code('CLOSED'));
});
test('confirmation is user-bound, invalidated by edits, expiring and single-use', async () => {
  await shop.setItem(p, ok.dishId, 1);
  const a = await (await shop.preview(p)).confirmationId;
  await assert.rejects(() => shop.place({ ...p, userId: 'b' }, a), code('CONFIRMATION'));
  await shop.setItem(p, ok.dishId, 2);
  await assert.rejects(() => shop.place(p, a), code('CHANGED'));
  const b = await (await shop.preview(p)).confirmationId;
  clock = new Date(+clock + 6 * 60_000);
  await assert.rejects(() => shop.place(p, b), code('EXPIRED'));
  const c = await (await shop.preview(p)).confirmationId;
  assert.equal((await shop.place(p, c)).status, 'PLACED');
  await assert.rejects(() => shop.place(p, c), code('CONFIRMATION'));
});
test('above ₹2000 needs a second approval', async () => {
  await shop.setItem(p, ok.dishId, 20);
  const v = await shop.preview(p);
  assert.ok(v.total > 2000);
  await assert.rejects(() => shop.place(p, v.confirmationId), code('APPROVAL'));
  assert.equal((await shop.place(p, v.confirmationId, true)).status, 'PLACED');
});
test('a total over the user budget needs approval too', async () => {
  const q = { ...p, userId: 'c', budget: 1 };
  await shop.setItem(q, ok.dishId, 1);
  const v = await shop.preview(q);
  assert.equal(v.approvalReason, 'over_budget');
  await assert.rejects(() => shop.place(q, v.confirmationId), code('APPROVAL'));
  assert.equal((await shop.place(q, v.confirmationId, true)).status, 'PLACED');
});
test('hours are ignored unless enforced', () => {
  const night = new Date('2026-12-21T21:30:00Z'); // 03:00 IST
  const day = R.find(x => x.is_open && x.open_hours === '10:00-23:00')!;
  assert.equal(isOpen(day, night), true);
  assert.equal(isOpen(day, night, true), false);
});
test('a clock that moves backwards still gives a valid status', async () => {
  const q = { ...p, userId: 'd', budget: 5000 };
  await shop.setItem(q, ok.dishId, 1);
  const placed = await shop.place(q, (await shop.preview(q)).confirmationId);
  clock = new Date(+clock - 3_600_000);
  assert.equal((await shop.track(q, placed.orderId)).status, 'PLACED');
});
test('usual: most ordered restaurant and the items of the latest order', async () => {
  const q = { ...p, userId: 'e', budget: 5000 };
  assert.deepEqual(await shop.usual(q), { usual: null });
  await shop.setItem(q, ok.dishId, 1);
  await shop.place(q, (await shop.preview(q)).confirmationId);
  await shop.setItem(q, ok.dishId, 3);
  await shop.place(q, (await shop.preview(q)).confirmationId);
  const { usual } = await shop.usual(q);
  assert.equal(usual!.times, 2);
  assert.equal(usual!.restaurantId, ok.restaurantId);
  assert.deepEqual(usual!.items.map(i => i.qty), [3]);
});
test('non-veg filter returns only non-vegetarian dishes', async () => {
  const q = { ...p, userId: 'n', diet: 'nonveg' as const, allergens: [] as string[] };
  const found = shop.search(q, { nonVegOnly: true });
  assert.ok(found.length > 0);
  for (const d of found) assert.equal(D.find(x => x.id === d.dishId)!.veg_type, 'nonveg');
  assert.ok(shop.search(q, { vegOnly: true }).every(d => D.find(x => x.id === d.dishId)!.veg_type === 'veg'));
});
