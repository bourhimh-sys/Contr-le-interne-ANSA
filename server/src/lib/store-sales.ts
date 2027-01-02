// Store : ventes, commandes clients, retours, échanges, avoirs et remboursements.
// Chaque fonction s'exécute DANS la transaction ouverte par l'appelant (contexte x = openStore) : stock, recette du club, encaissement
// et documents sont enregistrés ensemble ou pas du tout.
import { HttpError, assertCanEditValidated, assertPeriodOpen, audit, userCan } from './http.js';
import { partOf, saleAmounts } from './store-core.js';
import {
  addReceipt, all, applyMove, assertPast, assertSeparation, compensate, createRevenue, dfr, fallbackCost, forceNote, lockVariants, madTxt, nextNo, one,
  receivedOf, removeReceipts, reservedQty, usableMethod, variantName, type Ctx, type Lack,
} from './store.js';

export interface SaleLineIn { variant_id: number; qty: number; unit_price_cents: number; discount_cents?: number | null }
export interface PaymentIn { method_id?: number | null; credit_note_id?: number | null; amount_cents: number; reference?: string | null; tendered_cents?: number | null }
export interface SaleIn {
  sale_date?: string | null; customer_id?: number | null; lines: SaleLineIn[]; discount_cents?: number | null; discount_reason?: string | null;
  payments: PaymentIn[]; due_date?: string | null; notes?: string | null; force_note?: string | null;
}
const sum = (a: { amount_cents: number }[]) => a.reduce((s, p) => s + p.amount_cents, 0);

// ------------------------------------------------------------ Contrôles communs
async function customerOf(x: Ctx, id: number | null | undefined) {
  if (id == null) return null;
  const k = await one(x.c, 'SELECT id, code, anonymized_at FROM store_customers WHERE id=$1 AND club_id=$2', [id, x.clubId]);
  if (!k) throw new HttpError(400, 'Client inconnu.');
  if (k.anonymized_at) throw new HttpError(409, 'Les données de ce client ont été effacées : choisissez un autre client ou vendez sans identification.');
  return k;
}
function assertSellable(v: any) {
  if (v.destination !== 'store') throw new HttpError(409, `« ${variantName(v)} » n’est pas destiné à la vente : ce stock appartient à un espace d’équipement sportif.`);
  if (v.deleted_at || v.archived_at || v.product_status !== 'actif' || !v.active) throw new HttpError(409, `« ${variantName(v)} » n’est plus en vente (produit ou variante inactif, archivé ou supprimé).`);
}
/** Prix du catalogue (ou prix convenu d'une commande), remises dans les limites autorisées, montant net strictement positif. */
function checkAmounts(x: Ctx, vs: Map<number, any>, d: { lines: SaleLineIn[]; discount_cents?: number | null; discount_reason?: string | null }, agreed?: Map<number, number>) {
  if (!d.lines.length) throw new HttpError(400, 'Ajoutez au moins un produit.');
  for (const l of d.lines) {
    const v = vs.get(l.variant_id)!; assertSellable(v);
    const price = agreed?.get(v.id) ?? v.price_cents;
    if (l.unit_price_cents !== price) throw new HttpError(409, `Le prix de « ${variantName(v)} » est de ${madTxt(price)} (prix affiché : ${madTxt(l.unit_price_cents)}). Actualisez la vente avant de la valider.`, { code: 'prix_modifie', variant_id: v.id, price_cents: price });
    if ((l.discount_cents ?? 0) > l.qty * price) throw new HttpError(400, `Remise supérieure au montant de la ligne « ${variantName(v)} ».`);
  }
  const before = saleAmounts(d.lines, 0);
  if ((d.discount_cents ?? 0) > before.net) throw new HttpError(400, 'Remise globale supérieure au montant de la vente.');
  const a = saleAmounts(d.lines, d.discount_cents ?? 0);
  if (a.net <= 0) throw new HttpError(400, 'Le montant net d’une vente doit être supérieur à zéro. Pour offrir des produits, enregistrez une sortie « Don ou dotation » ou « Échantillon promotionnel ».');
  if (a.discount * 100 > x.st.seller_max_discount_pct * a.gross && !agreed) {
    if (!userCan(x.req, 'store.manage')) throw new HttpError(403, `Remise de ${a.discount_pct} % : au-delà de ${x.st.seller_max_discount_pct} %, elle doit être accordée par le responsable du Store.`, { code: 'remise' });
    if (!d.discount_reason || d.discount_reason.trim().length < 3) throw new HttpError(400, `Indiquez le motif de la remise (supérieure à ${x.st.seller_max_discount_pct} %).`, { code: 'motif_remise' });
  }
  return a;
}
/** Unités demandées au-delà du stock libre (stock − réservations des autres commandes). */
async function shortage(x: Ctx, vs: Map<number, any>, lines: { variant_id: number; qty: number }[], exceptOrder: number | null = null): Promise<Lack[]> {
  const need = new Map<number, number>();
  for (const l of lines) need.set(l.variant_id, (need.get(l.variant_id) ?? 0) + l.qty);
  const reserved = await reservedQty(x, [...need.keys()], exceptOrder);
  return [...need].map(([id, requested]) => { const v = vs.get(id)!; const r = reserved.get(id) ?? 0; return { name: variantName(v), available: Math.max(0, v.stock_qty - r), requested, reserved: r }; }).filter((l) => l.requested > l.available);
}

