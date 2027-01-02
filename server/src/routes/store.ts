// Store officiel & gestion du stock : paramètres, catalogue, stock, mouvements, inventaires, tableaux de bord et rapports.
// Ventes, commandes clients, clients et retours : store-sales.ts ; fournisseurs et achats : store-purchases.ts.
// Toutes ces routes partagent le même routeur : le contrôle du département placé en tête s'applique donc à chacune.
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { one, pool, q, tx } from '../db/index.js';
import { ah, audit, HttpError, parse, requirePerm, userCan } from '../lib/http.js';
import { scopeOf } from '../lib/scope.js';
import { deleteAttachmentIfUnused, readAttachment, storeAttachment } from '../lib/storage.js';
import { clubBrand } from '../lib/pdf.js';
import { todayCasablanca } from '../lib/kpi-core.js';
import { imageMime } from './core.js';
import { scopeParam, zSpace, action, filterOf, opt, page, qs, refreshAlerts, requireAny, seesAllSales, seesCosts, settings, withNote, withReason, zDate, zId, zMoney, zNote, zPrice, zQty, zReason, zRef, zText } from '../lib/store-http.js';
import { all, once, one as first, setupStore, switchValuation, type Ctx } from '../lib/store.js';
import { CONDITIONS, DEST_KEYS, DESTINATIONS, INVENTORY_STATUS, ISSUE_CONDITIONS, ISSUE_KINDS, MOVE_TYPES, FINANCE_MODES, ORDER_STATUS, ORIGINS, PAYMENT_STATUS, PO_STATUS, PRODUCT_STATUS, RETURN_MOTIVES, SALE_STATUS, SETTLEMENTS, SPACE_KINDS, STOCK_STATES, TERM_TRIGGERS, TRANSFER_STATUS, VALUATION_LABELS, VAT_RATES } from '../lib/store-core.js';
import * as K from '../lib/store-catalog.js';
import * as I from '../lib/store-inventories.js';
import * as T from '../lib/store-stats.js';
import { ALERT_LABELS, currentAlerts } from '../lib/store-alerts.js';
import { buildReport, reportPdf, reportXlsx, STORE_REPORTS } from '../lib/store-reports.js';
import { inventoryDetail, inventoryList, moveList, MOVE_SQL, productDetail, productList, withoutCosts } from '../lib/store-views.js';
import { storeSalesRoutes } from './store-sales.js';
import { storePurchaseRoutes } from './store-purchases.js';
import { storeEquipmentRoutes } from './store-equipment.js';
import { storeHistoryRoutes } from './store-history.js';
import { storeSimpleRoutes } from './store-simple.js';
import * as Z from '../lib/store-sizes.js';
import { initialBreakdown } from '../lib/store-initial.js';

export const store = Router();
const cid = (req: any) => req.user!.club_id as number; const id = (req: any) => qs.int(req.params.id) ?? 0;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024 } });
const STOCK = requireAny('store.stock', 'store.manage', 'store.purchase', 'store.finance.read', 'store.validate');

// Un utilisateur limité à des départements n'accède au Store que si le département du Store en fait partie.
// Les coûts et les marges sont retirés de toute réponse faite à un profil qui n'a accès ni aux achats ni aux finances du Store.
store.use(ah(async (req: any, res: any, next) => {
  if (!/^\/store(\/|$)/.test(req.path)) return next();
  const s = await scopeOf(req);
  if (s) {
    const st = await one<any>('SELECT department_id FROM store_settings WHERE club_id=$1', [cid(req)]);
    if (!st || !s.deps.includes(st.department_id)) throw new HttpError(403, 'Accès limité à votre département : le Store n’en fait pas partie.');
  }
  if (req.user && !seesCosts(req)) { const json = res.json.bind(res); res.json = (o: any) => json(withoutCosts(o)); }
  next();
}));

