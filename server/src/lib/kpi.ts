// Couche données des KPI : agrège depuis PostgreSQL puis délègue aux fonctions pures de kpi-core.
import { one, q } from '../db/index.js';
import {
  KpiResult, ratioPct, quotient, missing, notComputable, ok, recoveryRate, agingBuckets, dependency,
  sportRecord, monthStart, monthEnd, monthsBetween, variance, round2, addDays, todayCasablanca,
} from './kpi-core.js';
import { storeKpis } from './store-kpis.js';

export interface Period { start: string; end: string }
export interface Scope { clubId: number; seasonId: number; departmentId?: number | null }

const dep = (alias: string, s: Scope, idx: number) => (s.departmentId ? ` AND ${alias}.department_id = $${idx}` : '');
const depP = (s: Scope) => (s.departmentId ? [s.departmentId] : []);

export async function getSeason(clubId: number, seasonId: number) {
  return one<{ id: number; label: string; start_date: string; end_date: string; status: string }>(
    'SELECT id,label,start_date,end_date,status FROM seasons WHERE id=$1 AND club_id=$2', [seasonId, clubId]);
}

// ------------------------------------------------------------ Complétude des périodes
export async function completeness(clubId: number, p: Period) {
  const months = monthsBetween(p.start, p.end);
  const rows = await q<{ month: string; status: string }>(`SELECT month,status FROM periods WHERE club_id=$1 AND month BETWEEN $2 AND $3`, [clubId, monthStart(p.start), monthStart(p.end)]);
  const map = new Map(rows.map((r) => [r.month, r.status]));
  const incomplete = months.filter((m) => !['saisie_complete', 'cloturee'].includes(map.get(m) ?? 'ouverte'));
  return { months, incomplete, complete: incomplete.length === 0 };
}
function fmtMonths(ms: string[]) { return ms.map((m) => `${m.slice(5, 7)}/${m.slice(0, 4)}`).join(', '); }

/** Flux : si aucune opération n'est saisie ET que la période n'est pas déclarée complète -> données manquantes. */
function flowValue(sum: number, count: number, comp: { complete: boolean; incomplete: string[] }, label: string): { value: number | null; reserve?: string; missingReason?: string } {
  if (count === 0 && !comp.complete) return { value: null, missingReason: `Aucune ${label} saisie et période non déclarée complète (${fmtMonths(comp.incomplete)}).` };
  return { value: sum, reserve: comp.complete ? undefined : `Saisie non déclarée complète pour ${fmtMonths(comp.incomplete)} : valeur provisoire.` };
}
function withReserves(r: KpiResult, ...res: (string | undefined)[]): KpiResult {
  const list = [...(r.reserves ?? []), ...res.filter(Boolean) as string[]];
  return list.length ? { ...r, reserves: Array.from(new Set(list)) } : r;
}

// ------------------------------------------------------------ Agrégats financiers
export async function receiptsSum(s: Scope, p: Period) {
  return (await one<{ s: number; n: number }>(`SELECT COALESCE(SUM(rr.amount_cents),0)::bigint s, COUNT(*)::int n FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id
    WHERE r.club_id=$1 AND NOT r.cancelled AND rr.receipt_date BETWEEN $2 AND $3${dep('r', s, 4)}`, [s.clubId, p.start, p.end, ...depP(s)]))!;
}
export async function paymentsSum(s: Scope, p: Period) {
  return (await one<{ s: number; n: number }>(`SELECT COALESCE(SUM(ep.amount_cents),0)::bigint s, COUNT(*)::int n FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id
    WHERE e.club_id=$1 AND NOT e.cancelled AND ep.payment_date BETWEEN $2 AND $3${dep('e', s, 4)}`, [s.clubId, p.start, p.end, ...depP(s)]))!;
}
export async function expensesBooked(s: Scope, p: Period, filter = 'TRUE') {
  return (await one<{ s: number; n: number; engaged: number; ne: number }>(`SELECT
      COALESCE(SUM(e.invoiced_cents) FILTER (WHERE e.invoice_date BETWEEN $2 AND $3),0)::bigint s,
      COUNT(*) FILTER (WHERE e.invoice_date BETWEEN $2 AND $3)::int n,
      COALESCE(SUM(e.committed_cents) FILTER (WHERE e.commitment_date BETWEEN $2 AND $3),0)::bigint engaged,
      COUNT(*) FILTER (WHERE e.commitment_date BETWEEN $2 AND $3)::int ne
    FROM expenses e JOIN categories c ON c.id=e.category_id
    WHERE e.club_id=$1 AND NOT e.cancelled AND ${filter}${dep('e', s, 4)}`, [s.clubId, p.start, p.end, ...depP(s)]))!;
}
export async function revenuesRecognized(s: Scope, p: Period, filter = 'TRUE') {
  return (await one<{ s: number; n: number }>(`SELECT COALESCE(SUM(r.due_cents),0)::bigint s, COUNT(*)::int n FROM revenues r JOIN categories c ON c.id=r.category_id
    WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date BETWEEN $2 AND $3 AND ${filter}${dep('r', s, 4)}`, [s.clubId, p.start, p.end, ...depP(s)]))!;
}

