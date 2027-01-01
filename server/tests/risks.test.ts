// Management des risques : registre, criticité, matrice, traitement, KRI, alertes → risque, incidents, droits, persistance, exports.
// Données fictives de test.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { todayCasablanca, addDays } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026';
const A: Record<string, any> = {};
let season: number, depA: number, depB: number, cats: any[], CAT: Record<string, number> = {};
const today = todayCasablanca();
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const binary = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); };
const pdfText = (buf: Buffer) => { const f = path.join(os.tmpdir(), `r-${Date.now()}-${Math.random()}.pdf`); fs.writeFileSync(f, buf); try { return execFileSync('pdftotext', ['-layout', f, '-']).toString(); } finally { fs.unlinkSync(f); } };
const base = (o: any = {}) => ({ title: 'Dépendance au sponsor principal', origin: 'externe', identified_on: '2026-10-01', owner_name: 'Trésorier', category_ids: [CAT.FIN], ...o });

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club Risques Test', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW });
  A.admin = await login('admin@x.test');
  season = (await A.admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30', status: 'ouverte' })).body.id;
  depA = (await A.admin.post('/api/departments').send({ name: 'Pôle Seniors' })).body.id;
  depB = (await A.admin.post('/api/departments').send({ name: 'Pôle Féminines' })).body.id;
  for (const [email, role, extra] of [['pres@x.test', 'president', {}], ['fin@x.test', 'finance', {}], ['aud@x.test', 'auditeur', {}], ['stag@x.test', 'stagiaire', {}],
    ['lim@x.test', 'stagiaire', { permissions: ['dashboard.read', 'risk.read', 'risk.write'], department_ids: [depB] }]] as const)
    expect((await A.admin.post('/api/users').send({ email, full_name: email.split('@')[0], role, password: PW, ...extra })).status).toBe(201);
  for (const k of ['pres', 'fin', 'aud', 'stag', 'lim']) A[k] = await login(`${k}@x.test`);
  cats = (await A.admin.get('/api/risks/meta')).body.categories;
  for (const c of cats) CAT[c.code] = c.id;
});
afterAll(async () => { await pool.end(); });

describe('Référentiels et logo officiel', () => {
  it('neuf catégories, seuils 4 / 12 et 25 KRI installés pour le club', async () => {
    const m = (await A.admin.get('/api/risks/meta')).body;
    expect(m.categories.map((c: any) => c.code)).toEqual(['FIN', 'SPO', 'ADM', 'JUR', 'HUM', 'COM', 'INF', 'REP', 'NUM']);
    expect([m.settings.low_max, m.settings.moderate_max]).toEqual([4, 12]);
    expect((await q('SELECT COUNT(*)::int n FROM kri_definitions'))[0].n).toBe(25);
    expect((await q('SELECT COUNT(*)::int n FROM kri_definitions WHERE threshold_alert IS NOT NULL OR threshold_critical IS NOT NULL'))[0].n).toBe(0);   // aucun seuil imposé
  });
  it('la version détourée du logo est remplacée par le fichier officiel, inchangé ; un autre logo n’est pas touché', async () => {
    const sql = fs.readFileSync(path.join(__dirname, '../src/db/migrations/012_management_risques.sql'), 'utf8').split('-- 2. Paramètres')[0];
    const official = fs.readFileSync(path.join(__dirname, '../assets/logo/najah-souss-officiel.jpg'));
    const club = (await q('SELECT id FROM clubs LIMIT 1'))[0].id;
    await q(`INSERT INTO club_logos(club_id,mime,data_b64,sha256) VALUES ($1,'image/png','AAAA','799ba012882310c36277da8ef67658847a841a1d8a72c418b893faf87b349768') ON CONFLICT (club_id) DO UPDATE SET mime='image/png', data_b64='AAAA', sha256=EXCLUDED.sha256`, [club]);
    await pool.query(sql);
    const l = (await q('SELECT * FROM club_logos WHERE club_id=$1', [club]))[0];
    expect(l.mime).toBe('image/jpeg'); expect(Buffer.compare(Buffer.from(l.data_b64, 'base64'), official)).toBe(0);
    expect((await q(`SELECT COUNT(*)::int n FROM audit_log WHERE entity='club_logos' AND action='migration'`))[0].n).toBe(1);
    await q(`UPDATE club_logos SET data_b64='BBBB', sha256='autre' WHERE club_id=$1`, [club]); await pool.query(sql);
    expect((await q('SELECT sha256 FROM club_logos WHERE club_id=$1', [club]))[0].sha256).toBe('autre');
    await q('DELETE FROM club_logos');
  });
});

