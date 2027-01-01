// =====================================================================
// Importation des feuilles de match (PDF texte ou scanné).
// Flux : dépôt du PDF → extraction (texte/OCR) → brouillon → corrections et rapprochements → validation par parties.
// Les statistiques officielles (matchs, compositions, événements) ne sont écrites qu'à la validation.
// Le PDF original, la lecture brute, les corrections, l'auteur et les dates sont conservés.
// =====================================================================
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import { q, one, tx } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError } from '../lib/http.js';
import { zId } from '../lib/crud.js';
import { executeDeletion } from '../lib/deletion.js';
import { scopeOf, isRestricted, inList, assertTeam, assertMatchId } from '../lib/scope.js';
import { norm, nameSimilarity, teamSimilarity } from '../lib/matchsheet.js';
import { extractFromPdf } from '../lib/sheet-pipeline.js';
import { refreshStaleDecisions, buildDraft, applyMatching, computeChecks, blocking, corrections, draftMinutes, SECTIONS, SECTION_LABELS, type Draft, type Ctx, type Section, type DField } from '../lib/sheet-draft.js';
import { storeAttachment, readAttachment, sha256, deleteAttachmentIfUnused } from '../lib/storage.js';
import { ocrAvailable } from '../lib/doctext.js';
import { ensureCompetition } from './activites.js';

export const matchsheets = Router();
const cid = (req: any) => req.user!.club_id as number;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const isPdf = (b: Uint8Array) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

// ------------------------------------------------------------ Contexte de rapprochement
async function context(clubId: number, seasonId: number, targetId: number | null): Promise<Ctx> {
  const club = await one<any>('SELECT name, short_name, sheet_names FROM clubs WHERE id=$1', [clubId]);
  const roster = await q<any>(`SELECT p.id, p.full_name, p.license_number, p.active,
      (SELECT a.shirt_number FROM appearances a WHERE a.player_id=p.id AND a.shirt_number IS NOT NULL GROUP BY a.shirt_number ORDER BY COUNT(*) DESC LIMIT 1) usual_number
    FROM players p WHERE p.club_id=$1 ORDER BY p.active DESC, p.full_name`, [clubId]);
  const aliases = new Map((await q<any>('SELECT alias, player_id FROM player_aliases WHERE club_id=$1', [clubId])).map((a) => [a.alias, a.player_id] as [string, number]));
  const season = await one<any>('SELECT start_date, end_date, label FROM seasons WHERE id=$1 AND club_id=$2', [seasonId, clubId]);
  const target = targetId ? await one<any>('SELECT m.id, m.match_date, m.opponent, m.home FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE m.id=$1 AND c.club_id=$2', [targetId, clubId]) : null;
  return { clubNames: [club.name, club.short_name, ...(club.sheet_names ?? [])].filter(Boolean), roster, aliases, season, target };
}

async function suggestCompetition(clubId: number, seasonId: number, name: string | null) {
  if (!name) return null;
  const comps = await q<any>('SELECT id, name, team_id, sheet_names, match_duration FROM competitions WHERE club_id=$1 AND season_id=$2', [clubId, seasonId]);
  const scored = comps.map((c) => ({ ...c, score: Math.max(norm(c.name) === norm(name) ? 1 : 0, ...(c.sheet_names ?? []).map((x: string) => (norm(x) === norm(name) ? 1 : 0)), nameSimilarity(c.name, name)) })).sort((a, b) => b.score - a.score);
  return scored[0]?.score >= 0.75 ? scored[0] : null;
}

async function officialSnapshot(matchId: number | null, db?: any) {   // db : client de transaction (indispensable dans la version autonome)
  if (!matchId) return null;
  const match = await one<any>(`SELECT m.*, c.name competition_name, c.team_id, t.name team_name FROM matches m JOIN competitions c ON c.id=m.competition_id JOIN teams t ON t.id=c.team_id WHERE m.id=$1`, [matchId], db);
  if (!match) return null;
  const appearances = await q<any>(`SELECT a.*, p.full_name FROM appearances a JOIN players p ON p.id=a.player_id WHERE a.match_id=$1 ORDER BY a.starter DESC, a.shirt_number NULLS LAST, p.full_name`, [matchId], db);
  const events = await q<any>(`SELECT e.*, p.full_name player_full_name, pi.full_name player_in_full_name FROM match_events e LEFT JOIN players p ON p.id=e.player_id LEFT JOIN players pi ON pi.id=e.player_in_id WHERE e.match_id=$1 ORDER BY e.minute NULLS LAST, e.id`, [matchId], db);
  delete match.sheet_data;
  return { match, appearances, events };
}

/** Match officiel probablement concerné (même compétition et même date, ou même date et adversaire proche). */
async function probableMatch(clubId: number, imp: any, db?: any): Promise<number | null> {
  if (imp.match_id ?? imp.target_match_id) return imp.match_id ?? imp.target_match_id;
  const d: Draft = imp.draft; const date = d.match.date.value; if (!date) return null;
  const rows = await q<any>('SELECT m.id, m.opponent, m.competition_id FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE c.club_id=$1 AND m.match_date=$2', [clubId, date], db);
  const opp = d.club_side.value === 'home' ? d.match.away_name.value : d.club_side.value === 'away' ? d.match.home_name.value : null;
  return (rows.find((r) => d.competition_id && r.competition_id === d.competition_id) ?? rows.find((r) => opp && teamSimilarity(r.opponent, opp) >= 0.6))?.id ?? null;
}

