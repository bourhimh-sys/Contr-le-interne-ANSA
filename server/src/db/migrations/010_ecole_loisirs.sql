-- Module « École de loisirs footballistique » : familles, enfants, inscriptions par saison, documents, échéancier,
-- paiements avec reçus numérotés, équipements et stock, éducateurs, rappels.
-- Uniquement des tables nouvelles et des contraintes élargies : aucune donnée existante n'est modifiée.
-- Les montants de l'école sont enregistrés dans les recettes et encaissements du club (une recette par échéance,
-- un encaissement par affectation de paiement) : le contrôle de gestion les voit sans double saisie ni double comptage.

-- Rôles de l'école
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%role%' LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'revenues'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%data_origin%' LOOP
    EXECUTE format('ALTER TABLE revenues DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'expenses'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%data_origin%' LOOP
    EXECUTE format('ALTER TABLE expenses DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','president','dg','finance','sport','formation','administratif','auditeur','stagiaire',
  'responsable_ecole','tresorier','educateur','equipements'));
-- origine « ecole » : recette ou dépense créée par le module École (modifiable uniquement depuis ce module)
ALTER TABLE revenues ADD CONSTRAINT revenues_data_origin_check CHECK (data_origin IN ('saisie','import','ecole'));
ALTER TABLE expenses ADD CONSTRAINT expenses_data_origin_check CHECK (data_origin IN ('saisie','import','ecole'));

