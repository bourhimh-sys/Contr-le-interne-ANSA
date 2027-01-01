-- Droits par utilisateur : rôle « stagiaire », droits personnalisés, limitation à un ou plusieurs départements,
-- date de fin d'accès ; rattachement facultatif des équipes à un département. Aucune donnée existante n'est modifiée.
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%role%' LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','president','dg','finance','sport','formation','administratif','auditeur','stagiaire'));
ALTER TABLE users ADD COLUMN permissions    TEXT[];   -- NULL : droits du rôle ; sinon liste personnalisée
ALTER TABLE users ADD COLUMN department_ids INT[];    -- NULL ou vide : tous les départements
ALTER TABLE users ADD COLUMN access_until   DATE;     -- fin d'accès (ex. fin de stage) ; NULL : sans limite
ALTER TABLE teams ADD COLUMN department_id  INT REFERENCES departments(id) ON DELETE SET NULL;
