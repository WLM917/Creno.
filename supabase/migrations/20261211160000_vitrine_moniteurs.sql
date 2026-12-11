-- Vitrine des moniteurs indépendants (onglet « Moniteurs indépendants » de /pro/, 11 décembre 2026).
-- Le moniteur remplit sa vitrine ; William vérifie son autorisation d'enseigner et son auto-école de
-- rattachement, puis la publie à la main dans data/pros.json. Rejouable : add column if not exists.
alter table public.pros_proposes add column if not exists diplome text
  check (diplome is null or diplome in ('ecsr', 'bepecaser', 'autre'));
alter table public.pros_proposes add column if not exists secteur text
  check (secteur is null or char_length(secteur) <= 200);
alter table public.pros_proposes add column if not exists prix_heure integer
  check (prix_heure is null or prix_heure between 0 and 500);
alter table public.pros_proposes add column if not exists prix_bilan integer
  check (prix_bilan is null or prix_bilan between 0 and 1000);
alter table public.pros_proposes add column if not exists vehicule text
  check (vehicule is null or char_length(vehicule) <= 80);
alter table public.pros_proposes add column if not exists boite text
  check (boite is null or boite in ('manuelle', 'automatique', 'les-deux'));
alter table public.pros_proposes add column if not exists email text
  check (email is null or char_length(email) <= 200);
alter table public.pros_proposes add column if not exists presentation text
  check (presentation is null or char_length(presentation) <= 300);
-- Cases cochées par le moniteur : cours dans le cadre d'une auto-école agréée, pas d'accompagnement
-- payant d'un candidat libre le jour de l'examen (engagement), et accord pour une vitrine publique (publication).
alter table public.pros_proposes add column if not exists engagement boolean;
alter table public.pros_proposes add column if not exists publication boolean;
