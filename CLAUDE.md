# Créno — contexte du projet

Lis ce fichier avant toute modification. Il résume le projet, ce qui est déjà construit,
les règles à ne jamais casser et la feuille de route.

## Le projet

**Créno** : « le bon créneau pour ton permis ». Le nom joue sur le double sens : le créneau
est une manœuvre du permis, et c'est aussi la place d'examen que cherchent les candidats.

Site web pour les jeunes qui passent le permis B, d'abord en Île-de-France (département
par défaut : Essonne, 91), avec les données de toute la France. Trois piliers, au même endroit :

1. **Choisir son auto-école** : classement par département selon le taux de réussite officiel
   ET le coût réel du permis (forfait + heures en plus + frais d'examen), avec un filtre budget.
2. **Passer en candidat libre** : trouver une voiture à double commande à louer, comprendre
   RdvPermis, trouver une date d'examen plus vite (légalement).
3. **Préparer le jour de l'examen** : checklist, règles, résultat, que faire en cas d'échec.

Différence avec les concurrents : personne ne réunit le **coût réel** (pas seulement le taux
de réussite) et le **parcours candidat libre** au même endroit.

Public : 17-25 ans, souvent sur téléphone, budget serré. Ton : tutoiement, français simple,
phrases courtes, aucun jargon administratif sans explication.

## Architecture : site statique généré

Pas de framework, pas de serveur. Un script Python génère des pages HTML complètes, lisibles
par Google sans JavaScript ; le JavaScript ajoute seulement l'interactivité (filtres, recherche).
**Les pages HTML à la racine sont générées : ne les modifie pas à la main.** Modifie les modèles
ou le générateur, puis relance `python3 scripts/build_site.py` (Python 3.12 ou plus).

```
site.json                         réglages : adresse du site (canonical, sitemap), département par défaut,
                                  e-mail de contact, nb minimum de déclarations, code Google Search Console,
                                  prix du pack, prix_alertes (par mois) et essai_alertes_jours, alertes_payantes (false :
                                  alertes gratuites), prix_creno_pro (19,99 € par mois), prix_creno_pro_moniteur (9,99 €),
                                  paiement_au_contact (false) + prix_contact_centimes (200), filtre_budget (false : barre « Budget maximum »
                                  masquée tant qu'on ne connaît pas les prix des auto-écoles), vercel_analytics,
                                  editeur (mentions légales) et mediateur_consommation (CGV)
templates/*.html                  contenu des pages fixes (accueil, candidat-libre, demande-place, examen, methode,
                                  cout-du-permis, confidentialite, alertes, pack, moniteurs, pro,
                                  mentions-legales, cgv, etat = pages de retour, alertes-continuer, admin, rapport, compte),
                                  avec des {{variables}}
scripts/build_site.py             génère toutes les pages + sitemap.xml, robots.txt, 404.html, data/recherche.json,
                                  badges/<agrément>.svg (top 10 de chaque département) et data/badges.json
scripts/import_auto_ecoles.py     importe le CSV officiel -> data/, puis lance build_site.py
                                  (--prix-seulement : refusionne data/prix.json sans CSV)
scripts/sync_prix.py              lit les déclarations dans Supabase, calcule les médianes -> data/prix.json,
                                  et les tarifs vérifiés des auto-écoles (tarifs_proposes, valide = true) -> data/tarifs.json
supabase/migrations/*.sql         tables + sécurité. Toujours REJOUABLES (if not exists / drop ... if exists) :
                                  testées sur un vrai Postgres 16 local (/usr/lib/postgresql/16/bin). 1re migration : formulaires (insertion seule pour le site).
                                  2e : abonnes_alertes et signalements (aucun accès public, seulement les
                                  fonctions), pros_proposes, demandes_pros, contacts_pros, clics (insertion
                                  seule), espace de stockage privé « pack ». Puis creno_pro_demandes
                                  (demandes d'abonnement Créno Pro des auto-écoles, aucun accès public).
                                  Puis stats_boutons(depuis) et stats_jours(depuis) pour le tableau de bord.
                                  Puis comptes (profils, liens_pros, achats_pack, colonne user_id des formulaires).
                                  Puis dossiers_ddt (demandes de place à préparer pour les acheteurs du pack).
                                  Puis ddt_demarches (démarche de chaque département, réservée au pack).
                                  Puis vitrine_moniteurs (colonnes de la vitrine des moniteurs dans pros_proposes).
                                  Puis moniteurs_payants (pros_proposes.formule, achats_contacts, reponses_demandes.credit).
                                  Puis examens_code (examens_code, achats_examens, cles_privees : aucun accès public).
                                  Puis parcours_centres (parcours d'entraînement du pack, aucun accès public), parcours_rues.
                                  Puis avis_moniteurs (avis des élèves sur les moniteurs, aucun accès public).
                                  Puis abonnements_parcours (table abonnements : abonnement Stripe « Pack + parcours d'examen »
                                  ou accès offert offert-<uuid>, aucun accès public).
                                  Dernière : annonces_messages (demandes_pros + budget, heures, quand, boite, precisions ; reponses_demandes
                                  + prix, accepte, conversation_id, contact facultatif ; offres_pros, conversations, messages : aucun accès public)
supabase/functions/alertes/       fonction serveur (Deno) : abonnement, paiement Stripe, confirmation,
                                  désabonnement, signalement de places + envoi des e-mails (Resend)
supabase/functions/pack/          fonction serveur : vérifie le paiement Stripe, renvoie un lien de 1 h vers le PDF
supabase/functions/stats/         fonction serveur : compteur des contacts envoyés aux pros, rapports des pros,
                                  tableau de bord (protégé par ADMIN_CODE), boutons « Publier / C'est fait » du tableau de bord
supabase/functions/compte/        fonction serveur : « Gérer mon compte » (moi, profil, pack, pack_email, places, dossier,
                                  lier, supprimer) ; reçoit le jeton de connexion { jeton } et ne renvoie que ce qui est au compte
supabase/functions/pros/          fonction serveur : demandes d'élèves (publication, liste sans contact, réponses
                                  des pros, fermeture) et formulaires des pros (tarifs, services, messages, inscription
                                  des loueurs, demande Créno Pro), avec un e-mail à William (ADMIN_EMAIL) pour chaque envoi
.github/workflows/                brancher-supabase.yml : à chaque changement de supabase/ (ou Run workflow), crée les
                                  tables (scripts/migrer_supabase.py, par l'API Supabase avec le jeton, sans mot de
                                  passe), déploie les 5 fonctions sans JWT, copie les secrets GitHub dans
                                  Supabase, règle Supabase Auth (étape 5 « Comptes » : adresse du site, mot de passe
                                  de 8 caractères, autoconfirmation tant qu'il n'y a pas de SMTP, SMTP Resend si
                                  RESEND_API_KEY), remplit config.js s'il est vide. William n'a pas d'ordinateur (iPad) :
                                  tout le branchement Supabase passe par là.
                                  mise-a-jour-prix.yml : chaque jour, lit Supabase (sync_prix.py), régénère et publie.
                                  examens-code.yml (« Ranger les examens du code ») : à chaque data/code/prive/*.cms poussé,
                                  déchiffre les examens payants et les range dans Supabase (scripts/ranger_examens.py).
                                  parcours-examen.yml (« Parcours d'examen », Run workflow) : calcule les parcours d'entraînement
                                  autour des centres et les range dans Supabase (scripts/parcours_examen.py + parcours_calcul.py).
                                  Secrets GitHub : SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_ID, ADMIN_CODE,
                                  ADMIN_EMAIL, puis STRIPE_SECRET_KEY, RESEND_API_KEY, ALERTES_EXPEDITEUR.
                                  Résultat de chaque étape (et erreur exacte) sur la page Summary du lancement.
scripts/cle_supabase.py           trouve la clé publique / service_role dans `supabase projects api-keys -o json`
                                  (pour les workflows, jamais affichée)
assets/style.css                  styles (tokens de couleur en haut, thème clair et sombre)
assets/app.js                     comptes (connexion Supabase Auth en REST, sans bibliothèque ; formulaires data-compte),
                                  recherche de ville, filtres des pages département, calculateur,
                                  formulaires (Supabase), checklist, alertes, achat et accès au pack,
                                  outil badge de l'espace pros, comptage des clics vers les partenaires
assets/config.js                  supabaseUrl + supabaseAnonKey (clé publique), lienPaiementPack (Stripe, pack 9,99 € ; VIDÉ le
                                  28 décembre 2026 : l'ancien lien était à 14,99 €), lienPackParcours (abonnement Pack + parcours, vide = « bientôt »),
                                  lienCrenoPro (abonnement Stripe 19,99 €/mois des auto-écoles),
                                  lienCrenoProLoueur (celui des loueurs ; vide = lienCrenoPro), lienPaiementPackDdt,
                                  lienCrenoProMoniteur (rempli le 28 décembre 2026 : offre visible ; vide = offre cachée), lienContactsMoniteur (crédits de contact),
                                  lienExamensCode (examens blancs du code, 4 € ; rempli le 28 décembre 2026 ; vide = « Le paiement ouvre très bientôt »),
                                  lienGererAbonnement (portail client Stripe ; vidé le 2 décembre 2026 : l'ancien était une
                                  copie du lien de paiement loueur, en attente du lien du compte Créno), formEndpoint de secours
assets/og.png                     image de partage (réseaux sociaux), avec le logo
assets/icone-creno.svg, icone-creno-32.png, icone-creno-180.png, favicon.ico (racine)  icône d'onglet et d'écran
                                  d'accueil (iPhone, iPad). Nouveau logo = nouveaux noms de fichiers (Safari garde les anciennes icônes)
data/index.json                   départements (code, nom, nb, moyenne), date d'import
data/departements/<code>.json     auto-écoles d'un département (id = numéro d'agrément raf_numero)
data/prix.json                    prix déclarés par les élèves, par numéro d'agrément (vide pour l'instant)
data/tarifs.json                  prix annoncés par les auto-écoles (vérifiés), par numéro d'agrément (vide pour l'instant)
data/fermees.json                 auto-écoles fermées définitivement (par agrément : nom, ville, source, date) :
                                  build_site.py les retire de toutes les pages (Ecir, Morsang-sur-Orge, 26 novembre 2026)
data/loueurs.json                 loueurs de voitures à double commande (8 agences : 6 ajoutées le 11 décembre 2026 depuis
                                  les sites envoyés par William, adresse et prix lus sur leur site, champ verifie = date ;
                                  GDLDC écarté : loue seulement aux auto-écoles et moniteurs) ;
                                  "formule": "gratuit" ou "partenaire" (Créno Pro) ; champs optionnels
                                  code_promo, reduction, lien_reservation
data/partenaires.json             auto-écoles abonnées à Créno Pro (par numéro d'agrément : depuis, code_promo,
                                  reduction), vide pour l'instant ; à remplir à la main après chaque paiement
data/pros.json                    vitrines des moniteurs indépendants (et auto-écoles) vérifiés : /moniteurs/, pages de leur
                                  département et de ses villes (vide, à remplir à la main après vérification ; champs dans « explication »)
data/avis_moniteurs.json          avis PUBLIÉS des élèves sur les moniteurs (par id de vitrine : nb, moyenne, avis), recopiés chaque
                                  jour depuis Supabase par scripts/sync_prix.py (3 ans au plus) ; ne pas modifier à la main
data/moniteurs-index.json         généré : moniteurs qu'on peut noter (id, nom, dép., ville, proposition), lu par la fonction compte
data/pros-reglages.json           généré depuis site.json : { paiement_au_contact, prix_contact_centimes }, lu par les fonctions
                                  pros et compte (une seule source pour le site et le serveur)
data/centres_examen.json          centres d'examen pratique B par département, SEULEMENT depuis une source officielle citée
                                  (meta.sources : nom, date, url). 11 décembre 2026 : Île-de-France (DRIEAT, avril 2024, 39 centres,
                                  ville de chaque centre vérifiée dans le fichier des auto-écoles). Rangés par département des CANDIDATS,
                                  comme la carte DRIEAT (capture de William, 26 décembre 2026) : Paris (75) = 9 centres hors de Paris
                                  (Noisy-le-Grand, Maisons-Alfort, Créteil rue Emmanuel Chabrier, Saint-Leu-la-Forêt + Bobigny, Gennevilliers,
                                  Massy, Vélizy, Rosny, notés meme_que = même centre qu'un autre département, sans nouveau calcul, montrés
                                  aussi dans le groupe Paris du menu : PARCOURS_ALIAS de build_site.py) ; Saint-Brice-sous-Forêt (95) sert la
                                  Seine-Saint-Denis (93). cp = code postal du centre quand il est hors du département (le robot le suit).
                                  26 décembre 2026 (demande de William) : Normandie, 41 centres (14, 27, 50, 76 : annuaire des centres de
                                  RdvPermis tel que recopié par Beedriver ; 61 : page officielle de la préfecture de l'Orne, mise à jour du
                                  4 avril 2023, nouvelle adresse orne.gouv.fr/Actions-de-l-Etat/Transports-et-deplacements/…). La liste DDTM 76 du 21 février 2023 diffère pour Barentin et Elbeuf (champ precision).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Bretagne, 40 centres (22 : 8, 29 : 14,
                                  35 : 13, 56 : 5), annuaire des centres de RdvPermis tel que recopié par Beedriver (identique à la liste de William).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Hauts-de-France, 48 centres (02 : 7,
                                  59 : 13, 60 : 8, 62 : 14, 80 : 6), même annuaire (identique ; « départ place Pierre Brossolette » à Douai
                                  écarté : absent de l'annuaire).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Grand Est, 64 centres (08 : 6, 10 : 3,
                                  51 : 7, 52 : 4, 54 : 6, 55 : 4, 57 : 10, 67 : 11, 68 : 6, 88 : 7), même annuaire. Liste de William corrigée :
                                  Épernay = rue Dom Pérignon (le quai de Marne est le centre moto), Sainte-Menehould = 2 centres (place de Guise
                                  + « Tempo » rue des Prés, sans doute temporaire).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Centre-Val de Loire, 35 centres (18 : 5,
                                  28 : 6, 36 : 8, 37 : 5, 41 : 5, 45 : 6), même annuaire. Liste de William corrigée : Brou n'existe pas, Issoudun
                                  = 2 centres (place de la Chaume + « Issoudun Lep » rue de la Limoise), Loir-et-Cher : Vendôme, Romorantin,
                                  Salbris, Montrichard ajoutés (pas Saint-Aignan), Saint-Amand-Montrond = place de SAM Expo.
                                  29 avec parcours. Sans départ trouvable : La Guerche-sur-l'Aubois (quai du Canal), Saint-Amand-Montrond
                                  (place de SAM Expo), Nogent-le-Rotrou (1 rue de la Cloche, Margon), La Châtre et Buzançais (parkings sans
                                  rue), Parçay-Meslay (ZA de la Coudrière). Romorantin part du camping de Tournefeuille (à vérifier).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Pays de la Loire, 39 centres (44 : 10,
                                  49 : 5, 53 : 7, 72 : 9, 85 : 8), même annuaire (identique à la liste de William). Bouguenais : « allée des Ponts
                                  et Chaussées » en requête de secours (le « et » coupe la voie dans requetes).
                                  35 avec parcours. Sans départ trouvable : Ancenis (1 rue de la Providence), Machecoul (maison de
                                  l'intercommunalité), Bouguenais (allée des Ponts et Chaussées), Écouflant (rond-point Gatignole).
                                  Approximatifs : La Ferté-Bernard (avenue du Général de Gaulle au lieu de la place), Ernée (rue de la Querminais).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Bourgogne-Franche-Comté, 48 centres (21 : 8,
                                  25 : 8, 39 : 6, 58 : 6, 70 : 5, 71 : 9, 89 : 4, 90 : 2), même annuaire. Liste de William corrigée : « Dijon,
                                  21 bd Voltaire » n'existe pas (Dijon = Longvic), Champforgeuil = moto seulement, 15 centres manquants ajoutés.
                                  Pages /methode/ et parcours : « pour les autres régions, l'annuaire des centres de RdvPermis ».
                                  42 avec parcours. Sans départ trouvable : Besançon (parking Mallarmé), Baume-les-Dames (place Jean Ferrat),
                                  Arbouans (Es Courbières, plaine du Redon), Avallon (sous-préfecture), Decize et Clamecy (centre social).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Nouvelle-Aquitaine, 82 centres (16 : 6,
                                  17 : 8, 19 : 7, 23 : 5, 24 : 7, 33 : 12, 40 : 5, 47 : 3, 64 : 9, 79 : 7, 86 : 5, 87 : 8), même annuaire. Liste de
                                  William (Gemini) sans adresse pour la moitié des centres ; corrigée : Argentat ajouté, « Angoulême » = Nersac.
                                  Mont-de-Marsan rue Frédéric Estève = « Zz Lep Medard Mdm » dans l'annuaire (le « Zz » laisse penser qu'il sert peu) ;
                                  La Crèche = « ECF ETG Titres Pro ». Boé et Saint-Georges-lès-Baillargeaux : rue tirée du centre moto du même lieu
                                  dans le même annuaire (champ precision).
                                  67 avec parcours. Sans départ trouvable : Chasseneuil, Confolens (gares), Jonzac, Lesparre (place de la Gare),
                                  Surgères (salle du Lavoir), Montpon (parking Intermarché), La Teste-de-Buch, Hagetmau, Villeneuve-sur-Lot,
                                  Hasparren, Oloron, Saint-Pierre-d'Irube, Civray, Limoges Beaubreuil (même rue d'Anguernaud que Le Palais), Bellac.
                                  Approximatifs : Mauléon (rue au lieu de place de la Résistance), Sarlat (avenue de la Gare), Barbezieux
                                  (avenue de Plaisance), Égletons (cité des Combes).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Occitanie, 82 centres (09 : 3, 11 : 5,
                                  12 : 6, 30 : 8, 31 : 8, 32 : 8, 34 : 10, 46 : 4, 48 : 5, 65 : 5, 66 : 6, 81 : 8, 82 : 6), même annuaire. Liste de
                                  William (Gemini) : seulement 31, 12, 82 et Béziers ; corrigée : Capdenac-Gare n'existe pas, Montauban = 41 (pas 43)
                                  rue des Arts, Valence-d'Agen = 2 centres (lycée, 20 av. du Maréchal Leclerc ; place du Château), pas « cours de Verdun ».
                                  Réalmont = « Realmont Ce-Pl » (ZA de la Prade, tirée du centre moto). Lieu nommé sans mot propre (« Zone
                                  artisanale ») : requête sautée, comme pour une rue sans nom.
                                  68 avec parcours. Sans départ trouvable : Decazeville, Beaucaire, Villeneuve-lès-Avignon, Eauze, Sète, Clermont-
                                  l'Hérault, Marvejols, Saint-Chély-d'Apcher, Tarbes (autoport), Ille-sur-Têt, Argelès, Bourg-Madame, Réalmont,
                                  Caussade. Approximatif : Langogne (avenue de la Gare au lieu de la place).
                                  26 décembre 2026 (demande de William, liste collée puis vérifiée) : Auvergne-Rhône-Alpes, 85 centres (01 : 8,
                                  03 : 8, 07 : 7, 15 : 5, 26 : 8, 38 : 9, 42 : 4, 43 : 5, 63 : 10, 69 : 9, 73 : 5, 74 : 7) et Corse, 7 centres
                                  (2A : 3, 2B : 4), même annuaire. Liste de William (Gemini) corrigée : Loire = 2 rue Rémi Moïse au Chambon-
                                  Feugerolles (pas La Ricamarie), Chambéry = 680 avenue des Landiers (pas « Adoma »), Fillière = piste moto,
                                  Tarare = place de la Gare (pas rue de Serbie). Drôme : Tournon-sur-Rhône est en Ardèche (cp 07300).
                                  Annecy-Argonay et Annecy-Epagny = « Annecy Travaux » (sans doute provisoires).
                                  Une faute permise dans un nom de rue = UNE lettre (distance de Levenshtein), mot de 4 lettres au moins :
                                  « place du Marché » avait donné « rue Jean Macé » à Belleville (ancienne règle difflib 0,8). Porto-Vecchio :
                                  « DDEA de Corse-du-Sud » avait donné la « Clinique du Sud de la Corse » : lieu réduit à « DDEA ».
                                  76 avec parcours (74 sur 85 + Corse 2 sur 7). Sans départ trouvable : Bourg-en-Bresse (Le Foirail), Commentry,
                                  Murat, Nyons, Montélimar (lycée des Catalins), Montbrison, Yssingeaux, La Bourboule, Puy-Guillaume, Belleville,
                                  Moûtiers, Propriano, Porto-Vecchio, L'Île-Rousse, Corte, Bastia. Villefranche = 282 avenue des Charmilles à Gleizé.
                                  Approximatifs : Clermont-Ferrand (avenue du Brézet, adresse du centre moto), Dardilly (avenue de la Porte de Lyon),
                                  Ajaccio (quartier Vignetta).
                                  26 décembre 2026 (demande de William, fichier collé puis vérifié) : Provence-Alpes-Côte d'Azur, 46 centres (04 : 5,
                                  05 : 3, 06 : 6, 13 : 15, 83 : 8, 84 : 9), même annuaire. Liste de William (Gemini) corrigée : Hyères = « avenue du
                                  Soleil… » (nom coupé dans l'annuaire, pas « rue du Soldat Ferrari »), La Seyne = stade Fernand Sastre « Six-Fours »
                                  (pas « chemin de la Farlède »), Apt sans « Maison de la Boucheyronne », Cavaillon = parking du Bistrot ; ajoutés :
                                  Sisteron, Barcelonnette, Briançon, Embrun. « traverse » et « montée » comptent comme types de voie (Grasse).
                                  Hyères : « avenue du Mont Soleil » refusée (eviter). Istres : « chemin de la Combe aux Fées » refusé, départ avenue des
                                  Bolles (adresse de la sous-préfecture dans Sirene). Hyères part alors de l'avenue du Soleil Levant.
                                  40 avec parcours. Sans départ trouvable : Barcelonnette, Briançon (place de la Gare), Tarascon (quartier Kilmaine),
                                  Fréjus (parking des Arènes), Vaison-la-Romaine (place François Cevert), Cavaillon (MIN).
                                  Sert aux parcours d'entraînement (l'onglet « Centres d'examen » reste retiré).
data/parcours_videos.json         notes tirées de vidéos de conduite autour des centres (consignes, pièges), pour les futurs
                                  parcours simulés ; résumés écrits par Créno, jamais les sous-titres recopiés ; pas affiché.
                                  17 décembre 2026 : Villabé (91), leçon TikTok @mdf_autoecole (pas un parcours d'examen).
                                  Méthode : William importe la vidéo dans le projet invideo « Parcours d'examen Créno » ; Claude la
                                  télécharge (gratuit, m.invideo.io autorisé dans ses réglages), ffmpeg + tesseract (fra) lisent les
                                  sous-titres incrustés, 0 crédit invideo (pas de transcription payante, choix de William).
data/recherche.json               index de recherche des villes (généré)
data/rangs/<code>.json            rang de chaque auto-école classée {agrément: [rang, nb, indice]} (généré, pour le compte des pros)
.vercelignore                     fichiers du dépôt à ne pas mettre en ligne (scripts, modèles, supabase...)
video/                            calques du logo (panneau, roue, logo entier, 1024 px) pour les vidéos : pub TikTok montée
                                  dans InVideo (projet « Pub Créno », 10 décembre 2026) ; pas en ligne sur le site (.vercelignore)

Pages générées (ne pas éditer) :
index.html                        accueil (recherche de ville, poteau de direction vers les villes du 91, top 5 de Paris :
                                  site.json departement_accueil = 75 depuis le 3 décembre 2026, choix de William, « Paris est plus vendeur »)
                                  Panneaux (30 décembre 2026, choix de William) : 3 bleus « autoroute » (auto-école, candidat libre, parcours
                                  d'examen) et dessous 3 petits verts (.sign-vert, --signal-vert) : code sous auto-école, alertes sous candidat
                                  libre, coût du permis sous parcours ; sur téléphone, les verts tiennent sur une ligne de 3 (sans sous-titre)
auto-ecoles/                      liste des départements
auto-ecoles/<nom>-<code>/         une page par département (102) : classement complet + filtres,
                                  raccourcis (↓ par ville / ↓ formulaire de prix) sous les filtres ; sous le titre de la liste des villes :
                                  ↑ « Auto-écoles du département » (#classement) et ↓ formulaire ; sous le formulaire : ↑ « Remonter tout en haut » (#top)
auto-ecoles/<nom>-<code>/<ville>/ une page par ville d'au moins 2 auto-écoles (1 777)
candidat-libre/, candidat-libre/demander-une-place/ (test d'éligibilité + démarche DDT par département),
cout-du-permis/, examen/, methode/, confidentialite/, alertes/, pack-candidat-libre/,
code/                             onglet « Le code » (25 décembre 2026, choix de William, idée tirée d'ExamenCode et PermiFast),
                                  sous-onglets (ONGLETS_CODE de build_site.py) : Le cours complet · Fiches de révision · Examens blancs · S'inscrire à l'examen.
                                  code/cours/ + code/cours/<chapitre>/ : LE COURS COMPLET (28 décembre 2026, demande de William : « un vrai code de
                                  la route complet comme le manuel CER », sans recopier ses textes ni ses images) : data/code/cours.json,
                                  8 chapitres dans l'ordre d'un manuel, chaque leçon = une fiche (ou la page des panneaux), 27 leçons, et un
                                  test de 10 questions écrites par Créno à la fin de chaque chapitre (bloc_questions de build_site.py, même
                                  moteur que l'examen blanc : seuil 9/10, messages « chapitre » de lancerQuiz). Les fiches du cours ont
                                  « Chapitre N · leçon x sur y », leçon précédente / suivante dans l'ordre du cours (nav_cours), et la dernière
                                  leçon mène au test. Progression (leçons lues, meilleur score des tests) gardée SEULEMENT dans le navigateur
                                  (localStorage « creno-cours », initCours d'app.js), expliquée sur Confidentialité. Gratuit ; seuls les
                                  examens blancs n° 2 et suivants sont payants. 9 leçons ajoutées le même jour (marquage au sol, feux et agents,
                                  se placer et changer de direction, tunnels, croiser, conduire la nuit, papiers, constat, remorque), chiffres
                                  vérifiés sur service-public.fr, Légifrance (R412-30 à 32, R414-3), Bison Futé, l'instruction interministérielle
                                  (7e partie) ; nouveaux visuels de visuels_code.py : marquages (bandes de marquage), agents (gestes),
                                  axe « annonce » / « mixte-bas » / « mixte-haut », flèches de rabattement.
                                  Même jour, 9 leçons de plus (36 en tout) : balises-travaux, passages-niveau-tram, vehicules-prioritaires,
                                  observer-anticiper, voies-reservees, trottinettes, aides-conduite, voiture-electrique, chargement (sources :
                                  IISR 1re et 8e parties, R422-3, R412-11-1, R311-1, R412-7, R417-10, R312-19 à 22, service-public.fr trottinettes,
                                  règlements UE 2019/2144 et 540/2014, dépliant vitesse de la Sécurité routière). Visuels ajoutés : balises
                                  (dessins J1, J1bis, J3, J4, J5, J6, J10, J11, J13), éléments rails / barriere / feu_pn, véhicules train et
                                  trottinette. Tests de chapitre de 10 à 19 questions (seuil 35/40 arrondi au-dessus).
                                  code/fiches/ + code/fiches/<slug>/ : fiches ÉCRITES PAR CRÉNO (data/code/fiches.json, 26 fiches depuis le 28 décembre 2026, 17 avant, sur les
                                  10 thèmes officiels, chiffres vérifiés sur service-public.fr, sources citées) ; jamais recopier ExamenCode.
                                  SCHÉMAS ET MISES EN SITUATION (27 décembre 2026, demande de William : « le code est trop nu, plus personne
                                  ne lit des pavés ») : data/code/visuels.json (par fiche : « sections » = visuels sous la section de même
                                  titre, place « avant » = au-dessus des points ; « situations » = section « Mets-toi en situation »), dessinés
                                  par scripts/visuels_code.py en SVG/HTML DANS la page (aucune image, thème clair et sombre par --sc-*).
                                  Types : scene (vue de dessus : carrefour croix/T avec stop, cédez, feux, losange ; giratoire ; route à double
                                  sens ou en ville avec trottoirs ; autoroute avec voie d'accélération : véhicules voiture, camion, bus, tram,
                                  pompiers, vélo, moto, piéton, « Toi » en bleu, lettres A/B, clignotant, ordre de passage), chiffres, vitesses
                                  (vrais panneaux dessinés), bareme, etapes, compare (autorisé / interdit), icones (pictogrammes ICONES, vrais
                                  panneaux de assets/panneaux, pastilles), jauge (alcool), points (probatoire), feux_tri, barres (distance
                                  d'arrêt, route sèche / mouillée au choix). Les routes sont décrites sur 640 px de large et dessinées sur 416
                                  (fx 0,65, véhicules × 1,5) pour rester lisibles sur téléphone. Animation (initScenes d'app.js) : chaque
                                  véhicule suit son trajet (data-p) à son tour (ordre -> data-t0) ; un schéma se joue tout seul la 1re fois
                                  qu'il est visible, « Rejouer » ; une situation s'anime après la réponse (réponses mélangées toujours dans le
                                  même ordre, md5 de la question). prefers-reduced-motion : position finale sans animation. Bilan : 74 visuels,
                                  30 situations sur les 17 fiches. Les vidéos (InVideo, payantes en crédits) restent à discuter avec William.
                                  Faits ajoutés et vérifiés : feux de croisement 30 m et de route 100 m (R313-2, R313-3), couleurs Crit'Air
                                  (service-public.fr), 80 km/h sous la pluie sur les routes à 80 (service-public.fr).
                                  code/fiches/panneaux/ (les panneaux sont DANS les fiches, choix de William) : data/code/panneaux.json
                                  (113 panneaux, textes Créno) + dessins assets/panneaux/<code>.svg téléchargés par le robot
                                  « Télécharger les panneaux » (panneaux.yml, scripts/telecharger_panneaux.py) depuis Wikimedia Commons :
                                  domaine public, CC0, CC BY ou CC BY-SA SEULEMENT, SVG nettoyé (pas de script), auteur + licence + lien
                                  dans data/panneaux_credits.json et affichés en bas de la page (obligatoire pour CC BY-SA). Retirés à la
                                  main car dessin faux : B56, C65a, C65b. Vérifier chaque nouveau dessin sur une planche avant de publier.
                                  code/examens-blancs/ (refait le 28 décembre 2026, demande de William : « comme l'appli Stych ») : lecteur
                                  initExamensBlancs d'app.js, trois façons de réviser. 1. EXAMEN EN VRAIES CONDITIONS : 40 questions, 20 s par
                                  question (chrono, validé tout seul à zéro), sans retour en arrière, correction et « thèmes à revoir » à la fin ;
                                  n° 1 gratuit (data/code/examen-1.json), n° 2 et suivants et « Examen au hasard » (40 questions tirées de toute la
                                  banque, au prorata des thèmes : tirageExamen) pour les acheteurs ; touches A B C D et Entrée. 2. ENTRAÎNEMENT PAR
                                  THÈME : les 10 thèmes officiels, 20 questions au hasard, correction après chaque question (mises en situation
                                  animées après la réponse : preparerScene). Questions gratuites = data/code/entrainement.json, GÉNÉRÉ par
                                  build_site.py (examen n° 1 + tests du cours + mises en situation des fiches, thème = thème de la fiche,
                                  « panneaux » = circulation routière) ; un acheteur y ajoute toutes les questions payantes (fonction compte,
                                  action examens { tout: true }). 3. MES ERREURS : questions ratées gardées sur l'appareil (localStorage
                                  « creno-erreurs », Confidentialité), une question réussie sort de la liste. Pas de photos du vrai examen
                                  (choix de William : pas d'images IA payantes ni volées), nos schémas animés à la place.
                                  Examens suivants : PAYANTS, 4 € UNE SEULE FOIS pour tous, présents et à venir (site.json
                                  prix_examens_code, choix de William). 25 décembre 2026 : n° 2 à 5 (160 questions, écrites par Créno,
                                  position des bonnes réponses équilibrée). 28 décembre 2026 : n° 6 à 11 (240 questions sur les 10 thèmes, y compris les
                                  nouvelles leçons ; rangées par le robot le même jour). Banque totale : 400 questions payantes + 214 gratuites.
                                  Voir « Examens blancs payants » plus bas.
                                  code/inscription/ : l'ancienne page « Passer le code » (templates/code-inscription.html) : NEPH (ANTS),
                                  les 5 centres agréés avec les liens officiels de service-public.fr, 30 € partout. Aucune affiliation.
                                  Ensuite (ordre de William) : parcours d'examen (dans le pack, fait le 25 décembre 2026, voir
                                  « Parcours d'entraînement » plus bas), puis centres d'examen.
Onglet « Centres d'examen » RETIRÉ le 12 décembre 2026 (choix de William : « soit tu copies celui de GoPermisBot, soit tu le
                                  retires »). Copier GoPermisBot est exclu : leurs chiffres par centre viennent de leur robot sur RdvPermis
                                  (règle 1) et leur site est « Tous droits réservés ». Le code (carte en tuiles, podiums, carte Google Maps au
                                  clic) est dans l'historique git : commits eef6570d et f3a114af. Les anciennes adresses /centres-examen/ -> 404.
moniteurs/, pro/ (3 onglets : auto-écoles, moniteurs indépendants, loueurs), pro/demandes/ (demandes d'élèves vues par les pros),
contact/ (« Nous contacter », formulaire pour élèves et pros), mentions-legales/, cgv/, 404.html, sitemap.xml, robots.txt
alertes/confirmer/, alertes/merci/, alertes/desabonner/, pack-candidat-libre/acces/ : pages de retour
                                  (noindex, hors sitemap)
alertes/continuer/                abonnement après l'essai (lien envoyé par e-mail), noindex
pro/demandes/fermer/              l'élève ferme sa demande (lien envoyé par e-mail), noindex
admin/                            tableau de bord privé de William (code ADMIN_CODE), noindex
compte/                           « Gérer mon compte » (connexion, inscription élève/pro, espace élève, espace pro), noindex
rapport/?p=...&d=...&k=...        rapport d'un pro (lien secret à lui envoyer), noindex
```

Le PDF du Pack candidat libre n'est PAS dans le dépôt (il serait téléchargeable gratuitement) :
il est rangé dans le stockage privé Supabase « pack » sous le nom pack-candidat-libre.pdf.

Tester en local : `python3 -m http.server 8000` puis http://localhost:8000

Données réelles importées le 29 octobre 2026 depuis le fichier officiel de la Sécurité routière :
11 060 auto-écoles du permis B, dont 8 143 avec un taux publié, réussite moyenne au 1er passage
en France 60 %, en Essonne 53 %. Les auto-écoles sans taux publié sont listées à part, non classées.
Le fichier source contient du texte mal encodé (« FORÃŠT ») : l'import le répare (demojibake).
Les noms de villes de la source n'ont pas d'accents : build_site.py en rétablit une partie (ACCENTS).
Dans une partie de la source, les lettres accentuées sont remplacées par « E » (« MarEchal », « ChEteau ») :
l'import les répare (accents_perdus). Certaines auto-écoles ont mis leur e-mail dans la colonne du site :
l'import le range dans `email`. Les liens vers les annuaires concurrents (vroomvroom.fr) sont ignorés.

## Formule du classement (codée dans scripts/build_site.py, fonction classer)

- Indice sur 100 = 60 % réussite + 40 % coût réel, chaque critère ramené de 0 à 100
  par rapport aux autres auto-écoles du même département.
- Réussite : taux officiel au 1er passage de l'examen pratique B, ajusté pour les petites auto-écoles :
  `taux ajusté = (taux × présentés + moyenne du département × 40) / (présentés + 40)`.
- Coût réel : `forfait + max(0, heures moyennes - heures incluses) × prix de l'heure + frais d'examen`,
  affiché seulement à partir de `min_declarations_prix` déclarations (site.json, 3 par défaut).
- Prix non déclaré : note de prix neutre de 50 en attendant.
- Aucun prix déclaré dans tout le département : indice = réussite seule, colonne coût masquée,
  filtre budget désactivé. Pour l'instant la barre « Budget maximum » et la case « Garder les auto-écoles dont le
  prix n'est pas encore déclaré » sont masquées partout (site.json filtre_budget: false, choix de William).
- Si la formule change, mettre à jour templates/methode.html en même temps.

## Prix affichés et formation accélérée

- Le fichier officiel n'a AUCUN prix. Chaque fiche affiche « Forfait 20 h : X € · Heure en plus : Y € »
  seulement quand on les connaît. Sinon, rien n'est affiché (choix de William : pas de « prix inconnu »).
  Jamais de prix inventé (règle 3).
- Deux sources, toujours indiquées : prix annoncés par l'auto-école (data/tarifs.json, formulaire
  « Donner mes tarifs » de /pro/ -> table tarifs_proposes, publiés seulement après vérification :
  bouton « Publier » du tableau de bord (valide = true), puis la mise à jour automatique quotidienne
  (GitHub Actions) ; ou ajoutés à la main dans data/tarifs.json avec source « site », le lien et la date),
  et prix payés par les élèves (médianes de data/prix.json, à partir de min_declarations_prix).
