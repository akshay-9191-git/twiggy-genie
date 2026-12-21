import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Commerce } from '../src/commerce.ts';
import { userStore } from '../src/users.ts';
import { createApp } from '../src/app.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));

test('token, then search to order over MCP', async () => {
  const R = load('restaurants');
  const shop = new Commerce(R, load('dishes'), () => new Date('2026-12-21T07:30:00Z'));
  const http = createApp(shop, await userStore(), R).listen(0);
  const base = `http://localhost:${(http.address() as any).port}`;
  const { token } = await (await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 }) })).json() as any;
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST' })).status, 401);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args = {}) => await client.callTool({ name, arguments: args }) as any;
  assert.equal((await client.listTools()).tools.length, 8);
  const { restaurants } = (await call('search_restaurants')).structuredContent;
  const menu = (await call('get_menu', { restaurant_id: restaurants[0].restaurantId })).structuredContent;
  await call('add_to_cart', { dish_id: menu.dishes[0].dishId });
  assert.equal((await call('place_order', { confirmation_id: 'fake' })).isError, true);
  const { confirmationId } = (await call('preview_order')).structuredContent;
  assert.equal((await call('place_order', { confirmation_id: confirmationId })).structuredContent.status, 'PLACED');
  await client.close(); http.close();
});
