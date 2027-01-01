// Import des feuilles de match : lecture (PDF texte, colonnes décalées, mises en page variées), rapprochement des joueurs,
// contrôles de cohérence, et flux complet par l'API (brouillon → corrections → validation par parties → statistiques officielles).
// Toutes les feuilles sont FICTIVES et générées par les tests.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { nameSimilarity, teamSimilarity, computeMinutes } from '../src/lib/matchsheet.js';
import { extractFromPdf } from '../src/lib/sheet-pipeline.js';
import { buildDraft, computeChecks, matchRoster, type Ctx } from '../src/lib/sheet-draft.js';
import { sheetTwoColumns, sheetSequential } from './fixtures/sheets.js';
import { truth, sheetTable, sheetFrmf } from './fixtures/sheets2.js';
import { pool, migrate, q } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';

const CLUB = 'FC Test Feuilles';
const V = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const ctx0 = (roster: Ctx['roster'] = [], extra: Partial<Ctx> = {}): Ctx => ({ clubNames: [CLUB], roster, aliases: new Map(), season: { start_date: '2026-07-01', end_date: '2027-06-30' }, ...extra });

describe('Similarité des noms', () => {
  it('ordre, accents, particules, initiales, nom seul', () => {
    expect(nameSimilarity('EL AMRANI Youssef', 'Youssef El Amrani')).toBeGreaterThanOrEqual(0.95);
    expect(nameSimilarity('ELAMRANI Youssef', 'Youssef El Amrani')).toBeGreaterThanOrEqual(0.75);
    expect(nameSimilarity('Y. EL AMRANI', 'Youssef El Amrani')).toBeGreaterThanOrEqual(0.75);
    expect(nameSimilarity('Réda LAHLOU', 'Reda Lahlou')).toBe(1);
    expect(nameSimilarity('AÏT LHOU Brahim', 'Brahim Ait Lhou')).toBeGreaterThanOrEqual(0.95);
    expect(nameSimilarity('TAHIRI Omar', 'Karim Ziani')).toBeLessThan(0.3);
  });
  it("noms d'équipe : mots génériques et sigles", () => {
    expect(teamSimilarity('FC Démonstration', 'Football Club Démonstration')).toBeGreaterThanOrEqual(0.9);
    expect(teamSimilarity('HUSA', 'Hassania Union Sport Agadir')).toBeGreaterThanOrEqual(0.9);
    expect(teamSimilarity('Olympique Fictif', 'FC Démonstration')).toBeLessThan(0.5);
    expect(teamSimilarity('Najah Souss', 'Hilal Souss')).toBeLessThan(0.6);
  });
});

describe('Rapprochement des joueurs (jamais de création ni de fusion automatique)', () => {
  const roster = [{ id: 1, full_name: 'Ayoub Bouzid', usual_number: 9 }, { id: 2, full_name: 'Amine Bouzid', usual_number: 17 }, { id: 3, full_name: 'Youssef El Amrani', license_number: '26100101' }, { id: 4, full_name: 'Nabil Kabbaj' }];
  const ctx = ctx0(roster);
  it('noms proches : « BOUZID » seul est ambigu, le prénom départage', () => {
    expect(matchRoster({ name: 'BOUZID', license: null, number: null }, ctx).status).toBe('ambigu');
    expect(matchRoster({ name: 'BOUZID Ayoub', license: null, number: 9 }, ctx)).toMatchObject({ status: 'confirme', method: 'nom_exact' });
    expect(matchRoster({ name: 'BOUZID Amine', license: null, number: 17 }, ctx).candidates[0].id).toBe(2);
  });
  it('licence et alias mémorisé : correspondance certaine', () => {
    expect(matchRoster({ name: 'NOM ILLISIBLE', license: '26100101', number: 2 }, ctx)).toMatchObject({ status: 'confirme', method: 'licence' });
    expect(matchRoster({ name: 'B. Ayoub', license: null, number: null }, ctx0(roster, { aliases: new Map([['b. ayoub', 1]]) }))).toMatchObject({ status: 'confirme', method: 'alias' });
  });
  it('orthographe différente (OCR) : proposition à confirmer, pas d’attribution silencieuse', () => {
    const m = matchRoster({ name: 'KABBAI Nabil', license: null, number: 14 }, ctx);
    expect(m.status).toBe('propose'); expect(m.candidates[0].id).toBe(4);
  });
  it('joueur inconnu : aucune correspondance, aucune création', () => {
    expect(matchRoster({ name: 'OUBAHA Hamza', license: null, number: 3 }, ctx).status).toBe('aucun');
  });
});

