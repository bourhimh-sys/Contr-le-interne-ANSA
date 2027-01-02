// Store : rapports. Chaque rapport est décrit une seule fois (indicateurs, tableaux, notes) puis rendu à l'écran, en PDF ou en Excel :
// les trois versions portent donc exactement les mêmes chiffres. Les colonnes de coût et de marge (cost) sont retirées aux
// utilisateurs qui n'ont pas accès aux finances du Store.
import ExcelJS from 'exceljs';
import { pool, q } from '../db/index.js';
import { HttpError } from './http.js';
import { createPdf, type Brand, type Pdf } from './pdf.js';
import { todayCasablanca } from './kpi-core.js';
import { CONDITIONS, DESTINATIONS, INVENTORY_STATUS, MOVE_TYPES, moveLabel, PO_STATUS, RETURN_MOTIVES, SETTLEMENTS, STOCK_STATES, VALUATION_LABELS, type Valuation } from './store-core.js';
import { byProduct, figures, profitability, reconciliation, replenishment, salesCount, stockBridge, stockVariants, supplierStats, spaceSql, type Filter } from './store-stats.js';
import { dfr, VLABEL, withLabel } from './store.js';
import { holders, issueLines } from './store-equipment.js';

export type ColType = 'text' | 'int' | 'money' | 'pct' | 'date';
export interface RCol { k: string; h: string; w: number; t?: ColType; cost?: boolean }
export interface RSection { title: string; cols: RCol[]; rows: any[]; total?: any; empty?: string; note?: string; cost?: boolean }
export interface Report { key: string; title: string; subtitle: string; cards: { label: string; value: string }[]; sections: RSection[]; notes: string[] }
export interface ReportCtx { clubId: number; from: string; to: string; filter: Filter; filterLabel: string; near: number; valuation: Valuation; money: boolean; asOf?: string | null; inventoryId?: number | null }

