-- Effacement définitif d'un approvisionnement ou d'une commande déjà annulés, par l'administrateur.
--
-- Le registre des mouvements reste protégé : ces deux contrôles ne s'ouvrent que pour la transaction qui pose « store.effacement »
-- (server/src/lib/store-purge.ts). Aucune donnée existante n'est modifiée par cette migration.
CREATE OR REPLACE FUNCTION store_registre_immuable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('store.effacement', true) = 'oui' AND (to_jsonb(NEW) - ARRAY['stock_before','stock_after','value_after_cents']) = (to_jsonb(OLD) - ARRAY['stock_before','stock_after','value_after_cents']) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Registre des mouvements de stock : une ligne enregistrée ne peut pas être modifiée.' USING ERRCODE = 'check_violation';
END $$;
CREATE OR REPLACE FUNCTION store_historique_protege() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE existe BOOLEAN;
BEGIN
  IF current_setting('store.effacement', true) = 'oui' AND TG_TABLE_NAME IN ('store_moves','store_purchase_invoices','store_invoice_parts') THEN RETURN OLD; END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1)', TG_ARGV[0]) INTO existe USING (to_jsonb(OLD) ->> TG_ARGV[1])::int;
  IF existe THEN
    RAISE EXCEPTION 'Historique du Store : une ligne enregistrée (%) ne peut pas être supprimée.', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
