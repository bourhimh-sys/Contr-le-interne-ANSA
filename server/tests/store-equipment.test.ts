// Équipements : une commande fournisseur pour le Store, les équipes et l'école (prix HT, TVA, échéancier, articles offerts, tailles),
// une dépense par destination, versement unique rapproché en une fois, dotations. Données fictives de test.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';
import { orderTotals, scheduleOf } from '../src/lib/store-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store';
type Agent = ReturnType<typeof request.agent>; const A: Record<string, Agent> = {};
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 600)).toBe(status); return r.body; };
const post = async (who: string, path: string, body: any = {}, status = 200) => ok(await A[who].post(S + path).send(body), status);
const get = async (who: string, path: string) => ok(await A[who].get(S + path));
const raw = (who: string, path: string, body: any = {}) => A[who].post(S + path).send(body);
const stock = async (v: number) => (await one<any>('SELECT stock_qty q, stock_value_cents v FROM store_variants WHERE id=$1', [v]))!;
const schoolStock = async () => (await one<any>(`SELECT COALESCE(SUM(school_item_stock(i.id, NULL)),0)::int q, COALESCE(SUM(v.stock_value_cents),0)::bigint v FROM school_items i JOIN store_variants v ON v.id=i.variant_id`))!;
const balanced = async () => { const r = await get('finance', `/reconciliation?from=${start}&to=${addDays(today, 40)}`); expect(r.balanced, JSON.stringify({ purchases: r.purchases, stock: r.stock })).toBe(true); };
const spent = async () => Object.fromEntries((await q<any>(`SELECT c.code, SUM(COALESCE(e.invoiced_cents, e.committed_cents))::bigint s FROM expenses e JOIN categories c ON c.id=e.category_id WHERE e.data_origin='store' AND NOT e.cancelled GROUP BY c.code`)).map((r) => [r.code, r.s]));
let meta: any, bank: number, supplier: number, po: any, team: number; const size: Record<string, number> = {}; const P: Record<string, any> = {}; const players: number[] = [];
/** Variante d'un produit par taille et couleur. */
const V = (p: string, s: string | null, color = '') => P[p].variants.find((v: any) => (v.size ?? null) === s && v.color === color).id as number;

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club Équipements Test', level: 'amateur', admin_email: 'admin@e.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@e.test');
  for (const role of ['president', 'finance', 'responsable_store', 'magasinier', 'vendeur', 'equipements']) { ok(await A.admin.post('/api/users').send({ email: `${role}@e.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@e.test`); }
  bank = (await one<any>(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) SELECT id,'Banque','banque',$1,50000000 FROM clubs RETURNING id`, [start]))!.id;
  await post('admin', '/setup', { start_date: start, bank_account_id: bank }, 201);
  for (const [i, l] of ['3XL', '6 ans', '8 ans', '10 ans', '12 ans', '14 ans', '16 ans', '18 ans'].entries()) await post('responsable_store', '/sizes', { label: l, sort: 10 + i }, 201);
  meta = await get('responsable_store', '/meta'); for (const s of meta.sizes) size[s.label] = s.id;
  team = (await one<any>('SELECT id FROM teams WHERE is_first_team'))!.id;
  for (const n of ['Joueur Un', 'Joueur Deux', 'Joueur Trois']) players.push((await one<any>('INSERT INTO players(club_id,full_name,team_id) SELECT club_id,$1,id FROM teams WHERE id=$2 RETURNING id', [n, team]))!.id);
  supplier = (await post('responsable_store', '/suppliers', { name: 'Équipementier fictif', payment_days: 30 }, 201)).id;
});
afterAll(async () => { await pool.end(); });

describe('Calculs', () => {
  it('HT, TVA et part de chaque destination ; article offert sans coût ; total exact', () => {
    const t = orderTotals([{ destination: 'store', qty: 102, unit_cost_cents: 12500 }, { destination: 'premiere', qty: 37, unit_cost_cents: 23000 }, { destination: 'premiere', qty: 80, unit_cost_cents: 0 }], 20, 0);
    expect(t).toMatchObject({ ht: 2126000, vat: 425200, ttc: 2551200 }); expect(t.parts.map((p) => [p.destination, p.ttc])).toEqual([['premiere', 1021200], ['store', 1530000]]);
    for (const fees of [0, 1, 99, 12345]) for (const rate of [0, 7, 20]) { const x = orderTotals([{ destination: 'store', qty: 3, unit_cost_cents: 3333 }, { destination: 'premiere', qty: 7, unit_cost_cents: 101 }, { destination: 'ecole', qty: 1, unit_cost_cents: 9 }], rate, fees); expect(x.parts.reduce((a, p) => a + p.ttc, 0)).toBe(x.ttc); }
  });
  it('échéancier : les versements soldent les échéances dans l’ordre', () => {
    const terms = [{ label: 'Commande', percent: 50, due_on: 'commande' as const }, { label: 'Livraison', percent: 50, due_on: 'livraison' as const }]; const at = { ordered: '2026-12-01', delivered: null, expected: '2026-12-18', today: '2026-12-10' };
    expect(scheduleOf(terms, 11713200, 0, at).map((t) => [t.amount_cents, t.state])).toEqual([[5856600, 'du'], [5856600, 'a_venir']]);
    expect(scheduleOf(terms, 11713200, 5856600, at).map((t) => t.state)).toEqual(['paye', 'a_venir']);
    expect(scheduleOf(terms, 11713200, 6000000, { ...at, delivered: '2026-12-18', today: '2026-12-20' }).map((t) => [t.rest_cents, t.state])).toEqual([[0, 'paye'], [5713200, 'partiel']]);
    expect(scheduleOf([{ label: 'a', percent: 33.33, due_on: 'commande' }, { label: 'b', percent: 33.33, due_on: 'commande' }, { label: 'c', percent: 33.34, due_on: 'commande' }], 10001, 0, at).reduce((a, t) => a + t.amount_cents, 0)).toBe(10001);
  });
});

describe('Catalogue par destination', () => {
  const cat = (n: string) => meta.categories.find((c: any) => c.name === n).id; const sized = (l: string[], color = '') => l.map((s) => ({ size_id: size[s], color }));
  it('prix de vente obligatoire pour le Store seulement', async () => {
    const mk = async (k: string, d: any) => { P[k] = await post('responsable_store', '/products', { supplier_id: supplier, sale_price_cents: 0, ...d }, 201); };
    expect((await raw('responsable_store', '/products', { name: 'Sans prix', category_id: cat('Maillots officiels'), sale_price_cents: 0 })).body.error).toMatch(/prix de vente/);
    await mk('fan', { name: 'Maillot fan', category_id: cat('Maillots officiels'), sale_price_cents: 25000, purchase_price_cents: 15000, variants: sized(['S', 'M', 'L', 'XL', 'XXL', '3XL'], 'Home') });
    await mk('kit', { name: 'Tenue de match', category_id: cat('Équipements sportifs'), destination: 'premiere', variants: sized(['S', 'M', 'L', 'XL'], 'Home') });
    await mk('gk', { name: 'Tenue gardien', category_id: cat('Équipements sportifs'), destination: 'premiere', variants: sized(['L'], '01') });
    await mk('sj', { name: 'Survêtement joueurs', category_id: cat('Survêtements'), destination: 'premiere', variants: sized(['L'], 'Noir') });
    await mk('se', { name: 'Survêtement jeunes', category_id: cat('Survêtements'), destination: 'premiere', variants: sized(['L'], 'Bleu marine') });
    await mk('ch', { name: 'Chaussettes senior', category_id: cat('Accessoires'), destination: 'premiere', variants: ['Home', '01'].map((color) => ({ size_id: size.L, color })) });
    await mk('te', { name: 'Tenue école', category_id: cat('Équipements sportifs'), destination: 'ecole', school_kind: 'tenue', variants: ['Home', 'Away'].flatMap((c) => sized(['L', '6 ans', '8 ans', '10 ans', '12 ans', '14 ans', '16 ans', '18 ans'], c)) });
    await mk('ce', { name: 'Chaussettes école', category_id: cat('Accessoires'), destination: 'ecole', variants: ['Home', 'Away'].map((color) => ({ size_id: size['10 ans'], color })) });
    await mk('chas', { name: 'Chasuble', category_id: cat('Équipements sportifs'), destination: 'premiere', variants: ['01', '02', '03', '04'].map((color) => ({ color })) });
    expect((await get('responsable_store', '/products?space=ecole')).map((p: any) => p.sku)).toHaveLength(2); expect(P.kit).toMatchObject({ destination: 'premiere', margin_cents: null });
  });
  it('un équipement ne se vend pas et n’apparaît ni en caisse ni dans le stock du Store', async () => {
    expect((await get('vendeur', '/sellable')).every((v: any) => v.sku === P.fan.sku)).toBe(true); expect((await get('responsable_store', '/stock')).map((p: any) => p.sku)).toEqual([P.fan.sku]);
    const m = meta.payment_methods[0].id; const r = await raw('vendeur', '/sales', { lines: [{ variant_id: V('kit', 'L', 'Home'), qty: 1, unit_price_cents: 1 }], payments: [{ method_id: m, amount_cents: 1 }] }); expect(r.status).toBe(409); expect(r.body.error).toMatch(/pas destiné à la vente/);
  });
});

const L = (v: number, qty: number, mad: number) => ({ variant_id: v, qty, unit_cost_cents: mad * 100 });
const terms = [{ label: '50 % à la commande', percent: 50, due_on: 'commande' }, { label: '50 % à la livraison', percent: 50, due_on: 'livraison' }];
describe('Commande commune au Store, aux équipes et à l’école', () => {
  const body = () => ({
    supplier_id: supplier, order_date: addDays(today, -20), expected_date: addDays(today, -1), vat_rate: 20, terms,
    lines: [L(V('kit', 'L', 'Home'), 37, 230), L(V('gk', 'L', '01'), 7, 230), L(V('sj', 'L', 'Noir'), 35, 300), L(V('se', 'L', 'Bleu marine'), 25, 300), ...['S', 'M', 'L', 'XL', 'XXL', '3XL'].map((s) => L(V('fan', s, 'Home'), 17, 125)),
      ...['Home', 'Away'].flatMap((c) => [L(V('te', 'L', c), 20, 100), ...['6 ans', '8 ans', '10 ans', '12 ans', '14 ans', '16 ans', '18 ans'].map((s) => L(V('te', s, c), 30, 100))]),
      L(V('ch', 'L', 'Home'), 37, 35), L(V('ch', 'L', '01'), 7, 35), L(V('ce', '10 ans', 'Home'), 230, 20), L(V('ce', '10 ans', 'Away'), 230, 20), ...['01', '02', '03', '04'].map((c) => ({ ...L(V('chas', null, c), 20, 0), expected_date: addDays(today, 10) }))],
  });
  it('école non initialisée, échéancier incomplet : refus explicites', async () => {
    const r = await raw('responsable_store', '/purchase-orders', body()); expect(r.status).toBe(409); expect(r.body.error).toMatch(/école de loisirs/);
    ok(await A.admin.post('/api/school/setup').send({ start_date: start }));
    expect((await raw('responsable_store', '/purchase-orders', { ...body(), terms: [terms[0]] })).body.error).toMatch(/100 %/);
  });
  it('montants identiques au bon du fournisseur : 97 610 HT, 117 132 TTC, deux versements de 58 566', async () => {
    po = await post('responsable_store', '/purchase-orders', { ...body(), submit: true }, 201);
    expect(po).toMatchObject({ ht_cents: 9761000, vat_cents: 1952200, total_cents: 11713200, status: 'en_attente', vat_rate: 20 }); expect(po.terms.map((t: any) => t.amount_cents)).toEqual([5856600, 5856600]);
    expect(Object.fromEntries(po.parts.map((p: any) => [p.destination, p.ht]))).toEqual({ store: 1275000, premiere: 2966000, ecole: 5520000 });
    await post('president', `/purchase-orders/${po.id}/validate`); po = await post('responsable_store', `/purchase-orders/${po.id}/order`, { date: addDays(today, -20) });
    expect(await spent()).toEqual({ STO_ACH: 1530000, EQU: 3559200, ECO_MAT: 6624000 }); expect(po.to_pay_cents).toBe(5856600);
    expect((await get('finance', '/dashboard')).todo.to_pay).toBe(1);
    const pdf = await A.responsable_store.get(`${S}/purchase-orders/${po.id}/pdf`); expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toBe('application/pdf');
  });
  it('tailles réparties après la commande : total et montant inchangés', async () => {
    const sizes = (s: number, m: number, l: number, xl: number) => ({ lines: [['S', s], ['M', m], ['L', l], ['XL', xl]].map(([k, qty]) => ({ variant_id: V('kit', k as string, 'Home'), qty })) });
    expect((await raw('responsable_store', `/purchase-orders/${po.id}/sizes`, sizes(5, 12, 12, 9))).body.error).toMatch(/38 pièce\(s\) réparties pour 37/);
    po = await post('responsable_store', `/purchase-orders/${po.id}/sizes`, sizes(5, 12, 12, 8)); expect(po.total_cents).toBe(11713200); expect(po.lines.filter((l: any) => l.sku === P.kit.sku).map((l: any) => [l.size, l.qty]).sort()).toEqual([['L', 12], ['M', 12], ['S', 5], ['XL', 8]]);
    expect((await raw('responsable_store', `/purchase-orders/${po.id}/sizes`, { lines: [{ variant_id: V('fan', 'S', 'Home'), qty: 17 }] })).status).toBe(200);
  });
  it('premier versement : une seule opération de trésorerie, répartie entre trois dépenses, rapprochée en une fois', async () => {
    expect((await raw('finance', `/purchase-orders/${po.id}/payments`, { amount_cents: 11713201, account_id: bank })).status).toBe(400);
    po = await post('finance', `/purchase-orders/${po.id}/payments`, { payment_date: addDays(today, -19), amount_cents: 5856600, account_id: bank, method: 'Virement' });
    expect(po.terms.map((t: any) => t.state)).toEqual(['paye', 'a_venir']); expect(po.to_pay_cents).toBe(0); expect(po.payments_made).toHaveLength(1); expect(po.payments_made[0].amount_cents).toBe(5856600);
    expect((await q<any>('SELECT amount_cents a FROM expense_payments ORDER BY a')).map((p) => p.a)).toEqual([765000, 1779600, 3312000]);
    const open = ok(await A.finance.get(`/api/reconciliation?account_id=${bank}`)).payments; expect(open).toHaveLength(1); expect(open[0]).toMatchObject({ amount_cents: 5856600, id: po.payments_made[0].id });
    const member = (await one<any>('SELECT id FROM expense_payments WHERE group_id<>id LIMIT 1'))!.id; expect((await A.finance.delete(`/api/payments/${member}`).send({ reason: 'essai essai' })).body.error).toMatch(/versement réparti/); expect((await A.finance.delete(`/api/deletion/expense_payments/${member}`).send({ reason: 'essai essai' })).status).toBe(409);
    const mv = ok(await A.finance.post('/api/movements').send({ account_id: bank, mv_date: addDays(today, -18), label: 'VIR EQUIPEMENTIER', amount_cents: -5856600 }), 201);
    expect(ok(await A.finance.get(`/api/reconciliation?account_id=${bank}`)).suggestions).toHaveLength(1); expect((await A.finance.post(`/api/movements/${mv.id}/reconcile`).send({ payment_id: member })).status).toBe(404);
    ok(await A.finance.post(`/api/movements/${mv.id}/reconcile`).send({ payment_id: open[0].id })); expect(ok(await A.finance.get(`/api/reconciliation?account_id=${bank}`)).payments).toEqual([]);
    expect((await raw('finance', `/supplier-payments/${member}/cancel`, { reason: 'Erreur de saisie' })).status).toBe(403); expect((await raw('admin', `/supplier-payments/${member}/cancel`, { reason: 'Erreur de saisie' })).body.error).toMatch(/rapproché/);   // dépenses validées : correction par l'administrateur
    ok(await A.finance.post(`/api/movements/${mv.id}/unreconcile`).send({}));
    await post('admin', `/supplier-payments/${member}/cancel`, { reason: 'Erreur de saisie' }); expect(await q('SELECT 1 FROM expense_payments')).toEqual([]);
    po = await post('finance', `/purchase-orders/${po.id}/payments`, { payment_date: addDays(today, -19), amount_cents: 5856600, account_id: bank });
  });
  it('délai par ligne : la commande est en retard, pas les chasubles attendues plus tard', async () => {
    const row = (await get('responsable_store', '/purchase-orders')).rows[0]; expect(row).toMatchObject({ late: true, expected_date: addDays(today, -1) }); expect((await get('responsable_store', '/alerts')).filter((a: any) => a.type === 'commande')).toHaveLength(1);
  });
  it('réception : chaque article entre dans le bon stock, au coût TTC ; le magasinier ne voit aucun montant', async () => {
    const o = await get('magasinier', `/purchase-orders/${po.id}`); for (const k of ['total_cents', 'ht_cents', 'vat_cents', 'terms', 'parts', 'payments_made', 'to_pay_cents']) expect(o).not.toHaveProperty(k);
    const all = o.lines.map((l: any) => ({ order_line_id: l.id, qty_received: l.qty, sku: l.sku })); const now = all.filter((l: any) => l.sku !== P.chas.sku);
    const half = now.map((l: any) => ({ order_line_id: l.order_line_id, qty_received: Math.ceil(l.qty_received / 2) })).filter((l: any) => l.qty_received);
    const r1 = await post('magasinier', `/purchase-orders/${po.id}/receptions`, { lines: half, reception_date: addDays(today, -1) }, 201); expect(await schoolStock()).toMatchObject({ q: 0 }); await post('magasinier', `/receptions/${r1.id}/validate`);
    const left = (await get('magasinier', `/purchase-orders/${po.id}`)).lines.filter((l: any) => l.left > 0 && l.sku !== P.chas.sku).map((l: any) => ({ order_line_id: l.id, qty_received: l.left }));
    const r2 = await post('magasinier', `/purchase-orders/${po.id}/receptions`, { lines: left }, 201); await post('magasinier', `/receptions/${r2.id}/validate`);
    expect(await stock(V('fan', 'S', 'Home'))).toEqual({ q: 17, v: 17 * 15000 }); expect(await stock(V('kit', 'M', 'Home'))).toEqual({ q: 12, v: 12 * 27600 }); expect(await schoolStock()).toEqual({ q: 920, v: 6624000 });
    expect((await one<any>('SELECT COUNT(*)::int n, COUNT(DISTINCT variant_id)::int v FROM school_items'))!).toEqual({ n: 18, v: 18 }); expect((await one<any>(`SELECT COUNT(*)::int n FROM school_items WHERE kind='tenue'`))!.n).toBe(16);
    expect((await get('responsable_store', `/products/${P.te.id}`))).toMatchObject({ qty: 460, stock_value_cents: 460 * 12000 });
    const cost = (await one<any>(`SELECT SUM(cost_cents)::bigint s FROM store_reception_lines`))!.s; expect(cost).toBe(11713200);
    po = await get('responsable_store', `/purchase-orders/${po.id}`); expect(po.status).toBe('partielle'); expect(po.expected_date).toBe(addDays(today, 10)); expect((await get('responsable_store', '/alerts')).filter((a: any) => a.type === 'commande')).toEqual([]);
  });
  it('facture et second versement : trois dépenses soldées ; articles offerts reçus à coût nul', async () => {
    const wrong = { invoice_no: 'F-1', invoice_date: today, amount_cents: 11713200, final: true, split: { store: 1, premiere: 2, ecole: 3 } }; expect((await raw('responsable_store', `/purchase-orders/${po.id}/invoices`, wrong)).body.error).toMatch(/répartition/);
    po = await post('responsable_store', `/purchase-orders/${po.id}/invoices`, { ...wrong, split: null }); expect(po.invoices[0].parts.map((p: any) => p.amount_cents).sort()).toEqual([1530000, 3559200, 6624000]); expect(po.invoices[0].rest_cents).toBe(5856600);
    const l = po.lines.filter((x: any) => x.left > 0).map((x: any) => ({ order_line_id: x.id, qty_received: x.left })); expect(l).toHaveLength(4); const r = await post('magasinier', `/purchase-orders/${po.id}/receptions`, { lines: l }, 201); await post('magasinier', `/receptions/${r.id}/validate`);
    expect(await stock(V('chas', null, '01'))).toEqual({ q: 20, v: 0 }); po = await get('responsable_store', `/purchase-orders/${po.id}`); expect(po).toMatchObject({ status: 'receptionnee', to_pay_cents: 5856600 });
    po = await post('finance', `/purchase-orders/${po.id}/payments`, { amount_cents: 5856600, account_id: bank }); expect(po).toMatchObject({ paid_cents: 11713200, to_pay_cents: 0 }); expect(po.invoices[0].rest_cents).toBe(0); expect(po.terms.every((t: any) => t.state === 'paye')).toBe(true);
    expect((await one<any>(`SELECT COUNT(*)::int n FROM expenses e WHERE e.data_origin='store' AND NOT e.cancelled AND e.invoiced_cents=(SELECT SUM(amount_cents) FROM expense_payments WHERE expense_id=e.id)`))!.n).toBe(3); await balanced();
  });
  it('résultat et stock du Store : seuls les articles à vendre comptent', async () => {
    const d = await get('finance', `/dashboard?period=custom&from=${start}&to=${today}`); expect(d.stock.units).toBe(102); expect(d.stock_value_cents).toBe(1530000); expect(d.stock.references).toBe(1);
    const p = await get('finance', `/profitability?period=custom&from=${start}&to=${today}`); expect(p.pnl.purchases).toEqual({ received_cents: 1530000, invoiced_cents: 1530000 }); expect(p.pnl.variances).toEqual([]); expect((await get('finance', '/summary')).stock_units).toBe(102);
  });
});

describe('Dotations', () => {
  let i: any;
  it('remise à toute une équipe en une fois : tout ou rien, sortie de stock au coût', async () => {
    const give = (sizes: string[], extra: any = {}) => ({ date: today, ...extra, beneficiaries: players.map((id, k) => ({ kind: 'joueur', player_id: id, lines: [{ variant_id: V('kit', sizes[k], 'Home'), qty: 2 }, { variant_id: V('chas', null, '01'), qty: 1 }] })) });
    for (const who of ['vendeur', 'finance']) expect((await raw(who, '/issues', give(['M', 'M', 'L']))).status).toBe(403);
    const over = await raw('magasinier', '/issues', { beneficiaries: players.map((id) => ({ kind: 'joueur', player_id: id, lines: [{ variant_id: V('kit', 'S', 'Home'), qty: 2 }] })) }); expect(over.status).toBe(409); expect(over.body.error).toMatch(/5 disponible\(s\), 6 demandé/); expect((await stock(V('kit', 'S', 'Home'))).q).toBe(5); expect(await q('SELECT 1 FROM store_issues')).toEqual([]);
    const two = await Promise.all([1, 2].map(() => raw('magasinier', '/issues', give(['M', 'M', 'L'], { client_ref: 'dotation-equipe-1' })))); expect(two.map((r) => r.status)).toEqual([201, 201]); expect(two.map((r) => r.body.created).sort()).toEqual([0, 3]);
    expect((await stock(V('kit', 'M', 'Home'))).q).toBe(8); const list = await get('magasinier', '/issues'); expect(list.total).toBe(3); expect(list.rows[0]).not.toHaveProperty('cost_cents');
    i = await get('responsable_store', `/issues/${list.rows[2].id}`); expect(i).toMatchObject({ kind: 'joueur', units: 3, held: 3, team: 'Équipe première', cost_cents: 55200 });
    expect((await get('magasinier', `/equipment/squad?team=${team}`)).map((p: any) => p.held.length)).toEqual([2, 2, 2]);
  });
  it('un article du Store ou de l’école ne se remet pas ici', async () => {
    const b = (v: number) => ({ beneficiaries: [{ kind: 'staff', name: 'Entraîneur fictif', lines: [{ variant_id: v, qty: 1 }] }] }); expect((await raw('magasinier', '/issues', b(V('fan', 'S', 'Home')))).body.error).toMatch(/Store des fans/); expect((await raw('magasinier', '/issues', { beneficiaries: [{ kind: 'joueur', player_id: players[0], lines: [{ variant_id: V('te', 'L', 'Home'), qty: 1 }] }] })).body.error).toMatch(/École de loisir/);
    await post('equipements', '/issues', b(V('sj', 'L', 'Noir')), 201);
  });
  it('restitution : réutilisable revient en stock à son coût, perdu reste tracé', async () => {
    const kit = i.lines.find((l: any) => l.sku === P.kit.sku); expect((await raw('magasinier', `/issues/${i.id}/returns`, { lines: [{ line_id: kit.id, qty: 3, condition: 'perdu' }] })).status).toBe(409);
    const before = await stock(kit.variant_id); const r = await post('responsable_store', `/issues/${i.id}/returns`, { lines: [{ line_id: kit.id, qty: 1, condition: 'reutilisable' }, { line_id: kit.id, qty: 1, condition: 'perdu' }] }); const after = await stock(kit.variant_id);
    expect([after.q - before.q, after.v - before.v]).toEqual([1, 27600]); expect(r).toMatchObject({ held: 1, returned: 2, lost: 1 });
    const h = await get('responsable_store', '/equipment/holders'); expect(h.find((x: any) => x.player_id === i.player_id)).toMatchObject({ units: 1, lost: 1 }); expect(h).toHaveLength(4);
  });
  it('sans effet sur le résultat du Store ; registre cohérent ; bon de remise et rapport', async () => {
    const p = await get('finance', `/profitability?period=custom&from=${start}&to=${today}`); expect([p.pnl.commercial_cents, p.pnl.losses_cents, p.pnl.gifts_cents]).toEqual([0, 0, 0]); await balanced();
    const pdf = await A.magasinier.get(`${S}/issues/${i.id}/pdf`); expect(pdf.headers['content-type']).toBe('application/pdf');
    const rep = await get('responsable_store', `/reports/equipements?period=custom&from=${start}&to=${today}`); expect(rep.sections[1].rows).toHaveLength(7); for (const f of ['pdf', 'xlsx']) expect((await A.responsable_store.get(`${S}/reports/equipements?format=${f}`)).status).toBe(200);
  });
  it('historique protégé ; changer l’espace principal d’un produit ne déplace aucune unité', async () => {
    await expect(pool.query('DELETE FROM store_issue_lines')).rejects.toThrow(/Historique du Store/);
    const r = await A.responsable_store.put(`${S}/products/${P.kit.id}`).send({ name: 'Tenue de match', category_id: P.kit.category_id, sale_price_cents: 10000, destination: 'store' }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sum = (sp: string) => r.body.variants.filter((v: any) => v.space === sp).reduce((a: number, v: any) => a + v.qty, 0); expect(sum('store')).toBe(0); expect(sum('premiere')).toBe(P.kit.variants.length ? 32 : 0); expect((await A.responsable_store.put(`${S}/products/${P.kit.id}`).send({ name: 'Tenue de match', category_id: P.kit.category_id, sale_price_cents: 0, destination: 'premiere' })).status).toBe(200);
  });
});

describe('Cas particuliers', () => {
  const small = async (extra: any = {}) => { let o = await post('responsable_store', '/purchase-orders', { supplier_id: supplier, vat_rate: 20, lines: [L(V('fan', 'S', 'Home'), 10, 125), L(V('kit', 'S', 'Home'), 10, 230)], submit: true, ...extra }, 201); await post('president', `/purchase-orders/${o.id}/validate`); return post('responsable_store', `/purchase-orders/${o.id}/order`); };
  it('factures partielles avec répartition choisie, annulation, puis solde', async () => {
    let o = await small(); expect(o.total_cents).toBe(426000); o = await post('responsable_store', `/purchase-orders/${o.id}/invoices`, { invoice_no: 'P-1', invoice_date: today, amount_cents: 150000, split: { store: 150000 } }); expect(o.to_invoice_cents).toBe(276000);
    o = await post('responsable_store', `/purchase-orders/${o.id}/invoices`, { invoice_no: 'P-2', invoice_date: today, amount_cents: 100000 }); expect(o.to_invoice_cents).toBe(176000); const f = o.invoices.find((x: any) => x.invoice_no === 'P-2');
    await post('responsable_store', `/purchase-invoices/${f.id}/cancel`, { reason: 'Facture en double' }); o = await get('responsable_store', `/purchase-orders/${o.id}`); expect(o.to_invoice_cents).toBe(276000); await balanced();
    o = await post('responsable_store', `/purchase-orders/${o.id}/invoices`, { invoice_no: 'P-3', invoice_date: today, amount_cents: 276000, final: true }); expect(o).toMatchObject({ to_invoice_cents: null, invoiced_cents: 426000 }); await balanced();
  });
  it('commande soldée ou annulée : chaque engagement est ramené à ce qui est reçu', async () => {
    let o = await small(); const fan = o.lines.find((l: any) => l.sku === P.fan.sku); const r = await post('magasinier', `/purchase-orders/${o.id}/receptions`, { lines: [{ order_line_id: fan.id, qty_received: 4 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`);
    o = await post('responsable_store', `/purchase-orders/${o.id}/close`, { reason: 'Reliquat abandonné' }); expect(o.to_invoice_cents).toBe(60000); let c = await small(); c = await post('responsable_store', `/purchase-orders/${c.id}/cancel`, { reason: 'Commande abandonnée' }); expect(c).toMatchObject({ status: 'annulee', to_invoice_cents: null }); await balanced();
  });
  it('annulation d’une réception école : refusée si des articles ont déjà été remis', async () => {
    let o = await post('responsable_store', '/purchase-orders', { supplier_id: supplier, lines: [L(V('ce', '10 ans', 'Home'), 5, 24)], submit: true }, 201); await post('president', `/purchase-orders/${o.id}/validate`); await post('responsable_store', `/purchase-orders/${o.id}/order`);
    const before = (await schoolStock()).q; const r = await post('magasinier', `/purchase-orders/${o.id}/receptions`, { lines: [{ order_line_id: o.lines[0].id, qty_received: 5 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`); expect((await schoolStock()).q).toBe(before + 5);
    await post('responsable_store', `/receptions/${r.id}/cancel`, { reason: 'Livraison erronée' }); expect((await schoolStock()).q).toBe(before);
    o = await get('responsable_store', `/purchase-orders/${o.id}`); expect(o.status).toBe('commandee');
  });
  it('suppression complète du club de test possible (réinitialisation du club de démonstration)', async () => {
    const c = await pool.connect(); try { await c.query('BEGIN'); await c.query('SET CONSTRAINTS ALL DEFERRED'); await c.query('DELETE FROM clubs'); expect((await c.query('SELECT COUNT(*)::int n FROM store_issues')).rows[0].n).toBe(0); await c.query('SET CONSTRAINTS ALL IMMEDIATE'); } finally { await c.query('ROLLBACK'); c.release(); }
  });
});
