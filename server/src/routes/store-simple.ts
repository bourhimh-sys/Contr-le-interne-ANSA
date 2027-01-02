// Routes du Store simplifié : tableau de bord, stock, approvisionnements, ventes.
import type { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/index.js';
import { ah, HttpError, requirePerm, userCan } from '../lib/http.js';
import { action, opt, page, qs, requireAny, seesAllSales, seesCosts, settings, withReason, zDate, zId, zMoney, zPrice, zQty, zReason, zRef, zSpace, zText } from '../lib/store-http.js';
import { once } from '../lib/store.js';
import { periodOf } from '../lib/store-stats.js';
import * as M from '../lib/store-simple.js';
import { cancelIssue, issueDetail, issueFixable } from '../lib/store-equipment.js';
import { purge } from '../lib/store-purge.js';
import { journal } from '../lib/store-history.js';
import { poDetail, saleDetail } from '../lib/store-views.js';

const cid = (req: any) => req.user!.club_id as number; const id = (req: any) => qs.int(req.params.id) ?? 0;
const SUPPLIES = requireAny('store.purchase', 'store.finance.read'); const SALES = requireAny('store.sell', 'store.manage', 'store.finance.read', 'store.validate');
const label = opt(zText(30)); const count = opt(z.number().int().min(0).max(1000000));
const product = z.object({ name: zText(150).min(2, 'Nom du produit obligatoire'), category: zText(80).min(2, 'Catégorie obligatoire'), space: zSpace, purchase_price_cents: opt(zMoney), sale_price_cents: opt(zMoney), min_stock: count });
const newProduct = opt(z.object({ name: zText(150).min(2, 'Nom du produit obligatoire'), category: zText(80).min(2, 'Catégorie obligatoire'), sale_price_cents: opt(zMoney) }));
const supply = z.object({ date: zDate, space: zSpace, supplier: opt(zText(150)), reference: opt(zText(60)), notes: opt(zText(1000)), account_id: opt(zId), confirm: z.boolean().optional(), client_ref: zRef, lines: z.array(z.object({ variant_id: opt(zId), product_id: opt(zId), new_product: newProduct, size: label, color: opt(zText(40)), qty: zQty, unit_cost_cents: zMoney })).min(1, 'Ajoutez au moins un produit').max(300) });
const sale = z.object({ date: opt(zDate), method_id: zId, notes: opt(zText(500)), client_ref: zRef, lines: z.array(z.object({ variant_id: zId, qty: zQty, unit_price_cents: zPrice })).min(1, 'Ajoutez au moins un produit').max(100) });
const give = z.object({ date: zDate, space: z.enum(['premiere', 'ecole', 'jeunes'], 'Choisissez un espace d’équipement : le Store des fans vend, il ne distribue pas'), team_id: opt(zId), youth_category_id: opt(zId), group: opt(zText(150)), recipient: opt(zText(150)), motive: zText(200).min(3, 'Motif de la distribution obligatoire'), notes: opt(zText(500)), client_ref: zRef, lines: z.array(z.object({ variant_id: zId, qty: zQty })).min(1, 'Ajoutez au moins un article').max(300) });

export function storeSimpleRoutes(r: Router) {
  r.get('/store/simple/dashboard', requirePerm('store.read'), ah(async (req, res) => {
    const st = await settings(req); const p = periodOf(qs.text(req.query.period), qs.date(req.query.from), qs.date(req.query.to)); const d = await M.dashboard(cid(req), st.near_min_pct, p.from, p.to);
    const money = userCan(req, 'store.finance.read'); res.json({ ...d, supplies: seesCosts(req) ? d.supplies : undefined, sales: money ? d.sales : { count: d.sales.count, units: d.sales.units } });
  }));
  r.get('/store/simple/stock', requirePerm('store.read'), ah(async (req, res) => { const st = await settings(req); res.json(await M.stockList(cid(req), st.near_min_pct)); }));

  // ------------------------------------------------------------ Produits
  r.post('/store/simple/products', requirePerm('store.manage'), action(product.extend({ variants: opt(z.array(z.object({ size: label, color: opt(zText(40)), qty: count })).max(1000)), client_ref: zRef }), async (x, d) => ({ id: (await once(x, d.client_ref, 'store_products', async (n) => ({ id: n }), async () => ({ id: await M.createProduct(x, d as any) }))).row.id }), { status: 201, stock: true }));
  r.put('/store/simple/products/:id', requirePerm('store.manage'), action(product, async (x, d, req) => { await M.updateProduct(x, req.params.id, d); return { id: id(req) }; }, { stock: true }));
  r.post('/store/simple/products/:id/articles', requirePerm('store.manage'), action(z.object({ size: label, color: opt(zText(40)), space: zSpace }), async (x, d, req) => { await M.addArticle(x, req.params.id, d); return { ok: true }; }, { status: 201 }));
  r.post('/store/simple/adjust', requirePerm('store.stock'), action(z.object({ variant_id: zId, qty: z.number().int().min(0).max(1000000), known_qty: z.number().int(), reason: zReason }), async (x, d) => { await M.adjust(x, d); return { ok: true }; }, { stock: true }));

  // ------------------------------------------------------------ Approvisionnements
  const range = (req: any) => ({ from: qs.date(req.query.from), to: qs.date(req.query.to), q: qs.text(req.query.q) });
  r.get('/store/simple/supplies', SUPPLIES, ah(async (req, res) => { res.json(await M.supplyList(cid(req), { ...range(req), space: qs.text(req.query.space) }, page(req))); }));
  r.get('/store/simple/supplies/:id', SUPPLIES, ah(async (req, res) => { res.json({ ...(await M.supplyDetail(pool, cid(req), id(req))), journal: await journal(cid(req), 'store_receptions', id(req), true) }); }));
  r.post('/store/simple/supplies', requirePerm('store.purchase'), action(supply, async (x, d) => (await once(x, d.client_ref, 'store_receptions', (n) => M.supplyDetail(x.c, x.clubId, n) as any, async () => (await M.supplyDetail(x.c, x.clubId, await M.createSupply(x, d as any))) as any)).row, { status: 201, stock: true }));
  r.put('/store/simple/supplies/:id', requirePerm('store.purchase'), action(supply.extend({ reason: zReason }), async (x, d, req) => { await M.updateSupply(x, req.params.id, d as any); return M.supplyDetail(x.c, x.clubId, req.params.id); }, { stock: true }));
  r.get('/store/simple/supplies/:id/impact', requirePerm('store.purchase'), action(null, async (x, _d, req) => M.supplyImpact(x, req.params.id)));
  r.post('/store/simple/supplies/:id/cancel', requirePerm('store.purchase'), action(withReason, async (x, d, req) => { await M.cancelSupply(x, req.params.id, d.reason); return M.supplyDetail(x.c, x.clubId, req.params.id); }, { stock: true }));

  /** Effacement définitif d'opérations déjà supprimées ; sans liste : toutes celles qui peuvent l'être. */
  r.post('/store/simple/purge', requirePerm('settings.manage'), action(z.object({ kind: z.enum(['supplies', 'bons']), ids: opt(z.array(zId).min(1).max(500)) }), (x, d) => purge(x, d.kind, d.ids)));

  // ------------------------------------------------------------ Bons de commande (liste, versements et annulation : routes des commandes fournisseurs)
  const bon = z.object({ date: zDate, expected_date: opt(zDate), supplier: zText(150).min(2, 'Indiquez le fournisseur'), notes: opt(zText(1000)), vat_rate: z.number().min(0).max(100), terms: opt(z.array(z.object({ label: zText(80).min(2), percent: z.number().positive().max(100), due_on: z.enum(['commande', 'livraison', 'date']), due_date: opt(zDate) })).max(12)), account_id: opt(zId), delivered: z.boolean().optional(), confirm: z.boolean().optional(), client_ref: zRef,
    lines: z.array(z.object({ variant_id: opt(zId), product_id: opt(zId), new_product: newProduct, size: label, color: opt(zText(40)), space: zSpace, qty: zQty, unit_cost_cents: zMoney, expected_date: opt(zDate) })).min(1, 'Ajoutez au moins un article').max(600) });
  r.post('/store/simple/bons', requirePerm('store.purchase'), action(bon, async (x, d) => (await once(x, d.client_ref, 'store_purchase_orders', (n) => poDetail(x.c, x.clubId, n) as any, async () => (await poDetail(x.c, x.clubId, await M.createBon(x, d as any))) as any)).row, { status: 201, stock: true }));
  r.post('/store/simple/bons/:id/deliver', requirePerm('store.stock'), action(z.object({ date: zDate, delivery_ref: opt(zText(60)), invoice_no: opt(zText(60)), client_ref: zRef, lines: z.array(z.object({ order_line_id: zId, qty: z.number().int().min(0).max(100000) })).min(1).max(600) }), async (x, d, req) => (await once(x, d.client_ref, 'bon_livraison', (n) => poDetail(x.c, x.clubId, n) as any, async () => { await M.deliverBon(x, req.params.id, d); return (await poDetail(x.c, x.clubId, req.params.id)) as any; })).row, { stock: true }));
  r.post('/store/simple/bons/:id/sizes', requirePerm('store.purchase'), action(z.object({ lines: z.array(z.object({ variant_id: opt(zId), product_id: opt(zId), size: label, color: opt(z.string().max(40)), model: opt(z.string().max(60)), space: zSpace, qty: z.number().int().min(0).max(100000) })).min(1).max(600) }), async (x, d, req) => { await M.resizeBon(x, req.params.id, d.lines as any); return poDetail(x.c, x.clubId, req.params.id); }, { stock: true }));

  // ------------------------------------------------------------ Ventes (la liste est celle du moteur : /store/sales)
  const detail = async (c: any, clubId: number, n: any) => { const s = await saleDetail(c, clubId, n); return { ...s, correctable: await M.correctable(c, s) }; };
  r.get('/store/simple/sales/:id', SALES, ah(async (req, res) => { const s = await detail(pool, cid(req), id(req)); if (!seesAllSales(req) && s.seller_id !== req.user!.id) throw new HttpError(404, 'Vente introuvable.'); res.json({ ...s, journal: await journal(cid(req), 'store_sales', id(req), seesCosts(req)) }); }));
  r.post('/store/simple/sales', requirePerm('store.sell'), action(sale, async (x, d) => (await once(x, d.client_ref, 'store_sales', (n) => detail(x.c, x.clubId, n) as any, async () => (await detail(x.c, x.clubId, (await M.createSale(x, d as any)).id)) as any)).row, { status: 201, stock: true }));
  r.put('/store/simple/sales/:id', requirePerm('store.validate'), action(sale.extend({ reason: zReason }), async (x, d, req) => detail(x.c, x.clubId, await M.correctSale(x, req.params.id, d as any)), { stock: true }));
  r.post('/store/simple/sales/:id/cancel', requirePerm('store.validate'), action(withReason, async (x, d, req) => { await M.cancelSale(x, req.params.id, d.reason); return detail(x.c, x.clubId, req.params.id); }, { stock: true }));

  // ------------------------------------------------------------ Distributions internes (la liste est celle du moteur : /store/issues)
  const given = async (c: any, clubId: number, n: any) => { const i = await issueDetail(c, clubId, n); return { ...i, fixable: issueFixable(i), editable: issueFixable(i) && ['equipe', 'categorie'].includes(i.kind) }; };
  r.get('/store/simple/distributions/:id', requireAny('store.equip', 'store.manage', 'store.finance.read', 'store.validate'), ah(async (req, res) => { res.json({ ...(await given(pool, cid(req), id(req))), journal: await journal(cid(req), 'store_issues', id(req), seesCosts(req)) }); }));
  r.post('/store/simple/distributions', requirePerm('store.equip'), action(give, async (x, d) => (await once(x, d.client_ref, 'store_issues', (n) => given(x.c, x.clubId, n) as any, async () => (await given(x.c, x.clubId, await M.createGive(x, d as any))) as any)).row, { status: 201, stock: true }));
  r.put('/store/simple/distributions/:id', requirePerm('store.equip'), action(give.extend({ reason: zReason }), async (x, d, req) => given(x.c, x.clubId, await M.correctGive(x, req.params.id, d as any)), { stock: true }));
  r.post('/store/simple/distributions/:id/cancel', requirePerm('store.equip'), action(withReason, async (x, d, req) => { await cancelIssue(x, req.params.id, d.reason); return given(x.c, x.clubId, req.params.id); }, { stock: true }));
}
