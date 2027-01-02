// Store : chiffres de gestion (lecture seule). Une seule définition du chiffre d'affaires, du coût et de la marge sert au tableau de
// bord, à la rentabilité, aux rapports, aux indicateurs du club et au rapprochement : les chiffres sont donc identiques partout.
//
//   Chiffre d'affaires net = ventes brutes − remises − retours et remboursements
//   Coût des marchandises vendues = coût des ventes − coût des produits repris + régularisations (ventes faites au-delà du stock)
//   Marge brute = CA net − coût · Taux de marge = marge ÷ coût · Taux de marque = marge ÷ CA net
//   Résultat commercial = marge brute − pertes − dons et échantillons ± écarts d'inventaire ± écarts de prix sur achats
//   Résultat net du Store = résultat commercial − autres charges du département Store (dépenses du club)
import { pool, q, one } from '../db/index.js';
import { ordersToPay } from './store-views.js';
import { addDays, monthEnd, monthStart, round2, todayCasablanca } from './kpi-core.js';
import { levelFill, margins, nearLimit, stockState, suggestedQty, DEST_KEYS, type Destination, type StockState } from './store-core.js';
import { VLABEL, withLabel } from './store.js';

export interface Filter { clubId: number; from?: string | null; to?: string | null; productId?: number | null; productIds?: number[] | null; categoryId?: number | null; sellerId?: number | null; supplierId?: number | null; space?: StockScope }
/** Lignes de stock de l'espace étudié (par défaut le Store des fans : chiffre d'affaires, marge et valeur commerciale ne portent que sur lui). */
export const spaceSql = (s: StockScope = 'store') => (s === 'tous' ? 'TRUE' : s === 'equipements' ? `v.space<>'store'` : `v.space='${DEST_KEYS.includes(s) ? s : 'store'}'`);
const inSpace = (col: string, s?: StockScope) => ` AND ${col} IN (SELECT v.id FROM store_variants v WHERE v.club_id=$1 AND ${spaceSql(s)})`;
export const isFiltered = (f: Filter) => !!(f.productId || f.productIds?.length || f.categoryId || f.sellerId || f.supplierId);

// ------------------------------------------------------------ Périodes
export type PeriodKey = 'today' | 'week' | 'month' | 'year' | 'custom';
export function periodOf(key: string | undefined, from?: string | null, to?: string | null, today = todayCasablanca()): { key: PeriodKey; from: string; to: string } {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (key === 'today') return { key, from: today, to: today };
  if (key === 'week') { const day = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7; const start = addDays(today, -day); return { key, from: start, to: addDays(start, 6) }; }
  if (key === 'year') return { key, from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  if ((key === 'custom' || !key) && from && to && iso.test(from) && iso.test(to)) return from <= to ? { key: 'custom', from, to } : { key: 'custom', from: to, to: from };
  return { key: 'month', from: monthStart(today), to: monthEnd(today) };
}
/** Période précédente de même durée (mois civil ou année civile entiers si la période en est un). */
export function previousPeriod(p: { from: string; to: string }) {
  if (p.from === monthStart(p.from) && p.to === monthEnd(p.from)) { const to = addDays(p.from, -1); return { from: monthStart(to), to }; }
  if (p.from.slice(5) === '01-01' && p.to === `${p.from.slice(0, 4)}-12-31`) { const y = Number(p.from.slice(0, 4)) - 1; return { from: `${y}-01-01`, to: `${y}-12-31` }; }
  const n = Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86400000) + 1;
  return { from: addDays(p.from, -n), to: addDays(p.from, -1) };
}

// ------------------------------------------------------------ Faits commerciaux (ventes, retours, régularisations)
const FACTS = `SELECT s.sale_date d, l.product_id, l.variant_id, s.seller_id, l.qty sold, 0 back, l.gross_cents gross, l.discount_cents+l.share_discount_cents discount, 0::bigint returns, l.cogs_cents cogs
    FROM store_sale_lines l JOIN store_sales s ON s.id=l.sale_id WHERE s.club_id=$1 AND s.status='validee'
  UNION ALL SELECT t.return_date, l.product_id, l.variant_id, s.seller_id, 0, l.qty, 0, 0, l.amount_cents, -l.cogs_cents
    FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id LEFT JOIN store_sales s ON s.id=t.sale_id WHERE t.club_id=$1
  UNION ALL SELECT m.move_date, m.product_id, m.variant_id, NULL, 0, 0, 0, 0, 0, m.adjust_cents FROM store_moves m WHERE m.club_id=$1 AND m.adjust_cents<>0${inSpace('m.variant_id')}`;
/** Mouvements valorisés qui pèsent sur le résultat en dehors des ventes : coût positif = charge. */
const LOSSES = `SELECT m.move_date d, m.product_id, m.type kind, -m.qty qty, -m.value_cents cost FROM store_moves m WHERE m.club_id=$1${inSpace('m.variant_id')}
      AND (m.type IN ('defectueux','perte','echantillon','don','inventaire_plus','inventaire_moins') OR (m.type='reintegration' AND COALESCE(m.doc_type,'') NOT IN ('vente','retour')))
  UNION ALL SELECT l.decided_on, l.product_id, 'retour_non_revendable', l.qty, l.cogs_cents FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id WHERE t.club_id=$1 AND l.final_state IN ('defectueux','endommage')`;

