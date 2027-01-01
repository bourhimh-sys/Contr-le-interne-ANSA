// Management des risques : référentiels, criticité, KRI calculés à partir des données de l'application, notifications.
// Principes : ISO 31000:2018 (identifier, analyser, évaluer, traiter, surveiller) et COSO ERM 2017 (gouvernance, appétence, suivi).
// Aucune valeur n'est inventée : une donnée absente donne « Données manquantes », jamais zéro.
import { q, one, pool, type Q } from '../db/index.js';
import { kpiF1, budgetVsActual } from './kpi.js';
import { addDays, monthStart, monthEnd, todayCasablanca } from './kpi-core.js';
import type { DeptScope } from './scope.js';

export const FAMILIES: Record<string, string> = {
  financier: 'Financier', sportif: 'Sportif', administratif: 'Administratif et organisationnel', juridique: 'Juridique et réglementaire', humain: 'Humain',
  commercial: 'Commercial et marketing', infrastructures: 'Infrastructures et équipements', reputation: 'Supporters et réputation', numerique: 'Informatique et numérique', autre: 'Autre',
};
export const DEFAULT_CATEGORIES: [string, string, string, string][] = [
  ['FIN', 'Risques financiers', 'financier', 'Trésorerie, endettement, dépendance aux financements, dérive budgétaire.'],
  ['SPO', 'Risques sportifs', 'sportif', 'Résultats, blessures, effectif, recrutement, encadrement technique.'],
  ['ADM', 'Risques administratifs et organisationnels', 'administratif', 'Procédures, obligations administratives, organisation interne.'],
  ['JUR', 'Risques juridiques et réglementaires', 'juridique', 'Conformité fédérale et légale, contrats, litiges, licences.'],
  ['HUM', 'Risques humains', 'humain', 'Personnes clés, bénévoles, salariés, santé et sécurité.'],
  ['COM', 'Risques commerciaux et marketing', 'commercial', 'Sponsors, partenaires, billetterie, merchandising.'],
  ['INF', 'Risques liés aux infrastructures et équipements', 'infrastructures', 'Terrains, vestiaires, matériel, transport.'],
  ['REP', 'Risques liés aux supporters et à la réputation', 'reputation', 'Supporters, sécurité des matchs, image, communication.'],
  ['NUM', 'Risques informatiques et numériques', 'numerique', 'Données, sauvegardes, comptes, réseaux sociaux, cybersécurité.'],
];
export const STATUSES: Record<string, string> = {
  identifie: 'Identifié', en_evaluation: 'En cours d’évaluation', a_traiter: 'À traiter', en_traitement: 'En cours de traitement',
  sous_surveillance: 'Sous surveillance', maitrise: 'Maîtrisé', cloture: 'Clôturé',
};
export const STRATEGIES: Record<string, string> = { evitement: 'Évitement', reduction: 'Réduction', transfert: 'Transfert', acceptation: 'Acceptation' };
export const PROBABILITY = ['', 'Très faible', 'Faible', 'Moyenne', 'Élevée', 'Très élevée'];
export const IMPACT = ['', 'Négligeable', 'Faible', 'Modéré', 'Majeur', 'Critique'];
export const LEVELS: Record<string, string> = { faible: 'Faible', modere: 'Modéré', eleve: 'Élevé' };
export const SEVERITIES: Record<string, string> = { mineure: 'Mineure', moderee: 'Modérée', grave: 'Grave', critique: 'Critique' };
const CLOSED = ['maitrise', 'cloture'];

/** Domaine suivi par défaut selon le profil (gouvernance des responsabilités ; tous les risques restent consultables). */
export const ROLE_FAMILIES: Record<string, string[]> = {
  finance: ['financier', 'commercial'], tresorier: ['financier'], sport: ['sportif', 'humain', 'infrastructures'], formation: ['sportif', 'humain'],
  administratif: ['administratif', 'juridique', 'humain', 'numerique'],
};

