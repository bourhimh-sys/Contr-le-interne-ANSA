// Store officiel : paramétrage, numérotation, registre des mouvements, valorisation, lien avec les finances du club.
//
// RÈGLES DE STOCK
//  - Le stock d'une variante (produit × taille × couleur × modèle) ne change que par applyMove() : une ligne de store_moves par
//    variation, avec stock avant / après, motif, document et utilisateur. La base refuse toute autre modification (migration 013).
//  - Toutes les écritures du Store passent par openStore() : verrou par club pris au début de la transaction. Deux ventes
//    simultanées sont donc traitées l'une après l'autre, chacune sur le stock réel du moment ; si une étape échoue, tout est annulé.
// RÈGLES FINANCIÈRES
//  - Une vente = UNE recette du club (revenues, data_origin = 'store') et un encaissement par règlement.
//  - Un retour = UNE recette négative à la date du retour : le chiffre d'affaires net du club est toujours celui du Store.
//  - Un avoir ou une reprise imputée sur un reste dû = deux encaissements de compensation (+ et −) sans effet sur la trésorerie.
//  - Une facture fournisseur = UNE dépense du club ; la commande non encore facturée y figure comme engagement.
//  - Le coût des marchandises vendues et la valeur du stock sont des données de gestion : ils ne créent pas de dépense en plus des achats.
import type { Request } from 'express';
import { HttpError, assertPeriodOpen } from './http.js';
import { todayCasablanca } from './kpi-core.js';
import { enterStock, exitStock, moveLabel, MOVE_TYPES, VALUATION_LABELS, type MoveType, type Space, type Valuation } from './store-core.js';