function where(f: Filter, p: any[], date: string, opts: { seller?: string } = {}) {
  let w = '';
  const add = (sql: (n: number) => string, v: any) => { p.push(v); w += ` AND ${sql(p.length)}`; };
  if (f.from) add((n) => `${date}>=$${n}`, f.from);
  if (f.to) add((n) => `${date}<=$${n}`, f.to);
  if (f.productId) add((n) => `p.id=$${n}`, f.productId); if (f.productIds?.length) add((n) => `p.id = ANY($${n}::int[])`, f.productIds);
  if (f.categoryId) add((n) => `(p.category_id=$${n} OR p.subcategory_id=$${n})`, f.categoryId);
  if (f.supplierId) add((n) => `p.supplier_id=$${n}`, f.supplierId);
  if (f.sellerId && opts.seller) add((n) => `${opts.seller}=$${n}`, f.sellerId);
  return w;
}
const GROUPS = {
  none: { sel: '', by: '' },
  month: { sel: `to_char(date_trunc('month', f.d),'YYYY-MM-DD') AS key,`, by: '1' },
  day: { sel: `f.d AS key,`, by: '1' },
  product: { sel: 'p.id AS key, p.sku, p.name, k.name category,', by: 'p.id, p.sku, p.name, k.name' },
  category: { sel: 'k.id AS key, k.name,', by: 'k.id, k.name' },
  seller: { sel: 'f.seller_id AS key, u.full_name AS name,', by: 'f.seller_id, u.full_name' },
  size: { sel: `v.size_id AS key, COALESCE(z.label,'Sans taille') AS name,`, by: `v.size_id, z.label` },
  variant: { sel: `v.id AS key, p.id product_id, p.sku, p.name, ${VLABEL} variant_label,`, by: 'v.id, p.id, p.sku, p.name, z.label, v.color, v.model' },
} as const;
export interface Figures { key?: any; name?: string; sku?: string; category?: string; variant_label?: string; sold: number; back: number; units: number; gross: number; discount: number; returns: number; net: number; cogs: number; margin_cents: number; on_cost_pct: number | null; on_sales_pct: number | null }
export async function figures(f: Filter, group: keyof typeof GROUPS = 'none'): Promise<Figures[]> {
  const g = GROUPS[group]; const p: any[] = [f.clubId]; const w = where(f, p, 'f.d', { seller: 'f.seller_id' });
  const rows = await q<any>(`WITH f AS (${FACTS}) SELECT ${g.sel} COALESCE(SUM(f.sold),0)::int sold, COALESCE(SUM(f.back),0)::int back, COALESCE(SUM(f.gross),0)::bigint gross, COALESCE(SUM(f.discount),0)::bigint discount,
      COALESCE(SUM(f.returns),0)::bigint returns, COALESCE(SUM(f.cogs),0)::bigint cogs
    FROM f JOIN store_products p ON p.id=f.product_id JOIN store_categories k ON k.id=p.category_id JOIN store_variants v ON v.id=f.variant_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN users u ON u.id=f.seller_id
    WHERE TRUE${w} ${g.by ? `GROUP BY ${g.by}` : ''}`, p);
  return rows.map((r) => { const net = r.gross - r.discount - r.returns; return { ...r, units: r.sold - r.back, net, ...margins(net, r.cogs) }; });
}
/** Nombre de ventes et panier moyen (montant net de remises des ventes ÷ nombre de ventes, avant retours). */
export async function salesCount(f: Filter) {
  const p: any[] = [f.clubId]; let w = '';
  if (f.from) { p.push(f.from); w += ` AND s.sale_date>=$${p.length}`; } if (f.to) { p.push(f.to); w += ` AND s.sale_date<=$${p.length}`; }
  if (f.sellerId) { p.push(f.sellerId); w += ` AND s.seller_id=$${p.length}`; }
  if (f.productId || f.productIds?.length || f.categoryId || f.supplierId) {
    w += ` AND EXISTS (SELECT 1 FROM store_sale_lines l JOIN store_products p ON p.id=l.product_id WHERE l.sale_id=s.id${where({ ...f, from: null, to: null }, p, '')})`;
  }
  const r = (await one<any>(`SELECT COUNT(*)::int n, COALESCE(SUM(s.net_cents),0)::bigint s FROM store_sales s WHERE s.club_id=$1 AND s.status='validee'${w}`, p))!;
  return { count: r.n as number, basket_cents: r.n ? Math.round(r.s / r.n) : null };
}

// ------------------------------------------------------------ Stock à une date, achats
export async function stockAt(f: Filter, date: string | null) {
  const p: any[] = [f.clubId]; const w = where({ ...f, from: null, to: date, sellerId: null }, p, 'm.move_date');
  return (await one<{ qty: number; value: number }>(`SELECT COALESCE(SUM(m.qty),0)::int qty, COALESCE(SUM(m.value_cents),0)::bigint AS value FROM store_moves m JOIN store_products p ON p.id=m.product_id WHERE m.club_id=$1${inSpace('m.variant_id', f.space)}${w}`, p))!;
}
/** Produits retournés en attente de contrôle à une date : ils appartiennent au club mais ne sont pas dans le stock disponible. */
export async function quarantineAt(f: Filter, date: string | null) {
  const p: any[] = [f.clubId]; let w = where({ ...f, from: null, to: null, sellerId: null }, p, '');
  if (date) { p.push(date); w += ` AND t.return_date<=$${p.length} AND (l.decided_on IS NULL OR l.decided_on>$${p.length})`; } else w += ' AND l.final_state IS NULL';
  return (await one<{ qty: number; value: number }>(`SELECT COALESCE(SUM(l.qty),0)::int qty, COALESCE(SUM(l.cogs_cents),0)::bigint AS value FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id JOIN store_products p ON p.id=l.product_id WHERE t.club_id=$1${w}`, p))!;
}
/** Entrées, sorties et valeur par type de mouvement sur la période : explique la variation du stock. */
export async function movesByType(f: Filter) {
  const p: any[] = [f.clubId]; const w = where({ ...f, sellerId: null }, p, 'm.move_date');
  return q<{ type: string; qty: number; value: number; adjust: number }>(`SELECT m.type, SUM(m.qty)::int qty, SUM(m.value_cents)::bigint AS value, SUM(m.adjust_cents)::bigint adjust FROM store_moves m JOIN store_products p ON p.id=m.product_id WHERE m.club_id=$1${inSpace('m.variant_id', f.space)}${w} GROUP BY m.type ORDER BY m.type`, p);
}
/** Commandes entièrement reçues et facturées dont la facture diffère du coût entré en stock (date : dernière pièce reçue). */
export async function purchaseVariances(clubId: number, from?: string | null, to?: string | null) {
  const rows = await q<any>(`SELECT o.id, o.number, t.name supplier, i.s invoiced, COALESCE(r.s,0)::bigint received, i.s-COALESCE(r.s,0) gap, GREATEST(i.d, COALESCE(r.d,i.d)) d
    FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id
    JOIN LATERAL (SELECT SUM(k.amount_cents)::bigint s, MAX(f.invoice_date) d FROM store_invoice_parts k JOIN store_purchase_invoices f ON f.id=k.invoice_id WHERE f.order_id=o.id AND f.cancelled_at IS NULL AND k.destination='store') i ON i.s IS NOT NULL
    LEFT JOIN LATERAL (SELECT SUM(l.cost_cents)::bigint s, MAX(x.reception_date) d FROM store_receptions x JOIN store_reception_lines l ON l.reception_id=x.id JOIN store_variants v ON v.id=l.variant_id AND v.space='store' WHERE x.order_id=o.id AND x.status='validee') r ON TRUE
    WHERE o.club_id=$1 AND o.status='receptionnee' AND NOT EXISTS (SELECT 1 FROM store_order_commitments k WHERE k.order_id=o.id AND k.destination='store') ORDER BY o.id`, [clubId]);
  return rows.filter((r) => Number(r.gap) !== 0 && (!from || r.d >= from) && (!to || r.d <= to)).map((r) => ({ ...r, gap: Number(r.gap) }));
}
export async function purchasesSum(f: Filter) {
  const p: any[] = [f.clubId]; const w = where({ ...f, sellerId: null }, p, 'm.move_date');
  const m = (await one<any>(`SELECT COALESCE(SUM(m.value_cents+m.adjust_cents) FILTER (WHERE m.type IN ('reception','achat')),0)::bigint received, COALESCE(SUM(m.value_cents) FILTER (WHERE m.type='retour_fournisseur'),0)::bigint returned FROM store_moves m JOIN store_products p ON p.id=m.product_id WHERE m.club_id=$1${inSpace('m.variant_id', f.space)}${w}`, p))!;
  const i = isFiltered(f) ? null : (await one<any>(`SELECT COALESCE(SUM(k.amount_cents),0)::bigint s FROM store_invoice_parts k JOIN store_purchase_invoices f ON f.id=k.invoice_id WHERE f.club_id=$1 AND ${f.space === 'tous' ? 'TRUE' : f.space === 'equipements' ? `k.destination<>'store'` : `k.destination='${f.space ?? 'store'}'`} AND f.cancelled_at IS NULL AND ($2::date IS NULL OR f.invoice_date>=$2) AND ($3::date IS NULL OR f.invoice_date<=$3)`, [f.clubId, f.from ?? null, f.to ?? null]))!.s as number;
  return { received_cents: m.received + m.returned, invoiced_cents: i };
}