// ------------------------------------------------------------ Bibliothèque de KRI
type KriDef = [code: string, family: string, name: string, definition: string, formula: string, source: string, autoKey: string | null, unit: string, direction: string];
export const KRI_LIBRARY: KriDef[] = [
  ['FIN-01', 'financier', 'Part du premier sponsor dans les recettes totales', 'Poids du principal sponsor dans l’ensemble des recettes constatées.', 'Recettes constatées du premier sponsor (catégorie Sponsoring) ÷ recettes constatées totales × 100, sur 12 mois glissants', 'Recettes (montants dus), tiers, catégories', 'fin_top_sponsor_share', '%', 'hausse_defavorable'],
  ['FIN-02', 'financier', 'Niveau d’endettement', 'Dettes fournisseurs restant à payer à la fin du mois.', 'Σ (montant facturé − paiements) des dépenses non annulées, à la fin du mois', 'Dépenses et paiements', 'fin_payables', 'MAD', 'hausse_defavorable'],
  ['FIN-03', 'financier', 'Retards de paiement', 'Factures dont l’échéance est dépassée et non réglées à la fin du mois.', 'Σ restes à payer des dépenses dont l’échéance est antérieure à la fin du mois', 'Dépenses et paiements (indicateur F7)', 'fin_overdue_payables', 'MAD', 'hausse_defavorable'],
  ['FIN-04', 'financier', 'Évolution de la trésorerie', 'Variation de la trésorerie disponible par rapport au mois précédent.', '(Trésorerie disponible fin de mois − fin du mois précédent) ÷ |fin du mois précédent| × 100', 'Comptes, encaissements, décaissements (indicateur F1)', 'fin_treasury_change', '%', 'baisse_defavorable'],
  ['FIN-05', 'financier', 'Ratio masse salariale / revenus', 'Poids des charges de personnel dans les recettes d’exploitation.', 'Charges de personnel comptabilisées ÷ recettes d’exploitation constatées × 100, sur 12 mois glissants', 'Dépenses (catégories de personnel), recettes', 'fin_payroll_ratio', '%', 'hausse_defavorable'],
  ['FIN-06', 'financier', 'Écart entre budget prévisionnel et dépenses réalisées', 'Dépassement (ou sous-consommation) du budget de dépenses de la saison à date.', '(Dépenses comptabilisées − budget de dépenses de la période) ÷ budget × 100, du début de saison à la fin du mois', 'Budget approuvé, dépenses', 'fin_budget_gap', '%', 'hausse_defavorable'],
  ['FIN-07', 'financier', 'Dépendance aux subventions', 'Part des subventions et financements institutionnels dans les recettes.', 'Recettes constatées « Subventions » ÷ recettes constatées totales × 100, sur 12 mois glissants', 'Recettes, catégories', 'fin_subsidy_share', '%', 'hausse_defavorable'],
  ['FIN-08', 'financier', 'Diversification des sources de financement', 'Nombre de sources de recettes pesant chacune au moins 10 % du total.', 'Nombre de catégories de recettes ≥ 10 % des recettes constatées, sur 12 mois glissants', 'Recettes, catégories', 'fin_diversification', 'nombre', 'baisse_defavorable'],
  ['FIN-09', 'financier', 'Créances échues non recouvrées', 'Montants dus au club, échus et non encaissés à la fin du mois.', 'Σ (montant dû − encaissements) des recettes dont l’échéance est antérieure à la fin du mois', 'Recettes et encaissements', 'fin_overdue_receivables', 'MAD', 'hausse_defavorable'],
  ['SPO-01', 'sportif', 'Nombre de blessures', 'Indisponibilités (statut « indisponible ») déclarées pendant le mois.', 'Nombre d’indisponibilités dont la date de début est dans le mois', 'Indisponibilités des joueurs', 'spo_injuries', 'nombre', 'hausse_defavorable'],
  ['SPO-02', 'sportif', 'Nombre de jours d’indisponibilité des joueurs', 'Jours d’absence cumulés des joueurs sur le mois.', 'Σ jours d’indisponibilité ou de suspension compris dans le mois', 'Indisponibilités des joueurs', 'spo_unavailable_days', 'jours', 'hausse_defavorable'],
  ['SPO-03', 'sportif', 'Dépendance à certains joueurs', 'Part des buts marqués par le meilleur buteur.', 'Buts du meilleur buteur ÷ buts de l’équipe attribués à un joueur × 100, sur 12 mois glissants', 'Feuilles de match (événements)', 'spo_top_scorer_share', '%', 'hausse_defavorable'],
  ['SPO-04', 'sportif', 'Nombre de joueurs en fin de contrat', 'Contrats de joueurs actifs se terminant dans les 6 mois.', 'Nombre de contrats « joueur » actifs dont la fin tombe dans les 180 jours suivant la fin du mois', 'Contrats', 'spo_contracts_ending', 'nombre', 'hausse_defavorable'],
  ['SPO-05', 'sportif', 'Instabilité de l’encadrement technique', 'Changements d’entraîneurs ou de membres du staff technique.', 'Nombre de départs ou remplacements dans le staff technique sur 12 mois (saisie)', 'Saisie du responsable sportif', null, 'nombre', 'hausse_defavorable'],
  ['SPO-06', 'sportif', 'Risques liés au recrutement', 'Recrutements n’ayant pas atteint leur objectif.', 'Nombre de recrutements jugés en échec (départ anticipé, temps de jeu insuffisant…) sur la saison (saisie)', 'Saisie du responsable sportif', null, 'nombre', 'hausse_defavorable'],
  ['ORG-01', 'organisationnel', 'Postes administratifs non pourvus', 'Fonctions administratives prévues et non occupées.', 'Nombre de postes de l’organigramme vacants à la date de mesure (saisie)', 'Saisie du secrétariat', null, 'nombre', 'hausse_defavorable'],
  ['ORG-02', 'organisationnel', 'Retards dans les obligations administratives', 'Rapports et obligations dus et non transmis à temps.', 'Nombre d’obligations de rapport échues et non transmises à la fin du mois', 'Gouvernance : obligations de rapport', 'org_reports_late', 'nombre', 'hausse_defavorable'],
  ['ORG-03', 'organisationnel', 'Absence de procédures formalisées', 'Processus clés sans procédure écrite.', 'Nombre de processus clés sans procédure écrite validée (saisie)', 'Saisie du secrétariat', null, 'nombre', 'hausse_defavorable'],
  ['ORG-04', 'organisationnel', 'Dépendance à certaines personnes clés', 'Fonctions critiques reposant sur une seule personne.', 'Nombre de fonctions critiques sans suppléant désigné (saisie)', 'Saisie du comité directeur', null, 'nombre', 'hausse_defavorable'],
  ['ORG-05', 'organisationnel', 'Retards dans les actions correctives', 'Actions du plan d’action (dont traitement des risques) en retard.', 'Nombre d’actions planifiées ou en cours dont l’échéance est dépassée à la fin du mois', 'Plan d’action et plans de traitement', 'org_actions_late', 'nombre', 'hausse_defavorable'],
  ['COM-01', 'commercial', 'Nombre de sponsors non renouvelés', 'Contrats de sponsoring arrivés à terme sans nouveau contrat avec le même partenaire.', 'Nombre de contrats « sponsoring » terminés sur 12 mois glissants sans contrat ultérieur du même tiers', 'Contrats', 'com_sponsors_not_renewed', 'nombre', 'hausse_defavorable'],
  ['COM-02', 'commercial', 'Dépendance commerciale', 'Part du premier sponsor dans les recettes de sponsoring.', 'Recettes du premier sponsor ÷ recettes de sponsoring × 100, sur 12 mois glissants', 'Recettes (catégorie Sponsoring), tiers', 'com_dependence', '%', 'hausse_defavorable'],
  ['COM-03', 'commercial', 'Incidents de communication', 'Incidents enregistrés touchant l’image ou la communication du club.', 'Nombre d’incidents du mois classés « Supporters et réputation » ou « Commercial et marketing »', 'Gestion des incidents', 'com_communication_incidents', 'nombre', 'hausse_defavorable'],
  ['COM-04', 'commercial', 'Réclamations importantes', 'Réclamations significatives de partenaires, supporters ou adhérents.', 'Nombre de réclamations importantes reçues dans le mois (saisie)', 'Saisie du responsable commercial', null, 'nombre', 'hausse_defavorable'],
  ['COM-05', 'commercial', 'Non-respect des engagements contractuels envers les partenaires', 'Contreparties dues aux partenaires non fournies.', 'Nombre d’engagements contractuels non honorés constatés dans le mois (saisie)', 'Saisie du responsable commercial', null, 'nombre', 'hausse_defavorable'],
];

