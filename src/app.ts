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
import { canonCity, distanceKm, expandAllergens } from './domain.ts';

const Body = z.object({ diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string()).default([]).transform(expandAllergens), city: z.string(), budget: z.number().positive().default(500),
  lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() });

export function createApp(shop: Commerce, users: Awaited<ReturnType<typeof userStore>>, restaurants: Restaurant[], llm?: LLM) {
  const app = express();
  app.set('trust proxy', 1); // behind the host's proxy, use the real client address (for rate limits)
  app.get('/health', (_req, res) => { res.json({ ok: true }) }); // for uptime checks; touches no database
  app.use(express.json());
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  /** Resolves a city (aliases allowed). Uses the person's coordinates only when they are within 60 km of the city centre. */
  const where: Where = (city, lat, lng) => {
    const local = restaurants.filter(r => r.city.toLowerCase() === canonCity(city));
    if (!local.length) return undefined;
    const mean = (k: 'lat' | 'lng') => local.reduce((s, r) => s + r[k], 0) / local.length;
    const centre = { lat: mean('lat'), lng: mean('lng') };
    const near = lat !== undefined && lng !== undefined && distanceKm(lat, lng, centre.lat, centre.lng) <= 60;
    return { city: local[0].city, ...(near ? { lat, lng } : centre) };
  };
  mountRest(app, shop, users, where);
  mountGenie(app, llm);

  const safe = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
    try { await fn(req, res) }
    catch (e) { console.error('request failed:', (e as Error).message); if (!res.headersSent) res.status(503).json({ error: 'UNAVAILABLE', message: 'Temporary problem, please try again' }) }
  };

  app.post('/api/eval/token', safe(async (req, res) => {
    const body = Body.safeParse(req.body), w = body.success ? where(body.data.city, body.data.lat, body.data.lng) : undefined;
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
