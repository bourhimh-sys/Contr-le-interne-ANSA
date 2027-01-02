// Une opération = un formulaire = autant de lignes que nécessaire : approvisionnement, vente et distribution à plusieurs produits et tailles.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const start = addDays(monthStart(today), -62); const S = '/api/store/simple'; const R = 'responsable_store';
type Agent = ReturnType<typeof request.agent>; const A: Record<string, Agent> = {}; let cash: number; let team: number; let u16: number;
const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: PW })).status).toBe(200); return a; };
const ok = (r: any, status = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 700)).toBe(status); return r.body; };
const raw = (who: string, path: string, body: any = {}) => A[who].post(S + path).send(body); const post = async (who: string, path: string, body: any = {}, status = 201) => ok(await raw(who, path, body), status); const put = (who: string, path: string, body: any) => A[who].put(S + path).send(body); const get = async (who: string, path: string) => ok(await A[who].get(S + path));
const find = async (name: string, label = '', space = 'store') => (await get(R, '/stock')).find((p: any) => p.name === name && p.space === space)?.variants.find((v: any) => v.label === label); const qty = async (name: string, label = '', space = 'store') => (await find(name, label, space))?.qty ?? null; const vid = async (name: string, label = '', space = 'store') => (await find(name, label, space)).variant_id as number;
const count = async (table: string) => (await one<any>(`SELECT COUNT(*)::int n FROM ${table}`))!.n;
const np = (name: string, category: string, sale?: number) => ({ name, category, sale_price_cents: sale ?? null });
/** Stock = somme des mouvements, jamais négatif ; Store et finances du club concordent. */
const coherent = async () => { expect(await q('SELECT v.id FROM store_variants v LEFT JOIN store_moves m ON m.variant_id=v.id GROUP BY v.id HAVING v.stock_qty<>COALESCE(SUM(m.qty),0) OR v.stock_value_cents<>COALESCE(SUM(m.value_cents),0) OR v.stock_qty<0 OR v.stock_value_cents<0')).toEqual([]); expect(ok(await A.admin.get(`/api/store/reconciliation?period=custom&from=${start}&to=${today}`)).balanced).toBe(true); };

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false); const club = await createClubWithAdmin({ club_name: 'Club Lignes', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW }); void club; A.admin = await login('admin@x.test');
  for (const role of [R, 'magasinier', 'vendeur', 'finance']) { ok(await A.admin.post('/api/users').send({ email: `${role}@x.test`, full_name: `U ${role}`, role, password: PW }), 201); A[role] = await login(`${role}@x.test`); }
  ok(await A.admin.post('/api/school/setup').send({ start_date: start })); ok(await A.admin.post('/api/store/setup').send({ start_date: start }), 201); cash = ok(await A[R].get('/api/store/meta')).payment_methods.find((m: any) => m.code === 'especes').id;
  const e = ok(await A[R].get('/api/store/equipment')); team = e.teams[0]?.id ?? (await one<any>(`INSERT INTO teams(club_id,name) SELECT id,'Seniors' FROM clubs RETURNING id`))!.id; u16 = e.youth.find((y: any) => y.name === 'U16').id;
});
afterAll(async () => { await pool.end(); });

