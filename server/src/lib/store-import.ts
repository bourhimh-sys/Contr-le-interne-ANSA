// Import Excel d'anciennes commandes : modèle, lecture, contrôle. Une ligne du fichier = un article ; les lignes d'une même commande se suivent
// ou portent le même numéro. Le fichier est lu et contrôlé sans rien créer ; la confirmation crée uniquement des brouillons à valider.
import ExcelJS from 'exceljs';
import { HttpError } from './http.js';
import { DESTINATIONS, orderTotals, type Destination } from './store-core.js';
import { all, type Ctx, type Db } from './store.js';
import { findDuplicate, resolveDates, signatureOf, type HistoricIn, type PayStatus } from './store-history.js';
import * as K from './store-catalog.js';
import { saveHistoric, UNKNOWN_SUPPLIER } from './store-history.js';
import { saveSupplier } from './store-purchases.js';
import { createSize } from './store-sizes.js';

type Kind = 'text' | 'date' | 'money' | 'int' | 'choice';
interface Col { key: string; header: string; kind: Kind; width: number; order?: boolean; help: string; choices?: Record<string, string>; alias?: string[] }
const PAY: Record<string, string> = { paye: 'Payée', partiel: 'Payée en partie', non_paye: 'Non payée', inconnu: 'Inconnu' }; const REC: Record<string, string> = { totale: 'Totalement reçue', partielle: 'Partiellement reçue', non: 'Non reçue' };
export const COLUMNS: Col[] = [
  { key: 'origin_ref', header: 'N° commande', kind: 'text', width: 16, order: true, help: 'Numéro figurant sur l’ancien document. Identique sur toutes les lignes de la commande.', alias: ['numero de commande', 'n commande d origine', 'numero commande'] },
  { key: 'supplier', header: 'Fournisseur', kind: 'text', width: 24, order: true, help: 'Nom du fournisseur. Vide : « Fournisseur non renseigné ».' },
  { key: 'order_date', header: 'Date de commande', kind: 'date', width: 14, order: true, help: 'jj/mm/aaaa. Au moins une date par commande.' },
  { key: 'delivered_on', header: 'Date de livraison', kind: 'date', width: 14, order: true, help: 'jj/mm/aaaa, facultatif.' },
  { key: 'received_on', header: 'Date de réception', kind: 'date', width: 14, order: true, help: 'jj/mm/aaaa, facultatif.' },
  { key: 'reception_status', header: 'Statut de réception', kind: 'choice', width: 20, order: true, choices: REC, help: 'Totalement reçue, Partiellement reçue ou Non reçue. Vide : déduit des quantités.' },
  { key: 'invoice_ref', header: 'Référence facture', kind: 'text', width: 16, order: true, help: 'Facultatif.' },
  { key: 'invoice_date', header: 'Date de facture', kind: 'date', width: 14, order: true, help: 'Facultatif.' },
  { key: 'stated_total_cents', header: 'Montant total', kind: 'money', width: 14, order: true, help: 'Total lu sur le document : comparé à la somme des lignes.' },
  { key: 'payment_method', header: 'Mode de paiement', kind: 'text', width: 16, order: true, help: 'Virement, chèque, espèces…' },
  { key: 'payment_status', header: 'Statut de paiement', kind: 'choice', width: 18, order: true, choices: PAY, help: 'Payée, Payée en partie, Non payée ou Inconnu.' },
  { key: 'paid_cents', header: 'Montant payé', kind: 'money', width: 14, order: true, help: 'Nécessaire si la commande est payée en partie.' },
  { key: 'paid_on', header: 'Date de paiement', kind: 'date', width: 14, order: true, help: 'Facultatif.' },
  { key: 'notes', header: 'Commentaire', kind: 'text', width: 26, order: true, help: 'Facultatif.' },
  { key: 'product', header: 'Produit', kind: 'text', width: 28, help: 'Obligatoire. Nom ou référence (SKU) du catalogue ; un nom inconnu peut être créé.' },
  { key: 'category', header: 'Catégorie', kind: 'text', width: 20, help: 'Nécessaire seulement pour créer un nouveau produit.' },
  { key: 'size', header: 'Taille', kind: 'text', width: 10, help: 'Vide si le produit n’a pas de taille.' },
  { key: 'color', header: 'Couleur', kind: 'text', width: 12, help: 'Facultatif.' },
  { key: 'model', header: 'Modèle', kind: 'text', width: 12, help: 'Facultatif (Homme, Femme, Domicile…).' },
  { key: 'space', header: 'Espace', kind: 'choice', width: 20, choices: DESTINATIONS, help: 'Première équipe, École de loisir, Catégories de jeunes ou Store des fans. Vide : espace principal du produit.' },
  { key: 'qty', header: 'Quantité commandée', kind: 'int', width: 12, help: 'Obligatoire.' },
  { key: 'received', header: 'Quantité reçue', kind: 'int', width: 12, help: 'Vide : déduite du statut de réception.' },
  { key: 'unit_cost_cents', header: 'Prix unitaire', kind: 'money', width: 12, help: 'Prix d’achat, en dirhams. 0 : offert. Vide : inconnu.' },
  { key: 'discount_cents', header: 'Remise', kind: 'money', width: 10, help: 'Remise de la ligne, en dirhams.' },
  { key: 'sale_price_cents', header: 'Prix de vente', kind: 'money', width: 12, help: 'Nécessaire seulement pour créer un produit du Store des fans.' },
];
export const norm = (s: any) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const SYN: Record<string, string> = { payee: 'paye', paye: 'paye', soldee: 'paye', 'payee en partie': 'partiel', partiel: 'partiel', partielle: 'partiel', 'paye en partie': 'partiel', 'non payee': 'non_paye', 'non paye': 'non_paye', impayee: 'non_paye', inconnu: 'inconnu' };
const SYN_REC: Record<string, string> = { 'totalement recue': 'totale', totale: 'totale', recue: 'totale', receptionnee: 'totale', 'totalement receptionnee': 'totale', 'partiellement recue': 'partielle', partielle: 'partielle', 'partiellement receptionnee': 'partielle', 'non recue': 'non', non: 'non', 'non receptionnee': 'non' };
const SYN_SPACE: Record<string, string> = { 'premiere equipe': 'premiere', 'equipe premiere': 'premiere', 'equipement de la premiere equipe': 'premiere', 'ecole de loisir': 'ecole', 'ecole de loisirs': 'ecole', ecole: 'ecole', 'equipement de l ecole de loisir': 'ecole', 'categories de jeunes': 'jeunes', jeunes: 'jeunes', 'equipement des categories de jeunes': 'jeunes', 'store des fans': 'store', store: 'store', 'store des fans et supporters': 'store' };
const CHOICES: Record<string, Record<string, string>> = { payment_status: SYN, reception_status: SYN_REC, space: SYN_SPACE };

