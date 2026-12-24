import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import type { Profile } from './domain.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const TOKEN_DAYS = 30, DUMMY = `${'00'.repeat(16)}:${'00'.repeat(64)}`;
export type NewProfile = Omit<Profile, 'userId'>;

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
async function checkPassword(pw: string, stored: string) {
  const [salt, key] = stored.split(':');
  const a = await scrypt(pw, Buffer.from(salt, 'hex'), 64), b = Buffer.from(key, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Postgres when a URL is given, in memory otherwise (tests). Stores password hashes and token hashes only. */
export async function userStore(url?: string) {
  const db = url ? new pg.Pool({ connectionString: url, connectionTimeoutMillis: 15_000, keepAlive: true, idleTimeoutMillis: 20_000, max: 5 }) : null;
  db?.on('error', e => console.error('db error:', e.message));
  await db?.query(`create table if not exists accounts (user_id text primary key, email text unique, password_hash text, profile jsonb not null, created_at timestamptz default now());
    create table if not exists tokens (token_hash text primary key, user_id text not null references accounts(user_id), created_at timestamptz default now())`);
  const accounts = new Map<string, { email?: string; passwordHash?: string; profile: Profile }>();
  const tokens = new Map<string, { userId: string; at: number }>();

  const issue = async (userId: string) => {
    const token = randomBytes(32).toString('hex');
    if (db) await db.query('insert into tokens (token_hash, user_id) values ($1, $2)', [hash(token), userId]);
    else tokens.set(hash(token), { userId, at: Date.now() });
    return token;
  };
  return {
    /** An account without email or password (eval tokens and demo sessions). */
    async create(data: NewProfile) {
      const profile = { userId: randomUUID(), ...data };
      if (db) await db.query('insert into accounts (user_id, profile) values ($1, $2)', [profile.userId, profile]);
      else accounts.set(profile.userId, { profile });
      return issue(profile.userId);
    },
    /** Returns undefined when the email is already registered. */
    async signup(email: string, password: string, data: NewProfile) {
      email = email.toLowerCase();
      const profile = { userId: randomUUID(), ...data }, passwordHash = await hashPassword(password);
      if (db) {
        const r = await db.query('insert into accounts (user_id, email, password_hash, profile) values ($1, $2, $3, $4) on conflict (email) do nothing', [profile.userId, email, passwordHash, profile]);
        if (!r.rowCount) return undefined;
      } else {
        if ([...accounts.values()].some(a => a.email === email)) return undefined;
        accounts.set(profile.userId, { email, passwordHash, profile });
      }
      return issue(profile.userId);
    },
    async login(email: string, password: string) {
      email = email.toLowerCase();
      let row: { userId: string; passwordHash: string } | undefined;
      if (db) {
        const r = (await db.query('select user_id, password_hash from accounts where email = $1', [email])).rows[0];
        row = r && { userId: r.user_id, passwordHash: r.password_hash };
      } else {
        const e = [...accounts.entries()].find(([, a]) => a.email === email);
        row = e && { userId: e[0], passwordHash: e[1].passwordHash! };
      }
      const ok = await checkPassword(password, row?.passwordHash ?? DUMMY); // same work whether or not the email exists
      return row && ok ? issue(row.userId) : undefined;
    },
    async find(token: string): Promise<Profile | undefined> {
      if (!db) {
        const t = tokens.get(hash(token));
        return t && Date.now() - t.at < TOKEN_DAYS * 864e5 ? accounts.get(t.userId)?.profile : undefined;
      }
      return (await db.query(`select a.profile from tokens t join accounts a using (user_id)
        where t.token_hash = $1 and t.created_at > now() - make_interval(days => $2)`, [hash(token), TOKEN_DAYS])).rows[0]?.profile;
    },
    async update(userId: string, patch: Partial<NewProfile>): Promise<Profile> {
      if (db) return (await db.query('update accounts set profile = profile || $2::jsonb where user_id = $1 returning profile', [userId, JSON.stringify(patch)])).rows[0].profile;
      const a = accounts.get(userId)!;
      a.profile = { ...a.profile, ...patch };
      return a.profile;
    },
    async logout(token: string) {
      if (db) await db.query('delete from tokens where token_hash = $1', [hash(token)]);
      else tokens.delete(hash(token));
    },
  };
}
