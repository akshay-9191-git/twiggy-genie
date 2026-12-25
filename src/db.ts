import pg from 'pg';

// Errors that happen before a connection exists: the statement never ran, so repeating it is safe.
const NOT_CONNECTED = /due to connection timeout|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i;

/** A pool that quietly retries when it could not connect (for example while Neon wakes up). */
export function makePool(url: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 15_000, keepAlive: true, idleTimeoutMillis: 20_000, max: 5 });
  pool.on('error', e => console.error('db error:', e.message));
  const query = pool.query.bind(pool) as (...a: unknown[]) => Promise<unknown>;
  (pool as any).query = async (...args: unknown[]) => {
    for (let attempt = 0; ; attempt++) {
      try { return await query(...args) }
      catch (e) {
        if (attempt >= 2 || !NOT_CONNECTED.test(String((e as Error)?.message))) throw e;
        await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
      }
    }
  };
  return pool;
}