describe('Registre et criticité', () => {
  let id: number;
  it('création : identifiant automatique, criticité = probabilité × impact, historique d’évaluation, audit', async () => {
    const r = await A.fin.post('/api/risks').send(base({ inherent_probability: 4, inherent_impact: 5, causes: 'Un seul grand partenaire', consequences: 'Trou de trésorerie' }));
    expect(r.status, JSON.stringify(r.body)).toBe(201); expect(r.body.code).toBe('RSK-2026-001'); id = r.body.id;
    expect(r.body.status).toBe('a_traiter'); expect(r.body.next_review_on).toBeTruthy();
    const d = (await A.fin.get(`/api/risks/item/${id}`)).body;
    expect([d.inherent_score, d.inherent_level, d.current_level]).toEqual([20, 'eleve', 'eleve']);
    expect(d.assessments).toHaveLength(1); expect(d.history[0].action).toBe('create');
    expect((await A.fin.post('/api/risks').send(base({ title: 'Deuxième' }))).body.code).toBe('RSK-2026-002');
  });
  it('contrôles : probabilité sans impact, résiduel supérieur à l’inhérent, catégorie et responsable obligatoires', async () => {
    expect((await A.fin.post('/api/risks').send(base({ inherent_probability: 3 }))).status).toBe(400);
    const x = await A.fin.post('/api/risks').send(base({ inherent_probability: 2, inherent_impact: 2, residual_probability: 3, residual_impact: 3 }));
    expect(x.status).toBe(400); expect(JSON.stringify(x.body)).toMatch(/résiduel \(9\) ne peut pas dépasser le risque inhérent \(4\)/);
    expect((await A.fin.post('/api/risks').send(base({ category_ids: [] }))).status).toBe(400);
    expect((await A.fin.post('/api/risks').send(base({ owner_name: null }))).status).toBe(400);
  });
  it('recalcul après chaque modification ; ancienne et nouvelle valeur conservées', async () => {
    const before = (await A.fin.get(`/api/risks/item/${id}`)).body;
    const upd = { ...base(), inherent_probability: 4, inherent_impact: 5, residual_probability: 2, residual_impact: 4, category_ids: [CAT.FIN, CAT.COM], primary_category_id: CAT.COM, status: before.status };
    expect((await A.fin.put(`/api/risks/item/${id}`).send(upd)).status).toBe(200);
    const d = (await A.fin.get(`/api/risks/item/${id}`)).body;
    expect([d.residual_score, d.residual_level, d.current_score, d.current_level]).toEqual([8, 'modere', 8, 'modere']);
    expect(d.categories.map((c: any) => [c.code, c.primary])).toEqual([['COM', true], ['FIN', false]]);
    expect(d.assessments).toHaveLength(2);
    const h = d.history.find((x: any) => x.action === 'update');
    expect(h.before.residual_probability).toBeNull(); expect(h.after.residual_probability).toBe(2); expect(h.user_label).toContain('fin');
  });
  it('seuils modifiables par l’administrateur : les niveaux suivent', async () => {
    const lv = async (p: number, i: number) => { const r = await A.admin.post('/api/risks').send(base({ title: `Seuil ${p}x${i}`, inherent_probability: p, inherent_impact: i })); return (await A.admin.get(`/api/risks/item/${r.body.id}`)).body.inherent_level; };
    expect([await lv(2, 2), await lv(1, 5), await lv(3, 4), await lv(3, 5)]).toEqual(['faible', 'modere', 'modere', 'eleve']);
    expect((await A.fin.put('/api/risks/settings').send({ low_max: 6, moderate_max: 14, review_months: 3, action_warning_days: 7 })).status).toBe(403);
    expect((await A.admin.put('/api/risks/settings').send({ low_max: 6, moderate_max: 5, review_months: 3, action_warning_days: 7 })).status).toBe(400);
    expect((await A.admin.put('/api/risks/settings').send({ low_max: 6, moderate_max: 14, review_months: 3, action_warning_days: 7 })).status).toBe(200);
    const all = (await A.admin.get('/api/risks')).body;
    expect(all.find((r: any) => r.title === 'Seuil 1x5').inherent_level).toBe('faible');
    expect(all.find((r: any) => r.title === 'Seuil 3x5').inherent_level).toBe('eleve');
    await A.admin.put('/api/risks/settings').send({ low_max: 4, moderate_max: 12, review_months: 3, action_warning_days: 7 });
  });
  it('réévaluation : historisée, statut et prochaine évaluation mis à jour', async () => {
    const r = await A.fin.post(`/api/risks/item/${id}/assess`).send({ assessed_on: today, inherent_probability: 4, inherent_impact: 4, residual_probability: 2, residual_impact: 3, comment: 'Nouveau partenaire signé' });
    expect(r.status).toBe(200); expect(r.body.risk.current_score).toBe(6);
    expect((await A.fin.post(`/api/risks/item/${id}/assess`).send({ assessed_on: today, inherent_probability: 4, inherent_impact: 4, comment: 'Clôture demandée', status: 'cloture' })).status).toBe(403);   // clôture : validation
  });
  it('matrice 5 × 5 et compteurs du tableau de bord', async () => {
    const d = (await A.admin.get('/api/risks/dashboard')).body;
    expect(d.matrix.inherent['4-4']).toContain(id); expect(d.matrix.residual['2-3']).toContain(id);
    expect(d.counts.total).toBe(d.counts.faible + d.counts.modere + d.counts.eleve + d.counts.non_evalue);
    expect(d.by_category.find((c: any) => c.code === 'COM').total).toBeGreaterThanOrEqual(1);
    expect(d.evolution).toHaveLength(12); expect(d.evolution[11].risques_evalues).toBeGreaterThan(0);
    expect(d.top5[0].current_score).toBeGreaterThanOrEqual(d.top5[d.top5.length - 1].current_score);
  });
  it('filtres : catégorie, niveau, statut, période, responsable', async () => {
    expect((await A.admin.get(`/api/risks?category_id=${CAT.COM}`)).body.map((r: any) => r.id)).toEqual([id]);
    expect((await A.admin.get('/api/risks?level=eleve')).body.every((r: any) => r.current_level === 'eleve')).toBe(true);
    expect((await A.admin.get('/api/risks?from=2027-01-01')).body).toHaveLength(0);
    expect((await A.admin.get('/api/risks?family=commercial')).body.map((r: any) => r.id)).toEqual([id]);
  });
});

