// =====================================================================
// Étapes C et D — Brouillon de validation d'une feuille de match :
//   C. rapprochement des joueurs du club avec la base (licence, alias mémorisé, nom, numéro habituel) ;
//   D. contrôles de cohérence (composition, remplacements, cartons, minutes, score ↔ buts, doublons,
//      correspondance avec le match ciblé, confiance OCR).
// Module pur (sans base de données) : il est utilisé par le serveur à chaque enregistrement du brouillon.
// Règles : aucun joueur n'est créé ni fusionné automatiquement ; une proposition de rapprochement doit être
// confirmée ; une contradiction n'est jamais tranchée en silence (elle bloque ou est acceptée avec un commentaire).
// =====================================================================
import { norm, nameSimilarity, teamSimilarity, computeMinutes, type Side, type EventType } from './matchsheet.js';
import type { XSheet, XPlayer, XEvent, Prov, F } from './sheet-extract.js';

export type Section = 'match' | 'composition' | 'evenements';
export const SECTIONS: Section[] = ['match', 'composition', 'evenements'];
export const SECTION_LABELS: Record<Section, string> = { match: 'Informations du match et score', composition: 'Composition et minutes', evenements: 'Événements (buts, cartons, remplacements)' };

export interface DField<T> { value: T | null; extracted: T | null; prov: Prov | null; flags?: string[]; edited?: boolean }
export interface Candidate { id: number; full_name: string; score: number; usual_number?: number | null }
export interface DMatch { status: 'confirme' | 'propose' | 'ambigu' | 'aucun'; method: 'licence' | 'alias' | 'nom_exact' | 'nom' | 'aucun'; candidates: Candidate[]; score: number }
export interface DDecision { kind: 'existing' | 'create' | 'unresolved' | 'ignore'; player_id: number | null; confirmed: boolean; create_name?: string | null; create_license?: string | null; from_academy?: boolean }
export interface DPlayer {
  key: string; side: Side; number: DField<number>; name: DField<string>; license: DField<string>; starter: DField<boolean>; captain: boolean;
  minute_in: DField<number>; minute_out: DField<number>; match: DMatch | null; decision: DDecision | null; remember: boolean;
}
export interface DEvent {
  id: string; origin: 'evenements' | 'tableau' | 'manuel'; include: boolean; flags: string[];
  type: DField<EventType>; minute: DField<number>; side: DField<Side>; number: DField<number>; name: DField<string>; numberIn: DField<number>; nameIn: DField<string>;
}
export interface Draft {
  version: 1;
  club_side: DField<Side>;
  match: { date: DField<string>; time: DField<string>; season: DField<string>; competition: DField<string>; round: DField<string>; venue: DField<string>; referee: DField<string>;
    home_name: DField<string>; away_name: DField<string>; score_home: DField<number>; score_away: DField<number>; half_home: DField<number>; half_away: DField<number> };
  officials: { role: string; name: DField<string> }[];
  players: DPlayer[]; events: DEvent[];
  competition_id: number | null; competition_name: string | null; team_id: number | null; duration: number;
  resolutions: Record<string, { accepted: boolean; comment: string; by?: string; at?: string }>;
  warnings: string[]; layout: string; aliases?: { home: string | null; away: string | null };
}
export interface Check { id: string; section: Section; severity: 'bloquant' | 'attention'; message: string; ref?: string; acceptable?: boolean }

export interface Ctx {
  clubNames: string[]; roster: { id: number; full_name: string; license_number?: string | null; usual_number?: number | null; active?: boolean }[];
  aliases: Map<string, number>; season?: { start_date: string; end_date: string; label?: string } | null;
  target?: { id: number; match_date: string; opponent: string; home: boolean } | null;
}

const d = <T>(f: F<T> | undefined | null): DField<T> => ({ value: f?.value ?? null, extracted: f?.value ?? null, prov: f?.prov ?? null, ...(f?.flags?.length ? { flags: f.flags } : {}) });
const dv = <T>(value: T | null, prov: Prov | null): DField<T> => ({ value, extracted: value, prov });