// ------------------------------------------------------------ Vente
export async function createSale(x: Ctx, d: SaleIn, order?: { id: number; agreed: Map<number, number> }) {
  const { c, clubId } = x; const manager = userCan(x.req, 'store.manage');
  const date = d.sale_date ?? x.today; assertPast(x, date, 'La date de la vente');
  if (date !== x.today && !manager) throw new HttpError(403, 'Seul le responsable du Store peut enregistrer une vente à une date passée.');
  await assertPeriodOpen(clubId, date, c as any);
  // un avoir nominatif identifie le client de la vente
  let customerId = d.customer_id ?? null;
  for (const p of d.payments) if (p.credit_note_id) { const n = await creditNote(x, p.credit_note_id); if (n.customer_id) { if (customerId && customerId !== n.customer_id) throw new HttpError(409, `L’avoir ${n.number} appartient à un autre client.`); customerId = n.customer_id; } }
  await customerOf(x, customerId);

  const vs = await lockVariants(x, d.lines.map((l) => l.variant_id));
  const a = checkAmounts(x, vs, d, order?.agreed);
  const force = forceNote(x, d.force_note, await shortage(x, vs, d.lines, order?.id ?? null));
  const paid = sum(d.payments);
  if (paid > a.net) throw new HttpError(400, `Les règlements (${madTxt(paid)}) dépassent le montant net de la vente (${madTxt(a.net)}).`);
  if (paid < a.net) {
    if (!customerId) throw new HttpError(400, `Il reste ${madTxt(a.net - paid)} à régler. Une vente à crédit exige un client identifié.`, { code: 'client_requis' });
    if (!manager) throw new HttpError(403, `Il reste ${madTxt(a.net - paid)} à régler. Seul le responsable du Store peut accorder un délai de paiement.`, { code: 'credit' });
    if (!d.due_date || d.due_date < date) throw new HttpError(400, 'Indiquez la date d’échéance du reste à payer.', { code: 'echeance' });
  }
  const number = await nextNo(x, 'vente', date);
  const labels: string[] = []; for (const p of d.payments) labels.push(p.method_id ? (await usableMethod(x, p.method_id, date)).label : 'Avoir');
  const due = paid < a.net ? d.due_date! : date;
  const revenueId = await createRevenue(x, { ref: number, date, amount: a.net, due_date: due, method: new Set(labels).size > 1 ? 'Mixte' : labels[0] ?? null, notes: `Vente du Store ${number}` });
  const sale = (await one(c, `INSERT INTO store_sales(club_id,number,sale_date,seller_id,customer_id,gross_cents,discount_cents,net_cents,cogs_cents,discount_reason,notes,due_date,revenue_id,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,$10,$11,$12,$4) RETURNING *`,
    [clubId, number, date, x.userId, customerId, a.gross, a.discount, a.net, d.discount_reason?.trim() || null, d.notes?.trim() || null, paid < a.net ? due : null, revenueId]))!;
  let cogs = 0;
  for (const [i, l] of d.lines.entries()) {
    const v = vs.get(l.variant_id)!; const r = a.lines[i];
    const mv = await applyMove(x, { variantId: v.id, type: 'vente', qty: l.qty, date, reason: `Vente ${number}`, doc: { type: 'vente', id: sale.id, ref: number }, force });
    cogs += mv.cost_cents;
    await c.query(`INSERT INTO store_sale_lines(sale_id,product_id,variant_id,label,qty,unit_price_cents,gross_cents,discount_cents,share_discount_cents,net_cents,cogs_cents,move_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [sale.id, v.product_id, v.id, variantName(v), l.qty, l.unit_price_cents, r.gross, r.discount, r.share, r.net, mv.cost_cents, mv.id]);
  }
  await c.query('UPDATE store_sales SET cogs_cents=$2 WHERE id=$1', [sale.id, cogs]);
  await settle(x, sale, d.payments, date);
  await audit(x.req, 'vente', 'store_sales', sale.id, null, { numero: number, date, brut: a.gross, remises: a.discount, net: a.net, regle: paid, lignes: d.lines.length, recette: `STO-${number}` }, force ?? d.discount_reason ?? null, c as any);
  return { ...sale, cogs_cents: cogs };
}

/** Règlements d'une vente : encaissement sur le compte du mode de paiement, ou utilisation d'un avoir (compensation sans argent). */
async function settle(x: Ctx, sale: { id: number; number: string; revenue_id: number; customer_id: number | null }, payments: PaymentIn[], date: string) {
  const seen = new Set<number>();
  for (const p of payments) {
    if (!!p.method_id === !!p.credit_note_id) throw new HttpError(400, 'Chaque règlement indique un mode de paiement ou un avoir.');
    if (p.credit_note_id) {
      if (seen.has(p.credit_note_id)) throw new HttpError(400, 'Le même avoir est utilisé deux fois.'); seen.add(p.credit_note_id);
      const n = await creditNote(x, p.credit_note_id); const rest = n.amount_cents - n.used_cents;
      if (n.customer_id && n.customer_id !== sale.customer_id) throw new HttpError(409, `L’avoir ${n.number} appartient à un autre client.`);
      if (p.amount_cents > rest) throw new HttpError(409, `Avoir ${n.number} : il reste ${madTxt(rest)} à utiliser.`);
      if (date < n.issued_on) throw new HttpError(400, `L’avoir ${n.number} a été émis le ${dfr(n.issued_on)} : il ne peut pas régler une vente antérieure.`);
      const r = await compensate(x, { saleRevenueId: sale.revenue_id, returnRevenueId: n.revenue_id, amount: p.amount_cents, date, label: `Avoir ${n.number}` });
      await x.c.query('UPDATE store_credit_notes SET used_cents=used_cents+$2 WHERE id=$1', [n.id, p.amount_cents]);
      await x.c.query(`INSERT INTO store_sale_payments(club_id,sale_id,kind,method_label,amount_cents,paid_on,credit_note_id,receipt_id,counter_receipt_id,created_by) VALUES ($1,$2,'avoir',$3,$4,$5,$6,$7,$8,$9)`,
        [x.clubId, sale.id, `Avoir ${n.number}`, p.amount_cents, date, n.id, r.receipt_id, r.counter_receipt_id, x.userId]);
    } else {
      const m = await usableMethod(x, p.method_id!, date);
      const receipt = await addReceipt(x, { revenueId: sale.revenue_id, date, amount: p.amount_cents, accountId: m.account_id, method: m.label });
      await x.c.query(`INSERT INTO store_sale_payments(club_id,sale_id,kind,method_id,method_label,amount_cents,paid_on,reference,tendered_cents,receipt_id,created_by) VALUES ($1,$2,'paiement',$3,$4,$5,$6,$7,$8,$9,$10)`,
        [x.clubId, sale.id, m.id, m.label, p.amount_cents, date, p.reference?.trim() || null, m.code === 'especes' ? p.tendered_cents ?? null : null, receipt, x.userId]);
    }
  }
}
async function lockSale(x: Ctx, id: any) {
  const s = await one(x.c, `SELECT s.*, r.validated_at, r.reference revenue_ref FROM store_sales s JOIN revenues r ON r.id=s.revenue_id WHERE s.id=$1 AND s.club_id=$2 FOR UPDATE OF s`, [id, x.clubId]);
  if (!s) throw new HttpError(404, 'Vente introuvable.');
  return s;
}
/** Règlement ultérieur d'une vente à crédit. */
export async function paySale(x: Ctx, id: any, payments: PaymentIn[], date = x.today) {
  const s = await lockSale(x, id);
  if (s.status !== 'validee') throw new HttpError(409, 'Cette vente est annulée.');
  assertPast(x, date, 'La date du règlement');
  if (date < s.sale_date) throw new HttpError(400, 'Le règlement ne peut pas être antérieur à la vente.');
  await assertPeriodOpen(x.clubId, date, x.c as any);
  const rest = s.net_cents - (await receivedOf(x.c, s.revenue_id)); const total = sum(payments);
  if (rest <= 0) throw new HttpError(409, 'Cette vente est déjà réglée en totalité.');
  if (!total || total > rest) throw new HttpError(400, `Montant à régler : ${madTxt(rest)} au plus.`);
  await settle(x, s, payments, date);
  await audit(x.req, 'paiement', 'store_sales', s.id, { numero: s.number, reste_a_payer: rest }, { regle: total, reste_a_payer: rest - total, date }, null, x.c as any);
}
/** Erreur de mode de paiement : l'encaissement est repris sur le bon compte, à la même date ; l'ancien règlement reste visible, annulé. */
export async function correctPayment(x: Ctx, paymentId: any, d: { method_id: number; reference?: string | null; reason: string }) {
  const p = await one(x.c, `SELECT p.*, s.revenue_id, s.number, s.status, r.validated_at FROM store_sale_payments p JOIN store_sales s ON s.id=p.sale_id JOIN revenues r ON r.id=s.revenue_id WHERE p.id=$1 AND p.club_id=$2 FOR UPDATE OF p`, [paymentId, x.clubId]);
  if (!p) throw new HttpError(404, 'Règlement introuvable.');
  if (p.cancelled_at || p.status !== 'validee' || p.kind !== 'paiement') throw new HttpError(409, 'Ce règlement ne peut pas être corrigé.');
  if (p.method_id === d.method_id) throw new HttpError(400, 'Choisissez un autre mode de paiement.');
  assertCanEditValidated(x.req, p, d.reason);
  const m = await usableMethod(x, d.method_id, p.paid_on);
  await cancelPayment(x, p, d.reason);
  const receipt = await addReceipt(x, { revenueId: p.revenue_id, date: p.paid_on, amount: p.amount_cents, accountId: m.account_id, method: m.label });
  await x.c.query(`INSERT INTO store_sale_payments(club_id,sale_id,kind,method_id,method_label,amount_cents,paid_on,reference,receipt_id,created_by) VALUES ($1,$2,'paiement',$3,$4,$5,$6,$7,$8,$9)`,
    [x.clubId, p.sale_id, m.id, m.label, p.amount_cents, p.paid_on, d.reference?.trim() || null, receipt, x.userId]);
  await audit(x.req, 'correction_paiement', 'store_sales', p.sale_id, { numero: p.number, mode: p.method_label, montant: p.amount_cents }, { mode: m.label, montant: p.amount_cents }, d.reason, x.c as any);
  return p.sale_id as number;
}
async function cancelPayment(x: Ctx, p: any, reason: string) {
  await removeReceipts(x, [p.receipt_id, p.counter_receipt_id]);
  if (p.kind === 'avoir') await x.c.query('UPDATE store_credit_notes SET used_cents=used_cents-$2 WHERE id=$1', [p.credit_note_id, p.amount_cents]);
  await x.c.query('UPDATE store_sale_payments SET cancelled_at=now(), cancelled_by=$2, cancel_reason=$3 WHERE id=$1', [p.id, x.userId, reason.slice(0, 300)]);
}

/**
 * Annulation d'une vente saisie par erreur : la recette du club est annulée, les encaissements supprimés (historique conservé dans la vente
 * et le journal d'audit), les avoirs utilisés sont restitués et les produits réintégrés à leur coût d'origine, à la date de la vente.
 */
export async function cancelSale(x: Ctx, id: any, d: { reason: string; note?: string | null }) {
  const s = await lockSale(x, id);
  if (s.status !== 'validee') throw new HttpError(409, 'Cette vente est déjà annulée.');
  const exception = assertSeparation(x, s.created_by, 'la personne qui a enregistré une vente ne peut pas l’annuler', d.note);
  if (await one(x.c, 'SELECT 1 FROM store_returns WHERE sale_id=$1', [s.id])) throw new HttpError(409, 'Un retour a été enregistré sur cette vente : elle ne peut plus être annulée. Enregistrez un retour pour les autres articles.');
  await assertPeriodOpen(x.clubId, s.sale_date, x.c as any);
  assertCanEditValidated(x.req, s, d.reason);
  for (const p of await all(x.c, 'SELECT * FROM store_sale_payments WHERE sale_id=$1 AND cancelled_at IS NULL ORDER BY id', [s.id])) await cancelPayment(x, p, `Vente annulée : ${d.reason}`);
  await x.c.query('UPDATE revenues SET cancelled=TRUE, notes=$2 WHERE id=$1', [s.revenue_id, `Vente du Store ${s.number} annulée : ${d.reason}`.slice(0, 500)]);
  for (const l of await all(x.c, 'SELECT * FROM store_sale_lines WHERE sale_id=$1 ORDER BY id', [s.id]))
    await applyMove(x, { variantId: l.variant_id, type: 'reintegration', qty: l.qty, cost: l.cogs_cents, date: s.sale_date, reason: `Annulation de la vente ${s.number} : ${d.reason}`, doc: { type: 'vente', id: s.id, ref: s.number } });
  await x.c.query(`UPDATE store_sales SET status='annulee', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [s.id, x.userId, exception ? `${d.reason} (exception à la séparation des responsabilités : ${exception})` : d.reason]);
  // une commande livrée par cette vente redevient à traiter
  await x.c.query(`UPDATE store_orders SET status='en_attente', sale_id=NULL WHERE sale_id=$1`, [s.id]);
  await audit(x.req, 'annulation', 'store_sales', s.id, { numero: s.number, statut: 'validee', net: s.net_cents }, { statut: 'annulee', exception }, d.reason, x.c as any);
}

// ------------------------------------------------------------ Commandes clients
export interface OrderIn { customer_id: number; order_date?: string | null; expected_date?: string | null; lines: { variant_id: number; qty: number; unit_price_cents: number }[]; discount_cents?: number | null; discount_reason?: string | null; notes?: string | null }
async function lockOrder(x: Ctx, id: any, allowed: string[], what: string) {
  const o = await one(x.c, 'SELECT * FROM store_orders WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!o) throw new HttpError(404, 'Commande introuvable.');
  if (!allowed.includes(o.status)) throw new HttpError(409, `Cette commande ne peut pas être ${what} dans son état actuel.`);
  return o;
}
async function checkOrder(x: Ctx, d: OrderIn) {
  await customerOf(x, d.customer_id);
  if (new Set(d.lines.map((l) => l.variant_id)).size !== d.lines.length) throw new HttpError(400, 'La même variante figure deux fois : regroupez les quantités.');
  const date = d.order_date ?? x.today; assertPast(x, date, 'La date de commande');
  if (d.expected_date && d.expected_date < date) throw new HttpError(400, 'La date prévue est antérieure à la commande.');
  return { date, amounts: checkAmounts(x, await lockVariants(x, d.lines.map((l) => l.variant_id)), d) };
}
const insertOrderLines = async (x: Ctx, id: number, lines: OrderIn['lines']) => { for (const l of lines) await x.c.query('INSERT INTO store_order_lines(order_id,variant_id,qty,unit_price_cents) VALUES ($1,$2,$3,$4)', [id, l.variant_id, l.qty, l.unit_price_cents]); };
export async function createOrder(x: Ctx, d: OrderIn) {
  const { date, amounts } = await checkOrder(x, d); const number = await nextNo(x, 'commande_client', date);
  const o = (await one(x.c, `INSERT INTO store_orders(club_id,number,customer_id,order_date,expected_date,discount_cents,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [x.clubId, number, d.customer_id, date, d.expected_date ?? null, d.discount_cents ?? 0, d.notes?.trim() || null, x.userId]))!;
  await insertOrderLines(x, o.id, d.lines);
  await audit(x.req, 'create', 'store_orders', o.id, null, { numero: number, net: amounts.net, lignes: d.lines.length }, d.discount_reason ?? null, x.c as any);
  return o;
}
export async function updateOrder(x: Ctx, id: any, d: OrderIn) {
  const o = await lockOrder(x, id, ['en_attente'], 'modifiée'); const { date, amounts } = await checkOrder(x, d);
  await x.c.query('UPDATE store_orders SET customer_id=$2, order_date=$3, expected_date=$4, discount_cents=$5, notes=$6 WHERE id=$1', [o.id, d.customer_id, date, d.expected_date ?? null, d.discount_cents ?? 0, d.notes?.trim() || null]);
  await x.c.query('DELETE FROM store_order_lines WHERE order_id=$1', [o.id]); await insertOrderLines(x, o.id, d.lines);
  await audit(x.req, 'update', 'store_orders', o.id, o, { net: amounts.net, lignes: d.lines.length }, d.discount_reason ?? null, x.c as any);
}
/** Confirmation : les quantités sont réservées, elles ne peuvent plus être vendues à un autre client. */
export async function confirmOrder(x: Ctx, id: any) {
  const o = await lockOrder(x, id, ['en_attente'], 'confirmée');
  const lines = await all(x.c, 'SELECT variant_id, qty FROM store_order_lines WHERE order_id=$1', [o.id]);
  const vs = await lockVariants(x, lines.map((l) => l.variant_id)); vs.forEach(assertSellable);
  const lacking = await shortage(x, vs, lines as any, o.id);
  if (lacking.length) throw new HttpError(409, `Stock insuffisant pour réserver — ${lacking.map((l) => `${l.name} : ${l.available} disponible(s), ${l.requested} demandé(s)`).join(' ; ')}. La commande reste en attente.`, { code: 'stock_insuffisant', lines: lacking });
  await x.c.query(`UPDATE store_orders SET status='confirmee', confirmed_by=$2, confirmed_at=now() WHERE id=$1`, [o.id, x.userId]);
  await audit(x.req, 'confirmation', 'store_orders', o.id, { statut: o.status }, { statut: 'confirmee', numero: o.number }, null, x.c as any);
}
export async function readyOrder(x: Ctx, id: any) {
  const o = await lockOrder(x, id, ['confirmee'], 'marquée prête');
  await x.c.query(`UPDATE store_orders SET status='prete', ready_by=$2, ready_at=now() WHERE id=$1`, [o.id, x.userId]);
  await audit(x.req, 'preparation', 'store_orders', o.id, { statut: o.status }, { statut: 'prete', numero: o.number }, null, x.c as any);
}
export async function cancelOrder(x: Ctx, id: any, reason: string) {
  const o = await lockOrder(x, id, ['en_attente', 'confirmee', 'prete'], 'annulée');
  await x.c.query(`UPDATE store_orders SET status='annulee', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [o.id, x.userId, reason]);
  await audit(x.req, 'annulation', 'store_orders', o.id, { statut: o.status, numero: o.number }, { statut: 'annulee' }, reason, x.c as any);
}
/** Remise au client : la commande devient une vente, aux prix convenus. */
export async function deliverOrder(x: Ctx, id: any, d: { payments: PaymentIn[]; due_date?: string | null; force_note?: string | null }) {
  const o = await lockOrder(x, id, ['confirmee', 'prete'], 'remise au client');
  const lines = await all(x.c, 'SELECT variant_id, qty, unit_price_cents FROM store_order_lines WHERE order_id=$1 ORDER BY id', [o.id]);
  const sale = await createSale(x, { customer_id: o.customer_id, lines: lines as any, discount_cents: o.discount_cents, discount_reason: o.discount_cents ? `Commande ${o.number}` : null, payments: d.payments, due_date: d.due_date, force_note: d.force_note, notes: `Commande ${o.number}` },
    { id: o.id, agreed: new Map(lines.map((l) => [l.variant_id, l.unit_price_cents])) });
  await x.c.query(`UPDATE store_orders SET status='livree', sale_id=$2 WHERE id=$1`, [o.id, sale.id]);
  await audit(x.req, 'livraison', 'store_orders', o.id, { statut: o.status }, { statut: 'livree', vente: sale.number }, null, x.c as any);
  return sale;
}

// ------------------------------------------------------------ Retours, échanges, avoirs
export interface ReturnIn {
  return_date?: string | null; sale_id?: number | null; no_sale_reason?: string | null; customer_id?: number | null;
  motive: string; reason?: string | null; settlement: 'remboursement' | 'avoir' | 'echange';
  lines: { sale_line_id?: number | null; variant_id?: number | null; qty: number; unit_amount_cents?: number | null; condition: 'neuf' | 'defectueux' | 'endommage' | 'en_attente' }[];
  refund?: { method_id: number; reference?: string | null } | null;
  exchange?: { lines: SaleLineIn[]; discount_cents?: number | null; discount_reason?: string | null; payments: PaymentIn[]; due_date?: string | null; force_note?: string | null } | null;
  note?: string | null;
}
async function creditNote(x: Ctx, id: number) {
  const n = await one(x.c, 'SELECT n.*, t.revenue_id, t.created_by return_by, t.sale_id FROM store_credit_notes n JOIN store_returns t ON t.id=n.return_id WHERE n.id=$1 AND n.club_id=$2 FOR UPDATE OF n', [id, x.clubId]);
  if (!n) throw new HttpError(400, 'Avoir introuvable.');
  return n;
}
/** Argent rendu au client : encaissement négatif sur la recette du retour, au débit du compte du mode de paiement choisi. */
async function refund(x: Ctx, r: { returnId: number; revenueId: number; creditNoteId: number | null; methodId: number; amount: number; date: string; reference?: string | null }) {
  const m = await usableMethod(x, r.methodId, r.date);
  const receipt = await addReceipt(x, { revenueId: r.revenueId, date: r.date, amount: -r.amount, accountId: m.account_id, method: m.label, kind: 'remboursement' });
  await x.c.query('INSERT INTO store_refunds(club_id,return_id,credit_note_id,method_id,method_label,amount_cents,paid_on,reference,receipt_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [x.clubId, r.returnId, r.creditNoteId, m.id, m.label, r.amount, r.date, r.reference?.trim() || null, receipt, x.userId]);
}
const NO_SELF_REFUND = 'la personne qui a enregistré la vente ne peut pas la rembourser';

/**
 * Retour de marchandises. La valeur reprise (au prix réellement payé, remises déduites) diminue le chiffre d'affaires à la date du retour.
 * Elle solde d'abord ce qui reste dû sur la vente d'origine ; le surplus est remboursé, converti en avoir ou utilisé pour un échange.
 * Seuls les produits « neufs et revendables » reviennent dans le stock disponible, à leur coût d'origine.
 */
export async function createReturn(x: Ctx, d: ReturnIn) {
  const { c, clubId } = x; const date = d.return_date ?? x.today; assertPast(x, date, 'La date du retour');
  await assertPeriodOpen(clubId, date, c as any);
  const sale = d.sale_id ? await lockSale(x, d.sale_id) : null;
  if (sale) {
    if (sale.status !== 'validee') throw new HttpError(409, 'Cette vente est annulée : aucun retour n’est possible.');
    if (date < sale.sale_date) throw new HttpError(400, 'Le retour ne peut pas être antérieur à la vente.');
  } else {
    if (!userCan(x.req, 'store.validate')) throw new HttpError(403, 'Un retour sans vente d’origine doit être validé par un responsable.');
    if (!d.no_sale_reason || d.no_sale_reason.trim().length < 5) throw new HttpError(400, 'Indiquez pourquoi la vente d’origine est introuvable (5 caractères minimum).');
  }
  const customerId: number | null = sale?.customer_id ?? d.customer_id ?? null;
  if (!sale?.customer_id) await customerOf(x, customerId);

  // Valeur et coût repris
  const lines: { sale_line_id: number | null; product_id: number; variant_id: number; label: string; qty: number; amount: number; cogs: number; condition: string }[] = [];
  if (sale) {
    const sold = await all(c, `SELECT l.*, COALESCE((SELECT SUM(rl.qty) FROM store_return_lines rl WHERE rl.sale_line_id=l.id),0)::int done FROM store_sale_lines l WHERE l.sale_id=$1 ORDER BY l.id`, [sale.id]);
    for (const l of d.lines) {
      const o = sold.find((y) => y.id === l.sale_line_id); if (!o) throw new HttpError(400, 'Cet article ne figure pas sur la vente d’origine.');
      if (l.qty > o.qty - o.done) throw new HttpError(409, `« ${o.label} » : ${o.qty - o.done} article(s) au plus peuvent encore être repris sur cette vente.`);
      lines.push({ sale_line_id: o.id, product_id: o.product_id, variant_id: o.variant_id, label: o.label, qty: l.qty, amount: partOf(o.net_cents, o.done, l.qty, o.qty), cogs: partOf(o.cogs_cents, o.done, l.qty, o.qty), condition: l.condition });
      o.done += l.qty;
    }
  } else {
    const vs = await lockVariants(x, d.lines.map((l) => { if (!l.variant_id) throw new HttpError(400, 'Choisissez le produit repris.'); return l.variant_id; }));
    for (const l of d.lines) {
      const v = vs.get(l.variant_id!)!; const unit = l.unit_amount_cents;
      if (v.destination !== 'store') throw new HttpError(409, `« ${variantName(v)} » n’est pas un article vendu : enregistrez une restitution dans « Équipements et dotations ».`);
      if (unit == null || unit <= 0 || unit > v.price_cents) throw new HttpError(400, `« ${variantName(v)} » : la valeur unitaire reprise doit être comprise entre 0,01 MAD et le prix de vente actuel (${madTxt(v.price_cents)}).`);
      lines.push({ sale_line_id: null, product_id: v.product_id, variant_id: v.id, label: variantName(v), qty: l.qty, amount: unit * l.qty, cogs: Math.round(l.qty * (v.stock_qty > 0 ? v.stock_value_cents / v.stock_qty : fallbackCost(v))), condition: l.condition });
    }
  }
  const total = lines.reduce((s, l) => s + l.amount, 0); const cogs = lines.reduce((s, l) => s + l.cogs, 0);
  if (total <= 0) throw new HttpError(400, 'Ces articles n’ont pas été payés (remise totale) : enregistrez une réintégration de produits, sans remboursement.');
  const rest = sale ? Math.max(0, sale.net_cents - (await receivedOf(c, sale.revenue_id))) : 0;
  const offset = Math.min(rest, total); const credit = total - offset;
  const separation = (amount: number) => (amount > 0 && sale ? assertSeparation(x, sale.created_by, NO_SELF_REFUND, d.note) : null);
  let exception: string | null = null;
  if (d.settlement === 'remboursement' && credit > 0) { if (!d.refund) throw new HttpError(400, 'Choisissez le mode de remboursement.'); exception = separation(credit); }

  const number = await nextNo(x, 'retour', date);
  const revenueId = await createRevenue(x, { ref: number, date, amount: -total, due_date: date, notes: `Retour client ${number}${sale ? ` sur la vente ${sale.number}` : ' (vente d’origine introuvable)'}` });
  const ret = (await one(c, `INSERT INTO store_returns(club_id,number,return_date,sale_id,customer_id,motive,reason,no_sale_reason,settlement,amount_cents,cogs_cents,offset_cents,revenue_id,validation_note,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [clubId, number, date, sale?.id ?? null, customerId, d.motive, d.reason?.trim() || null, sale ? null : d.no_sale_reason!.trim(), d.settlement, total, cogs, offset, revenueId, d.note?.trim() || null, x.userId]))!;
  for (const l of lines) {
    const decided = l.condition === 'en_attente' ? null : l.condition === 'neuf' ? 'revendable' : l.condition;
    const mv = l.condition === 'neuf' ? await applyMove(x, { variantId: l.variant_id, type: 'retour_client', qty: l.qty, cost: l.cogs, date, reason: `Retour client ${number}${sale ? ` (vente ${sale.number})` : ''}`, doc: { type: 'retour', id: ret.id, ref: number } }) : null;
    await c.query(`INSERT INTO store_return_lines(return_id,sale_line_id,product_id,variant_id,label,qty,amount_cents,cogs_cents,condition,final_state,decided_by,decided_at,decided_on,move_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $10::text IS NULL THEN NULL ELSE now() END,$12,$13)`,
      [ret.id, l.sale_line_id, l.product_id, l.variant_id, l.label, l.qty, l.amount, l.cogs, l.condition, decided, decided ? x.userId : null, decided ? date : null, mv?.id ?? null]);
  }
  if (offset > 0) {
    const r = await compensate(x, { saleRevenueId: sale!.revenue_id, returnRevenueId: revenueId, amount: offset, date, label: `Retour ${number}` });
    await c.query(`INSERT INTO store_sale_payments(club_id,sale_id,kind,method_label,amount_cents,paid_on,return_id,receipt_id,counter_receipt_id,created_by) VALUES ($1,$2,'compensation',$3,$4,$5,$6,$7,$8,$9)`,
      [clubId, sale!.id, `Retour ${number}`, offset, date, ret.id, r.receipt_id, r.counter_receipt_id, x.userId]);
  }
  if (d.settlement === 'remboursement' && credit > 0) await refund(x, { returnId: ret.id, revenueId, creditNoteId: null, methodId: d.refund!.method_id, amount: credit, date, reference: d.refund!.reference });
  let note: any = null;
  if (d.settlement !== 'remboursement' && credit > 0) note = await one(c, 'INSERT INTO store_credit_notes(club_id,number,return_id,customer_id,issued_on,amount_cents,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [clubId, await nextNo(x, 'avoir', date), ret.id, customerId, date, credit, x.userId]);

  let newSale: any = null;
  if (d.settlement === 'echange') {
    const e = d.exchange; if (!e?.lines.length) throw new HttpError(400, 'Choisissez le ou les produits donnés en échange.');
    const net = saleAmounts(e.lines, e.discount_cents ?? 0).net; const used = Math.min(credit, Math.max(0, net));
    if (used + sum(e.payments) > net) throw new HttpError(400, `Le client doit ${madTxt(net - used)} de différence.`);
    newSale = await createSale(x, { sale_date: date, customer_id: customerId, lines: e.lines, discount_cents: e.discount_cents, discount_reason: e.discount_reason, due_date: e.due_date, force_note: e.force_note, notes: `Échange ${number}`,
      payments: [...(note && used > 0 ? [{ credit_note_id: note.id, amount_cents: used }] : []), ...e.payments] });
    await c.query('UPDATE store_returns SET new_sale_id=$2 WHERE id=$1', [ret.id, newSale.id]);
    const left = credit - used;
    if (left > 0 && d.refund) {   // différence rendue au client ; sinon elle reste disponible sous forme d'avoir
      exception = separation(left);
      await refund(x, { returnId: ret.id, revenueId, creditNoteId: note.id, methodId: d.refund.method_id, amount: left, date, reference: d.refund.reference });
      await c.query('UPDATE store_credit_notes SET used_cents=used_cents+$2 WHERE id=$1', [note.id, left]);
    }
  }
  await audit(x.req, 'retour', 'store_returns', ret.id, sale ? { vente: sale.number } : null, { numero: number, motif: d.motive, reglement: d.settlement, valeur: total, impute_sur_reste_du: offset, avoir: note?.number ?? null, echange: newSale?.number ?? null, etats: lines.map((l) => `${l.qty} × ${l.label} : ${l.condition}`), exception }, d.reason ?? d.no_sale_reason ?? null, c as any);
  return { ...ret, credit_note_id: note?.id ?? null, new_sale_id: newSale?.id ?? null };
}

/** Décision après contrôle d'un produit retourné « en attente » : réintégré dans le stock, ou écarté (perte). */
export async function decideReturnLine(x: Ctx, lineId: any, d: { state: 'revendable' | 'defectueux' | 'endommage'; note?: string | null }) {
  const l = await one(x.c, 'SELECT l.*, t.number, t.return_date FROM store_return_lines l JOIN store_returns t ON t.id=l.return_id WHERE l.id=$1 AND t.club_id=$2 FOR UPDATE OF l', [lineId, x.clubId]);
  if (!l) throw new HttpError(404, 'Article introuvable.');
  if (l.final_state) throw new HttpError(409, 'Une décision a déjà été prise pour cet article.');
  await assertPeriodOpen(x.clubId, x.today, x.c as any);
  const mv = d.state === 'revendable' ? await applyMove(x, { variantId: l.variant_id, type: 'reintegration', qty: l.qty, cost: l.cogs_cents, reason: `Retour ${l.number} contrôlé : revendable${d.note ? ` — ${d.note}` : ''}`, doc: { type: 'retour', id: l.return_id, ref: l.number } }) : null;
  await x.c.query('UPDATE store_return_lines SET final_state=$2, decided_by=$3, decided_at=now(), decided_on=$4, decision_note=$5, move_id=$6 WHERE id=$1', [l.id, d.state, x.userId, x.today, d.note?.trim() || null, mv?.id ?? null]);
  await audit(x.req, 'controle_retour', 'store_returns', l.return_id, { article: l.label, quantite: l.qty, etat: 'en_attente' }, { etat: d.state, mouvement: mv?.number ?? null }, d.note ?? null, x.c as any);
  return l.return_id as number;
}

/** Remboursement (total ou partiel) d'un avoir non utilisé. */
export async function refundCreditNote(x: Ctx, id: any, d: { method_id: number; amount_cents?: number | null; reference?: string | null; note?: string | null }) {
  const n = await creditNote(x, Number(id)); const rest = n.amount_cents - n.used_cents;
  if (rest <= 0) throw new HttpError(409, 'Cet avoir est entièrement utilisé.');
  const amount = d.amount_cents ?? rest; if (amount <= 0 || amount > rest) throw new HttpError(400, `Montant remboursable : ${madTxt(rest)} au plus.`);
  await assertPeriodOpen(x.clubId, x.today, x.c as any);
  const sale = n.sale_id ? await one(x.c, 'SELECT created_by FROM store_sales WHERE id=$1', [n.sale_id]) : null;
  const exception = assertSeparation(x, sale?.created_by, NO_SELF_REFUND, d.note) ?? assertSeparation(x, n.return_by, 'la personne qui a émis l’avoir ne peut pas le rembourser', d.note);
  await refund(x, { returnId: n.return_id, revenueId: n.revenue_id, creditNoteId: n.id, methodId: d.method_id, amount, date: x.today, reference: d.reference });
  await x.c.query('UPDATE store_credit_notes SET used_cents=used_cents+$2 WHERE id=$1', [n.id, amount]);
  await audit(x.req, 'remboursement', 'store_credit_notes', n.id, { numero: n.number, disponible: rest }, { rembourse: amount, disponible: rest - amount, exception }, null, x.c as any);
  return n.return_id as number;
}