describe('Plans de traitement', () => {
  let rid: number, aid: number;
  it('plusieurs actions par risque, enregistrées dans le plan d’action existant ; le risque passe « en cours de traitement »', async () => {
    rid = (await A.fin.post('/api/risks').send(base({ title: 'Masse salariale', inherent_probability: 5, inherent_impact: 4 }))).body.id;
    const act = { title: 'Diversifier les sponsors', objective: 'Trois partenaires', treatment_strategy: 'reduction', responsible: 'Commercial', due_date: addDays(today, -3), priority: 'haute', status: 'planifiee', budget_cents: 500000 };
    const r = await A.fin.post(`/api/risks/item/${rid}/actions`).send(act); expect(r.status, JSON.stringify(r.body)).toBe(201); aid = r.body.id;
    expect((await A.fin.post(`/api/risks/item/${rid}/actions`).send({ ...act, title: 'Assurance perte de revenus', treatment_strategy: 'transfert', due_date: addDays(today, 3), priority: 'moyenne' })).status).toBe(201);
    const d = (await A.fin.get(`/api/risks/item/${rid}`)).body;
    expect(d.status).toBe('en_traitement'); expect(d.actions).toHaveLength(2); expect(d.actions_late).toBe(1);
    const gov = (await A.admin.get('/api/actions')).body.find((a: any) => a.id === aid);
    expect(gov.risk_id).toBe(rid); expect(gov.late).toBe(true);
  });
  it('alertes d’échéance : action en retard, action proche ; tableau de bord et notifications', async () => {
    const d = (await A.admin.get('/api/risks/dashboard')).body;
    expect(d.late_actions.map((a: any) => a.id)).toContain(aid);
    const kinds = d.notifications.map((n: any) => n.kind);
    expect(kinds).toContain('action_retard'); expect(kinds).toContain('action_echeance'); expect(kinds).toContain('risque_eleve');
  });
  it('action réalisée : résultat obtenu exigé ; risque résiduel encore élevé signalé', async () => {
    const upd = { title: 'Diversifier les sponsors', treatment_strategy: 'reduction', responsible: 'Commercial', due_date: addDays(today, -3), priority: 'haute', status: 'realisee' };
    expect((await A.fin.put(`/api/risks/actions/${aid}`).send(upd)).status).toBe(400);
    expect((await A.fin.put(`/api/risks/actions/${aid}`).send({ ...upd, actual_result: 'Un partenaire de plus' })).status).toBe(200);
    await A.fin.post(`/api/risks/item/${rid}/assess`).send({ assessed_on: today, inherent_probability: 5, inherent_impact: 4, residual_probability: 4, residual_impact: 4, comment: 'Toujours élevé' });
    const n = (await A.admin.get('/api/risks/notifications')).body;
    expect(n.some((x: any) => x.kind === 'residuel_eleve' && x.risk_id === rid)).toBe(true);
  });
});

