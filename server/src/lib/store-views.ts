// Store : lectures (listes et fiches détaillées). Aucune écriture ici.
// `db` est le client de la transaction en cours ou le pool : les mêmes fiches servent aux écrans, aux tickets et aux documents PDF.
import { HttpError } from './http.js';
import { DESTINATIONS, margins, orderTotals, productStatus, RETURN_MOTIVES, SALE_STATUS, scheduleOf, SETTLEMENTS, stockState, type Destination, type StockState } from './store-core.js';
import { todayCasablanca } from './kpi-core.js';
import { all, one, RESERVED, VLABEL, withLabel, type Db } from './store.js';

// ------------------------------------------------------------ Données de coût réservées
/** Champs retirés de toute réponse du Store faite à un utilisateur qui n'a accès ni aux achats ni aux finances du Store. */
const COST_KEYS = new Set(['cogs_cents', 'cogs', 'unit_cost_cents', 'cost_cents', 'cost', 'value_cents', 'value_after_cents', 'adjust_cents', 'last_cost_cents', 'purchase_price_cents', 'stock_value_cents', 'margin_cents', 'margin', 'on_cost_pct',
  'on_sales_pct', 'gap_value_cents', 'gap_cents', 'extra_cost_cents', 'shipping_cents', 'other_cents', 'goods_cents', 'total_cents', 'received_cents', 'invoiced_cents', 'due_cents', 'cost_ref_cents', 'to_invoice_cents', 'invoices', 'commitment', 'revenue_ref', 'expense_ref', 'ht_cents', 'vat_cents', 'terms', 'parts', 'to_pay_cents', 'payments_made', 'history', 'cost_unknown']);
export function withoutCosts(v: any): any {
  if (Array.isArray(v)) return v.map(withoutCosts);
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !COST_KEYS.has(k)).map(([k, x]) => [k, withoutCosts(x)]));
}

/** Construit une clause WHERE paramétrée. */
export class Where {
  sql = ''; constructor(public p: any[]) {}
  add(cond: (n: string) => string, v: any) { if (v === undefined || v === null || v === '') return this; this.p.push(v); this.sql += ` AND ${cond(`$${this.p.length}`)}`; return this; }
  raw(s: string) { this.sql += ` AND ${s}`; return this; }
}
export interface Page { limit: number; offset: number }
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
export const customerName = (r: { last_name?: string | null; first_name?: string | null }) => [r.last_name, r.first_name].filter(Boolean).join(' ') || null;

// ------------------------------------------------------------ Produits
const PRODUCT_SQL = `SELECT p.id, p.sku, p.name, p.description, p.category_id, k.name category, p.subcategory_id, sk.name subcategory, p.barcode, p.supplier_id, t.name supplier, p.purchase_price_cents, p.sale_price_cents, p.min_stock, p.max_stock, p.photo_id, p.status, p.destination, p.school_kind, p.archived_at, p.deleted_at, p.created_at,
    u.full_name created_by_name, COALESCE(x.qty,0)::int qty, COALESCE(x.value,0)::bigint stock_value_cents, x.spaces, COALESCE(x.n,0)::int variants_count, COALESCE(x.reserved,0)::int reserved, x.last_cost last_cost_cents, COALESCE(x.negative,FALSE) negative, x.low variants_low
  FROM store_products p JOIN store_categories k ON k.id=p.category_id LEFT JOIN store_categories sk ON sk.id=p.subcategory_id LEFT JOIN store_suppliers s ON s.id=p.supplier_id LEFT JOIN third_parties t ON t.id=s.third_party_id LEFT JOIN users u ON u.id=p.created_by
  LEFT JOIN LATERAL (SELECT SUM(v.stock_qty) qty, SUM(v.stock_value_cents) AS value, COUNT(DISTINCT (COALESCE(v.size_id,0), lower(v.color), lower(v.model))) n, (SELECT json_object_agg(y.space, y.q) FROM (SELECT space, SUM(stock_qty)::int q FROM store_variants WHERE product_id=p.id GROUP BY space) y) spaces, SUM(${RESERVED}) reserved, MAX(v.last_cost_cents) last_cost, BOOL_OR(v.stock_qty<0) negative, COUNT(*) FILTER (WHERE v.active AND v.stock_qty<=0)::int low FROM store_variants v WHERE v.product_id=p.id) x ON TRUE`;   // articles de l'école : le stock est celui du module École
function productRow(r: any, near: number) {
  // coût de référence de la fiche : prix d'achat saisi, sinon coût moyen du stock, sinon dernier coût connu
  const cost = r.purchase_price_cents ?? (r.qty > 0 ? Math.round(r.stock_value_cents / r.qty) : r.last_cost_cents); const m = cost == null || r.destination !== 'store' ? null : margins(r.sale_price_cents, cost);
  return { ...r, destination_label: DESTINATIONS[r.destination as Destination], available: Math.max(0, r.qty - r.reserved), display_status: productStatus(r, r.qty), state: (r.negative ? 'negatif' : stockState(r.qty, r.min_stock, near)) as StockState, cost_ref_cents: cost ?? null, margin_cents: m?.margin_cents ?? null, on_cost_pct: m?.on_cost_pct ?? null, on_sales_pct: m?.on_sales_pct ?? null };
}
export async function productList(db: Db, clubId: number, near: number, f: { q?: string; category_id?: number; supplier_id?: number; scope?: string; destination?: string }) {
  const w = new Where([clubId]);
  w.raw(f.scope === 'archives' ? 'p.archived_at IS NOT NULL AND p.deleted_at IS NULL' : f.scope === 'supprimes' ? 'p.deleted_at IS NOT NULL' : 'p.deleted_at IS NULL AND p.archived_at IS NULL');
  w.add((n) => `(p.category_id=${n} OR p.subcategory_id=${n})`, f.category_id).add((n) => `p.supplier_id=${n}`, f.supplier_id).add((n) => `EXISTS (SELECT 1 FROM store_variants v WHERE v.product_id=p.id AND v.space=${n} AND (v.active OR v.stock_qty<>0))`, f.destination);
  if (f.q?.trim()) w.add((n) => `(p.name ILIKE ${n} OR p.sku ILIKE ${n} OR p.barcode ILIKE ${n} OR EXISTS (SELECT 1 FROM store_variants v WHERE v.product_id=p.id AND (v.barcode ILIKE ${n} OR v.color ILIKE ${n} OR v.model ILIKE ${n})) OR EXISTS (SELECT 1 FROM store_product_names h WHERE h.product_id=p.id AND (h.old_name ILIKE ${n} OR h.old_sku ILIKE ${n})))`, like(f.q.trim()));
  return (await all(db, `${PRODUCT_SQL} WHERE p.club_id=$1${w.sql} ORDER BY k.sort, k.name, p.name`, w.p)).map((r) => productRow(r, near));
}
export async function productDetail(db: Db, clubId: number, near: number, id: any) {
  const p = await one(db, `${PRODUCT_SQL} WHERE p.club_id=$1 AND p.id=$2`, [clubId, id]); if (!p) throw new HttpError(404, 'Produit introuvable.');
  const variants = (await all(db, `SELECT v.id, v.size_id, z.label size, v.color, v.model, ${VLABEL} variant_label, v.barcode, v.sale_price_cents, COALESCE(v.sale_price_cents, $2::bigint) price_cents, v.space, v.min_stock, v.max_stock, v.stock_qty qty, v.stock_value_cents, v.last_cost_cents, v.active, ${RESERVED}::int reserved,
      EXISTS (SELECT 1 FROM store_moves m WHERE m.variant_id=v.id) used FROM store_variants v LEFT JOIN store_sizes z ON z.id=v.size_id WHERE v.product_id=$1 ORDER BY array_position(ARRAY['premiere','ecole','jeunes','store'], v.space), z.sort NULLS FIRST, z.label, v.color, v.model, v.id`, [p.id, p.sale_price_cents]))
    .map((v) => ({ ...v, available: Math.max(0, v.qty - v.reserved), unit_cost_cents: v.qty > 0 ? Math.round(v.stock_value_cents / v.qty) : v.last_cost_cents, state: stockState(v.qty, v.min_stock, near) }));
  const names = await all(db, 'SELECT old_name, new_name, old_sku, new_sku, user_label, changed_at FROM store_product_names WHERE product_id=$1 ORDER BY id DESC', [p.id]);
  return { ...productRow(p, near), variants, names };
}

