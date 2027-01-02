// Contrôle des dépenses, règle unique pour tous les modules (Finances, Store, école) :
//   1. une dépense est validée avant d'être payée ;
//   2. elle est validée par une personne habilitée (finance.validate) autre que celle qui l'a saisie ;
//   3. l'administrateur a accès à tout : il peut valider ses propres saisies et passer outre un avertissement, toujours avec une trace au journal.
// Les seuils appartiennent au club (table expense_rules) ; sans réglage, toute dépense est à valider.
import type { Request } from 'express';
import { pool } from '../db/index.js';
import { HttpError, audit, userCan } from './http.js';

type Db = { query: (sql: string, p?: any[]) => Promise<{ rows: any[] }> };
export interface ExpenseRules { validation: boolean; validation_from_cents: number; receipt_from_cents: number | null }
export async function expenseRules(clubId: number, db: Db = pool as any): Promise<ExpenseRules> {
  return (await db.query('SELECT validation, validation_from_cents, receipt_from_cents FROM expense_rules WHERE club_id=$1', [clubId])).rows[0] ?? { validation: true, validation_from_cents: 0, receipt_from_cents: null };
}
const mad = (c: number) => `${(c / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u202f\u00a0]/g, ' ')} MAD`;
export const amountOf = (e: any) => Number(e.invoiced_cents ?? e.committed_cents);
export const needsValidation = (r: ExpenseRules, e: any) => r.validation && !e.validated_at && !e.cancelled && amountOf(e) > 0 && amountOf(e) >= r.validation_from_cents;
export const isAdmin = (req: Request) => req.user!.role === 'admin';
/** Peut valider CETTE dépense : l'administrateur, ou une personne habilitée qui ne l'a pas saisie elle-même. */
export const canValidate = (req: Request, e: any) => isAdmin(req) || (userCan(req, 'finance.validate') && e.created_by !== req.user!.id);

export interface BudgetState { budget_cents: number | null; engaged_cents: number; left_cents: number | null; over: boolean }
/** Budget approuvé de la catégorie pour la saison, et ce qui est déjà engagé (facturé ou non). `exclude` : la dépense étudiée. */
export async function budgetState(clubId: number, d: { category_id: number; date: string; amount_cents: number; exclude?: number | null; departments?: number[] | null }, db: Db = pool as any): Promise<BudgetState> {
  const s = (await db.query('SELECT id, start_date, end_date FROM seasons WHERE club_id=$1 AND start_date<=$2 AND end_date>=$2 ORDER BY start_date DESC LIMIT 1', [clubId, d.date])).rows[0]; if (!s) return { budget_cents: null, engaged_cents: 0, left_cents: null, over: false };
  const has = (await db.query(`SELECT 1 FROM budget_versions v JOIN budgets b ON b.id=v.budget_id WHERE b.club_id=$1 AND b.season_id=$2 AND v.status='approuve' LIMIT 1`, [clubId, s.id])).rows.length > 0; const deps = d.departments ?? null;
  const b = Number((await db.query(`SELECT COALESCE(SUM(l.amount_cents),0)::bigint s FROM budget_lines l JOIN budget_versions v ON v.id=l.version_id JOIN budgets b ON b.id=v.budget_id WHERE b.club_id=$1 AND b.season_id=$2 AND v.status='approuve' AND l.category_id=$3 AND ($4::int[] IS NULL OR l.department_id = ANY($4))`, [clubId, s.id, d.category_id, deps])).rows[0].s);
  const e = Number((await db.query('SELECT COALESCE(SUM(COALESCE(invoiced_cents, committed_cents)),0)::bigint s FROM expenses WHERE club_id=$1 AND category_id=$2 AND NOT cancelled AND commitment_date BETWEEN $3 AND $4 AND id<>$5 AND ($6::int[] IS NULL OR department_id = ANY($6))', [clubId, d.category_id, s.start_date, s.end_date, d.exclude ?? 0, deps])).rows[0].s);
  return has ? { budget_cents: b, engaged_cents: e, left_cents: b - e, over: e + d.amount_cents > b } : { budget_cents: null, engaged_cents: e, left_cents: null, over: false };
}
/** Points à regarder avant de valider : pièce absente, budget dépassé. `blocking` : bloque toute personne autre que l'administrateur. */
export async function validationIssues(clubId: number, e: any, r: ExpenseRules, db: Db = pool as any): Promise<{ text: string; blocking: boolean }[]> {
  const out: { text: string; blocking: boolean }[] = []; const amount = amountOf(e);
  if (!e.attachment_id && r.receipt_from_cents != null && amount >= r.receipt_from_cents) out.push({ text: `Pièce justificative absente, obligatoire à partir de ${mad(r.receipt_from_cents)}.`, blocking: true });
  const b = await budgetState(clubId, { category_id: e.category_id, date: e.commitment_date, amount_cents: amount, exclude: e.id }, db);
  if (b.over) out.push(b.budget_cents === 0 ? { text: `Aucun budget prévu cette saison pour cette catégorie (${mad(b.engaged_cents)} déjà engagés).`, blocking: false } : { text: `Budget dépassé de ${mad(b.engaged_cents + amount - b.budget_cents!)} : ${mad(b.budget_cents!)} prévus pour la saison, ${mad(b.engaged_cents)} déjà engagés.`, blocking: false });
  return out;
}
const confirmation = (issues: string[]) => new HttpError(409, issues.join(' '), { code: 'confirmation', issues });
/** Validation. Les avertissements doivent être confirmés par la personne qui valide ; ils sont alors conservés au journal. */
export async function validateExpense(req: Request, e: any, o: { confirm?: boolean; db?: Db; via?: string } = {}) {
  const db = o.db ?? (pool as any); if (e.cancelled || e.validated_at) throw new HttpError(409, 'Dépense annulée ou déjà validée.');
  if (!canValidate(req, e)) throw new HttpError(403, userCan(req, 'finance.validate') ? 'Vous avez saisi cette dépense : une autre personne habilitée, ou l’administrateur, doit la valider.' : 'Vous n’êtes pas habilité à valider une dépense.', { code: 'separation' });
  const issues = await validationIssues(e.club_id, e, await expenseRules(e.club_id, db), db); const stop = issues.filter((i) => i.blocking);
  if (stop.length && !isAdmin(req)) throw new HttpError(409, stop.map((i) => i.text).join(' '), { code: 'piece_manquante' });
  if (issues.length && !o.confirm) throw confirmation(issues.map((i) => i.text));
  const row = (await db.query('UPDATE expenses SET validated_by=$2, validated_at=now(), rejected_by=NULL, rejected_at=NULL, reject_reason=NULL WHERE id=$1 AND validated_at IS NULL AND NOT cancelled RETURNING *', [e.id, req.user!.id])).rows[0]; if (!row) throw new HttpError(409, 'Dépense annulée ou déjà validée.');
  const own = e.created_by === req.user!.id; const notes = [o.via, own && 'Validée par l’administrateur qui l’a saisie.', ...issues.map((i) => i.text)].filter(Boolean) as string[];
  await audit(req, 'validate', 'expenses', e.id, null, { reference: e.reference, montant: amountOf(e), validated_at: row.validated_at, auto_validation: own || undefined }, notes.join(' ') || null, db as any); return row;
}
/** Solde comptable d'un compte, le plus bas entre la date du paiement et aujourd'hui. Null : compte ouvert après cette date. */
export async function accountBalance(accountId: number, date: string, today: string, db: Db = pool as any): Promise<number | null> {
  const r = (await db.query(`SELECT MIN(a.opening_balance_cents + (SELECT COALESCE(SUM(rr.amount_cents),0) FROM revenue_receipts rr JOIN revenues v ON v.id=rr.revenue_id WHERE rr.account_id=a.id AND NOT v.cancelled AND rr.receipt_date BETWEEN a.opening_date AND d.d)
      - (SELECT COALESCE(SUM(p.amount_cents),0) FROM expense_payments p JOIN expenses e ON e.id=p.expense_id WHERE p.account_id=a.id AND NOT e.cancelled AND p.payment_date BETWEEN a.opening_date AND d.d))::bigint s FROM bank_accounts a CROSS JOIN (SELECT $2::date d UNION SELECT GREATEST($2::date,$3::date)) d WHERE a.id=$1 AND a.opening_date<=$2`, [accountId, date, today])).rows[0]; return r?.s == null ? null : Number(r.s);
}
/**
 * À appeler avant tout paiement. Dépense à valider : si la personne qui paie est habilitée à la valider, son paiement vaut validation (tracée) ;
 * sinon le paiement est refusé. Solde insuffisant : refusé, sauf confirmation de l'administrateur.
 */
