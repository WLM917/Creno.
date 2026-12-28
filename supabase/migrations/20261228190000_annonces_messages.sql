-- Annonces et messagerie (28 décembre 2026, demande de William : « l'élève indique son prix, une auto-école d'accord
-- accepte ; les pros font leurs propres offres ; et un endroit pour discuter à travers Créno »). Rejouable.

-- 1. La demande de l'élève : son prix, ses heures, quand il veut passer, sa boîte de vitesses.
alter table public.demandes_pros add column if not exists budget integer;
alter table public.demandes_pros add column if not exists heures integer;
alter table public.demandes_pros add column if not exists quand text;
alter table public.demandes_pros add column if not exists boite text;
alter table public.demandes_pros add column if not exists precisions text;
alter table public.demandes_pros drop constraint if exists demandes_pros_budget_ok;
alter table public.demandes_pros add constraint demandes_pros_budget_ok check (budget is null or budget between 1 and 5000);
alter table public.demandes_pros drop constraint if exists demandes_pros_heures_ok;
alter table public.demandes_pros add constraint demandes_pros_heures_ok check (heures is null or heures between 0 and 60);
alter table public.demandes_pros drop constraint if exists demandes_pros_quand_ok;
alter table public.demandes_pros add constraint demandes_pros_quand_ok
  check (quand is null or quand in ('vite', '1-mois', '1-3-mois', '3-mois-plus', 'date'));
alter table public.demandes_pros drop constraint if exists demandes_pros_boite_ok;
alter table public.demandes_pros add constraint demandes_pros_boite_ok check (boite is null or boite in ('manuelle', 'automatique', 'les-deux'));
alter table public.demandes_pros drop constraint if exists demandes_pros_precisions_ok;
alter table public.demandes_pros add constraint demandes_pros_precisions_ok check (precisions is null or char_length(precisions) <= 500);

-- 2. La réponse du pro : il accepte le prix de l'élève, ou en propose un autre. Le contact devient facultatif :
--    on peut aussi s'écrire sur Créno (conversation_id).
alter table public.reponses_demandes add column if not exists prix integer;
alter table public.reponses_demandes add column if not exists accepte boolean not null default false;
alter table public.reponses_demandes add column if not exists conversation_id bigint;
alter table public.reponses_demandes alter column contact drop not null;
alter table public.reponses_demandes drop constraint if exists reponses_demandes_prix_ok;
alter table public.reponses_demandes add constraint reponses_demandes_prix_ok check (prix is null or prix between 1 and 5000);

-- 3. Les offres des pros (auto-écoles, moniteurs, loueurs), publiées par un compte pro dont l'établissement a été
--    vérifié par Créno (liens_pros, statut « verifie »). Pas de paiement par Créno, pas de commission.
create table if not exists public.offres_pros (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users (id) on delete cascade,
  pro_ref text not null check (char_length(pro_ref) between 4 and 80),
  pro_type text not null check (pro_type in ('auto-ecole', 'moniteur', 'loueur')),
  pro_nom text not null check (char_length(pro_nom) between 2 and 200),
  departement text not null check (departement ~ '^[0-9]{2,3}$|^2[AB]$'),
  villes text check (villes is null or char_length(villes) <= 160),
  type text not null check (type in ('presentation-examen', 'heures', 'examen-blanc', 'location-voiture', 'promo-location')),
  titre text not null check (char_length(titre) between 4 and 90),
  description text check (description is null or char_length(description) <= 800),
  prix integer not null check (prix between 1 and 5000),
  unite text not null check (unite in ('forfait', 'heure', 'jour')),
  heures integer check (heures is null or heures between 0 and 60),
  boite text check (boite is null or boite in ('manuelle', 'automatique', 'les-deux')),
  fin date not null,
  statut text not null default 'publiee' check (statut in ('publiee', 'retiree', 'retiree_admin')),
  motif text check (motif is null or char_length(motif) <= 300)
);
create index if not exists offres_pros_liste on public.offres_pros (statut, departement, created_at desc);
create index if not exists offres_pros_user on public.offres_pros (user_id);
alter table public.offres_pros enable row level security;

-- 4. Les conversations entre un élève et un pro (une par paire de comptes), et leurs messages.
--    Lues seulement par les deux comptes, via la fonction compte. Supprimées 12 mois après le dernier message.
create table if not exists public.conversations (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  maj_le timestamptz not null default now(),
  eleve_id uuid not null references auth.users (id) on delete cascade,
  pro_id uuid not null references auth.users (id) on delete cascade,
  pro_nom text not null check (char_length(pro_nom) between 2 and 200),
  pro_type text not null check (pro_type in ('auto-ecole', 'moniteur', 'loueur')),
  pro_verifie boolean not null default false,
  sujet text not null check (char_length(sujet) between 2 and 200),
  demande_id bigint references public.demandes_pros (id) on delete set null,
  offre_id bigint references public.offres_pros (id) on delete set null,
  non_lu_eleve integer not null default 0,
  non_lu_pro integer not null default 0,
  bloquee_par text check (bloquee_par is null or bloquee_par in ('eleve', 'pro', 'admin')),
  signalee boolean not null default false,
  unique (eleve_id, pro_id)
);
create index if not exists conversations_eleve on public.conversations (eleve_id, maj_le desc);
create index if not exists conversations_pro on public.conversations (pro_id, maj_le desc);
alter table public.conversations enable row level security;

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  conversation_id bigint not null references public.conversations (id) on delete cascade,
  auteur text not null check (auteur in ('eleve', 'pro')),
  texte text not null check (char_length(texte) between 1 and 2000),
  contexte text check (contexte is null or char_length(contexte) <= 200)
);
create index if not exists messages_conversation on public.messages (conversation_id, id);
alter table public.messages enable row level security;

-- Aucune politique : seules les fonctions serveur (service_role) lisent et écrivent.
revoke all on public.offres_pros, public.conversations, public.messages from anon, authenticated;
