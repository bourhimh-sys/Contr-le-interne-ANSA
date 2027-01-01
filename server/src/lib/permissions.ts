// Matrice rôles -> permissions. Vérifiée côté serveur sur chaque route.
export type Role = 'admin' | 'president' | 'dg' | 'finance' | 'sport' | 'formation' | 'administratif' | 'auditeur' | 'stagiaire' | 'responsable_ecole' | 'tresorier' | 'educateur' | 'equipements' | 'responsable_store' | 'magasinier' | 'vendeur';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrateur',
  president: 'Président / membre du comité directeur',
  dg: 'Directeur général',
  finance: 'Responsable financier',
  sport: 'Responsable sportif',
  formation: 'Responsable de la formation',
  administratif: 'Secrétaire du club / responsable administratif',
  auditeur: 'Auditeur (lecture seule)',
  stagiaire: 'Stagiaire (consultation, droits ajustables)',
  responsable_ecole: 'Responsable de l’école de loisirs',
  tresorier: 'Trésorier (école de loisirs et Store)',
  educateur: 'Éducateur (école de loisirs)',
  equipements: 'Responsable des équipements',
  responsable_store: 'Responsable du Store',
  magasinier: 'Magasinier (Store)',
  vendeur: 'Vendeur (Store)',
};

export const PERMISSIONS = [
  'dashboard.read',
  'finance.read', 'finance.write', 'finance.validate', 'validated.edit',
  'budget.write', 'budget.approve',
  'treasury.write',
  'contracts.read', 'contracts.write',
  'kpi.read', 'kpi.target.propose', 'kpi.target.approve', 'kpi.review',
  'alerts.read', 'alerts.manage', 'alerts.rules',
  'sport.read', 'sport.write', 'medical.read',
  'youth.read', 'youth.write',
  'governance.read', 'governance.write',
  'reports.read', 'reports.generate', 'reports.validate',
  'archives.read', 'archives.import', 'archives.edit', 'archives.export', 'archives.confidential',
  'import.run',
  'period.manage',
  'settings.manage', 'users.manage', 'audit.read',
  // École de loisirs
  'school.read',          // enfants (nom, catégorie, statut), présences, évaluations
  'school.families',      // coordonnées des familles, dossiers et documents (hors données médicales)
  'school.write',         // inscriptions, familles, documents
  'school.finance.read',  // échéancier, paiements, impayés, tableau financier de l'école
  'school.finance',       // facturer, encaisser, éditer les reçus, préparer les rappels
  'school.validate',      // valider les remises et les rappels aux parents
  'school.stock',         // équipements et stock
  // Store & gestion du stock
  'store.read',           // catalogue, prix de vente et quantités disponibles (sans les coûts)
  'store.sell',           // enregistrer les ventes et les commandes clients, encaisser, éditer les tickets
  'store.stock',          // entrées et sorties autorisées, réception des produits, comptages d'inventaire
  'store.manage',         // produits, seuils, clients, retours et échanges, remises au-delà du plafond, ventes à crédit
  'store.purchase',       // fournisseurs, commandes fournisseurs, achats directs, factures
  'store.validate',       // valider les commandes fournisseurs et les inventaires, annuler une vente ou une réception
  'store.finance.read',   // coûts, marges, valeur du stock, rentabilité, rapprochement financier
  'store.pay',            // enregistrer les paiements aux fournisseurs
  'store.equip',          // remettre et reprendre les équipements des joueurs, du staff et des équipes
  // Management des risques
  'risk.read',            // tableau de bord, cartographie, registre, KRI, incidents
  'risk.write',           // créer et évaluer les risques, actions de traitement, mesures KRI, incidents
  'risk.validate',        // transformer ou rejeter une alerte, archiver, clôturer un risque
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const READ_ALL: Permission[] = ['dashboard.read', 'finance.read', 'contracts.read', 'kpi.read', 'alerts.read', 'sport.read', 'youth.read', 'governance.read', 'reports.read'];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  admin: [...PERMISSIONS],
  president: [...READ_ALL, 'school.read', 'school.families', 'school.finance.read', 'school.validate', 'archives.read', 'archives.edit', 'archives.export', 'archives.confidential', 'budget.approve', 'kpi.target.approve', 'kpi.review', 'alerts.manage', 'governance.write', 'reports.validate', 'reports.generate', 'audit.read', 'risk.read', 'risk.write', 'risk.validate', 'store.read', 'store.finance.read', 'store.validate'],
  dg: [...READ_ALL, 'school.read', 'school.families', 'school.finance.read', 'school.validate', 'archives.read', 'archives.import', 'archives.edit', 'archives.export', 'archives.confidential', 'budget.approve', 'kpi.target.propose', 'kpi.target.approve', 'kpi.review', 'alerts.manage', 'alerts.rules', 'governance.write', 'reports.generate', 'reports.validate', 'finance.validate', 'audit.read', 'risk.read', 'risk.write', 'risk.validate', 'store.read', 'store.finance.read', 'store.validate'],
  finance: [...READ_ALL, 'school.read', 'school.families', 'school.finance.read', 'school.finance', 'archives.read', 'archives.export', 'finance.write', 'finance.validate', 'budget.write', 'treasury.write', 'contracts.write', 'kpi.target.propose', 'kpi.review', 'alerts.manage', 'alerts.rules', 'reports.generate', 'import.run', 'period.manage', 'risk.read', 'risk.write', 'store.read', 'store.finance.read', 'store.pay'],
  sport: ['archives.read', 'dashboard.read', 'kpi.read', 'alerts.read', 'sport.read', 'sport.write', 'medical.read', 'youth.read', 'governance.read', 'reports.read', 'contracts.read', 'risk.read', 'risk.write'],
  formation: ['archives.read', 'dashboard.read', 'kpi.read', 'alerts.read', 'sport.read', 'youth.read', 'youth.write', 'governance.read', 'reports.read', 'risk.read', 'risk.write'],
  administratif: ['school.read', 'school.families', 'school.write', 'school.finance.read', 'school.finance', 'archives.read', 'archives.import', 'archives.edit', 'archives.export', 'dashboard.read', 'finance.read', 'contracts.read', 'contracts.write', 'kpi.read', 'alerts.read', 'governance.read', 'governance.write', 'reports.read', 'risk.read', 'risk.write'],
  auditeur: [...READ_ALL, 'school.read', 'school.finance.read', 'archives.read', 'archives.export', 'audit.read', 'risk.read', 'store.read', 'store.finance.read'],
  // Stagiaire : consultation des modules d'activité, sans finances, données médicales ni archives confidentielles ; droits ajustables par utilisateur
  stagiaire: ['dashboard.read', 'kpi.read', 'sport.read', 'youth.read', 'governance.read', 'reports.read', 'archives.read'],
  responsable_ecole: ['dashboard.read', 'kpi.read', 'reports.read', 'sport.read', 'youth.read', 'youth.write', 'medical.read', 'archives.read', 'school.read', 'school.families', 'school.write', 'school.finance.read', 'school.finance', 'school.validate', 'school.stock'],
  tresorier: ['dashboard.read', 'finance.read', 'school.read', 'school.families', 'school.finance.read', 'school.finance', 'store.read', 'store.finance.read', 'store.pay'],
  educateur: ['dashboard.read', 'youth.read', 'youth.write', 'school.read'],
  equipements: ['dashboard.read', 'school.read', 'school.stock', 'store.read', 'store.equip'],
  // Store : accès au seul module Store (ni tableau de bord, ni finances du club)
  responsable_store: ['store.read', 'store.sell', 'store.stock', 'store.manage', 'store.purchase', 'store.validate', 'store.finance.read', 'store.equip'],
  magasinier: ['store.read', 'store.stock', 'store.equip'],
  vendeur: ['store.read', 'store.sell'],
};