/** Restaure ce que le client ne peut pas modifier (valeurs lues, provenance) et marque les champs corrigés. */
function mergeDraft(stored: Draft, incoming: Draft): Draft {
  const fix = <T>(s: DField<T> | undefined, i: DField<T> | undefined): DField<T> => {
    const value = (i?.value ?? null) as T | null; const extracted = s ? s.extracted : null;
    return { value, extracted, prov: s?.prov ?? (i?.value != null ? { page: null, source: 'Saisie manuelle', confidence: 1, method: 'manuel' } : null), ...(s?.flags ? { flags: s.flags } : {}), edited: JSON.stringify(value) !== JSON.stringify(extracted) };
  };
  const out: Draft = structuredClone(stored);
  out.club_side = fix(stored.club_side, incoming.club_side);
  for (const k of Object.keys(stored.match) as (keyof Draft['match'])[]) (out.match as any)[k] = fix((stored.match as any)[k], (incoming.match as any)?.[k]);
  out.officials = stored.officials.map((o, i) => ({ role: o.role, name: fix(o.name, incoming.officials?.[i]?.name) }));
  const inP = new Map((incoming.players ?? []).map((p) => [p.key, p]));
  out.players = stored.players.map((s) => {
    const i = inP.get(s.key); if (!i) return s;
    return { ...s, number: fix(s.number, i.number), name: fix(s.name, i.name), license: fix(s.license, i.license), starter: fix(s.starter, i.starter), minute_in: fix(s.minute_in, i.minute_in), minute_out: fix(s.minute_out, i.minute_out),
      captain: !!i.captain, remember: i.remember !== false,
      decision: i.decision ? { kind: i.decision.kind, player_id: i.decision.player_id ?? null, confirmed: !!i.decision.confirmed, create_name: i.decision.create_name ?? null, create_license: i.decision.create_license ?? null, from_academy: !!i.decision.from_academy } : s.decision };
  });
  // lignes ajoutées à la main (joueur oublié par la lecture)
  for (const i of incoming.players ?? []) if (i.key.startsWith('m') && !stored.players.some((s) => s.key === i.key)) out.players.push({ ...i, number: fix(undefined, i.number), name: fix(undefined, i.name), license: fix(undefined, i.license), starter: fix(undefined, i.starter), minute_in: fix(undefined, i.minute_in), minute_out: fix(undefined, i.minute_out), match: null });
  const inE = new Map((incoming.events ?? []).map((e) => [e.id, e]));
  out.events = stored.events.filter((s) => s.origin !== 'manuel' || inE.has(s.id)).map((s) => {
    const i = inE.get(s.id); if (!i) return s;
    return { ...s, include: !!i.include, type: fix(s.type, i.type), minute: fix(s.minute, i.minute), side: fix(s.side, i.side), number: fix(s.number, i.number), name: fix(s.name, i.name), numberIn: fix(s.numberIn, i.numberIn), nameIn: fix(s.nameIn, i.nameIn) };
  });
  for (const i of incoming.events ?? []) if (i.origin === 'manuel' && !stored.events.some((s) => s.id === i.id))
    out.events.push({ ...i, flags: [], type: fix(undefined, i.type), minute: fix(undefined, i.minute), side: fix(undefined, i.side), number: fix(undefined, i.number), name: fix(undefined, i.name), numberIn: fix(undefined, i.numberIn), nameIn: fix(undefined, i.nameIn) });
  out.competition_id = incoming.competition_id ?? null; out.competition_name = incoming.competition_name ?? null; out.team_id = incoming.team_id ?? null;
  out.duration = Math.min(130, Math.max(20, Number(incoming.duration) || stored.duration));
  out.resolutions = Object.fromEntries(Object.entries(incoming.resolutions ?? {}).filter(([, r]) => r && typeof r.comment === 'string').map(([k, r]) => [k.slice(0, 120), { accepted: !!r.accepted, comment: String(r.comment).slice(0, 500), by: r.by, at: r.at }]));
  return out;
}

