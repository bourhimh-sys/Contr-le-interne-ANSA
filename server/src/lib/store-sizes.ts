// Gestion des tailles : liste entièrement libre, tenue par le club. Une taille est identifiée par son numéro interne :
// la renommer ou la désactiver ne touche ni les articles, ni leurs mouvements.
import { HttpError, audit } from './http.js';
import { all, one, type Ctx, type Db } from './store.js';

export const sizeRows = (db: Db, clubId: number) => all(db, `SELECT z.id, z.label, z.family, z.sort, z.active, COALESCE((SELECT json_agg(k.category_id ORDER BY k.category_id) FROM store_category_sizes k WHERE k.size_id=z.id), '[]'::json) category_ids, (SELECT COUNT(DISTINCT product_id) FROM store_variants v WHERE v.size_id=z.id)::int products FROM store_sizes z WHERE z.club_id=$1 ORDER BY z.sort, z.id`, [clubId]);
const lock = async (x: Ctx, id: any) => { const s = await one(x.c, 'SELECT * FROM store_sizes WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!s) throw new HttpError(404, 'Taille introuvable.'); return s; };
async function assertFree(x: Ctx, label: string, self = 0) { const s = await one(x.c, 'SELECT label, active FROM store_sizes WHERE club_id=$1 AND lower(label)=lower($2) AND id<>$3', [x.clubId, label, self]); if (s) throw new HttpError(409, `La taille « ${s.label} » existe déjà${s.active ? '' : ' (désactivée)'}.`); }
const clean = (s?: string | null) => s?.trim() || null;
export async function createSize(x: Ctx, d: { label: string; family?: string | null; sort?: number; category_id?: number | null }) {
  await assertFree(x, d.label); const last = (await one(x.c, 'SELECT COALESCE(MAX(sort),0)::int n FROM store_sizes WHERE club_id=$1', [x.clubId]))!.n;
  const row = (await one(x.c, 'INSERT INTO store_sizes(club_id,label,family,sort) VALUES ($1,$2,$3,$4) RETURNING *', [x.clubId, d.label, clean(d.family), d.sort ?? last + 1]))!;
  // ajoutée depuis la fiche d'un produit : sa catégorie, si elle a une liste propre, la propose aussi
  if (d.category_id) await x.c.query('INSERT INTO store_category_sizes(category_id,size_id) SELECT k.id, $2 FROM store_categories k WHERE k.id=$1 AND k.club_id=$3 AND EXISTS (SELECT 1 FROM store_category_sizes c WHERE c.category_id=k.id)', [d.category_id, row.id, x.clubId]);
  await audit(x.req, 'create', 'store_sizes', row.id, null, row, null, x.c as any); return row;
}
/** Plusieurs tailles d'un coup, dans l'ordre donné ; celles qui existent déjà sont laissées telles quelles. */
export async function createSizes(x: Ctx, d: { labels: string[]; family?: string | null }) {
  const known = new Set((await all(x.c, 'SELECT lower(label) l FROM store_sizes WHERE club_id=$1', [x.clubId])).map((r) => r.l)); const created: any[] = []; const skipped: string[] = [];
  for (const label of d.labels.map((l) => l.trim()).filter(Boolean)) { if (known.has(label.toLowerCase())) { skipped.push(label); continue; } known.add(label.toLowerCase()); created.push(await createSize(x, { label, family: d.family })); }
  return { created, skipped };
}
export async function updateSize(x: Ctx, id: any, d: { label: string; family?: string | null; sort?: number; active?: boolean }) {
  const b = await lock(x, id); await assertFree(x, d.label, b.id);
  const row = (await one(x.c, 'UPDATE store_sizes SET label=$2, family=$3, sort=$4, active=$5 WHERE id=$1 RETURNING *', [b.id, d.label, d.family === undefined ? b.family : clean(d.family), d.sort ?? b.sort, d.active ?? b.active]))!;
  if (row.label !== b.label) await x.c.query('UPDATE school_items i SET size=$2 FROM store_variants v WHERE v.id=i.variant_id AND v.size_id=$1', [b.id, row.label]);   // fiches de l'école reliées au catalogue
  await audit(x.req, row.label !== b.label ? 'renommage' : 'update', 'store_sizes', b.id, b, row, null, x.c as any); return row;
}
export async function deleteSize(x: Ctx, id: any) {
  const b = await lock(x, id); const n = (await one(x.c, 'SELECT COUNT(DISTINCT product_id)::int n FROM store_variants WHERE size_id=$1', [b.id]))!.n;
  if (n) throw new HttpError(409, `La taille « ${b.label} » est utilisée par ${n} produit(s) : désactivez-la, son historique est conservé.`, { code: 'taille_utilisee' });
  await x.c.query('DELETE FROM store_sizes WHERE id=$1', [b.id]); await audit(x.req, 'delete', 'store_sizes', b.id, b, null, null, x.c as any);
}
export async function orderSizes(x: Ctx, ids: number[]) {
  const mine = (await all(x.c, 'SELECT id, label FROM store_sizes WHERE club_id=$1 ORDER BY sort, id', [x.clubId])); if (ids.length !== mine.length || new Set(ids).size !== ids.length || ids.some((i) => !mine.some((m) => m.id === i))) throw new HttpError(409, 'La liste des tailles a changé : actualisez la page.');
  for (const [n, i] of ids.entries()) await x.c.query('UPDATE store_sizes SET sort=$2 WHERE id=$1', [i, n + 1]);
  await audit(x.req, 'ordre', 'store_sizes', x.clubId, { ordre: mine.map((m) => m.label) }, { ordre: ids.map((i) => mine.find((m) => m.id === i)!.label) }, null, x.c as any);
}
/** Tailles proposées pour une catégorie. Liste vide : toutes les tailles. */
export async function setCategorySizes(x: Ctx, categoryId: any, ids: number[]) {
  const k = await one(x.c, 'SELECT id, name FROM store_categories WHERE id=$1 AND club_id=$2', [categoryId, x.clubId]); if (!k) throw new HttpError(404, 'Catégorie introuvable.');
  const list = await all(x.c, 'SELECT id, label FROM store_sizes WHERE club_id=$1 AND id = ANY($2::int[]) ORDER BY sort', [x.clubId, ids]); if (list.length !== new Set(ids).size) throw new HttpError(400, 'Taille inconnue.');
  const before = (await all(x.c, 'SELECT z.label FROM store_category_sizes c JOIN store_sizes z ON z.id=c.size_id WHERE c.category_id=$1 ORDER BY z.sort', [k.id])).map((r) => r.label);
  await x.c.query('DELETE FROM store_category_sizes WHERE category_id=$1', [k.id]); for (const s of list) await x.c.query('INSERT INTO store_category_sizes(category_id,size_id) VALUES ($1,$2)', [k.id, s.id]);
  await audit(x.req, 'update', 'store_categories', k.id, { categorie: k.name, tailles: before }, { categorie: k.name, tailles: list.map((s) => s.label) }, null, x.c as any);
}