// ------------------------------------------------------------ C. Rapprochement
export function matchRoster(p: { name: string | null; license: string | null; number: number | null }, ctx: Ctx): DMatch {
  const roster = ctx.roster;
  if (p.license) { const r = roster.find((x) => x.license_number && norm(x.license_number).replace(/\s/g, '') === norm(p.license!).replace(/\s/g, '')); if (r) return { status: 'confirme', method: 'licence', candidates: [{ id: r.id, full_name: r.full_name, score: 1, usual_number: r.usual_number }], score: 1 }; }
  if (!p.name) return { status: 'aucun', method: 'aucun', candidates: [], score: 0 };
  const a = ctx.aliases.get(norm(p.name)); const ar = a ? roster.find((r) => r.id === a) : null;
  if (ar) return { status: 'confirme', method: 'alias', candidates: [{ id: ar.id, full_name: ar.full_name, score: 1, usual_number: ar.usual_number }], score: 1 };
  const scored = roster.map((r) => {
    let s = nameSimilarity(p.name!, r.full_name);
    if (s >= 0.5 && p.number != null && r.usual_number === p.number) s = Math.min(0.99, s + 0.05);   // indice secondaire, jamais décisif seul
    return { id: r.id, full_name: r.full_name, score: Math.round(s * 100) / 100, usual_number: r.usual_number ?? null };
  }).filter((x) => x.score >= 0.5).sort((x, y) => y.score - x.score).slice(0, 5);
  const best = scored[0];
  if (!best) return { status: 'aucun', method: 'aucun', candidates: [], score: 0 };
  const rivals = scored.filter((x) => x !== best && x.score >= best.score - 0.1 && x.score >= 0.6);
  // nom identique (mêmes mots, accents et ordre ignorés) : correspondance certaine s'il n'y a pas d'homonyme
  const same = (n: string) => nameSimilarity(p.name!, n) >= 0.98;
  const exact = same(best.full_name);
  if (exact && !rivals.some((r) => same(r.full_name))) return { status: 'confirme', method: 'nom_exact', candidates: scored, score: 1 };
  if (rivals.length) return { status: 'ambigu', method: 'nom', candidates: scored, score: best.score };
  if (best.score >= 0.7) return { status: 'propose', method: 'nom', candidates: scored, score: best.score };
  return { status: 'aucun', method: 'aucun', candidates: scored, score: best.score };
}

/** Décision initiale : seules les correspondances certaines (licence, alias, nom identique) sont pré-confirmées. */
function initialDecision(m: DMatch): DDecision {
  if (m.status === 'confirme') return { kind: 'existing', player_id: m.candidates[0].id, confirmed: true };
  if (m.status === 'propose') return { kind: 'existing', player_id: m.candidates[0].id, confirmed: false };
  return { kind: 'unresolved', player_id: null, confirmed: false };
}

/** Un même joueur de l'effectif ne peut pas correspondre à deux lignes : les deux deviennent ambiguës (sauf correspondance certaine). */
export function enforceOneToOne(players: DPlayer[]) {
  const by = new Map<number, DPlayer[]>();
  for (const p of players) if (p.decision?.kind === 'existing' && p.decision.player_id) (by.get(p.decision.player_id) ?? by.set(p.decision.player_id, []).get(p.decision.player_id)!).push(p);
  for (const [, list] of by) if (list.length > 1) for (const p of list) if (!(p.match?.status === 'confirme' && p.decision!.confirmed && list.filter((x) => x.match?.status === 'confirme').length === 1)) {
    if (p.match) p.match.status = 'ambigu'; p.decision = { kind: 'unresolved', player_id: null, confirmed: false };
  }
}

export function identifySide(home: string | null, away: string | null, ctx: Ctx, aliases: { home?: string | null; away?: string | null } = {}): { side: Side | null; score: number; reason: string } {
  let best = { side: null as Side | null, score: 0 };
  // nom complet et sigle (ex. « Association Najah Souss Agadir » / « ANSA ») comparés aux noms connus du club
  for (const [side, n] of [['home', home], ['away', away], ['home', aliases.home], ['away', aliases.away]] as [Side, string | null | undefined][]) if (n) for (const c of ctx.clubNames) { const s = teamSimilarity(n, c); if (s > best.score) best = { side, score: s }; }
  if (best.score >= 0.6) return { ...best, reason: 'nom du club' };
  if (ctx.target) {
    const h = home ? teamSimilarity(home, ctx.target.opponent) : 0, a = away ? teamSimilarity(away, ctx.target.opponent) : 0;
    if (Math.max(h, a) >= 0.6 && h !== a) return { side: h > a ? 'away' : 'home', score: Math.max(h, a), reason: 'adversaire du match ciblé' };
  }
  return { side: null, score: best.score, reason: '' };
}