describe('Calcul des minutes', () => {
  it('titulaires, remplaçants entrés, non entrés, carton rouge', () => {
    const r = computeMinutes([{ number: 7, starter: true }, { number: 14, starter: false }, { number: 4, starter: true }, { number: 16, starter: false }, { number: 9, starter: true }],
      [{ type: 'remplacement', minute: 60, number: 7, numberIn: 14 }, { type: 'carton_rouge', minute: 75, number: 4 }], 90);
    expect(r.map((x) => x.minutes)).toEqual([60, 30, 75, 0, 90]);
  });
  it('entrée sans minute : à compléter (jamais 0 par défaut)', () => {
    expect(computeMinutes([{ number: 14, starter: false }], [{ type: 'remplacement', minute: null, number: 7, numberIn: 14 }], 90)[0]).toMatchObject({ entered: true, minutes: null });
  });
});

describe('Extraction : PDF texte', () => {
  const t = truth(CLUB);
  const check = (s: any) => {
    expect(V(s.date)).toBe('2026-10-12'); expect(V(s.competition)).toBe('Championnat Division Amateur 2'); expect(V(s.round)).toBe('Journée 7');
    expect(V(s.home.name)).toBe(CLUB); expect(V(s.away.name)).toBe('Olympique Fictif'); expect(V(s.score)).toEqual({ home: 2, away: 1 }); expect(V(s.halftime)).toEqual({ home: 1, away: 0 });
    for (const [side, list] of [['home', t.homePlayers], ['away', t.awayPlayers]] as const) {
      expect(s[side].players).toHaveLength(list.length);
      for (const p of list) {
        const g = s[side].players.find((x: any) => V(x.number) === p.n);
        expect(g, `${side} n°${p.n}`).toBeTruthy();
        expect(V(g.name)).toBe(`${p.nom} ${p.prenom}`); expect(V(g.starter)).toBe(p.starter); expect(V(g.license)).toBe(p.lic);
      }
    }
    const ev = s.events.map((e: any) => [V(e.minute), V(e.side), V(e.type), V(e.number), V(e.numberIn)]).sort((a: any, b: any) => a[0] - b[0]);
    expect(ev).toEqual(t.events.map((e) => [e.min, e.side, e.type, e.n, e.nIn ?? null]));
    // chaque valeur garde sa provenance (page, texte source, confiance)
    expect(s.date.prov).toMatchObject({ page: 1, method: 'texte' }); expect(s.date.prov.source).toContain('12/10/2026');
  };
  it('tableau à colonnes (licence, date de naissance, entrée/sortie, tableau des événements)', async () => {
    const { sheet, doc } = await extractFromPdf(new Uint8Array(await sheetTable(t)));
    expect(doc.method).toBe('texte'); check(sheet);
    expect(sheet.events.find((e) => V(e.minute) === 60)!.flags).toContain('confirme_par_tableau');
  });
  it('colonnes décalées, numéro en fin de ligne, cellules collées', async () => {
    check((await extractFromPdf(new Uint8Array(await sheetTable(t, { jitter: 9, numberLast: true, seed: 7 })))).sheet);
  });
  it('anciennes mises en page : deux colonnes et séquentielle', async () => {
    const a = (await extractFromPdf(new Uint8Array(await sheetTwoColumns(CLUB)))).sheet;
    expect(a.home.players).toHaveLength(15); expect(a.home.players.filter((p) => V(p.starter))).toHaveLength(11); expect(a.away.players.filter((p) => V(p.starter))).toHaveLength(11);
    expect(a.events.map((e) => [V(e.minute), V(e.side), V(e.type), V(e.number), V(e.numberIn)]).sort((x: any, y: any) => x[0] - y[0])).toEqual([
      [23, 'home', 'but', 9, null], [40, 'home', 'carton_jaune', 4, null], [55, 'away', 'but', 10, null], [60, 'home', 'remplacement', 7, 14],
      [62, 'away', 'carton_jaune', 5, null], [70, 'away', 'remplacement', 11, 16], [78, 'home', 'but_penalty', 14, null], [85, 'home', 'remplacement', 9, 15]]);
    const b = (await extractFromPdf(new Uint8Array(await sheetSequential(CLUB)))).sheet;
    expect(V(b.away.name)).toBe(CLUB); expect(V(b.score)).toEqual({ home: 1, away: 3 }); expect(V(b.round)).toBe('1/8 de finale');
    expect(b.away.players.filter((p) => V(p.starter))).toHaveLength(11);
    expect(b.events.filter((e) => V(e.type) === 'but').map((e) => [V(e.side), V(e.minute), V(e.number)])).toEqual([['home', 12, 9], ['away', 30, 9], ['away', 52, 10], ['away', 88, 14]]);
    expect(b.events.find((e) => V(e.type) === 'remplacement')).toMatchObject({ minute: { value: 65 }, number: { value: 7 }, numberIn: { value: 14 } });
  });
  it('PDF sans texte et sans OCR : signalé, aucune donnée inventée', async () => {
    const PDFDocument = (await import('pdfkit')).default;
    const buf: Buffer = await new Promise((res) => { const d = new PDFDocument(); const c: Buffer[] = []; d.on('data', (x) => c.push(x)); d.on('end', () => res(Buffer.concat(c))); d.rect(50, 50, 200, 100).fill('#000'); d.end(); });
    const { sheet, doc } = await extractFromPdf(new Uint8Array(buf));
    expect(['vide', 'ocr']).toContain(doc.method);
    expect(V(sheet.date)).toBeNull(); expect(sheet.home.players).toHaveLength(0); expect(sheet.events).toHaveLength(0);
  });
});