- Tarifs recopiés à la main (source « site ») : champs facultatifs `forfait_auto` + `heures_forfait_auto`
  (forfait boîte automatique : la ligne devient « Boîte manuelle 20 h : X € · Boîte auto 13 h : Y € », écrit en
  entier, pas « BM / BEA », pour les élèves qui ne connaissent pas les sigles), `forfait_note` (court, en fin de
  ligne, ex. « code en plus »), `precision` (ce qui est compris ou en plus, dans le volet) et `formules`
  (liste { nom, prix } des autres formules, dans le volet), `site` (site web quand le fichier officiel n'en a pas :
  seulement 577 auto-écoles sur 11 060 en ont un, aucune dans le 91 ni le 78), `passerelle` + `passerelle_details`. Ajoutés le 26 novembre 2026 : Melissa Conduite et Mon Prof Auto (91),
  Auto Moto École de Saint Germain = CER Saint-Germain-en-Laye (78, E1007813460). Route 91 écartée : sa page
  d'accueil et sa page Tarifs donnent des prix différents.
- Seuls les prix des élèves entrent dans l'indice (coût réel). Les prix annoncés sont affichés, pas notés.
- 20 heures de conduite minimum en boîte manuelle, 13 h en boîte automatique : c'est souvent le contenu
  du forfait. Les auto-écoles doivent afficher leurs tarifs (arrêté du 19 juin 1987).
