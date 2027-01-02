// Accès des stagiaires, droits personnalisés par utilisateur et limitation à un département (contrôlés par le serveur).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';

const app = createApp(); const PW = 'MotDePasse2026';
type Agent = ReturnType<typeof request.agent>;
const A: Record<string, Agent> = {};
const dep: Record<string, number> = {}; const cat: Record<string, number> = {};
let season: number, first: number, femin: number, u19: number, compFirst: number, compFem: number;
const login = async (email: string, expected = 200) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(expected); return a; };
const user = async (email: string, role: string, extra: any = {}) => { const r = await A.admin.post('/api/users').send({ email, full_name: email.split('@')[0], role, password: PW, ...extra }); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.id; };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  const c = await createClubWithAdmin({ club_name: 'Club Droits', level: 'amateur', admin_email: 'admin@d.test', admin_name: 'Admin', admin_password: PW });
  A.admin = await login('admin@d.test');
  for (const d of await q<any>('SELECT id, name FROM departments WHERE club_id=$1', [c.club.id])) dep[d.name] = d.id;
  for (const k of await q<any>('SELECT id, code, kind FROM categories WHERE club_id=$1', [c.club.id])) cat[`${k.kind}:${k.code}`] = k.id;
  season = (await A.admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30', status: 'ouverte' })).body.id;
  first = (await q<any>('SELECT id FROM teams WHERE club_id=$1', [c.club.id]))[0].id;
  await A.admin.put(`/api/teams/${first}`).send({ department_id: dep['Équipe première'] });
  const fd = (await A.admin.post('/api/departments').send({ name: 'Féminines' })).body.id; dep['Féminines'] = fd;
  femin = (await A.admin.post('/api/teams').send({ name: 'Féminines', department_id: fd })).body.id;
  u19 = (await A.admin.post('/api/youth-categories').send({ name: 'U19', department_id: dep['Formation'] })).body.id;
  compFirst = (await A.admin.post('/api/competitions').send({ season_id: season, team_id: first, name: 'Championnat', type: 'championnat' })).body.id;
  compFem = (await A.admin.post('/api/competitions').send({ season_id: season, team_id: femin, name: 'Championnat féminin', type: 'championnat' })).body.id;
  await A.admin.post('/api/matches').send({ competition_id: compFirst, match_date: '2026-10-04', opponent: 'Équipe A', home: true, goals_for: 2, goals_against: 0 });
  await A.admin.post('/api/matches').send({ competition_id: compFem, match_date: '2026-10-05', opponent: 'Équipe F', home: true, goals_for: 1, goals_against: 1 });
  await A.admin.post('/api/players').send({ full_name: 'Joueur Senior', team_id: first, active: true });
  await A.admin.post('/api/players').send({ full_name: 'Joueuse Féminine', team_id: femin, active: true });
  await A.admin.post('/api/players').send({ full_name: 'Jeune U19', youth_category_id: u19, active: true });
  for (const [d, amount] of [['Formation', 10000], ['Équipe première', 50000]] as const)
    await A.admin.post('/api/expenses').send({ category_id: cat['depense:DEP'], department_id: dep[d], commitment_date: '2026-10-02', committed_cents: amount });
});
afterAll(async () => { await pool.end(); });