/** Droits qu'un administrateur ne peut pas attribuer individuellement à un autre rôle que « admin ». */
export const ADMIN_ONLY: Permission[] = ['users.manage', 'settings.manage'];
/** Droits effectifs : ceux du rôle, ou la liste personnalisée de l'utilisateur (sans les droits réservés à l'administrateur). */
export function effectivePermissions(role: Role, custom?: string[] | null): Permission[] {
  if (role === 'admin' || !custom) return [...(ROLE_PERMISSIONS[role] ?? [])];
  return custom.filter((p): p is Permission => (PERMISSIONS as readonly string[]).includes(p) && !ADMIN_ONLY.includes(p as Permission));
}

export function can(role: Role, p: Permission) {
  return ROLE_PERMISSIONS[role]?.includes(p) ?? false;
}

// Niveaux de confidentialité des archives : rôles autorisés par niveau (en plus de la permission archives.read)
export const CONFIDENTIALITY_LABELS = { interne: 'Interne (tous les rôles habilités aux archives)', comite: 'Comité directeur et direction', restreint: 'Restreint (présidence, direction générale)', confidentiel: 'Confidentiel' } as const;
export type Confidentiality = keyof typeof CONFIDENTIALITY_LABELS;
export const CONFIDENTIALITY_ROLES: Record<Confidentiality, Role[]> = {
  interne: ['admin', 'president', 'dg', 'finance', 'sport', 'formation', 'administratif', 'auditeur', 'stagiaire', 'responsable_ecole'],
  comite: ['admin', 'president', 'dg', 'finance', 'administratif', 'auditeur'],
  restreint: ['admin', 'president', 'dg'],
  confidentiel: ['admin', 'president', 'dg'],   // et permission archives.confidential
};
export function levelsFor(role: Role, perms?: readonly string[]): Confidentiality[] {
  const conf = perms ? perms.includes('archives.confidential') : can(role, 'archives.confidential');
  return (Object.keys(CONFIDENTIALITY_ROLES) as Confidentiality[]).filter((l) => CONFIDENTIALITY_ROLES[l].includes(role) && (l !== 'confidentiel' || conf));
}
