// Store officiel : parcours complet par l'API (catalogue, achats, ventes, retours, inventaires), stock, droits, concurrence,
// synchronisation avec le contrôle de gestion et exports. Données fictives de test.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store';
type Agent = ReturnType<typeof request.agent>; const A: Record<string, Agent> = {};
const ROLES = ['president', 'dg', 'finance', 'tresorier', 'auditeur', 'sport', 'responsable_store', 'magasinier', 'vendeur'];
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(status); return r.body; };
const post = async (who: string, path: string, body: any = {}, status = 200) => ok(await A[who].post(S + path).send(body), status);
const get = async (who: string, path: string) => ok(await A[who].get(S + path));
const binary = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (b: Buffer) => c.push(b)); r.on('end', () => cb(null, Buffer.concat(c))); };
const file = async (who: string, path: string) => { const r = await A[who].get(S + path).buffer().parse(binary); expect(r.status, r.body.toString().slice(0, 300)).toBe(200); return r; };
let meta: any, V: Record<string, number> = {}, P: Record<string, any> = {}, cat: Record<string, number> = {}, bank: number, cash: number, supplier: number;
const pm = (code: string) => meta.payment_methods.find((m: any) => m.code === code).id as number;
const stock = async (v: number) => (await one<any>('SELECT stock_qty q, stock_value_cents v FROM store_variants WHERE id=$1', [v]))!;
const counts = async () => (await one<any>(`SELECT (SELECT COUNT(*) FROM store_sales)::int sales, (SELECT COUNT(*) FROM store_moves)::int moves, (SELECT COUNT(*) FROM revenues)::int revenues, (SELECT COUNT(*) FROM revenue_receipts)::int receipts, (SELECT COALESCE(SUM(last),0) FROM store_counters)::int counters`))!;
const line = (v: string, qty: number, price: number, discount = 0) => ({ variant_id: V[v], qty, unit_price_cents: price, discount_cents: discount });
const cashPay = (amount: number) => [{ method_id: pm('especes'), amount_cents: amount }];
const balanced = async () => { const r = await get('finance', `/reconciliation?from=${start}&to=${today}`); expect(r.balanced, JSON.stringify({ sales: r.sales, cash: r.cash, purchases: r.purchases, stock: r.stock })).toBe(true); return r; };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club Store Test', level: 'amateur', admin_email: 'admin@s.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@s.test');
  for (const role of ROLES) { ok(await A.admin.post('/api/users').send({ email: `${role}@s.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@s.test`); }
  ok(await A.admin.post('/api/users').send({ email: 'vendeur2@s.test', full_name: 'U vendeur2', role: 'vendeur', password: PW }), 201); A.vendeur2 = await login('vendeur2@s.test');
  const y = Number(today.slice(0, 4)) - (today.slice(5) < '07-01' ? 1 : 0); ok(await A.admin.post('/api/seasons').send({ label: `${y}-${y + 1}`, start_date: `${y}-07-01`, end_date: `${y + 1}-06-30`, status: 'ouverte' }), 201);
  bank = (await one<any>(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) SELECT id,'Banque','banque',$1,10000000 FROM clubs RETURNING id`, [start]))!.id;
});
afterAll(async () => { await pool.end(); });

describe('Mise en service', () => {
  it('avant initialisation : message explicite, aucun chiffre ; seul l’administrateur initialise, une seule fois', async () => {
    expect((await get('vendeur', '/meta')).initialized).toBe(false); expect((await get('finance', '/summary'))).toEqual({ initialized: false });
    expect((await A.responsable_store.get(`${S}/dashboard`)).body.details.code).toBe('non_initialise');
    expect((await A.responsable_store.post(`${S}/setup`).send({})).status).toBe(403);
    const r = await Promise.all([1, 2].map(() => A.admin.post(`${S}/setup`).send({ start_date: start, bank_account_id: bank })));
    expect(r.map((x) => x.status)).toEqual([201, 201]); expect(r.map((x) => x.body.created.length > 0).sort()).toEqual([false, true]);
    meta = await get('responsable_store', '/meta'); cash = meta.settings.cash_account_id;
    expect(meta.categories.map((c: any) => c.name)).toEqual(['Maillots officiels', 'Tenues d’entraînement', 'Survêtements', 'Écharpes', 'Casquettes', 'Drapeaux', 'Accessoires', 'Produits dérivés', 'Équipements sportifs', 'Autres produits']);
    expect(meta.sizes.map((s: any) => s.label)).toEqual(['XS', 'S', 'M', 'L', 'XL', 'XXL']); expect(meta.payment_methods.map((m: any) => m.label)).toEqual(['Espèces', 'Carte bancaire', 'Virement bancaire', 'Paiement mobile']);
    cat = Object.fromEntries(meta.categories.map((c: any) => [c.name, c.id]));
  });
  it('nouvelles catégories, sous-catégories, tailles et modes de paiement ; doublons refusés', async () => {
    const sub = await post('responsable_store', '/categories', { name: 'Maillots domicile', parent_id: cat['Maillots officiels'] }, 201); expect(sub.parent_id).toBe(cat['Maillots officiels']); cat.domicile = sub.id;
    expect((await A.responsable_store.post(`${S}/categories`).send({ name: 'casquettes' })).status).toBe(409);
    await post('responsable_store', '/sizes', { label: '3XL', sort: 6 }, 201); await post('admin', '/payment-methods', { label: 'Chèque', account_id: bank, active: true }, 201);
    expect((await A.admin.post(`${S}/payment-methods`).send({ label: 'Autre', active: true })).status).toBe(400); expect((await A.responsable_store.post(`${S}/payment-methods`).send({ label: 'X1', active: false })).status).toBe(403);
    meta = await get('responsable_store', '/meta');
  });
});

describe('Catalogue', () => {
  const sizeId = (l: string) => meta.sizes.find((s: any) => s.label === l).id;
  it('fiche produit avec variantes : chaque taille a son propre stock, à zéro tant que rien n’est entré', async () => {
    const d = { sku: 'MAI-DOM', name: 'Maillot Najah Souss', description: 'Maillot domicile', category_id: cat['Maillots officiels'], subcategory_id: cat.domicile, barcode: '6110000000012', purchase_price_cents: 15000, sale_price_cents: 25000, min_stock: 10, max_stock: 80, variants: ['S', 'M', 'L', 'XL'].map((s) => ({ size_id: sizeId(s), color: 'Jaune' })) };
    P.maillot = await post('responsable_store', '/products', d, 201); for (const v of P.maillot.variants) V[v.size] = v.id;
    expect(P.maillot).toMatchObject({ sku: 'MAI-DOM', qty: 0, display_status: 'epuise', margin_cents: 10000, on_cost_pct: 66.67, on_sales_pct: 40 }); expect(P.maillot.variants.map((v: any) => [v.size, v.qty])).toEqual([['S', 0], ['M', 0], ['L', 0], ['XL', 0]]);
    P.echarpe = await post('responsable_store', '/products', { name: 'Écharpe', category_id: cat['Écharpes'], purchase_price_cents: 4000, sale_price_cents: 8000, min_stock: 5, max_stock: 30 }, 201); V.E = P.echarpe.variants[0].id; expect(P.echarpe.sku).toBe('PRD-0001');
    expect((await A.responsable_store.post(`${S}/products`).send({ ...d, barcode: null })).status).toBe(409); expect((await A.responsable_store.post(`${S}/products`).send({ ...d, sku: 'AUTRE' })).body.error).toMatch(/code-barres/);
    expect((await A.responsable_store.post(`${S}/products`).send({ ...d, sku: 'DBL', barcode: null, variants: [d.variants[0], d.variants[0]] })).status).toBe(409); expect(await q(`SELECT 1 FROM store_products WHERE sku='DBL'`)).toEqual([]);   // rien d'incomplet
  });
  it('ajout, modification et suppression de variantes ; code-barres propre', async () => {
    const p = await post('responsable_store', `/products/${P.maillot.id}/variants`, { size_id: sizeId('XXL'), color: 'Jaune', barcode: '6110000000029', sale_price_cents: 27000 }, 201); const x = p.variants.find((v: any) => v.size === 'XXL'); expect(x.price_cents).toBe(27000);
    ok(await A.responsable_store.delete(`${S}/variants/${x.id}`)); expect((await get('vendeur', `/products/${P.maillot.id}`)).variants).toHaveLength(4);
  });
  it('photo : image uniquement, servie aux utilisateurs du Store ; remplacement sans fichier orphelin', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    expect((await A.responsable_store.post(`${S}/products/${P.maillot.id}/photo`).attach('file', Buffer.from('<svg/>'), 'x.png')).status).toBe(400);
    for (let i = 0; i < 2; i++) ok(await A.responsable_store.post(`${S}/products/${P.maillot.id}/photo`).attach('file', png, 'maillot.png'));
    const r = await A.vendeur.get(`${S}/products/${P.maillot.id}/photo`); expect(r.status).toBe(200); expect(r.headers['content-type']).toBe('image/png'); expect(await q('SELECT 1 FROM attachments')).toHaveLength(1);
    expect((await A.sport.get(`${S}/products/${P.maillot.id}/photo`)).status).toBe(403);
  });
  it('aucune modification directe des quantités : ni par l’API, ni en base hors du registre des mouvements', async () => {
    ok(await A.responsable_store.put(`${S}/variants/${V.S}`).send({ size_id: sizeId('S'), color: 'Jaune', stock_qty: 500, qty: 500 })); expect((await stock(V.S)).q).toBe(0);
    await expect(pool.query('UPDATE store_variants SET stock_qty=99 WHERE id=$1', [V.S])).rejects.toThrow();
  });
});

describe('Stock d’ouverture (inventaire)', () => {
  it('le comptage ne change rien ; la validation par une autre personne crée les mouvements', async () => {
    const i = await post('magasinier', '/inventories', { kind: 'ouverture', label: 'Ouverture', inventory_date: start, scope: { all: true } }, 201); expect(i.lines).toHaveLength(5);
    const qty: any = { [V.S]: 10, [V.M]: 20, [V.L]: 15, [V.XL]: 8, [V.E]: 6 };
    ok(await A.magasinier.put(`${S}/inventories/${i.id}/counts`).send({ rows: i.lines.map((l: any) => ({ variant_id: l.variant_id, counted_qty: qty[l.variant_id] })) }));
    await post('magasinier', `/inventories/${i.id}/submit`); expect((await stock(V.M)).q).toBe(0);
    expect((await A.magasinier.post(`${S}/inventories/${i.id}/validate`).send({})).status).toBe(403);
    expect((await post('responsable_store', `/inventories/${i.id}/validate`)).status).toBe('valide');
    expect(await Promise.all([V.S, V.M, V.L, V.XL, V.E].map(async (v) => (await stock(v)).q))).toEqual([10, 20, 15, 8, 6]); expect(await stock(V.M)).toEqual({ q: 20, v: 300000 });
    const m = (await get('magasinier', `/moves?variant=${V.M}`)).rows[0]; expect(m).toMatchObject({ type: 'ouverture', qty: 20, stock_before: 0, stock_after: 20, doc_ref: i.number, user_label: 'U responsable_store' }); expect(m.number).toMatch(/^MVT-\d{4}-\d{6}$/); expect(m.value_cents).toBeUndefined();   // coût masqué au magasinier
  });
});

describe('Achats et fournisseurs', () => {
  let po: any;
  it('fournisseur = tiers du club, réutilisé s’il existe déjà', async () => {
    await q(`INSERT INTO third_parties(club_id,name,type) SELECT id,'Atlas Sport','fournisseur' FROM clubs`);
    const s = await post('responsable_store', '/suppliers', { name: 'ATLAS SPORT', legal_name: 'Atlas Sport SARL', contact_name: 'Mme Test', phone: '0528000000', email: 'contact@atlas.test', tax_info: 'IF 123', terms: '30 jours', lead_days: 10, payment_days: 30 }, 201); supplier = s.id; expect(s.name).toBe('Atlas Sport');
    expect(await q(`SELECT 1 FROM third_parties WHERE lower(name)='atlas sport'`)).toHaveLength(1); expect((await A.responsable_store.post(`${S}/suppliers`).send({ name: 'Atlas Sport' })).status).toBe(409);
  });
  it('commande : total automatique, validation par une autre personne, engagement en dépense, aucun effet sur le stock', async () => {
    const body = { supplier_id: supplier, order_date: today, lines: [{ variant_id: V.M, qty: 10, unit_cost_cents: 18000 }, { variant_id: V.E, qty: 20, unit_cost_cents: 4500 }], shipping_cents: 27000, client_ref: 'cmd-essai-0001' };
    po = await post('responsable_store', '/purchase-orders', { ...body, submit: true }, 201); expect(po).toMatchObject({ status: 'en_attente', goods_cents: 270000, total_cents: 297000, units: 30 }); expect(po.number).toMatch(/^CDF-\d{4}-0001$/);
    expect((await post('responsable_store', '/purchase-orders', { ...body, submit: true }, 201)).id).toBe(po.id);                                   // double clic : une seule commande
    expect((await A.responsable_store.post(`${S}/purchase-orders/${po.id}/validate`).send({})).body.details.code).toBe('separation'); expect((await A.vendeur.get(`${S}/purchase-orders`)).status).toBe(403);
    await post('president', `/purchase-orders/${po.id}/validate`); po = await post('responsable_store', `/purchase-orders/${po.id}/order`); expect(po.status).toBe('commandee');
    const e = (await one<any>('SELECT * FROM expenses WHERE id=$1', [po.expense_id]))!; expect(e).toMatchObject({ reference: `STO-${po.number}`, committed_cents: 297000, invoiced_cents: null, data_origin: 'store' }); expect((await stock(V.M)).q).toBe(20);
  });
  it('réception partielle : le stock n’augmente qu’après validation de la marchandise, frais de transport incorporés', async () => {
    const d = await get('magasinier', `/purchase-orders/${po.id}`); expect(d.total_cents).toBeUndefined(); expect(d.lines[0].unit_cost_cents).toBeUndefined(); expect(d.supplier).toBe('Atlas Sport');
    const lm = po.lines.find((l: any) => l.variant_id === V.M).id, le = po.lines.find((l: any) => l.variant_id === V.E).id;
    expect((await A.magasinier.post(`${S}/purchase-orders/${po.id}/receptions`).send({ lines: [{ order_line_id: lm, qty_received: 11 }] })).status).toBe(409);
    const r = await post('magasinier', `/purchase-orders/${po.id}/receptions`, { delivery_ref: 'BL-77', lines: [{ order_line_id: lm, qty_received: 10 }, { order_line_id: le, qty_received: 8, qty_refused: 2, refusal_reason: 'Coutures défaites' }] }, 201);
    expect(r.status).toBe('en_controle'); expect((await stock(V.M)).q).toBe(20); await post('magasinier', `/receptions/${r.id}/validate`);
    expect(await stock(V.M)).toEqual({ q: 30, v: 300000 + 180000 + 18000 }); expect((await stock(V.E)).q).toBe(12);      // transport au prorata de la valeur
    expect((await A.magasinier.post(`${S}/receptions/${r.id}/validate`).send({})).status).toBe(409); po = await get('responsable_store', `/purchase-orders/${po.id}`); expect(po).toMatchObject({ status: 'partielle', received_units: 16 });
    const r2 = await post('magasinier', `/purchase-orders/${po.id}/receptions`, { lines: [{ order_line_id: le, qty_received: 14 }] }, 201); await post('magasinier', `/receptions/${r2.id}/validate`);
    po = await get('responsable_store', `/purchase-orders/${po.id}`); expect(po).toMatchObject({ status: 'receptionnee', received_cents: 297000 }); expect((await stock(V.E)).q).toBe(26);
  });
  it('facture et paiements : une seule dépense, engagée puis facturée puis payée ; vue dans Finances', async () => {
    const inv = { invoice_no: 'FA-100', invoice_date: today, amount_cents: 200000 }; po = await post('responsable_store', `/purchase-orders/${po.id}/invoices`, inv); expect(po.to_invoice_cents).toBe(97000);
    expect((await A.responsable_store.post(`${S}/purchase-orders/${po.id}/invoices`).send(inv)).status).toBe(409); po = await post('responsable_store', `/purchase-orders/${po.id}/invoices`, { ...inv, invoice_no: 'FA-101', amount_cents: 97000 }); expect(po).toMatchObject({ expense_id: null, invoiced_cents: 297000 });
    const f = po.invoices.find((x: any) => x.invoice_no === 'FA-100'); expect((await A.responsable_store.post(`${S}/purchase-invoices/${f.id}/payments`).send({ amount_cents: 1000, account_id: bank })).status).toBe(403);
    expect((await A.tresorier.post(`${S}/purchase-invoices/${f.id}/payments`).send({ amount_cents: 150000, account_id: bank })).body.details.code).toBe('validation_requise'); ok(await A.finance.post(`/api/expenses/${f.expense_id}/validate`).send({ confirm: true }));   // l'achat est validé par une autre personne avant d'être payé
    expect(await post('tresorier', `/purchase-invoices/${f.id}/payments`, { amount_cents: 150000, account_id: bank })).toMatchObject({ paid_cents: 150000, rest_cents: 50000 }); expect((await A.tresorier.post(`${S}/purchase-invoices/${f.id}/payments`).send({ amount_cents: 50001, account_id: bank })).status).toBe(400);
    ok(await A.finance.post(`/api/expenses/${f.expense_id}/payments`).send({ payment_date: today, amount_cents: 50000, account_id: bank }), 201);      // payée depuis Finances : même dette
    expect((await get('tresorier', '/purchase-invoices?unpaid=1')).map((x: any) => x.invoice_no)).toEqual(['FA-101']); const e = await q('SELECT SUM(invoiced_cents)::bigint s FROM expenses WHERE NOT cancelled'); expect(e[0].s).toBe(297000);
    for (const r of [await A.finance.put(`/api/expenses/${f.expense_id}`).send({}), await A.finance.post(`/api/expenses/${f.expense_id}/cancel`).send({ reason: 'essai de contournement' })]) expect(r.status, JSON.stringify(r.body)).not.toBe(200);
  });
  it('achat direct : entrée en stock et dépense à la validation, par une autre personne', async () => {
    const r = await post('responsable_store', '/direct-purchases', { supplier_id: supplier, invoice_no: 'TK-1', lines: [{ variant_id: V.E, qty: 4, unit_cost_cents: 5000 }] }, 201); expect((await stock(V.E)).q).toBe(26);
    expect((await A.responsable_store.post(`${S}/receptions/${r.id}/validate`).send({})).status).toBe(403); await post('magasinier', `/receptions/${r.id}/validate`); expect((await stock(V.E)).q).toBe(30);
    expect((await one<any>(`SELECT invoiced_cents FROM expenses WHERE reference=$1`, [`STO-${r.number}`]))!.invoiced_cents).toBe(20000);
    await post('president', `/receptions/${r.id}/cancel`, { reason: 'Achat saisi par erreur' }); expect((await stock(V.E)).q).toBe(26); expect((await one<any>('SELECT cancelled FROM expenses WHERE reference=$1', [`STO-${r.number}`]))!.cancelled).toBe(true);
    expect((await stock(V.E)).v).toBe(24000 + 297000 - 198000); await balanced();                                                                     // la valeur redevient exactement celle d'avant
  });
});

describe('Ventes', () => {
  let sale: any;
  it('vente de plusieurs produits : stock, recette, encaissement et ticket en une seule opération', async () => {
    const before = await stock(V.M); const body = { lines: [line('M', 2, 25000), line('E', 1, 8000, 500)], payments: [{ method_id: pm('especes'), amount_cents: 7500, tendered_cents: 10000 }, { method_id: pm('carte'), amount_cents: 50000, reference: 'TPE 12' }], client_ref: 'vente-essai-0001' };
    sale = await post('vendeur', '/sales', body, 201); expect(sale).toMatchObject({ gross_cents: 58000, discount_cents: 500, net_cents: 57500, paid_cents: 57500, rest_cents: 0, state: 'payee', seller: 'U vendeur', units: 3 }); expect(sale.number).toMatch(/^VTE-\d{4}-00001$/); expect(sale.cogs_cents).toBeUndefined(); expect(sale.margin_cents).toBeUndefined();
    expect((await post('vendeur', '/sales', body, 201)).id).toBe(sale.id); expect((await stock(V.M)).q).toBe(before.q - 2);
    const r = (await one<any>(`SELECT r.*, c.code FROM revenues r JOIN categories c ON c.id=r.category_id WHERE reference=$1`, [`STO-${sale.number}`]))!; expect(r).toMatchObject({ due_cents: 57500, op_date: today, data_origin: 'store', code: 'MERC' });
    expect((await q('SELECT amount_cents, account_id FROM revenue_receipts WHERE revenue_id=$1 ORDER BY id', [r.id]))).toEqual([{ amount_cents: 7500, account_id: cash }, { amount_cents: 50000, account_id: bank }]);
    const full = await get('responsable_store', `/sales/${sale.id}`); expect(full.cogs_cents).toBe(33200 + Math.round((24000 + 99000) / 26)); expect(full.margin_cents).toBe(57500 - full.cogs_cents);
    for (const f of ['80', 'a5']) { const t = await file('vendeur', `/sales/${sale.id}/receipt?format=${f}`); expect(t.headers['content-type']).toBe('application/pdf'); expect(t.body.subarray(0, 5).toString()).toBe('%PDF-'); }
  });
  it('échec d’une étape = rien n’est conservé (stock insuffisant sur la 2e ligne, compte invalide, règlement trop élevé)', async () => {
    const b = await counts(); const s = await stock(V.S);
    const bad = [{ lines: [line('S', 1, 25000), line('XL', 9, 25000)], payments: cashPay(250000) }, { lines: [line('S', 1, 25000)], payments: [{ method_id: 9999, amount_cents: 25000 }] }, { lines: [line('S', 1, 25000)], payments: cashPay(25001) }, { lines: [line('S', 1, 24000)], payments: cashPay(24000) }];
    const r: any[] = []; for (const x of bad) r.push(await A.vendeur.post(`${S}/sales`).send(x)); expect(r.map((x) => x.status)).toEqual([409, 400, 400, 409]); expect(r[0].body.details).toMatchObject({ code: 'stock_insuffisant', can_force: false }); expect(r[3].body.details.code).toBe('prix_modifie');
    expect(await counts()).toEqual(b); expect(await stock(V.S)).toEqual(s);
  });
  it('ventes simultanées : jamais plus que le stock, numéros sans doublon', async () => {
    const r = await Promise.all(Array.from({ length: 14 }, (_, i) => A[i % 2 ? 'vendeur' : 'vendeur2'].post(`${S}/sales`).send({ lines: [line('XL', 1, 25000)], payments: cashPay(25000) })));
    expect(r.filter((x) => x.status === 201)).toHaveLength(8); expect(r.filter((x) => x.status === 409)).toHaveLength(6); expect(await stock(V.XL)).toEqual({ q: 0, v: 0 });
    expect(new Set(r.filter((x) => x.status === 201).map((x) => x.body.number)).size).toBe(8); const m = await q('SELECT stock_before b, stock_after a FROM store_moves WHERE variant_id=$1 ORDER BY id', [V.XL]); m.forEach((x: any, i: number) => { if (i) expect(x.b).toBe(m[i - 1].a); }); await balanced();
  });
  it('stock négatif interdit ; si l’administrateur rétablit l’exception, lui seul peut forcer, avec justification conservée', async () => {
    const body = { lines: [line('XL', 2, 25000)], payments: cashPay(50000) }; expect((await A.responsable_store.post(`${S}/sales`).send(body)).status).toBe(409);
    // par défaut, personne : ni l'administrateur, même avec une justification
    const no = await A.admin.post(`${S}/sales`).send({ ...body, force_note: 'Livraison reçue, bon non saisi' }); expect(no.status).toBe(409); expect(no.body.details.can_force).toBe(false); expect((await stock(V.XL)).q).toBe(0);
    const st = (await get('admin', '/meta')).settings; ok(await A.admin.put(`${S}/settings`).send({ store_name: st.store_name, cash_account_id: st.cash_account_id, valuation: st.valuation, near_min_pct: st.near_min_pct, seller_max_discount_pct: st.seller_max_discount_pct, separation_duties: st.separation_duties, receipt_footer: st.receipt_footer, allow_forced_exit: true, reason: 'Exception contrôlée' }));
    expect((await A.admin.post(`${S}/sales`).send(body)).body.details.can_force).toBe(true); expect((await A.responsable_store.post(`${S}/sales`).send({ ...body, force_note: 'Je force quand même' })).status).toBe(409);
    await post('admin', '/sales', { ...body, force_note: 'Livraison reçue, bon non saisi' }, 201); expect((await stock(V.XL)).q).toBe(-2); expect((await get('responsable_store', '/moves?forced=1')).rows[0]).toMatchObject({ forced: true, justification: 'Livraison reçue, bon non saisi', stock_after: -2 });
    const al = await get('responsable_store', '/alerts'); expect(al.map((a: any) => a.type)).toContain('negatif');
    const r = await post('responsable_store', '/direct-purchases', { supplier_id: supplier, invoice_no: 'TK-2', lines: [{ variant_id: V.XL, qty: 5, unit_cost_cents: 16000 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`);
    expect(await stock(V.XL)).toEqual({ q: 3, v: 48000 }); expect((await q(`SELECT adjust_cents a FROM store_moves WHERE variant_id=$1 AND type='achat'`, [V.XL]))[0].a).toBe(2000); await balanced();
  });
  it('remises plafonnées pour le vendeur, libres mais motivées pour le responsable', async () => {
    const b = { lines: [line('E', 1, 8000)], discount_cents: 1600, payments: cashPay(6400) }; expect((await A.vendeur.post(`${S}/sales`).send(b)).body.details.code).toBe('remise'); expect((await A.responsable_store.post(`${S}/sales`).send(b)).body.details.code).toBe('motif_remise');
    expect((await post('responsable_store', '/sales', { ...b, discount_reason: 'Partenaire du club' }, 201)).net_cents).toBe(6400); expect((await post('vendeur', '/sales', { lines: [line('E', 1, 8000)], discount_cents: 800, payments: cashPay(7200) }, 201)).net_cents).toBe(7200);
  });
  it('vente à crédit : client identifié et échéance ; règlement ultérieur ; créance visible dans Finances', async () => {
    const k = await post('vendeur', '/customers', { last_name: 'Essai', first_name: 'Client', phone: '06 12 34 56 78' }, 201); P.client = k; expect((await A.vendeur.post(`${S}/customers`).send({ last_name: 'Doublon', phone: '+212612345678' })).body.details.code).toBe('doublon');
    const b = { customer_id: k.id, lines: [line('L', 2, 25000)], payments: cashPay(20000), due_date: addDays(today, 15) }; expect((await A.responsable_store.post(`${S}/sales`).send({ ...b, customer_id: null })).body.details.code).toBe('client_requis'); expect((await A.vendeur.post(`${S}/sales`).send(b)).body.details.code).toBe('credit');
    const s = await post('responsable_store', '/sales', b, 201); expect(s).toMatchObject({ state: 'partielle', rest_cents: 30000 }); expect((await A.finance.get('/api/revenues')).body.find((r: any) => r.reference === `STO-${s.number}`)).toMatchObject({ status: 'partiellement_encaissee', remaining_cents: 30000 });
    expect((await A.vendeur.post(`${S}/sales/${s.id}/payments`).send({ payments: cashPay(30001) })).status).toBe(400); expect(await post('vendeur', `/sales/${s.id}/payments`, { payments: cashPay(10000) })).toMatchObject({ rest_cents: 20000 }); P.credit = s;
  });
  it('correction du mode de paiement et annulation : stock, recette et trésorerie reviennent à l’état initial', async () => {
    const s0 = await stock(V.S); const s = await post('vendeur', '/sales', { lines: [line('S', 3, 25000)], payments: cashPay(75000) }, 201);
    await post('responsable_store', `/sale-payments/${s.payments[0].id}/correct`, { method_id: pm('carte'), reason: 'Payé par carte en réalité' }); expect((await q(`SELECT rr.account_id a FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE r.reference=$1`, [`STO-${s.number}`]))).toEqual([{ a: bank }]);
    expect((await A.vendeur.post(`${S}/sales/${s.id}/cancel`).send({ reason: 'Erreur de saisie' })).status).toBe(403); expect((await post('responsable_store', `/sales/${s.id}/cancel`, { reason: 'Erreur de saisie' })).state).toBe('annulee');
    expect(await stock(V.S)).toEqual(s0); expect((await one<any>('SELECT cancelled FROM revenues WHERE reference=$1', [`STO-${s.number}`]))!.cancelled).toBe(true); expect((await A.responsable_store.post(`${S}/sales/${s.id}/cancel`).send({ reason: 'Encore une fois' })).status).toBe(409);
    const own = await post('responsable_store', '/sales', { lines: [line('S', 1, 25000)], payments: cashPay(25000) }, 201); expect((await A.responsable_store.post(`${S}/sales/${own.id}/cancel`).send({ reason: 'Ma propre vente' })).body.details.code).toBe('separation');
    expect((await A.admin.post(`${S}/sales/${own.id}/cancel`).send({ reason: 'Ma propre vente' })).status).toBe(200); await balanced();
  });
  it('une opération du Store ne se modifie pas depuis Finances ni depuis la corbeille', async () => {
    const r = (await one<any>(`SELECT id FROM revenues WHERE reference=$1`, [`STO-${sale.number}`]))!; const rr = (await one<any>('SELECT id FROM revenue_receipts WHERE revenue_id=$1 LIMIT 1', [r.id]))!;
    const res = [await A.finance.put(`/api/revenues/${r.id}`).send({}), await A.finance.post(`/api/revenues/${r.id}/cancel`).send({ reason: 'essai essai' }), await A.finance.post(`/api/revenues/${r.id}/receipts`).send({ receipt_date: today, amount_cents: 1, account_id: cash }), await A.finance.delete(`/api/receipts/${rr.id}`).send({ reason: 'essai' })];
    expect(res.map((x) => x.status)).toEqual([409, 409, 409, 409]); for (const x of res) expect(x.body.error).toMatch(/Store officiel/);
  });
});

