# Architecture, modèle de données et règles de calcul

## 1. Principes

1. **Noyau financier d'abord** : toutes les opérations financières sont stockées en centimes de dirham (`BIGINT`), sans flottant.
2. **Cycle de vie distinct** : prévu → dû/facturé → encaissé/payé pour les recettes ; engagé → comptabilisé (facture) → payé pour les dépenses.
3. **Aucune donnée inventée** : une valeur manquante n'est jamais un zéro ; les objectifs et les seuils sont saisis par le club.
4. **Traçabilité** : origine de chaque donnée (`saisie` / `import`), validation, journal d'audit avant/après, périodes clôturées.
5. **Paramétrable** : catégories, départements, saisons, barème de points, modules activés, KPI (libellés, sens, mode d'écart), règles d'alerte.

## 2. Modèle de données (PostgreSQL)

| Domaine | Tables | Points clés |
|---|---|---|
| Organisation | `clubs`, `users`, `sessions`, `seasons`, `periods`, `departments`, `categories`, `third_parties`, `attachments` | `club_id` sur toutes les données : isolation multi-clubs ; `periods` = état mensuel (ouverte / saisie complète / clôturée) |
| Budget | `budgets`, `budget_versions`, `budget_lines` | Versions successives (brouillon → soumis → approuvé → remplacé) avec motif ; lignes par catégorie × département × mois |
| Recettes | `revenues`, `revenue_receipts` | `planned_cents` (prévu), `due_cents` + `due_date` (dû), encaissements multiples (partiels) |
| Dépenses | `expenses`, `expense_payments` | `committed_cents` (engagé), `invoiced_cents` + `invoice_date` (comptabilisé), paiements multiples |
| Trésorerie | `bank_accounts`, `account_restrictions`, `bank_movements` | Solde d'ouverture, montants indisponibles datés, mouvements de relevé rapprochés à un encaissement ou un paiement |
| Engagements | `contracts` | Les montants réglés et restants sont calculés depuis les opérations rattachées (`contract_id`) |
| KPI | `kpi_definitions`, `kpi_targets`, `kpi_reviews` | Objectifs proposés puis approuvés (historique conservé) ; commentaire, action corrective et validation par KPI et par mois |
| Alertes | `alert_rules`, `alerts`, `alert_history` | Règles à seuils définis par le club ; déduplication ; historique de chaque changement |
| Gouvernance | `actions`, `report_obligations`, `purchase_controls` | Actions du comité (dont correctives liées aux alertes), rapports attendus, contrôles d'achats |
| Sport | `teams`, `competitions`, `matches`, `appearances`, `players`, `availability` | Score `NULL` = non joué ; `minutes_complete` = feuille de minutes exhaustive ; note médicale à accès restreint |
| Formation | `youth_categories`, `training_sessions`, `attendances`, `evaluations`, `player_moves` | Présences attendues = joueurs inscrits sur la feuille |
| Reporting / import | `reports`, `import_batches`, `category_mappings`, `audit_log` | Rapport = instantané figé (JSONB) ; lot d'import = lignes analysées + résumé + statut |

Le schéma complet et commenté est dans `server/src/db/migrations/001_schema.sql`.

## 3. Écrans

Tableau de bord · Indicateurs (KPI) · Alertes · Rapports mensuels · Budget (saisie, versions, budget/réalisé) · Recettes et créances ·
Dépenses et dettes · Trésorerie (situation, mouvements, rapprochement, prévisionnel, comptes) · Contrats · Importation ·
Performance sportive · Formation des jeunes · Gouvernance · Paramètres · Utilisateurs · Journal d'audit · Mon compte.

## 4. Rôles

| Rôle | Principales permissions |
|---|---|
| Administrateur | Toutes, dont modification des données validées, réouverture des périodes, utilisateurs, paramètres |
| Président / comité directeur | Lecture complète, approbation des budgets et objectifs, validation des rapports, gouvernance |
| Directeur général | Lecture complète, approbation, validation des opérations, règles d'alerte, gouvernance, rapports |
| Responsable financier | Saisie financière, budget (brouillon/soumission), trésorerie, contrats, imports, proposition d'objectifs, périodes |
| Responsable sportif | Sport (dont notes médicales), lecture des KPI et du tableau de bord |
| Responsable de la formation | Formation, lecture sport et KPI |
| Responsable administratif | Contrats, gouvernance, lecture financière |
| Auditeur | Lecture seule de tous les modules et du journal d'audit (sans données médicales) |

## 5. Règles de calcul

### Conventions générales
- **Période mensuelle** : du 1er au dernier jour du mois sélectionné. **Cumul** : du début de la saison à la fin du mois sélectionné.
- **Date d'arrêté des soldes** (trésorerie, dettes, créances) : fin du mois, sans jamais dépasser la date du jour.
- **Budget de référence** : dernière version **approuvée** de chaque budget de la saison. Sans budget approuvé → « Données manquantes ».
- **Données manquantes** : pour un indicateur de flux, s'il n'existe aucune opération sur la période **et** que la période n'est pas déclarée
  « saisie complète », le résultat est « Données manquantes ». Si des opérations existent mais que la période n'est pas déclarée complète,
  la valeur est calculée et marquée **provisoire** (réserve).
- **Dénominateur nul** → « Non calculable ». Aucun ratio n'est jamais affiché à 0 % faute de données.
- **Arrondi** : ratios calculés en arithmétique entière puis arrondis au centième (demi vers le haut).
- **Écart** = réel − objectif, calculé sur le **cumul**. KPI en % : écart en **points**. KPI en valeur : écart en valeur et en % de l'objectif.
  Le caractère favorable dépend du sens du KPI (hausse ou baisse favorable).
- Numérateur et dénominateur portent toujours sur **la même période et le même périmètre** (y compris le filtre département).

### Indicateurs financiers
| Code | Formule | Précisions |
|---|---|---|
| F1 | Soldes comptables des comptes bancaires + caisse − montants indisponibles en vigueur | Solde comptable = ouverture + encaissements − décaissements enregistrés. Réserves : mouvements non rapprochés, opérations absentes du relevé, écart relevé/comptable, compte sans relevé |
| F2 | Encaissements de la période ÷ recettes budgétées de la période × 100 | |
| F3 | Dépenses comptabilisées (date de facture) ÷ budget de dépenses × 100 | Engagé, comptabilisé et payé affichés séparément |
| F4 | Encaissements − décaissements de la période | |
| F5 | Charges des catégories « personnel » comptabilisées ÷ recettes constatées des catégories « exploitation » × 100 | Périmètre défini par les cases à cocher des catégories ; transferts exclus par défaut |
| F6 | Encaissements de la période sur les créances échues avant le début de période ÷ reste dû de ces créances au début de période × 100 | Encaissements plafonnés au reste dû (pas de double comptage, trop-perçu exclu) ; créances sans échéance exclues et signalées |
| F7 | Σ (facturé − payé) des factures dont l'échéance est antérieure à la date d'arrêté | Nombre de créanciers, ancienneté 0-30 / 31-60 / 61-90 / > 90 jours ; factures sans échéance signalées |
| F8 | Recettes constatées de la principale catégorie ÷ recettes constatées totales × 100 | Ventilation par source |

### Indicateurs sportifs, formation, gouvernance
| Code | Formule |
|---|---|
| S1 | Points ÷ matchs joués (score saisi) de l'équipe de référence ; barème paramétrable |
| S2 | Dépenses comptabilisées des catégories « sport » ÷ points obtenus |
| S3 | Minutes des joueurs « issus de la formation » ÷ minutes totales × 100, sur les seules feuilles de match complètes |
| S4 | (Effectif − joueurs indisponibles à la date d'arrêté) ÷ effectif × 100 |
| Y1 | Dépenses de formation comptabilisées ÷ effectif moyen mensuel des jeunes |
| Y2 | Présences ÷ présences attendues × 100 |
| Y3 | Joueurs promus en équipe première ÷ effectif de référence × 100 (définition choisie : début de période ou moyen ; rappelée dans le rapport) |
| G1 | Actions réalisées parmi les actions arrivées à échéance (les abandonnées comptent comme non réalisées) |
| G2 | Actions réalisées au plus tard à leur échéance ÷ actions réalisées |
| G3 | Rapports transmis au plus tard à la date attendue ÷ rapports attendus |
| G4 | Achats contrôlés conformes ÷ achats contrôlés |
| G5 | Actions correctives réalisées ÷ actions correctives décidées |

### Prévisionnel de trésorerie
Départ = F1 du jour ; + restes à encaisser des **recettes dues** à leur échéance ; − restes à payer des **factures** à leur échéance.
Les créances et dettes déjà échues sont placées en première période et chiffrées à part ; les recettes seulement prévues et les engagements
non facturés sont affichés pour information et n'entrent pas dans le solde projeté.

### Alertes
Évaluées toutes les 6 heures, à l'ouverture du tableau de bord et à la demande. Une règle exigeant un seuil est refusée sans seuil.
Si la donnée surveillée est manquante, aucune alerte n'est émise. Les alertes liées à une opération (créance, dette, action, rapport, contrat)
sont résolues automatiquement quand la condition disparaît ; chaque changement est historisé.

## Modules ajoutés (octobre 2026)

### Importation des feuilles de match
`doctext.ts` (lecture PDF texte / OCR, redressement, lignes et cellules) → `sheet-extract.ts` (extraction avec provenance F<T> = valeur + page + texte source + confiance + méthode)
→ `sheet-draft.ts` (brouillon, rapprochement, contrôles, minutes, corrections) → `routes/matchsheets.ts` (dépôt, brouillon, nouvelle extraction, validation par parties, annulation).
La plateforme (canvas + OCR) est injectée : `platform-node.ts` côté serveur (@napi-rs/canvas, tesseract.js), `client/src/standalone/platform.ts` dans la version autonome (canvas du navigateur, moteur et modèle embarqués).
Tables : `match_sheet_imports` (fichier, empreinte SHA-256, lecture brute, brouillon, contrôles, corrections, parties validées, auteurs et dates), `match_sheet_validations` (valeurs validées et valeurs officielles remplacées), colonnes `import_id` sur matchs, compositions et événements.

### Archives et comptes rendus
`minutes-analysis.ts` (découpage en phrases avec page, métadonnées, décisions / actions / problèmes / risques / propositions, responsables et échéances explicites, montants, suivi, analyse des questions)
→ `routes/archives.ts` (filtre de confidentialité SQL commun à toutes les requêtes, journal d'accès, historique des éléments, liens confirmés, plan d'action, tableau de bord, recherche, export).
Aucune route de ce module n'écrit dans les tables financières.
