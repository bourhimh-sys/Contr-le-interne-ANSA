// Store officiel du club de DÉMONSTRATION — données entièrement fictives, créées uniquement dans le club marqué is_demo.
// Toutes les opérations passent par le moteur du Store (mouvements, recettes, dépenses) : les chiffres restent cohérents entre eux.
import type { Request } from 'express';
import { one as row, tx } from '../db/index.js';
import { effectivePermissions, type Role } from './permissions.js';
import { addDays, todayCasablanca } from './kpi-core.js';
import { all, one, openStore, setupStore, type Ctx } from './store.js';
import { createProduct, saveCustomer } from './store-catalog.js';
import { createInventory, manualMove, saveCounts, submitInventory, validateInventory } from './store-inventories.js';
import { addInvoice, createReception, payExpense, placePo, savePo, saveSupplier, submitPo, validatePo, validateReception } from './store-purchases.js';
import { confirmOrder, createOrder, createReturn, createSale } from './store-sales.js';

interface DemoUser { id: number; role: string; name: string }
const TEXTILE = ['S', 'M', 'L', 'XL'];
// [référence, nom, catégorie, coût, prix, minimum, maximum, tailles ?, stock d'ouverture (par taille), popularité]
const PRODUCTS: [string, string, string, number, number, number, number, boolean, number[], number][] = [
  ['MAI-DOM', 'Maillot domicile', 'Maillots officiels', 150, 250, 30, 120, true, [14, 22, 20, 12], 8],
  ['MAI-EXT', 'Maillot extérieur', 'Maillots officiels', 150, 250, 20, 80, true, [8, 14, 12, 6], 4],
  ['ENT-TS', 'T-shirt d’entraînement', 'Tenues d’entraînement', 60, 110, 15, 70, true, [10, 16, 14, 8], 4],
  ['SUR-OFF', 'Survêtement officiel', 'Survêtements', 260, 420, 8, 40, true, [4, 8, 8, 5], 2],
  ['ECH-OFF', 'Écharpe officielle', 'Écharpes', 35, 80, 20, 100, false, [60], 7],
  ['CAS-OFF', 'Casquette brodée', 'Casquettes', 40, 90, 15, 60, false, [40], 5],
  ['DRA-G', 'Drapeau 100 × 150 cm', 'Drapeaux', 45, 100, 10, 40, false, [24], 3],
  ['POR-CLE', 'Porte-clés métal', 'Produits dérivés', 9, 25, 30, 200, false, [120], 6],
  ['MUG', 'Mug du club', 'Produits dérivés', 28, 60, 10, 60, false, [30], 2],
  ['SAC-SP', 'Sac de sport', 'Accessoires', 110, 190, 6, 30, false, [12], 1],
];
const M = (x: number) => Math.round(x * 100);

