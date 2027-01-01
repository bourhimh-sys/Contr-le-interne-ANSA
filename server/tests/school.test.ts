// École de loisirs : inscriptions, échéancier, paiements et reçus, synchronisation avec le contrôle de gestion,
// stock et tenues, tableau de bord, droits par rôle. Données fictives de test.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { todayCasablanca } from '../src/lib/kpi-core.js';
import { plannedCharges } from '../src/lib/school.js';

const app = createApp(); const PW = 'MotDePasse2026';
type Agent = ReturnType<typeof request.agent>;
const A: Record<string, Agent> = {};
let season: number, famId: number, childId: number, enrId: number;
const today = todayCasablanca();
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const sum = (rows: any[], k: string) => rows.reduce((s, r) => s + Number(r[k]), 0);

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club École Test', level: 'amateur', admin_email: 'admin@e.test', admin_name: 'Admin', admin_password: PW });
  A.admin = await login('admin@e.test');
  for (const role of ['responsable_ecole', 'tresorier', 'educateur', 'equipements', 'sport']) {
    expect((await A.admin.post('/api/users').send({ email: `${role}@e.test`, full_name: role, role, password: PW })).status).toBe(201);
    A[role] = await login(`${role}@e.test`);
  }
  season = (await A.admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30', status: 'ouverte' })).body.id;
});
afterAll(async () => { await pool.end(); });

describe('Paramétrage', () => {
  it('avant initialisation : message explicite ; initialisation idempotente (département, catégories, frais, caisse)', async () => {
    expect((await A.responsable_ecole.post('/api/school/children').send({ last_name: 'X', first_name: 'Y', birth_date: '2016-01-01', season_id: season, enrolled_on: '2026-09-01', family: { name: 'Famille Test', guardian1_name: 'Parent Test', guardian1_role: 'père' } })).status).toBe(409);
    expect((await A.responsable_ecole.post('/api/school/setup').send({ start_date: '2026-09-01' })).status).toBe(403);
    const r = await A.admin.post('/api/school/setup').send({ start_date: '2026-09-01' });
    expect(r.status).toBe(200); expect(r.body.created.length).toBeGreaterThan(10);
    expect((await A.admin.post('/api/school/setup').send({ start_date: '2026-09-01' })).body.created).toEqual([]);
    const s = (await A.responsable_ecole.get('/api/school/settings')).body;
    expect(s.fees.map((f: any) => [f.code, f.amount_cents])).toEqual([['inscription', 30000], ['assurance', 10000], ['licence', 60000], ['cotisation', 25000], ['tenue', 20000]]);
    expect(s.categories.map((c: any) => c.name)).toEqual(Array.from({ length: 8 }, (_, i) => `École – nés en ${2014 + i}`));
    expect(s.settings.schedule).toHaveLength(3); expect(s.settings.season_months).toEqual([9, 12, 3, 6]);
  });
  it('échéancier : frais séparés, licence par trimestre de saison, cotisation le 5 de chaque mois', () => {
    const fees: any = [{ id: 1, code: 'inscription', label: 'Inscription', amount_cents: 30000, periodicity: 'saison', mandatory: true, active: true },
      { id: 2, code: 'licence', label: 'Licence', amount_cents: 60000, periodicity: 'trimestre', mandatory: true, active: true },
      { id: 3, code: 'cotisation', label: 'Cotisation', amount_cents: 25000, periodicity: 'mois', mandatory: true, active: true },
      { id: 4, code: 'tenue', label: 'Tenue', amount_cents: 20000, periodicity: 'unique', mandatory: false, active: true }];
    const p = plannedCharges('2026-11-20', '2027-06-30', { start_date: '2026-11-01', monthly_due_day: 5, season_months: [11, 2, 5, 8] }, fees);
    expect(p.filter((x) => x.fee.code === 'tenue')).toEqual([]);                                     // tenue facultative
    expect(p.filter((x) => x.fee.code === 'licence').map((x) => x.due_date)).toEqual(['2026-11-20', '2027-02-01', '2027-05-01']);
    const cot = p.filter((x) => x.fee.code === 'cotisation');
    expect(cot).toHaveLength(8); expect(cot[0].due_date).toBe('2026-11-20'); expect(cot[1].due_date).toBe('2026-12-05');
  });
});