/** Budget approuvé (dernière version approuvée de chaque budget de la saison). null si aucun budget approuvé. */
export async function budgetSum(s: Scope, p: Period, kind: 'recette' | 'depense', filter = 'TRUE') {
  const approved = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM budgets b JOIN budget_versions bv ON bv.budget_id=b.id WHERE b.club_id=$1 AND b.season_id=$2 AND bv.status='approuve'`, [s.clubId, s.seasonId]);
  if (!approved?.n) return null;
  const r = await one<{ s: number }>(`WITH v AS (
      SELECT DISTINCT ON (b.id) bv.id FROM budgets b JOIN budget_versions bv ON bv.budget_id=b.id
      WHERE b.club_id=$1 AND b.season_id=$2 AND bv.status='approuve' ORDER BY b.id, bv.version_no DESC)
    SELECT COALESCE(SUM(bl.amount_cents),0)::bigint s FROM budget_lines bl JOIN v ON v.id=bl.version_id JOIN categories c ON c.id=bl.category_id
    WHERE c.kind=$3 AND bl.month BETWEEN $4 AND $5 AND ${filter}${s.departmentId ? ' AND bl.department_id=$6' : ''}`,
    [s.clubId, s.seasonId, kind, monthStart(p.start), monthStart(p.end), ...depP(s)]);
  return r!.s;
}

// ------------------------------------------------------------ Trésorerie
export async function treasuryAt(clubId: number, asOf: string) {
  const accounts = await q<any>(`SELECT a.id,a.name,a.type,a.opening_balance_cents,a.opening_date,
      (SELECT COALESCE(SUM(rr.amount_cents),0) FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE rr.account_id=a.id AND NOT r.cancelled AND rr.receipt_date BETWEEN a.opening_date AND $2)::bigint AS receipts,
      (SELECT COALESCE(SUM(ep.amount_cents),0) FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id WHERE ep.account_id=a.id AND NOT e.cancelled AND ep.payment_date BETWEEN a.opening_date AND $2)::bigint AS payments,
      (SELECT COALESCE(SUM(amount_cents),0) FROM account_restrictions x WHERE x.account_id=a.id AND x.start_date<=$2 AND (x.end_date IS NULL OR x.end_date>=$2))::bigint AS restricted,
      (SELECT COUNT(*) FROM bank_movements m WHERE m.account_id=a.id AND m.mv_date BETWEEN a.opening_date AND $2)::int AS movements,
      (SELECT COALESCE(SUM(m.amount_cents),0) FROM bank_movements m WHERE m.account_id=a.id AND m.mv_date BETWEEN a.opening_date AND $2)::bigint AS movements_sum,
      (SELECT COUNT(*) FROM bank_movements m WHERE m.account_id=a.id AND m.mv_date<=$2 AND m.receipt_id IS NULL AND m.payment_id IS NULL)::int AS unreconciled_movements,
      (SELECT COUNT(*) FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE rr.account_id=a.id AND NOT r.cancelled AND rr.receipt_date<=$2 AND rr.kind<>'compensation' AND NOT EXISTS (SELECT 1 FROM bank_movements m WHERE m.receipt_id=rr.id))::int
       + (SELECT COUNT(DISTINCT COALESCE(ep.group_id, ep.id)) FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id WHERE ep.account_id=a.id AND NOT e.cancelled AND ep.payment_date<=$2 AND NOT EXISTS (SELECT 1 FROM bank_movements m WHERE m.payment_id=COALESCE(ep.group_id, ep.id)))::int AS unreconciled_ops
    FROM bank_accounts a WHERE a.club_id=$1 AND a.active AND a.opening_date<=$2 ORDER BY a.type, a.name`, [clubId, asOf]);
  const out = accounts.map((a) => {
    const book = a.opening_balance_cents + a.receipts - a.payments;
    const statement = a.movements > 0 ? a.opening_balance_cents + a.movements_sum : null;
    return { ...a, book_balance: book, statement_balance: statement, available: book - a.restricted,
      reconciliation_gap: statement == null ? null : statement - book };
  });
  return out;
}

export async function kpiF1(clubId: number, asOf: string): Promise<KpiResult> {
  const acc = await treasuryAt(clubId, asOf);
  if (!acc.length) return missing('Aucun compte bancaire ou de caisse paramétré à cette date.');
  const banks = acc.filter((a) => a.type === 'banque');
  const caisse = acc.filter((a) => a.type === 'caisse');
  const sum = (arr: any[], k: string) => arr.reduce((s, a) => s + Number(a[k]), 0);
  const reserves: string[] = [];
  const unrecMv = sum(banks, 'unreconciled_movements'); const unrecOps = sum(banks, 'unreconciled_ops');
  if (unrecMv) reserves.push(`${unrecMv} mouvement(s) bancaire(s) non rapproché(s).`);
  if (unrecOps) reserves.push(`${unrecOps} encaissement(s)/décaissement(s) bancaire(s) non retrouvé(s) sur relevé.`);
  const noStatement = banks.filter((a) => a.movements === 0).map((a) => a.name);
  if (noStatement.length) reserves.push(`Aucun relevé importé pour : ${noStatement.join(', ')}.`);
  const gaps = banks.filter((a) => a.reconciliation_gap && a.reconciliation_gap !== 0);
  if (gaps.length) reserves.push(`Écart solde relevé / solde comptable sur : ${gaps.map((a) => a.name).join(', ')}.`);
  const value = sum(banks, 'book_balance') + sum(caisse, 'book_balance') - sum(acc, 'restricted');
  return ok(value, { reserves, details: { soldes_bancaires_cents: sum(banks, 'book_balance'), caisse_cents: sum(caisse, 'book_balance'), indisponible_cents: sum(acc, 'restricted'), comptes: acc } });
}

// ------------------------------------------------------------ F2..F8
export async function financialKpis(s: Scope, p: Period, asOf: string) {
  const comp = await completeness(s.clubId, p);
  const res: Record<string, KpiResult> = {};

  // F2 — Taux d'exécution des recettes
  const rc = await receiptsSum(s, p);
  const budRev = await budgetSum(s, p, 'recette');
  const rcv = flowValue(rc.s, rc.n, comp, 'recette encaissée');
  res.F2 = rcv.value == null ? missing(rcv.missingReason!) : budRev == null ? missing('Aucun budget de recettes approuvé pour la saison.') :
    withReserves(ratioPct(rcv.value, budRev, { num: 'recettes encaissées', den: 'recettes budgétées' }), rcv.reserve);

  // F3 — Taux d'exécution des dépenses
  const ex = await expensesBooked(s, p);
  const pay = await paymentsSum(s, p);
  const budExp = await budgetSum(s, p, 'depense');
  const exv = flowValue(ex.s, ex.n, comp, 'dépense comptabilisée');
  const f3details = { engagees_cents: ex.engaged, comptabilisees_cents: ex.s, payees_cents: pay.s, budget_cents: budExp };
  res.F3 = exv.value == null ? missing(exv.missingReason!, { details: f3details }) : budExp == null ? missing('Aucun budget de dépenses approuvé pour la saison.', { details: f3details }) :
    withReserves({ ...ratioPct(exv.value, budExp, { num: 'dépenses comptabilisées', den: 'budget de dépenses' }), details: f3details }, exv.reserve);

  // F4 — Résultat de trésorerie
  if ((rc.n + pay.n) === 0 && !comp.complete) res.F4 = missing(`Aucun flux saisi et période non déclarée complète (${fmtMonths(comp.incomplete)}).`);
  else res.F4 = withReserves(ok(rc.s - pay.s, { details: { encaissements_cents: rc.s, decaissements_cents: pay.s } }), comp.complete ? undefined : 'Saisie non déclarée complète : valeur provisoire.');

  // F5 — Masse salariale / recettes d'exploitation (droits constatés)
  const pers = await expensesBooked(s, p, 'c.is_personnel');
  const opRev = await revenuesRecognized(s, p, 'c.is_operating');
  const pv = flowValue(pers.s, pers.n, comp, 'charge de personnel comptabilisée');
  const ov = flowValue(opRev.s, opRev.n, comp, "recette d'exploitation comptabilisée");
  res.F5 = pv.value == null ? missing(pv.missingReason!) : ov.value == null ? missing(ov.missingReason!) :
    withReserves(ratioPct(pv.value, ov.value, { num: 'charges de personnel', den: "recettes d'exploitation" }), pv.reserve);

  // F6 — Recouvrement des créances échues
  const items = await q<any>(`SELECT r.due_cents,
      COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date < $2),0)::bigint received_before,
      COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date BETWEEN $2 AND $3),0)::bigint received_during
    FROM revenues r WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.due_date < $2${dep('r', s, 4)}`, [s.clubId, p.start, p.end, ...depP(s)]);
  res.F6 = recoveryRate(items);
  const undated = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM revenues r WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.due_date IS NULL`, [s.clubId]);
  if (undated?.n) res.F6 = withReserves(res.F6, `${undated.n} créance(s) sans date d'échéance exclue(s) du calcul.`);

  // F7 — Dettes échues impayées à la date de clôture
  res.F7 = await kpiF7(s, asOf);

  // F8 — Dépendance à une source (recettes constatées par catégorie)
  const src = await q<{ source: string; cents: number }>(`SELECT c.name source, SUM(r.due_cents)::bigint cents FROM revenues r JOIN categories c ON c.id=r.category_id
    WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date BETWEEN $2 AND $3${dep('r', s, 4)} GROUP BY c.name`, [s.clubId, p.start, p.end, ...depP(s)]);
  res.F8 = src.length === 0 && !comp.complete ? missing(`Aucune recette constatée et période non déclarée complète (${fmtMonths(comp.incomplete)}).`) : withReserves(dependency(src), comp.complete ? undefined : 'Saisie non déclarée complète : valeur provisoire.');

  return res;
}

