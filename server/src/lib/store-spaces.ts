// Les quatre espaces de stock : indicateurs de chaque espace, vue consolidée du club, centres de coût, reprise des articles de l'école.
import { pool, q, one as first } from '../db/index.js';
import { HttpError, audit } from './http.js';
import { DESTINATIONS, DEST_KEYS, KIT_SPACES, type Space } from './store-core.js';
import { all, applyMove, one, type Ctx } from './store.js';
import { byProduct, figures, replenishment, salesCount, stockVariants } from './store-stats.js';
import { issueList } from './store-equipment.js';
import { moveList } from './store-views.js';

export interface SpaceFigures {
  space: Space; label: string; references: number; units: number; value_cents: number; entries: number; exits: number; transfers_in: number; transfers_out: number; out_of_stock: number; to_replenish: number;
  attributed?: number; distributed?: number; distributed_period?: number; distribution_cost_cents?: number; beneficiaries?: number;
  sales_count?: number; net_cents?: number; cogs_cents?: number; margin_cents?: number; on_sales_pct?: number | null; top?: { product_id: number; sku: string; name: string; units: number; net: number }[];
}
/**
 * Indicateurs des quatre espaces. Stock : situation d'aujourd'hui. Entrées, sorties, ventes et distributions : période choisie.
 * Attribuées = tout ce qui a été affecté à l'espace ; distribuées = remis et non revenu en stock ; restantes = stock disponible.
 */
