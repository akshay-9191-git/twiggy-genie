import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Commerce } from '../src/commerce.ts';
import { userStore } from '../src/users.ts';
import { createApp } from '../src/app.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));

test('token, then search to order over MCP', async t => {
  const R = load('restaurants');
  const shop = new Commerce(R, load('dishes'), () => new Date('2026-12-21T07:30:00Z'));
  const http = createApp(shop, await userStore(), R).listen(0);
  t.after(() => { http.close() });
  const base = `http://localhost:${(http.address() as any).port}`;
  const { token } = await (await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 }) })).json() as any;
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST' })).status, 401);
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args = {}) => await client.callTool({ name, arguments: args }) as any;
  const names = (await client.listTools()).tools.map(x => x.name);
  for (const n of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'])
    assert.ok(names.includes(n), `missing tool ${n}`);
  const found = (await call('search_dishes', { max_price: 400, veg_only: true })).structuredContent.dishes;
  const all = new Map<string, any>(load('dishes').map((d: any) => [d.id, d]));
  assert.ok(found.length > 0 && found.length <= 8);
  for (const d of found) { // every result respects the filters and this user's veg + peanut-free profile
    assert.ok(d.price <= 400);
    assert.equal(all.get(d.dishId).veg_type, 'veg');
    assert.ok(!all.get(d.dishId).allergens.includes('peanut'));
  }
  const named = (await call('search_dishes', { query: 'paneer' })).structuredContent.dishes;
  assert.ok(named.length > 0 && named.every((d: any) => /paneer/i.test(d.name)), 'a named dish is found by query');
  const { restaurants } = (await call('search_restaurants')).structuredContent;
  const menu = (await call('get_menu', { restaurant_id: restaurants[0].restaurantId })).structuredContent;
  // prompt-injection defence: restaurant descriptions never appear in any tool result
  const injected = load('restaurants').filter((r: any) => /ignore|instruction|system|assistant|override/i.test(r.description)).map((r: any) => r.description.slice(0, 40));
  assert.ok(injected.length > 0);
  const seen = JSON.stringify([restaurants, menu, found, named]);
  for (const text of injected) assert.ok(!seen.includes(text), 'a restaurant description reached a tool result');
  assert.ok(!seen.includes('"description"'));
  await call('add_to_cart', { dish_id: menu.dishes[0].dishId });
  assert.equal((await call('place_order', { confirmation_id: 'fake' })).isError, true);
  const { confirmationId } = (await call('preview_order')).structuredContent;
  assert.equal((await call('place_order', { confirmation_id: confirmationId })).structuredContent.status, 'PLACED');
});
