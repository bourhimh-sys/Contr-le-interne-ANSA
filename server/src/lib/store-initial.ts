// Stock initial : quantités physiquement présentes à une date de référence, comptées ou connues du responsable.
//
// Le comptage fait foi. À la validation, le registre est aligné dessus à la date de référence :
//   écart = quantité comptée − (entrées des anciennes commandes + autres entrées − sorties enregistrées, jusqu'à cette date)
//   écart positif → entrée « Stock initial » ; écart négatif → « Sorties antérieures non détaillées » (ventes, distributions, pertes d'avant).
// Les anciennes commandes ne s'additionnent donc jamais au stock compté, qu'elles soient validées avant ou après lui (voir countedSince).
import { HttpError, audit } from './http.js';
import { ensureVariant, type ArticleRef } from './store-catalog.js';
import { all, applyMove, assertPast, assertSeparation, fallbackCost, lockVariants, nextNo, one, variantName, VLABEL, withLabel, type Ctx, type Db } from './store.js';
import { countedSince } from './store-purchases.js';

export interface InitialIn { date: string; label?: string | null; notes?: string | null; attachment_ids?: number[] | null; lines: (ArticleRef & { qty: number; unit_cost_cents?: number | null; comment?: string | null })[] }

/** Entrées et sorties connues jusqu'à une date. Le jour même, une opération faite après le comptage n'en fait pas partie. `t` = heure du comptage. */
const upTo = (d: string, t: string) => `(m.move_date < ${d} OR (m.move_date = ${d} AND (m.moved_at <= COALESCE(${t}, now()) OR o.origin = 'historique')))`;
const FROM_MOVES = `store_moves m LEFT JOIN store_receptions r ON m.doc_type='reception' AND r.id=m.doc_id LEFT JOIN store_purchase_orders o ON o.id=r.order_id`;
const SUMS = `COALESCE(SUM(m.qty) FILTER (WHERE o.origin='historique'),0)::int hist_in, COALESCE(SUM(m.qty) FILTER (WHERE m.qty>0 AND o.origin IS DISTINCT FROM 'historique'),0)::int other_in,
  COALESCE(-SUM(m.qty) FILTER (WHERE m.qty<0 AND o.origin IS DISTINCT FROM 'historique'),0)::int known_out, COALESCE(SUM(m.qty),0)::int known_qty`;