export async function seedDemoStore(clubId: number, accounts: { bank: number }, users: Record<string, DemoUser>, rnd: () => number) {
  if (!(await row<any>(`SELECT to_regclass('store_settings') t`))?.t) return;   // schéma antérieur au module Store
  const start = '2026-07-01', today = todayCasablanca(); const end = today < '2027-06-30' ? today : '2027-06-30';
  if (end < addDays(start, 7)) return;                                          // les opérations ne sont jamais datées dans le futur
  const as = (u: DemoUser) => ({ user: { id: u.id, club_id: clubId, role: u.role, full_name: u.name, perms: effectivePermissions(u.role as Role), departments: null }, ip: null }) as unknown as Request;
  await tx(async (c) => {
    await setupStore(c, clubId, users.admin.id, { start_date: start, bank_account_id: accounts.bank });
    const ctx = async (k: string): Promise<Ctx> => openStore(as(users[k]), c);
    const resp = await ctx('responsable_store'), mag = await ctx('magasinier'), sell = await ctx('vendeur'), pres = await ctx('president'), pay = await ctx('finance');
    // l'historique fictif est rejoué jour après jour : chaque opération est enregistrée « à sa date »
    const setDay = (d: string) => { for (const x of [resp, mag, sell, pres]) x.today = d; };
    setDay(start); pay.today = end;
    const cats = new Map((await all(c, 'SELECT id, name FROM store_categories WHERE club_id=$1', [clubId])).map((k) => [k.name, k.id])); const sizes = new Map((await all(c, 'SELECT id, label FROM store_sizes WHERE club_id=$1', [clubId])).map((k) => [k.label, k.id]));
    const methods = new Map((await all(c, 'SELECT id, code FROM store_payment_methods WHERE club_id=$1', [clubId])).map((k) => [k.code, k.id]));

    const sup = await saveSupplier(resp, null, { name: 'Textile Souss (fictif)', legal_name: 'Textile Souss SARL (fictif)', contact_name: 'Contact fictif', phone: '0500000001', email: 'contact@textile.exemple', address: 'Adresse fictive', terms: 'Paiement à 30 jours', lead_days: 14, payment_days: 30 });
    const sup2 = await saveSupplier(resp, null, { name: 'Objets Publicitaires du Sud (fictif)', contact_name: 'Contact fictif', phone: '0500000002', terms: 'Paiement à la commande', lead_days: 7, payment_days: 15 });
    const items: { id: number; price: number; cost: number; weight: number; cat: string; qty: number; label: string }[] = [];
    for (const [sku, name, cat, cost, price, min, max, sized, open, weight] of PRODUCTS) {
      const p = await createProduct(resp, { sku, name, description: 'Produit fictif de démonstration', category_id: cats.get(cat)!, supplier_id: sized ? sup.id : sup2.id, purchase_price_cents: M(cost), sale_price_cents: M(price), min_stock: min, max_stock: max } as any, sized ? TEXTILE.map((s) => ({ size_id: sizes.get(s)! })) : []);
      const vs = await all(c, 'SELECT v.id, z.label FROM store_variants v LEFT JOIN store_sizes z ON z.id=v.size_id WHERE v.product_id=$1 ORDER BY z.sort, v.id', [p.id]);
      vs.forEach((v, i) => items.push({ id: v.id, price: M(price), cost: M(cost), weight: weight * (sized ? [0.6, 1.2, 1, 0.6][i] : 2), cat, qty: open[i], label: `${sku}${v.label ? `-${v.label}` : ''}` }));
    }
    const V = (l: string) => items.find((x) => x.label === l)!;
    const count = async (kind: 'ouverture' | 'physique', label: string, date: string, gaps: Record<number, [number, string]> = {}, scope: any = { all: true }) => {
      const i = await createInventory(mag, { kind, label, inventory_date: date, scope }); const lines = await all(c, 'SELECT variant_id, theoretical_qty FROM store_inventory_lines WHERE inventory_id=$1', [i.id]);
      await saveCounts(mag, i.id, lines.map((l) => ({ variant_id: l.variant_id, counted_qty: kind === 'ouverture' ? items.find((x) => x.id === l.variant_id)!.qty : l.theoretical_qty + (gaps[l.variant_id]?.[0] ?? 0), justification: gaps[l.variant_id]?.[1] ?? null })));
      await submitInventory(mag, i.id, {}); await validateInventory(resp, i.id);
    };
    await count('ouverture', 'Stock d’ouverture (fictif)', start);

    const order = async (supplier: any, date: string, lines: [string, number][], shipping: number, receive: number[] | null, invoice: string | null, expected: string) => {
      const o = await savePo(resp, null, { supplier_id: supplier.id, order_date: date, expected_date: expected, shipping_cents: M(shipping), lines: lines.map(([l, qty]) => ({ variant_id: V(l).id, qty, unit_cost_cents: V(l).cost })) });
      await submitPo(resp, o.id); await validatePo(pres, o.id); await placePo(resp, o.id, date);
      if (receive) {
        const ol = await all(c, 'SELECT id, variant_id FROM store_purchase_order_lines WHERE order_id=$1 ORDER BY id', [o.id]);
        const r = await createReception(mag, o.id, { reception_date: expected, delivery_ref: 'BL fictif', lines: ol.map((l, i) => ({ order_line_id: l.id, qty_received: receive[i] })).filter((l) => l.qty_received > 0) }); await validateReception(mag, r.id);
        ol.forEach((l, i) => { items.find((x) => x.id === l.variant_id)!.qty += receive[i]; });
      }
      if (invoice) {
        const t = await one(c, 'SELECT SUM(qty*unit_cost_cents)::bigint s FROM store_purchase_order_lines WHERE order_id=$1', [o.id]); await addInvoice(resp, o.id, { invoice_no: invoice, invoice_date: expected, due_date: addDays(expected, 30), amount_cents: Number(t.s) + M(shipping) });
        const f = await one(c, 'SELECT id, expense_id FROM store_purchase_invoices WHERE order_id=$1', [o.id]); const d = addDays(expected, 25); if (d <= end) await payExpense(pay, f.expense_id, { payment_date: d, amount_cents: Number(t.s) + M(shipping), account_id: accounts.bank, method: 'Virement' }, ['store_purchase_invoices', f.id]);
      }
    };
    const k1 = await saveCustomer(sell, null, { last_name: 'Client Un (fictif)', first_name: 'Exemple', phone: '0600000001' }), k2 = await saveCustomer(sell, null, { last_name: 'Association Exemple (fictive)', phone: '0600000002', email: 'asso@exemple.ma' });
    const pick = () => { const l = items.filter((x) => x.qty > 0); let n = rnd() * l.reduce((a, x) => a + x.weight, 0); for (const x of l) { n -= x.weight; if (n <= 0) return x; } return l[l.length - 1]; };
    const events = new Map<string, () => Promise<void>>([
      ['2026-08-20', () => order(sup, '2026-08-05', [['MAI-DOM-M', 24], ['MAI-DOM-L', 24], ['MAI-DOM-S', 12], ['ENT-TS-M', 12]], 600, [24, 24, 12, 12], 'FAC-DEMO-01', '2026-08-20')],
      ['2026-10-12', () => order(sup2, '2026-10-02', [['ECH-OFF', 50], ['CAS-OFF', 30], ['POR-CLE', 80]], 250, [50, 30, 80], 'FAC-DEMO-02', '2026-10-12')],
      ['2026-10-31', () => count('physique', 'Inventaire d’octobre (fictif)', '2026-10-31', { [V('ECH-OFF').id]: [-1, 'Écharpe manquante, non retrouvée (fictif)'], [V('MUG').id]: [1, 'Mug oublié en réserve (fictif)'] }, { category_ids: [cats.get('Écharpes'), cats.get('Produits dérivés')] }).then(() => { V('ECH-OFF').qty--; V('MUG').qty++; })],
      ['2026-11-10', async () => { await manualMove(mag, { variant_id: V('DRA-G').id, type: 'don', qty: 2, reason: 'Dotation de l’école de loisirs (fictif)', date: '2026-11-10' }); V('DRA-G').qty -= 2; await manualMove(mag, { variant_id: V('MUG').id, type: 'perte', qty: 1, reason: 'Mug cassé au déballage (fictif)', date: '2026-11-10' }); V('MUG').qty--; }],
      ['2026-12-05', () => order(sup, '2026-11-18', [['MAI-DOM-M', 20], ['MAI-EXT-M', 20], ['SUR-OFF-L', 8]], 450, [20, 12, 0], null, '2026-12-05')],
    ]);
    let n = 0;
    for (let d = addDays(start, 2); d <= end; d = addDays(d, 1)) {
      setDay(d); await events.get(d)?.();
      if (new Date(`${d}T00:00:00Z`).getUTCDay() === 1 || rnd() < 0.45) continue;                        // fermé le lundi, jours sans vente
      for (let t = 1 + Math.floor(rnd() * 2); t > 0; t--) {
        const lines = new Map<number, { variant_id: number; qty: number; unit_price_cents: number }>();
        for (let i = 1 + Math.floor(rnd() * 2.4); i > 0; i--) { const v = pick(); if (!v) break; const l = lines.get(v.id); if (l) l.qty++; else lines.set(v.id, { variant_id: v.id, qty: 1, unit_price_cents: v.price }); v.qty--; }
        if (!lines.size) continue;
        const gross = [...lines.values()].reduce((a, l) => a + l.qty * l.unit_price_cents, 0); const discount = rnd() < 0.12 ? Math.floor((gross * 0.1) / 100) * 100 : 0; const m = rnd(); n++;
        const s = await createSale(n % 4 ? sell : resp, { sale_date: d, customer_id: n % 9 === 0 ? k1.id : null, lines: [...lines.values()], discount_cents: discount, discount_reason: discount ? 'Adhérent (fictif)' : null, payments: [{ method_id: methods.get(m < 0.55 ? 'especes' : m < 0.9 ? 'carte' : 'mobile') ?? methods.get('especes')!, amount_cents: gross - discount }] });
        if (n % 37 === 0) {                                                                              // quelques retours, remis en vente
          const l = await one(c, 'SELECT id, variant_id FROM store_sale_lines WHERE sale_id=$1 ORDER BY id LIMIT 1', [s.id]);
          await createReturn(resp, { return_date: d, sale_id: s.id, motive: 'retour', reason: 'Taille inadaptée (fictif)', settlement: 'remboursement', lines: [{ sale_line_id: l.id, qty: 1, condition: 'neuf' }], refund: { method_id: methods.get('especes')! } } as any); items.find((x) => x.id === l.variant_id)!.qty++;
        }
      }
    }
    // commande fournisseur en attente de validation et commande d'un client à préparer
    if (end >= '2026-09-01') { const o = await savePo(resp, null, { supplier_id: sup2.id, order_date: addDays(end, -2), expected_date: addDays(end, 10), lines: [{ variant_id: V('SAC-SP').id, qty: 12, unit_cost_cents: V('SAC-SP').cost }, { variant_id: V('CAS-OFF').id, qty: 20, unit_cost_cents: V('CAS-OFF').cost }] }); await submitPo(resp, o.id); }
    const v = items.filter((x) => x.qty >= 2).slice(0, 2); if (v.length) { const o = await createOrder(sell, { customer_id: k2.id, order_date: end, expected_date: addDays(end, 5), lines: v.map((x) => ({ variant_id: x.id, qty: 2, unit_price_cents: x.price })) }); await confirmOrder(sell, o.id); }
    // charge propre au Store, distincte de la marge commerciale
    const st = resp.st as any; const chg = await one(c, `SELECT id FROM categories WHERE club_id=$1 AND code='STO_CHG'`, [clubId]);
    if (chg) await c.query(`INSERT INTO expenses(club_id,reference,category_id,department_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,notes,data_origin,created_by) VALUES ($1,'DEP-STORE-01',$2,$3,$4,$5,$5,$4,$4,'Aménagement du stand (fictif)','saisie',$6)`, [clubId, chg.id, st.department_id, '2026-07-10', M(1800), users.finance.id]);
  });
}