export async function kpiF7(s: Scope, asOf: string): Promise<KpiResult> {
  const items = await q<any>(`SELECT e.reference, e.due_date, tp.name third_party,
      e.invoiced_cents - COALESCE((SELECT SUM(amount_cents) FROM expense_payments p WHERE p.expense_id=e.id AND p.payment_date<=$2),0) AS outstanding_cents
    FROM expenses e LEFT JOIN third_parties tp ON tp.id=e.third_party_id
    WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL AND e.due_date < $2${dep('e', s, 3)}`, [s.clubId, asOf, ...depP(s)]);
  const a = agingBuckets(items, asOf);
  const undated = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM expenses e WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL AND e.due_date IS NULL
    AND e.invoiced_cents > COALESCE((SELECT SUM(amount_cents) FROM expense_payments p WHERE p.expense_id=e.id),0)`, [s.clubId]);
  const r = ok(a.total_cents, { details: { nombre_creanciers: a.creditors, anciennete_cents: a.buckets, dettes: items.filter((i) => i.outstanding_cents > 0) } });
  return undated?.n ? withReserves(r, `${undated.n} facture(s) impayée(s) sans date d'échéance non comptée(s).`) : r;
}

// ------------------------------------------------------------ Sport
export async function sportKpis(clubId: number, seasonId: number, p: Period, teamId?: number | null) {
  const team = teamId ? await one<any>('SELECT * FROM teams WHERE id=$1 AND club_id=$2', [teamId, clubId]) : await one<any>('SELECT * FROM teams WHERE club_id=$1 AND is_first_team ORDER BY id LIMIT 1', [clubId]);
  const res: Record<string, KpiResult> = {};
  if (!team) {
    const m = missing('Aucune équipe de référence (équipe première) paramétrée.');
    return { team: null, results: { S1: m, S2: m, S3: m, S4: m }, summary: null };
  }
  const matches = await q<any>(`SELECT m.*, c.team_id FROM matches m JOIN competitions c ON c.id=m.competition_id
    WHERE c.club_id=$1 AND c.season_id=$2 AND c.team_id=$3 AND m.match_date BETWEEN $4 AND $5 ORDER BY m.match_date`, [clubId, seasonId, team.id, p.start, p.end]);
  const played = matches.filter((m) => m.goals_for != null && m.goals_against != null);
  const today = todayCasablanca();
  const unscored = matches.filter((m) => m.goals_for == null && m.match_date < today).length; // un match futur n'est pas une donnée manquante
  // points : règle officielle (victoire 3, nul 1, défaite 0), calculés à partir des résultats enregistrés
  const rec = sportRecord(played);
  const points = rec.points;
  const summary = { equipe: team.name, matchs: rec.matchs, victoires: rec.victoires, nuls: rec.nuls, defaites: rec.defaites, points, buts_marques: rec.buts_marques, buts_encaisses: rec.buts_encaisses, matchs_sans_score: unscored, doublons_probables: rec.doublons_probables };
  const scoreReserve = [unscored ? `${unscored} match(s) sans score saisi exclu(s).` : '', rec.doublons_probables ? `${rec.doublons_probables} match(s) probablement saisi(s) deux fois (même date, même adversaire) : vérifiez la liste des matchs.` : ''].filter(Boolean).join(' ') || undefined;
  res.S1 = withReserves(quotient(played.length ? points : null, played.length, { num: 'points', den: 'matchs joués' }), scoreReserve);
  if (!played.length) res.S1 = notComputable('Aucun match joué avec score saisi sur la période.');

  const sportExp = await expensesBooked({ clubId, seasonId }, p, 'c.is_sport');
  const comp = await completeness(clubId, p);
  const sv = flowValue(sportExp.s, sportExp.n, comp, 'dépense sportive comptabilisée');
  res.S2 = sv.value == null ? missing(sv.missingReason!) : !played.length ? notComputable('Aucun match joué : coût par point non calculable.') :
    withReserves(quotient(sv.value / 100, points, { num: 'dépenses sportives (MAD)', den: 'points obtenus' }), sv.reserve, scoreReserve);

  const mins = await one<any>(`SELECT COALESCE(SUM(a.minutes),0)::int total, COALESCE(SUM(a.minutes) FILTER (WHERE pl.from_academy),0)::int academy, COUNT(DISTINCT m.id)::int nm
    FROM matches m JOIN competitions c ON c.id=m.competition_id JOIN appearances a ON a.match_id=m.id JOIN players pl ON pl.id=a.player_id
    WHERE c.club_id=$1 AND c.season_id=$2 AND c.team_id=$3 AND m.match_date BETWEEN $4 AND $5 AND m.minutes_complete`, [clubId, seasonId, team.id, p.start, p.end]);
  const incompleteSheets = played.filter((m) => !m.minutes_complete).length;
  res.S3 = mins.nm === 0 ? missing('Aucune feuille de match complète (minutes jouées) sur la période.') :
    withReserves(ratioPct(mins.academy, mins.total, { num: 'minutes joueurs formés au club', den: 'minutes totales' }), incompleteSheets ? `${incompleteSheets} match(s) sans feuille de minutes complète exclu(s).` : undefined);

  const avail = await one<any>(`SELECT COUNT(*)::int effectif,
      COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM availability x WHERE x.player_id=pl.id AND x.start_date<=$3 AND (x.end_date IS NULL OR x.end_date>=$3)))::int indispo
    FROM players pl WHERE pl.club_id=$1 AND pl.team_id=$2 AND pl.active AND (pl.joined_on IS NULL OR pl.joined_on<=$3) AND (pl.left_on IS NULL OR pl.left_on>$3)`, [clubId, team.id, p.end]);
  res.S4 = ratioPct(avail.effectif - avail.indispo, avail.effectif, { num: 'joueurs disponibles', den: 'effectif' });
  if (avail.effectif === 0) res.S4 = missing("Aucun joueur rattaché à l'équipe de référence.");
  (summary as any).effectif = avail.effectif; (summary as any).indisponibles = avail.indispo;
  return { team, results: res, summary };
}