export async function assertPayable(req: Request, list: any[], o: { amount_cents: number; account_id: number; account_name?: string; date: string; today: string; confirm?: boolean; db?: Db }) {
  const db = o.db ?? (pool as any); if (!list.length) return; const r = await expenseRules(list[0].club_id, db); const issues: string[] = [];
  const waiting = list.filter((e) => needsValidation(r, e)); const no = waiting.find((e) => !canValidate(req, e));
  if (no) throw new HttpError(409, `La dépense ${no.reference} (${mad(amountOf(no))}) ${no.rejected_at ? 'a été refusée' : 'n’est pas encore validée'} : elle ne peut pas être payée. ${no.created_by === req.user!.id ? 'Une autre personne habilitée ou l’administrateur doit la valider.' : 'Faites-la valider dans Finances > Dépenses et dettes.'}`, { code: 'validation_requise', expense_id: no.id });
  const left = await accountBalance(o.account_id, o.date, o.today, db);
  if (left != null && left < o.amount_cents) { const text = `Solde insuffisant${o.account_name ? ` sur « ${o.account_name} »` : ''} : ${mad(left)} disponibles pour un paiement de ${mad(o.amount_cents)}.`; if (!isAdmin(req)) throw new HttpError(409, `${text} Enregistrez d’abord les encaissements manquants, ou demandez à l’administrateur.`, { code: 'solde_insuffisant' }); issues.push(text); }
  for (const e of waiting) for (const i of await validationIssues(e.club_id, e, r, db)) { if (i.blocking && !isAdmin(req)) throw new HttpError(409, i.text, { code: 'piece_manquante' }); issues.push(i.text); }
  if (issues.length && !o.confirm) throw confirmation(issues);
  for (const e of waiting) await validateExpense(req, e, { confirm: true, db, via: 'Validée au moment du paiement.' });
  if (left != null && left < o.amount_cents) await audit(req, 'paiement_sans_solde', 'bank_accounts', o.account_id, { solde: left }, { paiement: o.amount_cents, date: o.date }, issues[0], db as any);
}