// ------------------------------------------------------------ Mouvements
export const MOVE_SQL = `SELECT m.id, m.number, m.moved_at, m.move_date, m.product_id, m.variant_id, p.sku, p.name, v.space destination, ${VLABEL} variant_label, m.type, m.qty, m.stock_before, m.stock_after, m.value_cents, m.adjust_cents, m.reason, m.doc_type, m.doc_id, m.doc_ref, m.forced, m.justification, m.user_label
  FROM store_moves m JOIN store_products p ON p.id=m.product_id JOIN store_variants v ON v.id=m.variant_id LEFT JOIN store_sizes z ON z.id=v.size_id`;
export async function moveList(db: Db, clubId: number, f: { from?: string; to?: string; type?: string; direction?: string; product_id?: number; variant_id?: number; category_id?: number; q?: string; forced?: boolean; space?: string }, page: Page) {
  const w = new Where([clubId]);
  w.add((n) => `m.move_date>=${n}`, f.from).add((n) => `m.move_date<=${n}`, f.to).add((n) => `m.type=${n}`, f.type).add((n) => `m.product_id=${n}`, f.product_id).add((n) => `m.variant_id=${n}`, f.variant_id).add((n) => `m.variant_id IN (SELECT id FROM store_variants WHERE space=${n})`, f.space).add((n) => `(p.category_id=${n} OR p.subcategory_id=${n})`, f.category_id);
  if (f.direction === 'entree') w.raw('m.qty>0'); if (f.direction === 'sortie') w.raw('m.qty<0'); if (f.forced) w.raw('m.forced');
  if (f.q?.trim()) w.add((n) => `(m.number ILIKE ${n} OR m.doc_ref ILIKE ${n} OR p.name ILIKE ${n} OR p.sku ILIKE ${n} OR m.reason ILIKE ${n} OR m.user_label ILIKE ${n})`, like(f.q.trim()));
  const total = (await one(db, `SELECT COUNT(*)::int n, COALESCE(SUM(m.qty) FILTER (WHERE m.qty>0),0)::int entries, COALESCE(-SUM(m.qty) FILTER (WHERE m.qty<0),0)::int exits FROM store_moves m JOIN store_products p ON p.id=m.product_id WHERE m.club_id=$1${w.sql}`, w.p))!;
  const rows = (await all(db, `${MOVE_SQL} WHERE m.club_id=$1${w.sql} ORDER BY m.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p)).map((r) => ({ ...r, label: withLabel(r.name, r.variant_label) }));
  return { total: total.n as number, entries: total.entries as number, exits: total.exits as number, rows };
}

// ------------------------------------------------------------ Ventes
const SALE_SQL = `SELECT s.id, s.number, s.sold_at, s.sale_date, s.status, s.gross_cents, s.discount_cents, s.net_cents, s.cogs_cents, s.discount_reason, s.notes, s.due_date, s.seller_id, u.full_name seller, s.customer_id, k.code customer_code, k.last_name, k.first_name,
    s.cancelled_at, s.cancel_reason, cu.full_name cancelled_by_name, r.reference revenue_ref, (r.validated_at IS NOT NULL) revenue_validated, COALESCE(rc.s,0)::bigint paid_cents, COALESCE(l.units,0)::int units, l.items, COALESCE(rt.units,0)::int returned_units, COALESCE(rt.amount,0)::bigint returned_cents, o.id order_id, o.number order_number,
    (SELECT string_agg(DISTINCT method_label, ', ') FROM store_sale_payments WHERE sale_id=s.id AND cancelled_at IS NULL) methods
  FROM store_sales s JOIN revenues r ON r.id=s.revenue_id LEFT JOIN users u ON u.id=s.seller_id LEFT JOIN users cu ON cu.id=s.cancelled_by LEFT JOIN store_customers k ON k.id=s.customer_id LEFT JOIN store_orders o ON o.sale_id=s.id
  LEFT JOIN LATERAL (SELECT SUM(amount_cents) s FROM revenue_receipts WHERE revenue_id=s.revenue_id) rc ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(qty) units, string_agg(qty || ' × ' || label, ', ' ORDER BY id) items FROM store_sale_lines WHERE sale_id=s.id) l ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(x.qty) units, SUM(x.amount_cents) amount FROM store_return_lines x JOIN store_sale_lines y ON y.id=x.sale_line_id WHERE y.sale_id=s.id) rt ON TRUE`;
/** Statut affiché : annulée > retournée > reste à payer > payée (le reste dû est toujours indiqué à part). */
const saleRow = (r: any) => {
  const rest = r.status === 'annulee' ? 0 : Math.max(0, r.net_cents - r.paid_cents);
  const state = r.status === 'annulee' ? 'annulee' : r.returned_units >= r.units && r.returned_units > 0 ? 'remboursee' : rest > 0 ? 'partielle' : r.returned_units > 0 ? 'partiellement_remboursee' : 'payee';
  const { last_name, first_name, ...x } = r;
  return { ...x, customer: customerName({ last_name, first_name }), rest_cents: rest, state, state_label: SALE_STATUS[state] };
};
export async function saleList(db: Db, clubId: number, f: { from?: string; to?: string; seller_id?: number; customer_id?: number; q?: string; state?: string; own?: number | null }, page: Page) {
  const w = new Where([clubId]); const text = f.q?.trim();
  w.add((n) => `s.sale_date>=${n}`, f.from).add((n) => `s.sale_date<=${n}`, f.to).add((n) => `s.seller_id=${n}`, f.seller_id).add((n) => `s.customer_id=${n}`, f.customer_id);
  // un vendeur voit ses ventes ; il retrouve n'importe quel ticket par son numéro exact
  if (f.own) { if (text && /^VTE-\d{4}-\d+$/i.test(text)) { w.add((n) => `upper(s.number)=upper(${n})`, text); } else { w.add((n) => `s.seller_id=${n}`, f.own); if (text) w.add((n) => `(s.number ILIKE ${n} OR l.items ILIKE ${n})`, like(text)); } }
  else if (text) w.add((n) => `(s.number ILIKE ${n} OR o.number ILIKE ${n} OR l.items ILIKE ${n} OR k.code ILIKE ${n} OR concat_ws(' ', k.last_name, k.first_name) ILIKE ${n} OR k.phone ILIKE ${n})`, like(text));
  if (f.state === 'annulee') w.raw(`s.status='annulee'`); else if (f.state) w.raw(`s.status='validee'`);
  if (f.state === 'partielle') w.raw('COALESCE(rc.s,0)<s.net_cents'); if (f.state === 'payee') w.raw('COALESCE(rc.s,0)>=s.net_cents'); if (f.state === 'retour') w.raw('COALESCE(rt.units,0)>0');
  const rows = (await all(db, `${SALE_SQL.replace('SELECT s.id,', `SELECT COUNT(*) OVER ()::int full_count, COALESCE(SUM(s.net_cents) FILTER (WHERE s.status='validee') OVER (),0)::bigint full_net, s.id,`)} WHERE s.club_id=$1${w.sql} ORDER BY s.sale_date DESC, s.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p));
  return { total: rows[0]?.full_count ?? 0, net_cents: rows[0]?.full_net ?? 0, rows: rows.map(({ full_count, full_net, ...r }) => saleRow(r)) };
}
export async function saleDetail(db: Db, clubId: number, id: any) {
  const s = await one(db, `${SALE_SQL} WHERE s.club_id=$1 AND s.id=$2`, [clubId, id]); if (!s) throw new HttpError(404, 'Vente introuvable.');
  const lines = await all(db, `SELECT l.id, l.product_id, l.variant_id, p.sku, l.label, l.qty, l.unit_price_cents, l.gross_cents, l.discount_cents, l.share_discount_cents, l.net_cents, l.cogs_cents, COALESCE((SELECT SUM(qty) FROM store_return_lines WHERE sale_line_id=l.id),0)::int returned FROM store_sale_lines l JOIN store_products p ON p.id=l.product_id WHERE l.sale_id=$1 ORDER BY l.id`, [s.id]);
  const payments = await all(db, `SELECT p.id, p.kind, p.method_id, m.code method_code, p.method_label, p.amount_cents, p.paid_on, p.reference, p.tendered_cents, p.created_at, u.full_name created_by_name, p.cancelled_at, p.cancel_reason, cu.full_name cancelled_by_name FROM store_sale_payments p LEFT JOIN store_payment_methods m ON m.id=p.method_id LEFT JOIN users u ON u.id=p.created_by LEFT JOIN users cu ON cu.id=p.cancelled_by WHERE p.sale_id=$1 ORDER BY p.id`, [s.id]);
  const returns = (await all(db, `SELECT t.id, t.number, t.return_date, t.settlement, t.motive, t.amount_cents, t.offset_cents, n.number credit_no, ns.number new_sale FROM store_returns t LEFT JOIN store_credit_notes n ON n.return_id=t.id LEFT JOIN store_sales ns ON ns.id=t.new_sale_id WHERE t.sale_id=$1 ORDER BY t.id`, [s.id])).map((t) => ({ ...t, settlement_label: SETTLEMENTS[t.settlement], motive_label: RETURN_MOTIVES[t.motive] }));
  const origin = await one(db, 'SELECT id, number FROM store_returns WHERE new_sale_id=$1', [s.id]);   // vente issue d'un échange
  const row = saleRow(s);
  return { ...row, ...(s.status === 'validee' ? margins(s.net_cents, s.cogs_cents) : {}), lines, payments, returns, exchange_of: origin ?? null };
}

