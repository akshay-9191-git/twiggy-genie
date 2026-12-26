import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { userStore } from '../src/users.ts';
import { DEMO_ACCOUNTS, seedDemoUsers } from '../src/seed.ts';
import { Restaurant } from '../src/domain.ts';

test('demo accounts can log in, and seeding twice is harmless', async () => {
  const R: Restaurant[] = JSON.parse(readFileSync(new URL('../data/restaurants.json', import.meta.url), 'utf8'));
  const users = await userStore();
  await seedDemoUsers(users, R);
  await seedDemoUsers(users, R); // a restart seeds again
  for (const d of DEMO_ACCOUNTS) {
    const token = await users.login(d.email, d.password);
    assert.ok(token);
    const profile = await users.find(token!);
    assert.equal(profile!.city, d.city);
    assert.equal(profile!.diet, d.diet);
    assert.ok(typeof profile!.lat === 'number');
  }
  assert.equal(await users.login(DEMO_ACCOUNTS[0].email, 'wrong password'), undefined);
});