/** Articles du Store avec ce que le registre sait d'eux à la date de référence, pour préparer la saisie. */
export async function initialArticles(db: Db, clubId: number, date: string) {
  return (await all(db, `SELECT v.id variant_id, v.product_id, p.name, p.sku, v.size_id, v.color, v.model, v.space, ${VLABEL} variant_label, v.stock_qty, COALESCE(v.last_cost_cents, p.purchase_price_cents) unit_cost_cents, k.*, (SELECT i.number FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id WHERE l.variant_id=v.id AND i.status='valide' AND l.counted_qty IS NOT NULL AND i.inventory_date>=$2 ORDER BY i.id LIMIT 1) counted_ref
    FROM store_variants v JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id CROSS JOIN LATERAL (SELECT ${SUMS} FROM ${FROM_MOVES} WHERE m.variant_id=v.id AND ${upTo('$2::date', 'NULL::timestamptz')}) k
    WHERE v.club_id=$1 AND v.active AND p.deleted_at IS NULL AND p.archived_at IS NULL ORDER BY p.name, z.sort NULLS FIRST, v.id`, [clubId, date])).map((r) => ({ ...r, label: withLabel(r.name, r.variant_label) }));
}
/** Décomposition de chaque ligne d'un stock initial, hors corrections créées par ce document lui-même. */
export async function initialBreakdown(db: Db, inventoryId: number) {
  return new Map((await all(db, `SELECT l.id, k.* FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id
    CROSS JOIN LATERAL (SELECT ${SUMS} FROM ${FROM_MOVES} WHERE m.variant_id=l.variant_id AND ${upTo('i.inventory_date', 'l.counted_at')} AND NOT (m.doc_type IS NOT DISTINCT FROM 'inventaire' AND m.doc_id=i.id) AND (i.validated_at IS NULL OR m.moved_at < i.validated_at)) k WHERE l.inventory_id=$1`, [inventoryId])).map((r) => [r.id, r]));
}
export async function saveInitial(x: Ctx, id: any | null, d: InitialIn) {
  assertPast(x, d.date, 'La date de référence'); if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un article.');
  const before = id == null ? null : await one(x.c, `SELECT * FROM store_inventories WHERE id=$1 AND club_id=$2 AND kind='initial' FOR UPDATE`, [id, x.clubId]);
  if (id != null && !before) throw new HttpError(404, 'Stock initial introuvable.'); if (before && before.status !== 'en_cours') throw new HttpError(409, 'Seul un brouillon est modifiable. Un stock initial validé se corrige par un inventaire physique.');
  const lines: { variant_id: number; qty: number; cost: number | null | undefined; comment: string | null }[] = []; for (const l of d.lines) lines.push({ variant_id: await ensureVariant(x, l), qty: l.qty, cost: l.unit_cost_cents, comment: l.comment?.trim() || null });
  if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'Le même article (taille, couleur, espace) figure deux fois : gardez une seule ligne.');
  const vs = await lockVariants(x, lines.map((l) => l.variant_id)); for (const l of lines) await assertCountable(x, vs.get(l.variant_id), d.date, before?.id ?? null);
  const i = before ? (await one(x.c, 'UPDATE store_inventories SET label=$2, notes=$3, inventory_date=$4 WHERE id=$1 RETURNING *', [before.id, d.label?.trim() || null, d.notes?.trim() || null, d.date]))!
    : (await one(x.c, `INSERT INTO store_inventories(club_id,number,kind,label,notes,inventory_date,created_by) VALUES ($1,$2,'initial',$3,$4,$5,$6) RETURNING *`, [x.clubId, await nextNo(x, 'stock_initial', d.date), d.label?.trim() || null, d.notes?.trim() || null, d.date, x.userId]))!;
  const old = new Map((await all(x.c, 'SELECT * FROM store_inventory_lines WHERE inventory_id=$1', [i.id])).map((l) => [l.variant_id, l])); await x.c.query('DELETE FROM store_inventory_lines WHERE inventory_id=$1', [i.id]);
  for (const l of lines) { const o = old.get(l.variant_id); const same = o && o.counted_qty === l.qty; await x.c.query('INSERT INTO store_inventory_lines(inventory_id,variant_id,theoretical_qty,counted_qty,unit_cost_cents,justification,counted_by,counted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,now()))', [i.id, l.variant_id, 0, l.qty, l.cost === undefined ? o?.unit_cost_cents ?? null : l.cost, l.comment, same ? o.counted_by : x.userId, same ? o.counted_at : null]); }
  await refresh(x, i.id);
  for (const a of d.attachment_ids ?? []) await attachToInventory(x, i, a);
  await audit(x.req, before ? 'update' : 'create', 'store_inventories', i.id, before ? { numero: i.number, date: before.inventory_date, lignes: [...old.values()].map((l) => ({ article: l.variant_id, quantite: l.counted_qty })) } : null, { numero: i.number, type: 'initial', date: d.date, lignes: lines.map((l) => ({ article: variantName(vs.get(l.variant_id)), espace: vs.get(l.variant_id).space, quantite: l.qty })) }, null, x.c as any);
  return i;
}
const refresh = async (x: Ctx, id: number) => { const k = await initialBreakdown(x.c, id); for (const [line, r] of k) await x.c.query('UPDATE store_inventory_lines SET theoretical_qty=$2 WHERE id=$1', [line, r.known_qty]); };
/** Un article n'a qu'un comptage de départ : au-delà, seul un inventaire physique le corrige. */
async function assertCountable(x: Ctx, v: any, date: string, self: number | null) {
  const done = await countedSince(x, v.id, date); if (done) throw new HttpError(409, `« ${variantName(v)} » a déjà été compté à cette date ou après (${done}). Corrigez son stock par un inventaire physique.`);
  const open = await one(x.c, `SELECT i.number FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id WHERE l.variant_id=$1 AND i.status IN ('en_cours','a_valider') AND i.id<>$2`, [v.id, self ?? 0]);
  if (open) throw new HttpError(409, `« ${variantName(v)} » figure déjà dans ${open.number}, qui n’est pas terminé.`);
}
export async function attachToInventory(x: Ctx, i: any, attachmentId: number) {
  const a = await one(x.c, 'SELECT id, filename FROM attachments WHERE id=$1 AND club_id=$2', [attachmentId, x.clubId]); if (!a) throw new HttpError(400, 'Pièce jointe introuvable.');
  if (await one(x.c, 'INSERT INTO store_inventory_files(inventory_id,attachment_id,added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING attachment_id', [i.id, a.id, x.userId])) await audit(x.req, 'piece_jointe', 'store_inventories', i.id, { numero: i.number }, { ajoutee: a.filename }, null, x.c as any);
}
/** Appelée par validateInventory, document verrouillé et soumis. */
export async function validateInitial(x: Ctx, i: any, note?: string | null) {
  await refresh(x, i.id); const lines = await all(x.c, 'SELECT * FROM store_inventory_lines WHERE inventory_id=$1 ORDER BY id', [i.id]);
  const mine = i.created_by === x.userId || i.submitted_by === x.userId || lines.some((l) => l.counted_by === x.userId);
  const exception = assertSeparation(x, mine ? x.userId : null, 'la personne qui a saisi le stock initial ne peut pas le valider', note);
  const vs = await lockVariants(x, lines.map((l) => l.variant_id)); const doc = { type: 'inventaire' as const, id: i.id, ref: i.number }; let plus = 0, minus = 0;
  for (const l of lines) {
    const v = vs.get(l.variant_id)!; await assertCountable(x, v, i.inventory_date, i.id); const gap = l.counted_qty - l.theoretical_qty; if (!gap) { await x.c.query('UPDATE store_inventory_lines SET gap_value_cents=0 WHERE id=$1', [l.id]); continue; }
    if (v.stock_qty + gap < 0) throw new HttpError(409, `« ${variantName(v)} » : ${l.counted_qty} compté(s) à la date de référence, mais les sorties enregistrées depuis dépassent cette quantité. Vérifiez le comptage ou la date.`);
    const unit = l.unit_cost_cents ?? (v.stock_qty > 0 ? v.stock_value_cents / v.stock_qty : fallbackCost(v));
    const mv = gap > 0 ? await applyMove(x, { variantId: v.id, type: 'ouverture', qty: gap, cost: Math.round(gap * unit), date: i.inventory_date, reason: `Stock initial ${i.number}`, doc })
      : await applyMove(x, { variantId: v.id, type: 'sortie_anterieure', qty: -gap, date: i.inventory_date, reason: `Stock initial ${i.number} : sorties antérieures non détaillées`, doc });
    if (gap > 0) plus += gap; else minus -= gap; await x.c.query('UPDATE store_inventory_lines SET move_id=$2, gap_value_cents=$3 WHERE id=$1', [l.id, mv.id, gap > 0 ? mv.cost_cents : -mv.cost_cents]);
  }
  await x.c.query(`UPDATE store_inventories SET status='valide', validated_by=$2, validated_at=now(), validated_on=$3, validation_note=$4 WHERE id=$1`, [i.id, x.userId, x.today, note?.trim() || null]);
  await audit(x.req, 'validation', 'store_inventories', i.id, { statut: i.status }, { statut: 'valide', numero: i.number, date_reference: i.inventory_date, compte: lines.reduce((a, l) => a + l.counted_qty, 0), entrees: plus, sorties_anterieures: minus, exception }, note ?? null, x.c as any);
}
