-- Examens blancs du code payants (25 décembre 2026). Rejouable : if not exists.
--
-- L'examen n° 1 est gratuit et public (data/code/examen-1.json). Les suivants se débloquent tous avec un seul
-- paiement (site.json prix_examens_code, 4 € ; secret EXAMENS_MONTANT_CENTIMES, 400 par défaut). Leurs questions
-- ne sont jamais dans le dépôt en clair : elles y sont chiffrées (data/code/prive/examen-<n>.cms) et le robot
-- « Ranger les examens du code » (.github/workflows/examens-code.yml) les déchiffre et les range ici.

-- 1. Les examens payants (lus seulement par la fonction compte, pour un compte qui a payé).
create table if not exists public.examens_code (
  numero integer primary key check (numero >= 2),
  titre text not null,
  nb integer not null check (nb > 0),
  questions jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.examens_code enable row level security;

-- 2. Les paiements vérifiés chez Stripe (référence examens-<id du compte>), et les accès offerts depuis le
--    tableau de bord (session_id « offert-<uuid> »). Une ligne par paiement.
create table if not exists public.achats_examens (
  session_id text primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users (id) on delete cascade,
  montant integer not null check (montant > 0)
);
alter table public.achats_examens enable row level security;
create index if not exists achats_examens_user on public.achats_examens (user_id);

-- 3. La clé privée qui déchiffre les examens, créée par le robot à son premier passage (la clé publique est
--    dans le dépôt : data/code/prive/cle-publique.pem). Personne d'autre ne la lit.
create table if not exists public.cles_privees (
  nom text primary key,
  cle text not null,
  certificat text not null,
  created_at timestamptz not null default now()
);
alter table public.cles_privees enable row level security;

-- Aucune politique : seules les fonctions serveur et le robot (service_role) y accèdent.
revoke all on public.examens_code, public.achats_examens, public.cles_privees from anon, authenticated;