describe('KRI et interconnexion avec le contrôle de gestion', () => {
  let fin01: any;
  beforeAll(async () => {
    const rc = (await A.admin.get('/api/categories')).body.filter((c: any) => c.kind === 'recette');
    const spon = rc.find((c: any) => c.code === 'SPON').id, bill = rc.find((c: any) => c.code === 'BILL').id;
    const tp = async (name: string) => (await A.admin.post('/api/third-parties').send({ name, type: 'sponsor' })).body.id;
    const s1 = await tp('Sponsor Alpha'), s2 = await tp('Sponsor Beta');
    for (const [ref, cat, t, c] of [['R1', spon, s1, 600000], ['R2', spon, s2, 200000], ['R3', bill, null, 200000]] as const)
      expect((await A.admin.post('/api/revenues').send({ reference: ref, op_date: '2026-11-10', category_id: cat, third_party_id: t, due_cents: c, due_date: '2026-11-30', department_id: depA })).status).toBe(201);
  });
  it('calcul automatique à partir des recettes ; donnée absente = « Données manquantes », jamais zéro', async () => {
    const k = (await A.admin.get('/api/risks/kri?period=2026-11-01')).body;
    fin01 = k.find((x: any) => x.code === 'FIN-01');
    expect(fin01.value).toBe(60); expect(fin01.details.sponsor).toBe('Sponsor Alpha'); expect(fin01.status).toBe('seuils_non_definis');
    expect(k.find((x: any) => x.code === 'COM-02').value).toBe(75);
    expect(k.find((x: any) => x.code === 'FIN-08').value).toBe(2);
    const inj = k.find((x: any) => x.code === 'SPO-01'); expect(inj.value).toBeNull(); expect(inj.status).toBe('donnees_manquantes');
    expect(k.find((x: any) => x.code === 'ORG-01').reason).toMatch(/Aucune mesure saisie/);
  });
  it('seuils réservés à l’administrateur ; dépassement → alerte identifiée « KRI », traçable', async () => {
    const body = { name: fin01.name, family: 'financier', definition: fin01.definition, formula: fin01.formula, data_source: fin01.data_source, unit: '%', frequency: 'mensuel', direction: 'hausse_defavorable', threshold_normal: 30, threshold_alert: 50, threshold_critical: 70 };
    expect((await A.fin.put(`/api/risks/kri/${fin01.id}`).send(body)).status).toBe(403);
    expect((await A.admin.put(`/api/risks/kri/${fin01.id}`).send({ ...body, threshold_critical: 40 })).status).toBe(400);   // critique < alerte
    expect((await A.admin.put(`/api/risks/kri/${fin01.id}`).send(body)).status).toBe(200);
    const r = await A.fin.post('/api/risks/kri/refresh').send({ period: '2026-11-01' }); expect(r.body.alerts).toBe(1);
    const a = (await q(`SELECT * FROM alerts WHERE origin='kri' AND kri_id=$1`, [fin01.id]))[0];
    expect(a.reason).toMatch(/KRI FIN-01.*60 %.*seuil d’alerte ≥ 50 %/); expect(a.priority).toBe('moyenne');
    expect((await q('SELECT COUNT(*)::int n FROM alert_history WHERE alert_id=$1', [a.id]))[0].n).toBe(1);
    expect((await A.fin.post('/api/risks/kri/refresh').send({ period: '2026-11-01' })).body.alerts).toBe(0);   // pas de doublon
    expect((await q('SELECT value, origin FROM kri_values WHERE kri_id=$1', [fin01.id]))[0]).toMatchObject({ origin: 'auto' });
  });
  it('pas de double saisie : un KRI calculé ne se saisit pas ; KRI manuel saisi et historisé ; pas de mois futur', async () => {
    expect((await A.fin.post(`/api/risks/kri/${fin01.id}/values`).send({ period: '2026-11-01', value: 10 })).status).toBe(409);
    const org = (await A.admin.get('/api/risks/kri')).body.find((x: any) => x.code === 'ORG-01');
    expect((await A.fin.post(`/api/risks/kri/${org.id}/values`).send({ period: '2026-11-01', value: 2, note: 'Comptable et secrétaire' })).status).toBe(200);
    expect((await A.fin.post(`/api/risks/kri/${org.id}/values`).send({ period: '2099-01-01', value: 1 })).status).toBe(400);
    const k = (await A.admin.get('/api/risks/kri?period=2026-11-01')).body.find((x: any) => x.code === 'ORG-01');
    expect(k.value).toBe(2); expect(k.history[0]).toMatchObject({ value: 2, origin: 'manuel', note: 'Comptable et secrétaire' });
  });
  it('une règle d’alerte du contrôle de gestion (créance échue) alimente aussi les alertes à examiner', async () => {
    expect((await A.admin.post('/api/alert-rules').send({ type: 'creance_echue', label: 'Créance échue', days: 0, priority: 'haute' })).status).toBe(201);
    await A.admin.post('/api/alerts/run').send({});
    const s = (await A.admin.get('/api/risks/signals')).body;
    expect(s.some((x: any) => x.origin === 'regle' && /Créance R1/.test(x.reason))).toBe(true);
    expect(s.some((x: any) => x.origin === 'kri' && x.kri_code === 'FIN-01')).toBe(true);
  });
  it('alerte → risque : proposition préremplie sans évaluation inventée, validation réservée, décision unique, rejet motivé', async () => {
    const kriAlert = (await A.admin.get('/api/risks/signals')).body.find((x: any) => x.origin === 'kri');
    expect((await A.fin.get(`/api/risks/signals/${kriAlert.id}/proposal`)).status).toBe(403);
    const prop = (await A.pres.get(`/api/risks/signals/${kriAlert.id}/proposal`)).body;
    expect(prop.category_ids).toEqual([CAT.FIN]); expect(prop.inherent_probability).toBeUndefined();
    const conv = await A.pres.post(`/api/risks/signals/${kriAlert.id}/convert`).send({ ...prop, owner_name: 'Trésorier', inherent_probability: 4, inherent_impact: 4 });
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    const r = (await A.pres.get(`/api/risks/item/${conv.body.id}`)).body;
    expect(r.source).toBe('alerte'); expect(r.source_alert.id).toBe(kriAlert.id);
    expect((await q('SELECT risk_decision, risk_id, status FROM alerts WHERE id=$1', [kriAlert.id]))[0]).toMatchObject({ risk_decision: 'converti', risk_id: conv.body.id, status: 'en_cours' });
    expect((await A.pres.post(`/api/risks/signals/${kriAlert.id}/reject`).send({ reason: 'Trop tard' })).status).toBe(409);
    const other = (await A.admin.get('/api/risks/signals')).body.find((x: any) => x.origin === 'regle');
    expect((await A.pres.post(`/api/risks/signals/${other.id}/reject`).send({ reason: 'x' })).status).toBe(400);
    expect((await A.pres.post(`/api/risks/signals/${other.id}/reject`).send({ reason: 'Créance réglée hors application' })).status).toBe(200);
    expect((await q('SELECT status, risk_decision FROM alerts WHERE id=$1', [other.id]))[0]).toEqual({ status: 'ignoree', risk_decision: 'rejete' });
  });
});

