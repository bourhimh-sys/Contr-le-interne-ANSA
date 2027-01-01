-- =====================================================================
-- Migration 001 — Schéma initial
-- Contrôle de gestion et pilotage de la performance d'un club de football
-- Montants : BIGINT en centimes de dirham (aucune erreur d'arrondi flottant)
-- Dates : DATE / TIMESTAMPTZ (affichage JJ/MM/AAAA, fuseau Africa/Casablanca)
-- =====================================================================

CREATE TABLE clubs (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  short_name    TEXT,
  level         TEXT NOT NULL DEFAULT 'amateur' CHECK (level IN ('amateur','semi_professionnel','professionnel')),
  logo_url      TEXT,
  primary_color TEXT DEFAULT '#0f5132',
  address       TEXT,
  phone         TEXT,
  email         TEXT,
  currency      TEXT NOT NULL DEFAULT 'MAD',
  is_demo       BOOLEAN NOT NULL DEFAULT FALSE,     -- données de démonstration fictives
  modules       JSONB NOT NULL DEFAULT '{"sport":true,"formation":true,"gouvernance":true}',
  points_rules  JSONB NOT NULL DEFAULT '{"win":3,"draw":1,"loss":0}',
  data_retention_years INT NOT NULL DEFAULT 10,     -- conservation des pièces (paramétrable)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  club_id       INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  email         TEXT NOT NULL UNIQUE,
  full_name     TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','president','dg','finance','sport','formation','administratif','auditeur')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  ip          TEXT
);

CREATE TABLE audit_log (
  id         BIGSERIAL PRIMARY KEY,
  club_id    INT REFERENCES clubs(id) ON DELETE CASCADE,
  user_id    INT REFERENCES users(id) ON DELETE SET NULL,
  user_label TEXT,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  action     TEXT NOT NULL,          -- create | update | delete | validate | approve | login | import | close ...
  entity     TEXT NOT NULL,
  entity_id  TEXT,
  before     JSONB,
  after      JSONB,
  reason     TEXT,
  ip         TEXT
);
CREATE INDEX audit_club_at ON audit_log(club_id, at DESC);

CREATE TABLE seasons (
  id         SERIAL PRIMARY KEY,
  club_id    INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  status     TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','cloturee')),
  UNIQUE (club_id, label),
  CHECK (end_date > start_date)
);

-- État de saisie / clôture mensuelle : sert à qualifier la fiabilité des KPI
CREATE TABLE periods (
  club_id   INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  month     DATE NOT NULL,             -- 1er jour du mois
  status    TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','saisie_complete','cloturee')),
  updated_by INT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, month)
);

CREATE TABLE departments (
  id      SERIAL PRIMARY KEY,
  club_id INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  active  BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (club_id, name)
);

-- Catégories budgétaires modifiables (aucune catégorie codée en dur dans le code)
CREATE TABLE categories (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('recette','depense')),
  code         TEXT NOT NULL,
  name         TEXT NOT NULL,
  is_personnel BOOLEAN NOT NULL DEFAULT FALSE,   -- entre dans la masse salariale (KPI F5)
  is_operating BOOLEAN NOT NULL DEFAULT TRUE,    -- recette d'exploitation (KPI F5)
  is_sport     BOOLEAN NOT NULL DEFAULT FALSE,   -- dépense sportive (coût par point)
  is_youth     BOOLEAN NOT NULL DEFAULT FALSE,   -- dépense de formation
  is_transfer  BOOLEAN NOT NULL DEFAULT FALSE,   -- revenus de transferts (suivis séparément)
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  sort         INT NOT NULL DEFAULT 0,
  UNIQUE (club_id, kind, code)
);

CREATE TABLE third_parties (
  id      SERIAL PRIMARY KEY,
  club_id INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  type    TEXT NOT NULL DEFAULT 'autre' CHECK (type IN ('sponsor','institution','fournisseur','joueur','staff','supporter','autre')),
  ice     TEXT,          -- Identifiant Commun de l'Entreprise (facultatif)
  contact TEXT,
  UNIQUE (club_id, name)
);

