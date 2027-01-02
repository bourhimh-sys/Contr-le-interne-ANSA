// Store simplifié : approvisionnement → entrée en stock → vente → sortie du stock. Une opération = une étape.
//
// Cette couche n'a pas de stock à elle : elle enchaîne les fonctions du moteur (registre des mouvements, recettes et dépenses du club) dans
// une seule transaction. Les données déjà enregistrées, les finances et les contrôles de la base restent donc les mêmes.
// La personne qui saisit valide elle-même : la double validation de la gestion complète ne s'applique pas ici, chaque geste reste au journal.
import { q } from '../db/index.js';
import { HttpError, audit, userCan } from './http.js';
import { byProduct, figures, salesCount, stockVariants } from './store-stats.js';
import { DEST_KEYS, DESTINATIONS, type Space, type Term } from './store-core.js';
import { all, applyMove, assertPast, lockVariants, madTxt, one, variantName, type Ctx } from './store.js';
import * as K from './store-catalog.js';
import * as P from './store-purchases.js';
import * as S from './store-sales.js';
import { poDetail } from './store-views.js';
import * as E from './store-equipment.js';
import { supplierFor, UNKNOWN_SUPPLIER } from './store-history.js';
import { createSize } from './store-sizes.js';
import { Where, type Page } from './store-views.js';

const solo = (x: Ctx): Ctx => ({ ...x, st: { ...x.st, separation_duties: false } });
export const norm = (s: any) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const text = (s?: string | null) => s?.trim() || null;
const NO_REF = 'Sans référence'; const refOf = (no: string | null) => (no?.startsWith(NO_REF) ? null : no);

// ------------------------------------------------------------ Produits, tailles et couleurs libres
/** Article désigné par sa ligne de stock, ou par produit + taille + couleur écrites librement (créées si elles n'existent pas). */
export interface ArticleIn { variant_id?: number | null; product_id?: number | null; size?: string | null; color?: string | null }
async function sizeId(x: Ctx, label: string | null | undefined, category?: number | null) {
  const l = text(label); if (!l) return null;
  return ((await one(x.c, 'SELECT id FROM store_sizes WHERE club_id=$1 AND lower(label)=lower($2)', [x.clubId, l])) ?? (await createSize(x, { label: l, category_id: category }))).id as number;
}
async function article(x: Ctx, a: ArticleIn, space: Space): Promise<number> {
  if (a.variant_id) {
    const v = await one(x.c, 'SELECT product_id, size_id, color, model FROM store_variants WHERE id=$1 AND club_id=$2', [a.variant_id, x.clubId]); if (!v) throw new HttpError(400, 'Article inconnu.');
    return K.ensureVariant(x, { ...v, space } as any);
  }
  if (!a.product_id) throw new HttpError(400, 'Choisissez un produit.'); const p = await K.lockProduct(x, a.product_id);
  const size = await sizeId(x, a.size, p.category_id); const color = text(a.color);
  // un produit qui existe en tailles ou en couleurs ne peut pas recevoir de stock « sans précision »
  if (!size && !color && (await one(x.c, `SELECT 1 FROM store_variants WHERE product_id=$1 AND active AND (size_id IS NOT NULL OR color<>'')`, [p.id]))) throw new HttpError(400, `Précisez la taille ou la couleur de « ${p.name} ».`);
  return K.ensureVariant(x, { product_id: p.id, size_id: size, color, model: null, space });
}
async function categoryId(x: Ctx, name: string) {
  const n = name.trim(); const k = (await all(x.c, 'SELECT id, name FROM store_categories WHERE club_id=$1 AND parent_id IS NULL', [x.clubId])).find((c) => norm(c.name) === norm(n)); if (k) { await x.c.query('UPDATE store_categories SET active=TRUE WHERE id=$1 AND NOT active', [k.id]); return k.id as number; }
  const row = (await one(x.c, 'INSERT INTO store_categories(club_id,name,sort) VALUES ($1,$2,60) RETURNING *', [x.clubId, n]))!; await audit(x.req, 'create', 'store_categories', row.id, null, row, null, x.c as any); return row.id as number;
}
/** Deux produits ne portent pas le même nom : on complète le produit existant (taille, couleur, espace) au lieu d'en créer un second. */
async function assertNewName(x: Ctx, name: string, self = 0) {
  const same = (await all(x.c, 'SELECT id, name, archived_at FROM store_products WHERE club_id=$1 AND deleted_at IS NULL AND id<>$2', [x.clubId, self])).find((p) => norm(p.name) === norm(name));
  if (same) throw new HttpError(409, `« ${same.name} » existe déjà${same.archived_at ? ' (archivé)' : ''}. Ouvrez ce produit pour lui ajouter une taille, une couleur ou un espace.`, { code: 'produit_existant', product_id: same.id });
}
export interface ProductIn { name: string; category: string; space: Space; purchase_price_cents?: number | null; sale_price_cents?: number | null; min_stock?: number | null; variants?: { size?: string | null; color?: string | null; qty?: number | null }[] }
export async function createProduct(x: Ctx, d: ProductIn) {
  await assertNewName(x, d.name); const category = await categoryId(x, d.category); const list = d.variants?.length ? d.variants : [{}]; const vs: any[] = []; const seen = new Set<string>();
  for (const v of list) { const k = `${norm(v.size)}|${norm(v.color)}`; if (seen.has(k)) throw new HttpError(400, 'La même taille et la même couleur figurent deux fois.'); seen.add(k); vs.push({ size_id: await sizeId(x, v.size, category), color: text(v.color), qty: v.qty ?? 0 }); }
  const p = await K.createProduct(x, { name: d.name, category_id: category, destination: d.space, sale_price_cents: d.sale_price_cents ?? 0, purchase_price_cents: d.purchase_price_cents ?? null, min_stock: d.min_stock ?? null }, vs.map(({ qty, ...v }) => v));
  // quantité déjà présente lors de la création : un mouvement de stock initial, comme tout le reste
  for (const v of vs) if (v.qty > 0) { const id = await K.ensureVariant(x, { product_id: p.id, size_id: v.size_id, color: v.color, model: null, space: d.space }); await applyMove(x, { variantId: id, type: 'ouverture', qty: v.qty, cost: v.qty * (d.purchase_price_cents ?? 0), reason: 'Quantité en stock à la création du produit' }); }
  return p.id as number;
}
export async function updateProduct(x: Ctx, id: any, d: Omit<ProductIn, 'variants'>) {
  const p = await K.lockProduct(x, id); if (norm(d.name) !== norm(p.name)) await assertNewName(x, d.name, p.id); const category = await categoryId(x, d.category);
  await K.updateProduct(x, p.id, { ...p, name: d.name, category_id: category, subcategory_id: category === p.category_id ? p.subcategory_id : null, destination: d.space, sale_price_cents: d.sale_price_cents ?? 0, purchase_price_cents: userCan(x.req, 'store.purchase') || userCan(x.req, 'store.finance.read') ? d.purchase_price_cents ?? null : p.purchase_price_cents, min_stock: d.min_stock ?? null, max_stock: p.max_stock != null && d.min_stock != null && p.max_stock < d.min_stock ? null : p.max_stock } as any);
}
/** Nouvelle taille, couleur ou espace d'un produit, à zéro : le stock y entrera par un approvisionnement. */
export async function addArticle(x: Ctx, productId: any, d: { size?: string | null; color?: string | null; space: Space }) { const p = await K.lockProduct(x, productId); await article(x, { product_id: p.id, size: d.size, color: d.color }, d.space); }
/** Ajustement justifié : la quantité réelle remplace la quantité affichée, par un mouvement. */
export async function adjust(x: Ctx, d: { variant_id: number; qty: number; known_qty: number; reason: string }) {
  const v = (await lockVariants(x, [d.variant_id])).get(d.variant_id)!; if (v.stock_qty !== d.known_qty) throw new HttpError(409, `Le stock de « ${variantName(v)} » vient de changer (${v.stock_qty}). Vérifiez, puis recommencez.`);
  const gap = d.qty - v.stock_qty; if (!gap) throw new HttpError(400, 'La quantité réelle est identique au stock affiché.');
  const m = await applyMove(x, { variantId: v.id, type: gap > 0 ? 'inventaire_plus' : 'inventaire_moins', qty: Math.abs(gap), reason: `Ajustement : ${d.reason.trim()}`, doc: { type: gap > 0 ? 'entree' : 'sortie' } });
  await audit(x.req, 'ajustement', 'store_moves', m.id, { article: variantName(v), stock: v.stock_qty }, { numero: m.number, stock: d.qty, ecart: gap }, d.reason, x.c as any);
}

