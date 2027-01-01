-- Points : la règle officielle du football (victoire 3, nul 1, défaite 0) s'applique désormais partout.
-- Un barème différent enregistré auparavant (paramètres du club ou d'une compétition) faussait le total des points
-- (ex. victoire = 1 point : 2 victoires affichaient 2 points au lieu de 6). Il est ramené à la règle officielle ;
-- l'ancienne valeur est conservée dans le journal d'audit. Aucun match, score ni autre donnée n'est modifié.
INSERT INTO audit_log(club_id, user_label, action, entity, entity_id, before, after, reason)
SELECT id, 'Mise à jour de l''application', 'migration', 'clubs', id::text, jsonb_build_object('points_rules', points_rules),
       jsonb_build_object('points_rules', '{"win":3,"draw":1,"loss":0}'::jsonb), 'Barème des points ramené à la règle officielle (3/1/0)'
FROM clubs WHERE points_rules IS DISTINCT FROM '{"win":3,"draw":1,"loss":0}'::jsonb;
UPDATE clubs SET points_rules = '{"win":3,"draw":1,"loss":0}'::jsonb WHERE points_rules IS DISTINCT FROM '{"win":3,"draw":1,"loss":0}'::jsonb;

INSERT INTO audit_log(club_id, user_label, action, entity, entity_id, before, after, reason)
SELECT club_id, 'Mise à jour de l''application', 'migration', 'competitions', id::text, jsonb_build_object('nom', name, 'points_rules', points_rules),
       jsonb_build_object('points_rules', NULL), 'Barème propre à la compétition retiré : règle officielle (3/1/0) appliquée'
FROM competitions WHERE points_rules IS NOT NULL;
UPDATE competitions SET points_rules = NULL WHERE points_rules IS NOT NULL;