// ------------------------------------------------------------ Paramètres
store.get('/store/meta', requirePerm('store.read'), ah(async (req, res) => {
  const c = cid(req); const can = (p: any) => userCan(req, p);
  const st = await one<any>('SELECT s.*, d.name department_name, a.name cash_account_name FROM store_settings s JOIN departments d ON d.id=s.department_id JOIN bank_accounts a ON a.id=s.cash_account_id WHERE s.club_id=$1', [c]);
  const accounts = can('settings.manage') || can('store.pay') || can('store.purchase') ? await q(`SELECT id, name, type, opening_date, active FROM bank_accounts WHERE club_id=$1 AND active ORDER BY type DESC, name`, [c]) : [];
  const labels = { move_types: MOVE_TYPES, po: PO_STATUS, order: ORDER_STATUS, sale: SALE_STATUS, motives: RETURN_MOTIVES, settlements: SETTLEMENTS, conditions: CONDITIONS, inventory: INVENTORY_STATUS, stock: STOCK_STATES, product: PRODUCT_STATUS, valuation: VALUATION_LABELS, alerts: ALERT_LABELS, destinations: DESTINATIONS, space_keys: DEST_KEYS, space_kinds: SPACE_KINDS, transfer: TRANSFER_STATUS, origins: ORIGINS, payment_status: PAYMENT_STATUS, finance_modes: FINANCE_MODES, issue_kinds: ISSUE_KINDS, issue_conditions: ISSUE_CONDITIONS, term_triggers: TERM_TRIGGERS, vat_rates: VAT_RATES };
  if (!st) return void res.json({ initialized: false, settings: null, accounts, labels });
  const full = can('settings.manage') || can('store.manage') || can('store.finance.read');
  const pub = { store_name: st.store_name, near_min_pct: st.near_min_pct, seller_max_discount_pct: Number(st.seller_max_discount_pct), separation_duties: st.separation_duties, default_vat_rate: Number(st.default_vat_rate), allow_forced_exit: st.allow_forced_exit };
  const admin = can('settings.manage');
  res.json({
    initialized: true, school_ready: !!(await one('SELECT 1 FROM school_settings WHERE club_id=$1', [c])),
    ...(admin ? { expense_categories: await q(`SELECT id, name FROM categories WHERE club_id=$1 AND kind='depense' ORDER BY sort, name`, [c]), departments: await q('SELECT id, name FROM departments WHERE club_id=$1 ORDER BY name', [c]) } : {}), settings: full ? { ...pub, valuation: st.valuation, department_name: st.department_name, cash_account_id: st.cash_account_id, cash_account_name: st.cash_account_name, receipt_footer: st.receipt_footer, team_category_id: st.team_category_id, team_department_id: st.team_department_id, youth_category_id: st.youth_category_id, youth_department_id: st.youth_department_id } : pub, accounts, labels,
    categories: await q('SELECT id, parent_id, name, sort, active FROM store_categories WHERE club_id=$1 ORDER BY sort, name', [c]),
    sizes: await Z.sizeRows(pool, c),
    payment_methods: await q(`SELECT m.id, m.code, m.label, m.active, m.sort${full ? ', m.account_id, a.name account_name' : ''} FROM store_payment_methods m LEFT JOIN bank_accounts a ON a.id=m.account_id WHERE m.club_id=$1${full ? '' : ' AND m.active'} ORDER BY m.sort, m.label`, [c]),
    suppliers: full || can('store.purchase') ? await q('SELECT s.id, t.name, s.status FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1 ORDER BY t.name', [c]) : [],
    sellers: seesAllSales(req) ? await q('SELECT u.id, u.full_name name FROM users u WHERE u.club_id=$1 AND EXISTS (SELECT 1 FROM store_sales s WHERE s.seller_id=u.id) ORDER BY u.full_name', [c]) : [],
    today: todayCasablanca(),
  });
}));
store.post('/store/setup', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(z.object({ start_date: opt(zDate), cash_account_id: opt(zId), bank_account_id: opt(zId), valuation: z.enum(['cmp', 'fifo']).optional() }), req.body ?? {});
  const created = await tx(async (c) => {
    await c.query('SELECT 1 FROM clubs WHERE id=$1 FOR UPDATE', [cid(req)]);   // deux initialisations simultanées : la seconde ne recrée rien
    const list = await setupStore(c, cid(req), req.user.id, { ...d, start_date: d.start_date ?? todayCasablanca() });
    await audit(req, 'initialisation', 'store_settings', cid(req), null, { cree: list }, null, c); return list;
  });
  res.status(201).json({ created });
}));
store.put('/store/settings', requirePerm('settings.manage'), action(z.object({
  store_name: zText(80).min(2), cash_account_id: zId, valuation: z.enum(['cmp', 'fifo']), near_min_pct: z.number().int().min(0).max(300), seller_max_discount_pct: z.number().min(0).max(100), separation_duties: z.boolean(), receipt_footer: opt(zText(300)), reason: opt(zText(300)),
  team_category_id: opt(zId), team_department_id: opt(zId), youth_category_id: opt(zId), youth_department_id: opt(zId), allow_forced_exit: z.boolean().optional(), default_vat_rate: z.number().min(0).max(100).optional(),
}), async (x, d, req) => {
  const a = await first(x.c, 'SELECT type FROM bank_accounts WHERE id=$1 AND club_id=$2 AND active', [d.cash_account_id, x.clubId]); if (a?.type !== 'caisse') throw new HttpError(400, 'La caisse du Store doit être un compte de type « caisse » actif.');
  for (const k of [d.team_category_id, d.youth_category_id]) if (k && !(await first(x.c, `SELECT 1 FROM categories WHERE id=$1 AND club_id=$2 AND kind='depense'`, [k, x.clubId]))) throw new HttpError(400, 'Catégorie de dépenses inconnue.');
  if ([d.team_category_id, d.youth_category_id].includes(x.st.purchase_category_id)) throw new HttpError(400, 'Choisissez une autre catégorie que les achats de marchandises du Store : les équipements n’entrent pas dans son résultat.');
  for (const k of [d.team_department_id, d.youth_department_id]) if (k && !(await first(x.c, 'SELECT 1 FROM departments WHERE id=$1 AND club_id=$2', [k, x.clubId]))) throw new HttpError(400, 'Service inconnu.');
  await switchValuation(x, d.valuation);
  const row = await first(x.c, 'UPDATE store_settings SET store_name=$2, cash_account_id=$3, valuation=$4, near_min_pct=$5, seller_max_discount_pct=$6, separation_duties=$7, receipt_footer=$8, updated_by=$9, team_category_id=$10, team_department_id=$11, default_vat_rate=$12, youth_category_id=$13, youth_department_id=$14, allow_forced_exit=$15, updated_at=now() WHERE club_id=$1 RETURNING *',
    [x.clubId, d.store_name, d.cash_account_id, d.valuation, d.near_min_pct, d.seller_max_discount_pct, d.separation_duties, d.receipt_footer ?? null, x.userId, d.team_category_id === undefined ? x.st.team_category_id : d.team_category_id, d.team_department_id === undefined ? x.st.team_department_id : d.team_department_id, d.default_vat_rate ?? x.st.default_vat_rate, d.youth_category_id === undefined ? x.st.youth_category_id : d.youth_category_id, d.youth_department_id === undefined ? x.st.youth_department_id : d.youth_department_id, d.allow_forced_exit ?? x.st.allow_forced_exit]);
  await audit(req, 'update', 'store_settings', x.clubId, x.st, row, d.reason ?? null, x.c as any); return row;
}, { stock: true }));

