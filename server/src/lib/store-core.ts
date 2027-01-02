// Store : calculs purs (sans accès à la base), testés unitairement.
// Montants en centimes entiers ; les répartitions sont exactes (la somme des parts est toujours égale au total).
import { round2 } from './kpi-core.js';

// ------------------------------------------------------------ Nomenclatures
export type Valuation = 'cmp' | 'fifo';
export const VALUATION_LABELS: Record<Valuation, string> = { cmp: 'Coût moyen pondéré (CMP)', fifo: 'Premier entré, premier sorti (FIFO)' };

export type MoveType = 'ouverture' | 'reception' | 'achat' | 'retour_client' | 'reintegration' | 'inventaire_plus' | 'retour_dotation' | 'transfert_entree'
  | 'vente' | 'defectueux' | 'perte' | 'echantillon' | 'don' | 'inventaire_moins' | 'retour_fournisseur' | 'dotation' | 'transfert_sortie' | 'sortie_anterieure';
export const MOVE_TYPES: { value: MoveType; label: string; direction: 'entree' | 'sortie'; manual?: boolean }[] = [
  { value: 'reception', label: 'Réception d’une commande fournisseur', direction: 'entree' },
  { value: 'achat', label: 'Achat de marchandises', direction: 'entree' },
  { value: 'retour_client', label: 'Retour client', direction: 'entree' },
  { value: 'reintegration', label: 'Réintégration de produits', direction: 'entree', manual: true },
  { value: 'inventaire_plus', label: 'Correction d’inventaire validée (excédent)', direction: 'entree' },
  { value: 'ouverture', label: 'Stock initial', direction: 'entree' },
  { value: 'retour_dotation', label: 'Équipement restitué', direction: 'entree' },
  { value: 'transfert_entree', label: 'Transfert reçu d’un autre espace', direction: 'entree' },
  { value: 'vente', label: 'Vente', direction: 'sortie' },
  { value: 'transfert_sortie', label: 'Transfert vers un autre espace', direction: 'sortie' },
  { value: 'dotation', label: 'Distribution interne', direction: 'sortie' },
  { value: 'defectueux', label: 'Produit défectueux', direction: 'sortie', manual: true },
  { value: 'perte', label: 'Perte ou détérioration', direction: 'sortie', manual: true },
  { value: 'echantillon', label: 'Échantillon promotionnel', direction: 'sortie', manual: true },
  { value: 'don', label: 'Don ou dotation', direction: 'sortie', manual: true },
  { value: 'inventaire_moins', label: 'Correction d’inventaire validée (manquant)', direction: 'sortie' },
  { value: 'sortie_anterieure', label: 'Sorties antérieures non détaillées (stock initial)', direction: 'sortie' },
  { value: 'retour_fournisseur', label: 'Annulation de réception / retour au fournisseur', direction: 'sortie' },
];
export const moveLabel = (t: string) => MOVE_TYPES.find((m) => m.value === t)?.label ?? t;

export const PO_STATUS: Record<string, string> = {
  brouillon: 'Brouillon', en_attente: 'En attente de validation', validee: 'Validée', commandee: 'Commandée', partielle: 'Partiellement réceptionnée', receptionnee: 'Réceptionnée', annulee: 'Annulée',
};
export const ORDER_STATUS: Record<string, string> = { en_attente: 'En attente', confirmee: 'Confirmée (stock réservé)', prete: 'Prête à retirer', livree: 'Livrée', annulee: 'Annulée' };
export const SALE_STATUS: Record<string, string> = { payee: 'Payée', partielle: 'Reste à payer', remboursee: 'Retournée en totalité', partiellement_remboursee: 'Retour partiel', annulee: 'Annulée' };
export const RETURN_MOTIVES: Record<string, string> = { retour: 'Retour d’un produit', echange_taille: 'Échange de taille', echange_modele: 'Échange de modèle', produit_defectueux: 'Produit défectueux' };
export const SETTLEMENTS: Record<string, string> = { remboursement: 'Remboursement', avoir: 'Avoir client', echange: 'Échange' };
export const CONDITIONS: Record<string, string> = { neuf: 'Neuf et revendable', defectueux: 'Défectueux', endommage: 'Endommagé', en_attente: 'En attente de contrôle' };
export const INVENTORY_STATUS: Record<string, string> = { en_cours: 'Comptage en cours', a_valider: 'À valider', valide: 'Validé', annule: 'Annulé' };
export const STOCK_STATES = {
  negatif: 'Stock négatif', rupture: 'Épuisé', sous_seuil: 'Au seuil minimum ou en dessous', approche: 'Approche du seuil', ok: 'Suffisant',
} as const;
export type StockState = keyof typeof STOCK_STATES;

