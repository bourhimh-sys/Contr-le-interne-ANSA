// Tests d'intégration : API complète sur une base PostgreSQL de test réinitialisée.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { runAlerts } from '../src/lib/alerts.js';

const app = createApp();
const PW = 'MotDePasse2026';
type Agent = ReturnType<typeof request.agent>;
const agents: Record<string, Agent> = {};
let clubA: number; let clubB: number; let season: number;
const cat: Record<string, number> = {};
let bank: number;

async function login(email: string, password = PW) {
  const a = request.agent(app);
  const r = await a.post('/api/auth/login').send({ email, password });
  expect(r.status, `connexion ${email}`).toBe(200);
  return a;
}

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(false);
  const a = await createClubWithAdmin({ club_name: 'Club Test A', level: 'amateur', admin_email: 'admin@a.test', admin_name: 'Admin A', admin_password: PW });
  const b = await createClubWithAdmin({ club_name: 'Club Test B', level: 'amateur', admin_email: 'admin@b.test', admin_name: 'Admin B', admin_password: PW });
  clubA = a.club.id; clubB = b.club.id;
  agents.admin = await login('admin@a.test');
  agents.adminB = await login('admin@b.test');
  for (const c of await q('SELECT id, code, kind FROM categories WHERE club_id=$1', [clubA])) cat[`${c.kind}:${c.code}`] = c.id;
});
afterAll(async () => { await pool.end(); });

describe('1. Club, utilisateurs, authentification', () => {
  it("l'administrateur crée les utilisateurs de chaque rôle", async () => {
    for (const role of ['president', 'finance', 'sport', 'auditeur']) {
      const r = await agents.admin.post('/api/users').send({ email: `${role}@a.test`, full_name: `Test ${role}`, role, password: PW });
      expect(r.status).toBe(201);
      agents[role] = await login(`${role}@a.test`);
    }
    const me = await agents.finance.get('/api/auth/me');
    expect(me.body.user.role).toBe('finance'); expect(me.body.permissions).toContain('finance.write');
  });
  it('mot de passe stocké haché, jamais en clair', async () => {
    const u = await one<any>('SELECT password_hash FROM users WHERE email=$1', ['finance@a.test']);
    expect(u.password_hash).not.toContain(PW); expect(u.password_hash).toMatch(/^\$2[aby]\$/);
  });
  it('refuse un mot de passe faible et des identifiants erronés', async () => {
    expect((await agents.admin.post('/api/users').send({ email: 'x@a.test', full_name: 'X', role: 'auditeur', password: 'court' })).status).toBe(400);
    expect((await request(app).post('/api/auth/login').send({ email: 'finance@a.test', password: 'mauvais' })).status).toBe(401);
  });
  it('un administrateur peut créer un nouveau club isolé', async () => {
    const r = await agents.admin.post('/api/clubs').send({ club_name: 'Club Test C', level: 'professionnel', admin_email: 'admin@c.test', admin_name: 'Admin C', admin_password: PW });
    expect(r.status).toBe(201);
    const c = await login('admin@c.test');
    expect((await c.get('/api/auth/me')).body.club.name).toBe('Club Test C');
  });
  it('crée la saison et un compte bancaire', async () => {
    const s = await agents.admin.post('/api/seasons').send({ label: '2025-2026', start_date: '2025-07-01', end_date: '2026-06-30', status: 'ouverte' });
    expect(s.status).toBe(201); season = s.body.id;
    const b = await agents.finance.post('/api/accounts').send({ name: 'Banque test', type: 'banque', opening_date: '2025-07-01', opening_balance_cents: 100_000_00 });
    expect(b.status).toBe(201); bank = b.body.id;
  });
});

