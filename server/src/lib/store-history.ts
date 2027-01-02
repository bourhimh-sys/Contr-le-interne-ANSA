// Anciennes commandes fournisseurs : passées avant la mise en service, parfois déjà reçues, facturées et payées.
//
// Brouillon → à valider → validée. Tant qu'elle n'est pas validée, une ancienne commande n'a aucun effet : ni stock, ni dépense, ni coût.
// La validation, par une autre personne, déroule en une seule transaction les mêmes opérations qu'une commande en temps réel, à leurs dates
// réelles : commande passée, réception des seules quantités reçues, facture, paiement. Le reliquat reste à recevoir.
// Contre le double comptage :
//   - stock    : ce qu'un comptage physique postérieur comprend déjà n'entre pas une seconde fois (countedSince) ;
//   - dépenses : l'achat peut être rattaché à une dépense existante ; une dépense semblable est signalée avant toute création ;
//   - import   : même numéro, même facture ou même contenu chez le même fournisseur = refus.
import { pool } from '../db/index.js';
import { HttpError, audit } from './http.js';
import { DESTINATIONS, orderTotals, ORIGINS, PO_STATUS, INVENTORY_STATUS, type Destination } from './store-core.js';
import { ensureVariant, type ArticleRef } from './store-catalog.js';
import { all, assertPast, dfr, lockVariants, madTxt, nextNo, one, variantName, type Ctx } from './store.js';
import * as P from './store-purchases.js';
import { Where, type Page } from './store-views.js';