describe('Incidents et crises', () => {
  let inc: number;
  it('enregistrement, contrôles (date future, clôture sans retour d’expérience), identifiant automatique', async () => {
    const b = { occurred_on: '2026-11-15', title: 'Envahissement de terrain', description: 'Des supporters ont envahi la pelouse', category_id: CAT.REP, severity: 'grave', resolution_status: 'ouvert', responsible_name: 'Responsable sécurité', is_crisis: true };
    expect((await A.fin.post('/api/risks/incidents').send({ ...b, occurred_on: '2099-01-01' })).status).toBe(400);
    const r = await A.fin.post('/api/risks/incidents').send(b); expect(r.status, JSON.stringify(r.body)).toBe(201); inc = r.body.id;
    expect(r.body.code).toBe('INC-2026-001'); expect(r.body.crisis_status).toBe('active');
    expect((await A.fin.put(`/api/risks/incidents/${inc}`).send({ ...b, resolution_status: 'clos', resolved_on: '2026-11-20' })).status).toBe(400);
    const n = (await A.admin.get('/api/risks/notifications')).body; expect(n.some((x: any) => x.kind === 'incident' && x.incident_id === inc)).toBe(true);
  });
  it('journal de crise jusqu’au retour à la normale ; pièce justificative ; création d’un risque relié', async () => {
    expect((await A.fin.post(`/api/risks/incidents/${inc}/log`).send({ kind: 'decision', text: 'Huis clos pour le prochain match' })).status).toBe(201);
    expect((await A.fin.post(`/api/risks/incidents/${inc}/log`).send({ kind: 'retour_normale', text: 'Reprise normale des matchs' })).status).toBe(201);
    const pdf = Buffer.from('%PDF-1.4\n% rapport\n');
    expect((await A.fin.post(`/api/risks/incidents/${inc}/files`).attach('file', pdf, { filename: 'rapport.pdf', contentType: 'application/pdf' })).status).toBe(201);
    let d = (await A.fin.get(`/api/risks/incidents/${inc}`)).body;
    expect(d.crisis_status).toBe('retour_normale'); expect(d.log).toHaveLength(2); expect(d.files).toHaveLength(1);
    const f = await A.fin.get(`/api/risks/incidents/${inc}/files/${d.files[0].id}`).buffer(true).parse(binary); expect(f.status).toBe(200);
    const r = await A.fin.post(`/api/risks/incidents/${inc}/create-risk`).send(base({ title: 'Débordements de supporters', category_ids: [CAT.REP], inherent_probability: 3, inherent_impact: 5 }));
    expect(r.status).toBe(201);
    d = (await A.fin.get(`/api/risks/incidents/${inc}`)).body; expect(d.risk_id).toBe(r.body.id);
    expect((await A.fin.get(`/api/risks/item/${r.body.id}`)).body.incidents.map((i: any) => i.id)).toEqual([inc]);
  });
  it('l’incident alimente le KRI « incidents de communication »', async () => {
    const k = (await A.admin.get('/api/risks/kri?period=2026-11-01')).body.find((x: any) => x.code === 'COM-03');
    expect(k.value).toBe(1);
  });
});

