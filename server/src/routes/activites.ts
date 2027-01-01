// Modules sport, formation et gouvernance
import { Router } from 'express';
import { z } from 'zod';
import { q, one, tx, pool } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError, userCan } from '../lib/http.js';
import { crud, zDate, zId, opt, zText, zCents } from '../lib/crud.js';
import { executeDeletion } from '../lib/deletion.js';
import { scopeOf, inList, playerCond, assertDepartment, assertTeam, assertCategory, assertPlayer, assertPlayerId, assertMatchId, isRestricted } from '../lib/scope.js';
import { norm } from '../lib/matchsheet.js';
import { matchPoints, matchResult } from '../lib/kpi-core.js';
import { getSeason, youthEffectif } from '../lib/kpi.js';
import { round2, monthEnd, todayCasablanca } from '../lib/kpi-core.js';

export const activites = Router();
const cid = (req: any) => req.user!.club_id as number;

// =====================================================================  SPORT
crud(activites, { path: '/teams', table: 'teams', read: 'sport.read', write: 'sport.write', order: 't.is_first_team DESC, t.name',
  select: 'SELECT t.*, d.name department_name FROM teams t LEFT JOIN departments d ON d.id=t.department_id',
  schema: z.object({ name: zText(80).min(2), is_first_team: z.boolean().optional(), department_id: opt(zId) }),
  scopeList: async (req, p) => inList('t.department_id', (await scopeOf(req))?.deps, p),
  scopeRow: async (req, r) => assertDepartment(req, r.department_id, 'rattachez l’équipe à l’un de vos départements') });
// Compétitions : fiche complète (la suppression n'est possible que sans match rattaché)
export const competitionSchema = z.object({
  season_id: zId, team_id: zId, name: zText(120).min(2),
  type: z.enum(['championnat', 'coupe', 'amical', 'tournoi', 'autre']).optional(),
  category: opt(zText(60)), division: opt(zText(120)), organizer: opt(zText(120)),
  match_duration: z.number().int().min(20).max(130).optional(),
  start_date: opt(zDate), end_date: opt(zDate), notes: opt(zText(1000)),
});
crud(activites, { path: '/competitions', table: 'competitions', read: 'sport.read', write: 'sport.write', order: 's.start_date DESC, t.name', filters: ['season_id', 'team_id'], noDelete: true,
  select: `SELECT t.*, tm.name team_name, s.label season_label,
    (SELECT COUNT(*)::int FROM matches m WHERE m.competition_id=t.id) matches_count,
    (SELECT COUNT(*)::int FROM matches m WHERE m.competition_id=t.id AND m.goals_for IS NOT NULL) played_count
    FROM competitions t JOIN teams tm ON tm.id=t.team_id JOIN seasons s ON s.id=t.season_id`,
  schema: competitionSchema,
  scopeList: async (req, p) => inList('t.team_id', (await scopeOf(req))?.teams, p),
  scopeRow: async (req, r) => assertTeam(req, r.team_id) });