// ------------------------------------------------------------ Commandes clients
const ORDER_SQL = `SELECT o.id, o.number, o.order_date, o.expected_date, o.status, o.discount_cents, o.notes, o.customer_id, k.code customer_code, k.last_name, k.first_name, o.sale_id, s.number sale_number, u.full_name created_by_name, o.created_at, o.confirmed_at, o.ready_at, o.cancelled_at, o.cancel_reason, o.archived_at,
    l.units::int units, l.items, (l.gross - o.discount_cents)::bigint net_cents, l.gross::bigint gross_cents
  FROM store_orders o JOIN store_customers k ON k.id=o.customer_id LEFT JOIN store_sales s ON s.id=o.sale_id LEFT JOIN users u ON u.id=o.created_by
  JOIN LATERAL (SELECT SUM(x.qty) units, SUM(x.qty*x.unit_price_cents) gross, string_agg(x.qty || ' × ' || concat_ws(' – ', p.name, NULLIF(${VLABEL},'')), ', ' ORDER BY x.id) items FROM store_order_lines x JOIN store_variants v ON v.id=x.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE x.order_id=o.id) l ON TRUE`;
const orderRow = ({ last_name, first_name, ...r }: any) => ({ ...r, customer: customerName({ last_name, first_name }) });
export async function orderList(db: Db, clubId: number, f: { q?: string; status?: string; customer_id?: number }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `o.customer_id=${n}`, f.customer_id);
  if (!f.customer_id) w.raw(f.status === 'archivees' ? 'o.archived_at IS NOT NULL' : 'o.archived_at IS NULL');
  if (f.status === 'archivees') { /* commandes annulées mises de côté */ } else if (f.status === 'en_cours') w.raw(`o.status IN ('en_attente','confirmee','prete')`); else w.add((n) => `o.status=${n}`, f.status);
  if (f.q?.trim()) w.add((n) => `(o.number ILIKE ${n} OR k.code ILIKE ${n} OR concat_ws(' ', k.last_name, k.first_name) ILIKE ${n} OR k.phone ILIKE ${n} OR l.items ILIKE ${n})`, like(f.q.trim()));
  const rows = await all(db, `${ORDER_SQL.replace('SELECT o.id,', 'SELECT COUNT(*) OVER ()::int full_count, o.id,')} WHERE o.club_id=$1${w.sql} ORDER BY (o.status IN ('livree','annulee')), COALESCE(o.expected_date,o.order_date), o.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: rows.map(({ full_count, ...r }) => orderRow(r)) };
}
export async function orderDetail(db: Db, clubId: number, id: any) {
  const o = await one(db, `${ORDER_SQL} WHERE o.club_id=$1 AND o.id=$2`, [clubId, id]); if (!o) throw new HttpError(404, 'Commande introuvable.');
  const lines = (await all(db, `SELECT l.id, l.variant_id, v.product_id, p.sku, p.name, ${VLABEL} variant_label, l.qty, l.unit_price_cents, l.qty*l.unit_price_cents gross_cents, v.stock_qty, GREATEST(0, v.stock_qty - (SELECT COALESCE(SUM(ol.qty),0) FROM store_order_lines ol JOIN store_orders so ON so.id=ol.order_id WHERE ol.variant_id=v.id AND so.status IN ('confirmee','prete') AND so.id<>$1))::int available
    FROM store_order_lines l JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE l.order_id=$1 ORDER BY l.id`, [o.id])).map((l) => ({ ...l, label: withLabel(l.name, l.variant_label) }));
  return { ...orderRow(o), lines };
}

// ------------------------------------------------------------ Retours et avoirs
const RETURN_SQL = `SELECT t.id, t.number, t.returned_at, t.return_date, t.sale_id, s.number sale_number, t.customer_id, k.code customer_code, k.last_name, k.first_name, t.motive, t.reason, t.no_sale_reason, t.settlement, t.amount_cents, t.cogs_cents, t.offset_cents, t.validation_note, u.full_name created_by_name, t.created_by,
    t.new_sale_id, ns.number new_sale, ns.net_cents new_sale_cents, n.id credit_note_id, n.number credit_no, n.amount_cents credit_cents, n.used_cents credit_used_cents, r.reference revenue_ref, COALESCE(f.s,0)::bigint refunded_cents, l.units::int units, l.items, l.pending::int pending_units
  FROM store_returns t JOIN revenues r ON r.id=t.revenue_id LEFT JOIN store_sales s ON s.id=t.sale_id LEFT JOIN store_customers k ON k.id=t.customer_id LEFT JOIN users u ON u.id=t.created_by LEFT JOIN store_sales ns ON ns.id=t.new_sale_id LEFT JOIN store_credit_notes n ON n.return_id=t.id
  LEFT JOIN LATERAL (SELECT SUM(amount_cents) s FROM store_refunds WHERE return_id=t.id) f ON TRUE
  JOIN LATERAL (SELECT SUM(qty) units, COALESCE(SUM(qty) FILTER (WHERE final_state IS NULL),0) pending, string_agg(qty || ' × ' || label, ', ' ORDER BY id) items FROM store_return_lines WHERE return_id=t.id) l ON TRUE`;
const returnRow = ({ last_name, first_name, ...r }: any) => ({ ...r, customer: customerName({ last_name, first_name }), motive_label: RETURN_MOTIVES[r.motive], settlement_label: SETTLEMENTS[r.settlement] });
export async function returnList(db: Db, clubId: number, f: { from?: string; to?: string; q?: string; pending?: boolean; customer_id?: number }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `t.return_date>=${n}`, f.from).add((n) => `t.return_date<=${n}`, f.to).add((n) => `t.customer_id=${n}`, f.customer_id); if (f.pending) w.raw('l.pending>0');
  if (f.q?.trim()) w.add((n) => `(t.number ILIKE ${n} OR s.number ILIKE ${n} OR n.number ILIKE ${n} OR l.items ILIKE ${n} OR k.code ILIKE ${n} OR concat_ws(' ', k.last_name, k.first_name) ILIKE ${n})`, like(f.q.trim()));
  const rows = await all(db, `${RETURN_SQL.replace('SELECT t.id,', 'SELECT COUNT(*) OVER ()::int full_count, t.id,')} WHERE t.club_id=$1${w.sql} ORDER BY t.return_date DESC, t.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: rows.map(({ full_count, ...r }) => returnRow(r)) };
}
export async function returnDetail(db: Db, clubId: number, id: any) {
  const t = await one(db, `${RETURN_SQL} WHERE t.club_id=$1 AND t.id=$2`, [clubId, id]); if (!t) throw new HttpError(404, 'Retour introuvable.');
  const lines = await all(db, `SELECT l.id, l.product_id, l.variant_id, p.sku, l.label, l.qty, l.amount_cents, l.cogs_cents, l.condition, l.final_state, l.decided_on, l.decision_note, u.full_name decided_by_name, m.number move_number FROM store_return_lines l JOIN store_products p ON p.id=l.product_id LEFT JOIN users u ON u.id=l.decided_by LEFT JOIN store_moves m ON m.id=l.move_id WHERE l.return_id=$1 ORDER BY l.id`, [t.id]);
  const refunds = await all(db, `SELECT r.id, r.method_label, r.amount_cents, r.paid_on, r.reference, n.number credit_no, u.full_name created_by_name FROM store_refunds r LEFT JOIN store_credit_notes n ON n.id=r.credit_note_id LEFT JOIN users u ON u.id=r.created_by WHERE r.return_id=$1 ORDER BY r.id`, [t.id]);
  const uses = t.credit_note_id ? await all(db, `SELECT s.number, p.paid_on, p.amount_cents FROM store_sale_payments p JOIN store_sales s ON s.id=p.sale_id WHERE p.credit_note_id=$1 AND p.cancelled_at IS NULL ORDER BY p.id`, [t.credit_note_id]) : [];
  return { ...returnRow(t), lines, refunds, credit_uses: uses };
}
export async function creditNoteList(db: Db, clubId: number, f: { open?: boolean; customer_id?: number; q?: string }) {
  const w = new Where([clubId]); w.add((n) => `n.customer_id=${n}`, f.customer_id); if (f.open) w.raw('n.used_cents<n.amount_cents'); if (f.q?.trim()) w.add((n) => `(n.number ILIKE ${n} OR k.code ILIKE ${n} OR concat_ws(' ', k.last_name, k.first_name) ILIKE ${n})`, like(f.q.trim()));
  return (await all(db, `SELECT n.id, n.number, n.issued_on, n.amount_cents, n.used_cents, n.amount_cents-n.used_cents rest_cents, n.return_id, t.number return_number, n.customer_id, k.code customer_code, k.last_name, k.first_name FROM store_credit_notes n JOIN store_returns t ON t.id=n.return_id LEFT JOIN store_customers k ON k.id=n.customer_id WHERE n.club_id=$1${w.sql} ORDER BY n.id DESC LIMIT 200`, w.p))
    .map(({ last_name, first_name, ...r }) => ({ ...r, customer: customerName({ last_name, first_name }) }));
}

