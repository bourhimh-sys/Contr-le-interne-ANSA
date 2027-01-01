// Effectif sans doublons : deux feuilles importées avant validation (mêmes joueurs) ne créent chaque joueur qu'une fois ;
// fusion explicite des fiches en double déjà présentes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { truth, sheetTable } from './fixtures/sheets2.js';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';

const CLUB = 'FC Test Feuilles';
const app = createApp(); let admin: ReturnType<typeof request.agent>; let season: number;
const createAll = (draft: any) => { for (const p of draft.players.filter((x: any) => x.side === draft.club_side.value)) if (p.decision.kind === 'unresolved' || !p.decision.confirmed) p.decision = { kind: 'create', player_id: null, confirmed: true, create_name: p.name.value }; return draft; };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: CLUB, level: 'amateur', admin_email: 'a@d.test', admin_name: 'Admin', admin_password: 'MotDePasse2026' });
  admin = request.agent(app); await admin.post('/api/auth/login').send({ email: 'a@d.test', password: 'MotDePasse2026' });
  season = (await admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30' })).body.id;
  const team = (await q<any>('SELECT id FROM teams LIMIT 1'))[0].id;
  await admin.post('/api/competitions').send({ season_id: season, team_id: team, name: 'Championnat Division Amateur 2', type: 'championnat', match_duration: 90 });
});
afterAll(async () => { await pool.end(); });

describe('Effectif sans doublons', () => {
  it('deux feuilles importées avant toute validation : chaque joueur n’est créé qu’une fois', async () => {
    const t1 = truth(CLUB); const t2 = { ...truth(CLUB), date: '2026-10-19', away: 'Racing Fictif' };
    const i1 = (await admin.post('/api/match-imports').field('season_id', String(season)).attach('file', await sheetTable(t1), 'j7.pdf')).body;
    const i2 = (await admin.post('/api/match-imports').field('season_id', String(season)).attach('file', await sheetTable(t2), 'j8.pdf')).body;
    // sur les deux brouillons, l'utilisateur demande la création des joueurs absents (effectif vide)
    expect((await admin.put(`/api/match-imports/${i1.id}/draft`).send({ draft: createAll(i1.draft) })).status).toBe(200);
    expect((await admin.put(`/api/match-imports/${i2.id}/draft`).send({ draft: createAll(i2.draft) })).status).toBe(200);
    expect((await admin.post(`/api/match-imports/${i1.id}/validate`).send({ sections: ['match', 'composition', 'evenements'] })).status).toBe(200);
    const n1 = (await q<any>('SELECT COUNT(*)::int n FROM players'))[0].n;
    expect(n1).toBe(t1.homePlayers.length);
    // le second brouillon affiche désormais ces joueurs comme déjà présents dans l'effectif
    const v2 = (await admin.get(`/api/match-imports/${i2.id}`)).body;
    expect(v2.draft.players.filter((p: any) => p.side === v2.draft.club_side.value).every((p: any) => p.decision.kind === 'existing')).toBe(true);
    expect((await admin.post(`/api/match-imports/${i2.id}/validate`).send({ sections: ['match', 'composition', 'evenements'] })).status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM players'))[0].n).toBe(n1);                       // aucun doublon
    expect((await q<any>(`SELECT COUNT(*)::int n FROM (SELECT lower(full_name) FROM players GROUP BY 1 HAVING COUNT(*)>1) x`))[0].n).toBe(0);
    const apps = await q<any>(`SELECT p.full_name, COUNT(*)::int n FROM appearances a JOIN players p ON p.id=a.player_id GROUP BY 1`);
    expect(apps.every((a) => a.n === 2)).toBe(true);                                                    // chaque joueur : 2 matchs sur la même fiche
  });

  it('même si le brouillon demande une création, un joueur déjà présent (même nom) n’est pas recréé', async () => {
    const t3 = { ...truth(CLUB), date: '2026-10-26', away: 'Union Fictive' };
    const i3 = (await admin.post('/api/match-imports').field('season_id', String(season)).attach('file', await sheetTable(t3), 'j9.pdf')).body;
    const d = i3.draft; const p = d.players.find((x: any) => x.side === d.club_side.value);
    p.decision = { kind: 'create', player_id: null, confirmed: true, create_name: p.name.value };
    const before = (await q<any>('SELECT COUNT(*)::int n FROM players'))[0].n;
    await admin.put(`/api/match-imports/${i3.id}/draft`).send({ draft: d });
    expect((await admin.post(`/api/match-imports/${i3.id}/validate`).send({ sections: ['match', 'composition', 'evenements'] })).status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM players'))[0].n).toBe(before);
  });

  it('saisie manuelle d’un joueur déjà présent : refusée sauf confirmation', async () => {
    const r = await admin.post('/api/players').send({ full_name: 'benali yassine', active: true });
    expect(r.status).toBe(409); expect(r.body.details.code).toBe('doublon');
  });

  it('doublons existants : listés, puis fusionnés sur décision explicite (matchs rattachés, fiche en double à la corbeille)', async () => {
    // doublon créé par une ancienne version (insertion directe)
    const orig = (await q<any>(`SELECT id FROM players WHERE full_name ILIKE '%ziani%'`))[0].id;
    const dup = (await admin.post('/api/players').send({ full_name: 'ZIANI Karim', active: true, allow_duplicate: true })).body.id;
    const m = (await q<any>('SELECT id FROM matches ORDER BY id LIMIT 1'))[0].id;
    await pool.query('DELETE FROM appearances WHERE match_id=$1 AND player_id=$2', [m, orig]);
    await pool.query('INSERT INTO appearances(match_id,player_id,minutes,starter) VALUES ($1,$2,90,true)', [m, dup]);
    await pool.query(`UPDATE match_events SET player_id=$2 WHERE player_id=$1 AND match_id=$3`, [orig, dup, m]);
    const groups = (await admin.get('/api/players/duplicates')).body;
    const g = groups.find((x: any[]) => x.some((p) => p.id === dup));
    expect(g.map((p: any) => p.id).sort()).toEqual([orig, dup].sort());
    const totalBefore = (await q<any>('SELECT COUNT(*)::int n FROM appearances WHERE player_id IN ($1,$2)', [orig, dup]))[0].n;
    const r = await admin.post(`/api/players/${dup}/merge`).send({ into: orig });
    expect(r.status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM players WHERE id=$1', [dup]))[0].n).toBe(0);
    expect((await q<any>('SELECT COUNT(*)::int n FROM appearances WHERE player_id=$1', [orig]))[0].n).toBe(totalBefore);
    expect((await q<any>('SELECT COUNT(*)::int n FROM match_events WHERE player_id=$1', [dup]))[0].n).toBe(0);
    expect((await admin.get('/api/players/duplicates')).body.some((x: any[]) => x.some((p) => p.id === dup))).toBe(false);
    expect((await q<any>(`SELECT action FROM audit_log WHERE action='merge'`)).length).toBe(1);
    expect((await q<any>(`SELECT COUNT(*)::int n FROM deleted_records WHERE entity='players' AND entity_id=$1`, [dup]))[0].n).toBe(1);
  });
});
