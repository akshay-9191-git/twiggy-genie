import { readFileSync } from 'node:fs';
import { Commerce } from './commerce.ts';
import { pgStore } from './store.ts';
import { userStore } from './users.ts';
import { createApp } from './app.ts';

process.on('unhandledRejection', e => console.error('unhandled:', e instanceof Error ? e.message : e)); // log, never crash
try { process.loadEnvFile() } catch { /* no .env: use the real environment */ }
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const restaurants = load('restaurants');
const port = Number(process.env.PORT ?? 3000);
const offset = process.env.DEV_TIME ? Date.parse(process.env.DEV_TIME) - Date.now() : 0;
createApp(new Commerce(restaurants, load('dishes'), () => new Date(Date.now() + offset), await pgStore(process.env.DATABASE_URL)), await userStore(process.env.DATABASE_URL), restaurants)
  .listen(port, () => console.log(`http://localhost:${port}/mcp`));
