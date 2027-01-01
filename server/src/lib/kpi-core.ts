// =====================================================================
// Moteur de calcul des KPI — fonctions pures (sans accès BDD), testées unitairement.
// Règle fondamentale : une donnée manquante n'est JAMAIS traitée comme un zéro.
// =====================================================================

export type KpiStatus = 'ok' | 'non_calculable' | 'donnees_manquantes';
export interface KpiResult {
  value: number | null;
  status: KpiStatus;
  reason?: string;
  numerator?: number | null;
  denominator?: number | null;
  details?: Record<string, any>;
  reserves?: string[];      // réserves de fiabilité (période non complète, mouvements non rapprochés...)
}

export const missing = (reason: string, extra: Partial<KpiResult> = {}): KpiResult => ({ value: null, status: 'donnees_manquantes', reason, ...extra });
export const notComputable = (reason: string, extra: Partial<KpiResult> = {}): KpiResult => ({ value: null, status: 'non_calculable', reason, ...extra });
export const ok = (value: number, extra: Partial<KpiResult> = {}): KpiResult => ({ value, status: 'ok', ...extra });

/** Ratio en % : numérateur / dénominateur × 100, arrondi à 2 décimales. */
export function ratioPct(num: number | null | undefined, den: number | null | undefined, labels = { num: 'numérateur', den: 'dénominateur' }): KpiResult {
  if (num == null) return missing(`Donnée manquante : ${labels.num}.`, { numerator: null, denominator: den ?? null });
  if (den == null) return missing(`Donnée manquante : ${labels.den}.`, { numerator: num, denominator: null });
  if (den === 0) return notComputable(`Non calculable : ${labels.den} égal à zéro.`, { numerator: num, denominator: 0 });
  // Arithmétique entière avant arrondi : évite les erreurs de virgule flottante (61,725 % -> 61,73 %)
  return ok(Math.round((num * 10000) / den) / 100, { numerator: num, denominator: den });
}

/** Quotient simple (ex. points par match, coût par point). */
export function quotient(num: number | null | undefined, den: number | null | undefined, labels = { num: 'numérateur', den: 'dénominateur' }, decimals = 2): KpiResult {
  if (num == null) return missing(`Donnée manquante : ${labels.num}.`, { numerator: null, denominator: den ?? null });
  if (den == null) return missing(`Donnée manquante : ${labels.den}.`, { numerator: num, denominator: null });
  if (den === 0) return notComputable(`Non calculable : ${labels.den} égal à zéro.`, { numerator: num, denominator: 0 });
  const f = 10 ** decimals;
  return ok(Math.round((num * f) / den) / f, { numerator: num, denominator: den });
}

export function round2(x: number) { return Math.round((x + Math.sign(x) * Number.EPSILON) * 100) / 100; }

// ------------------------------------------------------------ Écarts
export type Direction = 'hausse_favorable' | 'baisse_favorable' | 'neutre';
export type VarianceMode = 'valeur' | 'points' | 'pourcentage';
export interface Variance {
  target: number | null;
  actual: number | null;
  gap_value: number | null;     // réel − objectif (dans l'unité du KPI)
  gap_relative: number | null;  // en points (KPI en %) ou en % de l'objectif (KPI en valeur)
  gap_relative_unit: 'points' | '%' | null;
  assessment: 'favorable' | 'defavorable' | 'conforme' | 'indetermine';
}

/**
 * Convention : écart = réel − objectif.
 * - variance_mode 'points'      : écart relatif exprimé en points (KPI en %), = écart en valeur.
 * - variance_mode 'pourcentage' : écart relatif = (réel − objectif) / |objectif| × 100.
 * - variance_mode 'valeur'      : pas d'écart relatif.
 * Le caractère favorable dépend du sens de l'indicateur.
 */
