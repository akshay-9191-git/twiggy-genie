import pg from 'pg';

export type Line = { dishId: string; qty: number };
export type Order = { id: string; userId: string; total: number; lines: Line[]; at: number; cancelled: boolean };
export type Confirmation = { id: string; userId: string; hash: string; expires: number };

export interface Store {
  getCart(userId: string): Promise<Line[]>;
  setCart(userId: string, lines: Line[]): Promise<void>;
  saveConfirmation(c: Confirmation): Promise<void>;
  getConfirmation(id: string): Promise<Confirmation | undefined>;
  /** Deletes and returns the confirmation. Only one caller can ever get it. */
  claimConfirmation(id: string): Promise<Confirmation | undefined>;
  saveOrder(o: Order): Promise<void>;
  getOrder(id: string): Promise<Order | undefined>;
  listOrders(userId: string): Promise<Order[]>;
}

export function memoryStore(): Store {
  const carts = new Map<string, Line[]>(), confs = new Map<string, Confirmation>(), orders = new Map<string, Order>();
  return {
    getCart: async u => structuredClone(carts.get(u) ?? []),
    setCart: async (u, l) => void carts.set(u, structuredClone(l)),
    saveConfirmation: async c => void confs.set(c.id, c),
    getConfirmation: async id => confs.get(id),
    claimConfirmation: async id => { const c = confs.get(id); confs.delete(id); return c },
    saveOrder: async o => void orders.set(o.id, structuredClone(o)),
    getOrder: async id => structuredClone(orders.get(id)),
    listOrders: async u => structuredClone([...orders.values()].filter(o => o.userId === u).sort((a, b) => b.at - a.at)),
  };
}

export async function pgStore(url: string): Promise<Store> {
  const db = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 15_000, keepAlive: true, idleTimeoutMillis: 20_000, max: 5 });
  db.on('error', e => console.error('db error:', e.message));
  await db.query(`create table if not exists carts (user_id text primary key, lines jsonb not null);
    create table if not exists confirmations (id text primary key, user_id text not null, hash text not null, expires bigint not null);
    create table if not exists orders (id text primary key, user_id text not null, total int not null, lines jsonb not null, at bigint not null, cancelled boolean not null default false);
    create index if not exists orders_user on orders (user_id)`);
  const conf = (r: any): Confirmation | undefined => r && { id: r.id, userId: r.user_id, hash: r.hash, expires: Number(r.expires) };
  const order = (r: any): Order | undefined => r && { id: r.id, userId: r.user_id, total: r.total, lines: r.lines, at: Number(r.at), cancelled: r.cancelled };
  return {
    getCart: async u => (await db.query('select lines from carts where user_id = $1', [u])).rows[0]?.lines ?? [],
    setCart: async (u, l) => void await db.query('insert into carts (user_id, lines) values ($1, $2) on conflict (user_id) do update set lines = $2', [u, JSON.stringify(l)]),
    saveConfirmation: async c => void await db.query('insert into confirmations (id, user_id, hash, expires) values ($1, $2, $3, $4)', [c.id, c.userId, c.hash, c.expires]),
    getConfirmation: async id => conf((await db.query('select * from confirmations where id = $1', [id])).rows[0]),
    claimConfirmation: async id => conf((await db.query('delete from confirmations where id = $1 returning *', [id])).rows[0]),
    saveOrder: async o => void await db.query('insert into orders (id, user_id, total, lines, at, cancelled) values ($1, $2, $3, $4, $5, $6) on conflict (id) do update set cancelled = $6', [o.id, o.userId, o.total, JSON.stringify(o.lines), o.at, o.cancelled]),
    listOrders: async u => (await db.query('select * from orders where user_id = $1 order by at desc limit 100', [u])).rows.map(r => order(r)!),
    getOrder: async id => order((await db.query('select * from orders where id = $1', [id])).rows[0]),
  };
}
