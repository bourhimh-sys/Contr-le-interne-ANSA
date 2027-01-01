-- =====================================================================
-- Migration 004 — Import fiable des feuilles de match : brouillons, validation par parties, traçabilité
-- Migration additive : aucune table ni colonne existante n'est supprimée ou modifiée de façon destructive.
-- Les matchs déjà importés avec l'ancien module restent intacts (data_origin = 'import_feuille', sheet_data).
-- =====================================================================

CREATE TABLE match_sheet_imports (
  id                 SERIAL PRIMARY KEY,
  club_id            INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  season_id          INT NOT NULL REFERENCES seasons(id),
  match_id           INT REFERENCES matches(id) ON DELETE SET NULL,   -- match ciblé ou créé à la validation
  target_match_id    INT REFERENCES matches(id) ON DELETE SET NULL,   -- match choisi avant l'import (contrôle de correspondance)
  attachment_id      INT NOT NULL REFERENCES attachments(id),          -- PDF original conservé
  file_sha256        TEXT NOT NULL,
  filename           TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','partiel','valide','annule','remplace')),
  method             TEXT NOT NULL CHECK (method IN ('texte','ocr','mixte','vide')),
  quality            NUMERIC(4,2),                                     -- confiance moyenne de lecture (0 à 1)
  extraction         JSONB NOT NULL,                                   -- lecture brute (jamais modifiée)
  draft              JSONB NOT NULL,                                   -- brouillon corrigé par l'utilisateur
  checks             JSONB NOT NULL DEFAULT '[]',
  corrections        JSONB NOT NULL DEFAULT '[]',                      -- différences lecture → valeurs retenues
  validated_sections TEXT[] NOT NULL DEFAULT '{}',
  replaced_by        INT REFERENCES match_sheet_imports(id),
  created_by         INT REFERENCES users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by         INT REFERENCES users(id),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by       INT REFERENCES users(id),
  validated_at       TIMESTAMPTZ
);
CREATE INDEX match_sheet_imports_club ON match_sheet_imports(club_id, status);
CREATE INDEX match_sheet_imports_hash ON match_sheet_imports(club_id, file_sha256);
CREATE INDEX match_sheet_imports_match ON match_sheet_imports(match_id);

-- Historique des validations (qui a validé quoi, quand, avec quelles valeurs)
CREATE TABLE match_sheet_validations (
  id         SERIAL PRIMARY KEY,
  import_id  INT NOT NULL REFERENCES match_sheet_imports(id) ON DELETE CASCADE,
  sections   TEXT[] NOT NULL,
  values     JSONB NOT NULL,          -- valeurs enregistrées dans les statistiques officielles
  previous   JSONB,                   -- valeurs officielles remplacées (ré-import), conservées
  user_id    INT REFERENCES users(id),
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lien des données officielles avec l'import qui les a produites
ALTER TABLE matches      ADD COLUMN import_id INT REFERENCES match_sheet_imports(id) ON DELETE SET NULL;
ALTER TABLE match_events ADD COLUMN import_id INT REFERENCES match_sheet_imports(id) ON DELETE SET NULL;
ALTER TABLE appearances  ADD COLUMN import_id INT REFERENCES match_sheet_imports(id) ON DELETE SET NULL;