export async function spacesOverview(clubId: number, near: number, from: string, to: string) {
  const variants = await stockVariants(clubId, near, { scope: 'tous' });
  const moves = await q<any>(`SELECT v.space, COALESCE(SUM(m.qty) FILTER (WHERE m.qty>0 AND m.move_date BETWEEN $2 AND $3),0)::int entries, COALESCE(-SUM(m.qty) FILTER (WHERE m.qty<0 AND m.move_date BETWEEN $2 AND $3),0)::int exits,
      COALESCE(SUM(m.qty) FILTER (WHERE m.type='transfert_entree' AND m.move_date BETWEEN $2 AND $3),0)::int transfers_in, COALESCE(-SUM(m.qty) FILTER (WHERE m.type='transfert_sortie' AND m.move_date BETWEEN $2 AND $3),0)::int transfers_out,
      COALESCE(-SUM(m.qty) FILTER (WHERE m.type IN ('dotation','retour_dotation')),0)::int distributed, COALESCE(-SUM(m.qty) FILTER (WHERE m.type='dotation' AND m.move_date BETWEEN $2 AND $3 AND NOT EXISTS (SELECT 1 FROM store_issues c WHERE m.doc_type='dotation' AND c.id=m.doc_id AND c.status='annulee')),0)::int distributed_period,
      COALESCE(-SUM(m.value_cents) FILTER (WHERE m.type IN ('dotation','retour_dotation') AND m.move_date BETWEEN $2 AND $3),0)::bigint distribution_cost_cents
    FROM store_moves m JOIN store_variants v ON v.id=m.variant_id WHERE m.club_id=$1 GROUP BY v.space`, [clubId, from, to]);
  const people = new Map((await q<any>(`SELECT space, COUNT(DISTINCT COALESCE('j' || player_id, 'e' || enrollment_id, kind || lower(beneficiary)))::int n FROM store_issues WHERE club_id=$1 AND status<>'annulee' GROUP BY space`, [clubId])).map((r) => [r.space, r.n as number]));
  const f = { clubId, from, to, space: 'store' as const }; const sales = (await figures(f))[0]; const count = await salesCount(f); const top = (await figures(f, 'product')).filter((r) => r.units > 0).sort((a, b) => b.units - a.units || b.net - a.net).slice(0, 5);
  const spaces: SpaceFigures[] = DEST_KEYS.map((space) => {
    const products = byProduct(variants.filter((v) => v.destination === space), near); const live = products.filter((p) => p.sellable); const m = moves.find((r) => r.space === space) ?? {}; const units = products.reduce((a, p) => a + p.qty, 0);
    const base = { space, label: DESTINATIONS[space], references: live.length, units, value_cents: products.reduce((a, p) => a + p.value_cents, 0), entries: m.entries ?? 0, exits: m.exits ?? 0, transfers_in: m.transfers_in ?? 0, transfers_out: m.transfers_out ?? 0,
      out_of_stock: live.filter((p) => p.used && p.qty <= 0).length, to_replenish: new Set(replenishment(products, near).filter((r) => !r.never || r.suggested > 0).map((r) => r.product_id)).size };
    if (space === 'store') return { ...base, sales_count: count.count, net_cents: sales.net, cogs_cents: sales.cogs, margin_cents: sales.margin_cents, on_sales_pct: sales.on_sales_pct, top: top.map((t) => ({ product_id: t.key, sku: t.sku!, name: t.name!, units: t.units, net: t.net })) };
    const distributed = m.distributed ?? 0; return { ...base, attributed: units + distributed, distributed, distributed_period: m.distributed_period ?? 0, distribution_cost_cents: m.distribution_cost_cents ?? 0, beneficiaries: people.get(space) ?? 0 };
  });
  const sum = (k: keyof SpaceFigures) => spaces.reduce((a, s) => a + Number(s[k] ?? 0), 0); const moved = sum('transfers_in');
  return { spaces, total: { references: new Set(variants.filter((v) => v.sellable).map((v) => v.product_id)).size, units: sum('units'), value_cents: sum('value_cents'), entries: sum('entries') - moved, exits: sum('exits') - sum('transfers_out'), transferred: moved, out_of_stock: sum('out_of_stock'), to_replenish: sum('to_replenish') } };
}
/** Centres de coût : dépenses d'achat de chaque espace (facturées, engagées), coût des distributions, valeur reçue ou cédée par transfert. Aucun montant n'est compté deux fois. */
export async function costCenters(clubId: number, from: string, to: string) {
  const inv = await q<any>(`SELECT k.destination space, SUM(k.amount_cents)::bigint invoiced FROM store_invoice_parts k JOIN store_purchase_invoices f ON f.id=k.invoice_id WHERE f.club_id=$1 AND f.cancelled_at IS NULL AND f.invoice_date BETWEEN $2 AND $3 GROUP BY 1`, [clubId, from, to]);
  const open = await q<any>(`SELECT k.destination space, SUM(e.committed_cents)::bigint committed FROM store_order_commitments k JOIN expenses e ON e.id=k.expense_id WHERE e.club_id=$1 AND NOT e.cancelled AND e.commitment_date BETWEEN $2 AND $3 GROUP BY 1`, [clubId, from, to]);
  const mv = await q<any>(`SELECT v.space, COALESCE(-SUM(m.value_cents) FILTER (WHERE m.type IN ('dotation','retour_dotation')),0)::bigint distributed, COALESCE(SUM(m.value_cents) FILTER (WHERE m.type IN ('transfert_entree','transfert_sortie')),0)::bigint transferred FROM store_moves m JOIN store_variants v ON v.id=m.variant_id WHERE m.club_id=$1 AND m.move_date BETWEEN $2 AND $3 GROUP BY 1`, [clubId, from, to]);
  // achats de l'école saisis directement dans son module : dépense du club déjà créée par ce module
  const school = (await first<any>(`SELECT COALESCE(SUM(e.invoiced_cents),0)::bigint s FROM expenses e WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoice_date BETWEEN $2 AND $3 AND e.id IN (SELECT expense_id FROM school_stock_moves WHERE club_id=$1 AND expense_id IS NOT NULL)`, [clubId, from, to]))!.s;
  const st = await first<any>(`SELECT d1.name store, d2.name premiere, d3.name jeunes, d4.name ecole FROM store_settings s LEFT JOIN departments d1 ON d1.id=s.department_id LEFT JOIN departments d2 ON d2.id=s.team_department_id LEFT JOIN departments d3 ON d3.id=s.youth_department_id LEFT JOIN school_settings e ON e.club_id=s.club_id LEFT JOIN departments d4 ON d4.id=e.department_id WHERE s.club_id=$1`, [clubId]);
  const of = (rows: any[], s: Space, k: string) => Number(rows.find((r) => r.space === s)?.[k] ?? 0);
  return DEST_KEYS.map((space) => ({ space, label: DESTINATIONS[space], department: st?.[space] ?? null, invoiced_cents: of(inv, space, 'invoiced') + (space === 'ecole' ? Number(school) : 0), committed_cents: of(open, space, 'committed'), distributed_cents: of(mv, space, 'distributed'), transferred_cents: of(mv, space, 'transferred') }));
}
export async function spaceDetail(clubId: number, near: number, space: Space, from: string, to: string) {
  if (!DEST_KEYS.includes(space)) throw new HttpError(404, 'Espace inconnu.');
  const o = await spacesOverview(clubId, near, from, to); const products = byProduct(await stockVariants(clubId, near, { scope: space }), near); const kit = KIT_SPACES.includes(space);
  return {
    ...o.spaces.find((s) => s.space === space)!, products, low: replenishment(products, near).filter((r) => !r.never || r.suggested > 0), moves: (await moveList(pool, clubId, { from, to, space }, { limit: 15, offset: 0 })).rows,
    issues: kit ? (await issueList(pool, clubId, { space }, { limit: 15, offset: 0 })).rows : [],
    by_group: kit ? await q<any>(`SELECT COALESCE(CASE WHEN i.space='premiere' THEN t.name END, y.name, t.name, 'Sans équipe ni catégorie') name, COUNT(DISTINCT COALESCE('j' || i.player_id, 'e' || i.enrollment_id, i.kind || lower(i.beneficiary)))::int people, SUM(l.qty)::int given, SUM(l.qty-COALESCE(r.n,0))::int held, MAX(i.issue_date) last_date
        FROM store_issue_lines l JOIN store_issues i ON i.id=l.issue_id LEFT JOIN teams t ON t.id=i.team_id LEFT JOIN youth_categories y ON y.id=i.youth_category_id LEFT JOIN LATERAL (SELECT SUM(qty) n FROM store_issue_returns WHERE line_id=l.id) r ON TRUE WHERE i.club_id=$1 AND i.space=$2 AND i.status<>'annulee' GROUP BY 1 ORDER BY 1`, [clubId, space]) : [],
    unlinked: space === 'ecole' ? (await first<any>('SELECT COUNT(*)::int n FROM school_items WHERE club_id=$1 AND variant_id IS NULL', [clubId]))!.n : 0,
  };
}