// ------------------------------------------------------------ Formation
export type RefDefinition = 'debut_periode' | 'moyen';
export async function youthEffectif(clubId: number, p: Period, categoryId?: number | null) {
  const months = monthsBetween(p.start, p.end);
  const counts: number[] = [];
  for (const m of months) {
    const r = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM players WHERE club_id=$1 AND youth_category_id IS NOT NULL ${categoryId ? 'AND youth_category_id=$4' : ''}
      AND (joined_on IS NULL OR joined_on<=$3) AND (left_on IS NULL OR left_on>=$2)`, [clubId, m, monthEnd(m), ...(categoryId ? [categoryId] : [])]);
    counts.push(r!.n);
  }
  const start = (await one<{ n: number }>(`SELECT COUNT(*)::int n FROM players WHERE club_id=$1 AND youth_category_id IS NOT NULL ${categoryId ? 'AND youth_category_id=$3' : ''}
      AND (joined_on IS NULL OR joined_on<=$2) AND (left_on IS NULL OR left_on>=$2)`, [clubId, p.start, ...(categoryId ? [categoryId] : [])]))!.n;
  return { moyen: counts.length ? round2(counts.reduce((a, b) => a + b, 0) / counts.length) : 0, debut_periode: start };
}

export async function youthKpis(clubId: number, seasonId: number, p: Period, refDef: RefDefinition = 'debut_periode', categoryId?: number | null) {
  const res: Record<string, KpiResult> = {};
  const eff = await youthEffectif(clubId, p, categoryId);
  const comp = await completeness(clubId, p);
  const yexp = await expensesBooked({ clubId, seasonId }, p, categoryId ? `e.youth_category_id=${Number(categoryId)}` : 'c.is_youth');
  const yv = flowValue(yexp.s, yexp.n, comp, 'dépense de formation comptabilisée');
  res.Y1 = yv.value == null ? missing(yv.missingReason!) : withReserves(quotient(yv.value / 100, eff.moyen, { num: 'dépenses de formation (MAD)', den: 'effectif moyen' }), yv.reserve);
  const att = await one<any>(`SELECT COUNT(*)::int expected, COUNT(*) FILTER (WHERE a.present)::int present FROM attendances a JOIN training_sessions s ON s.id=a.session_id
    JOIN youth_categories yc ON yc.id=s.youth_category_id WHERE yc.club_id=$1 AND s.session_date BETWEEN $2 AND $3 ${categoryId ? 'AND yc.id=$4' : ''}`, [clubId, p.start, p.end, ...(categoryId ? [categoryId] : [])]);
  res.Y2 = att.expected === 0 ? missing("Aucune feuille de présence saisie sur la période.") : ratioPct(att.present, att.expected, { num: 'présences', den: 'présences attendues' });
  const promo = await one<{ n: number }>(`SELECT COUNT(*)::int n FROM player_moves pm JOIN players pl ON pl.id=pm.player_id
    WHERE pl.club_id=$1 AND pm.type='promotion_equipe_premiere' AND pm.move_date BETWEEN $2 AND $3 ${categoryId ? 'AND pl.youth_category_id=$4' : ''}`, [clubId, p.start, p.end, ...(categoryId ? [categoryId] : [])]);
  const ref = refDef === 'moyen' ? eff.moyen : eff.debut_periode;
  res.Y3 = { ...ratioPct(promo!.n, ref, { num: 'joueurs promus', den: 'effectif de référence' }), details: { definition_effectif_reference: refDef === 'moyen' ? 'Effectif moyen mensuel de la période' : "Effectif au début de la période", effectif_reference: ref, promus: promo!.n } };
  return { results: res, effectif: eff };
}

// ------------------------------------------------------------ Gouvernance
export async function governanceKpis(clubId: number, p: Period) {
  const res: Record<string, KpiResult> = {};
  const a = await one<any>(`SELECT
      COUNT(*) FILTER (WHERE due_date<=$2)::int due,
      COUNT(*) FILTER (WHERE due_date<=$2 AND status='realisee')::int done_due,
      COUNT(*) FILTER (WHERE status='realisee' AND completed_at IS NOT NULL AND completed_at<=$2)::int done,
      COUNT(*) FILTER (WHERE status='realisee' AND completed_at IS NOT NULL AND completed_at<=$2 AND completed_at<=due_date)::int on_time,
      COUNT(*) FILTER (WHERE is_corrective AND decision_date<=$2)::int corr,
      COUNT(*) FILTER (WHERE is_corrective AND decision_date<=$2 AND status='realisee')::int corr_done
    FROM actions WHERE club_id=$1 AND decision_date<=$2`, [clubId, p.end]);
  res.G1 = a.due === 0 ? notComputable("Aucune action arrivée à échéance.") : ratioPct(a.done_due, a.due, { num: 'actions réalisées', den: 'actions arrivées à échéance' });
  res.G2 = a.done === 0 ? notComputable('Aucune action réalisée.') : ratioPct(a.on_time, a.done, { num: 'actions réalisées dans les délais', den: 'actions réalisées' });
  const r = await one<any>(`SELECT COUNT(*)::int due, COUNT(*) FILTER (WHERE submitted_on IS NOT NULL AND submitted_on<=due_date)::int ok FROM report_obligations WHERE club_id=$1 AND due_date<=$2`, [clubId, p.end]);
  res.G3 = r.due === 0 ? notComputable('Aucun rapport attendu à cette date.') : ratioPct(r.ok, r.due, { num: 'rapports transmis à temps', den: 'rapports attendus' });
  const c = await one<any>(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE compliant)::int ok FROM purchase_controls WHERE club_id=$1 AND control_date BETWEEN $2 AND $3`, [clubId, p.start, p.end]);
  res.G4 = c.n === 0 ? missing("Aucun contrôle d'achat enregistré sur la période.") : ratioPct(c.ok, c.n, { num: 'achats conformes', den: 'achats contrôlés' });
  res.G5 = a.corr === 0 ? notComputable('Aucune action corrective décidée.') : ratioPct(a.corr_done, a.corr, { num: 'actions correctives clôturées', den: 'actions correctives décidées' });
  return res;
}

