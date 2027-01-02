// Store : fournisseurs, commandes fournisseurs, réceptions, achats directs, factures et paiements.
//
// Lien avec les dépenses du club (aucune double saisie) :
//   - commande passée au fournisseur → une dépense « engagée » (montant commandé, sans facture) ;
//   - facture enregistrée            → cette dépense devient « facturée » ; facture partielle : un nouvel engagement garde le solde ;
//   - paiement                       → paiement de la dépense (depuis le Store ou depuis Finances, indifféremment).
// Une commande peut servir plusieurs destinations (vente au Store, équipes, école) : une dépense par destination, chacune dans sa
// catégorie et son service. Un versement unique au fournisseur reste UNE opération de trésorerie, répartie entre ces dépenses.
// Prix hors taxes si la commande porte un taux de TVA ; les dépenses et le coût du stock sont toujours TTC.
// Le stock n'augmente qu'à la VALIDATION d'une réception, jamais à la commande ni à la facture.
import { HttpError, assertCanEditValidated, assertPeriodOpen, audit } from './http.js';
import { assertPayable } from './expense-control.js';
import { allocate, DESTINATIONS, lineNet, orderTotals, partOf, type Destination, type PartLine, type Term } from './store-core.js';
import { all, applyMove, assertPast, assertSeparation, fallbackCost, lockVariants, madTxt, nextNo, one, siblingIn, usableAccount, variantIn, variantName, type Ctx } from './store.js';

