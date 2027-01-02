// Routes du Store : fournisseurs, commandes fournisseurs, réceptions, achats directs, factures et paiements.
import type { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { one, pool, q } from '../db/index.js';
import { ah, audit, HttpError, requirePerm, userCan } from '../lib/http.js';
import { readAttachment, storeAttachment } from '../lib/storage.js';
import { clubBrand } from '../lib/pdf.js';
import { todayCasablanca } from '../lib/kpi-core.js';
import { action, opt, page, qs, requireAny, settings, withNote, withReason, zDate, zId, zMoney, zNote, zPrice, zQty, zReason, zRef, zSpace, zText } from '../lib/store-http.js';
import { once, one as first, type Ctx } from '../lib/store.js';
import { executeDeletion } from '../lib/deletion.js';
import * as P from '../lib/store-purchases.js';
import { submitHistoric, validateHistoric } from '../lib/store-history.js';
import { invoiceRows, poDetail, poList, receptionRows, supplierRows } from '../lib/store-views.js';
import { supplierStats } from '../lib/store-stats.js';
import { purchaseOrderPdf } from '../lib/store-docs.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const cid = (req: any) => req.user!.club_id as number;
const READ = requireAny('store.purchase', 'store.finance.read', 'store.validate', 'store.pay');
/** Commandes et réceptions : aussi le magasinier (sans les montants, retirés de la réponse). */
const READ_STOCK = requireAny('store.purchase', 'store.finance.read', 'store.validate', 'store.pay', 'store.stock');

const stockOnly = (req: any) => !['store.purchase', 'store.finance.read', 'store.validate', 'store.pay'].some((p) => userCan(req, p as any));

const supplierSchema = z.object({
  name: zText(150).min(2), ice: opt(zText(20)), legal_name: opt(zText(200)), contact_name: opt(zText(120)), phone: opt(zText(40)), email: opt(z.union([z.literal(''), z.string().trim().email('Adresse e-mail invalide').max(150)])), address: opt(zText(300)),
  tax_info: opt(zText(200)), terms: opt(zText(1000)), lead_days: opt(z.number().int().min(0).max(365)), payment_days: opt(z.number().int().min(0).max(365)), status: z.enum(['actif', 'inactif']).optional(),
});
const poSchema = z.object({
  supplier_id: zId, order_date: opt(zDate), expected_date: opt(zDate), attachment_ids: opt(z.array(zId).max(20)), lines: z.array(z.object({ variant_id: zId, space: opt(zSpace), qty: zQty, unit_cost_cents: zMoney, discount_cents: opt(zMoney), expected_date: opt(zDate) })).min(1, 'Ajoutez au moins un produit').max(600),
  vat_rate: opt(z.number().min(0).max(100)), terms: opt(z.array(z.object({ label: zText(80).min(2), percent: z.number().positive().max(100), due_on: z.enum(['commande', 'livraison', 'date']), due_date: opt(zDate) })).max(12)),
  shipping_cents: opt(zMoney), other_cents: opt(zMoney), other_label: opt(zText(80)), notes: opt(zText(1000)), submit: z.boolean().optional(), client_ref: zRef,
});
const receptionSchema = z.object({
  reception_date: opt(zDate), delivery_ref: opt(zText(60)), notes: opt(zText(1000)), extra_cost_cents: opt(zMoney), client_ref: zRef,
  lines: z.array(z.object({ order_line_id: zId, qty_received: z.number().int().min(0).max(100000), qty_refused: opt(z.number().int().min(0).max(100000)), refusal_reason: opt(zText(300)) })).min(1).max(600),
});
const directSchema = z.object({
  supplier_id: zId, purchase_date: opt(zDate), invoice_no: zText(60).min(1, 'Numéro de facture ou de ticket obligatoire'), due_date: opt(zDate), extra_cost_cents: opt(zMoney), attachment_id: opt(zId), notes: opt(zText(1000)), client_ref: zRef,
  lines: z.array(z.object({ variant_id: zId, space: opt(zSpace), qty: zQty, unit_cost_cents: zMoney })).min(1, 'Ajoutez au moins un produit').max(300),
});
const invoiceSchema = z.object({ supplier_id: opt(zId), invoice_no: zText(60).min(1, 'Numéro de facture obligatoire'), invoice_date: zDate, due_date: opt(zDate), amount_cents: zPrice, attachment_id: opt(zId), final: z.boolean().optional(),
  split: opt(z.object({ premiere: opt(zMoney), ecole: opt(zMoney), jeunes: opt(zMoney), store: opt(zMoney) })) });
const paySchema = z.object({ payment_date: opt(zDate), amount_cents: zPrice, account_id: zId, method: opt(zText(60)) });

const supplierDetail = async (x: Ctx, id: number) => (await supplierRows(x.c, x.clubId, id))[0];
async function checkAttachment(x: Ctx, id: number | null | undefined) {
  if (id != null && !(await first(x.c, 'SELECT 1 FROM attachments WHERE id=$1 AND club_id=$2', [id, x.clubId]))) throw new HttpError(400, 'Pièce jointe introuvable.');
}

export function storePurchaseRoutes(r: Router) {
  // ------------------------------------------------------------ Fournisseurs
  r.get('/store/suppliers', requireAny('store.purchase', 'store.finance.read', 'store.manage'), ah(async (req, res) => {
    const stats = new Map((await supplierStats(cid(req))).map((s) => [s.id, s]));
    res.json((await supplierRows(pool, cid(req))).map((s) => { const x = stats.get(s.id); return { ...s, orders: x?.orders ?? 0, direct: x?.direct ?? 0, units: x?.units ?? 0, refused: x?.refused ?? 0, received_cents: x?.received_cents ?? 0, due_cents: x?.due_cents ?? 0, last_date: x?.last_date ?? null, lead_real: x?.lead_real ?? null, share_pct: x?.share_pct ?? null }; }));
  }));
  r.get('/store/suppliers/:id', requireAny('store.purchase', 'store.finance.read', 'store.manage'), ah(async (req, res) => {
    const id = qs.int(req.params.id) ?? 0; const s = (await supplierRows(pool, cid(req), id))[0]; if (!s) throw new HttpError(404, 'Fournisseur introuvable.');
    const stats = (await supplierStats(cid(req))).find((x) => x.id === id);
    const orders = (await poList(pool, cid(req), { supplier_id: id, today: todayCasablanca() }, { limit: 200, offset: 0 })).rows; const receptions = await receptionRows(pool, cid(req), { supplier_id: id });
    const products = await q(`SELECT id, sku, name, sale_price_cents, purchase_price_cents FROM store_products WHERE club_id=$1 AND supplier_id=$2 AND deleted_at IS NULL ORDER BY name`, [cid(req), id]);
    res.json({ ...s, stats, orders, receptions, invoices: await invoiceRows(pool, cid(req), { supplier_id: id }), products });
  }));
  r.post('/store/suppliers', requirePerm('store.purchase'), action(supplierSchema, async (x, d) => supplierDetail(x, (await P.saveSupplier(x, null, { ...d, email: d.email || null })).id), { status: 201 }));
  r.put('/store/suppliers/:id', requirePerm('store.purchase'), action(supplierSchema, async (x, d, req) => supplierDetail(x, (await P.saveSupplier(x, req.params.id, { ...d, email: d.email || null })).id)));

  // ------------------------------------------------------------ Commandes fournisseurs
  r.get('/store/purchase-orders', READ_STOCK, ah(async (req, res) => {
    // le magasinier ne voit que les commandes passées aux fournisseurs (à recevoir ou déjà reçues), sans aucun montant
    res.json(await poList(pool, cid(req), { status: qs.text(req.query.status), origin: qs.text(req.query.origin), supplier_id: qs.int(req.query.supplier), q: qs.text(req.query.q), today: todayCasablanca(), placed: stockOnly(req), space: qs.text(req.query.space) }, page(req)));
  }));
  r.get('/store/purchase-orders/:id', READ_STOCK, ah(async (req, res) => {
    const o = await poDetail(pool, cid(req), qs.int(req.params.id) ?? 0); if (!stockOnly(req)) return void res.json(o);
    if (!['commandee', 'partielle', 'receptionnee'].includes(o.status)) throw new HttpError(404, 'Commande fournisseur introuvable.'); res.json({ ...o, paid_cents: undefined, history: undefined });
  }));
  r.post('/store/purchase-orders', requirePerm('store.purchase'), action(poSchema, async (x, d) => {
    const load = (id: number) => poDetail(x.c, x.clubId, id);
    return (await once(x, d.client_ref, 'store_purchase_orders', load as any, async () => { const o = await P.savePo(x, null, d); if (d.submit) await P.submitPo(x, o.id); return load(o.id) as any; })).row;
  }, { status: 201, stock: true }));
  r.put('/store/purchase-orders/:id', requirePerm('store.purchase'), action(poSchema, async (x, d, req) => { const o = await P.savePo(x, req.params.id, d); if (d.submit) await P.submitPo(x, o.id); return poDetail(x.c, x.clubId, o.id); }, { stock: true }));
  const step = (path: string, perm: any, schema: any, fn: (x: Ctx, id: any, d: any) => Promise<any>) => r.post(`/store/purchase-orders/:id/${path}`, requirePerm(perm), action<any>(schema, async (x, d, req) => { await fn(x, req.params.id, d); return poDetail(x.c, x.clubId, req.params.id); }, { stock: true }));
  // une ancienne commande suit les mêmes étapes ; sa validation intègre en plus ce qui a déjà été reçu, facturé et payé
  const historic = async (x: Ctx, id: any) => (await first(x.c, 'SELECT origin FROM store_purchase_orders WHERE id=$1 AND club_id=$2', [id, x.clubId]))?.origin === 'historique';
  step('submit', 'store.purchase', null, async (x, id) => ((await historic(x, id)) ? submitHistoric(x, id) : P.submitPo(x, id)));
  step('validate', 'store.validate', z.object({ note: zNote, confirm_expense: z.boolean().optional() }), async (x, id, d) => ((await historic(x, id)) ? validateHistoric(x, id, d) : P.validatePo(x, id, d.note)));
  step('reject', 'store.validate', withReason, (x, id, d) => P.rejectPo(x, id, d.reason));
  step('order', 'store.purchase', z.object({ date: opt(zDate) }), (x, id, d) => P.placePo(x, id, d.date ?? undefined));
  step('cancel', 'store.purchase', withReason, (x, id, d) => P.cancelPo(x, id, d.reason));
  step('close', 'store.purchase', withReason, (x, id, d) => P.closePo(x, id, d.reason));
  step('invoices', 'store.purchase', invoiceSchema, async (x, id, d) => { await checkAttachment(x, d.attachment_id); await P.addInvoice(x, id, d); });
  // tailles précisées après la commande, à quantités et montants inchangés
  step('sizes', 'store.purchase', z.object({ lines: z.array(z.object({ variant_id: zId, space: opt(zSpace), qty: z.number().int().min(0).max(100000) })).min(1).max(600) }), (x, id, d) => P.resizePo(x, id, d.lines));
  // versement : solde les factures de la commande, puis acompte sur ce qui reste à facturer
  step('payments', 'store.pay', paySchema, (x, id, d) => P.payOrder(x, id, d));
  r.post('/store/supplier-payments/:id/cancel', requirePerm('store.pay'), action(withReason, async (x, d, req) => { await P.cancelPayment(x, req.params.id, d.reason); return { ok: true }; }));
  // ------------------------------------------------------------ Commandes annulées : suppression (corbeille) ou archivage
  for (const [path, entity] of [['purchase-orders', 'store_purchase_orders'], ['orders', 'store_orders']] as const) {
    const load = async (x: Ctx, id: any) => { const o = await first(x.c, `SELECT * FROM ${entity} WHERE id=$1 AND club_id=$2 FOR UPDATE`, [id, x.clubId]); if (!o) throw new HttpError(404, 'Commande introuvable.'); return o; };
    /** Refusée hors statut « Annulée » et dès qu'une trace de stock ou de comptabilité existe ; sinon copie complète en corbeille, puis effacement. */
    r.post(`/store/${path}/:id/delete`, requirePerm('store.validate'), action(z.object({ reason: opt(zText(300)) }), async (x, d, req) => { const o = await load(x, req.params.id); return executeDeletion(x.c as any, req, entity, o.id, d.reason ?? `Commande annulée ${o.number} supprimée`); }, { stock: true }));
    for (const [step2, on] of [['archive', true], ['unarchive', false]] as const) r.post(`/store/${path}/:id/${step2}`, requirePerm('store.validate'), action(null, async (x, _d, req) => {
      const o = await load(x, req.params.id); if (o.status !== 'annulee') throw new HttpError(409, 'Seule une commande annulée peut être archivée.');
      await x.c.query(`UPDATE ${entity} SET archived_at=${on ? 'now()' : 'NULL'} WHERE id=$1`, [o.id]); await audit(req, on ? 'archivage' : 'desarchivage', entity, o.id, { numero: o.number, archivee: o.archived_at }, { numero: o.number, archivee: on }, null, x.c as any); return { ok: true };
    }));
  }
  // pièces justificatives d'une commande
  r.post('/store/purchase-orders/:id/files', requirePerm('store.purchase'), action(z.object({ attachment_id: zId }), async (x, d, req) => { await P.attachToPo(x, await P.lockPo(x, req.params.id, null, ''), d.attachment_id); return poDetail(x.c, x.clubId, req.params.id); }));
  r.post('/store/purchase-orders/:id/files/:file/remove', requirePerm('store.purchase'), action(null, async (x, _d, req) => { await P.detachFromPo(x, req.params.id, qs.int(req.params.file) ?? 0); return poDetail(x.c, x.clubId, req.params.id); }));
  r.get('/store/purchase-orders/:id/pdf', requireAny('store.purchase', 'store.finance.read', 'store.validate'), ah(async (req, res) => {
    const o = await poDetail(pool, cid(req), qs.int(req.params.id) ?? 0); const s = (await supplierRows(pool, cid(req), o.supplier_id))[0];
    const buf = await purchaseOrderPdf(o, s, await clubBrand(cid(req)), await settings(req), req.user!.full_name);
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="bon-de-commande-${o.number}.pdf"`); res.end(buf);
  }));

  // ------------------------------------------------------------ Réceptions : contrôle, puis validation (= entrée en stock)
  r.post('/store/purchase-orders/:id/receptions', requirePerm('store.stock'), action(receptionSchema, async (x, d, req) => {
    const load = async (id: number) => (await receptionRows(x.c, x.clubId, { id }))[0];
    return (await once(x, d.client_ref, 'store_receptions', load, async () => load((await P.createReception(x, req.params.id, d)).id))).row;
  }, { status: 201, stock: true }));
  r.get('/store/receptions', READ_STOCK, ah(async (req, res) => { res.json(await receptionRows(pool, cid(req), { status: qs.text(req.query.status), order_id: qs.int(req.query.order), supplier_id: qs.int(req.query.supplier) })); }));
  r.get('/store/receptions/:id', READ_STOCK, ah(async (req, res) => { const x = (await receptionRows(pool, cid(req), { id: qs.int(req.params.id) ?? 0 }))[0]; if (!x) throw new HttpError(404, 'Réception introuvable.'); res.json(x); }));
  r.post('/store/receptions/:id/validate', requirePerm('store.stock'), action(withNote, async (x, d, req) => { await P.validateReception(x, req.params.id, d.note); return (await receptionRows(x.c, x.clubId, { id: req.params.id }))[0]; }, { stock: true }));
  r.post('/store/receptions/:id/cancel', requireAny('store.stock', 'store.purchase', 'store.validate'), action(z.object({ reason: zReason, note: zNote }), async (x, d, req) => {
    const s = await first(x.c, 'SELECT status FROM store_receptions WHERE id=$1 AND club_id=$2', [req.params.id, x.clubId]);
    if (s?.status === 'validee' && !userCan(req, 'store.validate')) throw new HttpError(403, 'Seul un responsable habilité à valider peut annuler une réception déjà entrée en stock.');
    await P.cancelReception(x, req.params.id, d); return (await receptionRows(x.c, x.clubId, { id: req.params.id }))[0];
  }, { stock: true }));
  r.post('/store/direct-purchases', requirePerm('store.purchase'), action(directSchema, async (x, d) => {
    await checkAttachment(x, d.attachment_id); const load = async (id: number) => (await receptionRows(x.c, x.clubId, { id }))[0];
    return (await once(x, d.client_ref, 'store_receptions', load, async () => load((await P.createDirectPurchase(x, d)).id))).row;
  }, { status: 201, stock: true }));

  // ------------------------------------------------------------ Factures et paiements (dépenses du club)
  r.get('/store/purchase-invoices', READ, ah(async (req, res) => { res.json(await invoiceRows(pool, cid(req), { unpaid: req.query.unpaid === '1', supplier_id: qs.int(req.query.supplier) })); }));
  r.post('/store/purchase-invoices/:id/cancel', requirePerm('store.purchase'), action(withReason, async (x, d, req) => { await P.cancelInvoice(x, req.params.id, d.reason); return (await invoiceRows(x.c, x.clubId, { id: req.params.id }))[0]; }));
  r.post('/store/purchase-invoices/:id/payments', requirePerm('store.pay'), action(paySchema, async (x, d, req) => {
    await P.payInvoice(x, req.params.id, d); return (await invoiceRows(x.c, x.clubId, { id: req.params.id }))[0];
  }));

  // ------------------------------------------------------------ Justificatifs (factures, bons de livraison)
  const TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
  const kind = (b: Buffer) => (b.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : null);
  r.post('/store/attachments', requireAny('store.purchase', 'store.stock'), upload.single('file') as any, ah(async (req: any, res) => {
    const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.'); const mime = kind(f.buffer); if (!mime || !TYPES.has(mime)) throw new HttpError(400, 'Type de fichier non autorisé (PDF, JPEG ou PNG).');
    const { storage_name, ...a } = await storeAttachment({ query: async (sql, p) => ({ rows: await q(sql, p) }) }, cid(req), req.user.id, f.buffer, f.originalname, mime);
    await audit(req, 'create', 'attachments', a.id, null, a, 'Justificatif du Store'); res.status(201).json(a);
  }));
  r.get('/store/attachments/:id', READ_STOCK, ah(async (req, res) => {
    const a = await one<any>(`SELECT * FROM attachments a WHERE a.id=$1 AND a.club_id=$2 AND (a.uploaded_by=$3 OR EXISTS (SELECT 1 FROM store_purchase_invoices f WHERE f.attachment_id=a.id) OR EXISTS (SELECT 1 FROM store_receptions x WHERE x.attachment_id=a.id) OR EXISTS (SELECT 1 FROM store_po_files x WHERE x.attachment_id=a.id) OR EXISTS (SELECT 1 FROM store_inventory_files x WHERE x.attachment_id=a.id))`, [qs.int(req.params.id) ?? 0, cid(req), req.user!.id]);
    // le magasinier n'ouvre que ses propres pièces et celles du stock : les factures portent des prix
    if (!a || (stockOnly(req) && a.uploaded_by !== req.user!.id && !(await one('SELECT 1 FROM store_inventory_files WHERE attachment_id=$1', [a.id])))) throw new HttpError(404, 'Pièce introuvable.');
    res.setHeader('Content-Type', a.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(a.filename)}"`); res.end(await readAttachment(a.storage_name));
  }));
}
