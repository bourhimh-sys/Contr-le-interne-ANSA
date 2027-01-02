-- Contrôle des dépenses : une dépense se paie après validation par une personne habilitée, autre que celle qui l'a saisie (l'administrateur peut
-- valider ses propres saisies, avec trace au journal). Migration additive : aucune dépense ni aucun paiement existant n'est modifié.
CREATE TABLE expense_rules (
  club_id               INT PRIMARY KEY REFERENCES clubs(id) ON DELETE CASCADE,
  validation            BOOLEAN NOT NULL DEFAULT TRUE,                              -- validation obligatoire avant paiement
  validation_from_cents BIGINT  NOT NULL DEFAULT 0 CHECK (validation_from_cents >= 0),  -- en dessous : pas de validation
  receipt_from_cents    BIGINT  CHECK (receipt_from_cents >= 0),                    -- pièce obligatoire à partir de ce montant ; vide : jamais bloquante
  updated_by            INT REFERENCES users(id) DEFERRABLE INITIALLY IMMEDIATE,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE expenses ADD COLUMN rejected_by   INT REFERENCES users(id) DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE expenses ADD COLUMN rejected_at   TIMESTAMPTZ;
ALTER TABLE expenses ADD COLUMN reject_reason TEXT;
