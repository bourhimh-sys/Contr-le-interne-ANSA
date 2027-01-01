// Suppression contrôlée de n'importe quelle saisie, avec corbeille et restauration.
//
// Principe :
//  1. On calcule l'IMPACT avant toute suppression : l'élément, tout ce qui lui est rattaché et sera supprimé avec lui
//     (règles ON DELETE CASCADE de la base, ou rattachements « possédés » déclarés ci-dessous), les liens qui seront
//     simplement remis à vide, et les éléments qui EMPÊCHENT la suppression (ex. une catégorie encore utilisée par des dépenses).
//  2. La suppression n'a lieu qu'après confirmation ; elle respecte les contrôles financiers existants
//     (période clôturée, opération validée : habilitation et motif obligatoires).
//  3. Une copie complète de toutes les lignes supprimées est placée dans la corbeille (table deleted_records)
//     et l'opération est inscrite au journal d'audit. La restauration remet les lignes à l'identique (mêmes identifiants)
//     et rétablit les liens remis à vide. Les fichiers joints ne sont effacés qu'au vidage définitif de la corbeille.
import type { Request } from 'express';
import { HttpError, audit, userCan } from './http.js';
import type { Permission } from './permissions.js';
import { levelsFor } from './permissions.js';
import { deleteAttachmentIfUnused } from './storage.js';
import { assertRowScope } from './scope.js';
import { assertOrderDeletable, assertPoDeletable } from './store-orders-delete.js';

type Db = { query: (sql: string, p?: any[]) => Promise<{ rows: any[] }> };

