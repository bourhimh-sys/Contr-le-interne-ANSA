-- Équipements et dotations : une commande fournisseur peut servir le Store, les équipes et l'école de loisirs.
--
-- Chaque produit a UNE destination. Elle décide de la dépense du club, du stock et de l'usage :
--   store  : article vendu (stock du Store, chiffre d'affaires et marge) ;
--   equipe : article remis aux joueurs et au staff (même registre de stock, hors résultat du Store) ;
--   ecole  : article reçu dans le stock déjà existant de l'école de loisirs (aucun second stock).
-- Migration additive : les liens « commande → dépense » et « facture → dépense » sont repris à l'identique, une ligne par destination.

-- ------------------------------------------------------------ 1. Produits et paramètres
ALTER TABLE store_products ADD COLUMN destination TEXT NOT NULL DEFAULT 'store' CHECK (destination IN ('store','equipe','ecole'));
ALTER TABLE store_products ADD COLUMN school_kind TEXT NOT NULL DEFAULT 'materiel' CHECK (school_kind IN ('tenue','materiel'));  -- école : tenue remise une seule fois par enfant, ou autre matériel
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'store_products'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%sale_price_cents%' LOOP
    EXECUTE format('ALTER TABLE store_products DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'store_moves'::regclass AND contype = 'c' AND (pg_get_constraintdef(oid) LIKE '%ouverture%' OR pg_get_constraintdef(oid) LIKE '%doc_type%') LOOP
    EXECUTE format('ALTER TABLE store_moves DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
-- un équipement n'a pas de prix de vente ; un article du Store en a toujours un
ALTER TABLE store_products ADD CONSTRAINT store_products_prix_vente CHECK (sale_price_cents >= 0 AND (destination <> 'store' OR sale_price_cents > 0));
ALTER TABLE store_moves ADD CONSTRAINT store_moves_type_check CHECK (type IN (
  'ouverture','reception','achat','retour_client','reintegration','inventaire_plus','retour_dotation',
  'vente','defectueux','perte','echantillon','don','inventaire_moins','retour_fournisseur','dotation'));
ALTER TABLE store_moves ADD CONSTRAINT store_moves_sens_check CHECK ((qty > 0) = (type IN ('ouverture','reception','achat','retour_client','reintegration','inventaire_plus','retour_dotation')));
ALTER TABLE store_moves ADD CONSTRAINT store_moves_doc_type_check CHECK (doc_type IN ('vente','reception','retour','inventaire','sortie','entree','dotation'));

ALTER TABLE store_settings ADD COLUMN team_category_id   INT REFERENCES categories(id);    -- dépense des équipements des équipes (à défaut : « Équipements et matériel sportif »)
ALTER TABLE store_settings ADD COLUMN team_department_id INT REFERENCES departments(id);
ALTER TABLE store_settings ADD COLUMN default_vat_rate   NUMERIC(5,2) NOT NULL DEFAULT 20 CHECK (default_vat_rate BETWEEN 0 AND 100);

-- ------------------------------------------------------------ 2. Commandes : TVA, délai par ligne, échéancier
ALTER TABLE store_purchase_orders ADD COLUMN vat_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (vat_rate BETWEEN 0 AND 100);   -- 0 : prix saisis TTC (commandes antérieures)
ALTER TABLE store_purchase_order_lines ADD COLUMN expected_date DATE;                                                      -- délai propre à la ligne (sinon celui de la commande)
CREATE TABLE store_po_terms (                     -- échéancier de paiement convenu avec le fournisseur
  id        SERIAL PRIMARY KEY,
  order_id  INT NOT NULL REFERENCES store_purchase_orders(id) ON DELETE CASCADE,
  position  INT NOT NULL,
  label     TEXT NOT NULL,
  percent   NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  due_on    TEXT NOT NULL CHECK (due_on IN ('commande','livraison','date')),
  due_date  DATE,
  UNIQUE (order_id, position),
  CHECK ((due_on = 'date') = (due_date IS NOT NULL))
);

-- ------------------------------------------------------------ 3. Une dépense du club par destination
CREATE TABLE store_order_commitments (            -- engagement restant à facturer
  order_id    INT NOT NULL REFERENCES store_purchase_orders(id) ON DELETE CASCADE,
  destination TEXT NOT NULL CHECK (destination IN ('store','equipe','ecole')),
  expense_id  INT NOT NULL UNIQUE REFERENCES expenses(id),
  PRIMARY KEY (order_id, destination)
);
INSERT INTO store_order_commitments(order_id, destination, expense_id) SELECT id, 'store', expense_id FROM store_purchase_orders WHERE expense_id IS NOT NULL;
CREATE TABLE store_invoice_parts (                -- part d'une facture revenant à chaque destination = une dépense du club
  invoice_id   INT NOT NULL REFERENCES store_purchase_invoices(id) ON DELETE CASCADE,
  destination  TEXT NOT NULL CHECK (destination IN ('store','equipe','ecole')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  expense_id   INT NOT NULL REFERENCES expenses(id),
  PRIMARY KEY (invoice_id, destination)
);
INSERT INTO store_invoice_parts(invoice_id, destination, amount_cents, expense_id) SELECT id, 'store', amount_cents, expense_id FROM store_purchase_invoices;
CREATE INDEX store_invoice_parts_depense ON store_invoice_parts (expense_id);
ALTER TABLE store_purchase_orders DROP COLUMN expense_id;
ALTER TABLE store_purchase_invoices DROP COLUMN expense_id;

-- Un seul virement peut régler plusieurs dépenses : les paiements d'un même versement portent le numéro du premier.
-- La trésorerie et le rapprochement bancaire n'y voient qu'une opération, du montant réellement débité.
ALTER TABLE expense_payments ADD COLUMN group_id INT REFERENCES expense_payments(id);
CREATE INDEX expense_payments_versement ON expense_payments (group_id) WHERE group_id IS NOT NULL;

-- ------------------------------------------------------------ 4. Articles destinés à l'école : stock de l'école
ALTER TABLE school_items ADD COLUMN variant_id INT UNIQUE REFERENCES store_variants(id) ON DELETE SET NULL;
ALTER TABLE school_stock_moves ADD COLUMN reception_line_id INT REFERENCES store_reception_lines(id);
CREATE INDEX school_stock_moves_reception ON school_stock_moves (reception_line_id) WHERE reception_line_id IS NOT NULL;

-- ------------------------------------------------------------ 5. Dotations : qui a reçu quoi
CREATE TABLE store_issues (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number      TEXT NOT NULL,
  issue_date  DATE NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('joueur','staff','equipe')),
  player_id   INT REFERENCES players(id) ON DELETE SET NULL,
  team_id     INT REFERENCES teams(id) ON DELETE SET NULL,
  beneficiary TEXT NOT NULL CHECK (length(trim(beneficiary)) >= 2),      -- nom au moment de la remise
  notes       TEXT,
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, number)
);
CREATE INDEX store_issues_joueur ON store_issues (player_id) WHERE player_id IS NOT NULL;
CREATE TABLE store_issue_lines (
  id         SERIAL PRIMARY KEY,
  issue_id   INT NOT NULL REFERENCES store_issues(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES store_products(id),
  variant_id INT NOT NULL REFERENCES store_variants(id),
  label      TEXT NOT NULL,
  qty        INT NOT NULL CHECK (qty > 0),
  cost_cents BIGINT NOT NULL CHECK (cost_cents >= 0),
  move_id    INT NOT NULL REFERENCES store_moves(id),
  UNIQUE (issue_id, variant_id)
);
CREATE INDEX store_issue_lines_variante ON store_issue_lines (variant_id);
CREATE TABLE store_issue_returns (                -- restitution, perte ou usure constatée
  id          SERIAL PRIMARY KEY,
  line_id     INT NOT NULL REFERENCES store_issue_lines(id) ON DELETE CASCADE,
  returned_on DATE NOT NULL,
  qty         INT NOT NULL CHECK (qty > 0),
  condition   TEXT NOT NULL CHECK (condition IN ('reutilisable','hors_usage','perdu')),
  note        TEXT,
  move_id     INT REFERENCES store_moves(id),
  created_by  INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((condition = 'reutilisable') = (move_id IS NOT NULL))           -- seul un article réutilisable revient en stock
);
CREATE INDEX store_issue_returns_ligne ON store_issue_returns (line_id);
CREATE TRIGGER store_issues_protege BEFORE DELETE ON store_issues FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_issue_lines_protege BEFORE DELETE ON store_issue_lines FOR EACH ROW EXECUTE FUNCTION store_historique_protege('store_issues', 'issue_id');
CREATE TRIGGER store_issue_returns_protege BEFORE DELETE ON store_issue_returns FOR EACH ROW EXECUTE FUNCTION store_historique_protege('store_issue_lines', 'line_id');
CREATE TRIGGER store_invoice_parts_protege BEFORE DELETE ON store_invoice_parts FOR EACH ROW EXECUTE FUNCTION store_historique_protege('store_purchase_invoices', 'invoice_id');

-- ------------------------------------------------------------ 6. Clés étrangères « NO ACTION » différables (comme les migrations 002 et 013)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS tbl
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND c.confdeltype = 'a' AND n.nspname = current_schema() AND NOT c.condeferrable
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', r.tbl, r.conname);
  END LOOP;
END $$;