const method = z.object({ label: zText(60).min(2), account_id: opt(zId), active: z.boolean(), sort: z.number().int().min(0).max(1000).optional() });
async function saveMethod(x: Ctx, mid: any | null, d: z.infer<typeof method>) {
  if (d.active && !d.account_id) throw new HttpError(400, 'Choisissez le compte crédité par ce mode de paiement avant de l’activer.');
  if (d.account_id && !(await first(x.c, 'SELECT 1 FROM bank_accounts WHERE id=$1 AND club_id=$2 AND active', [d.account_id, x.clubId]))) throw new HttpError(400, 'Compte invalide ou inactif.');
  const before = mid == null ? null : await first(x.c, 'SELECT * FROM store_payment_methods WHERE id=$1 AND club_id=$2 FOR UPDATE', [mid, x.clubId]); if (mid != null && !before) throw new HttpError(404, 'Mode de paiement introuvable.');
  const row = before ? await first(x.c, 'UPDATE store_payment_methods SET label=$2, account_id=$3, active=$4, sort=COALESCE($5,sort) WHERE id=$1 RETURNING *', [before.id, d.label, d.account_id ?? null, d.active, d.sort ?? null])
    : await first(x.c, `INSERT INTO store_payment_methods(club_id,code,label,account_id,active,sort) VALUES ($1,'autre',$2,$3,$4,COALESCE($5,50)) RETURNING *`, [x.clubId, d.label, d.account_id ?? null, d.active, d.sort ?? null]);
  await audit(x.req, before ? 'update' : 'create', 'store_payment_methods', row.id, before, row, null, x.c as any); return row;
}
store.post('/store/payment-methods', requirePerm('settings.manage'), action(method, (x, d) => saveMethod(x, null, d), { status: 201 }));
store.put('/store/payment-methods/:id', requirePerm('settings.manage'), action(method, (x, d, req) => saveMethod(x, req.params.id, d)));

