import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Profile } from './domain.ts';

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/** Postgres when DATABASE_URL is set; in memory otherwise (tests). Only token hashes are stored. */
export async function userStore(url?: string) {
  const db = url ? new pg.Pool({ connectionString: url, connectionTimeoutMillis: 10_000 }) : null;
db?.on('error', e => console.error('db error:', e.message));
  const memory = new Map<string, Profile>();
  await db?.query('create table if not exists users (token_hash text primary key, profile jsonb not null, created_at timestamptz default now())');
  return {
    async create(data: Omit<Profile, 'userId'>) {
      const token = randomBytes(32).toString('hex');
      const profile = { userId: randomUUID(), ...data };
      if (db) await db.query('insert into users (token_hash, profile) values ($1, $2)', [hash(token), profile]);
      else memory.set(hash(token), profile);
      return token;
    },
    async find(token: string): Promise<Profile | undefined> {
      if (!db) return memory.get(hash(token));
      return (await db.query('select profile from users where token_hash = $1', [hash(token)])).rows[0]?.profile;
    },
  };
}
