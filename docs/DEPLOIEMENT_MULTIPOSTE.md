# Utiliser l'application sur plusieurs ordinateurs

Date : 20/10/2026.

## 1. Situation actuelle

L'application existe en deux versions, à partir du même code.

| | Version autonome (fichier `club-cdg-autonome.html`) | Version serveur (dossier du projet) |
|---|---|---|
| Où sont les données | Dans le navigateur de l'ordinateur qui ouvre le fichier (base PostgreSQL intégrée, conservée par le navigateur) | Dans une base PostgreSQL centrale, sur un serveur |
| Plusieurs ordinateurs | Non : chaque ordinateur a sa propre copie, sans lien avec les autres | Oui : tous les utilisateurs travaillent sur la même base |
| Comptes et rôles | Oui, mais seulement sur cet ordinateur | Oui, contrôlés par le serveur à chaque requête |
| Sauvegarde | Manuelle (menu Sauvegarde locale) | Automatique chaque nuit (`scripts/backup.sh`), avec vérification |

Les données de la version autonome restent dans **un seul navigateur, sur un seul ordinateur**. Ouvrir le même fichier sur l'ordinateur du secrétariat crée une autre base, vide, qui ne communique pas avec la vôtre. S'échanger des fichiers de sauvegarde ne règle pas le problème : la dernière copie restaurée remplace les saisies faites ailleurs.

Pour que chacun voie les mêmes données à jour, il faut une **base centrale** : c'est la version serveur, déjà présente dans le projet (Node.js + PostgreSQL, mêmes écrans, mêmes règles).

## 2. Solution recommandée

Héberger la version serveur sur un **serveur privé virtuel (VPS)**, accessible en HTTPS à une adresse du type `https://gestion.najahsouss.ma`. Chaque utilisateur ouvre cette adresse dans son navigateur, depuis n'importe quel ordinateur, avec son propre compte.

- **Une seule base de données**, sur le serveur : budget, recettes, dépenses, trésorerie, effectif, matchs, statistiques, comptes rendus, rapports et pièces jointes.
- **Une saisie est visible immédiatement** par les autres utilisateurs. Il n'y a aucun fichier à transférer.
- **Droits vérifiés par le serveur** pour chaque rôle : administrateur, président / comité directeur, directeur général, responsable financier, responsable sportif, responsable de la formation, secrétaire du club / responsable administratif, auditeur. Les informations médicales sont réservées aux rôles habilités.
- **Sauvegarde automatique** quotidienne de la base et des pièces jointes, avec empreintes SHA-256, et restauration testée.

Autres possibilités, moins adaptées :
- **Un ordinateur du club servant de serveur** : pas de coût d'hébergement, mais cet ordinateur doit rester allumé. L'accès depuis l'extérieur du club est compliqué et peu sûr, et la sauvegarde hors site doit être organisée à part.
- **Une plateforme gérée (PaaS, par exemple Render)** : moins d'administration système, mais un coût mensuel plus élevé, et le stockage des pièces jointes est à prévoir.

## 3. Coûts indicatifs

Les prix changent souvent : vérifiez-les le jour de la commande. Ils sont indiqués hors TVA.