// ------------------------------------------------------------ Approvisionnements
export interface SupplyIn { date: string; space: Space; supplier?: string | null; reference?: string | null; notes?: string | null; account_id?: number | null; confirm?: boolean; reason?: string | null; lines: (ArticleIn & { new_product?: NewProduct | null; qty: number; unit_cost_cents: number })[] }
/** Produit absent du catalogue, décrit sur la ligne même : il est créé avec l'opération, ou pas du tout si elle est refusée. */
export interface NewProduct { name: string; category: string; sale_price_cents?: number | null }
async function supplierId(x: Ctx, name?: string | null) {
  const n = text(name); if (!n) return supplierFor(x, null);
  const same = (await all(x.c, 'SELECT s.id, t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1', [x.clubId])).find((s) => norm(s.name) === norm(n)); return (same ?? (await P.saveSupplier(x, null, { name: n }))).id as number;
}
type NewLine = ArticleIn & { new_product?: NewProduct | null; unit_cost_cents: number; space?: Space };
async function newProducts(x: Ctx, d: { space: Space; lines: NewLine[] }) {
  const groups = new Map<string, NewLine[]>(); for (const l of d.lines) if (l.new_product && !l.variant_id && !l.product_id) { const k = norm(l.new_product.name); groups.set(k, [...(groups.get(k) ?? []), l]); } if (!groups.size) return;
  if (!userCan(x.req, 'store.manage')) throw new HttpError(403, 'Vous ne pouvez pas créer de produit : choisissez un produit déjà enregistré.');
  for (const list of groups.values()) { const p = list[0].new_product!; const space = list[0].space ?? d.space;   // les autres espaces du même produit sont ouverts ligne par ligne
    const id = await createProduct(x, { ...p, space, purchase_price_cents: list[0].unit_cost_cents || null, variants: list.filter((l) => (l.space ?? d.space) === space).map((l) => ({ size: l.size, color: l.color })) }); for (const l of list) l.product_id = id; }
}
async function resolve(x: Ctx, d: SupplyIn) {
  await newProducts(x, d);
  const lines: { variant_id: number; qty: number; unit_cost_cents: number }[] = []; for (const l of d.lines) lines.push({ variant_id: await article(x, l, d.space), qty: l.qty, unit_cost_cents: l.unit_cost_cents });
  if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'Le même article (taille, couleur) figure deux fois : regroupez les quantités.');
  if (!P.goodsValue(lines)) throw new HttpError(400, 'Le montant total est nul : vérifiez les prix d’achat.'); return lines;
}
/** Même jour, même fournisseur, mêmes articles et quantités : probablement saisi deux fois. */
async function twin(x: Ctx, d: SupplyIn, supplier: number, lines: { variant_id: number; qty: number }[], self = 0) {
  const sig = (l: { variant_id: number; qty: number }[]) => l.map((y) => `${y.variant_id}:${y.qty}`).sort().join(); const rows = await all(x.c, `SELECT r.id, r.number, l.variant_id, l.qty_received-l.qty_refused qty FROM store_receptions r JOIN store_reception_lines l ON l.reception_id=r.id WHERE r.club_id=$1 AND r.status<>'annulee' AND r.reception_date=$2 AND r.supplier_id=$3 AND r.id<>$4`, [x.clubId, d.date, supplier, self]);
  for (const id of new Set(rows.map((r) => r.id))) { const mine = rows.filter((r) => r.id === id); if (sig(mine) === sig(lines)) return mine[0].number as string; } return null;
}
const pay = async (x: Ctx, receptionId: number, accountId: number, date: string, amount?: number, method?: string | null) => {
  if (!userCan(x.req, 'store.pay') && !userCan(x.req, 'settings.manage')) throw new HttpError(403, 'Vous ne pouvez pas enregistrer de paiement : laissez « À payer plus tard ».');
  const f = (await one(x.c, 'SELECT id, amount_cents FROM store_purchase_invoices WHERE reception_id=$1 AND cancelled_at IS NULL', [receptionId]))!; await P.payInvoice(x, f.id, { payment_date: date, account_id: accountId, amount_cents: amount ?? f.amount_cents, method });
};
export async function createSupply(x0: Ctx, d: SupplyIn) {
  const x = solo(x0); assertPast(x, d.date, 'La date'); const supplier = await supplierId(x, d.supplier); const lines = await resolve(x, d);
  if (!d.confirm) { const t = await twin(x, d, supplier, lines); if (t) throw new HttpError(409, `Un approvisionnement identique existe déjà à cette date (${t}).`, { code: 'doublon_probable' }); }
  const r = await P.createDirectPurchase(x, { supplier_id: supplier, purchase_date: d.date, invoice_no: text(d.reference) ?? `${NO_REF} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, notes: d.notes, lines });
  if (!text(d.reference)) await x.c.query('UPDATE store_receptions SET invoice_no=$2 WHERE id=$1', [r.id, `${NO_REF} (${r.number})`]);
  await P.validateReception(x, r.id); if (d.account_id) await pay(x, r.id, d.account_id, d.date); return r.id as number;
}
async function lockSupply(x: Ctx, id: any) {
  const r = await one(x.c, 'SELECT r.*, t.name supplier FROM store_receptions r JOIN store_suppliers s ON s.id=r.supplier_id JOIN third_parties t ON t.id=s.third_party_id WHERE r.id=$1 AND r.club_id=$2 FOR UPDATE OF r', [id, x.clubId]); if (!r) throw new HttpError(404, 'Approvisionnement introuvable.');
  if (r.status !== 'validee') throw new HttpError(409, r.status === 'annulee' ? 'Cet approvisionnement est déjà annulé.' : 'Cet approvisionnement n’est pas encore validé.');
  if (r.kind !== 'achat_direct') throw new HttpError(409, 'Cette entrée vient d’une ancienne commande fournisseur : corrigez le stock par un ajustement, ou utilisez la gestion complète du Store.');
  return r;
}
const payments = (x: Ctx, id: number) => all(x.c, `SELECT COALESCE(p.group_id, p.id) id, MIN(p.payment_date) AS date, MIN(p.account_id) account_id, MIN(p.method) AS method, SUM(p.amount_cents)::bigint amount FROM expense_payments p JOIN store_invoice_parts k ON k.expense_id=p.expense_id JOIN store_purchase_invoices f ON f.id=k.invoice_id WHERE f.reception_id=$1 AND f.cancelled_at IS NULL GROUP BY 1 ORDER BY 1`, [id]);
async function unpay(x: Ctx, list: any[], reason: string) {
  if (list.length && !userCan(x.req, 'store.pay') && !userCan(x.req, 'settings.manage')) throw new HttpError(403, 'Cet approvisionnement est déjà payé : demandez au responsable financier de le corriger.'); for (const p of list) await P.cancelPayment(x, p.id, reason);
}
/** Correction : seules les lignes changées bougent, par des mouvements inverses tracés ; la dépense et son paiement suivent le nouveau montant. */
export async function updateSupply(x0: Ctx, id: any, d: SupplyIn) {
  const x = solo(x0); const r = await lockSupply(x, id); const reason = d.reason!.trim(); assertPast(x, d.date, 'La date'); if (r.extra_cost_cents) throw new HttpError(409, 'Cet achat comporte des frais répartis par l’ancien module : utilisez la gestion complète du Store pour le corriger.');
  const old = await all(x.c, 'SELECT * FROM store_reception_lines WHERE reception_id=$1 ORDER BY id', [r.id]); const supplier = await supplierId(x, d.supplier); const lines = await resolve(x, d); const vs = await lockVariants(x, [...old.map((l) => l.variant_id), ...lines.map((l) => l.variant_id)]);
  if (!d.confirm) { const t = await twin(x, d, supplier, lines, r.id); if (t) throw new HttpError(409, `Un approvisionnement identique existe déjà à cette date (${t}).`, { code: 'doublon_probable' }); }
  const moved = d.date !== r.reception_date; const was = new Map<number, any>(); for (const l of old) { const w = was.get(l.variant_id); const qty = l.qty_received - l.qty_refused; was.set(l.variant_id, w ? { ...w, qty: w.qty + qty, cost: w.cost + l.cost_cents, unit: null } : { qty, cost: l.cost_cents as number, unit: l.unit_cost_cents, move: l.move_id }); }
  const lack = [...was].map(([v, w]) => ({ v: vs.get(v), rest: vs.get(v).stock_qty - w.qty + (lines.find((l) => l.variant_id === v)?.qty ?? 0) })).filter((l) => l.rest < 0);
  if (lack.length) throw new HttpError(409, `Correction impossible : des unités sont déjà sorties du stock — ${lack.map((l) => `${variantName(l.v)} : ${-l.rest} de trop`).join(' ; ')}. Augmentez la quantité, ou corrigez d’abord les ventes concernées.`, { code: 'stock_insuffisant', can_force: false });
  const paid = await payments(x, r.id); const before = P.goodsValue(old.map((l) => ({ qty: l.qty_received - l.qty_refused, unit_cost_cents: l.unit_cost_cents }))); const after = P.goodsValue(lines); const ref = text(d.reference) ?? `${NO_REF} (${r.number})`;
  const changed = (v: number) => { const a = was.get(v), b = lines.find((l) => l.variant_id === v); return moved || !a || !b || a.qty !== b.qty || a.unit !== b.unit_cost_cents; };
  const redo = moved || supplier !== r.supplier_id || ref !== r.invoice_no || [...new Set([...was.keys(), ...lines.map((l) => l.variant_id)])].some(changed); const sum = paid.reduce((a, p) => a + p.amount, 0);
  if (redo) {
    if (paid.length > 1 || (sum && sum !== before && sum > after)) throw new HttpError(409, `Des paiements partiels (${madTxt(sum)}) sont enregistrés : annulez-les d’abord dans Finances > Dépenses et dettes.`);
    await unpay(x, paid, `Correction de ${r.number} : ${reason}`); const inv = await one(x.c, 'SELECT id FROM store_purchase_invoices WHERE reception_id=$1 AND cancelled_at IS NULL', [r.id]); if (inv) await P.cancelInvoice(x, inv.id, `Correction de ${r.number} : ${reason}`);
  }
  const doc = { type: 'reception' as const, id: r.id, ref: r.number }; const moves = new Map<number, number>();
  for (const v of new Set([...was.keys(), ...lines.map((l) => l.variant_id)])) {
    const a = was.get(v), b = lines.find((l) => l.variant_id === v); if (!changed(v)) { moves.set(v, a.move); continue; }
    const s = (await one(x.c, 'SELECT stock_qty qty, stock_value_cents AS value FROM store_variants WHERE id=$1', [v]))!;
    // l'écart de prix ne porte que sur les unités encore en stock : le coût des ventes déjà faites ne change pas
    const gone = a ? Math.max(0, a.qty - s.qty) : 0; const left = a ? a.qty - gone : 0; const removal = a ? (left === s.qty ? s.value : Math.min(s.value, Math.round((a.cost * left) / a.qty))) : 0;
    if (b) moves.set(v, (await applyMove(x, { variantId: v, type: 'achat', qty: b.qty, cost: b.qty * b.unit_cost_cents, date: d.date, reason: a ? `Correction de ${r.number} : ${reason}` : `Ajout à ${r.number} : ${reason}`, doc })).id);
    if (a) await applyMove(x, { variantId: v, type: 'retour_fournisseur', qty: a.qty, cost: gone * (b?.unit_cost_cents ?? 0) + removal, layerMoveId: a.move, date: r.reception_date, reason: `Correction de ${r.number} : ${reason}`, doc });
  }
  await x.c.query('DELETE FROM store_reception_lines WHERE reception_id=$1', [r.id]); for (const l of lines) await x.c.query('INSERT INTO store_reception_lines(reception_id,variant_id,qty_received,unit_cost_cents,cost_cents,move_id) VALUES ($1,$2,$3,$4,$5,$6)', [r.id, l.variant_id, l.qty, l.unit_cost_cents, l.qty * l.unit_cost_cents, moves.get(l.variant_id)]);
  await x.c.query('UPDATE store_receptions SET supplier_id=$2, reception_date=$3, invoice_date=$3, due_date=GREATEST(due_date,$3::date), invoice_no=$4, notes=$5 WHERE id=$1', [r.id, supplier, d.date, ref, text(d.notes)]);
  if (redo) {
    const due = d.date > r.due_date ? d.date : r.due_date; const parts = [{ destination: d.space, amount: after }]; await P.bookInvoice(x, { supplierId: supplier, receptionId: r.id, orderId: null, invoice_no: ref, invoice_date: d.date, due_date: due, attachment_id: r.attachment_id, parts, ref: r.number, label: `Achat direct ${r.number}` });
    if (paid.length) await pay(x, r.id, paid[0].account_id, paid[0].date < d.date ? d.date : paid[0].date, sum === before ? after : sum, paid[0].method);
  }
  const names = (l: { variant_id: number; qty: number; unit_cost_cents: number }[]) => l.map((y) => `${y.qty} × ${variantName(vs.get(y.variant_id))} à ${madTxt(y.unit_cost_cents)}`); const first = vs.get(old[0].variant_id);
  await audit(x.req, 'update', 'store_receptions', r.id, { date: r.reception_date, espace: DESTINATIONS[first.destination as Space], fournisseur: r.supplier, reference: refOf(r.invoice_no), remarque: r.notes, articles: names(old.map((l) => ({ ...l, qty: l.qty_received - l.qty_refused }) as any)), montant: before },
    { date: d.date, espace: DESTINATIONS[d.space], fournisseur: text(d.supplier) ?? UNKNOWN_SUPPLIER, reference: text(d.reference), remarque: text(d.notes), articles: names(lines), montant: after }, reason, x.c as any);
}
/** Conséquences d'une suppression, montrées avant la confirmation. */
export async function supplyImpact(x: Ctx, id: any) {
  const r = await lockSupply(x, id); const lines = await all(x.c, 'SELECT variant_id, SUM(qty_received-qty_refused)::int qty, SUM(cost_cents)::bigint cost FROM store_reception_lines WHERE reception_id=$1 GROUP BY 1 ORDER BY 1', [r.id]); const vs = await lockVariants(x, lines.map((l) => l.variant_id)); const paid = (await payments(x, r.id)).reduce((a, p) => a + p.amount, 0);
  const rows = lines.map((l) => { const v = vs.get(l.variant_id)!; return { label: variantName(v), qty: l.qty, stock: v.stock_qty, after: v.stock_qty - l.qty }; }); return { number: r.number, lines: rows, possible: rows.every((l) => l.after >= 0), total_cents: lines.reduce((a, l) => a + l.cost, 0), paid_cents: paid };
}
export async function cancelSupply(x0: Ctx, id: any, reason: string) {
  const x = solo(x0); const i = await supplyImpact(x, id); if (!i.possible) throw new HttpError(409, `Suppression impossible : des unités sont déjà sorties du stock — ${i.lines.filter((l) => l.after < 0).map((l) => `${l.label} : ${l.stock} en stock pour ${l.qty} reçues`).join(' ; ')}. Corrigez plutôt les quantités.`);
  await unpay(x, await payments(x, Number(id)), `Suppression de ${i.number} : ${reason}`); await P.cancelReception(x, id, { reason });
}
const SUPPLY_SQL = `SELECT COUNT(*) OVER ()::int full_count, COALESCE(SUM(l.total) FILTER (WHERE r.status='validee') OVER (),0)::bigint full_total, r.id, r.number, r.kind, r.reception_date AS date, NULLIF(t.name,'${UNKNOWN_SUPPLIER}') supplier, r.invoice_no reference, r.notes, r.status, r.cancel_reason, r.extra_cost_cents, u.full_name created_by_name, r.created_at, l.units::int units, l.total::bigint total_cents, l.items, l.spaces, COALESCE(pd.s,0)::bigint paid_cents, f.amount_cents invoice_cents, (SELECT COUNT(*) FROM audit_log a WHERE a.club_id=r.club_id AND a.entity='store_receptions' AND a.entity_id=r.id::text AND a.action='update')::int edits
  FROM store_receptions r JOIN store_suppliers s ON s.id=r.supplier_id JOIN third_parties t ON t.id=s.third_party_id LEFT JOIN users u ON u.id=r.created_by LEFT JOIN store_purchase_invoices f ON f.reception_id=r.id AND f.cancelled_at IS NULL
  JOIN LATERAL (SELECT SUM(y.qty_received-y.qty_refused) units, SUM(COALESCE(y.cost_cents,(y.qty_received-y.qty_refused)*y.unit_cost_cents)) total, string_agg((y.qty_received-y.qty_refused) || ' × ' || concat_ws(' – ', p.name, NULLIF(concat_ws(' · ', z.label, NULLIF(v.color,''), NULLIF(v.model,'')),'')), ', ' ORDER BY y.id) items, array_agg(DISTINCT v.space) spaces FROM store_reception_lines y JOIN store_variants v ON v.id=y.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE y.reception_id=r.id) l ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(p.amount_cents) s FROM store_invoice_parts k JOIN expense_payments p ON p.expense_id=k.expense_id WHERE k.invoice_id=f.id) pd ON TRUE`;
const supplyRow = ({ full_count, full_total, extra_cost_cents, invoice_cents, ...r }: any) => ({ ...r, reference: refOf(r.reference), paid: r.kind === 'achat_direct' && !!invoice_cents && r.paid_cents >= invoice_cents, editable: r.kind === 'achat_direct' && r.status === 'validee' && !extra_cost_cents && r.spaces.length === 1, cancellable: r.kind === 'achat_direct' && r.status === 'validee' });
export async function supplyList(clubId: number, f: { from?: string; to?: string; q?: string; space?: string }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `r.reception_date>=${n}`, f.from).add((n) => `r.reception_date<=${n}`, f.to).add((n) => `${n} = ANY(l.spaces)`, f.space); if (f.q) w.add((n) => `(r.number ILIKE ${n} OR t.name ILIKE ${n} OR r.invoice_no ILIKE ${n} OR l.items ILIKE ${n})`, `%${f.q}%`);
  const rows = await q<any>(`${SUPPLY_SQL} WHERE r.club_id=$1 AND r.status<>'en_controle'${w.sql} ORDER BY r.reception_date DESC, r.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p); return { total: rows[0]?.full_count ?? 0, total_cents: rows[0]?.full_total ?? 0, rows: rows.map(supplyRow) };
}
export async function supplyDetail(c: Ctx['c'], clubId: number, id: any) {
  const r = await one(c, `${SUPPLY_SQL} WHERE r.club_id=$1 AND r.id=$2`, [clubId, id]); if (!r) throw new HttpError(404, 'Approvisionnement introuvable.');
  return { ...supplyRow(r), lines: await all(c, `SELECT y.variant_id, v.product_id, p.name, z.label size, v.color, v.model, v.space, y.qty_received-y.qty_refused qty, y.unit_cost_cents, COALESCE(y.cost_cents,(y.qty_received-y.qty_refused)*y.unit_cost_cents)::bigint total_cents, y.counted_ref FROM store_reception_lines y JOIN store_variants v ON v.id=y.variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE y.reception_id=$1 ORDER BY y.id`, [r.id]) };
}