export function buildDraft(x: XSheet, ctx: Ctx, opts: { duration?: number; competition_id?: number | null; team_id?: number | null } = {}): Draft {
  const ident = identifySide(x.home.name.value, x.away.name.value, ctx, { home: x.home.alias?.value, away: x.away.alias?.value });
  const club_side: DField<Side> = { value: ident.side, extracted: ident.side, prov: ident.side ? { page: (x[ident.side].name.prov?.page) ?? null, source: `Identifié par ${ident.reason} (similarité ${Math.round(ident.score * 100)} %)`, confidence: ident.score, method: 'deduit' } : null };
  const toP = (p: XPlayer): DPlayer => ({
    key: p.key, side: p.side, number: d(p.number), name: d(p.name), license: d(p.license), starter: d(p.starter), captain: p.captain, minute_in: d(p.minute_in), minute_out: d(p.minute_out),
    match: null, decision: null, remember: true,
  });
  const players = [...x.home.players, ...x.away.players].map(toP);
  const draft: Draft = {
    version: 1, club_side,
    match: {
      date: d(x.date), time: d(x.time), season: d(x.season), competition: d(x.competition), round: d(x.round), venue: d(x.venue), referee: d(x.referee),
      home_name: d(x.home.name), away_name: d(x.away.name),
      score_home: dv(x.score.value?.home ?? null, x.score.prov), score_away: dv(x.score.value?.away ?? null, x.score.prov),
      half_home: dv(x.halftime.value?.home ?? null, x.halftime.prov), half_away: dv(x.halftime.value?.away ?? null, x.halftime.prov),
    },
    officials: x.officials.map((o) => ({ role: o.role, name: d(o.name) })),
    players,
    events: x.events.map((e: XEvent) => ({ id: e.id, origin: e.origin, include: !(e.origin === 'tableau' && e.flags.includes('remplacement_incomplet')), flags: [...e.flags], type: d(e.type), minute: d(e.minute), side: d(e.side), number: d(e.number), name: d(e.name), numberIn: d(e.numberIn), nameIn: d(e.nameIn) })),
    competition_id: opts.competition_id ?? null, competition_name: x.competition.value, team_id: opts.team_id ?? null, duration: opts.duration ?? 90,
    resolutions: {}, warnings: [...x.warnings, ...(x.injured ?? []).map((i) => `Information : ${i.name}${i.number != null ? ` (n°${i.number})` : ''} déclaré blessé${i.minute != null ? ` à la ${i.minute}e minute` : ''}.`)], layout: x.layout,
    aliases: { home: x.home.alias?.value ?? null, away: x.away.alias?.value ?? null },
  };
  applyMatching(draft, ctx);
  return draft;
}

/** (Re)calcule les propositions de rapprochement pour les joueurs du club, sans toucher aux décisions déjà prises par l'utilisateur. */
export function applyMatching(draft: Draft, ctx: Ctx, force = false) {
  for (const p of draft.players) {
    if (p.side !== draft.club_side.value) { p.match = null; p.decision = null; continue; }
    p.match = matchRoster({ name: p.name.value, license: p.license.value, number: p.number.value }, ctx);
    if (force || !p.decision) p.decision = initialDecision(p.match);
  }
  enforceOneToOne(draft.players.filter((p) => p.side === draft.club_side.value));
}

/** L'effectif évolue entre l'import d'une feuille et sa validation (ex. joueurs créés par l'import d'un autre match).
 *  Une ligne « à rapprocher » ou « à créer » qui correspond désormais de façon certaine à un joueur existant
 *  (licence, nom mémorisé, nom identique sans homonyme) est rattachée à ce joueur : il n'est jamais recréé.
 *  Retourne le nombre de lignes rattachées. */
export function refreshStaleDecisions(draft: Draft, ctx: Ctx): number {
  let n = 0;
  for (const p of draft.players) {
    if (p.side !== draft.club_side.value || !p.decision || (p.decision.kind !== 'create' && p.decision.kind !== 'unresolved')) continue;
    const name = p.decision.kind === 'create' ? (p.decision.create_name ?? p.name.value) : p.name.value;
    const m = matchRoster({ name, license: p.decision.create_license ?? p.license.value, number: p.number.value }, ctx);
    if (m.status !== 'confirme') { if (p.decision.kind === 'unresolved') p.match = m; continue; }
    p.match = m; p.decision = { kind: 'existing', player_id: m.candidates[0].id, confirmed: true };
    n++;
  }
  if (n) enforceOneToOne(draft.players.filter((x) => x.side === draft.club_side.value));
  return n;
}

// ------------------------------------------------------------ D. Contrôles de cohérence
const isGoal = (t: EventType | null) => t === 'but' || t === 'but_penalty' || t === 'but_csc';
export function goalCounts(draft: Draft) {
  const c = { home: 0, away: 0 };
  for (const e of draft.events) if (e.include && isGoal(e.type.value) && e.side.value) {
    const scorerSide = e.side.value; const benef: Side = e.type.value === 'but_csc' ? (scorerSide === 'home' ? 'away' : 'home') : scorerSide;
    c[benef]++;
  }
  return c;
}

