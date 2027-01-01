// Store : fournisseurs, commandes fournisseurs, réceptions, achats directs, factures et paiements.
//
// Lien avec les dépenses du club (aucune double saisie) :
//   - commande passée au fournisseur → une dépense « engagée » (montant commandé, sans facture) ;
//   - facture enregistrée            → cette dépense devient « facturée » ; facture partielle : un nouvel engagement garde le solde ;
//   - paiement                       → paiement de la dépense (depuis le Store ou depuis Finances, indifféremment).
// Le stock n'augmente qu'à la VALIDATION d'une réception, jamais à la commande ni à la facture.
import { HttpError, assertCanEditValidated, assertPeriodOpen, audit } from './http.js';
import { allocate, partOf } from './store-core.js';
import { all, applyMove, assertPast, assertSeparation, lockVariants, madTxt, nextNo, one, usableAccount, variantName, type Ctx } from './store.js';

// ------------------------------------------------------------ Fournisseurs (fiche du Store + tiers du club)
export interface SupplierIn {
  name: string; ice?: string | null; legal_name?: string | null; contact_name?: string | null; phone?: string | null; email?: string | null; address?: string | null;
  tax_info?: string | null; terms?: string | null; lead_days?: number | null; payment_days?: number | null; status?: 'actif' | 'inactif';
}
const SUPPLIER_KEYS = ['legal_name', 'contact_name', 'phone', 'email', 'address', 'tax_info', 'terms', 'lead_days', 'payment_days', 'status'] as const;
export async function saveSupplier(x: Ctx, id: any | null, d: SupplierIn) {
  const { c, clubId } = x; const name = d.name.trim();
  const same = await one(c, 'SELECT * FROM third_parties WHERE club_id=$1 AND lower(name)=lower($2)', [clubId, name]);
  if (id == null) {
    // un tiers déjà connu du club est réutilisé : ses dépenses et celles du Store portent sur la même fiche
    const tp = same ?? (await one(c, `INSERT INTO third_parties(club_id,name,type,ice,contact) VALUES ($1,$2,'fournisseur',$3,$4) RETURNING *`, [clubId, name, d.ice ?? null, [d.contact_name, d.phone].filter(Boolean).join(' — ') || null]))!;
    if (await one(c, 'SELECT 1 FROM store_suppliers WHERE club_id=$1 AND third_party_id=$2', [clubId, tp.id])) throw new HttpError(409, `Le fournisseur « ${tp.name} » existe déjà.`);
    if (same && d.ice && !same.ice) await c.query('UPDATE third_parties SET ice=$2 WHERE id=$1', [tp.id, d.ice]);
    const s = (await one(c, `INSERT INTO store_suppliers(club_id,third_party_id,${SUPPLIER_KEYS.join(',')},created_by) VALUES ($1,$2,${SUPPLIER_KEYS.map((_, i) => `$${i + 3}`).join(',')},$${SUPPLIER_KEYS.length + 3}) RETURNING *`,
      [clubId, tp.id, ...SUPPLIER_KEYS.map((k) => (k === 'status' ? d.status ?? 'actif' : d[k] ?? null)), x.userId]))!;
    await audit(x.req, 'create', 'store_suppliers', s.id, null, { ...s, nom: tp.name, tiers_existant: !!same }, null, c as any);
    return s;
  }
  const s = await one(c, 'SELECT s.*, t.name, t.ice, t.type FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.id=$1 AND s.club_id=$2 FOR UPDATE OF s', [id, clubId]);
  if (!s) throw new HttpError(404, 'Fournisseur introuvable.');
  if (name !== s.name || (d.ice ?? null) !== s.ice) {
    if (same && same.id !== s.third_party_id) throw new HttpError(409, `Un autre tiers du club porte déjà le nom « ${same.name} ».`);
    if (name !== s.name && s.type !== 'fournisseur') throw new HttpError(409, `« ${s.name} » est aussi un autre type de tiers du club : changez son nom dans les finances du club.`);
    await c.query('UPDATE third_parties SET name=$2, ice=$3 WHERE id=$1', [s.third_party_id, name, d.ice ?? null]);
  }
  const row = (await one(c, `UPDATE store_suppliers SET ${SUPPLIER_KEYS.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [s.id, ...SUPPLIER_KEYS.map((k) => (k === 'status' ? d.status ?? s.status : d[k] ?? null))]))!;
  await audit(x.req, 'update', 'store_suppliers', s.id, s, { ...row, name, ice: d.ice ?? null }, null, c as any);
  return row;
}
async function supplierOf(x: Ctx, id: number) {
  const s = await one(x.c, 'SELECT s.*, t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.id=$1 AND s.club_id=$2', [id, x.clubId]);
  if (!s) throw new HttpError(400, 'Fournisseur inconnu.');
  return s;
}
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// ------------------------------------------------------------ Commandes fournisseurs
export interface PoIn { supplier_id: number; order_date?: string | null; expected_date?: string | null; lines: { variant_id: number; qty: number; unit_cost_cents: number }[]; shipping_cents?: number | null; other_cents?: number | null; other_label?: string | null; notes?: string | null }
export async function lockPo(x: Ctx, id: any, allowed: string[] | null, what: string) {
  const o = await one(x.c, 'SELECT * FROM store_purchase_orders WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!o) throw new HttpError(404, 'Commande fournisseur introuvable.');
  if (allowed && !allowed.includes(o.status)) throw new HttpError(409, `Cette commande ne peut pas être ${what} dans son état actuel.`);
  return o;
}
const poLines = (x: Ctx, id: number) => all(x.c, 'SELECT * FROM store_purchase_order_lines WHERE order_id=$1 ORDER BY id', [id]);
export const goodsValue = (lines: { qty: number; unit_cost_cents: number }[]) => lines.reduce((s, l) => s + l.qty * l.unit_cost_cents, 0);
async function checkPo(x: Ctx, d: PoIn) {
  const s = await supplierOf(x, d.supplier_id);
  if (s.status !== 'actif') throw new HttpError(409, `Le fournisseur « ${s.name} » est inactif.`);
  if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un produit à la commande.');
  if (new Set(d.lines.map((l) => l.variant_id)).size !== d.lines.length) throw new HttpError(400, 'La même variante figure deux fois : regroupez les quantités.');
  for (const v of (await lockVariants(x, d.lines.map((l) => l.variant_id))).values()) if (v.deleted_at || v.archived_at) throw new HttpError(409, `« ${variantName(v)} » est archivé ou supprimé.`);
  const date = d.order_date ?? x.today; assertPast(x, date, 'La date de la commande');
  if (d.expected_date && d.expected_date < date) throw new HttpError(400, 'La livraison prévue est antérieure à la commande.');
  return { date, expected: d.expected_date ?? (s.lead_days != null ? addDays(date, s.lead_days) : null) };
}
const insertPoLines = async (x: Ctx, id: number, lines: PoIn['lines']) => { for (const l of lines) await x.c.query('INSERT INTO store_purchase_order_lines(order_id,variant_id,qty,unit_cost_cents) VALUES ($1,$2,$3,$4)', [id, l.variant_id, l.qty, l.unit_cost_cents]); };
export async function savePo(x: Ctx, id: any | null, d: PoIn) {
  const before = id == null ? null : await lockPo(x, id, ['brouillon'], 'modifiée (seul un brouillon est modifiable)');
  const { date, expected } = await checkPo(x, d);
  const vals = [d.supplier_id, date, expected, d.shipping_cents ?? 0, d.other_cents ?? 0, d.other_label?.trim() || null, d.notes?.trim() || null];
  const o = before
    ? (await one(x.c, 'UPDATE store_purchase_orders SET supplier_id=$2, order_date=$3, expected_date=$4, shipping_cents=$5, other_cents=$6, other_label=$7, notes=$8 WHERE id=$1 RETURNING *', [before.id, ...vals]))!
    : (await one(x.c, 'INSERT INTO store_purchase_orders(club_id,number,supplier_id,order_date,expected_date,shipping_cents,other_cents,other_label,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [x.clubId, await nextNo(x, 'commande_fournisseur', date), ...vals, x.userId]))!;
  const old = before ? await poLines(x, o.id) : null;
  if (before) await x.c.query('DELETE FROM store_purchase_order_lines WHERE order_id=$1', [o.id]);
  await insertPoLines(x, o.id, d.lines);
  const total = goodsValue(d.lines) + o.shipping_cents + o.other_cents;
  await audit(x.req, before ? 'update' : 'create', 'store_purchase_orders', o.id, before ? { ...before, lignes: old } : null, { ...o, lignes: d.lines, total }, null, x.c as any);
  return o;
}
const setPo = (x: Ctx, id: number, sql: string, p: any[]) => x.c.query(`UPDATE store_purchase_orders SET ${sql} WHERE id=$1`, [id, ...p]);
const logPo = (x: Ctx, o: any, action: string, status: string, reason: string | null, extra: any = {}) => audit(x.req, action, 'store_purchase_orders', o.id, { numero: o.number, statut: o.status }, { statut: status, ...extra }, reason, x.c as any);

export async function submitPo(x: Ctx, id: any) {
  const o = await lockPo(x, id, ['brouillon'], 'soumise');
  await setPo(x, o.id, `status='en_attente', submitted_by=$2, submitted_at=now(), validation_note=NULL`, [x.userId]); await logPo(x, o, 'soumission', 'en_attente', null);
}
export async function validatePo(x: Ctx, id: any, note?: string | null) {
  const o = await lockPo(x, id, ['en_attente'], 'validée');
  const exception = assertSeparation(x, o.created_by, 'la personne qui a préparé une commande ne peut pas la valider', note);
  await setPo(x, o.id, `status='validee', validated_by=$2, validated_at=now(), validation_note=$3`, [x.userId, note?.trim() || null]); await logPo(x, o, 'validation', 'validee', note ?? null, { exception });
}
export async function rejectPo(x: Ctx, id: any, reason: string) {
  const o = await lockPo(x, id, ['en_attente', 'validee'], 'renvoyée en brouillon');
  await setPo(x, o.id, `status='brouillon', validated_by=NULL, validated_at=NULL, validation_note=$2`, [`Renvoyée : ${reason}`]); await logPo(x, o, 'rejet', 'brouillon', reason);
}
/** Commande passée au fournisseur : le club est engagé, la dépense apparaît aussitôt dans les engagements. */
export async function placePo(x: Ctx, id: any, date = x.today) {
  const o = await lockPo(x, id, ['validee'], 'passée au fournisseur');
  assertPast(x, date, 'La date d’envoi'); if (date < o.order_date) throw new HttpError(400, 'La commande ne peut pas être passée avant sa date de création.');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  const total = goodsValue((await poLines(x, o.id)) as any) + o.shipping_cents + o.other_cents;
  const approver = o.validated_by ? (await one(x.c, 'SELECT full_name FROM users WHERE id=$1', [o.validated_by]))?.full_name : null;
  const expense = total > 0 ? await createCommitment(x, o, total, date, approver) : null;
  await setPo(x, o.id, `status='commandee', ordered_by=$2, ordered_at=now(), ordered_on=$3, expense_id=$4`, [x.userId, date, expense]); await logPo(x, o, 'commande', 'commandee', null, { engagement: total });
}
/** Référence de la dépense : STO-CDF-…, puis /2, /3 pour les engagements restant après une facture partielle. */
async function createCommitment(x: Ctx, o: any, amount: number, date: string, approver: string | null) {
  const s = await supplierOf(x, o.supplier_id);
  const n = (await one(x.c, `SELECT COUNT(*)::int n FROM expenses WHERE club_id=$1 AND (reference=$2 OR reference LIKE $2 || '/%')`, [x.clubId, `STO-${o.number}`]))!.n;
  return (await one(x.c, `INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,commitment_date,committed_cents,approver_name,notes,data_origin,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'store',$10) RETURNING id`,
    [x.clubId, `STO-${o.number}${n ? `/${n + 1}` : ''}`, s.third_party_id, x.st.purchase_category_id, x.st.department_id, date, amount, approver, `Commande fournisseur du Store ${o.number}${n ? ' (solde à facturer)' : ''}`, x.userId]))!.id as number;
}
const paidOn = async (x: Ctx, expenseId: number) => (await one(x.c, 'SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM expense_payments WHERE expense_id=$1', [expenseId]))!.s as number;
/**
 * Solde d'un engagement qui ne sera pas facturé. Mois ouvert : l'engagement est annulé. Mois clôturé : il n'est pas modifié,
 * une facture nulle à la date du jour indique qu'il ne reste rien à payer.
 */
async function releaseCommitment(x: Ctx, expenseId: number, reason: string) {
  const e = (await one(x.c, 'SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [expenseId]))!;
  if (await paidOn(x, e.id)) throw new HttpError(409, 'Un acompte a été versé sur cette commande : supprimez d’abord ce paiement (ou enregistrez la facture correspondante).');
  const closed = await one(x.c, `SELECT 1 FROM periods WHERE club_id=$1 AND month=date_trunc('month',$2::date)::date AND status='cloturee'`, [x.clubId, e.commitment_date]);
  if (closed) await x.c.query('UPDATE expenses SET invoiced_cents=0, invoice_date=$2, due_date=$2, notes=$3 WHERE id=$1', [e.id, x.today, `${e.notes ?? ''} — soldé sans facture : ${reason}`.slice(0, 1000)]);
  else await x.c.query('UPDATE expenses SET cancelled=TRUE, notes=$2 WHERE id=$1', [e.id, `${e.notes ?? ''} — annulé : ${reason}`.slice(0, 1000)]);
}
export async function cancelPo(x: Ctx, id: any, reason: string) {
  const o = await lockPo(x, id, ['brouillon', 'en_attente', 'validee', 'commandee'], 'annulée (marchandises déjà reçues : soldez-la)');
  if (await one(x.c, `SELECT 1 FROM store_receptions WHERE order_id=$1 AND status='en_controle'`, [o.id])) throw new HttpError(409, 'Une réception est en cours de contrôle : annulez-la d’abord.');
  if (await one(x.c, 'SELECT 1 FROM store_purchase_invoices WHERE order_id=$1 AND cancelled_at IS NULL', [o.id])) throw new HttpError(409, 'Une facture est enregistrée sur cette commande : annulez-la d’abord.');
  if (o.expense_id) await releaseCommitment(x, o.expense_id, `commande ${o.number} annulée (${reason})`);
  await setPo(x, o.id, `status='annulee', expense_id=NULL, cancelled_by=$2, cancelled_at=now(), cancel_reason=$3`, [x.userId, reason]); await logPo(x, o, 'annulation', 'annulee', reason);
}
/** Commande soldée : le reliquat ne sera pas livré. L'engagement est ramené à ce qui a été reçu et n'est pas encore facturé. */
export async function closePo(x: Ctx, id: any, reason: string) {
  const o = await lockPo(x, id, ['partielle'], 'soldée');
  if (await one(x.c, `SELECT 1 FROM store_receptions WHERE order_id=$1 AND status='en_controle'`, [o.id])) throw new HttpError(409, 'Une réception est en cours de contrôle : validez-la ou annulez-la d’abord.');
  let expense = o.expense_id;
  if (expense) {
    const due = Math.max(0, (await receivedValue(x, o.id)) - (await invoicedValue(x, o.id)));
    const e = (await one(x.c, 'SELECT * FROM expenses WHERE id=$1', [expense]))!;
    if (due === 0) { await releaseCommitment(x, expense, `commande ${o.number} soldée (${reason})`); expense = null; }
    else if (due < e.committed_cents && !(await one(x.c, `SELECT 1 FROM periods WHERE club_id=$1 AND month=date_trunc('month',$2::date)::date AND status='cloturee'`, [x.clubId, e.commitment_date])))
      await x.c.query('UPDATE expenses SET committed_cents=$2 WHERE id=$1', [expense, Math.max(due, await paidOn(x, expense))]);
  }
  await setPo(x, o.id, `status='receptionnee', closed_reason=$2, expense_id=$3`, [reason, expense]); await logPo(x, o, 'solde', 'receptionnee', reason);
}
const receivedValue = async (x: Ctx, poId: number) => (await one(x.c, `SELECT COALESCE(SUM(l.cost_cents),0)::bigint s FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id WHERE r.order_id=$1 AND r.status='validee'`, [poId]))!.s as number;
const invoicedValue = async (x: Ctx, poId: number) => (await one(x.c, 'SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM store_purchase_invoices WHERE order_id=$1 AND cancelled_at IS NULL', [poId]))!.s as number;

// ------------------------------------------------------------ Réceptions (contrôle, puis validation = entrée en stock)
export interface ReceptionIn { reception_date?: string | null; delivery_ref?: string | null; notes?: string | null; extra_cost_cents?: number | null; lines: { order_line_id: number; qty_received: number; qty_refused?: number | null; refusal_reason?: string | null }[] }
/** Quantités déjà acceptées (réceptions validées et en contrôle) par ligne de commande. */
const accepted = async (x: Ctx, poId: number, onlyValidated = false) => new Map((await all(x.c, `SELECT l.order_line_id id, SUM(l.qty_received-l.qty_refused)::int n FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id
  WHERE r.order_id=$1 AND r.status IN ('validee'${onlyValidated ? '' : ",'en_controle'"}) GROUP BY 1`, [poId])).map((r) => [r.id, r.n as number]));
export async function createReception(x: Ctx, poId: any, d: ReceptionIn) {
  const o = await lockPo(x, poId, ['commandee', 'partielle'], 'réceptionnée');
  const date = d.reception_date ?? x.today; assertPast(x, date, 'La date de réception');
  if (o.ordered_on && date < o.ordered_on) throw new HttpError(400, 'La réception ne peut pas être antérieure à la commande.');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  const lines = await poLines(x, o.id); const done = await accepted(x, o.id);
  const rows = d.lines.filter((l) => l.qty_received > 0); if (!rows.length) throw new HttpError(400, 'Indiquez au moins une quantité reçue.');
  if (new Set(rows.map((l) => l.order_line_id)).size !== rows.length) throw new HttpError(400, 'La même ligne figure deux fois.');
  const r = (await one(x.c, 'INSERT INTO store_receptions(club_id,number,kind,order_id,supplier_id,reception_date,delivery_ref,extra_cost_cents,notes,created_by) VALUES ($1,$2,\'commande\',$3,$4,$5,$6,$7,$8,$9) RETURNING *',
    [x.clubId, await nextNo(x, 'reception', date), o.id, o.supplier_id, date, d.delivery_ref?.trim() || null, d.extra_cost_cents ?? null, d.notes?.trim() || null, x.userId]))!;
  for (const l of rows) {
    const ol = lines.find((y) => y.id === l.order_line_id); if (!ol) throw new HttpError(400, 'Cet article ne figure pas sur la commande.');
    const refused = l.qty_refused ?? 0;
    if (refused > l.qty_received) throw new HttpError(400, 'La quantité refusée dépasse la quantité reçue.');
    if (refused && (!l.refusal_reason || l.refusal_reason.trim().length < 3)) throw new HttpError(400, 'Indiquez le motif du refus (3 caractères minimum).');
    const left = ol.qty - (done.get(ol.id) ?? 0);
    if (l.qty_received - refused > left) throw new HttpError(409, `Quantité acceptée supérieure au reliquat de la commande (${left} attendu(s)). Le surplus livré doit être refusé ou faire l’objet d’un achat direct.`);
    await x.c.query('INSERT INTO store_reception_lines(reception_id,order_line_id,variant_id,qty_received,qty_refused,refusal_reason,unit_cost_cents) VALUES ($1,$2,$3,$4,$5,$6,$7)', [r.id, ol.id, ol.variant_id, l.qty_received, refused, refused ? l.refusal_reason!.trim() : null, ol.unit_cost_cents]);
  }
  await audit(x.req, 'create', 'store_receptions', r.id, null, { numero: r.number, commande: o.number, lignes: rows }, null, x.c as any);
  return r;
}
async function lockReception(x: Ctx, id: any, status: string, what: string) {
  const r = await one(x.c, 'SELECT * FROM store_receptions WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!r) throw new HttpError(404, 'Réception introuvable.');
  if (r.status !== status) throw new HttpError(409, `Cette réception ne peut pas être ${what} dans son état actuel.`);
  return r;
}
/** Part des frais de la commande (transport, autres coûts) revenant à une réception : au prorata de la valeur acceptée. */
async function suggestedExtra(x: Ctx, o: any, lines: any[]) {
  const extra = o.shipping_cents + o.other_cents; if (!extra) return 0;
  const ol = await poLines(x, o.id); const byId = new Map(ol.map((l) => [l.id, l])); const done = await accepted(x, o.id, true);
  const byQty = goodsValue(ol as any) === 0; const w = (id: number, n: number) => n * (byQty ? 1 : byId.get(id)!.unit_cost_cents);
  const total = ol.reduce((s, l) => s + w(l.id, l.qty), 0); const before = [...done].reduce((s, [id, n]) => s + w(id, n), 0);
  const now = lines.reduce((s, l) => s + w(l.order_line_id, l.qty_received - l.qty_refused), 0);
  return total ? partOf(extra, before, now, total) : 0;
}
/** Validation de la marchandise : c'est le seul moment où une livraison ou un achat augmente le stock. */
export async function validateReception(x: Ctx, id: any, note?: string | null) {
  const r = await lockReception(x, id, 'en_controle', 'validée');
  const o = r.order_id ? await lockPo(x, r.order_id, ['commandee', 'partielle'], 'réceptionnée') : null;
  const exception = assertSeparation(x, o ? o.created_by : r.created_by, o ? 'la personne qui a passé la commande ne peut pas valider sa réception' : 'la personne qui a fait l’achat ne peut pas en valider la réception', note);
  const lines = await all(x.c, 'SELECT * FROM store_reception_lines WHERE reception_id=$1 ORDER BY id', [r.id]);
  const extra = r.extra_cost_cents ?? (o ? await suggestedExtra(x, o, lines) : 0);
  const qty = lines.map((l) => l.qty_received - l.qty_refused); const goods = lines.map((l, i) => qty[i] * l.unit_cost_cents);
  if (!qty.some((n) => n > 0)) { if (extra) throw new HttpError(400, 'Toute la livraison est refusée : aucun frais ne peut être incorporé au stock.'); }
  const shares = allocate(extra, goods.some((g) => g > 0) ? goods : qty);
  for (const [i, l] of lines.entries()) {
    if (!qty[i]) { await x.c.query('UPDATE store_reception_lines SET cost_cents=0 WHERE id=$1', [l.id]); continue; }
    const cost = goods[i] + shares[i];
    const mv = await applyMove(x, { variantId: l.variant_id, type: o ? 'reception' : 'achat', qty: qty[i], cost, date: r.reception_date, reason: o ? `Réception ${r.number} de la commande ${o.number}` : `Achat direct ${r.number}`, doc: { type: 'reception', id: r.id, ref: r.number } });
    await x.c.query('UPDATE store_reception_lines SET cost_cents=$2, move_id=$3 WHERE id=$1', [l.id, cost, mv.id]);
  }
  await x.c.query(`UPDATE store_receptions SET status='validee', extra_cost_cents=$2, validated_by=$3, validated_at=now(), validated_on=$4, validation_note=$5 WHERE id=$1`, [r.id, extra, x.userId, x.today, note?.trim() || null]);
  if (o) await refreshPoStatus(x, o.id);
  else if (qty.some((n) => n > 0)) await bookInvoice(x, { supplierId: r.supplier_id, receptionId: r.id, orderId: null, invoice_no: r.invoice_no, invoice_date: r.invoice_date, due_date: r.due_date, amount: goods.reduce((a, b) => a + b, 0) + extra, attachment_id: r.attachment_id, ref: r.number, label: `Achat direct du Store ${r.number}` });
  await audit(x.req, 'validation', 'store_receptions', r.id, { numero: r.number, statut: 'en_controle' }, { statut: 'validee', entrees: qty.reduce((a, b) => a + b, 0), valeur: goods.reduce((a, b) => a + b, 0) + extra, exception }, note ?? null, x.c as any);
}
async function refreshPoStatus(x: Ctx, poId: number) {
  const lines = await poLines(x, poId); const done = await accepted(x, poId, true);
  const any = lines.some((l) => (done.get(l.id) ?? 0) > 0); const full = lines.every((l) => (done.get(l.id) ?? 0) >= l.qty);
  await setPo(x, poId, 'status=$2', [full ? 'receptionnee' : any ? 'partielle' : 'commandee']);
}
/** Annulation : avant validation, sans effet sur le stock ; après validation, les produits ressortent à leur coût d'entrée. */
export async function cancelReception(x: Ctx, id: any, d: { reason: string; note?: string | null }) {
  const r = await one(x.c, 'SELECT * FROM store_receptions WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!r) throw new HttpError(404, 'Réception introuvable.');
  if (r.status === 'annulee') throw new HttpError(409, 'Cette réception est déjà annulée.');
  if (r.status === 'validee') {
    const o = r.order_id ? await lockPo(x, r.order_id, null, '') : null;
    if (o?.closed_reason) throw new HttpError(409, 'La commande a été soldée : cette réception ne peut plus être annulée. Enregistrez une sortie de stock si des produits sont rendus.');
    const inv = await one(x.c, 'SELECT id, invoice_no FROM store_purchase_invoices WHERE reception_id=$1 AND cancelled_at IS NULL', [r.id]);
    if (inv) await cancelInvoice(x, inv.id, `Réception ${r.number} annulée : ${d.reason}`);
    for (const l of await all(x.c, 'SELECT * FROM store_reception_lines WHERE reception_id=$1 AND move_id IS NOT NULL ORDER BY id', [r.id]))
      await applyMove(x, { variantId: l.variant_id, type: 'retour_fournisseur', qty: l.qty_received - l.qty_refused, cost: l.cost_cents, layerMoveId: l.move_id, reason: `Annulation de la réception ${r.number} : ${d.reason}`, doc: { type: 'reception', id: r.id, ref: r.number }, force: d.note });
  }
  await x.c.query(`UPDATE store_receptions SET status='annulee', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [r.id, x.userId, d.reason]);
  if (r.order_id && r.status === 'validee') await refreshPoStatus(x, r.order_id);
  await audit(x.req, 'annulation', 'store_receptions', r.id, { numero: r.number, statut: r.status }, { statut: 'annulee' }, d.reason, x.c as any);
}

