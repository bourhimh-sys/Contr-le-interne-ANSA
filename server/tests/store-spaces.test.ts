// Quatre espaces de stock : les dix tests demandés par le club (suppression d'une commande annulée, commande à plusieurs articles, réceptions,
// renommage, espaces, transferts, distributions, cohérence des quantités, synchronisation avec le contrôle de gestion) et leurs cas limites.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store';
type Agent = ReturnType<typeof request.agent>; const A: Record<string, Agent> = {};
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 600)).toBe(status); return r.body; };
const post = async (who: string, path: string, body: any = {}, status = 200) => ok(await A[who].post(S + path).send(body), status);
const get = async (who: string, path: string) => ok(await A[who].get(S + path)); const raw = (who: string, path: string, body: any = {}) => A[who].post(S + path).send(body);
/** Quantité d'un article dans chaque espace, et total du club. */
const qty = async (productId: number, sizeLabel?: string) => Object.fromEntries((await q<any>(`SELECT v.space, SUM(v.stock_qty)::int n FROM store_variants v LEFT JOIN store_sizes z ON z.id=v.size_id WHERE v.product_id=$1 AND ($2::text IS NULL OR z.label=$2) GROUP BY 1`, [productId, sizeLabel ?? null])).map((r) => [r.space, r.n]));
const club = async () => (await one<any>('SELECT COALESCE(SUM(stock_qty),0)::int q, COALESCE(SUM(stock_value_cents),0)::bigint v FROM store_variants'))!;
const finance = async () => (await one<any>(`SELECT (SELECT COUNT(*) FROM expenses)::int e, (SELECT COALESCE(SUM(committed_cents),0) FROM expenses WHERE NOT cancelled)::bigint ec, (SELECT COUNT(*) FROM revenues)::int r, (SELECT COUNT(*) FROM store_moves)::int m`))!;
const spaces = async () => { const o = await get('finance', `/spaces?period=custom&from=${start}&to=${today}`); return { ...Object.fromEntries(o.spaces.map((s: any) => [s.space, s])), total: o.total, cost: Object.fromEntries(o.cost_centers.map((c: any) => [c.space, c])) } as any; };
let meta: any, bank: number, supplier: number; const size: Record<string, number> = {}; const P: Record<string, any> = {}; const players: number[] = []; let u14: number, kid: number, kid2: number;
const V = (p: string, s: string | null, space?: string) => P[p].variants.find((v: any) => (v.size ?? null) === s && v.space === (space ?? P[p].destination)).id as number;
const reload = async (k: string) => { P[k] = await get('responsable_store', `/products/${P[k].id}`); return P[k]; };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false);
  await createClubWithAdmin({ club_name: 'Club Espaces Test', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@x.test');
  for (const role of ['president', 'finance', 'responsable_store', 'magasinier', 'vendeur', 'equipements', 'responsable_ecole']) { ok(await A.admin.post('/api/users').send({ email: `${role}@x.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@x.test`); }
  bank = (await one<any>(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) SELECT id,'Banque','banque',$1,50000000 FROM clubs RETURNING id`, [start]))!.id;
  ok(await A.admin.post('/api/school/setup').send({ start_date: start })); await post('admin', '/setup', { start_date: start, bank_account_id: bank }, 201);
  await post('responsable_store', '/sizes', { label: '8 ans', sort: 20 }, 201); meta = await get('responsable_store', '/meta'); for (const s of meta.sizes) size[s.label] = s.id;
  const team = (await one<any>('SELECT id FROM teams WHERE is_first_team'))!.id; u14 = (await one<any>(`SELECT id FROM youth_categories WHERE name='U14'`))!.id;
  for (const [n, t, y] of [['Joueur Un', team, null], ['Joueur Deux', team, null], ['Jeune Un', null, u14]] as const) players.push((await one<any>('INSERT INTO players(club_id,full_name,team_id,youth_category_id) SELECT id,$1,$2,$3 FROM clubs RETURNING id', [n, t, y]))!.id);
  const season = (await one<any>('SELECT id FROM seasons ORDER BY id DESC LIMIT 1'))!.id;
  const enroll = async (last: string) => { const r = ok(await A.responsable_ecole.post('/api/school/children').send({ last_name: last, first_name: 'Enfant', birth_date: '2016-05-10', season_id: season, enrolled_on: today, family: { name: `Famille ${last}`, guardian1_name: `Parent ${last}`, guardian1_phone: '0600000000', guardian1_role: 'père' } }), 201); void r; return (await one<any>('SELECT e.id FROM school_enrollments e JOIN school_children k ON k.id=e.child_id WHERE k.last_name=$1', [last]))!.id; };
  kid = await enroll('Alpha'); kid2 = await enroll('Beta');
  supplier = (await post('responsable_store', '/suppliers', { name: 'Équipementier fictif', payment_days: 30 }, 201)).id;
  const cat = (n: string) => meta.categories.find((c: any) => c.name === n).id; const mk = async (k: string, d: any) => { P[k] = await post('responsable_store', '/products', { supplier_id: supplier, sale_price_cents: 0, ...d }, 201); };
  await mk('maillot', { name: 'Maillot officiel', sku: 'MO-1', category_id: cat('Maillots officiels'), sale_price_cents: 25000, purchase_price_cents: 15000, min_stock: 5, max_stock: 60, destination: 'store', variants: ['M', 'L'].map((s) => ({ size_id: size[s], color: 'Jaune' })) });
  await mk('tenue', { name: 'Tenue de match', category_id: cat('Équipements sportifs'), destination: 'premiere', variants: ['M', 'L'].map((s) => ({ size_id: size[s] })) });
  await mk('surv', { name: 'Survêtement U14', category_id: cat('Survêtements'), destination: 'jeunes', variants: [{ size_id: size.S }] });
  await mk('ecole', { name: 'Tenue école', category_id: cat('Équipements sportifs'), destination: 'ecole', school_kind: 'tenue', variants: [{ size_id: size['8 ans'] }] });
});
afterAll(async () => { await pool.end(); });
const lines = () => [{ variant_id: V('maillot', 'M'), qty: 20, unit_cost_cents: 15000, discount_cents: 20000 }, { variant_id: V('tenue', 'L'), qty: 10, unit_cost_cents: 23000 }, { variant_id: V('surv', 'S'), qty: 8, unit_cost_cents: 30000, discount_cents: 1000 }, { variant_id: V('ecole', '8 ans'), qty: 12, unit_cost_cents: 10000 }];
const order = async (l: any[], extra: any = {}) => { const o = await post('responsable_store', '/purchase-orders', { supplier_id: supplier, lines: l, submit: true, ...extra }, 201); await post('president', `/purchase-orders/${o.id}/validate`); return post('responsable_store', `/purchase-orders/${o.id}/order`); };
const receive = async (id: number, l: any[]) => { const r = await post('magasinier', `/purchase-orders/${id}/receptions`, { lines: l }, 201); await post('magasinier', `/receptions/${r.id}/validate`); return get('responsable_store', `/purchase-orders/${id}`); };

describe('Tests 1 et 2 : suppression des commandes annulées', () => {
  it('1. une commande annulée sans trace est supprimée, tracée et restaurable ; stock et finances intacts', async () => {
    const o = await post('responsable_store', '/purchase-orders', { supplier_id: supplier, lines: lines(), terms: [{ label: 'Comptant', percent: 100, due_on: 'commande' }] }, 201); await post('responsable_store', `/purchase-orders/${o.id}/cancel`, { reason: 'Commande en double' }); const before = await finance();
    for (const who of ['vendeur', 'magasinier', 'finance']) expect((await raw(who, `/purchase-orders/${o.id}/delete`)).status).toBe(403);
    const d = await post('responsable_store', `/purchase-orders/${o.id}/delete`, {}); expect(d.label).toContain(o.number); expect(await finance()).toEqual(before);
    expect((await get('responsable_store', '/purchase-orders')).rows).toEqual([]); expect(await q('SELECT 1 FROM store_purchase_order_lines')).toEqual([]);
    const a = (await one<any>(`SELECT entity_id, user_label, at, before FROM audit_log WHERE action='delete' AND entity='store_purchase_orders'`))!; expect(a.entity_id).toBe(String(o.id)); expect(a.user_label).toMatch(/responsable_store/); expect(a.at).toBeTruthy(); expect(a.before.number).toBe(o.number);
    ok(await A.admin.post(`/api/corbeille/${d.trash_id}/restore`)); const back = await get('responsable_store', `/purchase-orders/${o.id}`); expect(back).toMatchObject({ number: o.number, status: 'annulee', total_cents: o.total_cents }); expect(back.lines).toHaveLength(4); expect(back.terms).toHaveLength(1);
    await post('responsable_store', `/purchase-orders/${o.id}/delete`);
  });
  it('2. toute commande non annulée est refusée, même à l’administrateur et par la route générale de suppression', async () => {
    const o = await post('responsable_store', '/purchase-orders', { supplier_id: supplier, lines: lines() }, 201);
    for (const [who, path, body] of [['responsable_store', 'submit', {}], ['president', 'validate', {}], ['responsable_store', 'order', {}]] as const) {
      const r = await raw('admin', `/purchase-orders/${o.id}/delete`); expect(r.status).toBe(409); expect(r.body.error).toMatch(/« Annulée »/); expect((await A.admin.delete(`/api/deletion/store_purchase_orders/${o.id}`).send({ reason: 'essai' })).status).toBe(409); expect((await raw('admin', `/purchase-orders/${o.id}/archive`)).status).toBe(409);
      await post(who, `/purchase-orders/${o.id}/${path}`, body);
    }
    // annulée après l'engagement de la dépense : des écritures existent, la suppression est bloquée et l'archivage proposé
    await post('responsable_store', `/purchase-orders/${o.id}/cancel`, { reason: 'Fournisseur défaillant' }); const before = await finance(); const r = await raw('responsable_store', `/purchase-orders/${o.id}/delete`);
    expect(r.status).toBe(409); expect(r.body.details).toMatchObject({ code: 'commande_liee', can_archive: true }); expect(r.body.error).toMatch(/écriture\(s\) financière\(s\) STO-CDF/);
    await post('responsable_store', `/purchase-orders/${o.id}/archive`); expect((await get('responsable_store', '/purchase-orders')).rows).toEqual([]); expect((await get('responsable_store', '/purchase-orders?status=archivees')).rows.map((x: any) => x.number)).toEqual([o.number]); expect(await finance()).toEqual(before);
  });
  it('commandes clients : même règle', async () => {
    const c = await post('vendeur', '/customers', { last_name: 'Client Fictif' }, 201); const o = await post('vendeur', '/orders', { customer_id: c.id, lines: [{ variant_id: V('maillot', 'M'), qty: 1, unit_price_cents: 25000 }] }, 201);
    expect((await raw('responsable_store', `/orders/${o.id}/delete`)).status).toBe(409); await post('vendeur', `/orders/${o.id}/cancel`, { reason: 'Le client renonce' }); await post('responsable_store', `/orders/${o.id}/delete`); expect((await get('vendeur', '/orders')).rows).toEqual([]);
  });
});

describe('Tests 3 et 4 : commande à plusieurs articles et réceptions', () => {
  let o: any;
  it('3. montant de ligne = quantité × prix − remise ; total = lignes + frais ; un article peut viser un autre espace', async () => {
    o = await order([...lines(), { variant_id: V('maillot', 'L'), space: 'premiere', qty: 5, unit_cost_cents: 15000 }], { shipping_cents: 50000, notes: 'Saison', expected_date: addDays(today, 10) });
    expect(o.lines.map((l: any) => l.goods_cents)).toEqual([280000, 230000, 239000, 120000, 75000]); expect(o).toMatchObject({ discount_cents: 21000, goods_cents: 944000, total_cents: 994000, notes: 'Saison' }); expect(o.lines.map((l: any) => l.destination)).toEqual(['store', 'premiere', 'jeunes', 'ecole', 'premiere']);
    await reload('maillot'); expect(P.maillot.variants.map((v: any) => v.space)).toEqual(['premiere', 'store', 'store']); expect((await q('SELECT 1 FROM store_products')).length).toBe(4);   // aucun produit en double
    expect((await raw('responsable_store', '/purchase-orders', { supplier_id: supplier, lines: [{ ...lines()[0], discount_cents: 999999 }] })).body.error).toMatch(/remise/);
  });
  it('pièces justificatives ajoutées et retirées', async () => {
    const a = ok(await A.responsable_store.post(`${S}/attachments`).attach('file', Buffer.from('%PDF-1.4 devis fictif'), 'devis.pdf'), 201); expect((await post('responsable_store', `/purchase-orders/${o.id}/files`, { attachment_id: a.id })).files.map((f: any) => f.filename)).toEqual(['devis.pdf']);
    expect((await A.finance.get(`${S}/attachments/${a.id}`)).status).toBe(200); expect((await post('responsable_store', `/purchase-orders/${o.id}/files/${a.id}/remove`)).files).toEqual([]);
  });
  it('4. rien en stock avant réception ; partielle puis complète, quantités différentes par ligne, au centime près', async () => {
    expect((await club()).q).toBe(0); const id = (i: number) => o.lines[i].id;
    o = await receive(o.id, [{ order_line_id: id(0), qty_received: 7 }, { order_line_id: id(1), qty_received: 10 }, { order_line_id: id(3), qty_received: 5 }]); expect(o.status).toBe('partielle'); expect(o.lines.map((l: any) => [l.received, l.left])).toEqual([[7, 13], [10, 0], [0, 8], [5, 7], [0, 5]]); expect((await club()).q).toBe(22);
    expect((await raw('magasinier', `/purchase-orders/${o.id}/receptions`, { lines: [{ order_line_id: id(0), qty_received: 14 }] })).status).toBe(409);
    o = await receive(o.id, o.lines.filter((l: any) => l.left).map((l: any) => ({ order_line_id: l.id, qty_received: l.left }))); expect(o.status).toBe('receptionnee'); expect(await club()).toEqual({ q: 55, v: 994000 });
    expect(await qty(P.maillot.id)).toEqual({ premiere: 5, store: 20 });
  });
});

describe('Test 5 : renommer un produit', () => {
  it('même identifiant, historique intact, ancienne appellation retrouvable, école à jour', async () => {
    const hist = async () => (await one<any>(`SELECT (SELECT COUNT(*) FROM store_moves WHERE product_id=$1)::int m, (SELECT COUNT(*) FROM store_purchase_order_lines l JOIN store_variants v ON v.id=l.variant_id WHERE v.product_id=$1)::int o, (SELECT SUM(stock_qty) FROM store_variants WHERE product_id=$1)::int s, (SELECT COUNT(*) FROM store_products)::int p`, [P.maillot.id]))!; const before = await hist();
    const upd = (k: string, d: any) => A.responsable_store.put(`${S}/products/${P[k].id}`).send({ name: P[k].name, sku: P[k].sku, category_id: P[k].category_id, sale_price_cents: P[k].sale_price_cents, purchase_price_cents: P[k].purchase_price_cents, min_stock: P[k].min_stock, max_stock: P[k].max_stock, destination: P[k].destination, ...d });
    const r = ok(await upd('maillot', { name: 'Maillot domicile 2027', sku: 'MD-27', description: 'Nouvelle saison' })); expect(r.id).toBe(P.maillot.id); expect(r.names[0]).toMatchObject({ old_name: 'Maillot officiel', new_name: 'Maillot domicile 2027', old_sku: 'MO-1' }); expect(await hist()).toEqual(before);
    expect((await get('vendeur', '/products?q=Maillot officiel')).map((p: any) => p.name)).toEqual(['Maillot domicile 2027']); expect((await get('vendeur', '/sellable')).every((v: any) => v.name === 'Maillot domicile 2027')).toBe(true); expect((await get('responsable_store', '/moves')).rows.some((m: any) => m.name === 'Maillot officiel')).toBe(false);
    ok(await upd('ecole', { name: 'Tenue école de loisir', school_kind: 'tenue' })); expect((await one<any>('SELECT designation FROM school_items'))!.designation).toBe('Tenue école de loisir'); await reload('maillot'); await reload('ecole');
  });
  it('couleur corrigée dans tous les espaces ; taille d’un article déjà utilisé protégée', async () => {
    const v = P.maillot.variants.find((x: any) => x.space === 'store' && x.size === 'L'); const put = (d: any) => A.responsable_store.put(`${S}/variants/${v.id}`).send({ size_id: size.L, color: 'Jaune', ...d });
    expect((await put({ size_id: size.S })).body.error).toMatch(/taille ne peut plus changer/); const r = ok(await put({ color: 'Vert' })); expect(r.variants.filter((x: any) => x.size === 'L').map((x: any) => [x.space, x.color])).toEqual([['premiere', 'Vert'], ['store', 'Vert']]); ok(await put({ color: 'Jaune' }));
  });
});

describe('Test 6 : les quatre espaces', () => {
  it('chaque espace a ses quantités, mouvements et indicateurs ; le total du club est leur somme', async () => {
    const o = await spaces(); expect([o.premiere.units, o.ecole.units, o.jeunes.units, o.store.units]).toEqual([15, 12, 8, 20]); expect(o.total).toMatchObject({ units: 55, value_cents: 994000, entries: 55, exits: 0, references: 4 }); expect(o.store.label).toBe('Store des fans'); expect(o.premiere.references).toBe(2);
    for (const k of ['premiere', 'ecole', 'jeunes', 'store']) { const d = await get('responsable_store', `/spaces/${k}?period=custom&from=${start}&to=${today}`); expect(d.moves.every((m: any) => m.destination === k)).toBe(true); expect(d.products.every((p: any) => p.destination === k)).toBe(true); expect((await get('magasinier', `/stock?space=${k}`)).reduce((a: number, p: any) => a + p.qty, 0)).toBe(d.units); }
    expect((await A.vendeur.get(`${S}/spaces`)).status).toBe(403); const m = await get('magasinier', '/spaces'); expect(m.spaces[3]).not.toHaveProperty('net_cents'); expect(m.spaces[0]).not.toHaveProperty('value_cents'); expect(m).not.toHaveProperty('cost_centers');
  });
  it('catégories U14, U16 et U18 créées ; d’autres s’ajoutent', async () => {
    await post('responsable_store', '/youth-categories', { name: 'U20', age_min: 19, age_max: 20 }, 201); expect((await raw('responsable_store', '/youth-categories', { name: 'U20' })).status).toBe(409);
    const e = await get('magasinier', '/equipment'); expect(e.youth.map((y: any) => y.name)).toEqual(expect.arrayContaining(['U14', 'U16', 'U18', 'U20'])); expect(e.youth.some((y: any) => /École/.test(y.name))).toBe(false); expect(e.school_categories.length).toBeGreaterThan(0);
  });
  it('un même article vendu et porté : la caisse ne voit que le stock des fans', async () => {
    const s = await get('vendeur', '/sellable'); expect(s.map((v: any) => [v.size, v.qty])).toEqual([['M', 20], ['L', 0]]);
    expect((await raw('vendeur', '/sales', { lines: [{ variant_id: V('maillot', 'L', 'premiere'), qty: 1, unit_price_cents: 25000 }], payments: [{ method_id: meta.payment_methods[0].id, amount_cents: 25000 }] })).body.error).toMatch(/pas destiné à la vente/);
  });
});

describe('Test 7 : transferts', () => {
  const ask = (qtyN: number, extra: any = {}) => ({ from_space: 'store', to_space: 'premiere', reason: 'Renfort équipe première', lines: [{ variant_id: V('maillot', 'M'), qty: qtyN }], ...extra });
  it('7. rien ne bouge avant validation ; puis une sortie et une entrée liées, stock du club inchangé', async () => {
    const before = await club(), fin = await finance(); const t = await post('magasinier', '/transfers', ask(10), 201); expect(t).toMatchObject({ status: 'en_attente', units: 10, from_label: 'Store des fans', to_label: 'Première équipe' }); expect(await qty(P.maillot.id)).toEqual({ premiere: 5, store: 20 });
    expect((await raw('magasinier', `/transfers/${t.id}/validate`)).status).toBe(403); const v = await post('responsable_store', `/transfers/${t.id}/validate`);
    expect(v).toMatchObject({ status: 'valide', created_by_name: 'U magasinier', validated_by_name: 'U responsable_store' }); expect(v.lines[0]).toMatchObject({ out_before: 20, out_after: 10, in_before: 0, in_after: 10 }); expect(await qty(P.maillot.id)).toEqual({ premiere: 15, store: 10 }); expect(await club()).toEqual(before);
    const m = await q<any>(`SELECT type, qty, value_cents, doc_ref FROM store_moves WHERE doc_type='transfert' ORDER BY id`); expect(m.map((x) => [x.type, x.qty, x.doc_ref])).toEqual([['transfert_sortie', -10, t.number], ['transfert_entree', 10, t.number]]); expect(m[0].value_cents + m[1].value_cents).toBe(0);
    const f2 = await finance(); expect([f2.e, f2.ec, f2.r]).toEqual([fin.e, fin.ec, fin.r]);   // ni vente, ni dépense
    expect((await raw('responsable_store', `/transfers/${t.id}/validate`)).status).toBe(409); const o = await spaces(); expect([o.store.transfers_out, o.premiere.transfers_in, o.total.transferred, o.total.exits]).toEqual([10, 10, 10, 0]); expect(o.cost.store.transferred_cents + o.cost.premiere.transferred_cents).toBe(0);
  });
  it('dépassement, espace erroné, auto-validation, annulation, validations simultanées', async () => {
    expect((await raw('magasinier', '/transfers', ask(11))).body.error).toMatch(/10 disponible\(s\), 11 demandé/); expect((await raw('magasinier', '/transfers', ask(1, { to_space: 'store' }))).status).toBe(400); expect((await raw('magasinier', '/transfers', ask(1, { from_space: 'jeunes' }))).body.error).toMatch(/n’appartient pas/);
    const own = await post('responsable_store', '/transfers', ask(1), 201); expect((await raw('responsable_store', `/transfers/${own.id}/validate`)).body.error).toMatch(/Séparation des responsabilités/); await post('responsable_store', `/transfers/${own.id}/cancel`, { reason: 'Demande erronée' });
    const two = [await post('magasinier', '/transfers', ask(7), 201), await post('magasinier', '/transfers', ask(7), 201)]; const r = await Promise.all(two.map((t) => raw('president', `/transfers/${t.id}/validate`))); expect(r.map((x) => x.status).sort()).toEqual([200, 409]); expect(await qty(P.maillot.id, 'M')).toEqual({ premiere: 17, store: 3 });
    await expect(pool.query('UPDATE store_transfer_lines SET qty=qty+1 WHERE out_move_id IS NOT NULL')).rejects.toThrow(/déséquilibré/); await expect(pool.query(`UPDATE store_variants SET space='jeunes' WHERE id=$1`, [V('maillot', 'M')])).rejects.toThrow(/transfert/);
  });
});

describe('Test 8 : distributions', () => {
  it('8. à un joueur : sortie de stock, jamais une vente ; réception confirmée par signature', async () => {
    await reload('maillot'); const fin = await finance(); const i = await post('magasinier', '/issues', { notes: 'Début de saison', beneficiaries: [{ kind: 'joueur', player_id: players[0], lines: [{ variant_id: V('tenue', 'L'), qty: 2 }, { variant_id: V('maillot', 'M', 'premiere'), qty: 1 }] }] }, 201);
    expect(i).toMatchObject({ space: 'premiere', kind: 'joueur', beneficiary: 'Joueur Un', team: 'Équipe première', units: 3, notes: 'Début de saison', created_by_name: 'U magasinier' }); expect((await qty(P.tenue.id)).premiere).toBe(8);
    const f2 = await finance(); expect([f2.e, f2.ec, f2.r]).toEqual([fin.e, fin.ec, fin.r]); const o = await spaces(); expect(o.store).toMatchObject({ sales_count: 0, net_cents: 0, margin_cents: 0 }); expect(o.premiere).toMatchObject({ attributed: 32, distributed: 3, units: 29, beneficiaries: 1 }); expect(o.premiere.distribution_cost_cents).toBeGreaterThan(0);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'); expect((await A.magasinier.post(`${S}/issues/${i.id}/confirm`).attach('file', Buffer.from('<svg/>'), 'x.png')).status).toBe(400);
    const c = ok(await A.magasinier.post(`${S}/issues/${i.id}/confirm`).field('name', 'Joueur Un').attach('file', png, 'signature.png')); expect(c.confirm_name).toBe('Joueur Un'); expect((await A.magasinier.get(`${S}/issues/${i.id}/signature`)).headers['content-type']).toBe('image/png'); expect((await A.magasinier.get(`${S}/issues/${i.id}/pdf`)).status).toBe(200);
    expect((await get('responsable_store', `/issues?player=${players[0]}`)).total).toBe(1); expect((await get('responsable_store', '/equipment/holders?space=premiere'))[0]).toMatchObject({ beneficiary: 'Joueur Un', units: 3 });
  });
  it('catégorie de jeunes et jeune joueur ; un seul espace par distribution ; stock vérifié', async () => {
    const s = V('surv', 'S'); await post('equipements', '/issues', { beneficiaries: [{ kind: 'categorie', youth_category_id: u14, lines: [{ variant_id: s, qty: 3 }] }, { kind: 'joueur', player_id: players[2], lines: [{ variant_id: s, qty: 1 }] }] }, 201);
    const d = await get('responsable_store', '/spaces/jeunes'); expect(d).toMatchObject({ units: 4, distributed: 4 }); expect(d.by_group).toEqual([expect.objectContaining({ name: 'U14', people: 2, given: 4, held: 4 })]);
    for (const who of ['magasinier', 'admin']) { const r = await raw(who, '/issues', { force_note: 'Je force cette sortie', beneficiaries: [{ kind: 'categorie', youth_category_id: u14, lines: [{ variant_id: s, qty: 5 }] }] }); expect(r.status).toBe(409); expect(r.body.error).toMatch(/4 disponible\(s\), 5 demandé/); }
    expect((await raw('magasinier', '/issues', { beneficiaries: [{ kind: 'joueur', player_id: players[0], lines: [{ variant_id: s, qty: 1 }, { variant_id: V('tenue', 'L'), qty: 1 }] }] })).body.error).toMatch(/un seul espace/); expect((await raw('magasinier', '/issues', { beneficiaries: [{ kind: 'joueur', player_id: players[0], lines: [{ variant_id: V('maillot', 'M'), qty: 1 }] }] })).body.error).toMatch(/Store des fans/);
  });
  it('participant de l’école : depuis le Store ou le module École, c’est le même stock et la même règle', async () => {
    const e = V('ecole', '8 ans'); const item = (await one<any>('SELECT id FROM school_items'))!.id; const stock = async () => ok(await A.equipements.get('/api/school/items'))[0].stock;
    await post('equipements', '/issues', { beneficiaries: [{ kind: 'enfant', enrollment_id: kid, lines: [{ variant_id: e, qty: 1 }] }] }, 201); expect(await stock()).toBe(11); expect((await one<any>(`SELECT status FROM school_charges c JOIN school_fee_types f ON f.id=c.fee_type_id WHERE c.enrollment_id=$1 AND f.code='tenue'`, [kid]))!.status).toBe('facturee');
    expect((await raw('equipements', '/issues', { beneficiaries: [{ kind: 'enfant', enrollment_id: kid, lines: [{ variant_id: e, qty: 1 }] }] })).body.details.code).toBe('deja_remise');
    ok(await A.equipements.post('/api/school/stock/issue').send({ item_id: item, enrollment_id: kid2, move_date: today }), 201); expect(await stock()).toBe(10); expect(await qty(P.ecole.id)).toEqual({ ecole: 10 }); expect((await get('equipements', '/issues?space=ecole')).total).toBe(2);
    ok(await A.equipements.post('/api/school/stock/adjust').send({ item_id: item, enrollment_id: kid2, quantity: 1, move_date: today, type: 'retour', reason: 'Taille trop petite' }), 201); expect(await stock()).toBe(11); expect((await get('equipements', '/equipment/holders?space=ecole')).map((h: any) => h.beneficiary)).toEqual(['Alpha Enfant']);
    const mv = ok(await A.equipements.get('/api/school/stock/moves')); expect(mv.map((m: any) => m.type).sort()).toEqual(['achat', 'achat', 'remise', 'remise', 'retour']); expect(mv.reduce((a: number, m: any) => a + m.quantity, 0)).toBe(11);
  });
  it('articles créés avant dans le module École : reliés au catalogue sans perte', async () => {
    const it2 = (await one<any>(`INSERT INTO school_items(club_id,reference,designation,kind,size,unit_cost_cents) SELECT id,'BAL-4','Ballon taille 4','materiel',NULL,8000 FROM clubs RETURNING id`))!.id; await q(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents) SELECT id,$1,$2,'achat',6,8000 FROM clubs`, [it2, today]);
    expect((await get('responsable_store', '/spaces/ecole')).unlinked).toBe(1); const before = await club(); expect((await post('responsable_store', '/spaces/ecole/adopt')).linked).toBe(1); const after = await club(); expect([after.q - before.q, after.v - before.v]).toEqual([6, 48000]);
    expect(ok(await A.equipements.get('/api/school/items')).find((i: any) => i.id === it2).stock).toBe(6); ok(await A.equipements.post('/api/school/stock/purchase').send({ item_id: it2, quantity: 4, unit_cost_cents: 8000, move_date: today }), 201); expect((await get('responsable_store', '/products?q=BAL-4'))[0]).toMatchObject({ qty: 10, spaces: { ecole: 10 } });
  });
});