// ------------------------------------------------------------ Répartitions exactes
const div = (a: number, b: number) => Math.round(a / b);

/** Répartit un total entier proportionnellement aux poids (plus forts restes) ; sans poids, rien n'est réparti. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!total || sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - out[i], i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k][1]]++;
  return out;
}
/** Part d'un total revenant à `n` unités sur `whole`, après les `done` premières : des reprises successives retombent exactement sur le total. */
export function partOf(total: number, done: number, n: number, whole: number) {
  return div(total * (done + n), whole) - div(total * done, whole);
}

// ------------------------------------------------------------ Destination des articles et montant d'une commande
/** Les quatre espaces de stock du club. Une ligne de stock (variante) appartient à un seul espace ; un produit peut être présent dans plusieurs. */
export type Destination = 'premiere' | 'ecole' | 'jeunes' | 'store';
export type Space = Destination;
export const DESTINATIONS: Record<Destination, string> = { premiere: 'Première équipe', ecole: 'École de loisir', jeunes: 'Catégories de jeunes', store: 'Store des fans' };
export const DEST_KEYS: Destination[] = ['premiere', 'ecole', 'jeunes', 'store'];
/** Espaces d'équipement sportif : distributions internes, jamais de vente. */
export const KIT_SPACES: Destination[] = ['premiere', 'ecole', 'jeunes'];
export const TRANSFER_STATUS: Record<string, string> = { en_attente: 'À valider', valide: 'Exécuté', annule: 'Annulé' };
export const ISSUE_KINDS: Record<string, string> = { joueur: 'Joueur', staff: 'Staff', equipe: 'Équipe', categorie: 'Catégorie', enfant: 'Participant de l’école' };
/** Bénéficiaires possibles dans chaque espace. */
export const SPACE_KINDS: Record<string, string[]> = { premiere: ['joueur', 'staff', 'equipe'], jeunes: ['joueur', 'categorie', 'staff', 'equipe'], ecole: ['enfant', 'staff', 'categorie', 'equipe'] };
export const ISSUE_CONDITIONS: Record<string, string> = { reutilisable: 'Réutilisable (revient en stock)', hors_usage: 'Hors d’usage', perdu: 'Perdu' };
/** Origine d'une opération dans l'historique des achats et du stock. */
export const ORIGINS: Record<string, string> = { temps_reel: 'Commande enregistrée en temps réel', historique: 'Commande historique importée', stock_initial: 'Stock initial', ajustement: 'Ajustement d’inventaire' };
export const PAYMENT_STATUS: Record<string, string> = { inconnu: 'Inconnu', non_paye: 'Non payée', partiel: 'Payée en partie', paye: 'Payée' };
export const FINANCE_MODES: Record<string, string> = { creer: 'Enregistrer la dépense à la validation', existante: 'Déjà enregistrée dans les dépenses du club', aucune: 'Hors comptabilité suivie ici (historique seul)' };
export const TERM_TRIGGERS: Record<string, string> = { commande: 'À la commande', livraison: 'À la livraison', date: 'À une date fixe' };
export const VAT_RATES = [0, 7, 10, 14, 20];

export interface PartLine { destination: Destination; qty: number; unit_cost_cents: number; discount_cents?: number | null }
/** Montant d'une ligne = quantité × prix unitaire − remise. */
export const lineNet = (l: { qty: number; unit_cost_cents: number; discount_cents?: number | null }) => l.qty * l.unit_cost_cents - (l.discount_cents ?? 0);
export interface OrderTotals { goods: number; fees: number; ht: number; vat: number; ttc: number; parts: { destination: Destination; goods: number; ht: number; ttc: number }[] }
/**
 * Montant d'une commande et part de chaque destination. Les prix des lignes et les frais sont hors taxes dès qu'un taux de TVA est indiqué.
 * Frais et TVA sont répartis au prorata de la valeur des articles ; un article offert (prix nul) ne porte aucun coût.
 */