describe('2. Permissions côté serveur', () => {
  it('sans session : 401', async () => { expect((await request(app).get('/api/revenues')).status).toBe(401); });
  it('auditeur : lecture seule', async () => {
    expect((await agents.auditeur.get('/api/revenues')).status).toBe(200);
    expect((await agents.auditeur.post('/api/revenues').send({ op_date: '2025-08-01', category_id: cat['recette:SPON'], due_cents: 100, due_date: '2025-08-10' })).status).toBe(403);
    expect((await agents.auditeur.get('/api/audit')).status).toBe(200);
  });
  it('responsable sportif : pas d\'accès aux recettes ni aux utilisateurs', async () => {
    expect((await agents.sport.get('/api/revenues')).status).toBe(403);
    expect((await agents.sport.post('/api/users').send({})).status).toBe(403);
  });
  it('responsable financier : ne peut pas approuver un budget ni gérer les utilisateurs', async () => {
    expect((await agents.finance.post('/api/users').send({ email: 'z@a.test', full_name: 'Z', role: 'admin', password: PW })).status).toBe(403);
  });
  it('isolation entre clubs', async () => {
    const r = await agents.finance.post('/api/revenues').send({ op_date: '2025-08-01', category_id: cat['recette:BILL'], due_cents: 1000, due_date: '2025-08-01' });
    expect(r.status).toBe(201);
    expect((await agents.adminB.get(`/api/revenues/${r.body.id}`)).status).toBe(404);
    expect((await agents.adminB.post(`/api/revenues/${r.body.id}/cancel`).send({ reason: 'tentative' })).status).toBe(404);
    // Une catégorie d'un autre club est refusée
    expect((await agents.adminB.post('/api/revenues').send({ op_date: '2025-08-01', category_id: cat['recette:BILL'], due_cents: 1000, due_date: '2025-08-01' })).status).toBe(400);
    await agents.finance.post(`/api/revenues/${r.body.id}/cancel`).send({ reason: 'Ligne de test' });
  });
});

describe('3. Budget : saisie, validation, versions', () => {
  let budgetId: number; let v1: number;
  it('le responsable financier saisit un budget mensualisé', async () => {
    const b = await agents.finance.post('/api/budgets').send({ season_id: season, name: 'Budget général' });
    expect(b.status).toBe(201); budgetId = b.body.id; v1 = b.body.version_id;
    const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 6 + i, 1)).toISOString().slice(0, 10));
    const lines = months.flatMap((m) => [
      { category_id: cat['recette:SPON'], month: m, amount_cents: 100_000_00 },
      { category_id: cat['depense:SAL'], month: m, amount_cents: 60_000_00 },
      { category_id: cat['depense:DEP'], month: m, amount_cents: 10_000_00 },
    ]);
    expect((await agents.finance.put(`/api/budget-versions/${v1}/lines`).send({ lines })).status).toBe(200);
    expect((await agents.finance.put(`/api/budget-versions/${v1}/lines`).send({ lines: [{ category_id: cat['recette:SPON'], month: '2027-01-01', amount_cents: 1 }] })).status).toBe(400);
  });
  it('soumission puis approbation par le président uniquement', async () => {
    expect((await agents.finance.post(`/api/budget-versions/${v1}/submit`)).status).toBe(200);
    expect((await agents.finance.post(`/api/budget-versions/${v1}/approve`)).status).toBe(403);
    expect((await agents.president.post(`/api/budget-versions/${v1}/approve`)).status).toBe(200);
  });
  it('un budget approuvé ne peut pas être modifié silencieusement', async () => {
    expect((await agents.finance.put(`/api/budget-versions/${v1}/lines`).send({ lines: [] })).status).toBe(409);
    expect((await agents.finance.post(`/api/budgets/${budgetId}/revise`).send({ reason: '' })).status).toBe(400);
    const r = await agents.finance.post(`/api/budgets/${budgetId}/revise`).send({ reason: 'Nouveau sponsor signé' });
    expect(r.status).toBe(201); expect(r.body.version_no).toBe(2);
    const lines = (await agents.finance.get(`/api/budget-versions/${r.body.id}`)).body.lines;
    expect(lines.length).toBe(36); // copie de la version approuvée
    const audit = await q(`SELECT * FROM audit_log WHERE entity='budgets' AND action='revise'`);
    expect(audit[0].reason).toBe('Nouveau sponsor signé');
  });
});

