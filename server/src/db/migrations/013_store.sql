-- Module « Store & gestion du stock » : catalogue et variantes, registre des mouvements valorisés, fournisseurs et achats,
-- ventes et tickets, commandes clients, clients, retours / échanges / avoirs, inventaires, paramètres.
--
-- Uniquement des tables nouvelles (préfixe store_) et des contraintes élargies : aucune donnée existante n'est modifiée.
-- Tables existantes réutilisées (aucune double saisie) :
--   fournisseurs = third_parties · recettes = revenues / revenue_receipts · dépenses = expenses / expense_payments
--   comptes = bank_accounts · photos et justificatifs = attachments · alertes = alerts · journal = audit_log
--
-- Règles garanties par la base elle-même, quel que soit l'écran ou le programme utilisé :
--   1. une quantité en stock ne change que par une ligne du registre store_moves (contrôle à la validation de chaque transaction) ;
--   2. une ligne du registre n'est jamais modifiée ni supprimée ;
--   3. une sortie ne dépasse pas le stock, sauf sortie « forcée » avec justification (réservée à l'administrateur par le serveur) ;
--   4. une vente, un retour, un avoir ou une facture enregistrés ne sont jamais effacés (ils s'annulent, l'historique reste).

-- ------------------------------------------------------------ 1. Contraintes élargies sur l'existant
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%role%' LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'revenues'::regclass AND contype = 'c' AND (pg_get_constraintdef(oid) LIKE '%data_origin%' OR pg_get_constraintdef(oid) LIKE '%due_cents%') LOOP
    EXECUTE format('ALTER TABLE revenues DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'expenses'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%data_origin%' LOOP
    EXECUTE format('ALTER TABLE expenses DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'revenue_receipts'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%amount_cents%' LOOP
    EXECUTE format('ALTER TABLE revenue_receipts DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'alerts'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%origin%' LOOP
    EXECUTE format('ALTER TABLE alerts DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','president','dg','finance','sport','formation','administratif','auditeur','stagiaire',
  'responsable_ecole','tresorier','educateur','equipements','responsable_store','magasinier','vendeur'));
-- origine « store » : recette ou dépense créée par le module Store (modifiable uniquement depuis ce module)
ALTER TABLE revenues ADD CONSTRAINT revenues_data_origin_check CHECK (data_origin IN ('saisie','import','ecole','store'));
ALTER TABLE expenses ADD CONSTRAINT expenses_data_origin_check CHECK (data_origin IN ('saisie','import','ecole','store'));
-- Retour client : recette négative (le chiffre d'affaires net du club diminue) ; interdite pour toute autre origine
ALTER TABLE revenues ADD CONSTRAINT revenues_due_cents_check CHECK (due_cents >= 0 OR data_origin = 'store');
-- Nature de l'encaissement : normal (> 0), remboursement d'un client (< 0), ou compensation sans mouvement d'argent
-- (avoir utilisé, reprise imputée sur un reste dû : une ligne + et une ligne − du même montant, même compte, même date)
ALTER TABLE revenue_receipts ADD COLUMN kind TEXT NOT NULL DEFAULT 'encaissement' CHECK (kind IN ('encaissement','remboursement','compensation'));
ALTER TABLE revenue_receipts ADD CONSTRAINT revenue_receipts_amount_check CHECK (
  (kind = 'encaissement' AND amount_cents > 0) OR (kind = 'remboursement' AND amount_cents < 0) OR (kind = 'compensation' AND amount_cents <> 0));
ALTER TABLE alerts ADD CONSTRAINT alerts_origin_check CHECK (origin IN ('regle','kri','store'));

-- ------------------------------------------------------------ 2. Paramètres
CREATE TABLE store_settings (
  club_id                 INT PRIMARY KEY REFERENCES clubs(id) ON DELETE CASCADE,
  store_name              TEXT NOT NULL DEFAULT 'Store officiel',
  department_id           INT NOT NULL REFERENCES departments(id),    -- département du club auquel le Store est rattaché
  revenue_category_id     INT NOT NULL REFERENCES categories(id),     -- catégorie de recettes des ventes
  purchase_category_id    INT NOT NULL REFERENCES categories(id),     -- catégorie de dépenses des achats de marchandises
  cash_account_id         INT NOT NULL REFERENCES bank_accounts(id),  -- caisse du Store (porte aussi les compensations d'avoirs)
  valuation               TEXT NOT NULL DEFAULT 'cmp' CHECK (valuation IN ('cmp','fifo')),   -- coût moyen pondéré ou premier entré, premier sorti
  near_min_pct            INT NOT NULL DEFAULT 20 CHECK (near_min_pct BETWEEN 0 AND 300),    -- marge d'approche du seuil minimum (%)
  seller_max_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 10 CHECK (seller_max_discount_pct BETWEEN 0 AND 100),  -- remise maximale accordée par un vendeur
  separation_duties       BOOLEAN NOT NULL DEFAULT TRUE,              -- séparation des responsabilités sur les opérations sensibles
  receipt_footer          TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by              INT REFERENCES users(id),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Numérotation continue par nature de document et par année (jamais réutilisée)
CREATE TABLE store_counters (
  club_id INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  year    INT NOT NULL,
  last    INT NOT NULL,
  PRIMARY KEY (club_id, kind, year)
);
-- Demandes déjà traitées : un double-clic ou un nouvel envoi du navigateur ne crée jamais deux fois la même opération
CREATE TABLE store_requests (
  club_id    INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, key)
);
CREATE TABLE store_payment_methods (
  id         SERIAL PRIMARY KEY,
  club_id    INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code       TEXT NOT NULL,                       -- especes, carte, virement, mobile, autre
  label      TEXT NOT NULL,
  account_id INT REFERENCES bank_accounts(id),    -- compte crédité ; obligatoire pour que le mode soit utilisable
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort       INT NOT NULL DEFAULT 0,
  UNIQUE (club_id, label),
  CHECK (NOT active OR account_id IS NOT NULL)
);

-- ------------------------------------------------------------ 3. Catalogue
CREATE TABLE store_categories (
  id        SERIAL PRIMARY KEY,
  club_id   INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  parent_id INT REFERENCES store_categories(id),  -- sous-catégorie
  name      TEXT NOT NULL,
  sort      INT NOT NULL DEFAULT 0,
  active    BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX store_categories_nom ON store_categories (club_id, COALESCE(parent_id, 0), lower(name));
CREATE TABLE store_sizes (
  id      SERIAL PRIMARY KEY,
  club_id INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  label   TEXT NOT NULL,
  sort    INT NOT NULL DEFAULT 0,
  active  BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX store_sizes_libelle ON store_sizes (club_id, lower(label));

CREATE TABLE store_suppliers (
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  third_party_id INT NOT NULL REFERENCES third_parties(id),   -- le fournisseur est un tiers du club (nom et ICE)
  legal_name     TEXT,                 -- raison sociale
  contact_name   TEXT,
  phone          TEXT,
  email          TEXT,
  address        TEXT,
  tax_info       TEXT,                 -- identifiant fiscal, registre de commerce, patente…
  terms          TEXT,                 -- conditions commerciales
  lead_days      INT CHECK (lead_days BETWEEN 0 AND 365),     -- délai de livraison habituel
  payment_days   INT CHECK (payment_days BETWEEN 0 AND 365),  -- délai de paiement habituel
  status         TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','inactif')),
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, third_party_id)
);

CREATE TABLE store_products (
  id                   SERIAL PRIMARY KEY,
  club_id              INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  sku                  TEXT NOT NULL,            -- référence unique
  name                 TEXT NOT NULL,
  description          TEXT,
  category_id          INT NOT NULL REFERENCES store_categories(id),
  subcategory_id       INT REFERENCES store_categories(id),
  barcode              TEXT,                     -- code-barres ou contenu du QR code
  supplier_id          INT REFERENCES store_suppliers(id),
  purchase_price_cents BIGINT CHECK (purchase_price_cents >= 0),        -- prix d'achat unitaire de référence
  sale_price_cents     BIGINT NOT NULL CHECK (sale_price_cents > 0),    -- prix de vente unitaire
  min_stock            INT CHECK (min_stock >= 0),                      -- seuils sur l'ensemble des variantes
  max_stock            INT CHECK (max_stock >= 0),
  photo_id             INT REFERENCES attachments(id) ON DELETE SET NULL,
  status               TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','inactif')),   -- « épuisé » se déduit du stock
  archived_at          TIMESTAMPTZ,
  deleted_at           TIMESTAMPTZ,              -- suppression logique : la fiche et son historique restent dans la base
  created_by           INT REFERENCES users(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (max_stock IS NULL OR min_stock IS NULL OR max_stock >= min_stock)
);
CREATE UNIQUE INDEX store_products_sku ON store_products (club_id, upper(sku));
CREATE UNIQUE INDEX store_products_code_barres ON store_products (club_id, barcode) WHERE barcode IS NOT NULL AND deleted_at IS NULL;

-- Chaque combinaison produit / taille / couleur / modèle a son propre stock et sa propre valeur
CREATE TABLE store_variants (
  id                SERIAL PRIMARY KEY,
  club_id           INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  product_id        INT NOT NULL REFERENCES store_products(id) ON DELETE CASCADE,
  size_id           INT REFERENCES store_sizes(id),
  color             TEXT NOT NULL DEFAULT '',
  model             TEXT NOT NULL DEFAULT '',
  barcode           TEXT,
  sale_price_cents  BIGINT CHECK (sale_price_cents > 0),   -- prix propre à la variante (sinon celui du produit)
  min_stock         INT CHECK (min_stock >= 0),            -- seuils propres à la variante
  max_stock         INT CHECK (max_stock >= 0),
  stock_qty         INT NOT NULL DEFAULT 0,                -- uniquement mis à jour avec un mouvement (voir déclencheurs)
  stock_value_cents BIGINT NOT NULL DEFAULT 0,             -- valeur du stock au coût (CMP ou FIFO)
  last_cost_cents   BIGINT CHECK (last_cost_cents >= 0),   -- dernier coût unitaire d'entrée connu
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (max_stock IS NULL OR min_stock IS NULL OR max_stock >= min_stock)
);
CREATE UNIQUE INDEX store_variants_combinaison ON store_variants (product_id, COALESCE(size_id, 0), lower(color), lower(model));
CREATE UNIQUE INDEX store_variants_code_barres ON store_variants (club_id, barcode) WHERE barcode IS NOT NULL;

-- ------------------------------------------------------------ 4. Registre des mouvements de stock (non modifiable)
CREATE TABLE store_moves (
  id                 SERIAL PRIMARY KEY,
  club_id            INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number             TEXT NOT NULL,
  moved_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  move_date          DATE NOT NULL,                        -- date de l'opération (rattachement à la période)
  product_id         INT NOT NULL REFERENCES store_products(id),
  variant_id         INT NOT NULL REFERENCES store_variants(id),
  type               TEXT NOT NULL CHECK (type IN (
    'ouverture','reception','achat','retour_client','reintegration','inventaire_plus',                                  -- entrées
    'vente','defectueux','perte','echantillon','don','inventaire_moins','retour_fournisseur')),                         -- sorties
  qty                INT NOT NULL CHECK (qty <> 0),        -- signée : + entrée / − sortie
  stock_before       INT NOT NULL,
  stock_after        INT NOT NULL,
  value_cents        BIGINT NOT NULL,                      -- variation signée de la valeur du stock
  value_after_cents  BIGINT NOT NULL,                      -- valeur du stock de la variante après le mouvement
  adjust_cents       BIGINT NOT NULL DEFAULT 0,            -- régularisation du coût des ventes faites au-delà du stock (entrée après stock négatif)
  reason             TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
  doc_type           TEXT CHECK (doc_type IN ('vente','reception','retour','inventaire','sortie','entree')),
  doc_id             INT,
  doc_ref            TEXT,                                 -- référence du document justificatif
  forced             BOOLEAN NOT NULL DEFAULT FALSE,       -- sortie supérieure au stock autorisée par l'administrateur
  justification      TEXT,
  user_id            INT REFERENCES users(id),
  user_label         TEXT,
  UNIQUE (club_id, number),
  CHECK (stock_after = stock_before + qty),
  CHECK ((qty > 0) = (type IN ('ouverture','reception','achat','retour_client','reintegration','inventaire_plus'))),
  CHECK (stock_after >= 0 OR qty > 0 OR forced),
  CHECK (NOT forced OR length(trim(COALESCE(justification, ''))) >= 10)
);
CREATE INDEX store_moves_variante ON store_moves (variant_id, id DESC);
CREATE INDEX store_moves_date ON store_moves (club_id, move_date);
CREATE INDEX store_moves_document ON store_moves (club_id, doc_type, doc_id);

-- Lots d'entrée (méthode FIFO) : quantité et valeur restantes de chaque entrée
CREATE TABLE store_layers (
  id               SERIAL PRIMARY KEY,
  club_id          INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  variant_id       INT NOT NULL REFERENCES store_variants(id) ON DELETE CASCADE,
  move_id          INT REFERENCES store_moves(id),
  entered_on       DATE NOT NULL,
  qty_in           INT NOT NULL CHECK (qty_in > 0),
  qty_left         INT NOT NULL CHECK (qty_left >= 0 AND qty_left <= qty_in),
  value_left_cents BIGINT NOT NULL CHECK (value_left_cents >= 0)
);
CREATE INDEX store_layers_ouverts ON store_layers (variant_id, id) WHERE qty_left > 0;

-- ------------------------------------------------------------ 5. Achats : commandes, réceptions, factures
CREATE TABLE store_purchase_orders (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number          TEXT NOT NULL,
  supplier_id     INT NOT NULL REFERENCES store_suppliers(id),
  order_date      DATE NOT NULL,
  expected_date   DATE,
  status          TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','en_attente','validee','commandee','partielle','receptionnee','annulee')),
  shipping_cents  BIGINT NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),   -- frais de transport
  other_cents     BIGINT NOT NULL DEFAULT 0 CHECK (other_cents >= 0),      -- autres coûts (douane, marquage…)
  other_label     TEXT,
  notes           TEXT,
  expense_id      INT UNIQUE REFERENCES expenses(id),                      -- engagement restant à facturer, dans les dépenses du club
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by    INT REFERENCES users(id),
  submitted_at    TIMESTAMPTZ,
  validated_by    INT REFERENCES users(id),
  validated_at    TIMESTAMPTZ,
  validation_note TEXT,
  ordered_by      INT REFERENCES users(id),
  ordered_at      TIMESTAMPTZ,
  ordered_on      DATE,                                                    -- date d'engagement de la dépense
  closed_reason   TEXT,                                                    -- commande soldée avec un reliquat non livré
  cancelled_by    INT REFERENCES users(id),
  cancelled_at    TIMESTAMPTZ,
  cancel_reason   TEXT,
  UNIQUE (club_id, number)
);
CREATE TABLE store_purchase_order_lines (
  id              SERIAL PRIMARY KEY,
  order_id        INT NOT NULL REFERENCES store_purchase_orders(id) ON DELETE CASCADE,
  variant_id      INT NOT NULL REFERENCES store_variants(id),
  qty             INT NOT NULL CHECK (qty > 0),
  unit_cost_cents BIGINT NOT NULL CHECK (unit_cost_cents >= 0),
  UNIQUE (order_id, variant_id)
);
CREATE INDEX store_purchase_order_lines_variante ON store_purchase_order_lines (variant_id);

-- Réception : saisie (contrôle de la marchandise) PUIS validation ; seule la validation crée les entrées de stock
CREATE TABLE store_receptions (
  id               SERIAL PRIMARY KEY,
  club_id          INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number           TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'commande' CHECK (kind IN ('commande','achat_direct')),
  order_id         INT REFERENCES store_purchase_orders(id),
  supplier_id      INT NOT NULL REFERENCES store_suppliers(id),
  reception_date   DATE NOT NULL,
  delivery_ref     TEXT,                                                   -- numéro du bon de livraison
  status           TEXT NOT NULL DEFAULT 'en_controle' CHECK (status IN ('en_controle','validee','annulee')),
  extra_cost_cents BIGINT CHECK (extra_cost_cents >= 0),                   -- frais incorporés au coût des produits reçus ; NULL : part calculée à la validation
  invoice_no       TEXT,                                                   -- achat direct : facture ou ticket du fournisseur,
  invoice_date     DATE,                                                   -- enregistré en dépense à la validation
  due_date         DATE,
  attachment_id    INT REFERENCES attachments(id) ON DELETE SET NULL,
  notes            TEXT,
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by     INT REFERENCES users(id),
  validated_at     TIMESTAMPTZ,
  validated_on     DATE,
  validation_note  TEXT,
  cancelled_by     INT REFERENCES users(id),
  cancelled_at     TIMESTAMPTZ,
  cancel_reason    TEXT,
  UNIQUE (club_id, number),
  CHECK ((kind = 'commande') = (order_id IS NOT NULL)),
  CHECK (kind = 'commande' OR (invoice_no IS NOT NULL AND invoice_date IS NOT NULL AND due_date IS NOT NULL))
);
CREATE INDEX store_receptions_commande ON store_receptions (order_id);
CREATE TABLE store_reception_lines (
  id              SERIAL PRIMARY KEY,
  reception_id    INT NOT NULL REFERENCES store_receptions(id) ON DELETE CASCADE,
  order_line_id   INT REFERENCES store_purchase_order_lines(id),
  variant_id      INT NOT NULL REFERENCES store_variants(id),
  qty_received    INT NOT NULL CHECK (qty_received > 0),
  qty_refused     INT NOT NULL DEFAULT 0 CHECK (qty_refused >= 0),
  refusal_reason  TEXT,
  unit_cost_cents BIGINT NOT NULL CHECK (unit_cost_cents >= 0),
  cost_cents      BIGINT,                                                  -- coût total incorporé, frais compris (à la validation)
  move_id         INT REFERENCES store_moves(id),
  CHECK (qty_refused <= qty_received),
  CHECK (qty_refused = 0 OR length(trim(COALESCE(refusal_reason, ''))) >= 3)
);
CREATE INDEX store_reception_lines_reception ON store_reception_lines (reception_id);
CREATE INDEX store_reception_lines_commande ON store_reception_lines (order_line_id);
CREATE INDEX store_reception_lines_variante ON store_reception_lines (variant_id);
CREATE TABLE store_purchase_invoices (
  id            SERIAL PRIMARY KEY,
  club_id       INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  supplier_id   INT NOT NULL REFERENCES store_suppliers(id),
  order_id      INT REFERENCES store_purchase_orders(id),
  reception_id  INT REFERENCES store_receptions(id),                       -- achat direct
  invoice_no    TEXT NOT NULL,
  invoice_date  DATE NOT NULL,
  due_date      DATE NOT NULL,
  amount_cents  BIGINT NOT NULL CHECK (amount_cents > 0),
  expense_id    INT NOT NULL REFERENCES expenses(id),                      -- LA dépense du club correspondante
  complementary BOOLEAN NOT NULL DEFAULT FALSE,                            -- facture en plus du montant commandé (aucun engagement à solder)
  attachment_id INT REFERENCES attachments(id) ON DELETE SET NULL,
  created_by    INT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_by  INT REFERENCES users(id),
  cancelled_at  TIMESTAMPTZ,
  cancel_reason TEXT
);
-- une même facture d'un fournisseur ne peut être enregistrée deux fois
CREATE UNIQUE INDEX store_purchase_invoices_numero ON store_purchase_invoices (club_id, supplier_id, lower(invoice_no)) WHERE cancelled_at IS NULL;
CREATE UNIQUE INDEX store_purchase_invoices_depense ON store_purchase_invoices (expense_id) WHERE cancelled_at IS NULL;

-- ------------------------------------------------------------ 6. Clients (données limitées au nécessaire) et ventes
CREATE TABLE store_customers (
  id            SERIAL PRIMARY KEY,
  club_id       INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  last_name     TEXT NOT NULL,
  first_name    TEXT,
  phone         TEXT,
  email         TEXT,
  address       TEXT,
  created_by    INT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  anonymized_at TIMESTAMPTZ,                       -- données personnelles effacées à la demande, ventes conservées
  UNIQUE (club_id, code)
);

CREATE TABLE store_sales (
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number         TEXT NOT NULL,
  sold_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  sale_date      DATE NOT NULL,
  seller_id      INT REFERENCES users(id),
  customer_id    INT REFERENCES store_customers(id),
  status         TEXT NOT NULL DEFAULT 'validee' CHECK (status IN ('validee','annulee')),
  gross_cents    BIGINT NOT NULL,                  -- Σ quantité × prix unitaire
  discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  net_cents      BIGINT NOT NULL CHECK (net_cents > 0),
  cogs_cents     BIGINT NOT NULL,                  -- coût des marchandises vendues à la date de la vente
  discount_reason TEXT,
  notes          TEXT,
  due_date       DATE,                             -- échéance du reste dû (vente à crédit, client identifié)
  revenue_id     INT NOT NULL UNIQUE REFERENCES revenues(id),   -- LA recette du club correspondante
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_by   INT REFERENCES users(id),
  cancelled_at   TIMESTAMPTZ,
  cancel_reason  TEXT,
  UNIQUE (club_id, number),
  CHECK (net_cents = gross_cents - discount_cents)
);
CREATE INDEX store_sales_date ON store_sales (club_id, sale_date);
CREATE INDEX store_sales_client ON store_sales (customer_id);
CREATE TABLE store_sale_lines (
  id                   SERIAL PRIMARY KEY,
  sale_id              INT NOT NULL REFERENCES store_sales(id) ON DELETE CASCADE,
  product_id           INT NOT NULL REFERENCES store_products(id),
  variant_id           INT NOT NULL REFERENCES store_variants(id),
  label                TEXT NOT NULL,              -- désignation au moment de la vente
  qty                  INT NOT NULL CHECK (qty > 0),
  unit_price_cents     BIGINT NOT NULL CHECK (unit_price_cents > 0),
  gross_cents          BIGINT NOT NULL,
  discount_cents       BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),        -- remise de la ligne
  share_discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (share_discount_cents >= 0),  -- part de la remise globale
  net_cents            BIGINT NOT NULL CHECK (net_cents >= 0),
  cogs_cents           BIGINT NOT NULL,
  move_id              INT REFERENCES store_moves(id),
  CHECK (gross_cents = qty * unit_price_cents),
  CHECK (net_cents = gross_cents - discount_cents - share_discount_cents)
);
CREATE INDEX store_sale_lines_vente ON store_sale_lines (sale_id);
CREATE INDEX store_sale_lines_variante ON store_sale_lines (variant_id);

CREATE TABLE store_orders (                        -- commandes clients (réservation de stock, livraison = vente)
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number         TEXT NOT NULL,
  customer_id    INT NOT NULL REFERENCES store_customers(id),
  order_date     DATE NOT NULL,
  expected_date  DATE,
  status         TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','confirmee','prete','livree','annulee')),
  discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  notes          TEXT,
  sale_id        INT UNIQUE REFERENCES store_sales(id),
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by   INT REFERENCES users(id),
  confirmed_at   TIMESTAMPTZ,
  ready_by       INT REFERENCES users(id),
  ready_at       TIMESTAMPTZ,
  cancelled_by   INT REFERENCES users(id),
  cancelled_at   TIMESTAMPTZ,
  cancel_reason  TEXT,
  UNIQUE (club_id, number)
);
CREATE TABLE store_order_lines (
  id               SERIAL PRIMARY KEY,
  order_id         INT NOT NULL REFERENCES store_orders(id) ON DELETE CASCADE,
  variant_id       INT NOT NULL REFERENCES store_variants(id),
  qty              INT NOT NULL CHECK (qty > 0),
  unit_price_cents BIGINT NOT NULL CHECK (unit_price_cents > 0),
  UNIQUE (order_id, variant_id)
);
CREATE INDEX store_order_lines_variante ON store_order_lines (variant_id);

-- ------------------------------------------------------------ 7. Retours, échanges, avoirs, remboursements
CREATE TABLE store_returns (
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number         TEXT NOT NULL,
  returned_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  return_date    DATE NOT NULL,
  sale_id        INT REFERENCES store_sales(id),   -- vente d'origine lorsqu'elle est disponible
  customer_id    INT REFERENCES store_customers(id),
  motive         TEXT NOT NULL CHECK (motive IN ('retour','echange_taille','echange_modele','produit_defectueux')),
  reason         TEXT,
  no_sale_reason TEXT,                             -- pourquoi la vente d'origine est introuvable
  settlement     TEXT NOT NULL CHECK (settlement IN ('remboursement','avoir','echange')),
  amount_cents   BIGINT NOT NULL CHECK (amount_cents > 0),   -- valeur reprise (diminue le chiffre d'affaires net)
  cogs_cents     BIGINT NOT NULL,                            -- coût d'origine des produits repris
  offset_cents   BIGINT NOT NULL DEFAULT 0 CHECK (offset_cents >= 0),   -- part imputée sur le reste dû de la vente d'origine
  revenue_id     INT NOT NULL UNIQUE REFERENCES revenues(id),  -- recette négative du club
  new_sale_id    INT UNIQUE REFERENCES store_sales(id),        -- échange : vente des nouveaux produits
  validation_note TEXT,
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, number),
  CHECK (sale_id IS NOT NULL OR length(trim(COALESCE(no_sale_reason, ''))) >= 5)
);
CREATE INDEX store_returns_date ON store_returns (club_id, return_date);
CREATE INDEX store_returns_vente ON store_returns (sale_id);
CREATE TABLE store_return_lines (
  id            SERIAL PRIMARY KEY,
  return_id     INT NOT NULL REFERENCES store_returns(id) ON DELETE CASCADE,
  sale_line_id  INT REFERENCES store_sale_lines(id),
  product_id    INT NOT NULL REFERENCES store_products(id),
  variant_id    INT NOT NULL REFERENCES store_variants(id),
  label         TEXT NOT NULL,
  qty           INT NOT NULL CHECK (qty > 0),
  amount_cents  BIGINT NOT NULL CHECK (amount_cents >= 0),
  cogs_cents    BIGINT NOT NULL,
  condition     TEXT NOT NULL CHECK (condition IN ('neuf','defectueux','endommage','en_attente')),     -- état constaté au retour
  final_state   TEXT CHECK (final_state IN ('revendable','defectueux','endommage')),                   -- NULL : en attente de contrôle
  decided_by    INT REFERENCES users(id),
  decided_at    TIMESTAMPTZ,
  decided_on    DATE,
  decision_note TEXT,
  move_id       INT REFERENCES store_moves(id),    -- réintégration, uniquement pour un produit validé revendable
  CHECK (move_id IS NULL OR final_state = 'revendable'),
  CHECK ((final_state IS NULL) = (decided_on IS NULL))
);
CREATE INDEX store_return_lines_retour ON store_return_lines (return_id);
CREATE INDEX store_return_lines_vente ON store_return_lines (sale_line_id);
CREATE INDEX store_return_lines_variante ON store_return_lines (variant_id);
CREATE TABLE store_credit_notes (                  -- avoirs clients
  id           SERIAL PRIMARY KEY,
  club_id      INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number       TEXT NOT NULL,
  return_id    INT NOT NULL UNIQUE REFERENCES store_returns(id),
  customer_id  INT REFERENCES store_customers(id),
  issued_on    DATE NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  used_cents   BIGINT NOT NULL DEFAULT 0 CHECK (used_cents >= 0 AND used_cents <= amount_cents),   -- utilisé ou remboursé
  created_by   INT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (club_id, number)
);
CREATE TABLE store_sale_payments (                 -- règlements d'une vente ; chacun correspond à un encaissement du club
  id                 SERIAL PRIMARY KEY,
  club_id            INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  sale_id            INT NOT NULL REFERENCES store_sales(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL DEFAULT 'paiement' CHECK (kind IN ('paiement','avoir','compensation')),
  method_id          INT REFERENCES store_payment_methods(id),
  method_label       TEXT NOT NULL,
  amount_cents       BIGINT NOT NULL CHECK (amount_cents > 0),
  paid_on            DATE NOT NULL,
  reference          TEXT,
  tendered_cents     BIGINT CHECK (tendered_cents >= amount_cents),   -- somme remise (espèces), pour le rendu de monnaie
  credit_note_id     INT REFERENCES store_credit_notes(id),
  return_id          INT REFERENCES store_returns(id),                -- reprise imputée sur le reste dû
  receipt_id         INT UNIQUE REFERENCES revenue_receipts(id) ON DELETE SET NULL,
  counter_receipt_id INT UNIQUE REFERENCES revenue_receipts(id) ON DELETE SET NULL,   -- contrepartie négative d'une compensation
  created_by         INT REFERENCES users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_by       INT REFERENCES users(id),
  cancelled_at       TIMESTAMPTZ,
  cancel_reason      TEXT,
  CHECK (kind <> 'paiement' OR method_id IS NOT NULL),
  CHECK (kind <> 'avoir' OR credit_note_id IS NOT NULL),
  CHECK (kind <> 'compensation' OR return_id IS NOT NULL)
);
CREATE INDEX store_sale_payments_vente ON store_sale_payments (sale_id);
CREATE TABLE store_refunds (                       -- argent rendu au client (retour remboursé ou avoir remboursé)
  id             SERIAL PRIMARY KEY,
  club_id        INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  return_id      INT NOT NULL REFERENCES store_returns(id),
  credit_note_id INT REFERENCES store_credit_notes(id),
  method_id      INT NOT NULL REFERENCES store_payment_methods(id),
  method_label   TEXT NOT NULL,
  amount_cents   BIGINT NOT NULL CHECK (amount_cents > 0),
  paid_on        DATE NOT NULL,
  reference      TEXT,
  receipt_id     INT UNIQUE REFERENCES revenue_receipts(id) ON DELETE SET NULL,       -- encaissement négatif du club
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------ 8. Inventaires
CREATE TABLE store_inventories (
  id              SERIAL PRIMARY KEY,
  club_id         INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  number          TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'physique' CHECK (kind IN ('ouverture','physique')),   -- ouverture : stock de départ du Store
  label           TEXT,
  inventory_date  DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours','a_valider','valide','annule')),
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by    INT REFERENCES users(id),
  submitted_at    TIMESTAMPTZ,
  validated_by    INT REFERENCES users(id),
  validated_at    TIMESTAMPTZ,
  validated_on    DATE,
  validation_note TEXT,
  cancelled_by    INT REFERENCES users(id),
  cancelled_at    TIMESTAMPTZ,
  cancel_reason   TEXT,
  UNIQUE (club_id, number)
);
CREATE TABLE store_inventory_lines (
  id              SERIAL PRIMARY KEY,
  inventory_id    INT NOT NULL REFERENCES store_inventories(id) ON DELETE CASCADE,
  variant_id      INT NOT NULL REFERENCES store_variants(id),
  theoretical_qty INT NOT NULL,                    -- stock théorique au moment du comptage
  counted_qty     INT CHECK (counted_qty >= 0),    -- stock physique ; NULL tant que non compté (jamais assimilé à zéro)
  counted_by      INT REFERENCES users(id),
  counted_at      TIMESTAMPTZ,
  unit_cost_cents BIGINT CHECK (unit_cost_cents >= 0),   -- coût unitaire retenu (stock d'ouverture, excédent)
  justification   TEXT,
  gap_value_cents BIGINT,                          -- valeur de l'écart, à la validation
  move_id         INT REFERENCES store_moves(id),
  UNIQUE (inventory_id, variant_id)
);

-- ------------------------------------------------------------ 9. Protection du stock et de l'historique
-- Une ligne du registre ne se modifie pas. Seule la suppression complète d'un club (club de démonstration) l'efface.
CREATE OR REPLACE FUNCTION store_registre_immuable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Registre des mouvements de stock : une ligne enregistrée ne peut pas être modifiée.' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER store_moves_non_modifiable BEFORE UPDATE ON store_moves FOR EACH ROW EXECUTE FUNCTION store_registre_immuable();

-- Suppression refusée tant que l'élément parent (table et colonne données en argument) existe encore
CREATE OR REPLACE FUNCTION store_historique_protege() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE existe BOOLEAN;
BEGIN
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1)', TG_ARGV[0]) INTO existe USING (to_jsonb(OLD) ->> TG_ARGV[1])::int;
  IF existe THEN
    RAISE EXCEPTION 'Historique du Store : une ligne enregistrée (%) ne peut pas être supprimée.', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER store_moves_protege BEFORE DELETE ON store_moves FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_sales_protege BEFORE DELETE ON store_sales FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_sale_lines_protege BEFORE DELETE ON store_sale_lines FOR EACH ROW EXECUTE FUNCTION store_historique_protege('store_sales', 'sale_id');
CREATE TRIGGER store_sale_payments_protege BEFORE DELETE ON store_sale_payments FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_returns_protege BEFORE DELETE ON store_returns FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_return_lines_protege BEFORE DELETE ON store_return_lines FOR EACH ROW EXECUTE FUNCTION store_historique_protege('store_returns', 'return_id');
CREATE TRIGGER store_credit_notes_protege BEFORE DELETE ON store_credit_notes FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_refunds_protege BEFORE DELETE ON store_refunds FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');
CREATE TRIGGER store_purchase_invoices_protege BEFORE DELETE ON store_purchase_invoices FOR EACH ROW EXECUTE FUNCTION store_historique_protege('clubs', 'club_id');

-- Contrôles à la validation de la transaction : le stock affiché est exactement celui du dernier mouvement, et les mouvements
-- d'une variante s'enchaînent sans rupture. Une quantité modifiée sans mouvement fait échouer toute l'opération.
CREATE OR REPLACE FUNCTION store_stock_coherent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v RECORD; m RECORD;
BEGIN
  SELECT stock_qty, stock_value_cents INTO v FROM store_variants WHERE id = NEW.id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT stock_after, value_after_cents INTO m FROM store_moves WHERE variant_id = NEW.id ORDER BY id DESC LIMIT 1;
  IF v.stock_qty <> COALESCE(m.stock_after, 0) OR v.stock_value_cents <> COALESCE(m.value_after_cents, 0) THEN
    RAISE EXCEPTION 'Stock de la variante % modifié sans mouvement de stock : opération refusée.', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER store_variants_stock AFTER INSERT OR UPDATE OF stock_qty, stock_value_cents ON store_variants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_stock_coherent();

CREATE OR REPLACE FUNCTION store_mouvements_enchaines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD; s RECORD; v RECORD;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM store_moves WHERE id = NEW.id) THEN RETURN NULL; END IF;
  SELECT stock_after, value_after_cents INTO p FROM store_moves WHERE variant_id = NEW.variant_id AND id < NEW.id ORDER BY id DESC LIMIT 1;
  IF NEW.stock_before <> COALESCE(p.stock_after, 0) OR NEW.value_after_cents <> COALESCE(p.value_after_cents, 0) + NEW.value_cents THEN
    RAISE EXCEPTION 'Mouvement % : stock avant mouvement différent du stock après le mouvement précédent.', NEW.number USING ERRCODE = 'check_violation';
  END IF;
  SELECT stock_after, value_after_cents INTO s FROM store_moves WHERE variant_id = NEW.variant_id ORDER BY id DESC LIMIT 1;
  SELECT stock_qty, stock_value_cents INTO v FROM store_variants WHERE id = NEW.variant_id;
  IF v.stock_qty <> s.stock_after OR v.stock_value_cents <> s.value_after_cents THEN
    RAISE EXCEPTION 'Mouvement % : stock de la variante non mis à jour.', NEW.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER store_moves_enchainement AFTER INSERT ON store_moves
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_mouvements_enchaines();

-- ------------------------------------------------------------ 10. Clés étrangères « NO ACTION » rendues différables (comme la migration 002)
-- Comportement inchangé en usage normal ; permet la suppression complète d'un club (réinitialisation du club de démonstration).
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