export function orderTotals(lines: PartLine[], vatRate: number, fees: number): OrderTotals {
  const by = DEST_KEYS.map((destination) => { const l = lines.filter((x) => x.destination === destination); return { destination, n: l.reduce((a, x) => a + x.qty, 0), goods: l.reduce((a, x) => a + lineNet(x), 0) }; }).filter((p) => p.n > 0);
  const goods = by.reduce((a, p) => a + p.goods, 0); const share = allocate(fees, by.map((p) => (goods > 0 ? p.goods : p.n)));
  const ht = by.map((p, i) => p.goods + share[i]); const vat = Math.round(((goods + fees) * vatRate) / 100); const tax = allocate(vat, ht);
  return { goods, fees, ht: goods + fees, vat, ttc: goods + fees + vat, parts: by.map((p, i) => ({ destination: p.destination, goods: p.goods, ht: ht[i], ttc: ht[i] + tax[i] })) };
}

export interface Term { label: string; percent: number; due_on: 'commande' | 'livraison' | 'date'; due_date?: string | null }
export type TermState = 'paye' | 'partiel' | 'du' | 'a_venir';
/** Échéancier : les versements soldent les échéances dans l'ordre ; une échéance est due quand son événement (commande, livraison, date) est arrivé. */
export function scheduleOf(terms: Term[], total: number, paid: number, at: { ordered: string | null; delivered: string | null; expected: string | null; today: string }) {
  let left = paid; let pct = 0; let before = 0;
  return terms.map((t) => {
    pct += Number(t.percent); const upTo = Math.round((total * Math.min(100, pct)) / 100); const amount = upTo - before; before = upTo;
    const got = Math.min(left, amount); left -= got;
    const date = t.due_on === 'date' ? t.due_date ?? null : t.due_on === 'commande' ? at.ordered : at.delivered;
    const due = !!date && date <= at.today;
    return { label: t.label, percent: Number(t.percent), due_on: t.due_on, due_date: date, expected_date: date ?? (t.due_on === 'livraison' ? at.expected : null), amount_cents: amount, paid_cents: got, rest_cents: amount - got, due, state: (got >= amount ? 'paye' : due ? (got > 0 ? 'partiel' : 'du') : 'a_venir') as TermState };
  });
}

// ------------------------------------------------------------ Valorisation du stock
export interface Layer { id: number; qty: number; value: number }
export interface VariantStock { qty: number; value: number; layers?: Layer[] }

/** Coût unitaire applicable aujourd'hui (peut être fractionnaire) ; `fallback` si la variante n'a pas de stock. */
export const unitCost = (s: VariantStock, fallback: number) => (s.qty !== 0 ? s.value / s.qty : fallback);

/**
 * Sortie de `out` unités. CMP : quote-part de la valeur du stock. FIFO : lots les plus anciens d'abord.
 * La dernière unité emporte toute la valeur restante (aucun reliquat de centimes). Les unités sorties au-delà du stock
 * (sortie forcée) sont valorisées au dernier coût connu : leur valeur négative sera régularisée à la prochaine entrée.
 */
export function exitStock(method: Valuation, s: VariantStock, out: number, fallback: number) {
  const have = Math.max(0, s.qty); const inStock = Math.min(out, have); const missing = out - inStock;
  const taken: Layer[] = []; let cost = 0;
  if (inStock > 0) {
    if (method === 'fifo') {
      let left = inStock;
      for (const l of s.layers ?? []) {
        if (!left) break;
        const q = Math.min(l.qty, left); if (!q) continue;
        const v = q === l.qty ? l.value : div(l.value * q, l.qty);
        taken.push({ id: l.id, qty: q, value: v }); cost += v; left -= q;
      }
      if (left) cost = inStock === s.qty ? s.value : div(s.value * inStock, s.qty);   // lots incomplets : quote-part de la valeur
    } else cost = inStock === s.qty ? s.value : div(s.value * inStock, s.qty);
  }
  if (missing) {
    const last = s.layers?.filter((l) => l.qty > 0).at(-1);
    const unit = s.qty > 0 && last && method === 'fifo' ? last.value / last.qty : unitCost(s, fallback);
    cost += Math.round(missing * unit);
  }
  return { cost, taken, qty: s.qty - out, value: s.value - cost };
}

/**
 * Entrée de `q` unités pour un coût total `cost`. Si le stock était négatif, les premières unités couvrent le découvert :
 * l'écart entre leur coût réel et le coût provisoire retenu à la vente est une régularisation du coût des ventes (`adjust`).
 */