// ------------------------------------------------------------ Fournisseurs (fiche du Store + tiers du club)
export interface SupplierIn {
  name: string; ice?: string | null; legal_name?: string | null; contact_name?: string | null; phone?: string | null; email?: string | null; address?: string | null;
  tax_info?: string | null; terms?: string | null; lead_days?: number | null; payment_days?: number | null; status?: 'actif' | 'inactif';
}
const SUPPLIER_KEYS = ['legal_name', 'contact_name', 'phone', 'email', 'address', 'tax_info', 'terms', 'lead_days', 'payment_days', 'status'] as const;
export async function saveSupplier(x: Ctx, id: any | null, d: SupplierIn) {
  const { c, clubId } = x; const name = d.name.trim();
  const same = await one(c, 'SELECT * FROM third_parties WHERE club_id=$1 AND lower(name)=lower($2)', [clubId, name]);
  if (id == null) {
    // un tiers déjà connu du club est réutilisé : ses dépenses et celles du Store portent sur la même fiche
    const tp = same ?? (await one(c, `INSERT INTO third_parties(club_id,name,type,ice,contact) VALUES ($1,$2,'fournisseur',$3,$4) RETURNING *`, [clubId, name, d.ice ?? null, [d.contact_name, d.phone].filter(Boolean).join(' — ') || null]))!;
    if (await one(c, 'SELECT 1 FROM store_suppliers WHERE club_id=$1 AND third_party_id=$2', [clubId, tp.id])) throw new HttpError(409, `Le fournisseur « ${tp.name} » existe déjà.`);
    if (same && d.ice && !same.ice) await c.query('UPDATE third_parties SET ice=$2 WHERE id=$1', [tp.id, d.ice]);
    const s = (await one(c, `INSERT INTO store_suppliers(club_id,third_party_id,${SUPPLIER_KEYS.join(',')},created_by) VALUES ($1,$2,${SUPPLIER_KEYS.map((_, i) => `$${i + 3}`).join(',')},$${SUPPLIER_KEYS.length + 3}) RETURNING *`,
      [clubId, tp.id, ...SUPPLIER_KEYS.map((k) => (k === 'status' ? d.status ?? 'actif' : d[k] ?? null)), x.userId]))!;
    await audit(x.req, 'create', 'store_suppliers', s.id, null, { ...s, nom: tp.name, tiers_existant: !!same }, null, c as any);
    return s;
  }
  const s = await one(c, 'SELECT s.*, t.name, t.ice, t.type FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.id=$1 AND s.club_id=$2 FOR UPDATE OF s', [id, clubId]);
  if (!s) throw new HttpError(404, 'Fournisseur introuvable.');
  if (name !== s.name || (d.ice ?? null) !== s.ice) {
    if (same && same.id !== s.third_party_id) throw new HttpError(409, `Un autre tiers du club porte déjà le nom « ${same.name} ».`);
    if (name !== s.name && s.type !== 'fournisseur') throw new HttpError(409, `« ${s.name} » est aussi un autre type de tiers du club : changez son nom dans les finances du club.`);
    await c.query('UPDATE third_parties SET name=$2, ice=$3 WHERE id=$1', [s.third_party_id, name, d.ice ?? null]);
  }
  const row = (await one(c, `UPDATE store_suppliers SET ${SUPPLIER_KEYS.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [s.id, ...SUPPLIER_KEYS.map((k) => (k === 'status' ? d.status ?? s.status : d[k] ?? null))]))!;
  await audit(x.req, 'update', 'store_suppliers', s.id, s, { ...row, name, ice: d.ice ?? null }, null, c as any);
  return row;
}
async function supplierOf(x: Ctx, id: number) {
  const s = await one(x.c, 'SELECT s.*, t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.id=$1 AND s.club_id=$2', [id, x.clubId]);
  if (!s) throw new HttpError(400, 'Fournisseur inconnu.');
  return s;
}
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// ------------------------------------------------------------ Commandes fournisseurs
export interface PoIn { supplier_id: number; order_date?: string | null; expected_date?: string | null; lines: { variant_id: number; space?: Destination | null; qty: number; unit_cost_cents: number; discount_cents?: number | null; expected_date?: string | null }[]; attachment_ids?: number[] | null; vat_rate?: number | null; terms?: Term[] | null; shipping_cents?: number | null; other_cents?: number | null; other_label?: string | null; notes?: string | null }
export async function lockPo(x: Ctx, id: any, allowed: string[] | null, what: string) {
  const o = await one(x.c, 'SELECT * FROM store_purchase_orders WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!o) throw new HttpError(404, 'Commande fournisseur introuvable.');
  if (allowed && !allowed.includes(o.status)) throw new HttpError(409, `Cette commande ne peut pas être ${what} dans son état actuel.`);
  return o;
}
const poLines = (x: Ctx, id: number) => all(x.c, 'SELECT l.*, v.space destination FROM store_purchase_order_lines l JOIN store_variants v ON v.id=l.variant_id WHERE l.order_id=$1 ORDER BY l.id', [id]);
const totalsOf = (o: any, lines: any[]) => orderTotals(lines as PartLine[], Number(o.vat_rate), o.shipping_cents + o.other_cents);
export const goodsValue = (lines: { qty: number; unit_cost_cents: number; discount_cents?: number | null }[]) => lines.reduce((s, l) => s + lineNet(l), 0);
async function checkPo(x: Ctx, d: PoIn) {
  const s = await supplierOf(x, d.supplier_id);
  if (s.status !== 'actif') throw new HttpError(409, `Le fournisseur « ${s.name} » est inactif.`);
  if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un produit à la commande.');
  // chaque ligne vise l'espace choisi : la ligne de stock y est créée à zéro si l'article n'y est pas encore
  const input: PoIn['lines'] = []; for (const l of d.lines) input.push({ ...l, variant_id: l.space ? await variantIn(x, l.variant_id, l.space) : l.variant_id });
  if (new Set(input.map((l) => l.variant_id)).size !== input.length) throw new HttpError(400, 'Le même article (taille, couleur, espace) figure deux fois : regroupez les quantités.');
  if (input.some((l) => (l.discount_cents ?? 0) > l.qty * l.unit_cost_cents)) throw new HttpError(400, 'Une remise dépasse le montant de sa ligne.');
  d = { ...d, lines: input };
  const vs = await lockVariants(x, d.lines.map((l) => l.variant_id));
  for (const v of vs.values()) if (v.deleted_at || v.archived_at) throw new HttpError(409, `« ${variantName(v)} » est archivé ou supprimé.`);
  if ([...vs.values()].some((v) => v.destination === 'ecole')) await accountsOf(x, 'ecole');   // l'école doit être initialisée
  const date = d.order_date ?? x.today; assertPast(x, date, 'La date de la commande');
  if (d.expected_date && d.expected_date < date) throw new HttpError(400, 'La livraison prévue est antérieure à la commande.');
  for (const l of d.lines) if (l.expected_date && l.expected_date < date) throw new HttpError(400, `Le délai de livraison de « ${variantName(vs.get(l.variant_id)!)} » est antérieur à la commande.`);
  const terms = d.terms ?? []; const pct = Math.round(terms.reduce((a, t) => a + t.percent * 100, 0)) / 100;
  if (terms.length && pct !== 100) throw new HttpError(400, `L’échéancier doit couvrir 100 % de la commande (actuellement ${pct} %).`);
  if (terms.some((t) => t.due_on === 'date' && !t.due_date)) throw new HttpError(400, 'Indiquez la date de chaque échéance à date fixe.');
  return { date, expected: d.expected_date ?? (s.lead_days != null ? addDays(date, s.lead_days) : null), lines: d.lines.map((l) => ({ ...l, destination: vs.get(l.variant_id)!.destination as Destination })) };
}
const insertPoLines = async (x: Ctx, id: number, lines: PoIn['lines']) => { for (const l of lines) await x.c.query('INSERT INTO store_purchase_order_lines(order_id,variant_id,qty,unit_cost_cents,expected_date,discount_cents) VALUES ($1,$2,$3,$4,$5,$6)', [id, l.variant_id, l.qty, l.unit_cost_cents, l.expected_date ?? null, l.discount_cents ?? 0]); };
export async function savePo(x: Ctx, id: any | null, d: PoIn) {
  const before = id == null ? null : await lockPo(x, id, ['brouillon'], 'modifiée (seul un brouillon est modifiable)'); notHistoric(before);
  const { date, expected, lines } = await checkPo(x, d);
  const vals = [d.supplier_id, date, expected, d.shipping_cents ?? 0, d.other_cents ?? 0, d.other_label?.trim() || null, d.notes?.trim() || null, d.vat_rate ?? 0];
  const o = before
    ? (await one(x.c, 'UPDATE store_purchase_orders SET supplier_id=$2, order_date=$3, expected_date=$4, shipping_cents=$5, other_cents=$6, other_label=$7, notes=$8, vat_rate=$9 WHERE id=$1 RETURNING *', [before.id, ...vals]))!
    : (await one(x.c, 'INSERT INTO store_purchase_orders(club_id,number,supplier_id,order_date,expected_date,shipping_cents,other_cents,other_label,notes,vat_rate,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *', [x.clubId, await nextNo(x, 'commande_fournisseur', date), ...vals, x.userId]))!;
  const old = before ? await poLines(x, o.id) : null;
  if (before) await x.c.query('DELETE FROM store_purchase_order_lines WHERE order_id=$1', [o.id]);
  await insertPoLines(x, o.id, lines);
  for (const a of d.attachment_ids ?? []) await attachToPo(x, o, a);
  await x.c.query('DELETE FROM store_po_terms WHERE order_id=$1', [o.id]);
  for (const [i, t] of (d.terms ?? []).entries()) await x.c.query('INSERT INTO store_po_terms(order_id,position,label,percent,due_on,due_date) VALUES ($1,$2,$3,$4,$5,$6)', [o.id, i + 1, t.label.trim(), t.percent, t.due_on, t.due_on === 'date' ? t.due_date : null]);
  const total = totalsOf(o, lines).ttc;
  await audit(x.req, before ? 'update' : 'create', 'store_purchase_orders', o.id, before ? { ...before, lignes: old } : null, { ...o, lignes: lines, echeancier: d.terms ?? [], total }, null, x.c as any);
  return o;
}
/** Pièce justificative d'une commande (devis, bon signé…) : ajoutée ou retirée à tout moment, chaque geste est tracé. */
export async function attachToPo(x: Ctx, o: any, attachmentId: number) {
  const a = await one(x.c, 'SELECT id, filename FROM attachments WHERE id=$1 AND club_id=$2', [attachmentId, x.clubId]); if (!a) throw new HttpError(400, 'Pièce jointe introuvable.');
  const r = await one(x.c, 'INSERT INTO store_po_files(order_id,attachment_id,added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING attachment_id', [o.id, a.id, x.userId]);
  if (r) await audit(x.req, 'piece_jointe', 'store_purchase_orders', o.id, { numero: o.number }, { ajoutee: a.filename }, null, x.c as any);
}
export async function detachFromPo(x: Ctx, id: any, attachmentId: any) {
  const o = await lockPo(x, id, null, ''); const a = await one(x.c, 'DELETE FROM store_po_files f USING attachments a WHERE a.id=f.attachment_id AND f.order_id=$1 AND f.attachment_id=$2 RETURNING a.filename', [o.id, attachmentId]);
  if (!a) throw new HttpError(404, 'Pièce jointe introuvable.'); await audit(x.req, 'piece_jointe', 'store_purchase_orders', o.id, { numero: o.number, piece: a.filename }, { retiree: a.filename }, null, x.c as any);
}
/** Une ancienne commande se modifie par son propre formulaire (quantités déjà reçues, références d'origine). */
function notHistoric(o: any) { if (o?.origin === 'historique' && ['brouillon', 'en_attente', 'validee'].includes(o.status)) throw new HttpError(409, 'Commande historique : modifiez-la depuis « Historique et stock initial ».'); }
const setPo = (x: Ctx, id: number, sql: string, p: any[]) => x.c.query(`UPDATE store_purchase_orders SET ${sql} WHERE id=$1`, [id, ...p]);
const logPo = (x: Ctx, o: any, action: string, status: string, reason: string | null, extra: any = {}) => audit(x.req, action, 'store_purchase_orders', o.id, { numero: o.number, statut: o.status }, { statut: status, ...extra }, reason, x.c as any);

export async function submitPo(x: Ctx, id: any) {
  const o = await lockPo(x, id, ['brouillon'], 'soumise');
  await setPo(x, o.id, `status='en_attente', submitted_by=$2, submitted_at=now(), validation_note=NULL`, [x.userId]); await logPo(x, o, 'soumission', 'en_attente', null);
}
export async function validatePo(x: Ctx, id: any, note?: string | null) {
  const o = await lockPo(x, id, ['en_attente'], 'validée');
  const exception = assertSeparation(x, o.created_by, 'la personne qui a préparé une commande ne peut pas la valider', note);
  await setPo(x, o.id, `status='validee', validated_by=$2, validated_at=now(), validation_note=$3`, [x.userId, note?.trim() || null]); await logPo(x, o, 'validation', 'validee', note ?? null, { exception });
}
export async function rejectPo(x: Ctx, id: any, reason: string) {
  const o = await lockPo(x, id, ['en_attente', 'validee'], 'renvoyée en brouillon');
  await setPo(x, o.id, `status='brouillon', validated_by=NULL, validated_at=NULL, validation_note=$2`, [`Renvoyée : ${reason}`]); await logPo(x, o, 'rejet', 'brouillon', reason);
}
/** Commande passée au fournisseur : le club est engagé, la dépense apparaît aussitôt dans les engagements. */
export async function placePo(x: Ctx, id: any, date = x.today, commit = true) {
  const o = await lockPo(x, id, ['validee'], 'passée au fournisseur');
  assertPast(x, date, 'La date d’envoi'); if (date < o.order_date) throw new HttpError(400, 'La commande ne peut pas être passée avant sa date de création.');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  const t = totalsOf(o, await poLines(x, o.id));
  const approver = o.validated_by ? (await one(x.c, 'SELECT full_name FROM users WHERE id=$1', [o.validated_by]))?.full_name : null;
  if (commit) for (const p of t.parts) if (p.ttc > 0) await createCommitment(x, o, p.destination, p.ttc, date, approver);
  await setPo(x, o.id, `status='commandee', ordered_by=$2, ordered_at=now(), ordered_on=$3`, [x.userId, date]); await logPo(x, o, 'commande', 'commandee', null, { engagement: commit ? t.ttc : 0, repartition: Object.fromEntries(t.parts.map((p) => [DESTINATIONS[p.destination], p.ttc])) });
}
/** Catégorie et service de la dépense selon la destination des articles. */
export async function accountsOf(x: Ctx, d: Destination): Promise<{ category_id: number; department_id: number | null }> {
  if (d === 'store') return { category_id: x.st.purchase_category_id, department_id: x.st.department_id };
  if (d === 'ecole') {
    const s = await one(x.c, `SELECT s.department_id, (SELECT id FROM categories WHERE club_id=s.club_id AND kind='depense' AND code='ECO_MAT') category_id FROM school_settings s WHERE s.club_id=$1`, [x.clubId]);
    if (!s?.category_id || !s.department_id) throw new HttpError(409, 'Cette commande contient des articles pour l’école de loisirs : initialisez d’abord l’école (Activités > École de loisirs).', { code: 'ecole_non_initialisee' });
    return s;
  }
  // même nature de dépense (équipements sportifs) pour les équipes, mais un centre de coût par espace : équipe première ou formation
  let category = (d === 'jeunes' ? x.st.youth_category_id : x.st.team_category_id) ?? (await one(x.c, `SELECT id FROM categories WHERE club_id=$1 AND kind='depense' AND code IN ('EQU','STO_EQU') ORDER BY code LIMIT 1`, [x.clubId]))?.id;
  if (!category) category = (await one(x.c, `INSERT INTO categories(club_id,kind,code,name,is_sport,is_operating,sort) VALUES ($1,'depense','STO_EQU','Équipements des équipes',TRUE,TRUE,95) RETURNING id`, [x.clubId]))!.id;
  return { category_id: category, department_id: d === 'jeunes' ? x.st.youth_department_id : x.st.team_department_id };
}
/** Référence de la dépense : STO-CDF-…, puis /2, /3 pour les autres destinations et pour les engagements restant après une facture partielle. */
async function createCommitment(x: Ctx, o: any, d: Destination, amount: number, date: string, approver: string | null, rest = false) {
  const s = await supplierOf(x, o.supplier_id); const acc = await accountsOf(x, d);
  const id = (await one(x.c, `INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,commitment_date,committed_cents,approver_name,notes,data_origin,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'store',$10) RETURNING id`,
    [x.clubId, await expenseRef(x, o.number), s.third_party_id, acc.category_id, acc.department_id, date, amount, approver, `${orderLabel(o, d)}${rest ? ' (solde à facturer)' : ''}`, x.userId]))!.id as number;
  await x.c.query('INSERT INTO store_order_commitments(order_id,destination,expense_id) VALUES ($1,$2,$3)', [o.id, d, id]);
  return id;
}
const orderLabel = (o: any, d: Destination) => `Commande fournisseur ${d === 'store' ? 'du Store ' : ''}${o.number}${d === 'store' ? '' : ` : ${DESTINATIONS[d]}`}`;
async function expenseRef(x: Ctx, ref: string) {
  const n = (await one(x.c, `SELECT COUNT(*)::int n FROM expenses WHERE club_id=$1 AND (reference=$2 OR reference LIKE $2 || '/%')`, [x.clubId, `STO-${ref}`]))!.n;
  return `STO-${ref}${n ? `/${n + 1}` : ''}`;
}
/** Engagements non encore facturés d'une commande, un par destination. */
const commitments = (x: Ctx, orderId: number) => all(x.c, `SELECT k.destination, e.* FROM store_order_commitments k JOIN expenses e ON e.id=k.expense_id WHERE k.order_id=$1 ORDER BY e.id FOR UPDATE OF e`, [orderId]);
const dropCommitment = (x: Ctx, expenseId: number) => x.c.query('DELETE FROM store_order_commitments WHERE expense_id=$1', [expenseId]);
const paidOn = async (x: Ctx, expenseId: number) => (await one(x.c, 'SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM expense_payments WHERE expense_id=$1', [expenseId]))!.s as number;
/**
 * Solde d'un engagement qui ne sera pas facturé. Mois ouvert : l'engagement est annulé. Mois clôturé : il n'est pas modifié,
 * une facture nulle à la date du jour indique qu'il ne reste rien à payer.
 */
async function releaseCommitment(x: Ctx, expenseId: number, reason: string) {
  await dropCommitment(x, expenseId);
  const e = (await one(x.c, 'SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [expenseId]))!;
  if (await paidOn(x, e.id)) throw new HttpError(409, 'Un acompte a été versé sur cette commande : supprimez d’abord ce paiement (ou enregistrez la facture correspondante).');
  const closed = await one(x.c, `SELECT 1 FROM periods WHERE club_id=$1 AND month=date_trunc('month',$2::date)::date AND status='cloturee'`, [x.clubId, e.commitment_date]);
  if (closed) await x.c.query('UPDATE expenses SET invoiced_cents=0, invoice_date=$2, due_date=$2, notes=$3 WHERE id=$1', [e.id, x.today, `${e.notes ?? ''} — soldé sans facture : ${reason}`.slice(0, 1000)]);
  else await x.c.query('UPDATE expenses SET cancelled=TRUE, notes=$2 WHERE id=$1', [e.id, `${e.notes ?? ''} — annulé : ${reason}`.slice(0, 1000)]);
}
export async function cancelPo(x: Ctx, id: any, reason: string) {
  const o = await lockPo(x, id, ['brouillon', 'en_attente', 'validee', 'commandee'], 'annulée (marchandises déjà reçues : soldez-la)');
  if (await one(x.c, `SELECT 1 FROM store_receptions WHERE order_id=$1 AND status='en_controle'`, [o.id])) throw new HttpError(409, 'Une réception est en cours de contrôle : annulez-la d’abord.');
  if (await one(x.c, 'SELECT 1 FROM store_purchase_invoices WHERE order_id=$1 AND cancelled_at IS NULL', [o.id])) throw new HttpError(409, 'Une facture est enregistrée sur cette commande : annulez-la d’abord.');
  for (const e of await commitments(x, o.id)) await releaseCommitment(x, e.id, `commande ${o.number} annulée (${reason})`);
  await setPo(x, o.id, `status='annulee', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3`, [x.userId, reason]); await logPo(x, o, 'annulation', 'annulee', reason);
}
/** Commande soldée : le reliquat ne sera pas livré. L'engagement est ramené à ce qui a été reçu et n'est pas encore facturé. */
export async function closePo(x: Ctx, id: any, reason: string) {
  const o = await lockPo(x, id, ['partielle'], 'soldée');
  if (await one(x.c, `SELECT 1 FROM store_receptions WHERE order_id=$1 AND status='en_controle'`, [o.id])) throw new HttpError(409, 'Une réception est en cours de contrôle : validez-la ou annulez-la d’abord.');
  for (const e of await commitments(x, o.id)) {
    const due = Math.max(0, (await receivedValue(x, o.id, e.destination)) - (await invoicedValue(x, o.id, e.destination)));
    if (due === 0) await releaseCommitment(x, e.id, `commande ${o.number} soldée (${reason})`);
    else if (due < e.committed_cents && !(await one(x.c, `SELECT 1 FROM periods WHERE club_id=$1 AND month=date_trunc('month',$2::date)::date AND status='cloturee'`, [x.clubId, e.commitment_date])))
      await x.c.query('UPDATE expenses SET committed_cents=$2 WHERE id=$1', [e.id, Math.max(due, await paidOn(x, e.id))]);
  }
  await setPo(x, o.id, `status='receptionnee', closed_reason=$2`, [reason]); await logPo(x, o, 'solde', 'receptionnee', reason);
}
const receivedValue = async (x: Ctx, poId: number, d: Destination) => (await one(x.c, `SELECT COALESCE(SUM(l.cost_cents),0)::bigint s FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id JOIN store_variants v ON v.id=l.variant_id WHERE r.order_id=$1 AND r.status='validee' AND v.space=$2`, [poId, d]))!.s as number;
const invoicedValue = async (x: Ctx, poId: number, d: Destination) => (await one(x.c, 'SELECT COALESCE(SUM(k.amount_cents),0)::bigint s FROM store_invoice_parts k JOIN store_purchase_invoices f ON f.id=k.invoice_id WHERE f.order_id=$1 AND f.cancelled_at IS NULL AND k.destination=$2', [poId, d]))!.s as number;

/**
 * Répartition des tailles fixée après la commande. Le nombre de pièces et le prix de chaque modèle ne changent pas : les montants
 * engagés non plus. Une taille déjà reçue (ou en contrôle) ne descend pas sous la quantité reçue.
 */
export async function resizePo(x: Ctx, id: any, rows: { variant_id: number; space?: Destination | null; qty: number }[]) {
  const o = await lockPo(x, id, ['brouillon', 'en_attente', 'validee', 'commandee', 'partielle'], 'répartie par taille'); notHistoric(o);
  const input: { variant_id: number; qty: number }[] = []; for (const r of rows) { const v = !r.space ? r.variant_id : r.qty > 0 ? await variantIn(x, r.variant_id, r.space) : (await siblingIn(x, r.variant_id, r.space))?.id; if (v) input.push({ variant_id: v, qty: r.qty }); }
  rows = input;
  const old = await poLines(x, o.id); const done = await accepted(x, o.id); const want = new Map(rows.map((r) => [r.variant_id, r.qty]));
  const vs = await lockVariants(x, [...new Set([...old.map((l) => l.variant_id), ...want.keys()])]); const model = (v: any) => `${v.destination}|${v.product_id}|${v.color.toLowerCase()}|${v.model.toLowerCase()}`;
  const groups = new Map<string, any[]>(); for (const l of old) { const k = model(vs.get(l.variant_id)); groups.set(k, [...(groups.get(k) ?? []), l]); }
  for (const r of rows) { const v = vs.get(r.variant_id)!; if (!groups.has(model(v))) throw new HttpError(400, `« ${variantName(v)} » ne figure pas sur cette commande.`); if (r.qty > 0 && (v.deleted_at || v.archived_at)) throw new HttpError(409, `« ${variantName(v)} » est archivé ou supprimé.`); }
  const touched = new Set(rows.map((r) => model(vs.get(r.variant_id)!))); const change: Record<string, string> = {};
  for (const k of touched) {
    const g = groups.get(k)!; const first = g[0]; const name = vs.get(first.variant_id)!.product_name;
    if (new Set(g.map((l) => l.unit_cost_cents)).size > 1) throw new HttpError(409, `« ${name} » a des prix différents selon la taille : annulez et refaites la commande pour changer la répartition.`);
    const ids = [...vs.values()].filter((v) => model(v) === k).map((v) => v.id); const qty = (v: number) => want.get(v) ?? g.find((l) => l.variant_id === v)?.qty ?? 0;
    const before = g.reduce((a, l) => a + l.qty, 0), after = ids.reduce((a, v) => a + qty(v), 0);
    if (before !== after) throw new HttpError(400, `« ${name} » : ${after} pièce(s) réparties pour ${before} commandée(s). Le total ne doit pas changer.`);
    const discount = g.reduce((a, l) => a + l.discount_cents, 0); if (discount) await x.c.query('UPDATE store_purchase_order_lines SET discount_cents=0 WHERE id = ANY($1::int[])', [g.map((l) => l.id)]);
    for (const v of ids) {
      const l = g.find((y) => y.variant_id === v); const n = qty(v); const got = l ? done.get(l.id) ?? 0 : 0;
      if (n < got) throw new HttpError(409, `« ${variantName(vs.get(v)!)} » : ${got} pièce(s) déjà reçue(s).`);
      if (l && n > 0) await x.c.query('UPDATE store_purchase_order_lines SET qty=$2 WHERE id=$1', [l.id, n]);
      else if (l) {
        if (await one(x.c, 'SELECT 1 FROM store_reception_lines WHERE order_line_id=$1', [l.id])) throw new HttpError(409, `« ${variantName(vs.get(v)!)} » figure sur une réception : gardez au moins une pièce dans cette taille.`);
        await x.c.query('DELETE FROM store_purchase_order_lines WHERE id=$1', [l.id]);
      } else if (n > 0) await x.c.query('INSERT INTO store_purchase_order_lines(order_id,variant_id,qty,unit_cost_cents,expected_date) VALUES ($1,$2,$3,$4,$5)', [o.id, v, n, first.unit_cost_cents, first.expected_date]);
      if (n) change[variantName(vs.get(v)!)] = String(n);
    }
    if (discount) { const share = allocate(discount, ids.map(qty)); for (const [i, v] of ids.entries()) if (share[i]) await x.c.query('UPDATE store_purchase_order_lines SET discount_cents=$3 WHERE order_id=$1 AND variant_id=$2', [o.id, v, share[i]]); }   // la remise du modèle suit les quantités
  }
  if (['commandee', 'partielle'].includes(o.status)) await refreshPoStatus(x, o.id);
  await audit(x.req, 'repartition_tailles', 'store_purchase_orders', o.id, { numero: o.number, lignes: Object.fromEntries(old.map((l) => [variantName(vs.get(l.variant_id)!), l.qty])) }, { repartition: change }, null, x.c as any);
}

// ------------------------------------------------------------ Réceptions (contrôle, puis validation = entrée en stock)
export interface ReceptionIn { reception_date?: string | null; delivery_ref?: string | null; notes?: string | null; extra_cost_cents?: number | null; lines: { order_line_id: number; qty_received: number; qty_refused?: number | null; refusal_reason?: string | null }[] }
/** Quantités déjà acceptées (réceptions validées et en contrôle) par ligne de commande. */
const accepted = async (x: Ctx, poId: number, onlyValidated = false) => new Map((await all(x.c, `SELECT l.order_line_id id, SUM(l.qty_received-l.qty_refused)::int n FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id
  WHERE r.order_id=$1 AND r.status IN ('validee'${onlyValidated ? '' : ",'en_controle'"}) GROUP BY 1`, [poId])).map((r) => [r.id, r.n as number]));
export async function createReception(x: Ctx, poId: any, d: ReceptionIn) {
  const o = await lockPo(x, poId, ['commandee', 'partielle'], 'réceptionnée');
  const date = d.reception_date ?? x.today; assertPast(x, date, 'La date de réception');
  if (o.ordered_on && date < o.ordered_on) throw new HttpError(400, 'La réception ne peut pas être antérieure à la commande.');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  const lines = await poLines(x, o.id); const done = await accepted(x, o.id);
  const rows = d.lines.filter((l) => l.qty_received > 0); if (!rows.length) throw new HttpError(400, 'Indiquez au moins une quantité reçue.');
  if (new Set(rows.map((l) => l.order_line_id)).size !== rows.length) throw new HttpError(400, 'La même ligne figure deux fois.');
  const r = (await one(x.c, 'INSERT INTO store_receptions(club_id,number,kind,order_id,supplier_id,reception_date,delivery_ref,extra_cost_cents,notes,created_by) VALUES ($1,$2,\'commande\',$3,$4,$5,$6,$7,$8,$9) RETURNING *',
    [x.clubId, await nextNo(x, 'reception', date), o.id, o.supplier_id, date, d.delivery_ref?.trim() || null, d.extra_cost_cents ?? null, d.notes?.trim() || null, x.userId]))!;
  for (const l of rows) {
    const ol = lines.find((y) => y.id === l.order_line_id); if (!ol) throw new HttpError(400, 'Cet article ne figure pas sur la commande.');
    const refused = l.qty_refused ?? 0;
    if (refused > l.qty_received) throw new HttpError(400, 'La quantité refusée dépasse la quantité reçue.');
    if (refused && (!l.refusal_reason || l.refusal_reason.trim().length < 3)) throw new HttpError(400, 'Indiquez le motif du refus (3 caractères minimum).');
    const left = ol.qty - (done.get(ol.id) ?? 0);
    if (l.qty_received - refused > left) throw new HttpError(409, `Quantité acceptée supérieure au reliquat de la commande (${left} attendu(s)). Le surplus livré doit être refusé ou faire l’objet d’un achat direct.`);
    await x.c.query('INSERT INTO store_reception_lines(reception_id,order_line_id,variant_id,qty_received,qty_refused,refusal_reason,unit_cost_cents) VALUES ($1,$2,$3,$4,$5,$6,$7)', [r.id, ol.id, ol.variant_id, l.qty_received, refused, refused ? l.refusal_reason!.trim() : null, ol.unit_cost_cents]);
  }
  await audit(x.req, 'create', 'store_receptions', r.id, null, { numero: r.number, commande: o.number, lignes: rows }, null, x.c as any);
  return r;
}
async function lockReception(x: Ctx, id: any, status: string, what: string) {
  const r = await one(x.c, 'SELECT * FROM store_receptions WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!r) throw new HttpError(404, 'Réception introuvable.');
  if (r.status !== status) throw new HttpError(409, `Cette réception ne peut pas être ${what} dans son état actuel.`);
  return r;
}
/**
 * Frais et TVA à incorporer au coût des articles d'une réception. Sans montant saisi : part de la commande (transport, autres coûts, TVA)
 * revenant aux quantités acceptées, par destination ; des livraisons successives retombent exactement sur le total commandé.
 */
async function extraCosts(x: Ctx, o: any, lines: any[], goods: number[], entered: number | null): Promise<number[]> {
  const accept = lines.map((l) => l.qty_received - l.qty_refused); const sum = goods.reduce((a, b) => a + b, 0);
  const weights = sum > 0 ? goods : accept;
  if (entered != null) return allocate(entered + Math.round(((sum + entered) * Number(o.vat_rate)) / 100), weights);
  const ol = await poLines(x, o.id); const byId = new Map(ol.map((l) => [l.id, l])); const done = await accepted(x, o.id, true); const t = totalsOf(o, ol); const out = lines.map(() => 0);
  for (const p of t.parts) {
    const extra = p.ttc - p.goods; if (!extra) continue;
    const w = (id: number, n: number, from = 0) => (p.goods > 0 ? partOf(lineNet(byId.get(id)! as any), from, n, byId.get(id)!.qty) : n); const mine = ol.filter((l) => l.destination === p.destination);
    const whole = mine.reduce((a, l) => a + w(l.id, l.qty), 0); const before = mine.reduce((a, l) => a + w(l.id, done.get(l.id) ?? 0), 0);
    const idx = lines.map((_, i) => i).filter((i) => byId.get(lines[i].order_line_id)!.destination === p.destination); const now = idx.map((i) => w(lines[i].order_line_id, accept[i], done.get(lines[i].order_line_id) ?? 0));
    allocate(whole ? partOf(extra, before, now.reduce((a, b) => a + b, 0), whole) : 0, now).forEach((n, k) => { out[idx[k]] = n; });
  }
  return out;
}
/** Validation de la marchandise : c'est le seul moment où une livraison ou un achat augmente le stock. */
export async function validateReception(x: Ctx, id: any, note?: string | null) {
  const r = await lockReception(x, id, 'en_controle', 'validée');
  const o = r.order_id ? await lockPo(x, r.order_id, ['commandee', 'partielle'], 'réceptionnée') : null;
  const exception = assertSeparation(x, o ? o.created_by : r.created_by, o ? 'la personne qui a passé la commande ne peut pas valider sa réception' : 'la personne qui a fait l’achat ne peut pas en valider la réception', note);
  const lines = await all(x.c, 'SELECT * FROM store_reception_lines WHERE reception_id=$1 ORDER BY id', [r.id]);
  const qty = lines.map((l) => l.qty_received - l.qty_refused);
  // montant net de remise : des réceptions partielles successives retombent exactement sur le montant de la ligne
  const ordered = o ? new Map((await poLines(x, o.id)).map((l) => [l.id, l])) : null; const before = o ? await accepted(x, o.id, true) : null;
  const vs = await lockVariants(x, lines.map((l) => l.variant_id)); const byDest = new Map<Destination, number>();
  const goods = lines.map((l, i) => { const ol = ordered?.get(l.order_line_id); return ol?.cost_unknown ? qty[i] * fallbackCost(vs.get(l.variant_id)) : ol ? partOf(lineNet(ol as any), before!.get(ol.id) ?? 0, qty[i], ol.qty) : qty[i] * l.unit_cost_cents; });
  const nothing = !qty.some((n) => n > 0); if (nothing && r.extra_cost_cents) throw new HttpError(400, 'Toute la livraison est refusée : aucun frais ne peut être incorporé au stock.');
  const shares = nothing ? qty.map(() => 0) : await extraCosts(x, o ?? { vat_rate: 0 }, lines, goods, r.extra_cost_cents ?? (o ? null : 0)); const extra = shares.reduce((a, b) => a + b, 0);
  const counted: string[] = []; let entered = 0;
  for (const [i, l] of lines.entries()) {
    if (!qty[i]) { await x.c.query('UPDATE store_reception_lines SET cost_cents=0 WHERE id=$1', [l.id]); continue; }
    const cost = goods[i] + shares[i]; const v = vs.get(l.variant_id)!; byDest.set(v.destination, (byDest.get(v.destination) ?? 0) + cost);
    // ancienne commande : ce qu'un comptage physique postérieur a déjà constaté n'entre pas une seconde fois en stock
    const ref = o?.origin === 'historique' ? await countedSince(x, l.variant_id, r.reception_date) : null;
    if (ref) { await x.c.query('UPDATE store_reception_lines SET cost_cents=$2, counted_ref=$3 WHERE id=$1', [l.id, cost, ref]); counted.push(`${qty[i]} × ${variantName(v)} (${ref})`); continue; }
    if (o?.origin === 'historique') await assertNotBeingCounted(x, v, r.reception_date); entered += qty[i];
    const mv = await applyMove(x, { variantId: l.variant_id, type: o ? 'reception' : 'achat', qty: qty[i], cost, date: r.reception_date, reason: o ? `Réception ${r.number} de la commande ${o.number}` : `Achat direct ${r.number}`, doc: { type: 'reception', id: r.id, ref: r.number } });
    await x.c.query('UPDATE store_reception_lines SET cost_cents=$2, move_id=$3 WHERE id=$1', [l.id, cost, mv.id]);
  }
  await x.c.query(`UPDATE store_receptions SET status='validee', extra_cost_cents=$2, validated_by=$3, validated_at=now(), validated_on=$4, validation_note=$5 WHERE id=$1`, [r.id, extra, x.userId, x.today, note?.trim() || null]);
  if (o) await refreshPoStatus(x, o.id);
  else if (qty.some((n) => n > 0)) await bookInvoice(x, { supplierId: r.supplier_id, receptionId: r.id, orderId: null, invoice_no: r.invoice_no, invoice_date: r.invoice_date, due_date: r.due_date, parts: [...byDest].map(([destination, amount]) => ({ destination, amount })), attachment_id: r.attachment_id, ref: r.number, label: `Achat direct ${r.number}` });
  await audit(x.req, 'validation', 'store_receptions', r.id, { numero: r.number, statut: 'en_controle' }, { statut: 'validee', recues: qty.reduce((a, b) => a + b, 0), entrees: entered, ...(counted.length ? { deja_comptees: counted } : {}), valeur: goods.reduce((a, b) => a + b, 0) + extra, exception }, note ?? null, x.c as any);
}
/** Comptage physique validé (inventaire, stock initial) à cette date ou après : il comprend déjà les marchandises reçues avant lui. */
export async function countedSince(x: Ctx, variantId: number, date: string): Promise<string | null> {
  const i = await one(x.c, `SELECT i.number FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id WHERE l.variant_id=$1 AND i.status='valide' AND l.counted_qty IS NOT NULL AND i.inventory_date>=$2 ORDER BY i.inventory_date, i.id LIMIT 1`, [variantId, date]);
  return i?.number ?? (await one(x.c, `SELECT COALESCE(doc_ref, number) ref FROM store_moves WHERE variant_id=$1 AND type='ouverture' AND move_date>=$2 ORDER BY id LIMIT 1`, [variantId, date]))?.ref ?? null;
}
async function assertNotBeingCounted(x: Ctx, v: any, date: string) {
  const i = await one(x.c, `SELECT i.number FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id WHERE l.variant_id=$1 AND i.kind<>'initial' AND i.status IN ('en_cours','a_valider') AND l.counted_qty IS NOT NULL AND i.inventory_date>=$2 LIMIT 1`, [v.id, date]);
  if (i) throw new HttpError(409, `« ${variantName(v)} » est en cours d’inventaire (${i.number}) : validez ou annulez cet inventaire avant la commande historique, sinon ses quantités seraient comptées deux fois.`);
}
async function refreshPoStatus(x: Ctx, poId: number) {
  const lines = await poLines(x, poId); const done = await accepted(x, poId, true);
  const any = lines.some((l) => (done.get(l.id) ?? 0) > 0); const full = lines.every((l) => (done.get(l.id) ?? 0) >= l.qty);
  await setPo(x, poId, 'status=$2', [full ? 'receptionnee' : any ? 'partielle' : 'commandee']);
}
/** Annulation : avant validation, sans effet sur le stock ; après validation, les produits ressortent à leur coût d'entrée. */
export async function cancelReception(x: Ctx, id: any, d: { reason: string; note?: string | null }) {
  const r = await one(x.c, 'SELECT * FROM store_receptions WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!r) throw new HttpError(404, 'Réception introuvable.');
  if (r.status === 'annulee') throw new HttpError(409, 'Cette réception est déjà annulée.');
  if (r.status === 'validee') {
    const o = r.order_id ? await lockPo(x, r.order_id, null, '') : null;
    if (o?.closed_reason) throw new HttpError(409, 'La commande a été soldée : cette réception ne peut plus être annulée. Enregistrez une sortie de stock si des produits sont rendus.');
    const inv = await one(x.c, 'SELECT id, invoice_no FROM store_purchase_invoices WHERE reception_id=$1 AND cancelled_at IS NULL', [r.id]);
    if (inv) await cancelInvoice(x, inv.id, `Réception ${r.number} annulée : ${d.reason}`);
    for (const l of await all(x.c, 'SELECT * FROM store_reception_lines WHERE reception_id=$1 AND qty_received>qty_refused AND move_id IS NOT NULL ORDER BY id', [r.id])) {
      if (o?.origin === 'historique' && (await countedSince(x, l.variant_id, r.reception_date))) continue;   // le comptage fait ensuite reste la référence du stock
      await applyMove(x, { variantId: l.variant_id, type: 'retour_fournisseur', qty: l.qty_received - l.qty_refused, cost: l.cost_cents, layerMoveId: l.move_id, ...(o?.origin === 'historique' ? { date: r.reception_date } : {}), reason: `Annulation de la réception ${r.number} : ${d.reason}`, doc: { type: 'reception', id: r.id, ref: r.number }, force: d.note });
    }
  }
  await x.c.query(`UPDATE store_receptions SET status='annulee', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [r.id, x.userId, d.reason]);
  if (r.order_id && r.status === 'validee') await refreshPoStatus(x, r.order_id);
  await audit(x.req, 'annulation', 'store_receptions', r.id, { numero: r.number, statut: r.status }, { statut: 'annulee' }, d.reason, x.c as any);
}

