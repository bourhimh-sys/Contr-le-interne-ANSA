-- Quatre espaces de stock indépendants : première équipe, école de loisir, catégories de jeunes, Store des fans.
--
-- Un produit garde UNE fiche (même identifiant, même historique). Chaque taille / couleur a une ligne de stock PAR ESPACE
-- (store_variants.space) : quantités, mouvements, valeur, seuils et inventaires sont donc propres à l'espace, et le stock du club est leur somme.
-- Un transfert déplace des unités d'une ligne à l'autre, au même coût : le stock global ne change jamais.
-- Migration sans perte : l'ancienne destination « équipes et staff » devient « première équipe » ; les stocks de l'école déjà reliés au
-- catalogue entrent dans le registre commun par un mouvement d'ouverture. Aucune quantité, aucun montant n'est modifié.

-- ------------------------------------------------------------ 1. Espaces
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT conrelid::regclass AS tbl, conname FROM pg_constraint WHERE contype = 'c' AND (
      (conrelid IN ('store_products'::regclass, 'store_order_commitments'::regclass, 'store_invoice_parts'::regclass) AND pg_get_constraintdef(oid) LIKE '%equipe%')
      OR (conrelid = 'store_moves'::regclass AND (pg_get_constraintdef(oid) LIKE '%ouverture%' OR pg_get_constraintdef(oid) LIKE '%doc_type%'))
      OR (conrelid = 'store_issues'::regclass AND pg_get_constraintdef(oid) LIKE '%joueur%')) LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;
UPDATE store_products SET destination = 'premiere' WHERE destination = 'equipe';          -- espace principal du produit
UPDATE store_order_commitments SET destination = 'premiere' WHERE destination = 'equipe';
UPDATE store_invoice_parts SET destination = 'premiere' WHERE destination = 'equipe';
ALTER TABLE store_products ADD CONSTRAINT store_products_destination_check CHECK (destination IN ('premiere','ecole','jeunes','store'));
ALTER TABLE store_order_commitments ADD CONSTRAINT store_order_commitments_destination_check CHECK (destination IN ('premiere','ecole','jeunes','store'));
ALTER TABLE store_invoice_parts ADD CONSTRAINT store_invoice_parts_destination_check CHECK (destination IN ('premiere','ecole','jeunes','store'));

ALTER TABLE store_variants ADD COLUMN space TEXT;
UPDATE store_variants v SET space = p.destination FROM store_products p WHERE p.id = v.product_id;
ALTER TABLE store_variants ALTER COLUMN space SET NOT NULL;
ALTER TABLE store_variants ALTER COLUMN space SET DEFAULT 'store';
ALTER TABLE store_variants ADD CONSTRAINT store_variants_space_check CHECK (space IN ('premiere','ecole','jeunes','store'));
DROP INDEX store_variants_combinaison;
CREATE UNIQUE INDEX store_variants_combinaison ON store_variants (product_id, space, COALESCE(size_id, 0), lower(color), lower(model));
CREATE INDEX store_variants_espace ON store_variants (club_id, space);
-- l'espace d'une ligne de stock ne change jamais : on transfère des unités, on ne déplace pas l'historique
CREATE OR REPLACE FUNCTION store_espace_fixe() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.space <> OLD.space THEN RAISE EXCEPTION 'Une ligne de stock ne change pas d’espace : enregistrez un transfert.' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER store_variants_espace_fixe BEFORE UPDATE OF space ON store_variants FOR EACH ROW EXECUTE FUNCTION store_espace_fixe();

ALTER TABLE store_moves ADD CONSTRAINT store_moves_type_check CHECK (type IN (
  'ouverture','reception','achat','retour_client','reintegration','inventaire_plus','retour_dotation','transfert_entree',
  'vente','defectueux','perte','echantillon','don','inventaire_moins','retour_fournisseur','dotation','transfert_sortie'));
ALTER TABLE store_moves ADD CONSTRAINT store_moves_sens_check CHECK ((qty > 0) = (type IN ('ouverture','reception','achat','retour_client','reintegration','inventaire_plus','retour_dotation','transfert_entree')));
ALTER TABLE store_moves ADD CONSTRAINT store_moves_doc_type_check CHECK (doc_type IN ('vente','reception','retour','inventaire','sortie','entree','dotation','transfert'));

