// Logo du club et états PDF au choix : droits, périmètre, contenu, journal d'audit. Données fictives de test.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { ETATS } from '../src/lib/etats.js';

const app = createApp(); const PW = 'MotDePasse2026';
const A: Record<string, any> = {};
let season: number, depA: number, depB: number;
const LOGO = fs.readFileSync(path.join(__dirname, 'fixtures/logo-test.png'));
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const binary = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); };
const pdfText = (buf: Buffer) => { const f = path.join(os.tmpdir(), `etat-${Date.now()}-${Math.random()}.pdf`); fs.writeFileSync(f, buf); try { return execFileSync('pdftotext', ['-layout', f, '-']).toString(); } finally { fs.unlinkSync(f); } };
const etat = (a: any, body: any) => a.post('/api/etats/pdf').send({ season_id: season, from: '2026-07-01', to: '2026-12-31', ...body }).buffer(true).parse(binary);

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club États Test', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW });
  A.admin = await login('admin@x.test');
  season = (await A.admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30', status: 'ouverte' })).body.id;
  depA = (await A.admin.post('/api/departments').send({ name: 'Pôle Seniors' })).body.id;
  depB = (await A.admin.post('/api/departments').send({ name: 'Pôle Féminines' })).body.id;
  const cats = (await A.admin.get('/api/categories')).body;
  const rc = cats.find((c: any) => c.kind === 'recette').id, dc = cats.find((c: any) => c.kind === 'depense').id;
  for (const [ref, dep, due] of [['REC-A1', depA, 500000], ['REC-B1', depB, 120000]] as const)
    expect((await A.admin.post('/api/revenues').send({ reference: ref, op_date: '2026-09-10', category_id: rc, department_id: dep, due_cents: due, due_date: '2026-09-30' })).status).toBe(201);
  expect((await A.admin.post('/api/expenses').send({ reference: 'DEP-A1', commitment_date: '2026-09-05', committed_cents: 200000, invoiced_cents: 200000, invoice_date: '2026-09-06', due_date: '2026-10-06', category_id: dc, department_id: depA })).status).toBe(201);
  const team = (await A.admin.post('/api/teams').send({ name: 'Seniors', department_id: depA })).body.id;
  for (const [d, gf, ga] of [['2026-09-14', 2, 0], ['2026-09-21', 1, 1], ['2026-09-28', 0, 3]] as const)
    expect((await A.admin.post('/api/matches').send({ team_id: team, season_id: season, competition_name: 'Championnat', match_date: d, opponent: `Adversaire ${d}`, home: true, goals_for: gf, goals_against: ga })).status).toBe(201);
  expect((await A.admin.post('/api/users').send({ email: 'stag@x.test', full_name: 'Stagiaire', role: 'stagiaire', password: PW, permissions: ['dashboard.read', 'finance.read', 'sport.read', 'audit.read'], department_ids: [depB] })).status).toBe(201);
  A.stag = await login('stag@x.test');
});
afterAll(async () => { await pool.end(); });

describe('Logo du club', () => {
  it('enregistré dans la base, contrôlé sur son contenu, réservé à l’administrateur, tracé', async () => {
    expect((await A.stag.put('/api/club/logo').attach('file', LOGO, 'logo.png')).status).toBe(403);
    expect((await A.admin.put('/api/club/logo').attach('file', Buffer.from('pas une image'), 'faux.png')).status).toBe(400);
    const r = await A.admin.put('/api/club/logo').attach('file', LOGO, 'logo.png');
    expect(r.status).toBe(200); expect(r.body.mime).toBe('image/png');
    expect((await A.stag.get('/api/auth/me')).body.club.logo_version).toBe(r.body.sha256);
    const g = await A.stag.get('/api/club/logo').buffer(true).parse(binary);
    expect(g.status).toBe(200); expect(Buffer.compare(g.body, LOGO)).toBe(0);
    expect((await q("SELECT COUNT(*)::int n FROM audit_log WHERE entity='club_logos'"))[0].n).toBe(1);
  });
});