// ------------------------------------------------------------ Clients
const CUSTOMER_SQL = `SELECT k.id, k.code, k.last_name, k.first_name, k.phone, k.email, k.address, k.created_at, k.anonymized_at, COALESCE(s.n,0)::int sales_count, COALESCE(s.net,0)::bigint - COALESCE(r.amount,0)::bigint total_net_cents, COALESCE(r.amount,0)::bigint returned_cents, s.last last_purchase, COALESCE(o.n,0)::int orders_count, COALESCE(s.rest,0)::bigint rest_cents, COALESCE(n.rest,0)::bigint credit_cents
  FROM store_customers k
  LEFT JOIN LATERAL (SELECT COUNT(*) n, SUM(x.net_cents) net, MAX(x.sale_date) AS last, SUM(GREATEST(0, x.net_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts WHERE revenue_id=x.revenue_id),0))) rest FROM store_sales x WHERE x.customer_id=k.id AND x.status='validee') s ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(amount_cents) amount FROM store_returns WHERE customer_id=k.id) r ON TRUE
  LEFT JOIN LATERAL (SELECT COUNT(*) n FROM store_orders WHERE customer_id=k.id AND status<>'annulee') o ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(amount_cents-used_cents) rest FROM store_credit_notes WHERE customer_id=k.id) n ON TRUE`;