// ------------------------------------------------------------ Achat direct (sans commande préalable)
export interface DirectIn { supplier_id: number; purchase_date?: string | null; invoice_no: string; due_date?: string | null; extra_cost_cents?: number | null; attachment_id?: number | null; notes?: string | null; lines: { variant_id: number; qty: number; unit_cost_cents: number }[] }
export async function createDirectPurchase(x: Ctx, d: DirectIn) {
  const s = await supplierOf(x, d.supplier_id); const date = d.purchase_date ?? x.today; assertPast(x, date, 'La date de l’achat');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un produit.');
  if (goodsValue(d.lines) + (d.extra_cost_cents ?? 0) <= 0) throw new HttpError(400, 'Le montant de l’achat doit être supérieur à zéro.');
  const due = d.due_date ?? addDays(date, s.payment_days ?? 0); if (due < date) throw new HttpError(400, 'L’échéance est antérieure à l’achat.');
  await lockVariants(x, d.lines.map((l) => l.variant_id));
  const r = (await one(x.c, `INSERT INTO store_receptions(club_id,number,kind,supplier_id,reception_date,extra_cost_cents,invoice_no,invoice_date,due_date,attachment_id,notes,created_by) VALUES ($1,$2,'achat_direct',$3,$4,$5,$6,$4,$7,$8,$9,$10) RETURNING *`,
    [x.clubId, await nextNo(x, 'reception', date), s.id, date, d.extra_cost_cents ?? 0, d.invoice_no.trim(), due, d.attachment_id ?? null, d.notes?.trim() || null, x.userId]))!;
  await assertNewInvoice(x, s.id, d.invoice_no);
  for (const l of d.lines) await x.c.query('INSERT INTO store_reception_lines(reception_id,variant_id,qty_received,unit_cost_cents) VALUES ($1,$2,$3,$4)', [r.id, l.variant_id, l.qty, l.unit_cost_cents]);
  await audit(x.req, 'create', 'store_receptions', r.id, null, { numero: r.number, achat_direct: true, fournisseur: s.name, facture: d.invoice_no, total: goodsValue(d.lines) + (d.extra_cost_cents ?? 0) }, null, x.c as any);
  return r;
}