// ------------------------------------------------------------ Bons de commande : la grille du fournisseur, en une seule étape
// Une ligne par article, couleur et espace ; une quantité par taille ; prix hors taxes. Le moteur des commandes fait le reste : engagement,
// livraisons partielles, factures, versements. Le stock n'augmente qu'à la livraison.
export interface BonIn { date: string; expected_date?: string | null; supplier: string; notes?: string | null; vat_rate: number; terms?: Term[] | null; account_id?: number | null; delivered?: boolean; confirm?: boolean; lines: (ArticleIn & { new_product?: NewProduct | null; space: Space; qty: number; unit_cost_cents: number; expected_date?: string | null })[] }
export async function createBon(x0: Ctx, d: BonIn) {
  const x = solo(x0); const supplier = await supplierId(x, d.supplier); const ttc = (n: number) => Math.round(n * (1 + d.vat_rate / 100));
  const priced = d.lines.map((l) => ({ ...l, unit_cost_cents: ttc(l.unit_cost_cents) })); await newProducts(x, { space: 'store', lines: priced });   // prix de la fiche : toutes taxes comprises
  const lines: P.PoIn['lines'] = []; for (const [i, l] of d.lines.entries()) lines.push({ variant_id: await article(x, { ...l, product_id: l.product_id ?? priced[i].product_id }, l.space), space: l.space, qty: l.qty, unit_cost_cents: l.unit_cost_cents, expected_date: l.expected_date });
  const same = d.confirm ? null : await one(x.c, `SELECT o.number FROM store_purchase_orders o JOIN store_purchase_order_lines l ON l.order_id=o.id WHERE o.club_id=$1 AND o.supplier_id=$2 AND o.order_date=$3 AND o.status<>'annulee' GROUP BY o.id HAVING SUM(l.qty)=$4 AND SUM(l.qty*l.unit_cost_cents)=$5 LIMIT 1`, [x.clubId, supplier, d.date, lines.reduce((a, l) => a + l.qty, 0), P.goodsValue(lines)]);
  if (same) throw new HttpError(409, `Un bon identique existe déjà à cette date (${same.number}).`, { code: 'doublon_probable' });
  const o = await P.savePo(x, null, { supplier_id: supplier, order_date: d.date, expected_date: d.expected_date, notes: d.notes, vat_rate: d.vat_rate, terms: d.terms, lines }); await P.submitPo(x, o.id); await P.validatePo(x, o.id); await P.placePo(x, o.id, d.date);
  if (d.account_id) {
    if (!userCan(x.req, 'store.pay') && !userCan(x.req, 'settings.manage')) throw new HttpError(403, 'Vous ne pouvez pas enregistrer de paiement : laissez « Pas encore payé ».');
    const b = await poDetail(x.c, x.clubId, o.id); const first = b.terms.filter((t: any) => t.due_on === 'commande').reduce((a: number, t: any) => a + t.amount_cents, 0); const amount = b.terms.length ? first : b.total_cents;
    if (!amount) throw new HttpError(400, 'L’échéancier ne prévoit aucun versement à la commande.'); await P.payOrder(x, o.id, { payment_date: d.date, account_id: d.account_id, amount_cents: amount });
  }
  if (d.delivered) await deliverBon(x, o.id, { date: d.date }); return o.id as number;
}
/** Livraison, totale ou partielle : réception et entrée en stock en une étape ; la facture, si elle est indiquée, porte sur ce qui vient d'être livré. */
export async function deliverBon(x0: Ctx, id: any, d: { date: string; delivery_ref?: string | null; invoice_no?: string | null; lines?: { order_line_id: number; qty: number }[] | null }) {
  const x = solo(x0); const rows = d.lines ?? (await poDetail(x.c, x.clubId, id)).lines.map((l: any) => ({ order_line_id: l.id, qty: l.left }));
  const r = await P.createReception(x, id, { reception_date: d.date, delivery_ref: d.delivery_ref, lines: rows.map((l: any) => ({ order_line_id: l.order_line_id, qty_received: l.qty })) }); await P.validateReception(x, r.id); const no = text(d.invoice_no); if (!no) return;
  if (!userCan(x.req, 'store.purchase')) throw new HttpError(403, 'La facture est enregistrée par le responsable des achats : laissez ce champ vide.');
  const o = await poDetail(x.c, x.clubId, id); const done = o.status === 'receptionnee'; const amount = done ? o.to_invoice_cents ?? 0 : Math.min(o.to_invoice_cents ?? 0, o.received_cents - o.invoiced_cents);
  if (amount <= 0) throw new HttpError(409, 'Cette commande est déjà entièrement facturée : laissez le numéro de facture vide.'); await P.addInvoice(x, id, { invoice_no: no, invoice_date: d.date, amount_cents: amount, final: done });
}
/** Tailles précisées après la commande : toute taille est possible, le nombre de pièces et le prix de chaque modèle ne changent pas. */
export async function resizeBon(x: Ctx, id: any, rows: (ArticleIn & { model?: string | null; space: Space; qty: number })[]) {
  const o = await P.lockPo(x, id, ['commandee', 'partielle'], 'répartie par taille'); const known = await all(x.c, 'SELECT v.id, v.product_id, v.space, v.color, v.model FROM store_purchase_order_lines l JOIN store_variants v ON v.id=l.variant_id WHERE l.order_id=$1', [o.id]); const out: { variant_id: number; qty: number }[] = [];
  for (const r of rows) {
    if (r.variant_id) { out.push({ variant_id: r.variant_id, qty: r.qty }); continue; } if (!r.qty) continue;
    const m = known.find((v) => v.product_id === r.product_id && v.space === r.space && v.color.toLowerCase() === (r.color ?? '').toLowerCase() && v.model === (r.model ?? '')); if (!m) throw new HttpError(400, 'Cet article ne figure pas sur la commande.'); const p = await K.lockProduct(x, m.product_id);
    out.push({ variant_id: await K.ensureVariant(x, { product_id: p.id, size_id: await sizeId(x, r.size, p.category_id), color: m.color, model: m.model, space: r.space }), qty: r.qty });
  }
  await P.resizePo(x, id, out);
}