/**
 * Articles créés dans le module École avant d'être reliés au catalogue : chacun devient une ligne de stock de l'espace École
 * (même référence = même produit, une variante par taille) et son stock entre dans le registre par un mouvement d'ouverture. Rien n'est effacé.
 */
export async function adoptSchoolItems(x: Ctx, itemId?: number) {
  const items = await all(x.c, `SELECT i.*, school_item_stock(i.id, NULL) stock FROM school_items i WHERE i.club_id=$1 AND i.variant_id IS NULL AND ($2::int IS NULL OR i.id=$2) ORDER BY i.id FOR UPDATE OF i`, [x.clubId, itemId ?? null]); if (!items.length) return 0;
  const cat = (await one(x.c, `SELECT id FROM store_categories WHERE club_id=$1 AND parent_id IS NULL ORDER BY (name='Équipements sportifs') DESC, sort, id LIMIT 1`, [x.clubId]))!.id;
  for (const i of items) {
    const sku = i.reference.trim().toUpperCase();
    let p = await one(x.c, 'SELECT id FROM store_products WHERE club_id=$1 AND upper(sku)=$2 AND deleted_at IS NULL', [x.clubId, sku]);
    if (!p) p = (await one(x.c, `INSERT INTO store_products(club_id,sku,name,category_id,purchase_price_cents,sale_price_cents,status,created_by,destination,school_kind) VALUES ($1,$2,$3,$4,$5,0,'actif',$6,'ecole',$7) RETURNING id`, [x.clubId, (await one(x.c, 'SELECT 1 FROM store_products WHERE club_id=$1 AND upper(sku)=$2', [x.clubId, sku])) ? `${sku}-ECO${i.id}` : sku, i.designation, cat, i.unit_cost_cents, x.userId, i.kind]))!;
    let size: number | null = null;
    if (i.size) size = (await one(x.c, 'SELECT id FROM store_sizes WHERE club_id=$1 AND lower(label)=lower($2)', [x.clubId, i.size.trim()]))?.id ?? (await one(x.c, 'INSERT INTO store_sizes(club_id,label,sort) VALUES ($1,$2,60) RETURNING id', [x.clubId, i.size.trim()]))!.id;
    let v = await one(x.c, `SELECT v.id, EXISTS (SELECT 1 FROM school_items s WHERE s.variant_id=v.id) linked FROM store_variants v WHERE v.product_id=$1 AND v.space='ecole' AND COALESCE(v.size_id,0)=$2 AND v.color='' AND v.model=''`, [p.id, size ?? 0]);
    if (!v || v.linked) v = (await one(x.c, `INSERT INTO store_variants(club_id,product_id,space,size_id,model,last_cost_cents,active) VALUES ($1,$2,'ecole',$3,$4,$5,$6) RETURNING id`, [x.clubId, p.id, size, v?.linked ? `École ${i.id}` : '', i.unit_cost_cents, i.active]))!;
    await x.c.query('UPDATE school_items SET variant_id=$2 WHERE id=$1', [i.id, v!.id]);
    if (i.stock > 0) await applyMove(x, { variantId: v!.id, type: 'ouverture', qty: i.stock, cost: i.stock * Number(i.unit_cost_cents ?? 0), reason: 'Reprise du stock de l’école de loisir dans le registre commun' });
  }
  await audit(x.req, 'rattachement', 'school_items', itemId ?? x.clubId, null, { articles: items.length, unites: items.reduce((a, i) => a + Math.max(0, i.stock), 0) }, null, x.c as any);
  return items.length;
}
