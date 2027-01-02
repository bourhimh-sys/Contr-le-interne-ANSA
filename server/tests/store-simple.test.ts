// Store simplifié : entrée, vente, correction, ajustement et consultation, avec leurs effets sur le stock et les finances.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store/simple'; const ago = (n: number) => addDays(today, -n);
type Agent = ReturnType<typeof request.agent>; const A: Record<string, Agent> = {};
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 700)).toBe(status); return r.body; };
const post = async (who: string, path: string, body: any = {}, status = 200) => ok(await A[who].post(S + path).send(body), status); const get = async (who: string, path: string) => ok(await A[who].get(S + path));
const raw = (who: string, path: string, body: any = {}) => A[who].post(S + path).send(body); const put = (who: string, path: string, body: any) => A[who].put(S + path).send(body);
const R = 'responsable_store'; const P: Record<string, number> = {}; let cash: number, bank: number, bankAcc: number;
const item = async (p: string, label: string, space = 'store') => (await get(R, '/stock')).find((x: any) => x.product_id === P[p] && x.space === space)?.variants.find((v: any) => v.label === label); const qty = async (p: string, label: string, space = 'store') => (await item(p, label, space))?.qty ?? null;
const supply = (x: any) => ({ date: today, space: 'store', ...x }); const sell = (lines: any[], x: any = {}) => ({ method_id: cash, lines, ...x });
const expenses = () => q<any>(`SELECT COALESCE(t.name,'') supplier, e.invoiced_cents, e.invoice_date, d.name dep, e.cancelled, COALESCE((SELECT SUM(amount_cents) FROM expense_payments WHERE expense_id=e.id),0)::bigint paid FROM expenses e LEFT JOIN third_parties t ON t.id=e.third_party_id LEFT JOIN departments d ON d.id=e.department_id WHERE e.data_origin='store' AND NOT e.cancelled ORDER BY e.id`);
const coherent = async () => { expect(await q('SELECT v.id FROM store_variants v LEFT JOIN store_moves m ON m.variant_id=v.id GROUP BY v.id HAVING v.stock_qty<>COALESCE(SUM(m.qty),0) OR v.stock_value_cents<>COALESCE(SUM(m.value_cents),0) OR v.stock_qty<0 OR v.stock_value_cents<0')).toEqual([]); const r = ok(await A.finance.get(`/api/store/reconciliation?period=custom&from=${ago(400)}&to=${today}`)); expect(r.balanced).toBe(true); };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club Simple', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@x.test');
  for (const role of ['president', 'finance', R, 'magasinier', 'vendeur']) { ok(await A.admin.post('/api/users').send({ email: `${role}@x.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@x.test`); }
  bankAcc = (await one<any>(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) SELECT id,'Banque','banque',$1,50000000 FROM clubs RETURNING id`, [start]))!.id;
  ok(await A.admin.post('/api/school/setup').send({ start_date: start })); ok(await A.admin.post('/api/store/setup').send({ start_date: start, bank_account_id: bankAcc }), 201); const m = ok(await A[R].get('/api/store/meta')); cash = m.payment_methods.find((x: any) => x.code === 'especes').id; bank = m.payment_methods.find((x: any) => x.code === 'virement').id;
});
afterAll(async () => { await pool.end(); });

describe('Produits', () => {
  it('création libre : catégorie, tailles et couleurs nouvelles, un stock par combinaison', async () => {
    P.maillot = (await post(R, '/products', { name: 'Maillot domicile', category: 'Maillots 2027', space: 'store', purchase_price_cents: 10000, sale_price_cents: 20000, min_stock: 5, variants: [{ size: 'M', color: 'Jaune', qty: 3 }, { size: '4XL', color: 'Jaune' }] }, 201)).id; P.ballon = (await post(R, '/products', { name: 'Ballon', category: 'Matériel', space: 'premiere' }, 201)).id;
    expect(await qty('maillot', 'M · Jaune')).toBe(3); expect(await qty('maillot', '4XL · Jaune')).toBe(0); expect(await one(`SELECT type, qty, value_cents FROM store_moves`)).toEqual({ type: 'ouverture', qty: 3, value_cents: 30000 });
  });
  it('pas de doublon, prix de vente exigé au Store, droits respectés', async () => {
    const r = await raw(R, '/products', { name: ' MAILLOT  doMicile ', category: 'x1', space: 'store', sale_price_cents: 1 }); expect(r.status).toBe(409); expect(r.body.details).toMatchObject({ code: 'produit_existant', product_id: P.maillot }); expect((await raw(R, '/products', { name: 'Écharpe', category: 'Textile', space: 'store' })).status).toBe(400); expect((await raw('vendeur', '/products', { name: 'Écharpe', category: 'Textile', space: 'premiere' })).status).toBe(403);
    expect((await q(`SELECT name FROM store_categories WHERE name IN ('x1','Textile')`))).toEqual([]);
  });
  it('modification : même identifiant, historique conservé ; nouvelle taille ajoutée', async () => {
    ok(await put(R, `/products/${P.maillot}`, { name: 'Maillot officiel', category: 'maillots 2027', space: 'store', purchase_price_cents: 10000, sale_price_cents: 25000, min_stock: 5 })); const p = (await get('vendeur', '/stock')).find((x: any) => x.product_id === P.maillot); expect(p).toMatchObject({ name: 'Maillot officiel', price_cents: 25000, qty: 3, category: 'Maillots 2027' }); expect(JSON.stringify(p)).not.toMatch(/cost|value_cents|purchase/);
    await post(R, `/products/${P.maillot}/articles`, { size: 'Taille unique', space: 'store' }, 201); expect(await qty('maillot', 'Taille unique')).toBe(0);
  });
});

describe('Approvisionnements', () => {
  let a: any; const body = async () => supply({ supplier: 'Textile Agadir', reference: 'F-1', lines: [{ product_id: P.maillot, size: 'M', color: 'jaune', qty: 10, unit_cost_cents: 11000 }, { product_id: P.maillot, size: 'L', color: 'Jaune', qty: 5, unit_cost_cents: 12000 }] });
  it('plusieurs articles en une étape : total calculé, stock et dépense mis à jour par la même personne', async () => {
    a = await post(R, '/supplies', { ...(await body()), client_ref: 'cle-appro-0001' }, 201); expect(a).toMatchObject({ total_cents: 170000, units: 15, supplier: 'Textile Agadir', reference: 'F-1', status: 'validee', paid: false }); expect(await qty('maillot', 'M · Jaune')).toBe(13); expect(await qty('maillot', 'L · Jaune')).toBe(5);
    expect(await expenses()).toEqual([{ supplier: 'Textile Agadir', invoiced_cents: 170000, invoice_date: today, dep: 'Store officiel', cancelled: false, paid: 0 }]); expect((await post(R, '/supplies', { ...(await body()), client_ref: 'cle-appro-0001' }, 201)).id).toBe(a.id); expect(await qty('maillot', 'M · Jaune')).toBe(13);
  });
  it('doublons et erreurs : même facture refusée, même contenu signalé, taille à préciser', async () => {
    expect((await raw(R, '/supplies', await body())).status).toBe(409); const b = { ...(await body()), reference: null }; const r = await raw(R, '/supplies', b); expect(r.body.details.code).toBe('doublon_probable'); expect(r.body.error).toContain(a.number); const r2 = await raw(R, '/supplies', supply({ lines: [{ product_id: P.maillot, qty: 1, unit_cost_cents: 1 }] })); expect(r2.status).toBe(400); expect(r2.body.error).toMatch(/Précisez la taille/); for (const who of ['vendeur', 'magasinier', 'finance']) expect((await raw(who, '/supplies', b)).status).toBe(403); expect((await raw(R, '/supplies', { ...b, date: addDays(today, 1) })).status).toBe(400);
  });
  it('fournisseur et référence facultatifs ; espace et centre de coût ; payé aussitôt', async () => {
    const s = await post('admin', '/supplies', supply({ space: 'premiere', account_id: bankAcc, lines: [{ product_id: P.ballon, qty: 4, unit_cost_cents: 20000 }] }), 201); expect(s).toMatchObject({ supplier: null, reference: null, paid: true, spaces: ['premiere'] }); expect((await expenses())[1]).toMatchObject({ invoiced_cents: 80000, dep: 'Équipe première', paid: 80000 }); expect(await qty('ballon', '', 'premiere')).toBe(4); expect((await raw(R, '/supplies', supply({ account_id: bankAcc, space: 'premiere', lines: [{ product_id: P.ballon, qty: 1, unit_cost_cents: 1 }] }))).status).toBe(403); expect(await qty('ballon', '', 'premiere')).toBe(4);
  });
  it('modification : seules les lignes changées bougent, la dépense suit, avant et après au journal', async () => {
    const m = await item('maillot', 'M · Jaune'), l = await item('maillot', 'L · Jaune'); expect((await put(R, `/supplies/${a.id}`, { ...(await body()) })).status).toBe(400);
    const u = ok(await put(R, `/supplies/${a.id}`, supply({ supplier: 'Textile Agadir', reference: 'F-1', notes: 'Recompté', reason: 'Erreur de comptage', lines: [{ variant_id: m.variant_id, qty: 8, unit_cost_cents: 11000 }, { variant_id: l.variant_id, qty: 5, unit_cost_cents: 12000 }, { product_id: P.maillot, size: '4XL', color: 'Jaune', qty: 2, unit_cost_cents: 13000 }] }))); expect(u).toMatchObject({ id: a.id, number: a.number, total_cents: 174000, edits: 1 }); expect([await qty('maillot', 'M · Jaune'), await qty('maillot', 'L · Jaune'), await qty('maillot', '4XL · Jaune')]).toEqual([11, 5, 2]);
    expect((await q('SELECT 1 FROM store_moves WHERE variant_id=$1', [l.variant_id]))).toHaveLength(1); expect((await expenses()).find((e) => e.supplier === 'Textile Agadir')!.invoiced_cents).toBe(174000); const d = await get('finance', `/supplies/${a.id}`); const j = d.journal.find((x: any) => x.action === 'update'); expect(j).toMatchObject({ reason: 'Erreur de comptage', user_label: expect.stringMatching(/responsable_store/) }); expect(j.details.find((x: any) => x.key === 'articles').before).toMatch(/10 × Maillot officiel/); await coherent();
  });
  it('après des ventes : prix corrigé sur le stock restant, réduction impossible sous les sorties, paiement suivi', async () => {
    P.casq = (await post(R, '/products', { name: 'Casquette', category: 'Accessoires', space: 'store', sale_price_cents: 9000 }, 201)).id; const s = await post('admin', '/supplies', supply({ account_id: bankAcc, lines: [{ product_id: P.casq, qty: 10, unit_cost_cents: 50000 }] }), 201); const v = (await item('casq', '')).variant_id; await post('vendeur', '/sales', sell([{ variant_id: v, qty: 7, unit_price_cents: 9000 }]), 201);
    const bad = await put('admin', `/supplies/${s.id}`, supply({ reason: 'Quantité fausse', lines: [{ variant_id: v, qty: 6, unit_cost_cents: 50000 }] })); expect(bad.status).toBe(409); expect(bad.body.error).toMatch(/déjà sorties/); expect((await put(R, `/supplies/${s.id}`, supply({ reason: 'Prix mal saisi', lines: [{ variant_id: v, qty: 10, unit_cost_cents: 5000 }] }))).status).toBe(403);
    const u = ok(await put('admin', `/supplies/${s.id}`, supply({ reason: 'Prix mal saisi', lines: [{ variant_id: v, qty: 10, unit_cost_cents: 5000 }] }))); expect(u).toMatchObject({ total_cents: 50000, paid: true }); expect(await one('SELECT stock_qty, stock_value_cents FROM store_variants WHERE id=$1', [v])).toEqual({ stock_qty: 3, stock_value_cents: 15000 });
    const i = await get('admin', `/supplies/${s.id}/impact`); expect(i).toMatchObject({ possible: false, paid_cents: 50000, lines: [{ qty: 10, stock: 3, after: -7 }] }); expect((await raw('admin', `/supplies/${s.id}/cancel`, { reason: 'Essai de suppression' })).status).toBe(409); await coherent();
  });
  it('suppression : conséquences vérifiées, stock, dépense et paiement repris, trace conservée', async () => {
    const before = await expenses(); const s = await post('admin', '/supplies', supply({ space: 'jeunes', account_id: bankAcc, lines: [{ product_id: P.ballon, qty: 6, unit_cost_cents: 7000 }] }), 201); expect(await qty('ballon', '', 'jeunes')).toBe(6); expect((await raw('admin', `/supplies/${s.id}/cancel`, {})).status).toBe(400); const c = await post('admin', `/supplies/${s.id}/cancel`, { reason: 'Saisi par erreur' }); expect(c.status).toBe('annulee'); expect(await qty('ballon', '', 'jeunes')).toBe(0); expect(await expenses()).toEqual(before); const l = await get(R, '/supplies'); expect(l.rows.find((x: any) => x.id === s.id)).toMatchObject({ status: 'annulee', cancel_reason: 'Saisi par erreur' }); expect(l.total_cents).toBe(174000 + 80000 + 50000); await coherent();
  });
});

describe('Ventes', () => {
  let s: any; const M = async () => (await item('maillot', 'M · Jaune')).variant_id;
  it('vente rapide : total, stock déduit, chiffre d’affaires et marge', async () => {
    const d0 = await get('finance', '/dashboard?period=month'); s = await post('vendeur', '/sales', { ...sell([{ variant_id: await M(), qty: 2, unit_price_cents: 25000 }], { notes: 'Jour de match' }), client_ref: 'cle-vente-00001' }, 201); await post('vendeur', '/sales', { ...sell([{ variant_id: await M(), qty: 2, unit_price_cents: 25000 }]), client_ref: 'cle-vente-00001' }, 201);
    expect(s).toMatchObject({ net_cents: 50000, units: 2 }); expect(await qty('maillot', 'M · Jaune')).toBe(9); const d = await get('finance', '/dashboard?period=month'); expect(d.sales.count - d0.sales.count).toBe(1); expect(d.sales.net_cents - d0.sales.net_cents).toBe(50000); expect(d.sales.margin_cents - d0.sales.margin_cents).toBeGreaterThan(25000); expect(await one(`SELECT due_cents, data_origin FROM revenues WHERE reference=$1`, [`STO-${s.number}`])).toEqual({ due_cents: 50000, data_origin: 'store' });
  });
  it('quantité supérieure au stock refusée, même à l’administrateur ; équipements jamais vendus', async () => {
    for (const who of ['vendeur', 'admin']) { const r = await raw(who, '/sales', sell([{ variant_id: await M(), qty: 10, unit_price_cents: 25000 }])); expect(r.status).toBe(409); expect(r.body.error).toMatch(/9 disponible/); } const r = await raw('admin', '/sales', sell([{ variant_id: (await item('ballon', '', 'premiere')).variant_id, qty: 1, unit_price_cents: 100 }])); expect(r.status).toBe(409); expect(r.body.error).toMatch(/équipement sportif/); expect(await qty('maillot', 'M · Jaune')).toBe(9);
  });
  it('prix modifiable par le responsable seulement, et tracé', async () => { const l = [{ variant_id: await M(), qty: 1, unit_price_cents: 18000 }]; expect((await raw('vendeur', '/sales', sell(l))).status).toBe(409); const v = await post(R, '/sales', sell(l), 201); expect(v.net_cents).toBe(18000); expect((await one<any>(`SELECT after FROM audit_log WHERE action='prix_modifie'`))!.after.prix[0]).toMatch(/180,00/); });
  it('correction : remplacement lié, stock et recette justes ; vendeur non autorisé', async () => {
    const b = { ...sell([{ variant_id: await M(), qty: 1, unit_price_cents: 25000 }]), method_id: bank, reason: 'Une seule pièce vendue' }; expect((await put('vendeur', `/sales/${s.id}`, b)).status).toBe(403); const n = ok(await put(R, `/sales/${s.id}`, b)); expect(n.net_cents).toBe(25000); expect(await qty('maillot', 'M · Jaune')).toBe(9); const o = await get(R, `/sales/${s.id}`); expect(o.status).toBe('annulee'); expect(o.cancel_reason).toContain(n.number); expect(o.correctable).toBe(false); s = n; await coherent();
    const fail = await put(R, `/sales/${s.id}`, { ...b, lines: [{ variant_id: await M(), qty: 99, unit_price_cents: 25000 }] }); expect(fail.status).toBe(409); expect((await get(R, `/sales/${s.id}`)).status).toBe('validee');
  });
  it('suppression avec motif : articles remis en stock, recette annulée, vente encore visible', async () => { expect((await raw(R, `/sales/${s.id}/cancel`)).status).toBe(400); await post(R, `/sales/${s.id}/cancel`, { reason: 'Client désisté' }); expect(await qty('maillot', 'M · Jaune')).toBe(10); expect((await one<any>('SELECT cancelled FROM revenues WHERE reference=$1', [`STO-${s.number}`]))!.cancelled).toBe(true); expect(ok(await A[R].get('/api/store/sales')).rows.some((x: any) => x.id === s.id)).toBe(true); await coherent(); });
});

describe('Ajustement, tableau de bord, espaces', () => {
  it('ajustement justifié, protégé contre une modification simultanée', async () => {
    const v = await item('maillot', 'M · Jaune'); const b = { variant_id: v.variant_id, qty: 8, known_qty: v.qty, reason: 'Deux maillots abîmés' }; expect((await raw('magasinier', '/adjust', { ...b, reason: '' })).status).toBe(400); expect((await raw('vendeur', '/adjust', b)).status).toBe(403); await post('magasinier', '/adjust', b); expect(await qty('maillot', 'M · Jaune')).toBe(8); expect((await raw('magasinier', '/adjust', b)).status).toBe(409); expect(await one(`SELECT qty, reason, user_label FROM store_moves ORDER BY id DESC LIMIT 1`)).toEqual({ qty: -2, reason: 'Ajustement : Deux maillots abîmés', user_label: 'U magasinier' });
  });
  it('indicateurs et période ; coûts invisibles au vendeur ; une distribution n’est pas une vente', async () => {
    const d = await get('finance', '/dashboard?period=year'); expect(d.products).toBe(3); expect(d.units).toBe((await one<any>('SELECT SUM(stock_qty)::int n FROM store_variants'))!.n); expect(d.value_cents).toBe((await one<any>('SELECT SUM(stock_value_cents)::bigint n FROM store_variants'))!.n); expect(d.supplies).toMatchObject({ count: 3, total_cents: 304000 }); expect(d.low.map((x: any) => [x.name, x.level])).toEqual(expect.arrayContaining([['Ballon', 'rupture'], ['Maillot officiel', 'taille']])); expect((await get('finance', `/dashboard?from=${ago(300)}&to=${ago(250)}`)).sales.count).toBe(0);
    const v = JSON.stringify(await get('vendeur', '/dashboard')); expect(v).not.toMatch(/margin|value_cents|total_cents|net_cents/); ok(await A.magasinier.post('/api/store/issues').send({ beneficiaries: [{ kind: 'staff', name: 'Entraîneur', lines: [{ variant_id: (await item('ballon', '', 'premiere')).variant_id, qty: 1 }] }] }), 201); const e = await get('finance', '/dashboard?period=year'); expect(e.sales).toEqual(d.sales); expect(await qty('ballon', '', 'premiere')).toBe(3); await coherent();
  });
});