const category = z.object({ name: zText(80).min(2), parent_id: opt(zId), sort: z.number().int().min(0).max(1000).optional(), active: z.boolean().optional() });
store.post('/store/categories', requirePerm('store.manage'), action(category, async (x, d, req) => {
  if (d.parent_id) { const p = await first(x.c, 'SELECT parent_id FROM store_categories WHERE id=$1 AND club_id=$2', [d.parent_id, x.clubId]); if (!p || p.parent_id) throw new HttpError(400, 'Catégorie principale invalide.'); }
  const row = await first(x.c, 'INSERT INTO store_categories(club_id,parent_id,name,sort) VALUES ($1,$2,$3,$4) RETURNING *', [x.clubId, d.parent_id ?? null, d.name, d.sort ?? 50]);
  await audit(req, 'create', 'store_categories', row.id, null, row, null, x.c as any); return row;
}, { status: 201 }));
store.put('/store/categories/:id', requirePerm('store.manage'), action(category, async (x, d, req) => {
  const b = await first(x.c, 'SELECT * FROM store_categories WHERE id=$1 AND club_id=$2 FOR UPDATE', [req.params.id, x.clubId]); if (!b) throw new HttpError(404, 'Catégorie introuvable.');
  const row = await first(x.c, 'UPDATE store_categories SET name=$2, sort=$3, active=$4 WHERE id=$1 RETURNING *', [b.id, d.name, d.sort ?? b.sort, d.active ?? b.active]);
  await audit(req, 'update', 'store_categories', b.id, b, row, null, x.c as any); return row;
}));
// tailles : liste libre, sans limite de nombre ; l'ordre, la famille et les catégories servent à l'affichage et à la saisie
const zLabel = zText(30).min(1, 'Nom de la taille obligatoire'); const size = z.object({ label: zLabel, family: opt(zText(60)), sort: z.number().int().min(0).max(1000000).optional(), active: z.boolean().optional() });
store.post('/store/sizes', requirePerm('store.manage'), action(size.extend({ category_id: opt(zId) }), (x, d) => Z.createSize(x, d), { status: 201 }));
store.post('/store/sizes/batch', requirePerm('store.manage'), action(z.object({ labels: z.array(zText(30)).min(1).max(500), family: opt(zText(60)) }), (x, d) => Z.createSizes(x, d), { status: 201 }));
store.put('/store/sizes/order', requirePerm('store.manage'), action(z.object({ ids: z.array(zId) }), async (x, d) => { await Z.orderSizes(x, d.ids); return { ok: true }; }));
store.put('/store/sizes/:id', requirePerm('store.manage'), action(size, (x, d, req) => Z.updateSize(x, req.params.id, d)));
store.post('/store/sizes/:id/delete', requirePerm('store.manage'), action(null, async (x, _d, req) => { await Z.deleteSize(x, req.params.id); return { ok: true }; }));
store.put('/store/categories/:id/sizes', requirePerm('store.manage'), action(z.object({ size_ids: z.array(zId) }), async (x, d, req) => { await Z.setCategorySizes(x, req.params.id, d.size_ids); return { ok: true }; }));

// ------------------------------------------------------------ Catalogue
const threshold = opt(z.number().int().min(0).max(1000000));
const variant = z.object({ size_id: opt(zId), color: opt(zText(40)), model: opt(zText(60)), barcode: opt(zText(60)), sale_price_cents: opt(zPrice), min_stock: threshold, max_stock: threshold, active: z.boolean().optional(), space: zSpace.optional() });
const product = z.object({
  sku: opt(z.string().trim().max(40).regex(/^[A-Za-z0-9._/-]*$/, 'Référence : lettres, chiffres, point, tiret et barre oblique')), name: zText(150).min(2, 'Nom obligatoire'), description: opt(zText(2000)), category_id: zId, subcategory_id: opt(zId), barcode: opt(zText(60)), supplier_id: opt(zId),
  purchase_price_cents: opt(zMoney), sale_price_cents: zMoney, min_stock: threshold, max_stock: threshold, status: z.enum(['actif', 'inactif']).optional(),
  destination: zSpace.optional(), school_kind: z.enum(['tenue', 'materiel']).optional(),
});
const detail = (x: Ctx, pid: any) => productDetail(x.c, x.clubId, x.st.near_min_pct, pid);
/** Prix d'achat : visible et modifiable avec un droit sur les achats ou les finances ; sinon la valeur existante est conservée. */
async function keepCost(x: Ctx, pid: any | null, d: K.ProductIn): Promise<K.ProductIn> {
  if (seesCosts(x.req)) return d; const b = pid == null ? null : await first(x.c, 'SELECT purchase_price_cents FROM store_products WHERE id=$1 AND club_id=$2', [pid, x.clubId]); return { ...d, purchase_price_cents: b?.purchase_price_cents ?? null };
}
store.get('/store/products', requirePerm('store.read'), ah(async (req, res) => {
  const st = await settings(req); res.json(await productList(pool, cid(req), st.near_min_pct, { q: qs.text(req.query.q), category_id: qs.int(req.query.category), supplier_id: qs.int(req.query.supplier), scope: userCan(req, 'store.manage') ? qs.text(req.query.scope) : undefined, destination: DEST_KEYS.find((k) => k === scopeParam(req)) }));
}));
store.get('/store/products/:id', requirePerm('store.read'), ah(async (req, res) => { const st = await settings(req); res.json(await productDetail(pool, cid(req), st.near_min_pct, id(req))); }));
store.post('/store/products', requirePerm('store.manage'), action(product.extend({ variants: z.array(variant).max(2000).optional(), client_ref: zRef }), async (x, d) =>
  (await once(x, d.client_ref, 'store_products', (n) => detail(x, n) as any, async () => { const { variants, client_ref, ...p } = d; const r = await K.createProduct(x, await keepCost(x, null, p), variants ?? []); return detail(x, r.id) as any; })).row, { status: 201, stock: true }));
