-- Abonnement « Pack + parcours d'examen » (28 décembre 2026, choix de William). Rejouable : if not exists.
--
-- Deux formules : le Pack candidat libre (guide + alertes sans limite), payé une seule fois (achats_pack), et le
-- Pack + parcours d'examen, payé chaque mois sans engagement (abonnement Stripe, client_reference_id=parcours-<compte>).
-- Une ligne par abonnement Stripe (id sub_…), recopiée et revérifiée chez Stripe par la fonction compte ; les accès
-- offerts depuis le tableau de bord ont un id « offert-<uuid> » et ne se terminent pas tout seuls.
create table if not exists public.abonnements (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  produit text not null default 'parcours' check (produit in ('parcours')),
  statut text not null,                     -- statut Stripe : active, trialing, past_due, canceled, unpaid, incomplete…
  fin_periode timestamptz,                  -- fin de la période déjà payée (vide pour un accès offert)
  resilie boolean not null default false,   -- résiliation demandée : l'abonnement s'arrête à fin_periode
  resilie_le timestamptz,
  montant integer,                          -- prix par mois, en centimes
  session_id text,                          -- paiement Stripe qui a ouvert l'abonnement
  verifie_le timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.abonnements enable row level security;
create index if not exists abonnements_user on public.abonnements (user_id);

-- Aucune politique : seules les fonctions serveur (service_role) lisent et écrivent.
revoke all on public.abonnements from anon, authenticated;
