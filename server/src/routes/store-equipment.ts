// Routes du Store : équipements et dotations (remises aux joueurs, au staff et aux équipes, restitutions).
import type { Router } from 'express';
import { z } from 'zod';
import { pool, q } from '../db/index.js';
import { ah, requirePerm } from '../lib/http.js';
import { clubBrand } from '../lib/pdf.js';
import { action, opt, page, qs, requireAny, seesCosts, settings, zDate, zId, zNote, zQty, zRef, zText } from '../lib/store-http.js';
import { once } from '../lib/store.js';
import { createIssues, holders, issueDetail, issueList, returnIssue, squad } from '../lib/store-equipment.js';
import { issuePdf } from '../lib/store-docs.js';
import { byProduct, stockVariants } from '../lib/store-stats.js';

const cid = (req: any) => req.user!.club_id as number;
const READ = requireAny('store.equip', 'store.manage', 'store.finance.read', 'store.validate');
const line = z.object({ variant_id: zId, qty: zQty });
const issueSchema = z.object({
  date: opt(zDate), notes: opt(zText(500)), force_note: zNote, client_ref: zRef,
  beneficiaries: z.array(z.object({ kind: z.enum(['joueur', 'staff', 'equipe']), player_id: opt(zId), team_id: opt(zId), name: opt(zText(150)), lines: z.array(line).max(50) })).min(1).max(200),
});
export function storeEquipmentRoutes(r: Router) {
  /** Stock des équipements des équipes, équipes et catégories pour les formulaires. */
  r.get('/store/equipment', READ, ah(async (req, res) => {
    const st = await settings(req); const c = cid(req); const stock = byProduct(await stockVariants(c, st.near_min_pct, { scope: 'equipe' }), st.near_min_pct).filter((p) => p.sellable || p.qty !== 0);
    res.json({ stock, teams: await q('SELECT id, name FROM teams WHERE club_id=$1 ORDER BY is_first_team DESC, name', [c]), youth: await q('SELECT id, name FROM youth_categories WHERE club_id=$1 ORDER BY name', [c]),
      staff: (await q<any>(`SELECT DISTINCT beneficiary FROM store_issues WHERE club_id=$1 AND kind='staff' ORDER BY 1`, [c])).map((s) => s.beneficiary) });
  }));
  r.get('/store/equipment/holders', READ, ah(async (req, res) => { await settings(req); res.json(await holders(pool, cid(req), { team_id: qs.int(req.query.team), q: qs.text(req.query.q) })); }));
  r.get('/store/equipment/squad', requirePerm('store.equip'), ah(async (req, res) => { await settings(req); res.json(await squad(pool, cid(req), { team_id: qs.int(req.query.team), youth_category_id: qs.int(req.query.youth) })); }));
  r.get('/store/issues', READ, ah(async (req, res) => { await settings(req); res.json(await issueList(pool, cid(req), { q: qs.text(req.query.q), team_id: qs.int(req.query.team), held: req.query.held === '1', from: qs.date(req.query.from), to: qs.date(req.query.to) }, page(req))); }));
  r.get('/store/issues/:id', READ, ah(async (req, res) => { res.json(await issueDetail(pool, cid(req), qs.int(req.params.id) ?? 0)); }));
  r.post('/store/issues', requirePerm('store.equip'), action(issueSchema, async (x, d) => {
    // la clé anti-doublon retient la première remise ; un renvoi retrouve toutes celles créées par la même saisie
    const load = async (id: number) => issueDetail(x.c, x.clubId, id) as any; let n = 1;
    const o = await once(x, d.client_ref, 'store_issues', load, async () => { const ids = await createIssues(x, d as any); n = ids.length; return load(ids[0]); });
    return { ...o.row, created: o.replay ? 0 : n };
  }, { status: 201, stock: true }));
  r.post('/store/issues/:id/returns', requirePerm('store.equip'), action(z.object({ date: opt(zDate), note: opt(zText(300)), lines: z.array(z.object({ line_id: zId, qty: zQty, condition: z.enum(['reutilisable', 'hors_usage', 'perdu']) })).min(1, 'Indiquez au moins un équipement').max(50) }), async (x, d, req) => { await returnIssue(x, req.params.id, d); return issueDetail(x.c, x.clubId, req.params.id); }, { stock: true }));
  r.get('/store/issues/:id/pdf', READ, ah(async (req, res) => {
    const i = await issueDetail(pool, cid(req), qs.int(req.params.id) ?? 0); const buf = await issuePdf(i, await clubBrand(cid(req)), await settings(req), req.user!.full_name, seesCosts(req));
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="bon-de-remise-${i.number}.pdf"`); res.end(buf);
  }));
}