/** Installe les référentiels du module pour un club (idempotent : ne modifie rien d'existant). */
export async function ensureRiskSetup(clubId: number, db: Q = pool) {
  const done = await one<any>('SELECT 1 FROM risk_settings WHERE club_id=$1', [clubId], db);
  if (done) return;
  await db.query('INSERT INTO risk_settings(club_id) VALUES ($1) ON CONFLICT DO NOTHING', [clubId]);
  let i = 0;
  for (const [code, name, family, desc] of DEFAULT_CATEGORIES)
    await db.query('INSERT INTO risk_categories(club_id,code,name,family,description,sort) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [clubId, code, name, family, desc, i++]);
  i = 0;
  for (const k of KRI_LIBRARY)
    await db.query(`INSERT INTO kri_definitions(club_id,code,family,name,definition,formula,data_source,auto_key,unit,direction,sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
      [clubId, ...k, i++]);
}

export async function riskSettings(clubId: number) {
  await ensureRiskSetup(clubId);
  return (await one<any>('SELECT * FROM risk_settings WHERE club_id=$1', [clubId]))!;
}

// ------------------------------------------------------------ Criticité
export const score = (p: number | null | undefined, i: number | null | undefined) => (p && i ? Number(p) * Number(i) : null);
export function levelOf(s: number | null, st: { low_max: number; moderate_max: number }) {
  if (s == null) return null;
  return s <= st.low_max ? 'faible' : s <= st.moderate_max ? 'modere' : 'eleve';
}
/** Criticité actuelle : résiduelle si évaluée, sinon inhérente. */
export function decorate(r: any, st: any) {
  const inh = score(r.inherent_probability, r.inherent_impact), res = score(r.residual_probability, r.residual_impact);
  const cur = res ?? inh;
  return { ...r, inherent_score: inh, inherent_level: levelOf(inh, st), residual_score: res, residual_level: levelOf(res, st), current_score: cur, current_level: levelOf(cur, st), closed: CLOSED.includes(r.status) };
}

export async function nextCode(db: Q, table: 'risks' | 'risk_incidents', clubId: number, prefix: string, date: string) {
  const y = date.slice(0, 4);
  const last = await one<any>(`SELECT code FROM ${table} WHERE club_id=$1 AND code LIKE $2 ORDER BY code DESC LIMIT 1`, [clubId, `${prefix}-${y}-%`], db);
  const n = last ? Number(String(last.code).split('-')[2]) + 1 : 1;
  return `${prefix}-${y}-${String(n).padStart(3, '0')}`;
}

// ------------------------------------------------------------ Calcul automatique des KRI
interface KriComputed { value: number | null; reason?: string; details?: any }
const pct = (a: number, b: number) => Math.round((a * 10000) / b) / 100;
const missingK = (reason: string): KriComputed => ({ value: null, reason });

async function revenueBy(clubId: number, from: string, to: string) {
  return q<any>(`SELECT c.code, c.name, tp.id tp_id, tp.name tp_name, SUM(r.due_cents)::bigint cents FROM revenues r JOIN categories c ON c.id=r.category_id LEFT JOIN third_parties tp ON tp.id=r.third_party_id
    WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date BETWEEN $2 AND $3 GROUP BY c.code, c.name, tp.id, tp.name`, [clubId, from, to]);
}
function topSponsor(rows: any[]) {
  const by = new Map<string, number>();
  for (const r of rows) if (r.code === 'SPON' && r.tp_id) by.set(r.tp_name, (by.get(r.tp_name) ?? 0) + Number(r.cents));
  let best: [string, number] | null = null;
  for (const e of by) if (!best || e[1] > best[1]) best = e;
  return best;
}

export async function computeKri(clubId: number, key: string, period: string): Promise<KriComputed> {
  const start = monthStart(period), end = monthEnd(period), y0 = addDays(addDays(end, 1).slice(0, 7) + '-01', -365);
  switch (key) {
    case 'fin_top_sponsor_share': case 'com_dependence': {
      const rows = await revenueBy(clubId, y0, end);
      const total = rows.reduce((s, r) => s + Number(r.cents), 0);
      const spon = rows.filter((r) => r.code === 'SPON').reduce((s, r) => s + Number(r.cents), 0);
      const best = topSponsor(rows);
      if (!best) return missingK('Aucune recette de sponsoring rattachée à un tiers sur 12 mois.');
      const den = key === 'com_dependence' ? spon : total;
      if (!den) return missingK('Aucune recette constatée sur 12 mois.');
      return { value: pct(best[1], den), details: { sponsor: best[0], sponsor_cents: best[1], denominateur_cents: den, du: y0, au: end } };
    }
    case 'fin_subsidy_share': case 'fin_diversification': {
      const rows = await revenueBy(clubId, y0, end);
      const total = rows.reduce((s, r) => s + Number(r.cents), 0);
      if (!total) return missingK('Aucune recette constatée sur 12 mois.');
      if (key === 'fin_subsidy_share') { const sub = rows.filter((r) => r.code === 'SUBV').reduce((s, r) => s + Number(r.cents), 0); return { value: pct(sub, total), details: { subventions_cents: sub, total_cents: total, du: y0, au: end } }; }
      const byCat = new Map<string, number>(); for (const r of rows) byCat.set(r.name, (byCat.get(r.name) ?? 0) + Number(r.cents));
      const big = Array.from(byCat).filter(([, c]) => c * 10 >= total);
      return { value: big.length, details: { sources: big.map(([n, c]) => ({ source: n, part: pct(c, total) })), total_cents: total } };
    }
    case 'fin_payables': case 'fin_overdue_payables': {
      const r = await one<any>(`SELECT COUNT(*)::int n, COALESCE(SUM(rest),0)::bigint s FROM (SELECT e.invoiced_cents - COALESCE((SELECT SUM(amount_cents) FROM expense_payments p WHERE p.expense_id=e.id AND p.payment_date<=$2),0) rest
        FROM expenses e WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL AND COALESCE(e.invoice_date, e.commitment_date) <= $2 ${key === 'fin_overdue_payables' ? 'AND e.due_date < $2' : ''}) x WHERE rest > 0`, [clubId, end]);
      const any = await one<any>('SELECT COUNT(*)::int n FROM expenses WHERE club_id=$1 AND NOT cancelled', [clubId]);
      if (!any?.n) return missingK('Aucune dépense enregistrée.');
      return { value: Number(r.s) / 100, details: { factures: r.n, au: end } };
    }
    case 'fin_overdue_receivables': {
      const any = await one<any>('SELECT COUNT(*)::int n FROM revenues WHERE club_id=$1 AND NOT cancelled AND due_cents IS NOT NULL', [clubId]);
      if (!any?.n) return missingK('Aucune recette due enregistrée.');
      const r = await one<any>(`SELECT COUNT(*)::int n, COALESCE(SUM(rest),0)::bigint s FROM (SELECT r.due_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date<=$2),0) rest
        FROM revenues r WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.due_date < $2) x WHERE rest > 0`, [clubId, end]);
      return { value: Number(r.s) / 100, details: { creances: r.n, au: end } };
    }
    case 'fin_treasury_change': {
      const cur = await kpiF1(clubId, end); const prevEnd = addDays(start, -1); const prev = await kpiF1(clubId, prevEnd);
      if (cur.value == null || prev.value == null) return missingK(cur.reason ?? prev.reason ?? 'Trésorerie non calculable.');
      if (prev.value === 0) return missingK('Trésorerie du mois précédent nulle : variation non calculable.');
      return { value: pct(cur.value - prev.value, Math.abs(prev.value)), details: { fin_mois_cents: cur.value, mois_precedent_cents: prev.value } };
    }
    case 'fin_payroll_ratio': {
      const pers = await one<any>(`SELECT COALESCE(SUM(e.invoiced_cents),0)::bigint s, COUNT(*)::int n FROM expenses e JOIN categories c ON c.id=e.category_id WHERE e.club_id=$1 AND NOT e.cancelled AND c.is_personnel AND e.invoice_date BETWEEN $2 AND $3`, [clubId, y0, end]);
      const rev = await one<any>(`SELECT COALESCE(SUM(r.due_cents),0)::bigint s FROM revenues r JOIN categories c ON c.id=r.category_id WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND c.is_operating AND r.op_date BETWEEN $2 AND $3`, [clubId, y0, end]);
      if (!pers.n) return missingK('Aucune charge de personnel comptabilisée sur 12 mois.');
      if (!Number(rev.s)) return missingK('Aucune recette d’exploitation constatée sur 12 mois.');
      return { value: pct(Number(pers.s), Number(rev.s)), details: { personnel_cents: Number(pers.s), recettes_cents: Number(rev.s), du: y0, au: end } };
    }
    case 'fin_budget_gap': {
      const season = await one<any>('SELECT id, start_date FROM seasons WHERE club_id=$1 AND start_date<=$2 AND end_date>=$2 ORDER BY start_date DESC LIMIT 1', [clubId, end]);
      if (!season) return missingK('Aucune saison ne couvre ce mois.');
      const rows = await budgetVsActual({ clubId, seasonId: season.id }, { start: season.start_date, end });
      const dep = rows.filter((r: any) => r.kind === 'depense' && r.budget != null);
      const bud = dep.reduce((s: number, r: any) => s + Number(r.budget), 0);
      if (!dep.length || !bud) return missingK('Aucun budget de dépenses approuvé pour la saison.');
      const real = dep.reduce((s: number, r: any) => s + Number(r.comptabilise ?? r.realise ?? 0), 0);
      return { value: pct(real - bud, bud), details: { budget_cents: bud, realise_cents: real, du: season.start_date, au: end } };
    }
    case 'spo_injuries': {
      const r = await one<any>(`SELECT COUNT(*)::int n FROM availability a JOIN players p ON p.id=a.player_id WHERE p.club_id=$1 AND a.status='indisponible' AND a.start_date BETWEEN $2 AND $3`, [clubId, start, end]);
      const any = await one<any>('SELECT COUNT(*)::int n FROM players WHERE club_id=$1', [clubId]);
      if (!any?.n) return missingK('Aucun joueur enregistré.');
      return { value: r.n, details: { du: start, au: end } };
    }
    case 'spo_unavailable_days': {
      const any = await one<any>('SELECT COUNT(*)::int n FROM players WHERE club_id=$1', [clubId]);
      if (!any?.n) return missingK('Aucun joueur enregistré.');
      const r = await one<any>(`SELECT COALESCE(SUM(LEAST(COALESCE(a.end_date, $3::date), $3::date) - GREATEST(a.start_date, $2::date) + 1),0)::int j
        FROM availability a JOIN players p ON p.id=a.player_id WHERE p.club_id=$1 AND a.status IN ('indisponible','suspendu') AND a.start_date <= $3 AND COALESCE(a.end_date, $3::date) >= $2`, [clubId, start, end]);
      return { value: r.j, details: { du: start, au: end } };
    }
    case 'spo_top_scorer_share': {
      const rows = await q<any>(`SELECT e.player_id, COUNT(*)::int b FROM match_events e JOIN matches m ON m.id=e.match_id JOIN competitions c ON c.id=m.competition_id
        WHERE c.club_id=$1 AND e.ours AND e.type IN ('but','but_penalty') AND e.player_id IS NOT NULL AND m.match_date BETWEEN $2 AND $3 GROUP BY e.player_id ORDER BY b DESC`, [clubId, y0, end]);
      const total = rows.reduce((s, r) => s + r.b, 0);
      if (!total) return missingK('Aucun but attribué à un joueur sur 12 mois (feuilles de match).');
      const name = (await one<any>('SELECT full_name FROM players WHERE id=$1', [rows[0].player_id]))?.full_name;
      return { value: pct(rows[0].b, total), details: { joueur: name, buts: rows[0].b, total_buts: total } };
    }
    case 'spo_contracts_ending': {
      const any = await one<any>(`SELECT COUNT(*)::int n FROM contracts WHERE club_id=$1 AND type='joueur'`, [clubId]);
      if (!any?.n) return missingK('Aucun contrat de joueur enregistré.');
      const r = await q<any>(`SELECT title, end_date FROM contracts WHERE club_id=$1 AND type='joueur' AND status='actif' AND end_date > $2 AND end_date <= $3 ORDER BY end_date`, [clubId, end, addDays(end, 180)]);
      return { value: r.length, details: { contrats: r.map((x) => `${x.title} (${String(x.end_date).slice(0, 10)})`) } };
    }
    case 'org_reports_late': {
      const any = await one<any>('SELECT COUNT(*)::int n FROM report_obligations WHERE club_id=$1', [clubId]);
      if (!any?.n) return missingK('Aucune obligation de rapport enregistrée (Gouvernance).');
      const r = await one<any>(`SELECT COUNT(*)::int n FROM report_obligations WHERE club_id=$1 AND due_date < $2 AND (submitted_on IS NULL OR submitted_on > $2)`, [clubId, end]);
      return { value: r.n };
    }
    case 'org_actions_late': {
      const any = await one<any>('SELECT COUNT(*)::int n FROM actions WHERE club_id=$1', [clubId]);
      if (!any?.n) return missingK('Aucune action enregistrée.');
      const r = await one<any>(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE risk_id IS NOT NULL)::int nr FROM actions WHERE club_id=$1 AND status IN ('planifiee','en_cours') AND due_date < $2`, [clubId, end]);
      return { value: r.n, details: { dont_traitement_des_risques: r.nr } };
    }
    case 'com_sponsors_not_renewed': {
      const any = await one<any>(`SELECT COUNT(*)::int n FROM contracts WHERE club_id=$1 AND type='sponsoring'`, [clubId]);
      if (!any?.n) return missingK('Aucun contrat de sponsoring enregistré.');
      const r = await q<any>(`SELECT c.title FROM contracts c WHERE c.club_id=$1 AND c.type='sponsoring' AND c.end_date BETWEEN $2 AND $3 AND c.status IN ('termine','resilie','actif')
        AND NOT EXISTS (SELECT 1 FROM contracts n WHERE n.club_id=c.club_id AND n.type='sponsoring' AND n.id<>c.id AND n.third_party_id IS NOT DISTINCT FROM c.third_party_id AND c.third_party_id IS NOT NULL AND n.end_date IS DISTINCT FROM c.end_date AND (n.end_date IS NULL OR n.end_date > c.end_date))`, [clubId, y0, end]);
      return { value: r.length, details: { contrats: r.map((x) => x.title) } };
    }
    case 'com_communication_incidents': {
      const r = await one<any>(`SELECT COUNT(*)::int n FROM risk_incidents i JOIN risk_categories c ON c.id=i.category_id WHERE i.club_id=$1 AND c.family IN ('reputation','commercial') AND i.occurred_on BETWEEN $2 AND $3`, [clubId, start, end]);
      return { value: r.n, details: { du: start, au: end } };
    }
  }
  return missingK('Calcul inconnu.');
}