const raw = (v: any): any => (v == null ? null : v instanceof Date ? v : typeof v === 'object' ? ('result' in v ? raw(v.result) : 'richText' in v ? v.richText.map((t: any) => t.text).join('') : 'text' in v ? raw(v.text) : 'error' in v ? String(v.error) : null) : typeof v === 'string' ? v.replace(/\u00a0|\u202f/g, ' ').trim() || null : v);
function isoDate(v: any): string | null {
  if (v instanceof Date) return Number.isNaN(+v) ? null : v.toISOString().slice(0, 10); if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const s = String(v); const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(s); const i = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const p = m ? [m[3], m[2], m[1]] : i ? [i[1], i[2], i[3]] : null; if (!p) return null; const [y, mo, d] = p;
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`; const t = new Date(`${iso}T00:00:00Z`); return Number.isNaN(+t) || t.toISOString().slice(0, 10) !== iso ? null : iso;
}
function amount(v: any): number | null { const n = typeof v === 'number' ? v : Number(String(v).replace(/mad|dhs?/gi, '').replace(/\s/g, '').replace(/^(\d{1,3}(?:\.\d{3})+),/, (_m, a) => `${a.replace(/\./g, '')},`).replace(',', '.')); return Number.isFinite(n) && n >= 0 && n < 1e10 ? Math.round(n * 100) : null; }
const LABEL: Record<Kind, string> = { date: 'une date au format jj/mm/aaaa', money: 'un montant positif (exemple : 125,50)', int: 'un nombre entier positif', choice: '', text: '' };

export interface RawRow { row: number; v: Record<string, any>; errors: string[] }
export async function readWorkbook(buf: Buffer): Promise<RawRow[]> {
  const wb = new ExcelJS.Workbook(); try { await wb.xlsx.load(buf as any); } catch { throw new HttpError(400, 'Fichier illisible : enregistrez-le au format Excel (.xlsx).'); }
  const ws = wb.worksheets.find((s) => norm(s.name) === 'commandes') ?? wb.worksheets[0]; if (!ws) throw new HttpError(400, 'Le fichier ne contient aucune feuille.');
  const byHeader = new Map(COLUMNS.flatMap((c) => [c.header, ...(c.alias ?? [])].map((h) => [norm(h), c] as const))); let head = 0; let cols: (Col | undefined)[] = [];
  for (let r = 1; r <= Math.min(10, ws.rowCount) && !head; r++) { const found: (Col | undefined)[] = []; ws.getRow(r).eachCell((c, n) => { found[n] = byHeader.get(norm(raw(c.value))); }); if (found.filter(Boolean).length >= 3) { head = r; cols = found; } }
  const need = ['product', 'qty'].filter((k) => !cols.some((c) => c?.key === k)).map((k) => `« ${COLUMNS.find((c) => c.key === k)!.header} »`); if (!head || need.length) throw new HttpError(400, `Colonnes introuvables${need.length ? ` : ${need.join(', ')}` : ''}. Utilisez le modèle Excel sans renommer ses colonnes.`);
  if (ws.rowCount - head > 5000) throw new HttpError(400, 'Le fichier dépasse 5 000 lignes : importez-le en plusieurs fois.');
  const rows: RawRow[] = [];
  for (let r = head + 1; r <= ws.rowCount; r++) {
    const o: RawRow = { row: r, v: {}, errors: [] }; cols.forEach((c, n) => {
      if (!c) return; const v = raw(ws.getRow(r).getCell(n).value); if (v == null || v === '') return; let out: any = v;
      if (c.kind === 'text') out = (v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).trim().slice(0, c.key === 'notes' ? 1000 : 150); else if (c.kind === 'date') out = isoDate(v); else if (c.kind === 'money') out = amount(v); else if (c.kind === 'int') { const k = typeof v === 'number' ? v : Number(String(v).replace(/\s/g, '')); out = Number.isInteger(k) && k >= 0 && k <= 100000 ? k : null; } else out = CHOICES[c.key][norm(v)] ?? null;
      if (out == null) o.errors.push(`${c.header} : « ${v instanceof Date ? 'date illisible' : v} » n’est pas ${c.kind === 'choice' ? `reconnu. Valeurs possibles : ${Object.values(c.choices!).join(', ')}` : LABEL[c.kind]}.`); else o.v[c.key] = out;
    }); if (Object.keys(o.v).length || o.errors.length) rows.push(o);
  }
  if (!rows.length) throw new HttpError(400, 'Le fichier ne contient aucune commande.'); return rows;
}

interface Issue { rows: number[]; message: string }
export interface ImportOrder { key: string; rows: number[]; origin_ref: string | null; supplier: string; supplier_id: number | null; order_date: string | null; reception: string; units: number; received: number; total_cents: number; lines: any[]; errors: Issue[]; warnings: Issue[]; creates: string[]; duplicate: string | null; payload: any }
/** Contrôle complet, refait à chaque consultation : produits, fournisseurs, tailles, quantités, dates, doublons dans le fichier et avec l'application. */
export async function analyse(db: Db, clubId: number, rows: RawRow[], today: string) {
  const suppliers = new Map((await all(db, 'SELECT s.id, t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1', [clubId])).map((s) => [norm(s.name), s]));
  const products = await all(db, `SELECT p.id, p.sku, p.name, p.destination, p.sale_price_cents, p.archived_at, COALESCE((SELECT json_agg(n.old_name) FROM store_product_names n WHERE n.product_id=p.id), '[]'::json) old FROM store_products p WHERE p.club_id=$1 AND p.deleted_at IS NULL`, [clubId]);
  const sizes = new Map((await all(db, 'SELECT id, label FROM store_sizes WHERE club_id=$1', [clubId])).map((s) => [s.label.trim().toLowerCase(), s])); const cats = new Map((await all(db, 'SELECT id, name FROM store_categories WHERE club_id=$1 AND parent_id IS NULL', [clubId])).map((c) => [norm(c.name), c]));
  const variants = new Map((await all(db, 'SELECT id, product_id, size_id, lower(color) color, lower(model) AS model, space FROM store_variants WHERE club_id=$1', [clubId])).map((v) => [`${v.product_id}|${v.size_id ?? 0}|${v.color}|${v.model}|${v.space}`, v.id]));
  const find = (t: string) => { const sku = products.filter((p) => p.sku.toUpperCase() === t.toUpperCase()); if (sku.length) return sku; const n = norm(t); const same = products.filter((p) => norm(p.name) === n); return same.length ? same : products.filter((p) => p.old.some((o: string) => norm(o) === n)); };
  const fresh = { suppliers: new Map<string, string>(), products: new Map<string, any>(), sizes: new Map<string, string>(), categories: new Map<string, string>() };
  const groups: { key: string; rows: RawRow[] }[] = []; const orderKeys = COLUMNS.filter((c) => c.order).map((c) => c.key);
  for (const r of rows) {   // en-tête vide : suite de la commande précédente
    const blank = !orderKeys.some((k) => r.v[k] != null); const key = r.v.origin_ref ? `n|${norm(r.v.supplier)}|${r.v.origin_ref.toLowerCase()}` : `d|${norm(r.v.supplier)}|${r.v.order_date ?? r.v.received_on ?? r.v.delivered_on ?? ''}|${(r.v.invoice_ref ?? '').toLowerCase()}`;
    const last = groups[groups.length - 1]; const same = r.v.origin_ref && !r.v.supplier ? groups.find((g) => g.key.endsWith(`|${r.v.origin_ref.toLowerCase()}`)) : groups.find((g) => g.key === key); if (blank && last) last.rows.push(r); else if (same) same.rows.push(r); else groups.push({ key, rows: [r] });
  }
  const orders: ImportOrder[] = []; const seen = new Map<string, number[]>();
  for (const g of groups) {
    const nums = g.rows.map((r) => r.row); const errors: Issue[] = g.rows.flatMap((r) => r.errors.map((message) => ({ rows: [r.row], message }))); const warnings: Issue[] = []; const creates = new Set<string>(); const h: any = {};
    for (const k of orderKeys) { const vals = g.rows.filter((r) => r.v[k] != null); h[k] = vals[0]?.v[k] ?? null; const diff = vals.find((r) => String(r.v[k]).toLowerCase() !== String(h[k]).toLowerCase()); if (diff) errors.push({ rows: [vals[0].row, diff.row], message: `${COLUMNS.find((c) => c.key === k)!.header} différent(e) pour la même commande : « ${vals[0].v[k]} » et « ${diff.v[k]} ».` }); }
    const supplier = h.supplier ? suppliers.get(norm(h.supplier)) : suppliers.get(norm(UNKNOWN_SUPPLIER)); if (!h.supplier) warnings.push({ rows: [nums[0]], message: `Fournisseur absent : la commande sera rattachée à « ${UNKNOWN_SUPPLIER} ».` }); else if (!supplier) { creates.add(`fournisseur « ${h.supplier} »`); fresh.suppliers.set(norm(h.supplier), h.supplier); }
    const lines: any[] = [];
    for (const r of g.rows) {
      const v = r.v; const e = (message: string) => errors.push({ rows: [r.row], message }); const bad = (k: string) => r.errors.some((m) => m.startsWith(COLUMNS.find((c) => c.key === k)!.header)); const found = v.product ? find(v.product) : []; const p = found.length === 1 ? found[0] : null;
      if (!v.product) { if (!bad('product')) e('Produit manquant.'); } else if (found.length > 1) e(`Plusieurs produits s’appellent « ${v.product} » : indiquez la référence (${found.map((x) => x.sku).join(' ou ')}).`); else if (p?.archived_at) e(`« ${p.name} » est archivé : restaurez-le dans le catalogue.`);
      const space = (v.space ?? p?.destination ?? null) as Destination | null;
      if (v.product && !found.length) {
        const near = products.filter((x) => { const a = norm(x.name), b = norm(v.product); return a.includes(b) || b.includes(a); }).slice(0, 3).map((x) => `« ${x.name} »`); const known = fresh.products.get(norm(v.product)); const cat = v.category ?? known?.category; const sale = v.sale_price_cents ?? known?.sale_price_cents; const dest = v.space ?? known?.space; const hint = near.length ? ` Produit proche au catalogue : ${near.join(', ')}.` : '';
        if (!cat) e(`Produit inconnu : « ${v.product} ». Corrigez le nom, ou indiquez sa catégorie pour le créer.${hint}`); else if (!dest && !bad('space')) e(`Nouveau produit « ${v.product} » : indiquez son espace.`); else if (dest === 'store' && !sale) e(`Nouveau produit « ${v.product} » : indiquez son prix de vente, obligatoire dans le Store des fans.`);
        else if (dest) { if (!cats.has(norm(cat))) { creates.add(`catégorie « ${cat} »`); fresh.categories.set(norm(cat), cat); } creates.add(`produit « ${v.product} »`); fresh.products.set(norm(v.product), { name: known?.name ?? v.product, category: cat, space: known?.space ?? dest, sale_price_cents: sale ?? 0 }); if (hint) warnings.push({ rows: [r.row], message: `« ${v.product} » sera créé.${hint}` }); }
      } else if (p && space === 'store' && !p.sale_price_cents) e(`« ${p.name} » n’a pas de prix de vente : complétez sa fiche avant de l’affecter au Store des fans.`);
      if (v.size && !sizes.has(v.size.toLowerCase())) { creates.add(`taille « ${v.size} »`); fresh.sizes.set(v.size.toLowerCase(), v.size); }
      if (v.qty == null) { if (!bad('qty')) e('Quantité commandée manquante.'); } else if (v.qty === 0) e('La quantité commandée doit être d’au moins 1.');
      let received = v.received ?? null; if (received == null && !bad('received')) { if (h.reception_status === 'totale') received = v.qty ?? 0; else if (h.reception_status === 'partielle') e('Commande partiellement reçue : indiquez la quantité reçue de chaque article (0 si rien).'); else { received = 0; if (!h.reception_status) warnings.push({ rows: [r.row], message: 'Ni quantité reçue ni statut de réception : l’article est considéré comme non reçu.' }); } }
      if (received != null && v.qty != null && received > v.qty) e(`Quantité reçue (${received}) supérieure à la quantité commandée (${v.qty}).`);
      if (v.unit_cost_cents == null && !bad('unit_cost_cents')) warnings.push({ rows: [r.row], message: 'Prix inconnu : la dépense ne pourra pas être créée tant qu’il manque.' }); if ((v.discount_cents ?? 0) > (v.qty ?? 0) * (v.unit_cost_cents ?? 0)) e('La remise dépasse le montant de la ligne.');
      lines.push({ row: r.row, product: p?.name ?? v.product ?? null, product_key: v.product ? norm(v.product) : null, product_id: p?.id ?? null, size: v.size ?? null, color: v.color ?? null, model: v.model ?? null, space, qty: v.qty ?? 0, received: received ?? 0, unit_cost_cents: v.unit_cost_cents ?? null, discount_cents: v.discount_cents ?? 0 });
    }
    const byArticle = new Map<string, number>(); for (const l of lines) { const k = [l.product_id ?? l.product_key, l.size, l.color, l.model, l.space].join('|').toLowerCase(); if (l.product && byArticle.has(k)) errors.push({ rows: [byArticle.get(k)!, l.row], message: `« ${l.product} » figure deux fois avec la même taille, la même couleur et le même espace : regroupez les quantités.` }); else byArticle.set(k, l.row); }
    const sum = (k: string) => lines.reduce((a, l) => a + l[k], 0); const units = sum('qty'), got = sum('received'); const actual = got === 0 ? 'non' : got >= units ? 'totale' : 'partielle';
    if (h.reception_status && !errors.length && h.reception_status !== actual) errors.push({ rows: nums, message: `Statut « ${REC[h.reception_status]} », mais ${got} pièce(s) reçue(s) sur ${units} : corrigez le statut ou les quantités.` });
    const dates = resolveDates(h, got > 0); if (!dates.order) errors.push({ rows: [nums[0]], message: 'Aucune date : indiquez au moins la date de commande, de livraison, de réception ou de facture.' }); else if (dates.reception && dates.reception < dates.order) errors.push({ rows: [nums[0]], message: 'La réception est antérieure à la commande.' }); else if (h.delivered_on && h.delivered_on < dates.order) errors.push({ rows: [nums[0]], message: 'La livraison est antérieure à la commande.' });
    for (const k of ['order_date', 'delivered_on', 'received_on', 'invoice_date', 'paid_on']) if (h[k] && h[k] > today) errors.push({ rows: [nums[0]], message: `${COLUMNS.find((c) => c.key === k)!.header} dans le futur.` }); if (dates.order && dates.estimated.length) warnings.push({ rows: [nums[0]], message: `Date de ${dates.estimated.join(' et de ')} absente : déduite d’une autre date.` });
    const total = orderTotals(lines.filter((l) => l.space).map((l) => ({ destination: l.space, qty: l.qty, unit_cost_cents: l.unit_cost_cents ?? 0, discount_cents: l.discount_cents })), 0, 0).ttc;
    if (h.stated_total_cents != null && h.stated_total_cents !== total) warnings.push({ rows: nums, message: `Montant total du document : ${(h.stated_total_cents / 100).toFixed(2).replace('.', ',')} MAD ; somme des lignes : ${(total / 100).toFixed(2).replace('.', ',')} MAD. Vérifiez la TVA, les frais ou les prix.` });
    if (h.payment_status === 'partiel' && !h.paid_cents) warnings.push({ rows: [nums[0]], message: 'Commande payée en partie : complétez le montant payé dans le brouillon.' });
    // doublons : dans le fichier, puis avec l'application
    const sig = dates.order ? `${norm(h.supplier)}|${signatureOf(dates.order, lines.map((l) => ({ variant_id: [l.product_id ?? l.product_key, l.size, l.color, l.model, l.space].join('/').toLowerCase() as any, qty: l.qty, received: l.received })))}` : null; let duplicate: string | null = null;
    for (const k of [h.invoice_ref ? `f|${norm(h.supplier)}|${h.invoice_ref.toLowerCase()}` : null, sig && !h.origin_ref && !h.invoice_ref ? sig : null]) if (k) { if (seen.has(k)) duplicate = `même commande que la ligne ${seen.get(k)![0]} du fichier`; else seen.set(k, nums); }
    if (!duplicate && supplier) { const ids = lines.map((l) => { const s = l.size ? sizes.get(l.size.toLowerCase())?.id : 0; return l.product_id && s !== undefined ? variants.get(`${l.product_id}|${s}|${(l.color ?? '').toLowerCase()}|${(l.model ?? '').toLowerCase()}|${l.space}`) : undefined; }); duplicate = await findDuplicate(db, clubId, { supplier_id: supplier.id, origin_ref: h.origin_ref, invoice_ref: h.invoice_ref, signature: dates.order && ids.every(Boolean) ? signatureOf(dates.order, lines.map((l, i) => ({ variant_id: ids[i]!, qty: l.qty, received: l.received }))) : null }); }
    if (duplicate) errors.push({ rows: nums, message: `Doublon : ${duplicate}.` });
    const { supplier: _s, reception_status: _r, ...payload } = h; orders.push({ key: String(nums[0]), rows: nums, origin_ref: h.origin_ref, supplier: h.supplier ?? UNKNOWN_SUPPLIER, supplier_id: supplier?.id ?? null, order_date: dates.order, reception: REC[actual], units, received: got, total_cents: total, lines, errors, warnings, creates: [...creates], duplicate, payload });
  }
  return { orders, fresh, summary: { rows: rows.length, orders: orders.length, ready: orders.filter((o) => !o.errors.length).length, errors: orders.reduce((a, o) => a + o.errors.length, 0), warnings: orders.reduce((a, o) => a + o.warnings.length, 0), new_suppliers: [...fresh.suppliers.values()], new_products: [...fresh.products.values()].map((p) => p.name), new_sizes: [...fresh.sizes.values()], new_categories: [...fresh.categories.values()] } };
}
export interface ConfirmIn { orders: string[]; create_missing: boolean; finance: 'creer' | 'aucune'; account_id?: number | null }
/** Crée les brouillons des commandes choisies. Une seule erreur dans la sélection : rien n'est créé. */
export async function confirmImport(x: Ctx, imp: any, d: ConfirmIn, canCatalogue: boolean) {
  if (imp.status === 'integre') throw new HttpError(409, 'Ce fichier a déjà été intégré.'); const { orders } = await analyse(x.c, x.clubId, imp.rows, x.today); const pick = orders.filter((o) => d.orders.includes(o.key)); if (!pick.length || pick.length !== new Set(d.orders).size) throw new HttpError(400, 'Choisissez les commandes à intégrer.');
  const bad = pick.filter((o) => o.errors.length); if (bad.length) throw new HttpError(409, `Corrigez d’abord les lignes ${[...new Set(bad.flatMap((o) => o.errors.flatMap((e) => e.rows)))].join(', ')} du fichier, ou décochez ces commandes.`, { code: 'lignes_en_erreur' });
  const creates = [...new Set(pick.flatMap((o) => o.creates))]; if (creates.length && !d.create_missing) throw new HttpError(409, `À créer d’abord, ou à confirmer : ${creates.join(', ')}.`, { code: 'a_creer', creates }); if (creates.some((c) => !c.startsWith('fournisseur')) && !canCatalogue) throw new HttpError(403, 'Ce fichier contient des produits, des tailles ou des catégories inconnus : le responsable du Store doit les créer ou importer le fichier lui-même.');
  const sup = new Map<string, number>(); const prod = new Map<string, number>(); const size = new Map((await all(x.c, 'SELECT id, lower(label) l FROM store_sizes WHERE club_id=$1', [x.clubId])).map((s) => [s.l, s.id as number])); const cat = new Map((await all(x.c, 'SELECT id, name FROM store_categories WHERE club_id=$1 AND parent_id IS NULL', [x.clubId])).map((c) => [norm(c.name), c.id as number])); const made: number[] = [];
  const fresh = (await analyse(x.c, x.clubId, imp.rows.filter((r: RawRow) => pick.some((o) => o.rows.includes(r.row))), x.today)).fresh;
  for (const o of pick) {
    let supplier = o.supplier_id ?? sup.get(norm(o.supplier)) ?? null; if (!supplier && fresh.suppliers.has(norm(o.supplier))) { supplier = (await saveSupplier(x, null, { name: o.supplier })).id as number; sup.set(norm(o.supplier), supplier); }
    const lines: HistoricIn['lines'] = [];
    for (const l of o.lines) {
      let pid: number | undefined = l.product_id ?? prod.get(l.product_key); let sid: number | null = null;
      if (l.size) { sid = size.get(l.size.toLowerCase()) ?? null; if (!sid) { sid = (await createSize(x, { label: l.size.slice(0, 30), family: 'Tailles importées' })).id as number; size.set(l.size.toLowerCase(), sid); } }
      if (!pid) { const n = fresh.products.get(l.product_key); let c = cat.get(norm(n.category)); if (!c) { c = (await x.c.query('INSERT INTO store_categories(club_id,name,sort) VALUES ($1,$2,60) RETURNING id', [x.clubId, n.category])).rows[0].id as number; cat.set(norm(n.category), c); }
        pid = (await K.createProduct(x, { name: n.name, category_id: c, sale_price_cents: n.sale_price_cents, destination: n.space, supplier_id: supplier }, [])).id as number; prod.set(l.product_key, pid); }
      lines.push({ product_id: pid, size_id: sid, color: l.color, model: l.model, space: l.space ?? fresh.products.get(l.product_key)?.space, qty: l.qty, received: l.received, unit_cost_cents: l.unit_cost_cents, discount_cents: l.discount_cents });
    }
    const pay = o.payload.payment_status as PayStatus | null; made.push((await saveHistoric(x, null, { ...o.payload, payment_status: pay ?? 'inconnu', supplier_id: supplier, lines, finance: d.finance, account_id: ['paye', 'partiel'].includes(pay ?? '') ? d.account_id ?? null : null, import_id: imp.id })).id);
  }
  return made;
}
/** Modèle à remplir : feuille « Commandes » avec listes de choix, et mode d'emploi avec un exemple. */
export async function template(suppliers: string[], categories: string[], sizes: string[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Commandes', { views: [{ state: 'frozen', ySplit: 1 }] }); ws.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width })); const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
  ws.getRow(1).eachCell((c, n) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(COLUMNS[n - 1].order ? 'FF1F5C43' : 'FF3B5B7A'); c.alignment = { wrapText: true, vertical: 'middle' }; c.note = COLUMNS[n - 1].help; }); ws.getRow(1).height = 32;
  const lists = wb.addWorksheet('Listes'); const put = (n: number, title: string, v: string[]) => { lists.getCell(1, n).value = title; lists.getCell(1, n).font = { bold: true }; lists.getColumn(n).width = 26; v.forEach((t, i) => { lists.getCell(i + 2, n).value = t; }); return `Listes!$${String.fromCharCode(64 + n)}$2:$${String.fromCharCode(64 + n)}$${Math.max(2, v.length + 1)}`; };
  const ranges: Record<string, [string, boolean]> = { space: [put(1, 'Espaces', Object.values(DESTINATIONS)), true], reception_status: [put(2, 'Statuts de réception', Object.values(REC)), true], payment_status: [put(3, 'Statuts de paiement', Object.values(PAY)), true], supplier: [put(4, 'Fournisseurs', suppliers), false], category: [put(5, 'Catégories', categories), false], size: [put(6, 'Tailles', sizes), false] };
  COLUMNS.forEach((c, i) => { const col = ws.getColumn(i + 1); if (c.kind === 'date') col.numFmt = 'dd/mm/yyyy'; if (c.kind === 'money') col.numFmt = '#,##0.00'; if (c.kind === 'text') col.numFmt = '@'; const r = ranges[c.key]; if (r) for (let n = 2; n <= 501; n++) ws.getCell(n, i + 1).dataValidation = { type: 'list', allowBlank: true, formulae: [r[0]], showErrorMessage: r[1], errorTitle: 'Valeur non reconnue', error: 'Choisissez une valeur de la liste.' }; });
  const help = wb.addWorksheet('Mode d’emploi'); help.columns = [{ width: 26 }, { width: 90 }, { width: 30 }]; const add = (...v: any[]) => help.addRow(v); add('Une ligne par article. Pour une commande de plusieurs articles, répétez le numéro de commande, ou laissez vides les colonnes vertes des lignes suivantes.'); add('L’import crée des brouillons : rien n’entre en stock ni en dépense avant la validation dans l’application.'); add(); add('Colonne', 'Contenu', 'Exemple').font = { bold: true };
  const ex: Record<string, any> = { origin_ref: 'BC-2024-017', supplier: 'Nom du fournisseur', order_date: '15/03/2024', received_on: '02/04/2024', reception_status: 'Partiellement reçue', invoice_ref: 'F-889', stated_total_cents: '3 000,00', payment_status: 'Payée', product: 'Maillot domicile', category: 'Maillots officiels', size: 'M', color: 'Jaune', space: 'Première équipe', qty: 20, received: 15, unit_cost_cents: '150,00', discount_cents: '0' }; for (const c of COLUMNS) add(c.header, c.help, ex[c.key] ?? '');
  help.getColumn(2).alignment = { wrapText: true, vertical: 'top' }; return Buffer.from(await wb.xlsx.writeBuffer());
}