// ------------------------------------------------------------ Achat direct (sans commande préalable)
export interface DirectIn { supplier_id: number; purchase_date?: string | null; invoice_no: string; due_date?: string | null; extra_cost_cents?: number | null; attachment_id?: number | null; notes?: string | null; lines: { variant_id: number; space?: Destination | null; qty: number; unit_cost_cents: number }[] }
export async function createDirectPurchase(x: Ctx, d: DirectIn) {
  const input: DirectIn['lines'] = []; for (const l of d.lines) input.push({ ...l, variant_id: l.space ? await variantIn(x, l.variant_id, l.space) : l.variant_id }); d = { ...d, lines: input };
  const s = await supplierOf(x, d.supplier_id); const date = d.purchase_date ?? x.today; assertPast(x, date, 'La date de l’achat');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un produit.');
  if (goodsValue(d.lines) + (d.extra_cost_cents ?? 0) <= 0) throw new HttpError(400, 'Le montant de l’achat doit être supérieur à zéro.');
  const due = d.due_date ?? addDays(date, s.payment_days ?? 0); if (due < date) throw new HttpError(400, 'L’échéance est antérieure à l’achat.');
  if ([...(await lockVariants(x, d.lines.map((l) => l.variant_id))).values()].some((v) => v.destination === 'ecole')) await accountsOf(x, 'ecole');
  const r = (await one(x.c, `INSERT INTO store_receptions(club_id,number,kind,supplier_id,reception_date,extra_cost_cents,invoice_no,invoice_date,due_date,attachment_id,notes,created_by) VALUES ($1,$2,'achat_direct',$3,$4,$5,$6,$4,$7,$8,$9,$10) RETURNING *`,
    [x.clubId, await nextNo(x, 'reception', date), s.id, date, d.extra_cost_cents ?? 0, d.invoice_no.trim(), due, d.attachment_id ?? null, d.notes?.trim() || null, x.userId]))!;
  await assertNewInvoice(x, s.id, d.invoice_no);
  for (const l of d.lines) await x.c.query('INSERT INTO store_reception_lines(reception_id,variant_id,qty_received,unit_cost_cents) VALUES ($1,$2,$3,$4)', [r.id, l.variant_id, l.qty, l.unit_cost_cents]);
  await audit(x.req, 'create', 'store_receptions', r.id, null, { numero: r.number, achat_direct: true, fournisseur: s.name, facture: d.invoice_no, total: goodsValue(d.lines) + (d.extra_cost_cents ?? 0) }, null, x.c as any);
  return r;
}