// ------------------------------------------------------------ Compte de résultat du Store
/** Autres charges : dépenses facturées du département Store, hors achats de marchandises (déjà comptés dans le coût des ventes). */
export async function otherCharges(clubId: number, from?: string | null, to?: string | null) {
  return q<{ name: string; cents: number; n: number }>(`SELECT c.name, SUM(e.invoiced_cents)::bigint cents, COUNT(*)::int n FROM expenses e JOIN store_settings st ON st.club_id=e.club_id JOIN categories c ON c.id=e.category_id
    WHERE e.club_id=$1 AND NOT e.cancelled AND e.department_id=st.department_id AND e.category_id<>st.purchase_category_id AND e.data_origin<>'store' AND e.invoiced_cents IS NOT NULL
      AND ($2::date IS NULL OR e.invoice_date>=$2) AND ($3::date IS NULL OR e.invoice_date<=$3) GROUP BY c.name ORDER BY 2 DESC`, [clubId, from ?? null, to ?? null]);
}
export async function profitability(f: Filter) {
  const s = (await figures(f))[0]; const filtered = isFiltered(f);
  const p: any[] = [f.clubId]; const w = where({ ...f, sellerId: null }, p, 'f.d');
  // les pertes, dons et écarts ne se rattachent pas à un vendeur
  const loss = f.sellerId ? [] : await q<any>(`WITH f AS (${LOSSES}) SELECT f.kind, SUM(f.cost)::bigint cost, SUM(f.qty)::int qty FROM f JOIN store_products p ON p.id=f.product_id WHERE TRUE${w} GROUP BY f.kind`, p);
  const of = (...k: string[]) => loss.filter((l) => k.includes(l.kind)).reduce((a, l) => a + l.cost, 0);
  const losses = { defectueux: of('defectueux'), perte: of('perte'), retours_non_revendables: of('retour_non_revendable'), reintegrations: -of('reintegration') };
  const losses_cents = losses.defectueux + losses.perte + losses.retours_non_revendables - losses.reintegrations;
  const gifts_cents = of('don', 'echantillon'); const inventory_gap_cents = -of('inventaire_plus', 'inventaire_moins');
  const variances = filtered ? [] : await purchaseVariances(f.clubId, f.from, f.to); const purchase_gap_cents = variances.reduce((a, v) => a + v.gap, 0);
  const commercial_cents = s.margin_cents - losses_cents - gifts_cents + inventory_gap_cents - purchase_gap_cents;
  const others = filtered ? null : await otherCharges(f.clubId, f.from, f.to); const others_cents = others ? others.reduce((a, o) => a + o.cents, 0) : null;
  const count = await salesCount(f);
  return {
    ...s, sales_count: count.count, basket_cents: count.basket_cents, losses, losses_cents, gifts: { dons: of('don'), echantillons: of('echantillon') }, gifts_cents, inventory_gap_cents, purchase_gap_cents, variances,
    commercial_cents, other_charges: others, other_charges_cents: others_cents, net_result_cents: others_cents == null ? null : commercial_cents - others_cents, purchases: await purchasesSum(f), filtered,
  };
}
/** Variation du stock sur la période et contrôle : ventes, achats et stock doivent s'équilibrer au centime près. */
export async function stockBridge(f: Filter & { from: string; to: string }) {
  const g = { ...f, sellerId: null }; const before = addDays(f.from, -1);
  const [opening, closing, qOpen, qClose, moves] = await Promise.all([stockAt(g, before), stockAt(g, f.to), quarantineAt(g, before), quarantineAt(g, f.to), movesByType(g)]);
  return { opening, closing, quarantine_opening: qOpen, quarantine_closing: qClose, moves };
}