describe('Droits d’accès et persistance', () => {
  it('sans droit : refus ; auditeur : lecture seule', async () => {
    expect((await A.stag.get('/api/risks')).status).toBe(403);
    expect((await A.aud.get('/api/risks')).status).toBe(200);
    expect((await A.aud.post('/api/risks').send(base())).status).toBe(403);
    expect((await A.aud.get('/api/risks/export.xlsx')).status).toBe(200);
  });
  it('compte limité à un département : ses risques seulement, rien de club entier', async () => {
    expect((await A.lim.post('/api/risks').send(base({ title: 'Hors périmètre', department_id: depA }))).status).toBe(403);
    const own = await A.lim.post('/api/risks').send(base({ title: 'Terrain féminines', department_id: depB, category_ids: [CAT.INF] }));
    expect(own.status).toBe(201);
    const list = (await A.lim.get('/api/risks')).body; expect(list.map((r: any) => r.id)).toEqual([own.body.id]);
    const other = (await A.admin.get('/api/risks')).body.find((r: any) => r.department_id == null);
    expect((await A.lim.get(`/api/risks/item/${other.id}`)).status).toBe(404);
    expect((await A.lim.get('/api/risks/kri')).status).toBe(403);
    expect((await A.lim.get('/api/risks/signals')).status).toBe(403);
    expect((await A.lim.get('/api/risks/dashboard')).body.counts.total).toBe(1);
  });
  it('données conservées après déconnexion et reconnexion', async () => {
    const n = (await A.fin.get('/api/risks')).body.length;
    await A.fin.post('/api/auth/logout').send({}); expect((await A.fin.get('/api/risks')).status).toBe(401);
    A.fin = await login('fin@x.test'); expect((await A.fin.get('/api/risks')).body.length).toBe(n);
  });
  it('archivage motivé et réservé ; suppression via la corbeille, restauration avec ses actions', async () => {
    const r = (await A.admin.get('/api/risks')).body.find((x: any) => x.title === 'Masse salariale');
    expect((await A.fin.post(`/api/risks/item/${r.id}/archive`).send({ reason: 'Fin de saison' })).status).toBe(403);
    expect((await A.pres.post(`/api/risks/item/${r.id}/archive`).send({ reason: 'Fin de saison' })).status).toBe(200);
    expect((await A.admin.get('/api/risks')).body.some((x: any) => x.id === r.id)).toBe(false);
    expect((await A.admin.get('/api/risks?archived=1')).body.map((x: any) => x.id)).toEqual([r.id]);
    expect((await A.pres.post(`/api/risks/item/${r.id}/unarchive`).send({})).status).toBe(200);
    const del = await A.pres.delete(`/api/deletion/risks/${r.id}`).send({ reason: 'Saisi en double' }); expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect((await q('SELECT COUNT(*)::int n FROM actions WHERE risk_id=$1', [r.id]))[0].n).toBe(0);
    const bin = (await A.admin.get('/api/corbeille')).body.find((x: any) => x.entity === 'risks');
    expect((await A.admin.post(`/api/corbeille/${bin.id}/restore`).send({})).status).toBe(200);
    expect((await q('SELECT COUNT(*)::int n FROM actions WHERE risk_id=$1', [r.id]))[0].n).toBe(2);
  });
});