// ------------------------------------------------------------ Factures et paiements (= dépenses du club)
async function assertNewInvoice(x: Ctx, supplierId: number, no: string) {
  if (await one(x.c, 'SELECT 1 FROM store_purchase_invoices WHERE club_id=$1 AND supplier_id=$2 AND lower(invoice_no)=lower($3) AND cancelled_at IS NULL', [x.clubId, supplierId, no.trim()])) throw new HttpError(409, `La facture ${no.trim()} de ce fournisseur est déjà enregistrée.`);
}
interface InvoiceBase { supplierId: number; receptionId: number | null; orderId: number | null; invoice_no: string; invoice_date: string; due_date: string; attachment_id: number | null; complementary?: boolean }
interface Part { destination: Destination; amount: number }
/** Facture sans engagement préalable : une dépense du club est créée pour chaque destination. */
export async function bookInvoice(x: Ctx, f: InvoiceBase & { parts: Part[]; ref: string; label: string }) {
  await assertNewInvoice(x, f.supplierId, f.invoice_no); await assertPeriodOpen(x.clubId, f.invoice_date, x.c as any);
  const s = await supplierOf(x, f.supplierId); const parts = f.parts.filter((p) => p.amount > 0); const list: (Part & { expense_id: number })[] = [];
  for (const p of parts) {
    const acc = await accountsOf(x, p.destination);
    const e = (await one(x.c, `INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,attachment_id,notes,data_origin,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$6,$8,$9,$10,'store',$11) RETURNING id`,
      [x.clubId, await expenseRef(x, f.ref), s.third_party_id, acc.category_id, acc.department_id, f.invoice_date, p.amount, f.due_date, f.attachment_id, `${f.label}${parts.length > 1 || p.destination !== 'store' ? ` : ${DESTINATIONS[p.destination]}` : ''} — facture ${f.invoice_no}`, x.userId]))!;
    list.push({ ...p, expense_id: e.id });
  }
  return insertInvoice(x, f, list);
}
async function insertInvoice(x: Ctx, f: InvoiceBase, parts: (Part & { expense_id: number })[]) {
  const inv = (await one(x.c, 'INSERT INTO store_purchase_invoices(club_id,supplier_id,order_id,reception_id,invoice_no,invoice_date,due_date,amount_cents,attachment_id,complementary,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *',
    [x.clubId, f.supplierId, f.orderId, f.receptionId, f.invoice_no.trim(), f.invoice_date, f.due_date, parts.reduce((a, p) => a + p.amount, 0), f.attachment_id, !!f.complementary, x.userId]))!;
  for (const p of parts) await x.c.query('INSERT INTO store_invoice_parts(invoice_id,destination,amount_cents,expense_id) VALUES ($1,$2,$3,$4)', [inv.id, p.destination, p.amount, p.expense_id]);
  return inv;
}