export function kriStatus(def: any, value: number | null) {
  if (value == null) return 'donnees_manquantes';
  const a = def.threshold_alert == null ? null : Number(def.threshold_alert), c = def.threshold_critical == null ? null : Number(def.threshold_critical);
  if (a == null && c == null) return 'seuils_non_definis';
  const up = def.direction === 'hausse_defavorable';
  const beyond = (t: number | null) => t != null && (up ? value >= t : value <= t);
  return beyond(c) ? 'critique' : beyond(a) ? 'alerte' : 'normal';
}
export const KRI_STATUS: Record<string, string> = { normal: 'Normal', alerte: 'Alerte', critique: 'Critique', donnees_manquantes: 'Données manquantes', seuils_non_definis: 'Seuils à définir' };

/** Valeurs des KRI pour un mois : valeur enregistrée, sinon calcul automatique à la volée (non enregistré). */
export async function kriBoard(clubId: number, period: string) {
  await ensureRiskSetup(clubId);
  const p = monthStart(period);
  const defs = await q<any>(`SELECT k.*, u.full_name responsible_name, r.code risk_code, r.title risk_title FROM kri_definitions k LEFT JOIN users u ON u.id=k.responsible_user_id LEFT JOIN risks r ON r.id=k.risk_id
    WHERE k.club_id=$1 ORDER BY k.family, k.sort, k.code`, [clubId]);
  const vals = await q<any>(`SELECT v.*, u.full_name recorded_by_name FROM kri_values v JOIN kri_definitions k ON k.id=v.kri_id LEFT JOIN users u ON u.id=v.recorded_by WHERE k.club_id=$1 AND v.period <= $2 ORDER BY v.period`, [clubId, p]);
  const out: any[] = [];
  for (const d of defs) {
    const hist = vals.filter((v) => v.kri_id === d.id).map((v) => ({ period: String(v.period).slice(0, 10), value: Number(v.value), origin: v.origin, note: v.note, recorded_by: v.recorded_by_name, recorded_at: v.recorded_at, details: v.details }));
    const rec = hist.find((h) => h.period === p);
    // Indicateur calculé : toujours recalculé sur les données actuelles (l'historique garde les valeurs enregistrées) ; saisi : valeur enregistrée
    let value: number | null = rec ? rec.value : null, reason: string | undefined, details: any = rec?.details, live = false;
    if (d.auto_key) { const c = await computeKri(clubId, d.auto_key, p); value = c.value; reason = c.reason; details = c.details; live = c.value != null; }
    if (!rec && !d.auto_key) reason = 'Aucune mesure saisie pour ce mois.';
    out.push({ ...d, period: p, value, reason, details, live, recorded: !!rec, status: kriStatus(d, value), history: hist.slice(-12) });
  }
  return out;
}