// ------------------------------------------------------------ État du stock par variante et par produit
export interface StockVariant {
  variant_id: number; product_id: number; destination: Destination; main_space: Destination; sku: string; name: string; category_id: number; category: string; subcategory: string | null; supplier_id: number | null; supplier: string | null; size_id: number | null; size: string | null; color: string; model: string; variant_label: string; label: string;
  barcode: string | null; product_barcode: string | null; active: boolean; sellable: boolean; qty: number; value_cents: number; unit_cost_cents: number | null; price_cents: number; min_stock: number | null; max_stock: number | null; product_min: number | null; product_max: number | null;
  reserved: number; available: number; on_order: number; quarantine: number; used: boolean; last_move_at: string | null; state: StockState; photo_id: number | null; purchase_price_cents: number | null; last_cost_cents: number | null;
}
/** Un des quatre espaces, les trois espaces d'équipement sportif, ou le stock consolidé du club. */
export type StockScope = Destination | 'equipements' | 'tous';
const ACTIVE_PO = `('brouillon','en_attente','validee','commandee','partielle')`;
export async function stockVariants(clubId: number, near: number, opts: { productId?: number; categoryId?: number | null; all?: boolean; scope?: StockScope } = {}): Promise<StockVariant[]> {
  const p: any[] = [clubId]; let w = ` AND ${spaceSql(opts.scope)}`;
  if (opts.productId) { p.push(opts.productId); w += ` AND v.product_id=$${p.length}`; }
  if (opts.categoryId) { p.push(opts.categoryId); w += ` AND (p.category_id=$${p.length} OR p.subcategory_id=$${p.length})`; }
  if (!opts.all) w += ' AND ((p.deleted_at IS NULL AND p.archived_at IS NULL) OR v.stock_qty<>0)';
  const rows = await q<any>(`SELECT v.id variant_id, v.product_id, v.space destination, p.destination main_space, p.sku, p.name, p.category_id, k.name category, sk.name subcategory, p.supplier_id, t.name supplier, v.size_id, z.label size, z.sort size_sort, v.color, v.model, ${VLABEL} variant_label, v.barcode, p.barcode product_barcode, v.active,
      (v.active AND p.status='actif' AND p.archived_at IS NULL AND p.deleted_at IS NULL) sellable, v.stock_qty qty, v.stock_value_cents value_cents, v.last_cost_cents, p.purchase_price_cents, COALESCE(v.sale_price_cents,p.sale_price_cents) price_cents,
      v.min_stock, v.max_stock, (CASE WHEN v.space=p.destination THEN p.min_stock END) product_min, (CASE WHEN v.space=p.destination THEN p.max_stock END) product_max, p.photo_id, COALESCE(rs.n,0)::int reserved, COALESCE(po.n,0)::int + COALESCE(dp.n,0)::int on_order, COALESCE(rt.n,0)::int quarantine, mv.at last_move_at, mv.at IS NOT NULL used
    FROM store_variants v JOIN store_products p ON p.id=v.product_id JOIN store_categories k ON k.id=p.category_id LEFT JOIN store_categories sk ON sk.id=p.subcategory_id LEFT JOIN store_sizes z ON z.id=v.size_id
    LEFT JOIN store_suppliers s ON s.id=p.supplier_id LEFT JOIN third_parties t ON t.id=s.third_party_id
    LEFT JOIN (SELECT l.variant_id, SUM(l.qty) n FROM store_order_lines l JOIN store_orders o ON o.id=l.order_id WHERE o.club_id=$1 AND o.status IN ('confirmee','prete') GROUP BY 1) rs ON rs.variant_id=v.id
    LEFT JOIN (SELECT l.variant_id, SUM(GREATEST(0, l.qty-COALESCE(a.n,0))) n FROM store_purchase_order_lines l JOIN store_purchase_orders o ON o.id=l.order_id
      LEFT JOIN (SELECT rl.order_line_id, SUM(rl.qty_received-rl.qty_refused) n FROM store_reception_lines rl JOIN store_receptions r ON r.id=rl.reception_id WHERE r.club_id=$1 AND r.status='validee' GROUP BY 1) a ON a.order_line_id=l.id
      WHERE o.club_id=$1 AND o.status IN ${ACTIVE_PO} GROUP BY 1) po ON po.variant_id=v.id
    LEFT JOIN (SELECT rl.variant_id, SUM(rl.qty_received) n FROM store_reception_lines rl JOIN store_receptions r ON r.id=rl.reception_id WHERE r.club_id=$1 AND r.kind='achat_direct' AND r.status='en_controle' GROUP BY 1) dp ON dp.variant_id=v.id
    LEFT JOIN (SELECT l.variant_id, SUM(l.qty) n FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id WHERE t.club_id=$1 AND l.final_state IS NULL GROUP BY 1) rt ON rt.variant_id=v.id
    LEFT JOIN (SELECT variant_id, MAX(moved_at) at FROM store_moves WHERE club_id=$1 GROUP BY 1) mv ON mv.variant_id=v.id
    WHERE v.club_id=$1${w} ORDER BY k.sort, k.name, p.name, v.product_id, v.space, z.sort NULLS FIRST, z.label, v.color, v.model, v.id`, p);
  return rows.map((r) => ({ ...r, label: withLabel(r.name, r.variant_label), available: Math.max(0, r.qty - r.reserved), unit_cost_cents: r.qty !== 0 ? Math.round(r.value_cents / r.qty) : r.last_cost_cents ?? r.purchase_price_cents ?? null, state: stockState(r.qty, r.min_stock, near) }));
}
export interface StockProduct { product_id: number; destination: Destination; sku: string; name: string; category: string; supplier_id: number | null; supplier: string | null; qty: number; available: number; reserved: number; on_order: number; value_cents: number; min_stock: number | null; max_stock: number | null; state: StockState; used: boolean; sellable: boolean; variants: StockVariant[] }
/** Regroupement par produit et par espace. Les seuils de la fiche valent pour l'espace principal du produit, toutes tailles confondues. */
export function byProduct(rows: StockVariant[], near: number): StockProduct[] {
  const map = new Map<string, StockVariant[]>(); for (const r of rows) { const k = `${r.product_id}|${r.destination}`; map.set(k, [...(map.get(k) ?? []), r]); }
  const sum = (l: StockVariant[], k: 'qty' | 'available' | 'reserved' | 'on_order' | 'value_cents') => l.reduce((a, v) => a + v[k], 0);
  return [...map.values()].map((l) => {
    const v = l[0]; const qty = sum(l, 'qty'); const neg = l.some((y) => y.qty < 0);
    return { product_id: v.product_id, destination: v.destination, sku: v.sku, name: v.name, category: v.category, supplier_id: v.supplier_id, supplier: v.supplier, qty, available: sum(l, 'available'), reserved: sum(l, 'reserved'), on_order: sum(l, 'on_order'), value_cents: sum(l, 'value_cents'),
      min_stock: v.product_min, max_stock: v.product_max, state: neg ? 'negatif' : stockState(qty, v.product_min, near), used: l.some((y) => y.used), sellable: l.some((y) => y.sellable), variants: l };
  });
}