// ------------------------------------------------------------ Ventes (Store des fans uniquement)
export interface SaleIn { date?: string | null; method_id: number; notes?: string | null; reason?: string | null; lines: { variant_id: number; qty: number; unit_price_cents: number }[] }
async function sell(x: Ctx, d: SaleIn, customer: number | null = null) {
  if (new Set(d.lines.map((l) => l.variant_id)).size !== d.lines.length) throw new HttpError(400, 'Le même article figure deux fois : regroupez les quantités.');
  // prix modifiable par le responsable seulement ; pour les autres, le moteur exige le prix du catalogue
  const agreed = userCan(x.req, 'store.manage') ? { id: 0, agreed: new Map(d.lines.map((l) => [l.variant_id, l.unit_price_cents])) } : undefined;
  if (agreed) { const vs = await lockVariants(x, d.lines.map((l) => l.variant_id)); const off = d.lines.filter((l) => vs.get(l.variant_id)!.price_cents !== l.unit_price_cents); if (off.length) await audit(x.req, 'prix_modifie', 'store_sales', null as any, { prix: off.map((l) => `${variantName(vs.get(l.variant_id))} : ${madTxt(vs.get(l.variant_id)!.price_cents)}`) }, { prix: off.map((l) => `${variantName(vs.get(l.variant_id))} : ${madTxt(l.unit_price_cents)}`) }, null, x.c as any); }
  const total = d.lines.reduce((a, l) => a + l.qty * l.unit_price_cents, 0); return S.createSale(x, { sale_date: d.date, customer_id: customer, lines: d.lines, notes: d.notes, payments: [{ method_id: d.method_id, amount_cents: total }] }, agreed);
}
export const createSale = (x: Ctx, d: SaleIn) => sell(x, d);
export const cancelSale = (x: Ctx, id: any, reason: string) => S.cancelSale(solo(x), id, { reason });
/** Correction : l'ancienne vente est annulée et remplacée dans la même transaction ; les deux restent dans l'historique, liées. */
export async function correctSale(x: Ctx, id: any, d: SaleIn) {
  const s = await one(x.c, 'SELECT * FROM store_sales WHERE id=$1 AND club_id=$2', [id, x.clubId]); if (!s) throw new HttpError(404, 'Vente introuvable.'); if (!(await correctable(x.c, s))) throw new HttpError(409, 'Cette vente comporte une remise, un avoir, un retour ou un règlement partiel : elle se corrige dans la gestion complète du Store.');
  const items = async (sale: number) => (await all(x.c, 'SELECT label, qty, unit_price_cents FROM store_sale_lines WHERE sale_id=$1 ORDER BY id', [sale])).map((l) => `${l.qty} × ${l.label} à ${madTxt(l.unit_price_cents)}`); const was = await items(s.id);
  await S.cancelSale(solo(x), id, { reason: d.reason! }); const n = await sell(x, { ...d, date: d.date ?? s.sale_date }, s.customer_id); await x.c.query('UPDATE store_sales SET cancel_reason=$2 WHERE id=$1', [s.id, `Corrigée, remplacée par ${n.number} : ${d.reason}`.slice(0, 500)]);
  await audit(x.req, 'correction', 'store_sales', n.id, { operation: s.number, date: s.sale_date, articles: was, montant: s.net_cents }, { operation: n.number, date: d.date ?? s.sale_date, articles: await items(n.id), montant: n.net_cents }, d.reason!, x.c as any); return n.id as number;
}
export async function correctable(c: Ctx['c'], s: any) {
  if (s.status !== 'validee' || s.discount_cents) return false; const p = await all(c, 'SELECT kind, amount_cents FROM store_sale_payments WHERE sale_id=$1 AND cancelled_at IS NULL', [s.id]);
  return p.length === 1 && p[0].kind === 'paiement' && p[0].amount_cents === s.net_cents && !(await one(c, 'SELECT 1 FROM store_returns WHERE sale_id=$1 UNION ALL SELECT 1 FROM store_orders WHERE sale_id=$1', [s.id]));
}