// ------------------------------------------------------------ Noms lisibles
export const TABLE_NAMES: Record<string, [string, string]> = {
  store_settings: ['paramètre du Store', 'paramètres du Store'], store_payment_methods: ['mode de paiement du Store', 'modes de paiement du Store'], store_categories: ['catégorie de produits', 'catégories de produits'],
  store_suppliers: ['fournisseur du Store', 'fournisseurs du Store'], store_products: ['produit du Store', 'produits du Store'], store_variants: ['variante de produit', 'variantes de produits'], store_moves: ['mouvement de stock du Store', 'mouvements de stock du Store'],
  store_purchase_orders: ['commande fournisseur du Store', 'commandes fournisseurs du Store'], store_receptions: ['réception du Store', 'réceptions du Store'], store_purchase_invoices: ['facture d’achat du Store', 'factures d’achat du Store'],
  store_customers: ['client du Store', 'clients du Store'], store_sales: ['vente du Store', 'ventes du Store'], store_sale_payments: ['règlement du Store', 'règlements du Store'], store_orders: ['commande client du Store', 'commandes clients du Store'],
  store_returns: ['retour du Store', 'retours du Store'], store_credit_notes: ['avoir du Store', 'avoirs du Store'], store_refunds: ['remboursement du Store', 'remboursements du Store'], store_inventories: ['inventaire du Store', 'inventaires du Store'],
  store_purchase_order_lines: ['article commandé', 'articles commandés'], store_po_terms: ['échéance de paiement', 'échéances de paiement'], store_po_files: ['pièce jointe', 'pièces jointes'], store_po_history: ['référence d’origine', 'références d’origine'], store_order_lines: ['article commandé', 'articles commandés'],
  store_transfers: ['transfert de stock', 'transferts de stock'], store_transfer_lines: ['article transféré', 'articles transférés'], store_product_names: ['ancienne appellation', 'anciennes appellations'],
  store_issues: ['remise d’équipement', 'remises d’équipement'], store_issue_lines: ['équipement remis', 'équipements remis'], store_invoice_parts: ['part de facture du Store', 'parts de factures du Store'], store_order_commitments: ['engagement de commande', 'engagements de commandes'],
  school_children: ['enfant de l’école', 'enfants de l’école'], school_enrollments: ['inscription', 'inscriptions'], school_documents: ['pièce du dossier', 'pièces du dossier'],
  school_charges: ['échéance', 'échéances'], school_families: ['famille', 'familles'], school_payments: ['paiement de l’école', 'paiements de l’école'],
  school_payment_allocations: ['affectation de paiement', 'affectations de paiements'], school_items: ['article d’équipement', 'articles d’équipement'],
  school_stock_moves: ['mouvement de stock', 'mouvements de stock'], school_educators: ['éducateur', 'éducateurs'], school_reminders: ['rappel', 'rappels'],
  players: ['joueur', 'joueurs'], player_aliases: ['nom mémorisé', 'noms mémorisés'], appearances: ['participation à un match', 'participations à des matchs'],
  matches: ['match', 'matchs'], match_events: ['événement de match', 'événements de match'], competitions: ['compétition', 'compétitions'], teams: ['équipe', 'équipes'],
  attendances: ['présence à une séance', 'présences aux séances'], availability: ['indisponibilité', 'indisponibilités'], evaluations: ['évaluation', 'évaluations'],
  player_moves: ['mouvement de joueur', 'mouvements de joueurs'], training_sessions: ['séance', 'séances'], youth_categories: ['catégorie de jeunes', 'catégories de jeunes'],
  match_sheet_imports: ['import de feuille de match', 'imports de feuilles de match'], match_sheet_validations: ['validation de feuille', 'validations de feuilles'],
  expenses: ['dépense', 'dépenses'], expense_payments: ['paiement', 'paiements'], revenues: ['recette', 'recettes'], revenue_receipts: ['encaissement', 'encaissements'],
  bank_movements: ['mouvement bancaire', 'mouvements bancaires'], bank_accounts: ['compte', 'comptes'], account_restrictions: ['restriction de compte', 'restrictions de compte'],
  budgets: ['budget', 'budgets'], budget_versions: ['version de budget', 'versions de budget'], budget_lines: ['ligne de budget', 'lignes de budget'],
  contracts: ['contrat', 'contrats'], third_parties: ['tiers', 'tiers'], categories: ['catégorie', 'catégories'], category_mappings: ['correspondance de catégorie', 'correspondances de catégories'],
  departments: ['service', 'services'], seasons: ['saison', 'saisons'], import_batches: ['import de relevé ou de fichier', 'imports de relevés ou de fichiers'],
  kpi_targets: ['objectif d’indicateur', 'objectifs d’indicateurs'], alert_rules: ['règle d’alerte', 'règles d’alerte'], alerts: ['alerte', 'alertes'], alert_history: ['historique d’alerte', 'historiques d’alerte'],
  reports: ['rapport', 'rapports'], actions: ['action', 'actions'], report_obligations: ['obligation de rapport', 'obligations de rapport'], purchase_controls: ['contrôle d’achat', 'contrôles d’achat'],
  meeting_documents: ['document archivé', 'documents archivés'], meeting_items: ['élément de compte rendu', 'éléments de comptes rendus'], meeting_chunks: ['passage indexé', 'passages indexés'],
  meeting_followups: ['suivi', 'suivis'], meeting_item_history: ['historique d’élément', 'historiques d’éléments'], meeting_item_links: ['lien', 'liens'],
  document_access_log: ['consultation journalisée', 'consultations journalisées'], kpi_reviews: ['revue d’indicateur', 'revues d’indicateurs'],
  risks: ['risque', 'risques'], risk_category_links: ['catégorie de risque associée', 'catégories de risque associées'], risk_assessments: ['évaluation de risque', 'évaluations de risque'],
  risk_categories: ['catégorie de risques', 'catégories de risques'], kri_definitions: ['indicateur de risque (KRI)', 'indicateurs de risque (KRI)'], kri_values: ['mesure de KRI', 'mesures de KRI'],
  risk_incidents: ['incident', 'incidents'], risk_incident_files: ['pièce d’incident', 'pièces d’incident'], risk_crisis_log: ['entrée du journal de crise', 'entrées du journal de crise'], risk_settings: ['paramètre des risques', 'paramètres des risques'],
};
export const tname = (t: string, n = 1) => (TABLE_NAMES[t] ? TABLE_NAMES[t][n > 1 ? 1 : 0] : t);

// ------------------------------------------------------------ Éléments supprimables depuis l'application
interface Entity {
  table: string;
  perms: Permission[];                         // l'une de ces permissions suffit
  label: (r: any) => string;
  clubVia?: [string, string][];                // chaîne de rattachement au club pour les tables sans club_id
  check?: (req: Request, row: any, c: Db) => Promise<void>;
  /** éléments liés supprimés en même temps alors qu'ils ne sont pas « enfants » au sens des clés étrangères (ex. recette d'une échéance) */
  extra?: (row: any, c: Db) => Promise<{ table: string; id: number }[]>;
}
const d = (x: any) => (x ? String(x instanceof Date ? x.toISOString() : x).slice(0, 10).split('-').reverse().join('/') : '');
const mad = (c: any) => (c == null ? '' : `${(Number(c) / 100).toLocaleString('fr-FR')} MAD`);