CREATE TABLE attachments (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  filename     TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size         INT NOT NULL,
  storage_name TEXT NOT NULL UNIQUE,
  sha256       TEXT NOT NULL,
  uploaded_by  INT REFERENCES users(id),
  uploaded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Budget
CREATE TABLE budgets (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  season_id   INT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, season_id, name)
);

-- Versions successives : une version approuvée est figée. Toute révision crée une nouvelle version avec motif.
CREATE TABLE budget_versions (
  id          SERIAL PRIMARY KEY,
  budget_id   INT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
  version_no  INT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','soumis','approuve','remplace','rejete')),
  reason      TEXT,
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  approved_by INT REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  UNIQUE (budget_id, version_no)
);

CREATE TABLE budget_lines (
  id            SERIAL PRIMARY KEY,
  version_id    INT NOT NULL REFERENCES budget_versions(id) ON DELETE CASCADE,
  category_id   INT NOT NULL REFERENCES categories(id),
  department_id INT REFERENCES departments(id),
  month         DATE NOT NULL,
  amount_cents  BIGINT NOT NULL CHECK (amount_cents >= 0)
);
CREATE UNIQUE INDEX budget_lines_uniq ON budget_lines(version_id, category_id, COALESCE(department_id,0), month);

-- ---------------------------------------------------------------- Contrats et engagements
CREATE TABLE contracts (
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('sponsoring','joueur','staff','fournisseur','subvention','autre')),
  title          TEXT NOT NULL,
  third_party_id INT REFERENCES third_parties(id),
  direction      TEXT NOT NULL CHECK (direction IN ('recette','depense')),
  start_date     DATE NOT NULL,
  end_date       DATE,
  renewal_date   DATE,
  total_cents    BIGINT NOT NULL CHECK (total_cents >= 0),
  signed_on      DATE,
  status         TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('en_negociation','actif','termine','resilie')),
  attachment_id  INT REFERENCES attachments(id),
  notes          TEXT,
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Trésorerie
CREATE TABLE bank_accounts (
  id                    SERIAL PRIMARY KEY,
  club_id               INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  type                  TEXT NOT NULL CHECK (type IN ('banque','caisse')),
  bank_name             TEXT,
  opening_date          DATE NOT NULL,
  opening_balance_cents BIGINT NOT NULL,
  active                BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (club_id, name)
);

-- Montants indisponibles (nantissement, fonds affectés, provision bloquée...)
CREATE TABLE account_restrictions (
  id           SERIAL PRIMARY KEY,
  account_id   INT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  reason       TEXT NOT NULL,
  start_date   DATE NOT NULL,
  end_date     DATE
);

-- ---------------------------------------------------------------- Imports
CREATE TABLE import_batches (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('recettes','depenses','mouvements')),
  filename    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'previsualise' CHECK (status IN ('previsualise','valide','annule')),
  account_id  INT REFERENCES bank_accounts(id),
  rows        JSONB NOT NULL,       -- lignes analysées (valeurs + erreurs + doublons)
  summary     JSONB NOT NULL,
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by INT REFERENCES users(id),
  validated_at TIMESTAMPTZ
);

CREATE TABLE category_mappings (
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('recette','depense')),
  external_label TEXT NOT NULL,
  category_id    INT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  UNIQUE (club_id, kind, external_label)
);

-- ---------------------------------------------------------------- Recettes / créances
CREATE TABLE revenues (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  reference       TEXT NOT NULL,
  op_date         DATE NOT NULL,
  category_id     INT NOT NULL REFERENCES categories(id),
  third_party_id  INT REFERENCES third_parties(id),
  department_id   INT REFERENCES departments(id),
  contract_id     INT REFERENCES contracts(id),
  planned_cents   BIGINT CHECK (planned_cents >= 0),        -- prévu (peut être inconnu)
  due_cents       BIGINT CHECK (due_cents >= 0),            -- facturé / dû : NULL tant que non exigible
  due_date        DATE,
  payment_method  TEXT,
  attachment_id   INT REFERENCES attachments(id),
  notes           TEXT,
  cancelled       BOOLEAN NOT NULL DEFAULT FALSE,
  data_origin     TEXT NOT NULL DEFAULT 'saisie' CHECK (data_origin IN ('saisie','import')),
  import_batch_id INT REFERENCES import_batches(id),
  validated_by    INT REFERENCES users(id),
  validated_at    TIMESTAMPTZ,
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, reference)
);