async function loadImport(req: any, id: any) {
  const r = await one<any>('SELECT * FROM match_sheet_imports WHERE id=$1 AND club_id=$2', [Number(id), cid(req)]);
  if (!r) throw new HttpError(404, 'Import introuvable.');
  if (isRestricted(req)) { const sc = await scopeOf(req); if (!r.draft?.team_id || !sc!.teams.includes(Number(r.draft.team_id))) throw new HttpError(404, 'Import introuvable.'); }
  return r;
}
async function rosterInScope(req: any, roster: any[]) {
  const sc = await scopeOf(req); if (!sc) return roster;
  const ok = new Set((await q<any>('SELECT id FROM players WHERE club_id=$1 AND (team_id = ANY($2::int[]) OR youth_category_id = ANY($3::int[]))', [cid(req), sc.teams, sc.cats])).map((x) => x.id));
  return roster.filter((r) => ok.has(r.id));
}
async function view(req: any, imp: any) {
  const tp: any[] = [cid(req)];
  const ctx = await context(cid(req), imp.season_id, imp.target_match_id);
  if (!['valide', 'annule', 'remplace'].includes(imp.status) && refreshStaleDecisions(imp.draft, ctx)) imp = { ...imp, checks: computeChecks(imp.draft, ctx) };
  const users = await q<any>('SELECT id, full_name FROM users WHERE id = ANY($1::int[])', [[imp.created_by, imp.updated_by, imp.validated_by].filter(Boolean)]);
  const uname = (x: number | null) => users.find((u) => u.id === x)?.full_name ?? null;
  const history = await q<any>(`SELECT v.id, v.sections, v.at, u.full_name user_name FROM match_sheet_validations v LEFT JOIN users u ON u.id=v.user_id WHERE v.import_id=$1 ORDER BY v.at`, [imp.id]);
  const others = await q<any>(`SELECT id, status, created_at, filename FROM match_sheet_imports WHERE club_id=$1 AND id<>$2 AND (file_sha256=$3 OR (match_id IS NOT NULL AND match_id=$4)) ORDER BY created_at`, [cid(req), imp.id, imp.file_sha256, imp.match_id ?? imp.target_match_id ?? -1]);
  return {
    ...imp, extraction: { doc: imp.extraction.doc, quality: imp.extraction.quality },
    created_by_name: uname(imp.created_by), updated_by_name: uname(imp.updated_by), validated_by_name: uname(imp.validated_by),
    official: await officialSnapshot(await probableMatch(cid(req), imp)),
    roster: (await rosterInScope(req, ctx.roster)).map((r: any) => ({ id: r.id, full_name: r.full_name, usual_number: r.usual_number, license_number: r.license_number, active: r.active })),
    teams: await q(`SELECT id, name FROM teams WHERE club_id=$1${inList('id', (await scopeOf(req))?.teams, tp)} ORDER BY is_first_team DESC, name`, tp),
    competitions: await q('SELECT id, name, team_id, match_duration FROM competitions WHERE club_id=$1 AND season_id=$2 ORDER BY name', [cid(req), imp.season_id]),
    minutes: Object.fromEntries(draftMinutes(imp.draft)), sections: SECTIONS.map((s) => ({ id: s, label: SECTION_LABELS[s], validated: imp.validated_sections.includes(s) })),
    history, related_imports: others, ocr_available: ocrAvailable(),
  };
}

async function newDraft(clubId: number, seasonId: number, targetId: number | null, extraction: any, prefer?: { team_id?: number | null }) {
  const ctx = await context(clubId, seasonId, targetId);
  const target = targetId ? await one<any>('SELECT m.*, c.team_id, c.match_duration FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE m.id=$1', [targetId]) : null;
  const comp = target ? await one<any>('SELECT id, team_id, match_duration, name FROM competitions WHERE id=$1', [target.competition_id]) : await suggestCompetition(clubId, seasonId, extraction.sheet.competition.value);
  const firstTeam = await one<any>('SELECT id FROM teams WHERE club_id=$1 ORDER BY is_first_team DESC, id LIMIT 1', [clubId]);
  const draft = buildDraft(extraction.sheet, ctx, { competition_id: comp?.id ?? null, team_id: prefer?.team_id ?? comp?.team_id ?? firstTeam?.id ?? null, duration: target?.duration ?? comp?.match_duration ?? 90 });
  if (comp && !extraction.sheet.competition.value) draft.competition_name = comp.name;
  return { draft, checks: computeChecks(draft, ctx), ctx };
}

