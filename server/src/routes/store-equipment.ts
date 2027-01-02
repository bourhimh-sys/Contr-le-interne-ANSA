// Routes du Store : quatre espaces de stock, transferts entre espaces, distributions internes et restitutions.
import type { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { one, pool, q } from '../db/index.js';
import { ah, audit, HttpError, requirePerm, userCan } from '../lib/http.js';
import { clubBrand } from '../lib/pdf.js';
import { readAttachment, storeAttachment } from '../lib/storage.js';
import { action, filterOf, opt, page, qs, requireAny, scopeParam, seesCosts, settings, withNote, withReason, zDate, zId, zNote, zQty, zReason, zRef, zSpace, zText } from '../lib/store-http.js';
import { once } from '../lib/store.js';
import { confirmIssue, createIssues, holders, issueDetail, issueList, returnIssue, squad } from '../lib/store-equipment.js';
import { adoptSchoolItems, costCenters, spaceDetail, spacesOverview } from '../lib/store-spaces.js';
import { cancelTransfer, createTransfer, transferDetail, transferList, validateTransfer } from '../lib/store-transfers.js';
import { issuePdf } from '../lib/store-docs.js';
import { byProduct, stockVariants } from '../lib/store-stats.js';

const cid = (req: any) => req.user!.club_id as number;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const READ = requireAny('store.equip', 'store.manage', 'store.finance.read', 'store.validate');
const SPACES = requireAny('store.equip', 'store.stock', 'store.manage', 'store.finance.read', 'store.validate', 'store.purchase');
const line = z.object({ variant_id: zId, qty: zQty });
const issueSchema = z.object({
  date: opt(zDate), notes: opt(zText(500)), force_note: zNote, client_ref: zRef, second: z.boolean().optional(), bill_second: z.boolean().optional(),
  beneficiaries: z.array(z.object({ kind: z.enum(['joueur', 'staff', 'equipe', 'categorie', 'enfant']), player_id: opt(zId), team_id: opt(zId), youth_category_id: opt(zId), enrollment_id: opt(zId), name: opt(zText(150)), lines: z.array(line).max(50) })).min(1).max(200),
});
/** Chiffre d'affaires et marge : réservés aux profils qui ont accès aux finances du Store. */
const noSales = ({ net_cents, cogs_cents, margin_cents, on_sales_pct, top, distribution_cost_cents, value_cents, ...s }: any) => ({ ...s, ...(top ? { top: top.map(({ net, ...t }: any) => t) } : {}) });

export function storeEquipmentRoutes(r: Router) {
  // ------------------------------------------------------------ Espaces de stock
  r.get('/store/spaces', SPACES, ah(async (req, res) => {
    const st = await settings(req); const { period } = filterOf(req); const o = await spacesOverview(cid(req), st.near_min_pct, period.from, period.to); const money = userCan(req, 'store.finance.read');
    res.json({ period, spaces: money ? o.spaces : o.spaces.map(noSales), total: o.total, ...(money ? { cost_centers: await costCenters(cid(req), period.from, period.to) } : {}) });
  }));
  r.get('/store/spaces/:key', SPACES, ah(async (req, res) => {
    const st = await settings(req); const { period } = filterOf(req); const d = await spaceDetail(cid(req), st.near_min_pct, String(req.params.key) as any, period.from, period.to);
    res.json({ period, ...(userCan(req, 'store.finance.read') ? d : noSales(d)) });
  }));
  /** Relie au catalogue les articles créés auparavant dans le module École ; leur stock entre dans le registre commun. */
  r.post('/store/spaces/ecole/adopt', requirePerm('store.manage'), action(null, async (x) => ({ linked: await adoptSchoolItems(x) }), { stock: true }));
  /** Nouvelle catégorie de jeunes (U12, U20…), partagée avec le module Formation. */
  r.post('/store/youth-categories', requireAny('store.manage', 'youth.write'), action(z.object({ name: zText(40).min(2, 'Nom obligatoire'), age_min: opt(z.number().int().min(4).max(30)), age_max: opt(z.number().int().min(4).max(30)) }), async (x, d, req) => {
    const y = (await x.c.query('INSERT INTO youth_categories(club_id,name,age_min,age_max,department_id) VALUES ($1,$2,$3,$4,$5) RETURNING *', [x.clubId, d.name, d.age_min ?? null, d.age_max ?? null, x.st.youth_department_id])).rows[0];
    await audit(req, 'create', 'youth_categories', y.id, null, y, null, x.c as any); return y;
  }, { status: 201 }));

  // ------------------------------------------------------------ Transferts entre espaces : demande, puis validation (seule à bouger le stock)
  r.get('/store/transfers', SPACES, ah(async (req, res) => { await settings(req); res.json(await transferList(pool, cid(req), { space: qs.text(req.query.space), status: qs.text(req.query.status) }, page(req))); }));
  r.get('/store/transfers/:id', SPACES, ah(async (req, res) => { res.json(await transferDetail(pool, cid(req), qs.int(req.params.id) ?? 0)); }));
  r.post('/store/transfers', requirePerm('store.stock'), action(z.object({ from_space: zSpace, to_space: zSpace, date: opt(zDate), reason: zReason, client_ref: zRef, lines: z.array(line).min(1, 'Ajoutez au moins un article').max(200) }), async (x, d) => {
    const load = (id: number) => transferDetail(x.c, x.clubId, id) as any; return (await once(x, d.client_ref, 'store_transfers', load, async () => load((await createTransfer(x, d)).id))).row;
  }, { status: 201 }));
  r.post('/store/transfers/:id/validate', requirePerm('store.validate'), action(withNote, async (x, d, req) => { await validateTransfer(x, req.params.id, d.note); return transferDetail(x.c, x.clubId, req.params.id); }, { stock: true }));
  r.post('/store/transfers/:id/cancel', requireAny('store.stock', 'store.validate'), action(withReason, async (x, d, req) => { await cancelTransfer(x, req.params.id, d.reason); return transferDetail(x.c, x.clubId, req.params.id); }));

  // ------------------------------------------------------------ Distributions internes
  /** Stock des espaces d'équipement, équipes et catégories pour les formulaires. Les catégories propres à l'école sont à part. */
  r.get('/store/equipment', READ, ah(async (req, res) => {
    const st = await settings(req); const c = cid(req); const scope = scopeParam(req); const stock = byProduct(await stockVariants(c, st.near_min_pct, { scope: scope && scope !== 'store' && scope !== 'tous' ? scope : 'equipements' }), st.near_min_pct).filter((p) => p.sellable || p.qty !== 0);
    const cats = await q<any>(`SELECT y.id, y.name, (s.department_id IS NOT NULL AND y.department_id=s.department_id) school FROM youth_categories y LEFT JOIN school_settings s ON s.club_id=y.club_id WHERE y.club_id=$1 ORDER BY y.age_min NULLS LAST, y.name`, [c]);
    res.json({ stock, teams: await q('SELECT id, name FROM teams WHERE club_id=$1 ORDER BY is_first_team DESC, name', [c]), youth: cats.filter((y) => !y.school), school_categories: cats.filter((y) => y.school),
      staff: (await q<any>(`SELECT DISTINCT beneficiary FROM store_issues WHERE club_id=$1 AND kind='staff' ORDER BY 1`, [c])).map((s) => s.beneficiary) });
  }));
  r.get('/store/equipment/holders', READ, ah(async (req, res) => { await settings(req); res.json(await holders(pool, cid(req), { team_id: qs.int(req.query.team), youth_category_id: qs.int(req.query.youth), space: qs.text(req.query.space), q: qs.text(req.query.q) })); }));
  r.get('/store/equipment/squad', requirePerm('store.equip'), ah(async (req, res) => { await settings(req); res.json(await squad(pool, cid(req), { space: qs.text(req.query.space), team_id: qs.int(req.query.team), youth_category_id: qs.int(req.query.youth) })); }));
  r.get('/store/issues', READ, ah(async (req, res) => { await settings(req); res.json(await issueList(pool, cid(req), { q: qs.text(req.query.q), team_id: qs.int(req.query.team), youth_category_id: qs.int(req.query.youth), player_id: qs.int(req.query.player), enrollment_id: qs.int(req.query.enrollment), space: qs.text(req.query.space), held: req.query.held === '1', from: qs.date(req.query.from), to: qs.date(req.query.to) }, page(req))); }));
  r.get('/store/issues/:id', READ, ah(async (req, res) => { res.json(await issueDetail(pool, cid(req), qs.int(req.params.id) ?? 0)); }));
  r.post('/store/issues', requirePerm('store.equip'), action(issueSchema, async (x, d) => {
    // la clé anti-doublon retient la première remise ; un renvoi retrouve toutes celles créées par la même saisie
    const load = async (id: number) => issueDetail(x.c, x.clubId, id) as any; let n = 1;
    const o = await once(x, d.client_ref, 'store_issues', load, async () => { const ids = await createIssues(x, d as any); n = ids.length; return load(ids[0]); });
    return { ...o.row, created: o.replay ? 0 : n };
  }, { status: 201, stock: true }));
  r.post('/store/issues/:id/returns', requirePerm('store.equip'), action(z.object({ date: opt(zDate), note: opt(zText(300)), lines: z.array(z.object({ line_id: zId, qty: zQty, condition: z.enum(['reutilisable', 'hors_usage', 'perdu']) })).min(1, 'Indiquez au moins un équipement').max(50) }), async (x, d, req) => { await returnIssue(x, req.params.id, d); return issueDetail(x.c, x.clubId, req.params.id); }, { stock: true }));
  /** Accusé de réception, avec la signature à l'écran ou le bon signé (image) si disponible. */
  const image = (b: Buffer) => (b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : null);
  r.post('/store/issues/:id/confirm', requirePerm('store.equip'), upload.single('file') as any, action(z.object({ name: opt(zText(150)) }), async (x, d, req) => {
    let signature: number | null = null; if (req.file) { const mime = image(req.file.buffer); if (!mime) throw new HttpError(400, 'Signature au format PNG ou JPEG uniquement.'); signature = (await storeAttachment(x.c as any, x.clubId, x.userId, req.file.buffer, req.file.originalname || 'signature.png', mime)).id; }
    await confirmIssue(x, req.params.id, { name: d.name, signature_id: signature }); return issueDetail(x.c, x.clubId, req.params.id);
  }));
  const signatureOf = async (i: any) => { const a = i.signature_id ? await one<any>('SELECT mime, storage_name FROM attachments WHERE id=$1', [i.signature_id]) : null; return a ? { mime: a.mime as string, data: Buffer.from(await readAttachment(a.storage_name)) } : null; };
  r.get('/store/issues/:id/signature', READ, ah(async (req, res) => { const s = await signatureOf(await issueDetail(pool, cid(req), qs.int(req.params.id) ?? 0)); if (!s) throw new HttpError(404, 'Aucune signature.'); res.setHeader('Content-Type', s.mime); res.end(s.data); }));
  r.get('/store/issues/:id/pdf', READ, ah(async (req, res) => {
    const i = await issueDetail(pool, cid(req), qs.int(req.params.id) ?? 0); const buf = await issuePdf(i, await clubBrand(cid(req)), await settings(req), req.user!.full_name, seesCosts(req), (await signatureOf(i))?.data ?? null);
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="bon-de-remise-${i.number}.pdf"`); res.end(buf);
  }));
}