// ------------------------------------------------------------ Réapprovisionnement
export interface ReplenishRow { variant_id: number; product_id: number; destination: Destination; sku: string; name: string; variant_label: string; label: string; supplier_id: number | null; supplier: string | null; qty: number; reserved: number; on_order: number; threshold: string; state: StockState; suggested: number; unit_cost_cents: number | null; never: boolean }
/**
 * Produits à réapprovisionner : variante épuisée, au seuil ou proche du seuil (seuil propre à la variante, sinon seuil du produit).
 * Quantité conseillée : jusqu'au stock maximum (à défaut deux fois le minimum), moins ce qui est déjà commandé, répartie vers les tailles les plus basses.
 */
export function replenishment(products: StockProduct[], near: number): ReplenishRow[] {
  const out: ReplenishRow[] = [];
  for (const p of products) {
    if (!p.sellable) continue;
    const list = p.variants.filter((v) => v.sellable);
    const add = list.map((v) => (v.state !== 'ok' ? suggestedQty(v.qty, v.min_stock, v.max_stock, v.on_order) : 0));
    const low = p.min_stock != null && p.min_stock > 0 && p.qty <= nearLimit(p.min_stock, near);
    if (low || p.qty <= 0) {
      const need = suggestedQty(p.qty, p.min_stock, p.max_stock, p.on_order) - add.reduce((a, b) => a + b, 0);
      if (need > 0) levelFill(list.map((v, i) => v.qty + v.on_order + add[i]), need).forEach((n, i) => { add[i] += n; });
    }
    // taille épuisée alors que le produit, toutes tailles confondues, est encore suffisant : part égale du maximum, sans le dépasser
    const target = p.max_stock ?? (p.min_stock ? 2 * p.min_stock : null);
    if (target) list.forEach((v, i) => {
      if (add[i] || v.min_stock != null || v.qty + v.on_order > 0) return;
      const room = target - p.qty - p.on_order - add.reduce((a, b) => a + b, 0);
      add[i] = Math.max(0, Math.min(Math.ceil(target / list.length), room));
    });
    list.forEach((v, i) => {
      if (v.state === 'ok' && !add[i]) return;
      const state = v.state !== 'ok' ? v.state : p.state;
      out.push({ variant_id: v.variant_id, product_id: p.product_id, destination: p.destination, sku: p.sku, name: p.name, variant_label: v.variant_label, label: v.label, supplier_id: p.supplier_id, supplier: p.supplier, qty: v.qty, reserved: v.reserved, on_order: v.on_order,
        threshold: v.min_stock != null ? `${v.min_stock} (variante)` : p.min_stock != null ? `${p.min_stock} (produit : ${p.qty} en stock)` : '—', state, suggested: add[i], unit_cost_cents: v.purchase_price_cents ?? v.unit_cost_cents, never: !v.used });
    });
  }
  return out;
}

/** Commandes dont au moins un article non reçu a dépassé son délai (délai de la ligne, sinon de la commande ; à défaut `days` jours après l'envoi). */
export async function lateOrders(clubId: number, today: string, days = 30) {
  return q<{ id: number; number: string; status: string; supplier: string; ordered_on: string; expected: string | null; units: number }>(`SELECT o.id, o.number, o.status, t.name supplier, o.ordered_on, MIN(COALESCE(l.expected_date, o.expected_date)) expected, SUM(l.qty-COALESCE(a.n,0))::int units
    FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id JOIN store_purchase_order_lines l ON l.order_id=o.id
    LEFT JOIN LATERAL (SELECT SUM(y.qty_received-y.qty_refused) n FROM store_reception_lines y JOIN store_receptions r ON r.id=y.reception_id WHERE y.order_line_id=l.id AND r.status='validee') a ON TRUE
    WHERE o.club_id=$1 AND o.status IN ('commandee','partielle') AND l.qty > COALESCE(a.n,0) AND COALESCE(l.expected_date, o.expected_date, o.ordered_on + $3::int) < $2::date GROUP BY o.id, t.name ORDER BY o.id`, [clubId, today, days]);
}