export const ENTITIES: Record<string, Entity> = {
  school_children: {
    table: 'school_children', perms: ['school.write'], label: (r) => `Enfant ${r.code} – ${r.last_name} ${r.first_name}`,
    // la fiche joueur de l'enfant et les recettes de ses échéances (non payées) partent avec lui
    extra: async (r, c) => [
      ...(r.player_id ? [{ table: 'players', id: r.player_id }] : []),
      ...(await c.query(`SELECT ch.revenue_id id FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id WHERE e.child_id=$1 AND ch.revenue_id IS NOT NULL`, [r.id])).rows.map((x) => ({ table: 'revenues', id: x.id })),
    ],
  },
  school_families: { table: 'school_families', perms: ['school.write'], label: (r) => r.name },
  store_purchase_orders: { table: 'store_purchase_orders', perms: ['store.validate'], label: (r) => `Commande fournisseur ${r.number} (annulée)`, check: (_q, r, c) => assertPoDeletable(c, r) },
  store_orders: { table: 'store_orders', perms: ['store.validate'], label: (r) => `Commande client ${r.number} (annulée)`, check: (_q, r, c) => assertOrderDeletable(c, r) },
  school_items: { table: 'school_items', perms: ['school.stock'], check: async (_q, r) => { if (r.variant_id) throw new HttpError(409, 'Cet article est relié au catalogue du Store et à son stock : archivez le produit depuis le catalogue.'); }, label: (r) => `${r.designation}${r.size ? ` (${r.size})` : ''}` },
  school_educators: { table: 'school_educators', perms: ['school.write'], label: (r) => r.full_name },
  players: { table: 'players', perms: ['sport.write', 'youth.write'], label: (r) => r.full_name },
  matches: { table: 'matches', perms: ['sport.write'], label: (r) => `Match du ${d(r.match_date)} contre ${r.opponent}`, clubVia: [['competition_id', 'competitions']] },
  competitions: { table: 'competitions', perms: ['sport.write'], label: (r) => r.name },
  teams: { table: 'teams', perms: ['sport.write'], label: (r) => r.name },
  availability: { table: 'availability', perms: ['sport.write'], label: (r) => `Indisponibilité du ${d(r.start_date)}`, clubVia: [['player_id', 'players']] },
  match_sheet_imports: { table: 'match_sheet_imports', perms: ['sport.write'], label: (r) => `Import « ${r.filename} »` },
  training_sessions: { table: 'training_sessions', perms: ['youth.write'], label: (r) => `Séance du ${d(r.session_date)}`, clubVia: [['youth_category_id', 'youth_categories']] },
  youth_categories: { table: 'youth_categories', perms: ['youth.write'], label: (r) => r.name },
  evaluations: { table: 'evaluations', perms: ['youth.write'], label: (r) => `Évaluation du ${d(r.eval_date ?? r.evaluation_date)}`, clubVia: [['player_id', 'players']] },
  player_moves: { table: 'player_moves', perms: ['youth.write'], label: (r) => `Mouvement du ${d(r.move_date)}`, clubVia: [['player_id', 'players']] },
  expenses: { table: 'expenses', perms: ['finance.write'], label: (r) => `Dépense ${r.reference} du ${d(r.commitment_date)} — ${mad(r.invoiced_cents ?? r.committed_cents)}` },
  revenues: { table: 'revenues', perms: ['finance.write'], label: (r) => `Recette ${r.reference} du ${d(r.op_date)} — ${mad(r.due_cents ?? r.planned_cents)}` },
  expense_payments: { table: 'expense_payments', perms: ['finance.write'], label: (r) => `Paiement du ${d(r.payment_date)} ${mad(r.amount_cents)}`, clubVia: [['expense_id', 'expenses']] },
  revenue_receipts: { table: 'revenue_receipts', perms: ['finance.write'], label: (r) => `Encaissement du ${d(r.receipt_date)} ${mad(r.amount_cents)}`, clubVia: [['revenue_id', 'revenues']] },
  bank_movements: { table: 'bank_movements', perms: ['treasury.write'], label: (r) => `Mouvement du ${d(r.mv_date)} ${r.label ?? ''} ${mad(r.amount_cents)}`.trim(), clubVia: [['account_id', 'bank_accounts']] },
  bank_accounts: { table: 'bank_accounts', perms: ['treasury.write'], label: (r) => r.name },
  budgets: { table: 'budgets', perms: ['budget.write'], label: (r) => r.name ?? `Budget n°${r.id}` },
  contracts: { table: 'contracts', perms: ['contracts.write'], label: (r) => r.title },
  third_parties: { table: 'third_parties', perms: ['finance.write'], label: (r) => r.name },
  import_batches: { table: 'import_batches', perms: ['import.run'], label: (r) => `Import « ${r.filename ?? r.id} »` },
  category_mappings: { table: 'category_mappings', perms: ['import.run'], label: (r) => r.external_label },
  seasons: { table: 'seasons', perms: ['settings.manage'], label: (r) => `Saison ${r.label}` },
  departments: { table: 'departments', perms: ['settings.manage'], label: (r) => r.name },
  categories: { table: 'categories', perms: ['settings.manage'], label: (r) => r.name },
  kpi_targets: { table: 'kpi_targets', perms: ['kpi.target.approve', 'kpi.target.propose'], label: (r) => `Objectif ${r.kpi_code}` },
  alert_rules: { table: 'alert_rules', perms: ['alerts.rules'], label: (r) => r.label ?? `Règle ${r.kpi_code ?? r.id}` },
  alerts: { table: 'alerts', perms: ['alerts.manage'], label: (r) => `Alerte : ${String(r.reason ?? r.id).slice(0, 80)}` },
  reports: { table: 'reports', perms: ['reports.generate'], label: (r) => `Rapport de ${String(r.month).slice(5, 7)}/${String(r.month).slice(0, 4)}` },
  actions: { table: 'actions', perms: ['governance.write', 'risk.write'], label: (r) => r.title,
    check: async (req, row) => { if (!userCan(req, 'governance.write') && !row.risk_id) throw new HttpError(403, 'Seules les actions de traitement d’un risque peuvent être supprimées avec vos droits.'); } },
  risks: { table: 'risks', perms: ['risk.validate'], label: (r) => `Risque ${r.code} – ${r.title}` },
  risk_incidents: { table: 'risk_incidents', perms: ['risk.validate'], label: (r) => `Incident ${r.code} – ${r.title}` },
  kri_definitions: { table: 'kri_definitions', perms: ['settings.manage'], label: (r) => `KRI ${r.code} – ${r.name}` },
  risk_categories: { table: 'risk_categories', perms: ['settings.manage'], label: (r) => r.name },
  report_obligations: { table: 'report_obligations', perms: ['governance.write'], label: (r) => r.title ?? r.name ?? `Obligation n°${r.id}` },
  purchase_controls: { table: 'purchase_controls', perms: ['governance.write'], label: (r) => `Contrôle du ${d(r.control_date)}` },
  meeting_documents: {
    table: 'meeting_documents', perms: ['archives.edit'], label: (r) => r.title,
    check: async (req, row) => { if (!levelsFor(req.user!.role, req.user!.perms).includes(row.confidentiality)) throw new HttpError(404, 'Élément introuvable.'); },
  },
  meeting_items: {
    table: 'meeting_items', perms: ['archives.edit'], label: (r) => String(r.text).slice(0, 80), clubVia: [['document_id', 'meeting_documents']],
    check: async (req, row, c) => {
      const doc = (await c.query('SELECT confidentiality FROM meeting_documents WHERE id=$1', [row.document_id])).rows[0];
      if (!doc || !levelsFor(req.user!.role, req.user!.perms).includes(doc.confidentiality)) throw new HttpError(404, 'Élément introuvable.');
    },
  },
};

