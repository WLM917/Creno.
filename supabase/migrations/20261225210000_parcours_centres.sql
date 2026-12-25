-- Parcours d'entraînement autour des centres d'examen (25 décembre 2026). Rejouable : if not exists.
--
-- Calculés par le robot « Parcours d'examen » (.github/workflows/parcours-examen.yml, scripts/parcours_examen.py)
-- à partir de l'adresse officielle du centre (data/centres_examen.json) et d'OpenStreetMap. Réservés au Pack
-- candidat libre : seule la fonction compte (action parcours) les lit, pour un compte qui a acheté le pack.
-- La liste publique des centres prêts est dans data/parcours_index.json.
create table if not exists public.parcours_centres (
  id text primary key check (id ~ '^[0-9A-Za-z-]{3,80}$'),
  departement text not null,
  ville text not null,
  lieu text,
  nb integer not null check (nb >= 0),
  donnees jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.parcours_centres enable row level security;
-- Aucune politique : seules les fonctions serveur et le robot (service_role) y accèdent.
revoke all on public.parcours_centres from anon, authenticated;
