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
Store & gestion du stock (18 écrans) · Performance sportive · Formation des jeunes · Gouvernance · Paramètres · Utilisateurs · Journal d'audit · Mon compte.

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
| Responsable du Store | Module Store seul : produits, stock, achats, ventes, retours, rapports ; valide ce qu'il n'a pas préparé lui-même |
| Magasinier (Store) | Module Store seul : consultation du stock, entrées et sorties motivées, réceptions, comptages, remise des équipements ; ne voit aucun coût |
| Vendeur (Store) | Module Store seul : catalogue, ventes, commandes clients, tickets ; ne voit aucun coût |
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

### Contrôle des dépenses
`expense-control.ts` porte la règle unique : `assertPayable` est appelée avant tout paiement (Finances et Store), `validateExpense` par toute validation. Réglages dans `expense_rules` (migration 019) ; sans réglage, toute dépense est à valider. Seuls les paiements repris d'anciennes commandes y échappent.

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

### Store et gestion du stock (migration 013)

**Réutilisé, sans double saisie** : `third_parties` (fournisseurs), `revenues` / `revenue_receipts` (ventes, retours, encaissements), `expenses` / `expense_payments` (achats, paiements),
`bank_accounts` (caisse et banque), `attachments` (photos, factures), `alerts`, `audit_log`, utilisateurs, permissions, KPI et états PDF. Les 28 tables nouvelles portent le préfixe `store_`.

| Fichier (`server/src/lib/`) | Rôle |
|---|---|
| `store-core.ts` | Calculs purs : CMP, FIFO, répartitions exactes, marges, seuils |
| `store.ts` | Mouvements de stock, verrous, numérotation, séparation des responsabilités, écritures financières |
| `store-sales.ts`, `store-purchases.ts`, `store-inventories.ts`, `store-catalog.ts` | Opérations métier |
| `store-stats.ts`, `store-kpis.ts` | Définition unique du chiffre d'affaires, du coût et de la marge |
| `store-views.ts`, `store-alerts.ts`, `store-reports.ts`, `store-docs.ts` | Lecture, alertes, 11 rapports PDF / Excel, ticket de caisse |

Routes : `/api/store/…` (`routes/store.ts`, `store-sales.ts`, `store-purchases.ts`). Interface : `client/src/pages/Store.tsx` et `client/src/pages/store/`.

**Stock.** `store_moves` est un registre valorisé, une ligne par variante et par mouvement (stock avant, stock après, motif, document, auteur). La base refuse elle-même :
une quantité changée sans mouvement (contrôle à la validation de la transaction), une ligne du registre modifiée ou supprimée, une sortie au-delà du stock qui n'est pas « forcée » et justifiée.
Aucun stock ne devient négatif. Un réglage (`allow_forced_exit`, désactivé par défaut) permet à l'administrateur de forcer une vente, avec 10 caractères de justification au minimum.

