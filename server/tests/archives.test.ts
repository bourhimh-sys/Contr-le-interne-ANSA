// Archives et comptes rendus : analyse (décisions ≠ propositions, responsables et échéances explicites seulement),
// import PDF / DOCX / TXT, validation humaine, suivi dans le temps, recherche sourcée, liens confirmés,
// confidentialité appliquée aux documents ET aux réponses de recherche, absence d'écritures comptables automatiques.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { analyze, parseQuestion } from '../src/lib/minutes-analysis.js';
import { PV1, PV2, minutesPdf, minutesDocx } from './fixtures/minutes.js';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';

describe('Analyse des comptes rendus (règles)', () => {
  const a = analyze([{ page: 1, text: PV1 }]);
  const of = (k: string) => a.items.filter((i) => i.kind === k);
  it('métadonnées lues avec leur source ; absentes = null (jamais devinées)', () => {
    expect(a.meta.meeting_date).toMatchObject({ value: '2026-09-15', passage: 'Date : 15/09/2026' });
    expect(a.meta.meeting_type?.value).toBe('comite_directeur');
    expect(a.meta.participants?.value).toHaveLength(4);
    expect(a.meta.author?.value).toBe('M. Chraibi');
    expect(a.meta.service).toBeNull();
  });
  it('décisions et propositions distinguées', () => {
    expect(of('decision').map((d) => d.text)).toEqual([
      "Le comité directeur approuve à l'unanimité le budget révisé de la saison 2026-2027.",
      "Le comité décide de plafonner les frais de déplacement de l'équipe première à 120 000 MAD pour la phase aller.",
      expect.stringMatching(/^Le comité valide la reconduction du contrat de sponsoring/),
    ]);
    expect(of('proposition').map((d) => d.text)).toEqual(expect.arrayContaining(['Il est proposé de recruter un deuxième éducateur pour les U15.', 'Il faudrait envisager un partenariat avec une clinique de la ville.']));
    expect(a.items.every((i) => i.status !== 'validee')).toBe(true);   // rien n'est « validé » sans humain
  });
  it('responsable et échéance uniquement s’ils sont écrits ; montants exacts', () => {
    const act = of('action');
    expect(act.find((x) => /Bennani/.test(x.text))).toMatchObject({ responsible: 'Mme Bennani', due_date: '2026-10-30' });
    expect(act.find((x) => /Chraibi devra/.test(x.text))).toMatchObject({ responsible: 'M. Chraibi', due_date: null, due_text: null });
    expect(of('decision')[0]).toMatchObject({ responsible: null, due_date: null });
    expect(of('decision')[1].amount_cents).toBe(12_000_000);
    expect(of('decision')[2]).toMatchObject({ amount_cents: 35_000_000, needs_committee: true, financial_impact: true });
  });
  it('problèmes et risques avec passage source', () => {
    expect(of('probleme')[0].source_passage).toMatch(/manque de terrains/);
    expect(of('risque')[0].source_passage).toMatch(/pourrait entraîner une interdiction/);
  });
  it('questions en langage naturel', () => {
    expect(parseQuestion('Quelles actions sont en retard ?')).toMatchObject({ kinds: ['action'], late: true });
    expect(parseQuestion('Quelles décisions financières ont été prises en 2026 ?')).toMatchObject({ kinds: ['decision'], financial: true, year: 2026 });
    expect(parseQuestion('Quels sont les problèmes récurrents concernant le centre de formation ?').terms).toEqual(expect.arrayContaining(['centre', 'formation']));
  });
});