export type Db = { query: (sql: string, p?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export const one = async <T = any>(c: Db, sql: string, p: any[] = []): Promise<T | undefined> => (await c.query(sql, p)).rows[0];
export const all = async <T = any>(c: Db, sql: string, p: any[] = []): Promise<T[]> => (await c.query(sql, p)).rows;
export const madTxt = (c: number) => `${(c / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u202f\u00a0]/g, ' ')} MAD`;
export const dfr = (d: any) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');

/** Libellé d'une variante (taille, couleur, modèle) ; alias attendus : v = store_variants, z = store_sizes. */
export const VLABEL = `concat_ws(' · ', z.label, NULLIF(v.color,''), NULLIF(v.model,''))`;
export const withLabel = (name: string, variant?: string | null) => (variant ? `${name} – ${variant}` : name);

export interface StoreSettings {
  club_id: number; store_name: string; department_id: number; revenue_category_id: number; purchase_category_id: number; cash_account_id: number;
  valuation: Valuation; team_category_id: number | null; team_department_id: number | null; default_vat_rate: number; youth_category_id: number | null; youth_department_id: number | null; allow_forced_exit: boolean; near_min_pct: number; seller_max_discount_pct: number; separation_duties: boolean; receipt_footer: string | null; created_at: any;
}

// ------------------------------------------------------------ Paramétrage initial (explicite, par l'administrateur)
export const DEFAULT_CATEGORIES = ['Maillots officiels', 'Tenues d’entraînement', 'Survêtements', 'Écharpes', 'Casquettes', 'Drapeaux', 'Accessoires', 'Produits dérivés', 'Équipements sportifs', 'Autres produits'];
export const DEFAULT_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
export const STORE_DEPARTMENT = 'Store officiel';
/** Indicateurs du Store ajoutés à la bibliothèque du club : objectifs, revues, alertes de seuil et rapports s'y appliquent comme aux autres. */
export const STORE_KPIS = [
  ['M1', 'Chiffre d’affaires net du Store', 'Ventes du Store après remises, retours et remboursements.', 'Ventes brutes − remises − retours et remboursements', 'MAD', 'hausse_favorable', 'pourcentage', 'Ventes et retours du Store', 'Identique aux recettes « Store » du contrôle de gestion : aucune double saisie.'],
  ['M2', 'Taux de marque du Store', 'Part du chiffre d’affaires net du Store conservée après le coût des marchandises vendues.', 'Marge brute ÷ chiffre d’affaires net × 100', '%', 'hausse_favorable', 'points', 'Ventes, retours et coût des marchandises vendues', 'Marge commerciale : ne pas confondre avec le bénéfice, les autres charges du Store viennent en plus.'],
  ['M3', 'Résultat du Store', 'Ce que l’activité du Store rapporte réellement au club.', 'Marge brute − pertes − dons et échantillons − autres charges du département Store', 'MAD', 'hausse_favorable', 'pourcentage', 'Store et dépenses du département « Store officiel »', 'Un résultat négatif signifie que la marge ne couvre pas les pertes et les charges.'],
  ['M4', 'Valeur du stock du Store', 'Valeur au coût des produits en stock à la date d’arrêté.', 'Somme des mouvements valorisés (CMP ou FIFO)', 'MAD', 'neutre', 'pourcentage', 'Registre des mouvements de stock', 'Élément du patrimoine du club : un stock qui augmente immobilise de la trésorerie.'],
] as const;

export interface SetupOptions { start_date: string; cash_account_id?: number | null; bank_account_id?: number | null; valuation?: Valuation }
export async function setupStore(c: Db, clubId: number, userId: number, o: SetupOptions) {
  const created: string[] = [];
  const account = async (id: number, what: string) => {
    const a = await one(c, 'SELECT id, type FROM bank_accounts WHERE id=$1 AND club_id=$2 AND active', [id, clubId]);
    if (!a) throw new HttpError(400, `Compte invalide (${what}).`);
    return a;
  };
  let dep = await one(c, 'SELECT id FROM departments WHERE club_id=$1 AND name=$2', [clubId, STORE_DEPARTMENT]);
  if (!dep) { dep = await one(c, 'INSERT INTO departments(club_id,name) VALUES ($1,$2) RETURNING id', [clubId, STORE_DEPARTMENT]); created.push(`département « ${STORE_DEPARTMENT} »`); }
  const cat = async (kind: 'recette' | 'depense', code: string, name: string) => {
    const x = await one(c, 'SELECT id FROM categories WHERE club_id=$1 AND kind=$2 AND code=$3', [clubId, kind, code]);
    if (x) return x.id as number;
    created.push(`catégorie de ${kind === 'recette' ? 'recettes' : 'dépenses'} « ${name} »`);
    return (await one(c, 'INSERT INTO categories(club_id,kind,code,name,is_operating,sort) VALUES ($1,$2,$3,$4,TRUE,95) RETURNING id', [clubId, kind, code, name]))!.id as number;
  };
  const revCat = await cat('recette', 'MERC', 'Merchandising');
  const buyCat = await cat('depense', 'STO_ACH', 'Achats de marchandises (Store)');
  await cat('depense', 'STO_CHG', 'Autres charges du Store');
  let cash = o.cash_account_id ? (await account(o.cash_account_id, 'caisse du Store')) : await one(c, `SELECT id FROM bank_accounts WHERE club_id=$1 AND name='Caisse Store'`, [clubId]);
  if (o.cash_account_id && (cash as any).type !== 'caisse') throw new HttpError(400, 'Le compte des ventes en espèces doit être une caisse.');
  if (!cash) { cash = await one(c, `INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) VALUES ($1,'Caisse Store','caisse',$2,0) RETURNING id`, [clubId, o.start_date]); created.push('compte « Caisse Store »'); }
  const bank = o.bank_account_id ? (await account(o.bank_account_id, 'paiements par carte, virement et mobile')).id : null;
  const methods: [string, string, number | null][] = [['especes', 'Espèces', cash!.id], ['carte', 'Carte bancaire', bank], ['virement', 'Virement bancaire', bank], ['mobile', 'Paiement mobile', bank]];
  for (const [i, [code, label, acc]] of methods.entries()) {
    const r = await one(c, 'INSERT INTO store_payment_methods(club_id,code,label,account_id,active,sort) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (club_id,label) DO NOTHING RETURNING id', [clubId, code, label, acc, acc != null, i]);
    if (r) created.push(`mode de paiement « ${label} »${acc ? '' : ' (à activer après choix d’un compte)'}`);
  }
  for (const [i, name] of DEFAULT_CATEGORIES.entries()) {
    const r = await one(c, 'INSERT INTO store_categories(club_id,name,sort) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id', [clubId, name, i]);
    if (r) created.push(`catégorie « ${name} »`);
  }
  for (const [i, label] of DEFAULT_SIZES.entries()) {
    const r = await one(c, 'INSERT INTO store_sizes(club_id,label,sort) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id', [clubId, label, i]);
    if (r) created.push(`taille ${label}`);
  }
  for (const k of STORE_KPIS) {
    const r = await one(c, `INSERT INTO kpi_definitions(club_id,code,family,name,definition,formula,unit,direction,variance_mode,source,interpretation,responsible)
      VALUES ($1,$2,'financier',$3,$4,$5,$6,$7,$8,$9,$10,'Responsable du Store') ON CONFLICT DO NOTHING RETURNING id`, [clubId, ...k]);
    if (r) created.push(`indicateur ${k[0]} « ${k[1]} »`);
  }
  if (!(await one(c, 'SELECT 1 FROM store_settings WHERE club_id=$1', [clubId]))) {
    await c.query(`INSERT INTO store_settings(club_id,department_id,revenue_category_id,purchase_category_id,cash_account_id,valuation,receipt_footer,updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [clubId, dep!.id, revCat, buyCat, cash!.id, o.valuation ?? 'cmp', 'Merci pour votre soutien au club. Échange possible sur présentation de ce ticket.', userId]);
    await c.query(`UPDATE store_settings SET team_department_id=(SELECT id FROM departments WHERE club_id=$1 AND name='Équipe première'), youth_department_id=(SELECT id FROM departments WHERE club_id=$1 AND name='Formation') WHERE club_id=$1`, [clubId]);
    created.push('paramètres du Store');
  }
  for (const [name, a, b] of [['U14', 13, 14], ['U16', 15, 16], ['U18', 17, 18]] as const) {
    const r = await one(c, `INSERT INTO youth_categories(club_id,name,age_min,age_max,department_id) SELECT $1,$2,$3,$4,(SELECT youth_department_id FROM store_settings WHERE club_id=$1) ON CONFLICT (club_id,name) DO NOTHING RETURNING id`, [clubId, name, a, b]);
    if (r) created.push(`catégorie de jeunes ${name}`);
  }
  return created;
}

const NOT_READY = 'Le Store n’est pas encore paramétré : un administrateur doit l’initialiser (Store > Paramètres du Store).';
export async function settingsOf(c: Db, clubId: number): Promise<StoreSettings> {
  const s = await one<StoreSettings>(c, 'SELECT * FROM store_settings WHERE club_id=$1', [clubId]);
  if (!s) throw new HttpError(409, NOT_READY, { code: 'non_initialise' });
  return s;
}

// ------------------------------------------------------------ Contexte d'écriture
export interface Ctx { req: Request; c: Db; clubId: number; userId: number; userLabel: string; isAdmin: boolean; st: StoreSettings; today: string }
/** À appeler au début de chaque transaction du Store : verrouille les écritures du Store de ce club jusqu'à la fin de la transaction. */
export async function openStore(req: Request, c: Db): Promise<Ctx> {
  const u = req.user!;
  const st = await one<StoreSettings>(c, 'SELECT * FROM store_settings WHERE club_id=$1 FOR UPDATE', [u.club_id]);
  if (!st) throw new HttpError(409, NOT_READY, { code: 'non_initialise' });
  return { req, c, clubId: u.club_id, userId: u.id, userLabel: u.full_name, isAdmin: u.role === 'admin', st, today: todayCasablanca() };
}

/** Une même demande (clé générée par l'écran) n'est traitée qu'une fois : le résultat déjà enregistré est renvoyé. */
export async function once<T extends { id: number }>(x: Ctx, key: string | null | undefined, entity: string, load: (id: number) => Promise<T>, create: () => Promise<T>): Promise<{ row: T; replay: boolean }> {
  if (key) {
    const r = await one(x.c, 'SELECT entity, entity_id FROM store_requests WHERE club_id=$1 AND key=$2', [x.clubId, key]);
    if (r) { if (r.entity !== entity) throw new HttpError(409, 'Demande déjà traitée.'); return { row: await load(r.entity_id), replay: true }; }
  }
  const row = await create();
  if (key) await x.c.query('INSERT INTO store_requests(club_id,key,entity,entity_id) VALUES ($1,$2,$3,$4)', [x.clubId, key, entity, row.id]);
  return { row, replay: false };
}

const DOCS = {
  mouvement: ['MVT', 6], vente: ['VTE', 5], commande_client: ['CMD', 4], commande_fournisseur: ['CDF', 4], reception: ['BR', 4], retour: ['RET', 4], avoir: ['AVO', 4], inventaire: ['INV', 3], commande_historique: ['CDH', 4], stock_initial: ['STI', 3], dotation: ['DOT', 4], transfert: ['TRF', 4],
} as const;
/** Numéro de document : PRÉFIXE-AAAA-00001, continu par club et par année, jamais réutilisé. */
export async function nextNo(x: Ctx, kind: keyof typeof DOCS, date = x.today) {
  const [prefix, width] = DOCS[kind]; const year = Number(date.slice(0, 4));
  return `${prefix}-${year}-${String(await bump(x, kind, year)).padStart(width, '0')}`;
}
export const nextCustomerCode = async (x: Ctx) => `CLI-${String(await bump(x, 'client', 0)).padStart(5, '0')}`;
async function bump(x: Ctx, kind: string, year: number) {
  return (await one(x.c, `INSERT INTO store_counters(club_id,kind,year,last) VALUES ($1,$2,$3,1) ON CONFLICT (club_id,kind,year) DO UPDATE SET last=store_counters.last+1 RETURNING last`, [x.clubId, kind, year]))!.last as number;
}

// ------------------------------------------------------------ Contrôle interne
/**
 * Séparation des responsabilités : la personne qui a fait l'opération `ownerId` ne fait pas aussi celle-ci.
 * Exception : l'administrateur, avec une justification conservée dans l'opération et dans le journal d'audit.
 */
export function assertSeparation(x: Ctx, ownerId: number | null | undefined, what: string, note?: string | null): string | null {
  if (!x.st.separation_duties || ownerId == null || ownerId !== x.userId) return null;
  if (!x.isAdmin) throw new HttpError(403, `Séparation des responsabilités : ${what}. Une autre personne habilitée doit effectuer cette opération.`, { code: 'separation' });
  if (!note || note.trim().length < 10) throw new HttpError(409, `Séparation des responsabilités : ${what}. En tant qu’administrateur, vous pouvez passer outre en indiquant une justification (10 caractères minimum).`, { code: 'justification' });
  return note.trim();
}
export function assertPast(x: Ctx, date: string, what: string) { if (date > x.today) throw new HttpError(400, `${what} ne peut pas être dans le futur.`); }

/** Compte utilisable à cette date : une opération antérieure à l'ouverture du compte n'apparaîtrait pas dans la trésorerie. */
export async function usableAccount(x: Ctx, accountId: number, date: string) {
  const a = await one(x.c, 'SELECT id, name, type, opening_date, active FROM bank_accounts WHERE id=$1 AND club_id=$2', [accountId, x.clubId]);
  if (!a || !a.active) throw new HttpError(400, 'Compte de trésorerie invalide ou inactif.');
  if (a.opening_date > date) throw new HttpError(400, `Le compte « ${a.name} » est ouvert depuis le ${dfr(a.opening_date)} : une opération antérieure n’apparaîtrait pas dans la trésorerie.`);
  return a;
}
export async function usableMethod(x: Ctx, methodId: number, date: string) {
  const m = await one(x.c, 'SELECT * FROM store_payment_methods WHERE id=$1 AND club_id=$2', [methodId, x.clubId]);
  if (!m || !m.active || !m.account_id) throw new HttpError(400, 'Mode de paiement invalide ou inactif.');
  await usableAccount(x, m.account_id, date);
  return m as { id: number; code: string; label: string; account_id: number };
}

// ------------------------------------------------------------ Variantes et disponibilité
export const VARIANT_SELECT = `SELECT v.*, p.sku, p.name product_name, p.status product_status, p.archived_at, p.deleted_at, p.sale_price_cents product_price_cents,
    COALESCE(v.sale_price_cents, p.sale_price_cents) price_cents, p.purchase_price_cents, p.min_stock product_min, p.max_stock product_max, p.category_id, p.supplier_id, v.space destination, p.destination main_space, p.school_kind,
    ${VLABEL} variant_label
  FROM store_variants v JOIN store_products p ON p.id=v.product_id LEFT JOIN store_sizes z ON z.id=v.size_id`;
/** Variantes verrouillées dans l'ordre des identifiants (jamais d'interblocage) ; erreur si l'une n'appartient pas au Store du club. */
export async function lockVariants(x: Ctx, ids: number[]): Promise<Map<number, any>> {
  const uniq = [...new Set(ids)];
  const rows = await all(x.c, `${VARIANT_SELECT} WHERE v.club_id=$1 AND v.id = ANY($2::int[]) ORDER BY v.id FOR UPDATE OF v`, [x.clubId, uniq]);
  if (rows.length !== uniq.length) throw new HttpError(400, 'Produit ou variante inconnu(e).');
  return new Map(rows.map((r) => [r.id, r]));
}
export const variantName = (v: any) => withLabel(v.product_name, v.variant_label);
/** Quantités réservées par les commandes clients confirmées ou prêtes. */
export const RESERVED = `(SELECT COALESCE(SUM(ol.qty),0) FROM store_order_lines ol JOIN store_orders so ON so.id=ol.order_id WHERE ol.variant_id=v.id AND so.status IN ('confirmee','prete'))`;
export async function reservedQty(x: Ctx, ids: number[], exceptOrder: number | null = null): Promise<Map<number, number>> {
  const rows = await all(x.c, `SELECT ol.variant_id id, SUM(ol.qty)::int n FROM store_order_lines ol JOIN store_orders so ON so.id=ol.order_id
    WHERE so.club_id=$1 AND so.status IN ('confirmee','prete') AND ol.variant_id = ANY($2::int[]) AND so.id <> $3 GROUP BY 1`, [x.clubId, ids, exceptOrder ?? 0]);
  return new Map(rows.map((r) => [r.id, r.n]));
}
/** Coût unitaire de référence d'une variante sans stock : dernière entrée, sinon prix d'achat de la fiche. */
export const fallbackCost = (v: any) => Number(v.last_cost_cents ?? v.purchase_price_cents ?? 0);

/** Sortie supérieure au stock : réservée à l'administrateur, avec justification. Renvoie la justification ou null. */
export interface Lack { name: string; available: number; requested: number; reserved?: number }
export function forceNote(x: Ctx, note: string | null | undefined, lacking: Lack[]) {
  if (!lacking.length) return null;
  const text = lacking.map((l) => `${l.name} : ${l.available} disponible(s)${l.reserved ? ` (${l.reserved} réservé(s) par des commandes clients)` : ''}, ${l.requested} demandé(s)`).join(' ; ');
  // par défaut aucun stock ne devient négatif ; l'administrateur peut rétablir l'exception justifiée dans les paramètres
  if (!x.isAdmin || !x.st.allow_forced_exit) throw new HttpError(409, `Stock insuffisant — ${text}.`, { code: 'stock_insuffisant', lines: lacking, can_force: false });
  if (!note || note.trim().length < 10) throw new HttpError(409, `Stock insuffisant — ${text}. Seul l’administrateur peut autoriser cette sortie, avec une justification (10 caractères minimum).`, { code: 'stock_insuffisant', lines: lacking, can_force: true });
  return note.trim();
}

// ------------------------------------------------------------ LE mouvement de stock (seul point de modification des quantités)
export interface MoveInput {
  variantId: number; type: MoveType; qty: number;             // quantité positive ; le sens vient du type
  reason: string; date?: string;
  doc?: { type: 'vente' | 'reception' | 'retour' | 'inventaire' | 'sortie' | 'entree' | 'dotation' | 'transfert'; id?: number | null; ref?: string | null };
  cost?: number;                                              // entrée : coût total ; retour au fournisseur : coût d'origine à reprendre
  force?: string | null;                                      // justification de l'administrateur (sortie supérieure au stock ou aux quantités libres)
  layerMoveId?: number | null;                                // retour au fournisseur (FIFO) : lot à reprendre
}
export interface MoveResult { id: number; number: string; cost_cents: number; adjust_cents: number; stock_after: number }
export async function applyMove(x: Ctx, m: MoveInput): Promise<MoveResult> {
  const { c, clubId, st } = x; const date = m.date ?? x.today;
  const def = MOVE_TYPES.find((t) => t.value === m.type)!;
  if (!Number.isInteger(m.qty) || m.qty <= 0) throw new HttpError(400, 'Quantité invalide.');
  await assertPeriodOpen(clubId, date, c as any);
  const v = (await lockVariants(x, [m.variantId])).get(m.variantId)!;
  const layers = st.valuation === 'fifo' ? (await all(c, 'SELECT id, qty_left qty, value_left_cents value, move_id FROM store_layers WHERE variant_id=$1 AND qty_left > 0 ORDER BY id', [v.id])) : undefined;
  const s = { qty: v.stock_qty as number, value: v.stock_value_cents as number, layers };
  let cost = 0, adjust = 0, change = 0, qty = 0, value = 0, forced: string | null = null, newLayer: { qty: number; value: number } | null = null;

  if (def.direction === 'sortie') {
    if (m.qty > s.qty) forced = forceNote(x, m.force, [{ name: variantName(v), available: Math.max(0, s.qty), requested: m.qty }]);
    let r = exitStock(st.valuation, s, m.qty, fallbackCost(v));
    if (m.type === 'retour_fournisseur' && m.cost != null && m.qty <= s.qty) r = takeBack(s, m.qty, m.cost, m.layerMoveId) ?? r;
    for (const t of r.taken) await c.query('UPDATE store_layers SET qty_left=qty_left-$2, value_left_cents=value_left_cents-$3 WHERE id=$1', [t.id, t.qty, t.value]);
    cost = r.cost; change = -r.cost; qty = r.qty; value = r.value;
  } else {
    cost = m.cost ?? Math.round(m.qty * (s.qty > 0 ? s.value / s.qty : fallbackCost(v)));
    const r = enterStock(s, m.qty, cost);
    adjust = r.adjust; change = r.change; qty = r.qty; value = r.value; newLayer = r.layer;
  }
  const signed = def.direction === 'sortie' ? -m.qty : m.qty;
  const number = await nextNo(x, 'mouvement');
  const mv = (await one(c, `INSERT INTO store_moves(club_id,number,move_date,product_id,variant_id,type,qty,stock_before,stock_after,value_cents,value_after_cents,adjust_cents,reason,doc_type,doc_id,doc_ref,forced,justification,user_id,user_label)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
    [clubId, number, date, v.product_id, v.id, m.type, signed, s.qty, qty, change, value, adjust, m.reason.slice(0, 500), m.doc?.type ?? null, m.doc?.id ?? null, m.doc?.ref ?? null, !!forced, forced ?? m.force?.trim() ?? null, x.userId, x.userLabel]))!;
  // dernier coût d'entrée connu : utile pour valoriser une variante dont le stock est épuisé
  const last = ['reception', 'achat', 'ouverture'].includes(m.type) && m.qty > 0 && !(m.type === 'ouverture' && !cost) ? Math.round(cost / m.qty) : null;   // stock initial sans coût connu : aucun coût de référence
  await c.query('UPDATE store_variants SET stock_qty=$2, stock_value_cents=$3, last_cost_cents=COALESCE($4, last_cost_cents) WHERE id=$1', [v.id, qty, value, last]);
  if (newLayer && st.valuation === 'fifo') await c.query('INSERT INTO store_layers(club_id,variant_id,move_id,entered_on,qty_in,qty_left,value_left_cents) VALUES ($1,$2,$3,$4,$5,$5,$6)', [clubId, v.id, mv.id, date, newLayer.qty, newLayer.value]);
  if (v.destination === 'ecole') await syncSchoolItem(x, { ...v, last_cost_cents: last ?? v.last_cost_cents }, qty > 0 ? Math.round(value / qty) : last);
  return { id: mv.id, number, cost_cents: cost, adjust_cents: adjust, stock_after: qty };
}
/** Fiche « équipement » du module École correspondant à une ligne de stock de l'espace École : créée si besoin, coût et désignation à jour. Le stock, lui, est lu dans le registre. */
export async function syncSchoolItem(x: Ctx, v: any, unit: number | null) {
  const name = [v.product_name, v.color, v.model].filter(Boolean).join(' ').slice(0, 120); const size = v.size_id ? (await one(x.c, 'SELECT label FROM store_sizes WHERE id=$1', [v.size_id]))?.label ?? null : null;
  const item = await one(x.c, 'SELECT id FROM school_items WHERE variant_id=$1', [v.id]);
  if (item) { await x.c.query('UPDATE school_items SET designation=$2, unit_cost_cents=COALESCE($3, unit_cost_cents) WHERE id=$1', [item.id, name, unit]); return item.id as number; }
  let ref = [v.sku, v.color, v.model].filter(Boolean).join('-').toUpperCase().slice(0, 40);
  if (await one(x.c, 'SELECT 1 FROM school_items WHERE club_id=$1 AND reference=$2 AND size IS NOT DISTINCT FROM $3', [x.clubId, ref, size])) ref = `${ref.slice(0, 30)}-${v.id}`;
  return (await one(x.c, 'INSERT INTO school_items(club_id,reference,designation,kind,size,unit_cost_cents,variant_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [x.clubId, ref, name, v.school_kind, size, unit, v.id]))!.id as number;
}
/** Ligne de stock du même article (produit, taille, couleur, modèle) dans un espace donné ; null si l'article n'y a jamais été placé. */
export async function siblingIn(x: Ctx, variantId: number, space: Space): Promise<{ id: number; active: boolean } | null> {
  const v = await one(x.c, 'SELECT * FROM store_variants WHERE id=$1 AND club_id=$2', [variantId, x.clubId]); if (!v) throw new HttpError(400, 'Produit ou variante inconnu(e).');
  return (await one(x.c, 'SELECT id, active FROM store_variants WHERE product_id=$1 AND space=$2 AND COALESCE(size_id,0)=$3 AND lower(color)=lower($4) AND lower(model)=lower($5)', [v.product_id, space, v.size_id ?? 0, v.color, v.model])) ?? null;
}
/** Comme siblingIn, mais la ligne de stock est créée à zéro si besoin : même produit, même historique, nouvel espace. */
export async function variantIn(x: Ctx, variantId: number, space: Space): Promise<number> {
  const same = await siblingIn(x, variantId, space); if (same) { if (!same.active) await x.c.query('UPDATE store_variants SET active=TRUE WHERE id=$1', [same.id]); return same.id; }
  const v = (await one(x.c, 'SELECT v.*, p.sale_price_cents product_price, p.name FROM store_variants v JOIN store_products p ON p.id=v.product_id WHERE v.id=$1', [variantId]))!;
  if (space === 'store' && !(v.sale_price_cents ?? v.product_price)) throw new HttpError(409, `« ${v.name} » n’a pas de prix de vente : indiquez-le sur sa fiche avant de le placer dans le Store des fans.`);
  return (await one(x.c, 'INSERT INTO store_variants(club_id,product_id,space,size_id,color,model,last_cost_cents) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [x.clubId, v.product_id, space, v.size_id, v.color, v.model, v.last_cost_cents]))!.id as number;
}
/** Annulation d'une entrée : reprise à son coût d'origine (le coût moyen des autres produits redevient ce qu'il était), si le stock le permet. */
function takeBack(s: { qty: number; value: number; layers?: any[] }, q: number, cost: number, moveId?: number | null) {
  const value = q === s.qty ? 0 : s.value - cost;
  if (value < 0 || (q < s.qty && value === 0 && s.value > 0)) return null;
  if (s.layers) {
    const l = s.layers.find((y) => y.move_id === moveId && y.qty >= q); if (!l) return null;
    const lv = l.qty === q ? l.value : Math.round((l.value * q) / l.qty);
    return { cost: lv, taken: [{ id: l.id, qty: q, value: lv }], qty: s.qty - q, value: s.value - lv };
  }
  return { cost: s.value - value, taken: [], qty: s.qty - q, value };
}

/**
 * Changement de méthode de valorisation : prospectif. La valeur actuelle du stock ne change pas ; en passant au FIFO, elle devient
 * le premier lot de chaque variante ; en revenant au CMP, les lots sont soldés (la valeur de la variante reste celle du moment).
 */
export async function switchValuation(x: Ctx, to: Valuation) {
  if (to === x.st.valuation) return;
  if (await one(x.c, 'SELECT 1 FROM store_variants WHERE club_id=$1 AND stock_qty < 0', [x.clubId])) throw new HttpError(409, 'Régularisez d’abord les stocks négatifs (réception ou inventaire) avant de changer de méthode de valorisation.');
  await x.c.query('UPDATE store_layers SET qty_left=0, value_left_cents=0 WHERE club_id=$1 AND qty_left > 0', [x.clubId]);
  if (to === 'fifo') await x.c.query(`INSERT INTO store_layers(club_id,variant_id,move_id,entered_on,qty_in,qty_left,value_left_cents)
    SELECT club_id, id, NULL, $2::date, stock_qty, stock_qty, stock_value_cents FROM store_variants WHERE club_id=$1 AND stock_qty > 0 ORDER BY id`, [x.clubId, x.today]);
}
export const valuationLabel = (v: string) => VALUATION_LABELS[v as Valuation] ?? v;
export { moveLabel };

// ------------------------------------------------------------ Lien avec les recettes et la trésorerie du club
/** Recette du club créée par le Store : positive pour une vente, négative pour un retour. */
export async function createRevenue(x: Ctx, r: { ref: string; date: string; amount: number; due_date: string; method?: string | null; notes: string }) {
  return (await one(x.c, `INSERT INTO revenues(club_id,reference,op_date,category_id,department_id,due_cents,due_date,payment_method,notes,data_origin,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'store',$10) RETURNING id`,
    [x.clubId, `STO-${r.ref}`, r.date, x.st.revenue_category_id, x.st.department_id, r.amount, r.due_date, r.method ?? null, r.notes.slice(0, 500), x.userId]))!.id as number;
}
export async function addReceipt(x: Ctx, r: { revenueId: number; date: string; amount: number; accountId: number; method: string; kind?: 'encaissement' | 'remboursement' | 'compensation' }) {
  return (await one(x.c, 'INSERT INTO revenue_receipts(revenue_id,receipt_date,amount_cents,account_id,method,kind,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [r.revenueId, r.date, r.amount, r.accountId, r.method.slice(0, 40), r.kind ?? 'encaissement', x.userId]))!.id as number;
}
/** Compensation : solde `amount` de la recette d'une vente avec la recette négative d'un retour, sans mouvement d'argent. */
export async function compensate(x: Ctx, r: { saleRevenueId: number; returnRevenueId: number; amount: number; date: string; label: string }) {
  const accountId = x.st.cash_account_id;
  const plus = await addReceipt(x, { revenueId: r.saleRevenueId, date: r.date, amount: r.amount, accountId, method: r.label, kind: 'compensation' });
  const minus = await addReceipt(x, { revenueId: r.returnRevenueId, date: r.date, amount: -r.amount, accountId, method: r.label, kind: 'compensation' });
  return { receipt_id: plus, counter_receipt_id: minus };
}
/** Annule des encaissements créés par le Store (refusé si l'un est rapproché avec un relevé bancaire ou dans une période clôturée). */
export async function removeReceipts(x: Ctx, ids: (number | null)[]) {
  const list = ids.filter((i): i is number => i != null); if (!list.length) return;
  for (const r of await all(x.c, 'SELECT receipt_date FROM revenue_receipts WHERE id = ANY($1::int[])', [list])) await assertPeriodOpen(x.clubId, r.receipt_date, x.c as any);
  if (await one(x.c, 'SELECT 1 FROM bank_movements WHERE receipt_id = ANY($1::int[])', [list])) throw new HttpError(409, 'Un règlement de cette opération est rapproché avec un relevé bancaire : annulez d’abord le rapprochement (Trésorerie > Rapprochement).');
  await x.c.query('DELETE FROM revenue_receipts WHERE id = ANY($1::int[])', [list]);
}
export const receivedOf = async (c: Db, revenueId: number) => (await one(c, 'SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM revenue_receipts WHERE revenue_id=$1', [revenueId]))!.s as number;
