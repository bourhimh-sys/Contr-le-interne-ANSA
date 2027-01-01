# Diagnostic et refonte de l'importation des feuilles de match

Date : 18/10/2026. Tous les documents de test sont **fictifs** et ont été générés pour les tests.

## 1. Pourquoi l'ancien module produisait des erreurs

Le module d'origine (`server/src/lib/pdftext.ts` et `matchsheet.ts`, fonction `parseSheet`) a été mesuré sur une feuille au format « tableau ».
C'est la mise en page la plus courante des feuilles de ligue : colonnes N°, Nom, Prénom, Licence, Né le, Entrée, Sortie, plus un tableau des événements.

| Document de test | Joueurs lus | Événements lus |
|---|---|---|
| Tableau texte | 0 / 29 | 0 / 8 |
| Feuille scannée | 0 / 29 (aucun texte) | 0 / 8 |

Causes identifiées :

1. **Lignes de joueurs rejetées.** L'expression utilisée pour reconnaître une ligne de joueur attendait « numéro, nom, licence » dans cet ordre. Toute ligne contenant une date de naissance, une minute d'entrée ou de sortie, ou un numéro placé en fin de ligne était écartée.
2. **Équipes séparées au milieu de la page.** Quand les colonnes ne sont pas centrées, des joueurs étaient attribués à la mauvaise équipe.
3. **Tableau des événements non reconnu.** Seules les sections « Buts / Remplacements / Avertissements » en texte libre étaient lues, pas le tableau Min | Équipe | N° | Joueur | Événement.
4. **Cellules renvoyées à la ligne et colonnes décalées.** Les valeurs étaient attribuées au mauvais champ.
5. **Aucune lecture des PDF scannés** (pas d'OCR).
6. **Date du match non étiquetée.** Elle pouvait être confondue avec une date de naissance.
7. **Enregistrement direct.** Il n'y avait ni brouillon ni validation par parties. Un nouvel import pouvait supprimer puis recréer un match déjà saisi.

Le module n'a donc pas été remplacé à l'aveugle. Les fonctions éprouvées ont été conservées :
- la similarité des noms et des équipes ;
- le calcul des minutes ;
- la mémoire des noms déjà rapprochés.

La lecture et le flux d'enregistrement ont été refaits.

## 2. Nouveau pipeline

| Étape | Fichier | Rôle |
|---|---|---|
| A. Lecture | `server/src/lib/doctext.ts` | Pour chaque page : utilise le texte du PDF s'il est exploitable, sinon l'OCR (Tesseract, modèle français embarqué, hors ligne). Redresse les pages tournées (0/90/180/270°). Signale les pages vides, illisibles ou de faible confiance et les pages manquantes (« Page 1/2 »). Les lignes du document sont reconstituées en cellules. |
| B. Extraction | `server/src/lib/sheet-extract.ts` | Repère les colonnes par leurs en-têtes, même décalées. Rattache chaque valeur à la colonne la plus proche. Lit les deux équipes côte à côte ou l'une après l'autre, le tableau des événements, les sections en texte libre et les colonnes Entrée/Sortie (rapprochées des remplacements). Chaque valeur garde **page, texte source, confiance et méthode**. Une valeur absente reste vide. |
| C. Rapprochement | `server/src/lib/sheet-draft.ts` | Une licence, un nom déjà rapproché ou un nom identique donne une correspondance certaine. Un nom proche est seulement **proposé, à confirmer**. Plusieurs candidats rendent la ligne **ambiguë**. Aucune correspondance laisse la ligne « à rapprocher ». Il n'y a jamais de création ni de fusion automatique. |
| D. Contrôles | `server/src/lib/sheet-draft.ts` | Bloquants : titulaires, numéros en double, remplacements impossibles, joueur absent, buts ≠ score, doublons, date hors saison, document ≠ match choisi. À vérifier : 2 jaunes sans rouge, minutes illisibles, faible confiance OCR. Une contradiction n'est jamais tranchée en silence : elle se corrige, ou s'accepte avec un commentaire nominatif. |
| E. Validation | `server/src/routes/matchsheets.ts`, `client/src/pages/MatchImports.tsx` | Le brouillon s'affiche à côté du PDF original et des données déjà enregistrées. On valide tout ou par parties (match / composition / événements). Les statistiques officielles ne sont écrites qu'à la validation. Le PDF est conservé avec l'auteur, les dates, les corrections et l'historique des validations. Un PDF importé deux fois est refusé sans confirmation. Un ré-import affiche une comparaison avant de remplacer quoi que ce soit, et les anciennes valeurs restent conservées. |

## 3. Résultats mesurés (documents fictifs représentatifs)

Commandes :
- `npx tsx scripts/dev/diagnose.ts v2` : comparaison avec la vérité terrain ;
- `npx tsx scripts/dev/ocr-seeds.ts` : 5 numérisations différentes par cas.

| Document | Champs d'en-tête | Joueurs (bon numéro et statut) | Événements exacts |
|---|---|---|---|
| Tableau texte | 4/4 | 29/29 | 8/8 |
| Colonnes décalées, numéro en fin, cellules collées | 4/4 | 29/29 | 8/8 |
| Anciennes mises en page (2 colonnes, séquentielle) | 4/4 | 28/28 | 8/8 |
| Scan incliné 0,6° (150 dpi), 5 échantillons | 4/4 | 27/29 | 7 à 8 / 8 |
| Scan tourné de 90°, 5 échantillons | 4/4 | 26 à 28 / 29 | 7 à 8 / 8 |
| Scan flou à 120 dpi, 5 échantillons | 4/4 | 22 à 25 / 29 | 5 à 8 / 8 |
| Scan avec zones masquées | 4/4 | joueurs masqués non lus | non lus = vides |

Ce qu'il faut retenir :
- **PDF générés par la ligue (texte)** : lecture complète sur les documents de test.
- **Scans de bonne qualité** : quelques noms mal lus (par exemple « ELAMRANI », « KABBAI »). Ils sont proposés comme rapprochements à confirmer, pas attribués automatiquement. Les minutes illisibles restent vides et sont signalées.
- **Scans flous ou à faible résolution** : la correction manuelle sur l'écran de validation est nécessaire. Le document original est affiché à côté pour cela.
- **Aucun joueur ni événement n'a été inventé** dans les essais, et une minute fausse est absente plutôt que devinée. C'est vérifié par les tests automatiques.

**Limite honnête.** Ces mesures portent sur des feuilles fictives reproduisant les mises en page courantes. Le format exact des feuilles de votre ligue ou de la FRMF doit être vérifié sur quelques documents réels avant usage en production. Si une colonne ou un intitulé n'est pas reconnu, il suffit d'ajouter son libellé au vocabulaire de `sheet-extract.ts`. Les noms écrits uniquement en arabe ne sont pas lus par le modèle OCR français.

## 4. Feuille électronique FRMF (19/10/2026, d'après une vraie feuille fournie par le club)

Sur la vraie feuille FRMF fournie (ANSA – CASS, 10/10/2026, 3 pages), la lecture générique échouait : 0 joueur, arbitre et équipes erronés, score absent.
Cause : ce modèle diffère des mises en page de test. Les équipes sont séparées en deux moitiés par tableau. La colonne « Type » (T/R) indique les titulaires. Les changements sont un tableau à 5 colonnes par équipe. Les buts, cartons, blessés et officiels du match sont des sections distinctes. On trouve aussi du texte en arabe et des pieds de page.

Correctif : une **lecture dédiée au modèle FRMF** (`server/src/lib/frmf-sheet.ts`), reconnue automatiquement (« FRMF — www.frmf.ma | FEUILLE DU MATCH »). Les colonnes sont repérées sur chaque ligne d'en-tête, et chaque mot est rattaché à sa colonne. Ce qu'elle lit :
- l'en-tête (saison, catégorie, date, heure, stade, ville) ;
- la compétition et la journée ;
- les noms complets des clubs, leurs sigles (ANSA, CASS) et le score ;
- les joueurs : numéro, nom, licence, T/R, capitaine, gardien ;
- les officiels d'équipe (entraîneur) ;
- les changements avec minutes ;
- les buts (régulier, penalty, contre son camp) ;
- les avertissements et expulsions (en écartant ceux des officiels d'équipe) ;
- les blessés, à titre d'information ;
- les arbitres et le commissaire.

Résultats sur la vraie feuille :

| Version | Résultat |
|---|---|
| PDF FRMF (texte) | En-tête, équipes, score et officiels exacts ; 40/40 joueurs (numéro, nom, licence, titulaire/remplaçant) ; 12/12 événements (8 changements, 1 but, 3 avertissements). Les données enregistrées après validation ont été contrôlées une à une. |
| Même feuille scannée (copie numérisée, 3 pages) | En-tête, équipes et score exacts ; 40/40 joueurs avec le bon statut ; 38/40 numéros (2 illisibles, signalés) ; 12/12 événements, dont une minute illisible laissée vide et signalée. Durée : environ 25 s dans la version autonome. |

Améliorations de l'OCR apportées à cette occasion :
- **Second passage « texte épars ».** L'analyse de mise en page de Tesseract ignorait des lignes entières des tableaux quadrillés.
- **Corrections OCR par colonne**, toujours signalées :
  - numéros : O→0, l→1… ;
  - licences au format 000000M00 ;
  - T/R ;
  - noms : « lbriz » → « Ibriz », « 1d » → « Id ».
- **Statut T/R illisible** : il est déduit de l'ordre de la liste FRMF (11 titulaires en premier) et signalé. Un désaccord avec une valeur lue est signalé, jamais tranché en silence.
- **Numéro illisible** : il est repris d'un changement ou d'un carton qui nomme clairement le joueur, et signalé.
- **Club reconnu par son sigle** (« ANSA ») comme par son nom complet.
- **Bouton explicite « Créer les N joueurs absents de l'effectif »** pour le premier import. Les imports suivants reconnaissent les joueurs par leur licence.

La vraie feuille n'est **pas** incluse dans le projet (données personnelles). Les tests automatiques utilisent une réplique fictive du même modèle (`sheetFrmf` dans `tests/fixtures/sheets2.ts`), en texte et scannée.

## 5. Tests automatiques

- `server/tests/matchsheet.test.ts` couvre :
  - PDF texte, colonnes décalées et anciennes mises en page ;
  - noms accentués, variantes et noms proches (BOUZID Ayoub / BOUZID Amine) ;
  - document incohérent (score ≠ buts, remplacements impossibles, doublons, hors saison, match différent) ;
  - document déjà importé, permissions ;
  - égalité stricte entre données validées et données enregistrées ;
  - ré-import avec comparaison et conservation des anciennes valeurs.
- `server/tests/ocr.test.ts` couvre les scans inclinés, tournés de 90° et partiellement illisibles (rien d'inventé, manques signalés).
- `server/tests/migration.test.ts` vérifie que les migrations 004 et 005 ne modifient aucune donnée existante.
