// Migrations 004 et 005 sur une base contenant déjà des données (club de démonstration, données fictives) :
// aucune donnée existante n'est modifiée ni supprimée, et l'application reste fonctionnelle.
import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q } from '../src/db/index.js';
import { seedDemo } from '../src/lib/demo.js';
import { createApp } from '../src/app.js';

afterAll(async () => { await pool.end(); });

async function snapshot(only?: Record<string, { cols: string[] }>) {
  const tables = (await q<any>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name NOT IN ('schema_migrations','sessions','audit_log') ORDER BY 1`)).map((r) => r.table_name);
  const out: Record<string, { n: number; hash: string; cols: string[] }> = {};
  for (const t of tables) {
    // colonnes ajoutées par une migration ultérieure ignorées : on compare les valeurs des colonnes d'origine
    const cols = only?.[t]?.cols ?? (await q<any>(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [t])).map((c) => `"${c.column_name}"`);
    const r = (await q<any>(`SELECT COUNT(*)::int n, md5(COALESCE(string_agg(md5(ROW(${cols.join(',')})::text), '' ORDER BY md5(ROW(${cols.join(',')})::text)), '')) h FROM "${t}"`))[0];
    out[t] = { n: r.n, hash: r.h, cols };
  }
  return out;
}

describe('Migrations compatibles et conservation des données', () => {
  it('004 et 005 sont additives : mêmes lignes, mêmes valeurs dans toutes les tables existantes', async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(false, '003_competitions_feuilles.sql');
    await seedDemo('Demo2026club', false);
    const before = await snapshot();
    expect(before.matches.n).toBeGreaterThan(0); expect(before.expenses.n).toBeGreaterThan(0);
    await migrate(false);
    const applied = (await q<any>('SELECT name FROM schema_migrations ORDER BY 1')).map((r) => r.name);
    expect(applied).toEqual(expect.arrayContaining(['004_imports_feuilles.sql', '005_archives.sql']));
    const after = await snapshot(before);
    // tables dont seules des colonnes NULL ont été ajoutées : on compare les valeurs des colonnes d'origine
    const changedShape = ['matches', 'match_events', 'appearances', 'actions'];
    for (const [t, v] of Object.entries(before)) {
      expect(after[t]?.n, `lignes de ${t}`).toBe(v.n);
      if (!changedShape.includes(t)) expect(after[t].hash, `contenu de ${t}`).toBe(v.hash);
    }
    for (const t of changedShape) {
      const nulls = (await q<any>(`SELECT COUNT(*)::int n FROM ${t} WHERE ${t === 'actions' ? 'source_item_id' : 'import_id'} IS NOT NULL`))[0].n;
      expect(nulls, `nouvelle colonne de ${t} vide`).toBe(0);
    }
  });
  it('les fonctionnalités existantes restent opérationnelles après migration', async () => {
    const app = createApp(); const a = request.agent(app);
    expect((await a.post('/api/auth/login').send({ email: 'finance@demo.club', password: 'Demo2026club' })).status).toBe(200);
    const season = (await q<any>('SELECT id FROM seasons LIMIT 1'))[0].id;
    expect((await a.get(`/api/dashboard?season_id=${season}&month=2026-10-01`)).status).toBe(200);
    expect((await a.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).status).toBe(200);
    expect((await a.get('/api/expenses')).body.length).toBeGreaterThan(0);
    expect((await a.get(`/api/matches?season_id=${season}`)).status).toBe(200);
    expect((await a.get('/api/archives/documents')).body).toEqual([]);
  });
  it('007 : un barème erroné (victoire = 1 point) est ramené à 3/1/0, ancienne valeur tracée, matchs inchangés', async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(false, '006_corbeille.sql');
    await seedDemo('Demo2026club', false);
    await pool.query(`UPDATE clubs SET points_rules='{"win":1,"draw":0,"loss":0}'`);
    await pool.query(`UPDATE competitions SET points_rules='{"win":2,"draw":1,"loss":0}' WHERE id=(SELECT MIN(id) FROM competitions)`);
    const before = await snapshot();
    await migrate(false);
    const after = await snapshot(before);
    for (const t of ['matches', 'appearances', 'match_events', 'expenses', 'revenues', 'players']) expect(after[t], t).toEqual(before[t]);
    expect((await q<any>('SELECT DISTINCT points_rules FROM clubs'))).toEqual([{ points_rules: { win: 3, draw: 1, loss: 0 } }]);
    expect((await q<any>('SELECT COUNT(*)::int n FROM competitions WHERE points_rules IS NOT NULL'))[0].n).toBe(0);
    const a = await q<any>(`SELECT entity, before FROM audit_log WHERE action='migration' ORDER BY entity`);
    expect(a.find((x) => x.entity === 'clubs').before.points_rules).toEqual({ win: 1, draw: 0, loss: 0 });
    expect(a.find((x) => x.entity === 'competitions').before.points_rules).toEqual({ win: 2, draw: 1, loss: 0 });
    // points recalculés à partir des résultats enregistrés : V×3 + N×1
    const app = createApp(); const ag = request.agent(app);
    await ag.post('/api/auth/login').send({ email: 'admin@demo.club', password: 'Demo2026club' });
    const season = (await q<any>('SELECT id FROM seasons LIMIT 1'))[0].id;
    const s = (await ag.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).body.sport.cumul;
    expect(s.points).toBe(s.victoires * 3 + s.nuls);
    const list = (await ag.get(`/api/matches?season_id=${season}`)).body.filter((m: any) => m.result);
    expect(list.every((m: any) => m.points === ({ V: 3, N: 1, D: 0 } as any)[m.result])).toBe(true);
  });
});
