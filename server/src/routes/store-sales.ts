// Routes du Store : ventes et tickets, commandes clients, clients, retours, échanges et avoirs.
import type { Router } from 'express';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import { pool } from '../db/index.js';
import { ah, audit, requirePerm } from '../lib/http.js';
import { clubBrand } from '../lib/pdf.js';
import { action, opt, page, qs, requireAny, seesAllSales, settings, withReason, zDate, zId, zMoney, zNote, zPrice, zQty, zReason, zRef, zText } from '../lib/store-http.js';
import { once, type Ctx } from '../lib/store.js';
import * as S from '../lib/store-sales.js';
import { anonymizeCustomer, saveCustomer } from '../lib/store-catalog.js';
import { creditNoteList, customerDetail, customerList, customerLookup, orderDetail, orderList, returnDetail, returnList, saleDetail, saleList } from '../lib/store-views.js';
import { returnPdf, saleA5Pdf, ticketPdf } from '../lib/store-docs.js';

const cid = (req: any) => req.user!.club_id as number; const id = (req: any) => qs.int(req.params.id) ?? 0;
const SALES = requireAny('store.sell', 'store.manage', 'store.finance.read', 'store.validate');
const ORDERS = requireAny('store.sell', 'store.manage', 'store.stock', 'store.finance.read');
const RETURNS = requireAny('store.manage', 'store.stock', 'store.finance.read', 'store.validate');

const line = z.object({ variant_id: zId, qty: zQty, unit_price_cents: zPrice, discount_cents: opt(zMoney) });
const payment = z.object({ method_id: opt(zId), credit_note_id: opt(zId), amount_cents: zPrice, reference: opt(zText(80)), tendered_cents: opt(zMoney) })
  .refine((p) => p.tendered_cents == null || p.tendered_cents >= p.amount_cents, 'La somme remise est inférieure au montant encaissé.');