const nf = (d: number) => new Intl.NumberFormat('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: 2 });
const sp = (s: string) => s.replace(/[\u202f\u00a0]/g, ' ');
export const fmtMoney = (c: number | null | undefined) => (c == null ? '—' : sp(nf(2).format(c / 100)) + ' MAD');
const fmtNum = (n: number | null | undefined) => (n == null ? '—' : sp(nf(0).format(n)));
const fmtPct = (n: number | null | undefined) => (n == null ? 'Non calculable' : sp(nf(0).format(n)) + ' %');
const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
const totals = (rows: any[], keys: string[], label: [string, string]) => ({ [label[0]]: label[1], ...Object.fromEntries(keys.map((k) => [k, sum(rows, k)])) });
const count = (n: number, one: string, many = `${one}s`) => `${fmtNum(n)} ${n > 1 ? many : one}`;
const card = (label: string, value: string) => ({ label, value });
const time = `to_char(%s AT TIME ZONE 'Africa/Casablanca','HH24:MI')`;

interface Def { key: string; label: string; description: string; period: boolean; perms: string[]; filters?: ('product' | 'category' | 'seller' | 'supplier')[]; build: (c: ReportCtx) => Promise<Omit<Report, 'key' | 'title' | 'subtitle'>> }
const FIN = ['store.finance.read'];
export const STORE_REPORTS: Def[] = [
  {
    key: 'stock', label: 'État actuel du stock', description: 'Quantités par produit, taille et couleur, réservations, seuils, valeur au coût. Possible à une date passée.', period: false, perms: ['store.stock', 'store.manage', 'store.finance.read'], filters: ['category', 'product', 'supplier'],
    async build(c) {
      if (c.asOf && c.asOf < todayCasablanca()) {
        const p: any[] = [c.clubId, c.asOf]; let w = ` AND ${spaceSql(c.filter.space)}`;
        if (c.filter.categoryId) { p.push(c.filter.categoryId); w += ` AND (p.category_id=$${p.length} OR p.subcategory_id=$${p.length})`; } if (c.filter.productId) { p.push(c.filter.productId); w += ` AND p.id=$${p.length}`; } if (c.filter.productIds?.length) { p.push(c.filter.productIds); w += ` AND p.id = ANY($${p.length}::int[])`; } if (c.filter.supplierId) { p.push(c.filter.supplierId); w += ` AND p.supplier_id=$${p.length}`; }
        const rows = (await q<any>(`SELECT p.sku, p.name, ${VLABEL} variant_label, k.name category, SUM(m.qty)::int qty, SUM(m.value_cents)::bigint value_cents FROM store_moves m JOIN store_variants v ON v.id=m.variant_id JOIN store_products p ON p.id=m.product_id JOIN store_categories k ON k.id=p.category_id LEFT JOIN store_sizes z ON z.id=v.size_id
          WHERE m.club_id=$1 AND m.move_date<=$2${w} GROUP BY p.sku, p.name, k.name, k.sort, z.label, z.sort, v.color, v.model, v.id HAVING SUM(m.qty)<>0 OR SUM(m.value_cents)<>0 ORDER BY k.sort, k.name, p.name, z.sort, v.id`, p)).map((r) => ({ ...r, product: withLabel(r.name, r.variant_label), unit: r.qty ? Math.round(r.value_cents / r.qty) : null }));
        return {
          cards: [card('Unités en stock', fmtNum(sum(rows, 'qty'))), ...(c.money ? [card('Valeur du stock', fmtMoney(sum(rows, 'value_cents')))] : [])],
          sections: [{ title: `Stock au ${dfr(c.asOf)}`, cols: [{ k: 'sku', h: 'Référence', w: 12 }, { k: 'product', h: 'Produit', w: 34 }, { k: 'category', h: 'Catégorie', w: 18 }, { k: 'qty', h: 'Quantité', w: 9, t: 'int' }, { k: 'unit', h: 'Coût unitaire', w: 12, t: 'money', cost: true }, { k: 'value_cents', h: 'Valeur', w: 14, t: 'money', cost: true }], rows, total: totals(rows, ['qty', 'value_cents'], ['product', 'Total']), empty: 'Aucun produit en stock à cette date.' }],
          notes: [`${c.money ? `Valeur au coût d’entrée, méthode : ${VALUATION_LABELS[c.valuation]}. ` : ''}Situation reconstituée à partir du registre des mouvements datés au plus tard du ${dfr(c.asOf)}.`],
        };
      }
      const rows = (await stockVariants(c.clubId, c.near, { categoryId: c.filter.categoryId, productId: c.filter.productId ?? undefined, scope: c.filter.space })).filter((r) => (r.sellable || r.qty !== 0) && (!c.filter.supplierId || r.supplier_id === c.filter.supplierId) && (!c.filter.productIds?.length || c.filter.productIds.includes(r.product_id))); const products = byProduct(rows, c.near);
      const cats = new Map<string, any>(); for (const r of rows) { const k = cats.get(r.category) ?? { name: r.category, refs: new Set(), qty: 0, value_cents: 0, sale_cents: 0 }; k.refs.add(r.product_id); k.qty += r.qty; k.value_cents += r.value_cents; k.sale_cents += r.qty * r.price_cents; cats.set(r.category, k); }
      const list = [...cats.values()].map((k) => ({ ...k, refs: k.refs.size }));
      return {
        cards: [card('Références', fmtNum(products.length)), card('Unités en stock', fmtNum(sum(rows, 'qty'))), card('Produits épuisés', fmtNum(products.filter((p) => p.sellable && p.qty <= 0).length)), ...(c.money ? [card('Valeur du stock', fmtMoney(sum(rows, 'value_cents')))] : [])],
        sections: [
          { title: 'Par catégorie', cols: [{ k: 'name', h: 'Catégorie', w: 34 }, { k: 'refs', h: 'Références', w: 12, t: 'int' }, { k: 'qty', h: 'Unités', w: 12, t: 'int' }, { k: 'value_cents', h: 'Valeur au coût', w: 18, t: 'money', cost: true }, { k: 'sale_cents', h: 'Valeur au prix de vente', w: 20, t: 'money' }], rows: list, total: totals(list, ['refs', 'qty', 'value_cents', 'sale_cents'], ['name', 'Total']) },
          { title: 'Détail par variante', cols: [{ k: 'sku', h: 'Référence', w: 11 }, { k: 'label', h: 'Produit', w: 28 }, { k: 'qty', h: 'Stock', w: 7, t: 'int' }, { k: 'reserved', h: 'Réservé', w: 8, t: 'int' }, { k: 'available', h: 'Libre', w: 7, t: 'int' }, { k: 'on_order', h: 'En commande', w: 10, t: 'int' }, { k: 'threshold', h: 'Minimum', w: 9, t: 'int' }, { k: 'state_label', h: 'Situation', w: 15 }, { k: 'unit_cost_cents', h: 'Coût unitaire', w: 11, t: 'money', cost: true }, { k: 'value_cents', h: 'Valeur', w: 13, t: 'money', cost: true }, { k: 'price_cents', h: 'Prix de vente', w: 11, t: 'money' }],
            rows: rows.map((r) => ({ ...r, threshold: r.min_stock ?? r.product_min, state_label: !r.sellable ? 'Hors vente' : !r.used ? 'Jamais approvisionné' : STOCK_STATES[r.state] })), total: totals(rows, ['qty', 'reserved', 'available', 'on_order', 'value_cents'], ['label', 'Total']), empty: 'Aucun produit dans le catalogue.' },
        ],
        notes: [`${c.money ? `Valeur au coût, méthode : ${VALUATION_LABELS[c.valuation]}. ` : ''}Le minimum d’un produit s’entend toutes tailles confondues, sauf seuil propre à une variante.`],
      };
    },
  },
  {
    key: 'mouvements', label: 'Historique des mouvements', description: 'Toutes les entrées et sorties : stock avant et après, motif, document et utilisateur.', period: true, perms: ['store.stock', 'store.manage', 'store.finance.read'], filters: ['category', 'product', 'supplier'],
    async build(c) {
      const p: any[] = [c.clubId, c.from, c.to]; const rows = (await q<any>(`SELECT m.number, m.move_date, ${time.replace('%s', 'm.moved_at')} AS hour, p.sku, p.name, ${VLABEL} variant_label, m.type, m.qty, m.stock_before, m.stock_after, m.value_cents, m.reason, m.doc_ref, m.forced, m.justification, m.user_label
        FROM store_moves m JOIN store_variants v ON v.id=m.variant_id JOIN store_products p ON p.id=m.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE m.club_id=$1 AND m.move_date BETWEEN $2 AND $3${filterSql(c.filter, p)} ORDER BY m.id`, p))
        .map((r) => ({ ...r, product: `${r.sku} ${withLabel(r.name, r.variant_label)}`, type_label: moveLabel(r.type), reason: r.forced ? `${r.reason} — sortie autorisée : ${r.justification}` : r.reason }));
      const types = MOVE_TYPES.map((t) => { const l = rows.filter((r) => r.type === t.value); return { name: t.label, sense: t.direction === 'entree' ? 'Entrée' : 'Sortie', n: l.length, qty: sum(l, 'qty'), value_cents: sum(l, 'value_cents') }; }).filter((t) => t.n);
      return {
        cards: [card('Mouvements', fmtNum(rows.length)), card('Unités entrées', fmtNum(sum(rows.filter((r) => r.qty > 0), 'qty'))), card('Unités sorties', fmtNum(-sum(rows.filter((r) => r.qty < 0), 'qty'))), card('Variation', fmtNum(sum(rows, 'qty')))],
        sections: [
          { title: 'Synthèse par type', cols: [{ k: 'name', h: 'Type de mouvement', w: 40 }, { k: 'sense', h: 'Sens', w: 10 }, { k: 'n', h: 'Nombre', w: 10, t: 'int' }, { k: 'qty', h: 'Unités', w: 10, t: 'int' }, { k: 'value_cents', h: 'Valeur', w: 16, t: 'money', cost: true }], rows: types, total: totals(types, ['n', 'qty', 'value_cents'], ['name', 'Variation du stock']), empty: 'Aucun mouvement sur la période.' },
          { title: 'Détail', cols: [{ k: 'number', h: 'Numéro', w: 15 }, { k: 'move_date', h: 'Date', w: 10, t: 'date' }, { k: 'hour', h: 'Heure', w: 6 }, { k: 'product', h: 'Produit', w: 26 }, { k: 'type_label', h: 'Type', w: 17 }, { k: 'qty', h: 'Quantité', w: 8, t: 'int' }, { k: 'stock_before', h: 'Avant', w: 6, t: 'int' }, { k: 'stock_after', h: 'Après', w: 6, t: 'int' }, { k: 'reason', h: 'Motif', w: 25 }, { k: 'doc_ref', h: 'Document', w: 14 }, { k: 'user_label', h: 'Utilisateur', w: 13 }, { k: 'value_cents', h: 'Valeur', w: 11, t: 'money', cost: true }], rows, empty: 'Aucun mouvement sur la période.' },
        ],
        notes: ['Le registre est chronologique et non modifiable. L’heure est celle de l’enregistrement ; la date est celle de l’opération.'],
      };
    },
  },
  {
    key: 'ventes', label: 'Rapport des ventes', description: 'Ventes de la période : montants bruts, remises, net, règlements, vendeurs, produits.', period: true, perms: ['store.manage', 'store.finance.read'], filters: ['category', 'product', 'seller', 'supplier'],
    async build(c) {
      const f = { ...c.filter, clubId: c.clubId, from: c.from, to: c.to }; const [s] = await figures(f); const n = await salesCount(f);
      const p: any[] = [c.clubId, c.from, c.to]; let w = ''; if (c.filter.sellerId) { p.push(c.filter.sellerId); w += ` AND s.seller_id=$${p.length}`; }
      const part = c.filter.productId || c.filter.productIds?.length || c.filter.categoryId || c.filter.supplierId;
      if (part) w += ` AND EXISTS (SELECT 1 FROM store_sale_lines l JOIN store_products p ON p.id=l.product_id WHERE l.sale_id=s.id${filterSql(c.filter, p)})`;
      const rows = (await q<any>(`SELECT s.number, s.sale_date, ${time.replace('%s', 's.sold_at')} AS hour, u.full_name seller, k.code customer, s.status, s.gross_cents, s.discount_cents, s.net_cents, (SELECT SUM(qty)::int FROM store_sale_lines WHERE sale_id=s.id) units,
          (SELECT string_agg(DISTINCT method_label, ', ') FROM store_sale_payments WHERE sale_id=s.id AND cancelled_at IS NULL) methods, s.net_cents-COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts r WHERE r.revenue_id=s.revenue_id),0) rest_cents
        FROM store_sales s LEFT JOIN users u ON u.id=s.seller_id LEFT JOIN store_customers k ON k.id=s.customer_id WHERE s.club_id=$1 AND s.sale_date BETWEEN $2 AND $3${w} ORDER BY s.sale_date, s.id`, p))
        .map((r) => (r.status === 'annulee' ? { ...r, seller: `${r.seller ?? '—'}`, units: null, gross_cents: null, discount_cents: null, net_cents: null, rest_cents: null, methods: 'ANNULÉE' } : { ...r, rest_cents: Number(r.rest_cents) }));
      const ok = rows.filter((r) => r.status === 'validee'); const products = (await figures(f, 'variant')).map((r) => ({ ...r, label: withLabel(r.name!, r.variant_label) })).sort((a, b) => b.net - a.net); const sellers = (await figures(f, 'seller')).filter((x) => x.key != null).sort((a, b) => b.net - a.net); const days = (await figures(f, 'day')).sort((a, b) => String(a.key).localeCompare(String(b.key)));
      const methods = await q<any>(`SELECT x.m AS name, SUM(x.a)::bigint cents, COUNT(*)::int n FROM store_sales s JOIN LATERAL (SELECT method_label m, amount_cents a FROM store_sale_payments WHERE sale_id=s.id AND cancelled_at IS NULL) x ON TRUE WHERE s.club_id=$1 AND s.status='validee' AND s.sale_date BETWEEN $2 AND $3${w} GROUP BY 1 ORDER BY 2 DESC`, p);
      const fig: RCol[] = [{ k: 'units', h: 'Unités nettes', w: 9, t: 'int' }, { k: 'gross', h: 'Ventes brutes', w: 13, t: 'money' }, { k: 'discount', h: 'Remises', w: 11, t: 'money' }, { k: 'returns', h: 'Retours', w: 11, t: 'money' }, { k: 'net', h: 'CA net', w: 13, t: 'money' }, { k: 'margin_cents', h: 'Marge brute', w: 13, t: 'money', cost: true }];
      const keys = ['units', 'gross', 'discount', 'returns', 'net', 'margin_cents'];
      return {
        cards: [card('Ventes', fmtNum(n.count)), card('Ventes brutes', fmtMoney(s.gross)), card('Remises', fmtMoney(s.discount)), card('Retours', fmtMoney(s.returns)), card('CA net', fmtMoney(s.net)), card('Panier moyen', n.basket_cents == null ? 'Aucune vente' : fmtMoney(n.basket_cents)), ...(c.money ? [card('Marge brute', fmtMoney(s.margin_cents)), card('Taux de marque', fmtPct(s.on_sales_pct))] : [])],
        sections: [
          { title: 'Journal des ventes', cols: [{ k: 'number', h: 'Numéro', w: 14 }, { k: 'sale_date', h: 'Date', w: 10, t: 'date' }, { k: 'hour', h: 'Heure', w: 6 }, { k: 'seller', h: 'Vendeur', w: 16 }, { k: 'customer', h: 'Client', w: 10 }, { k: 'units', h: 'Unités', w: 7, t: 'int' }, { k: 'gross_cents', h: 'Brut', w: 12, t: 'money' }, { k: 'discount_cents', h: 'Remises', w: 11, t: 'money' }, { k: 'net_cents', h: 'Net', w: 12, t: 'money' }, { k: 'methods', h: 'Règlement', w: 16 }, { k: 'rest_cents', h: 'Reste dû', w: 11, t: 'money' }], rows, total: totals(ok, ['units', 'gross_cents', 'discount_cents', 'net_cents', 'rest_cents'], ['seller', 'Total']), empty: 'Aucune vente sur la période.', note: part ? 'Les montants sont ceux des ventes entières contenant les produits choisis ; les tableaux suivants ne portent que sur ces produits.' : undefined },
          { title: 'Par produit et variante', cols: [{ k: 'sku', h: 'Référence', w: 11 }, { k: 'label', h: 'Produit', w: 30 }, ...fig], rows: products, total: totals(products, keys, ['label', 'Total']), empty: 'Aucune vente sur la période.' },
          { title: 'Par jour', cols: [{ k: 'key', h: 'Date', w: 12, t: 'date' }, ...fig], rows: days, total: totals(days, keys, ['key', 'Total']), empty: 'Aucune vente sur la période.' },
          { title: 'Par vendeur', cols: [{ k: 'name', h: 'Vendeur', w: 30 }, ...fig], rows: sellers, total: totals(sellers, keys, ['name', 'Total']), empty: 'Aucune vente sur la période.' },
          { title: 'Par mode de règlement', cols: [{ k: 'name', h: 'Mode', w: 40 }, { k: 'n', h: 'Règlements', w: 14, t: 'int' }, { k: 'cents', h: 'Montant', w: 20, t: 'money' }], rows: methods, total: totals(methods, ['n', 'cents'], ['name', 'Total']), empty: 'Aucun règlement.' },
        ],
        notes: ['CA net = ventes brutes − remises − retours de la période (un retour diminue le chiffre d’affaires à sa propre date). Les ventes annulées sont listées pour mémoire et exclues des totaux.'],
      };
    },
  },
  {
    key: 'ventes_detail', label: 'Ventes détaillées par article', description: 'Chaque article vendu : date, numéro, taille, couleur, quantité, prix et montant.', period: true, perms: ['store.manage', 'store.finance.read'], filters: ['product', 'category', 'seller', 'supplier'],
    async build(c) {
      const f = { ...c.filter, clubId: c.clubId, from: c.from, to: c.to }; const [s] = await figures(f); const p: any[] = [c.clubId, c.from, c.to]; let w = filterSql(c.filter, p); if (c.filter.sellerId) { p.push(c.filter.sellerId); w += ` AND s.seller_id=$${p.length}`; }
      const rows = await q<any>(`SELECT s.number, s.sale_date, p.id product_id, p.name, z.label size, z.sort size_sort, concat_ws(' · ', NULLIF(v.color,''), NULLIF(v.model,'')) color, l.qty, l.unit_price_cents, l.discount_cents+l.share_discount_cents discount_cents, l.net_cents, u.full_name seller FROM store_sale_lines l JOIN store_sales s ON s.id=l.sale_id JOIN store_products p ON p.id=l.product_id JOIN store_variants v ON v.id=l.variant_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN users u ON u.id=s.seller_id
        WHERE s.club_id=$1 AND s.status='validee' AND s.sale_date BETWEEN $2 AND $3${w} ORDER BY s.sale_date, s.id, l.id`, p); const by = groupLines(rows, 'net_cents');
      return {
        cards: [card('Ventes', fmtNum(new Set(rows.map((r) => r.number)).size)), card('Unités vendues', fmtNum(sum(rows, 'qty'))), card('Montant des ventes', fmtMoney(sum(rows, 'net_cents'))), card('Retours de la période', fmtMoney(s.returns)), card('CA net', fmtMoney(s.net))],
        sections: [
          { title: 'Total par produit et taille', cols: [{ k: 'name', h: 'Produit', w: 40 }, { k: 'size', h: 'Taille', w: 12 }, { k: 'color', h: 'Couleur', w: 18 }, { k: 'qty', h: 'Quantité', w: 12, t: 'int' }, { k: 'net_cents', h: 'Montant', w: 18, t: 'money' }], rows: by, total: totals(by, ['qty', 'net_cents'], ['name', 'Total']), empty: 'Aucune vente pour ce choix.' },
          { title: 'Détail des ventes', cols: [{ k: 'sale_date', h: 'Date', w: 13, t: 'date' }, { k: 'number', h: 'Numéro', w: 19 }, { k: 'name', h: 'Produit', w: 23 }, { k: 'size', h: 'Taille', w: 8 }, { k: 'color', h: 'Couleur', w: 11 }, { k: 'qty', h: 'Quantité', w: 11, t: 'int' }, { k: 'unit_price_cents', h: 'Prix unitaire', w: 12, t: 'money' }, { k: 'discount_cents', h: 'Remise', w: 10, t: 'money' }, { k: 'net_cents', h: 'Montant', w: 13, t: 'money' }, { k: 'seller', h: 'Vendeur', w: 13 }], rows, total: totals(rows, ['qty', 'discount_cents', 'net_cents'], ['name', 'Total']), empty: 'Aucune vente pour ce choix.' },
        ],
        notes: ['Ventes annulées exclues. CA net = montant des ventes de la période − retours enregistrés pendant la période.'],
      };
    },
  },
  {
    key: 'achats_detail', label: 'Achats détaillés par article', description: 'Chaque article reçu : date, fournisseur, espace, taille, couleur, quantité et coût ; puis les commandes et leur reste à livrer.', period: true, perms: ['store.finance.read', 'store.purchase'], filters: ['product', 'category', 'supplier'],
    async build(c) {
      const p: any[] = [c.clubId, c.from, c.to]; let w = filterSql({ ...c.filter, supplierId: null }, p); if (c.filter.supplierId) { p.push(c.filter.supplierId); w += ` AND s.id=$${p.length}`; } const item = `p.id product_id, p.name, z.label size, z.sort size_sort, concat_ws(' · ', NULLIF(v.color,''), NULLIF(v.model,'')) color, v.space, t.name supplier`; const space = (r: any) => ({ ...r, space_label: DESTINATIONS[r.space as keyof typeof DESTINATIONS] });
      const rows = (await q<any>(`SELECT r.number, r.reception_date, ${item}, l.qty_received-l.qty_refused qty, l.cost_cents FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id JOIN store_suppliers s ON s.id=r.supplier_id JOIN third_parties t ON t.id=s.third_party_id JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id
        WHERE r.club_id=$1 AND r.status='validee' AND l.qty_received>l.qty_refused AND r.reception_date BETWEEN $2 AND $3${w} ORDER BY r.reception_date, r.id, l.id`, p)).map((r) => ({ ...space(r), unit: Math.round(r.cost_cents / r.qty) })); const by = groupLines(rows, 'cost_cents');
      const orders = (await q<any>(`SELECT o.number, o.order_date, ${item}, l.qty, COALESCE((SELECT SUM(y.qty_received-y.qty_refused) FROM store_reception_lines y JOIN store_receptions r ON r.id=y.reception_id WHERE y.order_line_id=l.id AND r.status='validee'),0)::int received FROM store_purchase_order_lines l JOIN store_purchase_orders o ON o.id=l.order_id JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id
        WHERE o.club_id=$1 AND o.status IN ('commandee','partielle','receptionnee') AND o.order_date BETWEEN $2 AND $3${w} ORDER BY o.order_date, o.id, l.id`, p)).map((r) => ({ ...space(r), left: Math.max(0, r.qty - r.received) }));
      return {
        cards: [card('Entrées en stock', fmtNum(new Set(rows.map((r) => r.number)).size)), card('Unités reçues', fmtNum(sum(rows, 'qty'))), card('Montant des achats', fmtMoney(sum(rows, 'cost_cents'))), card('Reste à livrer', fmtNum(sum(orders, 'left')))],
        sections: [
          { title: 'Total par produit et taille', cols: [{ k: 'name', h: 'Produit', w: 40 }, { k: 'size', h: 'Taille', w: 12 }, { k: 'color', h: 'Couleur', w: 18 }, { k: 'qty', h: 'Quantité', w: 12, t: 'int' }, { k: 'cost_cents', h: 'Montant', w: 18, t: 'money' }], rows: by, total: totals(by, ['qty', 'cost_cents'], ['name', 'Total']), empty: 'Aucun achat reçu pour ce choix.' },
          { title: 'Détail des achats reçus', cols: [{ k: 'reception_date', h: 'Date', w: 13, t: 'date' }, { k: 'number', h: 'Numéro', w: 19 }, { k: 'supplier', h: 'Fournisseur', w: 16 }, { k: 'space_label', h: 'Espace', w: 13 }, { k: 'name', h: 'Produit', w: 23 }, { k: 'size', h: 'Taille', w: 8 }, { k: 'color', h: 'Couleur', w: 11 }, { k: 'qty', h: 'Quantité', w: 11, t: 'int' }, { k: 'unit', h: 'Coût unitaire', w: 11, t: 'money' }, { k: 'cost_cents', h: 'Montant', w: 13, t: 'money' }], rows, total: totals(rows, ['qty', 'cost_cents'], ['name', 'Total']), empty: 'Aucun achat reçu pour ce choix.' },
          ...(orders.length ? [{ title: 'Commandes de la période', cols: [{ k: 'order_date', h: 'Date', w: 13, t: 'date' }, { k: 'number', h: 'Numéro', w: 19 }, { k: 'supplier', h: 'Fournisseur', w: 16 }, { k: 'space_label', h: 'Espace', w: 13 }, { k: 'name', h: 'Produit', w: 23 }, { k: 'size', h: 'Taille', w: 8 }, { k: 'color', h: 'Couleur', w: 11 }, { k: 'qty', h: 'Commandé', w: 13, t: 'int' }, { k: 'received', h: 'Livré', w: 8, t: 'int' }, { k: 'left', h: 'Reste', w: 8, t: 'int' }] as RCol[], rows: orders, total: totals(orders, ['qty', 'received', 'left'], ['name', 'Total']) }] : []),
        ],
        notes: ['Les achats comptent à la date d’entrée en stock, frais et TVA compris. Les opérations annulées sont exclues. Une commande non livrée n’est pas comprise dans le montant des achats.'],
      };
    },
  },
  {
    key: 'achats', label: 'Rapport des achats', description: 'Commandes fournisseurs, réceptions, factures et paiements de la période.', period: true, perms: FIN, filters: ['supplier'],
    async build(c) {
      const p = [c.clubId, c.from, c.to, c.filter.supplierId ?? null];
      const orders = await q<any>(`SELECT o.number, o.order_date, t.name supplier, o.status, o.expected_date, ROUND(((SELECT SUM(qty*unit_cost_cents-discount_cents) FROM store_purchase_order_lines WHERE order_id=o.id) + o.shipping_cents + o.other_cents) * (1 + o.vat_rate/100))::bigint total_cents, (SELECT COALESCE(SUM(l.cost_cents),0) FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id WHERE r.order_id=o.id AND r.status='validee')::bigint received_cents,
          (SELECT COALESCE(SUM(amount_cents),0) FROM store_purchase_invoices WHERE order_id=o.id AND cancelled_at IS NULL)::bigint invoiced_cents FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id WHERE o.club_id=$1 AND o.order_date BETWEEN $2 AND $3 AND ($4::int IS NULL OR o.supplier_id=$4) ORDER BY o.order_date, o.id`, p);
      const rec = (await q<any>(`SELECT r.number, r.reception_date, t.name supplier, o.number order_no, r.delivery_ref, pr.sku, pr.name, ${VLABEL} variant_label, l.qty_received, l.qty_refused, l.qty_received-l.qty_refused accepted, l.cost_cents FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id LEFT JOIN store_purchase_orders o ON o.id=r.order_id JOIN store_suppliers s ON s.id=r.supplier_id JOIN third_parties t ON t.id=s.third_party_id
          JOIN store_variants v ON v.id=l.variant_id JOIN store_products pr ON pr.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE r.club_id=$1 AND r.status='validee' AND r.reception_date BETWEEN $2 AND $3 AND ($4::int IS NULL OR r.supplier_id=$4) ORDER BY r.reception_date, r.id, l.id`, p)).map((r) => ({ ...r, product: `${r.sku} ${withLabel(r.name, r.variant_label)}`, source: r.order_no ?? 'Achat direct' }));
      const inv = await q<any>(`SELECT f.invoice_no, f.invoice_date, f.due_date, t.name supplier, x.reference, f.amount_cents, x.paid paid_cents, f.amount_cents-x.paid rest_cents FROM store_purchase_invoices f JOIN store_suppliers s ON s.id=f.supplier_id JOIN third_parties t ON t.id=s.third_party_id JOIN LATERAL (SELECT string_agg(e.reference, ', ' ORDER BY e.id) reference, COALESCE(SUM((SELECT SUM(amount_cents) FROM expense_payments WHERE expense_id=e.id)),0)::bigint paid FROM store_invoice_parts k JOIN expenses e ON e.id=k.expense_id WHERE k.invoice_id=f.id) x ON TRUE
          WHERE f.club_id=$1 AND f.cancelled_at IS NULL AND f.invoice_date BETWEEN $2 AND $3 AND ($4::int IS NULL OR f.supplier_id=$4) ORDER BY f.invoice_date, f.id`, p);
      return {
        cards: [card('Commandes', fmtNum(orders.filter((o) => o.status !== 'annulee').length)), card('Reçu en stock', fmtMoney(sum(rec, 'cost_cents'))), card('Facturé', fmtMoney(sum(inv, 'amount_cents'))), card('Reste à payer', fmtMoney(sum(inv, 'rest_cents')))],
        sections: [
          { title: 'Commandes fournisseurs', cols: [{ k: 'number', h: 'Numéro', w: 14 }, { k: 'order_date', h: 'Date', w: 10, t: 'date' }, { k: 'supplier', h: 'Fournisseur', w: 24 }, { k: 'status_label', h: 'Statut', w: 17 }, { k: 'expected_date', h: 'Livraison prévue', w: 11, t: 'date' }, { k: 'total_cents', h: 'Commandé', w: 14, t: 'money' }, { k: 'received_cents', h: 'Reçu', w: 14, t: 'money' }, { k: 'invoiced_cents', h: 'Facturé', w: 14, t: 'money' }], rows: orders.map((o) => ({ ...o, status_label: PO_STATUS[o.status] })), total: totals(orders.filter((o) => o.status !== 'annulee'), ['total_cents', 'received_cents', 'invoiced_cents'], ['supplier', 'Total (hors annulées)']), empty: 'Aucune commande sur la période.' },
          { title: 'Réceptions validées', cols: [{ k: 'number', h: 'Réception', w: 13 }, { k: 'reception_date', h: 'Date', w: 10, t: 'date' }, { k: 'supplier', h: 'Fournisseur', w: 18 }, { k: 'source', h: 'Commande', w: 14 }, { k: 'product', h: 'Produit', w: 30 }, { k: 'qty_received', h: 'Reçu', w: 7, t: 'int' }, { k: 'qty_refused', h: 'Refusé', w: 7, t: 'int' }, { k: 'accepted', h: 'Entré', w: 7, t: 'int' }, { k: 'cost_cents', h: 'Coût (frais compris)', w: 14, t: 'money' }], rows: rec, total: totals(rec, ['qty_received', 'qty_refused', 'accepted', 'cost_cents'], ['product', 'Total']), empty: 'Aucune réception sur la période.' },
          { title: 'Factures et paiements', cols: [{ k: 'invoice_no', h: 'Facture', w: 14 }, { k: 'invoice_date', h: 'Date', w: 10, t: 'date' }, { k: 'due_date', h: 'Échéance', w: 10, t: 'date' }, { k: 'supplier', h: 'Fournisseur', w: 22 }, { k: 'reference', h: 'Dépense du club', w: 18 }, { k: 'amount_cents', h: 'Montant', w: 14, t: 'money' }, { k: 'paid_cents', h: 'Payé', w: 14, t: 'money' }, { k: 'rest_cents', h: 'Reste à payer', w: 14, t: 'money' }], rows: inv, total: totals(inv, ['amount_cents', 'paid_cents', 'rest_cents'], ['supplier', 'Total']), empty: 'Aucune facture sur la période.' },
        ],
        notes: ['Chaque facture correspond à une dépense du club (colonne « Dépense du club ») : elle n’est saisie qu’une fois.'],
      };
    },
  },
  {
    key: 'fournisseurs', label: 'Rapport des fournisseurs', description: 'Achats, délais réels, refus et reste à payer par fournisseur.', period: true, perms: FIN,
    async build(c) {
      const rows = (await supplierStats(c.clubId, c.from, c.to)).map((r) => ({ ...r, state: r.status === 'actif' ? 'Actif' : 'Inactif', lead_txt: r.lead_real == null ? '—' : `${sp(nf(0).format(r.lead_real))} j${r.lead_days != null ? ` (annoncé ${r.lead_days} j)` : ''}` }));
      return {
        cards: [card('Fournisseurs actifs', fmtNum(rows.filter((r) => r.status === 'actif').length)), card('Achats reçus', fmtMoney(sum(rows, 'received_cents'))), card('Facturé', fmtMoney(sum(rows, 'invoiced_cents'))), card('Reste à payer', fmtMoney(sum(rows, 'due_cents')))],
        sections: [{ title: 'Classement par achats reçus', cols: [{ k: 'name', h: 'Fournisseur', w: 24 }, { k: 'state', h: 'Statut', w: 8 }, { k: 'orders', h: 'Commandes', w: 10, t: 'int' }, { k: 'direct', h: 'Achats directs', w: 9, t: 'int' }, { k: 'units', h: 'Unités reçues', w: 9, t: 'int' }, { k: 'refused', h: 'Refusées', w: 9, t: 'int' }, { k: 'received_cents', h: 'Achats reçus', w: 14, t: 'money' }, { k: 'share_pct', h: 'Part', w: 8, t: 'pct' }, { k: 'invoiced_cents', h: 'Facturé', w: 14, t: 'money' }, { k: 'due_cents', h: 'Reste à payer', w: 14, t: 'money' }, { k: 'lead_txt', h: 'Délai réel moyen', w: 15 }], rows, total: totals(rows, ['orders', 'direct', 'units', 'refused', 'received_cents', 'invoiced_cents', 'due_cents'], ['name', 'Total']), empty: 'Aucun fournisseur enregistré.' }],
        notes: ['Le reste à payer est celui d’aujourd’hui, toutes périodes confondues.'],
      };
    },
  },
  {
    key: 'meilleures_ventes', label: 'Produits les plus vendus', description: 'Classement des produits et des tailles par unités vendues, avec leur poids dans le chiffre d’affaires.', period: true, perms: ['store.manage', 'store.finance.read'], filters: ['category', 'seller', 'supplier'],
    async build(c) {
      const f = { ...c.filter, clubId: c.clubId, from: c.from, to: c.to }; const rows = (await figures(f, 'product')).sort((a, b) => b.units - a.units || b.net - a.net); const net = sum(rows, 'net');
      const list = rows.map((r, i) => ({ ...r, rank: i + 1, share: net > 0 ? Math.round((r.net * 10000) / net) / 100 : null })); const sizes = (await figures(f, 'size')).sort((a, b) => b.units - a.units);
      return {
        cards: [card('Produits vendus', fmtNum(list.filter((r) => r.units > 0).length)), card('Unités nettes', fmtNum(sum(list, 'units'))), card('CA net', fmtMoney(net)), card('Premier produit', list[0]?.name ?? '—')],
        sections: [
          { title: 'Classement des produits', cols: [{ k: 'rank', h: 'Rang', w: 6, t: 'int' }, { k: 'sku', h: 'Référence', w: 12 }, { k: 'name', h: 'Produit', w: 28 }, { k: 'category', h: 'Catégorie', w: 17 }, { k: 'sold', h: 'Vendues', w: 8, t: 'int' }, { k: 'back', h: 'Reprises', w: 8, t: 'int' }, { k: 'units', h: 'Nettes', w: 8, t: 'int' }, { k: 'net', h: 'CA net', w: 14, t: 'money' }, { k: 'share', h: 'Part du CA', w: 9, t: 'pct' }, { k: 'margin_cents', h: 'Marge brute', w: 14, t: 'money', cost: true }, { k: 'on_sales_pct', h: 'Taux de marque', w: 10, t: 'pct', cost: true }], rows: list, total: totals(list, ['sold', 'back', 'units', 'net', 'margin_cents'], ['name', 'Total']), empty: 'Aucune vente sur la période.' },
          { title: 'Par taille', cols: [{ k: 'name', h: 'Taille', w: 20 }, { k: 'sold', h: 'Vendues', w: 12, t: 'int' }, { k: 'back', h: 'Reprises', w: 12, t: 'int' }, { k: 'units', h: 'Nettes', w: 12, t: 'int' }, { k: 'net', h: 'CA net', w: 18, t: 'money' }], rows: sizes, total: totals(sizes, ['sold', 'back', 'units', 'net'], ['name', 'Total']), empty: 'Aucune vente sur la période.' },
        ], notes: [],
      };
    },
  },
  {
    key: 'rentabilite', label: 'Rapport de rentabilité', description: 'Du chiffre d’affaires au résultat réel du Store : coût des ventes, marges, pertes et autres charges.', period: true, perms: FIN, filters: ['category', 'product', 'seller', 'supplier'],
    async build(c) {
      const f = { ...c.filter, clubId: c.clubId, from: c.from, to: c.to }; const r = await profitability(f); const b = await stockBridge(f); const L = (label: string, cents: number | null, strong = false) => ({ label, cents, strong });
      const pl = [L('Ventes brutes', r.gross), L('− Remises accordées', -r.discount), L('− Retours et remboursements', -r.returns), L('= Chiffre d’affaires net', r.net, true), L('− Coût des marchandises vendues', -r.cogs), L('= Marge brute', r.margin_cents, true),
        ...(c.filter.sellerId ? [] : [L('− Produits défectueux et pertes', -(r.losses.defectueux + r.losses.perte)), L('− Retours non revendables', -r.losses.retours_non_revendables), L('+ Réintégrations', r.losses.reintegrations), L('− Dons, dotations et échantillons', -r.gifts_cents), L('± Écarts d’inventaire', r.inventory_gap_cents)]),
        ...(r.filtered ? [] : [L('± Écarts de prix sur achats (reçu − facturé)', -r.purchase_gap_cents)]), L('= Résultat commercial', r.commercial_cents, true), ...(r.other_charges ?? []).map((o) => L(`− ${o.name}`, -o.cents)), ...(r.net_result_cents == null ? [] : [L('= Résultat net du Store', r.net_result_cents, true)])];
      const cats = (await figures(f, 'category')).sort((x, y) => y.net - x.net); const prods = (await figures(f, 'product')).sort((x, y) => y.margin_cents - x.margin_cents);
      const fig: RCol[] = [{ k: 'units', h: 'Unités', w: 8, t: 'int' }, { k: 'net', h: 'CA net', w: 14, t: 'money' }, { k: 'cogs', h: 'Coût des ventes', w: 14, t: 'money' }, { k: 'margin_cents', h: 'Marge brute', w: 14, t: 'money' }, { k: 'on_cost_pct', h: 'Taux de marge', w: 10, t: 'pct' }, { k: 'on_sales_pct', h: 'Taux de marque', w: 10, t: 'pct' }];
      const all = { units: r.units, net: r.net, cogs: r.cogs, margin_cents: r.margin_cents, on_cost_pct: r.on_cost_pct, on_sales_pct: r.on_sales_pct };
      return {
        cards: [card('CA net', fmtMoney(r.net)), card('Marge brute', fmtMoney(r.margin_cents)), card('Taux de marge sur coût', fmtPct(r.on_cost_pct)), card('Taux de marque', fmtPct(r.on_sales_pct)), card('Résultat commercial', fmtMoney(r.commercial_cents)), ...(r.net_result_cents == null ? [] : [card('Résultat net du Store', fmtMoney(r.net_result_cents))]), card('Valeur du stock', fmtMoney(b.closing.value)), card('Achats reçus', fmtMoney(r.purchases.received_cents))],
        sections: [
          { title: 'Compte de résultat du Store', cols: [{ k: 'label', h: 'Poste', w: 70 }, { k: 'cents', h: 'Montant', w: 30, t: 'money' }], rows: pl },
          { title: 'Par catégorie', cols: [{ k: 'name', h: 'Catégorie', w: 30 }, ...fig], rows: cats, total: { name: 'Total', ...all }, empty: 'Aucune vente sur la période.' },
          { title: 'Par produit', cols: [{ k: 'sku', h: 'Référence', w: 12 }, { k: 'name', h: 'Produit', w: 28 }, ...fig], rows: prods, total: { name: 'Total', ...all }, empty: 'Aucune vente sur la période.' },
          { title: 'Variation du stock', cols: [{ k: 'label', h: 'Mouvement', w: 50 }, { k: 'qty', h: 'Unités', w: 16, t: 'int' }, { k: 'cents', h: 'Valeur', w: 24, t: 'money' }], rows: [{ label: `Stock au début (${dfr(c.from)})`, qty: b.opening.qty, cents: b.opening.value }, ...b.moves.map((m) => ({ label: moveLabel(m.type), qty: m.qty, cents: m.value }))], total: { label: `Stock à la fin (${dfr(c.to)})`, qty: b.closing.qty, cents: b.closing.value } },
        ],
        notes: [`Coût des ventes selon la méthode : ${VALUATION_LABELS[c.valuation]}. Taux de marge = marge ÷ coût ; taux de marque = marge ÷ CA net.`, 'La marge commerciale n’est pas le bénéfice : le résultat net déduit aussi les autres charges enregistrées dans les dépenses du club au nom du département Store.', ...(r.filtered ? ['Avec un filtre, les autres charges et les écarts de prix sur achats ne sont pas répartis : le résultat s’arrête au résultat commercial.'] : []),
          ...(b.quarantine_closing.qty ? [`${count(b.quarantine_closing.qty, 'produit retourné', 'produits retournés')} en attente de contrôle (${fmtMoney(b.quarantine_closing.value)}) : comptés ni dans le stock, ni en perte.`] : [])],
      };
    },
  },
  {
    key: 'inventaires', label: 'Rapport d’inventaire', description: 'Écarts entre stock physique et stock théorique, justifications et validations.', period: true, perms: ['store.stock', 'store.manage', 'store.finance.read'],
    async build(c) {
      const list = await q<any>(`SELECT i.*, cu.full_name creator, vu.full_name validator, COUNT(l.id)::int lines, COUNT(l.counted_qty)::int counted, COUNT(*) FILTER (WHERE l.counted_qty IS NOT NULL AND l.counted_qty<>l.theoretical_qty)::int gaps, COALESCE(SUM(l.counted_qty-l.theoretical_qty),0)::int gap_qty, COALESCE(SUM(l.gap_value_cents),0)::bigint gap_cents
        FROM store_inventories i JOIN store_inventory_lines l ON l.inventory_id=i.id LEFT JOIN users cu ON cu.id=i.created_by LEFT JOIN users vu ON vu.id=i.validated_by WHERE i.club_id=$1 AND (i.id=$4 OR ($4::int IS NULL AND i.inventory_date BETWEEN $2 AND $3)) GROUP BY i.id, cu.full_name, vu.full_name ORDER BY i.inventory_date, i.id`, [c.clubId, c.from, c.to, c.inventoryId ?? null]);
      if (c.inventoryId && !list.length) throw new HttpError(404, 'Inventaire introuvable.');
      const lines = (await q<any>(`SELECT i.number, i.status, p.sku, p.name, ${VLABEL} variant_label, l.theoretical_qty, l.counted_qty, l.counted_qty-l.theoretical_qty gap, l.justification, l.gap_value_cents, u.full_name counter FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id JOIN store_variants v ON v.id=l.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN users u ON u.id=l.counted_by
        WHERE i.id = ANY($1::int[]) ORDER BY i.id, p.name, z.sort, v.id`, [list.map((i) => i.id)])).map((l) => ({ ...l, product: `${l.sku} ${withLabel(l.name, l.variant_label)}`, result: l.counted_qty == null ? 'Non compté' : l.gap === 0 ? 'Conforme' : l.gap > 0 ? 'Excédent' : 'Manquant' }));
      const shown = c.inventoryId ? lines : lines.filter((l) => l.gap !== 0 || l.counted_qty == null); const valid = list.filter((i) => i.status === 'valide');
      const cols: RCol[] = [...(c.inventoryId ? [] : [{ k: 'number', h: 'Inventaire', w: 13 }]), { k: 'product', h: 'Produit', w: 32 }, { k: 'theoretical_qty', h: 'Théorique', w: 9, t: 'int' as const }, { k: 'counted_qty', h: 'Physique', w: 9, t: 'int' as const }, { k: 'gap', h: 'Écart', w: 8, t: 'int' as const }, { k: 'result', h: 'Résultat', w: 11 }, { k: 'justification', h: 'Justification', w: 24 }, { k: 'counter', h: 'Compté par', w: 14 }, { k: 'gap_value_cents', h: 'Valeur de l’écart', w: 13, t: 'money' as const, cost: true }];
      return {
        cards: [card('Inventaires', fmtNum(list.length)), card('Validés', fmtNum(valid.length)), card('Écart net (unités)', fmtNum(sum(valid, 'gap_qty'))), ...(c.money ? [card('Valeur des écarts', fmtMoney(sum(valid.filter((i) => i.kind === 'physique'), 'gap_cents')))] : [])],
        sections: [
          { title: 'Inventaires', cols: [{ k: 'number', h: 'Numéro', w: 13 }, { k: 'inventory_date', h: 'Date', w: 10, t: 'date' }, { k: 'kind_label', h: 'Nature', w: 13 }, { k: 'status_label', h: 'Statut', w: 14 }, { k: 'lines', h: 'Lignes', w: 7, t: 'int' }, { k: 'counted', h: 'Comptées', w: 8, t: 'int' }, { k: 'gaps', h: 'Écarts', w: 7, t: 'int' }, { k: 'gap_qty', h: 'Écart net', w: 8, t: 'int' }, { k: 'gap_cents', h: 'Valeur', w: 13, t: 'money', cost: true }, { k: 'creator', h: 'Lancé par', w: 15 }, { k: 'validator', h: 'Validé par', w: 15 }], rows: list.map((i) => ({ ...i, kind_label: i.kind === 'ouverture' ? 'Stock d’ouverture' : 'Inventaire physique', status_label: INVENTORY_STATUS[i.status] })), empty: 'Aucun inventaire sur la période.' },
          { title: c.inventoryId ? 'Détail des comptages' : 'Écarts et produits non comptés', cols, rows: shown, empty: 'Aucun écart.' },
        ],
        notes: ['Écart d’inventaire = stock physique − stock théorique au moment du comptage. Le stock n’est corrigé qu’après validation ; un produit non compté n’est jamais considéré comme absent.'],
      };
    },
  },
  {
    key: 'ruptures', label: 'Produits en rupture et à réapprovisionner', description: 'Variantes épuisées, au seuil ou proches du seuil, avec la quantité conseillée.', period: false, perms: ['store.stock', 'store.manage', 'store.finance.read'], filters: ['category', 'supplier'],
    async build(c) {
      const products = byProduct(await stockVariants(c.clubId, c.near, { categoryId: c.filter.categoryId, scope: 'tous' }), c.near).filter((p) => !c.filter.supplierId || p.supplier_id === c.filter.supplierId);
      const rows = replenishment(products, c.near).map((r) => ({ ...r, state_label: r.never ? 'Jamais approvisionné' : STOCK_STATES[r.state], cost: r.unit_cost_cents == null ? null : r.unit_cost_cents * r.suggested })).sort((a, b) => a.qty - b.qty || a.label.localeCompare(b.label, 'fr'));
      return {
        cards: [card('Variantes épuisées', fmtNum(rows.filter((r) => r.qty <= 0).length)), card('Au seuil ou en dessous', fmtNum(rows.filter((r) => r.state === 'sous_seuil').length)), card('Approchent du seuil', fmtNum(rows.filter((r) => r.state === 'approche').length)), card('Unités conseillées', fmtNum(sum(rows, 'suggested')))],
        sections: [{ title: 'Liste de réapprovisionnement', cols: [{ k: 'sku', h: 'Référence', w: 12 }, { k: 'label', h: 'Produit', w: 30 }, { k: 'supplier', h: 'Fournisseur', w: 18 }, { k: 'qty', h: 'Stock', w: 7, t: 'int' }, { k: 'threshold', h: 'Seuil minimum', w: 17 }, { k: 'on_order', h: 'En commande', w: 10, t: 'int' }, { k: 'state_label', h: 'Situation', w: 17 }, { k: 'suggested', h: 'Quantité conseillée', w: 10, t: 'int' }, { k: 'cost', h: 'Coût estimé', w: 13, t: 'money', cost: true }], rows, total: totals(rows, ['suggested', 'cost'], ['label', 'Total']), empty: 'Aucun produit à réapprovisionner.' }],
        notes: ['Quantité conseillée : jusqu’au stock maximum (à défaut deux fois le minimum), moins les quantités déjà commandées. Un produit sans seuil est listé lorsqu’il est épuisé, sans quantité conseillée.'],
      };
    },
  },
  {
    key: 'equipements', label: 'Équipements et dotations', description: 'Stock des équipements des équipes, remises de la période et équipements détenus par chacun.', period: true, perms: ['store.equip', 'store.manage', 'store.validate', 'store.finance.read'],
    async build(c) {
      const stock = (await stockVariants(c.clubId, c.near, { scope: 'equipements' })).filter((r) => r.used || r.qty !== 0 || r.on_order > 0); const out = await issueLines(pool, c.clubId, c.from, c.to); const held = await holders(pool, c.clubId);
      return {
        cards: [card('Équipements en stock', fmtNum(sum(stock, 'qty'))), card('Remis sur la période', fmtNum(sum(out, 'qty'))), card('Détenus aujourd’hui', fmtNum(sum(held, 'units'))), ...(c.money ? [card('Valeur en stock', fmtMoney(sum(stock, 'value_cents')))] : [])],
        sections: [
          { title: 'Stock des équipements, aujourd’hui', cols: [{ k: 'sku', h: 'Référence', w: 14 }, { k: 'label', h: 'Équipement', w: 36 }, { k: 'category', h: 'Catégorie', w: 18 }, { k: 'qty', h: 'En stock', w: 9, t: 'int' }, { k: 'on_order', h: 'Attendu', w: 9, t: 'int' }, { k: 'value_cents', h: 'Valeur', w: 14, t: 'money', cost: true }], rows: stock, total: totals(stock, ['qty', 'on_order', 'value_cents'], ['label', 'Total']), empty: 'Aucun équipement.' },
          { title: 'Remises de la période', cols: [{ k: 'number', h: 'Remise', w: 13 }, { k: 'issue_date', h: 'Date', w: 10, t: 'date' }, { k: 'beneficiary', h: 'Bénéficiaire', w: 20 }, { k: 'label', h: 'Équipement', w: 28 }, { k: 'qty', h: 'Remis', w: 7, t: 'int' }, { k: 'reused', h: 'Rendu', w: 7, t: 'int' }, { k: 'worn', h: 'Hors d’usage', w: 8, t: 'int' }, { k: 'lost', h: 'Perdu', w: 7, t: 'int' }, { k: 'cost_cents', h: 'Coût', w: 13, t: 'money', cost: true }], rows: out, total: totals(out, ['qty', 'reused', 'worn', 'lost', 'cost_cents'], ['beneficiary', 'Total']), empty: 'Aucune remise sur la période.' },
          { title: 'Équipements détenus aujourd’hui', cols: [{ k: 'beneficiary', h: 'Bénéficiaire', w: 22 }, { k: 'team', h: 'Équipe', w: 16 }, { k: 'list', h: 'Équipements', w: 46 }, { k: 'units', h: 'Nombre', w: 8, t: 'int' }, { k: 'lost', h: 'Perdus', w: 8, t: 'int' }], rows: held.map((h) => ({ ...h, list: h.items.map((i: any) => `${i.held} × ${i.label}`).join(', ') || '—' })), total: totals(held, ['units', 'lost'], ['beneficiary', 'Total']), empty: 'Personne ne détient d’équipement.' },
        ],
        notes: ['Les équipements remis ne sont ni des ventes ni des pertes du Store. Ceux de l’école de loisirs se suivent dans le module École.'],
      };
    },
  },
  {
    key: 'retours', label: 'Retours et remboursements', description: 'Retours, échanges, avoirs et remboursements, avec l’état des produits repris.', period: true, perms: ['store.manage', 'store.finance.read'],
    async build(c) {
      const rows = await q<any>(`SELECT t.*, s.number sale_no, k.code customer, u.full_name agent, n.number credit_no, n.amount_cents-n.used_cents credit_rest, ns.number new_sale, COALESCE((SELECT SUM(amount_cents) FROM store_refunds WHERE return_id=t.id),0)::bigint refunded_cents, (SELECT SUM(qty)::int FROM store_return_lines WHERE return_id=t.id) units
        FROM store_returns t LEFT JOIN store_sales s ON s.id=t.sale_id LEFT JOIN store_customers k ON k.id=t.customer_id LEFT JOIN users u ON u.id=t.created_by LEFT JOIN store_credit_notes n ON n.return_id=t.id LEFT JOIN store_sales ns ON ns.id=t.new_sale_id WHERE t.club_id=$1 AND t.return_date BETWEEN $2 AND $3 ORDER BY t.return_date, t.id`, [c.clubId, c.from, c.to]);
      const lines = await q<any>(`SELECT t.number, l.label, l.qty, l.amount_cents, l.cogs_cents, l.condition, l.final_state FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id WHERE t.club_id=$1 AND t.return_date BETWEEN $2 AND $3 ORDER BY t.id, l.id`, [c.clubId, c.from, c.to]);
      const refunds = await q<any>(`SELECT r.paid_on, t.number, n.number credit_no, r.method_label, r.reference, r.amount_cents, u.full_name agent FROM store_refunds r JOIN store_returns t ON t.id=r.return_id LEFT JOIN store_credit_notes n ON n.id=r.credit_note_id LEFT JOIN users u ON u.id=r.created_by WHERE r.club_id=$1 AND r.paid_on BETWEEN $2 AND $3 ORDER BY r.paid_on, r.id`, [c.clubId, c.from, c.to]);
      const final: Record<string, string> = { revendable: 'Remis en stock', defectueux: 'Écarté : défectueux', endommage: 'Écarté : endommagé' };
      return {
        cards: [card('Retours', fmtNum(rows.length)), card('Valeur reprise', fmtMoney(sum(rows, 'amount_cents'))), card('Remboursé sur la période', fmtMoney(sum(refunds, 'amount_cents'))), card('Avoirs disponibles', fmtMoney(sum(rows, 'credit_rest')))],
        sections: [
          { title: 'Retours et échanges', cols: [{ k: 'number', h: 'Numéro', w: 13 }, { k: 'return_date', h: 'Date', w: 10, t: 'date' }, { k: 'sale', h: 'Vente d’origine', w: 15 }, { k: 'customer', h: 'Client', w: 10 }, { k: 'motive_label', h: 'Motif', w: 18 }, { k: 'units', h: 'Unités', w: 7, t: 'int' }, { k: 'amount_cents', h: 'Valeur reprise', w: 13, t: 'money' }, { k: 'outcome', h: 'Suite donnée', w: 28 }, { k: 'agent', h: 'Enregistré par', w: 14 }], total: totals(rows, ['units', 'amount_cents'], ['motive_label', 'Total']), empty: 'Aucun retour sur la période.',
            rows: rows.map((r) => ({ ...r, sale: r.sale_no ?? 'Introuvable', motive_label: RETURN_MOTIVES[r.motive], outcome: [SETTLEMENTS[r.settlement], r.offset_cents ? `${fmtMoney(r.offset_cents)} imputés sur le reste dû` : null, r.refunded_cents ? `${fmtMoney(r.refunded_cents)} rendus` : null, r.credit_no ? `avoir ${r.credit_no}` : null, r.new_sale ? `nouvelle vente ${r.new_sale}` : null].filter(Boolean).join(' · ') })) },
          { title: 'Articles repris', cols: [{ k: 'number', h: 'Retour', w: 13 }, { k: 'label', h: 'Produit', w: 34 }, { k: 'qty', h: 'Quantité', w: 8, t: 'int' }, { k: 'condition_label', h: 'État constaté', w: 18 }, { k: 'final_label', h: 'Décision', w: 20 }, { k: 'amount_cents', h: 'Valeur reprise', w: 13, t: 'money' }, { k: 'cogs_cents', h: 'Coût d’origine', w: 13, t: 'money', cost: true }], rows: lines.map((l) => ({ ...l, condition_label: CONDITIONS[l.condition], final_label: l.final_state ? final[l.final_state] : 'À contrôler' })), total: totals(lines, ['qty', 'amount_cents', 'cogs_cents'], ['label', 'Total']), empty: 'Aucun article repris.' },
          { title: 'Remboursements', cols: [{ k: 'paid_on', h: 'Date', w: 10, t: 'date' }, { k: 'number', h: 'Retour', w: 14 }, { k: 'credit_no', h: 'Avoir', w: 14 }, { k: 'method_label', h: 'Mode', w: 18 }, { k: 'reference', h: 'Référence', w: 16 }, { k: 'agent', h: 'Remboursé par', w: 18 }, { k: 'amount_cents', h: 'Montant', w: 14, t: 'money' }], rows: refunds, total: totals(refunds, ['amount_cents'], ['method_label', 'Total']), empty: 'Aucun remboursement sur la période.' },
        ],
        notes: ['Seuls les produits déclarés ou contrôlés « revendables » reviennent dans le stock disponible.'],
      };
    },
  },
  {
    key: 'rapprochement', label: 'Rapprochement avec le contrôle de gestion', description: 'Ventes, encaissements et achats du Store comparés aux recettes, à la trésorerie et aux dépenses du club.', period: true, perms: FIN,
    async build(c) {
      const r = await reconciliation(c.clubId, c.from, c.to); const gap = (n: number) => (n === 0 ? 'Aucun écart' : `Écart ${fmtMoney(n)}`);
      const checks = [
        { label: 'Chiffre d’affaires net ↔ recettes du club (origine Store)', store: r.sales.store_net, finance: r.sales.finance_net, result: gap(r.sales.gap) }, { label: 'Règlements nets des remboursements ↔ encaissements du club', store: r.cash.store_net, finance: r.cash.finance_net, result: gap(r.cash.gap) },
        { label: 'Factures fournisseurs ↔ dépenses du club (origine Store)', store: r.purchases.store_invoiced, finance: r.purchases.finance_invoiced, result: gap(r.purchases.gap) }, { label: 'Valeur du stock ↔ registre des mouvements', store: r.stock.variants_cents, finance: r.stock.ledger_cents, result: gap(r.stock.gap_cents) }];
      return {
        cards: [card('Conclusion', r.balanced ? 'Aucun écart' : 'Écarts à analyser'), card('CA net', fmtMoney(r.sales.store_net)), card('Reste à encaisser', fmtMoney(sum(r.receivables, 'rest_cents'))), card('Avoirs à honorer', fmtMoney(sum(r.credits, 'rest_cents')))],
        sections: [
          { title: 'Contrôles', cols: [{ k: 'label', h: 'Contrôle', w: 50 }, { k: 'store', h: 'Store', w: 16, t: 'money' }, { k: 'finance', h: 'Contrôle de gestion', w: 16, t: 'money' }, { k: 'result', h: 'Résultat', w: 18 }], rows: checks },
          { title: 'Encaissements par mode de paiement', cols: [{ k: 'method', h: 'Mode', w: 30 }, { k: 'n', h: 'Opérations', w: 12, t: 'int' }, { k: 'paid_cents', h: 'Encaissé', w: 18, t: 'money' }, { k: 'refunded_cents', h: 'Remboursé', w: 18, t: 'money' }, { k: 'net_cents', h: 'Net', w: 18, t: 'money' }], rows: r.cash.methods, total: totals(r.cash.methods, ['n', 'paid_cents', 'refunded_cents', 'net_cents'], ['method', 'Total']), empty: 'Aucun encaissement sur la période.' },
          { title: 'Encaissements par compte de trésorerie', cols: [{ k: 'name', h: 'Compte', w: 36 }, { k: 'received_cents', h: 'Encaissé net', w: 18, t: 'money' }, { k: 'reconciled_cents', h: 'Rapproché avec un relevé', w: 20, t: 'money' }, { k: 'open', h: 'Opérations non rapprochées', w: 16, t: 'int' }], rows: r.cash.accounts, total: totals(r.cash.accounts, ['received_cents', 'reconciled_cents', 'open'], ['name', 'Total']), empty: 'Aucun encaissement sur la période.' },
          { title: 'Ventes non réglées en totalité', cols: [{ k: 'number', h: 'Vente', w: 14 }, { k: 'sale_date', h: 'Date', w: 10, t: 'date' }, { k: 'due_date', h: 'Échéance', w: 10, t: 'date' }, { k: 'customer_code', h: 'Client', w: 12 }, { k: 'net_cents', h: 'Montant', w: 15, t: 'money' }, { k: 'paid_cents', h: 'Réglé', w: 15, t: 'money' }, { k: 'rest_cents', h: 'Reste dû', w: 15, t: 'money' }], rows: r.receivables, total: totals(r.receivables, ['net_cents', 'paid_cents', 'rest_cents'], ['customer_code', 'Total']), empty: 'Toutes les ventes sont réglées.' },
          { title: 'Commandes reçues et non entièrement facturées (ou facturées et non reçues)', cols: [{ k: 'number', h: 'Commande', w: 16 }, { k: 'supplier', h: 'Fournisseur', w: 30 }, { k: 'received_cents', h: 'Reçu', w: 16, t: 'money' }, { k: 'invoiced_cents', h: 'Facturé', w: 16, t: 'money' }], rows: r.purchases.unbilled, empty: 'Aucune commande à régulariser.' },
          { title: 'Saisies manuelles à vérifier (risque de double compte)', cols: [{ k: 'kind', h: 'Nature', w: 12 }, { k: 'reference', h: 'Référence', w: 20 }, { k: 'd', h: 'Date', w: 12, t: 'date' }, { k: 'category', h: 'Catégorie', w: 32 }, { k: 'cents', h: 'Montant', w: 16, t: 'money' }], rows: r.manual, empty: 'Aucune saisie manuelle dans les catégories du Store.' },
          ...(r.sales.mismatches.length ? [{ title: 'Documents en écart', cols: [{ k: 'kind', h: 'Document', w: 12 }, { k: 'number', h: 'Numéro', w: 20 }, { k: 'd', h: 'Date', w: 12, t: 'date' as const }, { k: 'store_cents', h: 'Store', w: 18, t: 'money' as const }, { k: 'finance_cents', h: 'Contrôle de gestion', w: 18, t: 'money' as const }], rows: r.sales.mismatches }] : []),
        ],
        notes: ['Les avoirs utilisés et les reprises imputées sur un reste dû sont des compensations : ils soldent les recettes sans mouvement de trésorerie et ne figurent pas dans les encaissements.'],
      };
    },
  },
];

/** Lignes regroupées par produit, taille et couleur. */
function groupLines(rows: any[], money: string) { const m = new Map<string, any>(); for (const r of rows) { const k = `${r.product_id}|${r.size}|${r.color}`; const g = m.get(k) ?? { name: r.name, size: r.size, sort: r.size_sort ?? -1, color: r.color, qty: 0, [money]: 0 }; g.qty += r.qty; g[money] += Number(r[money] ?? 0); m.set(k, g); } return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr') || a.color.localeCompare(b.color, 'fr') || a.sort - b.sort); }
function filterSql(f: Filter, p: any[]) {
  let w = '';
  if (f.productId) { p.push(f.productId); w += ` AND p.id=$${p.length}`; } if (f.productIds?.length) { p.push(f.productIds); w += ` AND p.id = ANY($${p.length}::int[])`; }
  if (f.categoryId) { p.push(f.categoryId); w += ` AND (p.category_id=$${p.length} OR p.subcategory_id=$${p.length})`; }
  if (f.supplierId) { p.push(f.supplierId); w += ` AND p.supplier_id=$${p.length}`; }
  return w;
}

export async function buildReport(key: string, c: ReportCtx): Promise<Report> {
  const d = STORE_REPORTS.find((r) => r.key === key); if (!d) throw new HttpError(404, 'Rapport inconnu.');
  const r = await d.build(c); const keep = (s: RSection) => ({ ...s, cols: s.cols.filter((x) => c.money || !x.cost) });
  const when = d.period ? (c.from === c.to ? `Le ${dfr(c.from)}` : `Du ${dfr(c.from)} au ${dfr(c.to)}`) : c.asOf ? `Au ${dfr(c.asOf)}` : `Au ${dfr(todayCasablanca())}`;
  return { key, title: d.label, subtitle: [when, c.filterLabel].filter(Boolean).join(' · '), ...r, sections: r.sections.filter((s) => c.money || !s.cost).map(keep) };
}

// ------------------------------------------------------------ Rendus
export const cell = (v: any, t?: ColType) => (t === 'money' ? fmtMoney(v) : t === 'int' ? fmtNum(v) : t === 'pct' ? (v == null ? '—' : fmtPct(v)) : t === 'date' ? (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? dfr(v) : v ?? '—') : v == null || v === '' ? '—' : String(v));
const num = (t?: ColType) => t === 'money' || t === 'int' || t === 'pct';
export function renderSections(pdf: Pdf, r: Report) {
  if (r.cards.length) pdf.cards(r.cards.map((x) => [x.label, x.value]));
  for (const s of r.sections) {
    pdf.section(s.title); if (s.note) pdf.note(s.note);
    const totalOf = (x: RCol) => (s.total && x.k in s.total ? cell(s.total[x.k], typeof s.total[x.k] === 'string' ? 'text' : x.t) : '');
    pdf.table(s.cols.map((x) => ({ h: x.h, w: x.w, align: num(x.t) ? 'right' : 'left' })), s.rows.map((x) => s.cols.map((k) => cell(x[k.k], k.t))),
      { fs: s.cols.length > 9 ? 6.5 : 7.5, total: s.total ? s.cols.map(totalOf) : undefined, empty: s.empty ?? 'Aucun élément.', strong: s.rows.map((x) => !!x.strong) });
  }
  for (const n of r.notes) pdf.note(n);
}
export async function reportPdf(r: Report, brand: Brand, author: string, storeName: string) {
  const pdf = createPdf({ brand, title: r.title, subtitle: `${storeName} · ${r.subtitle}`, author, footer: r.title });
  renderSections(pdf, r); return pdf.finish();
}
export async function reportXlsx(r: Report, brand: Brand, author: string, storeName: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook(); wb.creator = brand.name; wb.created = new Date(); const used = new Set<string>();
  const name = (t: string) => { const base = t.replace(/[\\/*?:[\]]/g, ' ').slice(0, 28).trim(); let n = base; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`; used.add(n.toLowerCase()); return n; };
  const head = wb.addWorksheet(name('Synthèse')); head.columns = [{ width: 34 }, { width: 60 }];
  const t = head.addRow([r.title]); t.font = { bold: true, size: 14, color: { argb: 'FF1F3A2E' } };
  for (const x of [['Club', brand.name], ['Store', storeName], ['Période', r.subtitle], ['Édité le', new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' })], ['Édité par', author], ...(brand.is_demo ? [['ATTENTION', 'Données de démonstration fictives']] : [])]) head.addRow(x);
  head.addRow([]); for (const x of r.cards) head.addRow([x.label, x.value]); head.addRow([]); for (const n of r.notes) { const row = head.addRow([n]); head.mergeCells(row.number, 1, row.number, 2); row.getCell(1).alignment = { wrapText: true, vertical: 'top' }; row.height = Math.ceil(n.length / 95) * 15 + 3; }
  const value = (v: any, k?: ColType) => (v == null ? null : typeof v === 'string' && k !== 'date' ? v : k === 'money' ? Number(v) / 100 : k === 'date' ? (/^\d{4}-\d{2}-\d{2}/.test(String(v)) ? new Date(`${String(v).slice(0, 10)}T00:00:00Z`) : v) : v);
  for (const s of r.sections) {
    const ws = wb.addWorksheet(name(s.title)); ws.columns = s.cols.map((k) => ({ header: k.t === 'money' ? `${k.h} (MAD)` : k.t === 'pct' ? `${k.h} (%)` : k.h, width: Math.max(11, Math.round(k.w * 1.15)) }));
    const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A2E' } }; h.alignment = { wrapText: true, vertical: 'middle' }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const x of s.rows) { const row = ws.addRow(s.cols.map((k) => value(x[k.k], k.t))); if (x.strong) row.font = { bold: true }; }
    if (s.total && s.rows.length) ws.addRow(s.cols.map((k) => (k.k in s.total ? value(s.total[k.k], k.t) : null))).font = { bold: true };
    if (!s.rows.length) ws.addRow([s.empty ?? 'Aucun élément.']);
    s.cols.forEach((k, i) => { if (k.t && k.t !== 'text') ws.getColumn(i + 1).numFmt = k.t === 'money' ? '#,##0.00' : k.t === 'pct' ? '0.00' : k.t === 'date' ? 'dd/mm/yyyy' : '#,##0'; });
    if (s.rows.length > 1) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.cols.length } };
  }
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
