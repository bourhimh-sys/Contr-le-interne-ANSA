-- Tailles libres, anciennes commandes fournisseurs et stock initial.
--
-- Aucune donnée existante n'est modifiée : colonnes et tables ajoutées, listes de valeurs élargies.
-- Une ancienne commande est une commande fournisseur comme les autres (mêmes articles, réceptions, factures, mouvements), marquée
-- « historique » et complétée par store_po_history. Le stock initial est un inventaire de nature « initial ».

-- ------------------------------------------------------------ 1. Tailles : familles libres et association aux catégories de produits
ALTER TABLE store_sizes ADD COLUMN family TEXT;                                      -- « Textile adulte », « Chaussures »… : texte libre
CREATE TABLE store_category_sizes (                                                  -- sans association, une catégorie propose toutes les tailles
  category_id INT NOT NULL REFERENCES store_categories(id) ON DELETE CASCADE,
  size_id     INT NOT NULL REFERENCES store_sizes(id) ON DELETE CASCADE,
  PRIMARY KEY (category_id, size_id)
);

-- ------------------------------------------------------------ 2. Anciennes commandes
ALTER TABLE store_purchase_orders ADD COLUMN origin TEXT NOT NULL DEFAULT 'temps_reel' CHECK (origin IN ('temps_reel','historique'));
CREATE TABLE store_history_imports (                                                 -- fichier Excel analysé ; rien n'est créé avant la confirmation
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  filename     TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  rows         JSONB NOT NULL,
  status       TEXT NOT NULL DEFAULT 'apercu' CHECK (status IN ('apercu','integre')),
  orders_count INT,
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by INT REFERENCES users(id),
  confirmed_at TIMESTAMPTZ
);
CREATE INDEX store_history_imports_fichier ON store_history_imports (club_id, sha256);
CREATE TABLE store_po_history (
  order_id           INT PRIMARY KEY REFERENCES store_purchase_orders(id) ON DELETE CASCADE,
  origin_ref         TEXT,                                    -- numéro de commande d'origine
  delivered_on       DATE,
  received_on        DATE,
  invoice_ref        TEXT,
  invoice_date       DATE,
  invoice_cents      BIGINT CHECK (invoice_cents >= 0),
  stated_total_cents BIGINT CHECK (stated_total_cents >= 0),  -- montant total lu sur le document, comparé au total des lignes
  payment_method     TEXT,
  payment_status     TEXT NOT NULL DEFAULT 'inconnu' CHECK (payment_status IN ('inconnu','non_paye','partiel','paye')),
  paid_cents         BIGINT CHECK (paid_cents >= 0),
  paid_on            DATE,
  account_id         INT REFERENCES bank_accounts(id),
  -- creer : la dépense est enregistrée à la validation ; existante : déjà dans les dépenses du club ; aucune : hors comptabilité suivie
  finance            TEXT NOT NULL DEFAULT 'creer' CHECK (finance IN ('creer','existante','aucune')),
  expense_id         INT REFERENCES expenses(id),
  estimated          TEXT,                                    -- dates absentes du document, déduites d'une autre date
  signature          TEXT NOT NULL,                           -- contenu de la commande : repère un doublon sans numéro
  import_id          INT REFERENCES store_history_imports(id),
  CHECK (finance = 'existante' OR expense_id IS NULL)
);
CREATE INDEX store_po_history_reference ON store_po_history (lower(origin_ref));
ALTER TABLE store_purchase_order_lines ADD COLUMN hist_received INT CHECK (hist_received >= 0 AND hist_received <= qty);   -- quantité déjà reçue
ALTER TABLE store_purchase_order_lines ADD COLUMN cost_unknown  BOOLEAN NOT NULL DEFAULT FALSE;                         -- prix absent du document (≠ article offert)
-- quantité reçue déjà comprise dans un comptage physique postérieur : aucun mouvement de stock, référence du comptage
ALTER TABLE store_reception_lines ADD COLUMN counted_ref TEXT;

-- ------------------------------------------------------------ 3. Stock initial
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT conrelid::regclass AS tbl, conname FROM pg_constraint WHERE contype = 'c' AND (
      (conrelid = 'store_moves'::regclass AND pg_get_constraintdef(oid) LIKE '%ouverture%')
      OR (conrelid = 'store_inventories'::regclass AND pg_get_constraintdef(oid) LIKE '%ouverture%')) LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;
ALTER TABLE store_inventories ADD CONSTRAINT store_inventories_kind_check CHECK (kind IN ('ouverture','physique','initial'));
ALTER TABLE store_inventories ADD COLUMN notes TEXT;
ALTER TABLE store_moves ADD CONSTRAINT store_moves_type_check CHECK (type IN (
  'ouverture','reception','achat','retour_client','reintegration','inventaire_plus','retour_dotation','transfert_entree',
  'vente','defectueux','perte','echantillon','don','inventaire_moins','retour_fournisseur','dotation','transfert_sortie','sortie_anterieure'));
ALTER TABLE store_moves ADD CONSTRAINT store_moves_sens_check CHECK ((qty > 0) = (type IN ('ouverture','reception','achat','retour_client','reintegration','inventaire_plus','retour_dotation','transfert_entree')));
CREATE TABLE store_inventory_files (
  inventory_id  INT NOT NULL REFERENCES store_inventories(id) ON DELETE CASCADE,
  attachment_id INT NOT NULL REFERENCES attachments(id),
  added_by      INT REFERENCES users(id),
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (inventory_id, attachment_id)
);

-- ------------------------------------------------------------ 4. Clés étrangères différables (comme les migrations précédentes)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT c.conname, c.conrelid::regclass AS tbl FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND c.confdeltype = 'a' AND n.nspname = current_schema() AND NOT c.condeferrable LOOP
    EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', r.tbl, r.conname);
  END LOOP;
END $$;
