-- =====================================================================
-- Migration 005 — Archives et comptes rendus : documents, passages, décisions / actions / problèmes,
-- suivi dans le temps, liens (proposés puis confirmés) vers finances, KPI et plans d'action, journal d'accès.
-- Migration additive : aucune donnée existante n'est modifiée ou supprimée.
-- =====================================================================

CREATE TABLE meeting_documents (
  id                SERIAL PRIMARY KEY,
  club_id           INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  title             TEXT NOT NULL,
  meeting_type      TEXT,                                 -- NULL = non renseigné
  meeting_date      DATE,
  participants      TEXT[] NOT NULL DEFAULT '{}',
  service           TEXT,
  author            TEXT,
  attachment_id     INT NOT NULL REFERENCES attachments(id),
  file_sha256       TEXT NOT NULL,
  filename          TEXT NOT NULL,
  mime              TEXT NOT NULL,
  method            TEXT NOT NULL CHECK (method IN ('texte','ocr','mixte','vide','docx','txt')),
  quality           NUMERIC(4,2),
  pages             JSONB NOT NULL DEFAULT '[]',          -- [{page, text, method, confidence}]
  summary           JSONB,                                 -- synthèse automatique (étiquetée, à vérifier)
  keywords          TEXT[] NOT NULL DEFAULT '{}',
  themes            TEXT[] NOT NULL DEFAULT '{}',
  metadata_prov     JSONB NOT NULL DEFAULT '{}',          -- provenance des métadonnées lues dans le document
  warnings          TEXT[] NOT NULL DEFAULT '{}',
  processing_status TEXT NOT NULL DEFAULT 'analyse' CHECK (processing_status IN ('analyse','en_revision','valide','illisible')),
  confidentiality   TEXT NOT NULL DEFAULT 'interne' CHECK (confidentiality IN ('interne','comite','restreint','confidentiel')),
  allowed_roles     TEXT[] NOT NULL DEFAULT '{}',          -- restriction supplémentaire facultative
  created_by        INT REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by        INT REFERENCES users(id),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by      INT REFERENCES users(id),
  validated_at      TIMESTAMPTZ
);
CREATE INDEX meeting_documents_club ON meeting_documents(club_id, meeting_date);
CREATE INDEX meeting_documents_hash ON meeting_documents(club_id, file_sha256);

-- Passages indexés pour la recherche (chaque réponse cite document, page et passage)
CREATE TABLE meeting_chunks (
  id          SERIAL PRIMARY KEY,
  document_id INT NOT NULL REFERENCES meeting_documents(id) ON DELETE CASCADE,
  page        INT,
  position    INT NOT NULL,
  text        TEXT NOT NULL
);
CREATE INDEX meeting_chunks_doc ON meeting_chunks(document_id);

-- Éléments extraits : décisions, actions, problèmes, risques, propositions (non décisionnelles)
CREATE TABLE meeting_items (
  id                 SERIAL PRIMARY KEY,
  club_id            INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  document_id        INT NOT NULL REFERENCES meeting_documents(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('decision','action','probleme','risque','proposition')),
  text               TEXT NOT NULL,
  source_passage     TEXT NOT NULL,                       -- passage exact du document
  page               INT,
  position           INT,
  confidence         NUMERIC(4,2),
  nature             TEXT NOT NULL DEFAULT 'fait' CHECK (nature IN ('fait','synthese','interpretation')),
  status             TEXT CHECK (status IN ('a_confirmer','validee','en_cours','realisee','reportee','annulee','a_faire')),
  responsible        TEXT,                                -- uniquement s'il est explicitement mentionné
  due_date           DATE,                                -- uniquement si elle est explicitement mentionnée
  due_text           TEXT,                                -- échéance telle qu'écrite
  priority           TEXT CHECK (priority IN ('haute','moyenne','basse')),
  amount_cents       BIGINT,
  financial_impact   BOOLEAN NOT NULL DEFAULT FALSE,
  needs_committee    BOOLEAN NOT NULL DEFAULT FALSE,
  theme              TEXT,
  service            TEXT,
  validation_status  TEXT NOT NULL DEFAULT 'propose' CHECK (validation_status IN ('propose','confirme','rejete')),
  validated_by       INT REFERENCES users(id),
  validated_at       TIMESTAMPTZ,
  follow_up_comment  TEXT,
  proof_attachment_id INT REFERENCES attachments(id),
  parent_item_id     INT REFERENCES meeting_items(id) ON DELETE SET NULL,
  action_id          INT REFERENCES actions(id) ON DELETE SET NULL,   -- plan d'action de gouvernance créé à partir de l'élément
  created_by         INT REFERENCES users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX meeting_items_doc ON meeting_items(document_id);
CREATE INDEX meeting_items_club ON meeting_items(club_id, kind, validation_status);

-- Historique des modifications d'un élément (qui, quand, avant / après)
CREATE TABLE meeting_item_history (
  id       SERIAL PRIMARY KEY,
  item_id  INT NOT NULL REFERENCES meeting_items(id) ON DELETE CASCADE,
  user_id  INT REFERENCES users(id),
  at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  action   TEXT NOT NULL,
  before   JSONB,
  after    JSONB,
  comment  TEXT
);

-- Liens proposés puis confirmés par un utilisateur habilité (aucune écriture comptable n'est créée)
CREATE TABLE meeting_item_links (
  id           SERIAL PRIMARY KEY,
  item_id      INT NOT NULL REFERENCES meeting_items(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('expense','revenue','contract','budget_category','kpi','action')),
  target_id    INT NOT NULL,
  target_label TEXT NOT NULL,
  reason       TEXT,
  status       TEXT NOT NULL DEFAULT 'propose' CHECK (status IN ('propose','confirme','rejete')),
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by   INT REFERENCES users(id),
  decided_at   TIMESTAMPTZ,
  UNIQUE (item_id, target_type, target_id)
);

-- Suivi des décisions et actions antérieures d'après les documents ultérieurs (toujours à valider)
CREATE TABLE meeting_followups (
  id          SERIAL PRIMARY KEY,
  item_id     INT NOT NULL REFERENCES meeting_items(id) ON DELETE CASCADE,
  document_id INT NOT NULL REFERENCES meeting_documents(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('mentionnee','realisee_declaree','modifiee','annulee','reportee','en_cours_declaree','contradiction')),
  passage     TEXT NOT NULL,
  page        INT,
  score       NUMERIC(4,2),
  status      TEXT NOT NULL DEFAULT 'a_valider' CHECK (status IN ('a_valider','confirme','rejete')),
  decided_by  INT REFERENCES users(id),
  decided_at  TIMESTAMPTZ,
  UNIQUE (item_id, document_id, passage)
);

-- Journal des accès aux documents (consultation, téléchargement, recherche, export)
CREATE TABLE document_access_log (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id     INT REFERENCES users(id),
  document_id INT REFERENCES meeting_documents(id) ON DELETE SET NULL,
  action      TEXT NOT NULL CHECK (action IN ('consultation','telechargement','recherche','export')),
  detail      TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX document_access_log_doc ON document_access_log(document_id, at);

-- Plans d'action : origine documentaire (facultative)
ALTER TABLE actions ADD COLUMN source_item_id INT REFERENCES meeting_items(id) ON DELETE SET NULL;
