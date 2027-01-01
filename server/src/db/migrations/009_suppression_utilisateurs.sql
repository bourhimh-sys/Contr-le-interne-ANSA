-- Suppression des comptes utilisateurs : un compte qui a déjà saisi ou validé des données est retiré (connexion impossible,
-- adresse libérée) mais son nom reste dans l'historique ; un compte sans aucune saisie est supprimé définitivement.
ALTER TABLE users ADD COLUMN deleted_at TIMESTAMPTZ;