-- Centre de coût des catégories de jeunes ; stocks négatifs interdits sauf choix explicite de l'administrateur
ALTER TABLE store_settings ADD COLUMN youth_category_id   INT REFERENCES categories(id);
ALTER TABLE store_settings ADD COLUMN youth_department_id INT REFERENCES departments(id);
ALTER TABLE store_settings ADD COLUMN allow_forced_exit   BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE store_settings s SET team_department_id = (SELECT id FROM departments WHERE club_id = s.club_id AND name = 'Équipe première') WHERE team_department_id IS NULL;
UPDATE store_settings s SET youth_department_id = (SELECT id FROM departments WHERE club_id = s.club_id AND name = 'Formation');
-- catégories de formation demandées, ajoutées à celles du club (aucune n'est renommée ni supprimée)
INSERT INTO youth_categories(club_id, name, age_min, age_max, department_id)
  SELECT s.club_id, c.name, c.a, c.b, s.youth_department_id FROM store_settings s CROSS JOIN (VALUES ('U14', 13, 14), ('U16', 15, 16), ('U18', 17, 18)) AS c(name, a, b)
  ON CONFLICT (club_id, name) DO NOTHING;

-- ------------------------------------------------------------ 2. Transferts entre espaces
CREATE TABLE store_transfers (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number          TEXT NOT NULL,
  transfer_date   DATE NOT NULL,
  from_space      TEXT NOT NULL CHECK (from_space IN ('premiere','ecole','jeunes','store')),
  to_space        TEXT NOT NULL CHECK (to_space IN ('premiere','ecole','jeunes','store')),
  reason          TEXT NOT NULL CHECK (length(trim(reason)) >= 5),
  status          TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','valide','annule')),   -- aucun stock ne bouge avant la validation
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by    INT REFERENCES users(id),
  validated_at    TIMESTAMPTZ,
  validation_note TEXT,
  cancelled_by    INT REFERENCES users(id),
  cancelled_at    TIMESTAMPTZ,
  cancel_reason   TEXT,
  UNIQUE (club_id, number),
  CHECK (from_space <> to_space)
);
CREATE TABLE store_transfer_lines (
  id              SERIAL PRIMARY KEY,
  transfer_id     INT NOT NULL REFERENCES store_transfers(id) ON DELETE CASCADE,
  from_variant_id INT NOT NULL REFERENCES store_variants(id),
  to_variant_id   INT REFERENCES store_variants(id),          -- ligne de stock de l'espace d'arrivée, connue à la validation
  qty             INT NOT NULL CHECK (qty > 0),
  cost_cents      BIGINT CHECK (cost_cents >= 0),             -- coût transféré : identique à la sortie et à l'entrée
  out_move_id     INT UNIQUE REFERENCES store_moves(id),
  in_move_id      INT UNIQUE REFERENCES store_moves(id),
  UNIQUE (transfer_id, from_variant_id),
  CHECK ((out_move_id IS NULL) = (in_move_id IS NULL))        -- jamais une sortie sans son entrée
);
-- Garantie de la base : les deux mouvements d'un transfert portent la même quantité et la même valeur, en sens opposé.
CREATE OR REPLACE FUNCTION store_transfert_equilibre() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o RECORD; i RECORD;
BEGIN
  IF NEW.out_move_id IS NULL THEN RETURN NULL; END IF;
  SELECT qty, value_cents, type INTO o FROM store_moves WHERE id = NEW.out_move_id; SELECT qty, value_cents, type INTO i FROM store_moves WHERE id = NEW.in_move_id;
  IF o.type <> 'transfert_sortie' OR i.type <> 'transfert_entree' OR o.qty <> -NEW.qty OR i.qty <> NEW.qty OR o.value_cents + i.value_cents <> 0 THEN
    RAISE EXCEPTION 'Transfert déséquilibré : le stock global du club doit rester inchangé.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER store_transfer_lines_equilibre AFTER INSERT OR UPDATE ON store_transfer_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_transfert_equilibre();
CREATE TRIGGER store_transfers_protege BEFORE DELETE ON store_transfers FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_transfer_lines_protege BEFORE DELETE ON store_transfer_lines FOR EACH ROW EXECUTE FUNCTION store_historique_protege('store_transfers', 'transfer_id');

-- ------------------------------------------------------------ 3. Distributions : espace, catégorie, participant de l'école, confirmation de réception
ALTER TABLE store_issues ADD COLUMN space TEXT NOT NULL DEFAULT 'premiere' CHECK (space IN ('premiere','ecole','jeunes'));
ALTER TABLE store_issues ADD CONSTRAINT store_issues_kind_check CHECK (kind IN ('joueur','staff','equipe','categorie','enfant'));
ALTER TABLE store_issues ADD COLUMN youth_category_id INT REFERENCES youth_categories(id) ON DELETE SET NULL;
ALTER TABLE store_issues ADD COLUMN enrollment_id     INT REFERENCES school_enrollments(id) ON DELETE SET NULL;
ALTER TABLE store_issues ADD COLUMN confirmed_at      TIMESTAMPTZ;
ALTER TABLE store_issues ADD COLUMN confirmed_by      INT REFERENCES users(id);
ALTER TABLE store_issues ADD COLUMN confirm_name      TEXT;                                        -- personne qui a reçu (le bénéficiaire ou son parent)
ALTER TABLE store_issues ADD COLUMN signature_id      INT REFERENCES attachments(id) ON DELETE SET NULL;   -- signature à l'écran ou bon signé numérisé
CREATE INDEX store_issues_espace ON store_issues (club_id, space, issue_date);

-- ------------------------------------------------------------ 4. Commandes : remise par ligne, pièces jointes, archivage
ALTER TABLE store_purchase_order_lines ADD COLUMN discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0 AND discount_cents <= qty * unit_cost_cents);
CREATE TABLE store_po_files (
  order_id      INT NOT NULL REFERENCES store_purchase_orders(id) ON DELETE CASCADE,
  attachment_id INT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  added_by      INT REFERENCES users(id),
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, attachment_id)
);
-- Une commande annulée qui a laissé une trace comptable ou de stock ne se supprime pas : elle s'archive (masquée, jamais effacée).
ALTER TABLE store_purchase_orders ADD COLUMN archived_at TIMESTAMPTZ;
ALTER TABLE store_orders          ADD COLUMN archived_at TIMESTAMPTZ;

