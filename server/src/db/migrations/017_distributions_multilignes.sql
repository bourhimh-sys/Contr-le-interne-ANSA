-- Distributions à plusieurs articles : motif, responsable qui reçoit, annulation tracée.
--
-- Migration additive : toutes les distributions déjà enregistrées restent valides, à l'identique. Une distribution ne se supprime jamais :
-- l'annuler remet les articles en stock par des mouvements inverses, la corriger l'annule et la remplace ; les deux restent dans l'historique.
ALTER TABLE store_issues ADD COLUMN reason        TEXT;                                     -- motif de la distribution
ALTER TABLE store_issues ADD COLUMN recipient     TEXT;                                     -- personne ou responsable qui reçoit pour le groupe
ALTER TABLE store_issues ADD COLUMN status        TEXT NOT NULL DEFAULT 'validee' CHECK (status IN ('validee','annulee'));
ALTER TABLE store_issues ADD COLUMN cancelled_by  INT REFERENCES users(id) DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE store_issues ADD COLUMN cancelled_at  TIMESTAMPTZ;
ALTER TABLE store_issues ADD COLUMN cancel_reason TEXT;
ALTER TABLE store_issues ADD CONSTRAINT store_issues_annulation_check CHECK ((status = 'annulee') = (cancelled_at IS NOT NULL));