export function computeChecks(draft: Draft, ctx: Ctx): Check[] {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);
  const m = draft.match; const club = draft.club_side.value;
  const low = (f: DField<any>, label: string, section: Section, id: string) => { if (f.value != null && !f.edited && f.prov && f.prov.confidence < (f.prov.method === 'ocr' ? 0.75 : 0.6)) add({ id: `faible:${id}`, section, severity: 'attention', message: `${label} : lecture peu sûre (confiance ${Math.round(f.prov.confidence * 100)} %), à vérifier sur le document.`, ref: id }); };

  // --- Match
  if (!club) add({ id: 'club_side', section: 'match', severity: 'bloquant', message: 'Le club n’a pas été reconnu parmi les deux équipes : indiquez de quel côté il joue.' });
  if (!m.date.value) add({ id: 'date', section: 'match', severity: 'bloquant', message: 'Date du match non renseignée.' });
  else if (ctx.season && (m.date.value < ctx.season.start_date || m.date.value > ctx.season.end_date)) add({ id: 'date_saison', section: 'match', severity: 'bloquant', message: `La date ${m.date.value.split('-').reverse().join('/')} est hors de la saison ${ctx.season.label ?? ''}.`, acceptable: false });
  if (m.date.prov?.method === 'deduit' && !m.date.edited) add({ id: 'date_deduite', section: 'match', severity: 'attention', message: 'Date non étiquetée sur la feuille : déduite de l’en-tête, à confirmer.' });
  if (m.date.flags?.includes('plusieurs_dates') && !m.date.edited) add({ id: 'date_multiple', section: 'match', severity: 'attention', message: 'Plusieurs dates figurent dans l’en-tête : vérifiez celle retenue.' });
  const opp = club ? (club === 'home' ? m.away_name.value : m.home_name.value) : null;
  if (club && !opp) add({ id: 'adversaire', section: 'match', severity: 'bloquant', message: 'Nom de l’adversaire non renseigné.' });
  if (!draft.team_id) add({ id: 'equipe', section: 'match', severity: 'bloquant', message: 'Choisissez l’équipe du club concernée.' });
  if (!draft.competition_id && !draft.competition_name) add({ id: 'competition', section: 'match', severity: 'bloquant', message: 'Compétition non renseignée : choisissez-la ou saisissez son nom.' });
  if (m.score_home.value == null || m.score_away.value == null) add({ id: 'score', section: 'match', severity: 'bloquant', message: 'Score final non renseigné.' });
  if (m.half_home.value != null && m.score_home.value != null && (m.half_home.value > m.score_home.value || (m.half_away.value ?? 0) > (m.score_away.value ?? 0)))
    add({ id: 'mi_temps', section: 'match', severity: 'bloquant', message: `Score à la mi-temps (${m.half_home.value}-${m.half_away.value}) supérieur au score final (${m.score_home.value}-${m.score_away.value}).` });
  if (ctx.target) {
    const t = ctx.target;
    if (m.date.value && m.date.value !== t.match_date) add({ id: 'cible_date', section: 'match', severity: 'bloquant', message: `Le document est daté du ${m.date.value.split('-').reverse().join('/')} alors que le match sélectionné est du ${t.match_date.split('-').reverse().join('/')}.`, acceptable: true });
    if (opp && teamSimilarity(opp, t.opponent) < 0.6) add({ id: 'cible_adversaire', section: 'match', severity: 'bloquant', message: `Adversaire lu « ${opp} » différent de celui du match sélectionné (« ${t.opponent} »).`, acceptable: true });
    if (club && (club === 'home') !== t.home) add({ id: 'cible_domicile', section: 'match', severity: 'bloquant', message: `Le match sélectionné est enregistré ${t.home ? 'à domicile' : 'à l’extérieur'}, la feuille indique l’inverse.`, acceptable: true });
  }
  for (const [k, label] of [['date', 'Date'], ['competition', 'Compétition'], ['score_home', 'Score'], ['score_away', 'Score'], ['home_name', 'Équipe recevante'], ['away_name', 'Équipe visiteuse']] as const) low((m as any)[k], label, 'match', k);
  for (const w of draft.warnings) if (/manquante|illisible|non lisible|aucun texte|OCR non disponible/i.test(w)) add({ id: `doc:${norm(w).slice(0, 40)}`, section: 'match', severity: 'attention', message: w });

  // --- Composition (joueurs du club)
  const mine = draft.players.filter((p) => p.side === club && p.decision?.kind !== 'ignore');
  if (club) {
    if (!mine.length) add({ id: 'compo_vide', section: 'composition', severity: 'bloquant', message: 'Aucun joueur du club lu sur la feuille : complétez la composition ou validez seulement les informations du match.' });
    const starters = mine.filter((p) => p.starter.value === true).length;
    if (mine.length && starters > 11) add({ id: 'titulaires_trop', section: 'composition', severity: 'bloquant', message: `${starters} titulaires indiqués (11 au maximum).` });
    else if (mine.length && starters < 11) add({ id: 'titulaires_moins', section: 'composition', severity: 'attention', message: `${starters} titulaire(s) seulement : vérifiez la liste (joueurs non lus ou équipe incomplète).`, });
    if (mine.some((p) => p.starter.value == null)) add({ id: 'statut_inconnu', section: 'composition', severity: 'bloquant', message: 'Statut titulaire / remplaçant non renseigné pour certains joueurs.' });
    const byOrder = mine.filter((p) => p.starter.prov?.method === 'deduit' && p.starter.prov.confidence >= 0.6 && !p.starter.edited);
    if (byOrder.length) add({ id: 'statut_ordre_liste', section: 'composition', severity: 'attention', message: `Type (T/R) illisible pour ${byOrder.length} joueur(s) : statut déduit de l’ordre de la liste FRMF (11 titulaires en premier), à vérifier.` });
    if (mine.some((p) => p.starter.prov?.method === 'deduit' && p.starter.prov.confidence < 0.6 && !p.starter.edited)) add({ id: 'titulaires_deduits', section: 'composition', severity: 'attention', message: 'Titulaires non distingués sur la feuille : les 11 premiers ont été retenus, à confirmer.' });
    const nums = new Map<number, DPlayer[]>();
    for (const p of mine) if (p.number.value != null) (nums.get(p.number.value) ?? nums.set(p.number.value, []).get(p.number.value)!).push(p);
    for (const [n, l] of nums) if (l.length > 1) add({ id: `num_double:${n}`, section: 'composition', severity: 'bloquant', message: `Numéro ${n} attribué à plusieurs joueurs : ${l.map((p) => p.name.value).join(', ')}.` });
    for (const p of mine) {
      const nm = p.name.value ?? '(nom illisible)';
      if (p.number.value == null) add({ id: `num_absent:${p.key}`, section: 'composition', severity: 'attention', message: `${nm} : numéro non lu.`, ref: p.key });
      if (!p.name.value) add({ id: `nom_absent:${p.key}`, section: 'composition', severity: 'bloquant', message: `Ligne ${p.key} : nom illisible, à saisir ou à ignorer.`, ref: p.key });
      for (const f of p.name.flags ?? []) {
        if (f.startsWith('ocr_corrige:')) add({ id: `ocr:${p.key}`, section: 'composition', severity: 'attention', message: `${nm} : lu « ${f.slice(12)} » par l’OCR, corrigé en « ${nm} ». À vérifier.`, ref: p.key });
        if (f.startsWith('numero_illisible:')) add({ id: `numill:${p.key}`, section: 'composition', severity: 'attention', message: `${nm} : numéro illisible (« ${f.slice(17)} »).`, ref: p.key });
        if (f.startsWith('statut_contradictoire_ordre:')) add({ id: `statut_ordre:${p.key}`, section: 'composition', severity: 'attention', message: `${nm} : statut lu « ${f.split(':')[1]} » alors que sa place dans la liste indique ${p.starter.value ? 'titulaire' : 'remplaçant'} ; vérifiez sur le document.`, ref: p.key });
        if (f === 'numero_deduit_evenements') add({ id: `numded:${p.key}`, section: 'composition', severity: 'attention', message: `${nm} : numéro illisible dans la liste, repris des changements / buts / cartons (${p.number.value}).`, ref: p.key });
      }
      low(p.name, nm, 'composition', `${p.key}.name`); low(p.number, `${nm} (numéro)`, 'composition', `${p.key}.number`);
      const dec = p.decision!;
      if (dec.kind === 'unresolved' && p.match?.status === 'ambigu') add({ id: `rapprochement:${p.key}`, section: 'composition', severity: 'bloquant', message: `${nm} : plusieurs joueurs de l’effectif correspondent (${p.match.candidates.slice(0, 3).map((c) => c.full_name).join(', ')}). Choisissez le bon joueur.`, ref: p.key });
      if (dec.kind === 'existing' && !dec.confirmed) add({ id: `confirmer:${p.key}`, section: 'composition', severity: 'bloquant', message: `${nm} → ${p.match?.candidates.find((c) => c.id === dec.player_id)?.full_name ?? 'joueur proposé'} : rapprochement proposé (${Math.round((p.match?.score ?? 0) * 100)} %), à confirmer.`, ref: p.key });
      if (dec.kind === 'create') {
        const similar = ctx.roster.map((r) => ({ r, s: nameSimilarity(dec.create_name ?? nm, r.full_name) })).filter((x) => x.s >= 0.75).sort((a, b) => b.s - a.s)[0];
        if (similar) add({ id: `creation_similaire:${p.key}`, section: 'composition', severity: 'attention', message: `Création de « ${dec.create_name ?? nm} » alors que « ${similar.r.full_name} » existe déjà (${Math.round(similar.s * 100)} %). Vérifiez qu’il ne s’agit pas du même joueur.`, ref: p.key });
        if (!(dec.create_name ?? p.name.value)) add({ id: `creation_nom:${p.key}`, section: 'composition', severity: 'bloquant', message: 'Nom du joueur à créer manquant.', ref: p.key });
      }
    }
    const absent = mine.filter((p) => p.decision?.kind === 'unresolved' && p.match?.status !== 'ambigu');
    if (absent.length) add({ id: 'joueurs_absents', section: 'composition', severity: 'bloquant', ref: absent.map((p) => p.key).join(','),
      message: `${absent.length} joueur(s) lu(s) sur la feuille ne sont pas encore dans l’effectif du club : ${absent.map((p) => `${p.number.value ?? '?'} ${p.name.value ?? '?'}`).join(', ')}. Créez-les (bouton ci-dessous), ou rattachez-les à un joueur existant dans l’onglet Composition.` });
    const ids = new Map<number, DPlayer[]>();
    for (const p of mine) if (p.decision?.kind === 'existing' && p.decision.player_id) (ids.get(p.decision.player_id) ?? ids.set(p.decision.player_id, []).get(p.decision.player_id)!).push(p);
    for (const [, l] of ids) if (l.length > 1) add({ id: `joueur_double:${l[0].decision!.player_id}`, section: 'composition', severity: 'bloquant', message: `Le même joueur de l’effectif est attribué à plusieurs lignes : ${l.map((p) => p.name.value).join(', ')}.` });
  }

  // --- Événements
  const evs = draft.events.filter((e) => e.include);
  const teamPlayers = (s: Side | null) => draft.players.filter((p) => p.side === s && p.decision?.kind !== 'ignore');
  const findP = (s: Side | null, n: number | null, name: string | null) => {
    const tp = teamPlayers(s);
    return (n != null ? tp.find((p) => p.number.value === n) : undefined) ?? (name ? tp.find((p) => p.name.value && nameSimilarity(p.name.value, name) >= 0.8) : undefined);
  };
  const label = (e: DEvent) => `${e.minute.value != null ? e.minute.value + "'" : "(minute ?)"} ${({ but: 'But', but_penalty: 'But sur penalty', but_csc: 'But contre son camp', carton_jaune: 'Avertissement', carton_rouge: 'Expulsion', remplacement: 'Remplacement' } as any)[e.type.value ?? ''] ?? 'Événement'}`;
  const onField: Record<Side, Set<number>> = { home: new Set(), away: new Set() }, entered: Record<Side, Set<number>> = { home: new Set(), away: new Set() };
  for (const p of draft.players) if (p.starter.value && p.number.value != null) onField[p.side].add(p.number.value);
  const yellows = new Map<string, number>(), reds = new Map<string, number | null>();
  const sorted = [...evs].sort((a, b) => (a.minute.value ?? 999) - (b.minute.value ?? 999));
  for (const e of sorted) {
    const L = label(e);
    if (!e.type.value) { add({ id: `ev_type:${e.id}`, section: 'evenements', severity: 'bloquant', message: `Événement ${e.id} : type non reconnu.`, ref: e.id }); continue; }
    if (!e.side.value) { add({ id: `ev_equipe:${e.id}`, section: 'evenements', severity: 'bloquant', message: `${L} : équipe non identifiée.`, ref: e.id }); continue; }
    if (e.minute.value == null) add({ id: `ev_minute:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : minute non renseignée.`, ref: e.id });
    else if (e.minute.value > draft.duration + 20) add({ id: `ev_minute_hors:${e.id}`, section: 'evenements', severity: 'bloquant', message: `${L} : minute ${e.minute.value} incompatible avec la durée du match (${draft.duration} min).`, ref: e.id });
    for (const f of e.flags) {
      if (f.startsWith('contradiction_tableau:')) add({ id: `ev_contra:${e.id}`, section: 'evenements', severity: 'bloquant', acceptable: true, message: `${L} : contradiction entre le tableau des événements et les colonnes Entrée/Sortie (${f.slice(22)}). Corrigez la valeur ou acceptez celle retenue avec un commentaire.`, ref: e.id });
      else if (f === 'sens_incertain') add({ id: `ev_sens:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : sens du remplacement (sortant / entrant) non indiqué, vérifiez.`, ref: e.id });
      else if (f === 'minute_deduite_du_tableau') add({ id: `ev_mindeduite:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : minute illisible dans le tableau des événements, reprise des colonnes Entrée/Sortie.`, ref: e.id });
      else if (f.startsWith('minute_incertaine:') || f.startsWith('minute_illisible:')) add({ id: `ev_minill:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : minute lue « ${f.split(':')[1]} », à vérifier.`, ref: e.id });
      else if (f.includes('numero_nom_discordants')) add({ id: `ev_discord:${e.id}`, section: 'evenements', severity: 'bloquant', acceptable: true, message: `${L} : le numéro et le nom ne désignent pas le même joueur (${f.split(':')[1]}).`, ref: e.id });
      else if (f.startsWith('numero') || f.startsWith('numeros_illisibles')) add({ id: `ev_numill:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : numéro illisible (« ${f.split(':')[1]} »).`, ref: e.id });
      else if (f === 'appariement_incertain' || f === 'remplacement_incomplet') add({ id: `ev_incomplet:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : remplacement déduit des colonnes Entrée/Sortie, ${f === 'remplacement_incomplet' ? 'joueur entrant ou sortant manquant' : 'appariement entrant/sortant incertain'}.`, ref: e.id });
      else if (f.startsWith('equipe_illisible')) add({ id: `ev_eqill:${e.id}`, section: 'evenements', severity: 'attention', message: `${L} : équipe lue « ${f.split(':')[1]} ».`, ref: e.id });
    }
    low(e.minute, `${L} (minute)`, 'evenements', `${e.id}.minute`); low(e.number, `${L} (numéro)`, 'evenements', `${e.id}.number`);
    const s = e.side.value; const ours = s === club;
    if (e.type.value === 'remplacement') {
      const o = e.number.value, i = e.numberIn.value;
      if (o == null || i == null) { add({ id: `rempl_incomplet:${e.id}`, section: 'evenements', severity: ours ? 'bloquant' : 'attention', message: `${L} : joueur ${o == null ? 'sortant' : 'entrant'} non identifié.`, ref: e.id }); continue; }
      if (teamPlayers(s).length) {
        if (!onField[s].has(o)) add({ id: `rempl_sortant:${e.id}`, section: 'evenements', severity: ours ? 'bloquant' : 'attention', acceptable: true, message: `${L} : le n°${o} sort alors qu’il n’est pas sur le terrain (ni titulaire, ni entré avant).`, ref: e.id });
        const pin = findP(s, i, null);
        if (!pin) add({ id: `rempl_entrant_absent:${e.id}`, section: 'evenements', severity: ours ? 'bloquant' : 'attention', message: `${L} : le n°${i} n’est pas sur la feuille de son équipe.`, ref: e.id });
        else if (pin.starter.value) add({ id: `rempl_entrant_tit:${e.id}`, section: 'evenements', severity: ours ? 'bloquant' : 'attention', acceptable: true, message: `${L} : le n°${i} (${pin.name.value}) entre alors qu’il est indiqué titulaire.`, ref: e.id });
        else if (entered[s].has(i)) add({ id: `rempl_entrant_deja:${e.id}`, section: 'evenements', severity: 'bloquant', message: `${L} : le n°${i} est déjà entré en jeu.`, ref: e.id });
      }
      onField[s].delete(o); onField[s].add(i); entered[s].add(i);
      continue;
    }
    const pl = findP(s, e.number.value, e.name.value);
    if (ours && !pl) add({ id: `ev_joueur:${e.id}`, section: 'evenements', severity: 'bloquant', message: `${L} : joueur ${e.number.value != null ? 'n°' + e.number.value : ''} ${e.name.value ?? ''} introuvable dans la composition du club.`, ref: e.id });
    const pk = `${s}:${e.number.value ?? e.name.value}`;
    if (reds.has(pk) && e.minute.value != null && (reds.get(pk) ?? 0) < e.minute.value) add({ id: `apres_rouge:${e.id}`, section: 'evenements', severity: 'bloquant', acceptable: true, message: `${L} : événement après l’expulsion du même joueur.`, ref: e.id });
    if (e.type.value === 'carton_jaune') { yellows.set(pk, (yellows.get(pk) ?? 0) + 1); }
    if (e.type.value === 'carton_rouge') reds.set(pk, e.minute.value);
    if (pl?.number.value != null && !isGoal(e.type.value) && e.minute.value != null && !onField[s].has(pl.number.value) && !pl.starter.value && !entered[s].has(pl.number.value) && e.type.value === 'carton_rouge') { /* banc : autorisé */ }
  }
  for (const [pk, n] of yellows) if (n >= 2 && !reds.has(pk)) add({ id: `deux_jaunes:${pk}`, section: 'evenements', severity: 'attention', message: `Joueur ${pk.split(':')[1]} : deux avertissements sans expulsion enregistrée.` });
  // doublons
  const seen = new Map<string, DEvent>();
  for (const e of evs) { const k = `${e.type.value}|${e.minute.value}|${e.side.value}|${e.number.value}|${e.numberIn.value}`; if (seen.has(k)) add({ id: `ev_double:${e.id}`, section: 'evenements', severity: 'bloquant', acceptable: true, message: `${label(e)} : événement en double (identique à ${seen.get(k)!.id}).`, ref: e.id }); else seen.set(k, e); }
  // score ↔ buts
  if (m.score_home.value != null && m.score_away.value != null) {
    const g = goalCounts(draft); const anyGoal = evs.some((e) => isGoal(e.type.value));
    if (anyGoal && (g.home !== m.score_home.value || g.away !== m.score_away.value))
      add({ id: 'score_buts', section: 'evenements', severity: 'bloquant', acceptable: true, message: `Les buts listés (${g.home}-${g.away}) ne correspondent pas au score indiqué (${m.score_home.value}-${m.score_away.value}). Corrigez le score ou les buts, ou acceptez l’écart avec un commentaire (buteur non indiqué, etc.).` });
    else if (!anyGoal && m.score_home.value + m.score_away.value > 0) add({ id: 'buts_absents', section: 'evenements', severity: 'attention', message: 'Le score indique des buts mais aucun buteur n’a été lu.' });
  }
  // résolutions : un contrôle « acceptable » peut être levé par une décision explicite commentée
  return out.map((c) => (c.acceptable && draft.resolutions[c.id]?.accepted && draft.resolutions[c.id].comment?.trim() ? { ...c, severity: 'attention', message: `${c.message} — Accepté : « ${draft.resolutions[c.id].comment} »` } : c));
}