describe('Approvisionnement : plusieurs produits et plusieurs tailles', () => {
  let a: any;
  it('les six lignes de l’exemple : une seule référence, total exact, produits et tailles créés au passage', async () => {
    const dom = np('Maillot domicile', 'Maillots', 18000), ext = np('Maillot extérieur', 'Maillots', 19000), sur = np('Survêtement', 'Survêtements', 30000); const l = (new_product: any, size: string, n: number, price: number) => ({ new_product, size, qty: n, unit_cost_cents: price });
    a = await post(R, '/supplies', { date: today, space: 'store', supplier: 'Atlas Sport', reference: 'F-2027-1', notes: 'Livraison complète', lines: [l(dom, 'S', 5, 10000), l(dom, 'M', 10, 10000), l(dom, 'L', 15, 10000), l(ext, 'M', 8, 11000), l(ext, 'XL', 5, 11000), l(sur, 'L', 10, 18000)] });
    expect(a).toMatchObject({ units: 53, total_cents: 623000, supplier: 'Atlas Sport', reference: 'F-2027-1', notes: 'Livraison complète', spaces: ['store'] }); expect(a.lines.map((x: any) => [x.name, x.size, x.qty, x.total_cents])).toEqual([['Maillot domicile', 'S', 5, 50000], ['Maillot domicile', 'M', 10, 100000], ['Maillot domicile', 'L', 15, 150000], ['Maillot extérieur', 'M', 8, 88000], ['Maillot extérieur', 'XL', 5, 55000], ['Survêtement', 'L', 10, 180000]]);
    expect(await count('store_receptions')).toBe(1); expect(await count('store_products')).toBe(3); expect(await qty('Maillot domicile', 'L')).toBe(15); expect(await qty('Maillot extérieur', 'XL')).toBe(5); expect((await q(`SELECT invoiced_cents FROM expenses WHERE data_origin='store' AND NOT cancelled`))).toEqual([{ invoiced_cents: 623000 }]); await coherent();
  });
  it('produit existant et produit nouveau dans la même opération ; nouvelle taille, couleur, produit sans taille, taille enfant', async () => {
    const pid = (await get(R, '/stock')).find((p: any) => p.name === 'Maillot domicile').product_id; await post(R, '/supplies', { date: today, space: 'store', lines: [{ product_id: pid, size: '4XL', qty: 2, unit_cost_cents: 12000 }, { product_id: pid, size: '8 ans', color: 'Jaune', qty: 3, unit_cost_cents: 8000 }, { new_product: np('Écharpe', 'Écharpes', 5000), qty: 20, unit_cost_cents: 2000 }, { new_product: np('Casquette', 'Casquettes', 7000), qty: 10, unit_cost_cents: 3000 }] });
    expect(await qty('Maillot domicile', '4XL')).toBe(2); expect(await qty('Maillot domicile', '8 ans · Jaune')).toBe(3); expect(await qty('Écharpe')).toBe(20); expect((await q(`SELECT label FROM store_sizes WHERE label IN ('4XL','8 ans') ORDER BY 1`)).length).toBe(2);
  });
  it('une ligne refusée annule tout : ni produit, ni stock, ni dépense', async () => {
    const before = [await count('store_products'), await count('store_moves'), await count('expenses'), await count('store_sizes')]; const bad = [{ new_product: np('Gourde', 'Accessoires', 3000), size: 'Litre', qty: 5, unit_cost_cents: 1000 }, { new_product: np('Drapeau', 'Drapeaux'), qty: 5, unit_cost_cents: 1000 }];
    expect((await raw(R, '/supplies', { date: today, space: 'store', lines: bad })).status).toBe(400); expect((await raw(R, '/supplies', { date: today, space: 'store', lines: [{ new_product: np('écharpe', 'Divers', 100), qty: 1, unit_cost_cents: 1 }] })).body.details.code).toBe('produit_existant'); expect((await raw(R, '/supplies', { date: today, space: 'store', lines: [bad[0], bad[0]] })).status).toBe(400);
    expect([await count('store_products'), await count('store_moves'), await count('expenses'), await count('store_sizes')]).toEqual(before);
  });
  it('correction : ligne ajoutée avec un nouveau produit, ligne retirée, quantité changée ; même référence', async () => {
    const b = { date: a.date, space: 'store', supplier: 'Atlas Sport', reference: 'F-2027-1', reason: 'Erreur de comptage', lines: [...a.lines.filter((x: any) => x.name !== 'Survêtement').map((x: any) => ({ variant_id: x.variant_id, qty: x.size === 'S' ? 7 : x.qty, unit_cost_cents: x.unit_cost_cents })), { new_product: np('Gourde', 'Accessoires', 3000), qty: 4, unit_cost_cents: 1000 }] };
    const r = ok(await put(R, `/supplies/${a.id}`, b)); expect(r).toMatchObject({ number: a.number, total_cents: 623000 - 180000 + 20000 + 4000, edits: 1 }); expect(await qty('Maillot domicile', 'S')).toBe(7); expect(await qty('Survêtement', 'L')).toBe(0); expect(await qty('Gourde')).toBe(4); await coherent();
  });
});

