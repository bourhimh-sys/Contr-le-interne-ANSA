// Store : produits et variantes (taille, couleur, modèle), cycle de vie des fiches, clients.
// Une fiche ne porte jamais de quantité saisie : les quantités viennent uniquement du registre des mouvements.
import { HttpError, audit } from './http.js';
import { type Destination } from './store-core.js';
import { all, nextCustomerCode, one, variantIn, type Ctx } from './store.js';

// ------------------------------------------------------------ Produits
export interface VariantIn { size_id?: number | null; color?: string | null; model?: string | null; barcode?: string | null; sale_price_cents?: number | null; min_stock?: number | null; max_stock?: number | null; active?: boolean; space?: Destination }
export interface ProductIn {
  sku?: string | null; name: string; description?: string | null; category_id: number; subcategory_id?: number | null; barcode?: string | null; supplier_id?: number | null;
  purchase_price_cents?: number | null; sale_price_cents: number; min_stock?: number | null; max_stock?: number | null; status?: 'actif' | 'inactif'; destination?: Destination; school_kind?: 'tenue' | 'materiel';
}
const clean = (s: string | null | undefined) => s?.trim() || null;
async function checkProduct(x: Ctx, d: ProductIn, id: number | null) {
  const k = await one(x.c, 'SELECT id, parent_id FROM store_categories WHERE id=$1 AND club_id=$2', [d.category_id, x.clubId]);
  if (!k || k.parent_id != null) throw new HttpError(400, 'Catégorie invalide.');
  if (d.subcategory_id != null && !(await one(x.c, 'SELECT 1 FROM store_categories WHERE id=$1 AND club_id=$2 AND parent_id=$3', [d.subcategory_id, x.clubId, d.category_id]))) throw new HttpError(400, 'Cette sous-catégorie n’appartient pas à la catégorie choisie.');
  if (d.supplier_id != null && !(await one(x.c, 'SELECT 1 FROM store_suppliers WHERE id=$1 AND club_id=$2', [d.supplier_id, x.clubId]))) throw new HttpError(400, 'Fournisseur inconnu.');
  if (d.min_stock != null && d.max_stock != null && d.max_stock < d.min_stock) throw new HttpError(400, 'Le stock maximum doit être supérieur ou égal au stock minimum.');
  if ((d.destination ?? 'store') === 'store' && d.sale_price_cents <= 0) throw new HttpError(400, 'Indiquez le prix de vente : il est obligatoire pour un article vendu au Store.');
  await assertFreeBarcode(x, clean(d.barcode), { productId: id });
}
/** Un code-barres désigne un seul produit ou une seule variante dans tout le Store (lecture sans ambiguïté en caisse). */
async function assertFreeBarcode(x: Ctx, code: string | null, self: { productId?: number | null; variantId?: number | null }) {
  if (!code) return;
  const p = await one(x.c, 'SELECT name FROM store_products WHERE club_id=$1 AND barcode=$2 AND deleted_at IS NULL AND id<>$3', [x.clubId, code, self.productId ?? 0]);
  const v = await one(x.c, 'SELECT p.name FROM store_variants v JOIN store_products p ON p.id=v.product_id WHERE v.club_id=$1 AND v.barcode=$2 AND v.id<>$3', [x.clubId, code, self.variantId ?? 0]);
  if (p || v) throw new HttpError(409, `Le code-barres ${code} est déjà utilisé par « ${(p ?? v)!.name} ».`);
}
async function newSku(x: Ctx): Promise<string> {
  for (;;) {
    const n = (await one(x.c, `INSERT INTO store_counters(club_id,kind,year,last) VALUES ($1,'sku',0,1) ON CONFLICT (club_id,kind,year) DO UPDATE SET last=store_counters.last+1 RETURNING last`, [x.clubId]))!.last;
    const sku = `PRD-${String(n).padStart(4, '0')}`;
    if (!(await one(x.c, 'SELECT 1 FROM store_products WHERE club_id=$1 AND upper(sku)=$2', [x.clubId, sku]))) return sku;
  }
}
export async function createProduct(x: Ctx, d: ProductIn, variants: VariantIn[]) {
  await checkProduct(x, d, null);
  const sku = clean(d.sku)?.toUpperCase() ?? (await newSku(x));
  const dup = await one(x.c, 'SELECT name, deleted_at FROM store_products WHERE club_id=$1 AND upper(sku)=$2', [x.clubId, sku]);
  if (dup) throw new HttpError(409, `La référence ${sku} est déjà utilisée par « ${dup.name} »${dup.deleted_at ? ' (produit supprimé, restaurable)' : ''}.`);
  const p = (await one(x.c, `INSERT INTO store_products(club_id,sku,name,description,category_id,subcategory_id,barcode,supplier_id,purchase_price_cents,sale_price_cents,min_stock,max_stock,status,created_by,destination,school_kind)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [x.clubId, sku, d.name.trim(), clean(d.description), d.category_id, d.subcategory_id ?? null, clean(d.barcode), d.supplier_id ?? null, d.purchase_price_cents ?? null, d.sale_price_cents, d.min_stock ?? null, d.max_stock ?? null, d.status ?? 'actif', x.userId, d.destination ?? 'store', d.school_kind ?? 'materiel']))!;
  const list = variants.length ? variants : [{}];   // produit sans taille ni couleur : une variante unique
  for (const v of list) await insertVariant(x, p.id, { space: p.destination, ...v });
  await audit(x.req, 'create', 'store_products', p.id, null, { ...p, variantes: list.length }, null, x.c as any);
  return p;
}
export async function lockProduct(x: Ctx, id: any, allowDeleted = false) {
  const p = await one(x.c, 'SELECT * FROM store_products WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!p || (p.deleted_at && !allowDeleted)) throw new HttpError(404, 'Produit introuvable.');
  return p;
}
export async function updateProduct(x: Ctx, id: any, d: ProductIn) {
  const p = await lockProduct(x, id); if (p.archived_at) throw new HttpError(409, 'Produit archivé : restaurez-le avant de le modifier.');
  const destination = d.destination ?? p.destination;
  await checkProduct(x, { ...d, destination }, p.id);
  const sku = clean(d.sku)?.toUpperCase() ?? p.sku;
  if (sku !== p.sku && (await one(x.c, 'SELECT 1 FROM store_products WHERE club_id=$1 AND upper(sku)=$2 AND id<>$3', [x.clubId, sku, p.id]))) throw new HttpError(409, `La référence ${sku} est déjà utilisée.`);
  const row = (await one(x.c, `UPDATE store_products SET sku=$2,name=$3,description=$4,category_id=$5,subcategory_id=$6,barcode=$7,supplier_id=$8,purchase_price_cents=$9,sale_price_cents=$10,min_stock=$11,max_stock=$12,status=$13,destination=$14,school_kind=$15,updated_at=now() WHERE id=$1 RETURNING *`,
    [p.id, sku, d.name.trim(), clean(d.description), d.category_id, d.subcategory_id ?? null, clean(d.barcode), d.supplier_id ?? null, d.purchase_price_cents ?? null, d.sale_price_cents, d.min_stock ?? null, d.max_stock ?? null, d.status ?? p.status, destination, d.school_kind ?? p.school_kind]))!;
  // nouvel espace principal : l'article y est présent (à zéro) ; les lignes de stock déjà utilisées dans l'ancien espace y restent
  if (destination !== p.destination) for (const v of await all(x.c, 'SELECT id FROM store_variants WHERE product_id=$1 AND space=$2', [p.id, p.destination])) { await variantIn(x, v.id, destination); if (!(await variantUsed(x, v.id))) await x.c.query('DELETE FROM store_variants WHERE id=$1', [v.id]); }
  // l'identifiant ne change jamais : seule l'appellation change, et l'ancienne reste retrouvable
  if (row.name !== p.name || row.sku !== p.sku) {
    await x.c.query('INSERT INTO store_product_names(club_id,product_id,old_name,new_name,old_sku,new_sku,changed_by,user_label) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [x.clubId, p.id, p.name, row.name, p.sku, row.sku, x.userId, x.userLabel]);
    await renameSchoolItems(x, p.id);
  }
  await audit(x.req, row.name !== p.name ? 'renommage' : 'update', 'store_products', p.id, p, row, null, x.c as any);
  return row;
}

/** Désignation des fiches « équipement » de l'école reliées au produit : toujours celle du catalogue. */
const renameSchoolItems = (x: Ctx, productId: number) => x.c.query(`UPDATE school_items i SET designation=left(concat_ws(' ', p.name, NULLIF(v.color,''), NULLIF(v.model,'')), 120) FROM store_variants v JOIN store_products p ON p.id=v.product_id WHERE i.variant_id=v.id AND v.product_id=$1`, [productId]);
async function checkVariant(x: Ctx, productId: number, d: VariantIn, id: number | null) {
  if (d.size_id != null && !(await one(x.c, 'SELECT 1 FROM store_sizes WHERE id=$1 AND club_id=$2', [d.size_id, x.clubId]))) throw new HttpError(400, 'Taille inconnue.');
  if (d.min_stock != null && d.max_stock != null && d.max_stock < d.min_stock) throw new HttpError(400, 'Le stock maximum doit être supérieur ou égal au stock minimum.');
  if (await one(x.c, `SELECT 1 FROM store_variants WHERE product_id=$1 AND COALESCE(size_id,0)=$2 AND lower(color)=lower($3) AND lower(model)=lower($4) AND id<>$5 AND space=$6`, [productId, d.size_id ?? 0, clean(d.color) ?? '', clean(d.model) ?? '', id ?? 0, d.space ?? 'store'])) throw new HttpError(409, 'Cette combinaison taille / couleur / modèle existe déjà pour ce produit.');
  await assertFreeBarcode(x, clean(d.barcode), { variantId: id });
}
/** Article d'un espace (produit, taille, couleur, modèle) : retrouvé, ou créé à zéro. Sert aux anciennes commandes et au stock initial. */
export interface ArticleRef { product_id: number; size_id?: number | null; color?: string | null; model?: string | null; space: Destination }
export async function ensureVariant(x: Ctx, a: ArticleRef): Promise<number> {
  const p = await lockProduct(x, a.product_id); if (p.archived_at) throw new HttpError(409, `« ${p.name} » est archivé : restaurez-le d’abord.`);
  const same = await one(x.c, 'SELECT id FROM store_variants WHERE product_id=$1 AND COALESCE(size_id,0)=$2 AND lower(color)=lower($3) AND lower(model)=lower($4) ORDER BY (space=$5) DESC, id LIMIT 1', [p.id, a.size_id ?? 0, clean(a.color) ?? '', clean(a.model) ?? '', a.space]);
  if (same) return variantIn(x, same.id, a.space);
  if (a.space === 'store' && !p.sale_price_cents) throw new HttpError(409, `« ${p.name} » n’a pas de prix de vente : indiquez-le sur sa fiche avant de le placer dans le Store des fans.`);
  return (await addVariant(x, p.id, { size_id: a.size_id ?? null, color: a.color, model: a.model, space: a.space })).id;
}
async function insertVariant(x: Ctx, productId: number, d: VariantIn) {
  await checkVariant(x, productId, d, null);
  return (await one(x.c, 'INSERT INTO store_variants(club_id,product_id,size_id,color,model,barcode,sale_price_cents,min_stock,max_stock,active,space) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *',
    [x.clubId, productId, d.size_id ?? null, clean(d.color) ?? '', clean(d.model) ?? '', clean(d.barcode), d.sale_price_cents ?? null, d.min_stock ?? null, d.max_stock ?? null, d.active ?? true, d.space ?? 'store']))!;
}
export async function addVariant(x: Ctx, productId: any, d: VariantIn) {
  const p = await lockProduct(x, productId); if (p.archived_at) throw new HttpError(409, 'Produit archivé : restaurez-le d’abord.');
  // la variante unique créée par défaut et jamais utilisée est remplacée par la première vraie variante
  const only = await all(x.c, 'SELECT * FROM store_variants WHERE product_id=$1', [p.id]);
  const v = await insertVariant(x, p.id, { ...d, space: d.space ?? p.destination });
  if (only.length === 1 && only[0].size_id == null && !only[0].color && !only[0].model && !(await variantUsed(x, only[0].id))) await x.c.query('DELETE FROM store_variants WHERE id=$1', [only[0].id]);
  await audit(x.req, 'create', 'store_variants', v.id, null, { ...v, produit: p.sku }, null, x.c as any);
  return v;
}
export async function updateVariant(x: Ctx, id: any, d: VariantIn) {
  const v = await one(x.c, 'SELECT * FROM store_variants WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!v) throw new HttpError(404, 'Variante introuvable.');
  const identity = [d.size_id ?? null, clean(d.color) ?? '', clean(d.model) ?? ''] as const; const moved = identity[0] !== v.size_id || identity[1] !== v.color || identity[2] !== v.model;
  const family = moved ? await all(x.c, 'SELECT id, space FROM store_variants WHERE product_id=$1 AND COALESCE(size_id,0)=$2 AND lower(color)=lower($3) AND lower(model)=lower($4) ORDER BY id FOR UPDATE', [v.product_id, v.size_id ?? 0, v.color, v.model]) : [v];
  // corriger l'intitulé d'une couleur ou d'un modèle est permis ; changer la taille d'un article déjà utilisé fausserait l'historique
  if (identity[0] !== v.size_id) for (const f of family) if (await variantUsed(x, f.id)) throw new HttpError(409, 'Cet article a déjà des mouvements : sa taille ne peut plus changer. Créez une variante dans la bonne taille, l’historique de celle-ci est conservé.');
  for (const f of family) await checkVariant(x, v.product_id, { ...d, space: f.space }, f.id);
  if (moved) await x.c.query('UPDATE store_variants SET size_id=$2, color=$3, model=$4 WHERE id = ANY($1::int[])', [family.map((f) => f.id), ...identity]);
  const row = (await one(x.c, 'UPDATE store_variants SET size_id=$2,color=$3,model=$4,barcode=$5,sale_price_cents=$6,min_stock=$7,max_stock=$8,active=$9 WHERE id=$1 RETURNING *',
    [v.id, d.size_id ?? null, clean(d.color) ?? '', clean(d.model) ?? '', clean(d.barcode), d.sale_price_cents ?? null, d.min_stock ?? null, d.max_stock ?? null, d.active ?? v.active]))!;
  if (moved) await renameSchoolItems(x, v.product_id);
  await audit(x.req, 'update', 'store_variants', v.id, v, row, null, x.c as any);
  return row;
}
const USES = ['store_moves', 'store_sale_lines', 'store_order_lines', 'store_purchase_order_lines', 'store_reception_lines', 'store_return_lines', 'store_inventory_lines', 'store_issue_lines'];
async function variantUsed(x: Ctx, id: number) { if (await one(x.c, 'SELECT 1 FROM store_transfer_lines WHERE from_variant_id=$1 OR to_variant_id=$1 LIMIT 1', [id])) return true; for (const t of USES) if (await one(x.c, `SELECT 1 FROM ${t} WHERE variant_id=$1 LIMIT 1`, [id])) return true; return false; }
export async function deleteVariant(x: Ctx, id: any) {
  const v = await one(x.c, 'SELECT v.*, (SELECT COUNT(*)::int FROM store_variants o WHERE o.product_id=v.product_id) n FROM store_variants v WHERE v.id=$1 AND v.club_id=$2', [id, x.clubId]); if (!v) throw new HttpError(404, 'Variante introuvable.');
  if (v.n === 1) throw new HttpError(409, 'Un produit garde au moins une variante.');
  if (await variantUsed(x, v.id)) throw new HttpError(409, 'Cette variante a déjà été utilisée : désactivez-la, son historique est conservé.');
  await x.c.query('DELETE FROM store_variants WHERE id=$1', [v.id]);
  await audit(x.req, 'delete', 'store_variants', v.id, v, null, null, x.c as any);
}

/** Retrait du catalogue : uniquement sans stock ni document en cours, pour qu'aucune quantité ne disparaisse des états. */
async function assertRetirable(x: Ctx, productId: number) {
  if (await one(x.c, 'SELECT 1 FROM store_variants WHERE product_id=$1 AND stock_qty<>0', [productId])) throw new HttpError(409, 'Il reste du stock : sortez-le (vente, don, perte ou inventaire) ou passez simplement le produit en « inactif ».');
  const open: [string, string][] = [
    [`SELECT 1 FROM store_purchase_order_lines l JOIN store_purchase_orders o ON o.id=l.order_id JOIN store_variants v ON v.id=l.variant_id WHERE v.product_id=$1 AND o.status NOT IN ('receptionnee','annulee') LIMIT 1`, 'une commande fournisseur est en cours. Terminez-la ou annulez-la d’abord'],
    [`SELECT 1 FROM store_reception_lines l JOIN store_receptions r ON r.id=l.reception_id JOIN store_variants v ON v.id=l.variant_id WHERE v.product_id=$1 AND r.status='en_controle' LIMIT 1`, 'une réception est en contrôle. Validez-la ou annulez-la d’abord'],
    [`SELECT 1 FROM store_order_lines l JOIN store_orders o ON o.id=l.order_id JOIN store_variants v ON v.id=l.variant_id WHERE v.product_id=$1 AND o.status IN ('en_attente','confirmee','prete') LIMIT 1`, 'une commande client est en cours. Livrez-la ou annulez-la d’abord'],
    [`SELECT 1 FROM store_inventory_lines l JOIN store_inventories i ON i.id=l.inventory_id JOIN store_variants v ON v.id=l.variant_id WHERE v.product_id=$1 AND i.status IN ('en_cours','a_valider') LIMIT 1`, 'un inventaire est ouvert. Terminez-le ou annulez-le d’abord'],
    [`SELECT 1 FROM store_return_lines WHERE product_id=$1 AND final_state IS NULL LIMIT 1`, 'un article retourné attend d’être contrôlé. Décidez d’abord de son sort'],
  ];
  for (const [sql, why] of open) if (await one(x.c, sql, [productId])) throw new HttpError(409, `Ce produit ne peut pas être retiré du catalogue : ${why}.`);
}
export async function setProductState(x: Ctx, id: any, action: 'archive' | 'restore' | 'delete', reason?: string | null) {
  const p = await lockProduct(x, id, true);
  if (action === 'restore') {
    if (!p.archived_at && !p.deleted_at) throw new HttpError(409, 'Ce produit est déjà dans le catalogue.');
    if (p.barcode) await assertFreeBarcode(x, p.barcode, { productId: p.id });
    await x.c.query('UPDATE store_products SET archived_at=NULL, deleted_at=NULL, updated_at=now() WHERE id=$1', [p.id]);
  } else {
    if (p.deleted_at || (action === 'archive' && p.archived_at)) throw new HttpError(409, 'Ce produit est déjà retiré du catalogue.');
    await assertRetirable(x, p.id);
    await x.c.query(`UPDATE store_products SET ${action === 'archive' ? 'archived_at' : 'deleted_at'}=now(), updated_at=now() WHERE id=$1`, [p.id]);
  }
  await audit(x.req, action === 'restore' ? 'restauration' : action === 'archive' ? 'archivage' : 'suppression_logique', 'store_products', p.id, { sku: p.sku, archive: p.archived_at, supprime: p.deleted_at }, { sku: p.sku, etat: action === 'restore' ? 'catalogue' : action === 'archive' ? 'archive' : 'supprime' }, reason ?? null, x.c as any);
}

// ------------------------------------------------------------ Clients
export interface CustomerIn { last_name: string; first_name?: string | null; phone?: string | null; email?: string | null; address?: string | null; allow_duplicate?: boolean }
/** Données personnelles dans le journal d'audit : on sait ce qui a changé, sans recopier les coordonnées en clair. */
const mask = (v: string | null) => (v == null ? null : v.length <= 4 ? '••••' : `${v.slice(0, 2)}••••${v.slice(-2)}`);
const masked = (k: any) => ({ code: k.code, nom: mask(k.last_name), prenom: mask(k.first_name), telephone: mask(k.phone), email: mask(k.email), adresse: k.address ? '••••' : null });
const digits = (s: string | null) => s?.replace(/\D/g, '').replace(/^(00)?212/, '0') ?? null;
export async function saveCustomer(x: Ctx, id: any | null, d: CustomerIn) {
  const v = { last_name: d.last_name.trim(), first_name: clean(d.first_name), phone: clean(d.phone), email: clean(d.email)?.toLowerCase() ?? null, address: clean(d.address) };
  const before = id == null ? null : await one(x.c, 'SELECT * FROM store_customers WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (id != null && !before) throw new HttpError(404, 'Client introuvable.');
  if (before?.anonymized_at) throw new HttpError(409, 'Les données de ce client ont été effacées.');
  if (!d.allow_duplicate && (v.phone || v.email)) {
    const dup = await one(x.c, `SELECT id, code, last_name, first_name FROM store_customers WHERE club_id=$1 AND anonymized_at IS NULL AND id<>$2
      AND (($3::text IS NOT NULL AND regexp_replace(regexp_replace(phone,'\\D','','g'),'^(00)?212','0')=$3) OR ($4::text IS NOT NULL AND email=$4)) LIMIT 1`, [x.clubId, before?.id ?? 0, digits(v.phone) || null, v.email]);
    if (dup) throw new HttpError(409, `Un client existe déjà avec ce téléphone ou cet e-mail : ${dup.code} ${dup.last_name} ${dup.first_name ?? ''}`.trim() + '.', { code: 'doublon', customer: dup });
  }
  const vals = [v.last_name, v.first_name, v.phone, v.email, v.address];
  const row = before
    ? (await one(x.c, 'UPDATE store_customers SET last_name=$2,first_name=$3,phone=$4,email=$5,address=$6 WHERE id=$1 RETURNING *', [before.id, ...vals]))!
    : (await one(x.c, 'INSERT INTO store_customers(club_id,code,last_name,first_name,phone,email,address,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [x.clubId, await nextCustomerCode(x), ...vals, x.userId]))!;
  await audit(x.req, before ? 'update' : 'create', 'store_customers', row.id, before ? masked(before) : null, masked(row), null, x.c as any);
  return row;
}
/** Effacement des données personnelles à la demande du client : ses ventes restent dans les comptes, sans identité. */
export async function anonymizeCustomer(x: Ctx, id: any, reason: string) {
  const k = await one(x.c, 'SELECT * FROM store_customers WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]);
  if (!k) throw new HttpError(404, 'Client introuvable.'); if (k.anonymized_at) throw new HttpError(409, 'Les données de ce client ont déjà été effacées.');
  if (await one(x.c, `SELECT 1 FROM store_orders WHERE customer_id=$1 AND status IN ('en_attente','confirmee','prete')`, [k.id])) throw new HttpError(409, 'Ce client a une commande en cours : livrez-la ou annulez-la d’abord.');
  if (await one(x.c, 'SELECT 1 FROM store_credit_notes WHERE customer_id=$1 AND used_cents<amount_cents', [k.id])) throw new HttpError(409, 'Ce client a un avoir non utilisé : soldez-le d’abord.');
  if (await one(x.c, `SELECT 1 FROM store_sales s WHERE s.customer_id=$1 AND s.status='validee' AND s.net_cents > COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts r WHERE r.revenue_id=s.revenue_id),0)`, [k.id])) throw new HttpError(409, 'Ce client a une vente non réglée : encaissez-la d’abord.');
  await x.c.query(`UPDATE store_customers SET last_name='Client anonymisé', first_name=NULL, phone=NULL, email=NULL, address=NULL, anonymized_at=now() WHERE id=$1`, [k.id]);
  await audit(x.req, 'anonymisation', 'store_customers', k.id, masked(k), { code: k.code, anonymise: true }, reason, x.c as any);
}