// ------------------------------------------------------------ Tableau de bord
export async function dashboard(f: Filter & { from: string; to: string }, near: number, money: boolean) {
  const today = todayCasablanca(); const clubId = f.clubId;
  const variants = await stockVariants(clubId, near, { productId: f.productId ?? undefined, categoryId: f.categoryId }); const products = byProduct(variants, near); const live = products.filter((p) => p.sellable);
  const pending = (await one<any>(`SELECT COUNT(*) FILTER (WHERE status='en_attente')::int to_validate, COUNT(*) FILTER (WHERE status='validee')::int to_place, COUNT(*) FILTER (WHERE status IN ('commandee','partielle'))::int awaiting,
      COUNT(*) FILTER (WHERE id = ANY($2::int[]))::int late FROM store_purchase_orders WHERE club_id=$1`, [clubId, (await lateOrders(clubId, today)).filter((o) => o.expected).map((o) => o.id)]))!;
  const todo = (await one<any>(`SELECT (SELECT COUNT(*) FROM store_receptions WHERE club_id=$1 AND status='en_controle')::int receptions, (SELECT COUNT(*) FROM store_orders WHERE club_id=$1 AND status='en_attente')::int orders_new,
      (SELECT COUNT(*) FROM store_orders WHERE club_id=$1 AND status IN ('confirmee','prete'))::int orders_ready, (SELECT COUNT(*) FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id WHERE t.club_id=$1 AND l.final_state IS NULL)::int returns_to_check,
      (SELECT COUNT(*) FROM store_inventories WHERE club_id=$1 AND status='a_valider')::int inventories`, [clubId]))!;
  const stock = {
    references: live.length, variants: live.reduce((a, p) => a + p.variants.filter((v) => v.sellable).length, 0), units: variants.reduce((a, v) => a + v.qty, 0),
    out_products: live.filter((p) => p.qty <= 0).length, out_variants: live.reduce((a, p) => a + p.variants.filter((v) => v.sellable && v.qty <= 0).length, 0),
    below_min: live.filter((p) => p.state === 'sous_seuil' || p.variants.some((v) => v.sellable && v.state === 'sous_seuil')).length,
    near_min: live.filter((p) => p.state !== 'sous_seuil' && !p.variants.some((v) => v.sellable && v.state === 'sous_seuil') && (p.state === 'approche' || p.variants.some((v) => v.sellable && v.state === 'approche'))).length,
    negative: products.filter((p) => p.state === 'negatif').length,
  };
  const base = { period: { from: f.from, to: f.to }, stock, purchase_orders: pending, todo, low: replenishment(products, near).sort((a, b) => a.qty - b.qty).slice(0, 8) };
  const cur = (await figures(f))[0]; const count = await salesCount(f); const ranking = await productRanking(f, products);
  const to_pay = money ? await ordersToPay(pool, clubId) : 0; Object.assign(todo, { to_pay });
  // sans droit sur les finances du Store : quantités seulement
  if (!money) return { ...base, sales: { count: count.count, units: cur.units }, top: ranking.top.map(({ sku, name, units }) => ({ sku, name, units })), flop: ranking.flop.map(({ sku, name, units }) => ({ sku, name, units })) };
  const prev = previousPeriod(f); const pf = (await figures({ ...f, ...prev }))[0]; const pc = await salesCount({ ...f, ...prev });
  const [series, categories, sellers, quarantine, pnl] = await Promise.all([monthly(f, f.to < today ? f.to : today), figures(f, 'category'), figures(f, 'seller'), quarantineAt(f, null), profitability(f)]);
  return {
    ...base, sales: { ...cur, count: count.count, basket_cents: count.basket_cents }, previous: { ...prev, net: pf.net, margin_cents: pf.margin_cents, count: pc.count, basket_cents: pc.basket_cents, has_data: pc.count > 0 || pf.returns > 0 },
    stock_value_cents: variants.reduce((a, v) => a + v.value_cents, 0), quarantine, result: { commercial_cents: pnl.commercial_cents, net_result_cents: pnl.net_result_cents }, series,
    categories: categories.sort((a, b) => b.net - a.net), sellers: sellers.filter((s) => s.key != null).sort((a, b) => b.net - a.net), ...ranking,
  };
}
/** Douze mois se terminant à la date donnée : ventes, marge et valeur du stock en fin de mois (registre des mouvements). */
export async function monthly(f: Filter, until: string, n = 12) {
  const months: string[] = []; for (let m = monthStart(until); months.length < n; m = monthStart(addDays(m, -1))) months.unshift(m);
  const range = { ...f, from: months[0], to: monthEnd(until) };
  const fig = new Map((await figures(range, 'month')).map((r) => [r.key, r]));
  const p: any[] = [f.clubId]; const w = where({ ...f, from: null, to: null, sellerId: null }, p, '');
  const mv = await q<any>(`SELECT to_char(date_trunc('month', m.move_date),'YYYY-MM-DD') mo, SUM(m.qty)::int qty, SUM(m.value_cents)::bigint AS value FROM store_moves m JOIN store_products p ON p.id=m.product_id WHERE m.club_id=$1${inSpace('m.variant_id', f.space)}${w} GROUP BY 1 ORDER BY 1`, p);
  const first = mv[0]?.mo ?? null;
  return months.map((m) => {
    const s = fig.get(m); const started = first != null && m >= first;   // avant le premier mouvement : pas de donnée, et non zéro
    const upto = mv.filter((x) => x.mo <= m);
    return { month: m, net: started ? s?.net ?? 0 : null, cogs: started ? s?.cogs ?? 0 : null, margin: started ? s?.margin_cents ?? 0 : null, units: started ? s?.units ?? 0 : null, stock_value: started ? upto.reduce((a, x) => a + x.value, 0) : null, stock_units: started ? upto.reduce((a, x) => a + x.qty, 0) : null };
  });
}
/** Produits les plus et les moins vendus (unités nettes des retours) ; les produits en vente sans aucune vente sont compris. */
export async function productRanking(f: Filter, products: StockProduct[], n = 10) {
  const sold = await figures(f, 'product'); const seen = new Set(sold.map((s) => s.key));
  const rows = sold.map((s) => ({ product_id: s.key as number, sku: s.sku!, name: s.name!, units: s.units, net: s.net, margin_cents: s.margin_cents, on_sales_pct: s.on_sales_pct }));
  const none = products.filter((p) => p.sellable && p.used && !seen.has(p.product_id)).map((p) => ({ product_id: p.product_id, sku: p.sku, name: p.name, units: 0, net: 0, margin_cents: 0, on_sales_pct: null as number | null }));
  const live = new Set(products.filter((p) => p.sellable).map((p) => p.product_id));
  return { top: rows.filter((r) => r.units > 0).sort((a, b) => b.units - a.units || b.net - a.net).slice(0, n), flop: [...rows.filter((r) => live.has(r.product_id)), ...none].sort((a, b) => a.units - b.units || a.net - b.net || a.name.localeCompare(b.name, 'fr')).slice(0, n) };
}

