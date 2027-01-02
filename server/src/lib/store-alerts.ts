// Store : alertes automatiques, enregistrées dans les alertes du club (origine « store ») et résolues d'elles-mêmes quand leur cause disparaît.
import { q, one } from '../db/index.js';
import { addDays, todayCasablanca } from './kpi-core.js';
import { byProduct, lateOrders, stockVariants, type StockVariant } from './store-stats.js';
import { DESTINATIONS, nearLimit } from './store-core.js';
import { dfr } from './store.js';

export type StoreAlertType = 'negatif' | 'rupture' | 'seuil' | 'approche' | 'inventaire' | 'commande';
export const ALERT_LABELS: Record<StoreAlertType, string> = { negatif: 'Stock négatif', rupture: 'Produit épuisé', seuil: 'Seuil minimum atteint', approche: 'Approche du seuil minimum', inventaire: 'Écart d’inventaire', commande: 'Commande fournisseur non réceptionnée' };
export interface StoreAlert { key: string; type: StoreAlertType; priority: 'haute' | 'moyenne' | 'basse'; reason: string; product_id?: number; doc?: { type: 'inventaire' | 'commande'; id: number } }
/** Sans date de livraison prévue, une commande est signalée au bout de ce délai (jours). */
const DEFAULT_DELIVERY_DAYS = 30;

/** Situations à signaler aujourd'hui. Un produit jamais approvisionné n'est pas « épuisé » : il figure dans la liste de réapprovisionnement. */
export async function currentAlerts(clubId: number, near: number, today = todayCasablanca()): Promise<StoreAlert[]> {
  const out: StoreAlert[] = []; const names = (l: StockVariant[], f: (v: StockVariant) => string = (v) => v.variant_label || 'variante unique') => l.map(f).join(', ');
  for (const p of byProduct(await stockVariants(clubId, near, { scope: 'tous' }), near)) {
    const main = p.variants[0].main_space === p.destination; if (!main && p.min_stock == null && !p.variants.some((v) => v.min_stock != null || v.qty < 0)) continue;   // hors espace principal : seulement si un seuil y est fixé
    const title = `« ${p.name} » (${p.sku}${p.destination === 'store' ? '' : `, ${DESTINATIONS[p.destination]}`})`; const add = (type: StoreAlertType, priority: StoreAlert['priority'], reason: string) => out.push({ key: `store|${type}|${p.product_id}${main ? '' : `|${p.destination}`}`, type, priority, reason, product_id: p.product_id });
    const neg = p.variants.filter((v) => v.qty < 0);
    if (neg.length) add('negatif', 'haute', `Stock négatif pour ${title} : ${names(neg, (v) => `${v.variant_label || 'stock'} ${v.qty}`)}. Régularisez par une réception ou un inventaire.`);
    if (!p.sellable) continue;
    const live = p.variants.filter((v) => v.sellable && v.used); if (!live.length) continue;
    const out0 = live.filter((v) => v.qty === 0);
    if (p.qty <= 0 && !neg.length) { add('rupture', 'haute', `Produit épuisé : ${title}${p.on_order ? `. ${p.on_order} unité(s) déjà en commande.` : '. Aucune commande en cours.'}`); continue; }
    if (out0.length) add('rupture', 'moyenne', `Variante(s) épuisée(s) de ${title} : ${names(out0)}.`);
    const low = live.filter((v) => v.qty > 0 && v.state === 'sous_seuil'); const close = live.filter((v) => v.state === 'approche');
    const min = p.min_stock;
    if (p.state === 'sous_seuil') add('seuil', 'moyenne', `Seuil minimum atteint pour ${title} : ${p.qty} unité(s) en stock, minimum ${min}.`);
    else if (low.length) add('seuil', 'moyenne', `Seuil minimum atteint pour ${title} : ${names(low, (v) => `${v.variant_label || 'stock'} ${v.qty} (minimum ${v.min_stock})`)}.`);
    else if (p.state === 'approche') add('approche', 'basse', `${title} approche du seuil minimum : ${p.qty} unité(s) en stock, minimum ${min} (alerte à partir de ${nearLimit(min!, near)}).`);
    else if (close.length) add('approche', 'basse', `${title} approche du seuil minimum : ${names(close, (v) => `${v.variant_label || 'stock'} ${v.qty} (minimum ${v.min_stock})`)}.`);
  }
  for (const i of await q<any>(`SELECT i.id, i.number, COUNT(*)::int n, SUM(GREATEST(l.counted_qty-l.theoretical_qty,0))::int plus, SUM(GREATEST(l.theoretical_qty-l.counted_qty,0))::int minus FROM store_inventories i JOIN store_inventory_lines l ON l.inventory_id=i.id
      WHERE i.club_id=$1 AND i.status='a_valider' AND i.kind='physique' AND l.counted_qty IS NOT NULL AND l.counted_qty<>l.theoretical_qty GROUP BY i.id, i.number`, [clubId]))
    out.push({ key: `store|inventaire|${i.id}`, type: 'inventaire', priority: i.minus > 0 ? 'haute' : 'moyenne', doc: { type: 'inventaire', id: i.id }, reason: `Inventaire ${i.number} : ${i.n} écart(s) à examiner (${i.minus} unité(s) manquante(s), ${i.plus} excédentaire(s)).` });
  for (const o of await lateOrders(clubId, today, DEFAULT_DELIVERY_DAYS))
    out.push({ key: `store|commande|${o.id}`, type: 'commande', priority: 'haute', doc: { type: 'commande', id: o.id }, reason: `Commande fournisseur ${o.number} (${o.supplier}) ${o.status === 'partielle' ? 'partiellement reçue' : 'non réceptionnée'} : ${o.expected ? `livraison prévue le ${dfr(o.expected)}` : `passée le ${dfr(o.ordered_on)}, sans date de livraison`}.` });
  return out;
}