export async function customerList(db: Db, clubId: number, f: { q?: string; anonymized?: boolean }, page: Page) {
  const w = new Where([clubId]); if (!f.anonymized) w.raw('k.anonymized_at IS NULL'); const text = f.q?.trim();
  if (text) w.add((n) => `(k.code ILIKE ${n} OR concat_ws(' ', k.last_name, k.first_name, k.last_name) ILIKE ${n} OR k.phone ILIKE ${n} OR regexp_replace(k.phone,'\\D','','g') ILIKE regexp_replace(${n},'[^0-9%]','','g') AND ${n} ~ '[0-9]{3}' OR k.email ILIKE ${n}
      OR EXISTS (SELECT 1 FROM store_orders o WHERE o.customer_id=k.id AND o.number ILIKE ${n}) OR EXISTS (SELECT 1 FROM store_sales x WHERE x.customer_id=k.id AND x.number ILIKE ${n}))`, like(text));
  const rows = await all(db, `${CUSTOMER_SQL.replace('SELECT k.id,', 'SELECT COUNT(*) OVER ()::int full_count, k.id,')} WHERE k.club_id=$1${w.sql} ORDER BY k.last_name, k.first_name, k.id LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: rows.map(({ full_count, ...r }) => ({ ...r, name: customerName(r) })) };
}
/** Recherche en caisse : juste de quoi reconnaître le client (téléphone partiellement masqué). */
export async function customerLookup(db: Db, clubId: number, text: string) {
  const { rows } = await customerList(db, clubId, { q: text }, { limit: 10, offset: 0 });
  const hide = (p: string | null) => (p ? `•••• ${p.replace(/\D/g, '').slice(-4)}` : null);
  return rows.map((k) => ({ id: k.id, code: k.code, name: k.name, phone: hide(k.phone), credit_cents: k.credit_cents, rest_cents: k.rest_cents }));
}
export async function customerDetail(db: Db, clubId: number, id: any) {
  const k = await one(db, `${CUSTOMER_SQL} WHERE k.club_id=$1 AND k.id=$2`, [clubId, id]); if (!k) throw new HttpError(404, 'Client introuvable.');
  const page = { limit: 200, offset: 0 };
  return { ...k, name: customerName(k), sales: (await saleList(db, clubId, { customer_id: k.id }, page)).rows, orders: (await orderList(db, clubId, { customer_id: k.id }, page)).rows, returns: (await returnList(db, clubId, { customer_id: k.id }, page)).rows, credit_notes: await creditNoteList(db, clubId, { customer_id: k.id }) };
}

// ------------------------------------------------------------ Fournisseurs et achats
export async function supplierRows(db: Db, clubId: number, id?: any) {
  return all(db, `SELECT s.id, s.third_party_id, t.name, t.ice, t.type party_type, s.legal_name, s.contact_name, s.phone, s.email, s.address, s.tax_info, s.terms, s.lead_days, s.payment_days, s.status, s.created_at, (SELECT COUNT(*) FROM store_products p WHERE p.supplier_id=s.id AND p.deleted_at IS NULL)::int products
    FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1 AND ($2::int IS NULL OR s.id=$2) ORDER BY t.name`, [clubId, id ?? null]);
}
const PO_SQL = `SELECT o.id, o.number, o.supplier_id, t.name supplier, o.origin, (SELECT origin_ref FROM store_po_history WHERE order_id=o.id) origin_ref, o.order_date, COALESCE(l.next_expected, o.expected_date) expected_date, o.expected_date order_expected_date, o.status, o.vat_rate, o.shipping_cents, o.other_cents, o.other_label, o.notes, o.created_by, u.full_name created_by_name, o.created_at, su.full_name submitted_by_name, o.submitted_at, vu.full_name validated_by_name, o.validated_at, o.validation_note, ou.full_name ordered_by_name, o.ordered_on, o.closed_reason, cu.full_name cancelled_by_name, o.cancelled_at, o.cancel_reason,
    l.units::int units, l.goods::bigint goods_cents, (l.goods + o.shipping_cents + o.other_cents)::bigint ht_cents, (l.goods + o.shipping_cents + o.other_cents + ROUND((l.goods + o.shipping_cents + o.other_cents) * o.vat_rate / 100))::bigint total_cents, l.discount discount_cents, l.destinations, o.archived_at, COALESCE(r.units,0)::int received_units, COALESCE(r.cost,0)::bigint received_cents, COALESCE(r.pending,0)::int pending_receptions, COALESCE(i.s,0)::bigint invoiced_cents, COALESCE(i.paid,0)::bigint + COALESCE(e.paid,0)::bigint paid_cents, e.expense_id, e.committed to_invoice_cents, e.reference expense_ref, r.last_date
  FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id LEFT JOIN users u ON u.id=o.created_by LEFT JOIN users su ON su.id=o.submitted_by LEFT JOIN users vu ON vu.id=o.validated_by LEFT JOIN users ou ON ou.id=o.ordered_by LEFT JOIN users cu ON cu.id=o.cancelled_by
  JOIN LATERAL (SELECT SUM(x.qty) units, SUM(x.qty*x.unit_cost_cents-x.discount_cents) goods, SUM(x.discount_cents)::bigint discount, string_agg(DISTINCT v.space, ',') destinations,
      MIN(COALESCE(x.expected_date, o.expected_date)) FILTER (WHERE x.qty > COALESCE((SELECT SUM(y.qty_received-y.qty_refused) FROM store_reception_lines y JOIN store_receptions t ON t.id=y.reception_id WHERE y.order_line_id=x.id AND t.status='validee'),0)) next_expected
    FROM store_purchase_order_lines x JOIN store_variants v ON v.id=x.variant_id JOIN store_products p ON p.id=v.product_id WHERE x.order_id=o.id) l ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(y.qty_received-y.qty_refused) FILTER (WHERE x.status='validee') units, SUM(y.cost_cents) FILTER (WHERE x.status='validee') AS cost, COUNT(DISTINCT x.id) FILTER (WHERE x.status='en_controle') pending, MAX(x.reception_date) FILTER (WHERE x.status='validee') last_date FROM store_receptions x JOIN store_reception_lines y ON y.reception_id=x.id WHERE x.order_id=o.id) r ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(f.amount_cents) s, SUM((SELECT SUM(y.amount_cents) FROM store_invoice_parts k JOIN expense_payments y ON y.expense_id=k.expense_id WHERE k.invoice_id=f.id)) paid FROM store_purchase_invoices f WHERE f.order_id=o.id AND f.cancelled_at IS NULL) i ON TRUE
  LEFT JOIN LATERAL (SELECT MIN(c.id) expense_id, string_agg(c.reference, ', ' ORDER BY c.id) reference, SUM(c.committed_cents)::bigint committed, SUM((SELECT SUM(amount_cents) FROM expense_payments WHERE expense_id=c.id)) paid FROM store_order_commitments k JOIN expenses c ON c.id=k.expense_id WHERE k.order_id=o.id) e ON TRUE`;
/** Échéancier de chaque commande : montants, versements imputés dans l'ordre, somme à verser maintenant. */
async function withTerms(db: Db, rows: any[]) {
  if (!rows.length) return rows; const today = todayCasablanca();
  const terms = await all(db, 'SELECT order_id, label, percent, due_on, due_date FROM store_po_terms WHERE order_id = ANY($1::int[]) ORDER BY order_id, position', [rows.map((r) => r.id)]);
  return rows.map(({ last_date, ...o }) => {
    const t = scheduleOf(terms.filter((x) => x.order_id === o.id), o.total_cents, o.paid_cents, { ordered: o.ordered_on, delivered: o.status === 'receptionnee' ? last_date ?? o.ordered_on : null, expected: o.expected_date, today });
    const live = ['commandee', 'partielle', 'receptionnee'].includes(o.status);
    return { ...o, vat_rate: Number(o.vat_rate), terms: t, to_pay_cents: live ? t.filter((x) => x.due).reduce((a, x) => a + x.rest_cents, 0) : 0 };
  });
}
/** Nombre de commandes dont une échéance de paiement est arrivée. */
export async function ordersToPay(db: Db, clubId: number) { return (await withTerms(db, await all(db, `${PO_SQL} WHERE o.club_id=$1 AND o.status IN ('commandee','partielle','receptionnee') AND EXISTS (SELECT 1 FROM store_po_terms q WHERE q.order_id=o.id)`, [clubId]))).filter((o) => o.to_pay_cents > 0).length; }
export async function poList(db: Db, clubId: number, f: { status?: string; origin?: string; supplier_id?: number; q?: string; today: string; placed?: boolean; space?: string }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `o.supplier_id=${n}`, f.supplier_id).add((n) => `o.origin=${n}`, f.origin); if (f.placed) w.raw(`o.status IN ('commandee','partielle','receptionnee')`);
  w.raw(f.status === 'archivees' ? 'o.archived_at IS NOT NULL' : 'o.archived_at IS NULL'); w.add((n) => `${n} = ANY(string_to_array(l.destinations, ','))`, f.space);
  if (f.status === 'archivees') { /* commandes annulées mises de côté */ } else if (f.status === 'en_cours') w.raw(`o.status NOT IN ('receptionnee','annulee')`); else if (f.status === 'a_recevoir') w.raw(`o.status IN ('commandee','partielle')`); else w.add((n) => `o.status=${n}`, f.status);
  if (f.q?.trim()) w.add((n) => `(o.number ILIKE ${n} OR t.name ILIKE ${n} OR EXISTS (SELECT 1 FROM store_po_history y WHERE y.order_id=o.id AND (y.origin_ref ILIKE ${n} OR y.invoice_ref ILIKE ${n})) OR EXISTS (SELECT 1 FROM store_purchase_order_lines y JOIN store_variants v ON v.id=y.variant_id JOIN store_products p ON p.id=v.product_id WHERE y.order_id=o.id AND (p.name ILIKE ${n} OR p.sku ILIKE ${n})))`, like(f.q.trim()));
  const rows = await all(db, `${PO_SQL.replace('SELECT o.id,', 'SELECT COUNT(*) OVER ()::int full_count, o.id,')} WHERE o.club_id=$1${w.sql} ORDER BY o.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: (await withTerms(db, rows)).map(({ full_count, ...r }) => ({ ...r, ...(f.placed ? { paid_cents: undefined } : {}), late: ['commandee', 'partielle'].includes(r.status) && !!r.expected_date && r.expected_date < f.today })) };
}
export async function poDetail(db: Db, clubId: number, id: any) {
  const [o] = await withTerms(db, await all(db, `${PO_SQL} WHERE o.club_id=$1 AND o.id=$2`, [clubId, id])); if (!o) throw new HttpError(404, 'Commande fournisseur introuvable.');
  const lines = (await all(db, `SELECT l.id, l.variant_id, v.product_id, p.sku, p.name, k.name category, v.space destination, v.color, v.model, z.label size, z.sort size_sort, COALESCE(l.expected_date, $2::date) expected_date, l.expected_date own_expected_date, ${VLABEL} variant_label, l.qty, l.unit_cost_cents, l.cost_unknown, l.hist_received, v.size_id, l.discount_cents, l.qty*l.unit_cost_cents-l.discount_cents goods_cents, (SELECT string_agg(DISTINCT y.counted_ref, ', ') FROM store_reception_lines y JOIN store_receptions g ON g.id=y.reception_id AND g.status='validee' WHERE y.order_line_id=l.id) counted_ref, COALESCE(a.integrated,0)::int integrated, COALESCE(a.ok,0)::int received, COALESCE(a.refused,0)::int refused, COALESCE(a.pending,0)::int pending, v.stock_qty
    FROM store_purchase_order_lines l JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id JOIN store_categories k ON k.id=p.category_id LEFT JOIN store_sizes z ON z.id=v.size_id
    LEFT JOIN LATERAL (SELECT SUM(y.qty_received-y.qty_refused) FILTER (WHERE x.status='validee') ok, SUM(y.qty_refused) FILTER (WHERE x.status='validee') refused, SUM(y.qty_received-y.qty_refused) FILTER (WHERE x.status='validee' AND y.move_id IS NOT NULL) integrated, SUM(y.qty_received-y.qty_refused) FILTER (WHERE x.status='en_controle') pending FROM store_reception_lines y JOIN store_receptions x ON x.id=y.reception_id WHERE y.order_line_id=l.id) a ON TRUE
    WHERE l.order_id=$1 ORDER BY l.id`, [o.id, o.order_expected_date])).map((l) => ({ ...l, label: withLabel(l.name, l.variant_label), left: Math.max(0, l.qty - l.received - l.pending) }));
  const t = orderTotals(lines as any, Number(o.vat_rate), o.shipping_cents + o.other_cents); const open = await all(db, 'SELECT k.destination, e.reference, e.committed_cents FROM store_order_commitments k JOIN expenses e ON e.id=k.expense_id WHERE k.order_id=$1 ORDER BY e.id', [o.id]);
  const history = o.origin === 'historique' ? await one(db, 'SELECT h.*, e.reference expense_reference, b.name account_name, b.opening_date account_opening, m.filename import_filename FROM store_po_history h LEFT JOIN expenses e ON e.id=h.expense_id LEFT JOIN bank_accounts b ON b.id=h.account_id LEFT JOIN store_history_imports m ON m.id=h.import_id WHERE h.order_id=$1', [o.id]) : null;
  return { ...o, history, vat_cents: t.vat, parts: t.parts.map((p) => ({ ...p, label: DESTINATIONS[p.destination], to_invoice: open.find((e) => e.destination === p.destination)?.committed_cents ?? 0 })), payments_made: await orderPayments(db, o.id), files: await all(db, 'SELECT a.id, a.filename, a.size, f.added_at, u.full_name added_by_name FROM store_po_files f JOIN attachments a ON a.id=f.attachment_id LEFT JOIN users u ON u.id=f.added_by WHERE f.order_id=$1 ORDER BY f.added_at, a.id', [o.id]), lines, receptions: await receptionRows(db, clubId, { order_id: o.id }), invoices: await invoiceRows(db, clubId, { order_id: o.id }) };
}
/** Versements faits sur une commande (acomptes et factures) : un versement réparti entre plusieurs dépenses n'apparaît qu'une fois. */
const orderPayments = (db: Db, orderId: number) => all(db, `SELECT COALESCE(p.group_id, p.id) id, MIN(p.payment_date) payment_date, SUM(p.amount_cents)::bigint amount_cents, MIN(p.method) AS method, MIN(a.name) account, string_agg(e.reference, ', ' ORDER BY e.id) expense_refs, BOOL_OR(m.id IS NOT NULL) reconciled
  FROM expense_payments p JOIN expenses e ON e.id=p.expense_id JOIN bank_accounts a ON a.id=p.account_id LEFT JOIN bank_movements m ON m.payment_id=COALESCE(p.group_id, p.id)
  WHERE p.expense_id IN (SELECT expense_id FROM store_order_commitments WHERE order_id=$1 UNION SELECT k.expense_id FROM store_invoice_parts k JOIN store_purchase_invoices f ON f.id=k.invoice_id WHERE f.order_id=$1) GROUP BY 1 ORDER BY 2, 1`, [orderId]);
