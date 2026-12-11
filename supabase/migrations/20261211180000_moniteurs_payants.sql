-- Moniteurs indépendants payants (11 décembre 2026). Rejouable : if not exists.
--
-- 1. Créno Pro moniteur : le moniteur choisit sa formule dans le formulaire de sa vitrine (gratuit ou partenaire).
--    Après le paiement Stripe (référence pro-moniteur-<id>), William met "formule": "partenaire" dans data/pros.json.
alter table public.pros_proposes add column if not exists formule text
  check (formule is null or formule in ('gratuit', 'partenaire'));

-- 2. Payer au contact (éteint tant que site.json « paiement_au_contact » vaut false) : le moniteur achète des
--    crédits (paiement Stripe unique, référence contacts-<id du compte>) ; chaque réponse à une demande d'élève
--    en utilise un. La fonction compte enregistre ici chaque paiement vérifié chez Stripe (une ligne par paiement).
create table if not exists public.achats_contacts (
  session_id text primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users (id) on delete cascade,
  credits integer not null check (credits > 0),
  montant integer not null check (montant > 0)
);
alter table public.achats_contacts enable row level security;
-- Aucune politique : seules les fonctions serveur (service_role) y accèdent.
create index if not exists achats_contacts_user on public.achats_contacts (user_id);

-- Réponse payée avec un crédit (seulement quand le paiement au contact est allumé).
alter table public.reponses_demandes add column if not exists credit boolean not null default false;