export const blocking = (checks: Check[], sections: Section[]) => checks.filter((c) => c.severity === 'bloquant' && sections.includes(c.section));

/** Minutes jouées des joueurs du club à partir de la composition et des remplacements / expulsions retenus. */
export function draftMinutes(draft: Draft) {
  const club = draft.club_side.value; if (!club) return new Map<string, { minute_in: number | null; minute_out: number | null; minutes: number | null; entered: boolean }>();
  const mine = draft.players.filter((p) => p.side === club && p.decision?.kind !== 'ignore');
  const evs = draft.events.filter((e) => e.include && e.side.value === club && (e.type.value === 'remplacement' || e.type.value === 'carton_rouge'))
    .map((e) => ({ type: e.type.value!, minute: e.minute.value, number: e.number.value, numberIn: e.numberIn.value }));
  const r = computeMinutes(mine.map((p) => ({ number: p.number.value, starter: !!p.starter.value })), evs, draft.duration);
  return new Map(mine.map((p, i) => [p.key, r[i]]));
}

/** Différences entre l'extraction initiale et le brouillon (historique des corrections). */
export function corrections(draft: Draft) {
  const out: { field: string; extracted: any; value: any }[] = [];
  const cmp = (field: string, f: DField<any>) => { if (JSON.stringify(f.value) !== JSON.stringify(f.extracted)) out.push({ field, extracted: f.extracted, value: f.value }); };
  cmp('club_side', draft.club_side);
  for (const [k, f] of Object.entries(draft.match)) cmp(`match.${k}`, f as DField<any>);
  for (const p of draft.players) for (const k of ['number', 'name', 'license', 'starter', 'minute_in', 'minute_out'] as const) cmp(`joueur ${p.key}.${k}`, p[k] as DField<any>);
  for (const e of draft.events) { for (const k of ['type', 'minute', 'side', 'number', 'numberIn'] as const) cmp(`événement ${e.id}.${k}`, e[k] as DField<any>); if (!e.include) out.push({ field: `événement ${e.id}`, extracted: 'inclus', value: 'exclu' }); }
  return out;
}