CREATE TABLE revenue_receipts (       -- encaissements (paiements partiels possibles)
  id           SERIAL PRIMARY KEY,
  revenue_id   INT NOT NULL REFERENCES revenues(id) ON DELETE CASCADE,
  receipt_date DATE NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  account_id   INT NOT NULL REFERENCES bank_accounts(id),
  method       TEXT,
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Dépenses / dettes
CREATE TABLE expenses (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  reference       TEXT NOT NULL,
  third_party_id  INT REFERENCES third_parties(id),
  category_id     INT NOT NULL REFERENCES categories(id),
  department_id   INT REFERENCES departments(id),
  contract_id     INT REFERENCES contracts(id),
  youth_category_id INT,
  commitment_date DATE NOT NULL,                              -- date d'engagement
  committed_cents BIGINT NOT NULL CHECK (committed_cents >= 0), -- engagé
  invoiced_cents  BIGINT CHECK (invoiced_cents >= 0),         -- facturé / comptabilisé (NULL tant que pas de facture)
  invoice_date    DATE,                                       -- date de comptabilisation
  due_date        DATE,
  approver_name   TEXT,                                       -- responsable ayant validé l'opération
  attachment_id   INT REFERENCES attachments(id),
  notes           TEXT,
  cancelled       BOOLEAN NOT NULL DEFAULT FALSE,
  data_origin     TEXT NOT NULL DEFAULT 'saisie' CHECK (data_origin IN ('saisie','import')),
  import_batch_id INT REFERENCES import_batches(id),
  validated_by    INT REFERENCES users(id),
  validated_at    TIMESTAMPTZ,
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, reference),
  CHECK ((invoiced_cents IS NULL) = (invoice_date IS NULL))
);

CREATE TABLE expense_payments (       -- décaissements
  id           SERIAL PRIMARY KEY,
  expense_id   INT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  payment_date DATE NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  account_id   INT NOT NULL REFERENCES bank_accounts(id),
  method       TEXT,
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mouvements bancaires (relevés importés ou saisis) et rapprochement
CREATE TABLE bank_movements (
  id              SERIAL PRIMARY KEY,
  account_id      INT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  mv_date         DATE NOT NULL,
  label           TEXT NOT NULL,
  amount_cents    BIGINT NOT NULL CHECK (amount_cents <> 0),  -- signé : + entrée / - sortie
  external_ref    TEXT,
  data_origin     TEXT NOT NULL DEFAULT 'saisie' CHECK (data_origin IN ('saisie','import')),
  import_batch_id INT REFERENCES import_batches(id),
  receipt_id      INT UNIQUE REFERENCES revenue_receipts(id) ON DELETE SET NULL,
  payment_id      INT UNIQUE REFERENCES expense_payments(id) ON DELETE SET NULL,
  reconciled_by   INT REFERENCES users(id),
  reconciled_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (receipt_id IS NULL OR payment_id IS NULL)
);

-- ---------------------------------------------------------------- KPI
CREATE TABLE kpi_definitions (
  id            SERIAL PRIMARY KEY,
  club_id       INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  family        TEXT NOT NULL CHECK (family IN ('financier','sportif','formation','gouvernance')),
  name          TEXT NOT NULL,
  definition    TEXT NOT NULL,
  formula       TEXT NOT NULL,
  unit          TEXT NOT NULL CHECK (unit IN ('MAD','%','nombre','points','minutes','MAD/point','MAD/joueur')),
  frequency     TEXT NOT NULL DEFAULT 'mensuelle',
  direction     TEXT NOT NULL CHECK (direction IN ('hausse_favorable','baisse_favorable','neutre')),
  variance_mode TEXT NOT NULL CHECK (variance_mode IN ('valeur','points','pourcentage')),
  source        TEXT NOT NULL,
  interpretation TEXT,
  responsible   TEXT,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (club_id, code)
);

-- Objectifs : jamais inventés. Historique conservé (pas de mise à jour, nouvelle ligne).
CREATE TABLE kpi_targets (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kpi_code     TEXT NOT NULL,
  season_id    INT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  target_value NUMERIC(18,4) NOT NULL,
  rationale    TEXT,
  status       TEXT NOT NULL DEFAULT 'propose' CHECK (status IN ('propose','approuve','remplace','rejete')),
  proposed_by  INT REFERENCES users(id),
  proposed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by  INT REFERENCES users(id),
  approved_at  TIMESTAMPTZ
);

CREATE TABLE kpi_reviews (            -- commentaire / validation / action par KPI et par mois
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kpi_code     TEXT NOT NULL,
  month        DATE NOT NULL,
  comment      TEXT,
  corrective_action TEXT,
  validation_status TEXT NOT NULL DEFAULT 'a_valider' CHECK (validation_status IN ('a_valider','valide','conteste')),
  validated_by INT REFERENCES users(id),
  validated_at TIMESTAMPTZ,
  updated_by   INT REFERENCES users(id),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, kpi_code, month)
);