describe('Feuille électronique FRMF (réplique fictive du modèle officiel)', () => {
  const t = truth(CLUB);
  it('reconnue comme modèle FRMF ; en-tête, équipes, sigles, score, joueurs T/R, licences, événements', async () => {
    const { sheet } = await extractFromPdf(new Uint8Array(await sheetFrmf(t)));
    expect(sheet.layout).toBe('frmf');
    expect([V(sheet.date), V(sheet.time), V(sheet.season), V(sheet.competition), V(sheet.round), V(sheet.venue), V(sheet.city), V(sheet.referee)])
      .toEqual(['2026-10-12', '15:00', '2026-2027', 'Championnat Division Amateur 2', 'Journée 7', 'Stade Municipal Exemple', 'Ville Fictive', 'ARBITRE Fictif']);
    expect([V(sheet.home.name), V(sheet.home.alias), V(sheet.away.name), V(sheet.away.alias)]).toEqual([CLUB, 'FCTF', 'Olympique Fictif', 'OLF']);
    expect(V(sheet.score)).toEqual({ home: 2, away: 1 });
    for (const [side, list] of [['home', t.homePlayers], ['away', t.awayPlayers]] as const) {
      expect(sheet[side].players).toHaveLength(list.length);
      for (const p of list) {
        const g = sheet[side].players.find((x) => V(x.number) === p.n)!;
        expect(nameSimilarity(V(g.name), `${p.nom} ${p.prenom}`), `${side} ${p.n}`).toBeGreaterThanOrEqual(0.95);
        expect(V(g.starter)).toBe(p.starter); expect(V(g.license)).toMatch(/^\d{6}M\d{2}$/);
      }
    }
    expect(sheet.home.players.find((x) => V(x.number) === 8)!.captain).toBe(true);
    const ev = sheet.events.map((e) => [V(e.minute), V(e.side), V(e.type), V(e.number), V(e.numberIn)]).sort((a: any, b: any) => a[0] - b[0]);
    expect(ev).toEqual(t.events.map((e) => [e.min, e.side, e.type, e.n, e.nIn ?? null]));
    expect(sheet.events.every((e) => !e.flags.length)).toBe(true);
  });
  it('club reconnu par son sigle (ex. « ANSA » pour « Association Najah Souss Agadir »)', async () => {
    const { sheet } = await extractFromPdf(new Uint8Array(await sheetFrmf(truth('Association Najah Souss Agadir'), { shortHome: 'ANSA' })));
    for (const names of [['ANSA'], ['Najah Souss Agadir'], ['Association Najah Souss Agadir']]) expect(buildDraft(sheet, ctx0([], { clubNames: names })).club_side.value).toBe('home');
    expect(buildDraft(sheet, ctx0([], { clubNames: ['Olympique Fictif'] })).club_side.value).toBe('away');
  });
  it('expulsion d’un joueur et d’un officiel, penalty, but contre son camp', async () => {
    const t2 = truth(CLUB); t2.events.push({ min: 88, side: 'away', type: 'but_csc', n: 3 }); t2.score = [3, 1];
    const { sheet } = await extractFromPdf(new Uint8Array(await sheetFrmf(t2, { red: [{ side: 'away', n: 4, min: 80 }, { side: 'home', n: 8, min: 89, role: 'Officiel' }] })));
    expect(sheet.events.find((e) => V(e.type) === 'carton_rouge')).toMatchObject({ minute: { value: 80 }, side: { value: 'away' }, number: { value: 4 } });
    expect(sheet.warnings.join(' ')).toMatch(/officiel d'équipe/);
    expect(sheet.events.find((e) => V(e.type) === 'but_penalty')).toMatchObject({ minute: { value: 78 }, number: { value: 14 } });
    const csc = sheet.events.find((e) => V(e.type) === 'but_csc')!;
    expect(csc.flags).toContain('csc_equipe_a_verifier');
  });
});

describe('Contrôles de cohérence', () => {
  const t = truth(CLUB);
  it('score contredit par les buts : bloquant, jamais corrigé en silence ; levé seulement par une décision commentée', async () => {
    const { sheet } = await extractFromPdf(new Uint8Array(await sheetTable(t, { scoreOverride: [3, 1] })));
    const draft = buildDraft(sheet, ctx0(), { team_id: 1, competition_id: 1 });
    expect(draft.match.score_home.value).toBe(3);                       // valeur lue conservée telle quelle
    const c = computeChecks(draft, ctx0()).find((x) => x.id === 'score_buts')!;
    expect(c).toMatchObject({ severity: 'bloquant', section: 'evenements' });
    draft.resolutions.score_buts = { accepted: true, comment: 'Un but non attribué sur la feuille officielle' };
    expect(computeChecks(draft, ctx0()).find((x) => x.id === 'score_buts')!.severity).toBe('attention');
  });
  it('remplacement incohérent, événement en double, joueur absent, date hors saison, match ciblé différent', async () => {
    const { sheet } = await extractFromPdf(new Uint8Array(await sheetTable(t, { extraEvents: [{ min: 88, side: 'home', type: 'remplacement', n: 3, nIn: 14 }, { min: 23, side: 'home', type: 'but', n: 9 }, { min: 50, side: 'home', type: 'carton_jaune', n: 33 }] })));
    const ctx = ctx0([], { season: { start_date: '2027-07-01', end_date: '2028-06-30' }, target: { id: 5, match_date: '2026-10-19', opponent: 'Autre Adversaire', home: true } });
    const ids = computeChecks(buildDraft(sheet, ctx, { team_id: 1, competition_id: 1 }), ctx).filter((c) => c.severity === 'bloquant').map((c) => c.id.split(':')[0]);
    expect(ids).toEqual(expect.arrayContaining(['rempl_entrant_deja', 'ev_double', 'ev_joueur', 'date_saison', 'cible_date', 'cible_adversaire', 'score_buts']));
  });
});

// ------------------------------------------------------------------------------------------------------------- API
describe("Flux complet par l'API", () => {
  const app = createApp(); let admin: ReturnType<typeof request.agent>; let season: number; let team: number; let comp: number;
  const t = truth('Football Club Test Feuilles');
  let pdf: Buffer; let impId: number;
  const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: 'MotDePasse2026' })).status).toBe(200); return a; };
  beforeAll(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); await migrate(false);
    await createClubWithAdmin({ club_name: CLUB, level: 'amateur', admin_email: 'a@f.test', admin_name: 'Admin', admin_password: 'MotDePasse2026' });
    admin = await login('a@f.test');
    for (const [email, role] of [['f@f.test', 'formation'], ['au@f.test', 'auditeur'], ['s@f.test', 'sport']]) await admin.post('/api/users').send({ email, full_name: role, role, password: 'MotDePasse2026' });
    season = (await admin.post('/api/seasons').send({ label: '2026-2027', start_date: '2026-07-01', end_date: '2027-06-30' })).body.id;
    team = (await q<any>('SELECT id FROM teams LIMIT 1'))[0].id;
    comp = (await admin.post('/api/competitions').send({ season_id: season, team_id: team, name: 'Championnat Division Amateur 2', type: 'championnat', match_duration: 90 })).body.id;
    for (const n of ['Yassine Benali', 'Youssef El Amrani', 'Ayoub Bouzid', 'Amine Bouzid', 'Reda Lahlou', 'Nabil Kabbaj', 'Anas Naciri', 'Karim Ziani', 'Omar Tahiri', 'Ilyas Saidi', 'Mehdi Idrissi', 'Brahim Ait Lhou', 'Adam Fares', 'Taha Moussaoui'])
      await admin.post('/api/players').send({ full_name: n, team_id: team, active: true });
    pdf = await sheetTable(t);
  });
  afterAll(async () => { await pool.end(); });

  it('permissions : la formation ne peut pas importer, l’auditeur lit sans modifier', async () => {
    const f = await login('f@f.test');
    expect((await f.post('/api/match-imports').field('season_id', String(season)).attach('file', pdf, 'feuille.pdf')).status).toBe(403);
  });
  it('refuse un fichier qui n’est pas un PDF', async () => {
    expect((await admin.post('/api/match-imports').field('season_id', String(season)).attach('file', Buffer.from('bonjour'), 'x.pdf')).status).toBe(400);
  });

  it('dépôt : brouillon créé, rien dans les statistiques officielles', async () => {
    const r = await admin.post('/api/match-imports').field('season_id', String(season)).attach('file', pdf, 'feuille.pdf');
    expect(r.status).toBe(201); impId = r.body.id;
    expect(r.body).toMatchObject({ status: 'brouillon', method: 'texte', validated_sections: [] });
    expect(r.body.draft.club_side.value).toBe('home'); expect(r.body.draft.competition_id).toBe(comp);
    expect((await q<any>('SELECT COUNT(*)::int n FROM matches'))[0].n).toBe(0);
    const p = (n: number) => r.body.draft.players.find((x: any) => x.side === 'home' && x.number.value === n);
    expect(p(9).match).toMatchObject({ status: 'confirme', method: 'nom_exact' });           // BOUZID Ayoub
    expect(p(17).match.candidates[0].full_name).toBe('Amine Bouzid');
    expect(p(3).match.status).toBe('aucun');                                                    // OUBAHA : absent de l'effectif
    expect(p(3).decision.kind).toBe('unresolved');
    expect(r.body.checks.some((c: any) => c.id === 'joueurs_absents' && c.severity === 'bloquant' && c.ref.split(',').includes(p(3).key))).toBe(true);
    const au = await login('au@f.test');
    expect((await au.get(`/api/match-imports/${impId}`)).status).toBe(200);
    expect((await au.put(`/api/match-imports/${impId}/draft`).send({ draft: r.body.draft })).status).toBe(403);
    expect((await admin.get(`/api/match-imports/${impId}/file`)).headers['content-type']).toContain('application/pdf');
  });

  it('même document déposé deux fois : refusé sans confirmation explicite', async () => {
    const r = await admin.post('/api/match-imports').field('season_id', String(season)).attach('file', pdf, 'feuille.pdf');
    expect(r.status).toBe(409); expect(r.body.details.code).toBe('doublon'); expect(r.body.details.imports[0].id).toBe(impId);
  });

  let validatedDraft: any;
  it('validation partielle : seulement les informations du match, puis composition et événements', async () => {
    let v = (await admin.get(`/api/match-imports/${impId}`)).body;
    expect((await admin.post(`/api/match-imports/${impId}/validate`).send({ sections: ['composition'] })).status).toBe(422);
    const okMatch = await admin.post(`/api/match-imports/${impId}/validate`).send({ sections: ['match'] });
    expect(okMatch.status).toBe(200); expect(okMatch.body.status).toBe('partiel');
    const m = (await q<any>('SELECT * FROM matches'))[0];
    expect(m).toMatchObject({ opponent: 'Olympique Fictif', goals_for: 2, goals_against: 1, home: true, data_origin: 'import_feuille', import_id: impId, minutes_complete: false });
    expect((await q<any>('SELECT COUNT(*)::int n FROM appearances'))[0].n).toBe(0);

    // corrections : créer explicitement les joueurs inconnus, confirmer les propositions
    v = okMatch.body;
    const blocked = await admin.post(`/api/match-imports/${impId}/validate`).send({ sections: ['composition', 'evenements'] });
    expect(blocked.status).toBe(422);
    const draft = v.draft;
    for (const p of draft.players.filter((x: any) => x.side === 'home')) {
      if (p.decision.kind === 'unresolved') p.decision = { kind: 'create', player_id: null, confirmed: true, create_name: p.name.value };
      else if (!p.decision.confirmed) p.decision.confirmed = true;
    }
    const saved = await admin.put(`/api/match-imports/${impId}/draft`).send({ draft });
    expect(saved.status).toBe(200);
    expect(saved.body.checks.filter((c: any) => c.severity === 'bloquant' && c.section !== 'match')).toEqual([]);
    validatedDraft = saved.body.draft;
    const ok = await admin.post(`/api/match-imports/${impId}/validate`).send({ sections: ['composition', 'evenements'] });
    expect(ok.status).toBe(200); expect(ok.body.status).toBe('valide'); expect(ok.body.validated_by_name).toBe('Admin');
    expect(ok.body.history).toHaveLength(2);
  });

  it('les données enregistrées sont exactement les données validées', async () => {
    const mid = (await q<any>('SELECT id FROM matches'))[0].id;
    const apps = await q<any>(`SELECT a.*, p.full_name FROM appearances a JOIN players p ON p.id=a.player_id WHERE match_id=$1`, [mid]);
    const home = validatedDraft.players.filter((p: any) => p.side === 'home');
    expect(apps).toHaveLength(home.length);
    for (const p of home) {
      const a = apps.find((x: any) => x.shirt_number === p.number.value);
      expect(a, `n°${p.number.value}`).toBeTruthy(); expect(a.starter).toBe(p.starter.value); expect(a.import_id).toBe(impId);
    }
    const mins = (n: string) => apps.find((x: any) => x.full_name === n)?.minutes;
    expect(mins('Anas Naciri')).toBe(60); expect(mins('Nabil Kabbaj')).toBe(30); expect(mins('Ayoub Bouzid')).toBe(85); expect(mins('Amine Bouzid')).toBe(5); expect(mins('Yassine Benali')).toBe(90);
    expect(apps.find((x: any) => x.full_name === 'RAMI Ismaïl')).toMatchObject({ minutes: 0, starter: false });   // créé explicitement
    expect((await q<any>('SELECT minutes_complete FROM matches WHERE id=$1', [mid]))[0].minutes_complete).toBe(true);
    const evs = await q<any>('SELECT * FROM match_events WHERE match_id=$1 ORDER BY minute', [mid]);
    expect(evs.map((e) => [e.minute, e.type, e.ours])).toEqual(t.events.map((e) => [e.min, e.type, e.side === 'home']));
    expect(evs.find((e) => e.minute === 85)).toMatchObject({ player_name: 'BOUZID Ayoub', player_in_name: 'BOUZID Amine' });
    const stats = (await admin.get(`/api/players/stats?season_id=${season}`)).body;
    expect(stats.find((x: any) => x.full_name === 'Nabil Kabbaj')).toMatchObject({ buts: 1, entrees: 1, minutes: 30 });
    expect(stats.find((x: any) => x.full_name === 'Karim Ziani')).toMatchObject({ cartons_jaunes: 1, titularisations: 1 });
    const k = (await admin.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).body;
    expect(k.sport.mensuel).toMatchObject({ matchs: 1, victoires: 1, points: 3 });
    // traçabilité
    const audit = await q<any>(`SELECT action FROM audit_log WHERE entity='match_sheet_imports' ORDER BY id`);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['import', 'update', 'validate']));
    expect((await admin.put(`/api/match-imports/${impId}/draft`).send({ draft: validatedDraft })).status).toBe(409);   // plus modifiable
  });

  it('ré-import : noms mémorisés reconnus ; données validées jamais écrasées sans comparaison ni confirmation', async () => {
    const r = await admin.post('/api/match-imports').field('season_id', String(season)).field('allow_duplicate', '1').attach('file', pdf, 'feuille-bis.pdf');
    expect(r.status).toBe(201);
    const home = r.body.draft.players.filter((p: any) => p.side === 'home');
    expect(home.every((p: any) => p.match.status === 'confirme')).toBe(true);
    expect(r.body.official.appearances.length).toBeGreaterThan(0);                // comparaison possible avec l'officiel
    // modification : score corrigé à 3-1 avec un but ajouté manuellement
    const d = r.body.draft;
    d.match.score_home.value = 3;
    d.events.push({ id: 'm1', origin: 'manuel', include: true, flags: [], type: { value: 'but' }, minute: { value: 89 }, side: { value: 'home' }, number: { value: 10 }, name: { value: null }, numberIn: { value: null }, nameIn: { value: null } });
    const s = await admin.put(`/api/match-imports/${r.body.id}/draft`).send({ draft: d });
    expect(s.body.corrections.map((c: any) => c.field)).toContain('match.score_home');
    const c1 = await admin.post(`/api/match-imports/${r.body.id}/validate`).send({ sections: ['match', 'composition', 'evenements'] });
    expect(c1.status).toBe(409); expect(c1.body.details.code).toBe('remplacement'); expect(c1.body.details.existing.match.goals_for).toBe(2);
    expect((await q<any>('SELECT goals_for FROM matches'))[0].goals_for).toBe(2);                 // rien n'a changé
    const c2 = await admin.post(`/api/match-imports/${r.body.id}/validate`).send({ sections: ['match', 'composition', 'evenements'], confirm_replace: true });
    expect(c2.status).toBe(200);
    expect((await q<any>('SELECT goals_for FROM matches'))[0].goals_for).toBe(3);
    expect((await q<any>('SELECT COUNT(*)::int n FROM matches'))[0].n).toBe(1);
    expect((await q<any>('SELECT status, replaced_by FROM match_sheet_imports WHERE id=$1', [impId]))[0]).toMatchObject({ status: 'remplace', replaced_by: r.body.id });
    const prev = (await q<any>('SELECT previous FROM match_sheet_validations WHERE import_id=$1', [r.body.id]))[0].previous;
    expect(prev.match.goals_for).toBe(2);                                                          // anciennes valeurs conservées
  });

  it('match ciblé différent du document : bloquant ; annulation d’un brouillon', async () => {
    const other = (await admin.post('/api/matches').send({ competition_id: comp, match_date: '2026-11-02', opponent: 'Équipe Différente', home: false })).body.id;
    const r = await admin.post('/api/match-imports').field('season_id', String(season)).field('allow_duplicate', '1').field('target_match_id', String(other)).attach('file', pdf, 'feuille.pdf');
    expect(r.body.checks.filter((c: any) => c.severity === 'bloquant').map((c: any) => c.id)).toEqual(expect.arrayContaining(['cible_date', 'cible_adversaire', 'cible_domicile']));
    expect((await admin.post(`/api/match-imports/${r.body.id}/validate`).send({ sections: ['match'] })).status).toBe(422);
    expect((await admin.post(`/api/match-imports/${r.body.id}/cancel`).send({ reason: 'Mauvais document' })).status).toBe(200);
    expect((await q<any>('SELECT opponent FROM matches WHERE id=$1', [other]))[0].opponent).toBe('Équipe Différente');
  });

  it('suppression : joueur avec participations (confirmation), imports en brouillon, remplacés ou validés (match supprimé seulement sur confirmation)', async () => {
    // joueur ayant joué : refus sans confirmation, puis suppression explicite
    const kab = (await q<any>(`SELECT id FROM players WHERE full_name='Nabil Kabbaj'`))[0].id;
    const p1 = await admin.delete(`/api/players/${kab}`).send({ reason: 'Doublon' });
    expect(p1.status).toBe(409); expect(p1.body.details).toMatchObject({ code: 'participations', count: 1 });
    expect((await admin.delete(`/api/players/${kab}`).send({ force: true })).status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM appearances WHERE player_id=$1', [kab]))[0].n).toBe(0);
    // auditeur : aucune suppression
    const au = await login('au@f.test');
    const all = await q<any>('SELECT id, status FROM match_sheet_imports ORDER BY id');
    expect((await au.delete(`/api/match-imports/${all[0].id}`).send({})).status).toBe(403);
    // brouillon annulé et import remplacé : supprimés, le match officiel n'est pas touché
    for (const imp of all.filter((x) => x.status === 'annule' || x.status === 'remplace')) {
      const r = await admin.delete(`/api/match-imports/${imp.id}`).send({ reason: 'Nettoyage' });
      expect(r.status).toBe(200); expect(r.body.match_deleted).toBe(false);
    }
    expect((await q<any>(`SELECT COUNT(*)::int n FROM matches WHERE opponent='Olympique Fictif'`))[0].n).toBe(1);
    // match supprimé depuis la liste des matchs : son import part avec lui ; restauration complète (liens croisés rétablis)
    const cur = (await q<any>(`SELECT id, attachment_id FROM match_sheet_imports WHERE status='valide'`))[0];
    const mid = (await q<any>(`SELECT id FROM matches WHERE opponent='Olympique Fictif'`))[0].id;
    const before = JSON.parse(JSON.stringify({ m: await q('SELECT * FROM matches WHERE id=$1', [mid]), a: await q('SELECT * FROM appearances WHERE match_id=$1 ORDER BY player_id', [mid]), i: await q('SELECT * FROM match_sheet_imports WHERE id=$1', [cur.id]) }));
    const imp = (await admin.get(`/api/deletion/matches/${mid}`)).body;
    expect(imp.allowed).toBe(true);
    expect(imp.with.map((w: any) => w.table)).toEqual(expect.arrayContaining(['appearances', 'match_events', 'match_sheet_imports']));
    const dm = await admin.delete(`/api/deletion/matches/${mid}`).send({});
    expect(dm.status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM match_sheet_imports WHERE id=$1', [cur.id]))[0].n).toBe(0);
    { const rr = await admin.post(`/api/corbeille/${dm.body.trash_id}/restore`); expect(rr.status).toBe(200); }
    const after = JSON.parse(JSON.stringify({ m: await q('SELECT * FROM matches WHERE id=$1', [mid]), a: await q('SELECT * FROM appearances WHERE match_id=$1 ORDER BY player_id', [mid]), i: await q('SELECT * FROM match_sheet_imports WHERE id=$1', [cur.id]) }));
    expect(after).toEqual(before);
    // import validé : refus tant que la suppression du match n'est pas confirmée
    const r1 = await admin.delete(`/api/match-imports/${cur.id}`).send({});
    expect(r1.status).toBe(409); expect(r1.body.details.code).toBe('officiel'); expect(r1.body.details.match.players).toBeGreaterThan(0);
    expect((await q<any>(`SELECT COUNT(*)::int n FROM matches WHERE opponent='Olympique Fictif'`))[0].n).toBe(1);
    const r2 = await admin.delete(`/api/match-imports/${cur.id}`).send({ delete_official: true, reason: 'Mauvaise feuille' });
    expect(r2.status).toBe(200); expect(r2.body.match_deleted).toBe(true);
    expect((await q<any>(`SELECT COUNT(*)::int n FROM matches WHERE opponent='Olympique Fictif'`))[0].n).toBe(0);
    expect((await q<any>('SELECT COUNT(*)::int n FROM match_sheet_imports'))[0].n).toBe(0);
    const audit = await q<any>(`SELECT entity, before FROM audit_log WHERE action='delete' ORDER BY id`);
    expect(audit.map((a) => a.entity)).toEqual(expect.arrayContaining(['players', 'match_sheet_imports']));
    // copie complète dans la corbeille (match, composition, événements) : restaurable
    const trash = (await q<any>(`SELECT id, rows FROM deleted_records WHERE id=$1`, [r2.body.trash_id]))[0];
    const g = (t: string) => trash.rows.find((x: any) => x.table === t)?.rows ?? [];
    expect(g('matches')[0].goals_for).toBe(3); expect(g('appearances').length).toBeGreaterThan(0); expect(g('match_events').length).toBeGreaterThan(0);
    // les PDF restent tant que la corbeille n'est pas vidée, puis sont effacés
    expect((await q<any>('SELECT COUNT(*)::int n FROM attachments'))[0].n).toBeGreaterThan(0);
    for (const t of (await admin.get('/api/corbeille')).body) expect((await admin.delete(`/api/corbeille/${t.id}`)).status).toBe(200);
    expect((await q<any>('SELECT COUNT(*)::int n FROM attachments'))[0].n).toBe(0);
  });
});