describe('Vente : plusieurs produits et plusieurs tailles', () => {
  let v: any;
  it('les quatre lignes de l’exemple : total et stock', async () => {
    v = await post('vendeur', '/sales', { method_id: cash, lines: [{ variant_id: await vid('Maillot domicile', 'M'), qty: 2, unit_price_cents: 18000 }, { variant_id: await vid('Maillot domicile', 'L'), qty: 3, unit_price_cents: 18000 }, { variant_id: await vid('Écharpe'), qty: 4, unit_price_cents: 5000 }, { variant_id: await vid('Casquette'), qty: 2, unit_price_cents: 7000 }] });
    expect(v).toMatchObject({ net_cents: 124000, units: 11, correctable: true }); expect(v.lines.length).toBe(4); expect([await qty('Maillot domicile', 'M'), await qty('Maillot domicile', 'L'), await qty('Écharpe'), await qty('Casquette')]).toEqual([8, 12, 16, 8]); await coherent();
  });
  it('disponibilité contrôlée par taille : une seule taille insuffisante bloque toute la vente', async () => {
    const r = await raw('vendeur', '/sales', { method_id: cash, lines: [{ variant_id: await vid('Écharpe'), qty: 1, unit_price_cents: 5000 }, { variant_id: await vid('Maillot domicile', 'S'), qty: 8, unit_price_cents: 18000 }] }); expect(r.status).toBe(409); expect(r.body.error).toMatch(/Maillot domicile – S : 7 disponible/); expect(await qty('Écharpe')).toBe(16);
    expect((await raw('vendeur', '/sales', { method_id: cash, lines: [{ variant_id: await vid('Écharpe'), qty: 1, unit_price_cents: 100 }] })).status).toBe(409);   // prix : réservé au responsable
  });
  it('correction : avant et après au journal, stock et recette suivent', async () => {
    const n = ok(await put(R, `/sales/${v.id}`, { method_id: cash, reason: 'Une écharpe de trop', lines: v.lines.map((l: any) => ({ variant_id: l.variant_id, qty: l.label === 'Écharpe' ? 3 : l.qty, unit_price_cents: l.unit_price_cents })) })); expect(n.net_cents).toBe(119000); expect(await qty('Écharpe')).toBe(17);
    const j = (await get(R, `/sales/${n.id}`)).journal.find((x: any) => x.action === 'correction'); const art = j.details.find((x: any) => x.key === 'articles'); expect(art.before).toContain('4 × Écharpe'); expect(art.after).toContain('3 × Écharpe'); expect((await get(R, `/sales/${v.id}`)).cancel_reason).toContain(n.number); await coherent();
  });
});