describe('Stagiaires et droits personnalisés', () => {
  it('stagiaire : consultation des activités, sans finances, sans données médicales, sans modification', async () => {
    await user('stagiaire@d.test', 'stagiaire');
    A.st = await login('stagiaire@d.test');
    const me = (await A.st.get('/api/auth/me')).body;
    expect(me.role_label).toMatch(/Stagiaire/); expect(me.permissions).toContain('sport.read'); expect(me.permissions).not.toContain('finance.read');
    expect((await A.st.get('/api/players')).status).toBe(200);
    expect((await A.st.post('/api/players').send({ full_name: 'X Y', active: true })).status).toBe(403);
    expect((await A.st.get('/api/expenses')).status).toBe(403);
    expect((await A.st.get('/api/audit')).status).toBe(403);
    expect((await A.st.get('/api/availability')).body.every((x: any) => x.medical_note === null)).toBe(true);
  });

  it('droits ajustés par l’administrateur : un droit ajouté au stagiaire est appliqué, un droit retiré est refusé', async () => {
    const id = (await q<any>(`SELECT id FROM users WHERE email='stagiaire@d.test'`))[0].id;
    expect((await A.admin.put(`/api/users/${id}`).send({ permissions: ['dashboard.read', 'sport.read', 'sport.write'] })).status).toBe(200);
    expect((await A.st.post('/api/matches').send({ competition_id: compFirst, match_date: '2026-10-11', opponent: 'Équipe B', home: false, goals_for: 0, goals_against: 1 })).status).toBe(201);
    expect((await A.st.get('/api/sessions')).status).toBe(403);                       // youth.read retiré
    // jamais de gestion des utilisateurs ou des paramètres hors rôle administrateur
    expect((await A.admin.put(`/api/users/${id}`).send({ permissions: ['users.manage'] })).status).toBe(400);
  });

  it('fin d’accès : un stagiaire dont le stage est terminé ne peut plus se connecter, sa session est coupée', async () => {
    const id = (await q<any>(`SELECT id FROM users WHERE email='stagiaire@d.test'`))[0].id;
    await A.admin.put(`/api/users/${id}`).send({ access_until: '2026-01-31' });
    expect((await A.st.get('/api/players')).status).toBe(401);
    const r = await request(app).post('/api/auth/login').send({ email: 'stagiaire@d.test', password: PW });
    expect(r.status).toBe(403); expect(r.body.error).toMatch(/Accès expiré/);
  });
});