/** Enregistre les valeurs automatiques du mois et signale les dépassements de seuil (alertes identifiées « KRI »). */
export async function refreshKris(clubId: number, userId: number | null, period: string) {
  await ensureRiskSetup(clubId);
  const p = monthStart(period);
  const defs = await q<any>('SELECT * FROM kri_definitions WHERE club_id=$1 AND active', [clubId]);
  let saved = 0, alerts = 0;
  for (const d of defs) {
    let value: number | null = null;
    if (d.auto_key) {
      const c = await computeKri(clubId, d.auto_key, p);
      if (c.value != null) {
        await q(`INSERT INTO kri_values(kri_id,period,value,origin,details,recorded_by) VALUES ($1,$2,$3,'auto',$4,$5)
          ON CONFLICT (kri_id,period) DO UPDATE SET value=EXCLUDED.value, details=EXCLUDED.details, recorded_at=now(), recorded_by=EXCLUDED.recorded_by WHERE kri_values.origin='auto'`,
          [d.id, p, c.value, c.details ? JSON.stringify(c.details) : null, userId]);
        saved++; value = c.value;
      }
    } else {
      const v = await one<any>('SELECT value FROM kri_values WHERE kri_id=$1 AND period=$2', [d.id, p]); value = v ? Number(v.value) : null;
    }
    alerts += await signalKri(clubId, userId, d, p, value);
  }
  return { period: p, saved, alerts };
}