describe('Commandes clients', () => {
  it('confirmation = réservation ; la livraison devient une vente au prix convenu', async () => {
    const free = (await get('vendeur', '/sellable')).find((v: any) => v.variant_id === V.L).available;
    const o = await post('vendeur', '/orders', { customer_id: P.client.id, lines: [{ variant_id: V.L, qty: free, unit_price_cents: 25000 }], confirm: true }, 201); expect(o.status).toBe('confirmee'); expect((await get('vendeur', '/sellable')).find((v: any) => v.variant_id === V.L).available).toBe(0);
    expect((await A.vendeur.post(`${S}/sales`).send({ lines: [line('L', 1, 25000)], payments: cashPay(25000) })).body.error).toMatch(/réservé/);
    expect((await A.vendeur.post(`${S}/orders`).send({ customer_id: P.client.id, lines: [{ variant_id: V.L, qty: 1, unit_price_cents: 25000 }], confirm: true })).status).toBe(409);
    await post('magasinier', `/orders/${o.id}/ready`); const l = await post('vendeur', `/orders/${o.id}/deliver`, { payments: cashPay(25000 * free) }); expect(l.status).toBe('livree'); expect((await get('responsable_store', `/sales?q=${o.number}`)).rows[0]).toMatchObject({ number: l.sale_number, order_number: o.number }); expect((await stock(V.L)).q).toBe(0);
    const c = await post('vendeur', '/orders', { customer_id: P.client.id, lines: [{ variant_id: V.M, qty: 1, unit_price_cents: 25000 }] }, 201); expect((await post('vendeur', `/orders/${c.id}/cancel`, { reason: 'Le client renonce' })).status).toBe('annulee');
  });
});

