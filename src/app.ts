import express from 'express';
import { z } from 'zod';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Commerce } from './commerce.ts';
import type { Restaurant } from './domain.ts';
import { userStore } from './users.ts';
import { mcpServer } from './mcp.ts';
import { fileURLToPath } from 'node:url';
import { mountGenie, type LLM } from './genie.ts';
import { mountRest, type Where } from './rest.ts';

const Body = z.object({ diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string().toLowerCase()).default([]), city: z.string(), budget: z.number().positive().default(500) });

export function createApp(shop: Commerce, users: Awaited<ReturnType<typeof userStore>>, restaurants: Restaurant[], llm?: LLM) {
  const app = express();
  app.use(express.json());
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  const where: Where = city => {
    const local = restaurants.filter(r => r.city.toLowerCase() === city.toLowerCase());
    if (!local.length) return undefined;
    const mean = (k: 'lat' | 'lng') => local.reduce((s, r) => s + r[k], 0) / local.length;
    return { city: local[0].city, lat: mean('lat'), lng: mean('lng') };
  };
  mountRest(app, shop, users, where);
  mountGenie(app, llm);

  const safe = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
    try { await fn(req, res) }
    catch (e) { console.error('request failed:', (e as Error).message); if (!res.headersSent) res.status(503).json({ error: 'UNAVAILABLE', message: 'Temporary problem, please try again' }) }
  };

  app.post('/api/eval/token', safe(async (req, res) => {
    const body = Body.safeParse(req.body), w = body.success ? where(body.data.city) : undefined;
    if (!body.success || !w) return void res.status(400).json({ error: 'Invalid profile or unsupported city' });
    res.json({ token: await users.create({ ...body.data, ...w }) });
  }));

  app.all('/mcp', safe(async (req, res) => {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    const profile = token ? await users.find(token) : undefined;
    if (!profile) return void res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'Invalid token' });
    if (req.method !== 'POST') return void res.status(405).end();
    const server = mcpServer(shop, profile);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }));
  return app;
}