describe('Archives par l’API', () => {
  const app = createApp(); const agents: Record<string, ReturnType<typeof request.agent>> = {};
  let doc1: number, doc2: number, docConf: number; let pdf1: Buffer;
  const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: 'MotDePasse2026' })).status).toBe(200); return a; };
  beforeAll(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); await migrate(false);
    await createClubWithAdmin({ club_name: 'Club Archives Test', level: 'amateur', admin_email: 'admin@ar.test', admin_name: 'Admin', admin_password: 'MotDePasse2026' });
    await createClubWithAdmin({ club_name: 'Autre Club', level: 'amateur', admin_email: 'admin@autre.test', admin_name: 'Admin B', admin_password: 'MotDePasse2026' });
    agents.admin = await login('admin@ar.test'); agents.other = await login('admin@autre.test');
    for (const r of ['president', 'sport', 'administratif', 'finance', 'formation']) await agents.admin.post('/api/users').send({ email: `${r}@ar.test`, full_name: `Resp ${r}`, role: r, password: 'MotDePasse2026' });
    for (const r of ['president', 'sport', 'administratif', 'finance']) agents[r] = await login(`${r}@ar.test`);
  });
  afterAll(async () => { await pool.end(); });

  it('import PDF : document archivé, éléments extraits « à confirmer », sources conservées', async () => {
    pdf1 = await minutesPdf(PV1, { pages: true });
    const r = await agents.administratif.post('/api/archives/documents').attach('file', pdf1, 'pv-comite-15-09-2026.pdf');
    expect(r.status).toBe(201); doc1 = r.body.id;
    const d = (await agents.administratif.get(`/api/archives/documents/${doc1}`)).body;
    expect(d).toMatchObject({ meeting_date: '2026-09-15', meeting_type: 'comite_directeur', method: 'texte', processing_status: 'en_revision', author: 'M. Chraibi', service: null });
    expect(d.items.every((i: any) => i.validation_status === 'propose')).toBe(true);
    const risk = d.items.find((i: any) => i.kind === 'risque'); expect(risk.page).toBe(2);         // page 2 du PDF
    expect(d.summary.label).toMatch(/automatique/);
    // propositions de liens (contrat de sponsoring, catégories…) en attente, aucune écriture financière
    expect((await q('SELECT COUNT(*)::int n FROM expenses'))[0].n).toBe(0);
    expect((await q('SELECT COUNT(*)::int n FROM revenues'))[0].n).toBe(0);
    expect((await q(`SELECT COUNT(*)::int n FROM meeting_item_links WHERE status='confirme'`))[0].n).toBe(0);
  });

  it('import répété refusé sans confirmation ; DOCX et TXT pris en charge', async () => {
    expect((await agents.administratif.post('/api/archives/documents').attach('file', pdf1, 'copie.pdf')).body.details?.code).toBe('doublon');
    const docx = await agents.administratif.post('/api/archives/documents').attach('file', await minutesDocx(PV2), 'pv-20-10-2026.docx');
    expect(docx.status).toBe(201); doc2 = docx.body.id;
    const d2 = (await agents.administratif.get(`/api/archives/documents/${doc2}`)).body;
    expect(d2).toMatchObject({ method: 'docx', meeting_date: '2026-10-20' });
    const txt = await agents.administratif.post('/api/archives/documents').field('title', 'Note interne').attach('file', Buffer.from('Note de service.\nLe comité décide de fermer le siège le samedi.', 'utf-8'), 'note.txt');
    expect(txt.status).toBe(201);
    expect((await agents.administratif.post('/api/archives/documents').attach('file', Buffer.from('xx'), 'image.gif')).status).toBe(400);
  });

  it('suivi dans le temps : mentions ultérieures proposées, jamais appliquées sans validation', async () => {
    const f = (await agents.administratif.get('/api/archives/followups?status=a_valider')).body;
    const real = f.find((x: any) => x.kind === 'realisee_declaree'); const rep = f.find((x: any) => x.kind === 'reportee');
    expect(real.item_text).toMatch(/Bennani est chargée/); expect(real.followup_document_title).toMatch(/PROCÈS-VERBAL/);
    expect(rep.item_text).toMatch(/Chraibi devra contacter/);
    const before = (await q<any>('SELECT status FROM meeting_items WHERE id=$1', [real.item_id]))[0].status;
    expect(before).toBe('a_faire');                                          // pas changé automatiquement
    expect((await agents.administratif.post(`/api/archives/followups/${real.id}/confirm`).send({ apply_status: true })).body.status_applied).toBe('realisee');
    expect((await q<any>('SELECT status FROM meeting_items WHERE id=$1', [real.item_id]))[0].status).toBe('realisee');
    expect((await q<any>(`SELECT action FROM meeting_item_history WHERE item_id=$1`, [real.item_id])).map((h) => h.action)).toContain('suivi');
  });

  it('validation humaine : confirmer, corriger (historique), rejeter avec motif', async () => {
    const d = (await agents.administratif.get(`/api/archives/documents/${doc1}`)).body;
    const dec = d.items.filter((i: any) => i.kind === 'decision');
    for (const x of dec) expect((await agents.president.post(`/api/archives/items/${x.id}/confirm`).send({})).status).toBe(200);
    expect((await q<any>('SELECT status FROM meeting_items WHERE id=$1', [dec[0].id]))[0].status).toBe('validee');
    const prop = d.items.find((i: any) => i.kind === 'proposition');
    expect((await agents.president.post(`/api/archives/items/${prop.id}/reject`).send({})).status).toBe(400);
    expect((await agents.president.post(`/api/archives/items/${prop.id}/reject`).send({ comment: 'Simple piste de réflexion' })).status).toBe(200);
    const act = d.items.find((i: any) => /Chraibi devra/.test(i.text));
    const u = await agents.administratif.put(`/api/archives/items/${act.id}`).send({ kind: 'action', text: act.text, status: 'a_faire', responsible: 'M. Chraibi', due_date: '2026-11-15', comment: 'Échéance fixée en réunion de bureau' });
    expect(u.status).toBe(200);
    const h = (await agents.administratif.get(`/api/archives/items/${act.id}/history`)).body;
    expect(h[0]).toMatchObject({ action: 'modification', before: { due_date: null }, after: { due_date: '2026-11-15' }, user_name: 'Resp administratif' });
    expect((await agents.sport.put(`/api/archives/items/${act.id}`).send({ kind: 'action', text: 'x x x' })).status).toBe(403);
  });

  it('liens : proposés puis confirmés par un utilisateur habilité ; plan d’action créé explicitement', async () => {
    const contract = (await agents.finance.post('/api/contracts').send({ type: 'sponsoring', title: 'Sponsoring maillot (fictif)', direction: 'recette', start_date: '2026-07-01', total_cents: 35_000_000 })).body;
    expect(contract.id).toBeTruthy();
    const d = (await agents.administratif.get(`/api/archives/documents/${doc1}`)).body;
    const spons = d.items.find((i: any) => /sponsoring maillot/.test(i.text));
    // lien manuel vers le contrat (montant identique) — l'administratif n'a pas accès aux finances mais a contracts.read
    const l = await agents.administratif.post(`/api/archives/items/${spons.id}/links`).send({ target_type: 'contract', target_id: contract.id });
    expect(l.status).toBe(201);
    expect((await agents.administratif.post(`/api/archives/items/${spons.id}/links`).send({ target_type: 'expense', target_id: 999 })).status).toBe(400);
    expect((await agents.sport.post(`/api/archives/items/${spons.id}/links`).send({ target_type: 'contract', target_id: contract.id })).status).toBe(403);
    const kpi = (await q<any>(`SELECT id FROM kpi_definitions LIMIT 1`))[0];
    await agents.president.post(`/api/archives/items/${spons.id}/links`).send({ target_type: 'kpi', target_id: kpi.id });
    expect((await agents.president.get(`/api/archives/linked?target_type=kpi&target_id=${kpi.id}`)).body[0].id).toBe(spons.id);
    // plan d'action depuis une décision confirmée
    const ac = await agents.president.post(`/api/archives/items/${spons.id}/create-action`).send({ title: 'Renouveler le contrat maillot', responsible: 'Mme Bennani', due_date: '2026-12-31' });
    expect(ac.status).toBe(201);
    expect((await q<any>('SELECT source_item_id FROM actions WHERE id=$1', [ac.body.id]))[0].source_item_id).toBe(spons.id);
    // aucun mouvement financier créé
    expect((await q('SELECT COUNT(*)::int n FROM expenses'))[0].n).toBe(0); expect((await q('SELECT COUNT(*)::int n FROM revenues'))[0].n).toBe(0);
  });

  it('confidentialité : documents et réponses de recherche filtrés selon le rôle', async () => {
    expect((await agents.administratif.post('/api/archives/documents').field('confidentiality', 'restreint').attach('file', Buffer.from('x'), 'a.txt')).status).toBe(403);
    const c = await agents.president.post('/api/archives/documents').field('confidentiality', 'confidentiel').field('title', 'Négociation salariale (confidentiel)')
      .attach('file', Buffer.from('Réunion restreinte du 05/10/2026.\nLe comité décide de revaloriser la prime de l\'entraîneur de 40 000 MAD.', 'utf-8'), 'conf.txt');
    expect(c.status).toBe(403);                                              // le président n'a pas archives.import
    const c2 = await agents.admin.post('/api/archives/documents').field('confidentiality', 'confidentiel').field('title', 'Négociation salariale (confidentiel)')
      .attach('file', Buffer.from('Réunion restreinte du 05/10/2026.\nLe comité décide de revaloriser la prime de l\'entraîneur de 40 000 MAD.', 'utf-8'), 'conf.txt');
    expect(c2.status).toBe(201); docConf = c2.body.id;
    expect((await agents.sport.get(`/api/archives/documents/${docConf}`)).status).toBe(404);
    expect((await agents.sport.get(`/api/archives/documents/${docConf}/file`)).status).toBe(404);
    expect((await agents.sport.get('/api/archives/documents')).body.some((d: any) => d.id === docConf)).toBe(false);
    const sr = (await agents.sport.post('/api/archives/search').send({ question: 'Quelles décisions concernent la prime de l’entraîneur ?' })).body;
    expect(JSON.stringify(sr)).not.toMatch(/revaloriser/);
    expect(sr.answer).toMatch(/non retrouvée/);
    const pr = (await agents.president.post('/api/archives/search').send({ question: 'Quelles décisions concernent la prime de l’entraîneur ?' })).body;
    const hit = pr.items.find((i: any) => i.document_id === docConf);
    expect(hit).toMatchObject({ meeting_date: '2026-10-05', document_title: 'Négociation salariale (confidentiel)' });
    expect(hit.text).toMatch(/revaloriser la prime/);
    // autre club : aucun accès
    expect((await agents.other.get(`/api/archives/documents/${doc1}`)).status).toBe(404);
    expect((await agents.other.get('/api/archives/documents')).body).toEqual([]);
    // journal des accès
    const log = await q<any>(`SELECT action FROM document_access_log WHERE document_id=$1`, [doc1]);
    expect(log.map((l) => l.action)).toContain('consultation');
  });

  it('recherche sourcée : réponses avec document, date et page ; « non retrouvée » sinon', async () => {
    const r = (await agents.admin.post('/api/archives/search').send({ question: 'Quels sont les problèmes récurrents concernant les terrains des jeunes ?' })).body;
    expect(r.recurring[0].occurrences).toBe(2);
    expect(r.recurring[0].items.map((i: any) => i.meeting_date).sort()).toEqual(['2026-09-15', '2026-10-20']);
    const fin = (await agents.admin.post('/api/archives/search').send({ question: 'Quelles décisions financières ont été prises en 2026 ?' })).body;
    expect(fin.items.length).toBeGreaterThanOrEqual(2);
    expect(fin.items.every((i: any) => i.kind === 'decision' && i.document_title && i.source_passage)).toBe(true);
    const none = (await agents.admin.post('/api/archives/search').send({ question: 'Quelles décisions ont été prises sur la vidéo-assistance ?' })).body;
    expect(none.items).toEqual([]); expect(none.answer).toMatch(/non retrouvée/);
  });

  it('tableau de bord des décisions et export', async () => {
    const d = (await agents.president.get('/api/archives/dashboard')).body;
    expect(d.decisions_total).toBeGreaterThanOrEqual(3);
    expect(d.impact_financier).toBeGreaterThanOrEqual(2);
    expect(d.validation_comite).toBe(1);
    const x = await agents.president.get('/api/archives/export.xlsx');
    expect(x.status).toBe(200); expect(x.headers['content-type']).toMatch(/spreadsheet/);
    expect((await agents.sport.get('/api/archives/export.xlsx')).status).toBe(403);
    const audit = await q<any>(`SELECT action FROM audit_log WHERE entity IN ('meeting_documents','meeting_items')`);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['import', 'validate', 'reject', 'update', 'link', 'export']));
  });

  it('changement de confidentialité : motif obligatoire et tracé', async () => {
    const d = (await agents.admin.get(`/api/archives/documents/${doc2}`)).body;
    const body = { title: d.title, meeting_type: d.meeting_type, meeting_date: d.meeting_date, confidentiality: 'comite' };
    expect((await agents.admin.put(`/api/archives/documents/${doc2}`).send(body)).status).toBe(400);
    expect((await agents.admin.put(`/api/archives/documents/${doc2}`).send({ ...body, reason: 'Contient des éléments budgétaires' })).status).toBe(200);
    expect((await agents.sport.get(`/api/archives/documents/${doc2}`)).status).toBe(404);
    expect((await q<any>(`SELECT reason FROM audit_log WHERE action='confidentiality'`))[0].reason).toBe('Contient des éléments budgétaires');
  });

  it('suppression d’un document : permission, éléments et fichier retirés, plans d’action conservés, trace d’audit', async () => {
    expect((await agents.sport.delete(`/api/archives/documents/${doc1}`).send({})).status).toBe(403);
    expect((await agents.other.delete(`/api/archives/documents/${doc1}`).send({})).status).toBe(404);   // autre club
    const att = (await q<any>('SELECT attachment_id FROM meeting_documents WHERE id=$1', [doc1]))[0].attachment_id;
    const r = await agents.admin.delete(`/api/archives/documents/${doc1}`).send({ reason: 'Mauvaise version' });
    expect(r.status).toBe(200); expect(r.body.actions_conservees).toBe(1);
    expect((await q('SELECT COUNT(*)::int n FROM meeting_items WHERE document_id=$1', [doc1]))[0].n).toBe(0);
    expect((await q('SELECT COUNT(*)::int n FROM attachments WHERE id=$1', [att]))[0].n).toBe(1);            // conservé jusqu'au vidage de la corbeille
    expect((await q<any>(`SELECT source_item_id FROM actions WHERE title='Renouveler le contrat maillot'`))[0].source_item_id).toBeNull();
    expect((await q<any>(`SELECT reason FROM audit_log WHERE action='delete' AND entity='meeting_documents'`))[0].reason).toBe('Mauvaise version');
    expect((await agents.admin.get(`/api/archives/documents/${doc1}`)).status).toBe(404);
    // corbeille : restauration complète (éléments, liens), puis suppression et vidage définitif (fichier effacé)
    const t = (await agents.admin.get('/api/corbeille')).body.find((x: any) => x.entity === 'meeting_documents' && x.entity_id === doc1);
    expect(t.summary.length).toBeGreaterThan(0);
    expect((await agents.admin.post(`/api/corbeille/${t.id}/restore`)).status).toBe(200);
    expect((await agents.admin.get(`/api/archives/documents/${doc1}`)).body.items.length).toBeGreaterThan(0);
    expect((await q<any>(`SELECT source_item_id FROM actions WHERE title='Renouveler le contrat maillot'`))[0].source_item_id).not.toBeNull();   // lien rétabli
    const r2 = await agents.admin.delete(`/api/archives/documents/${doc1}`).send({ reason: 'Mauvaise version' });
    const t2 = (await agents.admin.get('/api/corbeille')).body.find((x: any) => x.entity === 'meeting_documents' && !x.restored_at);
    expect(r2.status).toBe(200);
    expect((await agents.admin.delete(`/api/corbeille/${t2.id}`)).body.files_deleted).toBe(1);
    expect((await q('SELECT COUNT(*)::int n FROM attachments WHERE id=$1', [att]))[0].n).toBe(0);
  });
});