describe('Inscriptions et paiements', () => {
  it('inscription : fiche famille + enfant + dossier + échéancier ; chaque échéance = une recette du club (département École)', async () => {
    const r = await A.responsable_ecole.post('/api/school/children').send({ last_name: 'Alaoui', first_name: 'Yanis', birth_date: '2016-05-12', season_id: season, enrolled_on: '2026-09-01', with_tenue: true,
      family: { name: 'Famille Alaoui', guardian1_name: 'Karim Alaoui', guardian1_role: 'père', guardian1_phone: '0600000000', consent_data_at: '2026-09-01' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    childId = r.body.child.id; enrId = r.body.enrollment_id; famId = r.body.child.family_id;
    expect(r.body.child.code).toBe('ENF-2026-0001');
    const ch = await q<any>('SELECT ch.*, r.data_origin, r.planned_cents, r.due_cents, r.department_id, d.name dep FROM school_charges ch JOIN revenues r ON r.id=ch.revenue_id JOIN departments d ON d.id=r.department_id WHERE ch.enrollment_id=$1', [enrId]);
    expect(ch.length).toBe(r.body.charges);
    expect(ch.every((c) => c.data_origin === 'ecole' && c.dep === 'École de loisirs')).toBe(true);
    for (const c of ch) expect(c.status).toBe(c.due_date <= today ? 'facturee' : 'prevue');
    for (const c of ch) expect(c.due_cents).toBe(c.status === 'facturee' ? Number(c.amount_cents) : null);   // prévue : pas encore facturée
    const docs = await q('SELECT doc_type, status FROM school_documents WHERE enrollment_id=$1', [enrId]);
    expect(docs).toHaveLength(5);
    // contrôles
    expect((await A.responsable_ecole.post('/api/school/children').send({ last_name: 'Grand', first_name: 'Frère', birth_date: '2012-01-01', season_id: season, enrolled_on: '2026-09-01', family_id: famId })).status).toBe(400);
    expect((await A.responsable_ecole.post('/api/school/children').send({ last_name: 'alaoui', first_name: 'yanis', birth_date: '2016-05-12', season_id: season, enrolled_on: '2026-09-01', family_id: famId })).status).toBe(409);
    // deuxième enfant de la même famille
    expect((await A.responsable_ecole.post('/api/school/children').send({ last_name: 'Alaoui', first_name: 'Sara', birth_date: '2019-02-02', season_id: season, enrolled_on: '2026-09-01', family_id: famId })).status).toBe(201);
    expect((await A.responsable_ecole.get(`/api/school/families/${famId}`)).body.children).toHaveLength(2);
  });

  it('paiement : reçu numéroté, affectation aux plus anciennes échéances, encaissements du club sans double comptage', async () => {
    const before = (await A.tresorier.get('/api/school/unpaid')).body.find((f: any) => f.family_id === famId).total_cents;
    const p1 = await A.tresorier.post('/api/school/payments').send({ family_id: famId, paid_on: today, amount_cents: 100000, method: 'Espèces' });
    expect(p1.status, JSON.stringify(p1.body)).toBe(201); expect(p1.body.receipt_no).toBe(`REC-ECO-${today.slice(0, 4)}-00001`);
    const p2 = await A.tresorier.post('/api/school/payments').send({ family_id: famId, paid_on: today, amount_cents: 5000, method: 'Virement', reference: 'VIR-1' });
    expect(p2.body.receipt_no).toBe(`REC-ECO-${today.slice(0, 4)}-00002`);
    // encaissements du club = paiements de l'école (une ligne par affectation)
    const rr = await q<any>(`SELECT COALESCE(SUM(rr.amount_cents),0)::bigint s FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE r.data_origin='ecole'`);
    expect(Number(rr[0].s)).toBe(105000);
    const after = (await A.tresorier.get('/api/school/unpaid')).body.find((f: any) => f.family_id === famId)?.total_cents ?? 0;
    expect(before - after).toBe(105000);
    // mode non configuré, dépassement du total dû
    expect((await A.tresorier.post('/api/school/payments').send({ family_id: famId, paid_on: today, amount_cents: 100, method: 'Bitcoin' })).status).toBe(400);
    expect((await A.tresorier.post('/api/school/payments').send({ family_id: famId, paid_on: today, amount_cents: 999999999, method: 'Espèces' })).status).toBe(400);
    // reçu PDF
    const pdf = await A.tresorier.get(`/api/school/payments/${p1.body.id}/receipt`);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('paiement d’avance : l’échéance future devient facturée ; jamais d’encaissement sans paiement', async () => {
    const fut = (await A.tresorier.get(`/api/school/charges?family_id=${famId}&status=prevue`)).body[0];
    expect(fut).toBeTruthy();
    const r = await A.tresorier.post('/api/school/payments').send({ family_id: famId, paid_on: today, amount_cents: Number(fut.net_cents), method: 'Espèces', allocations: [{ charge_id: fut.id, amount_cents: Number(fut.net_cents) }] });
    expect(r.status).toBe(201);
    const c = (await q<any>('SELECT ch.status, r.due_cents FROM school_charges ch JOIN revenues r ON r.id=ch.revenue_id WHERE ch.id=$1', [fut.id]))[0];
    expect(c).toMatchObject({ status: 'facturee', due_cents: Number(fut.net_cents) });
    const unpaidPrevue = await q<any>(`SELECT COUNT(*)::int n FROM school_charges ch JOIN revenue_receipts rr ON rr.revenue_id=ch.revenue_id WHERE ch.status='prevue'`);
    expect(unpaidPrevue[0].n).toBe(0);
  });

  it('remise exceptionnelle : motif et validation du responsable ; recette du club alignée', async () => {
    const ch = (await A.tresorier.get(`/api/school/charges?family_id=${famId}&fee_code=cotisation&status=prevue`)).body.at(-1);
    expect((await A.tresorier.put(`/api/school/charges/${ch.id}/discount`).send({ discount_cents: 5000, reason: 'Situation familiale' })).status).toBe(403);
    expect((await A.responsable_ecole.put(`/api/school/charges/${ch.id}/discount`).send({ discount_cents: 5000, reason: '' })).status).toBe(400);
    expect((await A.responsable_ecole.put(`/api/school/charges/${ch.id}/discount`).send({ discount_cents: 5000, reason: 'Situation familiale' })).status).toBe(200);
    expect((await q<any>('SELECT r.planned_cents FROM school_charges ch JOIN revenues r ON r.id=ch.revenue_id WHERE ch.id=$1', [ch.id]))[0].planned_cents).toBe(20000);
  });

  it('les recettes de l’école ne se modifient pas depuis les écrans financiers généraux', async () => {
    const rev = (await q<any>(`SELECT id FROM revenues WHERE data_origin='ecole' LIMIT 1`))[0].id;
    expect((await A.admin.put(`/api/revenues/${rev}`).send({ op_date: today, category_id: 1, due_cents: 1 })).status).toBe(409);
    expect((await A.admin.post(`/api/revenues/${rev}/cancel`).send({ reason: 'test test' })).status).toBe(409);
    expect((await A.admin.delete(`/api/deletion/revenues/${rev}`).send({})).status).toBe(409);
  });

  it('annulation d’un reçu : encaissements retirés, numéro jamais réutilisé', async () => {
    const pays = (await A.tresorier.get(`/api/school/payments?family_id=${famId}`)).body;
    const p2 = pays.find((p: any) => p.receipt_no.endsWith('00002'));
    expect((await A.tresorier.post(`/api/school/payments/${p2.id}/cancel`).send({ reason: 'Erreur de saisie' })).status).toBe(403);
    expect((await A.responsable_ecole.post(`/api/school/payments/${p2.id}/cancel`).send({ reason: 'Erreur de saisie' })).status).toBe(200);
    const rr = await q<any>(`SELECT COALESCE(SUM(rr.amount_cents),0)::bigint s FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE r.data_origin='ecole'`);
    const live = await q<any>(`SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM school_payments WHERE cancelled_at IS NULL`);
    expect(rr[0].s).toBe(live[0].s);
    const p4 = await A.tresorier.post('/api/school/payments').send({ family_id: famId, paid_on: today, amount_cents: 1000, method: 'Espèces' });
    expect(p4.body.receipt_no).toBe(`REC-ECO-${today.slice(0, 4)}-00004`);
  });
});

describe('Équipements', () => {
  let item: number;
  it('achat : entrée en stock et une seule dépense du département École', async () => {
    item = (await A.equipements.post('/api/school/items').send({ reference: 'TEN-01', designation: 'Tenue complète', kind: 'tenue', size: '8 ans', sale_price_cents: 20000 })).body.id;
    const r = await A.equipements.post('/api/school/stock/purchase').send({ item_id: item, quantity: 2, unit_cost_cents: 9000, move_date: today, supplier: 'Fournisseur fictif' });
    expect(r.status).toBe(201);
    const ex = await q<any>(`SELECT e.invoiced_cents, d.name FROM expenses e JOIN departments d ON d.id=e.department_id WHERE e.data_origin='ecole'`);
    expect(ex).toEqual([{ invoiced_cents: 18000, name: 'École de loisirs' }]);
    expect((await A.equipements.get('/api/school/items')).body[0]).toMatchObject({ stock: 2, stock_value_cents: 18000 });
  });
  it('remise de la tenue : rattachée à l’échéance existante, jamais refacturée ; deuxième remise bloquée ; rupture signalée', async () => {
    const n0 = (await q<any>('SELECT COUNT(*)::int n FROM school_charges'))[0].n;
    const r = await A.equipements.post('/api/school/stock/issue').send({ item_id: item, enrollment_id: enrId, move_date: today });
    expect(r.status).toBe(201); expect(r.body.charge_id).toBeTruthy();
    expect((await q<any>('SELECT COUNT(*)::int n FROM school_charges'))[0].n).toBe(n0);                // pas de nouvelle échéance
    const again = await A.equipements.post('/api/school/stock/issue').send({ item_id: item, enrollment_id: enrId, move_date: today });
    expect(again.status).toBe(409); expect(again.body.details.code).toBe('deja_remise');
    expect((await A.equipements.post('/api/school/stock/issue').send({ item_id: item, enrollment_id: enrId, move_date: today, second: true, reason: 'Taille trop petite' })).status).toBe(201);
    expect((await q<any>('SELECT COUNT(*)::int n FROM school_charges'))[0].n).toBe(n0);                // seconde tenue non facturée sans demande
    const out = await A.equipements.post('/api/school/stock/issue').send({ item_id: item, enrollment_id: enrId, move_date: today, second: true });
    expect(out.status).toBe(409); expect(out.body.error).toMatch(/Rupture/);
  });
});

describe('Tableau de bord, droits et suppression', () => {
  it('tableau de bord : prévu ≥ facturé ≥ encaissé ; impayés ; résultat = facturé − dépenses', async () => {
    const d = (await A.responsable_ecole.get(`/api/school/dashboard?season_id=${season}&from=2026-07-01&to=2027-06-30`)).body;
    expect(d.counts).toMatchObject({ inscrits: 2, familles: 1 });
    const f = d.finance;
    expect(f.prevu_cents).toBeGreaterThanOrEqual(f.facture_cents);
    const charges = await q<any>(`SELECT ch.*, (SELECT COALESCE(SUM(a.amount_cents),0) FROM school_payment_allocations a JOIN school_payments p ON p.id=a.payment_id WHERE a.charge_id=ch.id AND p.cancelled_at IS NULL) paid FROM school_charges ch WHERE ch.status='facturee'`);
    const facture = sum(charges.map((c) => ({ v: Number(c.amount_cents) - Number(c.discount_cents) })), 'v');
    expect(f.facture_cents).toBe(facture);
    expect(f.impayes_cents).toBe(facture - sum(charges, 'paid'));
    expect(f.depenses_cents).toBe(18000); expect(f.resultat_cents).toBe(facture - 18000);
    expect(f.stock_value_cents).toBe(0);
    // éducateur : pas de finances
    expect((await A.educateur.get(`/api/school/dashboard?season_id=${season}`)).body.finance).toBeUndefined();
  });
  it('données manquantes plutôt que zéro', async () => {
    const d = (await A.responsable_ecole.get('/api/school/dashboard?from=2030-01-01&to=2030-01-31')).body;
    expect(d.finance.facture_cents).toBeNull(); expect(d.finance.taux_recouvrement).toBeNull(); expect(d.presence).toBeNull();
  });
  it('éducateur : enfants et présences sans coordonnées ni finances ; responsable des équipements : stock seulement', async () => {
    const list = (await A.educateur.get('/api/school/children')).body;
    expect(list[0]).toHaveProperty('category_name'); expect(list[0]).not.toHaveProperty('guardian1_phone'); expect(list[0]).not.toHaveProperty('reste_du_cents'); expect(list[0]).not.toHaveProperty('birth_date');
    expect((await A.educateur.get('/api/school/families')).status).toBe(403);
    expect((await A.educateur.get('/api/school/charges')).status).toBe(403);
    expect((await A.educateur.get('/api/expenses')).status).toBe(403);
    expect((await A.equipements.get('/api/school/payments')).status).toBe(403);
    expect((await A.sport.get('/api/school/children')).status).toBe(403);
    // certificat médical : annotation réservée
    const doc = (await q<any>(`SELECT id FROM school_documents WHERE enrollment_id=$1 AND doc_type='certificat_medical'`, [enrId]))[0].id;
    expect((await A.admin.put(`/api/school/documents/${doc}`).send({ status: 'recu', expires_on: '2027-09-01', medical_note: 'Asthme léger (fictif)' })).status).toBe(200);
    const asTres = (await A.tresorier.get(`/api/school/children/${childId}`)).body.documents.find((x: any) => x.doc_type === 'certificat_medical');
    expect(asTres.status).toBe('recu'); expect(asTres).not.toHaveProperty('medical_note');
    expect((await A.responsable_ecole.get(`/api/school/children/${childId}`)).body.documents.find((x: any) => x.doc_type === 'certificat_medical').medical_note).toMatch(/Asthme/);
  });
  it('dossiers incomplets signalés ; export des données d’une famille', async () => {
    const a = (await A.responsable_ecole.get('/api/school/alerts')).body;
    expect(a.incomplete.length).toBe(2);
    const ex = await A.responsable_ecole.get(`/api/school/families/${famId}/export`);
    expect(ex.body.enfants).toHaveLength(2); expect(ex.body.echeances.length).toBeGreaterThan(0);
  });
  it('suppression : refusée si des paiements existent ; sinon l’enfant, sa fiche joueur et ses recettes non payées partent à la corbeille', async () => {
    expect((await A.responsable_ecole.delete(`/api/school/children/${childId}`).send({})).status).toBe(409);
    const nr = await A.responsable_ecole.post('/api/school/children').send({ last_name: 'Bennani', first_name: 'Adam', birth_date: '2018-03-03', season_id: season, enrolled_on: '2026-09-01',
      family: { name: 'Famille Bennani', guardian1_name: 'Mère Bennani', guardian1_role: 'mère' } });
    const sara = (await q<any>('SELECT id, player_id FROM school_children WHERE id=$1', [nr.body.child.id]))[0];
    const revs = (await q<any>(`SELECT ch.revenue_id FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id WHERE e.child_id=$1`, [sara.id])).map((x) => x.revenue_id);
    const r = await A.responsable_ecole.delete(`/api/school/children/${sara.id}`).send({ reason: 'Inscription annulée par la famille' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM revenues WHERE id = ANY($1::int[])', [revs]))[0].n).toBe(0);
    expect((await q<any>('SELECT COUNT(*)::int n FROM players WHERE id=$1', [sara.player_id]))[0].n).toBe(0);
    expect((await A.admin.post(`/api/corbeille/${r.body.trash_id}/restore`)).status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM revenues WHERE id = ANY($1::int[])', [revs]))[0].n).toBe(revs.length);
  });
  it('entraînements : planification selon les horaires (mercredi, samedi, dimanche), sans doublon', async () => {
    const r1 = await A.responsable_ecole.post('/api/school/sessions/plan').send({ from: '2026-11-02', to: '2026-11-08' });
    expect(r1.body.created).toBe(3 * 8);                                                   // 3 créneaux × 8 catégories
    expect((await A.responsable_ecole.post('/api/school/sessions/plan').send({ from: '2026-11-02', to: '2026-11-08' })).body.created).toBe(0);
  });
});