describe('Distribution interne : plusieurs équipements', () => {
  const E = 'premiere'; let d: any; let fig: any; const body = async (x: any = {}) => ({ date: today, space: E, team_id: team, recipient: 'Responsable matériel', motive: 'Entraînement', notes: 'Vestiaire 1', lines: [['Maillot d’entraînement', 'M', 5], ['Maillot d’entraînement', 'L', 8], ['Short', 'M', 5], ['Short', 'L', 8], ['Chaussettes', '', 13], ['Survêtement équipe', 'XL', 3]].map(([n, s, k]) => ({ n, s, k })), ...x });
  const lines = async (l: any[]) => Promise.all(l.map(async (x) => ({ variant_id: await vid(x.n, x.s, E), qty: x.k })));
  beforeAll(async () => { const l = (name: string, size: string | null, n: number) => ({ new_product: np(name, 'Équipements'), size, qty: n, unit_cost_cents: 5000 }); await post(R, '/supplies', { date: today, space: E, lines: [l('Maillot d’entraînement', 'M', 10), l('Maillot d’entraînement', 'L', 10), l('Short', 'M', 10), l('Short', 'L', 10), l('Chaussettes', null, 20), l('Survêtement équipe', 'XL', 5)] }); fig = await get(R, '/dashboard?period=year'); });
  it('les six lignes de l’exemple sous un seul numéro : stock déduit, aucun chiffre d’affaires ni dépense', async () => {
    const spent = await count('expenses'), income = await count('revenues'); const b = await body(); const x = { ...b, lines: await lines(b.lines), client_ref: 'cle-distrib-0001' }; d = await post('magasinier', '/distributions', x); expect(d).toMatchObject({ units: 42, space: E, recipient: 'Responsable matériel', reason: 'Entraînement', notes: 'Vestiaire 1', status: 'validee', editable: true }); expect(d.lines.length).toBe(6); expect(d.cost_cents).toBeUndefined();
    expect((await post('magasinier', '/distributions', x)).id).toBe(d.id); expect(await count('store_issues')).toBe(1); expect([await qty('Maillot d’entraînement', 'M', E), await qty('Maillot d’entraînement', 'L', E), await qty('Short', 'L', E), await qty('Chaussettes', '', E), await qty('Survêtement équipe', 'XL', E)]).toEqual([5, 2, 2, 7, 2]);
    expect([await count('expenses'), await count('revenues')]).toEqual([spent, income]); expect((await get(R, '/dashboard?period=year')).sales).toEqual(fig.sales); await coherent();
  });
  it('contrôles : stock, espace, Store des fans, motif, droits', async () => {
    const b = await body(); const one1 = (v: number, n = 1) => ({ ...b, lines: [{ variant_id: v, qty: n }] }); const s = await vid('Survêtement équipe', 'XL', E); const r = await raw('magasinier', '/distributions', { ...b, lines: [{ variant_id: await vid('Chaussettes', '', E), qty: 1 }, { variant_id: s, qty: 3 }] }); expect(r.status).toBe(409); expect(r.body.error).toContain('2 disponible'); expect(await qty('Chaussettes', '', E)).toBe(7);
    expect((await raw('magasinier', '/distributions', one1(await vid('Écharpe')))).status).toBe(409); expect((await raw('magasinier', '/distributions', { ...one1(s), space: 'jeunes' })).status).toBe(409); expect((await raw('magasinier', '/distributions', { ...one1(s), space: 'store' })).status).toBe(400); expect((await raw('magasinier', '/distributions', { ...one1(s), motive: '' })).status).toBe(400); expect((await raw('vendeur', '/distributions', one1(s))).status).toBe(403); expect((await raw('magasinier', '/distributions', { ...one1(s), team_id: null, group: null })).status).toBe(400);
  });
  it('correction : annulée et remplacée, seule la nouvelle compte ; historique lié', async () => {
    const b = await body(); const l = await lines(b.lines); l[0].qty = 7; l.pop(); const n = ok(await put('magasinier', `/distributions/${d.id}`, { ...b, lines: l, reason: 'Deux maillots oubliés' })); expect(n.units).toBe(41); expect(await qty('Maillot d’entraînement', 'M', E)).toBe(3); expect(await qty('Survêtement équipe', 'XL', E)).toBe(5);
    const old = await get(R, `/distributions/${d.id}`); expect(old).toMatchObject({ status: 'annulee', held: 0, editable: false }); expect(old.cancel_reason).toContain(n.number); expect(old.lines.length).toBe(6); const j = (await get(R, `/distributions/${n.id}`)).journal.find((x: any) => x.action === 'correction'); expect(j.details.find((x: any) => x.key === 'articles').before).toContain('5 × Maillot d’entraînement – M'); expect(j.reason).toBe('Deux maillots oubliés');
    const who = ok(await A[R].get('/api/store/equipment/holders')); expect(who.length).toBe(1); expect(who[0].units).toBe(41); const sp = ok(await A[R].get('/api/store/spaces')).spaces.find((s: any) => s.space === E); expect(sp).toMatchObject({ distributed: 41, distributed_period: 41 }); d = n; await coherent();
  });
  it('catégorie de jeunes, groupe de l’école écrit librement ; annulation', async () => {
    await post(R, '/supplies', { date: today, space: 'jeunes', lines: [{ variant_id: await vid('Short', 'M', E), qty: 6, unit_cost_cents: 4000 }] }); const g = await post('magasinier', '/distributions', { date: today, space: 'jeunes', youth_category_id: u16, motive: 'Tournoi', lines: [{ variant_id: await vid('Short', 'M', 'jeunes'), qty: 4 }] }); expect(g).toMatchObject({ beneficiary: 'U16', kind: 'categorie' }); expect(await qty('Short', 'M', E)).toBe(5);
    await post(R, '/supplies', { date: today, space: 'ecole', lines: [{ variant_id: await vid('Short', 'M', E), qty: 6, unit_cost_cents: 4000 }] }); expect(await post('magasinier', '/distributions', { date: today, space: 'ecole', group: 'Groupe du mercredi', motive: 'Séances', lines: [{ variant_id: await vid('Short', 'M', 'ecole'), qty: 2 }] })).toMatchObject({ beneficiary: 'Groupe du mercredi', space: 'ecole' });
    expect(await post('magasinier', `/distributions/${g.id}/cancel`, { reason: 'Tournoi reporté' }, 200)).toMatchObject({ status: 'annulee', cancel_reason: 'Tournoi reporté' }); expect(await qty('Short', 'M', 'jeunes')).toBe(6); expect((await raw('magasinier', `/distributions/${g.id}/cancel`, { reason: 'Encore une fois' })).status).toBe(409); expect((await A.magasinier.post(`/api/store/issues/${g.id}/returns`).send({ lines: [{ line_id: g.lines[0].id, qty: 1, condition: 'reutilisable' }] })).status).toBe(409); await coherent();
  });
  it('après un retour, plus de correction : le stock n’est jamais compté deux fois', async () => {
    ok(await A.magasinier.post(`/api/store/issues/${d.id}/returns`).send({ lines: [{ line_id: d.lines[0].id, qty: 1, condition: 'reutilisable' }] })); expect((await get(R, `/distributions/${d.id}`)).fixable).toBe(false); expect((await raw('magasinier', `/distributions/${d.id}/cancel`, { reason: 'Trop tard ici' })).status).toBe(409); expect(await qty('Maillot d’entraînement', 'M', E)).toBe(4); await coherent();
  });
  it('historique : liste, recherche, bon PDF', async () => {
    const l = ok(await A[R].get('/api/store/issues?q=Chaussettes')); expect(l.total).toBe(2); expect(l.rows.map((x: any) => x.status).sort()).toEqual(['annulee', 'validee']); expect(ok(await A[R].get('/api/store/issues?q=mercredi')).total).toBe(1); const pdf = await A[R].get(`/api/store/issues/${d.id}/pdf`); expect(pdf.headers['content-type']).toContain('pdf');
  });
});

