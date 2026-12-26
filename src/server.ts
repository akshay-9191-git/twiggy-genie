import { readFileSync } from 'node:fs';
import { Commerce } from './commerce.ts';
import { pgStore } from './store.ts';
import { userStore } from './users.ts';
import { createApp } from './app.ts';
import { seedDemoUsers } from './seed.ts';

process.on('unhandledRejection', e => console.error('unhandled:', e instanceof Error ? e.message : e)); // log, never crash
try { process.loadEnvFile() } catch { /* no .env: use the real environment */ }
const url = process.env.DATABASE_URL, memory = process.env.MEMORY === '1'; // MEMORY=1: run without a database for local testing; nothing is saved
if (!url && !memory) throw new Error('DATABASE_URL is missing (or set MEMORY=1 to run without a database)');
if (memory) console.log('MEMORY mode: no database, everything is lost on restart');
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const restaurants = load('restaurants');
const port = Number(process.env.PORT ?? 3000);
const offset = process.env.DEV_TIME ? Date.parse(process.env.DEV_TIME) - Date.now() : 0;
const users = await userStore(memory ? undefined : url);
if (process.env.SEED_DEMO !== '0') await seedDemoUsers(users, restaurants); // demo logins for reviewers (see README)
createApp(new Commerce(restaurants, load('dishes'), () => new Date(Date.now() + offset), memory ? undefined : await pgStore(url!)), users, restaurants)
  .listen(port, () => console.log(`http://localhost:${port}/mcp`));