// ------------------------------------------------------------ Tableau KPI consolidé
export async function kpiBoard(s: Scope, month: string, opts: { teamId?: number | null; refDef?: RefDefinition } = {}) {
  const season = await getSeason(s.clubId, s.seasonId);
  if (!season) throw new Error('Saison introuvable');
  const mStart = monthStart(month), mEnd = monthEnd(month);
  const monthP = { start: mStart, end: mEnd };
  const cumP = { start: season.start_date, end: mEnd < season.end_date ? mEnd : season.end_date };
  // Date d'arrêté des soldes : fin du mois, sans dépasser la date du jour (aucune projection dans le futur)
  const today = todayCasablanca();
  const asOf = mEnd < today ? mEnd : today;

  const [fm, fc, f1, sm, sc, ym, yc, gm, gc, stm, stc] = await Promise.all([
    financialKpis(s, monthP, asOf), financialKpis(s, cumP, asOf), kpiF1(s.clubId, asOf),
    sportKpis(s.clubId, s.seasonId, monthP, opts.teamId), sportKpis(s.clubId, s.seasonId, cumP, opts.teamId),
    youthKpis(s.clubId, s.seasonId, monthP, opts.refDef), youthKpis(s.clubId, s.seasonId, cumP, opts.refDef),
    governanceKpis(s.clubId, monthP), governanceKpis(s.clubId, cumP),
    storeKpis(s.clubId, monthP, asOf, s.departmentId), storeKpis(s.clubId, cumP, asOf, s.departmentId),
  ]);
  const monthly: Record<string, KpiResult> = { F1: f1, ...fm, ...sm.results, ...ym.results, ...gm, ...stm };
  const cumul: Record<string, KpiResult> = { F1: f1, ...fc, F7: fm.F7, ...sc.results, ...yc.results, ...gc, ...stc };

  const defs = await q<any>('SELECT * FROM kpi_definitions WHERE club_id=$1 AND active ORDER BY family, code', [s.clubId]);
  const targets = await q<any>(`SELECT DISTINCT ON (kpi_code) * FROM kpi_targets WHERE club_id=$1 AND season_id=$2 AND status='approuve' ORDER BY kpi_code, approved_at DESC`, [s.clubId, s.seasonId]);
  const reviews = await q<any>(`SELECT kr.*, u.full_name validated_by_name FROM kpi_reviews kr LEFT JOIN users u ON u.id=kr.validated_by WHERE kr.club_id=$1 AND kr.month=$2`, [s.clubId, mStart]);
  const tMap = new Map(targets.map((t) => [t.kpi_code, t]));
  const rMap = new Map(reviews.map((r) => [r.kpi_code, r]));

  const toUnit = (code: string, v: number | null, unit: string) => (v == null ? null : unit === 'MAD' ? v / 100 : v);
  const items = defs.map((d) => {
    const m = monthly[d.code] ?? missing('Indicateur non implémenté.');
    const c = cumul[d.code] ?? m;
    const t = tMap.get(d.code);
    const cv = toUnit(d.code, c.value, d.unit);
    return {
      definition: d,
      mensuel: { ...m, display: toUnit(d.code, m.value, d.unit) },
      cumul: { ...c, display: cv },
      target: t ? { value: t.target_value, approved_at: t.approved_at, id: t.id } : null,
      variance: variance(cv, t ? t.target_value : null, d.variance_mode, d.direction),
      review: rMap.get(d.code) ?? null,
    };
  });
  return { season, month: mStart, periods: { mensuel: monthP, cumul: cumP }, asOf, items, sport: { mensuel: sm.summary, cumul: sc.summary }, youth: { effectif: yc.effectif }, computed_at: new Date().toISOString() };
}

