-- Migration 002 — Clés étrangères « NO ACTION » rendues DEFERRABLE INITIALLY IMMEDIATE.
-- Comportement inchangé en usage normal ; permet, dans une transaction avec SET CONSTRAINTS ALL DEFERRED,
-- la suppression complète d'un club (ex. réinitialisation du club de démonstration).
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