describe('Retours, échanges, avoirs', () => {
  let s: any;
  it('remboursement d’un article neuf : remis en stock à son coût d’origine, recette négative, caisse débitée', async () => {
    s = await post('vendeur', '/sales', { lines: [line('M', 3, 25000)], discount_cents: 2500, payments: cashPay(72500) }, 201); const before = await stock(V.M); const cogs = (await one<any>('SELECT cogs_cents c FROM store_sales WHERE id=$1', [s.id]))!.c;
    const t = await post('responsable_store', '/returns', { sale_id: s.id, motive: 'retour', reason: 'Trop grand', settlement: 'remboursement', lines: [{ sale_line_id: s.lines[0].id, qty: 1, condition: 'neuf' }], refund: { method_id: pm('especes') } }, 201);
    expect(t).toMatchObject({ amount_cents: 24167, refunded_cents: 24167, pending_units: 0 }); expect((await stock(V.M)).q).toBe(before.q + 1); expect((await stock(V.M)).v - before.v).toBe(Math.round(cogs / 3));
    expect((await one<any>('SELECT due_cents, (SELECT SUM(amount_cents)::bigint FROM revenue_receipts WHERE revenue_id=r.id) r FROM revenues r WHERE reference=$1', [`STO-${t.number}`]))).toEqual({ due_cents: -24167, r: -24167 });
    expect((await A.responsable_store.post(`${S}/returns`).send({ sale_id: s.id, motive: 'retour', settlement: 'avoir', lines: [{ sale_line_id: s.lines[0].id, qty: 3, condition: 'neuf' }] })).status).toBe(409); expect((await file('responsable_store', `/returns/${t.id}/document`)).body.length).toBeGreaterThan(1000);
    expect((await A.responsable_store.post(`${S}/sales/${s.id}/cancel`).send({ reason: 'Vente avec retour' })).status).toBe(409);
  });
  it('produit en attente de contrôle : hors stock jusqu’à la décision ; défectueux : jamais remis en vente', async () => {
    const before = await stock(V.M); const t = await post('responsable_store', '/returns', { sale_id: s.id, motive: 'produit_defectueux', settlement: 'avoir', lines: [{ sale_line_id: s.lines[0].id, qty: 1, condition: 'en_attente' }, { sale_line_id: s.lines[0].id, qty: 1, condition: 'defectueux' }] }, 201);
    expect(await stock(V.M)).toEqual(before); expect(t).toMatchObject({ amount_cents: 48333, credit_cents: 48333, pending_units: 1 }); P.avoir = t.credit_note_id;
    const pending = t.lines.find((l: any) => l.final_state == null); expect((await A.vendeur.post(`${S}/return-lines/${pending.id}/decide`).send({ state: 'revendable' })).status).toBe(403); await post('magasinier', `/return-lines/${pending.id}/decide`, { state: 'revendable', note: 'Contrôlé, neuf' }); expect((await stock(V.M)).q).toBe(before.q + 1);
    expect((await get('responsable_store', `/sales/${s.id}`)).state).toBe('remboursee');
  });
  it('avoir : règle une vente sans mouvement de caisse, le solde reste disponible ou se rembourse (personne différente)', async () => {
    const bal = async () => (await A.finance.get('/api/treasury')).body; const t0 = JSON.stringify((await bal()).accounts ?? (await bal()));
    await post('vendeur', '/sales', { lines: [line('M', 1, 25000)], payments: [{ credit_note_id: P.avoir, amount_cents: 25000 }] }, 201); expect(JSON.stringify((await bal()).accounts ?? (await bal()))).toBe(t0);
    expect((await get('vendeur', '/credit-notes?open=1')).find((n: any) => n.id === P.avoir).rest_cents).toBe(23333); expect((await A.vendeur.post(`${S}/sales`).send({ lines: [line('M', 1, 25000)], payments: [{ credit_note_id: P.avoir, amount_cents: 25000 }] })).status).toBe(409);
    expect((await A.responsable_store.post(`${S}/credit-notes/${P.avoir}/refund`).send({ method_id: pm('especes') })).body.details.code).toBe('separation'); await post('admin', `/credit-notes/${P.avoir}/refund`, { method_id: pm('especes') }); expect((await get('vendeur', '/credit-notes?open=1')).some((n: any) => n.id === P.avoir)).toBe(false); await balanced();
  });
  it('échange de taille avec différence de prix ; reprise imputée sur un reste dû', async () => {
    const a = await post('vendeur', '/sales', { lines: [line('E', 1, 8000)], payments: cashPay(8000) }, 201); const sBefore = await stock(V.S);
    const t = await post('responsable_store', '/returns', { sale_id: a.id, motive: 'echange_modele', settlement: 'echange', lines: [{ sale_line_id: a.lines[0].id, qty: 1, condition: 'neuf' }], exchange: { lines: [line('S', 1, 25000)], payments: cashPay(17000) } }, 201); expect(t).toMatchObject({ new_sale_cents: 25000, credit_cents: 8000, credit_used_cents: 8000 }); expect((await stock(V.S)).q).toBe(sBefore.q - 1);
    const c = P.credit; const u = await post('responsable_store', '/returns', { sale_id: c.id, motive: 'retour', settlement: 'avoir', lines: [{ sale_line_id: c.lines[0].id, qty: 1, condition: 'endommage' }] }, 201); expect(u).toMatchObject({ amount_cents: 25000, offset_cents: 20000, credit_cents: 5000 }); expect((await get('responsable_store', `/sales/${c.id}`)).rest_cents).toBe(0); await balanced();
  });
  it('retour sans vente d’origine : responsable habilité, motif obligatoire', async () => {
    const b = { motive: 'retour', settlement: 'avoir', lines: [{ variant_id: V.E, qty: 1, unit_amount_cents: 7000, condition: 'neuf' }] }; expect((await A.responsable_store.post(`${S}/returns`).send(b)).status).toBe(400); expect((await A.vendeur.post(`${S}/returns`).send(b)).status).toBe(403);
    expect((await post('responsable_store', '/returns', { ...b, no_sale_reason: 'Ticket perdu par le client' }, 201)).sale_id).toBeNull();
  });
});

