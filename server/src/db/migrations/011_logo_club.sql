-- Logo du club conservé dans la base (fonctionne aussi hors ligne, dans la version autonome).
-- Table séparée : le logo n'alourdit ni la lecture du club ni le journal d'audit.
CREATE TABLE club_logos (
  club_id    INT PRIMARY KEY REFERENCES clubs(id) ON DELETE CASCADE,
  mime       TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg')),
  data_b64   TEXT NOT NULL CHECK (length(data_b64) <= 1400000),
  sha256     TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by INT REFERENCES users(id) ON DELETE SET NULL
);