// ------------------------------------------------------------ Dépôt et extraction
matchsheets.post('/match-imports', requirePerm('sport.write'), upload.single('file'), ah(async (req: any, res) => {
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  const buf = new Uint8Array(f.buffer);
  if (!isPdf(buf)) throw new HttpError(400, "Le fichier n'est pas un PDF.");
  const clubId = cid(req);
  const seasonId = Number(req.body.season_id);
  if (!(await one('SELECT 1 FROM seasons WHERE id=$1 AND club_id=$2', [seasonId, clubId]))) throw new HttpError(400, 'Saison invalide.');
  const targetId = req.body.target_match_id ? Number(req.body.target_match_id) : null;
  if (targetId && !(await one('SELECT 1 FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE m.id=$1 AND c.club_id=$2', [targetId, clubId]))) throw new HttpError(400, 'Match ciblé invalide.');
  const hash = sha256(buf);
  // Protection contre l'import répété du même document
  const dups = await q<any>(`SELECT i.id, i.status, i.created_at, i.match_id, u.full_name created_by_name FROM match_sheet_imports i LEFT JOIN users u ON u.id=i.created_by WHERE i.club_id=$1 AND i.file_sha256=$2 AND i.status <> 'annule' ORDER BY i.created_at`, [clubId, hash]);
  if (dups.length && req.body.allow_duplicate !== '1') throw new HttpError(409, 'Ce document a déjà été importé. Ouvrez l’import existant, ou confirmez un nouvel import pour comparer.', { code: 'doublon', imports: dups });

  let extraction;
  try { extraction = await extractFromPdf(buf, { forceOcr: req.body.force_ocr === '1' }); }
  catch (e: any) { throw new HttpError(400, `PDF illisible : ${e?.message ?? e}`); }
  if (extraction.doc.method === 'vide') extraction.sheet.warnings.push(extraction.doc.ocrAvailable ? 'Aucun texte n’a pu être lu sur ce document, même par reconnaissance de caractères.' : 'Ce PDF ne contient pas de texte et la reconnaissance de caractères (OCR) n’est pas disponible.');
  const scU = await scopeOf(req);
  const wantedTeam = req.body.team_id ? Number(req.body.team_id) : scU ? scU.teams[0] ?? null : null;
  if (scU) await assertTeam(req, wantedTeam);
  if (targetId) await assertMatchId(req, targetId);
  const { draft, checks } = await newDraft(clubId, seasonId, targetId, extraction, { team_id: wantedTeam });
  if (scU) draft.team_id = wantedTeam;

  const row = await tx(async (c) => {
    const att = await storeAttachment(c, clubId, req.user.id, Buffer.from(buf), f.originalname || 'feuille.pdf', 'application/pdf');
    const imp = (await c.query(`INSERT INTO match_sheet_imports(club_id,season_id,target_match_id,match_id,attachment_id,file_sha256,filename,method,quality,extraction,draft,checks,created_by,updated_by)
      VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING *`,
      [clubId, seasonId, targetId, att.id, hash, att.filename, extraction.doc.method, extraction.quality, JSON.stringify(extraction), JSON.stringify(draft), JSON.stringify(checks), req.user.id])).rows[0];
    await audit(req, 'import', 'match_sheet_imports', imp.id, null, { fichier: att.filename, sha256: hash, methode: extraction.doc.method, qualite: extraction.quality, doublon_confirme: dups.length > 0 }, 'Import de feuille de match (brouillon)', c);
    return imp;
  });
  res.status(201).json(await view(req, row));
}));

matchsheets.get('/match-imports', requirePerm('sport.read'), ah(async (req: any, res) => {
  const p: any[] = [cid(req)]; let where = 'i.club_id=$1';
  if (req.query.season_id) { p.push(Number(req.query.season_id)); where += ` AND i.season_id=$${p.length}`; }
  if (req.query.status) { p.push(String(req.query.status)); where += ` AND i.status=$${p.length}`; }
  if (req.query.match_id) { p.push(Number(req.query.match_id)); where += ` AND (i.match_id=$${p.length} OR i.target_match_id=$${p.length})`; }
  where += inList("(i.draft->>'team_id')::int", (await scopeOf(req))?.teams, p);
  const rows = await q<any>(`SELECT i.id, i.status, i.filename, i.method, i.quality, i.created_at, i.validated_at, i.validated_sections, i.match_id, i.checks,
      i.draft->'match'->'date'->>'value' sheet_date, i.draft->'match'->'home_name'->>'value' home_name, i.draft->'match'->'away_name'->>'value' away_name,
      u.full_name created_by_name, m.opponent, m.match_date
    FROM match_sheet_imports i LEFT JOIN users u ON u.id=i.created_by LEFT JOIN matches m ON m.id=i.match_id WHERE ${where} ORDER BY i.created_at DESC LIMIT 200`, p);
  res.json(rows.map(({ checks, ...r }) => ({ ...r, blocking: (checks ?? []).filter((c: any) => c.severity === 'bloquant').length, warnings: (checks ?? []).filter((c: any) => c.severity === 'attention').length })));
}));

matchsheets.get('/match-imports/:id', requirePerm('sport.read'), ah(async (req: any, res) => { res.json(await view(req, await loadImport(req, req.params.id))); }));

matchsheets.get('/match-imports/:id/file', requirePerm('sport.read'), ah(async (req: any, res) => {
  const imp = await loadImport(req, req.params.id);
  const a = await one<any>('SELECT * FROM attachments WHERE id=$1 AND club_id=$2', [imp.attachment_id, cid(req)]);
  if (!a) throw new HttpError(404, 'Document original introuvable.');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(a.filename)}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(await readAttachment(a.storage_name));
}));

const editable = (imp: any) => { if (imp.status === 'annule' || imp.status === 'remplace' || imp.status === 'valide') throw new HttpError(409, `Import ${imp.status === 'valide' ? 'déjà entièrement validé' : imp.status === 'annule' ? 'annulé' : 'remplacé par un import plus récent'} : il n’est plus modifiable.`); };