// ------------------------------------------------------------ Factures et paiements (= dépenses du club)
async function assertNewInvoice(x: Ctx, supplierId: number, no: string) {
  if (await one(x.c, 'SELECT 1 FROM store_purchase_invoices WHERE club_id=$1 AND supplier_id=$2 AND lower(invoice_no)=lower($3) AND cancelled_at IS NULL', [x.clubId, supplierId, no.trim()])) throw new HttpError(409, `La facture ${no.trim()} de ce fournisseur est déjà enregistrée.`);
}
/** Facture sans engagement préalable : une dépense du club est créée. */
async function bookInvoice(x: Ctx, f: { supplierId: number; receptionId: number | null; orderId: number | null; invoice_no: string; invoice_date: string; due_date: string; amount: number; attachment_id: number | null; complementary?: boolean; ref: string; label: string }) {
  await assertNewInvoice(x, f.supplierId, f.invoice_no); await assertPeriodOpen(x.clubId, f.invoice_date, x.c as any);
  const s = await supplierOf(x, f.supplierId);
  const n = (await one(x.c, `SELECT COUNT(*)::int n FROM expenses WHERE club_id=$1 AND (reference=$2 OR reference LIKE $2 || '/%')`, [x.clubId, `STO-${f.ref}`]))!.n;
  const e = (await one(x.c, `INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,attachment_id,notes,data_origin,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$6,$8,$9,$10,'store',$11) RETURNING id`,
    [x.clubId, `STO-${f.ref}${n ? `/${n + 1}` : ''}`, s.third_party_id, x.st.purchase_category_id, x.st.department_id, f.invoice_date, f.amount, f.due_date, f.attachment_id, `${f.label} — facture ${f.invoice_no}`, x.userId]))!;
  return insertInvoice(x, f, e.id);
}
const insertInvoice = async (x: Ctx, f: { supplierId: number; receptionId: number | null; orderId: number | null; invoice_no: string; invoice_date: string; due_date: string; amount: number; attachment_id: number | null; complementary?: boolean }, expenseId: number) =>
  (await one(x.c, 'INSERT INTO store_purchase_invoices(club_id,supplier_id,order_id,reception_id,invoice_no,invoice_date,due_date,amount_cents,expense_id,attachment_id,complementary,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
    [x.clubId, f.supplierId, f.orderId, f.receptionId, f.invoice_no.trim(), f.invoice_date, f.due_date, f.amount, expenseId, f.attachment_id, !!f.complementary, x.userId]))!;