describe('États PDF : ventes et achats, dates et produits choisis', () => {
  const pdf = async (who: string, body: any) => { const r = await A[who].post('/api/etats/pdf').send({ cover: false, ...body }).buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }); if (r.status !== 200) return { status: r.status, text: '' }; const f = path.join(os.tmpdir(), `st-${Date.now()}-${Math.random()}.pdf`); fs.writeFileSync(f, r.body); try { return { status: 200, text: execFileSync('pdftotext', ['-layout', f, '-']).toString() }; } finally { fs.unlinkSync(f); } };
  const id = async (name: string) => (await one<any>('SELECT id FROM store_products WHERE name=$1', [name]))!.id; const report = async (key: string, q = '') => ok(await A[R].get(`/api/store/reports/${key}?period=custom&from=${start}&to=${today}${q}`));
  it('ventes d’un produit : seulement ses lignes, total exact', async () => {
    const d = await report('ventes_detail', `&product=${await id('Écharpe')}`); expect(d.sections[1].rows.map((r: any) => [r.name, r.qty, r.net_cents])).toEqual([['Écharpe', 3, 15000]]); expect(d.sections[1].total.net_cents).toBe(15000); const all = await report('ventes_detail'); expect(all.sections[1].total.net_cents).toBe(119000); expect(all.sections[1].rows.length).toBe(4);
    const r = await pdf('admin', { etats: ['store_ventes_detail'], from: today, to: today, product_ids: [await id('Écharpe'), await id('Casquette')] }); expect(r.status).toBe(200); expect(r.text).toContain('Écharpe'); expect(r.text).toContain('Casquette'); expect(r.text).not.toContain('Maillot domicile'); expect(r.text).toMatch(/290,00 MAD/);
  });
  it('achats : opérations supprimées exclues, tous espaces, dates respectées', async () => {
    const d = await report('achats_detail', `&product=${await id('Short')}`); expect(d.sections[1].rows.map((r: any) => [r.size, r.qty, r.space_label]).sort()).toEqual([['L', 10, 'Première équipe'], ['M', 10, 'Première équipe'], ['M', 6, 'Catégories de jeunes'], ['M', 6, 'École de loisir']].sort()); const t = await report('achats_detail'); const sql = await one<any>(`SELECT SUM(l.cost_cents)::bigint c FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id WHERE r.status='validee'`); expect(t.sections[1].total.cost_cents).toBe(sql!.c);
    const both = await pdf('admin', { etats: ['store_ventes_detail', 'store_achats_detail'], from: today, to: today, product_ids: [await id('Gourde')] }); expect(both.text).toContain('Aucune vente pour ce choix'); expect(both.text).toContain('Gourde'); expect((await pdf('admin', { etats: ['store_achats_detail'], from: start, to: addDays(today, -1) })).text).toContain('Aucun achat');
  });
  it('filtres : droits, produit inconnu, dates inversées', async () => {
    expect(ok(await A[R].get('/api/store/reports')).map((r: any) => r.key)).toEqual(expect.arrayContaining(['ventes_detail', 'achats_detail'])); const f = ok(await A.admin.get('/api/etats/store-filters')); expect(f.products.length).toBeGreaterThan(5); expect(f.suppliers.map((s: any) => s.name)).toContain('Atlas Sport'); expect((await pdf('admin', { etats: ['store_ventes_detail'], from: today, to: today, product_ids: [999999] })).status).toBe(400); expect((await pdf('admin', { etats: ['store_ventes_detail'], from: today, to: start })).status).toBe(400);
  });
});
