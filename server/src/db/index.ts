import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';

// BIGINT (centimes) -> number : sûr jusqu'à 90 000 milliards de MAD.
pg.types.setTypeParser(20, (v) => Number(v));
// NUMERIC -> number
pg.types.setTypeParser(1700, (v) => Number(v));
// DATE -> chaîne ISO 'AAAA-MM-JJ' (aucun décalage de fuseau)
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DB_POOL_MAX || 10),
  options: '-c TimeZone=Africa/Casablanca',
});

export type Q = { query: pg.Pool['query'] };

// Garde des tests (CDG_TX_GUARD=1) : interdit d'utiliser le pool global pendant une transaction ouverte par le même
// traitement. La version autonome (PGlite) n'a qu'une connexion : un tel appel y bloquerait l'application.
const inTx = new AsyncLocalStorage<boolean>();
if (process.env.CDG_TX_GUARD === '1') {
  const orig = pool.query.bind(pool);
  (pool as any).query = (...a: any[]) => {
    if (inTx.getStore()) throw new Error(`Requête hors transaction pendant une transaction (bloquerait la version autonome) : ${String(a[0]).slice(0, 120)}`);
    return (orig as any)(...a);
  };
  const conn = pool.connect.bind(pool);
  (pool as any).connect = (...a: any[]) => {
    if (inTx.getStore()) throw new Error('Transaction imbriquée (bloquerait la version autonome)');
    return (conn as any)(...a);
  };
}

export async function q<T = any>(sql: string, params: any[] = [], db: Q = pool): Promise<T[]> {
  const r = await db.query(sql, params);
  return r.rows as T[];
}
export async function one<T = any>(sql: string, params: any[] = [], db: Q = pool): Promise<T | undefined> {
  return (await q<T>(sql, params, db))[0];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await inTx.run(true, () => fn(c));
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));

export async function migrate(log = true, upTo?: string) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const dir = path.join(here, 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const done = new Set((await q<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  for (const f of files) {
    if (done.has(f)) continue;
    if (upTo && f > upTo) break;   // utilisé par les tests de migration
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    await tx(async (c) => {
      await c.query(sql);
      await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
    });
    if (log) console.log(`Migration appliquée : ${f}`);
  }
}
