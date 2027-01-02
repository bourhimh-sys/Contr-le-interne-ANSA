// Tailles libres, anciennes commandes et stock initial : les douze tests demandés par le club et leurs cas limites.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';
import { COLUMNS } from '../src/lib/store-import.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store'; const ago = (n: number) => addDays(today, -n);
type Agent = ReturnType<typeof request.agent>; const A: Record<string, Agent> = {};
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 900)).toBe(status); return r.body; };
const post = async (who: string, path: string, body: any = {}, status = 200) => ok(await A[who].post(S + path).send(body), status); const put = async (who: string, path: string, body: any = {}) => ok(await A[who].put(S + path).send(body));
const get = async (who: string, path: string) => ok(await A[who].get(S + path)); const raw = (who: string, path: string, body: any = {}) => A[who].post(S + path).send(body);
const stock = async (productId: number, space?: string) => (await one<any>('SELECT COALESCE(SUM(stock_qty),0)::int n FROM store_variants WHERE product_id=$1 AND ($2::text IS NULL OR space=$2)', [productId, space ?? null]))!.n;
const totals = async () => (await one<any>(`SELECT (SELECT COUNT(*) FROM store_moves)::int moves, (SELECT COALESCE(SUM(stock_qty),0) FROM store_variants)::int qty, (SELECT COUNT(*) FROM expenses)::int expenses, (SELECT COUNT(*) FROM expense_payments)::int payments`))!;
const treasury = async () => (await one<any>(`SELECT COALESCE(SUM(p.amount_cents),0)::bigint s FROM expense_payments p JOIN bank_accounts a ON a.id=p.account_id WHERE p.payment_date>=a.opening_date`))!.s;
let meta: any, bank: number, supplier: number; const size: Record<string, number> = {}; const P: Record<string, any> = {};
const L = (p: string, s: string | null, qty: number, received: number, price: number | null, x: any = {}) => ({ product_id: P[p].id, size_id: s ? size[s] : null, space: P[p].destination, qty, received, unit_cost_cents: price, ...x });
const hist = (x: any) => ({ supplier_id: supplier, order_date: ago(400), finance: 'aucune', submit: true, ...x });
const old = async (x: any, v: any = {}) => { const o = await post('responsable_store', '/history/orders', hist(x), 201); return post('president', `/purchase-orders/${o.id}/validate`, v); };
const initial = async (lines: any[], date = today, x: any = {}) => { const i = await post('magasinier', '/initial', { date, lines, submit: true, ...x }, 201); return post('president', `/inventories/${i.id}/validate`); };
const loadMeta = async () => { meta = await get('responsable_store', '/meta'); for (const s of meta.sizes) size[s.label] = s.id; };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club Historique Test', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@x.test');
  for (const role of ['president', 'finance', 'responsable_store', 'magasinier', 'vendeur']) { ok(await A.admin.post('/api/users').send({ email: `${role}@x.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@x.test`); }
  bank = (await one<any>(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) SELECT id,'Banque','banque',$1,50000000 FROM clubs RETURNING id`, [start]))!.id;
  ok(await A.admin.post('/api/school/setup').send({ start_date: start })); await post('admin', '/setup', { start_date: start, bank_account_id: bank }, 201); await loadMeta();
  supplier = (await post('responsable_store', '/suppliers', { name: 'Équipementier fictif', payment_days: 30 }, 201)).id;
  const cat = (n: string) => meta.categories.find((c: any) => c.name === n).id; const mk = async (k: string, d: any) => { P[k] = await post('responsable_store', '/products', { sale_price_cents: 0, category_id: cat('Équipements sportifs'), ...d }, 201); };
  await mk('maillot', { name: 'Maillot officiel', sku: 'MO-1', category_id: cat('Maillots officiels'), sale_price_cents: 25000, destination: 'store', variants: ['M', 'L'].map((s) => ({ size_id: size[s] })) }); await mk('ballon', { name: 'Ballon', destination: 'premiere' });
  await mk('surv', { name: 'Survêtement', destination: 'jeunes', variants: [{ size_id: size.S }] }); await mk('ecole', { name: 'Tenue école', destination: 'ecole', school_kind: 'tenue' });
});
afterAll(async () => { await pool.end(); });

describe('Gestion des tailles', () => {
  it('1. création libre : tailles isolées, par lot, sans limite de nombre ni doublon', async () => {
    await post('responsable_store', '/sizes', { label: '3XS', family: 'Textile adulte' }, 201); const b = await post('responsable_store', '/sizes/batch', { family: 'Chaussures', labels: ['36', '37', '38', ' 37 ', ''] }, 201); expect(b.created.map((s: any) => s.label)).toEqual(['36', '37', '38']); expect(b.skipped).toEqual(['37']);
    expect((await post('responsable_store', '/sizes/batch', { family: 'Fournisseur', labels: Array.from({ length: 150 }, (_, i) => `REF-${i}`) }, 201)).created).toHaveLength(150);
    const r = await raw('responsable_store', '/sizes', { label: 'xl' }); expect(r.status).toBe(409); expect(r.body.error).toMatch(/« XL » existe déjà/); for (const who of ['vendeur', 'magasinier']) expect((await raw(who, '/sizes', { label: 'Z' })).status).toBe(403); await loadMeta();
  });
  it('2. plusieurs tailles sur un même produit, produit sans taille, stock propre à chaque combinaison', async () => {
    const c = meta.categories[0].id; P.chaussure = await post('responsable_store', '/products', { name: 'Chaussures', category_id: c, sale_price_cents: 0, destination: 'premiere', variants: ['36', '37', '38'].flatMap((s) => ['Noir', 'Blanc'].map((color) => ({ size_id: size[s], color }))) }, 201); expect(P.chaussure.variants).toHaveLength(6);
    await initial([L('chaussure', '36', 4, 0, null, { color: 'Noir' }), L('chaussure', '37', 2, 0, null, { color: 'Blanc' })].map(({ received, ...l }) => l), ago(300)); const p = await get('responsable_store', `/products/${P.chaussure.id}`);
    expect(p.variants.filter((v: any) => v.stock_qty ?? v.qty).map((v: any) => [v.size, v.color, v.stock_qty ?? v.qty])).toEqual([['36', 'Noir', 4], ['37', 'Blanc', 2]]); expect(P.ballon.variants).toHaveLength(1); expect(P.ballon.variants[0].size ?? null).toBeNull();
  });
  it('3. renommer une taille utilisée garde ses mouvements ; désactivation, suppression protégée, ordre et catégories', async () => {
    const before = await q(`SELECT m.* FROM store_moves m JOIN store_variants v ON v.id=m.variant_id WHERE v.size_id=$1 ORDER BY m.id`, [size['36']]); expect(before).toHaveLength(1);
    await put('responsable_store', `/sizes/${size['36']}`, { label: 'EU 36' }); expect(await q(`SELECT m.* FROM store_moves m JOIN store_variants v ON v.id=m.variant_id WHERE v.size_id=$1 ORDER BY m.id`, [size['36']])).toEqual(before);
    expect((await get('magasinier', `/moves?product=${P.chaussure.id}&period=custom&from=${ago(500)}&to=${today}`)).rows.map((m: any) => m.label).join()).toContain('EU 36'); expect((await one<any>(`SELECT before->>'label' b, after->>'label' a FROM audit_log WHERE entity='store_sizes' AND action='renommage'`))).toEqual({ b: '36', a: 'EU 36' });
    const d = await raw('responsable_store', `/sizes/${size['36']}/delete`); expect(d.status).toBe(409); expect(d.body.error).toMatch(/désactivez-la/); await put('responsable_store', `/sizes/${size['36']}`, { label: 'EU 36', active: false }); expect(await stock(P.chaussure.id)).toBe(6);
    await post('responsable_store', `/sizes/${size['REF-0']}/delete`); await loadMeta(); expect(meta.sizes.some((s: any) => s.label === 'REF-0')).toBe(false); expect(meta.sizes.find((s: any) => s.label === 'EU 36')).toMatchObject({ active: false, family: 'Chaussures', products: 1 });
    const ids = meta.sizes.map((s: any) => s.id).reverse(); await put('responsable_store', '/sizes/order', { ids }); expect((await get('responsable_store', '/meta')).sizes.map((s: any) => s.id)).toEqual(ids); expect((await A.responsable_store.put(`${S}/sizes/order`).send({ ids: ids.slice(1) })).status).toBe(409);
    const k = meta.categories[0].id; await put('responsable_store', `/categories/${k}/sizes`, { size_ids: [size.M] }); await post('responsable_store', '/sizes', { label: '50 bis', category_id: k }, 201); expect((await get('responsable_store', '/meta')).sizes.filter((s: any) => s.category_ids.includes(k)).map((s: any) => s.label).sort()).toEqual(['50 bis', 'M']); await put('responsable_store', `/categories/${k}/sizes`, { size_ids: [size.M, size['37']] }); expect((await get('responsable_store', '/meta')).sizes.filter((s: any) => s.category_ids.includes(k)).map((s: any) => s.label).sort()).toEqual(['37', 'M']);
  });
});

describe('Anciennes commandes', () => {
  it('4. plusieurs articles et espaces, brouillon sans effet, informations partielles acceptées', async () => {
    const t = await totals(); const o = await post('responsable_store', '/history/orders', { order_date: null, invoice_date: ago(390), lines: [L('maillot', 'M', 10, 10, 15000, { discount_cents: 5000 }), L('ballon', null, 5, 5, null), L('surv', 'L', 4, 0, 30000, { color: 'Bleu' })], finance: 'aucune' }, 201);
    expect(o).toMatchObject({ status: 'brouillon', origin: 'historique', supplier: 'Fournisseur non renseigné', order_date: ago(390), total_cents: 145000 + 120000 }); expect(o.number).toMatch(/^CDH-/); expect(o.history.estimated).toMatch(/commande/); expect(o.lines.map((l: any) => [l.hist_received, l.cost_unknown])).toEqual([[10, false], [5, true], [0, false]]); expect(await totals()).toEqual(t);
    const e = await put('responsable_store', `/history/orders/${o.id}`, { order_date: ago(395), notes: 'Corrigée', lines: [L('maillot', 'M', 12, 12, 15000)], finance: 'aucune' }); expect(e.lines).toHaveLength(1); expect((await A.responsable_store.put(`${S}/purchase-orders/${o.id}`).send({ supplier_id: supplier, lines: [{ variant_id: P.maillot.variants[0].id, qty: 1, unit_cost_cents: 1 }] })).status).toBe(409);
    expect((await raw('president', `/purchase-orders/${o.id}/validate`)).status).toBe(409); for (const [b, m] of [[{ lines: [L('maillot', 'M', 2, 3, 1)] }, /dépasse la quantité/], [{ order_date: null, lines: [L('maillot', 'M', 2, 0, 1)] }, /au moins une date/], [{ received_on: ago(500), lines: [L('maillot', 'M', 2, 2, 1)] }, /antérieure/], [{ order_date: addDays(today, 2), lines: [L('maillot', 'M', 2, 2, 1)] }, /futur/]] as const) { const r = await raw('responsable_store', '/history/orders', hist(b)); expect(r.status).toBe(400); expect(r.body.error).toMatch(m); }
    for (const who of ['vendeur', 'magasinier', 'finance']) expect((await raw(who, '/history/orders', hist({ lines: [L('maillot', 'M', 1, 1, 1)] }))).status).toBe(403);
    await post('responsable_store', `/purchase-orders/${o.id}/cancel`, { reason: 'Saisie d’essai' }); await post('responsable_store', `/purchase-orders/${o.id}/delete`);
  });
  it('5. totalement réceptionnée : stock, dates réelles, dépense facturée et payée sans toucher la trésorerie d’avant l’ouverture', async () => {
    const before = await treasury(); const o = await post('responsable_store', '/history/orders', hist({ origin_ref: 'BC-17', received_on: ago(380), invoice_ref: 'F-889', invoice_date: ago(378), payment_status: 'paye', payment_method: 'Chèque', account_id: bank, paid_on: ago(370), finance: 'creer', stated_total_cents: 375000, lines: [L('maillot', 'M', 20, 20, 15000), L('surv', 'S', 3, 3, 25000)] }), 201);
    expect((await raw('responsable_store', `/purchase-orders/${o.id}/validate`)).status).toBe(403); const v = await post('president', `/purchase-orders/${o.id}/validate`); expect(v).toMatchObject({ status: 'receptionnee', order_date: ago(400), ordered_on: ago(400), invoiced_cents: 375000, paid_cents: 375000 }); expect(v.lines.map((l: any) => l.integrated)).toEqual([20, 3]);
    expect(await stock(P.maillot.id)).toBe(20); expect(await stock(P.surv.id)).toBe(3); const m = (await q<any>(`SELECT type, move_date, qty FROM store_moves WHERE doc_ref=$1 ORDER BY id`, [v.receptions[0].number])); expect(m).toEqual([{ type: 'reception', move_date: ago(380), qty: 20 }, { type: 'reception', move_date: ago(380), qty: 3 }]);
    const e = await q<any>(`SELECT invoice_date, invoiced_cents, data_origin, d.name dep FROM expenses e LEFT JOIN departments d ON d.id=e.department_id WHERE reference LIKE $1 ORDER BY e.id`, [`STO-${o.number}%`]); expect(e).toEqual([{ invoice_date: ago(378), invoiced_cents: 75000, data_origin: 'store', dep: 'Formation' }, { invoice_date: ago(378), invoiced_cents: 300000, data_origin: 'store', dep: 'Store officiel' }]); expect(await treasury()).toBe(before);
    const edit = await A.responsable_store.put(`${S}/history/orders/${o.id}`).send(hist({ lines: [L('maillot', 'M', 1, 1, 1)] })); expect(edit.status).toBe(409); await expect(pool.query('UPDATE store_moves SET qty=1 WHERE doc_ref=$1', [v.receptions[0].number])).rejects.toThrow(/ne peut pas être modifiée/);
  });
  it('6. partiellement réceptionnée : seules les quantités reçues entrent, le solde reste à recevoir puis se réceptionne', async () => {
    const o = await old({ origin_ref: 'BC-18', received_on: ago(350), finance: 'creer', lines: [L('ballon', null, 10, 4, 20000)] }); expect(o).toMatchObject({ status: 'partielle', received_units: 4, units: 10, invoiced_cents: 80000, to_invoice_cents: 120000 }); expect(o.lines[0].left).toBe(6); expect(await stock(P.ballon.id)).toBe(4);
    const r = await post('magasinier', `/purchase-orders/${o.id}/receptions`, { lines: [{ order_line_id: o.lines[0].id, qty_received: 6 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`); expect((await get('responsable_store', `/purchase-orders/${o.id}`)).status).toBe('receptionnee'); expect(await stock(P.ballon.id)).toBe(10);
  });
  it('7. non réceptionnée : aucune entrée en stock, commande à recevoir', async () => {
    const t = await totals(); const o = await old({ origin_ref: 'BC-19', lines: [L('ballon', null, 7, 0, 20000)] }); expect(o).toMatchObject({ status: 'commandee', received_units: 0, expense_ref: null }); expect(o.receptions).toEqual([]); expect(await totals()).toEqual(t);
    expect((await get('magasinier', '/purchase-orders?status=a_recevoir')).rows.map((x: any) => x.id)).toContain(o.id); const seen = await get('magasinier', `/purchase-orders/${o.id}`); expect(JSON.stringify(seen)).not.toMatch(/20000|140000/);
  });
  it('dépense déjà enregistrée : signalée avant création, puis rattachée sans double compte', async () => {
    const tp = (await one<any>('SELECT third_party_id t FROM store_suppliers WHERE id=$1', [supplier]))!.t; const e = (await one<any>(`INSERT INTO expenses(club_id,reference,third_party_id,category_id,commitment_date,committed_cents,invoiced_cents,invoice_date) SELECT c.id,'DEP-OLD',$1,(SELECT id FROM categories WHERE kind='depense' LIMIT 1),$2,60000,60000,$2 FROM clubs c RETURNING id`, [tp, ago(200)]))!.id;
    const b = { origin_ref: 'BC-20', order_date: ago(205), lines: [L('ballon', null, 3, 3, 20000)] }; const o = await post('responsable_store', '/history/orders', hist({ ...b, finance: 'creer' }), 201); const r = await raw('president', `/purchase-orders/${o.id}/validate`); expect(r.status).toBe(409); expect(r.body.details.code).toBe('depense_similaire'); expect(r.body.error).toMatch(/DEP-OLD/); const t = await totals();
    await post('president', `/purchase-orders/${o.id}/reject`, { reason: 'Dépense déjà saisie' }); expect((await get('responsable_store', `/history/expenses?supplier=${supplier}`)).map((x: any) => x.reference)).toEqual(['DEP-OLD']);
    await put('responsable_store', `/history/orders/${o.id}`, hist({ ...b, finance: 'existante', expense_id: e })); const v = await post('president', `/purchase-orders/${o.id}/validate`); expect(v.history.expense_reference).toBe('DEP-OLD'); expect((await totals()).expenses).toBe(t.expenses); expect((await raw('responsable_store', `/purchase-orders/${o.id}/invoices`, { invoice_no: 'X1', invoice_date: today, amount_cents: 60000 })).status).toBe(409);
  });
  it('correction par annulation tracée de la réception, jamais par modification', async () => {
    const o = await old({ origin_ref: 'BC-21', received_on: ago(340), lines: [L('ballon', null, 5, 5, 20000)] }); const n = await stock(P.ballon.id); await post('president', `/receptions/${o.receptions[0].id}/cancel`, { reason: 'Quantité mal relevée' }); expect(await stock(P.ballon.id)).toBe(n - 5);
    const r = await post('magasinier', `/purchase-orders/${o.id}/receptions`, { reception_date: ago(340), lines: [{ order_line_id: o.lines[0].id, qty_received: 3 }] }, 201); await post('magasinier', `/receptions/${r.id}/validate`); expect(await stock(P.ballon.id)).toBe(n - 2); expect(await q(`SELECT qty FROM store_moves m WHERE variant_id=$1 AND move_date=$2 ORDER BY id`, [o.lines[0].variant_id, ago(340)])).toEqual([{ qty: 5 }, { qty: -5 }, { qty: 3 }]);
    const j = await get('president', `/history/journal/store_purchase_orders/${o.id}`); expect(j.map((x: any) => x.action)).toEqual(expect.arrayContaining(['create', 'soumission', 'validation', 'integration', 'annulation'])); expect(j.every((x: any) => x.user_label && x.at)).toBe(true);
  });
});