-- ---------------------------------------------------------------- Gouvernance / actions
CREATE TABLE actions (
  id                  SERIAL PRIMARY KEY,
  club_id             INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  strategic_objective TEXT,
  responsible         TEXT NOT NULL,
  responsible_user_id INT REFERENCES users(id),
  decision_date       DATE NOT NULL,
  due_date            DATE NOT NULL,
  budget_cents        BIGINT CHECK (budget_cents >= 0),
  status              TEXT NOT NULL DEFAULT 'planifiee' CHECK (status IN ('planifiee','en_cours','realisee','abandonnee')),
  expected_result     TEXT,
  actual_result       TEXT,
  comment             TEXT,
  attachment_id       INT REFERENCES attachments(id),
  next_action         TEXT,
  is_corrective       BOOLEAN NOT NULL DEFAULT FALSE,
  alert_id            INT,
  completed_at        DATE,
  created_by          INT REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Rapports attendus (pour le taux de transmission des rapports)
CREATE TABLE report_obligations (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  recipient   TEXT,
  due_date    DATE NOT NULL,
  submitted_on DATE,
  notes       TEXT
);

-- Contrôles d'achats (pour le taux de conformité des achats contrôlés)
CREATE TABLE purchase_controls (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  expense_id  INT REFERENCES expenses(id) ON DELETE SET NULL,
  control_date DATE NOT NULL,
  compliant   BOOLEAN NOT NULL,
  findings    TEXT,
  controller  TEXT
);

-- ---------------------------------------------------------------- Alertes
CREATE TABLE alert_rules (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('tresorerie_min','depassement_budget','creance_echue','dette_echue','contrat_echeance','ecart_prevision','rapport_retard','action_retard','kpi_seuil')),
  label       TEXT NOT NULL,
  kpi_code    TEXT,
  threshold   NUMERIC(18,4),        -- seuil défini par le club (aucune valeur universelle)
  comparator  TEXT CHECK (comparator IN ('<','<=','>','>=')),
  days        INT,                  -- horizon / ancienneté en jours
  priority    TEXT NOT NULL DEFAULT 'moyenne' CHECK (priority IN ('haute','moyenne','basse')),
  responsible_user_id INT REFERENCES users(id),
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE alerts (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  rule_id      INT REFERENCES alert_rules(id) ON DELETE SET NULL,
  dedup_key    TEXT NOT NULL,
  kpi_code     TEXT,
  priority     TEXT NOT NULL,
  detected_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason       TEXT NOT NULL,
  responsible_user_id INT REFERENCES users(id),
  due_date     DATE,
  action       TEXT,
  status       TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','en_cours','resolue','ignoree')),
  resolved_at  TIMESTAMPTZ,
  UNIQUE (club_id, dedup_key)
);

CREATE TABLE alert_history (
  id        SERIAL PRIMARY KEY,
  alert_id  INT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id   INT REFERENCES users(id),
  change    JSONB NOT NULL
);

-- ---------------------------------------------------------------- Sport
CREATE TABLE teams (
  id      SERIAL PRIMARY KEY,
  club_id INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,                     -- Équipe première, U19, Féminines...
  is_first_team BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (club_id, name)
);

CREATE TABLE youth_categories (
  id      SERIAL PRIMARY KEY,
  club_id INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  age_min INT,
  age_max INT,
  department_id INT REFERENCES departments(id),
  UNIQUE (club_id, name)
);
ALTER TABLE expenses ADD CONSTRAINT expenses_youth_fk FOREIGN KEY (youth_category_id) REFERENCES youth_categories(id);

CREATE TABLE players (
  id                SERIAL PRIMARY KEY,
  club_id           INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  full_name         TEXT NOT NULL,
  birth_year        INT,
  position          TEXT,
  team_id           INT REFERENCES teams(id),
  youth_category_id INT REFERENCES youth_categories(id),
  from_academy      BOOLEAN NOT NULL DEFAULT FALSE,  -- issu de la formation du club
  joined_on         DATE,
  left_on           DATE,
  active            BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE competitions (
  id        SERIAL PRIMARY KEY,
  club_id   INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  season_id INT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  team_id   INT NOT NULL REFERENCES teams(id),
  name      TEXT NOT NULL
);

CREATE TABLE matches (
  id             SERIAL PRIMARY KEY,
  competition_id INT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  match_date     DATE NOT NULL,
  opponent       TEXT NOT NULL,
  home           BOOLEAN NOT NULL DEFAULT TRUE,
  goals_for      INT CHECK (goals_for >= 0),      -- NULL = match non joué / score non saisi
  goals_against  INT CHECK (goals_against >= 0),
  minutes_complete BOOLEAN NOT NULL DEFAULT FALSE, -- feuille de match saisie entièrement
  CHECK ((goals_for IS NULL) = (goals_against IS NULL))
);

CREATE TABLE appearances (
  match_id  INT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_id INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  minutes   INT NOT NULL CHECK (minutes BETWEEN 0 AND 130),
  PRIMARY KEY (match_id, player_id)
);

-- Disponibilité : le statut est visible des gestionnaires, la note médicale uniquement des rôles autorisés
CREATE TABLE availability (
  id           SERIAL PRIMARY KEY,
  player_id    INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  start_date   DATE NOT NULL,
  end_date     DATE,
  status       TEXT NOT NULL CHECK (status IN ('indisponible','suspendu','autre')),
  medical_note TEXT,
  created_by   INT REFERENCES users(id)
);

-- ---------------------------------------------------------------- Formation
CREATE TABLE training_sessions (
  id                SERIAL PRIMARY KEY,
  youth_category_id INT NOT NULL REFERENCES youth_categories(id) ON DELETE CASCADE,
  session_date      DATE NOT NULL,
  theme             TEXT
);

CREATE TABLE attendances (
  session_id INT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
  player_id  INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  present    BOOLEAN NOT NULL,
  PRIMARY KEY (session_id, player_id)
);

CREATE TABLE evaluations (
  id         SERIAL PRIMARY KEY,
  player_id  INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  eval_date  DATE NOT NULL,
  score      NUMERIC(4,1) CHECK (score BETWEEN 0 AND 20),
  evaluator  TEXT,
  comment    TEXT
);

CREATE TABLE player_moves (     -- promotions, départs, changements de catégorie
  id            SERIAL PRIMARY KEY,
  player_id     INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  move_date     DATE NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('promotion_equipe_premiere','changement_categorie','depart','arrivee')),
  from_label    TEXT,
  to_label      TEXT,
  notes         TEXT
);

-- ---------------------------------------------------------------- Rapports
CREATE TABLE reports (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  season_id    INT NOT NULL REFERENCES seasons(id),
  month        DATE NOT NULL,
  department_id INT REFERENCES departments(id),
  filters      JSONB NOT NULL DEFAULT '{}',
  snapshot     JSONB NOT NULL,        -- données figées au moment de la génération
  status       TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','valide')),
  generated_by INT REFERENCES users(id),
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by INT REFERENCES users(id),
  validated_at TIMESTAMPTZ
);

CREATE INDEX rev_club_date ON revenues(club_id, op_date);
CREATE INDEX exp_club_date ON expenses(club_id, commitment_date);
CREATE INDEX rcpt_date ON revenue_receipts(receipt_date);
CREATE INDEX pay_date ON expense_payments(payment_date);