describe('4. Recettes, dépenses, persistance et KPI chiffrés', () => {
  let revId: number;
  it('recette prévue : aucun encaissement possible tant qu\'aucun montant n\'est dû', async () => {
    const r = await agents.finance.post('/api/revenues').send({ op_date: '2025-08-01', category_id: cat['recette:SPON'], planned_cents: 120_000_00 });
    expect(r.status).toBe(201); revId = r.body.id;
    expect((await agents.finance.post(`/api/revenues/${revId}/receipts`).send({ receipt_date: '2025-08-05', amount_cents: 100, account_id: bank })).status).toBe(400);
    expect((await agents.finance.get(`/api/revenues/${revId}`)).body.status).toBe('prevue');
  });
  it('montant dû puis encaissements partiels, sans dépassement', async () => {
    expect((await agents.finance.put(`/api/revenues/${revId}`).send({ op_date: '2025-08-01', category_id: cat['recette:SPON'], planned_cents: 120_000_00, due_cents: 120_000_00, due_date: '2025-08-31' })).status).toBe(200);
    expect((await agents.finance.post(`/api/revenues/${revId}/receipts`).send({ receipt_date: '2025-08-10', amount_cents: 80_000_00, account_id: bank })).status).toBe(201);
    const st = (await agents.finance.get(`/api/revenues/${revId}`)).body;
    // échéance du 31/08/2025 dépassée à la date du jour : reste dû en retard
    expect(st.status).toBe('en_retard'); expect(st.remaining_cents).toBe(40_000_00); expect(st.received_cents).toBe(80_000_00);
    expect((await agents.finance.post(`/api/revenues/${revId}/receipts`).send({ receipt_date: '2025-08-12', amount_cents: 50_000_00, account_id: bank })).status).toBe(400);
  });
  it('une opération validée exige habilitation et motif pour être modifiée, avec trace', async () => {
    expect((await agents.finance.post(`/api/revenues/${revId}/validate`)).status).toBe(200);
    const body = { op_date: '2025-08-01', category_id: cat['recette:SPON'], planned_cents: 120_000_00, due_cents: 120_000_00, due_date: '2025-09-15' };
    expect((await agents.finance.put(`/api/revenues/${revId}`).send(body)).status).toBe(403);
    expect((await agents.admin.put(`/api/revenues/${revId}`).send(body)).status).toBe(400);
    expect((await agents.admin.put(`/api/revenues/${revId}`).send({ ...body, reason: 'Avenant au contrat' })).status).toBe(200);
    const a = await one<any>(`SELECT * FROM audit_log WHERE entity='revenues' AND action='update_validated' AND entity_id=$1`, [String(revId)]);
    expect(a.reason).toBe('Avenant au contrat'); expect(a.before.due_date).toBe('2025-08-31'); expect(a.after.due_date).toBe('2025-09-15');
  });
  it('dépenses : engagée, facturée, payée partiellement', async () => {
    const sal = await agents.finance.post('/api/expenses').send({ category_id: cat['depense:SAL'], commitment_date: '2025-08-01', committed_cents: 60_000_00, invoiced_cents: 60_000_00, invoice_date: '2025-08-28', due_date: '2025-09-05' });
    expect(sal.status).toBe(201);
    const ok2 = async (id: number) => expect((await agents.admin.post(`/api/expenses/${id}/validate`).send({ confirm: true })).status).toBe(200);   // contrôle des dépenses : validée par une autre personne avant paiement
    await ok2(sal.body.id);
    await agents.finance.post(`/api/expenses/${sal.body.id}/payments`).send({ payment_date: '2025-08-30', amount_cents: 60_000_00, account_id: bank });
    const dep = await agents.finance.post('/api/expenses').send({ category_id: cat['depense:DEP'], commitment_date: '2025-08-05', committed_cents: 15_000_00, invoiced_cents: 15_000_00, invoice_date: '2025-08-06', due_date: '2025-08-20' });
    await ok2(dep.body.id);
    await agents.finance.post(`/api/expenses/${dep.body.id}/payments`).send({ payment_date: '2025-08-20', amount_cents: 5_000_00, account_id: bank });
    expect((await agents.finance.post(`/api/expenses/${dep.body.id}/payments`).send({ payment_date: '2025-08-21', amount_cents: 20_000_00, account_id: bank })).status).toBe(400);
    const eng = await agents.finance.post('/api/expenses').send({ category_id: cat['depense:DEP'], commitment_date: '2025-08-25', committed_cents: 7_000_00 });
    expect(eng.status).toBe(201);
    expect((await agents.finance.post('/api/expenses').send({ category_id: cat['depense:DEP'], commitment_date: '2025-08-25', committed_cents: 1, invoiced_cents: 1, invoice_date: '2025-08-25' })).status).toBe(400); // facture sans échéance
  });
  it('les données persistent après déconnexion et reconnexion', async () => {
    await agents.finance.post('/api/auth/logout');
    expect((await agents.finance.get('/api/revenues')).status).toBe(401);
    agents.finance = await login('finance@a.test');
    const list = (await agents.finance.get('/api/expenses')).body;
    expect(list.length).toBe(3);
  });
  it('KPI d\'août 2025 : valeurs chiffrées exactes', async () => {
    const k = (await agents.finance.get(`/api/kpis?season_id=${season}&month=2025-08-01`)).body;
    const g = (c: string) => k.items.find((i: any) => i.definition.code === c);
    // F2 : 80 000 encaissés / 100 000 budgétés (version 1 approuvée)
    expect(g('F2').mensuel).toMatchObject({ status: 'ok', value: 80 });
    // F3 : comptabilisé 75 000 / budget 70 000 = 107,14 % ; engagé 82 000 ; payé 65 000
    expect(g('F3').mensuel.value).toBe(107.14);
    expect(g('F3').mensuel.details).toMatchObject({ engagees_cents: 82_000_00, comptabilisees_cents: 75_000_00, payees_cents: 65_000_00 });
    // F4 : 80 000 − 65 000
    expect(g('F4').mensuel.value).toBe(15_000_00);
    // F5 : 60 000 de personnel / 120 000 de recettes d'exploitation constatées = 50 %
    expect(g('F5').mensuel.value).toBe(50);
    // F1 : 100 000 + 80 000 − 65 000 = 115 000 ; réserve : encaissements non rapprochés
    expect(g('F1').cumul.value).toBe(115_000_00); expect(g('F1').cumul.reserves.join(' ')).toMatch(/relevé/);
    // F7 au 31/08 : 10 000 de déplacements échus le 20/08 et non payés
    expect(g('F7').mensuel.value).toBe(10_000_00);
    // Flux mensuel et cumul cohérents (juillet sans opération)
    expect(g('F4').cumul.value).toBe(g('F4').mensuel.value);
    // Période non déclarée complète => réserve « provisoire »
    expect(g('F2').mensuel.reserves.join(' ')).toMatch(/provisoire/);
  });
  it('mois sans opération et non déclaré complet : données manquantes (jamais zéro)', async () => {
    const k = (await agents.finance.get(`/api/kpis?season_id=${season}&month=2025-07-01`)).body;
    const g = (c: string) => k.items.find((i: any) => i.definition.code === c);
    expect(g('F2').mensuel).toMatchObject({ status: 'donnees_manquantes', value: null });
    expect(g('F4').mensuel.status).toBe('donnees_manquantes');
    expect(g('S1').mensuel.status).not.toBe('ok');
  });
  it('une fois juillet déclaré complet, zéro devient une vraie valeur', async () => {
    expect((await agents.finance.put('/api/periods/2025-07-01').send({ status: 'saisie_complete' })).status).toBe(200);
    const k = (await agents.finance.get(`/api/kpis?season_id=${season}&month=2025-07-01`)).body;
    const f2 = k.items.find((i: any) => i.definition.code === 'F2');
    expect(f2.mensuel).toMatchObject({ status: 'ok', value: 0 });
  });
  it('objectifs : proposés puis approuvés, écart calculé selon la convention', async () => {
    const t = await agents.finance.post('/api/kpi-targets').send({ kpi_code: 'F5', season_id: season, target_value: 60, rationale: 'Décision du comité du 01/07' });
    expect(t.status).toBe(201);
    let k = (await agents.finance.get(`/api/kpis?season_id=${season}&month=2025-08-01`)).body;
    expect(k.items.find((i: any) => i.definition.code === 'F5').target).toBeNull(); // non approuvé
    expect((await agents.finance.post(`/api/kpi-targets/${t.body.id}/approve`)).status).toBe(403);
    expect((await agents.president.post(`/api/kpi-targets/${t.body.id}/approve`)).status).toBe(200);
    k = (await agents.finance.get(`/api/kpis?season_id=${season}&month=2025-08-01`)).body;
    const f5 = k.items.find((i: any) => i.definition.code === 'F5');
    expect(f5.variance).toMatchObject({ target: 60, actual: 50, gap_value: -10, gap_relative_unit: 'points', assessment: 'favorable' });
  });
});