describe('Import Excel', () => {
  const file = async (rows: Record<string, any>[], headers = COLUMNS.map((c) => c.header)) => { const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Commandes'); ws.addRow(headers); for (const r of rows) ws.addRow(COLUMNS.map((c) => r[c.key] ?? null)); return Buffer.from(await wb.xlsx.writeBuffer()); };
  const send = async (buf: Buffer, status = 201) => ok(await A.responsable_store.post(`${S}/history/imports`).attach('file', buf, 'anciennes.xlsx'), status);
  const F = (d: string) => d.split('-').reverse().join('/'); const base = { supplier: 'équipementier FICTIF', order_date: F(ago(250)), product: 'Maillot officiel', size: 'L', qty: 5, unit_cost_cents: 150 };
  it('modèle téléchargeable aux colonnes définies, relu sans modification', async () => {
    const r = await A.responsable_store.get(`${S}/history/template`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }); expect(r.status).toBe(200); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body as any);
    expect(wb.worksheets.map((s) => s.name)).toEqual(['Commandes', 'Listes', 'Mode d’emploi']); expect((wb.worksheets[0].getRow(1).values as any[]).slice(1)).toEqual(COLUMNS.map((c) => c.header)); expect((await send(r.body, 400)).error).toMatch(/aucune commande/);
  });
  it('8. plusieurs commandes : aperçu sans effet, erreurs expliquées par ligne, confirmation en brouillons', async () => {
    const t = await totals(); const rows = [
      { ...base, origin_ref: 'X-1', reception_status: 'Totalement reçue', payment_status: 'Payée' }, { product: 'MO-1', size: 'M', qty: 2, received: 2, unit_cost_cents: '1 250,50' },
      { ...base, origin_ref: 'X-2', supplier: 'Nouveau fournisseur', product: 'Gourde club', category: 'Accessoires', size: null, space: 'Store des fans', sale_price_cents: 60, reception_status: 'Partiellement reçue', received: 3 },
      { ...base, origin_ref: 'X-3', product: 'Maillot oficiel', order_date: '31/02/2026', qty: 'dix' }, { ...base, origin_ref: 'X-4', reception_status: 'Totalement reçue', received: 2, space: 'Vestiaire' },
    ]; let i = await send(await file(rows)); expect(i.summary).toMatchObject({ orders: 4, ready: 2, new_suppliers: ['Nouveau fournisseur'], new_products: ['Gourde club'] }); expect(await totals()).toEqual(t);
    expect(i.orders[0]).toMatchObject({ rows: [2, 3], units: 7, received: 7, total_cents: 5 * 15000 + 2 * 125050, errors: [] }); const txt = (k: number) => i.orders[k].errors.map((e: any) => `${e.rows.join()} ${e.message}`).join('\n'); expect(txt(2)).toMatch(/5 Date de commande : « 31\/02\/2026 »/); expect(txt(2)).toMatch(/Produit inconnu : « Maillot oficiel »/); expect(txt(2)).toMatch(/« dix » n’est pas un nombre entier/); expect(txt(3)).toMatch(/Vestiaire.*Valeurs possibles : Première équipe/);
    const bad = await raw('responsable_store', `/history/imports/${i.id}/confirm`, { orders: i.orders.map((o: any) => o.key), finance: 'creer', create_missing: true }); expect(bad.status).toBe(409); expect(bad.body.error).toMatch(/lignes 5, 6/); const pick = [i.orders[0].key, i.orders[1].key];
    const ask = await raw('responsable_store', `/history/imports/${i.id}/confirm`, { orders: pick, finance: 'creer' }); expect(ask.status).toBe(409); expect(ask.body.details.creates).toEqual(['fournisseur « Nouveau fournisseur »', 'produit « Gourde club »']);
    const done = await post('responsable_store', `/history/imports/${i.id}/confirm`, { orders: pick, finance: 'creer', create_missing: true, account_id: bank }); expect(done.created).toBe(2); expect(await totals()).toEqual(t); const o = await get('responsable_store', `/purchase-orders/${done.ids[1]}`); expect(o).toMatchObject({ status: 'brouillon', origin_ref: 'X-2', supplier: 'Nouveau fournisseur' }); expect(o.history.import_filename).toBe('anciennes.xlsx'); expect(o.lines[0]).toMatchObject({ name: 'Gourde club', hist_received: 3, destination: 'store' });
    for (const id of done.ids) { await post('responsable_store', `/purchase-orders/${id}/submit`); await post('president', `/purchase-orders/${id}/validate`, { confirm_expense: true }); } expect((await get('responsable_store', `/purchase-orders/${done.ids[1]}`)).status).toBe('partielle'); expect((await totals()).qty).toBe(t.qty + 10); expect((await raw('responsable_store', `/history/imports/${i.id}/confirm`, { orders: pick, finance: 'creer', create_missing: true })).status).toBe(409);
    await new Promise((r) => setTimeout(r, 2100)); i = await send(await file(rows)); expect(i.already_imported.filename).toBe('anciennes.xlsx'); expect(i.orders[0].duplicate).toMatch(/même numéro d’origine « X-1 »/);
  });
  it('9. doublons : dans le fichier, avec l’application, en saisie, et après validation', async () => {
    const i = await send(await file([{ ...base, received: 1 }, { ...base, received: 1, order_date: F(ago(240)) }, { ...base, origin_ref: 'D-1', invoice_ref: 'F-55' }, { ...base, origin_ref: 'D-2', invoice_ref: 'f-55' }, { ...base, origin_ref: 'D-3', invoice_ref: 'F-889' }])); expect(i.orders.map((o: any) => !!o.duplicate)).toEqual([false, false, false, true, true]); expect(i.orders[4].duplicate).toMatch(/F-889/);
    for (const ref of ['bc-17', 'BC-19']) { const r = await raw('responsable_store', '/history/orders', hist({ origin_ref: ref, lines: [L('maillot', 'M', 1, 1, 1)] })); expect(r.status).toBe(409); expect(r.body.details.code).toBe('doublon'); }
    const same = { order_date: ago(230), lines: [L('maillot', 'M', 2, 0, 100), L('maillot', 'L', 3, 0, 100)] }; await old(same); const r = await raw('responsable_store', '/history/orders', hist({ ...same, lines: [...same.lines].reverse() })); expect(r.status).toBe(409); expect(r.body.error).toMatch(/mêmes articles/); await post('responsable_store', '/history/orders', hist({ ...same, origin_ref: 'AUTRE-1', lines: [L('maillot', 'M', 2, 0, 100)] }), 201);
  });
  it('fichier étranger ou colonnes manquantes : message clair', async () => { expect((await send(Buffer.from('bonjour'), 400)).error).toMatch(/illisible/); expect((await send(await file([base], COLUMNS.map((c) => (c.key === 'qty' ? 'Nb' : c.header))), 400)).error).toMatch(/« Quantité commandée »/); });
});