// Rattachements « possédés » : supprimés avec leur parent même sans règle CASCADE dans la base
//  - un match supprimé emporte ses imports de feuille (sinon un import resterait « validé » sans match) ;
//  - un import de fichier supprimé emporte les opérations qu'il a créées.
const OWNS: Record<string, string[]> = { matches: ['match_sheet_imports'], import_batches: ['expenses', 'revenues', 'bank_movements'] };

// Liens qui ne bloquent pas : remis à vide puis rétablis à la restauration
const RELINK = new Set(['match_sheet_imports.replaced_by']);

// Contrôles financiers : date de rattachement à une période, et opérations validées
const PERIOD_DATE: Record<string, string> = { expenses: 'commitment_date', revenues: 'op_date', expense_payments: 'payment_date', revenue_receipts: 'receipt_date', bank_movements: 'mv_date' };
const FINANCE_VALIDATED = new Set(['expenses', 'revenues']);
// Tables jamais suivies (journaux techniques)
const IGNORED_CHILDREN = new Set(['audit_log', 'sessions', 'deleted_records']);

// ------------------------------------------------------------ Graphe des clés étrangères (lu dans la base)
interface Fk { child: string; col: string; parent: string; dt: string }
let fkCache: Fk[] | null = null;
const colCache = new Map<string, string[]>();
async function fks(c: Db): Promise<Fk[]> {
  if (!fkCache) fkCache = (await c.query(`SELECT c.conrelid::regclass::text child, a.attname col, c.confrelid::regclass::text parent, c.confdeltype dt
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND array_length(c.conkey,1)=1`)).rows;
  return fkCache!;
}
async function columns(c: Db, table: string) {
  if (!colCache.has(table)) colCache.set(table, (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1 ORDER BY ordinal_position`, [table])).rows.map((r: any) => r.column_name));
  return colCache.get(table)!;
}
export function resetDeletionCache() { fkCache = null; colCache.clear(); }

// ------------------------------------------------------------ Calcul de l'impact
export interface Plan {
  groups: { table: string; rows: any[] }[];                         // parents d'abord
  relinks: { table: string; col: string; pairs: [any, any][] }[];  // liens remis à vide (restaurables)
  blockers: { table: string; col: string; count: number; examples: string[]; rows?: any[] }[];
}

async function collect(c: Db, table: string, rows: any[], plan: Plan, seen: Set<string>) {
  const fresh = rows.filter((r) => r.id == null || !seen.has(`${table}:${r.id}`));
  if (!fresh.length) return;
  fresh.forEach((r) => r.id != null && seen.add(`${table}:${r.id}`));
  const g = plan.groups.find((x) => x.table === table);
  if (g) g.rows.push(...fresh); else plan.groups.push({ table, rows: fresh });
  const ids = fresh.map((r) => r.id).filter((x) => x != null);
  if (!ids.length) return;
  for (const fk of (await fks(c)).filter((f) => f.parent === table && !IGNORED_CHILDREN.has(f.child))) {
    const refs = (await c.query(`SELECT * FROM ${fk.child} WHERE ${fk.col} = ANY($1::int[])`, [ids])).rows
      .filter((r) => !(fk.child === table && r.id != null && seen.has(`${table}:${r.id}`)));
    if (!refs.length) continue;
    if (fk.dt === 'c' || (OWNS[table] ?? []).includes(fk.child)) await collect(c, fk.child, refs, plan, seen);
    else if (fk.dt === 'n' || fk.dt === 'd' || RELINK.has(`${fk.child}.${fk.col}`)) {
      if (refs[0].id == null) continue;
      plan.relinks.push({ table: fk.child, col: fk.col, pairs: refs.map((r) => [r.id, r[fk.col]]) });
    } else plan.blockers.push({ table: fk.child, col: fk.col, count: refs.length, examples: [], rows: refs });
  }
}
// une ligne rattachée à un élément lui-même supprimé n'est plus un obstacle ni un lien à rétablir
function prune(plan: Plan) {
  const gone = new Set(plan.groups.flatMap((g) => g.rows.filter((r) => r.id != null).map((r) => `${g.table}:${r.id}`)));
  plan.relinks = plan.relinks.map((l) => ({ ...l, pairs: l.pairs.filter(([id]) => !gone.has(`${l.table}:${id}`)) })).filter((l) => l.pairs.length);
}
function describe(table: string, r: any) {
  const e = Object.values(ENTITIES).find((x) => x.table === table);
  try { if (e) return e.label(r); } catch { /* libellé indisponible */ }
  return r.name ?? r.title ?? r.full_name ?? r.reference ?? `n°${r.id}`;
}

async function loadRoot(c: Db, req: Request, key: string, id: number) {
  const e = ENTITIES[key];
  if (!e) throw new HttpError(404, 'Type d’élément inconnu.');
  if (!e.perms.some((p) => userCan(req, p))) throw new HttpError(403, 'Vous n’avez pas l’autorisation de supprimer ce type d’élément.');
  const row = (await c.query(`SELECT * FROM ${e.table} WHERE id=$1`, [id])).rows[0];
  if (!row) throw new HttpError(404, 'Élément introuvable (déjà supprimé ?).');
  // rattachement au club de l'utilisateur
  let cur = row, t = e.table;
  for (const [col, parent] of e.clubVia ?? []) { cur = (await c.query(`SELECT * FROM ${parent} WHERE id=$1`, [cur[col]])).rows[0]; t = parent; if (!cur) break; }
  if (!cur || cur.club_id !== req.user!.club_id) throw new HttpError(404, 'Élément introuvable.');
  void t;
  if (e.check) await e.check(req, row, c);
  if ((e.table === 'revenues' || e.table === 'expenses') && row.data_origin === 'ecole') throw new HttpError(409, 'Opération gérée par le module École de loisirs : annulez-la depuis ce module (échéancier, paiements ou stock).');
  if ((e.table === 'revenues' || e.table === 'expenses') && row.data_origin === 'store') throw new HttpError(409, 'Opération gérée par le Store officiel : annulez-la depuis ce module (ventes, retours ou achats).');
  if (e.table === 'revenue_receipts' && (await c.query(`SELECT 1 FROM revenues WHERE id=$1 AND data_origin='store'`, [row.revenue_id])).rows.length) throw new HttpError(409, 'Règlement géré par le Store officiel : corrigez-le depuis la vente ou le retour correspondant.');
  if (e.table === 'revenue_receipts' && (await c.query('SELECT 1 FROM school_payment_allocations WHERE revenue_receipt_id=$1', [row.id])).rows.length) throw new HttpError(409, 'Encaissement d’un reçu de l’école de loisirs : annulez le reçu depuis le module École.');
  if (e.table === 'expense_payments' && row.group_id) throw new HttpError(409, 'Ce paiement fait partie d’un versement réparti entre plusieurs dépenses : annulez-le depuis la commande fournisseur (Store > Achats et fournisseurs).');
  await assertRowScope(req, e.table, row, c);
  return { e, row };
}

export interface Impact {
  entity: string; id: number; label: string;
  with: { table: string; name: string; count: number }[];
  relinks: { table: string; name: string; count: number }[];
  blockers: { table: string; name: string; count: number; examples: string[] }[];
  closed_periods: string[]; validated: number; requires_reason: boolean; allowed: boolean; message: string | null;
}

export async function planDeletion(c: Db, req: Request, key: string, id: number, extraRoots: { table: string; id: number }[] = []) {
  const { e, row } = await loadRoot(c, req, key, id);
  const plan: Plan = { groups: [], relinks: [], blockers: [] };
  const seen = new Set<string>();
  // nettoyage préalable des auto-références non bloquantes (imports remplacés)
  await collect(c, e.table, [row], plan, seen);
  if (e.extra) extraRoots = [...extraRoots, ...(await e.extra(row, c))];
  for (const r of extraRoots) {
    const x = (await c.query(`SELECT * FROM ${r.table} WHERE id=$1`, [r.id])).rows[0];
    if (x) await collect(c, r.table, [x], plan, seen);
  }
  // un obstacle qui fait lui-même partie de la suppression n'en est pas un ; regroupement par table
  const gone = new Set(plan.groups.flatMap((g) => g.rows.filter((r) => r.id != null).map((r) => `${g.table}:${r.id}`)));
  const bl = new Map<string, any[]>();
  for (const b of plan.blockers) for (const r of b.rows ?? []) if (!(r.id != null && gone.has(`${b.table}:${r.id}`))) {
    const list = bl.get(b.table) ?? []; if (!list.some((x) => x.id === r.id)) list.push(r); bl.set(b.table, list);
  }
  plan.blockers = [...bl.entries()].map(([table, rows]) => ({ table, col: '', count: rows.length, examples: rows.slice(0, 3).map((r) => describe(table, r)) }));
  prune(plan);

  // contrôles financiers
  const closed = new Set<string>(); let validated = 0, finVal = 0;
  for (const g of plan.groups) {
    const col = PERIOD_DATE[g.table];
    if (col) for (const r of g.rows) {
      const dt = r[col] instanceof Date ? r[col].toISOString().slice(0, 10) : r[col];
      if (!dt) continue;
      const p = (await c.query(`SELECT status FROM periods WHERE club_id=$1 AND month=date_trunc('month',$2::date)::date`, [req.user!.club_id, dt])).rows[0];
      if (p?.status === 'cloturee') closed.add(`${String(dt).slice(5, 7)}/${String(dt).slice(0, 4)}`);
    }
    if (FINANCE_VALIDATED.has(g.table)) finVal += g.rows.filter((r) => r.validated_at).length;
    const parent = ({ expense_payments: ['expense_id', 'expenses'], revenue_receipts: ['revenue_id', 'revenues'] } as Record<string, [string, string]>)[g.table];
    if (parent && !plan.groups.some((x) => x.table === parent[1])) finVal += (await c.query(`SELECT COUNT(*)::int n FROM ${parent[1]} WHERE id = ANY($1::int[]) AND validated_at IS NOT NULL`, [g.rows.map((r) => r[parent[0]])])).rows[0].n;
    if (g.table === 'budget_versions') validated += g.rows.filter((r) => r.status === 'approuve').length;
    if (g.table === 'reports') validated += g.rows.filter((r) => r.validated_at || r.status === 'valide').length;
  }
  validated += finVal;
  const count = (g: { rows: any[] }) => g.rows.length;
  let message: string | null = null;
  if (plan.blockers.length) message = `Suppression impossible tant que cet élément est utilisé par : ${plan.blockers.map((b) => `${b.count} ${tname(b.table, b.count)}`).join(', ')}. Supprimez-les ou rattachez-les à un autre élément d’abord.`;
  else if (closed.size) message = `La période ${[...closed].join(', ')} est clôturée : rouvrez-la (Paramètres > Périodes) avant de supprimer.`;
  else if (finVal && !userCan(req, 'validated.edit')) message = 'Cet élément comprend des opérations validées : leur suppression est réservée à un utilisateur habilité (administrateur).';
  const impact: Impact = {
    entity: key, id, label: e.label(row),
    with: plan.groups.slice(1).map((g) => ({ table: g.table, name: tname(g.table, count(g)), count: count(g) }))
      .concat(plan.groups[0].rows.length > 1 ? [{ table: e.table, name: tname(e.table, plan.groups[0].rows.length - 1), count: plan.groups[0].rows.length - 1 }] : []),
    relinks: plan.relinks.map((l) => ({ table: l.table, name: tname(l.table, l.pairs.length), count: l.pairs.length })),
    blockers: plan.blockers.map((b) => ({ table: b.table, name: tname(b.table, b.count), count: b.count, examples: b.examples })),
    closed_periods: [...closed], validated, requires_reason: validated > 0, allowed: !message, message,
  };
  return { e, row, plan, impact };
}

// ------------------------------------------------------------ Exécution (dans une transaction)
export async function executeDeletion(c: Db, req: Request, key: string, id: number, reason: string | null, extraRoots: { table: string; id: number }[] = []) {
  const { e, row, plan, impact } = await planDeletion(c, req, key, id, extraRoots);
  if (!impact.allowed) throw new HttpError(impact.blockers.length ? 409 : impact.closed_periods.length ? 423 : 403, impact.message!, { code: 'impact', impact });
  if (impact.requires_reason && (!reason || reason.trim().length < 5)) throw new HttpError(400, 'Motif obligatoire (5 caractères minimum) : cet élément comprend des opérations validées ou approuvées.', { code: 'motif', impact });
  // auto-références bloquantes propres aux imports de feuilles (import remplacé par celui-ci)
  const imps = plan.groups.find((g) => g.table === 'match_sheet_imports')?.rows.map((r) => r.id) ?? [];
  if (imps.length) await c.query('UPDATE match_sheet_imports SET replaced_by=NULL WHERE replaced_by = ANY($1::int[])', [imps]);
  // ordre de suppression : une table n'est vidée qu'après celles qui la référencent (dans ce même ensemble)
  const allFk = await fks(c);
  const pending = [...plan.groups];
  while (pending.length) {
    const left = new Set(pending.map((g) => g.table));
    let i = pending.findIndex((g) => !allFk.some((f) => f.parent === g.table && f.child !== g.table && left.has(f.child) && f.dt !== 'c' && f.dt !== 'n'));
    if (i < 0) i = pending.length - 1;
    const g = pending.splice(i, 1)[0];
    const ids = g.rows.map((r) => r.id).filter((x) => x != null);
    if (ids.length) await c.query(`DELETE FROM ${g.table} WHERE id = ANY($1::int[])`, [ids]);
  }
  const summary = impact.with.map((w) => ({ name: w.name, count: w.count }));
  const rec = (await c.query(`INSERT INTO deleted_records(club_id,entity,entity_id,label,summary,rows,relinks,reason,deleted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [req.user!.club_id, key, row.id, impact.label, JSON.stringify(summary), JSON.stringify(plan.groups), JSON.stringify(plan.relinks), reason, req.user!.id])).rows[0];
  await audit(req, 'delete', e.table, row.id, { ...row, supprimes_avec: summary, corbeille: rec.id }, null, reason ?? `${impact.label} supprimé`, c as any);
  return { ok: true, trash_id: rec.id, label: impact.label, deleted_with: summary };
}

// ------------------------------------------------------------ Corbeille : restauration et vidage
export async function restoreRecord(c: Db, req: Request, recId: number) {
  const rec = (await c.query('SELECT * FROM deleted_records WHERE id=$1 AND club_id=$2', [recId, req.user!.club_id])).rows[0];
  if (!rec) throw new HttpError(404, 'Élément de corbeille introuvable.');
  if (rec.restored_at) throw new HttpError(409, 'Cet élément a déjà été restauré.');
  const e = ENTITIES[rec.entity];
  if (e && !e.perms.some((p) => userCan(req, p))) throw new HttpError(403, 'Vous n’avez pas l’autorisation de restaurer ce type d’élément.');
  try {
    await c.query('SAVEPOINT restore_rec');
    // ordre d'insertion : chaque élément après ceux qu'il référence ; une référence croisée (match <-> import de sa feuille)
    // est posée à vide puis rétablie une fois tout réinséré
    const all = await fks(c);
    const pending = [...(rec.rows as { table: string; rows: any[] }[])];
    const later: { table: string; col: string; pairs: [any, any][] }[] = [];
    while (pending.length) {
      const left = new Set(pending.map((g) => g.table));
      const deps = (g: { table: string; rows: any[] }) => all.filter((f) => f.child === g.table && f.parent !== g.table && left.has(f.parent) && g.rows.some((r) => r[f.col] != null));
      let idx = pending.findIndex((g) => deps(g).length === 0);
      let deferred: Fk[] = [];
      if (idx < 0) { idx = Math.max(0, pending.findIndex((g) => g.rows.every((r) => r.id != null))); deferred = deps(pending[idx]); }
      const g = pending.splice(idx, 1)[0];
      const rows = g.rows.map((r) => {
        const x = { ...r };
        for (const f of deferred) if (x[f.col] != null) { later.push({ table: g.table, col: f.col, pairs: [[r.id, x[f.col]]] }); x[f.col] = null; }
        return x;
      });
      const cols = await columns(c, g.table);
      const list = cols.map((x) => `"${x}"`).join(',');
      await c.query(`INSERT INTO ${g.table}(${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${g.table}, $1::jsonb)`, [JSON.stringify(rows)]);
    }
    for (const l of later) for (const [cid, val] of l.pairs) await c.query(`UPDATE ${l.table} SET ${l.col}=$2 WHERE id=$1`, [cid, val]);
    for (const l of rec.relinks as Plan['relinks']) for (const [cid, val] of l.pairs) await c.query(`UPDATE ${l.table} SET ${l.col}=$2 WHERE id=$1 AND ${l.col} IS NULL`, [cid, val]);
    await c.query('RELEASE SAVEPOINT restore_rec');
  } catch (err: any) {
    await c.query('ROLLBACK TO SAVEPOINT restore_rec');
    if (err?.code === '23505') throw new HttpError(409, 'Restauration impossible : un élément identique (même nom, même référence…) a été créé depuis. Modifiez ou supprimez-le, puis réessayez.');
    if (err?.code === '23503') throw new HttpError(409, 'Restauration impossible : un élément auquel il était rattaché (saison, catégorie, équipe…) n’existe plus. Restaurez-le d’abord.');
    throw err;
  }
  await c.query('UPDATE deleted_records SET restored_at=now(), restored_by=$2 WHERE id=$1', [rec.id, req.user!.id]);
  await audit(req, 'restore', (e?.table ?? rec.entity), rec.entity_id, null, { corbeille: rec.id, libelle: rec.label }, 'Restauration depuis la corbeille', c as any);
  return { ok: true, entity: rec.entity, id: rec.entity_id, label: rec.label };
}

/** Effacement définitif : la copie est supprimée et les fichiers joints qui ne servent plus sont effacés. */
export async function purgeRecord(c: Db, req: Request, recId: number) {
  const rec = (await c.query('SELECT * FROM deleted_records WHERE id=$1 AND club_id=$2', [recId, req.user!.club_id])).rows[0];
  if (!rec) throw new HttpError(404, 'Élément de corbeille introuvable.');
  await c.query('DELETE FROM deleted_records WHERE id=$1', [rec.id]);
  let files = 0;
  if (!rec.restored_at) {
    const atts = new Set<number>();
    for (const g of rec.rows as { rows: any[] }[]) for (const r of g.rows) for (const k of ['attachment_id', 'proof_attachment_id']) if (r[k]) atts.add(r[k]);
    for (const a of atts) {
      // encore présent dans une autre suppression restaurable : conservé
      const other = (await c.query(`SELECT 1 FROM deleted_records WHERE club_id=$1 AND restored_at IS NULL AND jsonb_path_exists(rows, '$[*].rows[*] ? (@.attachment_id == $a || @.proof_attachment_id == $a)', jsonb_build_object('a', $2::int)) LIMIT 1`, [rec.club_id, a])).rows.length;
      if (!other && await deleteAttachmentIfUnused(c, a)) files++;
    }
  }
  await audit(req, 'purge', 'deleted_records', rec.id, { libelle: rec.label, type: rec.entity }, null, 'Suppression définitive (corbeille vidée)', c as any);
  return { ok: true, files_deleted: files };
}