describe('5. Alertes paramétrables', () => {
  it('se déclenchent selon le seuil configuré, et pas sur une donnée manquante', async () => {
    // Club B : aucun compte => trésorerie manquante => aucune alerte
    await agents.adminB.post('/api/alert-rules').send({ type: 'tresorerie_min', label: 'Seuil B', threshold: 1_000_000, comparator: '<', priority: 'haute' });
    expect((await runAlerts(clubB, null, '2025-08-31')).created).toBe(0);
    // Club A : règle sans seuil refusée ; seuil 200 000 MAD => alerte ; seuil 50 000 => aucune
    expect((await agents.finance.post('/api/alert-rules').send({ type: 'tresorerie_min', label: 'Sans seuil', priority: 'haute' })).status).toBe(400);
    const r = await agents.finance.post('/api/alert-rules').send({ type: 'tresorerie_min', label: 'Seuil A', threshold: 200_000, comparator: '<', priority: 'haute' });
    expect((await runAlerts(clubA, null, '2025-08-31')).created).toBe(1);
    await agents.finance.put(`/api/alert-rules/${r.body.id}`).send({ type: 'tresorerie_min', label: 'Seuil A', threshold: 50_000, comparator: '<', priority: 'haute' });
    expect((await runAlerts(clubA, null, '2025-09-01')).created).toBe(0);
  });
  it('dette échue : alerte puis résolution automatique après paiement, avec historique', async () => {
    await agents.finance.post('/api/alert-rules').send({ type: 'dette_echue', label: 'Dettes', days: 0, priority: 'moyenne' });
    await runAlerts(clubA, null, '2025-09-01');
    const al = (await agents.finance.get('/api/alerts')).body.find((a: any) => a.reason.includes('Dette'));
    expect(al.status).toBe('ouverte');
    const dep = (await agents.finance.get('/api/expenses')).body.find((e: any) => e.status === 'echue_impayee');
    if (!dep.validated_at) await agents.admin.post(`/api/expenses/${dep.id}/validate`).send({ confirm: true });
    await agents.finance.post(`/api/expenses/${dep.id}/payments`).send({ payment_date: '2025-08-31', amount_cents: 10_000_00, account_id: bank });
    await runAlerts(clubA, null, '2025-09-02');
    const after = (await agents.finance.get('/api/alerts')).body.find((a: any) => a.id === al.id);
    expect(after.status).toBe('resolue');
    const hist = (await agents.finance.get(`/api/alerts/${al.id}/history`)).body;
    expect(hist.map((h: any) => h.change.evenement)).toEqual(['detection', 'resolution_automatique']);
  });
  it('classement sans suite : commentaire obligatoire', async () => {
    const al = (await agents.finance.get('/api/alerts')).body[0];
    expect((await agents.finance.put(`/api/alerts/${al.id}`).send({ status: 'ignoree' })).status).toBe(400);
    expect((await agents.finance.put(`/api/alerts/${al.id}`).send({ status: 'ignoree', comment: 'Seuil de test non pertinent' })).status).toBe(200);
  });
});