describe('Mouvements manuels et inventaire physique', () => {
  it('sorties autorisées avec motif ; types automatiques refusés ; dépassement interdit', async () => {
    const b = await stock(V.E); await post('magasinier', '/moves', { variant_id: V.E, type: 'don', qty: 2, reason: 'Dotation école de loisirs', doc_ref: 'DON-1' }, 201); await post('magasinier', '/moves', { variant_id: V.E, type: 'perte', qty: 1, reason: 'Écharpe déchirée' }, 201); await post('magasinier', '/moves', { variant_id: V.E, type: 'echantillon', qty: 1, reason: 'Salon du sport' }, 201);
    expect((await stock(V.E)).q).toBe(b.q - 4); for (const [x, c] of [[{ type: 'vente', qty: 1 }, 400], [{ type: 'perte', qty: 500 }, 409], [{ type: 'perte', qty: -1 }, 400], [{ type: 'perte', qty: 1, reason: '' }, 400]] as const) expect((await A.magasinier.post(`${S}/moves`).send({ variant_id: V.E, reason: 'Motif valable', ...x })).status).toBe(c);
    expect((await A.vendeur.post(`${S}/moves`).send({ variant_id: V.E, type: 'don', qty: 1, reason: 'Motif valable' })).status).toBe(403); await expect(pool.query('UPDATE store_moves SET qty=1 WHERE id=(SELECT MAX(id) FROM store_moves)')).rejects.toThrow(); await expect(pool.query('DELETE FROM store_moves WHERE id=(SELECT MAX(id) FROM store_moves)')).rejects.toThrow();
  });
  it('écart = physique − théorique ; justification obligatoire ; ventes pendant l’inventaire prises en compte', async () => {
    const i = await post('magasinier', '/inventories', { kind: 'physique', label: 'Mensuel', scope: { category_ids: [cat['Écharpes']], product_ids: [P.maillot.id] } }, 201); const e0 = (await stock(V.E)).q, s0 = (await stock(V.S)).q;
    const rows = i.lines.map((l: any) => ({ variant_id: l.variant_id, counted_qty: l.variant_id === V.E ? e0 - 1 : l.variant_id === V.S ? s0 + 2 : l.theoretical_qty }));
    const c = ok(await A.magasinier.put(`${S}/inventories/${i.id}/counts`).send({ rows })); expect(c.lines.find((l: any) => l.variant_id === V.E).gap).toBe(-1); expect(c.lines.find((l: any) => l.variant_id === V.S).gap).toBe(2); expect((await stock(V.E)).q).toBe(e0);
    await post('vendeur', '/sales', { lines: [line('E', 1, 8000)], payments: cashPay(8000) }, 201); expect((await A.magasinier.post(`${S}/inventories/${i.id}/submit`).send({})).body.details.code).toBe('justification_ecart');
    ok(await A.magasinier.put(`${S}/inventories/${i.id}/counts`).send({ rows: [{ variant_id: V.E, counted_qty: e0 - 1, justification: 'Vol probable' }, { variant_id: V.S, counted_qty: s0 + 2, justification: 'Carton oublié' }] })); await post('magasinier', `/inventories/${i.id}/submit`);
    expect((await get('responsable_store', '/alerts')).map((a: any) => a.type)).toContain('inventaire'); const v = await post('responsable_store', `/inventories/${i.id}/validate`); expect(v).toMatchObject({ status: 'valide', plus: 2, minus: 1 }); expect([(await stock(V.E)).q, (await stock(V.S)).q]).toEqual([e0 - 2, s0 + 2]); await balanced();
  });
  it('archivage et suppression logique : impossibles tant qu’il reste du stock ; restauration', async () => {
    expect((await A.responsable_store.post(`${S}/products/${P.echarpe.id}/archive`).send({ reason: 'Fin de série' })).status).toBe(409); const p = await post('responsable_store', '/products', { name: 'Drapeau', category_id: cat['Drapeaux'], sale_price_cents: 5000 }, 201);
    await post('responsable_store', `/products/${p.id}/archive`, { reason: 'Fin de série' }); expect((await get('responsable_store', '/products?scope=archives')).map((x: any) => x.id)).toEqual([p.id]); await post('responsable_store', `/products/${p.id}/restore`); await post('responsable_store', `/products/${p.id}/delete`, { reason: 'Créé par erreur' }); expect((await get('responsable_store', '/products')).some((x: any) => x.id === p.id)).toBe(false); expect(await q('SELECT 1 FROM store_products WHERE id=$1', [p.id])).toHaveLength(1);
  });
});

