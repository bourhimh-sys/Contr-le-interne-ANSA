-- =====================================================================
-- Migration 003 — Compétitions détaillées et import des feuilles de match
-- =====================================================================

-- Fiche compétition complète
ALTER TABLE competitions
  ADD COLUMN type           TEXT NOT NULL DEFAULT 'championnat' CHECK (type IN ('championnat','coupe','amical','tournoi','autre')),
  ADD COLUMN category       TEXT,                 -- Seniors, U19, Féminines...
  ADD COLUMN division       TEXT,                 -- ex. Division Amateur 2, poule Sud
  ADD COLUMN organizer      TEXT,                 -- FRMF, Ligue régionale, LNFA...
  ADD COLUMN points_rules   JSONB,                -- barème propre (sinon barème du club)
  ADD COLUMN match_duration INT NOT NULL DEFAULT 90 CHECK (match_duration BETWEEN 20 AND 130),
  ADD COLUMN start_date     DATE,
  ADD COLUMN end_date       DATE,
  ADD COLUMN notes          TEXT,
  ADD COLUMN sheet_names    TEXT[] NOT NULL DEFAULT '{}';   -- intitulés lus sur les feuilles de match
CREATE UNIQUE INDEX competitions_name_uniq ON competitions(club_id, season_id, team_id, lower(name));

-- Informations de match supplémentaires
ALTER TABLE matches
  ADD COLUMN round          TEXT,                 -- journée, tour
  ADD COLUMN venue          TEXT,
  ADD COLUMN referee        TEXT,
  ADD COLUMN duration       INT CHECK (duration BETWEEN 20 AND 150),
  ADD COLUMN data_origin    TEXT NOT NULL DEFAULT 'saisie' CHECK (data_origin IN ('saisie','import_feuille')),
  ADD COLUMN attachment_id  INT REFERENCES attachments(id),
  ADD COLUMN sheet_data     JSONB,                -- lecture brute de la feuille de match (traçabilité)
  ADD COLUMN notes          TEXT;

-- Détail de la participation
ALTER TABLE appearances
  ADD COLUMN starter      BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN shirt_number INT CHECK (shirt_number BETWEEN 0 AND 99),
  ADD COLUMN minute_in    INT CHECK (minute_in >= 0),
  ADD COLUMN minute_out   INT CHECK (minute_out >= 0);

-- Événements du match (côté club et adversaire)
CREATE TABLE match_events (
  id          SERIAL PRIMARY KEY,
  match_id    INT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  minute      INT CHECK (minute BETWEEN 0 AND 150),
  type        TEXT NOT NULL CHECK (type IN ('but','but_penalty','but_csc','carton_jaune','carton_rouge','remplacement')),
  ours        BOOLEAN NOT NULL,                    -- événement de notre équipe
  player_id   INT REFERENCES players(id) ON DELETE SET NULL,
  player_name TEXT,                                -- tel que lu sur la feuille
  player_in_id   INT REFERENCES players(id) ON DELETE SET NULL,   -- remplacement : entrant
  player_in_name TEXT
);
CREATE INDEX match_events_match ON match_events(match_id);

-- Noms tels qu'écrits sur les feuilles de match, mémorisés pour les imports suivants
CREATE TABLE player_aliases (
  club_id   INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  alias     TEXT NOT NULL,                         -- forme normalisée
  player_id INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (club_id, alias)
);
ALTER TABLE clubs ADD COLUMN sheet_names TEXT[] NOT NULL DEFAULT '{}';     -- noms du club sur les feuilles
ALTER TABLE players ADD COLUMN license_number TEXT;