-- Paramètres (une ligne par club), modifiables par l'administrateur
CREATE TABLE school_settings (
  club_id         INT PRIMARY KEY REFERENCES clubs(id) ON DELETE CASCADE,
  activity_name   TEXT NOT NULL DEFAULT 'École de loisirs footballistique',
  birth_year_min  INT NOT NULL DEFAULT 2014,
  birth_year_max  INT NOT NULL DEFAULT 2021,
  start_date      DATE,
  schedule        JSONB NOT NULL DEFAULT '[]',     -- [{jour: 3, debut: "15:00", fin: "18:00"}] (1 = lundi … 7 = dimanche)
  monthly_due_day INT NOT NULL DEFAULT 5 CHECK (monthly_due_day BETWEEN 1 AND 28),
  season_months   INT[] NOT NULL DEFAULT '{}',     -- mois de début des trimestres de licence (ex. {11,2,5})
  department_id   INT REFERENCES departments(id) ON DELETE SET NULL,
  account_id      INT REFERENCES bank_accounts(id) ON DELETE SET NULL,   -- caisse par défaut des encaissements
  payment_methods TEXT[] NOT NULL DEFAULT ARRAY['Espèces','Virement'],
  receipt_prefix  TEXT NOT NULL DEFAULT 'REC-ECO',
  reminder_text   TEXT,
  updated_by      INT REFERENCES users(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Types de frais et règle d'échéance
CREATE TABLE school_fee_types (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code         TEXT NOT NULL,
  label        TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  periodicity  TEXT NOT NULL CHECK (periodicity IN ('unique','saison','trimestre','mois')),
  -- unique / saison : dû à l'inscription ; trimestre : au début de chaque trimestre de la saison ; mois : le jour d'échéance de chaque mois
  category_id  INT NOT NULL REFERENCES categories(id),
  pass_through BOOLEAN NOT NULL DEFAULT FALSE,   -- recette dont une partie est reversée (licence, assurance) : charge saisie en dépense
  mandatory    BOOLEAN NOT NULL DEFAULT TRUE,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  sort         INT NOT NULL DEFAULT 0,
  UNIQUE (club_id, code)
);

-- Familles (représentants légaux)
CREATE TABLE school_families (
  id               SERIAL PRIMARY KEY,
  club_id          INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,                  -- ex. « Famille Alaoui »
  guardian1_name   TEXT NOT NULL,
  guardian1_role   TEXT NOT NULL DEFAULT 'père' CHECK (guardian1_role IN ('père','mère','représentant légal')),
  guardian1_phone  TEXT,
  guardian1_email  TEXT,
  guardian2_name   TEXT,
  guardian2_role   TEXT CHECK (guardian2_role IN ('père','mère','représentant légal')),
  guardian2_phone  TEXT,
  guardian2_email  TEXT,
  address          TEXT,
  id_document      TEXT CHECK (id_document IN ('CNIE','passeport','autre')),   -- type de pièce présentée (le numéro n'est pas enregistré)
  consent_data_at  DATE,                           -- consentement au traitement des données (loi 09-08)
  consent_image    BOOLEAN NOT NULL DEFAULT FALSE, -- droit à l'image
  notes            TEXT,
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enfants (identité stable) ; chaque enfant est aussi un joueur de sa catégorie (présences, évaluations)
CREATE TABLE school_children (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,                       -- identifiant unique (ENF-2026-0001)
  family_id   INT NOT NULL REFERENCES school_families(id),
  last_name   TEXT NOT NULL,
  first_name  TEXT NOT NULL,
  birth_date  DATE NOT NULL,
  player_id   INT UNIQUE REFERENCES players(id) ON DELETE SET NULL,
  notes       TEXT,
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, code)
);

-- Inscription d'un enfant pour une saison
CREATE TABLE school_enrollments (
  id                SERIAL PRIMARY KEY,
  club_id           INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  child_id          INT NOT NULL REFERENCES school_children(id) ON DELETE CASCADE,
  season_id         INT NOT NULL REFERENCES seasons(id),
  youth_category_id INT REFERENCES youth_categories(id),
  enrolled_on       DATE NOT NULL,
  status            TEXT NOT NULL DEFAULT 'dossier_en_cours' CHECK (status IN ('dossier_en_cours','complet','actif','suspendu','termine')),
  insurance_status  TEXT NOT NULL DEFAULT 'a_souscrire' CHECK (insurance_status IN ('a_souscrire','en_cours','valide','expiree')),
  insurance_until   DATE,
  license_status    TEXT NOT NULL DEFAULT 'a_demander' CHECK (license_status IN ('a_demander','demandee','valide','expiree')),
  license_number    TEXT,
  license_until     DATE,
  left_on           DATE,
  notes             TEXT,
  created_by        INT REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (child_id, season_id)
);

-- Pièces du dossier
CREATE TABLE school_documents (
  id            SERIAL PRIMARY KEY,
  enrollment_id INT NOT NULL REFERENCES school_enrollments(id) ON DELETE CASCADE,
  doc_type      TEXT NOT NULL CHECK (doc_type IN ('contrat','photos','piece_identite','autorisation','certificat_medical')),
  status        TEXT NOT NULL DEFAULT 'manquant' CHECK (status IN ('manquant','recu','refuse')),
  received_on   DATE,
  expires_on    DATE,
  attachment_id INT REFERENCES attachments(id),
  medical_note  TEXT,                              -- réservé aux personnes habilitées (données de santé)
  updated_by    INT REFERENCES users(id),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (enrollment_id, doc_type)
);

-- Échéancier : une ligne par frais et par période ; chaque ligne est liée à UNE recette du club
CREATE TABLE school_charges (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  enrollment_id   INT NOT NULL REFERENCES school_enrollments(id) ON DELETE CASCADE,
  fee_type_id     INT NOT NULL REFERENCES school_fee_types(id),
  label           TEXT NOT NULL,
  period_start    DATE NOT NULL,
  period_end      DATE,
  due_date        DATE NOT NULL,
  amount_cents    BIGINT NOT NULL CHECK (amount_cents >= 0),      -- tarif
  discount_cents  BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  discount_reason TEXT,
  discount_by     INT REFERENCES users(id),
  status          TEXT NOT NULL DEFAULT 'prevue' CHECK (status IN ('prevue','facturee','annulee')),
  revenue_id      INT UNIQUE REFERENCES revenues(id),
  cancel_reason   TEXT,
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (enrollment_id, fee_type_id, period_start),
  CHECK (discount_cents <= amount_cents)
);

-- Paiements des familles (un reçu numéroté par paiement) et leur affectation aux échéances
CREATE TABLE school_payments (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  family_id    INT NOT NULL REFERENCES school_families(id),
  receipt_no   TEXT NOT NULL,
  paid_on      DATE NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  method       TEXT NOT NULL,
  account_id   INT NOT NULL REFERENCES bank_accounts(id),
  reference    TEXT,
  payer_name   TEXT,
  notes        TEXT,
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at  TIMESTAMPTZ,                     -- un reçu annulé garde son numéro (jamais réutilisé)
  cancelled_by  INT REFERENCES users(id),
  cancel_reason TEXT,
  UNIQUE (club_id, receipt_no)
);
CREATE TABLE school_payment_allocations (
  id          SERIAL PRIMARY KEY,
  payment_id  INT NOT NULL REFERENCES school_payments(id) ON DELETE CASCADE,
  charge_id   INT NOT NULL REFERENCES school_charges(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  revenue_receipt_id INT UNIQUE REFERENCES revenue_receipts(id) ON DELETE CASCADE,
  UNIQUE (payment_id, charge_id)
);

-- Équipements : articles et mouvements de stock
CREATE TABLE school_items (
  id               SERIAL PRIMARY KEY,
  club_id          INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  reference        TEXT NOT NULL,
  designation      TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'tenue' CHECK (kind IN ('tenue','materiel')),
  size             TEXT,
  unit_cost_cents  BIGINT CHECK (unit_cost_cents >= 0),
  sale_price_cents BIGINT CHECK (sale_price_cents >= 0),
  supplier         TEXT,
  min_quantity     INT NOT NULL DEFAULT 0,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (club_id, reference, size)
);
CREATE TABLE school_stock_moves (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  item_id         INT NOT NULL REFERENCES school_items(id),
  move_date       DATE NOT NULL,
  type            TEXT NOT NULL CHECK (type IN ('achat','remise','retour','ajustement')),
  quantity        INT NOT NULL,                    -- positif : entrée ; négatif : sortie
  unit_cost_cents BIGINT,
  enrollment_id   INT REFERENCES school_enrollments(id) ON DELETE SET NULL,
  charge_id       INT REFERENCES school_charges(id) ON DELETE SET NULL,   -- frais « tenue » correspondant (jamais refacturé)
  expense_id      INT UNIQUE REFERENCES expenses(id),                     -- dépense créée pour l'achat (une seule fois)
  supplier        TEXT,
  notes           TEXT,
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (type <> 'remise' OR (enrollment_id IS NOT NULL AND quantity < 0))
);

-- Éducateurs et catégories encadrées
CREATE TABLE school_educators (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  full_name   TEXT NOT NULL,
  phone       TEXT,
  user_id     INT REFERENCES users(id) ON DELETE SET NULL,
  category_ids INT[] NOT NULL DEFAULT '{}',
  active      BOOLEAN NOT NULL DEFAULT TRUE
);

-- Rappels aux parents : préparés, validés par le responsable, puis envoyés (manuellement)
CREATE TABLE school_reminders (
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  family_id    INT NOT NULL REFERENCES school_families(id) ON DELETE CASCADE,
  amount_cents BIGINT NOT NULL,
  message      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'a_valider' CHECK (status IN ('a_valider','valide','envoye','annule')),
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by INT REFERENCES users(id),
  validated_at TIMESTAMPTZ,
  sent_at      TIMESTAMPTZ,
  channel      TEXT
);

-- Séances : type (entraînement, match, tournoi) et horaires
ALTER TABLE training_sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'entrainement' CHECK (kind IN ('entrainement','match','tournoi'));
ALTER TABLE training_sessions ADD COLUMN start_time TEXT;
ALTER TABLE training_sessions ADD COLUMN end_time TEXT;
ALTER TABLE training_sessions ADD COLUMN opponent TEXT;

CREATE INDEX school_charges_enr ON school_charges(enrollment_id);
CREATE INDEX school_alloc_charge ON school_payment_allocations(charge_id);
CREATE INDEX school_moves_item ON school_stock_moves(item_id);