export async function receptionRows(db: Db, clubId: number, f: { order_id?: number; status?: string; supplier_id?: number; id?: any }) {
  const w = new Where([clubId]); w.add((n) => `r.order_id=${n}`, f.order_id).add((n) => `r.status=${n}`, f.status).add((n) => `r.supplier_id=${n}`, f.supplier_id).add((n) => `r.id=${n}`, f.id);
  const rows = await all(db, `SELECT r.id, r.number, r.kind, r.order_id, o.number order_number, r.supplier_id, t.name supplier, r.reception_date, r.delivery_ref, r.status, r.extra_cost_cents, r.invoice_no, r.due_date, r.attachment_id, r.notes, r.created_by, u.full_name created_by_name, r.created_at, vu.full_name validated_by_name, r.validated_at, r.validation_note, cu.full_name cancelled_by_name, r.cancelled_at, r.cancel_reason
    FROM store_receptions r LEFT JOIN store_purchase_orders o ON o.id=r.order_id JOIN store_suppliers s ON s.id=r.supplier_id JOIN third_parties t ON t.id=s.third_party_id LEFT JOIN users u ON u.id=r.created_by LEFT JOIN users vu ON vu.id=r.validated_by LEFT JOIN users cu ON cu.id=r.cancelled_by WHERE r.club_id=$1${w.sql} ORDER BY r.id DESC LIMIT 300`, w.p);
  if (!rows.length) return [];
  const lines = await all(db, `SELECT l.reception_id, l.id, l.order_line_id, l.variant_id, p.sku, p.name, v.space destination, ${VLABEL} variant_label, l.qty_received, l.qty_refused, l.refusal_reason, l.unit_cost_cents, l.cost_cents, (CASE WHEN ol.qty>0 THEN ROUND((ol.qty*ol.unit_cost_cents-ol.discount_cents)*(l.qty_received-l.qty_refused)::numeric/ol.qty) ELSE (l.qty_received-l.qty_refused)*l.unit_cost_cents END)::bigint net_cents, m.number move_number FROM store_reception_lines l LEFT JOIN store_purchase_order_lines ol ON ol.id=l.order_line_id JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN store_moves m ON m.id=l.move_id WHERE l.reception_id = ANY($1::int[]) ORDER BY l.id`, [rows.map((r) => r.id)]);
  return rows.map((r) => { const l = lines.filter((x) => x.reception_id === r.id).map((x) => ({ ...x, label: withLabel(x.name, x.variant_label) })); return { ...r, lines: l, units: l.reduce((a, x) => a + x.qty_received - x.qty_refused, 0), total_cents: l.reduce((a, x) => a + (x.cost_cents ?? x.net_cents), 0) + (r.status === 'validee' ? 0 : r.extra_cost_cents ?? 0) }; });
}
export async function invoiceRows(db: Db, clubId: number, f: { order_id?: number; supplier_id?: number; unpaid?: boolean; id?: any }) {
  const w = new Where([clubId]); w.add((n) => `f.order_id=${n}`, f.order_id).add((n) => `f.supplier_id=${n}`, f.supplier_id).add((n) => `f.id=${n}`, f.id); if (f.unpaid) w.raw('f.cancelled_at IS NULL AND COALESCE(p.s,0)<f.amount_cents');
  return all(db, `SELECT f.id, f.invoice_no, f.invoice_date, f.due_date, f.amount_cents, f.supplier_id, t.name supplier, f.order_id, o.number order_number, f.reception_id, r.number reception_number, e.expense_id, e.reference expense_ref, e.validated expense_validated, e.parts, f.complementary, f.attachment_id, a.filename, f.cancelled_at, f.cancel_reason,
      COALESCE(p.s,0)::bigint paid_cents, (CASE WHEN f.cancelled_at IS NULL THEN f.amount_cents-COALESCE(p.s,0) ELSE 0 END)::bigint rest_cents, p.list payments
    FROM store_purchase_invoices f JOIN store_suppliers s ON s.id=f.supplier_id JOIN third_parties t ON t.id=s.third_party_id LEFT JOIN store_purchase_orders o ON o.id=f.order_id LEFT JOIN store_receptions r ON r.id=f.reception_id LEFT JOIN attachments a ON a.id=f.attachment_id
    JOIN LATERAL (SELECT MIN(y.id) expense_id, string_agg(y.reference, ', ' ORDER BY y.id) reference, BOOL_OR(y.validated_at IS NOT NULL) validated, json_agg(json_build_object('destination', k.destination, 'amount_cents', k.amount_cents, 'reference', y.reference) ORDER BY y.id) parts FROM store_invoice_parts k JOIN expenses y ON y.id=k.expense_id WHERE k.invoice_id=f.id) e ON TRUE
    LEFT JOIN LATERAL (SELECT SUM(g.amount) s, json_agg(json_build_object('id', g.id, 'payment_date', g.d, 'amount_cents', g.amount, 'method', g.how, 'account', g.account) ORDER BY g.d, g.id) list FROM (SELECT COALESCE(x.group_id, x.id) id, MIN(x.payment_date) d, SUM(x.amount_cents) amount, MIN(x.method) how, MIN(b.name) account
      FROM store_invoice_parts k JOIN expense_payments x ON x.expense_id=k.expense_id LEFT JOIN bank_accounts b ON b.id=x.account_id WHERE k.invoice_id=f.id GROUP BY 1) g) p ON TRUE
    WHERE f.club_id=$1${w.sql} ORDER BY f.invoice_date DESC, f.id DESC LIMIT 300`, w.p);
}