-- ------------------------------------------------------------ 5. Anciennes appellations des produits
CREATE TABLE store_product_names (
  id          SERIAL PRIMARY KEY,
  club_id     INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  product_id  INT NOT NULL REFERENCES store_products(id) ON DELETE CASCADE,
  old_name    TEXT NOT NULL,
  new_name    TEXT NOT NULL,
  old_sku     TEXT NOT NULL,
  new_sku     TEXT NOT NULL,
  changed_by  INT REFERENCES users(id),
  user_label  TEXT,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX store_product_names_produit ON store_product_names (product_id, id);

-- ------------------------------------------------------------ 6. École : un article relié au catalogue a son stock dans le registre commun
ALTER TABLE school_stock_moves ADD COLUMN move_id INT UNIQUE REFERENCES store_moves(id);   -- mouvement du registre correspondant
-- Stock d’un article de l’école, aujourd’hui (au = NULL) ou à une date. Article non relié : ses propres mouvements, comme avant.
CREATE OR REPLACE FUNCTION school_item_stock(item INT, au DATE) RETURNS INT LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN i.variant_id IS NULL OR (au IS NOT NULL AND au < (SELECT MIN(move_date) FROM store_moves WHERE variant_id = i.variant_id))
    THEN (SELECT COALESCE(SUM(quantity), 0) FROM school_stock_moves WHERE item_id = i.id AND move_id IS NULL AND (au IS NULL OR move_date <= au))
    ELSE (SELECT COALESCE(SUM(qty), 0) FROM store_moves WHERE variant_id = i.variant_id AND (au IS NULL OR move_date <= au)) END::int
  FROM school_items i WHERE i.id = item $$;

-- ------------------------------------------------------------ 7. Clés étrangères « NO ACTION » différables (comme les migrations précédentes)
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

-- ------------------------------------------------------------ 8. Reprise du stock de l'école déjà relié au catalogue (en dernier : ces mouvements sont contrôlés en fin de transaction)
DO $$
DECLARE r RECORD; n INT; y INT; d DATE := (now() AT TIME ZONE 'Africa/Casablanca')::date; m INT;
BEGIN
  y := EXTRACT(YEAR FROM d);
  FOR r IN SELECT i.variant_id, i.club_id, v.product_id, s.valuation, COALESCE(i.unit_cost_cents, 0) AS cost, (SELECT COALESCE(SUM(quantity), 0) FROM school_stock_moves WHERE item_id = i.id)::int AS q
    FROM school_items i JOIN store_variants v ON v.id = i.variant_id JOIN store_settings s ON s.club_id = i.club_id WHERE v.stock_qty = 0 ORDER BY i.id LOOP
    CONTINUE WHEN r.q <= 0;
    INSERT INTO store_counters(club_id, kind, year, last) VALUES (r.club_id, 'mouvement', y, 1) ON CONFLICT (club_id, kind, year) DO UPDATE SET last = store_counters.last + 1 RETURNING last INTO n;
    INSERT INTO store_moves(club_id, number, move_date, product_id, variant_id, type, qty, stock_before, stock_after, value_cents, value_after_cents, reason, user_label)
      VALUES (r.club_id, 'MVT-' || y || '-' || lpad(n::text, 6, '0'), d, r.product_id, r.variant_id, 'ouverture', r.q, 0, r.q, r.q * r.cost, r.q * r.cost, 'Reprise du stock de l’école de loisir dans le registre commun', 'Mise à jour de l’application') RETURNING id INTO m;
    UPDATE store_variants SET stock_qty = r.q, stock_value_cents = r.q * r.cost, last_cost_cents = r.cost WHERE id = r.variant_id;
    IF r.valuation = 'fifo' THEN INSERT INTO store_layers(club_id, variant_id, move_id, entered_on, qty_in, qty_left, value_left_cents) VALUES (r.club_id, r.variant_id, m, d, r.q, r.q, r.q * r.cost); END IF;
  END LOOP;
END $$;
