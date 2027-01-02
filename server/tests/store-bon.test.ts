// Bon de commande du fournisseur, saisi en une fois : l'exemple réel du club (première commande : 97 610,00 HT, 117 132,00 TTC, 2 × 58 566,00).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store'; const A: Record<string, ReturnType<typeof request.agent>> = {}; const R = 'responsable_store'; let bank: number;
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 700)).toBe(status); return r.body; }; const post = (who: string, path: string, body: any) => A[who].post(S + path).send(body);
const login = async (email: string) => { const a = request.agent(app); ok(await a.post('/api/auth/login').send({ email, password: PW })); return a; };
const stock = async () => (await one<any>('SELECT COALESCE(SUM(stock_qty),0)::int n FROM store_variants'))!.n; const due = async () => q<any>(`SELECT k.destination, e.committed_cents FROM store_order_commitments k JOIN expenses e ON e.id=k.expense_id ORDER BY 1`);
const coherent = async () => { expect(await q('SELECT v.id FROM store_variants v LEFT JOIN store_moves m ON m.variant_id=v.id GROUP BY v.id HAVING v.stock_qty<>COALESCE(SUM(m.qty),0) OR v.stock_value_cents<>COALESCE(SUM(m.value_cents),0)')).toEqual([]); expect(ok(await A.admin.get(`${S}/reconciliation?period=custom&from=${start}&to=${today}`)).balanced).toBe(true); };
const SENIOR = ['S', 'M', 'L', 'XL', 'XXL', '3XL']; const KIDS = ['6 ans', '8 ans', '10 ans', '12 ans', '14 ans', '16 ans', '18 ans'];
const row = (name: string, category: string, color: string, space: string, price: number, qty: Record<string, number>, sale?: number) => Object.entries(qty).map(([size, n]) => ({ new_product: { name, category, sale_price_cents: sale ?? null }, size: size || null, color, space, qty: n, unit_cost_cents: price })); const all = (sizes: string[], n: number) => Object.fromEntries(sizes.map((s) => [s, n]));
const HALF = [{ label: '50 % à la commande', percent: 50, due_on: 'commande' }, { label: '50 % à la livraison', percent: 50, due_on: 'livraison' }];
const lines = [
  ...row('TROMSO – HOME KIT', 'MATCH WEAR', 'HOME', 'premiere', 23000, { L: 37 }), ...row('NUEVO – GOALKEEPER KIT', 'MATCH WEAR', 'COLORWAY 01', 'premiere', 23000, { L: 7 }), ...row('CAPI (TRACKSUIT) – SURVETEMENT JOUEURS', 'OUTDOOR', 'NOIR', 'premiere', 30000, { L: 35 }), ...row('CAPI (OUTDOOR TRACKSUIT) – SURVETEMENT JEUNES ET ECOLE', 'OUTDOOR', 'BLEU MARINE', 'jeunes', 30000, { L: 25 }),
  ...row('TROMSO – MAILLOT FAN', 'MATCH WEAR', 'HOME', 'store', 12500, all(SENIOR, 17), 25000), ...['HOME', 'AWAY'].flatMap((c) => row('ANFA CITY – TENUE (maillot + short)', 'ECOLE', c, 'ecole', 10000, { L: 20, ...all(KIDS, 30) })),
  ...row('CHAUSSETTES', 'SENIOR', 'HOME', 'premiere', 3500, { L: 37 }), ...row('CHAUSSETTES', 'SENIOR', 'COLORWAY 01', 'premiere', 3500, { L: 7 }), ...['HOME', 'AWAY'].flatMap((c) => row('CHAUSSETTES', 'SENIOR', c, 'ecole', 2000, { '10 ans': 230 })),
  ...['01', '02', '03', '04'].flatMap((n) => row('CHASUBLES', 'ENTRAINEMENT', `COLORWAY ${n}`, 'premiere', 0, { '': 20 })),
];
const body = (x: any = {}) => ({ date: today, expected_date: addDays(today, 15), supplier: 'Équipementier', vat_rate: 20, terms: HALF, lines: structuredClone(lines), ...x });
beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false); await createClubWithAdmin({ club_name: 'Club Bon', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@x.test');
  for (const role of [R, 'magasinier', 'vendeur']) { ok(await A.admin.post('/api/users').send({ email: `${role}@x.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@x.test`); }
  bank = (await one<any>(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) SELECT id,'Banque','banque',$1,50000000 FROM clubs RETURNING id`, [start]))!.id; ok(await A.admin.post('/api/school/setup').send({ start_date: start })); ok(await A.admin.post(`${S}/setup`).send({ start_date: start, bank_account_id: bank }), 201);
});
afterAll(async () => { await pool.end(); });

describe('Bon de commande fournisseur', () => {
  let o: any;
  it('toutes les lignes en une fois : montants du bon, quatre espaces, acompte de 50 %, rien en stock avant la livraison', async () => {
    o = ok(await post('admin', '/simple/bons', body({ account_id: bank, client_ref: 'cle-bon-000001' })), 201); expect(o).toMatchObject({ status: 'commandee', ht_cents: 9761000, vat_cents: 1952200, total_cents: 11713200, paid_cents: 5856600 }); expect(o.terms.map((t: any) => t.amount_cents)).toEqual([5856600, 5856600]); expect(o.terms[0].state).toBe('paye');
    expect(o.units).toBe(37 + 7 + 35 + 25 + 102 + 460 + 44 + 460 + 80); expect(Object.fromEntries(o.parts.map((p: any) => [p.destination, p.ht]))).toEqual({ premiere: 851000 + 161000 + 1050000 + 154000, jeunes: 750000, store: 1275000, ecole: 4600000 + 920000 }); expect(await stock()).toBe(0); expect((await due()).reduce((a, e) => a + e.committed_cents, 0)).toBe(11713200);
    expect((await one<any>('SELECT COUNT(*)::int n FROM store_products'))!.n).toBe(8); expect(ok(await post('admin', '/simple/bons', body({ account_id: bank, client_ref: 'cle-bon-000001' })), 201).id).toBe(o.id); await coherent();
  });
  it('bon identique signalé ; rien n’est créé si une ligne est refusée ; droits', async () => {
    const again = o.lines.map((l: any) => ({ variant_id: l.variant_id, space: l.destination, qty: l.qty, unit_cost_cents: l.unit_cost_cents })); const r = await post(R, '/simple/bons', body({ lines: again })); expect(r.status).toBe(409); expect(r.body.details.code).toBe('doublon_probable');
    const n = async () => one('SELECT (SELECT COUNT(*) FROM store_products) p, (SELECT COUNT(*) FROM store_purchase_orders) o'); const b = await n(); expect((await post(R, '/simple/bons', body({ lines: [...row('POLO', 'FAN', 'HOME', 'premiere', 100, { M: 1 }), ...row('CASQUETTE', 'FAN', 'HOME', 'store', 100, { '': 1 })] }))).status).toBe(400); expect(await n()).toEqual(b);
    expect((await post('vendeur', '/simple/bons', body())).status).toBe(403); expect((await post(R, '/simple/bons', body({ account_id: bank, lines: again, confirm: true }))).status).toBe(403);
  });
  it('tailles précisées ensuite, même jamais créées : total et montant inchangés', async () => {
    const l = o.lines.find((x: any) => x.name === 'TROMSO – HOME KIT'); const c = { product_id: l.product_id, color: 'HOME', space: 'premiere' }; expect((await post(R, `/simple/bons/${o.id}/sizes`, { lines: [{ variant_id: l.variant_id, space: 'premiere', qty: 20 }, { ...c, size: 'M', qty: 5 }] })).status).toBe(400);
    o = ok(await post(R, `/simple/bons/${o.id}/sizes`, { lines: [{ variant_id: l.variant_id, space: 'premiere', qty: 20 }, { ...c, size: 'M', qty: 12 }, { ...c, size: '5XL', qty: 5 }] })); expect(o.total_cents).toBe(11713200); expect(o.lines.filter((x: any) => x.name === l.name).map((x: any) => [x.size, x.qty]).sort()).toEqual([['5XL', 5], ['L', 20], ['M', 12]]);
  });
  it('livraison partielle puis solde : livré, reste, stock, facture et second versement', async () => {
    const kit = o.lines.filter((x: any) => x.name === 'TROMSO – HOME KIT'); const p = ok(await post('magasinier', `/simple/bons/${o.id}/deliver`, { date: today, delivery_ref: 'BL-1', lines: kit.map((x: any) => ({ order_line_id: x.id, qty: x.qty })) })); expect(p.status).toBe('partielle'); expect(p.total_cents).toBeUndefined(); expect(await stock()).toBe(37);
    const v = await one<any>(`SELECT SUM(stock_value_cents)::bigint c FROM store_variants`); expect(v!.c).toBe(851000 * 1.2); expect((await post('magasinier', `/simple/bons/${o.id}/deliver`, { date: today, lines: [{ order_line_id: kit[0].id, qty: 1 }] })).status).toBe(409);
    const d = ok(await A[R].get(`${S}/purchase-orders/${o.id}`)); const f = ok(await post(R, `/simple/bons/${o.id}/deliver`, { date: today, invoice_no: 'FAC-77', lines: d.lines.map((x: any) => ({ order_line_id: x.id, qty: x.left })) })); expect(f).toMatchObject({ status: 'receptionnee', invoiced_cents: 11713200, to_pay_cents: 5856600 }); expect(await stock()).toBe(o.units); await coherent();
    const e = ok(await post('admin', `/purchase-orders/${o.id}/payments`, { payment_date: today, amount_cents: 5856600, account_id: bank })); expect(e).toMatchObject({ paid_cents: 11713200, to_pay_cents: 0 }); await coherent();
    const free = await one<any>(`SELECT SUM(v.stock_qty)::int n, SUM(v.stock_value_cents)::bigint c FROM store_variants v JOIN store_products p ON p.id=v.product_id WHERE p.name='CHASUBLES'`); expect(free).toEqual({ n: 80, c: 0 });
  });
  it('effacement définitif : supprimé d’abord, administrateur seul, plus aucune trace hors audit, stock et comptes intacts', async () => {
    const buy = (qty: number, x: any = {}) => post(R, '/simple/supplies', { date: today, space: 'premiere', supplier: 'Avanci', lines: [{ ...(x.v ? { variant_id: x.v } : { new_product: { name: 'GILET', category: 'DIVERS' }, size: 'L', color: 'vert' }), qty, unit_cost_cents: 23000 }] }).then((r) => ok(r, 201));
    const a = await buy(37); const v = a.lines[0].variant_id; const k = await buy(5, { v }); const before = await stock(); const moves = async () => q<any>(`SELECT doc_ref, stock_before, stock_after, value_after_cents FROM store_moves WHERE variant_id=$1 ORDER BY id`, [v]);
    expect((await post('admin', '/simple/purge', { kind: 'supplies', ids: [a.id] })).status).toBe(409); ok(await post(R, `/simple/supplies/${a.id}/cancel`, { reason: 'Saisi par erreur' })); expect((await moves()).length).toBe(3); expect((await post(R, '/simple/purge', { kind: 'supplies', ids: [a.id] })).status).toBe(403);
    expect(ok(await post('admin', '/simple/purge', { kind: 'supplies', ids: [a.id] }))).toEqual({ done: [a.number], kept: [] }); expect((await A[R].get(`${S}/simple/supplies/${a.id}`)).status).toBe(404); expect(await moves()).toEqual([{ doc_ref: k.number, stock_before: 0, stock_after: 5, value_after_cents: 115000 }]); expect(await stock()).toBe(before - 37);
    expect(await q(`SELECT id FROM expenses WHERE reference LIKE $1`, [`STO-${a.number}%`])).toEqual([]); expect(await one(`SELECT before->>'numero' n FROM audit_log WHERE action='effacement_definitif'`)).toEqual({ n: a.number }); await coherent();
    const lines = [{ variant_id: v, space: 'premiere', qty: 9, unit_cost_cents: 1000 }]; const b = ok(await post(R, '/simple/bons', body({ lines })), 201); ok(await post(R, `/purchase-orders/${b.id}/cancel`, { reason: 'Erreur de saisie' })); const c = ok(await post(R, '/simple/bons', body({ lines, confirm: true })), 201);
    expect(ok(await post('admin', '/simple/purge', { kind: 'bons' }))).toEqual({ done: [b.number], kept: [] }); expect((await A[R].get(`${S}/purchase-orders/${b.id}`)).status).toBe(404); expect(ok(await A[R].get(`${S}/purchase-orders/${c.id}`)).status).toBe('commandee'); await expect(pool.query('DELETE FROM store_moves WHERE variant_id=$1', [v])).rejects.toThrow(/ne peut pas être supprimée/); await coherent();
    // le stock a servi entre l'entrée et son annulation : les mouvements restent, le stock reste exact
    const d = await buy(10, { v }); ok(await post('magasinier', '/simple/distributions', { date: today, space: 'premiere', group: 'Groupe A', motive: 'Essai', lines: [{ variant_id: v, qty: 12 }] }), 201); const e = await buy(20, { v }); ok(await post(R, `/simple/supplies/${d.id}/cancel`, { reason: 'Livraison refusée' })); expect(ok(await post('admin', '/simple/purge', { kind: 'supplies' })).done).toEqual([d.number]); expect((await moves()).filter((m) => m.doc_ref === d.number).length).toBe(2); void e; await coherent();
  });
  it('bon déjà livré à la saisie, sans TVA ni échéancier', async () => { const b = await stock(); const r = ok(await post(R, '/simple/bons', body({ vat_rate: 0, terms: [], delivered: true, lines: row('PLOTS', 'MATERIEL', '', 'jeunes', 1000, { '': 10 }).map((l) => ({ ...l, color: null })) })), 201); expect(r).toMatchObject({ status: 'receptionnee', total_cents: 10000 }); expect(await stock()).toBe(b + 10); await coherent(); });
});
