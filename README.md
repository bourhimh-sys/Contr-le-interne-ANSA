# Contrôle de gestion et pilotage de la performance — Club de football

Application web de contrôle de gestion pour clubs de football marocains (amateurs, semi-professionnels ou professionnels) :
budget, recettes et créances, dépenses et dettes, trésorerie et rapprochement bancaire, contrats, KPI financiers, sportifs,
de formation et de gouvernance, **Store officiel et gestion du stock**, alertes paramétrables, actions correctives, rapports mensuels (PDF / Excel / CSV) et importation de données.

- Langue : français · Devise : MAD · Dates affichées JJ/MM/AAAA · Fuseau : Africa/Casablanca · Périodicité : mensuelle + cumul de saison
- Documentation : [`docs/GUIDE_UTILISATEUR.md`](docs/GUIDE_UTILISATEUR.md) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (modèle de données, écrans, formules)

## Architecture

| Couche | Choix | Raison |
|---|---|---|
| Interface | React 18 + TypeScript, Vite, Tailwind CSS, Recharts | SPA responsive (ordinateur, tablette, téléphone) |
| API | Node.js 22 + Express 5 + TypeScript (exécuté par `tsx`), validation Zod | Une seule langue (TypeScript) de bout en bout |
| Base | PostgreSQL 16, migrations SQL versionnées | Intégrité (clés étrangères, contraintes), montants en centimes `BIGINT` |
| Sécurité | Sessions serveur (cookie `HttpOnly`, jeton haché SHA-256), mots de passe bcrypt (coût 12), contrôle d'accès par permission sur chaque route, Helmet/CSP, limitation des tentatives de connexion, verrouillage après 5 échecs | |
| Exports | PDFKit (police DejaVu embarquée), ExcelJS, CSV UTF-8 « ; » | Ouverture directe dans Excel en français |

Le serveur sert aussi l'interface compilée : un seul processus à déployer.

```
club-cdg/
├── server/            API, moteur de calcul, migrations, tests
│   ├── src/db/migrations/   001_schema.sql, 002_deferrable_fks.sql
│   ├── src/lib/             kpi-core.ts (formules pures), kpi.ts (agrégats), alerts.ts, permissions.ts…
│   ├── src/routes/          core, finance, pilotage, activites, reports, imports
│   ├── scripts/             migrate, seed-demo (données fictives), create-club
│   └── tests/               kpi-core.test.ts (unitaires), api.test.ts (intégration)
├── client/            Interface React
├── scripts/           backup.sh, restore.sh
├── templates/         Modèles d'import Excel et CSV
├── docs/              Guide utilisateur, architecture
├── Dockerfile, docker-compose.yml, .env.example
```

## Version HTML autonome (un seul fichier, sans installation)