const payments = z.array(payment).max(6);
const saleSchema = z.object({ sale_date: opt(zDate), customer_id: opt(zId), lines: z.array(line).min(1, 'Ajoutez au moins un produit').max(100), discount_cents: opt(zMoney), discount_reason: opt(zText(200)), payments, due_date: opt(zDate), notes: opt(zText(500)), force_note: zNote, client_ref: zRef });
const orderSchema = z.object({ customer_id: zId, order_date: opt(zDate), expected_date: opt(zDate), lines: z.array(z.object({ variant_id: zId, qty: zQty, unit_price_cents: zPrice })).min(1, 'Ajoutez au moins un produit').max(100), discount_cents: opt(zMoney), discount_reason: opt(zText(200)), notes: opt(zText(500)), confirm: z.boolean().optional(), client_ref: zRef });
const customerSchema = z.object({ last_name: zText(80).min(2, 'Nom obligatoire'), first_name: opt(zText(80)), phone: opt(z.string().trim().max(30).regex(/^[+\d][\d\s().-]*$|^$/, 'Téléphone : chiffres uniquement')), email: opt(z.union([z.literal(''), z.string().trim().email('Adresse e-mail invalide').max(150)])), address: opt(zText(300)), allow_duplicate: z.boolean().optional() });
const returnSchema = z.object({
  return_date: opt(zDate), sale_id: opt(zId), no_sale_reason: opt(zText(300)), customer_id: opt(zId), motive: z.enum(['retour', 'echange_taille', 'echange_modele', 'produit_defectueux']), reason: opt(zText(500)), settlement: z.enum(['remboursement', 'avoir', 'echange']),
  lines: z.array(z.object({ sale_line_id: opt(zId), variant_id: opt(zId), qty: zQty, unit_amount_cents: opt(zPrice), condition: z.enum(['neuf', 'defectueux', 'endommage', 'en_attente']) })).min(1, 'Choisissez au moins un article').max(100),
  refund: opt(z.object({ method_id: zId, reference: opt(zText(80)) })),
  exchange: opt(z.object({ lines: z.array(line).min(1).max(100), discount_cents: opt(zMoney), discount_reason: opt(zText(200)), payments, due_date: opt(zDate), force_note: zNote })), note: zNote, client_ref: zRef,
});
const pdf = (res: any, name: string, buf: Buffer) => { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${name}.pdf"`); res.end(buf); };

export function storeSalesRoutes(r: Router) {
  // ------------------------------------------------------------ Ventes
  r.get('/store/sales', SALES, ah(async (req, res) => {
    res.json(await saleList(pool, cid(req), { from: qs.date(req.query.from), to: qs.date(req.query.to), seller_id: qs.int(req.query.seller), customer_id: qs.int(req.query.customer), q: qs.text(req.query.q), state: qs.text(req.query.state), own: seesAllSales(req) ? null : req.user!.id }, page(req)));
  }));
  r.get('/store/sales/:id', SALES, ah(async (req, res) => { res.json(await saleDetail(pool, cid(req), id(req))); }));
  r.post('/store/sales', requirePerm('store.sell'), action(saleSchema, async (x, d) => {
    const load = (n: number) => saleDetail(x.c, x.clubId, n) as any; return (await once(x, d.client_ref, 'store_sales', load, async () => load((await S.createSale(x, d)).id))).row;
  }, { status: 201, stock: true }));
  r.post('/store/sales/:id/payments', requirePerm('store.sell'), action(z.object({ payments: payments.min(1), date: opt(zDate) }), async (x, d, req) => { await S.paySale(x, req.params.id, d.payments, d.date ?? undefined); return saleDetail(x.c, x.clubId, req.params.id); }));
  r.post('/store/sales/:id/cancel', requirePerm('store.validate'), action(z.object({ reason: zReason, note: zNote }), async (x, d, req) => { await S.cancelSale(x, req.params.id, d); return saleDetail(x.c, x.clubId, req.params.id); }, { stock: true }));
  r.post('/store/sale-payments/:id/correct', requirePerm('store.manage'), action(z.object({ method_id: zId, reference: opt(zText(80)), reason: zReason }), async (x, d, req) => saleDetail(x.c, x.clubId, await S.correctPayment(x, req.params.id, d))));
  // Ticket (80 mm) ou reçu (A5)
  r.get('/store/sales/:id/receipt', SALES, ah(async (req, res) => {
    const s = await saleDetail(pool, cid(req), id(req)); const brand = await clubBrand(cid(req)); const st = await settings(req);
    pdf(res, `${req.query.format === 'a5' ? 'recu' : 'ticket'}-${s.number}`, req.query.format === 'a5' ? await saleA5Pdf(s, brand, st) : await ticketPdf(s, brand, st));
  }));

  // ------------------------------------------------------------ Commandes clients
  r.get('/store/orders', ORDERS, ah(async (req, res) => { res.json(await orderList(pool, cid(req), { q: qs.text(req.query.q), status: qs.text(req.query.status), customer_id: qs.int(req.query.customer) }, page(req))); }));
  r.get('/store/orders/:id', ORDERS, ah(async (req, res) => { res.json(await orderDetail(pool, cid(req), id(req))); }));
  r.post('/store/orders', requirePerm('store.sell'), action(orderSchema, async (x, d) => {
    const load = (n: number) => orderDetail(x.c, x.clubId, n) as any;
    return (await once(x, d.client_ref, 'store_orders', load, async () => { const o = await S.createOrder(x, d); if (d.confirm) await S.confirmOrder(x, o.id); return load(o.id); })).row;
  }, { status: 201 }));
  r.put('/store/orders/:id', requirePerm('store.sell'), action(orderSchema, async (x, d, req) => { await S.updateOrder(x, req.params.id, d); if (d.confirm) await S.confirmOrder(x, req.params.id); return orderDetail(x.c, x.clubId, req.params.id); }));
  const step = (path: string, guard: any, schema: any, fn: (x: Ctx, n: any, d: any) => Promise<any>, stock = false) => r.post(`/store/orders/:id/${path}`, guard, action<any>(schema, async (x, d, req) => { await fn(x, req.params.id, d); return orderDetail(x.c, x.clubId, req.params.id); }, { stock }));
  step('confirm', requirePerm('store.sell'), null, (x, n) => S.confirmOrder(x, n));
  step('ready', requireAny('store.sell', 'store.stock'), null, (x, n) => S.readyOrder(x, n));
  step('cancel', requirePerm('store.sell'), withReason, (x, n, d) => S.cancelOrder(x, n, d.reason));
  step('deliver', requirePerm('store.sell'), z.object({ payments, due_date: opt(zDate), force_note: zNote }), (x, n, d) => S.deliverOrder(x, n, d), true);

  // ------------------------------------------------------------ Clients
  r.get('/store/customers/search', requireAny('store.sell', 'store.manage'), ah(async (req, res) => { const t = qs.text(req.query.q); res.json(t && t.length >= 2 ? await customerLookup(pool, cid(req), t) : []); }));
  r.get('/store/customers/export', requirePerm('store.manage'), ah(async (req, res) => {
    const { rows } = await customerList(pool, cid(req), {}, { limit: 20000, offset: 0 }); const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Clients');
    ws.columns = [['Identifiant', 14], ['Nom', 22], ['Prénom', 20], ['Téléphone', 18], ['E-mail', 28], ['Ventes', 10], ['Commandes', 12], ['Achats nets (MAD)', 18], ['Dernier achat', 14], ['Reste dû (MAD)', 16], ['Avoir disponible (MAD)', 20]].map(([header, width]) => ({ header: header as string, width: width as number }));
    const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A2E' } }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const k of rows) ws.addRow([k.code, k.last_name, k.first_name, k.phone, k.email, k.sales_count, k.orders_count, k.total_net_cents / 100, k.last_purchase ? new Date(`${k.last_purchase}T00:00:00Z`) : null, k.rest_cents / 100, k.credit_cents / 100]);
    for (const c of [8, 10, 11]) ws.getColumn(c).numFmt = '#,##0.00'; ws.getColumn(9).numFmt = 'dd/mm/yyyy';
    await audit(req, 'export', 'store_customers', null, null, { clients: rows.length, format: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', 'attachment; filename="clients-store.xlsx"'); res.end(Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer));
  }));
  r.get('/store/customers', requirePerm('store.manage'), ah(async (req, res) => { res.json(await customerList(pool, cid(req), { q: qs.text(req.query.q), anonymized: req.query.anonymized === '1' }, page(req))); }));
  r.get('/store/customers/:id', requirePerm('store.manage'), ah(async (req, res) => { res.json(await customerDetail(pool, cid(req), id(req))); }));
  // un vendeur peut créer un client ; les coordonnées complètes restent réservées au responsable
  r.post('/store/customers', requireAny('store.sell', 'store.manage'), action(customerSchema, async (x, d) => { const k = await saveCustomer(x, null, { ...d, phone: d.phone || null, email: d.email || null }); return { id: k.id, code: k.code, name: [k.last_name, k.first_name].filter(Boolean).join(' ') }; }, { status: 201 }));
  r.put('/store/customers/:id', requirePerm('store.manage'), action(customerSchema, async (x, d, req) => { await saveCustomer(x, req.params.id, { ...d, phone: d.phone || null, email: d.email || null }); return customerDetail(x.c, x.clubId, req.params.id); }));
  r.post('/store/customers/:id/anonymize', requirePerm('store.manage'), action(withReason, async (x, d, req) => { await anonymizeCustomer(x, req.params.id, d.reason); return customerDetail(x.c, x.clubId, req.params.id); }));

  // ------------------------------------------------------------ Retours, échanges, avoirs
  r.get('/store/returns', RETURNS, ah(async (req, res) => { res.json(await returnList(pool, cid(req), { from: qs.date(req.query.from), to: qs.date(req.query.to), q: qs.text(req.query.q), pending: req.query.pending === '1' }, page(req))); }));
  r.get('/store/returns/:id', RETURNS, ah(async (req, res) => { res.json(await returnDetail(pool, cid(req), id(req))); }));
  r.post('/store/returns', requirePerm('store.manage'), action(returnSchema, async (x, d) => {
    const load = (n: number) => returnDetail(x.c, x.clubId, n) as any; return (await once(x, d.client_ref, 'store_returns', load, async () => load((await S.createReturn(x, d as S.ReturnIn)).id))).row;
  }, { status: 201, stock: true }));
  // contrôle d'un produit retourné : par le responsable ou le magasinier
  r.post('/store/return-lines/:id/decide', requireAny('store.manage', 'store.stock'), action(z.object({ state: z.enum(['revendable', 'defectueux', 'endommage']), note: zNote }), async (x, d, req) => returnDetail(x.c, x.clubId, await S.decideReturnLine(x, req.params.id, d)), { stock: true }));
  r.get('/store/returns/:id/document', RETURNS, ah(async (req, res) => { const t = await returnDetail(pool, cid(req), id(req)); pdf(res, `retour-${t.number}`, await returnPdf(t, await clubBrand(cid(req)), await settings(req))); }));
  r.get('/store/credit-notes', requireAny('store.sell', 'store.manage', 'store.finance.read'), ah(async (req, res) => { res.json(await creditNoteList(pool, cid(req), { open: req.query.open === '1', customer_id: qs.int(req.query.customer), q: qs.text(req.query.q) })); }));
  r.post('/store/credit-notes/:id/refund', requirePerm('store.manage'), action(z.object({ method_id: zId, amount_cents: opt(zPrice), reference: opt(zText(80)), note: zNote }), async (x, d, req) => returnDetail(x.c, x.clubId, await S.refundCreditNote(x, req.params.id, d))));
}
