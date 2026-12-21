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
const p: Profile = { userId: 'a', diet: 'veg', allergens: ['peanut'], city: r.city, budget: 500, lat: r.lat, lng: r.lng };
const mine = D.filter(d => d.restaurant_id === r.id);
const ok = shop.search(p)[0];
const code = (c: string) => (e: any) => e.code === c;

test('blocks allergen and diet', () => {
  for (const d of mine) {
    const bad = d.allergens.includes('peanut') ? 'ALLERGEN' : d.veg_type !== 'veg' ? 'DIET' : null;
    if (bad) assert.throws(() => shop.setItem(p, d.id, 1), code(bad));
  }
});
test('closed restaurants are refused', () => {
  const c = R.find(x => !x.is_open)!;
  const d = D.find(x => x.restaurant_id === c.id)!;
  assert.throws(() => shop.setItem({ ...p, city: c.city, diet: 'nonveg', allergens: [] }, d.id, 1), code('CLOSED'));
});
test('confirmation is user-bound, invalidated by edits, expiring and single-use', () => {
  shop.setItem(p, ok.dishId, 1);
  const a = shop.preview(p).confirmationId;
  assert.throws(() => shop.place({ ...p, userId: 'b' }, a), code('CONFIRMATION'));
  shop.setItem(p, ok.dishId, 2);
  assert.throws(() => shop.place(p, a), code('CHANGED'));
  const b = shop.preview(p).confirmationId;
  clock = new Date(+clock + 6 * 60_000);
  assert.throws(() => shop.place(p, b), code('EXPIRED'));
  const c = shop.preview(p).confirmationId;
  assert.equal(shop.place(p, c).status, 'PLACED');
  assert.throws(() => shop.place(p, c), code('CONFIRMATION'));
});
test('above ₹2000 needs a second approval', () => {
  shop.setItem(p, ok.dishId, 20);
  const v = shop.preview(p);
  assert.ok(v.total > 2000);
  assert.throws(() => shop.place(p, v.confirmationId), code('HIGH_VALUE'));
  assert.equal(shop.place(p, v.confirmationId, true).status, 'PLACED');
});
