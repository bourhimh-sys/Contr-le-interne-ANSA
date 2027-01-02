// Effacement définitif d'opérations DÉJÀ annulées (approvisionnements, bons de commande), réservé à l'administrateur.
// L'opération, ses factures et ses dépenses annulées disparaissent. Ses mouvements de stock aussi, lorsqu'ils s'annulent exactement (quantité et
// valeur) et que le stock des autres mouvements reste cohérent ; sinon ils restent au registre. Le stock actuel et les comptes ne changent jamais.
// Le journal d'audit garde la trace de l'effacement : qui, quand, quoi.
import { HttpError, assertPeriodOpen, audit } from './http.js';
import { all, one, type Ctx } from './store.js';

export type PurgeKind = 'supplies' | 'bons';
export async function purge(x: Ctx, kind: PurgeKind, ids?: number[] | null) {
  const list = await all(x.c, kind === 'supplies' ? `SELECT id, number FROM store_receptions WHERE club_id=$1 AND status='annulee' AND order_id IS NULL AND ($2::int[] IS NULL OR id = ANY($2)) ORDER BY id` : `SELECT id, number FROM store_purchase_orders WHERE club_id=$1 AND status='annulee' AND ($2::int[] IS NULL OR id = ANY($2)) ORDER BY id`, [x.clubId, ids ?? null]);
  if (ids && list.length !== new Set(ids).size) throw new HttpError(409, 'Seule une opération déjà supprimée ou annulée peut être effacée définitivement.');
  await x.c.query(`SELECT set_config('store.effacement', 'oui', true)`); const done: string[] = []; const kept: { number: string; reason: string }[] = [];
  for (const o of list) {
    await x.c.query('SAVEPOINT effacement');
    try { await (kind === 'supplies' ? purgeSupply(x, o.id) : purgeOrder(x, o.id)); await x.c.query('RELEASE SAVEPOINT effacement'); done.push(o.number); }
    catch (e) { if (!(e instanceof HttpError) || ids?.length === 1) throw e; await x.c.query('ROLLBACK TO SAVEPOINT effacement'); kept.push({ number: o.number, reason: e.message }); }
  }
  await x.c.query(`SELECT set_config('store.effacement', '', true)`); return { done, kept };
}
const itemsSql = (table: string, qty: string, fk: string) => `SELECT string_agg(${qty} || ' × ' || concat_ws(' – ', p.name, NULLIF(concat_ws(' · ', z.label, NULLIF(v.color,'')),'')), ', ' ORDER BY l.id) s FROM ${table} l JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE l.${fk}=$1`;
async function purgeSupply(x: Ctx, id: number) {
  const r = (await one(x.c, 'SELECT r.*, t.name supplier FROM store_receptions r JOIN store_suppliers s ON s.id=r.supplier_id JOIN third_parties t ON t.id=s.third_party_id WHERE r.id=$1 FOR UPDATE OF r', [id]))!; const items = (await one(x.c, itemsSql('store_reception_lines', 'l.qty_received', 'reception_id'), [id]))?.s;
  await assertPeriodOpen(x.clubId, r.reception_date, x.c as any); await dropFinance(x, r.number, 'reception_id', r.id); const kept = await dropReception(x, r.id);
  await audit(x.req, 'effacement_definitif', 'store_receptions', r.id, { numero: r.number, date: r.reception_date, fournisseur: r.supplier, facture: r.invoice_no, articles: items, motif_annulation: r.cancel_reason }, { mouvements_conserves: kept }, null, x.c as any);
}
async function purgeOrder(x: Ctx, id: number) {
  const o = (await one(x.c, 'SELECT o.*, t.name supplier FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id WHERE o.id=$1 FOR UPDATE OF o', [id]))!; const items = (await one(x.c, itemsSql('store_purchase_order_lines', 'l.qty', 'order_id'), [id]))?.s; const rec = await all(x.c, 'SELECT id, status, reception_date FROM store_receptions WHERE order_id=$1 ORDER BY id', [id]);
  if (rec.some((r) => r.status !== 'annulee')) throw new HttpError(409, `La commande ${o.number} a une livraison en cours ou validée : annulez-la d’abord.`);
  await assertPeriodOpen(x.clubId, o.ordered_on ?? o.order_date, x.c as any); for (const r of rec) await assertPeriodOpen(x.clubId, r.reception_date, x.c as any);
  await dropFinance(x, o.number, 'order_id', o.id); let kept = 0; for (const r of rec) kept += await dropReception(x, r.id);
  await x.c.query('DELETE FROM store_purchase_orders WHERE id=$1', [o.id]); await x.c.query(`DELETE FROM store_requests WHERE club_id=$1 AND entity='store_purchase_orders' AND entity_id=$2`, [x.clubId, o.id]);
  await audit(x.req, 'effacement_definitif', 'store_purchase_orders', o.id, { numero: o.number, date: o.order_date, fournisseur: o.supplier, articles: items, motif_annulation: o.cancel_reason }, { mouvements_conserves: kept }, null, x.c as any);
}
/** Factures et dépenses de l'opération : toutes annulées et sans paiement, sinon rien n'est effacé. */
async function dropFinance(x: Ctx, number: string, fk: 'reception_id' | 'order_id', id: number) {
  const inv = await all(x.c, `SELECT id, invoice_no, cancelled_at FROM store_purchase_invoices WHERE ${fk}=$1`, [id]); const live = inv.find((f) => !f.cancelled_at); if (live) throw new HttpError(409, `La facture ${live.invoice_no} est encore active : annulez-la d’abord.`);
  const ref = `STO-${number}`; const exp = await all(x.c, `SELECT e.id, e.reference, e.cancelled, e.commitment_date, EXISTS (SELECT 1 FROM expense_payments WHERE expense_id=e.id) paid FROM expenses e WHERE e.club_id=$1 AND e.data_origin='store' AND (e.reference=$2 OR e.reference LIKE $2 || '/%' OR e.id IN (SELECT k.expense_id FROM store_invoice_parts k WHERE k.invoice_id = ANY($3::int[]))) FOR UPDATE OF e`, [x.clubId, ref, inv.map((f) => f.id)]);
  for (const e of exp) { if (!e.cancelled || e.paid) throw new HttpError(409, `La dépense ${e.reference} est encore active ou payée : ${number} ne peut pas être effacé.`); await assertPeriodOpen(x.clubId, e.commitment_date, x.c as any); }
  const ids = exp.map((e) => e.id); await x.c.query('DELETE FROM store_invoice_parts WHERE invoice_id = ANY($1::int[])', [inv.map((f) => f.id)]); await x.c.query('DELETE FROM store_purchase_invoices WHERE id = ANY($1::int[])', [inv.map((f) => f.id)]); await x.c.query('DELETE FROM store_order_commitments WHERE expense_id = ANY($1::int[])', [ids]); await x.c.query('DELETE FROM expenses WHERE id = ANY($1::int[])', [ids]);
}
async function dropReception(x: Ctx, id: number): Promise<number> {
  await x.c.query('UPDATE school_stock_moves SET reception_line_id=NULL WHERE reception_line_id IN (SELECT id FROM store_reception_lines WHERE reception_id=$1)', [id]); await x.c.query('DELETE FROM store_receptions WHERE id=$1', [id]); await x.c.query(`DELETE FROM store_requests WHERE club_id=$1 AND entity='store_receptions' AND entity_id=$2`, [x.clubId, id]);
  let kept = 0; for (const v of await all(x.c, `SELECT DISTINCT variant_id id FROM store_moves WHERE club_id=$1 AND doc_type='reception' AND doc_id=$2 ORDER BY 1`, [x.clubId, id])) kept += await dropMoves(x, v.id, id); return kept;
}
/** Retire du registre d'un article les mouvements de l'opération. Renvoie le nombre de mouvements conservés (0 : tout est retiré). */
async function dropMoves(x: Ctx, variantId: number, receptionId: number): Promise<number> {
  await x.c.query('SELECT 1 FROM store_variants WHERE id=$1 FOR UPDATE', [variantId]); const moves = await all(x.c, 'SELECT id, qty, value_cents, stock_before, stock_after, value_after_cents, forced, doc_type, doc_id FROM store_moves WHERE variant_id=$1 ORDER BY id', [variantId]);
  const mine = (m: any) => m.doc_type === 'reception' && m.doc_id === receptionId; const out = moves.filter(mine); const rest = moves.filter((m) => !mine(m)); const sum = (k: string) => out.reduce((a, m) => a + m[k], 0);
  let qty = 0, value = 0; const next = rest.map((m) => { const before = qty; qty += m.qty; value += m.value_cents; return { id: m.id, before, after: qty, value, same: before === m.stock_before && value === m.value_after_cents, forced: m.forced }; });
  const layered = await one(x.c, 'SELECT 1 FROM store_layers WHERE move_id = ANY($1::int[]) AND qty_left>0', [out.map((m) => m.id)]);
  if (sum('qty') !== 0 || sum('value_cents') !== 0 || layered || next.some((m) => (m.after < 0 || m.value < 0) && !m.forced)) return out.length;
  await x.c.query('DELETE FROM store_layers WHERE move_id = ANY($1::int[])', [out.map((m) => m.id)]); await x.c.query('DELETE FROM store_moves WHERE id = ANY($1::int[])', [out.map((m) => m.id)]);
  for (const m of next) if (!m.same) await x.c.query('UPDATE store_moves SET stock_before=$2, stock_after=$3, value_after_cents=$4 WHERE id=$1', [m.id, m.before, m.after, m.value]);
  if (!rest.length) await x.c.query('UPDATE store_variants SET last_cost_cents=NULL WHERE id=$1', [variantId]); return 0;
}