// ------------------------------------------------------------ Fournisseurs
export async function supplierStats(clubId: number, from?: string | null, to?: string | null) {
  const rows = await q<any>(`SELECT s.id, t.name, s.status, s.lead_days,
      (SELECT COUNT(*) FROM store_purchase_orders o WHERE o.supplier_id=s.id AND o.ordered_on IS NOT NULL AND o.status<>'annulee' AND ($2::date IS NULL OR o.ordered_on>=$2) AND ($3::date IS NULL OR o.ordered_on<=$3))::int orders,
      (SELECT COUNT(*) FROM store_receptions r WHERE r.supplier_id=s.id AND r.kind='achat_direct' AND r.status='validee' AND ($2::date IS NULL OR r.reception_date>=$2) AND ($3::date IS NULL OR r.reception_date<=$3))::int direct,
      (SELECT COALESCE(SUM(l.cost_cents),0) FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id WHERE r.supplier_id=s.id AND r.status='validee' AND ($2::date IS NULL OR r.reception_date>=$2) AND ($3::date IS NULL OR r.reception_date<=$3))::bigint received_cents,
      (SELECT COALESCE(SUM(l.qty_received-l.qty_refused),0) FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id WHERE r.supplier_id=s.id AND r.status='validee' AND ($2::date IS NULL OR r.reception_date>=$2) AND ($3::date IS NULL OR r.reception_date<=$3))::int units,
      (SELECT COALESCE(SUM(l.qty_refused),0) FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id WHERE r.supplier_id=s.id AND r.status='validee' AND ($2::date IS NULL OR r.reception_date>=$2) AND ($3::date IS NULL OR r.reception_date<=$3))::int refused,
      (SELECT COALESCE(SUM(f.amount_cents),0) FROM store_purchase_invoices f WHERE f.supplier_id=s.id AND f.cancelled_at IS NULL AND ($2::date IS NULL OR f.invoice_date>=$2) AND ($3::date IS NULL OR f.invoice_date<=$3))::bigint invoiced_cents,
      (SELECT COALESCE(SUM(f.amount_cents - COALESCE((SELECT SUM(p.amount_cents) FROM store_invoice_parts k JOIN expense_payments p ON p.expense_id=k.expense_id WHERE k.invoice_id=f.id),0)),0) FROM store_purchase_invoices f WHERE f.supplier_id=s.id AND f.cancelled_at IS NULL)::bigint due_cents,
      (SELECT MAX(d) FROM (SELECT o.ordered_on d FROM store_purchase_orders o WHERE o.supplier_id=s.id AND o.status<>'annulee' UNION ALL SELECT r.reception_date FROM store_receptions r WHERE r.supplier_id=s.id AND r.status='validee') z) last_date,
      (SELECT AVG(x.days) FROM (SELECT MIN(r.reception_date)-o.ordered_on days FROM store_purchase_orders o JOIN store_receptions r ON r.order_id=o.id AND r.status='validee' WHERE o.supplier_id=s.id AND ($2::date IS NULL OR o.ordered_on>=$2) AND ($3::date IS NULL OR o.ordered_on<=$3) GROUP BY o.id) x) lead_real
    FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1`, [clubId, from ?? null, to ?? null]);
  const total = rows.reduce((a, r) => a + r.received_cents, 0);
  return rows.map((r) => ({ ...r, lead_real: r.lead_real == null ? null : round2(Number(r.lead_real)), share_pct: total ? round2((r.received_cents / total) * 100) : null })).sort((a, b) => b.received_cents - a.received_cents || a.name.localeCompare(b.name, 'fr'));
}