/**
 * Met à jour les alertes du club : création, mise à jour du motif, résolution automatique, réouverture si la cause réapparaît.
 * Une alerte traitée ou écartée par un responsable n'est pas rouverte tant que la même situation dure.
 */
export async function refreshStoreAlerts(clubId: number, userId: number | null, today = todayCasablanca()) {
  const st = await one<any>('SELECT near_min_pct FROM store_settings WHERE club_id=$1', [clubId]); if (!st) return { created: 0, resolved: 0, open: 0 };
  const hits = await currentAlerts(clubId, st.near_min_pct, today); const byKey = new Map(hits.map((h) => [h.key, h]));
  const known = new Map((await q<any>(`SELECT a.id, a.dedup_key, a.status, a.reason, a.priority, (SELECT h.change->>'evenement' FROM alert_history h WHERE h.alert_id=a.id ORDER BY h.id DESC LIMIT 1) last FROM alerts a WHERE a.club_id=$1 AND a.origin='store'`, [clubId])).map((a) => [a.dedup_key, a]));
  const log = (id: number, evenement: string, motif: string) => q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [id, userId, JSON.stringify({ evenement, motif })]);
  const manager = hits.length ? (await one<any>(`SELECT id FROM users WHERE club_id=$1 AND role='responsable_store' AND active AND deleted_at IS NULL ORDER BY id LIMIT 1`, [clubId]))?.id ?? null : null;
  const due = (p: string) => addDays(today, p === 'haute' ? 7 : p === 'moyenne' ? 15 : 30); let created = 0, resolved = 0;
  for (const h of hits) {
    const a = known.get(h.key);
    if (!a) {
      const r = await one<any>(`INSERT INTO alerts(club_id,dedup_key,priority,reason,responsible_user_id,due_date,origin) VALUES ($1,$2,$3,$4,$5,$6,'store') ON CONFLICT (club_id,dedup_key) DO NOTHING RETURNING id`, [clubId, h.key, h.priority, h.reason, manager, due(h.priority)]);
      if (r) { created++; await log(r.id, 'detection', h.reason); }
    } else if (a.last === 'resolution_automatique') {
      await q(`UPDATE alerts SET status='ouverte', resolved_at=NULL, detected_at=now(), reason=$2, priority=$3, due_date=$4, action=NULL WHERE id=$1`, [a.id, h.reason, h.priority, due(h.priority)]);
      created++; await log(a.id, 'nouvelle_detection', h.reason);
    } else if (['ouverte', 'en_cours'].includes(a.status) && (a.reason !== h.reason || a.priority !== h.priority)) await q('UPDATE alerts SET reason=$2, priority=$3 WHERE id=$1', [a.id, h.reason, h.priority]);
  }
  for (const a of known.values()) if (!byKey.has(a.dedup_key) && a.last !== 'resolution_automatique') {
    await q(`UPDATE alerts SET status='resolue', resolved_at=COALESCE(resolved_at, now()) WHERE id=$1`, [a.id]); resolved++; await log(a.id, 'resolution_automatique', 'La cause de l’alerte a disparu.');
  }
  return { created, resolved, open: hits.length };
}