// ------------------------------------------------------------ Brouillon : corrections, rapprochements, résolutions
matchsheets.put('/match-imports/:id/draft', requirePerm('sport.write'), ah(async (req: any, res) => {
  const imp = await loadImport(req, req.params.id); editable(imp);
  const incoming = req.body?.draft as Draft; if (!incoming || typeof incoming !== 'object') throw new HttpError(400, 'Brouillon manquant.');
  if (JSON.stringify(incoming).length > 1_500_000) throw new HttpError(413, 'Brouillon trop volumineux.');
  const ctx = await context(cid(req), imp.season_id, imp.target_match_id);
  const merged = mergeDraft(imp.draft, incoming);
  // résolutions : on note qui a accepté et quand
  for (const [k, r] of Object.entries(merged.resolutions)) if (r.accepted && !imp.draft.resolutions?.[k]?.accepted) merged.resolutions[k] = { ...r, by: req.user.full_name, at: new Date().toISOString() };
  if (merged.club_side.value !== imp.draft.club_side.value || req.body.refresh_matching) applyMatching(merged, ctx, merged.club_side.value !== imp.draft.club_side.value);
  // un identifiant de joueur doit appartenir au club
  const own = new Set(ctx.roster.map((r) => r.id));
  for (const p of merged.players) if (p.decision?.kind === 'existing' && p.decision.player_id && !own.has(p.decision.player_id)) throw new HttpError(400, 'Joueur invalide.');
  if (merged.team_id && !(await one('SELECT 1 FROM teams WHERE id=$1 AND club_id=$2', [merged.team_id, cid(req)]))) throw new HttpError(400, 'Équipe invalide.');
  await assertTeam(req, merged.team_id);
  if (merged.competition_id && !(await one('SELECT 1 FROM competitions WHERE id=$1 AND club_id=$2 AND season_id=$3', [merged.competition_id, cid(req), imp.season_id]))) throw new HttpError(400, 'Compétition invalide.');
  refreshStaleDecisions(merged, ctx);
  const checks = computeChecks(merged, ctx); const corr = corrections(merged);
  const row = await one<any>(`UPDATE match_sheet_imports SET draft=$2, checks=$3, corrections=$4, updated_by=$5, updated_at=now() WHERE id=$1 RETURNING *`, [imp.id, JSON.stringify(merged), JSON.stringify(checks), JSON.stringify(corr), req.user.id]);
  const before = new Set((imp.corrections ?? []).map((c: any) => JSON.stringify(c)));
  const added = corr.filter((c) => !before.has(JSON.stringify(c)));
  const oldDec = new Map<string, any>(imp.draft.players.map((p: any) => [p.key, p.decision]));
  const decisions = merged.players.filter((p) => p.decision && JSON.stringify(p.decision) !== JSON.stringify(oldDec.get(p.key) ?? null))
    .map((p) => ({ ligne: p.key, nom_feuille: p.name.value, decision: p.decision!.kind, joueur: p.decision!.player_id, confirme: p.decision!.confirmed, creation: p.decision!.create_name ?? undefined }));
  const resol = Object.keys(merged.resolutions).filter((k) => JSON.stringify(merged.resolutions[k]) !== JSON.stringify(imp.draft.resolutions?.[k]));
  if (added.length || decisions.length || resol.length) await audit(req, 'update', 'match_sheet_imports', imp.id, null, { corrections: added.slice(0, 50), rapprochements: decisions.slice(0, 50), resolutions: resol.map((k) => ({ controle: k, ...merged.resolutions[k] })) }, 'Correction du brouillon de feuille de match');
  res.json(await view(req, row));
}));

matchsheets.post('/match-imports/:id/reextract', requirePerm('sport.write'), ah(async (req: any, res) => {
  const imp = await loadImport(req, req.params.id); editable(imp);
  const a = await one<any>('SELECT storage_name FROM attachments WHERE id=$1', [imp.attachment_id]);
  const extraction = await extractFromPdf(new Uint8Array(await readAttachment(a.storage_name)), { forceOcr: !!req.body?.force_ocr });
  const { draft, checks } = await newDraft(cid(req), imp.season_id, imp.target_match_id, extraction, { team_id: imp.draft.team_id });
  const row = await one<any>(`UPDATE match_sheet_imports SET extraction=$2, draft=$3, checks=$4, corrections='[]', method=$5, quality=$6, updated_by=$7, updated_at=now() WHERE id=$1 RETURNING *`,
    [imp.id, JSON.stringify(extraction), JSON.stringify(draft), JSON.stringify(checks), extraction.doc.method, extraction.quality, req.user.id]);
  await audit(req, 'update', 'match_sheet_imports', imp.id, { corrections_abandonnees: imp.corrections }, { methode: extraction.doc.method, ocr_force: !!req.body?.force_ocr }, 'Nouvelle extraction de la feuille de match');
  res.json(await view(req, row));
}));

matchsheets.post('/match-imports/:id/cancel', requirePerm('sport.write'), ah(async (req: any, res) => {
  const imp = await loadImport(req, req.params.id);
  if (imp.validated_sections.length) throw new HttpError(409, 'Une partie de cette feuille est déjà validée : les données officielles restent en place. Corrigez-les depuis la fiche du match si nécessaire.');
  if (imp.status === 'annule') throw new HttpError(409, 'Import déjà annulé.');
  await q(`UPDATE match_sheet_imports SET status='annule', updated_by=$2, updated_at=now() WHERE id=$1`, [imp.id, req.user.id]);
  await audit(req, 'cancel', 'match_sheet_imports', imp.id, { status: imp.status }, { status: 'annule' }, String(req.body?.reason ?? '').slice(0, 300) || 'Import annulé');
  res.json({ ok: true });
}));

/** Suppression d'un import (brouillon, annulé, remplacé) et de son PDF. Pour un import validé, le match qu'il a produit
 *  (score, composition, événements) n'est supprimé qu'avec une confirmation explicite ; tout est inscrit au journal d'audit. */