describe('Stock initial', () => {
  let p: any; const C = () => ({ product_id: p.id, size_id: size.M, space: 'premiere' });
  it('10. le comptage fait foi : les anciennes commandes ne s’additionnent pas, les sorties inconnues sont reconstituées', async () => {
    p = await post('responsable_store', '/products', { name: 'Short', category_id: meta.categories[0].id, sale_price_cents: 0, destination: 'premiere', variants: [{ size_id: size.M }] }, 201); P.short = p; await old({ origin_ref: 'S-1', received_on: ago(300), lines: [L('short', 'M', 50, 50, 8000)] }); await old({ origin_ref: 'S-2', received_on: ago(200), lines: [L('short', 'M', 30, 20, 9000)] }); expect(await stock(p.id)).toBe(70);
    const live = (await get('magasinier', '/stock?scope=premiere')).find((x: any) => x.name === 'Short').variants[0].variant_id; await post('magasinier', '/moves', { variant_id: live, type: 'perte', qty: 5, reason: 'Shorts déchirés' }, 201); const at = ago(60); const art = (await get('magasinier', `/initial/articles?date=${at}`)).find((x: any) => x.variant_id === live); expect(art).toMatchObject({ hist_in: 70, known_out: 0, known_qty: 70, counted_ref: null });
    const i = await post('magasinier', '/initial', { date: at, label: 'Comptage de départ', lines: [{ ...C(), qty: 25, comment: 'Vestiaire et réserve' }], submit: true }, 201); expect(await stock(p.id)).toBe(65); expect((await raw('magasinier', `/inventories/${i.id}/validate`)).status).toBe(403); const v = await post('president', `/inventories/${i.id}/validate`); expect(v.lines[0]).toMatchObject({ counted_qty: 25, hist_in: 70, known_out: 0, known_qty: 70, gap: -45 });
    expect(await stock(p.id)).toBe(20); expect(await one(`SELECT type, qty, move_date FROM store_moves WHERE doc_ref=$1`, [i.number])).toEqual({ type: 'sortie_anterieure', qty: -45, move_date: at });
  });
  it('ancienne commande validée après le comptage : déjà comprise, aucune entrée ; reçue après le comptage : elle entre', async () => {
    const o = await old({ origin_ref: 'S-3', received_on: ago(100), lines: [L('short', 'M', 12, 12, 8000)] }); expect(o).toMatchObject({ status: 'receptionnee', received_units: 12 }); expect(o.lines[0]).toMatchObject({ integrated: 0, received: 12 }); expect(o.lines[0].counted_ref).toMatch(/^STI-/); expect(await stock(p.id)).toBe(20);
    await post('president', `/receptions/${o.receptions[0].id}/cancel`, { reason: 'Mauvaise commande' }); expect(await stock(p.id)).toBe(20); await old({ origin_ref: 'S-4', order_date: ago(70), received_on: ago(30), lines: [L('short', 'M', 6, 6, 8000)] }); expect(await stock(p.id)).toBe(26);
  });
  it('un seul comptage de départ par article ; impossible sous les sorties déjà faites ; inventaire ouvert protégé', async () => {
    const r = await raw('magasinier', '/initial', { date: ago(90), lines: [{ ...C(), qty: 3 }] }); expect(r.status).toBe(409); expect(r.body.error).toMatch(/déjà été compté.*STI-/);
    P.sac = await post('responsable_store', '/products', { name: 'Sac', category_id: meta.categories[0].id, sale_price_cents: 0, destination: 'jeunes' }, 201); await old({ origin_ref: 'S-5', received_on: ago(90), lines: [L('sac', null, 10, 10, 5000)] }); const id = P.sac.variants[0].id; await post('magasinier', '/moves', { variant_id: id, type: 'don', qty: 8, reason: 'Don à une école' }, 201);
    const i = await post('magasinier', '/initial', { date: ago(20), lines: [{ product_id: P.sac.id, space: 'jeunes', qty: 5 }], submit: true }, 201); const bad = await raw('president', `/inventories/${i.id}/validate`); expect(bad.status).toBe(409); expect(bad.body.error).toMatch(/sorties enregistrées depuis/); await post('magasinier', `/inventories/${i.id}/cancel`, { reason: 'Erreur de comptage' });
    const inv = await post('magasinier', '/inventories', { kind: 'physique', scope: { variant_ids: [id] } }, 201); await put('magasinier', `/inventories/${inv.id}/counts`, { rows: [{ variant_id: id, counted_qty: 2 }] }); const o = await post('responsable_store', '/history/orders', hist({ origin_ref: 'S-6', received_on: ago(80), lines: [L('sac', null, 4, 4, 5000)] }), 201); expect((await raw('president', `/purchase-orders/${o.id}/validate`)).body.error).toMatch(/en cours d’inventaire/);
  });
  it('excédent sans ancienne commande : entrée au coût indiqué, ou à zéro si le coût est inconnu', async () => {
    P.filet = await post('responsable_store', '/products', { name: 'Filet', category_id: meta.categories[0].id, sale_price_cents: 0, destination: 'ecole' }, 201); const f = await post('responsable_store', '/products', { name: 'Plots', category_id: meta.categories[0].id, sale_price_cents: 0, destination: 'ecole' }, 201);
const n = await post('responsable_store', '/initial', { date: ago(10), lines: [{ product_id: P.filet.id, space: 'ecole', qty: 4, unit_cost_cents: 30000 }, { product_id: f.id, space: 'ecole', qty: 9 }], submit: true }, 201); await post('president', `/inventories/${n.id}/validate`);
    expect(await q('SELECT stock_qty, stock_value_cents, last_cost_cents FROM store_variants WHERE product_id = ANY($1::int[]) ORDER BY product_id', [[P.filet.id, f.id]])).toEqual([{ stock_qty: 4, stock_value_cents: 120000, last_cost_cents: 30000 }, { stock_qty: 9, stock_value_cents: 0, last_cost_cents: null }]);
  });
});

