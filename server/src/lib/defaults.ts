// Paramétrage initial d'un club : catégories, départements et bibliothèque de KPI.
// Tout est ensuite modifiable depuis l'application (rien n'est codé en dur dans les calculs).
import type { Q } from '../db/index.js';
import { ensureRiskSetup } from './risks.js';

export const DEFAULT_REVENUE_CATEGORIES = [
  ['SPON', 'Sponsoring et partenariats', { is_operating: true }],
  ['SUBV', 'Subventions et financements institutionnels', { is_operating: true }],
  ['BILL', 'Billetterie', { is_operating: true }],
  ['COTI', 'Cotisations et adhésions', { is_operating: true }],
  ['MERC', 'Merchandising', { is_operating: true }],
  ['TRAN', 'Revenus liés aux transferts', { is_operating: false, is_transfer: true }],
  ['AUTR', 'Autres recettes', { is_operating: true }],
] as const;

export const DEFAULT_EXPENSE_CATEGORIES = [
  ['SAL', 'Salaires et rémunérations', { is_personnel: true, is_sport: true }],
  ['PRI', 'Primes', { is_personnel: true, is_sport: true }],
  ['REC', 'Recrutement et indemnités de transfert', { is_sport: true }],
  ['STF', 'Staff technique et médical', { is_personnel: true, is_sport: true }],
  ['DEP', 'Déplacements et hébergement', { is_sport: true }],
  ['INS', 'Location et entretien des installations', { is_sport: true }],
  ['EQU', 'Équipements et matériel sportif', { is_sport: true }],
  ['FOR', 'Formation des jeunes', { is_youth: true }],
  ['ADM', 'Administration', {}],
  ['MKT', 'Marketing et communication', {}],
  ['CMP', 'Frais de compétition', { is_sport: true }],
  ['AUT', 'Autres dépenses', {}],
] as const;

export const DEFAULT_DEPARTMENTS = ['Équipe première', 'Formation', 'Administration', 'Commercial et marketing'];

type K = [code: string, family: string, name: string, definition: string, formula: string, unit: string, direction: string, variance: string, source: string, interpretation: string];
export const KPI_LIBRARY: K[] = [
  ['F1', 'financier', 'Trésorerie disponible', "Liquidités réellement mobilisables à la date de clôture, après déduction des montants indisponibles.", 'Soldes bancaires + caisse − montants indisponibles', 'MAD', 'hausse_favorable', 'pourcentage', 'Comptes de trésorerie, encaissements, décaissements, restrictions', "Solde calculé à partir des opérations enregistrées ; vérifier les réserves (mouvements non rapprochés)."],
  ['F2', 'financier', "Taux d'exécution des recettes", 'Part des recettes budgétées effectivement encaissée.', 'Recettes encaissées ÷ recettes budgétées × 100', '%', 'hausse_favorable', 'points', 'Encaissements ; budget approuvé', "Un taux faible signale un retard d'encaissement ou un budget surestimé."],
  ['F3', 'financier', "Taux d'exécution des dépenses", 'Part du budget de dépenses consommée (charges comptabilisées).', 'Dépenses comptabilisées ÷ budget de dépenses × 100', '%', 'baisse_favorable', 'points', 'Factures comptabilisées ; budget approuvé', 'Un taux supérieur au rythme de la saison signale un risque de dépassement.'],
  ['F4', 'financier', 'Résultat de trésorerie', 'Différence entre les encaissements et les décaissements de la période.', 'Encaissements − décaissements', 'MAD', 'hausse_favorable', 'pourcentage', 'Encaissements et décaissements', 'Un résultat négatif répété consomme la trésorerie.'],
  ['F5', 'financier', 'Masse salariale / recettes', "Poids des charges de personnel dans les recettes d'exploitation constatées.", "Charges de personnel comptabilisées ÷ recettes d'exploitation comptabilisées × 100", '%', 'baisse_favorable', 'points', "Catégories marquées « personnel » et « exploitation »", "Périmètre défini par le paramétrage des catégories (transferts exclus par défaut)."],
  ['F6', 'financier', 'Taux de recouvrement des créances', "Part des créances échues en début de période encaissée pendant la période.", "Créances échues encaissées pendant la période ÷ créances échues à recouvrer au début × 100", '%', 'hausse_favorable', 'points', 'Recettes dues et encaissements', "Encaissements plafonnés au reste dû d'ouverture : ni double comptage, ni trop-perçu."],
  ['F7', 'financier', 'Dettes échues impayées', "Montant des factures dont l'échéance est dépassée et non réglées à la date de clôture.", 'Σ (facturé − payé) des dettes échues', 'MAD', 'baisse_favorable', 'pourcentage', 'Factures fournisseurs et paiements', 'Ventilation par ancienneté : 0-30, 31-60, 61-90, > 90 jours.'],
  ['F8', 'financier', 'Dépendance à une source de financement', 'Part de la principale source dans les recettes constatées.', 'Recettes de la principale source ÷ recettes totales × 100', '%', 'baisse_favorable', 'points', 'Recettes constatées par catégorie', 'Une forte concentration expose le club à la perte de cette source.'],
  ['S1', 'sportif', 'Points par match', "Moyenne de points obtenus par match joué de l'équipe de référence.", 'Points obtenus ÷ matchs joués', 'points', 'hausse_favorable', 'pourcentage', 'Matchs saisis (score)', 'Barème de points paramétrable dans le club.'],
  ['S2', 'sportif', 'Coût sportif par point', 'Dépenses sportives comptabilisées rapportées aux points obtenus.', 'Dépenses sportives ÷ points obtenus', 'MAD/point', 'baisse_favorable', 'pourcentage', 'Catégories marquées « sport » ; matchs', "Le périmètre des dépenses sportives est défini par le paramétrage des catégories."],
  ['S3', 'sportif', 'Part des jeunes formés (minutes)', "Part des minutes jouées par des joueurs issus de la formation du club.", 'Minutes des joueurs formés ÷ minutes totales × 100', '%', 'hausse_favorable', 'points', 'Feuilles de match complètes', 'Seuls les matchs dont la feuille de minutes est complète sont retenus.'],
  ['S4', 'sportif', "Disponibilité de l'effectif", "Part de l'effectif de référence disponible à la date de clôture.", "(Effectif − indisponibles) ÷ effectif × 100", '%', 'hausse_favorable', 'points', 'Effectif et indisponibilités', "Aucune information médicale n'est exposée par cet indicateur."],
  ['Y1', 'formation', 'Coût de formation par joueur', 'Dépenses de formation rapportées à l\'effectif moyen formé.', 'Dépenses de formation ÷ effectif moyen', 'MAD/joueur', 'neutre', 'pourcentage', 'Catégories marquées « formation » ; effectifs', 'À lire avec la qualité de la formation (présence, promotions).'],
  ['Y2', 'formation', 'Taux de présence aux entraînements', 'Présences constatées rapportées aux présences attendues.', 'Présences ÷ présences attendues × 100', '%', 'hausse_favorable', 'points', 'Feuilles de présence', ''],
  ['Y3', 'formation', 'Taux de promotion', "Joueurs promus en équipe première rapportés à l'effectif de référence.", 'Joueurs promus ÷ effectif de référence × 100', '%', 'hausse_favorable', 'points', 'Mouvements de joueurs ; effectifs', "La définition de l'effectif de référence est choisie et rappelée dans le rapport."],
  ['G1', 'gouvernance', 'Taux de réalisation des actions échues', 'Actions réalisées parmi celles arrivées à échéance.', 'Actions échues réalisées ÷ actions échues × 100', '%', 'hausse_favorable', 'points', 'Registre des actions', 'Les actions abandonnées comptent comme non réalisées.'],
  ['G2', 'gouvernance', 'Respect des échéances', 'Actions réalisées au plus tard à leur échéance.', 'Actions réalisées à temps ÷ actions réalisées × 100', '%', 'hausse_favorable', 'points', 'Registre des actions', ''],
  ['G3', 'gouvernance', 'Taux de transmission des rapports', 'Rapports transmis au plus tard à la date attendue.', 'Rapports transmis à temps ÷ rapports attendus × 100', '%', 'hausse_favorable', 'points', 'Registre des rapports attendus', ''],
  ['G4', 'gouvernance', 'Conformité des achats contrôlés', 'Part des achats contrôlés jugés conformes.', 'Achats conformes ÷ achats contrôlés × 100', '%', 'hausse_favorable', 'points', 'Registre des contrôles', ''],
  ['G5', 'gouvernance', 'Clôture des actions correctives', 'Actions correctives réalisées parmi celles décidées.', 'Actions correctives réalisées ÷ décidées × 100', '%', 'hausse_favorable', 'points', 'Registre des actions', ''],
];