**Transactions et ventes simultanées.** Chaque opération est une transaction unique : pièce, mouvements, recette ou dépense, audit ; tout est enregistré ou rien. Les écritures du Store d'un club passent l'une après l'autre
(verrou sur `store_settings`, puis sur les variantes dans l'ordre des identifiants). Une clé de demande évite qu'un double clic enregistre deux ventes.

**Valorisation.** CMP ou FIFO au choix. Transport et autres coûts d'une commande sont répartis sur les articles et entrent dans leur coût. Une vente garde le coût du jour de la vente ; un changement de méthode ne vaut que pour l'avenir.

| Indicateur | Formule |
|---|---|
| Chiffre d'affaires net | Ventes brutes − remises − retours et remboursements |
| Coût des marchandises vendues | Σ quantités vendues × coût unitaire applicable − coût des produits repris |
| Marge brute | Chiffre d'affaires net − coût des marchandises vendues |
| Taux de marge / taux de marque | Marge ÷ coût / marge ÷ chiffre d'affaires net |
| Résultat commercial | Marge brute − pertes − dons et échantillons ± écarts d'inventaire ± écarts entre factures et réceptions |
| Résultat réel du Store | Résultat commercial − autres dépenses du département du Store |

**Écritures dans la comptabilité du club** (`data_origin = 'store'`, non modifiables depuis Finances ni depuis la corbeille) :

| Opération du Store | Écriture |
|---|---|
| Vente | Recette `STO-VTE-…` (catégorie « Merchandising ») et un encaissement par mode de paiement, sur son compte |
| Retour, échange | Recette négative `STO-RET-…` ; remboursement = encaissement négatif ; avoir utilisé = compensation sans mouvement d'argent |
| Vente annulée | Recette annulée, stock rétabli par un mouvement inverse |
| Commande passée au fournisseur | Dépense engagée `STO-CDF-…` (catégorie « Achats de marchandises (Store) ») |
| Facture, paiement | Dépense comptabilisée, puis paiement sur le compte choisi |

La valeur du stock est suivie à part (tableau de bord, rapports, état financier) : un achat est une dépense du club à la facture, mais un coût du Store seulement à la vente.
Le **rapprochement** compare ventes et recettes, règlements et encaissements, factures et dépenses, stock et registre.

**Séparation des responsabilités** (active par défaut) : on ne valide pas sa propre commande, son propre achat direct ni son propre inventaire ; on n'annule pas et on ne rembourse pas sa propre vente.
L'administrateur peut passer outre avec une justification, conservée dans l'opération et dans le journal d'audit.

### Équipements et dotations (migration 014)

> Les trois « destinations » de cette version sont devenues **quatre espaces de stock** avec la migration 015 (section suivante), qui fait foi pour le stock et les centres de coût.

Une commande fournisseur peut servir trois **destinations**. La destination est portée par la fiche produit et figée dès le premier document.

| Destination | Dépense du club | Stock | Usage |
|---|---|---|---|
| Vente au Store | « Achats de marchandises (Store) », service du Store | `store_moves` | Ventes, marge et résultat du Store |
| Équipes et staff | « Équipements et matériel sportif » (modifiable dans les paramètres) | `store_moves`, hors valeur et résultat du Store | Dotations (`store_issues`) |
| École de loisirs | « École – Matériel et équipements », service de l'école | `school_stock_moves` du module École, aucun second stock | Remise aux enfants dans le module École |

- **Montants** (`orderTotals`) : prix et frais hors taxes si la commande porte un taux de TVA ; TVA = total HT × taux. Frais et TVA sont répartis au prorata de la valeur des articles et entrent dans leur coût (TTC). Un article offert a un prix et un coût nuls.
- **Une dépense par destination** : `store_order_commitments` (engagement à facturer) et `store_invoice_parts` (part de chaque facture). Par défaut, une facture se répartit selon ce qui reste à facturer.
- **Versement unique** : un virement réparti entre plusieurs dépenses crée plusieurs `expense_payments` de même `group_id`. La trésorerie et le rapprochement bancaire le voient comme une seule opération ; il s'annule en entier, depuis la commande.
- **Échéancier** (`store_po_terms`, `scheduleOf`) : les versements soldent les échéances dans l'ordre ; une échéance est due à la commande, à la livraison complète ou à sa date.
- **Délai par ligne** : le retard d'une commande se juge sur ses articles non reçus.
- **Répartition des tailles** : possible jusqu'à la livraison, sans changer le nombre de pièces ni le montant de chaque modèle.
- **Dotations** : sortie de stock au coût (`dotation`) ; retour `réutilisable` en stock, `hors d'usage` ou `perdu` seulement tracé. Aucun effet sur le résultat du Store. Droit `store.equip`.

### Quatre espaces de stock (migration 015)

| Espace (`store_variants.space`) | Dépense du club | Centre de coût (service) | Sorties |
|---|---|---|---|
| `premiere` Première équipe | Équipements et matériel sportif | Équipe première | Distributions, transferts |
| `ecole` École de loisir | École – Matériel et équipements | École de loisirs | Distributions aux participants, transferts |
| `jeunes` Catégories de jeunes | Équipements et matériel sportif | Formation | Distributions, transferts |
| `store` Store des fans | Achats de marchandises (Store) | Store officiel | Ventes, transferts |

- **Un produit, plusieurs espaces.** `store_products` garde une fiche et un identifiant uniques. Chaque taille / couleur a une ligne de stock par espace, avec ses mouvements, sa valeur, ses seuils et ses inventaires. Le stock du club est leur somme. L'espace d'une ligne ne change jamais (déclencheur).
- **Transferts** (`store_transfers`, `store-transfers.ts`) : la demande ne bouge rien ; la validation crée une sortie et une entrée liées, de même quantité et de même valeur. La base refuse un transfert déséquilibré. Jamais de dépassement. Aucune écriture comptable : la dépense d'origine n'est comptée qu'une fois.
- **Distributions** (`store_issues`) : un seul espace par distribution ; joueur, staff, équipe, catégorie ou participant de l'école ; accusé de réception avec signature facultative. Ni vente, ni recette, ni nouvelle dépense.
- **École** : un article relié au catalogue (`school_items.variant_id`) a son stock dans le registre commun, lu par `school_item_stock()`. Une remise faite depuis le Store ou depuis l'École est la même opération (`chargeForIssue` applique la règle « une tenue par enfant »). Un article ancien se relie à sa première opération ou en un clic ; son stock entre par un mouvement d'ouverture.
- **Vue par espace** : `store-spaces.ts` (`/api/store/spaces`). Attribuées = distribuées et non rendues + restantes. Les transferts sont exclus des entrées et sorties du club entier.
- **Commandes annulées** (`store-orders-delete.ts`) : suppression réservée au statut « Annulée » et au droit `store.validate`, par la corbeille du club, restaurable par l'administrateur. Une réception, une facture ou une dépense liée bloque la suppression ; la commande s'archive (`archived_at`).
- **Lignes de commande** : montant = quantité × prix − remise (`lineNet`). Des réceptions partielles successives retombent exactement sur le montant de la ligne.
- **Renommage** : `store_product_names` garde les anciens noms et références, pris en compte par la recherche.

### Tailles libres, anciennes commandes et stock initial (migration 016)

- **Tailles** (`store-sizes.ts`) : liste du club, sans limite, classée par famille libre et ordonnée. `store_category_sizes` associe des tailles à une catégorie pour les proposer en premier ; ce n'est jamais une interdiction. Une taille est un identifiant : la renommer ou la désactiver ne touche aucun mouvement. Une taille utilisée ne se supprime pas.
- **Anciennes commandes** (`store-history.ts`) : commandes fournisseurs ordinaires, `origin = 'historique'`, numérotées `CDH-…`, complétées par `store_po_history`. Brouillon → à valider → validée. `validateHistoric` déroule en une transaction, aux dates réelles : commande, réception des quantités reçues, facture, paiement. Un mois clôturé refuse l'ensemble.
- **Stock initial** (`store-initial.ts`) : inventaire de nature `initial`, numéroté `STI-…`, avec une date de référence. Écart = compté − quantité connue du registre à cette date. Écart positif : mouvement `ouverture` ; négatif : `sortie_anterieure`, sans effet sur les pertes ni sur le résultat.
- **Pas de double comptage du stock** : `countedSince` cherche un comptage validé à la date de réception ou après. S'il existe, la réception historique est enregistrée sans mouvement (`counted_ref`). L'ordre de saisie des anciennes commandes et du comptage n'a donc pas d'importance.
- **Pas de double comptage des dépenses** : `finance` vaut `creer`, `existante` (rattachée à une dépense déjà saisie) ou `aucune`. Une dépense semblable (même tiers, même montant, 92 jours) est signalée avant toute création. Un paiement antérieur à l'ouverture du compte solde la dépense sans modifier la trésorerie.
- **Import Excel** (`store-import.ts`) : modèle, lecture, contrôle refait à chaque consultation, puis création de brouillons seulement. Doublons : numéro d'origine, facture, ou contenu identique lorsque les références manquent.
- **Correction** : annuler la réception ou la facture (contre-mouvement tracé), puis ressaisir. Aucun mouvement n'est modifié.

### Store : rubriques quotidiennes

- **Cinq rubriques quotidiennes** (`client/src/pages/store/simple/`) : tableau de bord, stock, approvisionnements, ventes, distributions. Tous les autres écrans (`OLD_TABS`) sont au menu, sous « Store : gestion complète ».
- **Saisie multiple commune** (`simple/Items.tsx`) : `useProducts` (articles proposés), `useItems` (lignes, contrôles, totaux), `Operation` (cadre du formulaire). Une opération = une requête = une transaction.
- **Produit créé dans un approvisionnement** : la ligne porte `new_product` ; les lignes du même nom forment un seul produit, créé dans la même transaction.
- **Bons de commande** (`simple/Bon.tsx`, `/store/simple/bons`) : la grille du fournisseur devient une commande du moteur (préparée, validée, passée) dans une seule transaction. `deliver` enchaîne réception et entrée en stock ; `sizes` répartit les tailles à total constant.
- **Effacement définitif** (`store-purge.ts`, migration 018) : opérations déjà annulées, administrateur seul. Les protections du registre ne s'ouvrent que pour cette transaction. Mouvements retirés seulement s'ils s'annulent en quantité et en valeur sans rendre un stock passé négatif.
- **Distributions** (`/store/simple/distributions`, migration 017) : motif, responsable, statut. Annuler remet les articles en stock à leur coût de sortie ; corriger annule et remplace, avec l'avant et l'après au journal. Refusé après une restitution et pour les participants de l'école, dont la remise porte une échéance.
- **Serveur** : `store-simple.ts` et `/api/store/simple/*`. Aucune table nouvelle, aucun stock parallèle : cette couche enchaîne les fonctions du moteur dans une seule transaction. Un approvisionnement est un achat direct (`store_receptions`, `kind = 'achat_direct'`) créé et validé d'un coup.
- **Validation par une seule personne** : la séparation des responsabilités (`separation_duties`) ne s'applique pas à cette couche (`solo`). Elle reste active dans la gestion complète. Les droits et le journal d'audit s'appliquent toujours.
- **Corriger un approvisionnement** : seules les lignes changées produisent des mouvements (nouvelle entrée, puis reprise de l'ancienne) ; la facture et son paiement sont annulés puis recréés au nouveau montant. Un écart de prix ne porte que sur les unités encore en stock : le coût des ventes passées ne change pas.
- **Corriger une vente** : annulation et nouvelle vente dans la même transaction, liées dans l'historique.
- **Doublons** : nom de produit déjà pris, facture déjà enregistrée, approvisionnement identique le même jour (à confirmer), double clic (`client_ref`).