store.put('/store/products/:id', requirePerm('store.manage'), action(product, async (x, d, req) => { await K.updateProduct(x, req.params.id, await keepCost(x, req.params.id, d)); return detail(x, req.params.id); }, { stock: true }));
store.post('/store/products/:id/variants', requirePerm('store.manage'), action(variant, async (x, d, req) => { await K.addVariant(x, req.params.id, d); return detail(x, req.params.id); }, { status: 201, stock: true }));
store.put('/store/variants/:id', requirePerm('store.manage'), action(variant, async (x, d, req) => detail(x, (await K.updateVariant(x, req.params.id, d)).product_id), { stock: true }));
store.delete('/store/variants/:id', requirePerm('store.manage'), action(null, async (x, _d, req) => { await K.deleteVariant(x, req.params.id); }, { stock: true }));
for (const [path, state] of [['archive', 'archive'], ['restore', 'restore'], ['delete', 'delete']] as const)
  store.post(`/store/products/:id/${path}`, requirePerm('store.manage'), action(z.object({ reason: state === 'restore' ? opt(zText(300)) : zReason }), async (x, d: any, req) => { await K.setProductState(x, req.params.id, state, d.reason); return { ok: true }; }, { stock: true }));
// Photo : JPEG ou PNG, servie aux utilisateurs du Store uniquement
store.post('/store/products/:id/photo', requirePerm('store.manage'), upload.single('file') as any, action(null, async (x, _d, req) => {
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.'); const mime = imageMime(f.buffer); if (!mime) throw new HttpError(400, 'Photo au format JPEG ou PNG uniquement.');
  const p = await K.lockProduct(x, req.params.id); const a = await storeAttachment(x.c as any, x.clubId, x.userId, f.buffer, f.originalname, mime);
  await x.c.query('UPDATE store_products SET photo_id=$2, updated_at=now() WHERE id=$1', [p.id, a.id]); if (p.photo_id) await deleteAttachmentIfUnused(x.c as any, p.photo_id);
  await audit(req, 'update', 'store_products', p.id, { sku: p.sku, photo: p.photo_id }, { sku: p.sku, photo: a.id }, 'Photo du produit', x.c as any); return detail(x, p.id);
}));
store.delete('/store/products/:id/photo', requirePerm('store.manage'), action(null, async (x, _d, req) => {
  const p = await K.lockProduct(x, req.params.id); if (!p.photo_id) return { ok: true }; await x.c.query('UPDATE store_products SET photo_id=NULL, updated_at=now() WHERE id=$1', [p.id]); await deleteAttachmentIfUnused(x.c as any, p.photo_id);
  await audit(req, 'update', 'store_products', p.id, { sku: p.sku, photo: p.photo_id }, { sku: p.sku, photo: null }, 'Photo du produit retirée', x.c as any); return { ok: true };
}));
store.get('/store/products/:id/photo', requirePerm('store.read'), ah(async (req, res) => {
  const a = await one<any>('SELECT a.mime, a.storage_name FROM store_products p JOIN attachments a ON a.id=p.photo_id WHERE p.id=$1 AND p.club_id=$2', [id(req), cid(req)]); if (!a) throw new HttpError(404, 'Ce produit n’a pas de photo.');
  res.setHeader('Content-Type', a.mime); res.setHeader('Cache-Control', 'private, max-age=86400'); res.end(await readAttachment(a.storage_name));
}));