describe('Accès limité à un département', () => {
  it('finances : seules les opérations du département sont visibles et modifiables ; trésorerie fermée', async () => {
    await user('fin.formation@d.test', 'finance', { department_ids: [dep['Formation']] });
    A.ff = await login('fin.formation@d.test');
    const me = (await A.ff.get('/api/auth/me')).body;
    expect(me.restricted).toBe(true); expect(me.departments.map((d: any) => d.name)).toEqual(['Formation']);
    const list = (await A.ff.get('/api/expenses')).body;
    expect(list.map((e: any) => e.department_name)).toEqual(['Formation']);
    const other = (await q<any>('SELECT id FROM expenses WHERE department_id=$1', [dep['Équipe première']]))[0].id;
    expect((await A.ff.get(`/api/expenses/${other}`)).status).toBe(404);
    expect((await A.ff.put(`/api/expenses/${other}`).send({ category_id: cat['depense:DEP'], department_id: dep['Formation'], commitment_date: '2026-10-02', committed_cents: 1 })).status).toBe(404);
    expect((await A.ff.post('/api/expenses').send({ category_id: cat['depense:DEP'], commitment_date: '2026-10-03', committed_cents: 100 })).status).toBe(403);
    expect((await A.ff.post('/api/expenses').send({ category_id: cat['depense:DEP'], department_id: dep['Équipe première'], commitment_date: '2026-10-03', committed_cents: 100 })).status).toBe(403);
    expect((await A.ff.post('/api/expenses').send({ category_id: cat['depense:DEP'], department_id: dep['Formation'], commitment_date: '2026-10-03', committed_cents: 100 })).status).toBe(201);
    expect((await A.ff.get('/api/treasury')).status).toBe(403);
    expect((await A.ff.get('/api/accounts')).status).toBe(403);
    expect((await A.ff.get('/api/departments')).body.map((d: any) => d.name)).toEqual(['Formation']);
    expect((await A.ff.delete(`/api/deletion/expenses/${other}`).send({})).status).toBe(403);
    // indicateurs calculés sur le département ; trésorerie du club masquée
    const k = (await A.ff.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).body;
    expect(k.items.find((i: any) => i.definition.code === 'F1').cumul.value).toBeNull();
    expect((await A.ff.get(`/api/kpis?season_id=${season}&month=2026-10-01&department_id=${dep['Équipe première']}`)).status).toBe(403);
    const d = (await A.ff.get(`/api/dashboard?season_id=${season}&month=2026-10-01`)).body;
    expect(d.alerts).toEqual([]);
    expect(d.by_category.reduce((s: number, x: any) => s + Number(x.comptabilise), 0)).toBe(0);   // aucune facture d'un autre département
  });

  it('sport : seules les équipes, matchs et joueurs du département ; création hors périmètre refusée', async () => {
    await user('sport.fem@d.test', 'sport', { department_ids: [dep['Féminines']] });
    A.sf = await login('sport.fem@d.test');
    expect((await A.sf.get('/api/teams')).body.map((t: any) => t.name)).toEqual(['Féminines']);
    expect((await A.sf.get(`/api/matches?season_id=${season}`)).body.map((m: any) => m.opponent)).toEqual(['Équipe F']);
    expect((await A.sf.get('/api/players')).body.map((p: any) => p.full_name)).toEqual(['Joueuse Féminine']);
    expect((await A.sf.post('/api/matches').send({ competition_id: compFirst, match_date: '2026-10-18', opponent: 'Zemamra', home: true })).status).toBe(403);
    expect((await A.sf.post('/api/matches').send({ competition_id: compFem, match_date: '2026-10-18', opponent: 'Zemamra', home: true, goals_for: 3, goals_against: 0 })).status).toBe(201);
    expect((await A.sf.post('/api/players').send({ full_name: 'Autre Senior', team_id: first, active: true })).status).toBe(403);
    const k = (await A.sf.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).body;
    expect(k.sport.cumul).toMatchObject({ equipe: 'Féminines', matchs: 2, victoires: 1, nuls: 1, points: 4 });
    const senior = (await q<any>(`SELECT id FROM players WHERE full_name='Joueur Senior'`))[0].id;
    expect((await A.sf.delete(`/api/deletion/players/${senior}`).send({})).status).toBe(403);
  });

  it('formation : catégories, séances et jeunes du département seulement', async () => {
    await user('form@d.test', 'formation', { department_ids: [dep['Formation']] });
    A.fo = await login('form@d.test');
    expect((await A.fo.get('/api/youth-categories')).body.map((c: any) => c.name)).toEqual(['U19']);
    expect((await A.fo.get('/api/players')).body.map((p: any) => p.full_name)).toEqual(['Jeune U19']);
    expect((await A.fo.post('/api/sessions').send({ youth_category_id: u19, session_date: '2026-10-06' })).status).toBe(201);
  });

  it('un administrateur n’est jamais limité', async () => {
    const id = (await q<any>(`SELECT id FROM users WHERE email='admin@d.test'`))[0].id;
    expect((await A.admin.put(`/api/users/${id}`).send({ department_ids: [dep['Formation']] })).status).toBe(200);
    expect((await A.admin.get('/api/expenses')).body.length).toBeGreaterThanOrEqual(3);
  });
});

describe('Suppression des utilisateurs', () => {
  it('sans saisie : supprimé (nom gardé au journal) ; avec saisies : retiré, nom conservé, adresse réutilisable', async () => {
    const vide = await user('vide@d.test', 'stagiaire');
    expect((await A.admin.delete(`/api/users/${vide}`).send({})).body).toMatchObject({ ok: true, mode: 'supprime' });
    expect((await q('SELECT COUNT(*)::int n FROM users WHERE id=$1', [vide]))[0].n).toBe(0);
    const st = (await q<any>(`SELECT id FROM users WHERE email='stagiaire@d.test'`))[0].id;
    expect((await A.admin.delete(`/api/users/${st}`).send({ reason: 'Fin de stage' })).body.mode).toBe('supprime');
    expect((await q<any>(`SELECT user_label FROM audit_log WHERE action='create' AND entity='matches' AND user_label LIKE 'stagiaire%'`)).length).toBeGreaterThan(0);
    const ff = (await q<any>(`SELECT id FROM users WHERE email='fin.formation@d.test'`))[0].id;
    expect((await A.admin.delete(`/api/users/${ff}`).send({})).body.mode).toBe('retire');
    expect((await A.admin.get('/api/users')).body.some((u: any) => u.id === ff)).toBe(false);
    expect((await A.admin.get('/api/users?deleted=1')).body.find((u: any) => u.id === ff).deleted_at).toBeTruthy();
    expect((await A.ff.get('/api/expenses')).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'fin.formation@d.test', password: PW })).status).toBe(401);
    expect((await q<any>('SELECT u.full_name FROM expenses e JOIN users u ON u.id=e.created_by WHERE u.id=$1', [ff]))[0].full_name).toBe('fin.formation');
    await user('fin.formation@d.test', 'finance');
  });
  it('ni son propre compte, ni par un non-administrateur', async () => {
    const me = (await q<any>(`SELECT id FROM users WHERE email='admin@d.test'`))[0].id;
    expect((await A.admin.delete(`/api/users/${me}`).send({})).status).toBe(400);
    expect((await A.sf.delete(`/api/users/${me}`).send({})).status).toBe(403);
  });
});

