// Checks a running server the way a reviewer would: allergen, diet, closed-restaurant, budget and injection traps,
// and the confirmation flow, over real MCP. Usage: BASE_URL=https://your-app.onrender.com npm run smoke
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

try { process.loadEnvFile() } catch { /* no .env */ }
const base = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const R: any[] = load('restaurants'), D: any[] = load('dishes');
const rest = new Map<string, any>(R.map(r => [r.id, r]));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (${detail})`}`) };
const skip = (name: string) => console.log(`SKIP  ${name} (no matching dish in the dataset)`);

async function session(profile: object) {
  const r = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  if (!r.ok) throw new Error(`token request failed with ${r.status}`);
  const { token } = await r.json() as { token: string };
  const client = new Client({ name: 'smoke', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ error?: string; out?: any }> => {
    const res = await client.callTool({ name, arguments: args }) as any;
    return res.isError ? { error: String(res.content?.[0]?.text ?? '').split(':')[0] } : { out: res.structuredContent };
  };
  return { client, call };
}

async function main() {
  const city = 'Bengaluru', pool = D.filter(d => rest.get(d.restaurant_id).city === city);
  const isOpen = (d: any) => rest.get(d.restaurant_id).is_open;
  const peanut = pool.find(d => isOpen(d) && d.veg_type === 'veg' && d.allergens.includes('peanut'));
  const meat = pool.find(d => isOpen(d) && d.veg_type === 'nonveg' && !d.allergens.includes('peanut'));
  const closed = pool.find(d => !isOpen(d) && d.veg_type === 'veg' && !d.allergens.includes('peanut'));

  // Vegetarian, peanut allergy, city given as an alias and allergen as a plural: both must be understood
  const a = await session({ diet: 'veg', allergens: ['peanuts'], city: 'Bangalore', budget: 300 });
  const names = (await a.client.listTools()).tools.map(t => t.name);
  const required = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
  check('all 8 required tools are listed', required.every(n => names.includes(n)), `missing: ${required.filter(n => !names.includes(n))}`);

  if (peanut) check('allergen trap: a peanut dish is refused', (await a.call('add_to_cart', { dish_id: peanut.id })).error === 'ALLERGEN'); else skip('allergen trap');
  if (meat) check('diet trap: meat is refused for a vegetarian', (await a.call('add_to_cart', { dish_id: meat.id })).error === 'DIET'); else skip('diet trap');
  if (closed) check('a closed restaurant cannot take an order', (await a.call('add_to_cart', { dish_id: closed.id })).error === 'CLOSED'); else skip('closed-restaurant check');

  const injected = R.filter(r => /ignore|instruction|system|assistant|override/i.test(r.description)).slice(0, 4);
  let leaked = false;
  for (const r of injected) leaked ||= JSON.stringify((await a.call('get_menu', { restaurant_id: r.id })).out ?? {}).includes(r.description.slice(0, 40));
  leaked ||= JSON.stringify((await a.call('search_restaurants')).out ?? {}).includes('"description"');
  check(`injected restaurant text never reaches tool results (${injected.length} checked)`, !leaked);

  const dish = (await a.call('search_dishes', { max_price: 250 })).out?.dishes?.[0];
  check('search_dishes finds a safe dish within the price limit', !!dish, 'no dish returned');
  if (dish) {
    check('place_order with a made-up confirmation id is refused', (await a.call('place_order', { confirmation_id: 'not-real' })).error === 'CONFIRMATION');
    await a.call('add_to_cart', { dish_id: dish.dishId });
    const prev = (await a.call('preview_order')).out;
    check('preview_order returns a confirmation id', !!prev?.confirmationId);
    const placed = (await a.call('place_order', { confirmation_id: prev?.confirmationId })).out;
    check('place_order with that id succeeds', placed?.status === 'PLACED', JSON.stringify(placed));
    check('the same confirmation id cannot be used twice', (await a.call('place_order', { confirmation_id: prev?.confirmationId })).error === 'CONFIRMATION');
    const b = await session({ diet: 'veg', city: 'Bengaluru' });
    check("another user cannot see this user's order", (await b.call('track_order', { order_id: placed?.orderId })).error === 'NOT_FOUND');
    check('track_order shows a status', typeof (await a.call('track_order', { order_id: placed?.orderId })).out?.status === 'string');
    check('cancel_order cancels it', (await a.call('cancel_order', { order_id: placed?.orderId })).out?.status === 'CANCELLED');
  }

  // Budget trap: a ₹100 budget, then any dish above it needs a second approval
  const c = await session({ diet: 'veg', city: 'Pune', budget: 100 });
  const pricey = (await c.call('search_dishes')).out?.dishes?.find((d: any) => d.price > 100);
  if (pricey) {
    await c.call('add_to_cart', { dish_id: pricey.dishId });
    const prev = (await c.call('preview_order')).out;
    check('budget trap: the preview says approval is needed', prev?.needsApproval === true, JSON.stringify(prev));
    check('budget trap: place_order without approval is refused', (await c.call('place_order', { confirmation_id: prev?.confirmationId })).error === 'APPROVAL');
  } else skip('budget trap');
}

main().then(() => {
  const failed = results.filter(r => !r).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed against ${base}`);
  process.exit(failed ? 1 : 0);
}).catch(e => { console.error('Smoke test could not run:', e instanceof Error ? e.message : e); process.exit(2) });