// ------------------------------------------------------------ Stock, caisse, réapprovisionnement, alertes
/** Articles en vente, pour la caisse et les commandes clients : prix et quantité disponible par variante. */
store.get('/store/sellable', requirePerm('store.read'), ah(async (req, res) => {
  const st = await settings(req);
  res.json((await T.stockVariants(cid(req), st.near_min_pct)).filter((v) => v.sellable).map((v) => ({ variant_id: v.variant_id, product_id: v.product_id, sku: v.sku, name: v.name, category_id: v.category_id, category: v.category, size: v.size, color: v.color, model: v.model, variant_label: v.variant_label, label: v.label, barcode: v.barcode, product_barcode: v.product_barcode, price_cents: v.price_cents, qty: v.qty, available: v.available, reserved: v.reserved, photo_id: v.photo_id })));
}));
store.get('/store/stock', STOCK, ah(async (req, res) => {
  const st = await settings(req); const rows = T.byProduct(await T.stockVariants(cid(req), st.near_min_pct, { productId: qs.int(req.query.product), categoryId: qs.int(req.query.category), all: req.query.all === '1', scope: scopeParam(req) }), st.near_min_pct); const supplier = qs.int(req.query.supplier);
  res.json(supplier ? rows.filter((r) => r.supplier_id === supplier) : rows);
}));
store.get('/store/replenishment', STOCK, ah(async (req, res) => {
  const st = await settings(req); const rows = T.replenishment(T.byProduct(await T.stockVariants(cid(req), st.near_min_pct, { categoryId: qs.int(req.query.category), scope: scopeParam(req) ?? 'tous' }), st.near_min_pct), st.near_min_pct); const supplier = qs.int(req.query.supplier);
  res.json(supplier ? rows.filter((r) => r.supplier_id === supplier) : rows);
}));
store.get('/store/alerts', requirePerm('store.read'), ah(async (req, res) => {
  const st = await settings(req); await refreshAlerts(cid(req), req.user!.id, 60000);
  res.json((await currentAlerts(cid(req), st.near_min_pct)).filter((a) => a.type !== 'commande' && a.type !== 'inventaire' || ['store.stock', 'store.manage', 'store.purchase', 'store.finance.read', 'store.validate'].some((p) => userCan(req, p as any))).map((a) => ({ ...a, label: ALERT_LABELS[a.type] })));
}));

// ------------------------------------------------------------ Registre des mouvements
store.get('/store/moves', requireAny('store.stock', 'store.manage', 'store.finance.read', 'store.validate'), ah(async (req, res) => {
  res.json(await moveList(pool, cid(req), { from: qs.date(req.query.from), to: qs.date(req.query.to), type: qs.text(req.query.type), direction: qs.text(req.query.direction), product_id: qs.int(req.query.product), variant_id: qs.int(req.query.variant), category_id: qs.int(req.query.category), q: qs.text(req.query.q), forced: req.query.forced === '1', space: DEST_KEYS.find((k) => k === scopeParam(req)) }, page(req)));
}));
store.post('/store/moves', requirePerm('store.stock'), action(z.object({ variant_id: zId, type: z.enum(['reintegration', 'defectueux', 'perte', 'echantillon', 'don']), qty: zQty, reason: zReason, doc_ref: opt(zText(60)), date: opt(zDate), force_note: zNote, client_ref: zRef }), async (x, d) => {
  const load = async (n: number) => (await all(x.c, `${MOVE_SQL} WHERE m.id=$1`, [n]))[0]; return (await once(x, d.client_ref, 'store_moves', load, async () => load((await I.manualMove(x, d)).id))).row;
}, { status: 201, stock: true }));

