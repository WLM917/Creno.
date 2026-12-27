-- Plan des rues autour de chaque centre d'examen (27 décembre 2026). Rejouable : if not exists.
--
-- Pour « Crée ton propre parcours » : l'élève trace son parcours rue par rue sur la carte. Le robot « Parcours d'examen »
-- (scripts/parcours_calcul.py, graphe_rues) range ici les carrefours et les rues entre deux carrefours, à 3 km du départ,
-- avec les sens uniques. Colonne à part : elle n'est envoyée que quand l'élève ouvre l'outil (fonction compte, action
-- parcours { id, rues: true }), pas avec les parcours. Données © les contributeurs d'OpenStreetMap (ODbL).
alter table public.parcours_centres add column if not exists rues jsonb;