matchsheets.delete('/match-imports/:id', requirePerm('sport.write'), ah(async (req: any, res) => {
  const imp = await loadImport(req, req.params.id);
  const reason = String(req.body?.reason ?? '').trim().slice(0, 300) || null;
  const validated = imp.validated_sections.length > 0;
  const official = imp.match_id ? await one<any>('SELECT m.*, (SELECT COUNT(*)::int FROM appearances a WHERE a.match_id=m.id) players, (SELECT COUNT(*)::int FROM match_events e WHERE e.match_id=m.id) events FROM matches m WHERE m.id=$1 AND m.import_id=$2', [imp.match_id, imp.id]) : null;
  if (validated && official && !req.body?.delete_official) throw new HttpError(409, 'Cet import est validé : le supprimer supprime aussi le match enregistré (score, composition, minutes, événements). Confirmez la suppression.', { code: 'officiel', match: { id: official.id, date: official.match_date, opponent: official.opponent, players: official.players, events: official.events } });
  const delOfficial = !!(official && req.body?.delete_official);
  const r = await tx((c) => executeDeletion(c, req, 'match_sheet_imports', imp.id, reason, delOfficial ? [{ table: 'matches', id: official.id }] : []));
  const result = { match_deleted: delOfficial, trash_id: r.trash_id, deleted_with: r.deleted_with };
  res.json({ ok: true, ...result });
}));

// ------------------------------------------------------------ Validation (totale ou par parties)
const validateSchema = z.object({ sections: z.array(z.enum(['match', 'composition', 'evenements'])).min(1), confirm_replace: z.boolean().optional() });