// ------------------------------------------------------------ Inventaires
const SEE_INV = requireAny('store.stock', 'store.manage', 'store.finance.read', 'store.validate'); const ids = z.array(zId).max(2000).optional();
/** Stock initial : chaque ligne montre les entrées des anciennes commandes, les autres entrées et les sorties connues à la date de référence. */
const invDetail = async (db: any, c: number, n: any) => { const i = await inventoryDetail(db, c, n); if (i.kind !== 'initial') return i; const k = await initialBreakdown(db, i.id); return { ...i, files: await all(db, 'SELECT a.id, a.filename, f.added_at, u.full_name added_by_name FROM store_inventory_files f JOIN attachments a ON a.id=f.attachment_id LEFT JOIN users u ON u.id=f.added_by WHERE f.inventory_id=$1 ORDER BY f.added_at, a.id', [i.id]), lines: i.lines.map((l: any) => ({ ...l, ...k.get(l.id), id: l.id })) }; };
const inv = (x: Ctx, n: any) => invDetail(x.c, x.clubId, n);
store.get('/store/inventories', SEE_INV, ah(async (req, res) => { res.json(await inventoryList(pool, cid(req))); }));
store.get('/store/inventories/:id', SEE_INV, ah(async (req, res) => { res.json(await invDetail(pool, cid(req), id(req))); }));
store.post('/store/inventories', requirePerm('store.stock'), action(z.object({ kind: z.enum(['ouverture', 'physique']), label: opt(zText(120)), inventory_date: opt(zDate), scope: z.object({ space: opt(zSpace), all: z.boolean().optional(), category_ids: ids, product_ids: ids, variant_ids: ids }) }), async (x, d) => inv(x, (await I.createInventory(x, d)).id), { status: 201 }));
store.put('/store/inventories/:id', requirePerm('store.stock'), action(z.object({ label: opt(zText(120)), inventory_date: zDate.optional() }), async (x, d, req) => { await I.updateInventory(x, req.params.id, d); return inv(x, req.params.id); }));
store.put('/store/inventories/:id/counts', requirePerm('store.stock'), action(z.object({ rows: z.array(z.object({ variant_id: zId, counted_qty: z.number().int().min(0).max(1000000).nullable(), justification: opt(zText(300)), unit_cost_cents: opt(zMoney) })).min(1).max(2000) }), async (x, d, req) => { await I.saveCounts(x, req.params.id, d.rows); return inv(x, req.params.id); }));
const step = (path: string, perm: any, schema: any, fn: (x: Ctx, n: any, d: any) => Promise<any>) => store.post(`/store/inventories/:id/${path}`, requirePerm(perm), action<any>(schema, async (x, d, req) => { await fn(x, req.params.id, d); return inv(x, req.params.id); }, { stock: true }));
step('submit', 'store.stock', z.object({ allow_uncounted: z.boolean().optional() }), (x, n, d) => I.submitInventory(x, n, d));
step('validate', 'store.validate', withNote, (x, n, d) => I.validateInventory(x, n, d.note));
step('reopen', 'store.validate', withReason, (x, n, d) => I.reopenInventory(x, n, d.reason));
step('cancel', 'store.stock', withReason, (x, n, d) => I.cancelInventory(x, n, d.reason));

// ------------------------------------------------------------ Tableau de bord, rentabilité, rapprochement
store.get('/store/dashboard', requirePerm('store.read'), ah(async (req, res) => {
  const st = await settings(req); await refreshAlerts(cid(req), req.user!.id, 600000); const { period, filter } = filterOf(req);
  res.json({ ...(await T.dashboard(filter, st.near_min_pct, userCan(req, 'store.finance.read'))), period });
}));
store.get('/store/profitability', requirePerm('store.finance.read'), ah(async (req, res) => {
  const st = await settings(req); const { period, filter } = filterOf(req); const today = todayCasablanca(); const by = (g: any) => T.figures(filter, g).then((r) => r.sort((a, b) => b.net - a.net));
  const [pnl, previous, bridge, products, categories, sellers, sizes, months] = await Promise.all([T.profitability(filter), T.profitability({ ...filter, ...T.previousPeriod(period) }), T.stockBridge(filter), by('product'), by('category'), by('seller'), by('size'), T.monthly(filter, period.to < today ? period.to : today)]);
  res.json({ period, valuation: st.valuation, valuation_label: VALUATION_LABELS[st.valuation], pnl, previous: { ...T.previousPeriod(period), ...previous }, bridge, products, categories, sellers, sizes, months });
}));
store.get('/store/reconciliation', requirePerm('store.finance.read'), ah(async (req, res) => { await settings(req); const { period } = filterOf(req); res.json(await T.reconciliation(cid(req), period.from, period.to)); }));
/** Résumé du Store pour le tableau de bord général du club. */
store.get('/store/summary', requirePerm('store.finance.read'), ah(async (req, res) => {
  const st = await one<any>('SELECT near_min_pct, store_name FROM store_settings WHERE club_id=$1', [cid(req)]); if (!st) return void res.json({ initialized: false });
  const { period, filter } = filterOf(req); const s = (await T.figures(filter))[0]; const n = await T.salesCount(filter); const products = T.byProduct(await T.stockVariants(cid(req), st.near_min_pct), st.near_min_pct);
  res.json({ initialized: true, store_name: st.store_name, period, net: s.net, margin_cents: s.margin_cents, on_sales_pct: s.on_sales_pct, count: n.count, units: s.units, stock_value_cents: products.reduce((a, p) => a + p.value_cents, 0), stock_units: products.reduce((a, p) => a + p.qty, 0), to_replenish: new Set(T.replenishment(products, st.near_min_pct).map((r) => r.product_id)).size });
}));
/** Journal des opérations du Store (extrait du journal d'audit du club). */
store.get('/store/journal', requireAny('audit.read', 'store.validate'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = `club_id=$1 AND entity LIKE 'store\\_%'`; const { limit, offset } = page(req);
  const add = (v: any, f: (n: string) => string) => { if (v) { p.push(v); w += ` AND ${f(`$${p.length}`)}`; } };
  add(qs.text(req.query.entity), (n) => `entity=${n}`); add(qs.date(req.query.from), (n) => `at>=${n}::date`); add(qs.date(req.query.to), (n) => `at<${n}::date+1`); const t = qs.text(req.query.q); add(t && `%${t}%`, (n) => `(user_label ILIKE ${n} OR reason ILIKE ${n} OR action ILIKE ${n} OR after::text ILIKE ${n} OR before::text ILIKE ${n})`);
  res.json({ total: (await one<any>(`SELECT COUNT(*)::int n FROM audit_log WHERE ${w}`, p))!.n, rows: await q(`SELECT id, at, user_label, action, entity, entity_id, before, after, reason FROM audit_log WHERE ${w} ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`, p) });
}));