export function variance(actual: number | null, target: number | null, mode: VarianceMode, direction: Direction): Variance {
  const base: Variance = { target, actual, gap_value: null, gap_relative: null, gap_relative_unit: null, assessment: 'indetermine' };
  if (actual == null || target == null) return base;
  const gap = round2(actual - target);
  base.gap_value = gap;
  if (mode === 'points') { base.gap_relative = gap; base.gap_relative_unit = 'points'; }
  if (mode === 'pourcentage') {
    base.gap_relative = target === 0 ? null : round2(((actual - target) / Math.abs(target)) * 100);
    base.gap_relative_unit = target === 0 ? null : '%';
  }
  if (direction === 'neutre') base.assessment = 'indetermine';
  else if (gap === 0) base.assessment = 'conforme';
  else base.assessment = (direction === 'hausse_favorable') === gap > 0 ? 'favorable' : 'defavorable';
  return base;
}

// ------------------------------------------------------------ Statuts d'opérations
export function revenueStatus(r: { cancelled: boolean; due_cents: number | null; due_date: string | null; received_cents: number }, today: string): string {
  if (r.cancelled) return 'annulee';
  if (r.due_cents == null) return r.received_cents > 0 ? 'partiellement_encaissee' : 'prevue';
  // retour du Store : recette négative, soldée quand le remboursement ou l'avoir a été utilisé (jamais « en retard »)
  if (r.due_cents < 0) return r.received_cents <= r.due_cents ? 'encaissee' : r.received_cents < 0 ? 'partiellement_encaissee' : 'due';
  if (r.received_cents >= r.due_cents && r.due_cents > 0) return 'encaissee';
  if (r.due_date && r.due_date < today) return 'en_retard';
  if (r.received_cents > 0) return 'partiellement_encaissee';
  return 'due';
}

export function expenseStatus(e: { cancelled: boolean; invoiced_cents: number | null; due_date: string | null; paid_cents: number }, today: string): string {
  if (e.cancelled) return 'annulee';
  if (e.invoiced_cents == null) return e.paid_cents > 0 ? 'acompte_verse' : 'engagee';
  if (e.paid_cents >= e.invoiced_cents) return 'payee';
  if (e.due_date && e.due_date < today) return 'echue_impayee';
  if (e.paid_cents > 0) return 'partiellement_payee';
  return 'a_payer';
}

// ------------------------------------------------------------ KPI F6 : recouvrement
/**
 * Créances échues à recouvrer au début de la période : pour chaque créance dont l'échéance
 * est antérieure au début de période, reste dû = dû − encaissé avant le début de période (> 0).
 * Encaissé pendant la période : encaissements de la période sur ces mêmes créances,
 * plafonnés au reste dû d'ouverture (pas de double comptage, trop-perçus exclus).
 */
export function recoveryRate(items: { due_cents: number; received_before: number; received_during: number }[]): KpiResult {
  let opening = 0, collected = 0, n = 0;
  for (const it of items) {
    const rest = it.due_cents - it.received_before;
    if (rest <= 0) continue;
    n++;
    opening += rest;
    collected += Math.min(rest, Math.max(0, it.received_during));
  }
  const r = ratioPct(collected, opening, { num: 'créances échues encaissées', den: "créances échues à recouvrer en début de période" });
  return { ...r, details: { creances_concernees: n, a_recouvrer_ouverture_cents: opening, recouvre_cents: collected } };
}

// ------------------------------------------------------------ KPI F7 : ancienneté des dettes
export function agingBuckets(items: { outstanding_cents: number; due_date: string; third_party: string | null }[], asOf: string) {
  const buckets = { '0-30': 0, '31-60': 0, '61-90': 0, '>90': 0 } as Record<string, number>;
  const creditors = new Set<string>();
  let total = 0;
  for (const it of items) {
    if (it.outstanding_cents <= 0) continue;
    const days = Math.floor((Date.parse(asOf) - Date.parse(it.due_date)) / 86400000);
    const k = days <= 30 ? '0-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '>90';
    buckets[k] += it.outstanding_cents;
    total += it.outstanding_cents;
    creditors.add(it.third_party ?? '(tiers non renseigné)');
  }
  return { total_cents: total, creditors: creditors.size, buckets };
}

