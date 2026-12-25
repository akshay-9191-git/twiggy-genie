import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Commerce } from '../src/commerce.ts';
import { userStore } from '../src/users.ts';
import { makePool } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { Restaurant, Dish } from '../src/domain.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));

test('a database failure gives a 503 and the server keeps serving', async t => {
  const R: Restaurant[] = load('restaurants'), D: Dish[] = load('dishes');
  const real = await userStore();
  let down = true;
  const flaky = { ...real, find: async (token: string) => { if (down) throw new Error('db down'); return real.find(token) },
    create: async (...a: Parameters<typeof real.create>) => { if (down) throw new Error('db down'); return real.create(...a) } };
  const server = createApp(new Commerce(R, D), flaky, R).listen(0);
  t.after(() => { server.close() });
  const base = `http://localhost:${(server.address() as any).port}`;
  const post = (path: string, body: object, token = '') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  assert.equal((await post('/mcp', {}, 'abc')).status, 503);
  assert.equal((await post('/api/eval/token', { diet: 'veg', city: 'Pune' })).status, 503);
  down = false; // the server is still alive and recovers on its own
  const { token } = await (await post('/api/eval/token', { diet: 'veg', city: 'Pune' })).json() as any;
  assert.equal((await post('/mcp', {}, token)).status !== 503, true);
});

test('the pool retries when it cannot connect, then gives up with the real error', async () => {
  const pool = makePool('postgresql://x:y@127.0.0.1:1/none'); // nothing listens on port 1
  const started = Date.now();
  await assert.rejects(() => pool.query('select 1'), /ECONNREFUSED/);
  assert.ok(Date.now() - started >= 1400, 'waited between the retries');
  await pool.end();
});