- Étiquettes et filtres « Conduite accompagnée » (aac) et « Conduite supervisée » (cs, ajoutée le 26 novembre 2026 :
  7 076 auto-écoles l'ont dans le fichier officiel) : fichier officiel, ou aac / cs : true dans data/tarifs.json
  quand la page de tarifs le montre (Mon Prof Auto : aac).
- « Formation accélérée » (étiquette, filtre, détail dans le volet) : annoncée par l'auto-école,
  ou déclarée par au moins 2 élèves (case dans le formulaire de déclaration, colonne declarations.accelere).
  Le filtre est désactivé dans un département où on ne connaît encore aucune formation accélérée.
- « Passerelle auto → manuelle » (étiquette, filtre « La passerelle boîte auto → boîte manuelle », détail dans le volet) :
  annoncée par l'auto-école (data/tarifs.json, passerelle: true, fonction passerelle de build_site.py). Même règle :
  filtre désactivé dans un département où on n'en connaît aucune. Au 26 novembre 2026 : CER Saint-Germain-en-Laye (78)
  et ECF Yerres (91).
- « Boîte automatique » (étiquette bea, 26 novembre 2026) : data/tarifs.json bea: true, forfait_auto connu, ou relevé par le
  robot. Plus de filtre boîte automatique depuis le 2 décembre 2026 (choix de William), seulement l'étiquette.
- Adresse corrigée à la main (data/tarifs.json, champ adresse) quand l'auto-école a déménagé depuis le fichier officiel :
  Paris Saclay (91, E2209100280, 5 rue de la Gare -> 13 bis rue de Paris, choix de William : 15 rue de Paris, l'adresse
  de son site, n'est pas trouvée par Google Maps). Elle sert aussi au lien « Téléphone et itinéraire ».
- 26 novembre 2026 (soir) : 17 auto-écoles du 91 recopiées depuis les sites envoyés par William (prix quand le site
  les affiche : ESR x3, Start'IN, Lardy, Draveil, AEC, S&G, Longjumeau Conduite = PariPermis ; sinon site + critères).
  « Passerelle B78 vers B » = passerelle boîte auto -> manuelle (B78 = permis limité à la boîte auto). Prix à l'heure
  sans forfait (Lardy) : la ligne dit « Heure de conduite », pas « Heure en plus ».
- Même soirée, à la main (sans robot) : 91 auto-écoles du 91 dans data/tarifs.json (49 avec prix). Méthode : site trouvé sur
  l'annuaire bottin.fr (page « auto-ecole-a-<ville>-<code INSEE>.htm »), adresse vérifiée, puis prix lus sur le site de
  l'auto-école ; jamais de prix si la page est contradictoire ou datée (Route 91, Drive School, La Verville). Réseaux : un
  site commun pour toutes leurs agences (CER Révolution Permis, ECF Pro Conduite, Bil's, Driving Center, Point Conduite…).
  heures_forfait: 0 = nombre d'heures non précisé (la ligne n'affiche pas d'heures).
- Nom d'usage (data/tarifs.json, champ nom, 30 novembre 2026) : quand le fichier officiel donne la raison sociale ou un ancien
  nom (Soukaem = Friedland Conduite, SL Conduite = CFR+ Guy Môquet...), build_site.py affiche le nom d'usage et, en petit,
  « Nom dans le fichier officiel : ... » (recherche par les deux noms). Même soirée : 16 auto-écoles de Paris envoyées par
  William (sites, noms, prix quand le site les affiche ; CAR 18 : forfait écarté, page contradictoire sur les frais) +
  agences des réseaux French Permis, A One Permis, My Auto-École, Master Class reliées par la MÊME adresse sur le site du
  réseau (prix du réseau seulement pour les agences que le site liste). Fermées : FP Paris 12 et Tour Eiffel Permis (William
  + Google « fermé définitivement »). French Permis Tremblay et FP Argenteuil absentes du site du réseau mais agréments de
  2025 et pas « fermées » pour Google : gardées.
- Site web : lien discret sous l'adresse de chaque fiche (fonction lien_site : icône globe + nom de domaine sans « www »,
  une ligne coupée par « … », utm_source=creno, compté comme le bouton « Son site web » : data-clic ae-<agrément>-site).
  Source : colonne site du fichier officiel, sinon champ site de data/tarifs.json, sinon data/sites_auto_ecoles.json
  (fonction site_de).
- **Fiches Google Maps exactes** (scripts/google_places.py, workflow google-places.yml, 30 novembre 2026) : Places API (New)
  Text Search, champs id + displayName + formattedAddress + businessStatus + types = SKU « Text Search Pro » (5 000 gratuits
  par mois). On garde SEULEMENT le place_id (data/google_places.json) : les conditions Google interdisent de stocker le reste
  (site, téléphone…), le place_id est permis sans limite. lien_maps de build_site.py ajoute &query_place_id=… : le bouton
  « Téléphone et itinéraire » ouvre la bonne fiche (site, téléphone, horaires). Fiche acceptée seulement si même numéro +
  même rue (et nom proche, ou nom Google d'auto-école : « auto-école », « conduite », « permis », CER, ECF…), ou nom très
  proche + même ville + nom Google d'auto-école. Google ne renvoie jamais le type driving_school (vu le 30 novembre).
  Non trouvées : data/google_places.json non_trouvees {date, raison}, recherchées de nouveau après 180 jours ou avec
  l'option « reessayer : tout » (ou « meme » : seulement les refus « même numéro »). Même adresse = même numéro + même rue
  + même ville. Départements « tout » = Île-de-France puis les plus gros. 30 novembre : test 10 (6), puis 5 × 950 ->
  2 871 fiches exactes, 4 760 demandes en novembre (gratuit). Pas de lancement automatique (pas de cron) : William
  ou Claude lance Run workflow, 950 par fois ; le script refuse tout au-delà de 4 900 par mois. Plafonds : 950 par
  lancement, 4 900 par mois (mois à l'heure de la Californie, comme Google) -> 0 €. « Peut-être fermées » (businessStatus) :
  liste dans le Summary, à vérifier à la main par William, jamais retirées automatiquement. Secret GitHub GOOGLE_PLACES_KEY
  (clé limitée à Places API (New)). Essai Google Cloud de William : 300 $ / 90 jours, pas de débit sans passage manuel en
  compte payant. Pas de script Node ni de .env.local (proposés par Gemini) : William n'a pas d'ordinateur, et pas de table
  auto_ecoles dans Supabase (les auto-écoles sont dans data/departements/).
  Décembre 2026 : 5 × 950 lancés le 2 décembre (4 750 demandes, gratuit) -> 6 689 fiches exactes, 1 563 non trouvées.
  Les doublons « _33 » (auto-écoles en ligne recopiées dans chaque département : EVS, Marianne Formation…) ne sont plus
  cherchés (135 demandes perdues avant) : lien_maps et site_de reprennent la fiche et le site de l'agrément sans suffixe.
  Reste environ 2 800 auto-écoles à chercher en janvier (relancer « tout » à partir du 1er, 9 h heure de Paris).
- **Sites devinés puis vérifiés** (scripts/deviner_sites.py, workflow deviner-sites.yml, 30 novembre 2026, gratuit, sans clé) :
  pour chaque auto-école sans site, adresses probables tirées du nom (autoecole-<nom>.fr/.com, auto-ecole-<nom>, <nom>-conduite,
  + domaine de l'e-mail s'il n'est pas une messagerie), DNS, puis lecture polie (robots.txt, accueil + 3 pages contact /
  mentions / agence). Gardé SEULEMENT avec une preuve : numéro d'agrément sur le site, ou même numéro + même rue + même code
  postal (page avec plus de 8 codes postaux = annuaire ou réseau : agrément obligatoire). Résultat data/sites_trouves.json
  (ecoles : site, preuve, page, date ; essais : sans résultat, recherchées de nouveau après 120 jours). Lu par site_de
  (dernière source) et par le robot explorer, que le workflow lance ensuite 25 min sur les nouveaux sites (passerelle,
  accélérée). Lancement à la main (Run workflow), « idf » par défaut, « tout » = Île-de-France puis les plus gros. Le DNS ne
  marche pas dans le bac à sable de Claude : seulement sur GitHub Actions. Google interdit de stocker le site de ses fiches :
  d'où ce robot. Étape --acceslibre (30 novembre 2026, toujours lancée par le workflow) : sites déclarés dans acceslibre
  (base publique des ERP, data.gouv.fr, Licence Ouverte, attribution sur /methode/), toute la France d'un coup, reliés
  seulement si même numéro + même rue + même code postal (une seule auto-école officielle à cette adresse) ou nom presque
  identique dans le même code postal (preuve « acceslibre »). 1er passage (30 novembre 2026) : 2 562 sites, puis 189 retirés
  (annuaire auto-ecole.codesrousseau.fr et sites *.business.site fermés par Google : exclus dans DOMAINES_EXCLUS). Bilan du
  30 novembre au soir : 872 auto-écoles sur 1 813 avec un site en Île-de-France, 4 927 sur 11 057 en France. William a demandé de copier les sites avec la clé Google :
  pas fait (conditions Google : seul le place_id se garde) ; lui peut envoyer des listes vues sur Google Maps, vérifiées sur
  le site de l'auto-école avant d'être ajoutées.
  1er décembre 2026 : acceslibre prend aussi contact_url quand site_internet est vide, et départage par le nom quand plusieurs
  auto-écoles officielles ont la même adresse. Relances : --dep hors-idf (tout sauf l'Île-de-France) et --reessayer-avant
  AAAA-MM-JJ (input « avant:2026-12-01 » : seulement celles essayées avant cette date, donc reprend où le lancement précédent
  s'est arrêté). timeout du job : 300 min.
- **Robot des auto-écoles** (scripts/explorer_auto_ecoles.py, workflow explorer-auto-ecoles.yml) : **EN PAUSE depuis le
  26 novembre 2026** (choix de William) : plus de passage mensuel ni automatique, seulement Run workflow s'il le demande.
  William envoie le lien du site (ou des captures), on recopie à la main dans data/tarifs.json. Relancé à la main le
  27 novembre 2026 (William : « un maximum de sites pour tous les départements », sans payer de clé) : OpenStreetMap relie
  aussi une auto-école par son ADRESSE (même numéro + même rue, une seule auto-école officielle à cette adresse, domaine
  pas partagé par 3 fiches OSM ou plus), même si l'enseigne diffère du nom officiel. Ce passage n'a rien trouvé de neuf :
  OpenStreetMap (Overpass) ne répondait pas à la demande « toute la France » (504). Depuis : 61 petites zones (France + DOM),
  4 serveurs Overpass, 40 min au plus, une zone sans réponse garde les sites du passage précédent. 2e passage (27 novembre) :
  51 zones sur 61 sans réponse en 40 min, +1 site seulement : OpenStreetMap gratuit ne suffit pas, d'où Google (ci-dessus). Clés prévues vers le 5 décembre 2026 :
  Google Places (site + fermeture, essai Google Cloud 300 $) et Claude Haiku (lecture des prix, ~10-20 €). Ce qu'il fait : 1. sites web = fichier officiel, sinon OpenStreetMap
  (amenity=driving_school) relié à l'auto-école officielle seulement si nom ET lieu concordent -> data/sites_auto_ecoles.json
  (ODbL, attribution sur /methode/) ; 2. lecture polie des sites (robots.txt, 6 pages, UA CrenoBot) -> data/explorations.json :
  passerelle et accelere affichés avec « relevé automatique » + « Voir la page » ; prix = extraits À VÉRIFIER, jamais publiés.
  Priorité : tarifs.json (vérifié) > déclarations d'élèves > robot.
  1er passage (26 novembre 2026, 10 min) : 1 054 sites (577 officiels + 477 OpenStreetMap), 798 lisibles. Contrôle :
  sites justes ; erreurs corrigées (REGLES = 2) : « boîte auto ou en boîte manuelle » pris pour une passerelle,
  stages de CODE accélérés, et menus nationaux des réseaux (ECF, Codes Rousseau, Stych : domaine partagé par 3 auto-écoles
  ou plus) -> pour eux, seuls les liens de formation sous le chemin de l'agence comptent. Changer REGLES fait tout relire.
  2e passage (REGLES = 2) : 182 passerelles, 160 accélérées, 341 avec prix à vérifier, aucune agence ECF cochée par le
  menu national. REGLES = 3 : écarte encore « code accéléré » suivi du menu « permis … », « accéléré permis AM / moto »,
  les avis Google (widget Trustindex) et les articles de blog (« certaines écoles… ») ; « permis auto accéléré » compte.
  REGLES = 4 (1er décembre 2026) : repère aussi le permis en boîte automatique (RE_BEA : « permis/forfait/formation…
  boîte auto », BEA, BVA, B78 ; jamais près de « passerelle », moto, scooter, A78), la conduite accompagnée (aac) et
  supervisée (cs). build_site.py (vu_robot) les ajoute aux étiquettes et aux filtres, et le volet dit « Vu sur son site …
  (relevé automatique, à confirmer) » + « Voir la page ». 2 décembre 2026 (choix de William) : PAS de filtre « Le permis en
  boîte automatique » ni « dont on connaît les prix / le site web » ; l'étiquette « Boîte automatique » reste sur la fiche.
  Les filtres = ce que l'auto-école propose (conduite accompagnée, supervisée, accélérée, passerelle, label qualité, 1 €/jour),
  et chaque fiche affiche ces étiquettes pour dire à l'élève « oui, elle le fait ».

## Formulaires et Supabase

- Tables : `declarations`, `loueurs_proposes`, `alertes` (supabase/migrations). RLS activé :
  la clé publique peut seulement insérer, jamais lire. Contrôles de valeurs dans le SQL.
- Le site envoie directement à l'API REST de Supabase si `supabaseUrl` et `supabaseAnonKey`
  sont remplis dans assets/config.js. Sinon, réponses gardées sur l'appareil (mode local).
- Le formulaire de déclaration fait choisir l'auto-école dans la liste officielle
  (datalist) pour enregistrer son numéro d'agrément (`auto_ecole_id`).
- Modération : passer `valide` à false dans Supabase pour écarter une déclaration.
- Mise à jour des prix : `SUPABASE_URL=... SUPABASE_SERVICE_KEY=... python3 scripts/sync_prix.py`
  (la clé service_role ne doit JAMAIS être dans le dépôt).
- Nouvelles clés Supabase (`sb_publishable_...`) : app.js n'envoie alors que l'en-tête apikey,
  sans « Authorization: Bearer ».

## Candidat libre : la vraie situation (novembre 2026) et la page « Demander une place »

- **Ne pas généraliser** (corrigé le 28 décembre 2026) : une seule source, la DDT du Bas-Rhin (réponse écrite, 30 avril 2026), dit que
  presque tous les départements ne publient plus de places candidat libre en accès direct, et que la démarche varie. Ne jamais
  écrire « il faut demander à la DDT » pour toute la France : certains ont une démarche (Somme : formulaire ; Bas-Rhin : dossier),
  d'autres renvoient vers RdvPermis (Var, Seine-et-Marne) ; formulaires du Lot et du Tarn-et-Garonne fermés le 5 mai 2026.
  Paris et petite couronne : bureaux de l'éducation routière de la DRIEAT, pas une DDT. La DDT ne garantit pas une date plus rapide.
  Souvent réservé aux habitants du département. La Somme exige d'avoir appris avec des proches, sans cours payants.
- /candidat-libre/demander-une-place/ (templates/demande-place.html), « Pas de place : tes solutions », raccourcie le 28 décembre 2026
  (choix de William) : repasser l'examen avec une auto-école (-> annonces), préparer son dossier, et une courte explication avec la
  source du Bas-Rhin. Le test « Peux-tu passer en candidat libre ? » (test_eligibilite, initTestEligibilite, rien n'est envoyé) n'est
  plus que sur /candidat-libre/#test.
- **Les démarches de chaque département sont RÉSERVÉES À LA FORMULE PACK + DDT** (choix de William, 25 novembre 2026) : elles ne sont
  plus sur la page publique ni dans le dépôt (public sur GitHub), mais dans la table Supabase ddt_demarches
  (departement, fiche jsonb). La fonction compte les renvoie (moi -> ddt) seulement avec la formule + DDT ;
  section « La démarche de ton département » de « Gérer mon compte » (afficherDemarches). William les ajoute,
  modifie et supprime depuis le tableau de bord (« Démarches des départements », fonction stats, actions
  ddt_enregistrer / ddt_supprimer). Modes : formulaire, email, dossier, rdvpermis, ferme ; a_confirmer si la source
  n'est pas datée. Au 25 novembre 2026 : 46 et 82 (formulaires fermés depuis le 5 mai 2026), 67, 80, 83, 91 (à confirmer).
  La plupart des départements ne publient pas leur démarche : William écrit aux DDT (à la demande, quand un
  acheteur du pack vient d'un département inconnu, et en avance pour l'Île-de-France).
- Le test est sur /candidat-libre/ depuis le 28 décembre 2026 (choix de William), à la place de « Trouver une date plus vite »
  (conseils, délais d'annulation, encadré alertes : retirés). Il n'est plus sur la page du pack.

## Services payants (alertes, pack, Créno Pro)

- **Alertes places** (/alertes/) : un candidat signale des places vues sur RdvPermis, la fonction
  `alertes` prévient par e-mail les abonnés du département (Resend). Limites anti-abus :
  3 signalements par heure et par appareil (empreinte sha256 de l'IP + sel, IP jamais gardée),
  pas plus d'un e-mail toutes les 10 minutes par abonné. Robot « Tester les e-mails » (tester-emails.yml, Run workflow) :
  e-mail de test à ADMIN_EMAIL et erreur exacte de Resend dans le Summary.
- **Gratuites pour UN département à la fois** (25 novembre 2026) : en essai, s'abonner à un autre département
  arrête les autres (réponse { remplace: [...] }, message sur le site), sauf pour les acheteurs du pack
  (achats_pack ou paiement Stripe pack-<compte>) qui suivent autant de départements qu'ils veulent.
  Les alertes annoncent aussi les changements de démarche : action `annonce` de la fonction alertes
  ({ code, departement | "toutes", titre, message }), formulaire « Prévenir les abonnés d'un département » du
  tableau de bord. Chaque e-mail dit que Créno est privé, pas officiel, et que les démarches sont gratuites.
- **Pour l'instant, les alertes sont GRATUITES** (choix de William, novembre 2026 : à rendre payantes
  plus tard si le site prend de l'ampleur). site.json `alertes_payantes: false` et secret
  `ALERTES_LIEN_STRIPE` vide. Le mode payant reste codé, prêt à être rallumé :
- Formule payante : **15 jours d'essai gratuit sans carte** (double opt-in par e-mail), puis **9,99 € par mois**
  (abonnement Stripe, sans engagement). Un seul essai par personne (colonne email_base, sans « +tag »).
  La tâche quotidienne (`quotidien`, lancée chaque jour par mise-a-jour-prix.yml avec ADMIN_CODE depuis le 3 décembre 2026 ;
  avant, rien ne la lançait) envoie le rappel
  3 jours avant la fin de l'essai, arrête les essais finis (e-mail « en pause » avec lien vers
  /alertes/continuer/), et vérifie chez Stripe que chaque abonnement est toujours payé.
- « Ne plus recevoir d'alertes » (lien dans chaque e-mail) arrête les alertes ET résilie l'abonnement
  Stripe tout de suite (résiliation en un clic, obligation légale).
- Le secret `ALERTES_LIEN_STRIPE` (lien de paiement de l'abonnement mensuel) décide du mode :
  vide = lancement gratuit (les essais se prolongent tout seuls : 15 jours renouvelés par la tâche du jour, et le site
  n'affiche alors aucune date de fin, ni sur la confirmation ni dans le compte). `alertes_payantes` dans site.json
  doit être d'accord avec lui (textes du site), puis relancer build_site.py et pousser.
- **Pack complet à 19,90 € PAR MOIS depuis le 1er janvier 2027** (choix de William ; avant : 24,99 €, aucun changement du reste). lienPackParcours =
  …dZ609 (récurrent, 19,90 €/mois, envoyé par William le jour même) ; l'ancien, …dZ608, prélevait 24,99 € : à désactiver dans Stripe.
- **LES DEUX FORMULES DU PACK (28 décembre 2026 au soir, choix de William, après discussion avec un ami : « les parcours, c'est
  complexe et utile longtemps, fais-les payer chaque mois »)** :
  1. **Pack candidat libre** (`prix_pack`, 9,99 €, une seule fois, lienPaiementPack, référence pack-<compte>) : le guide PDF + les
     alertes sans limite de départements. PLUS les parcours.
  2. **Pack + parcours d'examen** (`prix_parcours`, 24,99 € PAR MOIS, sans engagement ; William hésitait avec 29,99 €, Claude conseillait
     19,99 € : « 2 mois coûtent moins qu'une heure de conduite à 62 € ») : lien Stripe en mode abonnement (lienPackParcours,
     client_reference_id=parcours-<compte>, retour /pack-candidat-libre/parcours/?abonnement={CHECKOUT_SESSION_ID}) : tout le pack + les
     parcours. Carte bleue « Le plus complet » sur la page des formules, radios dans « Obtenir ta formule » (?formule=parcours ou
     #acheter-parcours = l'abonnement choisi ; la formule reste choisie à travers la connexion).
  Serveur : fonction compte, action abonnement { session_id?, resilier?, reprendre? } -> table abonnements (statut Stripe, fin_periode,
  resilie, montant ; revérifiée chez Stripe toutes les 6 h ou quand la période est passée ; sans ligne, cherchée dans les paiements
  Stripe parcours-<compte>). Accès aux parcours = abonnement actif (active, trialing, past_due ; résilié = jusqu'à fin_periode ; montant
  >= parcours_centimes, sinon un lien moins cher marcherait) OU un paiement du pack d'au moins 14,99 € (ANCIEN_PACK_CENTIMES : le pack
  d'avant promettait les parcours, ils les gardent) OU accès offert (tableau de bord, formule « Pack + parcours d'examen »). Le guide
  (pack, pack_email) et les alertes sans limite (fonction alertes) sont aussi ouverts aux abonnés. Prix lus par TOUTES les fonctions
  dans data/pros-reglages.json (pack_centimes, parcours_centimes, calculés depuis site.json) : le secret PACK_MONTANT_CENTIMES ne sert
  plus que si le site ne répond pas. Résiliation (loi « résiliation en 3 clics », L. 215-1-1 du code de la consommation) : « Mon
  abonnement » dans le compte, Résilier puis Confirmer -> cancel_at_period_end chez Stripe, e-mail de confirmation avec la date d'effet,
  « Garder mon abonnement » avant la date ; supprimer son compte arrête l'abonnement tout de suite (DELETE chez Stripe, sinon le compte
  n'est pas supprimé). CGV #abonnement + #cgv-abo, Confidentialité (identifiant, état, prix, fin du mois payé). Tableau de bord :
  nouveaux abonnements (1er mois, ventes parcours-) et abonnés en cours (table abonnements).
  Liens remplis le 29 décembre 2026 (NOUVEAUX liens du compte Stripe Créno, envoyés par William) : pack 9,99 € = …dZ607, abonnement
  24,99 €/mois = …dZ608. Les anciens liens …dZ602 (pack 14,99 €) et …dZ604 (ex-DDT, renommé « Pack + parcours » mais resté en paiement
  UNIQUE : un lien de paiement Stripe ne devient pas un abonnement, il faut un nouveau lien avec un prix récurrent) ne servent plus :
  à désactiver dans Stripe. Sans page de retour réglée dans Stripe, rien ne se perd : le compte retrouve l'achat (pack-) et
  l'abonnement (parcours-) chez Stripe tout seul.
- **DDT retirée aussi du tableau de bord le 1er janvier 2027** (remarque de William) : plus de rubrique « Démarches des départements », de carte ni de choix
  « Pack + DDT ». Les fiches restent dans Supabase (ddt_demarches) ; le compte d'un ancien acheteur + DDT les montre toujours, et sa demande arrive dans « À traiter ».
- **Pack + DDT RETIRÉ DE LA VENTE le 28 décembre 2026** (choix de William : des heures de mails et d'appels pour 10 €, presque aucun
  département ne publie sa démarche). Une seule formule en vente : Pack candidat libre 14,99 €. À la place, on met en avant « repasser
  l'examen avec une auto-école » (/candidat-libre/demander-une-place/#auto-ecole -> /moniteurs/#demande, besoin presentation-examen).
  Gardé pour d'éventuels acheteurs : compte (démarches, demande préparée), CGV. lienPaiementPackDdt vidé. Ne pas
  promettre de délai ni vendre une place. Prochaine étape : accords avec des auto-écoles (91 d'abord), commission par élève inscrit.
- Historique : **Deux formules depuis le 25 novembre 2026** (choix de William) : **Pack candidat libre** (`prix_pack`, 14,99 € :
  guide PDF + alertes sans limite de départements) et **Pack candidat libre + DDT** (`prix_pack_ddt`, 24,99 € :
  en plus, les démarches des départements et la demande de place préparée). Deux liens Stripe dans config.js
  (`lienPaiementPack`, `lienPaiementPackDdt` : vide = « bientôt »), même référence pack-<compte>. La formule dépend
  du TOTAL payé sur cette référence (packAchete de la fonction compte) : >= PACK_DDT_MONTANT_CENTIMES (2499) = + DDT.
  Passer du Pack à + DDT : William envoie un lien Stripe de la différence avec client_reference_id=pack-<id du compte>
  et le retour après paiement vers /compte/#pack (la fonction compte retrouve le paiement chez Stripe).
  Démarches (ddt_demarches) et « Préparer ma demande de place » : formule + DDT seulement.
- **« Mon accès créateur »** (2 janvier 2027, demande de William) : bouton du tableau de bord qui offre d'un coup Pack complet + examens blancs au
  compte connecté sur l'appareil (2 appels à offrir), et « Revenir à la version visiteur ». Robot « Accès créateur » (acces-createur.yml) : même
  chose pour le compte de ADMIN_EMAIL. Le site reste payant pour les visiteurs (parcours_gratuits: false) : pour filmer, plus besoin de l'interrupteur.
- **Accès de créateur** (tableau de bord, « Les formules payantes ») : ce que contient chaque formule, bouton
  « Ouvrir le PDF du pack » (fonction stats, action pack_pdf, lien de 1 h) et « Voir le site comme un client » :
  action offrir { email, formule, retirer? } qui ajoute dans achats_pack une ligne session_id « offert-<uuid> »
  (ref pack-<compte>, montant manquant pour atteindre la formule). Sert à William (compte élève) et aux testeurs ;
  n'apparaît pas dans les ventes (lues chez Stripe). « Retirer l'accès offert » efface les lignes offert-*.
- Historique : le pack avait fusionné alertes et aide à la demande de place (25 novembre 2026, même prix 14,99 €) :
  1. le guide PDF ; 2. les démarches des départements (dans le compte) et la demande de place préparée
  (démarche inconnue : William écrit à la DDT et envoie un modèle de demande écrite dans le délai) : l'acheteur remplit « Préparer ma demande de place » dans
  son compte (action `dossier` de la fonction compte -> table dossiers_ddt, e-mail à William), William lui envoie
  par e-mail sous `delai_dossier_jours` (site.json, 7) la démarche de sa DDT, le formulaire ou l'e-mail à envoyer
  et la liste des papiers, puis clique « Envoyé » (tableau de bord, « À traiter ») ; 3. les alertes sans limite
  de départements. **On vend l'aide, jamais une place** : « aucune place garantie » (case à cocher avant
  l'achat), démarches gratuites rappelées (DGCCRF), aucune pièce d'identité demandée ni gardée, le candidat
  envoie lui-même sa demande (attestations sur l'honneur), pas de connexion à son compte RdvPermis.
  Rétractation (CGV) : renoncée pour le guide (L221-28), service de préparation remboursable au prorata (L221-25)
  tant que la demande préparée n'est pas reçue.
- Paiement du pack (/pack-candidat-libre/) : lien de paiement Stripe dans config.js
  (`lienPaiementPack`), avec `client_reference_id=pack-<uuid>`. Stripe redirige vers
  /pack-candidat-libre/acces/?session_id=..., la fonction `pack` vérifie le paiement
  (statut payé, référence pack-, montant minimum) et renvoie un lien de 1 h vers le PDF.
- Les fonctions refusent un paiement inférieur au prix attendu (PACK_MONTANT_CENTIMES,
  ALERTES_MONTANT_CENTIMES) : sinon on pourrait payer avec un lien moins cher
  et récupérer le pack. Si un prix change, changer site.json, le lien Stripe ET ce secret.
- Les fonctions sont déployées sans vérification JWT (workflow brancher-supabase.yml, ou
  `supabase functions deploy --no-verify-jwt`) : le site les appelle avec la clé publique.
- Prix de l'abonnement vérifié par la fonction alertes : ALERTES_MONTANT_CENTIMES (défaut 999).
- Toute vente exige les mentions légales et les CGV remplies (site.json `editeur`,
  `mediateur_consommation`, `email_contact`) : les champs vides s'affichent « à compléter ».
  Les CGV changent toutes seules selon `alertes_payantes` (dictionnaire cgv de build_site.py).
- **Créno Pro** (19,99 € par mois, `prix_creno_pro`, FACULTATIF) : le même abonnement pour les auto-écoles
  et les loueurs, pour se faire connaître même avec un classement plus bas.
  - Auto-école : formulaire /pro/#creno-pro -> table creno_pro_demandes (fonction pros, e-mail à William,
    « À traiter » dans le tableau de bord), puis paiement Stripe si `lienCrenoPro` est rempli
    (client_reference_id=pro-ae-<id>). Après paiement, William l'ajoute dans data/partenaires.json :
    elle apparaît dans l'encadré « Mises en avant » en haut des pages de sa ville et de son département
    (fonction mises_en_avant), avec « Partenaire payant » et son code promo. **Son rang ne change pas.**
  - Loueur : radio « Créno Pro » du formulaire « Inscrire mon agence » (client_reference_id=pro-loueur-<id>),
    puis "formule": "partenaire" dans data/loueurs.json : affiché en premier, mention « Partenaire »,
    bouton Réserver, code Créno.

- **Examens blancs payants du code** (25 décembre 2026, 4 € une seule fois, choix de William) :
  - Les questions ne sont JAMAIS en clair dans le dépôt (public) : chiffrées (OpenSSL CMS, RSA 4096 + AES-256) dans
    data/code/prive/examen-<n>.cms avec la clé publique data/code/prive/cle-publique.pem. La clé privée est seulement dans
    Supabase (table cles_privees), créée par le robot « Ranger les examens du code » à son 1er passage (Claude ne peut pas écrire
    de secret GitHub). Le robot déchiffre, vérifie (valider de scripts/ranger_examens.py) et range dans examens_code.
  - Ajouter un examen : écrire examen-<n>.json HORS du dépôt (format dans scripts/chiffrer_examens.py, fiche = slug d'une fiche ou
    « panneaux », img = dessin de assets/panneaux/), mélanger la place des bonnes réponses, puis
    `python3 scripts/chiffrer_examens.py <dossier>` (met aussi à jour data/code/examens.json, liste PUBLIQUE : numéro, titre,
    nombre de questions), build_site.py, push. Les textes en clair des n° 2 à 5 ne sont gardés nulle part ailleurs que dans
    Supabase : pour corriger une question, William les voit sur le site avec l'accès offert (tableau de bord).
  - Achat : compte obligatoire, case de renonciation au droit de rétractation (contenu numérique, L221-28, CGV #examens),
    lienExamensCode avec client_reference_id=examens-<compte>. Retour Stripe : /code/examens-blancs/?examens={CHECKOUT_SESSION_ID}.
    Fonction compte, action examens { session_id?, numero? } : vérifie le paiement (montant >= EXAMENS_MONTANT_CENTIMES, 400),
    note dans achats_examens, cherche chez Stripe si besoin, renvoie la liste et, pour un compte qui a payé, les questions.
  - Tableau de bord : ventes examens-, et « Examens blancs du code » dans « Voir le site comme un client » (offert-<uuid>).

- **Parcours d'entraînement autour des centres d'examen** (25 décembre 2026, choix de William) :
  - **INTERRUPTEUR GRATUIT / PAYANT** (28 décembre 2026, 23 h 30, demande de William) : il filme le site pour des vidéos et veut
    les parcours entièrement visibles, puis les repasser payants, souvent. Garder LES DEUX versions : passer site.json
    `parcours_gratuits` à true (gratuit) ou false (payant), build_site.py, push ; les fonctions suivent en 1 min (pros-reglages.json,
    cache de 60 s). Remis en GRATUIT le 28 décembre 2026 à 23 h 30. Repassé en PAYANT le 30 décembre 2026 à 21 h 50 (demande de William : parcours d'examen ET Apprendre à conduire, même réglage). Autre possibilité pour filmer la vue d'un abonné sans tout
    ouvrir : accès offert « Pack + parcours d'examen » sur son compte (tableau de bord).
  - **PAYANTS depuis le 28 décembre 2026** (site.json `parcours_gratuits: false`, choix de William) : depuis le soir du même jour, dans
    l'ABONNEMENT « Pack + parcours d'examen » seulement (voir « Les deux formules du pack » plus haut ; ce qui suit sur le paiement
    unique est l'historique de la journée). Gratuits du 25 au 28 décembre 2026 pour les tests (`true` = ouverts à tous, sans compte). Case d'achat et CGV : guide ET
    parcours = contenus numériques, renonciation à la rétractation (case_contenus, cgv_retract_pack de build_site.py).
    **Les offres (28 décembre 2026, choix de William, tout en paiement unique, pas d'abonnement)** : examens blancs du code 4 € à part
    (on révise le code avant la conduite : petit premier achat) ; Pack candidat libre 14,99 € = guide + parcours d'examen + alertes
    sans limite de départements ; Pack + DDT 24,99 € = tout le pack + démarche du département + demande de place préparée.
    Pas d'abonnement pour les parcours ni pour la DDT (besoin de quelques semaines, public au budget serré, et faire payer chaque mois
    pendant l'attente d'une démarche gratuite serait mal vu). Le seul abonnement prévu : les alertes (9,99 €/mois, prêt, éteint).
    Question ouverte : laisser les élèves en auto-école acheter les parcours (le nom « candidat libre » ne leur parle pas).
    **Vitrine pour ceux qui n'ont pas le pack** (28 décembre 2026, demande de William : « copie la démarche vendeuse d'examencode.fr,
    tu l'as juste fait disparaître », inspirée SANS recopier : textes, prix et style de Créno). La recherche des centres reste visible
    sans le pack ; le centre choisi montre un APERÇU GRATUIT sur la vraie carte (fonction compte, action parcours { id, apercu: true },
    sans compte : apercuParcours coupe le tracé du parcours 1 à APERCU_METRES = 1 300 m, garde ses étapes et panneaux sur ce bout, les
    panneaux du secteur à moins de APERCU_RAYON = 1 000 m du départ et la liste des parcours (nom, km, min, resume) ; JAMAIS le reste du
    tracé, les liens Google Maps ni le plan des rues). app.js : dessinerApercu (bandeau de guidage Précédent / Suivant / Écouter sur
    l'aperçu, cadenas pc-fin au bout du morceau, encadré « Les 5 parcours d'Évry… sont prêts » + Débloquer, « Ce que tu débloques à … »
    avec les VRAIS totaux du centre, liste des 5 parcours avec cadenas) ; mode « complet » seulement si l'action parcours répond pour le
    compte connecté. Sous la carte (vente_parcours de build_site.py, masqué pour un acheteur) : « Un examen raté, ça coûte combien ? »
    avec les prix RÉELS relevés par Créno (moyenne de prix_heure et de frais_examen de data/tarifs.json, 5 auto-écoles au moins ;
    prix « Jour de l'examen : dès N € » d'un loueur de data/loueurs.json), « Comment ça marche » (3 panneaux bleus), appel à acheter
    (bloc asphalte, « Paiement unique, sans abonnement » : notre différence avec ExamenCode à 4,99 €/mois), 5 questions. Le robot
    « Ranger les examens du code » vérifie l'aperçu sur les vraies données (Summary). Idée suivante proposée : une page par centre
    pour Google (« parcours permis <ville> »), pas faite.
  - **Le pack a 2 sous-onglets** (28 décembre 2026, demande de William : « c'est un peu long de tout lire ») : ONGLETS_PACK et
    onglets_pack de build_site.py (même style que les onglets du code, .code-onglets + .pack-onglets, dans le bandeau du haut).
    « Choisir ta formule » = /pack-candidat-libre/ (formules, guide, achat, FAQ ; une phrase « Les deux formules comprennent les
    parcours d'examen… » sous « Choisis ta formule » et la ligne en gras dans la formule). « Parcours d'examen » =
    /pack-candidat-libre/parcours/ (vraie page, dans le sitemap : titre dans le bandeau, « Compris dans les deux formules du pack,
    dès 14,99 €… » + bouton « Choisir ma formule », puis section #parcours). Les boutons « Débloquer » / « Prendre le pack » de
    l'aperçu mènent à /pack-candidat-libre/#formules. Anciens liens (/pack-candidat-libre/#parcours, #centre-<id>, ?perso=, ?rues=) :
    un petit script de la page des formules les renvoie vers l'onglet des parcours (redirection_parcours).
  - Section #parcours de l'onglet « Parcours d'examen » (templates/parcours-section.html, fonction section_parcours de build_site.py). Recherche des centres écrite dans
    la page (27 décembre 2026, demande de William, à la place du menu déroulant devenu trop long) : champ « Trouve ton centre
    d'examen » (combobox accessible, clavier ↑ ↓ Entrée Échap), par ville, commune, nom ou numéro du département, ou code postal
    (2A/2B : 200xx-201xx = 2A) ; JSON #parcours-centres construit par section_parcours depuis data/centres_examen.json
    (charger_centres de parcours_examen.py, mêmes identifiants) + data/parcours_index.json (nombre de parcours) ; les centres sans
    parcours y sont, marqués « pas encore prêt », avec un message qui invite à envoyer le lieu exact (Nous contacter) ; un centre
    hors du département de ses candidats (cp, ou meme_que pour Paris) affiche son vrai département et « pour les candidats du 75 »
    (rechercheCentres d'app.js, rien n'est envoyé). Centre par défaut = le 1er du département par défaut ; lien #centre-<id> gardé.
    Gratuit : appel sans compte (callFn), la fonction compte (action parcours { id }) lit parcours_gratuits dans
    data/pros-reglages.json du site. Payant : encadré « Réservé au Pack », compte + packAchete. Textes « compris dans le pack »
    (formule, « ce que le pack n'est pas », CGV) affichés seulement quand ce n'est plus gratuit. Le robot « Ranger les examens du
    code » vérifie aussi dans son Summary si les parcours répondent sans compte.
    initParcours d'app.js : VRAIE CARTE depuis le 25 décembre 2026 au soir (William : « on dirait la map d'un jeu vidéo pas
    fini », il voulait zoomer et voir les villes autour comme sur Google Maps) : Leaflet 1.9.4 copié dans assets/vendor/leaflet/
    par le robot « Bibliothèques du site » (bibliotheques.yml, registre npm, intégrité dans VERSION.txt ; jamais de CDN), chargé
    seulement par cette section (chargerLeaflet), fond Plan IGN de la Géoplateforme (data.geopf.fr/wmts, couche
    GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2, gratuit et sans clé, données ouvertes de l'IGN, attribution « Plan IGN © IGN »).
    Exception justifiée à la règle 5 (une carte qu'on peut zoomer). Les tracés sont en mètres autour de carte.origine
    [lat0, lon0] (ajoutée au calcul ; pour les anciens calculs, retrouvée par le départ du lien Google Maps : origineParcours).
    Repères = VRAIS PANNEAUX (27 décembre 2026, demande de William, à la place des lettres G, F, S, C, !, V, P) : dessins déjà
    dans assets/panneaux/ (PARCOURS_PANNEAUX d'app.js : giratoire AB25, feux A17, stop AB4, cédez AB3a, priorité à droite AB1,
    voie rapide C107, passage à niveau A7, tramway A9b ; D = centre, rond bleu), aussi dans les puces du résumé, la liste des
    étapes et le plan SVG de secours. CC BY-SA : crédits (Roulex 45, Gigillo83, Wikimedia Commons) sous la carte + lien vers
    /code/fiches/panneaux/#credits (le volet s'ouvre tout seul), et la phrase « les panneaux montrent la règle à appliquer, pas
    forcément un panneau posé ». Molette seulement après un clic sur la carte.
    « Ce que tu as avec les parcours » (27 décembre 2026, demande de William, idée vue sur ExamenCode, textes Créno) : 4 cartes
    au-dessus de la recherche (parcours-atouts), et sur la carte : 1. les autres parcours en ROUGE, le choisi en bleu ;
    2. TOUS les panneaux du secteur (data.zone du robot, panneaux_zone de parcours_calcul.py : S stop, C cédez, F feux,
    G giratoire, P passage à niveau, T tram, ! priorité à droite probable ; affichés en petit à partir du zoom 15) ;
    3. les PIÈGES DU SECTEUR (piegesParcours d'app.js : endroits délicats de tous les parcours, sans doublon, notés
    PIEGES_POIDS + présence dans plusieurs parcours, 8 au plus, 3 par type), numérotés sur la carte et listés sous le détail
    avec le conseil et « Voir dans Street View » (lien Google Maps map_action=pano, rien de Google n'est stocké) ;
    4. chaque panneau touché ouvre une bulle « quoi faire » (PARCOURS_CONSEILS, textes vérifiés sur le code de la route) ;
    5. GUIDAGE rue par rue avec la VOIX (synthèse vocale du navigateur, fr-FR, sans bibliothèque) : bandeau au-dessus de la
    carte, Précédent / Suivant, Voix, « Suivre ma position » (geolocation, jamais envoyée : expliqué sur Confidentialité),
    écran gardé allumé (wakeLock si dispo), « Le passager tient le téléphone ». Suivi GPS (27 décembre 2026, après l'essai de
    William) : position projetée sur le tracé (trace / projeter : distance parcourue depuis le départ, recalée sur les étapes),
    la carte suit le point bleu ; annonces : virages à 260 m puis à 45 m, panneaux à 120 m (phrases groupées, sans couper) ;
    hors du parcours (> 60 m) : « Tu es sorti du parcours », sans recalcul d'itinéraire ; signal perdu = message, le suivi
    continue (seul un refus l'arrête, avec le chemin des réglages iPhone/iPad). Voix : navigator.audioSession.type = « playback »
    (Safari 17+, sinon le mode silencieux coupe la voix) et pas de cancel() juste avant speak() (Safari perdait la phrase). 28 décembre 2026 (William : « la voix ne sort pas » sur
    iPad) : voixDire / voixDebloquer d'app.js, communs à l'aperçu et aux parcours : 1re phrase dite PENDANT le toucher (phrase vide
    de déblocage, sinon Safari bloque sans rien dire), voix française par défaut de l'appareil (jamais les voix fantaisie Eddy, Flo,
    Grand-mère…, VOIX_FANTAISIE), bouton « Voix activée » / « Écouter » (avant : « Voix », allumé par défaut, qu'on éteignait sans le
    savoir), et message VOIX_AIDE si la voix renvoie une erreur ou ne démarre pas en 3 s (mode silencieux, volume, Réglages >
    Accessibilité > Contenu énoncé > Voix). Même soir (William : « je veux un vrai GPS qui me dit tourne à gauche, attention
    stop à la prochaine intersection ») : bouton « Démarrer le GPS » AU-DESSUS de la carte (guidage + voix + suivi de la position en
    un seul toucher ; « Étape par étape, sans GPS » à côté), annonces « Attention, stop dans 100 mètres. Arrêt complet. »
    (phraseParcours, PARCOURS_NOMS / PARCOURS_CONSIGNES), « Rends-toi au départ du parcours » tant qu'on n'y est pas encore (au lieu
    de « Tu es sorti du parcours »). Lien Google Maps « Lancer dans Google Maps » (lienGpsGoogle) : SANS origin, avec
    dir_action=navigate (avec un départ imposé, l'appli Google Maps n'affiche que « Aperçu », jamais « Démarrer »). 29 décembre 2026 (William : « Google Maps ne suit
    pas bien le tracé », captures : demi-tours et boucles autour des étapes, et départ de chez lui droit vers l'étape A) :
    lienGpsGoogle met le centre (l'ancienne origin) en 1re étape (9 étapes au plus), et les étapes ne sont plus des carrefours
    (Google s'accrochait à la mauvaise rue) : etapes_google de parcours_calcul.py les pose au milieu d'une portion de rue d'au moins
    50 m, hors giratoire, pas sur une rue prise deux fois, loin d'une autre rue (15 m), et juste avant l'endroit où le chemin le
    plus rapide (g.temps, sans demi-tour) quitterait le parcours (détours voulus) ; 8 étapes au plus (GM_ETAPES), pas dans les
    150 derniers mètres. Simulation sur la ville synthétique : parcours suivi à 98 % (avant 91 %), 2 % de rues en plus (avant 6 %).
    Liens régénérés par le robot « Parcours d'examen » (tout). Rue par rue (app.js) : milieu d'une rue de 50 m au moins.
    Même matinée, après un 2e essai de William (« toujours pas », et « le jour du permis, c'est minimum 30 minutes ; à Étampes un
    parcours de 14-18 min ») : 1. CHAQUE BOUCLE EST CE QUE GOOGLE FERAIT (reproductible de parcours_calcul.py) : la boucle dessinée
    donne les étapes (etapes_google : au milieu des rues, la plus isolée dans les 250 m avant un détour voulu), puis la boucle
    devient google_simule = le plus rapide d'étape en étape, chaque étape passable dans les deux sens (programmation dynamique,
    Google ne connaît pas notre sens), et les étapes libres servent d'ancres sur les plus longues portions sans étape (8 en tout,
    + le centre en 1re étape côté site). Ville synthétique : simulation suivie à 99 %. Reste l'écart entre les vitesses de Google
    et les nôtres : contrôle avec un 2e GPS (OSRM, serveur public de démonstration, 1 demande/s) par l'input « verifier » (N
    centres) du robot, ligne 🧭 par centre et bilan en fin de Summary. 2. DURÉES : CIBLE_MIN/MAX 34-44 min (boucle dessinée),
    DUREE_PLANCHER 30 min (au-dessous, boucle refusée), DUREE_PLAFOND 55 min ; l'épreuve dure 32 min dont au moins 25 de conduite
    (service-public.fr). Étapes plus loin (passages 1600-2800 m, note pleine de 1 200 à 3 300 m). Quelques centres à la campagne
    peuvent avoir moins de 5 parcours (données OSM sur 4 km autour du centre).
    Réglages trouvés le même jour en comparant avec OSRM sur les 185 parcours d'Île-de-France (parcours suivi en moyenne / suivis
    à 90 % ou plus) : sans pénalité de virage 87 % / 89 ; + virages (cout_gps : +4 s à droite, +10 s à gauche, +25 s demi-tour)
    89 % / 100 ; + vitesses « GPS » (temps_gps : 80 % de la limite partout, +4 s aux feux, +3 s aux stops ; l'allure prudente
    Graphe.temps ne sert plus qu'aux durées affichées) 92 % / 126 ; + 2 étapes sur 8 pour lever les hésitations (_hesitations :
    un autre chemin à moins de 12 % du nôtre, en rendant le nôtre 30 % plus lent) 95 % / 157 ; GM_FORCEES = 5 étapes pour les
    détours voulus + 3 pour les hésitations (seuil 20 %) 96 % / 163, le moins bien 70 %. Les situations restent nombreuses
    (Évry : 72 priorités, 40 giratoires sur 5 parcours). Toute la France relancée ensuite (« tout »).
    BOUTON « LANCER DANS GOOGLE MAPS » RETIRÉ le 29 décembre 2026, 10 h 30 (choix de William, après un 3e essai à Évry : Google
    sautait encore des morceaux du parcours) : seul le GPS de Créno guide (« Démarrer le GPS », ou « Étape par étape »). lienGpsGoogle
    et le calcul du lien des parcours perso / rue par rue sont supprimés d'app.js ; le champ gmaps reste dans les données du robot
    (origineParcours s'en sert pour les anciens calculs) ; les liens « Voir dans Street View » des pièges restent. Les boucles
    gardent leur calcul « reproductible » (plus rapide d'étape en étape : des rues qu'on prend naturellement). Durée : notre
    estimation (parcours_calcul.py, 80 % de la vitesse limite à 70 km/h et plus, 62 % en dessous, +12 s par feu, +5 s par stop) est
    plus longue que Google Maps sans circulation (Étampes, parcours 1 : 23 min chez nous, 15 min sur Google la nuit) : phrase
    « Durée estimée à allure prudente… » sous le nom du parcours. 29 décembre 2026, 0 h (William : « même sur Chrome j'entends pas la
    voix », iPad) : ligne .gd-voix séparée de la ligne du GPS, et 2e essai automatique avec la voix par défaut (voixEtat.sansVoix)
    si la voix choisie renvoie une erreur ou ne démarre pas en 3 s. CAUSE TROUVÉE le 29 décembre 2026 au matin : le MODE SILENCIEUX
    de l'iPad coupe la voix dans Safari (pas dans Chrome) ; la phrase est « dite » sans son ni erreur, impossible à détecter. D'où
    l'astuce ASTUCE_SON (APPAREIL_APPLE : iPhone, iPad, ou Mac tactile = iPadOS) sous « Démarrer le GPS », dans le bandeau du GPS
    plein écran, quand on allume la voix (aperçu et guidage), dans VOIX_AIDE, les conseils de la page et la FAQ. Le bouton
    « Tester la voix » (diagnostic) a été retiré le même jour (choix de William) : il a servi à trouver la cause. Message « Position refusée » : Safari OU Chrome. 29 décembre 2026, 0 h 30 (William, captures de Google Maps : « on copie
    Google Maps ») : « Démarrer le GPS » ouvre un GPS PLEIN ÉCRAN (ouvrirNavigation d'app.js) : carte MapLibre GL JS 5.24.2
    (assets/vendor/maplibre/, copiée par le robot « Bibliothèques du site », 1 Mo, chargée SEULEMENT à ce moment ; exception à la
    règle 5 : une carte inclinée qui tourne avec la route) sur le fond vectoriel Plan IGN (NAV_STYLE, data.geopf.fr, gratuit ;
    repli NAV_RASTER = même Plan IGN en images si le vectoriel ne répond pas), inclinée à 60° et tournée dans le sens de la route
    (navCap), voiture en bas de l'écran ; si on est à plus de 120 m du départ, trajet jusqu'au centre d'abord (navItineraire :
    calcul d'itinéraire de la Géoplateforme, de la position au départ du parcours), recalculé si on s'en écarte (50 m, 2 fois,
    15 s entre deux calculs), puis « Tu es au centre d'examen. Le parcours commence » et le parcours enchaîne. Bandeau vert en
    haut (prochaine manœuvre, distance, « Puis »), barre du bas (temps restant, km, heure d'arrivée, Quitter), boutons Voix,
    Vue 3D / 2D, « Recentrer » quand on a bougé la carte. Sans WebGL ou si MapLibre ne charge pas : l'ancien GPS (Leaflet +
    « Suivre ma position »). Confidentialité : la position part à l'IGN seulement pour ce trajet. Testé avec une conduite
    simulée (Chrome sans écran + SwiftShader, style et itinéraire simulés : data.geopf.fr est refusé dans le bac à sable).
    SENS INTERDITS (29 décembre 2026, essai de William près de chez lui : l'IGN l'envoyait à contresens dans une paire de sens
    uniques, « c'est dangereux, de mort ») : chaque trajet vers le centre est vérifié (navItineraireSur d'app.js) avec 1. les virages
    que l'élève a signalés (panneau rouge « Rue interdite ? » du GPS -> « Ce virage est interdit : l'éviter » : endroit + direction
    gardés SUR L'APPAREIL, localStorage « creno-interdits », 50 au plus, « Les effacer ») et 2. les rues à sens unique d'OpenStreetMap
    le long du trajet (Overpass depuis le navigateur, sensUniquesAutour + contreSensOsm : au moins 20 m à contresens à moins de 7 m,
    sauf chaussées séparées ; serveur en panne = pas de vérification pendant 1 min). Virage interdit trouvé : nouveau calcul avec un
    point de passage à 45 m tout droit, à droite ou à gauche (navItineraire accepte via, plusieurs portions), le plus rapide sans ce
    virage ; sinon alerte « Attention, sens interdit possible dans 100 mètres » (type interdit, panneau B1). Bandeau « Les panneaux
    passent avant le GPS » (Compris) et phrase dite au départ. Confidentialité et /methode/ expliquent. Diagnostic : robot
    « Diagnostic sens uniques » (diag-sens-uniques.yml, scripts/diag_sens_uniques.py) compare OSM et l'IGN (osrm, valhalla, pgr)
    dans quelques communes ; « capacites: oui » écrit les contraintes du service. Pour corriger la carte de l'IGN : appli Cartes IGN
    (Signaler) ou cartes.gouv.fr (Carte > Signaler une anomalie), écrit dans le panneau.
    Piège CSS : maplibre-gl.css met .maplibregl-map en position: relative (la carte faisait 300 px de haut). data.zone n'existe que pour les centres
    recalculés après le 27 décembre 2026.
    « + Crée ton propre parcours » (27 décembre 2026, demande de William) : l'élève touche la carte (8 points au plus, en création
    les panneaux ne captent plus le toucher), calculerPerso d'app.js demande l'itinéraire à la Géoplateforme (IGN, gratuit, sans clé,
    data.geopf.fr/navigation/itineraire, resource=bdtopo-osrm, start = end = départ du centre, intermediates, getSteps=true,
    geometryFormat=geojson, waysAttributes=name ; 5 requêtes/s par IP) et le met au format des parcours (tracé en mètres, étapes
    en français tirées de instruction.type/modifier/exit, stops/feux/priorités = data.zone à moins de 10 m du tracé). Gardé dans
    localStorage « creno-parcours-perso » (par centre, 10 au plus), onglet « Mon parcours N » en pointillés, guidage et pièges comme
    les autres, « Copier le lien » = ?perso=x,y;x,y (mètres autour du centre)#centre-<id>, « Supprimer ». Rien n'est envoyé à Créno
    (Confidentialité). data.geopf.fr est refusé depuis le bac à sable de Claude : testé avec des réponses simulées, format de réponse
    lu dans le code d'ol-ext (portions[].steps[] : attributes.name, distance, duration, geometry.coordinates, instruction).
    Depuis le soir du 27 décembre 2026 (demande de William : « il fait tout seul son tracé sur les rues, et s'il galère tu l'aides »),
    c'est le mode « laisse-nous tracer » (lien dans le panneau) ; le mode par défaut est le TRACÉ RUE PAR RUE : le robot range dans
    la colonne rues de parcours_centres (migration parcours_rues) un plan des rues à 3 km du départ (graphe_rues de
    parcours_calcul.py : carrefours [x, y] + tronçons [a, b, poly, longueur, temps a->b, temps b->a (-1 = sens interdit), nom,
    drapeaux 1 giratoire / 2 grande route / 4 voie rapide / 8 × RANG] + zone = panneaux du plan ; rayon réduit de 20 % tant qu'il y
    a plus de NOEUDS_MAX = 6 000 carrefours). Chargé seulement au clic (fonction compte, action parcours { id, rues: true }) ;
    centre pas encore recalculé = repli sur le mode IGN. app.js : planRues (arcs 2i / 2i+1, jamais de demi-tour sauf au bout d'une
    impasse, seulement les rues d'où l'on peut revenir au centre, Dijkstra « chemin » et temps de retour au centre), panneau SOUS la
    carte (rien ne fait bouger la carte sous le doigt) : compteur « N min · X km · retour : R min », les rues possibles en vert avec
    une flèche (pointillés = déjà prise), toucher une rue plus loin = plus court chemin jusqu'à elle, avance seul tant qu'il n'y a
    qu'une rue possible, « ↶ Retour » (annule un geste), « Aide-moi » (conseilsTrace : pour chaque rue, ce qu'il y a dans les 400 m,
    « Conseillé » = giratoires / priorités / stops pas encore faits, s'éloigner au début, se rapprocher après 20 min ; numéros sur
    les flèches), « Ramène-moi au centre », « Terminer » (ajoute le retour si besoin) -> parcoursTrace (même format que les autres,
    rueParRue: true). Gardé avec rues = carrefours [x, y] ; lien partagé ?rues=<écarts en base 36>#centre-<id> (pointsVersTrace
    relie les carrefours par le plus court chemin : le lien survit à un nouveau calcul du robot). Testé sur la ville synthétique
    (Playwright, iPhone 390 px).
    Si Leaflet ne charge pas : ancien plan SVG (vueSvg, fond
    de rues calculé par le robot). Étapes rue par rue repliées dans « Voir les détails du parcours » (details/summary, flèche
    vers le haut fermé, vers le bas ouvert, choix de William) ; résumé et lien Google Maps restent visibles.
  - Robot « Parcours d'examen » (Run workflow, departements idf par défaut, mode complet ; mode brut = données OSM en
    artefact, mais Claude ne peut pas télécharger les artefacts : blob.core.windows.net refusé par le proxy). Pour chaque centre
    de data/centres_examen.json : Base Adresse Nationale (data.geopf.fr, sinon api-adresse.data.gouv.fr, requêtes tirées du
    « lieu » de la DRIEAT), OpenStreetMap (Overpass, 4 km), puis parcours_calcul.py : graphe des rues (sens uniques, accès
    interdits exclus, plus grande partie connectée), plus court chemin PAR ARÊTES sans aucun demi-tour, AU MOINS 5 boucles
    (NB_MIN, demande de William du 27 décembre 2026 ; avant : 3) de 19 à 30 min visés : 1er tour = 5 secteurs de 72° (profils en
    ville / giratoires et voie rapide / mixte / priorités et stops / feux et carrefours), puis s'il en manque secteurs décalés,
    secteurs deux fois plus larges, simples carrefours dans 8 directions à 4 distances, puis départs voisins à moins de 150 m ;
    une boucle qui reprend plus de 60 % d'une autre est refusée (RECOUVREMENT_MAX). Nom = ce que la boucle contient VRAIMENT et
    son côté (nom_parcours : « Parcours 2 : au nord-est, giratoires et feux », plus de « giratoires » sans giratoire), rangées du
    nord dans le sens des aiguilles d'une montre ; onglets courts « Parcours 2 / au nord-est · 23 min » (2 colonnes sur téléphone),
    nom complet au-dessus du résumé. Rues téléchargées gardées 120 jours dans le cache du robot (actions/cache, dossier
    cache-osm, --cache) : un nouveau réglage du calcul se relance sans redemander OpenStreetMap. Inputs : departements « tout »,
    moins_de N (seulement les centres qui ont moins de N parcours). Liste et Summary écrits après chaque centre (un lancement
    coupé à 320 min publie ce qui est fait). Bilan du 27 décembre 2026 (3 lancements : « tout » coupé à 320 min après 430 centres,
    puis 62 à 95 en 74 min, puis 01 à 61 + Corse en 14 min grâce au cache) : 568 centres avec parcours, 567 à 5 parcours, 2 839
    boucles (91 % entre 18 et 32 min), Saint-Pons-de-Thomières (34) à 4 ; 88 centres toujours sans départ trouvable. Tout dernier
    recours ajouté ensuite : une boucle déjà gardée faite dans L'AUTRE SENS (« le parcours N dans l'autre sens »), acceptée si,
    sens compris, elle reprend moins de 60 % de chaque boucle. Étapes en français (noms de rues, « prends la
    2e sortie »), stops et cédez-le-passage seulement s'ils sont pour nous (direction OSM, ou on arrive par la rue la moins
    importante), priorité à droite = intersection de petites rues sans contrôle connu avec une rue qui arrive de la droite.
    Testé en local sur une ville synthétique (pas d'accès au réseau depuis le bac à sable).
  - **DEUX SORTES DE PARCOURS À NE JAMAIS CONFONDRE** (30 décembre 2026, William) : « Parcours d'examen » (bleu, autour du centre, environ
    30 min) et « Apprendre à conduire » (vert --libre, d'où l'on veut, durée libre). choix_parcours (build_site.py) en haut des deux pages,
    « Mes parcours enregistrés » en deux groupes sur les deux pages (majMesListes, ?mien=<id> ouvre un parcours gardé).
  - **« Pack complet »** = nouveau nom de l'abonnement « Pack + parcours d'examen » (30 décembre 2026, William) ; les identifiants
    du code (parcours, lienPackParcours, parcours-<compte>) ne changent pas. Il contient 3 choses : Pack candidat libre, parcours d'examen,
    Apprendre à conduire (liste numérotée .inclus de pack.html). Étiquette « 3 en 1 ». Prix inchangé (24,99 €/mois) ; hausse en discussion.
  - **« Apprendre à conduire »** (d'abord nommé « Crée ton parcours », 30 décembre 2026, demande de William : une personne loin de tout centre, ou chez ses grands-parents, crée
    elle-même sa boucle, sans limite de durée, retour au départ) : 3e sous-onglet du pack, /pack-candidat-libre/mon-parcours/
    (templates/mon-parcours.html, initMonParcours d'app.js). Départ = adresse (data.geopf.fr/geocodage) ou position ; chaque point touché
    recalcule la boucle (calculerPerso + demanderBoucle, IGN bdtopo-osrm, paquets de 9 trajets, 40 points au plus, autoroutes évitées par
    défaut avec constraints wayType). PANNEAUX (30 décembre 2026, William : « la map est toute nue ») : panneaux du coin dès l'ouverture
    (chargerSecteur, zoom 14 et plus), puis tout le parcours (chargerOsm : rues + nœuds le long du tracé, en mémoire, une demande à la fois ;
    analyserTrace : stops, cédez, feux, giratoires, priorités à droite probables, « tu es prioritaire », passages piétons, ralentisseurs,
    passages à niveau, tram, insertions et sorties de voie rapide, limitations maxspeed) ; 3 niveaux de zoom (vue.signaux) ; m = 1 : montré,
    pas annoncé à la voix ; GPS : rond de la limitation (nav-limite) + voix quand elle change. p.sig = 1 : panneaux trouvés ; sinon ils sont
    cherchés à l'ouverture du parcours. Serveurs Overpass publics souvent occupés (429) : nouveaux essais ; piste solide = nos propres tuiles
    de panneaux calculées par un robot et rangées dans Supabase. « Garder » : détour si sens interdit (corriger), sinon alerte « interdit » ; si OpenStreetMap ne
    répond pas, gardé avec l'avertissement « pas encore vérifiés ». localStorage « creno-mes-parcours » (20 au plus),
    rien n'est envoyé à Créno, pas de lien à partager (il contiendrait l'adresse). GPS = ouvrirNavigation avec lieu: LIEU_DEPART. Suit
    l'interrupteur parcours_gratuits (contrôle côté navigateur seulement : aucune donnée de Créno dedans). ESSAI GRATUIT quand c'est payant (30 décembre 2026,
    22 h, choix de William : « laisse la map affichée, on peut déposer des points, mais enregistrer et le GPS, c'est payant ») : modeEssai d'initMonParcours,
    sans abonnement on dessine sa boucle (durée, km, nombre de panneaux en puces) ; « Garder » et « Démarrer le GPS » ont un cadenas et ouvrent l'offre
    (.mp-offre) ; panneaux pas dessinés sur la carte, parcours déjà gardés cachés (pas effacés). La boucle est mise de côté sur l'appareil
    (localStorage « creno-parcours-attente ») et revient toute seule une fois abonné ; l'accès est revérifié à chaque clic sur « Garder ». Encadré obligatoire sur la page :
    jamais seul au volant ; candidat libre = double commande (fiche Service Public), la voiture d'un proche seulement en AAC / supervisée.
  - **MÊMES PANNEAUX PARTOUT** (30 décembre 2026, William : « parcours d'examen n'a pas tous les panneaux, le GPS d'apprendre à conduire n'en
    montre aucun ») : les parcours d'examen passent aussi par analyserTrace, fusionné avec ce que le robot avait trouvé (fusionnerPanneaux :
    un vrai panneau l'emporte sur une priorité « probable », « vitesse » remplacé par p.limites). Robot, mode « panneaux » : complète les parcours
    déjà rangés SANS changer leur tracé, depuis le cache OSM (scripts/panneaux_parcours.mjs lit les fonctions de assets/app.js, une seule règle) ;
    le mode complet le fait aussi. Parcours sans p.sig (créé par l'élève) : cherchés par le navigateur (chercherPanneaux). GPS (les deux) : gros
    panneaux sur tout le parcours (8 km devant s'il y en a plus de 150), petits (m = 1, limitations) aux environs, masqués de loin (.nav-loin).
    Les fonctions lues par le robot ne doivent pas dépendre du navigateur. L'aperçu gratuit ne reçoit pas les petits panneaux.
  - Honnêteté (règle 3) : « Ce ne sont pas les parcours de l'inspecteur » sur la page et dans le pack ; sources sur /methode/.
  - 25 décembre 2026 : 36 centres sur 39 en Île-de-France (≈ 3 parcours chacun, 30 à 120 Ko par centre). Sans adresse
    trouvable : Choisy-le-Roi (94, aucun lieu), Saint-Leu-la-Forêt (95, « Zone industrielle, parking à l'entrée du stade »).
    29 décembre 2026 (adresses cherchées par William avec Gemini, vérifiées par Claude) : Saint-Leu-la-Forêt part du stade municipal,
    170 boulevard André Brémont (acceslibre ; « 131 rue d'Ermont » de Gemini écarté, sans source), Le Havre de la rue Louis Blériot
    (adresse de l'aéroport dans l'AIP France, sans numéro). Fécamp : gymnase Tony Parker (rue Traversière) absent de la BAN, il faut un
    point. Choisy-le-Roi : Gemini disait « pas de centre B », FAUX, la DRIEAT le liste (« centre secondaire », sans adresse).
    Même jour : Carvin (point du Recensement des équipements sportifs, route de Meurchin), Tréguier (rue de Minihy, sans numéro),
    Landivisiau (8 Quillivant, Plougourvest ; ville « Landivisiau (Plougourvest) »), Parçay-Meslay (rue de l'Étain, où commence
    l'itinéraire de monparcourspermis.com, source non officielle ; La Coudrière absente de la BAN), Proville (rue des Aubépines :
    la mairie y situe l'Espace Saint-Exupéry ; ChatGPT avait d'abord cité une auto-école introuvable). Choisy-le-Roi : Sucy Conduites
    écrit « ce centre secondaire a fermé » (note du centre ; la DRIEAT le liste encore). Grand Est (lot de ChatGPT, sources
    vérifiées) : Bar-sur-Aube (rue du Jard ; la mairie écrit « place du Jard », l'annuaire « Jars » ; 1 parcours), Langres (point GPS
    de l'ibis budget, place Bel Air, page Accor ; pas les coordonnées de GoPermisBot), Bitche (rue du Général Stuhl, 4 parcours),
    Erstein (rue Jean-Georges Abry), Guebwiller (1 rue des Chanoines), Thann (13 avenue Robert Schuman). Sézanne : rue Aristide Briand
    (ccssom.fr) toujours refusée par le robot, raison inconnue. Pays de la Loire (lot de ChatGPT) : Machecoul (2 rue Galilée, site
    de la communauté de communes Sud Retz Atlantique), Bouguenais (point GPS du plan d'accès du campus de l'Université Gustave Eiffel,
    « entrée 200 m après le centre du permis »), Écouflant (rue d'Éventard, entrée du centre d'après my-angers.info 2016 ; préfecture 49
    du 15/07/2025 : « Rond point de gatignolle » ; départ approximatif). Ancenis : « 1 rue de la Providence » introuvable partout
    (ChatGPT ne citait que GoPermisBot et Beedriver). Centre-Val de Loire (lot de ChatGPT) : Margon (commune « Arcisses » : la commune
    nouvelle refusait le départ ; mairie d'Arcisses : halle au 1 rue de la Cloche), La Châtre (4 avenue André Malraux, acceslibre),
    Saint-Amand-Montrond (22 quai Pluviôse : arrêt de bus « Parc Montagnac - Sam Expo » de la ville + adresse de la halle sur les pages
    des salons), Buzançais (place de Verdun, 3 parcours ; « allée des Sports » de la mairie absente de la BAN). Parçay-Meslay : la
    préfecture 37 confirme « ZA La Coudrière II » (2020). Bourgogne-Franche-Comté (lot de ChatGPT) : Besançon Mallarmé (rue Stéphane
    Mallarmé, arrêté de la ville 2024), Baume-les-Dames (rue de l'Helvétie, à côté de la place Jean Ferrat d'après Montagnes du Jura ;
    4 parcours), Saint-Léger-des-Vignes (place du 11 Novembre, centre social Robert Billoué ; 1 parcours), Clamecy (6 rue des Granges,
    ville ; 3 parcours), Avallon (24 rue de Lyon, préfecture 89 ; 4 parcours). Nouvelle-Aquitaine (lot de ChatGPT) : 11 centres à
    5 parcours (gares de Chasseneuil, Confolens, Jonzac, Lesparre d'après SNCF / TER ; Surgères 18 rue du Lavoir ; Montpon avenue
    Georges Pompidou, seul Intermarché ; Hagetmau arènes ; Villeneuve-sur-Lot 54 rue de Coquard ; Oloron rue Jules Supervielle
    (acceslibre) ; Civray rue Victor Hugo (site de la ville relevé par ChatGPT, illisible pour Claude) ; Bellac 6 rue des Rochettes).
    Occitanie (lot de ChatGPT) : 6 centres à 5 parcours : Villeneuve-lès-Avignon (point GPS du marché, place Charles David,
    provenceguide.com ; place absente de la BAN), Marvejols (esplanade de l'Europe), Tarbes (boulevard du Président Kennedy,
    approximatif), Ille-sur-Têt (2 rue Danton, gare), Caussade (avenue du 8 Mai 1945 : la rue des Républicains espagnols, nommée
    en 2014 face à la gare, est absente de la BAN), Clermont-l'Hérault (point GPS de l'esplanade de la gare, Hérault Tourisme).
    Auvergne-Rhône-Alpes (lot 1 de ChatGPT) : Saint-Denis-lès-Bourg (Foirail de la Chambière, 200 rue de la Montbéliarde d'après
    l'office de tourisme ; « rue de la Charolaise » de l'annuaire absente de la BAN), Commentry (gare, 23 avenue Marx Dormoy), Murat
    (point GPS du parking de la gare, Hautes Terres Tourisme), Nyons (Maison de Pays, 128 promenade de la Digue). Montélimar lycée
    des Catalins : 6 allée Henri Dunant = ZA du Meyrol (même zone que le centre Meyrol), allée absente de la BAN, sans départ.
    ARA (lot 2 de ChatGPT, départs approximatifs) : Yssingeaux (270 avenue de la Guide, La Petite Auberge d'après bottin.fr ; 3 parcours),
    La Bourboule (avenue des États-Unis, ancienne gare d'après l'office de tourisme du Sancy), Puy-Guillaume (mairie, 1 place Jean Jaurès,
    banatic), Moûtiers (mairie, 8 place de l'Hôtel de Ville, banatic ; il existe aussi une place de l'Ancienne Mairie ; 2 parcours).
    PACA et Corse (lot de ChatGPT) : Barcelonnette (place Aimé Gassier ; « Aimée Grassier » = faute de l'annuaire), Briançon (point GPS
    de la gare, office de tourisme Serre Chevalier), Tarascon (casernes Kilmaine, boulevard Victor Hugo, approximatif), Fréjus (passage
    des Arènes), Vaison-la-Romaine (point GPS de l'Espace culturel, provenceguide), Cavaillon (15 avenue Pierre Grand, Bistrot du MIN),
    L'Île-Rousse (chemin du Fogata) : 5 parcours chacun ; Porto-Vecchio (DDT d'après Sirene, « Strittonu Munsuetus Alessandri » dans la
    BAN ; 2 parcours). Propriano (Vigna Majo) et Corte (avenue du 9 Septembre) : départ trouvé mais aucune boucle de 30 min dans 4 km
    (relief) ; champ facultatif rayon (mètres) d'un centre : rues téléchargées et étapes cherchées plus loin (ECHELLE = rayon / 4 km
    dans parcours_calcul.py ; le cache OSM garde son rayon) ; à 8 km : Propriano 4 parcours, Corte 3 ; puis Saint-Léger-des-Vignes
    (1 -> 5), Bar-sur-Aube (1 -> 5), Moûtiers (2 -> 5), départs inchangés, plus long trajet sans consigne 5,5 à 6,7 km.
    30 décembre 2026 : rayon 8 km sur les 53 centres qui avaient moins de 5 parcours (robot : moins de 10 min) -> tous à 5, aucune baisse.
    Bilan : 673 centres, 668 à 5 parcours, 3 355 parcours. Restent sous 5 malgré 8 km : Propriano (4), Kourou (4), Corte (3),
    Bandraboua (3) ; Dzaoudzi (1, petite île, laissé à 4 km).
    Même jour, midi : boucles « libres » ajoutées en tout dernier recours dans chercher_parcours (3 à 7 carrefours tirés partout dans
    le secteur, tirage fixe, REPRISE_MAX 35 % de rues reprises dans la même boucle, recouvrement de 60 % compté d'abord sans, puis
    avec le sens) : Dzaoudzi 1 -> 5, Corte 3 -> 5, Propriano et Kourou 4 -> 5. Seul Bandraboua reste à 3.
    Bilan : 673 centres, 672 à 5 parcours, 3363 parcours.
    Lot des 28 sans départ (ChatGPT, sources vérifiées) : 9 à 5 parcours : Prouvy (avenue Marc Lefrancq, guide des exploitants de la
    préfecture du Nord), Montbrison (8 avenue Louis Lépine, e-annuaire de la ville), Decazeville (piscine, avenue Léon Blum), Argelès
    (mairie, allée Ferdinand Buisson), La Teste-de-Buch (Cabane à Pinpin, 4 avenue Ovide Rousset), Saint-Pierre-d'Irube (parc des sports
    d'Etcherouty), Saint-Chély-d'Apcher (Atlantie), Réalmont (chemin de la Prade), Arbouans (route du Redon). 
    29 décembre 2026 (après-midi) : 3 de plus à 5 parcours, départs approximatifs : Bastia (point de la Pharmacie du Polygone, PagesJaunes ;
    Le Polygone = « Ctre ccial Montesoro » dans Sirene), Hasparren (place Verdun, marché du samedi d'après la mairie et l'office de
    tourisme ; rien ne prouve que c'est le « marché couvert »), Fécamp (point du stade du parc Ramponneau, Recensement des équipements sportifs).
    Même après-midi, lot des 16 (ChatGPT n'avait rien de sûr ; positions trouvées par Claude dans des pages publiques, départs souvent
    approximatifs, source dans precision / point) : 14 centres de plus à 5 parcours. Montélimar lycée des Catalins (entreprise du Meyrol,
    allée Henri Dunant, hosmoz.fr), Pouilly (« Aux Ormes », site de la mairie), Belleville (rue des Remparts, où déborde le marché), Eauze
    (halle Belle-Marie, OSM), Sète (l'avenue de la Bordelaise est à FRONTIGNAN, n° 10), Forbach (foyer du Creutzberg, OSM), La Guerche-sur-
    l'Aubois (parking du canal face à la mairie, park4night), Ploërmel (ZI de Camagnon, OSM), Sézanne (Maison des Sports, toutendroit.com),
    Vervins (magasin Croc'Affaires, 22 rue d'Hirson ; rayon 8 km : 3 -> 5), Ancenis (ALLÉE de la Providence, ancienne sous-préfecture),
    Beaucaire (avenue des Arènes), Limoges Beaubreuil (rue d'Anguernaud, même départ que Le Palais-sur-Vienne), Liévin (stade
    Lelong-Voisin, rue Raymond Poincaré ; pas à Éleu-dit-Leauwette). Méthode qui marche : chercher le lieu + « latitude longitude »
    (PagesJaunes, mapcarta = OSM, demarchesadministratives.fr, alentoor), jamais GoPermisBot.
    Toujours sans départ (2) : Bourg-Madame (place du Foirail, route de Perpignan : aucune position publiée) et Choisy-le-Roi (sans
    adresse, sans doute fermé : Sucy Conduites le dit, et l'annuaire recopié par Beedriver ne liste que 3 centres B dans le 94).
    29 décembre 2026 (demande de William) : OUTRE-MER ajouté, 19 centres B (971 : 3, 972 : 5, 973 : 3, 974 : 4, 976 : 4), annuaire des centres
    de RdvPermis recopié par Beedriver. Approximatifs : La Trinité (place Joyeuse), Saint-Benoît (rue Chay Pak Ting), Dzaoudzi (rue du Four à
    Chaux ; petite île, 1 parcours), Bandraboua (mairie, faute de position pour la place Pahouéni), Dembéni (Tsararano). Rayon 8 km :
    Rivière-Salée, Kourou, Chirongui, Bandraboua, Dembéni. « œ » lu « oe » par le robot (plat, slug) et la recherche (norm d'app.js) : Schœlcher.
    Pas ajoutés : 975, 977, 978. GPS et fond de carte IGN pas essayés sur place.
    Massy (91) ajouté le soir même (demande de William) : « centre commercial X% » (annuaire des centres de RdvPermis) et
    « voie de Briis » (adresse de ce centre commercial dans Sirene, Insee), champ precision de data/centres_examen.json.
    Ajouter le lieu exact dans data/centres_examen.json SEULEMENT depuis une source officielle, puis relancer le robot sur ce
    département. 26 décembre 2026 : Normandie ajoutée (41 centres, robot lancé avec departements 14,27,50,61,76 ; 39 avec parcours,
    76 centres en tout avec l'Île-de-France). Sans départ trouvable : Fécamp (« rue Traversière » absente de la Base Adresse
    Nationale) et Le Havre (« parking de l'aéroport », Octeville-sur-Mer) ; Flers part de la rue de la Gare (« place de la Gare »
    absente de la BAN). Le robot
    cherche aussi un lieu-dit numéroté (« 2 le Haut Dick ») comme une adresse, et la « sente » comme une voie. Champs facultatifs
    d'un centre : commune + cp (commune et code postal exacts de la source : le départ trouvé ailleurs est refusé, ex. Vernon =
    Saint-Marcel 27950, Yvetot = Auzebosc), recherche (requêtes de secours [« address » | « poi », texte] tirées d'une source
    officielle, ex. Elbeuf : place Aristide Briand de la liste DDTM 2023). Un centre devenu introuvable est retiré de la liste et
    de Supabase (son ancien départ pouvait être faux). TOUJOURS relire « départ trouvé » dans le Summary : c'est ainsi qu'on a vu
    Vernon et Yvetot partir de la mauvaise commune. La liste DRIEAT (avril 2024) n'a pas été remise à jour depuis ; sa page « Paris »
    (9 centres, confirmée par la capture de William) est rangée sous 75. Un identifiant qui n'existe plus dans
    data/centres_examen.json (centre déplacé : 93-noisy-le-grand -> 75-noisy-le-grand) est retiré de la liste et de Supabase par le
    robot (ligne 🧹 du Summary). Orne : page officielle retrouvée (nouvelle adresse du site de la préfecture, mise à jour du
    4 avril 2023), mêmes 7 centres. Seine-Maritime : liste DDTM du 21 février 2023 (capture de William) ; Yvetot = 35 rue du Couvent,
    Auzebosc ; Fécamp et Le Havre : même texte que l'annuaire, toujours sans départ trouvable. Durées estimées parfois au-dessus de 30 min en ville dense (Nanterre,
    Noisy-le-Grand) : affichées « environ ».
    26 décembre 2026 : Bretagne (40 centres, robot lancé avec departements 22,29,35,56). Le robot refuse maintenant un résultat
    de la Base Adresse Nationale dont le nom de rue ne ressemble pas à celui demandé (« 1 rond-point de Bréhuel » donnait
    « 1 rond-point de Kerguesten » à Douarnenez ; fonction meme_rue, une faute permise : « Penherr » = « Penher ») ; s'il ne
    trouve aucune boucle depuis le point le plus proche de l'adresse, il essaie des carrefours voisins à moins de
    500 m (« départ décalé de N m » dans le Summary). Input « centres » du robot (ex. 29-brest,35-redon) : relancer seulement
    ces centres. Tréguier (22, « salle des fêtes ») reste sans parcours : seuls des annuaires non officiels donnent la rue
    (rue de Minihy). Une requête sans nom de rue (« avenue Béthune ») n'est plus envoyée : la commune ajoutée à la fin de la
    requête est retirée avant de comparer les noms (nom_de_rue). Un lieu nommé (poi) doit aussi partager un mot avec la
    requête, hors noms de communes (« Pont de Petite Synthe » refusé pour la mairie de Petite-Synthe), et le Summary donne sa
    commune. Hauts-de-France lancés le même jour (02,59,60 puis 62,80). Sans départ sûr (aucune source officielle ne donne la
    rue) : Vervins (ZI de la Briqueterie), Prouvy (centre routier, Sirene sans rue), Proville (complexe Saint-Exupéry),
    Dunkerque : rue de la Concorde (fiche Google Maps « Parking Mairie de Petite-Synthe », capture de William). Avesnes-sur-Helpe : « 563 route d'Avesnes » absent de la BAN ;
    départ = 1 plateau Chémerault, fiche Google Maps du centre à côté de la maison de l'État (capture de William).
    Champ facultatif point { lat, lon, source } : position de secours quand la BAN ne trouve rien (Bruay-la-Buissière :
    « place Henri Bodelot », code plus FHG5+G2 de la fiche Google Maps envoyée par William, décodé = 50.476312, 2.557562).
    Le dernier mot du nom de rue demandé (le nom principal) doit se retrouver dans la réponse : « place Henri Bodelot » avait donné
    « place Henri Cadot » (la mairie) avec le seul prénom en commun. Refusés aussi : un résultat « commune » (le centre-ville) et
    un lieu nommé dont le nom n'est que la commune (« SAM Expo » avait donné « Saint-Amand-Montrond »). Une boucle de moins de
    8 min n'est pas gardée (DUREE_PLANCHER de parcours_calcul.py ; Salbris en avait une de 4 min), ni une de plus de 45 min
    (DUREE_PLAFOND ; Toulouse Lalande en avait une de 59 min).
    Lieu nommé : un mot propre demandé (« Intermarché ») doit se retrouver, un mot courant (GENERIQUES_POI : parking, salle,
    gare…) ne suffit pas (Montpon était parti d'un « Parking » quelconque). Champ facultatif eviter (liste de mots) : départ refusé
    s'il les contient (La Teste-de-Buch : « 9 rue du Maréchal Leclerc » de Cazaux, à 12 km, au lieu de l'allée près du port).
    Publication du robot (26 décembre 2026, après une liste écrasée) : checkout de main à jour (ref: main, pas le commit du
    moment de la demande) ; si le push échoue, reset sur origin/main puis --appliquer /tmp/parcours_changements.json (seuls
    les centres ajoutés ou retirés par CE lancement sont rejoués), build_site.py, push. Grand Est lancé en deux lots
    (08,10,51,52,54,55 puis 57,67,68,88) : la liste du 1er lot, écrasée par le 2e, a été remise depuis le Summary.

- **Moniteurs indépendants payants** (11 décembre 2026, choix de William : pas de commission déclarée par le moniteur,
  invérifiable) :
  - **Créno Pro moniteur** (`prix_creno_pro_moniteur`, 9,99 €/mois, prix proposé par Claude et accepté) : CACHÉ tant que
    `lienCrenoProMoniteur` (config.js) est vide (attribut data-si-config, initSiConfig d'app.js) ; lien rempli le 28 décembre 2026 (buy.stripe.com/14AbJ0…, compte
    Stripe « Créno »), donc visible. Encadré « Gratuit, ou Créno Pro
    pour passer devant » + choix de formule dans « Créer ma vitrine » (pros_proposes.formule) -> paiement Stripe
    client_reference_id=pro-moniteur-<id>. Après paiement et vérification, William met "formule": "partenaire" (et "deps" :
    3 départements au plus) dans data/pros.json : vitrine en premier, bord jaune, « Partenaire », MENTION_MONITEURS sous la liste.
    Le badge « Vérifié » ne s'achète pas. Vitrine non vérifiable = abonnement arrêté et remboursé (CGV).
  - **Payer au contact** : ÉTEINT (site.json `paiement_au_contact: false`), prêt à allumer. Allumé : chaque réponse d'un
    moniteur à une demande d'élève coûte 1 crédit (`prix_contact_centimes`, 200 = 2 €) ; la fonction pros refuse (402) sans
    crédit et marque reponses_demandes.credit. Crédits achetés avec `lienContactsMoniteur` (paiement unique, montant libre :
    crédits = montant / prix, référence contacts-<id du compte>, retour Stripe /compte/?contacts={CHECKOUT_SESSION_ID}#contacts),
    vérifiés par l'action `contacts` de la fonction compte -> table achats_contacts. Section « Mes crédits de contact » du
    compte (moniteurs), textes de /pro/, /pro/demandes/, CGV et Confidentialité : affichés seulement quand c'est allumé.
    Pour allumer : site.json true, build_site.py, push (data/pros-reglages.json change), et remplir lienContactsMoniteur.
  - Tableau de bord : ventes pro-moniteur- et contacts-, moniteurs dans « Loueurs et moniteurs » (Appeler = colonne
    « Téléphone et itinéraire », data-clic moniteur-<nom>-<dép>-carte), rapport possible pour un moniteur.
  - **Avis des élèves, de 1 à 5 étoiles** (28 décembre 2026, demande de William : « les élèves notent si c'est un bon ou un
    mauvais moniteur » ; un moniteur qui débute peut payer Créno Pro pour être mis en avant). Règles des avis en ligne (articles
    L. 111-7-2 et D. 111-16 à D. 111-19 du code de la consommation) : rubrique /methode/#avis, mentions à côté des avis.
    - Déposer : /moniteurs/noter/?m=<id> (templates/moniteurs-noter.html, noindex, initNoter d'app.js), formulaire data-compte="eleve"
      (compte ÉLÈVE obligatoire, les pros ne notent pas) : moniteur, étoiles (vrais boutons radio), type de cours (PRESTATIONS),
      mois du cours (moins de 2 ans), commentaire facultatif (800), prénom affiché facultatif (« Un élève »), attestation sur
      l'honneur (cours pris, aucun lien). Fonction compte, action avis : un avis par compte et par moniteur (le renvoyer le remplace
      et le remet en contrôle, modifie_le), 5 par jour, le moniteur ne peut pas se noter, e-mail à William. contact_creno = ce
      moniteur a répondu à une demande de cet élève sur Créno (reponses_demandes.user_id du compte du moniteur) -> mention
      « mis en relation par Créno ». Actions mes_avis, avis_supprimer (compte élève, section #avis), avis_recus et avis_reponse
      (compte du moniteur, section #avis-recus : il répond aux avis publiés ; réponse publiée telle quelle, William peut la retirer).
    - Contrôle : tableau de bord « Avis des élèves sur les moniteurs » (fonction stats, action avis) : Publier, Refuser ou Retirer
      avec un motif (liste MOTIFS_AVIS) envoyé à l'auteur par e-mail (Resend) et visible dans son compte, Retirer la réponse.
      Les avis négatifs sont publiés comme les autres. Aucune contrepartie pour un avis.
    - Affichage (vitrine_html / avis_html de build_site.py) : étoiles au dixième (CSS --note), moyenne, nombre d'avis, « Lire les
      avis » (du plus récent au plus ancien, date de publication, de modification, mois du cours, réponse du moniteur),
      « Nouveau sur Créno » sans avis, lien « Donne ton avis » en bas. Pas de données structurées de note (règle de toujours).
    - Ordre des vitrines : partenaires Créno Pro d'abord (« Partenaire »), puis moyenne ajustée score_avis (3 avis à la moyenne de
      tous les moniteurs ajoutés aux vrais : un débutant est au milieu), puis le nom. Texte sous chaque liste (mention_moniteurs).
      Créno Pro ne change jamais la note ni les avis.
    - pros.json : champ id (sinon prénom-initiale-département, à ne plus changer) et proposition (numéro de sa demande de vitrine,
      pros_proposes) qui relie la vitrine à son compte pro. Avis publiés repris chaque jour (mise-a-jour-prix.yml -> sync_prix.py).

## Comptes (/compte/, icône en haut à droite)

- Supabase Auth (e-mail + mot de passe), appelé en REST depuis app.js (pas de bibliothèque, règle 5).
  Session dans localStorage (`creno-session`), jeton renouvelé tout seul. Le jeton part dans le corps
  `{ jeton }` des fonctions serveur, qui vérifient la personne avec /auth/v1/user.
- Deux types choisis à l'inscription (user_metadata) : élève, ou pro (auto-école, moniteur, loueur).
  Table profils (prénom, téléphone, département : facultatifs).
- Compte obligatoire (formulaires `data-compte` : encadré « Se connecter / Créer un compte » sinon,
  retour à la page grâce à `?suite=`) : achat du pack, alertes (recevoir), demande aux pros. Compte **pro**
  obligatoire : tarifs, proposer ses services, inscrire une agence, Créno Pro, répondre aux demandes.
  Sans compte : classement, contacter une auto-école, signaler des places, déclarer un prix, Nous contacter.
- Tout ce qui est privé est rattaché à user_id, jamais à une adresse e-mail seule (les e-mails ne sont
  pas confirmés tant qu'il n'y a pas de SMTP : mailer_autoconfirm).
- Pack : client_reference_id = pack-<id du compte> ; la fonction pack note l'achat dans achats_pack ;
  le compte le retrouve (sinon il cherche chez Stripe) et redonne un lien de 1 h (ou par e-mail, 7 jours).
- Élève : pack, alertes (bouton « Arrêter » = le lien de désabonnement des e-mails, /alertes/desabonner/?t=…, renvoyé
  par moi seulement au titulaire du compte) + places signalées 30 jours dans le département, demandes avec les réponses des
  pros (et « fermer ma demande »). Messagerie dans le site depuis le 28 décembre 2026 (voir « Annonces et messagerie ») :
  « Lui répondre sur Créno » sous chaque réponse ; le contact du pro n'y est que s'il l'a donné.
- Pro : relie son établissement (liens_pros, 5 au plus). William vérifie (« Comptes pros à vérifier »,
  bouton Valider) avant que le pro voie son rang (data/rangs), son badge, ses chiffres (stats_pro),
  son lien de rapport, ses réponses envoyées et son statut Créno Pro (partenaires.json / loueurs.json).
- 1er janvier 2027 (demandes de William) : « Mes alertes » ne montre plus les départements arrêtés ; logo Créno en haut de tous les
  e-mails (avecLogo dans les fonctions alertes, compte, pros, stats ; image assets/icone-creno-180.png : ne pas la supprimer), et e-mails de
  connexion de Supabase en français avec le logo (étape 5 de brancher-supabase.yml). Le rond « C » à côté de l'expéditeur dans Gmail ne se
  change pas depuis l'e-mail (BIMI + certificat payant).
- Supprimer son compte efface tout de suite le compte, le profil, les liens, ses demandes et ses alertes.

## Moniteurs (/moniteurs/) et espace pros (/pro/)

- **« Annonces » n'est plus un onglet** (28 décembre 2026 au soir, choix de William : il poussait « Nous contacter » hors de l'écran) :
  bouton jaune « + Publier une annonce » en haut à droite (.annonce-btn, « + Annonce » sous 720 px), vers /annonces/ ; il reste dans la
  liste des trois barres du téléphone (nav-tel). En-tête sur deux lignes à toutes les tailles.
- Menu du haut (NAV) : Auto-écoles, Le code, Candidat libre, Alertes places, Le pack, Espace pros, Nous contacter,
  puis l'icône du compte (petit bonhomme, à droite ; pastille jaune quand on est connecté ; sans le texte « Compte » depuis le
  11 décembre 2026, pour que l'en-tête tienne sur une ligne). Depuis le 28 décembre 2026 (onglet Annonces ajouté), le menu passe sur
  sa propre ligne sous 1 160 px (avant : 1 080 px). Enveloppe « Mes messages » à gauche de l'icône du compte, toujours visible,
  avec la pastille jaune du nombre de messages non lus (initMessagesBtn, action non_lus, gardé 60 s dans sessionStorage).
  Sur téléphone (720 px et moins) : bouton à trois barres à gauche du logo qui ouvre les onglets en liste
  (initMenu dans app.js ; sans JavaScript, les onglets restent affichés comme avant).
- /pro/ : trois onglets (auto-écoles : présentation, « Donner mes tarifs », « Trouver mon badge » ;
  moniteurs indépendants : voir plus bas ; loueurs : inscription gratuite et Créno Pro).
  L'onglet auto-écoles contient aussi la section #creno-pro (explication + formulaire).
  « Pourquoi faire confiance à Créno » est au-dessus des onglets. Sans JavaScript, les trois parties restent l'une sous l'autre.
  Un lien vers /pro/#badge, #tarifs, #proposer, #inscrire-agence... ouvre le bon onglet.
- /contact/ : « Nous écrire » pour tout le monde (élève, parent, auto-école, moniteur, loueur, autre),
  nom facultatif -> table contacts_pros via la fonction pros, e-mail à William, « Messages reçus » dans
  le tableau de bord.

- **Interdit** : faire payer un moniteur ou un pro pour accompagner un candidat libre le jour
  de l'examen (la préfecture le refuse), ou donner des cours payants hors d'une auto-école agréée
  (délit). Le jour J, l'accompagnateur est un proche bénévole : permis B depuis 5 ans, pas
  d'annulation ni d'invalidation depuis 5 ans, signature de la charte.
- Ce qu'on propose : un annuaire d'auto-écoles et de moniteurs rattachés à une auto-école agréée
  pour un **examen blanc**, des heures à l'unité, ou la **présentation à l'examen par une
  auto-école** (avec sa voiture). Demande d'élève -> table demandes_pros (consentement obligatoire).
- Un pro n'entre dans data/pros.json qu'après vérification de son agrément.
- **Onglet « Moniteurs indépendants » de /pro/** (11 décembre 2026, choix de William, inspiré de GoPermisBot) : pour les
  enseignants à leur compte, pas les moniteurs salariés d'auto-école (onglet Auto-écoles). Avantages, exemple de vitrine
  (VITRINE_EXEMPLE de build_site.py, marqué « Exemple », règle 3), « Ce que la loi demande », connexion et inscription dans la
  page (data-compte-inline : connexionIntegree d'app.js, compte pro « moniteur »), formulaire « Créer ma vitrine » ->
  pros_proposes (diplôme, autorisation d'enseigner non affichée, auto-école de rattachement, secteur, prix_heure, prix_bilan,
  voiture, boîte, offres, téléphone, e-mail, présentation, cases engagement + publication obligatoires, refusées sinon par la
  fonction pros). William vérifie puis recopie dans data/pros.json : vitrine (vitrine_html) sur /moniteurs/ et sur les pages
  de son département et de ses villes (moniteurs_section), boutons Appeler / Écrire comptés (moniteur-<nom>-<dép>-appel).
  Repris de GoPermisBot : la vitrine, les avantages, l'espace de connexion. PAS repris : « Agréé RDVPermis » (ce statut
  n'existe pas : badge « Vérifié par Créno »), les forfaits d'accompagnement payant des candidats libres le jour de l'examen
  (guide RdvPermis : l'accompagnateur n'est pas un professionnel ; règle 8), la facturation par Créno, la connexion
  Google / Apple / Facebook (à faire plus tard si William crée les applications de connexion), et tout robot sur RdvPermis (règle 1).
- Espace pros : présence, tarifs, réponses aux demandes et inscription des loueurs gratuits ; Créno Pro
  (19,99 €/mois) en option ; badges gratuits pour le top 10 de chaque département (lien retour vers
  Créno = référencement).
- Loueurs partenaires : `code_promo` et `lien_reservation` dans data/loueurs.json, clics comptés
  (table clics) pour prouver le trafic envoyé avant de demander une commission.
- Statistiques de visite : Vercel Web Analytics (sans cookie), à activer dans le projet Vercel.

## Annonces et messagerie (28 décembre 2026, demande de William : « l'endroit des demandes des élèves est caché ; l'élève indique son
## prix et l'auto-école d'accord accepte ; les pros font leurs offres ; un endroit pour discuter à travers Créno »)

- « Mes messages » (/messages/) est une page À PART, sans sous-onglet (28 décembre 2026 au soir, choix de William) : on y entre par
  l'enveloppe, visible même sans compte (la page propose alors de se connecter ou de créer un compte). Publier, écrire et recevoir :
  compte obligatoire (vérifié aussi par les fonctions). Les annonces n'ont plus que 2 sous-onglets.
- Page « Annonces », 2 sous-onglets (ONGLETS_ANNONCES / onglets_annonces de build_site.py, style .code-onglets) :
  « Offres des pros » = /annonces/ (templates/annonces.html), « Demandes des élèves » = /annonces/demandes/ (templates/annonces-demandes.html,
  qui remplace /pro/demandes/ : cette adresse renvoie vers la nouvelle, les e-mails déjà envoyés y mènent ; le formulaire de l'élève
  a quitté /moniteurs/#demande, qui renvoie vers /annonces/demandes/#publier), et à part « Mes messages » = /messages/ (noindex, hors sitemap).
- « Pas de date d'examen ? » (28 décembre 2026, choix de William) : retiré de la page du pack, qui ne montre plus que les 2 formules ;
  encadré en haut de /annonces/ -> /annonces/demandes/#presentation-examen (besoin déjà choisi, gardé après la connexion : initGates).
- Demande de l'élève À SON PRIX : budget obligatoire (1 à 5 000 €), heures, quand (vite, 1-mois, 1-3-mois, 3-mois-plus, date), boîte,
  précisions ; aide « une heure coûte en moyenne N € » calculée depuis data/tarifs.json (5 prix au moins, sinon pas de phrase).
  Le pro répond (fonction pros, repondre) : « J'accepte son prix » (accepte) ou « Je propose un autre prix » (prix), message, contact
  FACULTATIF. Ça ouvre une conversation dans la messagerie (une par paire élève / pro, unique(eleve_id, pro_id)) avec le message du pro
  et un contexte (« Réponse à ta demande : X accepte ton prix de 300 € »), et un e-mail à l'élève avec « Lui répondre sur Créno ».
- Offres des pros (fonction pros : offres, offre_publier, offre_retirer, mes_offres) : SEULEMENT un compte pro dont l'établissement est
  vérifié par William (liens_pros statut verifie) ; publiée tout de suite, sous le nom vérifié, e-mail à William ; types : présentation à
  l'examen (auto-école seulement : c'est elle qui a les places), heures, examen blanc (auto-école, moniteur), location, bon plan location
  (loueurs, 31 jours au plus ; autres offres 90 jours) ; prix + unité (forfait, heure, jour) ; 10 offres en ligne au plus par compte.
  Liste publique de la plus récente à la plus ancienne (personne ne paie pour passer devant : écrit sur la page et dans les CGV #annonces).
  « Ça m'intéresse : écrire au pro » : compte ÉLÈVE, action contacter de la fonction compte -> conversation. « Mes offres » dans le compte
  pro (Retirer). Tableau de bord : « Annonces et messagerie » (Retirer une offre, Bloquer une conversation signalée ; fonction stats,
  action annonce_admin).
- Messagerie (fonction compte : conversations, conversation { id, apres }, ecrire, contacter, non_lus, bloquer, signaler) : seuls les
  deux comptes lisent ; le pro voit le prénom de l'élève s'il l'a mis (sinon « Un élève »), jamais son e-mail ; e-mail à l'autre au 1er
  message non lu seulement ; 30 messages par 10 minutes au plus ; Bloquer (l'autre ne peut plus écrire, Débloquer possible) ; Signaler
  (e-mail à William avec les 15 derniers messages). Page /messages/ : liste + fil, nouveaux messages toutes les 10 s quand le fil est
  ouvert, liste toutes les 30 s, Ctrl/Cmd + Entrée envoie ; sur téléphone, la liste OU le fil (bouton « ← Conversations »).
  Suppression : conversations 12 mois après le dernier message et offres 6 mois après leur fin (tâche du jour de la fonction alertes),
  tout de suite avec un des deux comptes (clés étrangères on delete cascade). Confidentialité #messages, CGV #annonces.
- Créno ne prend aucune commission et ne gère aucun paiement dans les annonces (le contrat est entre l'élève et le pro). Règle 8 rappelée
  dans le formulaire des offres, la page et chaque conversation.

## Demandes d'élèves (historique : /moniteurs/#demande -> /pro/demandes/, déplacées dans les annonces le 28 décembre 2026)

- L'élève publie son besoin (examen blanc, présentation à l'examen, heures, location de voiture), son
  département, sa ville, ses disponibilités, son e-mail (obligatoire) et son téléphone (facultatif,
  partagé seulement s'il coche la case). La demande apparaît sur /pro/demandes/ SANS nom ni contact.
- Un pro clique « Répondre à cet élève » : auto-école choisie dans la liste officielle (vérifiée par la
  fonction dans data/departements/<dép>.json du site), moniteur (avec son auto-école de rattachement)
  ou loueur référencé (data/loueurs.json). Son message et son contact partent à l'élève par e-mail.
- 3 réponses au plus par demande, une par pro (pro_ref ae-<agrément> ou loueur-<nom>), demande ouverte
  30 jours, l'élève peut la fermer. William reçoit un e-mail à chaque demande et à chaque réponse.
- Chaque réponse est comptée dans reponses_demandes : tableau de bord (liste des réponses, « N élèves
  contactés via les demandes » par pro) et rapport du pro (« N élèves contactés grâce aux demandes »).
- Limites anti-abus : table limites (empreinte du jour) ; 3 demandes par heure, 30 réponses par jour,
  6 formulaires par heure et par appareil.
- Piège à robots (11 novembre 2026, après un spam sur Nous contacter) : app.js pose dans chaque formulaire
  public un champ invisible sans nom (data-piege) et envoie _hp (son contenu) et _t (ms passées sur la page).
  Les fonctions pros (formulaires, demandes) et alertes (signaler) ignorent en silence l'envoi si _hp est rempli
  ou si _t < 2000 (réponse « ok », rien d'enregistré, pas d'e-mail). Déclaration de prix : bloquée côté site.

## Loueurs : inscription gratuite, Créno Pro en option

- Inscription gratuite (formulaire « Inscrire mon agence », /pro/#inscrire-agence -> loueurs_proposes).
  William vérifie l'agence, puis l'ajoute dans data/loueurs.json avec "formule": "gratuit".
- Créno Pro (19,99 € par mois) remplace l'ancien Partenaire à 20 € : radio « Créno Pro » du même formulaire,
  paiement Stripe (lienCrenoPro), puis "formule": "partenaire" (en premier, mention « Partenaire »,
  bouton Réserver, code Créno). L'ancien Référencement à 10 € n'existe plus.
- Rémunération visée ensuite : commission par client envoyé (code promo / « je viens de Créno »).
- Mention obligatoire sous chaque liste de loueurs (MENTION_LOUEURS) : l'inscription est gratuite,
  les partenaires paient pour être mis en avant (transparence des plateformes).

## Contacter une auto-école depuis le classement

- Toucher une auto-école ouvre son volet « Contacter » (fonction panneau_contact de build_site.py) :
  « Téléphone et itinéraire » (fiche Google Maps, car la source n'a pas de téléphone), son site web
  (avec utm_source=creno pour que l'auto-école voie que la visite vient de Créno), « Leur écrire »
  (e-mail prérempli « trouvé sur Créno »), un message tout prêt à copier qui demande forfait,
  heures comprises et prix de l'heure, « dis que tu viens de Créno », et un lien pour déclarer son prix.
- Ouvrir le volet (ae-<agrément>-ouvert) et chaque bouton (-carte / -site / -email / -message) sont comptés
  par la fonction `stats` : une personne compte une fois par jour et par bouton (empreinte sha256 du jour,
  de l'IP, du navigateur et de CRENO_SEL ; IP jamais gardée), robots ignorés, 80 clics par jour et par
  appareil au plus. Le site ne peut plus écrire directement dans la table clics : personne ne peut
  gonfler les chiffres. L'ouverture automatique par un lien #ae-... n'est pas comptée.
- Loueurs : mêmes boutons (Réserver ou Voir le site, Téléphone et itinéraire, message tout prêt,
  « dis que tu viens de Créno » ou leur code promo), comptés en loueur-<nom>-<bouton>.
- **Tableau de bord** /admin/ (code ADMIN_CODE), période 7 jours / 30 jours / depuis le début :
  l'essentiel (élèves envoyés, fiches ouvertes, taux de contact, ventes, demandes, abonnés aux alertes),
  total de chaque bouton, courbe des élèves envoyés jour par jour (30 jours, couleur --chart validée
  clair/sombre, détail au toucher, tableau des chiffres), tableau des auto-écoles avec un compteur par
  bouton (fiches ouvertes, Téléphone et itinéraire, site, e-mail, message copié, élèves envoyés, tri,
  recherche, lien du rapport), loueurs, départements d'où viennent les élèves, ventes lues chez Stripe
  (sessions Checkout dont la référence commence par pack-, pro-ae-, pro-loueur- ; clé restreinte en
  lecture), Créno Pro affichés (data/partenaires.json + loueurs partenaires), alertes, demandes, à traiter.
  Les visites sont dans Vercel Analytics.
- **Rapport d'un pro** /rapport/?p=<pro>&d=<dép.>&k=<clé> : la clé est un hachage de CRENO_SEL et du pro,
  donc un pro ne voit que ses chiffres. Toujours dire « ont cliqué pour vous contacter », jamais
  « se sont inscrits » : on mesure des clics, pas des inscriptions. Rapport au vouvoiement (adressé à un pro).
- Espace pros : compteur public du total des contacts, affiché seulement à partir de 50.
- Badge du top 10 (badges/<agrément>.svg) : textes mesurés avec les largeurs d'Arial (ARIAL_W) pour ne
  jamais dépasser ; nom sur deux lignes s'il est long ; mois du classement écrit dessus. Le code à coller
  se masque tout seul si l'auto-école sort du top 10 (onerror). Bouton « Télécharger l'image » (PNG).
- Rémunération visée : commission d'apporteur d'affaires (contrat écrit avec chaque pro), par élève
  inscrit ou par location, prouvée par le code Créno ou « je viens de Créno ».
- Un code promo d'auto-école partenaire (`code_promo`, `reduction`) s'affiche dans le volet s'il existe.

## Référencement (Google)

- Chaque page a un titre, une description, une URL canonique, des balises Open Graph,
  un fil d'Ariane et des données structurées (BreadcrumbList, ItemList de DrivingSchool).
  Ne jamais ajouter de note (aggregateRating) : nos indices ne sont pas des avis clients.
- Hébergement : Vercel, déploiement automatique à chaque push sur main. Domaine depuis le 6 novembre 2026 :
  crénopermis.fr (écrit https://www.xn--crnopermis-c7a.fr dans site.json), acheté chez OVH, DNS chez OVH
  (A + CNAME www vers Vercel), version sans www redirigée vers www. Propriété « Domaine » dans Search Console.
  https://creno-tan.vercel.app marche toujours (les anciens liens Stripe y redirigeaient ; ceux du 2 décembre 2026
  doivent rediriger vers https://www.xn--crnopermis-c7a.fr/pack-candidat-libre/acces/?session_id={CHECKOUT_SESSION_ID}). Les fonctions Supabase
  prennent SITE_URL dans site.json (étape 3 du robot « Brancher Supabase »).
  Accueil : données structurées WebSite (name « Créno », alternateName) et Organization (logo) pour le nom du site dans Google.
  Prévu : acheter crenopermis.fr sans accent, en faire l'adresse principale (site.json + Vercel + Search Console).
- sitemap.xml et robots.txt utilisent `adresse_du_site` de site.json : à changer si le site
  déménage (domaine perso, Vercel...), puis relancer build_site.py.
- Google Search Console : coller le code de vérification dans `google_site_verification`
  de site.json, relancer build_site.py, pousser, puis envoyer sitemap.xml dans la console.

## Règles à ne jamais casser

1. **Aucune automatisation sur RdvPermis** : pas de robot, pas de surveillance automatique,
   pas de réservation à la place du candidat, pas de revente de places. Les places sont
   nominatives et l'administration lutte contre les bots. On aide uniquement avec de
   l'information, des conseils et des alertes partagées par les candidats eux-mêmes.
2. **Le classement ne s'achète pas.** Une auto-école Créno Pro (data/partenaires.json) est marquée
   `"partenaire": true`, apparaît dans l'encadré séparé « Mises en avant » et le site affiche
   « Partenaire payant », sans changer son indice ni son rang.
   La méthode de classement reste publique (obligation de transparence des sites qui classent).
3. **Données honnêtes** : toute donnée d'exemple est marquée comme telle. Ne jamais présenter
   des chiffres inventés comme réels. Citer la source des taux.
4. **Location de voitures double commande entre particuliers** : ne pas la lancer sans
   partenaire d'assurance. La plupart des assureurs excluent la location directe entre
   particuliers, et le sujet est surveillé (question à l'Assemblée nationale sur un agrément
   préfectoral). Commencer par référencer les loueurs professionnels.
5. Pas de nouvelle dépendance ou de framework sans raison forte : le site doit rester
   hébergeable gratuitement (GitHub Pages, Vercel, Netlify).
6. Qualité minimale : lisible sur téléphone (390 px), pas de défilement horizontal,
   thème clair et sombre, focus clavier visible, `prefers-reduced-motion` respecté.
7. Données personnelles : on ne demande pas de nom pour les déclarations (ni de compte). Toute nouvelle
   collecte doit être expliquée sur la page Confidentialité (les comptes : section #compte).
8. **Pas d'accompagnement payant le jour de l'examen** pour un candidat libre (voir Moniteurs).
9. **Aucun secret dans le dépôt** : clé service_role, clé secrète Stripe, clé Resend, jeton d'accès
   Supabase vont uniquement dans les secrets GitHub Actions (recopiés dans Supabase par
   brancher-supabase.yml) ou les secrets Supabase. Jamais dans le code ni dans une conversation.
   Vercel n'utilise aucune variable d'environnement (site statique).

## Design

Logo (choisi par William le 5 novembre 2026, piste B) : une roue dont le pneu forme le C de Créno, dans
un panneau d'indication bleu à bord blanc, moyeu jaune. Le même dessin (viewBox 64) est dans l'en-tête
(build_site.py, couleurs en variables CSS), les icônes assets/icone-creno*, favicon.ico, assets/og.png et
la couverture du PDF du pack. Le changer partout à la fois.
Univers de la signalisation routière : bandeau « asphalte » sombre, panneaux d'indication
bleus avec flèches, panneau blanc pour la recherche de ville, poteau de direction vers les
villes sur l'accueil (ordinateur), bande bleue des plaques d'immatriculation pour les codes
département, jaune de chantier en accent rare, rangs en forme de plaque.
Polices : Overpass (titres) et Atkinson Hyperlegible (texte).
Couleurs : toujours via les variables CSS de `:root` dans assets/style.css (clair + sombre).

## Feuille de route

1. ~~Vrais taux de réussite~~ : fait. À refaire chaque trimestre avec
   `python3 scripts/import_auto_ecoles.py fichier.csv` (nouveau CSV de la carte officielle).
2. ~~Brancher Supabase~~ : fait le 2 novembre 2026 (projet bfcgtjkzgvpaafyclnmt, tables, 4 fonctions,
   secrets ADMIN_CODE / ADMIN_EMAIL / CRENO_SEL, config.js). Les prix déclarés sont repris chaque
   jour par mise-a-jour-prix.yml. PDF du pack déposé dans le stockage « pack » le 3 novembre 2026
   (version de novembre 2026, 19 pages, boîte manuelle ET automatique : chapitre 2 « Boîte manuelle ou
   automatique ? », lignes « En manuelle / En automatique » dans les séances ; source hors dépôt).
3. **Annuaire des loueurs double commande** : inscription gratuite, Créno Pro 19,99 €/mois codé (formulaire + Stripe).
   Reste : recherche par ville, boîte manuelle/auto dans la fiche.
4. **Trouver une date d'examen** : guide fait, page « Demander une place » (DDT par département, test
   d'éligibilité), alertes communautaires codées et déployées (fonction `alertes`). À faire : ajouter d'autres
   départements depuis le tableau de bord (en priorité l'Île-de-France : 91, 77, 78, 95, 45, 60).
   Resend branché le 3 décembre 2026 : compte Resend de William (gratuit : 100 e-mails par jour, 3 000 par mois),
   domaine xn--crnopermis-c7a.fr (région Irlande), 4 lignes DNS chez OVH (TXT resend._domainkey, CNAME rsend et send,
   TXT _dmarc p=none), secrets RESEND_API_KEY et ALERTES_EXPEDITEUR = « Créno <alertes@xn--crnopermis-c7a.fr> ».
   Les abonnements pris avant (statut en_attente, aucun e-mail de confirmation parti) doivent être refaits
   (« Suivre mon département » renvoie l'e-mail de confirmation). Jamais de bot (règle 1).
5. ~~Pages par ville et par département pour Google~~ : fait (1 892 pages).
   Idées suivantes : pages « location voiture double commande <département> »,
   « permis candidat libre <département> ».
6. ~~Comptes élèves et pros~~ : faits (novembre 2026). Resend branché (3 décembre 2026) : mot de passe oublié et
   pack par e-mail marchent ; confirmation de l'adresse à l'inscription toujours coupée (secret AUTH_CONFIRMER_EMAILS
   à mettre à « oui » pour l'allumer, après un essai d'inscription). Puis budget, heures
   et checklist synchronisés.
7. **Monétisation** : pack candidat libre (14,99 €, paiement unique) et Créno Pro (19,99 €/mois, un produit
   auto-écoles et un produit loueurs) branchés sur Stripe le 3 novembre 2026. **Depuis le 2 décembre 2026 : compte
   Stripe « Créno » séparé de celui d'Oralixia** (même identifiant ; le nom affiché en haut de la page de paiement et
   sur les reçus est celui du compte). Les 4 liens de config.js viennent de ce compte. Clé restreinte : Sessions
   Checkout en lecture + Abonnements en écriture (résiliation des alertes payantes), secret GitHub STRIPE_SECRET_KEY
   recopié dans Supabase par brancher-supabase.yml (ne jamais la changer seulement dans Supabase). Alertes gratuites pour l'instant (mode 9,99 €/mois prêt).
   Ensuite : commissions par élève (auto-écoles) et par client (loueurs), contrat d'apporteur d'affaires.

## Concurrents à connaître

- VroomVroom : comparateur d'auto-écoles depuis 2013, taux de réussite + avis vérifiés.
- DevisPermis : devis comparés d'auto-écoles.
- Ornikar, En Voiture Simone, Stych : auto-écoles en ligne.
- Klaxo : présenté comme le « Doctolib des auto-écoles ».
- Loueurs double commande : Free Conduite (franchise depuis 2009), Success Permis,
  Permis Malin (Bourg-la-Reine), Just Permis (Serris).

## Faits vérifiés (octobre 2026) à réutiliser dans les textes

- RdvPermis, site officiel des candidats : https://candidat.permisdeconduire.gouv.fr
- Candidat libre : il réserve lui-même sa place avec son numéro NEPH, loue une voiture
  à double commande assurée pour l'examen, et vient avec un proche titulaire du permis
  depuis au moins 5 ans, déclaré en ligne.
- Annulation plus de 6 jours avant : nouvelle réservation possible tout de suite ;
  moins de 6 jours avant : 30 jours d'attente ; absence sans motif sérieux : 40 jours.
- Résultat disponible sous 48 h (hors week-ends et jours fériés) sur RdvPermis.
- Après un échec, le délai pour repasser dépend de la note obtenue.
- Très peu d'auto-écoles affichent leurs taux (environ 4,5 % pour l'épreuve pratique
  selon une enquête de l'UFC-Que Choisir).
- La carte officielle des auto-écoles de la Sécurité routière est mise à jour chaque trimestre.

Avant d'écrire une règle ou un chiffre administratif nouveau, vérifie-le sur une source
officielle (service-public.fr, securite-routiere.gouv.fr, RdvPermis).

## Méthode de travail

- Faire des changements petits et testés, puis vérifier le rendu sur téléphone et ordinateur.
- Après toute modification d'un modèle, du générateur ou des données : relancer build_site.py
  et pousser les pages générées avec le reste.
- Garder templates/methode.html et ce fichier à jour quand quelque chose d'important change.
- Messages de commit clairs, en français.
