// Suppression de n'importe quelle saisie : impact avant confirmation, contrôles, corbeille et restauration à l'identique.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';

const app = createApp(); const PW = 'MotDePasse2026';
type Agent = ReturnType<typeof request.agent>;
const A: Record<string, Agent> = {};
const cat: Record<string, number> = {};
let season: number, bank: number, team: number, comp: number;
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const dump = async (sql: string, p: any[] = []) => JSON.parse(JSON.stringify(await q(sql, p)));

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  const a = await createClubWithAdmin({ club_name: 'Club Suppression', level: 'amateur', admin_email: 'admin@s.test', admin_name: 'Admin', admin_password: PW });
  await createClubWithAdmin({ club_name: 'Autre Club', level: 'amateur', admin_email: 'admin@o.test', admin_name: 'Admin O', admin_password: PW });
  A.admin = await login('admin@s.test'); A.other = await login('admin@o.test');
  for (const role of ['finance', 'sport', 'auditeur']) { await A.admin.post('/api/users').send({ email: `${role}@s.test`, full_name: role, role, password: PW }); A[role] = await login(`${role}@s.test`); }
  for (const c of await q('SELECT id, code, kind FROM categories WHERE club_id=$1', [a.club.id])) cat[`${c.kind}:${c.code}`] = c.id;
  season = (await A.admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30', status: 'ouverte' })).body.id;
  bank = (await A.finance.post('/api/accounts').send({ name: 'Banque', type: 'banque', opening_date: '2026-07-01', opening_balance_cents: 0 })).body.id;
  team = (await q<any>('SELECT id FROM teams WHERE club_id=$1 LIMIT 1', [a.club.id]))[0].id;
  comp = (await A.admin.post('/api/competitions').send({ season_id: season, team_id: team, name: 'Championnat', type: 'championnat', match_duration: 90 })).body.id;
});
afterAll(async () => { await pool.end(); });