// ------------------------------------------------------------ Séries et comparaisons (tableau de bord)
export async function monthlySeries(s: Scope, season: { start_date: string; end_date: string }, untilMonth: string) {
  const months = monthsBetween(season.start_date, untilMonth < season.end_date ? untilMonth : season.end_date);
  const out = [] as any[];
  for (const m of months) {
    const p = { start: m, end: monthEnd(m) };
    const [rc, pay, ex, rr, br, bd, tr, comp] = await Promise.all([
      receiptsSum(s, p), paymentsSum(s, p), expensesBooked(s, p), revenuesRecognized(s, p),
      budgetSum(s, p, 'recette'), budgetSum(s, p, 'depense'), kpiF1(s.clubId, p.end), completeness(s.clubId, p),
    ]);
    out.push({ month: m, encaissements: rc.s / 100, decaissements: pay.s / 100, depenses_comptabilisees: ex.s / 100, recettes_constatees: rr.s / 100,
      budget_recettes: br == null ? null : br / 100, budget_depenses: bd == null ? null : bd / 100, tresorerie: tr.value == null ? null : tr.value / 100, complete: comp.complete });
  }
  return out;
}

export async function budgetVsActual(s: Scope, p: Period) {
  const rows = await q<any>(`WITH v AS (
      SELECT DISTINCT ON (b.id) bv.id FROM budgets b JOIN budget_versions bv ON bv.budget_id=b.id
      WHERE b.club_id=$1 AND b.season_id=$2 AND bv.status='approuve' ORDER BY b.id, bv.version_no DESC),
    bud AS (SELECT bl.category_id, SUM(bl.amount_cents)::bigint s FROM budget_lines bl JOIN v ON v.id=bl.version_id WHERE bl.month BETWEEN $3 AND $4 ${s.departmentId ? 'AND bl.department_id=$6' : ''} GROUP BY 1)
    SELECT c.id, c.kind, c.name, c.sort, bud.s AS budget,
      (SELECT COALESCE(SUM(rr.amount_cents),0) FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE r.category_id=c.id AND NOT r.cancelled AND rr.receipt_date BETWEEN $3 AND $5 ${s.departmentId ? 'AND r.department_id=$6' : ''})::bigint encaisse,
      (SELECT COALESCE(SUM(r.due_cents),0) FROM revenues r WHERE r.category_id=c.id AND NOT r.cancelled AND r.op_date BETWEEN $3 AND $5 ${s.departmentId ? 'AND r.department_id=$6' : ''})::bigint constate,
      (SELECT COALESCE(SUM(e.committed_cents),0) FROM expenses e WHERE e.category_id=c.id AND NOT e.cancelled AND e.commitment_date BETWEEN $3 AND $5 ${s.departmentId ? 'AND e.department_id=$6' : ''})::bigint engage,
      (SELECT COALESCE(SUM(e.invoiced_cents),0) FROM expenses e WHERE e.category_id=c.id AND NOT e.cancelled AND e.invoice_date BETWEEN $3 AND $5 ${s.departmentId ? 'AND e.department_id=$6' : ''})::bigint comptabilise,
      (SELECT COALESCE(SUM(ep.amount_cents),0) FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id WHERE e.category_id=c.id AND NOT e.cancelled AND ep.payment_date BETWEEN $3 AND $5 ${s.departmentId ? 'AND e.department_id=$6' : ''})::bigint paye
    FROM categories c LEFT JOIN bud ON bud.category_id=c.id WHERE c.club_id=$1 AND (c.active OR bud.s IS NOT NULL) ORDER BY c.kind DESC, c.sort, c.name`,
    [s.clubId, s.seasonId, monthStart(p.start), monthStart(p.end), p.end, ...depP(s)]);
  return rows.map((r) => {
    const real = r.kind === 'recette' ? r.encaisse : r.comptabilise;
    const budget = r.budget == null ? null : r.budget;
    return { ...r, realise: real, ecart: budget == null ? null : real - budget, taux: budget ? round2((real / budget) * 100) : null };
  });
}