describe('6. Importation', () => {
  it('prévisualise, détecte doublons et erreurs, importe seulement les lignes valides', async () => {
    const csv = ['reference;date;categorie;tiers;departement;montant_prevu;montant_du;date_echeance;mode_paiement;notes',
      'IMP-1;05/09/2025;Billetterie;;;;"12 500,50";05/09/2025;Espèces;ok',
      'IMP-1;06/09/2025;Billetterie;;;;100;06/09/2025;;doublon dans le fichier',
      'IMP-2;31/02/2025;Billetterie;;;;100;06/09/2025;;date invalide',
      'IMP-3;06/09/2025;Catégorie inconnue;;;;100;06/09/2025;;catégorie',
      'IMP-4;07/09/2025;SPON;Nouveau sponsor;;;5000;30/09/2025;;code de catégorie accepté'].join('\n');
    const r = await agents.finance.post('/api/imports').field('kind', 'recettes').attach('file', Buffer.from(csv), 'recettes.csv');
    expect(r.status).toBe(201);
    expect(r.body.summary).toMatchObject({ total: 5, ok: 2, erreurs: 2, doublons: 1 });
    const v = await agents.finance.post(`/api/imports/${r.body.id}/validate`);
    expect(v.body).toMatchObject({ importees: 2, rejetees: 3 });
    expect((await agents.finance.post(`/api/imports/${r.body.id}/cancel`)).status).toBe(409);
    const rows = (await agents.finance.get('/api/revenues')).body.filter((x: any) => x.reference.startsWith('IMP-'));
    expect(rows.map((x: any) => x.due_cents).sort()).toEqual([500000, 1250050].sort());
    expect(rows.every((x: any) => x.data_origin === 'import')).toBe(true);
    // Ré-import du même fichier : tout est doublon, rien n'est modifié
    const again = await agents.finance.post('/api/imports').field('kind', 'recettes').attach('file', Buffer.from(csv), 'recettes.csv');
    expect(again.body.summary.ok).toBe(0);
  });
  it('colonnes obligatoires vérifiées', async () => {
    const r = await agents.finance.post('/api/imports').field('kind', 'depenses').attach('file', Buffer.from('fournisseur;montant\nX;1'), 'd.csv');
    expect(r.status).toBe(400); expect(r.body.error).toMatch(/Colonnes obligatoires/);
  });
  it('correspondance de catégorie configurable', async () => {
    await agents.finance.post('/api/category-mappings').send({ kind: 'depense', external_label: '6142 Transports', category_id: cat['depense:DEP'] });
    const csv = 'reference;fournisseur;categorie;departement;date_engagement;montant_engage;montant_facture;date_facture;date_echeance;valide_par;notes\nD-1;Bus;6142 Transports;;02/09/2025;3000;;;;;';
    const r = await agents.finance.post('/api/imports').field('kind', 'depenses').attach('file', Buffer.from(csv), 'd.csv');
    expect(r.body.summary.ok).toBe(1);
  });
});