// ------------------------------------------------------------ Inventaires
const INVENTORY_SQL = `SELECT i.id, i.number, i.kind, i.label, i.notes, i.inventory_date, i.status, i.created_by, u.full_name created_by_name, i.created_at, su.full_name submitted_by_name, i.submitted_at, vu.full_name validated_by_name, i.validated_at, i.validation_note, cu.full_name cancelled_by_name, i.cancelled_at, i.cancel_reason,
    l.n::int lines_count, l.counted::int counted, l.gaps::int gaps, l.plus::int plus, l.minus::int minus, l.val::bigint gap_cents
  FROM store_inventories i LEFT JOIN users u ON u.id=i.created_by LEFT JOIN users su ON su.id=i.submitted_by LEFT JOIN users vu ON vu.id=i.validated_by LEFT JOIN users cu ON cu.id=i.cancelled_by
  JOIN LATERAL (SELECT COUNT(*) n, COUNT(counted_qty) counted, COUNT(*) FILTER (WHERE counted_qty<>theoretical_qty) gaps, COALESCE(SUM(GREATEST(counted_qty-theoretical_qty,0)),0) plus, COALESCE(SUM(GREATEST(theoretical_qty-counted_qty,0)),0) minus, SUM(gap_value_cents) val FROM store_inventory_lines WHERE inventory_id=i.id) l ON TRUE`;
