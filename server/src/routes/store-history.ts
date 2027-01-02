// Routes du Store : anciennes commandes, import Excel, stock initial, historique par origine.
import type { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { pool, q } from '../db/index.js';
import { ah, audit, HttpError, requirePerm, userCan } from '../lib/http.js';
import { sha256 } from '../lib/storage.js';
import { todayCasablanca } from '../lib/kpi-core.js';
import { action, opt, page, qs, requireAny, seesCosts, zDate, zId, zMoney, zQty, zRef, zSpace, zText } from '../lib/store-http.js';
import { once, one as first, type Ctx } from '../lib/store.js';
import * as H from '../lib/store-history.js';
import * as M from '../lib/store-import.js';
import { initialArticles, saveInitial } from '../lib/store-initial.js';
import { submitInventory } from '../lib/store-inventories.js';
import { inventoryDetail, poDetail } from '../lib/store-views.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }); const cid = (req: any) => req.user!.club_id as number;
const SEE = requireAny('store.purchase', 'store.finance.read', 'store.validate', 'store.manage'); const SEE_INITIAL = requireAny('store.stock', 'store.manage', 'store.finance.read', 'store.validate');
const article = { product_id: zId, size_id: opt(zId), color: opt(zText(40)), model: opt(zText(60)), space: zSpace };
const historic = z.object({
  origin_ref: opt(zText(60)), supplier_id: opt(zId), order_date: opt(zDate), delivered_on: opt(zDate), received_on: opt(zDate), invoice_ref: opt(zText(60)), invoice_date: opt(zDate), invoice_cents: opt(zMoney), stated_total_cents: opt(zMoney), payment_method: opt(zText(60)), payment_status: z.enum(['inconnu', 'non_paye', 'partiel', 'paye']).optional(),
  paid_cents: opt(zMoney), paid_on: opt(zDate), account_id: opt(zId), finance: z.enum(['creer', 'existante', 'aucune']).optional(), expense_id: opt(zId), vat_rate: opt(z.number().min(0).max(100)), shipping_cents: opt(zMoney), other_cents: opt(zMoney), other_label: opt(zText(80)), notes: opt(zText(1000)), attachment_ids: opt(z.array(zId).max(20)),
  lines: z.array(z.object({ ...article, qty: zQty, received: z.number().int().min(0).max(100000), unit_cost_cents: opt(zMoney), discount_cents: opt(zMoney) })).min(1, 'Ajoutez au moins un article').max(2000), submit: z.boolean().optional(), client_ref: zRef,
});
const initial = z.object({ date: zDate, label: opt(zText(120)), notes: opt(zText(1000)), attachment_ids: opt(z.array(zId).max(20)), submit: z.boolean().optional(), client_ref: zRef, lines: z.array(z.object({ ...article, qty: z.number().int().min(0).max(1000000), unit_cost_cents: opt(zMoney), comment: opt(zText(300)) })).min(1, 'Ajoutez au moins un article').max(5000) });

export function storeHistoryRoutes(r: Router) {
  // ------------------------------------------------------------ Anciennes commandes (consultation, demande et validation : routes des commandes fournisseurs)
  const detail = (x: Ctx, id: any) => poDetail(x.c, x.clubId, id);
  r.post('/store/history/orders', requirePerm('store.purchase'), action(historic, async (x, d) => (await once(x, d.client_ref, 'store_purchase_orders', (id) => detail(x, id) as any, async () => { const o = await H.saveHistoric(x, null, d); if (d.submit) await H.submitHistoric(x, o.id); return detail(x, o.id) as any; })).row, { status: 201 }));
  r.put('/store/history/orders/:id', requirePerm('store.purchase'), action(historic, async (x, d, req) => { const o = await H.saveHistoric(x, req.params.id, d); if (d.submit) await H.submitHistoric(x, o.id); return detail(x, o.id); }));
  r.get('/store/history/expenses', requirePerm('store.purchase'), ah(async (req, res) => { res.json(await H.linkableExpenses(cid(req), { q: qs.text(req.query.q), supplier_id: qs.int(req.query.supplier) })); }));

  // ------------------------------------------------------------ Import Excel : modèle, aperçu contrôlé, confirmation
  r.get('/store/history/template', requirePerm('store.purchase'), ah(async (req, res) => {
    const names = async (sql: string) => (await q<any>(sql, [cid(req)])).map((x) => x.name as string);
    const buf = await M.template(await names('SELECT t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1 ORDER BY t.name'), await names('SELECT name FROM store_categories WHERE club_id=$1 AND parent_id IS NULL AND active ORDER BY sort, name'), await names('SELECT label AS name FROM store_sizes WHERE club_id=$1 AND active ORDER BY sort, id'));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', 'attachment; filename="modele-anciennes-commandes.xlsx"'); res.end(buf);
  }));
  const view = async (db: any, clubId: number, i: any) => { const a = await M.analyse(db, clubId, i.rows, todayCasablanca()); const twin = await first(db, `SELECT filename, confirmed_at FROM store_history_imports WHERE club_id=$1 AND sha256=$2 AND status='integre' AND id<>$3 ORDER BY id LIMIT 1`, [clubId, i.sha256, i.id]); return { id: i.id, filename: i.filename, status: i.status, created_at: i.created_at, already_imported: twin ?? null, summary: a.summary, orders: a.orders.map(({ payload, ...o }) => ({ ...o, payment_status: payload.payment_status ?? 'inconnu', stated_total_cents: payload.stated_total_cents, invoice_ref: payload.invoice_ref })) }; };
  const load = async (x: Ctx, id: any) => { const i = await first(x.c, 'SELECT * FROM store_history_imports WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!i) throw new HttpError(404, 'Import introuvable.'); return i; };
  r.post('/store/history/imports', requirePerm('store.purchase'), upload.single('file') as any, action(null, async (x, _d, req) => {
    const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.'); const rows = await M.readWorkbook(f.buffer); const name = String(f.originalname).slice(0, 200);   // empreinte des lignes lues : un fichier réenregistré sans changement est reconnu
    const i = await first(x.c, 'INSERT INTO store_history_imports(club_id,filename,sha256,rows,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [x.clubId, name, sha256(Buffer.from(JSON.stringify(rows))), JSON.stringify(rows), x.userId]); await audit(req, 'analyse', 'store_history_imports', i.id, null, { fichier: name, lignes: rows.length }, null, x.c as any); return view(x.c, x.clubId, i);
  }, { status: 201 }));
  r.get('/store/history/imports', requirePerm('store.purchase'), ah(async (req, res) => { res.json(await q('SELECT i.id, i.filename, i.status, i.orders_count, i.created_at, u.full_name created_by_name, i.confirmed_at, jsonb_array_length(i.rows) lines FROM store_history_imports i LEFT JOIN users u ON u.id=i.created_by WHERE i.club_id=$1 ORDER BY i.id DESC LIMIT 50', [cid(req)])); }));
  r.get('/store/history/imports/:id', requirePerm('store.purchase'), ah(async (req, res) => { const i = await first(pool, 'SELECT * FROM store_history_imports WHERE id=$1 AND club_id=$2', [qs.int(req.params.id) ?? 0, cid(req)]); if (!i) throw new HttpError(404, 'Import introuvable.'); res.json(await view(pool, cid(req), i)); }));
  r.post('/store/history/imports/:id/confirm', requirePerm('store.purchase'), action(z.object({ orders: z.array(z.string().max(20)).min(1, 'Choisissez au moins une commande'), create_missing: z.boolean().default(false), finance: z.enum(['creer', 'aucune']), account_id: opt(zId) }), async (x, d, req) => {
    const i = await load(x, req.params.id); const ids = await M.confirmImport(x, i, d as any, userCan(req, 'store.manage')); await x.c.query(`UPDATE store_history_imports SET status='integre', orders_count=$2, confirmed_by=$3, confirmed_at=now() WHERE id=$1`, [i.id, ids.length, x.userId]);
    await audit(req, 'import', 'store_history_imports', i.id, null, { fichier: i.filename, commandes: ids.length, brouillons: ids }, null, x.c as any); return { created: ids.length, ids };
  }));

  // ------------------------------------------------------------ Stock initial (demande, validation, annulation : routes des inventaires)
  r.get('/store/initial/articles', SEE_INITIAL, ah(async (req, res) => { res.json(await initialArticles(pool, cid(req), qs.date(req.query.date) ?? todayCasablanca())); }));
  const initialView = (x: Ctx, id: number) => inventoryDetail(x.c, x.clubId, id);
  const save = async (x: Ctx, id: any, d: z.infer<typeof initial>, req: any) => {
    const costs = seesCosts(req); const i = await saveInitial(x, id, { ...d, lines: d.lines.map((l) => ({ ...l, unit_cost_cents: costs ? l.unit_cost_cents ?? null : undefined })) });
    if (d.submit) { await submitInventory(x, i.id, {}); } return initialView(x, i.id);
  };
  r.post('/store/initial', requirePerm('store.stock'), action(initial, async (x, d, req) => (await once(x, d.client_ref, 'store_inventories', (id) => initialView(x, id) as any, () => save(x, null, d, req) as any)).row, { status: 201 }));
  r.put('/store/initial/:id', requirePerm('store.stock'), action(initial, (x, d, req) => save(x, req.params.id, d, req)));

  // ------------------------------------------------------------ Historique : toutes les entrées par origine, et journal d'un document
  r.get('/store/history', SEE, ah(async (req, res) => { res.json(await H.timeline(cid(req), { origin: qs.text(req.query.origin), q: qs.text(req.query.q) }, page(req))); }));
  r.get('/store/history/journal/:entity/:id', SEE, ah(async (req, res) => { const e = req.params.entity; if (e !== 'store_purchase_orders' && e !== 'store_inventories') throw new HttpError(404, 'Journal introuvable.'); res.json(await H.journal(cid(req), e, qs.int(req.params.id) ?? 0, seesCosts(req))); }));
}
