// Store : suppression des commandes annulées. Règle unique, appliquée par l'écran des commandes comme par la corbeille du club.
// Une commande annulée sans aucune trace (réception, facture, dépense, vente) se supprime : elle part à la corbeille, restaurable.
// Dès qu'une trace existe, la suppression est refusée et la commande peut être archivée : masquée des listes, conservée en entier.
import { HttpError } from './http.js';
import type { Db } from './store.js';

const PLACED = 'Seule une commande au statut « Annulée » peut être supprimée.';
/** Pièces de stock ou de comptabilité liées à une commande fournisseur, en clair. */
export async function poLinks(c: Db, o: { id: number; club_id: number; number: string }): Promise<string[]> {
  const n = (await c.query(`SELECT (SELECT COUNT(*) FROM store_receptions WHERE order_id=$1)::int receptions, (SELECT COUNT(*) FROM store_receptions r JOIN store_reception_lines l ON l.reception_id=r.id WHERE r.order_id=$1 AND l.move_id IS NOT NULL)::int moves,
      (SELECT COUNT(*) FROM store_purchase_invoices WHERE order_id=$1)::int invoices, (SELECT string_agg(reference, ', ' ORDER BY id) FROM expenses WHERE club_id=$2 AND data_origin='store' AND (reference=$3 OR reference LIKE $3 || '/%')) expenses`, [o.id, o.club_id, `STO-${o.number}`])).rows[0];
  return [n.moves && `${n.moves} mouvement(s) de stock`, n.receptions && `${n.receptions} réception(s)`, n.invoices && `${n.invoices} facture(s)`, n.expenses && `écriture(s) financière(s) ${n.expenses}`].filter(Boolean) as string[];
}
const refuse = (number: string, links: string[]) => {
  throw new HttpError(409, `La commande ${number} ne peut pas être supprimée : elle est liée à ${links.join(', ')}. Ces traces doivent rester. Archivez-la : elle disparaît de la liste sans rien effacer.${links.some((l) => /réception|stock/.test(l)) ? ' Pour corriger le stock, annulez la réception concernée.' : ''}`, { code: 'commande_liee', links, can_archive: true });
};
export async function assertPoDeletable(c: Db, o: any) { if (o.status !== 'annulee') throw new HttpError(409, PLACED, { code: 'statut' }); const l = await poLinks(c, o); if (l.length) refuse(o.number, l); }
export async function assertOrderDeletable(_c: Db, o: any) { if (o.status !== 'annulee') throw new HttpError(409, PLACED, { code: 'statut' }); if (o.sale_id) refuse(o.number, ['une vente']); }