| Poste | Ordre de grandeur |
|---|---|
| VPS (2 vCPU, 4 Go de RAM, 40 Go de disque environ) chez un hébergeur européen | Environ 5 à 20 € par mois selon l'offre. OVHcloud VPS-1 : environ 4 à 5 $ par mois. Hetzner a augmenté ses prix en 2026 (CX23 à 5,49 €, CPX22 à 19,49 € par mois). |
| Plateforme gérée (alternative) | Render : environ 7 $ par mois pour l'application et 6 $ par mois pour la plus petite base PostgreSQL. |
| Nom de domaine (par exemple `.ma` ou `.com`) | Quelques dizaines de dirhams à environ 15 € par an |
| Certificat HTTPS | Gratuit (Let's Encrypt, via Caddy) |
| Copie des sauvegardes hors du serveur | Gratuit à quelques euros par mois |
| Maintenance | Environ 1 à 2 heures par mois : mises à jour de sécurité du serveur, contrôle des sauvegardes, mises à jour de l'application. Elle peut être confiée à un prestataire. |

Sources : [Hetzner — hausses de prix 2026](https://www.vincentschmalbach.com/hetzner-cheap-cloud-unavailable-price-increases/), [OVHcloud VPS-1](https://www.whtop.com/amp/plans/ovhcloud.com/137097), [Render — tarifs 2026](https://temps.sh/blog/render-pricing-2026).

## 4. Étapes de mise en place

1. **Choisir l'hébergeur et le nom de domaine.** Un serveur situé en Europe est un choix courant. La loi 09-08 et l'avis de la CNDP s'appliquent aux données personnelles : faites-le valider par le club.
2. **Installer le serveur** (voir le README, « Déploiement ») : `docker compose up -d --build`, puis Caddy en frontal pour le HTTPS, et `COOKIE_SECURE=true`.
3. **Transférer les données de la version autonome** :
   1. Sur l'ordinateur qui contient les données, ouvrez `club-cdg-autonome.html`, puis menu **Sauvegarde locale > Télécharger la sauvegarde**. Vous obtenez un fichier `club-cdg-sauvegarde-….tar.gz`.
   2. Copiez ce fichier sur le serveur, puis lancez :
      `docker compose exec app npx tsx scripts/import-autonome.ts /chemin/club-cdg-sauvegarde-….tar.gz`
   3. L'outil fonctionne ainsi :
      - il ouvre la sauvegarde sans la modifier ;
      - il met son schéma au niveau du serveur ;
      - il copie toutes les tables avec les mêmes identifiants (historique, journal d'audit et corbeille compris) ;
      - il écrit les pièces jointes et contrôle leur empreinte ;
      - il compare chaque table à la source (nombre de lignes et contenu) ;
      - il écrit un rapport.

      En cas d'écart, rien n'est enregistré. Il refuse aussi d'écrire dans une base qui contient déjà des données. Le club de démonstration (fictif) n'est pas transféré, sauf avec l'option `--avec-demo`.
   4. Les comptes et mots de passe existants fonctionnent sur le serveur.
4. **Vérifier** avant d'arrêter la version autonome :
   - le rapport indique « identique » pour chaque table ;
   - connectez-vous depuis deux ordinateurs ;
   - faites une saisie sur l'un et vérifiez qu'elle apparaît sur l'autre ;
   - vérifiez les droits du secrétariat ;
   - ouvrez une pièce jointe.
5. **Activer la sauvegarde automatique** (cron à 2 h), faire un essai de restauration sur une base de test, et copier régulièrement les sauvegardes hors du serveur.
6. **Créer les comptes** des autres utilisateurs (menu Utilisateurs), avec le rôle adapté.
7. **Arrêter les saisies** dans la version autonome. Gardez le fichier et sa dernière sauvegarde comme archive.

Tant que les étapes 4 et 5 n'ont pas été faites sur votre serveur, avec vos données réelles, la migration n'est pas terminée.

## 5. Ce qui a été vérifié dans cette version (environnement de test, données fictives)

- **Points :**
  - 2 victoires donnent 6 points, et un nul ajouté donne 7 points ;
  - les points sont recalculés quand un match est ajouté, modifié ou supprimé ;
  - un doublon de match est refusé.

  Tests automatiques et test dans le navigateur.
- **Transfert :** une sauvegarde téléchargée depuis une **ancienne** version autonome a été transférée vers PostgreSQL. Elle contenait un club, deux comptes, des matchs, des dépenses et une pièce jointe PDF, ainsi qu'un barème erroné « victoire = 1 point ». Résultat :
  - les 12 tables sont identiques à la source ;
  - la pièce jointe est vérifiée ;
  - le barème a été corrigé et l'ancienne valeur tracée dans le journal d'audit.
- **Accès multi-utilisateurs** (trois sessions de navigateur distinctes) :
  - un match saisi par un utilisateur apparaît chez l'autre (7 points) ;
  - une dépense saisie sur un poste apparaît immédiatement pour le secrétariat ;
  - le secrétariat ne peut ni créer de dépense ou de match, ni consulter les données médicales (refus 403).
- **Sauvegarde et restauration** du serveur : `backup.sh` puis `restore.sh` vers une autre base donnent des comptes identiques et des pièces jointes restaurées.

Le fichier Docker n'a pas pu être exécuté ici (pas de Docker dans l'environnement de test). L'installation « Node + PostgreSQL » (option B du README) est celle qui a été testée.