// ------------------------------------------------------------ Rapports (écran, PDF, Excel)
const allowed = (req: any) => STORE_REPORTS.filter((r) => r.perms.some((p) => userCan(req, p as any)));
store.get('/store/reports', requirePerm('store.read'), ah(async (req, res) => { res.json(allowed(req).map(({ key, label, description, period, filters }) => ({ key, label, description, period, filters: filters ?? [] }))); }));
store.get('/store/reports/:key', requirePerm('store.read'), ah(async (req, res) => {
  const key = String(req.params.key); if (!STORE_REPORTS.some((r) => r.key === key)) throw new HttpError(404, 'Rapport inconnu.');
  if (!allowed(req).some((r) => r.key === key)) throw new HttpError(403, 'Accès refusé : vos droits ne permettent pas de consulter ce rapport.');
  const st = await settings(req); const { period, filter } = filterOf(req); const c = cid(req);
  const named = async (sql: string, v: any, what: string) => (v ? `${what} : ${(await one<any>(sql, [v, c]))?.n ?? 'inconnu'}` : null);
  const filterLabel = (await Promise.all([named('SELECT name n FROM store_categories WHERE id=$1 AND club_id=$2', filter.categoryId, 'Catégorie'), named('SELECT name n FROM store_products WHERE id=$1 AND club_id=$2', filter.productId, 'Produit'), named('SELECT full_name n FROM users WHERE id=$1 AND club_id=$2', filter.sellerId, 'Vendeur'), named('SELECT t.name n FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.id=$1 AND s.club_id=$2', filter.supplierId, 'Fournisseur')])).filter(Boolean).join(' · ');
  const r = await buildReport(key, { clubId: c, from: period.from, to: period.to, filter, filterLabel, near: st.near_min_pct, valuation: st.valuation, money: seesCosts(req), asOf: qs.date(req.query.as_of) ?? null, inventoryId: qs.int(req.query.inventory) ?? null });
  const format = String(req.query.format ?? 'json'); if (format === 'json') return void res.json(r);
  if (format !== 'pdf' && format !== 'xlsx') throw new HttpError(400, 'Format inconnu : json, pdf ou xlsx.');
  const brand = await clubBrand(c); const buf = format === 'pdf' ? await reportPdf(r, brand, req.user!.full_name, st.store_name) : await reportXlsx(r, brand, req.user!.full_name, st.store_name);
  await audit(req, 'export', 'store_reports', key, null, { rapport: r.title, periode: r.subtitle, format });
  res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', `${format === 'pdf' ? 'inline' : 'attachment'}; filename="store-${key}-${period.from}-${period.to}.${format}"`); res.end(buf);
}));

storeSalesRoutes(store);
storePurchaseRoutes(store);
storeEquipmentRoutes(store);
storeHistoryRoutes(store);
storeSimpleRoutes(store);