// ------------------------------------------------------------ Prévisionnel de trésorerie
/**
 * Projection hebdomadaire ou mensuelle à partir de la trésorerie disponible du jour :
 * + restes à encaisser sur recettes dues (à leur échéance ; échéances dépassées placées en 1re période, signalées)
 * − restes à payer sur dépenses facturées (à leur échéance)
 * Les recettes simplement prévues (non exigibles) sont présentées à part, jamais intégrées au solde projeté.
 */
export async function treasuryForecast(clubId: number, asOf: string, granularity: 'semaine' | 'mois', horizon: number) {
  const start = await kpiF1(clubId, asOf);
  const inflows = await q<any>(`SELECT r.reference, r.due_date, tp.name tiers, r.due_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id),0) AS rest
    FROM revenues r LEFT JOIN third_parties tp ON tp.id=r.third_party_id WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL`, [clubId]);
  const planned = await q<any>(`SELECT r.reference, COALESCE(r.due_date, r.op_date) d, r.planned_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id),0) AS rest
    FROM revenues r WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NULL AND r.planned_cents IS NOT NULL`, [clubId]);
  const outflows = await q<any>(`SELECT e.reference, e.due_date, tp.name tiers, e.invoiced_cents - COALESCE((SELECT SUM(amount_cents) FROM expense_payments x WHERE x.expense_id=e.id),0) AS rest
    FROM expenses e LEFT JOIN third_parties tp ON tp.id=e.third_party_id WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL`, [clubId]);
  const commitments = await q<any>(`SELECT e.reference, e.commitment_date d, e.committed_cents - COALESCE((SELECT SUM(amount_cents) FROM expense_payments x WHERE x.expense_id=e.id),0) AS rest
    FROM expenses e WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NULL`, [clubId]);

  const buckets: { label: string; start: string; end: string; in: number; out: number; planned_in: number; committed_out: number }[] = [];
  let cur = asOf;
  for (let i = 0; i < horizon; i++) {
    const end = granularity === 'semaine' ? addDays(cur, 6) : monthEnd(cur);
    buckets.push({ label: granularity === 'semaine' ? `S${i + 1}` : `${cur.slice(5, 7)}/${cur.slice(0, 4)}`, start: cur, end, in: 0, out: 0, planned_in: 0, committed_out: 0 });
    cur = addDays(end, 1);
  }
  const place = (d: string | null) => {
    if (!d) return -1;
    if (d < buckets[0].start) return 0;
    return buckets.findIndex((b) => d >= b.start && d <= b.end);
  };
  let overdueIn = 0, overdueOut = 0, undatedIn = 0, undatedOut = 0;
  for (const x of inflows) { if (x.rest <= 0) continue; if (!x.due_date) { undatedIn += x.rest; continue; } if (x.due_date < asOf) overdueIn += x.rest; const i = place(x.due_date); if (i >= 0) buckets[i].in += x.rest; }
  for (const x of outflows) { if (x.rest <= 0) continue; if (!x.due_date) { undatedOut += x.rest; continue; } if (x.due_date < asOf) overdueOut += x.rest; const i = place(x.due_date); if (i >= 0) buckets[i].out += x.rest; }
  for (const x of planned) { if (x.rest <= 0) continue; const i = place(x.d); if (i >= 0) buckets[i].planned_in += x.rest; }
  for (const x of commitments) { if (x.rest <= 0) continue; const i = place(x.d); if (i >= 0) buckets[i].committed_out += x.rest; }
  let bal = start.value;
  const rows = buckets.map((b) => { bal = bal == null ? null : bal + b.in - b.out; return { ...b, solde_projete: bal }; });
  return { depart: start, rows, hypotheses: {
    creances_echues_reportees_en_premiere_periode_cents: overdueIn, dettes_echues_reportees_en_premiere_periode_cents: overdueOut,
    creances_sans_echeance_non_projetees_cents: undatedIn, dettes_sans_echeance_non_projetees_cents: undatedOut,
  } };
}