// ------------------------------------------------------------ Distributions internes : plusieurs articles pour un groupe, sous un seul numéro
export interface GiveIn { date: string; space: Space; team_id?: number | null; youth_category_id?: number | null; group?: string | null; recipient?: string | null; motive: string; notes?: string | null; reason?: string | null; lines: { variant_id: number; qty: number }[] }
/** Équipe ou catégorie du club, ou groupe écrit librement. Le stock de l'espace choisi, et lui seul, est utilisé. */
export async function createGive(x: Ctx, d: GiveIn) {
  const vs = await lockVariants(x, d.lines.map((l) => l.variant_id)); const off = [...vs.values()].find((v) => v.destination !== d.space); if (off) throw new HttpError(409, `« ${variantName(off)} » n’est pas dans le stock « ${DESTINATIONS[d.space]} » : choisissez un article de cet espace, ou transférez-le d’abord.`);
  const kind = d.youth_category_id ? 'categorie' as const : 'equipe' as const;
  return (await E.createIssues(x, { date: d.date, notes: d.notes, reason: d.motive, recipient: d.recipient, beneficiaries: [{ kind, team_id: d.youth_category_id ? null : d.team_id, youth_category_id: d.youth_category_id, name: d.youth_category_id || d.team_id ? null : d.group, lines: d.lines }] }))[0];
}
/** Correction : comme pour une vente, l'ancienne distribution est annulée et remplacée dans la même transaction. */
export async function correctGive(x: Ctx, id: any, d: GiveIn) {
  const b = await E.issueDetail(x.c, x.clubId, id); if (!['equipe', 'categorie'].includes(b.kind)) throw new HttpError(409, 'Cette remise est nominative : annulez-la ou enregistrez une restitution, puis saisissez-en une nouvelle.'); const reason = d.reason!.trim(); await E.cancelIssue(x, id, reason); const n = await E.issueDetail(x.c, x.clubId, await createGive(x, d));
  await x.c.query('UPDATE store_issues SET cancel_reason=$2 WHERE id=$1', [b.id, `Corrigée, remplacée par ${n.number} : ${reason}`.slice(0, 500)]);
  const view = (i: any) => ({ operation: i.number, date: i.issue_date, espace: i.space_label, beneficiaire: i.beneficiary, responsable: i.recipient, motif: i.reason, remarque: i.notes, articles: i.lines.map((l: any) => `${l.qty} × ${l.label}`) }); await audit(x.req, 'correction', 'store_issues', n.id, view(b), view(n), reason, x.c as any); return n.id as number;
}