export function enterStock(s: VariantStock, q: number, cost: number) {
  const deficit = Math.min(Math.max(0, -s.qty), q);
  const provisional = deficit ? (deficit === -s.qty ? -s.value : div(-s.value * deficit, -s.qty)) : 0;
  const real = deficit ? (deficit === q ? cost : div(cost * deficit, q)) : 0;
  const adjust = real - provisional;
  const change = cost - adjust;
  return { change, adjust, qty: s.qty + q, value: s.value + change, layer: q > deficit ? { qty: q - deficit, value: cost - real } : null };
}

// ------------------------------------------------------------ Montants d'une vente
export interface SaleLineInput { qty: number; unit_price_cents: number; discount_cents?: number | null }
/** Montant brut = quantité × prix ; montant net = brut − remises. La remise globale est répartie sur les lignes au prorata de leur net. */
export function saleAmounts(lines: SaleLineInput[], globalDiscount = 0) {
  const rows = lines.map((l) => ({ gross: l.qty * l.unit_price_cents, discount: l.discount_cents ?? 0, share: 0, net: 0 }));
  const shares = allocate(globalDiscount, rows.map((r) => r.gross - r.discount));
  rows.forEach((r, i) => { r.share = shares[i]; r.net = r.gross - r.discount - r.share; });
  const gross = rows.reduce((a, r) => a + r.gross, 0);
  const discount = rows.reduce((a, r) => a + r.discount, 0) + globalDiscount;
  return { lines: rows, gross, discount, net: gross - discount, discount_pct: gross ? round2((discount / gross) * 100) : 0 };
}

/** Marge brute = CA net − coût des marchandises vendues ; taux de marge sur coût ; taux de marque sur CA net. Taux non calculables : null. */
export function margins(netCents: number, cogsCents: number) {
  const margin = netCents - cogsCents;
  return {
    margin_cents: margin,
    on_cost_pct: cogsCents > 0 ? Math.round((margin * 10000) / cogsCents) / 100 : null,
    on_sales_pct: netCents > 0 ? Math.round((margin * 10000) / netCents) / 100 : null,
  };
}

// ------------------------------------------------------------ Seuils et réapprovisionnement
/** Limite d'« approche » du seuil minimum : au moins une unité au-dessus du seuil. */
export const nearLimit = (min: number, pct: number) => min + (pct > 0 ? Math.max(1, Math.ceil((min * pct) / 100)) : 0);
export function stockState(qty: number, min: number | null | undefined, nearPct: number): StockState {
  if (qty < 0) return 'negatif';
  if (qty === 0) return 'rupture';
  if (min != null && min > 0) {
    if (qty <= min) return 'sous_seuil';
    if (qty <= nearLimit(min, nearPct)) return 'approche';
  }
  return 'ok';
}
export const STATE_RANK: Record<StockState, number> = { negatif: 0, rupture: 1, sous_seuil: 2, approche: 3, ok: 4 };

/** Quantité conseillée : remonter au stock maximum, à défaut au double du minimum ; les quantités déjà commandées sont déduites. */
export function suggestedQty(qty: number, min: number | null, max: number | null, onOrder: number) {
  const target = max ?? (min != null && min > 0 ? min * 2 : 0);
  return Math.max(0, target - qty - onOrder);
}
/** Répartit `n` unités entre des variantes en complétant d'abord les stocks les plus bas. */
export function levelFill(stocks: number[], n: number): number[] {
  const add = stocks.map(() => 0);
  if (!stocks.length) return add;
  for (let left = Math.min(n, 100000); left > 0; left--) {
    let k = 0;
    for (let i = 1; i < stocks.length; i++) if (stocks[i] + add[i] < stocks[k] + add[k]) k = i;
    add[k]++;
  }
  return add;
}

/** Statut affiché d'un produit (« épuisé » se déduit du stock, il ne se saisit pas). */
export function productStatus(p: { deleted_at?: any; archived_at?: any; status: string }, qty: number) {
  return p.deleted_at ? 'supprime' : p.archived_at ? 'archive' : p.status === 'inactif' ? 'inactif' : qty <= 0 ? 'epuise' : 'actif';
}
export const PRODUCT_STATUS: Record<string, string> = { actif: 'Actif', inactif: 'Inactif', epuise: 'Épuisé', archive: 'Archivé', supprime: 'Supprimé' };