describe('États PDF', () => {
  it('catalogue selon les droits : tout pour l’administrateur ; rien de club entier pour un compte limité', async () => {
    const all = (await A.admin.get('/api/etats')).body.map((e: any) => e.key);
    expect(all).toEqual(ETATS.filter((e) => !e.school && !e.store).map((e) => e.key));   // école et Store non initialisés : leurs états sont masqués
    const lim = (await A.stag.get('/api/etats')).body.map((e: any) => e.key);
    expect(lim).toEqual(['recettes', 'depenses', 'creances', 'dettes', 'budget', 'resultat', 'matchs', 'joueurs']);
    for (const b of [{ etats: ['tresorerie'] }, { etats: ['audit'] }, { etats: ['recettes'], department_id: depA }]) { const x = await etat(A.stag, b); expect(x.status, JSON.stringify(b) + x.body.toString().slice(0, 200)).toBe(403); }
  });
  it('un PDF regroupant les états cochés, avec logo, sommaire, totaux et « Données manquantes »', async () => {
    const r = await etat(A.admin, { etats: ['recettes', 'creances', 'resultat', 'matchs', 'budget', 'tresorerie'] });
    expect(r.status).toBe(200); expect(r.headers['content-type']).toContain('application/pdf');
    expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
    expect(r.body.includes(Buffer.from('/Subtype /Image'))).toBe(true);                 // logo intégré
    const t = pdfText(r.body);
    for (const s of ['Club États Test', 'Contenu du document', 'Journal des recettes', 'REC-A1', 'REC-B1', '6 200,00 MAD', 'Créances à recouvrer', 'Compte de résultat par département',
      'Résultats des matchs', 'Données manquantes : aucun budget approuvé', 'Situation de trésorerie']) expect(t, s).toContain(s);
    expect(t).toMatch(/1\s*\/\s*1\s*\/\s*1/);
    expect(t).toMatch(/Pôle Seniors\s+5 000,00\s+2 000,00\s+3 000,00/);   // produits − charges
    const log = await q<any>("SELECT after FROM audit_log WHERE entity='etats_pdf' ORDER BY id DESC LIMIT 1");
    expect(log[0].after.etats).toEqual(['recettes', 'creances', 'tresorerie', 'budget', 'resultat', 'matchs']);
  });
  it('compte limité : uniquement les données de son département', async () => {
    const r = await etat(A.stag, { etats: ['recettes', 'matchs'] });
    expect(r.status).toBe(200);
    const t = pdfText(r.body);
    expect(t).toContain('REC-B1'); expect(t).not.toContain('REC-A1');
    expect(t).toContain('Aucun match enregistré');                                      // l'équipe Seniors relève du Pôle Seniors
  });
  it('état seul : pas de sommaire ; dates incohérentes refusées', async () => {
    const r = await etat(A.admin, { etats: ['depenses'] });
    expect(r.status).toBe(200); expect(r.headers['content-disposition']).toContain('depenses-2026-07-01-au-2026-12-31.pdf');
    expect(pdfText(r.body)).not.toContain('Contenu du document');
    expect((await A.admin.post('/api/etats/pdf').send({ season_id: season, from: '2026-12-31', to: '2026-01-01', etats: ['depenses'] })).status).toBe(400);
  });
  it('tous les états produisent un PDF valide, y compris ceux de l’école et du Store une fois initialisés', async () => {
    expect((await A.admin.post('/api/school/setup').send({ start_date: '2026-09-01' })).status).toBe(200);
    expect((await A.admin.post('/api/store/setup').send({ start_date: '2026-09-01' })).status).toBe(201);
    const keys = (await A.admin.get('/api/etats')).body.map((e: any) => e.key);
    expect(keys).toEqual(ETATS.map((e) => e.key));
    const r = await etat(A.admin, { etats: keys });
    expect(r.status, r.body?.toString?.().slice(0, 300)).toBe(200);
    if (process.env.ETATS_OUT) fs.writeFileSync(process.env.ETATS_OUT, r.body);   // contrôle visuel manuel
    const t = pdfText(r.body);
    for (const e of ETATS) expect(t, e.label).toContain(e.label.split(' ')[0]);
  });
});