// ------------------------------------------------------------ KPI F8 : dépendance
export function dependency(all: { source: string; cents: number }[]): KpiResult {
  const bySource = all.filter((x) => x.cents >= 0);   // une catégorie où les retours dépassent les ventes n'est pas une source de recettes
  const total = bySource.reduce((s, x) => s + x.cents, 0);
  if (bySource.length === 0) return missing('Aucune recette enregistrée sur la période.');
  if (total === 0) return notComputable('Recettes totales égales à zéro.');
  const top = [...bySource].sort((a, b) => b.cents - a.cents)[0];
  const r = ratioPct(top.cents, total, { num: 'recettes principale source', den: 'recettes totales' });
  return { ...r, details: { principale_source: top.source, ventilation: bySource.map((s) => ({ ...s, part: round2((s.cents / total) * 100) })) } };
}

// ------------------------------------------------------------ Sport
/** Règle officielle du football, appliquée partout : victoire 3 points, nul 1 point, défaite 0 point. */
export const OFFICIAL_POINTS = Object.freeze({ win: 3, draw: 1, loss: 0 });
export type MatchResult = 'V' | 'N' | 'D';
/** Résultat d'un match (null si le score n'est pas saisi). Les scores sont convertis en nombres : « 10 » > « 2 ». */
export function matchResult(gf: unknown, ga: unknown): MatchResult | null {
  if (gf == null || ga == null || gf === '' || ga === '') return null;
  const f = Number(gf), a = Number(ga);
  if (!Number.isFinite(f) || !Number.isFinite(a)) return null;
  return f > a ? 'V' : f === a ? 'N' : 'D';
}
export function matchPoints(gf: unknown, ga: unknown): number | null {
  const r = matchResult(gf, ga);
  return r == null ? null : r === 'V' ? OFFICIAL_POINTS.win : r === 'N' ? OFFICIAL_POINTS.draw : OFFICIAL_POINTS.loss;
}
/** Bilan d'une liste de matchs : un même match (même identifiant) n'est jamais compté deux fois ;
 *  deux matchs de la même équipe à la même date contre le même adversaire sont signalés comme doublons probables. */
export function sportRecord(matches: { id: number; match_date: string; opponent?: string | null; team_id?: number | null; goals_for: unknown; goals_against: unknown }[]) {
  const seen = new Set<number>(); const keys = new Map<string, number>();
  let matchs = 0, victoires = 0, nuls = 0, defaites = 0, buts_marques = 0, buts_encaisses = 0;
  for (const m of matches) {
    if (seen.has(m.id)) continue; seen.add(m.id);
    const r = matchResult(m.goals_for, m.goals_against); if (!r) continue;
    matchs++; if (r === 'V') victoires++; else if (r === 'N') nuls++; else defaites++;
    buts_marques += Number(m.goals_for); buts_encaisses += Number(m.goals_against);
    const k = `${m.team_id ?? ''}|${String(m.match_date).slice(0, 10)}|${String(m.opponent ?? '').trim().toLowerCase()}`;
    keys.set(k, (keys.get(k) ?? 0) + 1);
  }
  const points = victoires * OFFICIAL_POINTS.win + nuls * OFFICIAL_POINTS.draw + defaites * OFFICIAL_POINTS.loss;
  const doublons_probables = [...keys.values()].filter((n) => n > 1).reduce((s, n) => s + n - 1, 0);
  return { matchs, victoires, nuls, defaites, points, buts_marques, buts_encaisses, doublons_probables };
}

// ------------------------------------------------------------ Dates
export function monthStart(d: string) { return d.slice(0, 7) + '-01'; }
export function monthEnd(d: string) {
  const [y, m] = d.slice(0, 7).split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${d.slice(0, 7)}-${String(last).padStart(2, '0')}`;
}
export function addDays(d: string, n: number) {
  const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
}
export function monthsBetween(start: string, end: string): string[] {
  const out: string[] = [];
  let [y, m] = start.slice(0, 7).split('-').map(Number);
  const [ey, em] = end.slice(0, 7).split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, '0')}-01`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}
export function todayCasablanca() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());
}