describe('Rapports et exportations', () => {
  it('export Excel : registre, évaluations, plans de traitement, KRI, incidents', async () => {
    const r = await A.admin.get('/api/risks/export.xlsx').buffer(true).parse(binary);
    expect(r.status).toBe(200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Registre', 'Évaluations', 'Plans de traitement', 'KRI', 'Historique KRI', 'Incidents', 'Lisez-moi']);
    const reg = wb.getWorksheet('Registre')!;
    expect(reg.rowCount - 1).toBe((await q('SELECT COUNT(*)::int n FROM risks'))[0].n);
    expect(String(reg.getRow(2).getCell(1).value)).toMatch(/^RSK-2026-\d{3}$/);
    const kri = wb.getWorksheet('KRI')!; const values = kri.getColumn(11).values as any[];
    expect(values).toContain('Données manquantes');
  });
  it('états PDF du management des risques, fondés sur les données enregistrées', async () => {
    const keys = (await A.admin.get('/api/etats')).body.filter((e: any) => e.group === 'Management des risques').map((e: any) => e.key);
    expect(keys).toEqual(['risques_rapport', 'risques_cartographie', 'risques_registre', 'risques_actions', 'risques_incidents', 'risques_financiers']);
    const r = await A.admin.post('/api/etats/pdf').send({ etats: keys, season_id: season, from: '2026-10-01', to: '2026-12-31' }).buffer(true).parse(binary);
    expect(r.status, r.body.toString().slice(0, 300)).toBe(200);
    if (process.env.RISK_PDF_OUT) fs.writeFileSync(process.env.RISK_PDF_OUT, r.body);
    const t = pdfText(r.body);
    for (const s of ['Rapport de management des risques', 'Matrice de criticité', 'Cartographie des risques', 'Risque inhérent', 'Registre détaillé des risques', 'RSK-2026-001',
      'Rapport des actions correctives', 'Diversifier les sponsors', 'Rapport des incidents', 'INC-2026-001', 'Huis clos', 'Rapport des risques financiers', 'FIN-01']) expect(t, s).toContain(s);
    const lim = await A.lim.post('/api/etats/pdf').send({ etats: ['risques_registre'], season_id: season, from: '2026-10-01', to: '2026-12-31' }).buffer(true).parse(binary);
    const tl = pdfText(lim.body); expect(tl).toContain('Terrain féminines'); expect(tl).not.toContain('RSK-2026-001 ·');
  });
});