/** Crée l'alerte d'un KRI hors seuil (une par KRI, mois et niveau) ; résout l'alerte ouverte si la valeur redevient normale. */
export async function signalKri(clubId: number, userId: number | null, d: any, p: string, value: number | null) {
  const st = kriStatus(d, value);
  const fmt = (v: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(v).replace(/\u202f|\u00a0/g, ' ')}${d.unit === '%' ? ' %' : d.unit === 'MAD' ? ' MAD' : d.unit === 'jours' ? ' jours' : ''}`;
  if (st === 'alerte' || st === 'critique') {
    const seuil = st === 'critique' ? d.threshold_critical : d.threshold_alert;
    const ins = await one<any>(`INSERT INTO alerts(club_id,dedup_key,kpi_code,priority,reason,responsible_user_id,due_date,origin,kri_id) VALUES ($1,$2,$3,$4,$5,$6,$7,'kri',$8)
      ON CONFLICT (club_id,dedup_key) DO NOTHING RETURNING id`,
      [clubId, `kri:${d.id}:${p}:${st}`, d.code, st === 'critique' ? 'haute' : 'moyenne',
        `KRI ${d.code} « ${d.name} » : ${fmt(value!)} en ${p.slice(5, 7)}/${p.slice(0, 4)}, seuil ${st === 'critique' ? 'critique' : 'd’alerte'} ${d.direction === 'hausse_defavorable' ? '≥' : '≤'} ${fmt(Number(seuil))}.`,
        d.responsible_user_id, addDays(todayCasablanca(), st === 'critique' ? 7 : 15), d.id]);
    if (ins) { await q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [ins.id, userId, JSON.stringify({ evenement: 'detection', origine: 'KRI', kri: d.code, valeur: value, niveau: st })]); return 1; }
  } else if (st === 'normal') {
    const open = await q<any>(`SELECT id FROM alerts WHERE club_id=$1 AND origin='kri' AND kri_id=$2 AND dedup_key LIKE $3 AND status IN ('ouverte','en_cours') AND risk_decision IS NULL`, [clubId, d.id, `kri:${d.id}:${p}:%`]);
    for (const a of open) {
      await q(`UPDATE alerts SET status='resolue', resolved_at=now() WHERE id=$1`, [a.id]);
      await q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [a.id, userId, JSON.stringify({ evenement: 'resolution_automatique', motif: 'Le KRI est revenu sous le seuil.' })]);
    }
  }
  return 0;
}

// ------------------------------------------------------------ Lecture des risques (périmètre appliqué)
export function scopeSql(alias: string, scope: DeptScope | null, prm: any[]) {
  if (!scope) return '';
  prm.push(scope.deps); return ` AND ${alias}.department_id = ANY($${prm.length}::int[])`;
}
export async function loadRisks(clubId: number, scope: DeptScope | null, where = '', extra: any[] = []) {
  const st = await riskSettings(clubId);
  const prm: any[] = [clubId, ...extra];
  const rows = await q<any>(`SELECT r.*, u.full_name owner_user_name, d.name department_name,
      COALESCE((SELECT json_agg(json_build_object('id', c.id, 'code', c.code, 'name', c.name, 'family', c.family, 'primary', l.is_primary) ORDER BY l.is_primary DESC, c.sort)
        FROM risk_category_links l JOIN risk_categories c ON c.id=l.category_id WHERE l.risk_id=r.id), '[]') categories,
      (SELECT COUNT(*)::int FROM actions a WHERE a.risk_id=r.id) actions_total,
      (SELECT COUNT(*)::int FROM actions a WHERE a.risk_id=r.id AND a.status IN ('planifiee','en_cours')) actions_open,
      (SELECT COUNT(*)::int FROM actions a WHERE a.risk_id=r.id AND a.status='realisee') actions_done,
      (SELECT COUNT(*)::int FROM actions a WHERE a.risk_id=r.id AND a.status IN ('planifiee','en_cours') AND a.due_date < CURRENT_DATE) actions_late
    FROM risks r LEFT JOIN users u ON u.id=r.owner_user_id LEFT JOIN departments d ON d.id=r.department_id
    WHERE r.club_id=$1${where}${scopeSql('r', scope, prm)} ORDER BY r.code`, prm);
  return rows.map((r) => decorate({ ...r, owner: r.owner_user_name ?? r.owner_name ?? null }, st));
}

// ------------------------------------------------------------ Notifications internes
export interface Notif { kind: string; severity: 'haute' | 'moyenne' | 'info'; title: string; detail: string; date: string | null; risk_id?: number; kri_id?: number; incident_id?: number; alert_id?: number; action_id?: number }
export async function riskNotifications(clubId: number, scope: DeptScope | null): Promise<Notif[]> {
  const st = await riskSettings(clubId); const today = todayCasablanca();
  const risks = (await loadRisks(clubId, scope, ' AND r.archived_at IS NULL'));
  const out: Notif[] = [];
  for (const r of risks) {
    if (r.closed) continue;
    if (r.current_level === 'eleve') out.push({ kind: 'risque_eleve', severity: 'haute', title: `Risque élevé : ${r.code}`, detail: `${r.title} — criticité ${r.current_score}/25`, date: null, risk_id: r.id });
    if (r.residual_level === 'eleve' && (['en_traitement', 'sous_surveillance'].includes(r.status) || r.actions_done > 0))
      out.push({ kind: 'residuel_eleve', severity: 'haute', title: `Risque résiduel toujours élevé : ${r.code}`, detail: `${r.title} — résiduel ${r.residual_score}/25 après traitement`, date: null, risk_id: r.id });
    if (r.next_review_on && String(r.next_review_on).slice(0, 10) <= today)
      out.push({ kind: 'reevaluation', severity: 'moyenne', title: `Réévaluation due : ${r.code}`, detail: `${r.title} — prévue le ${String(r.next_review_on).slice(0, 10).split('-').reverse().join('/')}`, date: String(r.next_review_on).slice(0, 10), risk_id: r.id });
  }
  const prm: any[] = [clubId, addDays(today, st.action_warning_days)];
  const acts = await q<any>(`SELECT a.id, a.title, a.due_date, a.responsible, r.id risk_id, r.code FROM actions a JOIN risks r ON r.id=a.risk_id
    WHERE a.club_id=$1 AND a.status IN ('planifiee','en_cours') AND a.due_date <= $2 AND r.archived_at IS NULL${scopeSql('r', scope, prm)} ORDER BY a.due_date`, prm);
  for (const a of acts) {
    const due = String(a.due_date).slice(0, 10); const late = due < today;
    out.push({ kind: late ? 'action_retard' : 'action_echeance', severity: late ? 'haute' : 'moyenne', title: late ? `Action en retard (${a.code})` : `Action arrivant à échéance (${a.code})`,
      detail: `${a.title} — ${a.responsible} — échéance ${due.split('-').reverse().join('/')}`, date: due, risk_id: a.risk_id, action_id: a.id });
  }
  const prm2: any[] = [clubId, addDays(today, -7)];
  const inc = await q<any>(`SELECT i.id, i.code, i.title, i.severity, i.occurred_on FROM risk_incidents i WHERE i.club_id=$1 AND i.created_at::date >= $2${scopeSql('i', scope, prm2)} ORDER BY i.created_at DESC`, prm2);
  for (const i of inc) out.push({ kind: 'incident', severity: ['grave', 'critique'].includes(i.severity) ? 'haute' : 'info', title: `Nouvel incident : ${i.code}`, detail: `${i.title} (gravité ${SEVERITIES[i.severity].toLowerCase()})`, date: String(i.occurred_on).slice(0, 10), incident_id: i.id });
  if (!scope) {
    const kris = await kriBoard(clubId, today);
    for (const k of kris) if (k.status === 'alerte' || k.status === 'critique')
      out.push({ kind: 'kri', severity: k.status === 'critique' ? 'haute' : 'moyenne', title: `KRI ${k.status === 'critique' ? 'critique' : 'en alerte'} : ${k.code}`, detail: `${k.name} = ${k.value}${k.unit === '%' ? ' %' : ` ${k.unit}`}`, date: k.period, kri_id: k.id });
    const sig = await one<any>(`SELECT COUNT(*)::int n FROM alerts WHERE club_id=$1 AND status IN ('ouverte','en_cours') AND risk_decision IS NULL`, [clubId]);
    if (sig?.n) out.push({ kind: 'alertes_a_examiner', severity: 'moyenne', title: `${sig.n} alerte(s) à examiner`, detail: 'Alertes du contrôle de gestion et des KRI : à valider en risque, rattacher ou rejeter.', date: null });
  }
  const rank = { haute: 0, moyenne: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || String(a.date ?? '9').localeCompare(String(b.date ?? '9')));
}

// ------------------------------------------------------------ Tableau de bord
export async function riskDashboard(clubId: number, scope: DeptScope | null, filters: { category_id?: number | null } = {}) {
  const st = await riskSettings(clubId); const today = todayCasablanca();
  let risks = (await loadRisks(clubId, scope, ' AND r.archived_at IS NULL'));
  if (filters.category_id) risks = risks.filter((r) => r.categories.some((c: any) => c.id === filters.category_id));
  const active = risks.filter((r) => r.status !== 'cloture');
  const count = (lvl: string) => active.filter((r) => r.current_level === lvl).length;
  const matrix = (kind: 'inherent' | 'residual') => {
    const cells: Record<string, number[]> = {};
    for (const r of active) {
      const p = kind === 'inherent' ? r.inherent_probability : r.residual_probability, i = kind === 'inherent' ? r.inherent_impact : r.residual_impact;
      if (!p) continue; (cells[`${p}-${i}`] ??= []).push(r.id);
    }
    return cells;
  };
  const cats = await q<any>('SELECT id, code, name, family FROM risk_categories WHERE club_id=$1 AND active ORDER BY sort', [clubId]);
  const byCategory = cats.map((c) => {
    const rs = active.filter((r) => r.categories.some((x: any) => x.id === c.id));
    return { id: c.id, code: c.code, name: c.name, family: c.family, total: rs.length, faible: rs.filter((r) => r.current_level === 'faible').length, modere: rs.filter((r) => r.current_level === 'modere').length, eleve: rs.filter((r) => r.current_level === 'eleve').length, non_evalue: rs.filter((r) => r.current_level == null).length };
  });
  // Évolution mensuelle : criticité de chaque risque à la fin de chaque mois, d'après l'historique des évaluations
  const ids = risks.map((r) => r.id);
  const hist = ids.length ? await q<any>(`SELECT risk_id, assessed_on, inherent_probability ip, inherent_impact ii, residual_probability rp, residual_impact ri, id FROM risk_assessments WHERE risk_id = ANY($1::int[]) ORDER BY assessed_on, id`, [ids]) : [];
  const months: string[] = []; let m = monthStart(today);
  for (let k = 0; k < 12; k++) { months.unshift(m); m = monthStart(addDays(m, -1)); }
  const evolution = months.map((mo) => {
    const end = monthEnd(mo); let n = 0, tot = 0, high = 0;
    for (const r of risks) {
      if (String(r.identified_on).slice(0, 10) > end) continue;
      const hs = hist.filter((h) => h.risk_id === r.id && String(h.assessed_on).slice(0, 10) <= end); const h = hs[hs.length - 1];
      if (!h) continue;
      const s = score(h.rp, h.ri) ?? score(h.ip, h.ii); if (s == null) continue;
      n++; tot += s; if (levelOf(s, st) === 'eleve') high++;
    }
    return { month: mo, risques_evalues: n, criticite_moyenne: n ? Math.round((tot / n) * 10) / 10 : null, criticite_totale: n ? tot : null, risques_eleves: n ? high : null };
  });
  const top5 = active.filter((r) => r.current_score != null && !r.closed).sort((a, b) => b.current_score - a.current_score || (b.inherent_score ?? 0) - (a.inherent_score ?? 0)).slice(0, 5);
  const prm: any[] = [clubId, today];
  const lateActions = await q<any>(`SELECT a.id, a.title, a.responsible, a.due_date, a.priority, a.treatment_strategy, r.id risk_id, r.code risk_code, r.title risk_title FROM actions a JOIN risks r ON r.id=a.risk_id
    WHERE a.club_id=$1 AND a.status IN ('planifiee','en_cours') AND a.due_date < $2 AND r.archived_at IS NULL${scopeSql('r', scope, prm)} ORDER BY a.due_date`, prm);
  const notifications = await riskNotifications(clubId, scope);
  return {
    settings: st, as_of: today,
    counts: { total: active.length, faible: count('faible'), modere: count('modere'), eleve: count('eleve'), non_evalue: active.filter((r) => r.current_level == null).length,
      en_traitement: active.filter((r) => r.status === 'en_traitement').length, maitrises: active.filter((r) => r.status === 'maitrise').length,
      actions_retard: lateActions.length, alertes_actives: notifications.filter((n) => n.severity !== 'info').length },
    matrix: { inherent: matrix('inherent'), residual: matrix('residual') },
    risks: active.map((r) => ({ id: r.id, code: r.code, title: r.title, current_level: r.current_level, current_score: r.current_score, inherent_score: r.inherent_score, residual_score: r.residual_score, status: r.status, categories: r.categories, owner: r.owner })),
    by_category: byCategory, evolution, top5, late_actions: lateActions, notifications,
  };
}
