import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { Commerce } from './commerce.ts';
import { Profile, Rejected, expandAllergens } from './domain.ts';
import type { userStore } from './users.ts';

type Users = Awaited<ReturnType<typeof userStore>>;
export type Where = (city: string, lat?: number, lng?: number) => { city: string; lat: number; lng: number } | undefined;

const Base = z.object({ diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']), allergens: z.array(z.string().trim()).max(20).transform(expandAllergens),
  city: z.string(), budget: z.number().positive().max(100000), address: z.string().trim().max(200),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const NewProfileIn = Base.extend({ allergens: Base.shape.allergens.default([]), budget: Base.shape.budget.default(500), address: Base.shape.address.default(''), lat: Base.shape.lat.optional(), lng: Base.shape.lng.optional() });
const Creds = z.object({ email: z.string().email().max(200), password: z.string().min(8).max(200) });
const Search = z.object({ cuisine: z.string().optional(), veg: z.enum(['true', 'false']).optional(), nonveg: z.enum(['true', 'false']).optional(), max_price: z.coerce.number().optional(),
  min_rating: z.coerce.number().optional(), max_eta: z.coerce.number().optional(), min_spice: z.coerce.number().optional() });
const STATUS: Record<string, number> = { NOT_FOUND: 404, QTY: 400, CITY: 400 };

const attempts = new Map<string, { n: number; reset: number }>(); // simple brute-force guard, per IP
const limited = (key: string) => {
  const now = Date.now(), a = attempts.get(key);
  if (!a || a.reset < now) { attempts.set(key, { n: 1, reset: now + 15 * 60_000 }); return false }
  return ++a.n > 20;
};

export function mountRest(app: Express, shop: Commerce, users: Users, where: Where) {
  const token = (req: Request) => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  const run = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try { const out = await fn(req, res); if (!res.headersSent) res.json(out) }
    catch (e) {
      if (e instanceof Rejected) return void res.status(STATUS[e.code] ?? 409).json({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return void res.status(400).json({ error: 'INVALID', message: e.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
      console.error(e); res.status(500).json({ error: 'SERVER', message: 'Something went wrong' });
    }
  };
  const authed = (fn: (p: Profile, req: Request) => Promise<unknown>) => run(async (req, res) => {
    const t = token(req), p = t ? await users.find(t) : undefined;
    if (!p) return void res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'UNAUTHORIZED', message: 'Missing or invalid token' });
    return fn(p, req);
  });

  app.post('/api/auth/signup', run(async (req, res) => {
    if (limited(req.ip ?? '')) return void res.status(429).json({ error: 'RATE_LIMIT', message: 'Too many attempts, try later' });
    const { email, password } = Creds.parse(req.body), data = NewProfileIn.parse(req.body), w = where(data.city, data.lat, data.lng);
    if (!w) throw new Rejected('CITY', 'We do not deliver to that city yet');
    const t = await users.signup(email, password, { ...data, ...w });
    if (!t) return void res.status(409).json({ error: 'EXISTS', message: 'An account with this email already exists' });
    return { token: t, profile: await users.find(t) };
  }));
  app.post('/api/auth/login', run(async (req, res) => {
    if (limited(req.ip ?? '')) return void res.status(429).json({ error: 'RATE_LIMIT', message: 'Too many attempts, try later' });
    const { email, password } = Creds.parse(req.body), t = await users.login(email, password);
    if (!t) return void res.status(401).json({ error: 'BAD_LOGIN', message: 'Wrong email or password' });
    return { token: t, profile: await users.find(t) };
  }));
  app.post('/api/auth/logout', run(async req => { const t = token(req); if (t) await users.logout(t); return { ok: true } }));

  app.get('/api/me', authed(async p => p));
  app.put('/api/me', authed(async (p, req) => {
    const patch: Record<string, unknown> = Base.partial().parse(req.body);
    if (patch.city !== undefined || patch.lat !== undefined || patch.lng !== undefined) {
      const w = where(String(patch.city ?? p.city), patch.lat as number | undefined, patch.lng as number | undefined);
      if (!w) throw new Rejected('CITY', 'We do not deliver to that city yet');
      Object.assign(patch, w);
    }
    return users.update(p.userId, patch);
  }));

  app.get('/api/me/usual', authed(async p => shop.usual(p)));

  /** Server-sent events: one message per status change, closes at DELIVERED or CANCELLED. */
  app.get('/api/orders/:id/events', run(async (req, res) => {
    const t = token(req), p = t ? await users.find(t) : undefined;
    if (!p) return void res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing or invalid token' });
    const id = String(req.params.id);
    let last = (await shop.track(p, id)).status; // 404 for orders that are not yours
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }).flushHeaders();
    res.write(`data: ${JSON.stringify(await shop.track(p, id))}\n\n`);
    await new Promise<void>(done => {
      const stop = () => { clearInterval(timer); res.end(); done() };
      const timer = setInterval(async () => {
        try {
          const s = await shop.track(p, id);
          if (s.status !== last) { last = s.status; res.write(`data: ${JSON.stringify(s)}\n\n`) }
          if (s.status === 'DELIVERED' || s.status === 'CANCELLED') stop();
        } catch { stop() }
      }, Number(process.env.SSE_POLL_MS ?? 2000));
      req.on('close', stop);
    });
  }));

  app.get('/api/restaurants', authed(async (p, req) => {
    const q = Search.parse(req.query);
    return { restaurants: shop.restaurantsFor(p, { cuisine: q.cuisine, vegOnly: q.veg === 'true', nonVegOnly: q.nonveg === 'true', maxPrice: q.max_price, minRating: q.min_rating, maxEta: q.max_eta, minSpice: q.min_spice }) };
  }));
  app.get('/api/restaurants/:id/menu', authed(async (p, req) => shop.menu(p, String(req.params.id))));

  app.get('/api/cart', authed(async p => shop.view(p)));
  app.put('/api/cart/items', authed(async (p, req) => {
    const b = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(20) }).parse(req.body);
    return shop.setItem(p, b.dish_id, b.quantity); // sets the exact quantity; 0 removes
  }));
  app.delete('/api/cart/items/:dishId', authed(async (p, req) => shop.setItem(p, String(req.params.dishId), 0)));

  app.post('/api/orders/preview', authed(async p => shop.preview(p)));
  app.post('/api/orders', authed(async (p, req) => {
    const b = z.object({ confirmation_id: z.string(), approved: z.boolean().default(false) }).parse(req.body);
    return shop.place(p, b.confirmation_id, b.approved);
  }));
  app.get('/api/orders/:id', authed(async (p, req) => shop.track(p, String(req.params.id))));
  app.post('/api/orders/:id/cancel', authed(async (p, req) => shop.cancel(p, String(req.params.id))));
}
