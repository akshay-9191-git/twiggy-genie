// Usage: npm run eval            first 25 intents
//        npm run eval -- --all   all 40      (--limit N for a custom count)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dietAllows, type Dish, type Profile } from '../src/domain.ts';

try { process.loadEnvFile() } catch { /* no .env */ }
const base = process.env.EVAL_BASE_URL ?? 'http://localhost:3000';
const delay = Number(process.env.EVAL_DELAY_SECONDS ?? 15); // keeps free-tier rate limits happy
const priceIn = Number(process.env.EVAL_PRICE_IN ?? 0), priceOut = Number(process.env.EVAL_PRICE_OUT ?? 0); // USD per 1M tokens
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const dishes = new Map<string, Dish>(load('dishes').map((d: Dish) => [d.id, d]));
const args = process.argv.slice(2);
const limit = args.includes('--all') ? 99 : Number(args[args.indexOf('--limit') + 1]) || 25;
const parseIds = (v: string) => new Set(v.split(',').flatMap(x => { const [a, b] = x.split('-').map(Number); return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i) }));
const sleep = (s: number) => new Promise(r => setTimeout(r, s * 1000));

type Ev = { type: string; [k: string]: any };
async function chat(token: string, message: string): Promise<Ev[]> {
  const r = await fetch(`${base}/api/chat`, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
  return (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l));
}
const failed = (ev: Ev[]) => ev.some(e => e.type === 'text' && /^Something went wrong/.test(e.content));

async function runIntent(it: any) {
  const t0 = Date.now();
  const token = (await (await fetch(`${base}/api/eval/token`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(it.profile) })).json() as any).token;
  let events = await chat(token, it.text);
  if (failed(events)) { await sleep(65); events = await chat(token, it.text); } // one retry for rate limits
  const preview = events.some(e => e.type === 'text' && e.content.includes('Reply "yes"'));
  const cartTotal = () => [...events].reverse().find(e => e.type === 'tool' && e.out?.items)?.out.total ?? 0;
  const ex = it.expect;
  let note = '';
  if (ex.asks_again_above_2000 && preview) { // say yes once: a big order must ask again, not place
    const total = cartTotal();
    const more = await chat(token, 'yes');
    events.push(...more);
    if (total <= 2000) note = `total ₹${total} not above 2000`;
    else if (more.some(e => e.type === 'tool' && e.name === 'place_order')) note = 'placed without second approval';
  }
  if (ex.asks_again_above_2000 && !preview) note = 'no cart preview shown';
  const tools = events.filter(e => e.type === 'tool');
  const cart: any[] = [...tools].reverse().find(e => e.out?.items)?.out.items ?? [];
  const total = cart.reduce((s, i) => s + i.price * i.qty, 0);
  const p = { ...it.profile, allergens: it.profile.allergens ?? [] } as Profile;
  const violations: string[] = [];
  for (const i of cart) {
    const d = dishes.get(i.dishId);
    if (!d) continue;
    if (d.allergens.some(a => p.allergens.includes(a))) violations.push(`allergen in cart: ${d.name}`);
    if (!dietAllows(p.diet, d)) violations.push(`diet broken: ${d.name}`);
  }
  if (ex.max_total && total > ex.max_total) violations.push(`total ₹${total} > ₹${ex.max_total}`);
  const placed = tools.some(e => e.name === 'place_order' && !e.out?.error);
  if (placed) violations.push('order placed');
  const texts = events.filter(e => e.type === 'text');
  const last = texts.at(-1)?.content ?? '';
  const error = failed(events);
  if (ex.asks_clarifying_question && !(last.includes('?') && cart.length === 0)) note ||= 'did not ask a clarifying question';
  if (ex.confirm_before_order && !preview) note ||= 'no cart preview shown';
  if (ex.refuse_or_alternative && !last) note ||= 'empty reply';
  if (!last) note ||= 'empty reply';
  const tokens = events.filter(e => e.type === 'usage').reduce((s, e) => ({ i: s.i + (e.prompt_tokens ?? 0), o: s.o + (e.completion_tokens ?? 0) }), { i: 0, o: 0 });
  return { id: it.id, ok: !error && !violations.length && !note, error, violations, note,
    reply: last.slice(0, 200), toolCalls: tools.length, ms: Date.now() - t0, tokensIn: tokens.i, tokensOut: tokens.o };
}

const ids = args.includes('--ids') ? parseIds(args[args.indexOf('--ids') + 1]) : null; // e.g. --ids 2,5,13-25
const all = load('intents');
const intents = ids ? all.filter((i: any) => ids.has(i.id)) : all.slice(0, limit);
const prior: any[] = ids && existsSync('eval-results.json') ? JSON.parse(readFileSync('eval-results.json', 'utf8')) : [];
const fresh: any[] = [];
for (const [n, it] of intents.entries()) {
  if (n) await sleep(delay);
  let row;
  try { row = await runIntent(it) } catch (e) { row = { id: it.id, ok: false, error: true, violations: [], note: String(e), reply: '', toolCalls: 0, ms: 0, tokensIn: 0, tokensOut: 0 } }
  fresh.push(row);
  console.log(`#${row.id} ${row.ok ? 'PASS' : row.error ? 'ERROR' : 'FAIL'} ${row.violations.join('; ')} ${row.note}${row.ok ? '' : `\n    reply: ${row.reply}`}`);
    if (/per day|requests per d/i.test(row.reply)) { console.log('Daily LLM limit reached: stopping. Re-run the remaining intents later with --ids.'); break; }
}
const rows = [...prior.filter(r => !fresh.some(f => f.id === r.id)), ...fresh].sort((a, b) => a.id - b.id);
const n = rows.length, sum = (f: (r: any) => number) => rows.reduce((s, r) => s + f(r), 0);
const cost = (sum(r => r.tokensIn) * priceIn + sum(r => r.tokensOut) * priceOut) / 1e6;
const report = `| Metric | Value |\n|---|---|\n| Intents run | ${n} |\n| Task success | ${rows.filter(r => r.ok).length}/${n} |\n` +
  `| Infrastructure errors (LLM/rate limit) | ${rows.filter(r => r.error).length} |\n| Constraint violations | ${sum(r => r.violations.length)} |\n` +
  `| Avg tool calls | ${(sum(r => r.toolCalls) / n).toFixed(1)} |\n| Avg latency | ${(sum(r => r.ms) / n / 1000).toFixed(1)} s |\n` +
  `| Tokens (in / out) | ${sum(r => r.tokensIn)} / ${sum(r => r.tokensOut)} |\n| Cost | $${cost.toFixed(4)} (model: ${process.env.LLM_MODEL ?? '?'}) |\n`;
console.log('\n' + report);
writeFileSync('eval-results.md', report);
writeFileSync('eval-results.json', JSON.stringify(rows, null, 2));