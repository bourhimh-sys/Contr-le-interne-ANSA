# Guide utilisateur

Ce guide décrit l'utilisation quotidienne de l'application par le comité directeur et les responsables du club.

## 1. Se connecter et choisir la période

1. Ouvrez l'adresse de l'application et saisissez votre courriel et votre mot de passe.
   Après 5 échecs, le compte est verrouillé 15 minutes.
2. En haut de l'écran, choisissez la **saison** et le **mois** : tous les écrans (tableau de bord, KPI, rapports) s'y rapportent.
3. « Mon compte » (en bas du menu) permet de changer votre mot de passe et d'afficher vos permissions.

Le menu ne montre que les modules autorisés pour votre rôle ; toute opération non autorisée est de toute façon refusée par le serveur.

## 2. Premiers paramétrages (administrateur)

Dans **Paramètres** :
1. **Club** : nom, sigle, logo (adresse https), couleur, coordonnées, niveau, modules utilisés, barème de points, durée de conservation des pièces.
2. **Saisons** : créez la saison (ex. 2026-2027, du 01/07/2026 au 30/06/2027).
3. **Catégories budgétaires** : adaptez les catégories proposées. Les cases « personnel », « exploitation », « sport », « formation »,
   « transfert » définissent le périmètre des ratios (masse salariale, coût par point, coût de formation). Une catégorie utilisée se désactive, elle ne se supprime pas.
4. **Départements** : équipe première, formation, administration… (servent au budget par activité et au filtre des rapports).
5. **Tiers** : sponsors, institutions, fournisseurs.

Dans **Utilisateurs** : créez un compte par personne avec le rôle adapté (la matrice des permissions est affichée en bas de page).
Dans **Trésorerie → Comptes** : créez chaque compte bancaire et la caisse avec le solde d'ouverture et sa date ; déclarez les montants indisponibles (caution, fonds affectés).

## 3. Budget

1. **Budget → Nouveau budget**. La version 1 est créée en brouillon.
2. Saisissez les montants par catégorie et par mois. « Répartir » ventile un montant annuel sur les 12 mois ; « + Dépt » ajoute une ligne pour un autre département.
3. **Enregistrer**, puis **Soumettre** : la version est figée.
4. Le président ou le directeur général **Approuve** (ou **Rejette** avec motif). Seule la version approuvée sert aux calculs.
5. Pour modifier un budget approuvé : **Réviser** avec un motif. Une nouvelle version est créée ; l'ancienne reste en vigueur jusqu'à l'approbation de la révision.
6. L'onglet **Budget / réalisé** compare budget, engagé, comptabilisé, payé (ou constaté / encaissé pour les recettes), en mensuel ou en cumul, par département.

## 4. Recettes et créances

Une recette suit trois étapes distinctes :
- **Prévue** : montant attendu, non encore exigible (ex. subvention annoncée) ;
- **Due** : montant facturé ou exigible, avec une date d'échéance (ex. échéance du contrat de sponsoring) ;
- **Encaissée** : chaque encaissement est enregistré séparément (paiements partiels possibles), sur un compte.

Un encaissement n'est possible qu'une fois le montant dû renseigné et ne peut dépasser le reste dû. Le statut (prévue, due, partiellement encaissée,
encaissée, en retard, annulée) est calculé automatiquement. Rattachez la recette à son **contrat** pour suivre le restant dû du contrat.

## 5. Dépenses et dettes

- **Engagée** : bon de commande, décision d'achat ;
- **Comptabilisée** : facture reçue (montant facturé + date de facture + échéance) ;
- **Payée** : un ou plusieurs paiements.

Indiquez le responsable ayant validé l'engagement et joignez la pièce (PDF, image). Une dépense de formation peut être rattachée à une catégorie d'âge.

**Valider** une opération (responsable financier ou directeur général) la protège : ensuite seule une personne habilitée peut la modifier, avec un motif tracé.
Une opération ne se supprime pas : elle s'**annule** avec motif (elle reste visible et sort des calculs).

### Contrôle des dépenses : saisir, valider, payer

1. **Saisir.** Si le budget de la catégorie est dépassé, l'application le dit avant d'enregistrer.
2. **Valider.** Onglet **À valider** : montant, catégorie, auteur, pièce absente, dépassement de budget. Validez une dépense, plusieurs à la fois, ou refusez avec un motif. Le tableau de bord signale ce qui vous attend.
3. **Payer.** Une dépense non validée ne peut pas être payée. Un paiement supérieur au solde du compte est refusé.

- La personne qui saisit une dépense ne la valide pas elle-même.
- **L'administrateur a accès à tout** : il peut valider ses propres saisies et confirmer malgré un avertissement. Son paiement vaut validation. Tout est inscrit au journal d'audit.
- Pour désigner une autre personne : **Utilisateurs**, puis le droit « Valider des opérations ».
- Une dépense refusée se corrige, puis repart à la validation. Une facture supérieure au montant validé aussi.
- Une dépense payée étant validée, l'annulation de son paiement revient à l'administrateur.
- La règle vaut aussi pour les achats du Store et de l'école.
- **Paramètres > Contrôle des dépenses** : montant à partir duquel la validation est exigée, montant à partir duquel la pièce est obligatoire.

## 6. Trésorerie

- **Situation** : soldes comptables, soldes des relevés, écarts, montants indisponibles, trésorerie disponible et réserves de fiabilité.
- **Mouvements bancaires** : importez le relevé (module Importation) ou saisissez un mouvement.
- **Rapprochement** : pour chaque mouvement non rapproché, l'application propose l'opération de même montant à ± 10 jours ; validez par « Rapprocher ».
  Les frais bancaires doivent être enregistrés en dépense puis rapprochés.
- **Prévisionnel** : solde projeté par semaine ou par mois à partir des créances dues et des factures à payer (hypothèses affichées).

## 7. Clôture mensuelle (recommandée)

