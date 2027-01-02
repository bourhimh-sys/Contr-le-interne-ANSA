// Store : inventaires physiques (et stock d'ouverture) et mouvements manuels.
// Le comptage ne modifie jamais le stock : seules les corrections validées par une personne habilitée créent des mouvements.
import { HttpError, audit, userCan } from './http.js';
import { all, applyMove, assertPast, assertSeparation, fallbackCost, lockVariants, nextNo, one, variantName, type Ctx, type MoveResult } from './store.js';
import { validateInitial } from './store-initial.js';
import { MOVE_TYPES, type MoveType, type Space } from './store-core.js';

export interface InventoryIn { kind: 'ouverture' | 'physique'; label?: string | null; inventory_date?: string | null; scope: { space?: Space | null; all?: boolean; category_ids?: number[]; product_ids?: number[]; variant_ids?: number[] } }
export async function createInventory(x: Ctx, d: InventoryIn) {
  const date = d.inventory_date ?? x.today; assertPast(x, date, 'La date de l’inventaire');
  const s = d.scope; const pick = [s.category_ids, s.product_ids, s.variant_ids].some((l) => l?.length);
  if (!s.all && !pick) throw new HttpError(400, 'Choisissez les produits à inventorier.');
  // produits en catalogue, et tout produit retiré du catalogue dont il reste du stock
  const rows = await all(x.c, `SELECT v.id, v.stock_qty, v.stock_value_cents, v.last_cost_cents, p.purchase_price_cents, EXISTS (SELECT 1 FROM store_moves m WHERE m.variant_id=v.id) used FROM store_variants v JOIN store_products p ON p.id=v.product_id
    WHERE v.club_id=$1 AND ($6::text IS NULL OR v.space=$6) AND ((v.active AND p.deleted_at IS NULL AND p.archived_at IS NULL) OR v.stock_qty <> 0)
      AND ($2::boolean OR p.category_id = ANY($3::int[]) OR p.subcategory_id = ANY($3::int[]) OR p.id = ANY($4::int[]) OR v.id = ANY($5::int[])) ORDER BY p.name, v.id FOR UPDATE OF v`,
    [x.clubId, !!s.all, s.category_ids ?? [], s.product_ids ?? [], s.variant_ids ?? [], s.space ?? null]);
  const list = d.kind === 'ouverture' ? rows.filter((r) => !r.used) : rows;
  if (!list.length) throw new HttpError(400, d.kind === 'ouverture' ? 'Tous ces produits ont déjà des mouvements de stock : utilisez un inventaire physique.' : 'Aucun produit à inventorier.');
  const busy = await all(x.c, `SELECT DISTINCT i.number FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id WHERE i.club_id=$1 AND i.status IN ('en_cours','a_valider') AND l.variant_id = ANY($2::int[])`, [x.clubId, list.map((r) => r.id)]);
  if (busy.length) throw new HttpError(409, `Certains de ces produits sont déjà dans un inventaire ouvert (${busy.map((b) => b.number).join(', ')}). Terminez-le ou annulez-le d’abord.`);
  const i = (await one(x.c, 'INSERT INTO store_inventories(club_id,number,kind,label,inventory_date,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [x.clubId, await nextNo(x, 'inventaire', date), d.kind, d.label?.trim() || null, date, x.userId]))!;
  for (const r of list) await x.c.query('INSERT INTO store_inventory_lines(inventory_id,variant_id,theoretical_qty,unit_cost_cents) VALUES ($1,$2,$3,$4)', [i.id, r.id, r.stock_qty, d.kind === 'ouverture' ? r.purchase_price_cents : null]);
  await audit(x.req, 'create', 'store_inventories', i.id, null, { numero: i.number, type: d.kind, date, variantes: list.length }, null, x.c as any);
  return i;
}
export async function lockInventory(x: Ctx, id: any, allowed: string[], what: string) {
  const i = await one(x.c, 'SELECT * FROM store_inventories WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!i) throw new HttpError(404, 'Inventaire introuvable.');
  if (!allowed.includes(i.status)) throw new HttpError(409, `Cet inventaire ne peut pas être ${what} dans son état actuel.`);
  return i;
}
/** Saisie des quantités comptées. Le stock théorique est relevé au moment du comptage : les ventes faites ensuite ne faussent pas l'écart. */
export async function saveCounts(x: Ctx, id: any, rows: { variant_id: number; counted_qty: number | null; justification?: string | null; unit_cost_cents?: number | null }[]) {
  const i = await lockInventory(x, id, ['en_cours'], 'compté'); noInitial(i);
  const lines = new Map((await all(x.c, 'SELECT * FROM store_inventory_lines WHERE inventory_id=$1', [i.id])).map((l) => [l.variant_id, l]));
  const vs = await lockVariants(x, rows.map((r) => r.variant_id)); const changed: any[] = [];
  for (const r of rows) {
    const l = lines.get(r.variant_id); if (!l) throw new HttpError(400, 'Ce produit ne fait pas partie de l’inventaire.');
    const recount = r.counted_qty !== l.counted_qty;
    await x.c.query(`UPDATE store_inventory_lines SET counted_qty=$2, justification=$3, unit_cost_cents=COALESCE($4, unit_cost_cents), theoretical_qty=$5, counted_by=$6, counted_at=CASE WHEN $2::int IS NULL THEN NULL WHEN $7 THEN now() ELSE counted_at END WHERE id=$1`,
      [l.id, r.counted_qty, r.justification === undefined ? l.justification : r.justification?.trim() || null, r.unit_cost_cents ?? null, recount ? vs.get(r.variant_id)!.stock_qty : l.theoretical_qty, r.counted_qty == null ? null : recount ? x.userId : l.counted_by, recount]);
    if (recount) changed.push({ article: variantName(vs.get(r.variant_id)!), compte_avant: l.counted_qty, compte: r.counted_qty });
  }
  if (changed.length) await audit(x.req, 'comptage', 'store_inventories', i.id, null, { numero: i.number, saisies: changed.slice(0, 200) }, null, x.c as any);
}
const gaps = (lines: any[]) => lines.filter((l) => l.counted_qty != null && l.counted_qty !== l.theoretical_qty);
/** Fin du comptage : chaque écart est justifié ; les produits non comptés ne sont jamais considérés comme absents. */
export async function submitInventory(x: Ctx, id: any, d: { allow_uncounted?: boolean }) {
  const i = await lockInventory(x, id, ['en_cours'], 'soumis');
  const lines = await all(x.c, 'SELECT * FROM store_inventory_lines WHERE inventory_id=$1', [i.id]);
  const uncounted = lines.filter((l) => l.counted_qty == null).length;
  if (uncounted === lines.length) throw new HttpError(400, 'Aucune quantité n’a été comptée.');
  if (uncounted && !d.allow_uncounted) throw new HttpError(409, `${uncounted} ligne(s) n’ont pas été comptées. Elles ne seront pas corrigées : confirmez pour continuer.`, { code: 'non_comptes', count: uncounted });
  if (i.kind === 'ouverture') {
    const noCost = lines.filter((l) => l.counted_qty > 0 && l.unit_cost_cents == null).length;
    if (noCost) throw new HttpError(400, `Indiquez le coût unitaire des produits comptés (${noCost} manquant(s)) : il sert à valoriser le stock d’ouverture.`, { code: 'cout' });
  } else if (i.kind === 'physique') {
    const unjustified = gaps(lines).filter((l) => !l.justification || l.justification.trim().length < 3).length;
    if (unjustified) throw new HttpError(400, `Justifiez chaque écart avant de soumettre l’inventaire (${unjustified} à justifier).`, { code: 'justification_ecart' });
  }
  await x.c.query(`UPDATE store_inventories SET status='a_valider', submitted_by=$2, submitted_at=now() WHERE id=$1`, [i.id, x.userId]);
  await audit(x.req, 'soumission', 'store_inventories', i.id, { statut: i.status }, { statut: 'a_valider', numero: i.number, ecarts: gaps(lines).length, non_comptes: uncounted }, null, x.c as any);
}
export async function reopenInventory(x: Ctx, id: any, reason: string) {
  const i = await lockInventory(x, id, ['a_valider'], 'rouvert');
  await x.c.query(`UPDATE store_inventories SET status='en_cours', submitted_by=NULL, submitted_at=NULL WHERE id=$1`, [i.id]);
  await audit(x.req, 'reouverture', 'store_inventories', i.id, { statut: i.status }, { statut: 'en_cours', numero: i.number }, reason, x.c as any);
}
/** Validation : un mouvement de correction par écart (écart = stock physique − stock théorique au moment du comptage). */
export async function validateInventory(x: Ctx, id: any, note?: string | null) {
  const i = await lockInventory(x, id, ['a_valider'], 'validé'); if (i.kind === 'initial') return validateInitial(x, i, note);
  const lines = await all(x.c, 'SELECT * FROM store_inventory_lines WHERE inventory_id=$1 ORDER BY id', [i.id]);
  const mine = i.created_by === x.userId || i.submitted_by === x.userId || lines.some((l) => l.counted_by === x.userId);
  const exception = assertSeparation(x, mine ? x.userId : null, 'la personne qui a lancé ou compté l’inventaire ne peut pas le valider', note);
  const vs = await lockVariants(x, lines.map((l) => l.variant_id)); let plus = 0, minus = 0, value = 0;
  for (const l of gaps(lines)) {
    const gap = l.counted_qty - l.theoretical_qty; const v = vs.get(l.variant_id)!; const opening = i.kind === 'ouverture'; let mv: MoveResult;
    const reason = opening ? `Stock d’ouverture ${i.number}` : `Inventaire ${i.number} : ${l.justification ?? 'écart constaté'}`; const doc = { type: 'inventaire' as const, id: i.id, ref: i.number };
    if (gap > 0) {
      const unit = l.unit_cost_cents ?? (v.stock_qty > 0 ? v.stock_value_cents / v.stock_qty : fallbackCost(v));
      mv = await applyMove(x, { variantId: l.variant_id, type: opening ? 'ouverture' : 'inventaire_plus', qty: gap, cost: Math.round(gap * unit), date: i.inventory_date, reason, doc }); plus += gap; value += mv.cost_cents;
    } else { mv = await applyMove(x, { variantId: l.variant_id, type: 'inventaire_moins', qty: -gap, date: i.inventory_date, reason, doc, force: note }); minus -= gap; value -= mv.cost_cents; }
    await x.c.query('UPDATE store_inventory_lines SET move_id=$2, gap_value_cents=$3 WHERE id=$1', [l.id, mv.id, gap > 0 ? mv.cost_cents : -mv.cost_cents]);
  }
  await x.c.query(`UPDATE store_inventories SET status='valide', validated_by=$2, validated_at=now(), validated_on=$3, validation_note=$4 WHERE id=$1`, [i.id, x.userId, x.today, note?.trim() || null]);
  await audit(x.req, 'validation', 'store_inventories', i.id, { statut: i.status }, { statut: 'valide', numero: i.number, excedents: plus, manquants: minus, valeur: value, exception }, note ?? null, x.c as any);
}
export async function cancelInventory(x: Ctx, id: any, reason: string) {
  const i = await lockInventory(x, id, ['en_cours', 'a_valider'], 'annulé');
  await x.c.query(`UPDATE store_inventories SET status='annule', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [i.id, x.userId, reason]);
  await audit(x.req, 'annulation', 'store_inventories', i.id, { statut: i.status, numero: i.number }, { statut: 'annule' }, reason, x.c as any);
}
const noInitial = (i: any) => { if (i.kind === 'initial') throw new HttpError(409, 'Stock initial : modifiez-le depuis « Historique et stock initial ».'); };
export async function updateInventory(x: Ctx, id: any, d: { label?: string | null; inventory_date?: string }) {
  const i = await lockInventory(x, id, ['en_cours', 'a_valider'], 'modifié'); noInitial(i); const date = d.inventory_date ?? i.inventory_date; assertPast(x, date, 'La date de l’inventaire');
  await x.c.query('UPDATE store_inventories SET label=$2, inventory_date=$3 WHERE id=$1', [i.id, d.label === undefined ? i.label : d.label?.trim() || null, date]);
  await audit(x.req, 'update', 'store_inventories', i.id, { libelle: i.label, date: i.inventory_date }, { libelle: d.label, date }, null, x.c as any);
}

// ------------------------------------------------------------ Entrées et sorties manuelles autorisées
export interface ManualMoveIn { variant_id: number; type: MoveType; qty: number; reason: string; doc_ref?: string | null; date?: string | null; force_note?: string | null }
export async function manualMove(x: Ctx, d: ManualMoveIn) {
  const def = MOVE_TYPES.find((m) => m.value === d.type);
  if (!def?.manual) throw new HttpError(400, 'Ce type de mouvement est créé automatiquement par son document (vente, réception, retour, inventaire).');
  const date = d.date ?? x.today; assertPast(x, date, 'La date du mouvement');
  if (date !== x.today && !userCan(x.req, 'store.manage')) throw new HttpError(403, 'Seul le responsable du Store peut enregistrer un mouvement à une date passée.');
  const v = (await lockVariants(x, [d.variant_id])).get(d.variant_id)!;
  const mv = await applyMove(x, { variantId: v.id, type: d.type, qty: d.qty, reason: d.reason.trim(), date, doc: { type: def.direction, ref: d.doc_ref?.trim() || null }, force: d.force_note });
  await audit(x.req, 'mouvement', 'store_moves', mv.id, { article: variantName(v), stock: v.stock_qty }, { numero: mv.number, type: def.label, quantite: def.direction === 'sortie' ? -d.qty : d.qty, stock: mv.stock_after }, d.force_note ? `${d.reason} — ${d.force_note}` : d.reason, x.c as any);
  return mv;
}