describe('Suppression avec corbeille', () => {
  let expId: number;
  it('dépense avec paiement : impact affiché, suppression, puis restauration à l’identique', async () => {
    const e = await A.finance.post('/api/expenses').send({ category_id: cat['depense:DEP'], commitment_date: '2026-08-05', committed_cents: 15_000_00, invoiced_cents: 15_000_00, invoice_date: '2026-08-06', due_date: '2026-08-20' });
    expId = e.body.id;
    await q(`INSERT INTO expense_payments(expense_id,payment_date,amount_cents,account_id) VALUES ($1,'2026-08-20',500000,$2)`, [expId, bank]);   // paiement antérieur au contrôle des dépenses : payée sans validation
    const before = { e: await dump('SELECT * FROM expenses WHERE id=$1', [expId]), p: await dump('SELECT * FROM expense_payments WHERE expense_id=$1', [expId]) };
    const imp = (await A.finance.get(`/api/deletion/expenses/${expId}`)).body;
    expect(imp).toMatchObject({ allowed: true, requires_reason: false, blockers: [] });
    expect(imp.with).toEqual([{ table: 'expense_payments', name: 'paiement', count: 1 }]);
    expect((await q('SELECT COUNT(*)::int n FROM expenses'))[0].n).toBe(1);                    // l'impact ne modifie rien
    const del = await A.finance.delete(`/api/deletion/expenses/${expId}`).send({});
    expect(del.status).toBe(200);
    expect((await q('SELECT COUNT(*)::int n FROM expense_payments'))[0].n).toBe(0);
    const trash = (await A.finance.get('/api/corbeille')).body;
    expect(trash[0]).toMatchObject({ entity: 'expenses', entity_id: expId, restored_at: null });
    expect((await q<any>(`SELECT action FROM audit_log WHERE entity='expenses' AND action='delete'`)).length).toBe(1);
    const r = await A.finance.post(`/api/corbeille/${trash[0].id}/restore`);
    expect(r.status).toBe(200);
    expect(await dump('SELECT * FROM expenses WHERE id=$1', [expId])).toEqual(before.e);
    expect(await dump('SELECT * FROM expense_payments WHERE expense_id=$1', [expId])).toEqual(before.p);
    expect((await A.finance.post(`/api/corbeille/${trash[0].id}/restore`)).status).toBe(409);   // déjà restauré
  });

  it('élément encore utilisé : suppression refusée et utilisateurs nommés (catégorie utilisée par une dépense)', async () => {
    const imp = (await A.admin.get(`/api/deletion/categories/${cat['depense:DEP']}`)).body;
    expect(imp.allowed).toBe(false); expect(imp.blockers[0]).toMatchObject({ table: 'expenses', count: 1 });
    expect(imp.message).toMatch(/1 dépense/);
    expect((await A.admin.delete(`/api/deletion/categories/${cat['depense:DEP']}`).send({})).status).toBe(409);
  });

  it('opération validée : motif obligatoire et habilitation ; période clôturée : refus', async () => {
    await A.admin.post(`/api/expenses/${expId}/validate`);
    expect((await A.finance.get(`/api/deletion/expenses/${expId}`)).body.allowed).toBe(false);   // finance n'a pas validated.edit
    const imp = (await A.admin.get(`/api/deletion/expenses/${expId}`)).body;
    expect(imp).toMatchObject({ allowed: true, requires_reason: true });
    expect((await A.admin.delete(`/api/deletion/expenses/${expId}`).send({ reason: '' })).status).toBe(400);
    await A.admin.put('/api/periods/2026-08-01').send({ status: 'cloturee' });
    const closed = await A.admin.delete(`/api/deletion/expenses/${expId}`).send({ reason: 'Doublon de saisie' });
    expect(closed.status).toBe(423); expect(closed.body.error).toMatch(/clôturée/);
    await A.admin.put('/api/periods/2026-08-01').send({ status: 'ouverte', reason: 'Correction d’un doublon' });
    expect((await A.admin.delete(`/api/deletion/expenses/${expId}`).send({ reason: 'Doublon de saisie' })).status).toBe(200);
    expect((await q<any>(`SELECT reason FROM deleted_records WHERE entity='expenses' ORDER BY id DESC LIMIT 1`))[0].reason).toBe('Doublon de saisie');
  });

  it('permissions et cloisonnement : l’auditeur ne supprime rien ; un autre club ne voit rien', async () => {
    const p = (await A.sport.post('/api/players').send({ full_name: 'Joueur Test', team_id: team, active: true })).body.id;
    expect((await A.auditeur.delete(`/api/deletion/players/${p}`).send({})).status).toBe(403);
    expect((await A.finance.delete(`/api/deletion/players/${p}`).send({})).status).toBe(403);
    expect((await A.other.get(`/api/deletion/players/${p}`)).status).toBe(404);
    expect((await A.sport.get('/api/deletion/inconnu/1')).status).toBe(404);
    expect((await A.sport.get('/api/corbeille')).body.every((r: any) => r.entity !== 'expenses')).toBe(true);   // corbeille filtrée par droits
  });

  it('match avec composition et événements : supprimé avec ; restauré à l’identique ; points recalculés (3/1/0)', async () => {
    const pl = (await A.sport.post('/api/players').send({ full_name: 'Buteur Test', team_id: team, active: true })).body.id;
    const m1 = (await A.sport.post('/api/matches').send({ competition_id: comp, match_date: '2026-09-06', opponent: 'Adversaire A', home: true, goals_for: 2, goals_against: 0 })).body.id;
    await A.sport.post('/api/matches').send({ competition_id: comp, match_date: '2026-09-13', opponent: 'Adversaire B', home: false, goals_for: 1, goals_against: 1 });
    await A.sport.post('/api/matches').send({ competition_id: comp, match_date: '2026-09-20', opponent: 'Adversaire C', home: true, goals_for: 0, goals_against: 1 });
    expect((await A.sport.put(`/api/matches/${m1}/appearances`).send({ rows: [{ player_id: pl, minutes: 90, starter: true }], complete: true })).status).toBe(200);
    const pts = async () => (await A.sport.get(`/api/kpis?season_id=${season}&month=2026-09-01`)).body.sport.mensuel;
    expect(await pts()).toMatchObject({ matchs: 3, victoires: 1, nuls: 1, defaites: 1, points: 4 });
    const snap = await dump('SELECT * FROM appearances WHERE match_id=$1', [m1]);
    const imp = (await A.sport.get(`/api/deletion/matches/${m1}`)).body;
    expect(imp.with).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'appearances', count: 1 })]));
    const del = await A.sport.delete(`/api/deletion/matches/${m1}`).send({ reason: 'Saisi deux fois' });
    expect(del.status).toBe(200);
    expect(await pts()).toMatchObject({ matchs: 2, points: 1 });
    // le joueur ayant joué : refus sans confirmation par la route dédiée, rien d'autre ne bloque après la suppression du match
    expect((await A.sport.delete(`/api/players/${pl}`).send({})).status).toBe(200);
    await A.sport.post(`/api/corbeille/${(await q<any>(`SELECT id FROM deleted_records WHERE entity='players' ORDER BY id DESC LIMIT 1`))[0].id}/restore`);
    await A.sport.post(`/api/corbeille/${del.body.trash_id}/restore`);
    expect(await dump('SELECT * FROM appearances WHERE match_id=$1', [m1])).toEqual(snap);
    expect(await pts()).toMatchObject({ matchs: 3, points: 4 });
  });

  it('restauration impossible si un élément identique a été recréé ; vidage définitif', async () => {
    const t = (await A.finance.post('/api/third-parties').send({ name: 'Fournisseur Unique', type: 'fournisseur' })).body;
    expect(t.id).toBeTruthy();
    const d = await A.finance.delete(`/api/deletion/third_parties/${t.id}`).send({});
    await A.finance.post('/api/third-parties').send({ name: 'Fournisseur Unique', type: 'fournisseur' });
    const r = await A.finance.post(`/api/corbeille/${d.body.trash_id}/restore`);
    expect(r.status).toBe(409); expect(r.body.error).toMatch(/identique/);
    expect((await A.finance.delete(`/api/corbeille/${d.body.trash_id}`)).status).toBe(403);        // vidage réservé à l'administration
    expect((await A.admin.delete(`/api/corbeille/${d.body.trash_id}`)).status).toBe(200);
    expect((await q('SELECT COUNT(*)::int n FROM deleted_records WHERE id=$1', [d.body.trash_id]))[0].n).toBe(0);
  });
  it('points : 2 victoires = 6 points ; recalcul à l’ajout, à la modification et à la suppression ; doublon refusé', async () => {
    const s2 = (await A.admin.post('/api/seasons').send({ label: '2027-2028', start_date: '2027-07-01', end_date: '2028-06-30', status: 'ouverte' })).body.id;
    const c2 = (await A.admin.post('/api/competitions').send({ season_id: s2, team_id: team, name: 'Championnat 2027', type: 'championnat', match_duration: 90 })).body.id;
    const pts = async () => (await A.sport.get(`/api/kpis?season_id=${s2}&month=2027-10-01`)).body.sport.cumul;
    const a = (await A.sport.post('/api/matches').send({ competition_id: c2, match_date: '2027-10-03', opponent: 'CASS', home: true, goals_for: 1, goals_against: 0 })).body.id;
    await A.sport.post('/api/matches').send({ competition_id: c2, match_date: '2027-10-10', opponent: 'ARSB', home: false, goals_for: 2, goals_against: 1 });
    expect(await pts()).toMatchObject({ matchs: 2, victoires: 2, nuls: 0, defaites: 0, points: 6 });
    // même match saisi une seconde fois : refusé (il serait compté deux fois)
    const dup = await A.sport.post('/api/matches').send({ competition_id: c2, match_date: '2027-10-03', opponent: 'cass', home: true, goals_for: 1, goals_against: 0 });
    expect(dup.status).toBe(409); expect(dup.body.details.code).toBe('doublon');
    expect((await pts()).matchs).toBe(2);
    // modification du score : victoire -> nul
    await A.sport.put(`/api/matches/${a}`).send({ competition_id: c2, match_date: '2027-10-03', opponent: 'CASS', home: true, goals_for: 1, goals_against: 1 });
    expect(await pts()).toMatchObject({ victoires: 1, nuls: 1, points: 4 });
    const list = (await A.sport.get(`/api/matches?season_id=${s2}`)).body;
    expect(list.map((m: any) => [m.result, m.points]).sort()).toEqual([['N', 1], ['V', 3]]);
    // suppression
    await A.sport.delete(`/api/deletion/matches/${a}`).send({});
    expect(await pts()).toMatchObject({ matchs: 1, points: 3 });
  });
});
