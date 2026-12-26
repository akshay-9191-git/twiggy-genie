import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Commerce } from '../src/commerce.ts';
import { userStore } from '../src/users.ts';
import { createApp } from '../src/app.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));

test('the model cannot order; an explicit yes can', async () => {
  const R = load('restaurants');
  const shop = new Commerce(R, load('dishes'), () => new Date('2026-12-21T07:30:00Z'));
  let dishId = '';
  const queue = () => [['place_order', { confirmation_id: 'x' }], ['add_to_cart', { dish_id: dishId }], ['preview_order', {}]]
    .map(([name, a], i) => ({ role: 'assistant', tool_calls: [{ id: `c${i}`, type: 'function', function: { name, arguments: JSON.stringify(a) } }] }));
  let script: any[] = [];
  const http = createApp(shop, await userStore(), R, async () => script.shift()).listen(0);
  const base = `http://localhost:${(http.address() as any).port}`;
  const post = (path: string, body: object, token = '') => fetch(base + path, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const { token } = await (await post('/api/eval/token', { diet: 'veg', city: 'Pune' })).json() as any;
  dishId = shop.search({ userId: 't', diet: 'veg', allergens: [], city: 'Pune', budget: 500, lat: 18.5, lng: 73.8 })[0].dishId;
  script = [{ role: 'assistant', content: '' }, { role: 'assistant', content: 'Which cuisine?' }]; // an empty model reply is retried
  const retried = await (await post('/api/chat', { message: 'hello' }, token)).text();
  assert.ok(retried.includes('Which cuisine?'));
  script = [{ role: 'assistant', content: '' }, { role: 'assistant', content: '  ' }, { role: 'assistant', content: '' }];
  assert.ok((await (await post('/api/chat', { message: 'hello again' }, token)).text()).includes('could not finish'));
  script = [{ role: 'assistant', content: 'Any budget in mind for the biryani?' }, { role: 'assistant', content: 'Which cuisine do you prefer?' }]; // a budget question is pushed back once
  const pushed = await (await post('/api/chat', { message: 'chicken biryani for two' }, token)).text();
  assert.ok(pushed.includes('Which cuisine') && !pushed.includes('budget in mind'));
  script = queue();
  const first = await (await post('/api/chat', { message: 'order it' }, token)).text();
  assert.ok(!first.includes('"name":"place_order"'));
  assert.ok(first.includes('Reply \\"yes\\"'));
  script = [{ role: 'assistant', content: 'Order placed! Your dish will arrive soon. Enjoy your meal!' }]; // a made-up "order placed" is replaced with the truth
  const lie = await (await post('/api/chat', { message: 'sure thing' }, token)).text();
  assert.ok(lie.includes('has not been placed') && !lie.includes('Enjoy your meal'));
  assert.ok(!lie.includes('"name":"place_order"'));
  const hindi = await (await post('/api/chat', { message: 'येस?' }, token)).text(); // the confirmation is still waiting, and Hindi yes works
  assert.ok(hindi.includes('Order placed'));
  script = queue();
  await (await post('/api/chat', { message: 'order it again' }, token)).text();
  const placed = await (await post('/api/chat', { message: 'yes' }, token)).text();
  assert.ok(placed.includes('Order placed'));
  assert.ok(placed.includes('"type":"order"')); // lets the page start live tracking
  // the model adds to the cart but writes its own "preview" and never calls preview_order: the server previews for it
  script = [{ role: 'assistant', tool_calls: [{ id: 'z1', type: 'function', function: { name: 'add_to_cart', arguments: JSON.stringify({ dish_id: dishId }) } }] },
    { role: 'assistant', content: 'Your cart: 1 dish. Reply "yes or haan" to place the order.' }];
  const auto = await (await post('/api/chat', { message: 'add one' }, token)).text();
  assert.ok(auto.includes('"name":"preview_order"'));
  assert.ok(auto.includes('Reply \\"yes\\" (or \\"haan\\") to order.') && !auto.includes('yes or haan'));
  assert.ok((await (await post('/api/chat', { message: 'yes' }, token)).text()).includes('Order placed')); // the yes has a real confirmation to act on
  http.close();
});