describe('Pièces jointes : l’administrateur ouvre tout, les autres selon leurs droits', () => {
  const open = async (who: string, id: number) => (await A[who].get(`/api/attachments/${id}`)).status; const put = async (who: string, name: string) => (await A[who].post('/api/attachments').attach('file', Buffer.from('%PDF-1.4 test'), { filename: name, contentType: 'application/pdf' })).body.id as number;
  const expense = (who: string, d: string, attachment_id: number) => A[who].post('/api/expenses').send({ category_id: cat['depense:DEP'], department_id: dep[d], commitment_date: '2026-10-03', committed_cents: 100, attachment_id });
  beforeAll(async () => { await user('fin@d.test', 'finance'); await user('sec@d.test', 'administratif'); await user('stg@d.test', 'stagiaire'); await user('spo@d.test', 'sport'); await user('depf@d.test', 'finance', { department_ids: [dep['Formation']] }); for (const k of ['fin', 'sec', 'stg', 'spo', 'depf']) A[k] = await login(`${k}@d.test`); });
  it('dépense : finances seulement, et dans le département de la personne', async () => {
    const a = await put('fin', 'facture.pdf'); expect([await open('fin', a), await open('sec', a), await open('admin', a)]).toEqual([200, 403, 200]);   // pas encore rattachée : son auteur et l'administrateur
    expect((await expense('fin', 'Équipe première', a)).status).toBe(201); expect(await Promise.all(['admin', 'fin', 'sec', 'stg', 'spo', 'depf'].map((w) => open(w, a)))).toEqual([200, 200, 200, 403, 403, 403]);
    const b = await put('fin', 'formation.pdf'); expect((await expense('fin', 'Formation', b)).status).toBe(201); expect(await open('depf', b)).toBe(200);
  });
  it('contrat et feuille de match : chacun selon son module', async () => {
    const c = await put('sec', 'contrat.pdf'); expect((await A.sec.post('/api/contracts').send({ type: 'joueur', title: 'Contrat test', direction: 'depense', start_date: '2026-10-01', total_cents: 100, attachment_id: c })).status).toBe(201); expect(await Promise.all(['admin', 'sec', 'spo', 'stg', 'depf'].map((w) => open(w, c)))).toEqual([200, 200, 200, 403, 403]);
    const m = await put('fin', 'feuille.pdf'); await q('UPDATE matches SET attachment_id=$1 WHERE competition_id=$2', [m, compFirst]); expect(await open('stg', m)).toBe(200); expect(await open('depf', m)).toBe(403);
  });
  it('pièce confidentielle : jamais par cette adresse, même rattachée ailleurs', async () => {
    const s = await put('fin', 'proces-verbal.pdf'); const d = (await q<any>(`SELECT column_name FROM information_schema.columns WHERE table_name='meeting_documents' AND is_nullable='NO' AND column_default IS NULL`)).map((x) => x.column_name); const v: Record<string, any> = { club_id: 1, title: 'PV', filename: 'pv.pdf', mime: 'application/pdf', file_sha256: 'x', method: 'texte', attachment_id: s, size: 1 }; const keys = [...new Set([...d, 'attachment_id'])];
    await q(`INSERT INTO meeting_documents(${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => v[k] ?? 'x')); expect(await open('fin', s)).toBe(403); expect((await expense('fin', 'Formation', s)).status).toBe(201); expect(await open('fin', s)).toBe(403); expect(await open('admin', s)).toBe(200);
  });
});