1. Saisir ou importer toutes les opérations du mois, rapprocher la banque.
2. **Paramètres → Périodes** : « Saisie complète » — les indicateurs du mois ne sont plus provisoires.
3. Dans **Indicateurs**, commenter les écarts, indiquer les actions correctives et valider chaque KPI.
4. **Rapports mensuels → Générer**, relire, puis faire **Valider** par le président ou le directeur général. Exporter en PDF pour le comité.
5. **Clôturer** la période : plus aucune modification possible (réouverture par l'administrateur, avec motif).

## 8. Indicateurs (KPI)

Chaque indicateur affiche sa définition (bouton « i »), sa formule, sa source, la période, la valeur du mois et du cumul,
l'objectif approuvé, l'écart, son appréciation et le statut de validation.
- « **Données manquantes** » : la saisie est absente ; « **Non calculable** » : le dénominateur est nul. Ce ne sont jamais des zéros.
- **Objectifs** : le responsable propose une valeur avec une justification ; le président ou le directeur général l'approuve. L'historique est conservé.
- Les KPI financiers peuvent être filtrés par département.

## 9. Alertes et actions correctives

- **Règles de déclenchement** : choisissez le type (trésorerie, dépassement budgétaire, créance ou dette échue, contrat à échéance, écart sur un KPI,
  rapport ou action en retard), le **seuil propre au club**, la priorité et le responsable.
- Ouvrez une alerte pour la prendre en charge (statut, responsable, échéance, action décidée) ou **créer une action corrective** rattachée.
  Un classement sans suite exige un commentaire. L'historique de chaque alerte est conservé.

## 10. Sport, formation, gouvernance

- **Sport** : équipes et compétitions, matchs (score vide = non joué), feuille de minutes (cocher « complète » quand tous les joueurs sont saisis),
  effectif (cocher « issu de la formation »), indisponibilités. Les notes médicales ne sont visibles que des rôles habilités.
- **Formation** : catégories d'âge, séances et feuilles de présence, évaluations, promotions et départs. Choisissez la définition de l'effectif de référence du taux de promotion.
- **Gouvernance** : registre des actions du comité, rapports attendus (pour le taux de transmission), contrôles d'achats (pour le taux de conformité).

## 10 bis. Compétitions et feuilles de match

**Compétitions** (Performance sportive > Compétitions et équipes) : nom, type (championnat, coupe, amical, tournoi), équipe du club, saison,
catégorie, division ou poule, organisateur, durée d'un match (90 min en seniors, moins chez les jeunes) et, si besoin, un barème de points propre
(sinon celui du club). Une compétition qui contient des matchs ne peut pas être supprimée.
En saisissant un match à la main, on peut aussi **taper directement le nom** d'une nouvelle compétition : elle est créée automatiquement.

**Importer une feuille de match** (menu **Importation des feuilles de match**, ou Performance sportive > Matchs > Importer) :
1. Choisissez le PDF : PDF de la ligue (texte) ou feuille **scannée** (lue par reconnaissance de caractères, 10 secondes à 2 minutes par page).
   Si le match est déjà planifié, sélectionnez-le : l'application vérifiera que la feuille correspond (date, adversaire, domicile).
2. L'écran de vérification affiche **le PDF original à gauche** et, à droite, ce qui a été lu. Chaque valeur indique sa source
   (page, texte lu, confiance ; « Déduit » ou « Saisi » le cas échéant) et, s'il existe, ce qui est **déjà enregistré** pour ce match.
3. Onglet **Contrôles** : les points **bloquants** (rouge) empêchent la validation de la partie concernée ; les points « à vérifier » (orange)
   attirent l'attention. Une contradiction (ex. buts listés ≠ score) se corrige, ou s'accepte telle quelle avec un **commentaire obligatoire**.
4. Onglet **Composition** : chaque joueur du club est rapproché de l'effectif.
   « Licence identique », « Nom déjà rapproché », « Nom identique » = sûr ; « Nom proche » = **à confirmer** ;
   « Plusieurs possibles » ou « Aucune correspondance » = choisissez le joueur, **créez-le explicitement**, ou ignorez la ligne.
   Aucun joueur n'est créé ni fusionné automatiquement. Les minutes sont calculées à partir des titulaires, remplacements et expulsions retenus.
5. Onglet **Événements** : corrigez minute, équipe, type ou numéros ; décochez un événement à ne pas retenir ; ajoutez un événement oublié.
6. **Enregistrer le brouillon** (rien n'est modifié dans les statistiques), puis **Valider la sélection** (par exemple seulement le score)
   ou **Tout valider**. Seules les parties validées entrent dans les statistiques officielles.

Un même fichier importé deux fois est signalé. Si le match contient déjà des données (saisie manuelle ou import précédent), l'application
affiche une **comparaison** et ne remplace rien sans votre confirmation ; les anciennes valeurs restent dans l'historique. Le PDF original,
l'auteur, les dates, les corrections et les validations sont conservés (onglet **Historique**). « Relancer l'extraction » relit le document par OCR.
L'onglet **Statistiques joueurs** totalise par joueur : feuilles de match, titularisations, entrées, minutes, buts, cartons.

**Effectif sans doublons.** Un joueur déjà dans l'effectif (même licence, nom mémorisé ou nom identique) est reconnu à chaque nouvel import, même si plusieurs feuilles ont été importées avant d'être validées : il n'est jamais recréé. La saisie manuelle d'un nom déjà présent est signalée. Si des fiches en double existent (créées par une version précédente), l'onglet **Effectif** les signale : **Vérifier et fusionner les doublons** permet de choisir la fiche conservée ; ses matchs, buts, cartons, présences et évaluations sont regroupés, et la fiche en double part à la corbeille.

**Points.** Règle officielle appliquée partout : victoire 3 points, nul 1 point, défaite 0 point (total = victoires × 3 + nuls). La liste des matchs affiche le résultat et les points de chaque match. Un même match ne peut pas être saisi deux fois (même date, même adversaire) ; un doublon probable est signalé dans la Synthèse.

## 10 ter. Archives et comptes rendus

Menu **Documentation > Archives et comptes rendus**.

**Archiver** un procès-verbal ou un compte rendu : PDF (texte ou scanné), Word (.docx) ou texte. Choisissez le niveau de confidentialité
(Interne, Comité, Restreint, Confidentiel) : un document n'est visible — y compris dans la recherche — que des rôles autorisés.
Les champs non lus et non saisis s'affichent « Non renseigné ».

**Analyse automatique (à vérifier)** : l'application repère, en citant chaque fois le passage exact et la page :
- les **décisions** (« le comité décide / approuve / valide… », « adopté à l'unanimité ») ;
- les **actions** (« X est chargé de… avant le … ») — responsable et échéance **uniquement s'ils sont écrits** ;
- les **problèmes** et **risques** ;
- les **propositions et pistes** (« il est proposé », « il faudrait », « réflexion ») — jamais classées comme décisions.
La synthèse est faite d'extraits du document, étiquetés « automatique, à vérifier ». Il s'agit d'une analyse par règles (aucun texte inventé).

**Vérifier** : pour chaque élément, **Confirmer**, **Rejeter** (avec motif) ou **Corriger** (responsable, échéance, statut, priorité…).
Toute modification est historisée (qui, quand, avant / après). Seuls les éléments confirmés comptent dans les tableaux de bord.

**Relier** un élément à une dépense, une recette, un contrat, une catégorie budgétaire, un KPI ou un plan d'action : l'application propose
des liens (montant identique, termes communs) que vous confirmez ou écartez. **Aucune écriture comptable n'est jamais créée.**
« Créer un plan d'action » ajoute une action dans Gouvernance avec la référence du compte rendu.

**Suivi dans le temps** : quand un compte rendu ultérieur mentionne une décision ou action antérieure (« réalisé », « reporté », « annulé »…),
le rapprochement est proposé dans l'onglet Suivi ; le statut n'est modifié qu'après votre confirmation. Une action n'est jamais considérée
réalisée parce qu'elle n'est plus mentionnée. Une contradiction entre documents exige un commentaire.

**Recherche** : posez une question (« Quelles actions sont en retard ? », « Quelles décisions financières ont été prises en 2026 ? »,
« Quels sont les problèmes récurrents concernant le centre de formation ? »). Chaque réponse cite le document, la date de réunion et la page ;
si rien n'est trouvé, l'application l'indique. **Décisions et actions** : tableau de bord (décisions, à confirmer, actions en cours, en retard,
réalisées, sans responsable, sans échéance, impact financier, validation du comité), filtres et export Excel. Consultations, téléchargements,
recherches et exports sont journalisés.

## 11. Importation Excel / CSV

1. Téléchargez le **modèle** (Excel ou CSV) du type voulu : recettes, dépenses ou mouvements bancaires (dossier `templates/` ou bouton dans l'écran).
2. Remplissez-le (dates JJ/MM/AAAA, montants en MAD, virgule décimale acceptée) et supprimez la ligne d'exemple.
3. **Prévisualiser** : chaque ligne est contrôlée (colonnes, dates, montants, catégories, doublons avec la base et dans le fichier, périodes clôturées).
4. Si vos libellés comptables diffèrent des catégories, créez une **correspondance** puis **Réanalyser**.
5. **Valider l'import** : seules les lignes valides sont créées (origine « import »). Aucune donnée existante n'est modifiée. Un import non validé peut être annulé.

## 12. Journal d'audit

Toutes les créations, modifications (avec valeurs avant/après), validations, approbations, annulations, imports, exports et connexions y sont inscrits,
avec l'auteur, la date et le motif. Consultation réservée à l'administrateur, au président, au directeur général et à l'auditeur.

## Supprimer une saisie et la corbeille

Toute saisie peut être supprimée : un lien **Supprimer** figure sur chaque ligne des listes (matchs, joueurs, recettes, dépenses, paiements, mouvements bancaires, contrats, budgets, saisons, catégories, documents d'archives, imports, etc.) et dans les fiches détaillées.

- **Avant de confirmer**, l'application affiche ce qui partira avec l'élément (par exemple : un match emporte sa composition, ses événements et l'import de sa feuille) et les liens simplement retirés.
- **Élément encore utilisé** : la suppression est refusée et les éléments concernés sont nommés (par exemple une catégorie utilisée par des dépenses). Supprimez-les ou réaffectez-les d'abord.
- **Contrôles financiers maintenus** : une opération d'un mois clôturé ne se supprime qu'après réouverture de la période ; une opération validée exige un motif et un utilisateur habilité.
- **Corbeille** (menu Administration) : tout ce qui est supprimé y est conservé à l'identique et peut être **restauré** d'un clic, avec ses éléments rattachés. Un administrateur peut **supprimer définitivement** ; les fichiers joints (PDF) ne sont effacés qu'à ce moment.
- Chaque suppression, restauration et suppression définitive est inscrite au journal d'audit. Les comptes utilisateurs ne se suppriment pas : désactivez-les.

## Utilisateurs, stagiaires et accès par département

**Règle.** L'administrateur a accès à tout. Il décide de l'accès des autres : rôle, droits cochés un par un, départements et date de fin. Une pièce jointe ne s'ouvre que si la personne a accès à l'opération qui la porte.

Menu **Administration > Utilisateurs** (administrateur). Pour chaque personne :

- **Rôle** : il donne des droits standard. Le rôle **Stagiaire** permet de consulter le tableau de bord, les indicateurs, le sport, la formation, la gouvernance, les rapports et les archives internes. Il ne donne accès ni aux finances, ni aux données médicales, ni aux documents confidentiels, et ne permet aucune modification.
- **Ajuster les droits de cet utilisateur** : cochez exactement ce que la personne peut consulter ou saisir. Par exemple, un stagiaire autorisé à saisir les matchs reçoit « Saisir matchs, joueurs, feuilles de match ». La gestion des utilisateurs et des paramètres reste réservée aux administrateurs.
- **Périmètre : départements** : si vous cochez un ou plusieurs départements, la personne ne voit et ne saisit que les données qui leur sont rattachées :
  - les recettes et dépenses du département ;
  - les équipes rattachées au département, avec leurs compétitions, matchs, joueurs et feuilles de match ;
  - les catégories de jeunes du département, avec leurs séances, présences et évaluations ;
  - les indicateurs et rapports calculés sur le département.

  Ce qui concerne tout le club lui est fermé : trésorerie, paiements et encaissements, contrats, alertes, préparation du budget, journal d'audit, corbeille et paramètres. Si aucun département n'est coché, l'accès porte sur tout le club.
- **Accès jusqu'au** : date de fin (par exemple la fin d'un stage). Le compte est bloqué automatiquement après cette date, et la session en cours est coupée.

Pour que la limitation par département fonctionne, rattachez chaque **équipe** à son département (Performance sportive > Compétitions et équipes > Équipes). Faites de même pour chaque **catégorie de jeunes** (Formation > Catégories). Toutes ces règles sont vérifiées par le serveur à chaque opération : un utilisateur limité ne peut pas contourner l'interface.

**Supprimer un utilisateur.** Dans la liste des utilisateurs, cliquez sur **Supprimer**. La personne ne peut plus se connecter et sa session en cours est coupée.
- Si elle a déjà saisi ou validé des données, son nom reste affiché sur ces saisies. L'historique n'est donc pas faussé, et son adresse courriel redevient disponible pour un nouveau compte.
- Sinon, le compte est supprimé complètement. Son nom reste dans le journal d'audit.
- Vous ne pouvez pas supprimer votre propre compte.
- La case « Afficher les comptes supprimés » permet de les revoir.

**Pourquoi un utilisateur limité ne voit pas les matchs ?** Il ne voit que les équipes rattachées à son département. Un stagiaire limité à « Administration » ne voit donc aucun match si l'équipe est rattachée à « Équipe première ». Un bandeau le lui explique. L'écran Utilisateurs indique aussi, pour chaque département, le nombre d'équipes et de catégories rattachées, et vous prévient si le périmètre choisi ne contient aucune équipe.

## École de loisirs footballistique

Menu **Activités > École de loisirs**. Activité payante pour les enfants nés de 2014 à 2021 (une catégorie par année de naissance).

**Mise en route (administrateur, une seule fois).** Onglet affiché à la première ouverture : choisir la date de début (1er novembre 2026) puis « Initialiser l'école ». Sont créés, sans toucher aux données existantes : le département « École de loisirs », les catégories de recettes et de dépenses de l'école, les frais (inscription 300, assurance 100, licence 600 par trimestre, cotisation 250 par mois, tenue 200 MAD), les catégories 2014 à 2021, les horaires (mercredi 15 h–18 h, samedi et dimanche 9 h–12 h), une caisse si le club n'en a pas et la saison si elle n'existe pas. Tout se modifie ensuite dans l'onglet **Paramètres** (un changement de tarif ne modifie pas les échéances déjà créées).

**Échéances.** Inscription, assurance et tenue : à la date d'inscription. Licence : au début de chaque trimestre (novembre, février, mai, août par défaut). Cotisation : le 5 de chaque mois. Une échéance est d'abord **prévue** ; elle devient **facturée** (due) à sa date, ou plus tôt si la famille paie d'avance ou si la tenue est remise.

**Inscrire un enfant.** Onglet Enfants et dossiers > « Inscrire un enfant » : nom, prénom, date de naissance, famille (nouvelle ou déjà inscrite pour les frères et sœurs). L'application attribue un numéro (ENF-2026-0001), crée la fiche joueur, le dossier à compléter et l'échéancier. Un enfant déjà enregistré (mêmes nom, prénom, date de naissance) n'est jamais recréé.

**Dossier.** Contrat, 3 photos, pièce d'identité du représentant légal (le numéro n'est pas enregistré), autorisation, certificat médical (visible des seules personnes habilitées aux données médicales). Les dossiers incomplets et les pièces expirées s'affichent en alerte. Le dossier passe automatiquement à « complet » quand toutes les pièces sont reçues.

**Encaisser.** Depuis la fiche de l'enfant, la famille ou les impayés : « Encaisser un paiement ». Le montant est affecté automatiquement aux échéances les plus anciennes (ou au choix). Un reçu numéroté (REC-ECO-2026-00001) est édité ; un numéro n'est jamais réutilisé, même si le reçu est annulé (annulation réservée au responsable, avec motif).

**Remise exceptionnelle.** Sur une échéance, bouton « Remise » : montant et motif obligatoires, réservé au responsable de l'école. Elle figure dans l'historique et dans le tableau de bord.

**Impayés et rappels.** « Préparer les rappels » rédige un message par famille en retard ; le responsable le relit et le valide ; vous l'envoyez (lien WhatsApp) puis le marquez « envoyé ». Aucun message ne part tout seul.

**Équipements.** Articles (référence, taille, prix d'achat, prix facturé, fournisseur, seuil d'alerte), achats (la dépense est créée une fois dans le contrôle de gestion ; décochez si la facture est déjà saisie dans Dépenses), remises aux enfants. Une tenue n'est remise qu'une fois par enfant et par saison : la remise rattache la tenue à son échéance existante et ne crée jamais un nouvel encaissement. Une seconde tenue doit être cochée explicitement, facturée ou non.

**Entraînements.** « Créer les séances » planifie les séances de chaque catégorie selon les horaires ; les présences et évaluations se saisissent dans Formation des jeunes. Les taux de présence par catégorie et par enfant s'affichent dans l'onglet.

**Lien avec le contrôle de gestion.** Chaque échéance correspond à une seule recette du club (référence ECO-…, département École de loisirs) et chaque paiement à un encaissement de cette recette : rien n'est compté deux fois, et ces lignes ne se modifient que depuis le module École. Une cotisation impayée n'est jamais comptée comme encaissée. Les dépenses de l'école (encadrement, terrains, transport, matériel, licences et assurances reversées) se saisissent dans Dépenses avec le département « École de loisirs ».

**Tableau de bord.** Filtres par mois, trimestre, saison, catégorie et type de frais. Recettes prévues, facturées, encaissées, impayés, taux de recouvrement, remises, dépenses par nature, coût moyen par enfant, résultat, valeur du stock, budget approuvé. Résultat = recettes facturées nettes de remises − dépenses du département sur la période ; les dépenses communes sont réparties entre catégories au prorata des enfants inscrits. Quand une donnée manque, l'écran affiche « Données manquantes » et non zéro.

**Rôles.** Responsable de l'école (tout, dont remises, annulations et validation des rappels), trésorier (encaissements, impayés), éducateur (enfants, présences, évaluations : ni coordonnées des familles ni montants), responsable des équipements (stock). Pour qu'un compte ne voie que l'école, limitez-le au département « École de loisirs » (Administration > Utilisateurs).

**Loi 09-08.** Saisir la date du consentement du représentant légal et l'autorisation de droit à l'image dans la fiche famille ; « Exporter ses données » répond au droit d'accès. Restent à la charge du club : la déclaration auprès de la CNDP et la durée de conservation des dossiers.


## Logo du club

Le logo officiel de Najah Souss (fichier fourni par le club, utilisé tel quel, sans retouche) s'affiche par défaut : image de profil ronde et nom du club dans la barre latérale, en-tête sur téléphone, page de connexion, tableau de bord, icône de l'onglet du navigateur, et en-tête des états PDF, rapports et reçus. La version détourée livrée auparavant a été remplacée automatiquement par le fichier officiel (opération inscrite au journal d'audit).

**Paramètres > Club > Logo du club** (administrateur) : « Remplacer par une autre image » (PNG ou JPEG, 1 Mo au plus) ou « Utiliser le logo officiel NAJAH SOUSS ». « Retirer le logo enregistré » revient au logo officiel. Le club de démonstration n'affiche jamais le logo du club.

## États PDF

Menu **Pilotage > États PDF**.

1. **Cochez les états** voulus (par groupe ou un par un ; « Tout cocher » sélectionne tout). Seuls les états permis par vos droits sont proposés ; un compte limité à un département ne voit pas les états qui portent sur tout le club (trésorerie, alertes, plan d'action, journal d'audit).
2. **Choisissez la période** : mois sélectionné en haut de l'écran, trimestre, saison à ce jour, saison entière ou dates personnalisées ; puis les filtres éventuels (département pour les finances, équipe pour le sport, catégorie pour la formation et l'école).
3. **Téléchargez** : « Un seul PDF » (page de garde avec sommaire, puis un état par page) ou « Un fichier par état ». « Aperçu » ouvre le PDF sans l'enregistrer.

| Groupe | États |
|---|---|
| Finances | Journal des recettes, journal des dépenses, créances à recouvrer (balance âgée), dettes fournisseurs (balance âgée), situation de trésorerie, budget / réalisé, compte de résultat par département |
| Pilotage | Tableau des indicateurs (KPI), alertes, plan d'action |
| Sport | Résultats des matchs (points : victoire 3, nul 1, défaite 0), statistiques des joueurs |
| Formation | Présences aux entraînements |
| École de loisirs | Synthèse, enfants inscrits, impayés des familles, journal des reçus, stock d'équipements |
| Contrôle | Journal d'audit |

Les chiffres sont ceux enregistrés au moment de l'édition. Quand une valeur ne peut pas être calculée, le PDF indique « Données manquantes » au lieu d'un zéro. Chaque édition est inscrite au journal d'audit (qui, quand, quels états, quelle période). La liste des enfants inscrits contient des données personnelles de mineurs : à ne diffuser qu'aux personnes habilitées.

**Compte de résultat par département** : produits = montants dus des recettes non annulées (date d'opération dans la période, recettes seulement prévues exclues) ; charges = montants facturés des dépenses non annulées (date de facture dans la période) ; résultat = produits − charges.


**Ventes et achats du Store.** Le premier bloc de la page édite les ventes, les achats, ou les deux, aux dates de votre choix. Raccourcis : aujourd'hui, ce mois, mois dernier, cette année, saison. Choisissez un ou plusieurs produits ; sans choix, tous y figurent. Pour les achats, vous pouvez aussi choisir le fournisseur. Le PDF donne le total par produit et taille, puis chaque ligne. Les opérations annulées sont exclues. Lien direct depuis les listes des ventes et des approvisionnements : **Télécharger en PDF**. Les mêmes rapports existent en Excel dans **Store : gestion complète > Rapports et statistiques**, un produit à la fois.

## Management des risques

Rubrique **Management des risques** du menu (8 écrans). Démarche inspirée de l'ISO 31000:2018 (identifier, analyser, évaluer, traiter, surveiller) et du COSO ERM 2017 (gouvernance, responsabilités, suivi). Tout est enregistré dans la base du club et visible depuis tous les postes.

**Registre.** « Nouveau risque » : intitulé, description, une ou plusieurs catégories (dont une principale), sous-catégorie, origine interne ou externe, causes, conséquences, objectif stratégique (case « risque stratégique » pour le comité directeur), date d'identification, responsable (compte utilisateur ou fonction), département, évaluation inhérente, mesures existantes, mesures proposées, stratégie de traitement, évaluation résiduelle, prochaine évaluation, statut (Identifié, En cours d'évaluation, À traiter, En cours de traitement, Sous surveillance, Maîtrisé, Clôturé). L'identifiant (RSK-2026-001) est attribué automatiquement. Un risque peut être archivé (avec motif) ou supprimé (corbeille, restaurable avec ses actions).

**Évaluation.** Probabilité de 1 (très faible) à 5 (très élevée) et impact de 1 (négligeable) à 5 (critique). Criticité = probabilité × impact, recalculée à chaque modification : faible de 1 à 4, modéré de 5 à 12, élevé de 13 à 25 (seuils modifiables par l'administrateur dans Rapports et historiques > Paramètres ; les niveaux de tous les risques suivent). Le risque résiduel (après traitement) ne peut pas dépasser le risque inhérent. Chaque évaluation est historisée ; l'onglet Évaluation liste les risques à évaluer et les réévaluations dues.

**Cartographie.** Matrice 5 × 5 (inhérent, résiduel ou position actuelle) : cliquez une case pour voir ses risques. Tableau des catégories par niveau. Filtres : catégorie, criticité, responsable, statut, période, risques stratégiques, « mon domaine » (domaines suivis par votre profil : financier pour le responsable financier, sportif pour le responsable sportif, administratif, juridique, humain et numérique pour le secrétariat).

**Plans de traitement.** Dans la fiche d'un risque, onglet « Plan de traitement » : plusieurs actions par risque, avec stratégie (évitement, réduction, transfert, acceptation), objectif, responsable, budget, dates, priorité, statut, résultats attendu et obtenu (obligatoire pour une action réalisée), commentaire. Ces actions sont celles du plan d'action du club : elles apparaissent aussi dans Gouvernance et actions. Une action en retard ou arrivant à échéance (7 jours par défaut) déclenche une notification.

**KRI.** 25 indicateurs clés de risque (financiers, sportifs, organisationnels, commerciaux). 17 sont calculés automatiquement à partir des données déjà saisies (recettes, dépenses, budget, trésorerie, contrats, indisponibilités, feuilles de match, obligations de rapport, plan d'action, incidents) : aucune double saisie. Les 8 autres se saisissent chaque mois (bouton « Saisir »). Sans donnée, la valeur affichée est « Données manquantes », jamais zéro. **Les seuils (normal, alerte, critique) sont vides au départ : c'est au club de les fixer** (bouton « Paramétrer », administrateur). « Enregistrer les mesures automatiques du mois » conserve les valeurs calculées dans l'historique ; c'est aussi fait automatiquement à l'ouverture du tableau de bord principal.

**Alertes et interconnexion.** Un KRI qui dépasse son seuil, ou une règle d'alerte du contrôle de gestion (dépassement budgétaire, créance ou dette échue, contrat arrivant à échéance, rapport ou action en retard…), crée une alerte marquée « Automatique ». Elle n'est jamais enregistrée comme risque sans décision : onglet Évaluation > « Alertes à examiner », puis « Valider en risque » (fiche préremplie, probabilité et impact à évaluer), « Rattacher » à un risque existant ou « Rejeter » avec un motif. Décisions réservées aux personnes habilitées à valider ; elles sont tracées.

**Incidents et crises.** Déclarer un incident : date, description, domaine, personnes ou services concernés, gravité, conséquences, mesures immédiates, responsable, état de résolution, pièces justificatives (PDF, image, Word, Excel), retour d'expérience (obligatoire pour clore). Il peut être relié à un risque existant ou donner lieu à un nouveau risque (« Créer un risque »). Cochez « Situation de crise » pour ouvrir le journal de crise : décisions, mesures de réponse, communications, jusqu'au « retour à la normale ».

**Tableau de bord.** Nombre de risques, par niveau, en traitement, maîtrisés, actions en retard, alertes actives ; matrice, répartition par catégorie et par niveau, évolution mensuelle de la criticité (d'après l'historique des évaluations), cinq risques prioritaires, actions en retard, notifications (risque élevé, résiduel toujours élevé après traitement, seuil KRI dépassé, action en retard ou proche de l'échéance, réévaluation due, nouvel incident). Une synthèse figure aussi sur le tableau de bord principal. Les graphiques sont cliquables (ouvrent le registre filtré).

**Rapports.** Onglet Rapports et historiques : rapport mensuel, trimestriel, annuel (PDF), cartographie complète, registre détaillé, actions correctives, incidents, risques financiers, export Excel complet ; historique de toutes les modifications (utilisateur, date et heure, ancienne et nouvelle valeur). Les mêmes états sont dans Pilotage > États PDF.

**Droits.** Consultation (risk.read), saisie (risk.write), validation (risk.validate : alertes, archivage, clôture, suppression). Par défaut : président et directeur général ont les trois ; responsables financier, sportif, formation et secrétariat consultent et saisissent ; l'auditeur consulte ; les stagiaires n'y ont pas accès sauf droit ajouté. Paramètres (seuils, catégories, KRI) : administrateur. Un compte limité à des départements ne voit que les risques et incidents de ses départements, pas les KRI ni les alertes (qui portent sur tout le club).

## Store

Le menu **Store** contient les cinq rubriques du quotidien : tableau de bord, stock, approvisionnements, ventes, distributions. Le menu **Store : gestion complète** contient tous les autres écrans : catalogue, tailles, transferts, fournisseurs, commandes, inventaires, retours, rentabilité, rapports, paramètres.

**Une opération = un seul formulaire = autant de produits, de tailles et de lignes que nécessaire.** Les quantités en stock se mettent à jour toutes seules.

Première utilisation : l'administrateur ouvre **Store** et clique sur **Mettre en service**.

### Remplir un formulaire

Les approvisionnements, les ventes et les distributions se saisissent de la même façon : informations générales en haut, articles au centre, récapitulatif et validation en bas.

- **Produit** : tapez quelques lettres, puis Entrée. « maillot M » choisit aussi la taille M.
- **+ Autre taille** : ajoute une ligne du même produit, avec la taille suivante et le même prix. **+ Toutes ses tailles** ajoute une ligne par taille restante.
- **+ Ajouter un article**, ou Entrée dans la quantité de la dernière ligne : nouvelle ligne. **✕** supprime la ligne.
- Le total de chaque ligne et le total général se calculent seuls. Une ligne sans quantité est signalée et n'est pas enregistrée.
- Toutes les lignes portent le même numéro d'opération. Si une seule ligne est refusée, rien n'est enregistré.

### Tableau de bord

Les indicateurs essentiels et les produits à réapprovisionner. Choisissez un mois ou « Toute l'année ». Trois boutons mènent directement à la vente, à l'approvisionnement et à la distribution.

### Stock

- **Nouveau produit** : nom, catégorie, espace, prix. Écrivez librement les tailles et les couleurs, séparées par des virgules. Chaque combinaison a son propre stock.
- **Rechercher** par nom, taille ou couleur ; filtrer par catégorie ou par espace.
- Cliquez sur un produit pour le modifier, lui ajouter une taille ou une photo, et voir ses derniers mouvements.
- **Ajuster** : saisissez la quantité réelle et le motif. L'écart est enregistré comme un mouvement.

### Approvisionnements

**Nouvel approvisionnement** : date, fournisseur, espace de destination, facture, paiement, remarque, puis les articles avec leur quantité et leur prix d'achat. À la validation, le stock augmente et une seule dépense est enregistrée.

- **Produit absent de la liste** : tapez son nom, puis **Créer le produit**. Indiquez sa catégorie, et son prix de vente pour le Store des fans. Il est créé à la validation. Réservé au responsable du Store et à l'administrateur.
- **Taille ou couleur absente** : choisissez **+ Nouvelle taille…** ou **+ Nouvelle couleur…** dans la liste.

Pour corriger : ouvrez l'opération, **Corriger**, indiquez le motif. Le numéro reste le même, le stock et la dépense suivent, l'avant et l'après restent visibles. **Supprimer** montre d'abord les conséquences ; c'est refusé si des articles sont déjà sortis.

**Effacer définitivement** (administrateur) : ouvrez une opération déjà supprimée, ou utilisez **Effacer définitivement les supprimés** au-dessus de la liste. L'opération disparaît aussi des dépenses et du registre de stock. C'est irréversible ; seul le journal d'audit en garde la trace. Le stock actuel et les comptes ne changent pas. Si l'article a servi entre-temps, ses anciens mouvements peuvent rester au registre. La même action existe pour les bons de commande annulés.

### Bons de commande

**Approvisionnements > Nouveau bon de commande** reprend le tableau du fournisseur : une ligne par article et couleur, les tailles en colonnes, prix hors taxes, échéancier.

- **Article** : tapez son nom. S'il n'existe pas, **Créer le produit**, puis description et catégorie. Le prix de vente n'est demandé que pour le Store des fans.
- **Espace** : il se choisit sur chaque ligne. Un même bon peut servir les quatre espaces ; chacun porte sa part de la dépense.
- **Colonnes** : Unique, Adultes (S à 3XL), Enfants (6 à 18 ans), ou toute autre taille ajoutée.
- **+ Autre couleur, mêmes quantités** : copie la ligne, pour Home et Away par exemple.
- **Coller depuis Excel** : copiez un bloc de quantités et collez-le dans la première case.
- **Offert** : article sans prix, qui entre quand même en stock.
- **Paiement** : l'échéancier propose 50 % à la commande et 50 % à la livraison. Le premier versement peut être enregistré tout de suite.

Le stock n'augmente qu'à la livraison. Dans l'onglet **Bons de commande**, ouvrez le bon pour voir le livré, le reste et la situation, puis :

- **Enregistrer une livraison**, totale ou partielle : les quantités entrent en stock.
- **Répartir les tailles** si elles n'étaient pas connues à la commande : le total et le montant ne changent pas.
- **Enregistrer un versement**, **une facture**, ou **annuler** la commande tant que rien n'est livré, facturé ni payé.

Un bon enregistré ne se modifie pas : annulez-le, puis ressaisissez-le.

### Ventes

Seuls les articles disponibles dans le Store des fans sont proposés, avec la quantité restante par taille. Une quantité supérieure au stock bloque la validation. Le prix s'affiche seul ; seul le responsable du Store peut le changer. L'historique est en dessous, avec le ticket à imprimer. Une vente corrigée est annulée et remplacée par une nouvelle ; les deux restent visibles et liées.

### Distributions

Sorties internes de la première équipe, de l'école de loisir et des catégories de jeunes : date, espace, équipe ou catégorie, motif, responsable, remarque, puis les articles. Une distribution n'est jamais une vente : ni chiffre d'affaires, ni nouvelle dépense.

- **Corriger** ou **Annuler la distribution**, avec un motif : les articles reviennent en stock et l'ancienne version reste visible. Ce n'est plus possible après un retour.
- Pour équiper chaque joueur à son nom, faire signer la réception ou enregistrer un retour : **Dotations et restitutions**.
- Un article du Store des fans se distribue après un **transfert** vers l'espace concerné.

## Store : gestion complète

Menu **Store : gestion complète**. Chacun ne voit que les écrans de son profil.

### Mise en service (administrateur, une seule fois)

1. Ouvrez la rubrique et cliquez sur **Mettre en service** : catégories, tailles, modes de paiement et caisse du Store sont créés. Aucun produit ni chiffre n'est inventé.
2. Dans **Paramètres du Store**, choisissez la méthode de valorisation (coût moyen pondéré ou FIFO), la remise maximale d'un vendeur, le message du ticket, et le compte crédité par chaque mode de paiement.
3. Dans **Utilisateurs**, créez les comptes avec les profils Responsable du Store, Magasinier et Vendeur.
4. Saisissez les fournisseurs, puis les produits avec leurs tailles et couleurs.
5. **Stock de départ** : lancez un inventaire (nature « ouverture », proposée d'office la première fois), saisissez les quantités comptées et validez-le. Les quantités entrent au prix d'achat de la fiche.

### Vendre

**Caisse, journal et avoirs > Nouvelle vente** : touchez un produit puis sa taille, ou scannez le code-barres. Ajoutez au besoin une remise, un client, plusieurs modes de paiement ou un avoir. La somme remise par le client donne la monnaie à rendre.
**Valider la vente** sort les articles du stock, enregistre la recette du club et propose le ticket PDF. Le nom du client est facultatif, sauf pour une vente à crédit.

- Quantité supérieure au stock : refusée. Un réglage des **Paramètres du Store**, désactivé au départ, permet à l'administrateur de faire une exception justifiée.
- Remise au-delà du plafond et vente à crédit : réservées au responsable du Store.
- Annulation : depuis le **Journal des ventes**, avec un motif, par une autre personne que le vendeur.

### Commandes clients

Une commande **confirmée** réserve le stock sans le sortir. **Remettre au client** la transforme en vente.

### Acheter

1. **Achats et fournisseurs > Nouvelle commande** : **+ Ajouter un article** pour chaque ligne (produit, taille, couleur, espace, quantité, prix, remise), ou la vue **Grille de tailles** pour saisir un modèle entier. Joignez le devis si besoin, puis **Demander la validation**. L'onglet **À réapprovisionner** du stock prépare la commande avec les quantités conseillées.
2. Une autre personne habilitée (président, directeur, responsable du Store) **valide**. Une fois la commande passée au fournisseur, la dépense est engagée dans les finances.
3. Le magasinier **réceptionne** : quantités acceptées et refusées, en une ou plusieurs fois. Le stock n'augmente qu'à la **validation** de la réception.
4. Enregistrez la facture ; le responsable financier enregistre les paiements.

Pour un achat immédiat sans commande, utilisez **Achat direct**.

Une même commande peut servir les quatre espaces : chaque ligne indique le sien. Pour saisir le bon d'un équipementier :

- **Produits** : créez-les une fois dans le catalogue, avec leur **espace principal**. Les tailles 3XL et 6 à 18 ans s'ajoutent en un clic dans **Paramètres du Store**.
- **Prix et TVA** : choisissez « Prix hors taxes, TVA 20 % » pour saisir les prix du bon. Le total TTC est calculé.
- **Délai** : indiquez-le sur la ligne s'il diffère de celui de la commande.
- **Offert** : cochez la case pour les articles gratuits. Ils entrent en stock sans coût.
- **Échéancier** : « 50 % à la commande, 50 % à la livraison » se choisit en un clic. Le tableau de bord signale les versements à faire.
- **Tailles à préciser** : commandez le total dans une taille, puis utilisez **Répartir les tailles** sur la commande. Le montant ne change pas.
- **Enregistrer un versement** : un seul paiement, réparti automatiquement entre les dépenses du Store, des équipes et de l'école.

**Supprimer une commande annulée** : lien **Supprimer** dans la liste. Une commande liée à du stock ou à une dépense ne se supprime pas ; l'application propose de l'archiver. L'administrateur peut restaurer une commande supprimée depuis la **Corbeille**.

### Gérer les tailles

**Gestion des tailles** : ajoutez une ou plusieurs tailles séparées par des virgules, ou une série courante (adulte, enfant, chaussures). Les flèches changent l'ordre. **Choisir**, sous « Tailles proposées par catégorie », limite la liste proposée pour une catégorie ; les autres tailles restent accessibles. Une taille déjà utilisée se désactive, elle ne se supprime pas.

### Reprendre les anciennes commandes

Dans **Historique et stock initial** :

1. **Importer une ancienne commande** : saisissez ce que dit le document et laissez le reste vide. Chaque ligne a son espace, sa quantité commandée et sa quantité reçue.
2. Ou **Import Excel** : téléchargez le modèle, remplissez-le, envoyez-le. L'aperçu indique les lignes à corriger, les doublons et ce qui serait créé. Rien n'est enregistré avant votre confirmation, qui crée des brouillons.
3. **Demander la validation**, puis une autre personne **valide**. C'est à ce moment que les quantités reçues entrent en stock et que l'achat entre dans les dépenses.

**Dépense du club** : si l'achat figure déjà dans Dépenses et dettes, choisissez « Déjà enregistrée » et sélectionnez-la. S'il relève d'une période que l'application ne suit pas, choisissez « Hors comptabilité suivie ici ».

**Corriger une commande validée** : annulez la réception ou la facture avec un motif, puis ressaisissez-la.

### Enregistrer le stock initial

**Historique et stock initial > Stock initial** : indiquez la date du comptage et la quantité présente de chaque article. L'application affiche ce qu'elle connaît (anciennes commandes, autres entrées, sorties) et l'écart. Après validation, le stock est égal au comptage : les pièces reçues mais plus présentes deviennent des « sorties antérieures non détaillées ».

Vous pouvez saisir les anciennes commandes avant ou après le comptage : elles ne sont jamais ajoutées deux fois. Ensuite, un article se corrige par un **inventaire physique**.

### Les quatre espaces de stock

Le stock est séparé en quatre espaces : **Première équipe**, **École de loisir**, **Catégories de jeunes** et **Store des fans**. Un même produit peut être présent dans plusieurs espaces, avec une quantité propre à chacun.

- **Espaces de stock** : vue de tout le club, puis un tableau de bord par espace (stock, entrées, sorties, ruptures, distributions ou ventes) et les centres de coût.
- **Transferts** : choisissez l'espace d'origine, l'espace d'arrivée, les articles et le motif. Le stock ne bouge qu'à la validation par une autre personne. Le total du club ne change pas.
- **Catégories de jeunes** : U14, U16 et U18 sont créées. Ajoutez-en d'autres depuis l'espace « Catégories de jeunes ».
- **École** : si des articles ont été créés auparavant dans le module École, l'espace « École de loisir » propose de les relier avec leur stock.

### Distribuer les équipements

- **Nouvelle distribution** : choisissez l'espace, puis un joueur, un membre du staff, une équipe, une catégorie ou un participant de l'école.
- **Distribuer à un groupe** : choisissez les articles, puis la taille de chacun. La taille déjà portée est proposée.
- **Confirmer la réception** : nom de la personne, signature au doigt ou photo du bon signé.
- **Qui a quoi** : ce que chacun détient. Cliquez sur un nom pour voir tout son historique.
- **Restitution ou perte** : un article réutilisable revient en stock dans son espace. Un article hors d'usage ou perdu reste inscrit au nom du bénéficiaire.

Une distribution est une sortie de stock, jamais une vente. Elle ne crée pas de nouvelle dépense : l'achat est déjà compté.

### Modifier un produit

**Modifier**, dans le catalogue ou sur la fiche, change le nom, la référence, les prix, le seuil, la couleur ou la photo. Le produit garde son historique et reste retrouvable par son ancien nom. La taille d'un article déjà utilisé ne change pas : créez une variante dans la bonne taille.

### Retours, échanges, avoirs

Partez de la vente : **Retour ou échange**. Indiquez la quantité, l'état du produit et la solution (remboursement, échange ou avoir). Seul un article **neuf et revendable** revient en stock.
Un article **en attente de contrôle** n'y revient qu'après décision. Un avoir se règle sur une prochaine vente ou se rembourse.

### Mouvements et inventaires

- **Entrées et sorties** : chaque changement de quantité y figure, avec son auteur et sa pièce. Pertes, dons, échantillons et produits défectueux s'y déclarent avec un motif. Une quantité ne se corrige jamais directement sur la fiche.
- **Inventaires** : ouvrez un comptage, saisissez les quantités, justifiez chaque écart et transmettez. Le stock n'est corrigé qu'à la validation par une autre personne. Les ventes faites pendant le comptage sont prises en compte.

### Suivre la rentabilité

- **Tableau de bord du Store** : chiffres de la période, alertes et tâches à traiter, avec filtres par période, produit, catégorie et vendeur.
- **Analyse et rentabilité** : du chiffre d'affaires au résultat réel. La marge brute n'est pas le bénéfice : saisissez loyer, personnel ou publicité du Store dans **Dépenses et dettes**, département « Store officiel ».
- **Rapprochement financier** : vérifie que ventes, encaissements, achats et stock concordent avec la comptabilité du club.
- **Rapports** : 11 rapports en PDF et Excel, et le journal d'audit du Store (ancienne et nouvelle valeur).

Dans Finances, les opérations du Store portent une référence « STO-… ». Elles se modifient uniquement depuis le Store : **ne les saisissez pas une seconde fois**.