export async function initClub(clubId: number, db: Q) {
  let i = 0;
  for (const [code, name, f] of DEFAULT_REVENUE_CATEGORIES) {
    const flags = f as any;
    await db.query(`INSERT INTO categories(club_id,kind,code,name,is_operating,is_transfer,sort) VALUES ($1,'recette',$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [clubId, code, name, flags.is_operating ?? true, flags.is_transfer ?? false, i++]);
  }
  i = 0;
  for (const [code, name, f] of DEFAULT_EXPENSE_CATEGORIES) {
    const flags = f as any;
    await db.query(`INSERT INTO categories(club_id,kind,code,name,is_personnel,is_sport,is_youth,is_operating,sort) VALUES ($1,'depense',$2,$3,$4,$5,$6,TRUE,$7) ON CONFLICT DO NOTHING`,
      [clubId, code, name, flags.is_personnel ?? false, flags.is_sport ?? false, flags.is_youth ?? false, i++]);
  }
  for (const d of DEFAULT_DEPARTMENTS) await db.query('INSERT INTO departments(club_id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [clubId, d]);
  for (const k of KPI_LIBRARY) {
    await db.query(`INSERT INTO kpi_definitions(club_id,code,family,name,definition,formula,unit,direction,variance_mode,source,interpretation,responsible)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
      [clubId, k[0], k[1], k[2], k[3], k[4], k[5], k[6], k[7], k[8], k[9], k[1] === 'financier' ? 'Responsable financier' : k[1] === 'sportif' ? 'Responsable sportif' : k[1] === 'formation' ? 'Responsable de la formation' : 'Directeur général']);
  }
  await db.query(`INSERT INTO teams(club_id,name,is_first_team) VALUES ($1,'Équipe première',TRUE) ON CONFLICT DO NOTHING`, [clubId]);
  // management des risques : catégories, seuils, bibliothèque de KRI (si le schéma est déjà à jour ; sinon installé à la première utilisation)
  if ((await db.query(`SELECT to_regclass('risk_settings') t`)).rows[0]?.t) await ensureRiskSetup(clubId, db);
}
