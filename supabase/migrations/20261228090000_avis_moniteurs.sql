-- Avis des élèves sur les moniteurs indépendants (28 décembre 2026, demande de William). Rejouable.
--
-- Un élève connecté (compte élève) note de 1 à 5 étoiles un moniteur de data/pros.json, avec un commentaire facultatif,
-- le type de cours et le mois du cours, et atteste sur l'honneur avoir pris au moins un cours avec lui. Un avis par
-- compte et par moniteur (le modifier le renvoie en contrôle). William contrôle chaque avis avant publication
-- (tableau de bord) : publié, ou refusé avec un motif envoyé à l'auteur (article D. 111-19 du code de la consommation).
-- Les avis publiés sont recopiés chaque jour dans data/avis_moniteurs.json (scripts/sync_prix.py) et gardés 3 ans.
-- Le moniteur (son compte pro, relié par la proposition de vitrine) peut répondre une fois à chaque avis.
-- Aucun accès public : seules les fonctions serveur compte et stats lisent et écrivent ici.
create table if not exists public.avis_moniteurs (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  modifie_le timestamptz,
  user_id uuid not null references auth.users (id) on delete cascade,
  moniteur text not null check (moniteur ~ '^[a-z0-9-]{3,80}$'),
  note smallint not null check (note between 1 and 5),
  texte text check (texte is null or char_length(texte) <= 800),
  auteur text check (auteur is null or char_length(auteur) <= 40),
  prestation text not null check (prestation in ('heures', 'bilan', 'examen-blanc', 'parcours', 'presentation', 'autre')),
  experience text not null check (experience ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  atteste boolean not null check (atteste),
  contact_creno boolean not null default false,
  statut text not null default 'en_attente' check (statut in ('en_attente', 'publie', 'refuse', 'retire')),
  motif text check (motif is null or char_length(motif) <= 300),
  traite_le timestamptz,
  publie_le timestamptz,
  reponse text check (reponse is null or char_length(reponse) <= 600),
  reponse_le timestamptz,
  unique (user_id, moniteur)
);
create index if not exists avis_moniteurs_statut on public.avis_moniteurs (statut, created_at);
create index if not exists avis_moniteurs_moniteur on public.avis_moniteurs (moniteur, statut);
alter table public.avis_moniteurs enable row level security;
-- Aucune politique : seules les fonctions serveur y accèdent.
revoke all on public.avis_moniteurs from anon, authenticated;