// ------------------------------------------------------------ Rapprochement avec le contrôle de gestion
export async function reconciliation(clubId: number, from: string, to: string) {
  const P = [clubId, from, to]; const s = (await figures({ clubId, from, to }))[0];
  const fin = (await one<any>(`SELECT COALESCE(SUM(r.due_cents),0)::bigint s, COALESCE(SUM(r.due_cents) FILTER (WHERE r.due_cents<0),0)::bigint neg FROM revenues r WHERE r.club_id=$1 AND r.data_origin='store' AND NOT r.cancelled AND r.op_date BETWEEN $2 AND $3`, P))!;
  const mismatches = await q<any>(`SELECT 'Vente' kind, s.number, s.sale_date d, (CASE WHEN s.status='validee' THEN s.net_cents ELSE 0 END)::bigint store_cents, (CASE WHEN r.cancelled THEN 0 ELSE r.due_cents END)::bigint finance_cents FROM store_sales s JOIN revenues r ON r.id=s.revenue_id
      WHERE s.club_id=$1 AND (s.sale_date BETWEEN $2 AND $3 OR r.op_date BETWEEN $2 AND $3) AND ((CASE WHEN s.status='validee' THEN s.net_cents ELSE 0 END)<>(CASE WHEN r.cancelled THEN 0 ELSE r.due_cents END) OR r.op_date<>s.sale_date)
    UNION ALL SELECT 'Retour', t.number, t.return_date, -t.amount_cents, (CASE WHEN r.cancelled THEN 0 ELSE r.due_cents END)::bigint FROM store_returns t JOIN revenues r ON r.id=t.revenue_id
      WHERE t.club_id=$1 AND (t.return_date BETWEEN $2 AND $3 OR r.op_date BETWEEN $2 AND $3) AND (-t.amount_cents<>(CASE WHEN r.cancelled THEN 0 ELSE r.due_cents END) OR r.op_date<>t.return_date) ORDER BY 3, 2`, P);
  const methods = await q<any>(`SELECT x.method_label AS method, SUM(x.paid)::bigint paid_cents, SUM(x.refunded)::bigint refunded_cents, SUM(x.paid-x.refunded)::bigint net_cents, SUM(x.n)::int n FROM (
      SELECT method_label, amount_cents paid, 0::bigint refunded, 1 n FROM store_sale_payments WHERE club_id=$1 AND kind='paiement' AND cancelled_at IS NULL AND paid_on BETWEEN $2 AND $3
      UNION ALL SELECT method_label, 0, amount_cents, 1 FROM store_refunds WHERE club_id=$1 AND paid_on BETWEEN $2 AND $3) x GROUP BY 1 ORDER BY 4 DESC`, P);
  const accounts = await q<any>(`SELECT a.id, a.name, a.type, SUM(rr.amount_cents)::bigint received_cents, COALESCE(SUM(rr.amount_cents) FILTER (WHERE m.id IS NOT NULL),0)::bigint reconciled_cents, COUNT(*) FILTER (WHERE m.id IS NULL)::int open
    FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id JOIN bank_accounts a ON a.id=rr.account_id LEFT JOIN bank_movements m ON m.receipt_id=rr.id
    WHERE r.club_id=$1 AND r.data_origin='store' AND NOT r.cancelled AND rr.kind<>'compensation' AND rr.receipt_date BETWEEN $2 AND $3 GROUP BY a.id, a.name, a.type ORDER BY a.type DESC, a.name`, P);
  const receivables = await q<any>(`SELECT s.id, s.number, s.sale_date, s.due_date, k.code customer_code, k.last_name, k.first_name, s.net_cents, x.paid paid_cents, s.net_cents-x.paid rest_cents FROM store_sales s LEFT JOIN store_customers k ON k.id=s.customer_id
    JOIN LATERAL (SELECT COALESCE(SUM(amount_cents),0)::bigint paid FROM revenue_receipts WHERE revenue_id=s.revenue_id) x ON TRUE WHERE s.club_id=$1 AND s.status='validee' AND x.paid<s.net_cents ORDER BY s.due_date, s.id`, [clubId]);
  const credits = await q<any>(`SELECT n.id, n.number, n.issued_on, n.amount_cents, n.used_cents, n.amount_cents-n.used_cents rest_cents, k.code customer_code FROM store_credit_notes n LEFT JOIN store_customers k ON k.id=n.customer_id WHERE n.club_id=$1 AND n.used_cents<n.amount_cents ORDER BY n.issued_on, n.id`, [clubId]);
  const inv = (await one<any>(`SELECT COALESCE(SUM(f.amount_cents),0)::bigint s FROM store_purchase_invoices f WHERE f.club_id=$1 AND f.cancelled_at IS NULL AND f.invoice_date BETWEEN $2 AND $3`, P))!;
  const finBuy = (await one<any>(`SELECT COALESCE(SUM(e.invoiced_cents),0)::bigint s FROM expenses e WHERE e.club_id=$1 AND e.data_origin='store' AND NOT e.cancelled AND e.invoice_date BETWEEN $2 AND $3`, P))!;
  const unbilled = await q<any>(`SELECT o.id, o.number, t.name supplier, COALESCE(r.s,0)::bigint received_cents, COALESCE(i.s,0)::bigint invoiced_cents FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id
    LEFT JOIN LATERAL (SELECT SUM(l.cost_cents)::bigint s FROM store_receptions x JOIN store_reception_lines l ON l.reception_id=x.id WHERE x.order_id=o.id AND x.status='validee') r ON TRUE
    LEFT JOIN LATERAL (SELECT SUM(amount_cents)::bigint s FROM store_purchase_invoices WHERE order_id=o.id AND cancelled_at IS NULL) i ON TRUE
    WHERE o.club_id=$1 AND o.status<>'annulee' AND o.ordered_on IS NOT NULL AND (EXISTS (SELECT 1 FROM store_order_commitments k WHERE k.order_id=o.id) OR COALESCE(r.s,0)<>COALESCE(i.s,0)) AND NOT EXISTS (SELECT 1 FROM store_po_history h WHERE h.order_id=o.id AND h.finance<>'creer') ORDER BY o.id`, [clubId]);
  const stock = (await one<any>(`SELECT (SELECT COALESCE(SUM(stock_value_cents),0) FROM store_variants WHERE club_id=$1)::bigint variants_cents, (SELECT COALESCE(SUM(value_cents),0) FROM store_moves WHERE club_id=$1)::bigint ledger_cents,
      (SELECT COALESCE(SUM(stock_qty),0) FROM store_variants WHERE club_id=$1)::int variants_qty, (SELECT COALESCE(SUM(qty),0) FROM store_moves WHERE club_id=$1)::int ledger_qty`, [clubId]))!;
  // saisies manuelles qui feraient double emploi avec le Store
  const manual = await q<any>(`SELECT 'Recette' kind, r.reference, r.op_date d, c.name category, r.due_cents cents FROM revenues r JOIN store_settings st ON st.club_id=r.club_id JOIN categories c ON c.id=r.category_id
      WHERE r.club_id=$1 AND NOT r.cancelled AND r.data_origin<>'store' AND r.due_cents IS NOT NULL AND (r.category_id=st.revenue_category_id OR r.department_id=st.department_id) AND r.op_date BETWEEN GREATEST($2::date, st.created_at::date) AND $3
    UNION ALL SELECT 'Dépense', e.reference, e.invoice_date, c.name, e.invoiced_cents FROM expenses e JOIN store_settings st ON st.club_id=e.club_id JOIN categories c ON c.id=e.category_id
      WHERE e.club_id=$1 AND NOT e.cancelled AND e.data_origin<>'store' AND NOT EXISTS (SELECT 1 FROM store_po_history h WHERE h.expense_id=e.id) AND e.invoiced_cents IS NOT NULL AND e.category_id=st.purchase_category_id AND e.invoice_date BETWEEN GREATEST($2::date, st.created_at::date) AND $3 ORDER BY 3, 2`, P);
  const receiptsNet = accounts.reduce((a, x) => a + x.received_cents, 0); const paymentsNet = methods.reduce((a, m) => a + m.net_cents, 0);
  return {
    from, to, sales: { gross: s.gross, discount: s.discount, returns: s.returns, store_net: s.net, finance_net: fin.s, gap: s.net - fin.s, mismatches }, cash: { methods, accounts, store_net: paymentsNet, finance_net: receiptsNet, gap: paymentsNet - receiptsNet },
    receivables, credits, purchases: { store_invoiced: inv.s, finance_invoiced: finBuy.s, gap: inv.s - finBuy.s, unbilled }, stock: { ...stock, gap_cents: stock.variants_cents - stock.ledger_cents, gap_qty: stock.variants_qty - stock.ledger_qty }, manual,
    balanced: s.net === fin.s && paymentsNet === receiptsNet && inv.s === finBuy.s && !mismatches.length && stock.variants_cents === stock.ledger_cents && stock.variants_qty === stock.ledger_qty,
  };
}