export const inventoryList = (db: Db, clubId: number) => all(db, `${INVENTORY_SQL} WHERE i.club_id=$1 ORDER BY i.id DESC LIMIT 300`, [clubId]);
export async function inventoryDetail(db: Db, clubId: number, id: any) {
  const i = await one(db, `${INVENTORY_SQL} WHERE i.club_id=$1 AND i.id=$2`, [clubId, id]); if (!i) throw new HttpError(404, 'Inventaire introuvable.');
  const lines = (await all(db, `SELECT l.id, l.variant_id, v.product_id, v.size_id, v.color, v.model, p.sku, p.name, p.barcode product_barcode, v.barcode, v.space destination, ${VLABEL} variant_label, k.name category, l.theoretical_qty, l.counted_qty, l.counted_qty-l.theoretical_qty gap, l.justification, l.unit_cost_cents, l.gap_value_cents, u.full_name counted_by_name, l.counted_at, m.number move_number, v.stock_qty
    FROM store_inventory_lines l JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id JOIN store_categories k ON k.id=p.category_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN users u ON u.id=l.counted_by LEFT JOIN store_moves m ON m.id=l.move_id
    WHERE l.inventory_id=$1 ORDER BY k.sort, k.name, p.name, z.sort NULLS FIRST, v.id`, [i.id])).map((l) => ({ ...l, label: withLabel(l.name, l.variant_label) }));
  return { ...i, lines };
}