`club-cdg-autonome.html` contient toute l'application : l'interface, l'API et un moteur PostgreSQL compilé pour le navigateur
([PGlite](https://pglite.dev)). Les mêmes migrations, les mêmes requêtes et le même moteur de KPI que la version serveur s'y exécutent.

- **Ouvrir** le fichier dans Chrome, Edge ou Firefox récents (double-clic). Au premier lancement : créer le club, ou charger le club de démonstration fictif.
- **Données** : enregistrées dans le navigateur de cet ordinateur. Après chaque modification, la base complète est enregistrée avant que l'opération ne soit confirmée.
- **Sauvegarde** : menu *Administration → Sauvegarde locale* (téléchargement d'une archive, restauration, effacement). À faire régulièrement : vider les données du navigateur efface la base.
- **Limites** : un seul utilisateur à la fois, sur un seul poste et un seul onglet (un second onglet est bloqué pour éviter que deux copies ne s'écrasent). Les rôles et permissions organisent le travail mais ne protègent pas contre une personne ayant accès à l'ordinateur. Pour un usage partagé par le comité, installer la version serveur ci-dessous.
- **Compilation** : `npm run build:standalone` → `client/dist-standalone/club-cdg-autonome.html` (≈ 15 Mo, dont ≈ 8 Mo pour le moteur PostgreSQL compressé).

## Installation locale

Prérequis : Node.js ≥ 20 (22 recommandé), PostgreSQL ≥ 14 (16 recommandé), `pg_dump`/`pg_restore` pour les sauvegardes.

```bash
# 1. Base de données
sudo -u postgres psql -c "CREATE USER club WITH PASSWORD 'mot-de-passe-fort' CREATEDB;"
sudo -u postgres createdb -O club club_cdg
sudo -u postgres createdb -O club club_cdg_test      # pour les tests (effacée à chaque exécution)

# 2. Dépendances et configuration
npm run install:all
cp .env.example server/.env          # puis renseigner DATABASE_URL et TEST_DATABASE_URL

# 3. Schéma et interface
npm run migrate
npm run build

# 4. Lancement
npm start                            # http://localhost:3000
```

Au premier lancement sur une base vide, l'écran d'accueil propose de **créer le club et son administrateur**
(catégories budgétaires, départements et bibliothèque de KPI sont initialisés puis entièrement modifiables).
Alternative en ligne de commande :

```bash
cd server && ADMIN_PASSWORD='MotDePasseFort2026' npm run create-club -- --name "Mon club" --level amateur --email admin@monclub.ma --admin "Prénom Nom"
```

### Développement

```bash
npm --prefix server run dev      # API avec rechargement (port 3000)
npm --prefix client run dev      # interface Vite (port 5173, proxy /api vers 3000)
```

### Compte de démonstration (données fictives)

```bash
npm run seed            # crée « FC Démonstration (données fictives) » ; --reset pour le recréer
```

Comptes : `admin@demo.club`, `president@demo.club`, `dg@demo.club`, `finance@demo.club`, `sport@demo.club`,
`formation@demo.club`, `administratif@demo.club`, `auditeur@demo.club`, `responsable_store@demo.club`, `magasinier@demo.club`, `vendeur@demo.club` — mot de passe `Demo2026club` (variable `DEMO_PASSWORD`).
Le club de démonstration est un club séparé, marqué `is_demo` : un bandeau le signale dans l'interface et chaque page des rapports porte la mention « DONNÉES FICTIVES ».
Tous les noms, montants, seuils et objectifs qu'il contient sont inventés. **Ne pas lancer le seed sur une base de production** ou supprimer ce club ensuite.

## Tests

```bash
npm test        # 339 tests : formules KPI (cas chiffrés), valeurs manquantes, conventions d'écart,
                # permissions, isolation entre clubs, budget et versions, opérations validées, persistance,
                # alertes, import (doublons/erreurs), clôtures, exports PDF/Excel/CSV, journal d'audit,
                # feuilles de match (texte, colonnes décalées, OCR de scans, noms proches, incohérences, ré-import),
                # archives (décisions/propositions, confidentialité, recherche sourcée, suivi), migrations sans perte,
                # Store : calculs CMP / FIFO, ventes simultanées, droits, retours, inventaires, exports, rapprochement financier,
                # équipements : commande mixte HT / TVA, échéancier, versement réparti, tailles, dotations,
                # quatre espaces de stock : transferts, distributions, suppression des commandes annulées, renommage, centres de coût,
                # tailles libres, anciennes commandes (saisie et Excel), doublons, stock initial,
                # Store au quotidien : entrée, vente, correction, ajustement ; opérations à plusieurs lignes
```

Les tests d'intégration **réinitialisent** la base `TEST_DATABASE_URL` : ne jamais la faire pointer vers la base de production.

## Déploiement

Pour utiliser l'application sur plusieurs ordinateurs avec les mêmes données (base centrale), voir **docs/DEPLOIEMENT_MULTIPOSTE.md** : solution recommandée, coûts, étapes et transfert des données de la version autonome (`npm run import-autonome -- <sauvegarde.tar.gz>` dans `server/`).

### Option A — Docker (serveur VPS)

```bash
echo "POSTGRES_PASSWORD=$(openssl rand -base64 24)" > .env
docker compose up -d --build
docker compose exec app npx tsx scripts/create-club.ts --name "Mon club" --email admin@monclub.ma   # avec ADMIN_PASSWORD dans l'environnement
```

L'application écoute sur `127.0.0.1:3000`. Placer un proxy inverse HTTPS devant, par exemple Caddy :

```
gestion.monclub.ma {
  reverse_proxy 127.0.0.1:3000
}
```

### Option B — Node + PostgreSQL installés sur le serveur

1. Installer Node 22 et PostgreSQL 16, créer la base comme ci-dessus.
2. `npm run install:all && npm run build && npm run migrate`
3. Lancer `npm start` sous un gestionnaire de services (systemd, pm2) avec les variables de `server/.env`.
4. Proxy HTTPS (Nginx/Caddy), puis `COOKIE_SECURE=true` et `TRUST_PROXY=true`.

Les migrations s'appliquent automatiquement au démarrage (table `schema_migrations`).

Guide pas à pas pour DigitalOcean (Droplet + Docker + HTTPS automatique) : **docs/DEPLOIEMENT_DIGITALOCEAN.md**.

## Sauvegarde et restauration

```bash
# Sauvegarde (base au format pg_dump « custom » + archive des pièces justificatives + empreintes SHA-256)
DATABASE_URL=... UPLOAD_DIR=server/storage/uploads BACKUP_DIR=/var/backups/club-cdg ./scripts/backup.sh
# Planification quotidienne (crontab) :
# 0 2 * * * cd /opt/club-cdg && DATABASE_URL=... BACKUP_DIR=/var/backups/club-cdg ./scripts/backup.sh >> /var/log/club-cdg-backup.log 2>&1

# Restauration (remplace les données de la base cible ; confirmation demandée)
DATABASE_URL=... UPLOAD_DIR=server/storage/uploads ./scripts/restore.sh /var/backups/club-cdg/club-cdg-AAAAMMJJ-HHMMSS.dump
```

Procédure recommandée : conserver au moins une copie **hors du serveur** (stockage chiffré), tester une restauration
chaque trimestre sur une base de recette (`DATABASE_URL` pointant vers une autre base), puis redémarrer l'application.
La conservation par défaut est de 30 jours (`RETENTION_DAYS`).

## Sécurité et protection des données

- Contrôle d'accès vérifié côté serveur pour chaque route (`server/src/lib/permissions.ts`) ; isolation stricte des données par club.
- Données financières validées : modification réservée au rôle habilité, motif obligatoire, inscription avant/après au journal d'audit.
- Périodes clôturées : aucune création ni modification ; réouverture par l'administrateur avec motif.
- Notes médicales : visibles uniquement des rôles « Administrateur » et « Responsable sportif », jamais reprises dans les rapports.
- Pièces justificatives : stockées hors du dossier public sous un nom aléatoire, empreinte SHA-256, types de fichiers limités, 10 Mo maximum.
- Aucun secret dans le code : tout passe par les variables d'environnement.
- **Maroc** : les données personnelles (joueurs, staff, tiers) relèvent de la loi 09-08 et du contrôle de la CNDP ; la durée
  de conservation des pièces est paramétrable (Paramètres → Club). Les formalités (déclaration ou autorisation CNDP, information des
  personnes, durées de conservation comptable) doivent être validées par le club avec son conseil ou son expert-comptable :
  l'application fournit les moyens techniques, pas la qualification juridique.

## Import des feuilles de match (PDF texte ou scanné)

Pipeline en 5 étapes (lecture texte/OCR → extraction avec provenance → rapprochement → contrôles → validation par parties) :
voir [`docs/DIAGNOSTIC_IMPORT_FEUILLES.md`](docs/DIAGNOSTIC_IMPORT_FEUILLES.md) (causes des erreurs de l'ancien module, mesures, limites).
L'OCR utilise Tesseract (tesseract.js) avec le modèle français `@tesseract.js-data/fra` installé localement : aucun envoi de document à un service externe.

## Archives et comptes rendus

`server/src/lib/minutes-analysis.ts` (analyse à règles en français, fonctions pures) et `server/src/routes/archives.ts`.
Tables (migration 005) : `meeting_documents`, `meeting_chunks`, `meeting_items`, `meeting_item_history`, `meeting_item_links`,
`meeting_followups`, `document_access_log`, colonne `actions.source_item_id`. Permissions `archives.read/import/edit/export/confidential`
et niveaux de confidentialité appliqués côté serveur à chaque requête, y compris aux réponses de recherche.
L'analyse ne génère aucun texte : elle sélectionne et cite des passages. Un modèle de langage (ex. API Claude) pourrait être branché plus tard
pour des synthèses rédigées — il faudrait alors conserver la même règle de citation des sources et l'étiquetage « à vérifier ».

## Migrations et sauvegardes avant mise à jour

Les migrations 004 et 005 sont additives (aucune suppression ni modification de données) ; `tests/migration.test.ts` le vérifie sur une base
de démonstration et la vérification a été refaite sur une copie de la base existante. **Faites une sauvegarde (`scripts/backup.sh`) avant
de déployer la mise à jour.** La version HTML autonome conserve automatiquement une copie des données avant toute mise à jour du schéma
(téléchargeable dans « Sauvegarde locale »).

## Store et gestion du stock

Menu **Store & gestion du stock** : tableau de bord, catalogue et variantes, stock, entrées et sorties, achats et fournisseurs, ventes (caisse et ticket PDF),
quatre espaces de stock (première équipe, école de loisir, catégories de jeunes, Store des fans), transferts, distributions, commandes clients, clients, retours / échanges / avoirs, inventaires, rentabilité et rapprochement, rapports PDF / Excel, paramètres.
Mode d'emploi : `docs/GUIDE_UTILISATEUR.md` (« Store officiel et gestion du stock ») ; règles de calcul et de contrôle : `docs/ARCHITECTURE.md`.

- **Mise à jour d'une installation existante** : les migrations `013_store.sql`, `014_equipements.sql`, `015_espaces_stock.sql`, `016_tailles_historique.sql`, `017_distributions_multilignes.sql`, `018_effacement_definitif.sql` et `019_controle_depenses.sql` s'appliquent au démarrage ; elles ajoutent des tables et élargissent des contraintes, sans modifier les montants ni l'historique. Faites d'abord une sauvegarde.
- **Mise en service** : le Store reste vide tant qu'un administrateur ne l'a pas mis en service (menu Store). Aucun produit ni chiffre fictif n'est créé.
- Données fictives du Store : uniquement dans le club de démonstration (`npm run seed`).

## Ce qui reste à faire / limites connues

- Store : la TVA est calculée sur les commandes fournisseurs (un seul taux par commande) ; dépenses, stock et ventes restent TTC, sans TVA récupérable ; pas d'acompte sur une commande client ; un retour validé ne s'annule pas ; un écart entre la facture
  et la réception est porté au résultat sans réévaluer le stock ; les avoirs n'expirent pas ; pas de clôture de caisse journalière ni d'import Excel des produits.
  Les utilisateurs dont les droits ont été personnalisés n'ont pas le Store d'office : cochez les droits voulus dans « Utilisateurs ».

- Feuilles de match : valider le format sur quelques feuilles **réelles** de votre ligue / FRMF ; noms en écriture arabe non lus par l'OCR français ;
  scans flous ou très basse résolution = corrections manuelles plus nombreuses (le document original est affiché à côté).
- Archives : analyse par règles (formulations courantes des procès-verbaux en français) ; documents en arabe non analysés ; rattachement
  des responsables à des comptes utilisateurs non automatique (texte libre).

- Envoi des alertes par courriel ou SMS : non branché (nécessite un service d'envoi et ses identifiants) ; les alertes sont visibles dans l'application et évaluées toutes les 6 heures et à chaque ouverture du tableau de bord.
- Authentification à deux facteurs et réinitialisation du mot de passe par courriel : non incluses (l'administrateur redéfinit le mot de passe).
- Rapprochement bancaire : correspondance un mouvement ↔ une opération de même montant ; les rapprochements groupés (une remise de plusieurs chèques) sont à ajouter.
- Le budget d'une catégorie d'âge n'est affiché que si son département budgétaire lui est propre (pas de répartition arbitraire).
- Le chiffrement au repos de la base et des sauvegardes dépend de l'hébergement (disque chiffré, stockage objet chiffré).
