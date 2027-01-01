// Remplace server/src/db/index.ts : même interface (pool, q, one, tx, migrate), moteur PostgreSQL PGlite (WebAssembly) dans le navigateur.
import { PGlite } from '@electric-sql/pglite';

let pg: PGlite | null = null;
export function engine() { if (!pg) throw new Error('Base locale non initialisée'); return pg; }
export function setEngine(p: PGlite) { pg = p; }

// Verrou : une transaction (pool.connect) suspend les autres requêtes jusqu'à sa libération,
// pour reproduire l'isolement d'une connexion dédiée.
let lock: Promise<void> | null = null;
async function waitFree() { while (lock) await lock; }

const PARSERS = { 20: (v: string) => Number(v), 1700: (v: string) => Number(v), 1082: (v: string) => v };
export const ENGINE_PARSERS = PARSERS;

async function exec(sql: string, params: any[] = []) {
  const p = engine();
  const r: any = await p.query(sql, params);
  return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length, fields: r.fields };
}

export const pool = {
  async query(sql: string, params: any[] = []) { await waitFree(); return exec(sql, params); },
  async connect() {
    await waitFree();
    let release!: () => void;
    lock = new Promise<void>((r) => (release = r));
    let released = false;
    return {
      query: (sql: string, params: any[] = []) => exec(sql, params),
      release: () => { if (released) return; released = true; lock = null; release(); },
    };
  },
  async end() { /* sans objet */ },
  on() { /* sans objet */ },
};

export type Q = { query: (sql: string, params?: any[]) => Promise<any> };

export async function q<T = any>(sql: string, params: any[] = [], db: Q = pool): Promise<T[]> { return (await db.query(sql, params)).rows as T[]; }
export async function one<T = any>(sql: string, params: any[] = [], db: Q = pool): Promise<T | undefined> { return (await q<T>(sql, params, db))[0]; }

export async function tx<T>(fn: (c: any) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => null); throw e; }
  finally { c.release(); }
}

const MIGRATIONS = import.meta.glob('../../../server/src/db/migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export async function migrate(_log = false) {
  const p = engine();
  await p.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  // Table propre à la version autonome : contenu binaire des pièces justificatives
  await p.exec(`CREATE TABLE IF NOT EXISTS attachment_blobs (storage_name TEXT PRIMARY KEY, data BYTEA NOT NULL)`);
  const done = new Set((await p.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  for (const [path, sql] of Object.entries(MIGRATIONS).sort(([a], [b]) => a.localeCompare(b))) {
    const name = path.split('/').pop()!;
    if (done.has(name)) continue;
    await p.transaction(async (t) => { await t.exec(sql); await t.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name]); });
  }
}

/** Migrations du schéma non encore appliquées à la base locale (mise à jour de l'application). */
export async function pendingMigrations(): Promise<string[]> {
  const p = engine();
  const exists = (await p.query<{ n: number }>(`SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_name='schema_migrations'`)).rows[0].n > 0;
  const done = exists ? new Set((await p.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name)) : new Set<string>();
  return Object.keys(MIGRATIONS).map((k) => k.split('/').pop()!).filter((n) => !done.has(n)).sort();
}