// ------------------------------------------------------------ Tableau de bord et liste du stock
export async function stockList(clubId: number, near: number) {
  return byProduct(await stockVariants(clubId, near, { scope: 'tous' }), near).map((p) => { const v = p.variants[0]; return { product_id: p.product_id, space: p.destination, main_space: v.main_space, name: p.name, sku: p.sku, category_id: v.category_id, category: p.category, photo_id: v.photo_id, qty: p.qty, value_cents: p.value_cents, min_stock: p.min_stock, sellable: p.sellable, used: p.used, price_cents: Math.min(...p.variants.map((y) => y.price_cents)), purchase_price_cents: v.purchase_price_cents, unit_cost_cents: p.variants.map((y) => y.last_cost_cents).find((c) => c != null) ?? v.purchase_price_cents,
    level: p.qty <= 0 ? 'rupture' : p.min_stock != null && p.qty <= p.min_stock ? 'bas' : 'ok', variants: p.variants.filter((y) => y.active || y.qty).map((y) => ({ variant_id: y.variant_id, size: y.size, color: y.color, model: y.model, label: y.variant_label, qty: y.qty, available: y.available, price_cents: y.price_cents, unit_cost_cents: y.last_cost_cents ?? y.purchase_price_cents, active: y.active })) }; });
}
export async function dashboard(clubId: number, near: number, from: string, to: string) {
  const list = await stockList(clubId, near); const f = { clubId, from, to, space: 'store' as const }; const s = (await figures(f))[0]; const n = await salesCount(f); const live = list.filter((p) => p.sellable);
  const sup = (await q<any>(`SELECT COUNT(DISTINCT r.id)::int n, COALESCE(SUM(l.cost_cents),0)::bigint total, COALESCE(SUM(l.qty_received-l.qty_refused),0)::int units FROM store_receptions r JOIN store_reception_lines l ON l.reception_id=r.id WHERE r.club_id=$1 AND r.status='validee' AND r.reception_date BETWEEN $2 AND $3`, [clubId, from, to]))[0];
  const old = (await q<any>(`SELECT (SELECT COUNT(*) FROM store_purchase_orders WHERE club_id=$1 AND status NOT IN ('receptionnee','annulee'))::int commandes, (SELECT COUNT(*) FROM store_receptions WHERE club_id=$1 AND status='en_controle')::int receptions, (SELECT COUNT(*) FROM store_orders WHERE club_id=$1 AND status IN ('en_attente','confirmee','prete'))::int clients,
    (SELECT COUNT(*) FROM store_transfers WHERE club_id=$1 AND status='en_attente')::int transferts, (SELECT COUNT(*) FROM store_inventories WHERE club_id=$1 AND status IN ('en_cours','a_valider'))::int inventaires, (SELECT COUNT(*) FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id WHERE t.club_id=$1 AND l.final_state IS NULL)::int retours`, [clubId]))[0];
  const low = live.flatMap((p) => { const out = p.variants.filter((v) => v.active && v.qty <= 0 && v.label).map((v) => v.label); const base = { product_id: p.product_id, space: p.space, name: p.name, qty: p.qty, min_stock: p.min_stock }; return p.level !== 'ok' ? [{ ...base, level: p.level, detail: null as string | null }] : p.used && out.length ? [{ ...base, level: 'taille', detail: out.join(', ') }] : []; }).sort((a, b) => ['rupture', 'bas', 'taille'].indexOf(a.level) - ['rupture', 'bas', 'taille'].indexOf(b.level) || a.name.localeCompare(b.name, 'fr'));
  return { from, to, products: new Set(live.map((p) => p.product_id)).size, units: list.reduce((a, p) => a + p.qty, 0), value_cents: list.reduce((a, p) => a + p.value_cents, 0), supplies: { count: sup.n, units: sup.units, total_cents: sup.total }, sales: { count: n.count, units: s.units, net_cents: s.net, margin_cents: s.margin_cents }, low, by_space: DEST_KEYS.map((k) => ({ space: k, units: list.filter((p) => p.space === k).reduce((a, p) => a + p.qty, 0) })), pending: old, pending_count: Object.values(old).reduce((a: number, b: any) => a + b, 0) };
}