matchsheets.post('/match-imports/:id/validate', requirePerm('sport.write'), ah(async (req: any, res) => {
  const body = parse(validateSchema, req.body);
  const imp = await loadImport(req, req.params.id); editable(imp);
  const clubId = cid(req); const draft: Draft = imp.draft;
  const ctx = await context(clubId, imp.season_id, imp.target_match_id);
  refreshStaleDecisions(draft, ctx);
  const sections = [...new Set(body.sections)] as Section[];
  const done = new Set<Section>(imp.validated_sections);
  const after = new Set<Section>([...done, ...sections]);
  if (sections.some((s) => s !== 'match') && !after.has('match')) throw new HttpError(422, 'Validez d’abord les informations du match (ou en même temps).');
  const checks = computeChecks(draft, ctx);
  // les contrôles de la partie « match » restent nécessaires à toute écriture (date, adversaire, équipe, compétition)
  const block = blocking(checks, [...sections, ...(done.has('match') ? [] : ['match' as Section])]);
  if (block.length) throw new HttpError(422, 'Des points bloquants doivent être corrigés avant la validation.', { code: 'bloquant', checks: block });

  const club = draft.club_side.value!; const m = draft.match;
  const opp = (club === 'home' ? m.away_name.value : m.home_name.value)!;
  const gf = club === 'home' ? m.score_home.value : m.score_away.value, ga = club === 'home' ? m.score_away.value : m.score_home.value;

  const result = await tx(async (c) => {
    // Compétition
    let compId = draft.competition_id;
    if (!compId) {
      const r = await ensureCompetition(c, clubId, imp.season_id, draft.team_id!, draft.competition_name!, null); compId = r.competition.id;
      if (r.created) await audit(req, 'create', 'competitions', compId, null, r.competition, 'Créée depuis une feuille de match', c);
    }
    if (m.competition.extracted && draft.competition_name && norm(m.competition.extracted) !== norm(draft.competition_name))
      await c.query(`UPDATE competitions SET sheet_names = array_append(sheet_names, $2) WHERE id=$1 AND NOT ($2 = ANY(sheet_names))`, [compId, m.competition.extracted]);

    // Match concerné : déjà lié, ciblé, ou existant à la même date dans la compétition
    let matchId: number | null = (await probableMatch(clubId, { ...imp, draft: { ...draft, competition_id: compId } }, c));
    const prev = matchId ? await officialSnapshot(matchId, c) : null;
    // Ne jamais écraser en silence des données officielles déjà présentes (saisie manuelle ou import précédent)
    if (prev && !body.confirm_replace) {
      const conflicts: string[] = [];
      if (sections.includes('match') && prev.match.import_id !== imp.id && prev.match.goals_for != null) conflicts.push('match');
      if (sections.includes('composition') && prev.appearances.some((a: any) => a.import_id !== imp.id)) conflicts.push('composition');
      if (sections.includes('evenements') && prev.events.some((e: any) => e.import_id !== imp.id)) conflicts.push('evenements');
      if (conflicts.length) throw new HttpError(409, 'Ce match contient déjà des données officielles. Comparez-les avec la feuille et confirmez leur remplacement.', { code: 'remplacement', sections: conflicts, existing: prev });
    }

    if (sections.includes('match') || !matchId) {
      const vals = [compId, m.date.value, opp, club === 'home', gf, ga, m.round.value, m.venue.value, m.referee.value, draft.duration, imp.attachment_id, imp.id];
      if (matchId) await c.query(`UPDATE matches SET competition_id=$2, match_date=$3, opponent=$4, home=$5, goals_for=$6, goals_against=$7, round=$8, venue=$9, referee=$10, duration=$11, data_origin='import_feuille', attachment_id=$12, import_id=$13 WHERE id=$1`, [matchId, ...vals]);
      else matchId = (await c.query(`INSERT INTO matches(competition_id,match_date,opponent,home,goals_for,goals_against,round,venue,referee,duration,data_origin,attachment_id,import_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'import_feuille',$11,$12) RETURNING id`, vals)).rows[0].id;
    }

    // Joueurs du club : identifiants (création seulement sur décision explicite)
    const mine = draft.players.filter((p) => p.side === club && p.decision && p.decision.kind !== 'ignore');
    const pid = new Map<string, number>(); const created: any[] = [];
    if (sections.includes('composition') || sections.includes('evenements')) {
      for (const p of mine) {
        if (p.decision!.kind === 'existing' && p.decision!.player_id) pid.set(p.key, p.decision!.player_id);
        else if (p.decision!.kind === 'create' && sections.includes('composition')) {
          // dernier contrôle : un joueur portant déjà cette licence ou exactement ce nom n'est jamais recréé
          const wanted = (p.decision!.create_name ?? p.name.value)!.trim(); const lic = p.decision!.create_license ?? p.license.value ?? null;
          const same = (await c.query(`SELECT id, full_name, license_number FROM players WHERE club_id=$1`, [clubId])).rows
            .filter((x: any) => (lic && x.license_number && norm(x.license_number).replace(/\s/g, '') === norm(lic).replace(/\s/g, '')) || norm(x.full_name) === norm(wanted));
          const byLic = lic ? same.filter((x: any) => x.license_number && norm(x.license_number).replace(/\s/g, '') === norm(lic).replace(/\s/g, '')) : [];
          const pick = byLic.length === 1 ? byLic[0] : same.length === 1 ? same[0] : null;
          if (pick) { pid.set(p.key, pick.id); p.decision = { kind: 'existing', player_id: pick.id, confirmed: true }; continue; }
          if (same.length > 1) throw new HttpError(422, `« ${wanted} » existe déjà plusieurs fois dans l'effectif : choisissez le bon joueur dans l'onglet Composition, ou fusionnez les doublons (Performance sportive > Effectif).`, { code: 'homonymes' });
          const np = (await c.query(`INSERT INTO players(club_id,full_name,team_id,from_academy,license_number,joined_on,active) VALUES ($1,$2,$3,$4,$5,$6,TRUE) RETURNING *`,
            [clubId, (p.decision!.create_name ?? p.name.value)!.trim(), draft.team_id, !!p.decision!.from_academy, p.decision!.create_license ?? p.license.value ?? null, m.date.value])).rows[0];
          pid.set(p.key, np.id); created.push(np);
          await audit(req, 'create', 'players', np.id, null, np, 'Créé explicitement depuis une feuille de match', c);
          p.decision = { ...p.decision!, kind: 'existing', player_id: np.id, confirmed: true };
        }
      }
    }
    const minutesKnown = after.has('evenements') && after.has('composition');
    const mins = draftMinutes(draft);
    if (sections.includes('composition') || (sections.includes('evenements') && done.has('composition'))) {
      await c.query('DELETE FROM appearances WHERE match_id=$1', [matchId]);
      let complete = minutesKnown;
      for (const p of mine) {
        const id = pid.get(p.key); if (!id) continue;
        const mm = mins.get(p.key); const minutes = minutesKnown ? mm?.minutes ?? null : null;
        if (minutes == null) complete = false;
        await c.query('INSERT INTO appearances(match_id,player_id,minutes,starter,shirt_number,minute_in,minute_out,import_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [matchId, id, Math.min(130, minutes ?? 0), !!p.starter.value, p.number.value, minutesKnown ? mm?.minute_in ?? null : p.minute_in.value, minutesKnown ? mm?.minute_out ?? null : p.minute_out.value, imp.id]);
      }
      await c.query('UPDATE matches SET minutes_complete=$2 WHERE id=$1', [matchId, complete]);
    }
    if (sections.includes('evenements')) {
      await c.query('DELETE FROM match_events WHERE match_id=$1', [matchId]);
      const byNum = (n: number | null) => mine.find((p) => p.number.value != null && p.number.value === n);
      const byName = (s: string | null) => (s ? mine.find((p) => p.name.value && nameSimilarity(p.name.value, s) >= 0.8) : undefined);
      for (const e of draft.events.filter((x) => x.include)) {
        const ours = e.side.value === club;
        const pl = ours ? byNum(e.number.value) ?? byName(e.name.value) : undefined, pin = ours && e.type.value === 'remplacement' ? byNum(e.numberIn.value) ?? byName(e.nameIn.value) : undefined;
        await c.query('INSERT INTO match_events(match_id,minute,type,ours,player_id,player_name,player_in_id,player_in_name,import_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [matchId, e.minute.value, e.type.value, ours, pl ? pid.get(pl.key) ?? null : null, pl?.name.value ?? e.name.value ?? (e.number.value != null ? `n°${e.number.value}` : null),
           pin ? pid.get(pin.key) ?? null : null, pin?.name.value ?? e.nameIn.value ?? (e.numberIn.value != null ? `n°${e.numberIn.value}` : null), imp.id]);
      }
    }
    // Mémorisation des noms tels qu'écrits sur la feuille (rapprochements confirmés uniquement)
    if (sections.includes('composition')) for (const p of mine) {
      const id = pid.get(p.key); if (!id || !p.remember || !p.name.value) continue;
      await c.query('INSERT INTO player_aliases(club_id,alias,player_id) VALUES ($1,$2,$3) ON CONFLICT (club_id,alias) DO UPDATE SET player_id=EXCLUDED.player_id', [clubId, norm(p.name.value), id]);
    }
    const clubSheetName = club === 'home' ? m.home_name.value : m.away_name.value;
    if (clubSheetName && sections.includes('match')) await c.query(`UPDATE clubs SET sheet_names = array_append(sheet_names, $2) WHERE id=$1 AND NOT ($2 = ANY(sheet_names)) AND lower(name) <> lower($2)`, [clubId, clubSheetName]);

    // Imports précédents du même match : remplacés (conservés pour l'historique)
    await c.query(`UPDATE match_sheet_imports SET status='remplace', replaced_by=$2 WHERE club_id=$3 AND match_id=$1 AND id<>$2 AND status IN ('valide','partiel','brouillon')`, [matchId, imp.id, clubId]);
    const allDone = SECTIONS.every((s) => after.has(s));
    const values = { sections, match_id: matchId, match: { date: m.date.value, opponent: opp, home: club === 'home', goals_for: gf, goals_against: ga, competition_id: compId },
      composition: sections.includes('composition') ? mine.map((p) => ({ key: p.key, player_id: pid.get(p.key), number: p.number.value, starter: p.starter.value, minutes: minutesKnown ? mins.get(p.key)?.minutes ?? null : null })) : undefined,
      evenements: sections.includes('evenements') ? draft.events.filter((e) => e.include).map((e) => ({ type: e.type.value, minute: e.minute.value, side: e.side.value, number: e.number.value, numberIn: e.numberIn.value })) : undefined };
    await c.query('INSERT INTO match_sheet_validations(import_id,sections,values,previous,user_id) VALUES ($1,$2,$3,$4,$5)', [imp.id, sections, JSON.stringify(values), prev ? JSON.stringify(prev) : null, req.user.id]);
    const row = (await c.query(`UPDATE match_sheet_imports SET status=$2, match_id=$3, validated_sections=$4, draft=$5, checks=$6, validated_by=$7, validated_at=now(), updated_by=$7, updated_at=now() WHERE id=$1 RETURNING *`,
      [imp.id, allDone ? 'valide' : 'partiel', matchId, [...after], JSON.stringify(draft), JSON.stringify(computeChecks(draft, ctx)), req.user.id])).rows[0];
    await audit(req, 'validate', 'match_sheet_imports', imp.id, prev ? { donnees_officielles_remplacees: prev } : null, values, `Validation : ${sections.map((s) => SECTION_LABELS[s]).join(', ')}`, c);
    return { row, created: created.length };
  });
  res.json({ ...(await view(req, result.row)), players_created: result.created });
}));