describe('7. Périodes clôturées', () => {
  it('aucune saisie possible dans un mois clôturé ; réouverture tracée par l\'administrateur', async () => {
    await agents.finance.put('/api/periods/2025-07-01').send({ status: 'cloturee' });
    expect((await agents.finance.post('/api/expenses').send({ category_id: cat['depense:ADM'], commitment_date: '2025-07-15', committed_cents: 100 })).status).toBe(423);
    expect((await agents.finance.put('/api/periods/2025-07-01').send({ status: 'ouverte' })).status).toBe(403);
    expect((await agents.admin.put('/api/periods/2025-07-01').send({ status: 'ouverte', reason: 'Facture reçue en retard' })).status).toBe(200);
    expect((await agents.finance.post('/api/expenses').send({ category_id: cat['depense:ADM'], commitment_date: '2025-07-15', committed_cents: 100 })).status).toBe(201);
  });
});

describe('8. Rapports et exports', () => {
  it('génère un rapport mensuel et l\'exporte en PDF, Excel et CSV', async () => {
    const r = await agents.finance.post('/api/reports').send({ season_id: season, month: '2025-08-01' });
    expect(r.status).toBe(201);
    const rep = (await agents.finance.get(`/api/reports/${r.body.id}`)).body;
    expect(rep.snapshot.summary.length).toBeGreaterThan(3); expect(rep.snapshot.reserves.length).toBeGreaterThan(0);
    const pdf = await agents.finance.get(`/api/reports/${r.body.id}/export/pdf`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (c: Buffer) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
    expect(pdf.headers['content-type']).toBe('application/pdf'); expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const xlsx = await agents.finance.get(`/api/reports/${r.body.id}/export/xlsx`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (c: Buffer) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const csv = await agents.finance.get(`/api/reports/${r.body.id}/export/csv`);
    expect(csv.text).toContain('INDICATEURS'); expect(csv.text).toContain('F2;');
    expect((await agents.finance.post(`/api/reports/${r.body.id}/validate`)).status).toBe(403);
    expect((await agents.president.post(`/api/reports/${r.body.id}/validate`)).status).toBe(200);
  });
});

describe("9. Journal d'audit", () => {
  it('trace créations, validations, approbations, imports, exports et connexions', async () => {
    const actions = (await q<any>('SELECT DISTINCT action FROM audit_log WHERE club_id=$1', [clubA])).map((r) => r.action);
    for (const a of ['create', 'update', 'update_validated', 'validate', 'approve', 'submit', 'revise', 'cancel', 'import', 'export', 'login', 'close']) expect(actions).toContain(a);
  });
});
