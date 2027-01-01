-- Corbeille : toute suppression faite depuis l'application conserve une copie complète des lignes supprimées
-- (élément principal et éléments rattachés) pour permettre sa restauration. Aucune donnée existante n'est modifiée.
CREATE TABLE deleted_records (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  entity      TEXT NOT NULL,                 -- type d'élément (ex. expenses, players)
  entity_id   INT NOT NULL,
  label       TEXT NOT NULL,                 -- libellé lisible au moment de la suppression
  summary     JSONB NOT NULL DEFAULT '[]',   -- [{name, count}] : ce qui a été supprimé avec
  rows        JSONB NOT NULL,                -- [{table, rows:[...]}] dans l'ordre parents -> enfants
  relinks     JSONB NOT NULL DEFAULT '[]',   -- liens remis à vide par la suppression : [{table, col, pairs:[[id, valeur]]}]
  reason      TEXT,
  deleted_by  INT REFERENCES users(id),
  deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  restored_at TIMESTAMPTZ,
  restored_by INT REFERENCES users(id)
);
CREATE INDEX deleted_records_club ON deleted_records(club_id, deleted_at DESC);