describe('Cohérence', () => {
  it('11. quantités des quatre espaces : ancienne commande répartie, total = registre', async () => {
    const before = Object.fromEntries((await get('finance', `/spaces?period=custom&from=${ago(500)}&to=${today}`)).spaces.map((s: any) => [s.space, s.units])); await old({ origin_ref: 'Q-4', received_on: ago(5), order_date: ago(9), lines: [L('maillot', 'L', 4, 4, 15000), L('maillot', 'L', 3, 3, 15000, { space: 'premiere' }), L('surv', 'S', 2, 2, 20000), L('ecole', null, 6, 5, 9000)] });
    const o = await get('finance', `/spaces?period=custom&from=${ago(500)}&to=${today}`); const after = Object.fromEntries(o.spaces.map((s: any) => [s.space, s.units])); expect({ store: after.store - before.store, premiere: after.premiere - before.premiere, jeunes: after.jeunes - before.jeunes, ecole: after.ecole - before.ecole }).toEqual({ store: 4, premiere: 3, jeunes: 2, ecole: 5 });
    expect(o.total.units).toBe((await one<any>('SELECT SUM(qty)::int n FROM store_moves'))!.n); expect(await q('SELECT v.id FROM store_variants v LEFT JOIN store_moves m ON m.variant_id=v.id GROUP BY v.id HAVING v.stock_qty<>COALESCE(SUM(m.qty),0) OR v.stock_value_cents<>COALESCE(SUM(m.value_cents),0)')).toEqual([]);
  });
  it('12. contrôle de gestion : achats historiques rapprochés, mois clôturé protégé', async () => {
    const r = await get('finance', `/reconciliation?period=custom&from=${ago(900)}&to=${today}`); expect(r.purchases.gap).toBe(0); expect(r.stock).toMatchObject({ gap_cents: 0, gap_qty: 0 }); expect(r.purchases.unbilled.every((o: any) => /^CDH/.test(o.number))).toBe(true); expect(r.balanced).toBe(true);
    const month = monthStart(ago(700)); await pool.query(`INSERT INTO periods(club_id,month,status) SELECT id,$1,'cloturee' FROM clubs`, [month]); const o = await post('responsable_store', '/history/orders', hist({ origin_ref: 'CLOS', order_date: month, lines: [L('ballon', null, 1, 1, 100)] }), 201); const t = await totals(); expect((await raw('president', `/purchase-orders/${o.id}/validate`)).status).toBe(423); expect(await totals()).toEqual(t); expect((await get('president', `/purchase-orders/${o.id}`)).status).toBe('en_attente');
  });
  it('historique par origine, avec utilisateur, dates, quantités intégrées et pièces', async () => {
    const all = (await get('president', '/history?limit=200')).rows; expect(new Set(all.map((x: any) => x.origin))).toEqual(new Set(['historique', 'stock_initial', 'ajustement'])); const s = all.find((x: any) => x.ref === 'S-3'); expect(s).toMatchObject({ origin_label: 'Commande historique importée', integrated: 0, real_date: ago(400) }); expect(s.recorded_at.slice(0, 4)).toBe(today.slice(0, 4)); expect(all.find((x: any) => x.ref === 'BC-17')).toMatchObject({ integrated: 23, user_label: 'U responsable_store', validated_by: 'U president' });
    expect((await get('president', '/history?origin=stock_initial')).rows.every((x: any) => /^STI/.test(x.number))).toBe(true); expect((await A.vendeur.get(`${S}/history`)).status).toBe(403);
  });
});