describe('Tests 9 et 10 : cohérence et contrôle de gestion', () => {
  it('9. registre, lignes de stock et espaces concordent ; inventaire limité à un espace', async () => {
    const bad = await q(`SELECT v.id FROM store_variants v LEFT JOIN (SELECT variant_id, SUM(qty) q, SUM(value_cents) c FROM store_moves GROUP BY 1) m ON m.variant_id=v.id WHERE v.stock_qty<>COALESCE(m.q,0) OR v.stock_value_cents<>COALESCE(m.c,0) OR v.stock_qty<0`); expect(bad).toEqual([]);
    const o = await spaces(); const c = await club(); expect(o.total).toMatchObject({ units: c.q, value_cents: c.v }); for (const k of ['premiere', 'ecole', 'jeunes', 'store']) expect(o[k].entries - o[k].exits).toBe(o[k].units);
    const i = await post('magasinier', '/inventories', { kind: 'physique', scope: { all: true, space: 'jeunes' } }, 201); expect(i.lines.map((l: any) => l.destination)).toEqual(['jeunes']); await post('magasinier', `/inventories/${i.id}/cancel`, { reason: 'Essai terminé' });
  });
  it('10. une dépense par espace dans son centre de coût ; ventes des fans en recettes ; aucun double compte', async () => {
    const po = (await get('finance', '/purchase-orders')).rows[0]; await post('responsable_store', `/purchase-orders/${po.id}/invoices`, { invoice_no: 'F-2027', invoice_date: today, amount_cents: 994000, final: true });
    const e = Object.fromEntries((await q<any>(`SELECT d.name, SUM(e.invoiced_cents)::bigint s FROM expenses e JOIN departments d ON d.id=e.department_id WHERE e.data_origin='store' AND NOT e.cancelled GROUP BY 1`)).map((r) => [r.name, r.s]));
    expect(Object.keys(e).sort()).toEqual(['Formation', 'Store officiel', 'École de loisirs', 'Équipe première'].sort()); expect(Object.values(e).reduce((a: number, b: any) => a + b, 0)).toBe(994000);
    const o = await spaces(); expect([o.cost.store.invoiced_cents, o.cost.premiere.invoiced_cents, o.cost.jeunes.invoiced_cents]).toEqual([e['Store officiel'], e['Équipe première'], e['Formation']]); expect(o.cost.ecole.invoiced_cents).toBe(e['École de loisirs'] + 32000);   // + achat saisi dans le module École
    await post('vendeur', '/sales', { lines: [{ variant_id: V('maillot', 'M'), qty: 2, unit_price_cents: 25000 }], payments: [{ method_id: meta.payment_methods.find((m: any) => m.code === 'especes').id, amount_cents: 50000 }] }, 201);
    const after = await spaces(); expect(after.store).toMatchObject({ sales_count: 1, net_cents: 50000, units: 1 }); expect(after.store.margin_cents).toBe(50000 - after.store.cogs_cents); expect(after.store.top[0].name).toBe('Maillot domicile 2027'); expect((await one<any>(`SELECT SUM(due_cents)::bigint s FROM revenues WHERE data_origin='store'`))!.s).toBe(50000);
    const r = await get('finance', `/reconciliation?from=${start}&to=${today}`); expect(r.balanced, JSON.stringify({ p: r.purchases, s: r.stock, c: r.cash })).toBe(true);
  });
  it('historique protégé et journal d’audit complet', async () => {
    for (const t of ['store_transfers', 'store_transfer_lines', 'store_issues', 'store_moves']) await expect(pool.query(`DELETE FROM ${t}`)).rejects.toThrow();
    const a = (await q<any>(`SELECT DISTINCT entity || ':' || action k FROM audit_log WHERE entity LIKE 'store%'`)).map((x) => x.k); for (const k of ['store_purchase_orders:delete', 'store_purchase_orders:archivage', 'store_products:renommage', 'store_transfers:create', 'store_transfers:validation', 'store_transfers:annulation', 'store_issues:dotation', 'store_issues:confirmation']) expect(a).toContain(k);
  });
});