export type Finance = 'creer' | 'existante' | 'aucune'; export type PayStatus = 'inconnu' | 'non_paye' | 'partiel' | 'paye';
export interface HistoricLine extends ArticleRef { qty: number; received: number; unit_cost_cents?: number | null; discount_cents?: number | null }
export interface HistoricIn {
  origin_ref?: string | null; supplier_id?: number | null; order_date?: string | null; delivered_on?: string | null; received_on?: string | null; invoice_ref?: string | null; invoice_date?: string | null; invoice_cents?: number | null;
  stated_total_cents?: number | null; payment_method?: string | null; payment_status?: PayStatus; paid_cents?: number | null; paid_on?: string | null; account_id?: number | null; finance?: Finance; expense_id?: number | null;
  vat_rate?: number | null; shipping_cents?: number | null; other_cents?: number | null; other_label?: string | null; notes?: string | null; lines: HistoricLine[]; attachment_ids?: number[] | null; import_id?: number | null;
}
export const UNKNOWN_SUPPLIER = 'Fournisseur non renseigné';
const text = (s?: string | null) => s?.trim() || null;
/** Fournisseur absent du document : fiche commune au nom explicite, à remplacer dès que l'information est connue. */
export async function supplierFor(x: Ctx, id: number | null | undefined) {
  if (id) { const s = await one(x.c, 'SELECT id FROM store_suppliers WHERE id=$1 AND club_id=$2', [id, x.clubId]); if (!s) throw new HttpError(400, 'Fournisseur inconnu.'); return s.id as number; }
  const s = await one(x.c, 'SELECT s.id FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1 AND t.name=$2', [x.clubId, UNKNOWN_SUPPLIER]); return (s ?? (await P.saveSupplier(x, null, { name: UNKNOWN_SUPPLIER }))).id as number;
}
/** Dates absentes : déduites de la plus proche date connue, et signalées comme estimées. */
export function resolveDates(d: { order_date?: string | null; delivered_on?: string | null; received_on?: string | null; invoice_date?: string | null }, received: boolean) {
  const order = d.order_date ?? [d.delivered_on, d.received_on, d.invoice_date].filter((v): v is string => !!v).sort()[0] ?? null;
  const reception = received ? d.received_on ?? d.delivered_on ?? (d.invoice_date && order && d.invoice_date >= order ? d.invoice_date : order) : null;
  return { order, reception, estimated: [!d.order_date && 'commande', received && !d.received_on && !d.delivered_on && 'réception'].filter(Boolean) as string[] };
}
/** Empreinte du contenu, indépendante de l'ordre des lignes. */
export const signatureOf = (date: string, lines: { variant_id: number; qty: number; received: number }[]) => `${date}|${lines.map((l) => `${l.variant_id}:${l.qty}:${l.received}`).sort().join(',')}`;
export async function findDuplicate(c: Ctx['c'], clubId: number, d: { supplier_id: number; origin_ref: string | null; invoice_ref: string | null; signature: string | null }, self = 0): Promise<string | null> {
  const r = await one(c, `SELECT o.number, o.status, h.origin_ref, h.invoice_ref FROM store_po_history h JOIN store_purchase_orders o ON o.id=h.order_id WHERE o.club_id=$1 AND o.supplier_id=$2 AND o.status<>'annulee' AND o.id<>$3
    AND (lower(h.origin_ref)=lower($4) OR lower(h.invoice_ref)=lower($5) OR (h.signature=$6 AND (h.origin_ref IS NULL OR $4::text IS NULL) AND (h.invoice_ref IS NULL OR $5::text IS NULL))) ORDER BY o.id LIMIT 1`, [clubId, d.supplier_id, self, d.origin_ref, d.invoice_ref, d.signature]);
  if (r) { const why = d.origin_ref && r.origin_ref?.toLowerCase() === d.origin_ref.toLowerCase() ? `même numéro d’origine « ${r.origin_ref} »` : d.invoice_ref && r.invoice_ref?.toLowerCase() === d.invoice_ref.toLowerCase() ? `même facture « ${r.invoice_ref} »` : 'mêmes articles, quantités et date : indiquez un numéro de commande ou de facture si ce sont deux commandes différentes'; return `déjà enregistrée sous ${r.number} (${(PO_STATUS[r.status] ?? r.status).toLowerCase()}) — ${why}`; }
  const live = d.origin_ref ? await one(c, `SELECT number FROM store_purchase_orders WHERE club_id=$1 AND supplier_id=$2 AND status<>'annulee' AND id<>$3 AND lower(number)=lower($4)`, [clubId, d.supplier_id, self, d.origin_ref]) : null; if (live) return `${live.number} est une commande déjà gérée dans l’application`;
  const inv = d.invoice_ref ? await one(c, `SELECT f.invoice_no, COALESCE(o.number, r.number) doc FROM store_purchase_invoices f LEFT JOIN store_purchase_orders o ON o.id=f.order_id LEFT JOIN store_receptions r ON r.id=f.reception_id WHERE f.club_id=$1 AND f.supplier_id=$2 AND f.cancelled_at IS NULL AND lower(f.invoice_no)=lower($3) AND COALESCE(f.order_id,0)<>$4`, [clubId, d.supplier_id, d.invoice_ref, self]) : null;
  return inv ? `la facture ${inv.invoice_no} est déjà enregistrée (${inv.doc})` : null;
}
async function lockHistoric(x: Ctx, id: any, status: string[] | null, what: string) {
  const o = await P.lockPo(x, id, status, what); if (o.origin !== 'historique') throw new HttpError(409, 'Cette commande a été enregistrée en temps réel.');
  return { o, h: (await one(x.c, 'SELECT * FROM store_po_history WHERE order_id=$1', [o.id]))! };
}
export async function saveHistoric(x: Ctx, id: any | null, d: HistoricIn) {
  const cur = id == null ? null : await lockHistoric(x, id, ['brouillon'], 'modifiée (seul un brouillon est modifiable)');
  if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un article.');
  const received = d.lines.some((l) => l.received > 0); const dates = resolveDates(d, received);
  if (!dates.order) throw new HttpError(400, 'Indiquez au moins une date (commande, livraison, réception ou facture).');
  for (const [v, n] of [[dates.order, 'La date de commande'], [d.delivered_on, 'La date de livraison'], [d.received_on, 'La date de réception'], [d.invoice_date, 'La date de facture'], [d.paid_on, 'La date de paiement']] as const) if (v) assertPast(x, v, n);
  if (dates.reception && dates.reception < dates.order) throw new HttpError(400, 'La réception est antérieure à la commande.'); if (d.delivered_on && d.delivered_on < dates.order) throw new HttpError(400, 'La livraison est antérieure à la commande.');
  for (const l of d.lines) { if (l.received > l.qty) throw new HttpError(400, 'Une quantité reçue dépasse la quantité commandée : corrigez la ligne.'); if ((l.discount_cents ?? 0) > l.qty * (l.unit_cost_cents ?? 0)) throw new HttpError(400, 'Une remise dépasse le montant de sa ligne.'); }
  const supplier = await supplierFor(x, d.supplier_id); const lines: { variant_id: number; qty: number; received: number; unit_cost_cents: number; discount_cents: number; unknown: boolean }[] = [];
  for (const l of d.lines) lines.push({ variant_id: await ensureVariant(x, l), qty: l.qty, received: l.received, unit_cost_cents: l.unit_cost_cents ?? 0, discount_cents: l.discount_cents ?? 0, unknown: l.unit_cost_cents == null });
  if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'Le même article (taille, couleur, espace) figure deux fois : regroupez les quantités.');
  const finance = d.finance ?? 'creer'; if (finance === 'existante' && !d.expense_id) throw new HttpError(400, 'Choisissez la dépense déjà enregistrée.');
  if (finance === 'existante' && !(await one(x.c, 'SELECT 1 FROM expenses WHERE id=$1 AND club_id=$2 AND NOT cancelled', [d.expense_id, x.clubId]))) throw new HttpError(400, 'Dépense introuvable ou annulée.');
  if (d.account_id && !(await one(x.c, 'SELECT 1 FROM bank_accounts WHERE id=$1 AND club_id=$2', [d.account_id, x.clubId]))) throw new HttpError(400, 'Compte de paiement inconnu.');
  const ref = text(d.origin_ref), invoice = text(d.invoice_ref), signature = signatureOf(dates.order, lines); const dup = await findDuplicate(x.c, x.clubId, { supplier_id: supplier, origin_ref: ref, invoice_ref: invoice, signature }, cur?.o.id);
  if (dup) throw new HttpError(409, `Commande en double : ${dup}.`, { code: 'doublon' });
  const vals = [supplier, dates.order, d.shipping_cents ?? 0, d.other_cents ?? 0, text(d.other_label), text(d.notes), d.vat_rate ?? 0];
  const o = cur ? (await one(x.c, 'UPDATE store_purchase_orders SET supplier_id=$2, order_date=$3, shipping_cents=$4, other_cents=$5, other_label=$6, notes=$7, vat_rate=$8 WHERE id=$1 RETURNING *', [cur.o.id, ...vals]))!
    : (await one(x.c, `INSERT INTO store_purchase_orders(club_id,number,origin,supplier_id,order_date,shipping_cents,other_cents,other_label,notes,vat_rate,created_by) VALUES ($1,$2,'historique',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [x.clubId, await nextNo(x, 'commande_historique', dates.order), ...vals, x.userId]))!;
  const before = cur ? await all(x.c, 'SELECT variant_id, qty, hist_received, unit_cost_cents, discount_cents FROM store_purchase_order_lines WHERE order_id=$1 ORDER BY id', [o.id]) : null;
  await x.c.query('DELETE FROM store_purchase_order_lines WHERE order_id=$1', [o.id]);
  for (const l of lines) await x.c.query('INSERT INTO store_purchase_order_lines(order_id,variant_id,qty,hist_received,unit_cost_cents,discount_cents,cost_unknown) VALUES ($1,$2,$3,$4,$5,$6,$7)', [o.id, l.variant_id, l.qty, l.received, l.unit_cost_cents, l.discount_cents, l.unknown]);
  const h: Record<string, any> = { origin_ref: ref, delivered_on: d.delivered_on ?? null, received_on: d.received_on ?? null, invoice_ref: invoice, invoice_date: d.invoice_date ?? null, invoice_cents: d.invoice_cents ?? null, stated_total_cents: d.stated_total_cents ?? null, payment_method: text(d.payment_method), payment_status: d.payment_status ?? 'inconnu',
    paid_cents: d.paid_cents ?? null, paid_on: d.paid_on ?? null, account_id: d.account_id ?? null, finance, expense_id: finance === 'existante' ? d.expense_id : null, estimated: dates.estimated.join(', ') || null, signature, import_id: cur ? cur.h.import_id : d.import_id ?? null };
  const k = Object.keys(h); await x.c.query(`INSERT INTO store_po_history(order_id,${k.join(',')}) VALUES ($1,${k.map((_, i) => `$${i + 2}`).join(',')}) ON CONFLICT (order_id) DO UPDATE SET ${k.map((c) => `${c}=EXCLUDED.${c}`).join(',')}`, [o.id, ...Object.values(h)]);
  for (const a of d.attachment_ids ?? []) await P.attachToPo(x, o, a);
  await audit(x.req, cur ? 'update' : 'create', 'store_purchase_orders', o.id, cur ? { ...cur.o, ...cur.h, lignes: before } : null, { ...o, ...h, origine: ORIGINS.historique, lignes: lines }, null, x.c as any);
  return o;
}
const totals = async (x: Ctx, o: any) => { const l = await all(x.c, 'SELECT l.*, v.space destination FROM store_purchase_order_lines l JOIN store_variants v ON v.id=l.variant_id WHERE l.order_id=$1 ORDER BY l.id', [o.id]); return { lines: l, t: orderTotals(l as any, Number(o.vat_rate), o.shipping_cents + o.other_cents) }; };
/** Ce qui manque encore pour intégrer la commande. Une information absente n'empêche jamais d'enregistrer le brouillon. */
function missing(h: any, lines: any[], total: number): string[] {
  const create = h.finance === 'creer'; const pays = create && ['partiel', 'paye'].includes(h.payment_status);
  return [create && lines.some((l) => l.cost_unknown) && 'le prix de chaque article (ou choisissez de ne pas créer la dépense)', create && !total && 'un montant supérieur à zéro', pays && !h.account_id && 'le compte qui a payé (ou « Inconnu » comme statut de paiement)', create && h.payment_status === 'partiel' && !h.paid_cents && 'le montant déjà payé', h.payment_status === 'partiel' && h.paid_cents > total && create && 'un montant payé inférieur ou égal au total'].filter(Boolean) as string[];
}
export async function submitHistoric(x: Ctx, id: any) {
  const { o, h } = await lockHistoric(x, id, ['brouillon'], 'soumise'); const { lines, t } = await totals(x, o); const m = missing(h, lines, t.ttc);
  if (m.length) throw new HttpError(400, `${h.origin_ref ? `Commande ${h.origin_ref}` : o.number} : avant la demande de validation, indiquez ${m.join(' ; ')}.`); await P.submitPo(x, o.id);
}
export async function validateHistoric(x: Ctx, id: any, d: { note?: string | null; confirm_expense?: boolean }) {
  const { o, h } = await lockHistoric(x, id, ['en_attente'], 'validée'); const { lines, t } = await totals(x, o); const m = missing(h, lines, t.ttc); if (m.length) throw new HttpError(400, `Il manque ${m.join(' ; ')}. Renvoyez la commande en brouillon pour la compléter.`);
  const dup = await findDuplicate(x.c, x.clubId, { supplier_id: o.supplier_id, origin_ref: h.origin_ref, invoice_ref: h.invoice_ref, signature: h.signature }, o.id); if (dup) throw new HttpError(409, `Commande en double : ${dup}.`, { code: 'doublon' });
  const create = h.finance === 'creer';
  if (create && !d.confirm_expense) {   // la même dépense a pu être saisie ou importée directement dans les finances
    const same = await all(x.c, `SELECT e.reference, e.commitment_date, COALESCE(e.invoiced_cents, e.committed_cents)::bigint cents FROM expenses e JOIN store_suppliers s ON s.third_party_id=e.third_party_id WHERE e.club_id=$1 AND s.id=$2 AND NOT e.cancelled AND e.data_origin<>'store' AND COALESCE(e.invoiced_cents, e.committed_cents)=$3 AND abs(COALESCE(e.invoice_date, e.commitment_date) - $4::date) <= 92 ORDER BY e.id LIMIT 5`, [x.clubId, o.supplier_id, t.ttc, h.invoice_date ?? o.order_date]);
    if (same.length) throw new HttpError(409, `Une dépense du même fournisseur et du même montant existe déjà : ${same.map((e) => `${e.reference} du ${dfr(e.commitment_date)}, ${madTxt(e.cents)}`).join(' ; ')}. S’il s’agit du même achat, renvoyez la commande en brouillon et rattachez cette dépense.`, { code: 'depense_similaire', expenses: same });
  }
  await P.validatePo(x, o.id, d.note); await P.placePo(x, o.id, o.order_date, create);
  const got = lines.filter((l) => l.hist_received > 0); const dates = resolveDates({ ...h, order_date: o.order_date }, got.length > 0); let counted: any[] = [];
  if (got.length) {
    const r = await P.createReception(x, o.id, { reception_date: dates.reception, notes: 'Réception historique', lines: got.map((l) => ({ order_line_id: l.id, qty_received: l.hist_received })) }); await P.validateReception(x, r.id, d.note);
    counted = await all(x.c, 'SELECT variant_id, qty_received qty, counted_ref, cost_cents, move_id FROM store_reception_lines WHERE reception_id=$1 ORDER BY id', [r.id]);
  }
  let invoiced = 0;
  if (create && t.ttc > 0 && (h.invoice_ref || h.invoice_cents || got.length)) {
    const all_in = lines.every((l) => l.hist_received >= l.qty); invoiced = h.invoice_cents || (all_in ? t.ttc : counted.reduce((a, l) => a + Number(l.cost_cents), 0));
    if (invoiced > 0) { const date = h.invoice_date ?? dates.reception ?? o.order_date; await P.addInvoice(x, o.id, { invoice_no: h.invoice_ref ?? `Sans référence (${o.number})`, invoice_date: date, amount_cents: invoiced, final: all_in, attachment_id: null }); }
  }
  if (create && ['partiel', 'paye'].includes(h.payment_status)) {
    const due = all_invoiced(lines) ? invoiced : t.ttc; const amount = h.payment_status === 'paye' ? h.paid_cents || due : h.paid_cents;
    await P.payOrder(x, o.id, { payment_date: h.paid_on ?? h.invoice_date ?? dates.reception ?? o.order_date, amount_cents: amount, account_id: h.account_id, method: h.payment_method, historical: true });
  }
  const vs = await lockVariants(x, lines.map((l) => l.variant_id)); const entered = counted.filter((l) => l.move_id);
  await audit(x.req, 'integration', 'store_purchase_orders', o.id, { numero: o.number, statut: 'en_attente' }, { origine: ORIGINS.historique, numero_origine: h.origin_ref, date_reelle: o.order_date, quantites_integrees: entered.reduce((a, l) => a + l.qty, 0), articles: entered.map((l) => `${l.qty} × ${variantName(vs.get(l.variant_id)!)} (${DESTINATIONS[vs.get(l.variant_id)!.destination as Destination]})`), deja_comptees: counted.filter((l) => !l.move_id).reduce((a, l) => a + l.qty, 0), a_recevoir: lines.reduce((a, l) => a + l.qty - l.hist_received, 0), depense: create ? t.ttc : 0, facture: invoiced }, d.note ?? null, x.c as any);
}
const all_invoiced = (lines: any[]) => lines.every((l) => l.hist_received >= l.qty);

/** Dépenses saisies hors du Store qui peuvent correspondre à un ancien achat. */
export const linkableExpenses = (clubId: number, f: { q?: string; supplier_id?: number }) => { const w = new Where([clubId]); w.add((n) => `e.third_party_id=(SELECT third_party_id FROM store_suppliers WHERE id=${n})`, f.supplier_id).add((n) => `(e.reference ILIKE ${n} OR t.name ILIKE ${n} OR e.notes ILIKE ${n})`, f.q ? `%${f.q}%` : undefined);
  return all(pool as any, `SELECT e.id, e.reference, t.name supplier, e.commitment_date op_date, COALESCE(e.invoiced_cents, e.committed_cents)::bigint amount_cents, e.notes FROM expenses e LEFT JOIN third_parties t ON t.id=e.third_party_id WHERE e.club_id=$1 AND NOT e.cancelled AND e.data_origin<>'store'${w.sql} ORDER BY e.commitment_date DESC, e.id DESC LIMIT 100`, w.p); };

// ------------------------------------------------------------ Historique des achats et du stock, par origine
const CHANGES = (entity: string, id: string) => `(SELECT COUNT(*) FROM audit_log a WHERE a.club_id=$1 AND a.entity='${entity}' AND a.entity_id=${id}::text)::int`;
export async function timeline(clubId: number, f: { origin?: string; q?: string }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `h.origin=${n}`, f.origin); if (f.q) w.add((n) => `(h.number ILIKE ${n} OR h.ref ILIKE ${n} OR h.label ILIKE ${n})`, `%${f.q}%`);
  const rows = await all(pool as any, `SELECT COUNT(*) OVER ()::int full_count, h.* FROM (
      SELECT 'store_purchase_orders' entity, o.id, o.origin, o.number, y.origin_ref ref, t.name label, o.order_date real_date, o.created_at recorded_at, u.full_name user_label, v.full_name validated_by, o.validated_at, o.status, l.units::int units, COALESCE(r.n,0)::int integrated, COALESCE(r.c,0)::int counted,
        (l.goods + o.shipping_cents + o.other_cents + ROUND((l.goods + o.shipping_cents + o.other_cents) * o.vat_rate / 100))::bigint total_cents, (SELECT COUNT(*) FROM store_po_files WHERE order_id=o.id)::int files, ${CHANGES('store_purchase_orders', 'o.id')} events
      FROM store_purchase_orders o JOIN store_suppliers s ON s.id=o.supplier_id JOIN third_parties t ON t.id=s.third_party_id LEFT JOIN store_po_history y ON y.order_id=o.id LEFT JOIN users u ON u.id=o.created_by LEFT JOIN users v ON v.id=o.validated_by
      JOIN LATERAL (SELECT COALESCE(SUM(qty),0) units, COALESCE(SUM(qty*unit_cost_cents-discount_cents),0) goods FROM store_purchase_order_lines WHERE order_id=o.id) l ON TRUE
      LEFT JOIN LATERAL (SELECT SUM(x.qty_received-x.qty_refused) FILTER (WHERE x.move_id IS NOT NULL) n, SUM(x.qty_received-x.qty_refused) FILTER (WHERE x.counted_ref IS NOT NULL) c FROM store_receptions g JOIN store_reception_lines x ON x.reception_id=g.id WHERE g.order_id=o.id AND g.status='validee') r ON TRUE WHERE o.club_id=$1
      UNION ALL SELECT 'store_inventories', i.id, CASE WHEN i.kind='physique' THEN 'ajustement' ELSE 'stock_initial' END, i.number, NULL, i.label, i.inventory_date, i.created_at, u.full_name, v.full_name, i.validated_at, i.status, l.n::int, COALESCE(l.net,0)::int, 0, l.val::bigint, (SELECT COUNT(*) FROM store_inventory_files WHERE inventory_id=i.id)::int, ${CHANGES('store_inventories', 'i.id')}
      FROM store_inventories i LEFT JOIN users u ON u.id=i.created_by LEFT JOIN users v ON v.id=i.validated_by JOIN LATERAL (SELECT SUM(k.counted_qty) n, SUM(m.qty) net, SUM(k.gap_value_cents) val FROM store_inventory_lines k LEFT JOIN store_moves m ON m.id=k.move_id WHERE k.inventory_id=i.id) l ON TRUE WHERE i.club_id=$1
    ) h WHERE TRUE${w.sql} ORDER BY h.real_date DESC, h.recorded_at DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: rows.map(({ full_count, ...r }) => ({ ...r, origin_label: ORIGINS[r.origin], status_label: (r.entity === 'store_inventories' ? INVENTORY_STATUS : PO_STATUS)[r.status] })) };
}
const ACTIONS: Record<string, string> = { create: 'Enregistrement', update: 'Modification', soumission: 'Demande de validation', validation: 'Validation', rejet: 'Renvoi en brouillon', commande: 'Commande passée', integration: 'Intégration au stock et aux finances', annulation: 'Annulation', solde: 'Commande soldée', facture: 'Facture', paiement_fournisseur: 'Paiement', piece_jointe: 'Pièce justificative', repartition_tailles: 'Répartition des tailles', comptage: 'Comptage', reouverture: 'Réouverture', archivage: 'Archivage', desarchivage: 'Désarchivage', vente: 'Vente enregistrée', correction: 'Correction', paiement: 'Règlement', correction_paiement: 'Mode de paiement corrigé', dotation: 'Distribution enregistrée', confirmation: 'Réception confirmée', restitution: 'Restitution ou perte' };
/** Journal d'une commande ou d'un stock initial : qui, quand, quoi. Les réceptions de la commande y figurent. */
export async function journal(clubId: number, entity: 'store_purchase_orders' | 'store_inventories' | 'store_receptions' | 'store_sales' | 'store_issues', id: number, costs: boolean) {
  const rows = await all(pool as any, `SELECT a.id, a.at, a.user_label, a.action, a.entity, a.before, a.after, a.reason FROM audit_log a WHERE a.club_id=$1 AND ((a.entity=$2 AND a.entity_id=$3::text) OR ($2='store_purchase_orders' AND a.entity='store_receptions' AND a.entity_id IN (SELECT id::text FROM store_receptions WHERE order_id=$3::int))) ORDER BY a.id`, [clubId, entity, id]);
  const diff = (a: any) => a.action === 'update' || a.action === 'correction';   // avant et après, champ par champ
  const plain = (v: any) => (Array.isArray(v) ? (v.every((e) => typeof e !== 'object') ? v.join(', ') : `${v.length} ligne(s)`) : v && typeof v === 'object' ? null : v); const skip = /(^id$|_id$|_by$|_at$|^signature$|^club|^number$|^lignes$)/;
  return rows.map(({ before, after, ...a }) => ({ ...a, action_label: `${ACTIONS[a.action] ?? a.action}${a.entity === 'store_receptions' && entity !== 'store_receptions' ? ' (réception)' : ''}`, details: Object.entries(after ?? {}).filter(([k, v]) => !skip.test(k) && plain(v) != null && plain(v) !== '' && plain(v) !== false && (!diff(a) || JSON.stringify(v) !== JSON.stringify((before ?? {})[k])) && a.action !== 'create' && (costs || !/cents|valeur|montant|depense|facture|total|engagement/.test(k))).map(([k, v]) => ({ key: k.replace(/_cents$/, '').replace(/_/g, ' '), before: diff(a) ? plain((before ?? {})[k]) ?? null : null, after: plain(v), money: /_cents$|^valeur$|^depense$|^facture$|^montant$|^engagement$/.test(k) && typeof v === 'number' })),
    lines_changed: a.action === 'update' && JSON.stringify(before?.lignes ?? null) !== JSON.stringify(after?.lignes ?? null) }));
}
