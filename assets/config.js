/*
  Réglages de Créno côté navigateur.

  supabaseUrl / supabaseAnonKey : l'adresse du projet (Project URL) et la clé publique
  (anon public ou publishable), visibles dans Supabase > Project Settings > API.
  N'y mets JAMAIS la clé service_role ou secret : elle est secrète.
  La clé publique est faite pour être visible : les tables sont protégées
  (le site peut seulement ajouter des réponses, jamais les lire).

  lienPaiementPack : le lien de paiement Stripe du Pack candidat libre (prix_pack de site.json, 9,99 € depuis le
  28 décembre 2026 ; paiement unique) : https://buy.stripe.com/... L'ancien lien à 14,99 € a été retiré le même jour.
  lienPackParcours : le lien de l'abonnement « Pack + parcours d'examen » (prix_parcours de site.json, par mois, sans
  engagement). Dans Stripe : un lien de paiement avec un prix RÉCURRENT (mensuel), et « Après le paiement » :
  https://www.xn--crnopermis-c7a.fr/pack-candidat-libre/parcours/?abonnement={CHECKOUT_SESSION_ID}
  Vide : le bouton de la formule annonce « bientôt ».
  lienPaiementPackDdt : celui de la formule « Pack candidat libre + DDT » à 24,99 € (même réglage « Après le
  paiement » que le pack, même adresse de retour ci-dessous). Vide : le bouton de cette formule annonce « bientôt ».
  Dans Stripe, règle « Après le paiement » sur « Rediriger vers ton site » avec l'adresse :
  https://www.xn--crnopermis-c7a.fr/pack-candidat-libre/acces/?session_id={CHECKOUT_SESSION_ID}
  Depuis le 2 décembre 2026, tous ces liens viennent du compte Stripe « Créno », séparé de celui d'Oralixia.

  lienCrenoPro : le lien de paiement Stripe de l'abonnement Créno Pro des auto-écoles (19,99 € par mois).
  lienCrenoProLoueur : celui des loueurs (vide : les loueurs utilisent aussi lienCrenoPro).
  lienCrenoProMoniteur : celui des moniteurs indépendants (prix : prix_creno_pro_moniteur de site.json).
  Vide : l'offre Créno Pro moniteur reste cachée sur le site (rien n'est affiché).
  lienContactsMoniteur : le lien d'un pack de crédits de contact (paiement unique), pour le jour où site.json
  « paiement_au_contact » passe à true. Chaque crédit vaut prix_contact_centimes (200 = 2 €) : un pack de 20 € = 10 crédits.
  Dans Stripe, « Après le paiement » : https://www.xn--crnopermis-c7a.fr/compte/?contacts={CHECKOUT_SESSION_ID}#contacts
  Vide : la demande est enregistrée et tu recontactes le pro pour l'activer.


  lienExamensCode : le lien de paiement Stripe des examens blancs du code (paiement unique, prix_examens_code de
  site.json, 4 €). Dans Stripe, « Après le paiement » : « Rediriger vers ton site » avec l'adresse
  https://www.xn--crnopermis-c7a.fr/code/examens-blancs/?examens={CHECKOUT_SESSION_ID}
  Vide : la page Examens blancs affiche « Le paiement ouvre très bientôt ».

  lienGererAbonnement : le lien du portail client Stripe (Stripe > Paramètres > Billing > Portail client,
  « Lien de connexion », https://billing.stripe.com/p/login/...). Les pros abonnés à Créno Pro y retrouvent
  leurs factures, changent leur carte ou arrêtent l'abonnement, depuis « Gérer mon compte ».
  Vide : le compte leur propose de t'écrire pour arrêter.

  Le lien de paiement des alertes ne va pas ici : il se règle dans les secrets Supabase
  (ALERTES_LIEN_STRIPE), voir supabase/functions/alertes/index.ts.

  Sans Supabase, formEndpoint peut recevoir les réponses (Formspree, Getform...).
  Si les deux sont vides, les réponses restent sur l'appareil de la personne.
*/
window.CRENO_CONFIG = {
  supabaseUrl: "https://bfcgtjkzgvpaafyclnmt.supabase.co",
  supabaseAnonKey: "sb_publishable_X-hWXCFGAVrRr4OOpxePKg_TGyyULKd",
  lienPaiementPack: "https://buy.stripe.com/6oU3cucGN7Areca85IdZ607",
  lienPackParcours: "https://buy.stripe.com/00w14m8qxg6Xd862LodZ608",
  lienPaiementPackDdt: "",
  lienCrenoPro: "https://buy.stripe.com/bJe00idKR07Z6JI3PsdZ600",
  lienCrenoProLoueur: "https://buy.stripe.com/5kQ4gyfSZ6wn4BAdq2dZ601",
  lienCrenoProMoniteur: "https://buy.stripe.com/14AbJ0bCJ07Zfge4TwdZ605",
  lienContactsMoniteur: "",
  lienExamensCode: "https://buy.stripe.com/cNi6oGcGN07Zd86fyadZ606",
  lienGererAbonnement: "",
  formEndpoint: ""
};