describe('Chiffres, rentabilité et synchronisation', () => {
  it('tableau de bord, rentabilité, finances et indicateurs donnent le même chiffre d’affaires, recalculé à la main', async () => {
    const d = await get('responsable_store', `/dashboard?period=custom&from=${start}&to=${today}`); const p = await get('finance', `/profitability?period=custom&from=${start}&to=${today}`); const r = await balanced();
    const hand = (await one<any>(`SELECT (SELECT SUM(l.qty*l.unit_price_cents) FROM store_sale_lines l JOIN store_sales s ON s.id=l.sale_id WHERE s.status='validee')::bigint gross, (SELECT SUM(discount_cents) FROM store_sales WHERE status='validee')::bigint discount, (SELECT SUM(amount_cents) FROM store_returns)::bigint returns,
      (SELECT SUM(cogs_cents) FROM store_sales WHERE status='validee')::bigint cogs, (SELECT SUM(cogs_cents) FROM store_returns)::bigint back, (SELECT SUM(adjust_cents) FROM store_moves)::bigint adj, (SELECT SUM(due_cents) FROM revenues WHERE data_origin='store' AND NOT cancelled)::bigint fin`))!;
    const net = hand.gross - hand.discount - hand.returns, cogs = hand.cogs - hand.back + hand.adj; expect(hand.fin).toBe(net);
    for (const x of [d.sales, p.pnl]) expect([x.gross, x.discount, x.returns, x.net, x.cogs, x.margin_cents]).toEqual([hand.gross, hand.discount, hand.returns, net, cogs, net - cogs]); expect(r.sales.finance_net).toBe(net); expect(p.pnl.on_cost_pct).toBe(Math.round(((net - cogs) / cogs) * 10000) / 100); expect(p.pnl.on_sales_pct).toBe(Math.round(((net - cogs) / net) * 10000) / 100);
    for (const k of ['products', 'categories', 'sellers', 'sizes']) expect(p[k].reduce((a: number, x: any) => a + x.net, 0), k).toBe(net);
    // le stock s'explique : ouverture + mouvements = clôture, égale à la valeur des fiches
    expect(p.bridge.moves.reduce((a: number, m: any) => a + m.value, p.bridge.opening.value)).toBe(p.bridge.closing.value); expect(d.stock_value_cents).toBe(p.bridge.closing.value);
    // pertes, dons et écarts séparés de la marge ; charges du département ajoutées au résultat réel
    expect(p.pnl.commercial_cents).toBe(p.pnl.margin_cents - p.pnl.losses_cents - p.pnl.gifts_cents + p.pnl.inventory_gap_cents - p.pnl.purchase_gap_cents); expect(p.pnl.gifts_cents).toBeGreaterThan(0);
    const dep = (await one<any>('SELECT department_id d FROM store_settings'))!.d; const chg = (await one<any>(`SELECT id FROM categories WHERE code='STO_CHG'`))!.id;
    ok(await A.finance.post('/api/expenses').send({ category_id: chg, department_id: dep, commitment_date: today, committed_cents: 12345, invoiced_cents: 12345, invoice_date: today, due_date: today, notes: 'Loyer du stand' }), 201);
    const p2 = await get('finance', `/profitability?period=custom&from=${start}&to=${today}`); expect(p2.pnl).toMatchObject({ margin_cents: p.pnl.margin_cents, other_charges_cents: 12345, net_result_cents: p.pnl.commercial_cents - 12345 });
    const k = ok(await A.finance.get(`/api/kpis?month=${monthStart(today)}`)); const by = Object.fromEntries(k.items.map((i: any) => [i.definition.code, i])); const m = (await get('finance', '/profitability?period=month')).pnl;
    expect([by.M1.mensuel.value, by.M2.mensuel.value, by.M3.mensuel.value, by.M4.mensuel.value]).toEqual([m.net, m.on_sales_pct, m.net_result_cents, p.bridge.closing.value]); expect(by.M1.mensuel.display).toBe(m.net / 100);
  });
  it('filtres par période, produit, catégorie et vendeur', async () => {
    const all = (await get('finance', '/dashboard?period=month')).sales; const one1 = (await get('finance', `/dashboard?period=month&product=${P.maillot.id}`)).sales, two = (await get('finance', `/dashboard?period=month&product=${P.echarpe.id}`)).sales; expect(one1.net + two.net).toBe(all.net); expect((await get('finance', `/dashboard?period=month&category=${cat['Écharpes']}`)).sales.net).toBe(two.net);
    const sellers = (await get('responsable_store', '/meta')).sellers; let n = 0; for (const s of sellers) n += (await get('finance', `/dashboard?period=month&seller=${s.id}`)).sales.count; expect(n).toBe(all.count); const y = await get('finance', `/dashboard?from=${addDays(start, -40)}&to=${addDays(start, -30)}&period=custom`); expect([y.sales.net, y.sales.basket_cents]).toEqual([0, null]);
    expect((await get('vendeur', '/dashboard')).sales.net).toBeUndefined(); expect((await get('vendeur', '/dashboard')).stock_value_cents).toBeUndefined();
  });
  it('réapprovisionnement et alertes : créées, puis résolues seules quand la cause disparaît', async () => {
    const rep = await get('responsable_store', '/replenishment'); expect(rep.find((r: any) => r.variant_id === V.L)).toMatchObject({ state: 'rupture', supplier: null }); expect(rep.find((r: any) => r.variant_id === V.L).suggested).toBeGreaterThan(0);
    const a = (await one<any>(`SELECT * FROM alerts WHERE origin='store' AND dedup_key='store|rupture|${P.maillot.id}'`))!; expect(a.status).toBe('ouverte');
    const r = await post('responsable_store', '/direct-purchases', { supplier_id: supplier, invoice_no: 'TK-3', lines: [{ variant_id: V.L, qty: 10, unit_cost_cents: 15500 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`); expect((await one<any>('SELECT status FROM alerts WHERE id=$1', [a.id]))!.status).toBe('resolue'); expect((await A.dg.get('/api/alerts')).status).toBe(200);
  });
  it('commande fournisseur en retard de livraison : alerte', async () => {
    const o = await post('responsable_store', '/purchase-orders', { supplier_id: supplier, order_date: addDays(today, -20), expected_date: addDays(today, -5), lines: [{ variant_id: V.S, qty: 5, unit_cost_cents: 15000 }], submit: true }, 201); await post('president', `/purchase-orders/${o.id}/validate`); await post('responsable_store', `/purchase-orders/${o.id}/order`, { date: addDays(today, -19) });
    expect((await get('responsable_store', '/alerts')).find((x: any) => x.type === 'commande').reason).toContain(o.number); expect((await get('responsable_store', '/purchase-orders?status=a_recevoir')).rows[0].late).toBe(true); await post('responsable_store', `/purchase-orders/${o.id}/cancel`, { reason: 'Fournisseur en rupture' }); expect((await one<any>('SELECT cancelled FROM expenses WHERE id=$1', [(await one<any>('SELECT id FROM expenses WHERE reference=$1', [`STO-${o.number}`]))!.id]))!.cancelled).toBe(true); expect((await get('responsable_store', '/alerts')).some((x: any) => x.type === 'commande')).toBe(false);
  });
  it('FIFO : le changement de méthode conserve la valeur ; les ventes suivantes consomment les lots dans l’ordre', async () => {
    const before = (await get('finance', '/summary')).stock_value_cents; const st = meta.settings; const body = { store_name: st.store_name, cash_account_id: st.cash_account_id, near_min_pct: 20, seller_max_discount_pct: 10, separation_duties: true, receipt_footer: 'Merci', valuation: 'fifo' };
    ok(await A.admin.put(`${S}/settings`).send(body)); expect((await get('finance', '/summary')).stock_value_cents).toBe(before); const l0 = await stock(V.L); const r = await post('responsable_store', '/direct-purchases', { supplier_id: supplier, invoice_no: 'TK-4', lines: [{ variant_id: V.L, qty: 5, unit_cost_cents: 20000 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`);
    const s = await post('responsable_store', '/sales', { lines: [line('L', l0.q + 1, 25000)], payments: cashPay(25000 * (l0.q + 1)) }, 201); expect(s.cogs_cents).toBe(l0.v + 20000); expect(await stock(V.L)).toEqual({ q: 4, v: 80000 }); const layers = (await one<any>('SELECT SUM(qty_left)::int q, SUM(value_left_cents)::bigint v FROM store_layers WHERE variant_id=$1', [V.L]))!; expect(layers).toEqual({ q: 4, v: 80000 }); await balanced(); ok(await A.admin.put(`${S}/settings`).send({ ...body, valuation: 'cmp' })); await balanced();
  });
  it('période clôturée : aucune opération du Store à une date de ce mois', async () => {
    const m = monthStart(start); await q(`INSERT INTO periods(club_id,month,status) SELECT id,$1,'cloturee' FROM clubs ON CONFLICT (club_id,month) DO UPDATE SET status='cloturee'`, [m]);
    expect((await A.responsable_store.post(`${S}/sales`).send({ sale_date: addDays(m, 5), lines: [line('M', 1, 25000)], payments: cashPay(25000) })).status).toBe(423); expect((await A.responsable_store.post(`${S}/moves`).send({ variant_id: V.M, type: 'perte', qty: 1, reason: 'Trop ancien', date: addDays(m, 5) })).status).toBe(423);
  });
});

describe('Droits d’accès et contrôle interne', () => {
  it('chaque profil n’accède qu’à ses fonctions', async () => {
    const M: [string, string, string[]][] = [
      ['GET', '/products', ['admin', 'responsable_store', 'magasinier', 'vendeur', 'tresorier', 'finance', 'president', 'dg', 'auditeur']], ['GET', '/stock', ['admin', 'responsable_store', 'magasinier', 'tresorier', 'finance', 'president', 'dg', 'auditeur']], ['GET', '/sales', ['admin', 'responsable_store', 'vendeur', 'tresorier', 'finance', 'president', 'dg', 'auditeur']],
      ['GET', '/profitability', ['admin', 'responsable_store', 'tresorier', 'finance', 'president', 'dg', 'auditeur']], ['GET', '/reconciliation', ['admin', 'responsable_store', 'tresorier', 'finance', 'president', 'dg', 'auditeur']], ['GET', '/customers', ['admin', 'responsable_store']], ['GET', '/journal', ['admin', 'responsable_store', 'president', 'dg', 'auditeur']],
      ['POST', '/sales', ['admin', 'responsable_store', 'vendeur']], ['POST', '/moves', ['admin', 'responsable_store', 'magasinier']], ['POST', '/products', ['admin', 'responsable_store']], ['POST', '/suppliers', ['admin', 'responsable_store']], ['POST', '/purchase-orders', ['admin', 'responsable_store']], ['POST', '/returns', ['admin', 'responsable_store']], ['POST', '/inventories', ['admin', 'responsable_store', 'magasinier']], ['POST', '/setup', ['admin']], ['POST', '/payment-methods', ['admin']], ['POST', '/purchase-invoices/999/payments', ['admin', 'tresorier', 'finance']], ['POST', '/sales/999/cancel', ['admin', 'responsable_store', 'president', 'dg']],
    ];
    for (const [m, path, allowed] of M) for (const who of ['admin', ...ROLES]) { const r = m === 'GET' ? await A[who].get(S + path) : await A[who].post(S + path).send({ bidon: true }); expect(r.status === 403, `${who} ${m} ${path} → ${r.status}`).toBe(!allowed.includes(who)); }
    expect((await request(app).get(`${S}/products`)).status).toBe(401);
  });
  it('coûts et marges jamais transmis au vendeur ni au magasinier ; un vendeur ne liste que ses ventes', async () => {
    for (const [who, paths] of [['vendeur', ['/products', `/products/${P.maillot.id}`, '/sellable', '/dashboard', '/sales', `/sales/${P.credit.id}`]], ['magasinier', ['/stock', '/moves', '/replenishment', '/inventories', '/inventories/1', '/receptions', '/purchase-orders', '/purchase-orders/1', '/returns', '/returns/1', '/reports/stock', '/reports/mouvements']]] as const)
      for (const p of paths) { const t = JSON.stringify(await get(who, p)); expect(t, `${who} ${p}`).not.toMatch(/cogs|margin|unit_cost|"cost|purchase_price_cents|stock_value|"value_cents|valeur au coût/i); }
    const mine = await get('vendeur', '/sales?limit=200'); expect(new Set(mine.rows.map((s: any) => s.seller))).toEqual(new Set(['U vendeur'])); const other = (await get('responsable_store', '/sales?limit=200')).rows.find((s: any) => s.seller === 'U vendeur2'); expect((await get('vendeur', `/sales?q=${other.number}`)).rows).toHaveLength(1);
  });
  it('profil limité à un autre département : Store fermé', async () => {
    const dep = (await one<any>(`SELECT id FROM departments WHERE name<>'Store officiel' ORDER BY id LIMIT 1`))!.id; const u = ok(await A.admin.post('/api/users').send({ email: 'limite@s.test', full_name: 'Limité', role: 'responsable_store', password: PW, department_ids: [dep], departments: [dep] }), 201); await q('UPDATE users SET departments=$2 WHERE id=$1', [u.id, [dep]]).catch(() => null);
    const a = await login('limite@s.test'); const me = (await a.get('/api/auth/me')).body; if (me.user?.departments ?? me.departments) expect((await a.get(`${S}/products`)).status).toBe(403);
  });
  it('journal d’audit : utilisateur, date, ancienne et nouvelle valeur ; données personnelles masquées', async () => {
    const d = await get('responsable_store', `/products/${P.echarpe.id}`); ok(await A.responsable_store.put(`${S}/products/${d.id}`).send({ sku: d.sku, name: d.name, category_id: d.category_id, purchase_price_cents: 4000, sale_price_cents: 9000, min_stock: 5, max_stock: 30 }));
    const j = (await get('auditeur', '/journal?entity=store_products')).rows[0]; expect(j).toMatchObject({ action: 'update' }); expect(j.user_label).toMatch(/^U responsable_store/); expect([j.before.sale_price_cents, j.after.sale_price_cents]).toEqual([8000, 9000]); expect(j.at).toBeTruthy(); expect(JSON.stringify(await q(`SELECT before, after FROM audit_log WHERE entity='store_customers'`))).not.toMatch(/0612345678|06 12 34 56 78/);
    for (const a of ['vente', 'validation', 'annulation', 'retour', 'facture', 'paiement_fournisseur', 'mouvement', 'correction_paiement']) expect(await q(`SELECT 1 FROM audit_log WHERE entity LIKE 'store%' AND action=$1 LIMIT 1`, [a]), a).toHaveLength(1);
  });
});

describe('Clients', () => {
  it('recherche par nom, téléphone ou numéro de commande ; fiche avec totaux ; coordonnées masquées en caisse', async () => {
    const o = (await one<any>(`SELECT number FROM store_orders WHERE status='livree'`))!.number; for (const t of ['essai', '0612345678', '5678', o]) expect((await get('responsable_store', `/customers?q=${encodeURIComponent(t)}`)).rows.map((k: any) => k.code), t).toEqual([P.client.code]);
    const l = (await get('vendeur', '/customers/search?q=essai'))[0]; expect(l.phone).toBe('•••• 5678'); expect(l.email).toBeUndefined(); const k = await get('responsable_store', `/customers/${P.client.id}`); const sum = (await one<any>(`SELECT SUM(net_cents)::bigint s, COUNT(*)::int n FROM store_sales WHERE customer_id=$1 AND status='validee'`, [P.client.id]))!; expect(k).toMatchObject({ sales_count: sum.n, orders_count: 1, last_purchase: today, total_net_cents: sum.s - 25000 });
  });
  it('effacement des données personnelles à la demande, ventes conservées', async () => {
    const k = await post('vendeur', '/customers', { last_name: 'Aeffacer', phone: '0699999999' }, 201); const s = await post('vendeur', '/sales', { customer_id: k.id, lines: [line('M', 1, 25000)], payments: cashPay(25000) }, 201); await post('responsable_store', `/customers/${k.id}/anonymize`, { reason: 'Demande du client' });
    expect(await q('SELECT 1 FROM store_customers WHERE phone=$1', ['0699999999'])).toEqual([]); expect((await get('responsable_store', `/sales/${s.id}`)).customer).toBe('Client anonymisé'); const x = await A.responsable_store.get(`${S}/customers/export`).buffer().parse(binary); expect(x.body.subarray(0, 2).toString()).toBe('PK');
  });
});

describe('Rapports PDF et Excel', () => {
  it('chaque rapport s’affiche et s’exporte ; les montants Excel sont des nombres', async () => {
    const list = await get('responsable_store', '/reports'); expect(list).toHaveLength(14); const P0 = `period=custom&from=${start}&to=${today}`;
    for (const r of list) {
      const j = await get('responsable_store', `/reports/${r.key}?${P0}`); expect(j.sections.length, r.key).toBeGreaterThan(0); const pdf = await file('responsable_store', `/reports/${r.key}?format=pdf&${P0}`); expect(pdf.body.subarray(0, 5).toString(), r.key).toBe('%PDF-');
      const x = await file('responsable_store', `/reports/${r.key}?format=xlsx&${P0}`); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body); expect(wb.worksheets.length, r.key).toBe(j.sections.length + 1);
      if (r.key === 'ventes') { const ws = wb.worksheets[1]; const col = (ws.getRow(1).values as any[]).findIndex((h) => String(h).startsWith('Net')); expect(typeof ws.getRow(2).getCell(col).value).toBe('number'); }
    }
    expect((await get('magasinier', '/reports')).map((r: any) => r.key)).toEqual(['stock', 'mouvements', 'inventaires', 'ruptures', 'equipements']); expect((await A.magasinier.get(`${S}/reports/rentabilite`)).status).toBe(403); expect((await A.responsable_store.get(`${S}/reports/inconnu`)).status).toBe(404);
  });
  it('stock à une date passée, et états PDF du club', async () => {
    const r = await get('responsable_store', `/reports/stock?as_of=${start}`); expect(JSON.stringify(r)).toContain('Maillot Najah Souss'); const e = ok(await A.finance.get('/api/etats')); const text = JSON.stringify(e); expect(text).toContain('store_rentabilite');
    const p = await A.finance.post('/api/etats/pdf').send({ etats: ['store_rentabilite', 'store_stock', 'recettes'], from: monthStart(today), to: today }).buffer().parse(binary); expect(p.status, p.body.toString().slice(0, 200)).toBe(200); expect(p.body.subarray(0, 5).toString()).toBe('%PDF-');
  });
  it('tableau de bord général, trésorerie et rapports existants fonctionnent avec les opérations du Store', async () => {
    for (const p of ['/api/dashboard', '/api/treasury', '/api/treasury/forecast', '/api/revenues', '/api/expenses', `/api/reconciliation?account_id=${cash}`, '/api/risks', '/api/alerts']) { const r = await A.admin.get(p); expect(r.status, `${p} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200); }
  });
});
