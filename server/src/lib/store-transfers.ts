// Transferts de stock entre les quatre espaces du club.
// Une demande ne bouge aucun stock. Sa validation crée, dans une seule transaction, une sortie dans l'espace d'origine et une entrée dans
// l'espace d'arrivée, de même quantité et de même valeur : le stock global du club ne change pas (la base le vérifie aussi, migration 015).
// Un transfert n'est ni une vente, ni un achat, ni une dépense : la dépense d'origine reste comptée une seule fois.
import { HttpError, audit } from './http.js';
import { DESTINATIONS, TRANSFER_STATUS, type Space } from './store-core.js';
import { all, applyMove, assertPast, assertSeparation, lockVariants, nextNo, one, reservedQty, variantIn, variantName, VLABEL, withLabel, type Ctx, type Db } from './store.js';
import { Where, type Page } from './store-views.js';

export interface TransferIn { from_space: Space; to_space: Space; date?: string | null; reason: string; lines: { variant_id: number; qty: number }[] }
/** Quantité réellement transférable : stock de l'espace, moins ce qui est réservé à des clients. Aucun dépassement n'est possible. */
async function checkAvailable(x: Ctx, from: Space, lines: { variant_id: number; qty: number }[]) {
  const ids = lines.map((l) => l.variant_id); const vs = await lockVariants(x, ids); const reserved = await reservedQty(x, ids); const lack: string[] = [];
  for (const l of lines) {
    const v = vs.get(l.variant_id)!; if (v.destination !== from) throw new HttpError(400, `« ${variantName(v)} » n’appartient pas à l’espace « ${DESTINATIONS[from]} ».`);
    const free = Math.max(0, v.stock_qty - (reserved.get(v.id) ?? 0)); if (l.qty > free) lack.push(`${variantName(v)} : ${free} disponible(s), ${l.qty} demandé(s)`);
  }
  if (lack.length) throw new HttpError(409, `Stock insuffisant dans « ${DESTINATIONS[from]} » — ${lack.join(' ; ')}.`, { code: 'stock_insuffisant', can_force: false });
  return vs;
}
export async function createTransfer(x: Ctx, d: TransferIn) {
  const date = d.date ?? x.today; assertPast(x, date, 'La date du transfert');
  if (d.from_space === d.to_space) throw new HttpError(400, 'Choisissez deux espaces différents.');
  if (new Set(d.lines.map((l) => l.variant_id)).size !== d.lines.length) throw new HttpError(400, 'Le même article figure deux fois : regroupez les quantités.');
  const vs = await checkAvailable(x, d.from_space, d.lines);
  const t = (await one(x.c, 'INSERT INTO store_transfers(club_id,number,transfer_date,from_space,to_space,reason,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [x.clubId, await nextNo(x, 'transfert', date), date, d.from_space, d.to_space, d.reason.trim(), x.userId]))!;
  for (const l of d.lines) await x.c.query('INSERT INTO store_transfer_lines(transfer_id,from_variant_id,qty) VALUES ($1,$2,$3)', [t.id, l.variant_id, l.qty]);
  await audit(x.req, 'create', 'store_transfers', t.id, null, { numero: t.number, de: DESTINATIONS[d.from_space], vers: DESTINATIONS[d.to_space], articles: d.lines.map((l) => `${l.qty} × ${variantName(vs.get(l.variant_id)!)}`) }, t.reason, x.c as any);
  return t;
}
async function lockTransfer(x: Ctx, id: any) {
  const t = await one(x.c, 'SELECT * FROM store_transfers WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!t) throw new HttpError(404, 'Transfert introuvable.');
  if (t.status !== 'en_attente') throw new HttpError(409, `Ce transfert est déjà ${t.status === 'valide' ? 'exécuté' : 'annulé'}. Pour revenir en arrière, enregistrez un transfert inverse.`);
  return t;
}
export async function validateTransfer(x: Ctx, id: any, note?: string | null) {
  const t = await lockTransfer(x, id); const exception = assertSeparation(x, t.created_by, 'la personne qui demande un transfert ne peut pas le valider', note);
  const lines = await all(x.c, 'SELECT * FROM store_transfer_lines WHERE transfer_id=$1 ORDER BY id', [t.id]); const vs = await checkAvailable(x, t.from_space, lines.map((l) => ({ variant_id: l.from_variant_id, qty: l.qty }))); let value = 0;
  for (const l of lines) {
    const to = await variantIn(x, l.from_variant_id, t.to_space); if ((await lockVariants(x, [to])).get(to)!.stock_qty < 0) throw new HttpError(409, `Le stock de « ${variantName(vs.get(l.from_variant_id)!)} » est négatif dans l’espace d’arrivée : régularisez-le d’abord par un inventaire.`);
    const doc = { type: 'transfert' as const, id: t.id, ref: t.number };
    const out = await applyMove(x, { variantId: l.from_variant_id, type: 'transfert_sortie', qty: l.qty, date: t.transfer_date, reason: `Transfert vers ${DESTINATIONS[t.to_space as Space]} : ${t.reason}`, doc });
    const inn = await applyMove(x, { variantId: to, type: 'transfert_entree', qty: l.qty, cost: out.cost_cents, date: t.transfer_date, reason: `Transfert depuis ${DESTINATIONS[t.from_space as Space]} : ${t.reason}`, doc });
    await x.c.query('UPDATE store_transfer_lines SET to_variant_id=$2, cost_cents=$3, out_move_id=$4, in_move_id=$5 WHERE id=$1', [l.id, to, out.cost_cents, out.id, inn.id]); value += out.cost_cents;
  }
  await x.c.query(`UPDATE store_transfers SET status='valide', validated_by=$2, validated_at=now(), validation_note=$3 WHERE id=$1`, [t.id, x.userId, note?.trim() || null]);
  await audit(x.req, 'validation', 'store_transfers', t.id, { numero: t.number, statut: 'en_attente' }, { statut: 'valide', de: DESTINATIONS[t.from_space as Space], vers: DESTINATIONS[t.to_space as Space], articles: lines.map((l) => `${l.qty} × ${variantName(vs.get(l.from_variant_id)!)}`), valeur: value, exception }, note ?? null, x.c as any);
}
export async function cancelTransfer(x: Ctx, id: any, reason: string) {
  const t = await lockTransfer(x, id); await x.c.query(`UPDATE store_transfers SET status='annule', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [t.id, x.userId, reason]);
  await audit(x.req, 'annulation', 'store_transfers', t.id, { numero: t.number, statut: t.status }, { statut: 'annule' }, reason, x.c as any);
}

const SQL = `SELECT t.id, t.number, t.transfer_date, t.from_space, t.to_space, t.reason, t.status, t.created_by, u.full_name created_by_name, t.created_at, v.full_name validated_by_name, t.validated_at, t.validation_note, c.full_name cancelled_by_name, t.cancelled_at, t.cancel_reason, l.units::int units, l.cost::bigint cost_cents, l.items
  FROM store_transfers t LEFT JOIN users u ON u.id=t.created_by LEFT JOIN users v ON v.id=t.validated_by LEFT JOIN users c ON c.id=t.cancelled_by
  JOIN LATERAL (SELECT SUM(y.qty) units, SUM(y.cost_cents) AS cost, string_agg(y.qty || ' × ' || concat_ws(' – ', p.name, NULLIF(${VLABEL},'')), ', ' ORDER BY y.id) items FROM store_transfer_lines y JOIN store_variants v ON v.id=y.from_variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id WHERE y.transfer_id=t.id) l ON TRUE`;
const row = (t: any) => ({ ...t, from_label: DESTINATIONS[t.from_space as Space], to_label: DESTINATIONS[t.to_space as Space], status_label: TRANSFER_STATUS[t.status] });
export async function transferList(db: Db, clubId: number, f: { space?: string; status?: string }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `t.status=${n}`, f.status).add((n) => `(t.from_space=${n} OR t.to_space=${n})`, f.space);
  const rows = await all(db, `${SQL.replace('SELECT t.id,', 'SELECT COUNT(*) OVER ()::int full_count, t.id,')} WHERE t.club_id=$1${w.sql} ORDER BY (t.status='en_attente') DESC, t.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: rows.map(({ full_count, ...r }) => row(r)) };
}
export async function transferDetail(db: Db, clubId: number, id: any) {
  const t = await one(db, `${SQL} WHERE t.club_id=$1 AND t.id=$2`, [clubId, id]); if (!t) throw new HttpError(404, 'Transfert introuvable.');
  const lines = (await all(db, `SELECT l.id, l.from_variant_id variant_id, p.sku, p.name, ${VLABEL} variant_label, z.label size, l.qty, l.cost_cents, v.stock_qty, o.number out_number, o.stock_before out_before, o.stock_after out_after, i.number in_number, i.stock_before in_before, i.stock_after in_after
    FROM store_transfer_lines l JOIN store_variants v ON v.id=l.from_variant_id JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN store_moves o ON o.id=l.out_move_id LEFT JOIN store_moves i ON i.id=l.in_move_id WHERE l.transfer_id=$1 ORDER BY l.id`, [t.id])).map((l) => ({ ...l, label: withLabel(l.name, l.variant_label) }));
  return { ...row(t), lines };
}