// ------------------------------------------------------------ Statistiques individuelles de la saison
matchsheets.get('/players/stats', requirePerm('sport.read'), ah(async (req, res) => {
  const p: any[] = [cid(req), req.query.season_id]; let extra = '';
  if (req.query.team_id) { p.push(req.query.team_id); extra = ` AND co.team_id=$${p.length}`; }
  extra += inList('co.team_id', (await scopeOf(req))?.teams, p);
  res.json(await q(`SELECT pl.id, pl.full_name, pl.position, pl.from_academy,
      COUNT(a.match_id)::int convocations,
      COUNT(a.match_id) FILTER (WHERE a.starter)::int titularisations,
      COUNT(a.match_id) FILTER (WHERE NOT a.starter AND (a.minutes > 0 OR a.minute_in IS NOT NULL))::int entrees,
      COALESCE(SUM(a.minutes) FILTER (WHERE m.minutes_complete),0)::int minutes,
      COUNT(a.match_id) FILTER (WHERE NOT m.minutes_complete)::int matchs_minutes_incompletes,
      (SELECT COUNT(*)::int FROM match_events e JOIN matches m2 ON m2.id=e.match_id JOIN competitions c2 ON c2.id=m2.competition_id WHERE e.player_id=pl.id AND e.ours AND e.type IN ('but','but_penalty') AND c2.season_id=$2) buts,
      (SELECT COUNT(*)::int FROM match_events e JOIN matches m2 ON m2.id=e.match_id JOIN competitions c2 ON c2.id=m2.competition_id WHERE e.player_id=pl.id AND e.ours AND e.type='carton_jaune' AND c2.season_id=$2) cartons_jaunes,
      (SELECT COUNT(*)::int FROM match_events e JOIN matches m2 ON m2.id=e.match_id JOIN competitions c2 ON c2.id=m2.competition_id WHERE e.player_id=pl.id AND e.ours AND e.type='carton_rouge' AND c2.season_id=$2) cartons_rouges
    FROM players pl JOIN appearances a ON a.player_id=pl.id JOIN matches m ON m.id=a.match_id JOIN competitions co ON co.id=m.competition_id
    WHERE pl.club_id=$1 AND co.season_id=$2${extra}
    GROUP BY pl.id ORDER BY minutes DESC, pl.full_name`, p));
}));