export interface InvoiceIn { supplier_id?: number | null; invoice_no: string; invoice_date: string; due_date?: string | null; amount_cents: number; attachment_id?: number | null; final?: boolean }
/** Facture d'une commande : l'engagement devient une dépense facturée ; s'il reste à facturer, un nouvel engagement porte le solde. */
export async function addInvoice(x: Ctx, poId: any, d: InvoiceIn) {
  const o = await lockPo(x, poId, ['commandee', 'partielle', 'receptionnee'], 'facturée');
  const s = await supplierOf(x, d.supplier_id ?? o.supplier_id);   // le transport peut être facturé par un autre fournisseur
  assertPast(x, d.invoice_date, 'La date de la facture'); await assertPeriodOpen(x.clubId, d.invoice_date, x.c as any);
  const due = d.due_date ?? addDays(d.invoice_date, s.payment_days ?? 0); if (due < d.invoice_date) throw new HttpError(400, 'L’échéance est antérieure à la facture.');
  await assertNewInvoice(x, s.id, d.invoice_no);
  const f = { supplierId: s.id, orderId: o.id, receptionId: null, invoice_no: d.invoice_no, invoice_date: d.invoice_date, due_date: due, amount: d.amount_cents, attachment_id: d.attachment_id ?? null };
  let inv: any; let left = 0;
  if (!o.expense_id) inv = await bookInvoice(x, { ...f, complementary: true, ref: o.number, label: `Commande fournisseur du Store ${o.number} (facture complémentaire)` });
  else {
    const e = (await one(x.c, 'SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [o.expense_id]))!; const paid = await paidOn(x, e.id);
    if (paid > d.amount_cents) throw new HttpError(409, `Un acompte de ${madTxt(paid)} a déjà été versé : il dépasse le montant de cette facture.`);
    left = d.final ? 0 : Math.max(0, e.committed_cents - d.amount_cents);
    // la dépense change de nature (engagement → facture) : si elle avait été validée par les finances, elle est à valider de nouveau
    await x.c.query('UPDATE expenses SET committed_cents=$2, invoiced_cents=$3, invoice_date=$4, due_date=$5, third_party_id=$6, attachment_id=$7, notes=$8, validated_by=NULL, validated_at=NULL WHERE id=$1',
      [e.id, e.committed_cents - left, d.amount_cents, d.invoice_date, due, s.third_party_id, f.attachment_id, `Commande fournisseur du Store ${o.number} — facture ${d.invoice_no.trim()}`]);
    inv = await insertInvoice(x, f, e.id);
    await setPo(x, o.id, 'expense_id=$2', [left > 0 ? await createCommitment(x, o, left, e.commitment_date, e.approver_name) : null]);
  }
  await audit(x.req, 'facture', 'store_purchase_orders', o.id, { numero: o.number }, { facture: inv.invoice_no, montant: d.amount_cents, reste_a_facturer: left }, null, x.c as any);
  return inv;
}
/** Annulation d'une facture non payée : la dépense redevient un engagement (commande) ou est annulée (achat direct). */
export async function cancelInvoice(x: Ctx, id: any, reason: string) {
  const f = await one(x.c, 'SELECT f.*, e.validated_at, e.committed_cents, e.invoiced_cents, e.reference FROM store_purchase_invoices f JOIN expenses e ON e.id=f.expense_id WHERE f.id=$1 AND f.club_id=$2 FOR UPDATE OF f', [id, x.clubId]);
  if (!f) throw new HttpError(404, 'Facture introuvable.');
  if (f.cancelled_at) throw new HttpError(409, 'Cette facture est déjà annulée.');
  if (await paidOn(x, f.expense_id)) throw new HttpError(409, 'Des paiements sont enregistrés sur cette facture : supprimez-les d’abord.');
  await assertPeriodOpen(x.clubId, f.invoice_date, x.c as any); assertCanEditValidated(x.req, f, reason);
  const o = f.order_id ? await lockPo(x, f.order_id, null, '') : null;
  if (o && !f.complementary && o.status !== 'annulee' && !o.closed_reason) {
    if (o.expense_id) {   // l'engagement du solde reprend le montant de la facture annulée
      await x.c.query('UPDATE expenses SET committed_cents=committed_cents+$2 WHERE id=$1', [o.expense_id, f.committed_cents]);
      await x.c.query('UPDATE expenses SET cancelled=TRUE, notes=$2 WHERE id=$1', [f.expense_id, `Facture ${f.invoice_no} annulée : ${reason}`.slice(0, 1000)]);
    } else {
      await x.c.query('UPDATE expenses SET invoiced_cents=NULL, invoice_date=NULL, due_date=NULL, notes=$2, validated_by=NULL, validated_at=NULL WHERE id=$1', [f.expense_id, `Commande fournisseur du Store ${o.number} (facture ${f.invoice_no} annulée)`]);
      await setPo(x, o.id, 'expense_id=$2', [f.expense_id]);
    }
  } else await x.c.query('UPDATE expenses SET cancelled=TRUE, notes=$2 WHERE id=$1', [f.expense_id, `Facture ${f.invoice_no} annulée : ${reason}`.slice(0, 1000)]);
  await x.c.query('UPDATE store_purchase_invoices SET cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1', [f.id, x.userId, reason]);
  await audit(x.req, 'annulation', 'store_purchase_invoices', f.id, { facture: f.invoice_no, montant: f.amount_cents, depense: f.reference }, { annulee: true }, reason, x.c as any);
}
/** Paiement d'une facture (ou acompte sur une commande) : paiement de la dépense correspondante du club. */
export async function payExpense(x: Ctx, expenseId: number, d: { payment_date?: string | null; amount_cents: number; account_id: number; method?: string | null }, entity: [string, number]) {
  const date = d.payment_date ?? x.today; assertPast(x, date, 'La date du paiement'); await assertPeriodOpen(x.clubId, date, x.c as any);
  const e = (await one(x.c, 'SELECT * FROM expenses WHERE id=$1 AND club_id=$2 FOR UPDATE', [expenseId, x.clubId]))!;
  if (e.cancelled) throw new HttpError(409, 'Cette dépense est annulée.');
  const a = await usableAccount(x, d.account_id, date); const paid = await paidOn(x, e.id); const cap = e.invoiced_cents ?? e.committed_cents;
  if (paid + d.amount_cents > cap) throw new HttpError(400, `Paiement supérieur au reste à payer (${madTxt(cap - paid)}).`);
  const p = (await one(x.c, 'INSERT INTO expense_payments(expense_id,payment_date,amount_cents,account_id,method,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [e.id, date, d.amount_cents, a.id, d.method?.trim() || (a.type === 'caisse' ? 'Espèces' : 'Virement'), x.userId]))!;
  await audit(x.req, 'paiement_fournisseur', entity[0], entity[1], { depense: e.reference, reste_a_payer: cap - paid }, { paye: d.amount_cents, compte: a.name, date, reste_a_payer: cap - paid - d.amount_cents }, null, x.c as any);
  return p;
}