activites.delete('/competitions/:id', requirePerm('sport.write'), ah(async (req, res) => {
  const c = await one<any>('SELECT * FROM competitions WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!c) throw new HttpError(404, 'Compétition introuvable.');
  await assertTeam(req, c.team_id);
  const n = await one<any>('SELECT COUNT(*)::int n FROM matches WHERE competition_id=$1', [c.id]);
  if (n.n) throw new HttpError(409, `Cette compétition contient ${n.n} match(s) : supprimez-les ou rattachez-les à une autre compétition avant de la supprimer.`);
  await q('DELETE FROM competitions WHERE id=$1', [c.id]);
  await audit(req, 'delete', 'competitions', c.id, c, null);
  res.json({ ok: true });
}));

/** Retrouve une compétition par son nom (ou un nom lu sur une feuille de match) ou la crée. */
export async function ensureCompetition(db: any, clubId: number, seasonId: number, teamId: number, name: string, type?: string | null) {
  const n = name.trim();
  const ex = (await db.query(`SELECT * FROM competitions WHERE club_id=$1 AND season_id=$2 AND team_id=$3 AND (lower(name)=lower($4) OR lower($4)=ANY(SELECT lower(x) FROM unnest(sheet_names) x))`, [clubId, seasonId, teamId, n])).rows[0];
  if (ex) return { competition: ex, created: false };
  const team = (await db.query('SELECT id FROM teams WHERE id=$1 AND club_id=$2', [teamId, clubId])).rows[0];
  const season = (await db.query('SELECT id FROM seasons WHERE id=$1 AND club_id=$2', [seasonId, clubId])).rows[0];
  if (!team || !season) throw new HttpError(400, 'Équipe ou saison invalide.');
  const guess = type ?? (/\bcoupe\b/i.test(n) ? 'coupe' : /\bamical/i.test(n) ? 'amical' : /\btournoi\b/i.test(n) ? 'tournoi' : 'championnat');
  const row = (await db.query('INSERT INTO competitions(club_id,season_id,team_id,name,type) VALUES ($1,$2,$3,$4,$5) RETURNING *', [clubId, seasonId, teamId, n, guess])).rows[0];
  return { competition: row, created: true };
}

// Joueurs : gérés par le responsable sportif ou de la formation
const playerSchema = z.object({ full_name: zText(120).min(2), birth_year: opt(z.number().int().min(1950).max(2030)), position: opt(zText(40)), team_id: opt(zId),
  youth_category_id: opt(zId), from_academy: z.boolean().optional(), joined_on: opt(zDate), left_on: opt(zDate), active: z.boolean().optional() });
const canPlayers = (req: any) => { if (!userCan(req, 'sport.write') && !userCan(req, 'youth.write')) throw new HttpError(403, 'Accès refusé.'); };
activites.get('/players', requirePerm('sport.read'), ah(async (req, res) => {
  const prm: any[] = [cid(req)]; const sc = playerCond('p', await scopeOf(req), prm);
  res.json(await q(`SELECT p.*, t.name team_name, yc.name youth_category_name FROM players p LEFT JOIN teams t ON t.id=p.team_id LEFT JOIN youth_categories yc ON yc.id=p.youth_category_id
    WHERE p.club_id=$1${sc} ORDER BY p.active DESC, p.full_name`, prm));
}));
activites.post('/players', requirePerm('sport.read'), ah(async (req, res) => {
  canPlayers(req);
  const d = parse(playerSchema, req.body);
  await assertPlayer(req, d);
  if (!req.body?.allow_duplicate) {
    const same = (await q<any>('SELECT id, full_name FROM players WHERE club_id=$1', [cid(req)])).find((x) => norm(x.full_name) === norm(d.full_name));
    if (same) throw new HttpError(409, `« ${same.full_name} » existe déjà dans l'effectif.`, { code: 'doublon', player_id: same.id });
  }
  const row = await one(`INSERT INTO players(club_id,full_name,birth_year,position,team_id,youth_category_id,from_academy,joined_on,left_on,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [cid(req), d.full_name, d.birth_year ?? null, d.position ?? null, d.team_id ?? null, d.youth_category_id ?? null, d.from_academy ?? false, d.joined_on ?? null, d.left_on ?? null, d.active ?? true]);
  await audit(req, 'create', 'players', (row as any).id, null, row);
  res.status(201).json(row);
}));
/** Doublons possibles : même nom (accents, casse et ordre des mots ignorés) ou même licence. Rien n'est fusionné sans décision explicite. */
activites.get('/players/duplicates', requirePerm('sport.read'), ah(async (req, res) => {
  const prmD: any[] = [cid(req)];
  const rows = await q<any>(`SELECT p.id, p.full_name, p.license_number, p.active, p.from_academy, p.joined_on, t.name team_name,
      (SELECT COUNT(*)::int FROM appearances a WHERE a.player_id=p.id) participations
    FROM players p LEFT JOIN teams t ON t.id=p.team_id WHERE p.club_id=$1${playerCond('p', await scopeOf(req), prmD)} ORDER BY p.id`, prmD);
  const key = (n: string) => norm(n).split(' ').filter(Boolean).sort().join(' ');
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const k = r.license_number ? `L:${norm(r.license_number).replace(/\s/g, '')}` : null;
    for (const g of [k, `N:${key(r.full_name)}`].filter(Boolean) as string[]) groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  const seen = new Set<string>(); const out: any[][] = [];
  for (const list of groups.values()) if (list.length > 1) { const sig = list.map((x) => x.id).join(','); if (!seen.has(sig)) { seen.add(sig); out.push(list); } }
  res.json(out);
}));
/** Fusion explicite de deux fiches d'un même joueur : tout ce qui concerne la fiche en double (matchs, événements,
 *  présences, évaluations, disponibilités, noms mémorisés) est rattaché à la fiche conservée ; la fiche en double part à la corbeille. */
activites.post('/players/:id/merge', requirePerm('sport.read'), ah(async (req: any, res) => {
  canPlayers(req);
  const into = Number(req.body?.into);
  const reason = String(req.body?.reason ?? '').trim().slice(0, 300) || null;
  const dup = await one<any>('SELECT * FROM players WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  const keep = await one<any>('SELECT * FROM players WHERE id=$1 AND club_id=$2', [into, cid(req)]);
  if (!dup || !keep) throw new HttpError(404, 'Joueur introuvable.');
  if (dup.id === keep.id) throw new HttpError(400, 'Choisissez deux fiches différentes.');
  await assertPlayer(req, dup); await assertPlayer(req, keep);
  const moved = await tx(async (c) => {
    const refs = (await c.query(`SELECT c.conrelid::regclass::text t, a.attname col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
      WHERE c.contype='f' AND c.confrelid='players'::regclass`)).rows;
    const out: Record<string, number> = {};
    // un même match / une même séance ne peut compter qu'une ligne par joueur : la ligne de la fiche conservée est gardée
    await c.query('DELETE FROM appearances a WHERE a.player_id=$1 AND EXISTS (SELECT 1 FROM appearances b WHERE b.match_id=a.match_id AND b.player_id=$2)', [dup.id, keep.id]);
    await c.query('DELETE FROM attendances a WHERE a.player_id=$1 AND EXISTS (SELECT 1 FROM attendances b WHERE b.session_id=a.session_id AND b.player_id=$2)', [dup.id, keep.id]);
    for (const r of refs) {
      const n = (await c.query(`UPDATE ${r.t} SET ${r.col}=$2 WHERE ${r.col}=$1`, [dup.id, keep.id])).rowCount ?? 0;
      if (n) out[`${r.t}.${r.col}`] = n;
    }
    // informations manquantes sur la fiche conservée complétées par la fiche en double (jamais écrasées)
    await c.query(`UPDATE players SET license_number=COALESCE(license_number,$2), birth_year=COALESCE(birth_year,$3), position=COALESCE(position,$4), joined_on=LEAST(joined_on,$5),
      from_academy=(from_academy OR $6) WHERE id=$1`, [keep.id, dup.license_number, dup.birth_year, dup.position, dup.joined_on, dup.from_academy]);
    await c.query('INSERT INTO player_aliases(club_id,alias,player_id) VALUES ($1,$2,$3) ON CONFLICT (club_id,alias) DO UPDATE SET player_id=EXCLUDED.player_id', [cid(req), norm(dup.full_name), keep.id]);
    await audit(req, 'merge', 'players', keep.id, { fiche_supprimee: dup, elements_rattaches: out }, { fiche_conservee: keep.id }, reason ?? `Fusion de « ${dup.full_name} » (n°${dup.id}) dans « ${keep.full_name} » (n°${keep.id})`, c);
    await executeDeletion(c, req, 'players', dup.id, reason ?? 'Fiche en double fusionnée');
    return out;
  });
  res.json({ ok: true, kept: keep.id, moved });
}));
/** Suppression d'un joueur (ex. créé par erreur). S'il a déjà joué, ses participations sont supprimées aussi : confirmation obligatoire. */
activites.delete('/players/:id', requirePerm('sport.read'), ah(async (req: any, res) => {
  canPlayers(req);
  const p = await one<any>('SELECT * FROM players WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!p) throw new HttpError(404, 'Joueur introuvable.');
  await assertPlayer(req, p);
  const n = (await one<any>('SELECT COUNT(*)::int n FROM appearances WHERE player_id=$1', [p.id])).n;
  if (n && !req.body?.force) throw new HttpError(409, `${p.full_name} figure sur ${n} feuille(s) de match : le supprimer retire aussi ces participations (minutes). Confirmez, ou désactivez-le plutôt.`, { code: 'participations', count: n });
  await tx((c) => executeDeletion(c, req, 'players', p.id, String(req.body?.reason ?? '').trim().slice(0, 300) || null));
  res.json({ ok: true });
}));
activites.put('/players/:id', requirePerm('sport.read'), ah(async (req, res) => {
  canPlayers(req);
  const d = parse(playerSchema, req.body);
  const before = await one<any>('SELECT * FROM players WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Joueur introuvable.');
  await assertPlayer(req, before); await assertPlayer(req, d);
  const row = await one(`UPDATE players SET full_name=$3,birth_year=$4,position=$5,team_id=$6,youth_category_id=$7,from_academy=$8,joined_on=$9,left_on=$10,active=$11 WHERE id=$1 AND club_id=$2 RETURNING *`,
    [req.params.id, cid(req), d.full_name, d.birth_year ?? null, d.position ?? null, d.team_id ?? null, d.youth_category_id ?? null, d.from_academy ?? false, d.joined_on ?? null, d.left_on ?? null, d.active ?? true]);
  await audit(req, 'update', 'players', req.params.id, before, row);
  res.json(row);
}));

// Matchs
// competition_id OU competition_name (création automatique pour la saison et l'équipe indiquées)
const matchSchema = z.object({
  competition_id: opt(zId), competition_name: opt(zText(120)), season_id: opt(zId), team_id: opt(zId),
  match_date: zDate, opponent: zText(120).min(2), home: z.boolean(),
  goals_for: opt(z.number().int().min(0).max(50)), goals_against: opt(z.number().int().min(0).max(50)),
  round: opt(zText(60)), venue: opt(zText(120)), referee: opt(zText(120)), duration: opt(z.number().int().min(20).max(150)), notes: opt(zText(1000)),
});
async function resolveCompetition(req: any, d: any): Promise<{ id: number; created: boolean }> {
  if (d.competition_id) { await ownCompetition(d.competition_id, cid(req)); await assertTeam(req, (await one<any>('SELECT team_id FROM competitions WHERE id=$1', [d.competition_id]))?.team_id); return { id: d.competition_id, created: false }; }
  if (!d.competition_name?.trim()) throw new HttpError(400, 'Choisissez une compétition ou tapez son nom.');
  if (!d.season_id) throw new HttpError(400, 'Saison obligatoire pour créer la compétition.');
  const sc = await scopeOf(req);
  const teamId = d.team_id ?? (await one<any>(`SELECT id FROM teams WHERE club_id=$1${sc ? ' AND id = ANY($2::int[])' : ''} ORDER BY is_first_team DESC, id LIMIT 1`, sc ? [cid(req), sc.teams] : [cid(req)]))?.id;
  if (!teamId) throw new HttpError(400, "Créez d'abord une équipe.");
  await assertTeam(req, teamId);
  const r = await ensureCompetition(pool, cid(req), d.season_id, teamId, d.competition_name, null);
  if (r.created) await audit(req, 'create', 'competitions', r.competition.id, null, r.competition);
  return { id: r.competition.id, created: r.created };
}
/** Un même match ne doit pas être saisi deux fois : même équipe, même date, même adversaire. */
async function assertNotDuplicate(req: any, compId: number, d: any, exceptId?: number) {
  if (req.body?.allow_duplicate) return;
  const dup = await one<any>(`SELECT m.id, m.match_date, m.opponent FROM matches m JOIN competitions c ON c.id=m.competition_id
    WHERE c.club_id=$1 AND c.team_id=(SELECT team_id FROM competitions WHERE id=$2) AND m.match_date=$3 AND lower(trim(m.opponent))=lower(trim($4)) AND m.id<>$5 LIMIT 1`,
    [cid(req), compId, d.match_date, d.opponent, exceptId ?? 0]);
  if (dup) throw new HttpError(409, `Ce match existe déjà (${String(dup.match_date).split('-').reverse().join('/')} contre ${dup.opponent}) : il serait compté deux fois. Modifiez le match existant plutôt que d'en créer un second.`, { code: 'doublon', match_id: dup.id });
}
async function ownCompetition(id: any, clubId: number) { if (!(await one('SELECT 1 FROM competitions WHERE id=$1 AND club_id=$2', [id, clubId]))) throw new HttpError(400, 'Compétition invalide.'); }
async function ownMatch(id: any, clubId: number) {
  const m = await one<any>('SELECT m.* FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE m.id=$1 AND c.club_id=$2', [id, clubId]);
  if (!m) throw new HttpError(404, 'Match introuvable.'); return m;
}
async function ownMatchScoped(req: any, id: any) { const m = await ownMatch(id, cid(req)); await assertMatchId(req, m.id); return m; }
activites.get('/matches', requirePerm('sport.read'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = 'c.club_id=$1';
  if (req.query.season_id) { p.push(req.query.season_id); w += ` AND c.season_id=$${p.length}`; }
  if (req.query.competition_id) { p.push(req.query.competition_id); w += ` AND c.id=$${p.length}`; }
  w += inList('c.team_id', (await scopeOf(req))?.teams, p);
  const rows = await q<any>(`SELECT m.*, c.name competition_name, c.team_id, t.name team_name, (SELECT COUNT(*)::int FROM appearances a WHERE a.match_id=m.id) players_count,
      (SELECT COALESCE(SUM(minutes),0)::int FROM appearances a WHERE a.match_id=m.id) minutes_total
    FROM matches m JOIN competitions c ON c.id=m.competition_id JOIN teams t ON t.id=c.team_id WHERE ${w} ORDER BY m.match_date DESC`, p);
  // résultat et points selon la règle officielle (victoire 3, nul 1, défaite 0) ; doublon probable signalé
  const key = (m: any) => `${m.team_id}|${m.match_date}|${String(m.opponent).trim().toLowerCase()}`;
  const counts = new Map<string, number>(); for (const m of rows) counts.set(key(m), (counts.get(key(m)) ?? 0) + 1);
  res.json(rows.map((m) => ({ ...m, result: matchResult(m.goals_for, m.goals_against), points: matchPoints(m.goals_for, m.goals_against), doublon_probable: (counts.get(key(m)) ?? 0) > 1 })));
}));
activites.post('/matches', requirePerm('sport.write'), ah(async (req, res) => {
  const d = parse(matchSchema, req.body);
  if ((d.goals_for == null) !== (d.goals_against == null)) throw new HttpError(400, 'Saisissez les deux scores ou aucun.');
  const comp = await resolveCompetition(req, d);
  await assertNotDuplicate(req, comp.id, d);
  const row = await one('INSERT INTO matches(competition_id,match_date,opponent,home,goals_for,goals_against,round,venue,referee,duration,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *',
    [comp.id, d.match_date, d.opponent, d.home, d.goals_for ?? null, d.goals_against ?? null, d.round ?? null, d.venue ?? null, d.referee ?? null, d.duration ?? null, d.notes ?? null]);
  await audit(req, 'create', 'matches', (row as any).id, null, row);
  res.status(201).json(row);
}));
activites.put('/matches/:id', requirePerm('sport.write'), ah(async (req, res) => {
  const before = await ownMatchScoped(req, req.params.id);
  const d = parse(matchSchema, req.body);
  if ((d.goals_for == null) !== (d.goals_against == null)) throw new HttpError(400, 'Saisissez les deux scores ou aucun.');
  const comp = await resolveCompetition(req, d);
  await assertNotDuplicate(req, comp.id, d, before.id);
  const row = await one('UPDATE matches SET competition_id=$2,match_date=$3,opponent=$4,home=$5,goals_for=$6,goals_against=$7,round=$8,venue=$9,referee=$10,duration=$11,notes=$12 WHERE id=$1 RETURNING *',
    [before.id, comp.id, d.match_date, d.opponent, d.home, d.goals_for ?? null, d.goals_against ?? null, d.round ?? null, d.venue ?? null, d.referee ?? null, d.duration ?? null, d.notes ?? null]);
  await audit(req, 'update', 'matches', before.id, before, row);
  res.json(row);
}));
activites.delete('/matches/:id', requirePerm('sport.write'), ah(async (req, res) => {
  const before = await ownMatchScoped(req, req.params.id);
  await q('DELETE FROM matches WHERE id=$1', [before.id]);
  await audit(req, 'delete', 'matches', before.id, before, null);
  res.json({ ok: true });
}));
activites.get('/matches/:id/appearances', requirePerm('sport.read'), ah(async (req, res) => {
  const m = await ownMatchScoped(req, req.params.id);
  res.json({ match: m,
    rows: await q('SELECT a.*, p.full_name, p.from_academy FROM appearances a JOIN players p ON p.id=a.player_id WHERE a.match_id=$1 ORDER BY a.starter DESC, a.shirt_number NULLS LAST, p.full_name', [m.id]),
    events: await q('SELECT e.*, p.full_name player_full_name, pi.full_name player_in_full_name FROM match_events e LEFT JOIN players p ON p.id=e.player_id LEFT JOIN players pi ON pi.id=e.player_in_id WHERE e.match_id=$1 ORDER BY e.minute NULLS LAST, e.id', [m.id]) });
}));
activites.put('/matches/:id/appearances', requirePerm('sport.write'), ah(async (req, res) => {
  const m = await ownMatchScoped(req, req.params.id);
  const d = parse(z.object({ rows: z.array(z.object({ player_id: zId, minutes: z.number().int().min(0).max(130), starter: z.boolean().optional(), shirt_number: opt(z.number().int().min(0).max(99)) })).max(40), complete: z.boolean() }), req.body);
  const prmA: any[] = [cid(req)]; const scA = playerCond('p', await scopeOf(req), prmA);
  const ids = new Set((await q<any>(`SELECT id FROM players p WHERE club_id=$1${scA}`, prmA)).map((p) => p.id));
  if (d.rows.some((r) => !ids.has(r.player_id))) throw new HttpError(400, 'Joueur invalide.');
  await tx(async (c) => {
    // les informations issues de la feuille (titulaire, numéro, entrée/sortie) sont conservées pour les joueurs déjà présents
    const prev = new Map((await c.query('SELECT * FROM appearances WHERE match_id=$1', [m.id])).rows.map((a: any) => [a.player_id, a]));
    await c.query('DELETE FROM appearances WHERE match_id=$1', [m.id]);
    for (const r of d.rows) {
      const o: any = prev.get(r.player_id);
      if (r.minutes > 0 || r.starter === false || o) await c.query('INSERT INTO appearances(match_id,player_id,minutes,starter,shirt_number,minute_in,minute_out) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [m.id, r.player_id, r.minutes, r.starter ?? o?.starter ?? true, r.shirt_number ?? o?.shirt_number ?? null, o && o.minutes === r.minutes ? o.minute_in : null, o && o.minutes === r.minutes ? o.minute_out : null]);
    }
    await c.query('UPDATE matches SET minutes_complete=$2 WHERE id=$1', [m.id, d.complete]);
    await audit(req, 'update', 'appearances', m.id, null, { joueurs: d.rows.filter((r) => r.minutes > 0).length, complete: d.complete }, null, c);
  });
  res.json({ ok: true });
}));

// Disponibilité : la note médicale n'est renvoyée qu'aux rôles habilités
activites.get('/availability', requirePerm('sport.read'), ah(async (req, res) => {
  const med = userCan(req, 'medical.read');
  const prm: any[] = [cid(req)]; const sc = playerCond('p', await scopeOf(req), prm);
  res.json(await q(`SELECT x.id,x.player_id,x.start_date,x.end_date,x.status,${med ? 'x.medical_note' : 'NULL::text medical_note'}, p.full_name FROM availability x JOIN players p ON p.id=x.player_id
    WHERE p.club_id=$1${sc} ORDER BY x.start_date DESC`, prm));
}));
activites.post('/availability', requirePerm('sport.write'), ah(async (req, res) => {
  const d = parse(z.object({ player_id: zId, start_date: zDate, end_date: opt(zDate), status: z.enum(['indisponible', 'suspendu', 'autre']), medical_note: opt(zText(1000)) }), req.body);
  if (!(await one('SELECT 1 FROM players WHERE id=$1 AND club_id=$2', [d.player_id, cid(req)]))) throw new HttpError(400, 'Joueur invalide.');
  await assertPlayerId(req, d.player_id);
  if (d.medical_note && !userCan(req, 'medical.read')) throw new HttpError(403, 'Saisie de données médicales non autorisée pour votre rôle.');
  const row = await one<any>('INSERT INTO availability(player_id,start_date,end_date,status,medical_note,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,player_id,start_date,end_date,status', [d.player_id, d.start_date, d.end_date ?? null, d.status, d.medical_note ?? null, req.user!.id]);
  await audit(req, 'create', 'availability', row.id, null, { ...row, medical_note: d.medical_note ? '(confidentiel)' : null });
  res.status(201).json(row);
}));
activites.put('/availability/:id', requirePerm('sport.write'), ah(async (req, res) => {
  const d = parse(z.object({ end_date: opt(zDate) }), req.body);
  const av = await one<any>('SELECT x.player_id FROM availability x JOIN players p ON p.id=x.player_id WHERE x.id=$1 AND p.club_id=$2', [req.params.id, cid(req)]);
  if (av) await assertPlayerId(req, av.player_id);
  const row = await one('UPDATE availability x SET end_date=$3 FROM players p WHERE p.id=x.player_id AND p.club_id=$2 AND x.id=$1 RETURNING x.id,x.end_date', [req.params.id, cid(req), d.end_date ?? null]);
  if (!row) throw new HttpError(404, 'Introuvable.');
  await audit(req, 'update', 'availability', req.params.id, null, row);
  res.json(row);
}));

// Coûts sportifs par activité (département) : budget approuvé vs comptabilisé, catégories « sport »
activites.get('/sport/costs', requirePerm('sport.read'), ah(async (req, res) => {
  const season = await getSeason(cid(req), Number(req.query.season_id)); if (!season) throw new HttpError(404, 'Saison introuvable.');
  res.json(await q(`WITH v AS (SELECT DISTINCT ON (b.id) bv.id FROM budgets b JOIN budget_versions bv ON bv.budget_id=b.id WHERE b.club_id=$1 AND b.season_id=$2 AND bv.status='approuve' ORDER BY b.id, bv.version_no DESC)
    SELECT COALESCE(d.name,'(sans département)') activite,
      (SELECT SUM(bl.amount_cents) FROM budget_lines bl JOIN v ON v.id=bl.version_id JOIN categories c ON c.id=bl.category_id WHERE c.is_sport AND c.kind='depense' AND bl.department_id IS NOT DISTINCT FROM d.id)::bigint budget,
      (SELECT COALESCE(SUM(e.invoiced_cents),0) FROM expenses e JOIN categories c ON c.id=e.category_id WHERE e.club_id=$1 AND c.is_sport AND NOT e.cancelled AND e.department_id IS NOT DISTINCT FROM d.id AND e.invoice_date BETWEEN $3 AND $4)::bigint realise
    FROM (SELECT id,name FROM departments WHERE club_id=$1 UNION ALL SELECT NULL,NULL) d WHERE $5::int[] IS NULL OR d.id = ANY($5::int[]) ORDER BY 1`, [cid(req), season.id, season.start_date, season.end_date, (await scopeOf(req))?.deps ?? null]));
}));

// =====================================================================  FORMATION
crud(activites, { path: '/youth-categories', table: 'youth_categories', read: 'youth.read', write: 'youth.write', order: 't.age_min NULLS LAST, t.name',
  select: 'SELECT t.*, d.name department_name, (SELECT COUNT(*)::int FROM players p WHERE p.youth_category_id=t.id AND p.active) effectif FROM youth_categories t LEFT JOIN departments d ON d.id=t.department_id',
  schema: z.object({ name: zText(40).min(2), age_min: opt(z.number().int().min(4).max(25)), age_max: opt(z.number().int().min(4).max(25)), department_id: opt(zId) }),
  scopeList: async (req, p) => inList('t.department_id', (await scopeOf(req))?.deps, p),
  scopeRow: async (req, r) => assertDepartment(req, r.department_id, 'rattachez la catégorie à l’un de vos départements') });

async function ownSession(id: any, clubId: number, req?: any) {
  const s = await one<any>('SELECT s.* FROM training_sessions s JOIN youth_categories yc ON yc.id=s.youth_category_id WHERE s.id=$1 AND yc.club_id=$2', [id, clubId]);
  if (!s) throw new HttpError(404, 'Séance introuvable.');
  if (req) await assertCategory(req, s.youth_category_id);
  return s;
}
activites.get('/sessions', requirePerm('youth.read'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = 'yc.club_id=$1';
  if (req.query.youth_category_id) { p.push(req.query.youth_category_id); w += ` AND s.youth_category_id=$${p.length}`; }
  w += inList('s.youth_category_id', (await scopeOf(req))?.cats, p);
  res.json(await q(`SELECT s.*, yc.name category_name, (SELECT COUNT(*)::int FROM attendances a WHERE a.session_id=s.id) expected, (SELECT COUNT(*)::int FROM attendances a WHERE a.session_id=s.id AND a.present) present
    FROM training_sessions s JOIN youth_categories yc ON yc.id=s.youth_category_id WHERE ${w} ORDER BY s.session_date DESC LIMIT 300`, p));
}));
activites.post('/sessions', requirePerm('youth.write'), ah(async (req, res) => {
  const d = parse(z.object({ youth_category_id: zId, session_date: zDate, theme: opt(zText(200)), kind: z.enum(['entrainement', 'match', 'tournoi']).optional(),
    start_time: opt(z.string().regex(/^\d{2}:\d{2}$/)), end_time: opt(z.string().regex(/^\d{2}:\d{2}$/)), opponent: opt(zText(120)) }), req.body);
  if (!(await one('SELECT 1 FROM youth_categories WHERE id=$1 AND club_id=$2', [d.youth_category_id, cid(req)]))) throw new HttpError(400, 'Catégorie invalide.');
  await assertCategory(req, d.youth_category_id);
  const row = await one('INSERT INTO training_sessions(youth_category_id,session_date,theme,kind,start_time,end_time,opponent) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [d.youth_category_id, d.session_date, d.theme ?? null, d.kind ?? 'entrainement', d.start_time ?? null, d.end_time ?? null, d.opponent ?? null]);
  await audit(req, 'create', 'training_sessions', (row as any).id, null, row);
  res.status(201).json(row);
}));
activites.delete('/sessions/:id', requirePerm('youth.write'), ah(async (req, res) => {
  const s = await ownSession(req.params.id, cid(req), req);
  await q('DELETE FROM training_sessions WHERE id=$1', [s.id]); await audit(req, 'delete', 'training_sessions', s.id, s, null);
  res.json({ ok: true });
}));
activites.get('/sessions/:id/attendance', requirePerm('youth.read'), ah(async (req, res) => {
  const s = await ownSession(req.params.id, cid(req), req);
  res.json({ session: s, rows: await q(`SELECT p.id player_id, p.full_name, a.present FROM players p LEFT JOIN attendances a ON a.player_id=p.id AND a.session_id=$1
    WHERE p.youth_category_id=$2 AND p.active ORDER BY p.full_name`, [s.id, s.youth_category_id]) });
}));
activites.put('/sessions/:id/attendance', requirePerm('youth.write'), ah(async (req, res) => {
  const s = await ownSession(req.params.id, cid(req), req);
  const d = parse(z.object({ rows: z.array(z.object({ player_id: zId, present: z.boolean() })).max(80) }), req.body);
  const ids = new Set((await q<any>('SELECT id FROM players WHERE club_id=$1', [cid(req)])).map((p) => p.id));
  if (d.rows.some((r) => !ids.has(r.player_id))) throw new HttpError(400, 'Joueur invalide.');
  await tx(async (c) => {
    await c.query('DELETE FROM attendances WHERE session_id=$1', [s.id]);
    for (const r of d.rows) await c.query('INSERT INTO attendances(session_id,player_id,present) VALUES ($1,$2,$3)', [s.id, r.player_id, r.present]);
    await audit(req, 'update', 'attendances', s.id, null, { attendus: d.rows.length, presents: d.rows.filter((r) => r.present).length }, null, c);
  });
  res.json({ ok: true });
}));

activites.get('/evaluations', requirePerm('youth.read'), ah(async (req, res) => {
  const prm: any[] = [cid(req)]; let w = 'p.club_id=$1';
  if (req.query.player_id) { prm.push(req.query.player_id); w += ` AND p.id=$${prm.length}`; }
  w += playerCond('p', await scopeOf(req), prm);
  res.json(await q(`SELECT e.*, p.full_name, yc.name category_name FROM evaluations e JOIN players p ON p.id=e.player_id LEFT JOIN youth_categories yc ON yc.id=p.youth_category_id
    WHERE ${w} ORDER BY e.eval_date DESC`, prm));
}));
activites.post('/evaluations', requirePerm('youth.write'), ah(async (req, res) => {
  const d = parse(z.object({ player_id: zId, eval_date: zDate, score: opt(z.number().min(0).max(20)), evaluator: opt(zText(120)), comment: opt(zText(2000)) }), req.body);
  if (!(await one('SELECT 1 FROM players WHERE id=$1 AND club_id=$2', [d.player_id, cid(req)]))) throw new HttpError(400, 'Joueur invalide.');
  await assertPlayerId(req, d.player_id);
  const row = await one('INSERT INTO evaluations(player_id,eval_date,score,evaluator,comment) VALUES ($1,$2,$3,$4,$5) RETURNING *', [d.player_id, d.eval_date, d.score ?? null, d.evaluator ?? null, d.comment ?? null]);
  await audit(req, 'create', 'evaluations', (row as any).id, null, row);
  res.status(201).json(row);
}));

activites.get('/player-moves', requirePerm('youth.read'), ah(async (req, res) => {
  const prm: any[] = [cid(req)]; const sc = playerCond('p', await scopeOf(req), prm);
  res.json(await q(`SELECT m.*, p.full_name FROM player_moves m JOIN players p ON p.id=m.player_id WHERE p.club_id=$1${sc} ORDER BY m.move_date DESC`, prm));
}));
activites.post('/player-moves', requirePerm('youth.write'), ah(async (req, res) => {
  const d = parse(z.object({ player_id: zId, move_date: zDate, type: z.enum(['promotion_equipe_premiere', 'changement_categorie', 'depart', 'arrivee']), from_label: opt(zText(80)), to_label: opt(zText(80)), notes: opt(zText(1000)),
    new_team_id: opt(zId), new_youth_category_id: opt(zId) }), req.body);
  const p = await one<any>('SELECT * FROM players WHERE id=$1 AND club_id=$2', [d.player_id, cid(req)]);
  if (!p) throw new HttpError(400, 'Joueur invalide.');
  await assertPlayer(req, p);
  if (d.new_team_id) await assertTeam(req, d.new_team_id);
  if (d.new_youth_category_id) await assertCategory(req, d.new_youth_category_id);
  const row = await tx(async (c) => {
    const r = (await c.query('INSERT INTO player_moves(player_id,move_date,type,from_label,to_label,notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [d.player_id, d.move_date, d.type, d.from_label ?? null, d.to_label ?? null, d.notes ?? null])).rows[0];
    if (d.type === 'depart') await c.query('UPDATE players SET left_on=$2, active=FALSE WHERE id=$1', [p.id, d.move_date]);
    if (d.type === 'promotion_equipe_premiere' && d.new_team_id) await c.query('UPDATE players SET team_id=$2 WHERE id=$1 AND club_id=$3', [p.id, d.new_team_id, cid(req)]);
    if (d.type === 'changement_categorie' && d.new_youth_category_id) await c.query('UPDATE players SET youth_category_id=$2 WHERE id=$1 AND club_id=$3', [p.id, d.new_youth_category_id, cid(req)]);
    await audit(req, 'create', 'player_moves', r.id, null, r, null, c);
    return r;
  });
  res.status(201).json(row);
}));

// Coûts et indicateurs par catégorie d'âge
activites.get('/youth/costs', requirePerm('youth.read'), ah(async (req, res) => {
  const season = await getSeason(cid(req), Number(req.query.season_id)); if (!season) throw new HttpError(404, 'Saison introuvable.');
  const end = todayCasablanca() < season.end_date ? monthEnd(todayCasablanca()) : season.end_date;
  const p = { start: season.start_date, end: end < season.start_date ? season.end_date : end };
  const prmY: any[] = [cid(req)]; const scY = inList('id', (await scopeOf(req))?.cats, prmY);
  const cats = await q<any>(`SELECT * FROM youth_categories WHERE club_id=$1${scY} ORDER BY age_min NULLS LAST, name`, prmY);
  const depCount = new Map<number, number>();
  for (const c of cats) if (c.department_id) depCount.set(c.department_id, (depCount.get(c.department_id) ?? 0) + 1);
  const out: any[] = [];
  for (const c of cats) {
    const shared = c.department_id && (depCount.get(c.department_id) ?? 0) > 1;
    const eff = await youthEffectif(cid(req), p, c.id);
    const real = await one<any>(`SELECT COALESCE(SUM(invoiced_cents),0)::bigint s, COUNT(*)::int n FROM expenses WHERE club_id=$1 AND NOT cancelled AND youth_category_id=$2 AND invoice_date BETWEEN $3 AND $4`, [cid(req), c.id, p.start, p.end]);
    const budget = c.department_id && !shared ? await one<any>(`WITH v AS (SELECT DISTINCT ON (b.id) bv.id FROM budgets b JOIN budget_versions bv ON bv.budget_id=b.id WHERE b.club_id=$1 AND b.season_id=$2 AND bv.status='approuve' ORDER BY b.id, bv.version_no DESC)
      SELECT SUM(bl.amount_cents)::bigint s FROM budget_lines bl JOIN v ON v.id=bl.version_id WHERE bl.department_id=$3`, [cid(req), season.id, c.department_id]) : null;
    out.push({ categorie: c.name, effectif_moyen: eff.moyen, budget_cents: budget?.s ?? null, budget_partage: shared ? `Budget commun à ${depCount.get(c.department_id)} catégories (département ${c.department_id})` : null, realise_cents: real.s, operations: real.n,
      cout_par_joueur: eff.moyen > 0 && real.n > 0 ? round2(real.s / 100 / eff.moyen) : null });
  }
  res.json({ periode: p, rows: out });
}));

// =====================================================================  GOUVERNANCE
const actionSchema = z.object({ title: zText(200).min(3), strategic_objective: opt(zText(500)), responsible: zText(120).min(2), responsible_user_id: opt(zId), decision_date: zDate, due_date: zDate,
  budget_cents: opt(zCents), status: z.enum(['planifiee', 'en_cours', 'realisee', 'abandonnee']), expected_result: opt(zText(1000)), actual_result: opt(zText(1000)), comment: opt(zText(2000)),
  attachment_id: opt(zId), next_action: opt(zText(500)), is_corrective: z.boolean().optional(), completed_at: opt(zDate) });
activites.get('/actions', requirePerm('governance.read'), ah(async (req, res) => {
  res.json(await q(`SELECT a.*, u.full_name responsible_user_name, CASE WHEN a.status IN ('planifiee','en_cours') AND a.due_date < $2 THEN TRUE ELSE FALSE END late
    FROM actions a LEFT JOIN users u ON u.id=a.responsible_user_id WHERE a.club_id=$1 ORDER BY late DESC, a.due_date`, [cid(req), todayCasablanca()]));
}));
async function saveAction(req: any, id?: string) {
  const d = parse(actionSchema, req.body);
  if (d.due_date < d.decision_date) throw new HttpError(400, "L'échéance ne peut précéder la date de décision.");
  if (d.status === 'realisee' && !d.completed_at) d.completed_at = todayCasablanca();
  if (d.status !== 'realisee') d.completed_at = null;
  const vals = [d.title, d.strategic_objective ?? null, d.responsible, d.responsible_user_id ?? null, d.decision_date, d.due_date, d.budget_cents ?? null, d.status, d.expected_result ?? null,
    d.actual_result ?? null, d.comment ?? null, d.attachment_id ?? null, d.next_action ?? null, d.is_corrective ?? false, d.completed_at ?? null];
  if (!id) {
    const row = await one(`INSERT INTO actions(club_id,title,strategic_objective,responsible,responsible_user_id,decision_date,due_date,budget_cents,status,expected_result,actual_result,comment,attachment_id,next_action,is_corrective,completed_at,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`, [cid(req), ...vals, req.user!.id]);
    await audit(req, 'create', 'actions', (row as any).id, null, row);
    return row;
  }
  const before = await one('SELECT * FROM actions WHERE id=$1 AND club_id=$2', [id, cid(req)]);
  if (!before) throw new HttpError(404, 'Action introuvable.');
  const row = await one(`UPDATE actions SET title=$3,strategic_objective=$4,responsible=$5,responsible_user_id=$6,decision_date=$7,due_date=$8,budget_cents=$9,status=$10,expected_result=$11,actual_result=$12,comment=$13,
    attachment_id=$14,next_action=$15,is_corrective=$16,completed_at=$17 WHERE id=$1 AND club_id=$2 RETURNING *`, [id, cid(req), ...vals]);
  await audit(req, 'update', 'actions', id, before, row);
  return row;
}
activites.post('/actions', requirePerm('governance.write'), ah(async (req, res) => { res.status(201).json(await saveAction(req)); }));
activites.put('/actions/:id', requirePerm('governance.write'), ah(async (req, res) => { res.json(await saveAction(req, String(req.params.id))); }));

crud(activites, { path: '/report-obligations', table: 'report_obligations', read: 'governance.read', write: 'governance.write', order: 't.due_date DESC',
  schema: z.object({ title: zText(200).min(3), recipient: opt(zText(120)), due_date: zDate, submitted_on: opt(zDate), notes: opt(zText(1000)) }) });
crud(activites, { path: '/purchase-controls', table: 'purchase_controls', read: 'governance.read', write: 'governance.write', order: 't.control_date DESC',
  select: 'SELECT t.*, e.reference expense_reference FROM purchase_controls t LEFT JOIN expenses e ON e.id=t.expense_id',
  schema: z.object({ expense_id: opt(zId), control_date: zDate, compliant: z.boolean(), findings: opt(zText(2000)), controller: opt(zText(120)) }) });