export interface InvoiceIn { supplier_id?: number | null; invoice_no: string; invoice_date: string; due_date?: string | null; amount_cents: number; attachment_id?: number | null; final?: boolean; split?: Partial<Record<Destination, number>> | null }
/** Facture d'une commande : l'engagement devient une dépense facturée ; s'il reste à facturer, un nouvel engagement porte le solde. */
export async function addInvoice(x: Ctx, poId: any, d: InvoiceIn) {
  const o = await lockPo(x, poId, ['commandee', 'partielle', 'receptionnee'], 'facturée');
  const linked = o.origin === 'historique' ? await one(x.c, `SELECT e.reference FROM store_po_history h JOIN expenses e ON e.id=h.expense_id WHERE h.order_id=$1`, [o.id]) : null; if (linked) throw new HttpError(409, `L’achat est déjà dans la dépense ${linked.reference} : une facture ici le compterait deux fois.`);
  const s = await supplierOf(x, d.supplier_id ?? o.supplier_id);   // le transport peut être facturé par un autre fournisseur
  assertPast(x, d.invoice_date, 'La date de la facture'); await assertPeriodOpen(x.clubId, d.invoice_date, x.c as any);
  const due = d.due_date ?? addDays(d.invoice_date, s.payment_days ?? 0); if (due < d.invoice_date) throw new HttpError(400, 'L’échéance est antérieure à la facture.');
  await assertNewInvoice(x, s.id, d.invoice_no);
  const f = { supplierId: s.id, orderId: o.id, receptionId: null, invoice_no: d.invoice_no, invoice_date: d.invoice_date, due_date: due, attachment_id: d.attachment_id ?? null };
  const open = await commitments(x, o.id); const split = d.split && Object.values(d.split).some((n) => n) ? d.split : null;
  if (split && Object.values(split).reduce((a, n) => a + (n ?? 0), 0) !== d.amount_cents) throw new HttpError(400, 'La répartition entre destinations doit être égale au montant de la facture.');
  let inv: any; let left = 0;
  if (!open.length) {
    const t = totalsOf(o, await poLines(x, o.id)).parts; const share = allocate(d.amount_cents, t.map((p) => p.ttc || 1));
    inv = await bookInvoice(x, { ...f, complementary: true, ref: o.number, label: `Commande fournisseur ${o.number} (facture complémentaire)`, parts: split ? (Object.entries(split) as [Destination, number][]).map(([destination, amount]) => ({ destination, amount })) : t.map((p, i) => ({ destination: p.destination, amount: share[i] })) });
  } else {
    if (split) for (const [k, n] of Object.entries(split)) if (n && !open.some((e) => e.destination === k)) throw new HttpError(400, `Aucun montant ne reste à facturer pour « ${DESTINATIONS[k as Destination]} » sur cette commande.`);
    const share = split ? open.map((e) => split[e.destination as Destination] ?? 0) : allocate(d.amount_cents, open.map((e) => e.committed_cents)); const parts: (Part & { expense_id: number })[] = [];
    for (const [i, e] of open.entries()) {
      const amount = share[i]; const paid = await paidOn(x, e.id);
      if (paid > amount) throw new HttpError(409, `Un acompte de ${madTxt(paid)} a déjà été versé${open.length > 1 ? ` pour « ${DESTINATIONS[e.destination as Destination]} »` : ''} : il dépasse le montant de cette facture.`);
      if (!amount) { if (d.final) await releaseCommitment(x, e.id, `dernière facture ${d.invoice_no.trim()}`); else left += e.committed_cents; continue; }
      const rest = d.final ? 0 : Math.max(0, e.committed_cents - amount); left += rest; await dropCommitment(x, e.id);
      // la dépense devient facturée : sa validation reste acquise jusqu'au montant validé ; au-delà, elle est à valider de nouveau
      await x.c.query('UPDATE expenses SET committed_cents=$2, invoiced_cents=$3, invoice_date=$4, due_date=$5, third_party_id=$6, attachment_id=$7, notes=$8, validated_by=CASE WHEN $3 <= committed_cents THEN validated_by END, validated_at=CASE WHEN $3 <= committed_cents THEN validated_at END WHERE id=$1',
        [e.id, e.committed_cents - rest, amount, d.invoice_date, due, s.third_party_id, f.attachment_id, `${orderLabel(o, e.destination)} — facture ${d.invoice_no.trim()}`]);
      parts.push({ destination: e.destination, amount, expense_id: e.id });
      if (rest > 0) { const n = await createCommitment(x, o, e.destination, rest, e.commitment_date, e.approver_name, true); if (e.validated_at) await x.c.query('UPDATE expenses SET validated_by=$2, validated_at=$3 WHERE id=$1', [n, e.validated_by, e.validated_at]); }
    }
    inv = await insertInvoice(x, f, parts);
  }
  await audit(x.req, 'facture', 'store_purchase_orders', o.id, { numero: o.number }, { facture: inv.invoice_no, montant: d.amount_cents, reste_a_facturer: left }, null, x.c as any);
  return inv;
}
/** Annulation d'une facture non payée : la dépense redevient un engagement (commande) ou est annulée (achat direct). */
export async function cancelInvoice(x: Ctx, id: any, reason: string) {
  const f = await one(x.c, 'SELECT * FROM store_purchase_invoices WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!f) throw new HttpError(404, 'Facture introuvable.');
  if (f.cancelled_at) throw new HttpError(409, 'Cette facture est déjà annulée.');
  const parts = await all(x.c, 'SELECT k.destination, e.* FROM store_invoice_parts k JOIN expenses e ON e.id=k.expense_id WHERE k.invoice_id=$1 ORDER BY e.id FOR UPDATE OF e', [f.id]);
  for (const e of parts) if (await paidOn(x, e.id)) throw new HttpError(409, 'Des paiements sont enregistrés sur cette facture : supprimez-les d’abord.');
  await assertPeriodOpen(x.clubId, f.invoice_date, x.c as any); for (const e of parts) assertCanEditValidated(x.req, e, reason);
  const o = f.order_id ? await lockPo(x, f.order_id, null, '') : null; const back = o && !f.complementary && o.status !== 'annulee' && !o.closed_reason; const open = back ? await commitments(x, o.id) : [];
  for (const e of parts) {
    const k = open.find((y) => y.destination === e.destination);
    if (back && !k) {   // la dépense redevient l'engagement de la commande
      await x.c.query('UPDATE expenses SET invoiced_cents=NULL, invoice_date=NULL, due_date=NULL, notes=$2, validated_by=NULL, validated_at=NULL WHERE id=$1', [e.id, `${orderLabel(o, e.destination)} (facture ${f.invoice_no} annulée)`]);
      await x.c.query('INSERT INTO store_order_commitments(order_id,destination,expense_id) VALUES ($1,$2,$3)', [o.id, e.destination, e.id]); continue;
    }
    if (k) await x.c.query('UPDATE expenses SET committed_cents=committed_cents+$2 WHERE id=$1', [k.id, e.committed_cents]);   // l'engagement du solde reprend le montant de la facture annulée
    await x.c.query('UPDATE expenses SET cancelled=TRUE, notes=$2 WHERE id=$1', [e.id, `Facture ${f.invoice_no} annulée : ${reason}`.slice(0, 1000)]);
  }
  await x.c.query('UPDATE store_purchase_invoices SET cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1', [f.id, x.userId, reason]);
  await audit(x.req, 'annulation', 'store_purchase_invoices', f.id, { facture: f.invoice_no, montant: f.amount_cents, depense: parts.map((e) => e.reference).join(', ') }, { annulee: true }, reason, x.c as any);
}

// ------------------------------------------------------------ Versements au fournisseur
export interface PayIn { payment_date?: string | null; amount_cents: number; account_id: number; method?: string | null; historical?: boolean }
/**
 * UN versement (un virement, un chèque) réparti entre les dépenses qu'il règle. `steps` : groupes soldés l'un après l'autre ;
 * à l'intérieur d'un groupe (les destinations d'une même facture), la répartition est proportionnelle au reste dû.
 */
async function payGroups(x: Ctx, steps: any[][], d: PayIn, entity: [string, number]) {
  const date = d.payment_date ?? x.today; assertPast(x, date, 'La date du paiement'); await assertPeriodOpen(x.clubId, date, x.c as any);
  // paiement d'une ancienne commande antérieur à l'ouverture du compte : il solde la dépense, déjà comprise dans le solde d'ouverture
  const old = d.historical ? await one(x.c, 'SELECT id, name, type FROM bank_accounts WHERE id=$1 AND club_id=$2 AND opening_date>$3', [d.account_id, x.clubId, date]) : null;
  const a = old ?? (await usableAccount(x, d.account_id, date)); const plan: { e: any; amount: number }[] = []; let left = d.amount_cents; let rest = 0;
  for (const g of steps) {
    const due: number[] = []; for (const e of g) { if (e.cancelled) throw new HttpError(409, 'Cette dépense est annulée.'); due.push(Math.max(0, (e.invoiced_cents ?? e.committed_cents) - (await paidOn(x, e.id)))); }
    const sum = due.reduce((p, n) => p + n, 0); rest += sum; const take = Math.min(left, sum); left -= take;
    allocate(take, due).forEach((amount, i) => { if (amount > 0) plan.push({ e: g[i], amount }); });
  }
  if (left > 0) throw new HttpError(400, `Paiement supérieur au reste à payer (${madTxt(rest)}).`);
  // même règle que dans Finances : dépense validée et solde suffisant ; un paiement ancien ne fait que reprendre le passé
  if (!d.historical) await assertPayable(x.req, plan.map((p) => p.e), { amount_cents: d.amount_cents, account_id: a.id, account_name: a.name, date, today: x.today, confirm: true, db: x.c });
  const how = d.method?.trim() || (a.type === 'caisse' ? 'Espèces' : 'Virement'); let lead: any = null;
  for (const { e, amount } of plan) {
    const p = (await one(x.c, 'INSERT INTO expense_payments(expense_id,payment_date,amount_cents,account_id,method,group_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [e.id, date, amount, a.id, how, lead?.id ?? null, x.userId]))!;
    lead ??= p;
  }
  if (plan.length > 1) await x.c.query('UPDATE expense_payments SET group_id=id WHERE id=$1', [lead.id]);   // le premier paiement porte aussi le numéro du versement
  await audit(x.req, 'paiement_fournisseur', entity[0], entity[1], { reste_a_payer: rest }, { paye: d.amount_cents, compte: a.name, date, depenses: Object.fromEntries(plan.map((p) => [p.e.reference, p.amount])), reste_a_payer: rest - d.amount_cents }, null, x.c as any);
  return lead;
}
const invoiceExpenses = (x: Ctx, invoiceId: number) => all(x.c, 'SELECT e.* FROM store_invoice_parts k JOIN expenses e ON e.id=k.expense_id WHERE k.invoice_id=$1 ORDER BY e.id FOR UPDATE OF e', [invoiceId]);
export async function payInvoice(x: Ctx, id: any, d: PayIn) {
  const f = await one(x.c, 'SELECT id, cancelled_at FROM store_purchase_invoices WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!f) throw new HttpError(404, 'Facture introuvable.'); if (f.cancelled_at) throw new HttpError(409, 'Cette facture est annulée.');
  return payGroups(x, [await invoiceExpenses(x, f.id)], d, ['store_purchase_invoices', f.id]);
}
/** Versement sur une commande : solde d'abord ses factures (par échéance), puis constitue un acompte sur ce qui n'est pas encore facturé. */
export async function payOrder(x: Ctx, id: any, d: PayIn) {
  const o = await lockPo(x, id, ['commandee', 'partielle', 'receptionnee'], 'payée'); const steps: any[][] = [];
  for (const f of await all(x.c, 'SELECT id FROM store_purchase_invoices WHERE order_id=$1 AND cancelled_at IS NULL ORDER BY due_date, id', [o.id])) steps.push(await invoiceExpenses(x, f.id));
  const open = await commitments(x, o.id); if (open.length) steps.push(open);
  return payGroups(x, steps, d, ['store_purchase_orders', o.id]);
}
/** Annulation d'un versement saisi par erreur : toutes ses parts sont retirées ensemble. Refusée s'il est rapproché avec un relevé. */
export async function cancelPayment(x: Ctx, id: any, reason: string) {
  const rows = await all(x.c, `SELECT p.*, e.reference, e.validated_at, e.data_origin FROM expense_payments p JOIN expenses e ON e.id=p.expense_id JOIN expense_payments y ON y.id=$1 AND (p.id=y.id OR p.group_id=y.group_id) WHERE e.club_id=$2 ORDER BY p.id DESC FOR UPDATE OF p`, [id, x.clubId]);
  if (!rows.length) throw new HttpError(404, 'Versement introuvable.');
  for (const p of rows) { if (p.data_origin !== 'store') throw new HttpError(409, 'Ce paiement ne vient pas du Store : corrigez-le depuis Dépenses et dettes.'); assertCanEditValidated(x.req, p, reason); }
  await assertPeriodOpen(x.clubId, rows[0].payment_date, x.c as any); const ids = rows.map((p) => p.id);
  if (await one(x.c, 'SELECT 1 FROM bank_movements WHERE payment_id = ANY($1::int[])', [ids])) throw new HttpError(409, 'Versement rapproché avec un relevé bancaire : annulez d’abord le rapprochement (Trésorerie > Rapprochement).');
  await x.c.query('UPDATE expense_payments SET group_id=NULL WHERE id = ANY($1::int[])', [ids]); await x.c.query('DELETE FROM expense_payments WHERE id = ANY($1::int[])', [ids]);
  await audit(x.req, 'annulation', 'expense_payments', ids[ids.length - 1], { date: rows[0].payment_date, montant: rows.reduce((a, p) => a + p.amount_cents, 0), depenses: Object.fromEntries(rows.map((p) => [p.reference, p.amount_cents])) }, { annule: true }, reason, x.c as any);
}
