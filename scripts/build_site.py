#!/usr/bin/env python3
"""
Génère toutes les pages du site Créno à partir des données et des modèles.

Utilisation :
    python3 scripts/build_site.py

Lit :
    site.json                       réglages (adresse du site, département par défaut...)
    data/index.json                 départements (produit par scripts/import_auto_ecoles.py)
    data/departements/<code>.json   auto-écoles de chaque département
    data/loueurs.json               loueurs de voitures à double commande
    templates/*.html                contenu des pages fixes (accueil, candidat libre...)

Écrit (à la racine du dépôt, prêt pour GitHub Pages, Vercel ou Netlify) :
    index.html, auto-ecoles/..., candidat-libre/, examen/, cout-du-permis/, methode/,
    confidentialite/, 404.html, sitemap.xml, robots.txt, data/recherche.json (recherche de ville)

Chaque département et chaque ville (à partir de 2 auto-écoles) a sa propre page,
lisible par Google sans JavaScript. Le JavaScript ajoute ensuite les filtres.
"""
import hashlib
import html
import json
import sys
import re
import shutil
import unicodedata
from datetime import date
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

if sys.version_info < (3, 12):
    sys.exit("Ce script demande Python 3.12 ou plus récent.")

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
TPL = ROOT / "templates"
CFG = json.loads((ROOT / "site.json").read_text(encoding="utf-8"))

SITE_URL = CFG["adresse_du_site"].rstrip("/")
DEP_DEFAUT = str(CFG.get("departement_par_defaut", "91"))
# Département des « mieux classées » de l'accueil (Paris depuis le 3 décembre 2026, choix de William : plus connu)
DEP_ACCUEIL = str(CFG.get("departement_accueil", DEP_DEFAUT))
MIN_DECL = int(CFG.get("min_declarations_prix", 3))
VILLE_MIN = int(CFG.get("pages_ville_min_auto_ecoles", 2))
CONTACT = (CFG.get("email_contact") or "").strip()
GSV = (CFG.get("google_site_verification") or "").strip()
PRIX_PACK = CFG.get("prix_pack", "9,99 €")
# Abonnement « Pack complet » (28 décembre 2026, choix de William) : par mois, sans engagement.
PRIX_PARCOURS = CFG.get("prix_parcours", "19,90 €")


def centimes(prix):
    """« 19,90 € » -> 1990 (pour les fonctions serveur, qui refusent un paiement plus petit)."""
    m = re.search(r"(\d+)(?:[,.](\d{1,2}))?", str(prix))
    return int(m.group(1)) * 100 + int((m.group(2) or "0").ljust(2, "0")) if m else 0
PRIX_PACK_DDT = CFG.get("prix_pack_ddt", "24,99 €")
PRIX_ALERTES = CFG.get("prix_alertes", "9,99 €")
ESSAI_ALERTES = int(CFG.get("essai_alertes_jours", 15))
PRIX_CRENO_PRO = CFG.get("prix_creno_pro", "19,99 €")
# Créno Pro des moniteurs indépendants : affiché seulement quand lienCrenoProMoniteur (assets/config.js) est rempli.
PRIX_CRENO_PRO_MONITEUR = CFG.get("prix_creno_pro_moniteur", "9,99 €")
PRIX_EXAMENS = CFG.get("prix_examens_code", "4 €")
# Payer au contact (moniteurs) : éteint tant que William n'a pas décidé de le lancer. Allumé, chaque réponse d'un
# moniteur à une demande d'élève coûte 1 crédit (prix_contact_centimes), vérifié par la fonction pros.
PAIEMENT_AU_CONTACT = bool(CFG.get("paiement_au_contact", False))
PRIX_CONTACT_CENTIMES = int(CFG.get("prix_contact_centimes", 200))
PRIX_CONTACT = (f"{PRIX_CONTACT_CENTIMES // 100} €" if PRIX_CONTACT_CENTIMES % 100 == 0
                else f"{PRIX_CONTACT_CENTIMES / 100:.2f} €".replace(".", ","))
ALERTES_PAYANTES = bool(CFG.get("alertes_payantes", False))
# Délai (jours) pour envoyer à l'acheteur du pack son dossier de demande de place préparé
DELAI_DOSSIER = int(CFG.get("delai_dossier_jours", 7))
# Barre « Budget maximum » des classements : masquée tant qu'on ne connaît pas les prix des auto-écoles.
FILTRE_BUDGET = bool(CFG.get("filtre_budget", False))
ANALYTICS = bool(CFG.get("vercel_analytics", False))
EDITEUR = CFG.get("editeur") or {}
MEDIATEUR = (CFG.get("mediateur_consommation") or "").strip()
TOP_BADGE = 10

IDF = ["75", "77", "78", "91", "92", "93", "94", "95"]
SHRINK_K = 40
SMALL_SAMPLE = 50
W_TAUX, W_COUT = 0.6, 0.4
LABELS = {
    "qualite": "Label qualité",
    "permis1euro": "Permis à 1 € par jour",
    "aac": "Conduite accompagnée",
    "cs": "Conduite supervisée",
    "associative": "Associative",
    "enligne": "En ligne",
    "accelere": "Formation accélérée",
    "passerelle": "Passerelle auto → manuelle",
    "bea": "Boîte automatique",
}
# Auto-écoles abonnées à Créno Pro : mises en avant (encadré séparé), sans changer leur rang
PARTENAIRES = ((json.loads((ROOT / "data" / "partenaires.json").read_text(encoding="utf-8")).get("auto_ecoles") or {})
               if (ROOT / "data" / "partenaires.json").exists() else {})
# Auto-écoles fermées définitivement (vu sur Google Maps ou leur site) : retirées de toutes les pages
FERMEES = ((json.loads((ROOT / "data" / "fermees.json").read_text(encoding="utf-8")).get("ecoles") or {})
           if (ROOT / "data" / "fermees.json").exists() else {})
# Prix annoncés par les auto-écoles elles-mêmes (vérifiés), par numéro d'agrément : voir scripts/sync_prix.py
TARIFS = ((json.loads((ROOT / "data" / "tarifs.json").read_text(encoding="utf-8")).get("ecoles") or {})
          if (ROOT / "data" / "tarifs.json").exists() else {})
# Sites web trouvés par le robot (fichier officiel + OpenStreetMap) et ce qu'il a vu sur ces sites :
# voir scripts/explorer_auto_ecoles.py, lancé chaque mois par GitHub Actions.
# Identifiants Google des fiches Maps (scripts/google_places.py) : seul contenu Google qu'on a le droit de garder.
PLACES = ((json.loads((ROOT / "data" / "google_places.json").read_text(encoding="utf-8")).get("ecoles") or {})
          if (ROOT / "data" / "google_places.json").exists() else {})
SITES_AE = ((json.loads((ROOT / "data" / "sites_auto_ecoles.json").read_text(encoding="utf-8")).get("ecoles") or {})
            if (ROOT / "data" / "sites_auto_ecoles.json").exists() else {})
# Sites devinés à partir du nom puis vérifiés sur le site (agrément, ou même numéro + même rue + même code postal).
SITES_TROUVES = ((json.loads((ROOT / "data" / "sites_trouves.json").read_text(encoding="utf-8")).get("ecoles") or {})
                 if (ROOT / "data" / "sites_trouves.json").exists() else {})
EXPLO = ((json.loads((ROOT / "data" / "explorations.json").read_text(encoding="utf-8")).get("ecoles") or {})
         if (ROOT / "data" / "explorations.json").exists() else {})
AUTO_TXT = "vue sur son site (relevé automatique, à confirmer avec l'auto-école)"

def _json(chemin, defaut):
    f = ROOT / chemin
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else defaut


CODE_FICHES = _json("data/code/fiches.json", {"themes": [], "fiches": []})
AVIS_MONITEURS = _json("data/avis_moniteurs.json", {"moniteurs": {}})  # avis publiés (scripts/sync_prix.py, chaque jour)
CODE_VISUELS = _json("data/code/visuels.json", {})  # schémas, mises en situation et visuels des fiches (scripts/visuels_code.py)
CODE_PANNEAUX = _json("data/code/panneaux.json", {"categories": {}, "panneaux": []})
CODE_CREDITS = _json("data/panneaux_credits.json", {})
CODE_EXAMEN_1 = _json("data/code/examen-1.json", {"questions": []})
CODE_COURS = _json("data/code/cours.json", {"chapitres": []})  # le cours complet : 8 chapitres, leçons dans l'ordre, tests
# Examens payants : seulement la liste publique (numéro, titre, nombre de questions). Les questions sont chiffrées
# dans data/code/prive/ et rangées dans Supabase par le robot « Ranger les examens du code ».
CODE_EXAMENS = _json("data/code/examens.json", {"examens": []}).get("examens", [])
# Parcours d'entraînement autour des centres d'examen (Pack candidat libre) : liste publique des centres prêts.
PARCOURS_CENTRES = [c for c in _json("data/parcours_index.json", {"centres": []}).get("centres", []) if c.get("nb")]
# Un même centre sert parfois plusieurs départements (les candidats de Paris passent à Bobigny, Massy…) :
# data/centres_examen.json le note avec meme_que ; le menu le montre aussi dans ce département, sans nouveau calcul.
_ids_parcours = {c["id"] for c in PARCOURS_CENTRES}
PARCOURS_ALIAS = [{"id": c["meme_que"], "dep": dep, "ville": c["ville"]}
                  for dep, info in _json("data/centres_examen.json", {}).get("departements", {}).items()
                  for c in info.get("centres", []) if c.get("meme_que") in _ids_parcours]
# true : parcours ouverts à tous, sans compte (test de William) ; false : réservés aux acheteurs du pack.
PARCOURS_GRATUITS = CFG.get("parcours_gratuits", False) is True
ONGLETS_CODE = [("code/cours/", "Le cours complet", "cours"), ("code/fiches/", "Fiches de révision", "fiches"), ("code/examens-blancs/", "Examens blancs", "examens"),
                ("code/inscription/", "S'inscrire à l'examen", "inscription")]
# les sous-onglets des annonces (28 décembre 2026, demande de William : « l'endroit des demandes des élèves est caché »)
ONGLETS_ANNONCES = [("annonces/", "Offres des pros", "offres"), ("annonces/demandes/", "Demandes des élèves", "demandes")]
# les deux sous-onglets du pack (28 décembre 2026, demande de William : la page était trop longue)
ONGLETS_PACK = [("pack-candidat-libre/", "Le pack", "formules"), ("pack-candidat-libre/parcours/", "Parcours d'examen", "parcours"),
                ("pack-candidat-libre/mon-parcours/", "Apprendre à conduire", "mon-parcours")]
NAV = [
    ("auto-ecoles/", "Auto-écoles", "auto-ecoles"),
    ("code/", "Le code", "code"),
    ("candidat-libre/", "Candidat libre", "candidat-libre"),
    ("alertes/", "Alertes places", "alertes"),
    ("pack-candidat-libre/", "Le pack", "pack"),
    ("pro/", "Espace pros", "pro"),
    ("contact/", "Nous contacter", "contact"),
]
FOOTER = [
    ("auto-ecoles/", "Auto-écoles"), ("candidat-libre/", "Candidat libre"),
    ("alertes/", "Alertes places"), ("annonces/", "Annonces"),
    ("pack-candidat-libre/", "Pack candidat libre"), ("moniteurs/", "Moniteurs"), ("cout-du-permis/", "Coût du permis"),
    ("code/", "Le code"), ("examen/", "Jour de l'examen"), ("pro/", "Espace pros"), ("methode/", "Méthode"),
    ("contact/", "Nous contacter"), ("confidentialite/", "Confidentialité"), ("mentions-legales/", "Mentions légales"),
    ("cgv/", "Conditions de vente"),
]
GENERATED_DIRS = ["auto-ecoles", "candidat-libre", "code", "examen", "cout-du-permis", "methode", "confidentialite",
                  "alertes", "pack-candidat-libre", "moniteurs", "pro", "mentions-legales", "cgv", "badges", "admin", "rapport", "contact", "compte"]

# Accents absents du fichier officiel, rétablis pour l'affichage des villes les plus courantes.
ACCENTS = {
    "genevieve": "Geneviève", "evry": "Évry", "etampes": "Étampes", "etang": "Étang", "eglise": "Église",
    "epinay": "Épinay", "elancourt": "Élancourt", "ecouen": "Écouen", "eragny": "Éragny", "ezanville": "Ézanville",
    "velizy": "Vélizy", "sevres": "Sèvres", "creteil": "Créteil", "chatillon": "Châtillon", "chateau": "Château",
    "chatelet": "Châtelet", "chatenay": "Châtenay", "foret": "Forêt", "ile": "Île", "cote": "Côte",
    "orleans": "Orléans", "beziers": "Béziers", "nimes": "Nîmes", "besancon": "Besançon", "epernay": "Épernay",
    "epinal": "Épinal", "evreux": "Évreux", "etienne": "Étienne", "rhone": "Rhône", "sete": "Sète",
    "frejus": "Fréjus", "hyeres": "Hyères", "ales": "Alès", "macon": "Mâcon", "perigueux": "Périgueux",
    "merignac": "Mérignac", "begles": "Bègles", "venissieux": "Vénissieux", "decines": "Décines",
    "bretigny": "Brétigny", "lesigny": "Lésigny", "asnieres": "Asnières", "brevannes": "Brévannes",
    "chennevieres": "Chennevières", "perigny": "Périgny", "senart": "Sénart", "bievres": "Bièvres",
    "verrieres": "Verrières", "egly": "Égly", "etrechy": "Étréchy", "ferte": "Ferté", "leger": "Léger",
    "medard": "Médard", "remy": "Rémy", "andre": "André", "helene": "Hélène", "meru": "Méru", "mery": "Méry",
    "vaureal": "Vauréal", "acheres": "Achères", "vesinet": "Vésinet", "coignieres": "Coignières",
    "mee": "Mée", "pate": "Pâté", "emerainville": "Émerainville", "mezieres": "Mézières", "geneve": "Genève",
    "valerien": "Valérien", "denis": "Denis", "brice": "Brice", "gratien": "Gratien", "chateaudun": "Châteaudun",
    "chateauroux": "Châteauroux", "chateaubriant": "Châteaubriant", "chalons": "Châlons", "chambery": "Chambéry",
    "angouleme": "Angoulême", "beauvais": "Beauvais", "bethune": "Béthune", "valenciennes": "Valenciennes",
    "cretes": "Crêtes", "lucon": "Luçon", "saone": "Saône", "riviere": "Rivière", "eaubonne": "Eaubonne",
}


# ---------------------------------------------------------------- outils
def esc(s):
    return html.escape(str(s if s is not None else ""), quote=True)


def en_dep(nom):
    """« en Essonne », mais « à Paris » : Paris est à la fois une ville et un département."""
    return "à Paris" if nom == "Paris" else f"en {nom}"


def mot_villes(code, pluriel=False):
    """Paris est découpé en arrondissements, pas en villes."""
    mot = "arrondissement" if code == "75" else "ville"
    return mot + "s" if pluriel else mot


def slug(s):
    s = unicodedata.normalize("NFD", str(s)).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-") or "ville"


def norm(s):
    s = unicodedata.normalize("NFD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def ville_affichee(v):
    def fix(m):
        w = m.group(0)
        rep = ACCENTS.get(w.lower())
        if not rep:
            return w
        return rep if w[:1].isupper() else rep.lower()
    return re.sub(r"[A-Za-z]+", fix, v)


def lien_maps(e):
    """Fiche Google Maps de l'auto-école (téléphone, horaires, itinéraire) : la source officielle n'a pas de téléphone."""
    lieu = ", ".join(x for x in (e["nom"], e.get("adresse", ""), f'{e["cp"]} {ville_affichee(e["ville"])}') if x)
    url = "https://www.google.com/maps/search/?api=1&query=" + quote(lieu)
    eid = e.get("id") or ""
    pid = (PLACES.get(eid) or PLACES.get(eid.split("_")[0]) or {}).get("place_id")  # doublon « _33 » : fiche de l'original
    if pid:  # ouvre directement la bonne fiche (site, téléphone, horaires), même si l'enseigne diffère du nom officiel
        url += "&query_place_id=" + quote(pid)
    return url


def avec_utm(url, campagne="classement"):
    """Ajoute utm_source=creno : l'auto-école voit dans ses statistiques que la visite vient de Créno."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return url
    q = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if not k.lower().startswith("utm_")]
    q += [("utm_source", "creno"), ("utm_medium", "referral"), ("utm_campaign", campagne)]
    return urlunsplit(parts._replace(query=urlencode(q)))


MESSAGE_CONTACT = ("Bonjour, j'ai trouvé votre auto-école sur Créno. Je voudrais connaître le prix de votre forfait "
                   "permis B, le nombre d'heures comprises et le prix d'une heure en plus. Merci !")


def site_de(e):
    """Site web de l'auto-école : fichier officiel, sinon data/tarifs.json (champ site), sinon OpenStreetMap
    (data/sites_auto_ecoles.json), sinon le robot qui devine et vérifie (data/sites_trouves.json)."""
    for eid in dict.fromkeys((e["id"], e["id"].split("_")[0])):  # doublon « _33 » : site de l'original
        s = (e.get("site") or (TARIFS.get(eid) or {}).get("site")
             or (SITES_AE.get(eid) or {}).get("site") or (SITES_TROUVES.get(eid) or {}).get("site"))
        if s:
            return s
    return ""


def domaine(url):
    """Adresse courte à afficher : « cer-saint-germain-en-laye.com » pour https://www.cer-saint-germain-en-laye.com/."""
    host = urlsplit(url).netloc or url
    return host[4:] if host.lower().startswith("www.") else host


def lien_site(e):
    """Lien discret vers le site de l'auto-école, sous son adresse (compté comme le bouton « Son site web »)."""
    url = site_de(e)
    if not url:
        return ""
    return (f'<p class="rank-web"><a href="{esc(avec_utm(url))}" target="_blank" rel="noopener" data-clic="ae-{esc(e["id"])}-site">'
            f'<svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/>'
            f'<path d="M1.5 8h13M8 1.5c2 2 2.9 4.2 2.9 6.5S10 12.5 8 14.5M8 1.5C6 3.5 5.1 5.7 5.1 8S6 12.5 8 14.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>'
            f'<span>{esc(domaine(url))}</span><span class="visually-hidden"> : site de l’auto-école, s’ouvre dans un nouvel onglet</span></a></p>')


def panneau_contact(e, decl_href):
    """Volet « Contacter » d'une auto-école du classement. Chaque clic est compté (table clics)."""
    eid = esc(e["id"])
    nom = esc(e["nom"])
    site = (f'<a class="btn btn-small btn-ghost" href="{esc(avec_utm(site_de(e)))}" target="_blank" rel="noopener" '
            f'data-clic="ae-{eid}-site">Son site web<span class="visually-hidden"> ({nom})</span></a>') if site_de(e) else ""
    if e.get("email"):
        mail = ("mailto:" + quote(e["email"], safe="@.") + "?subject=" + quote("Demande d'information (trouvé sur Créno)")
                + "&body=" + quote(MESSAGE_CONTACT))
        site += (f'<a class="btn btn-small btn-ghost" href="{esc(mail)}" data-clic="ae-{eid}-email">'
                 f'Leur écrire<span class="visually-hidden"> ({nom})</span></a>')
    code = ""
    if e.get("code_promo"):
        code = (f'<p class="promo">Code Créno : <strong>{esc(e["code_promo"])}</strong>'
                f'{(" : " + esc(e["reduction"])) if e.get("reduction") else ""}</p>')
    return (
        f'<details class="rank-more" data-pro="ae-{eid}"><summary>Contacter<span class="visually-hidden"> {nom}</span></summary>'
        f'<div class="rank-panel">'
        f'{bloc_prix(e)}'
        f'<div class="rank-actions">'
        f'<a class="btn btn-small btn-signal" href="{esc(lien_maps(e))}" target="_blank" rel="noopener" '
        f'data-clic="ae-{eid}-carte">Téléphone et itinéraire<span class="visually-hidden"> ({nom}, sur Google Maps)</span></a>'
        f'{site}'
        f'<button class="btn btn-small btn-ghost" type="button" data-message="ae" data-clic="ae-{eid}-message" hidden>Copier un message tout prêt</button>'
        f'</div>'
        f'{code}'
        f'<p class="rank-tip">Quand tu les appelles ou passes les voir, dis que tu viens de <strong>Créno</strong>.</p>'
        f'<p class="rank-msg" role="status" hidden></p>'
        f'<a class="rank-decl" href="{decl_href}" data-decl="{eid}">J\'y suis inscrit : je déclare ce que j\'ai payé</a>'
        f'</div></details>'
    )


def pct(x):
    return f"{round(x * 100)} %"


def fr_int(n):
    return f"{n:,}".replace(",", " ")


def eur(n):
    return f"{fr_int(int(round(n)))} €"


def plural(n, one, many):
    return f"{fr_int(n)} {one if n <= 1 else many}"


def rang_txt(n):
    return "1re" if n == 1 else f"{n}e"


def date_fr(iso):
    mois = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
            "septembre", "octobre", "novembre", "décembre"]
    y, m, d = (int(x) for x in iso.split("-"))
    return f"{'1er' if d == 1 else d} {mois[m - 1]} {y}"


def depuis(page_path):
    """Préfixe relatif pour remonter à la racine depuis une page (ex. 'auto-ecoles/essonne-91/')."""
    depth = page_path.count("/")
    return "../" * depth


class Links:
    """Fabrique les liens relatifs. explicit=True ajoute index.html (utile hors serveur web)."""
    def __init__(self, root, explicit=False):
        self.root = root
        self.explicit = explicit

    def __call__(self, path=""):
        if self.explicit and (path == "" or path.endswith("/")):
            return self.root + path + "index.html"
        return self.root + path if (self.root or path) else "./"


# ---------------------------------------------------------------- données
def cout_reel(e):
    if (e.get("declarations") or 0) < MIN_DECL:
        return None
    if e.get("forfait") is None or e.get("heures_incluses") is None or e.get("prix_heure") is None:
        return None
    heures = e.get("heures_moyennes")
    if heures is None:
        heures = e["heures_incluses"]
    en_plus = max(0, heures - e["heures_incluses"])
    return round(e["forfait"] + en_plus * e["prix_heure"] + (e.get("frais_examen") or 0))


def scale(v, lo, hi, invert=False):
    if hi == lo:
        return 50.0
    s = (v - lo) / (hi - lo) * 100
    return 100 - s if invert else s


def classer(dep):
    """Même formule que la page Méthode : indice sur 100, comparé au département."""
    moyenne = dep.get("moyenne") or 0
    rows = []
    for e in dep["ecoles"]:
        if "taux" not in e or not e.get("presentes"):
            continue
        aj = (e["taux"] * e["presentes"] + moyenne * SHRINK_K) / (e["presentes"] + SHRINK_K)
        rows.append({"e": e, "ajuste": aj, "cout": cout_reel(e)})
    if not rows:
        return {"rows": [], "moyenne": moyenne, "avec_prix": False}
    aj = [r["ajuste"] for r in rows]
    couts = [r["cout"] for r in rows if r["cout"] is not None]
    avec_prix = bool(couts)
    for r in rows:
        s_taux = scale(r["ajuste"], min(aj), max(aj))
        if avec_prix:
            s_cout = 50.0 if r["cout"] is None else scale(r["cout"], min(couts), max(couts), invert=True)
            r["indice"] = round(W_TAUX * s_taux + W_COUT * s_cout)
        else:
            r["indice"] = round(s_taux)
    rows.sort(key=lambda r: (-r["indice"], -r["ajuste"], r["e"]["nom"]))
    for i, r in enumerate(rows, 1):
        r["rang"] = i
    return {"rows": rows, "moyenne": moyenne, "avec_prix": avec_prix, "nb_prix": len(couts)}


# ---------------------------------------------------------------- morceaux de page
def prix_connus(e):
    """Prix d'une auto-école : annoncés par elle (vérifiés) ou payés par les élèves (médianes, à partir de
    MIN_DECL déclarations). None tant qu'on ne les connaît pas : on n'invente jamais de prix."""
    t = TARIFS.get(e["id"])
    if t and (t.get("forfait") is not None or t.get("prix_heure") is not None):
        return {"source": t.get("source") or "auto-ecole", "forfait": t.get("forfait"), "heures": t.get("heures_forfait", 20),
                "prix_heure": t.get("prix_heure"), "frais": t.get("frais_examen"), "date": t.get("mis_a_jour"), "lien": t.get("lien"),
                "note": t.get("forfait_note"), "precision": t.get("precision"), "formules": t.get("formules") or [],
                "forfait_auto": t.get("forfait_auto"), "heures_auto": t.get("heures_forfait_auto", 13)}
    if (e.get("declarations") or 0) >= MIN_DECL and e.get("forfait") is not None:
        return {"source": "eleves", "forfait": e["forfait"], "heures": e.get("heures_incluses"), "prix_heure": e.get("prix_heure"),
                "frais": e.get("frais_examen"), "n": e["declarations"]}
    return None


def accelere(e):
    """Formation accélérée : annoncée par l'auto-école, ou déclarée par au moins 2 élèves.
    Renvoie le détail (texte, parfois vide) si oui, None si on ne sait pas."""
    t = TARIFS.get(e["id"]) or {}
    if t.get("accelere"):
        return t.get("accelere_details") or ""
    if (e.get("accelere_declarations") or 0) >= 2:
        return ""
    if (EXPLO.get(e["id"]) or {}).get("accelere"):
        return AUTO_TXT
    return None


def passerelle(e):
    """Passerelle boîte auto -> boîte manuelle (7 h) : annoncée par l'auto-école (data/tarifs.json).
    Renvoie le détail (texte, parfois vide) si oui, None si on ne sait pas."""
    t = TARIFS.get(e["id"]) or {}
    if t.get("passerelle"):
        return t.get("passerelle_details") or ""
    if (EXPLO.get(e["id"]) or {}).get("passerelle"):
        return AUTO_TXT
    return None


def labels_de(e):
    out = list(e.get("labels") or [])
    if accelere(e) is not None:
        out.append("accelere")
    if passerelle(e) is not None:
        out.append("passerelle")
    # Conduite accompagnée / supervisée vues sur la page de tarifs de l'auto-école (data/tarifs.json, aac / cs : true)
    t = TARIFS.get(e["id"]) or {}
    for cle in ("aac", "cs"):
        if t.get(cle) and cle not in out:
            out.append(cle)
    # Permis en boîte automatique : vu sur le site de l'auto-école (bea : true), ou forfait boîte auto connu
    if (t.get("bea") or t.get("forfait_auto") is not None) and "bea" not in out:
        out.append("bea")
    # Relevé automatique sur le site de l'auto-école (data/explorations.json) : boîte auto, conduite accompagnée, supervisée
    for cle in vu_robot(e):
        if cle not in out:
            out.append(cle)
    return out


NOMS_ROBOT = {"bea": "permis en boîte automatique", "aac": "conduite accompagnée", "cs": "conduite supervisée"}


def vu_robot(e):
    """Critères vus seulement par le robot sur le site de l'auto-école (pas dans le fichier officiel ni dans tarifs.json)."""
    ex = EXPLO.get(e["id"]) or {}
    t = TARIFS.get(e["id"]) or {}
    officiel = set(e.get("labels") or [])
    return [c for c in ("bea", "aac", "cs") if ex.get(c) and c not in officiel and not t.get(c)
            and not (c == "bea" and t.get("forfait_auto") is not None)]


def ligne_prix(p):
    """Ligne visible dans le classement : forfait (souvent les 20 h minimum), forfait boîte auto s'il est connu
    (souvent 13 h), prix de l'heure en plus, puis la note courte (ex. « Code en plus »)."""
    if not p:
        return ""
    parts = []
    auto = p.get("forfait_auto") is not None
    if p.get("forfait") is not None:
        lib = "Boîte manuelle" if auto else "Forfait"
        parts.append(f'{lib}{(" " + str(p["heures"]) + " h") if p.get("heures") else ""} : <strong>{eur(p["forfait"])}</strong>')
    if auto:
        parts.append(f'Boîte auto{(" " + str(p["heures_auto"]) + " h") if p.get("heures_auto") else ""} : <strong>{eur(p["forfait_auto"])}</strong>')
    if p.get("prix_heure") is not None:
        lib_h = "Heure en plus" if (p.get("forfait") is not None or auto) else "Heure de conduite"
        parts.append(f'{lib_h} : <strong>{eur(p["prix_heure"])}</strong>')
    if p.get("note"):
        parts.append(esc(p["note"][:1].upper() + p["note"][1:]))
    return f'<p class="rank-prix">{" · ".join(parts)}</p>'


def bloc_prix(e):
    """Détail des prix dans le volet « Contacter »."""
    p = prix_connus(e)
    if p:
        lignes = []
        auto = p.get("forfait_auto") is not None
        if p.get("forfait") is not None:
            lignes.append(f'<div><dt>Forfait{" boîte manuelle" if auto else ""}{(" " + str(p["heures"]) + " h de conduite") if p.get("heures") else ""}</dt><dd>{eur(p["forfait"])}</dd></div>')
        if auto:
            lignes.append(f'<div><dt>Forfait boîte auto{(" " + str(p["heures_auto"]) + " h de conduite") if p.get("heures_auto") else ""}</dt><dd>{eur(p["forfait_auto"])}</dd></div>')
        if p.get("prix_heure") is not None:
            lib_h = "Heure de conduite en plus" if (p.get("forfait") is not None or auto) else "Heure de conduite"
            lignes.append(f'<div><dt>{lib_h}</dt><dd>{eur(p["prix_heure"])}</dd></div>')
        if p.get("frais") is not None:
            lignes.append(f'<div><dt>Présentation à l\'examen</dt><dd>{eur(p["frais"])}</dd></div>')
        # Autres formules recopiées de la page de tarifs de l'auto-école (data/tarifs.json, champ formules)
        for f in p.get("formules") or []:
            if f.get("nom") and f.get("prix") is not None:
                lignes.append(f'<div><dt>{esc(f["nom"])}</dt><dd>{eur(f["prix"])}</dd></div>')
        precision = f' {esc(p["precision"])}' if p.get("precision") else ""
        if p["source"] == "eleves":
            src = f'Prix payés par les élèves (médiane de {plural(p["n"], "déclaration", "déclarations")})'
        else:
            src = "Prix annoncés par l'auto-école" + (f", relevés le {date_fr(p['date'])}" if p.get("date") else "")
        lien = (f' <a href="{esc(p["lien"])}" target="_blank" rel="noopener nofollow">Voir leurs tarifs</a>'
                if p.get("lien") else "")
        html = f'<div class="rank-tarifs"><dl>{"".join(lignes)}</dl><p class="small">{src}.{precision} Vérifie toujours avec l\'auto-école.{lien}</p></div>'
    else:
        html = ""
    acc = accelere(e)
    if acc is not None:
        html += f'<p class="rank-acc"><strong>Formation accélérée :</strong> oui{(", " + esc(acc)) if acc else ""}.{lien_vu(e, "accelere", acc)}</p>'
    pas = passerelle(e)
    if pas is not None:
        html += f'<p class="rank-acc"><strong>Passerelle boîte auto → boîte manuelle :</strong> oui{(", " + esc(pas)) if pas else ""}.{lien_vu(e, "passerelle", pas)}</p>'
    robot = vu_robot(e)
    if robot:
        page = ((EXPLO.get(e["id"]) or {}).get(robot[0]) or {}).get("page")
        voir = f' <a href="{esc(page)}" target="_blank" rel="noopener nofollow">Voir la page</a>' if page else ""
        liste = ", ".join(NOMS_ROBOT[c] for c in robot)
        html += (f'<p class="rank-acc"><strong>Vu sur son site :</strong> {esc(liste[:1].upper() + liste[1:])} '
                 f'(relevé automatique, à confirmer avec l\'auto-école).{voir}</p>')
    return html


def lien_vu(e, cle, detail):
    """« Voir la page » : la page du site où le robot a vu l'info (seulement pour un relevé automatique)."""
    vu = (EXPLO.get(e["id"]) or {}).get(cle) or {}
    if detail != AUTO_TXT or not vu.get("page"):
        return ""
    return f' <a href="{esc(vu["page"])}" target="_blank" rel="noopener nofollow">Voir la page</a>'


def chips(e):
    labels = labels_de(e)
    out = "".join(f'<span class="chip">{esc(LABELS[l])}</span>' for l in ("accelere", "passerelle", "bea", "qualite", "permis1euro", "aac", "cs", "associative", "enligne") if l in labels)
    if e.get("partenaire"):
        out = '<span class="chip chip-flag">Partenaire payant</span>' + out
    return out


FILTRES_VILLE = [("aac", "La conduite accompagnée"), ("cs", "La conduite supervisée"),
                 ("accelere", "La formation accélérée"), ("passerelle", "La passerelle boîte auto → boîte manuelle"),
                 ("qualite", "Le label qualité"), ("permis1euro", "Le permis à 1 € par jour")]


def filtres_ville(cl):
    """Cases à cocher d'une page ville : seulement les critères qu'au moins une auto-école de la ville propose."""
    if len(cl) < 2:
        return ""
    compte = {}
    for r in cl:
        for l in labels_de(r["e"]):
            compte[l] = compte.get(l, 0) + 1
    case = lambda cle, txt: (f'<label class="check-inline" for="fv-{cle}"><input id="fv-{cle}" type="checkbox" data-label="{cle}"> '
                             f'{txt} ({compte[cle]})</label>')
    cases = "".join(case(cle, txt) for cle, txt in FILTRES_VILLE if compte.get(cle))
    if not cases:
        return ""
    return (f'<form class="filters filters-ville" id="filtres-ville" onsubmit="return false" data-js-only hidden>'
            f'<fieldset class="crit"><legend>Seulement les auto-écoles qui proposent</legend>{cases}</fieldset></form>'
            f'<p class="small" id="ville-vide" hidden>Aucune auto-école de la ville ne coche toutes ces cases. Retire un filtre.</p>')


def ligne(r, moyenne, mode, nb_dep=None, code=None, avec_prix=True, href=None, decl_href="#declarer"):
    """mode : 'complet' (page département), 'ville' (page ville), 'compact' (accueil).
    avec_prix=False : aucun prix déclaré dans le département, la colonne coût n'est pas affichée.
    href (compact) : lien vers l'auto-école dans le classement du département.
    decl_href : lien vers le formulaire de déclaration de prix."""
    e = r["e"]
    ville = ville_affichee(e["ville"])
    labels = " ".join(labels_de(e))
    q = norm(f'{e["nom"]} {e.get("nom_officiel", "")} {ville} {e["cp"]} {e.get("adresse", "")}')
    attrs = (f' id="ae-{esc(e["id"])}" data-rang="{r["rang"]}" data-indice="{r["indice"]}"'
             f' data-taux="{e["taux"]}" data-cout="{"" if r["cout"] is None else r["cout"]}"'
             f' data-labels="{esc(labels)}" data-q="{esc(q)}"') if mode == "complet" else (
             f' data-labels="{esc(labels)}"' if mode == "ville" else "")
    place = esc(ville) if mode == "compact" else esc((e.get("adresse") + ", ") if e.get("adresse") else "") + esc(ville)
    contact = "" if mode == "compact" else panneau_contact(e, decl_href)
    extra = ""
    if mode == "ville":
        extra = f'<p class="rank-deprank">{rang_txt(r["rang"])} sur {nb_dep} dans le {esc(code)}</p>'
    chip_html = "" if mode == "compact" else f'<p class="rank-chips">{chips(e)}</p>'
    n = e["presentes"]
    taux_note = (f"Seulement {plural(n, 'élève', 'élèves')}, taux ajusté" if n < SMALL_SAMPLE
                 else f"{plural(n, 'élève', 'élèves')} au 1er passage")
    if not avec_prix:
        cout_cell = ""
    elif r["cout"] is None:
        cout_cell = ('<div class="metric metric-cout"><span class="metric-label">Coût réel</span>'
                     '<span class="metric-value is-missing">Pas encore déclaré</span></div>')
    else:
        cout_cell = (f'<div class="metric metric-cout"><span class="metric-label">Coût réel</span>'
                     f'<span class="metric-value">{eur(r["cout"])}</span>'
                     f'<span class="metric-note">{plural(e["declarations"], "déclaration", "déclarations")}</span></div>')
    t = round(e["taux"] * 100)
    m = round(moyenne * 100)
    nom_html = f'<a class="rank-link" href="{href}">{esc(e["nom"])}</a>' if href else esc(e["nom"])
    prix_html = "" if mode == "compact" else ligne_prix(prix_connus(e))
    web_html = "" if mode == "compact" else lien_site(e)
    if e.get("nom_officiel") and mode != "compact":
        web_html = f'<p class="rank-officiel">Nom dans le fichier officiel : {esc(e["nom_officiel"])}</p>' + web_html
    return (
        f'<li class="rank-row{" is-first" if r["rang"] == 1 else ""}{"" if avec_prix else " no-cost"}"{attrs}>'
        f'<span class="rank-plate{" is-long" if r["rang"] >= 100 else ""}"><span class="visually-hidden">Rang </span>{r["rang"]}</span>'
        f'<div class="rank-main"><h3 class="rank-name">{nom_html}</h3>'
        f'<p class="rank-place">{place}</p>{web_html}{extra}{prix_html}{chip_html}</div>'
        f'<div class="metric metric-taux"><span class="metric-label">Réussite</span>'
        f'<span class="metric-value">{pct(e["taux"])}</span>'
        f'<span class="bar" role="img" aria-label="{t} % de réussite, moyenne du département {m} %">'
        f'<span class="bar-fill" style="width:{t}%"></span><span class="bar-avg" style="left:calc({m}% - 1px)"></span></span>'
        f'<span class="metric-note">{taux_note}</span></div>'
        f'{cout_cell}'
        f'<div class="rank-score"><strong>{r["indice"]}</strong><span>sur 100</span></div>'
        f'{contact}'
        f'</li>'
    )


def mises_en_avant(L, rows, nb, code, dep_url, ville=None):
    """Encadré des auto-écoles Créno Pro (au plus 3), séparé du classement : leur rang ne change pas.
    Sur une page ville, celles de la ville d'abord, puis celles du département."""
    part = [r for r in rows if r["e"].get("partenaire")]
    if ville is not None:
        part.sort(key=lambda r: (r["e"]["ville"] != ville, r["rang"]))
    part = part[:3]
    if not part:
        return ""
    items = []
    for r in part:
        e = r["e"]
        promo = (f'<span class="promo">Code Créno : <strong>{esc(e["code_promo"])}</strong>'
                 f'{(" : " + esc(e["reduction"])) if e.get("reduction") else ""}</span>') if e.get("code_promo") else ""
        items.append(f'<li><a href="{L(dep_url)}#ae-{esc(e["id"])}"><strong>{esc(e["nom"])}</strong></a>'
                     f'<span>{esc(ville_affichee(e["ville"]))} · {rang_txt(r["rang"])} sur {nb} dans le {esc(code)} · '
                     f'{pct(e["taux"])} de réussite</span>{promo}</li>')
    return (f'<section class="block a-la-une" aria-labelledby="une-title"><div class="une-head">'
            f'<h2 id="une-title">Mises en avant</h2><span class="chip chip-flag">Partenaire payant</span></div>'
            f'<p class="small">Ces auto-écoles paient Créno Pro pour être mises en avant. Leur rang dans le classement ne change pas.</p>'
            f'<ul class="une-liste">{"".join(items)}</ul></section>')


def fil_ariane(L, items, extra_class=""):
    """items : liste de (libellé, chemin ou None pour la page courante)."""
    parts = []
    for label, path in items:
        if path is None:
            parts.append(f'<li><span aria-current="page">{esc(label)}</span></li>')
        else:
            parts.append(f'<li><a href="{L(path)}">{esc(label)}</a></li>')
    cls = f"crumbs {extra_class}".strip()
    return f'<nav class="{cls}" aria-label="Fil d\'Ariane"><ol>{"".join(parts)}</ol></nav>'


def jsonld_ariane(items):
    return {
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": i, "name": label, "item": f"{SITE_URL}/{path}"}
            for i, (label, path) in enumerate(items, 1)
        ],
    }


def jsonld_liste(rows, nom_liste):
    items = []
    for r in rows[:50]:
        e = r["e"]
        school = {
            "@type": "DrivingSchool", "name": e["nom"],
            "address": {"@type": "PostalAddress", "streetAddress": e.get("adresse", ""),
                        "postalCode": e["cp"], "addressLocality": ville_affichee(e["ville"]), "addressCountry": "FR"},
        }
        if site_de(e):
            school["url"] = site_de(e)
        items.append({"@type": "ListItem", "position": r["rang"], "item": school})
    return {"@context": "https://schema.org", "@type": "ItemList", "name": nom_liste, "itemListElement": items}


def recherche(L, prefill=False):
    return f'''<form class="finder" action="{L("auto-ecoles/")}" method="get" role="search" data-finder>
      <label class="finder-label" for="finder-q">Où passes-tu ton permis ?</label>
      <div class="finder-row">
        <input id="finder-q" name="q" type="search" placeholder="Ville ou code postal" autocomplete="off"
          role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="finder-list"{" data-prefill" if prefill else ""}>
        <button class="finder-btn" type="submit">Chercher</button>
      </div>
      <ul class="finder-list" id="finder-list" role="listbox" aria-label="Suggestions" hidden></ul>
      <p class="finder-msg" role="status"></p>
    </form>'''


def formulaire_prix(dep=None, ecoles=None, deps=None):
    """Formulaire de déclaration du prix réel. Sur une page département, la liste des auto-écoles est déjà là."""
    if dep:
        dep_field = f'<input type="hidden" name="departement" value="{esc(dep["code"])}">'
        opts = "".join(
            f'<option value="{esc(e["nom"])}, {esc(ville_affichee(e["ville"]))}" data-id="{esc(e["id"])}"></option>'
            for e in sorted(ecoles, key=lambda e: (e["nom"], e["ville"])))
        intro = f"Dis combien tu as vraiment payé dans ton auto-école {esc(en_dep(dep['nom']))}."
    else:
        options = "".join(f'<option value="{esc(d["code"])}">{esc(d["nom"])} ({esc(d["code"])})</option>' for d in deps)
        dep_field = (f'<div class="field field-wide"><label for="decl-dep">Département de ton auto-école</label>'
                     f'<select id="decl-dep" name="departement" required data-load-ecoles><option value="">Choisis</option>{options}</select></div>')
        opts = ""
        intro = "Dis combien tu as vraiment payé."
    return f'''<section class="block" id="declarer" aria-labelledby="contrib-title">
    <h2 id="contrib-title">Tu as passé ton permis récemment ?</h2>
    <p class="lede">{intro} Chaque réponse rend le classement plus juste pour les suivants. Ta réponse est anonyme.</p>
    <form class="form-grid" id="contrib-form" data-form-type="declaration">
      {dep_field}
      <div class="field field-wide"><label for="decl-ecole">Ton auto-école</label>
        <input id="decl-ecole" name="auto_ecole_nom" list="decl-ecoles" required autocomplete="off" maxlength="160" placeholder="Commence à taper son nom">
        <datalist id="decl-ecoles">{opts}</datalist>
        <input type="hidden" name="auto_ecole_id" value="">
      </div>
      <div class="field"><label for="decl-forfait">Prix du forfait (€)</label><input id="decl-forfait" name="forfait" type="number" inputmode="numeric" min="0" max="10000" required></div>
      <div class="field"><label for="decl-incluses">Heures incluses dans le forfait</label><input id="decl-incluses" name="heures_incluses" type="number" inputmode="numeric" min="0" max="200" required></div>
      <div class="field"><label for="decl-prix">Prix d'une heure en plus (€)</label><input id="decl-prix" name="prix_heure" type="number" inputmode="numeric" min="0" max="500" required></div>
      <div class="field"><label for="decl-heures">Heures faites au total</label><input id="decl-heures" name="heures_total" type="number" inputmode="numeric" min="0" max="300" required></div>
      <div class="field"><label for="decl-frais">Frais d'examen payés (€), si tu sais</label><input id="decl-frais" name="frais_examen" type="number" inputmode="numeric" min="0" max="1000"></div>
      <label class="check-inline field-wide" for="decl-acc"><input id="decl-acc" name="accelere" type="checkbox"> J'ai suivi une formation accélérée (stage intensif) dans cette auto-école</label>
      <div class="field">
        <label for="decl-resultat">Ton résultat</label>
        <select id="decl-resultat" name="resultat" required>
          <option value="">Choisis une réponse</option>
          <option value="1er">Réussi du premier coup</option>
          <option value="2e">Réussi au deuxième passage</option>
          <option value="3e+">Réussi après trois passages ou plus</option>
          <option value="pas-encore">Pas encore réussi</option>
        </select>
      </div>
      <div class="form-actions field-wide">
        <button class="btn" type="submit">Envoyer ma réponse</button>
        <p class="form-status" role="status"></p>
      </div>
    </form>
  </section>'''


def dep_card(L, d):
    moy = f"{pct(d['moyenne'])} de réussite" if d.get("moyenne") is not None else "Pas de taux publié"
    return (f'<li><a href="{L(d["url"])}"><span class="dep-code">{esc(d["code"])}</span>'
            f'<span class="dep-name">{esc(d["nom"])}</span>'
            f'<span class="dep-meta">{plural(d["nb_taux"], "auto-école classée", "auto-écoles classées")}, {moy}</span></a></li>')


def poteau(L, villes, nom_dep):
    """Panneaux de direction vers les villes les plus fournies du département par défaut."""
    if not villes:
        return ""
    signs = "".join(
        f'<a class="post-sign {"post-right" if i % 2 == 0 else "post-left"}" style="grid-row:{i + 1}" href="{L(v["url"])}">'
        f'<span class="post-city">{esc(v["nom"])}</span>'
        f'<span class="post-count">{plural(len(v["ecoles"]), "auto-école", "auto-écoles")}</span></a>'
        for i, v in enumerate(villes))
    return (f'<nav class="post" aria-label="Villes avec le plus d\'auto-écoles en {esc(nom_dep)}">'
            f'<span class="post-pole" aria-hidden="true"></span>{signs}</nav>')


def est_partenaire(l):
    return l.get("formule") == "partenaire" or bool(l.get("partenaire"))


MENTION_LOUEURS = ('<p class="small">L\'inscription des agences sur Créno est gratuite. Celles marquées « Partenaire » '
                   'ont pris Créno Pro (payant) pour être mises en avant et apparaissent en premier.</p>')


def loueurs_html(L, loueurs, dep=None):
    """Annuaire des loueurs. Chaque bouton (réserver, téléphone, message) est compté dans la table clics
    (cible loueur-<nom>-<bouton>) : c'est la preuve du nombre de clients envoyés à chaque loueur."""
    items = [l for l in loueurs if dep is None or l.get("dep") == dep]
    if not items:
        return ""
    items.sort(key=lambda l: (not est_partenaire(l), l.get("dep", ""), l.get("nom", "")))
    out = []
    for l in items:
        cible = f'loueur-{slug(l.get("nom", "loueur"))}'
        nom = esc(l["nom"])
        lien = l.get("lien_reservation") or l.get("site")
        boutons = []
        if lien:
            type_ = "reserver" if l.get("lien_reservation") else "site"
            boutons.append(f'<a class="btn btn-small btn-signal" href="{esc(avec_utm(lien, "loueurs"))}" target="_blank" '
                           f'rel="noopener sponsored" data-clic="{cible}-{type_}">{"Réserver" if l.get("lien_reservation") else "Voir le site"}'
                           f'<span class="visually-hidden"> ({nom})</span></a>')
        lieu = {"nom": l["nom"], "adresse": l.get("adresse", ""), "cp": l.get("cp", ""), "ville": l.get("ville", "")}
        boutons.append(f'<a class="btn btn-small btn-ghost" href="{esc(lien_maps(lieu))}" target="_blank" rel="noopener" '
                       f'data-clic="{cible}-carte">Téléphone et itinéraire<span class="visually-hidden"> ({nom}, sur Google Maps)</span></a>')
        boutons.append(f'<button class="btn btn-small btn-ghost" type="button" data-message="loueur" data-clic="{cible}-message" hidden>'
                       f'Copier un message tout prêt</button>')
        if l.get("code_promo"):
            tip = (f'<p class="promo">Code Créno : <strong>{esc(l["code_promo"])}</strong>'
                   f'{(" : " + esc(l["reduction"])) if l.get("reduction") else ""}. Donne-le en réservant.</p>')
        else:
            tip = '<p class="rank-tip">Quand tu réserves, dis que tu viens de <strong>Créno</strong>.</p>'
        chip = ' <span class="chip chip-flag">Partenaire</span>' if est_partenaire(l) else ""
        prix = f'<span class="renter-price">{esc(l["prix"])}</span>' if l.get("prix") else ""
        out.append(f'<li class="renter"><div class="renter-head"><strong>{nom}</strong>{chip}'
                   f'<span>{esc(l["ville"])} ({esc(l["dep"])})</span>{prix}</div>'
                   f'<div class="rank-actions">{"".join(boutons)}</div>{tip}<p class="rank-msg" role="status" hidden></p></li>')
    return "".join(out)


def test_eligibilite(L, pack_href):
    """Test « Peux-tu passer en candidat libre ? ». Rien n'est envoyé : le résultat est calculé sur le téléphone
    (initTestEligibilite dans app.js). pack_href : lien du bouton vers le pack."""
    questions = [
        ("code", "As-tu réussi ton code il y a moins de 5 ans, et as-tu ton numéro NEPH ?", "Oui", "Non, pas encore"),
        ("mandat", "Es-tu libre de toute auto-école ? Tu n'y es plus inscrit, et elle ne réserve plus ta place.",
         "Oui, je ne suis plus en auto-école", "Non, je suis encore inscrit"),
        ("accompagnateur", "Un proche peut-il t'accompagner bénévolement le jour de l'examen ? Il a le permis B depuis au "
                           "moins 5 ans, sans annulation ni invalidation depuis 5 ans, et ce n'est pas un moniteur.", "Oui", "Non"),
        ("voiture", "Peux-tu avoir une voiture à double commande assurée pour l'examen (louée, ou celle d'un proche) ?",
         "Oui", "Pas encore"),
        ("appris", "As-tu appris à conduire avec des proches, sans cours payants ?", "Oui", "Non, en partie ou en entier en auto-école"),
    ]
    q_html = "".join(
        f'<fieldset class="crit test-q"><legend>{i}. {esc(q)}</legend>'
        f'<label class="check-inline"><input type="radio" name="{n}" value="oui" required> {esc(oui)}</label>'
        f'<label class="check-inline"><input type="radio" name="{n}" value="non"> {esc(non)}</label></fieldset>'
        for i, (n, q, oui, non) in enumerate(questions, 1))
    return f'''<section class="block panel" id="test" aria-labelledby="test-titre">
  <h2 id="test-titre">Test : peux-tu passer en candidat libre ?</h2>
  <p>Cinq questions, une minute. Rien n'est envoyé : le résultat se calcule sur ton téléphone.</p>
  <form class="form-stack test-elig" id="test-form" data-test-elig data-pack="{esc(pack_href)}"
        data-ddt="{esc(L("candidat-libre/demander-une-place/"))}" data-moniteurs="{esc(L("moniteurs/"))}"
        data-auto-ecoles="{esc(L("auto-ecoles/"))}" data-candidat-libre="{esc(L("candidat-libre/"))}#steps-title">
    {q_html}
    <div class="form-actions"><button class="btn btn-signal" type="submit">Voir mon résultat</button></div>
    <div class="test-resultat" role="status" aria-live="polite" hidden></div>
  </form>
  <noscript><p class="small">Le résultat a besoin de JavaScript. Sinon : sans proche bénévole pour t'accompagner, ou si une
  auto-école réserve encore ta place, le candidat libre n'est pas possible.</p></noscript>
</section>'''


BOITES = {"manuelle": "boîte manuelle", "automatique": "boîte automatique", "les-deux": "boîte manuelle et automatique"}
DIPLOMES = {"ecsr": "Titre pro ECSR", "bepecaser": "BEPECASER"}
ICONES_VITRINE = {
    "voiture": '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 16.5V12l2-5h10l2 5v4.5M5 16.5h14M5 16.5V19M19 16.5V19M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    "lieu": '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="9.5" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    "ecole": '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M3 9.5 12 5l9 4.5-9 4.5z M7 11.5V16c1.5 1.4 3.2 2 5 2s3.5-.6 5-2v-4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
}
# Exemple de vitrine montré aux moniteurs sur /pro/ (marqué « Exemple » : ce moniteur n'existe pas, règle 3).
VITRINE_EXEMPLE = {
    "nom": "Karim B.", "type": "moniteur", "diplome": "ecsr", "prix_heure": 45, "prix_bilan": 55,
    "vehicule": "Peugeot 208", "boite": "manuelle", "ville": "Évry-Courcouronnes", "secteur": ["Corbeil-Essonnes", "Ris-Orangis"],
    "dep": "91", "etablissement": "une auto-école agréée d'Évry",
    "offres": ["Heures à l'unité", "Examen blanc", "Repérage des parcours d'examen"],
    "presentation": "Patient et précis, j'aide surtout les élèves stressés avant l'examen.",
}


def mention_moniteurs(L, partenaires):
    """Sous chaque liste de vitrines : comment elles sont rangées (transparence du classement, article L. 111-7)."""
    return ('<p class="small">La vitrine des moniteurs sur Créno est gratuite. '
            + ("Celles marquées « Partenaire » ont pris Créno Pro (payant) pour être mises en avant et apparaissent en premier. "
               if partenaires else "")
            + "Les autres sont rangées selon les avis des élèves : une note avec peu d'avis compte moins. Payer ne change jamais "
            f'la note ni les avis. <a href="{L("methode/")}#avis">Comment marchent les avis</a></p>')


def initiales(nom):
    mots = [m for m in re.split(r"[\s.\-']+", nom or "") if m]
    return "".join(m[0] for m in mots[:2]).upper() or "?"


def id_pro(p):
    """Identifiant d'une vitrine (avis, lien « Noter ce moniteur ») : champ id de data/pros.json, sinon prénom-initiale-département."""
    return p.get("id") or f'{slug(p["nom"])}-{slug(p.get("dep", ""))}'


PRESTATIONS = {"heures": "Heures de conduite", "bilan": "Bilan de niveau", "examen-blanc": "Examen blanc",
               "parcours": "Repérage des parcours", "presentation": "Présentation à l'examen", "autre": "Autre cours"}
MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]


def etoiles(note, taille=""):
    """Étoiles remplies au dixième près (CSS : --note), lisibles par les lecteurs d'écran."""
    txt = f"{note:.1f}".replace(".", ",").replace(",0", "")
    return f'<span class="etoiles{" " + taille if taille else ""}" style="--note:{note:.2f}" role="img" aria-label="{txt} sur 5"></span>'


def avis_de(p):
    return (AVIS_MONITEURS.get("moniteurs") or {}).get(id_pro(p)) or {"nb": 0, "moyenne": 0, "avis": []}


def score_avis(p):
    """Moyenne ajustée pour ranger les vitrines : 3 avis « neutres » à la moyenne de tous les moniteurs s'ajoutent aux vrais,
    pour qu'un seul avis à 5 étoiles ne passe pas devant 20 avis à 4,8. Sans avis : la moyenne de tous (milieu de liste)."""
    tous = [(a["nb"], a["moyenne"]) for a in (AVIS_MONITEURS.get("moniteurs") or {}).values() if a.get("nb")]
    m = sum(n * x for n, x in tous) / sum(n for n, _ in tous) if tous else 4.0
    a = avis_de(p)
    return (3 * m + a["nb"] * a["moyenne"]) / (3 + a["nb"])


def date_fr(iso):
    try:
        a, m, j = (int(x) for x in str(iso)[:10].split("-"))
        return f"{j}{'er' if j == 1 else ''} {MOIS[m - 1]} {a}"
    except (ValueError, IndexError):
        return ""


def avis_html(L, p, exemple=False):
    """(en haut de la vitrine) note et avis publiés, du plus récent au plus ancien, avec leurs dates et le contrôle fait ;
    (en bas) le lien pour noter ce moniteur."""
    prenom = p["nom"].split(" ")[0]
    if exemple:
        return (f'<p class="vitrine-note">{etoiles(4.8)}<strong>4,8</strong><span>· 12 avis d\'élèves</span></p>',
                f'<p class="small vitrine-noter">Tu as pris un cours avec {esc(prenom)} ? <span class="lien-faux">Note-le</span></p>')
    a = avis_de(p)
    noter = f'{L("moniteurs/noter/")}?m={quote(id_pro(p))}'
    lien = (f'<p class="small vitrine-noter">Tu as pris un cours avec {esc(prenom)} ? <a href="{esc(noter)}">Donne ton avis'
            f'<span class="visually-hidden"> sur {esc(p["nom"])}</span></a></p>')
    if not a["nb"]:
        return (f'<p class="vitrine-note vitrine-nouveau"><span class="chip">Nouveau sur Créno</span><span>pas encore d\'avis</span></p>', lien)
    moy = f'{a["moyenne"]:.1f}'.replace(".", ",")
    items = ""
    for x in a["avis"]:
        meta = [f'Publié le {date_fr(x["publie_le"])}']
        if x.get("modifie_le"):
            meta.append(f'modifié le {date_fr(x["modifie_le"])}')
        try:
            an, mo = x["experience"].split("-")
            meta.append(f"cours en {MOIS[int(mo) - 1]} {an}")
        except (KeyError, ValueError, IndexError):
            pass
        if x.get("contact_creno"):
            meta.append("mis en relation par Créno")
        rep = ""
        if x.get("reponse"):
            rep = (f'<div class="avis-reponse"><p class="small"><strong>Réponse de {esc(p["nom"])}</strong>'
                   f'{(" · " + date_fr(x["reponse_le"])) if x.get("reponse_le") else ""}</p><p>{esc(x["reponse"])}</p></div>')
        items += (f'<li><p class="avis-tete">{etoiles(x["note"], "etoiles-petites")}<strong>{esc(x.get("auteur") or "Un élève")}</strong>'
                  f'<span>· {esc(PRESTATIONS.get(x.get("prestation"), ""))}</span></p>'
                  + (f'<p class="avis-texte">{esc(x["texte"])}</p>' if x.get("texte") else "")
                  + f'<p class="small">{esc(" · ".join(meta))}</p>{rep}</li>')
    return (f'<p class="vitrine-note">{etoiles(a["moyenne"])}<strong>{moy}</strong><span>· {a["nb"]} avis d\'élève{"s" if a["nb"] > 1 else ""}</span></p>'
            f'<details class="vitrine-avis"><summary>Lire les avis</summary>'
            f'<p class="small">Avis contrôlés par Créno avant publication : compte élève, un avis par moniteur, cours attesté sur '
            f'l\'honneur. Du plus récent au plus ancien. <a href="{L("methode/")}#avis">Comment ça marche</a></p>'
            f'<ol class="avis-liste">{items}</ol></details>', lien)


def vitrine_html(L, p, exemple=False):
    """Vitrine d'un moniteur indépendant (ou d'une auto-école) de data/pros.json : prénom et initiale, diplôme, note des élèves,
    prix, voiture à double commande, secteur, auto-école de rattachement, boutons Appeler / Écrire (clics comptés)."""
    nom = p["nom"]
    cible = f'moniteur-{slug(nom)}-{slug(p.get("dep", ""))}'[:69].rstrip("-")
    if p.get("type") == "auto-ecole":
        sous = "Auto-école agréée"
    else:
        sous = "Enseignant de la conduite" + (f' · {DIPLOMES[p["diplome"]]}' if p.get("diplome") in DIPLOMES else "")
    badges = ('<span class="chip chip-flag">Exemple</span>' if exemple else "") + \
             ('<span class="chip chip-flag">Partenaire</span>' if est_partenaire(p) and not exemple else "") + \
             ('<span class="chip chip-ok">✓ Vérifié par Créno</span>' if exemple or p.get("verifie") else "")
    prix = []
    if p.get("prix_heure") is not None:
        prix.append(("Heure de conduite", f'{p["prix_heure"]} €'))
    if p.get("prix_bilan") is not None:
        prix.append(("Examen blanc ou bilan (1 h)", f'{p["prix_bilan"]} €'))
    prix_html = ('<dl class="vitrine-prix">' + "".join(f'<div><dt>{esc(a)}</dt><dd>{esc(b)}</dd></div>' for a, b in prix)
                 + "</dl>") if prix else ""
    if p.get("prix"):
        prix_html += f'<p class="vitrine-autres">{esc(p["prix"])}</p>'
    infos = []
    if p.get("vehicule") or p.get("boite"):
        v, b = p.get("vehicule", ""), BOITES.get(p.get("boite", ""), "")
        infos.append(("voiture", "Voiture à double commande", f"{v} ({b})" if v and b else (v or b[:1].upper() + b[1:])))
    lieux = [p["ville"]] + [s for s in p.get("secteur", []) if s]
    infos.append(("lieu", "Secteur", f'{", ".join(lieux)} ({p["dep"]})'))
    if p.get("etablissement") and p.get("type") != "auto-ecole":
        infos.append(("ecole", "Rattaché à", p["etablissement"]))
    infos_html = '<ul class="vitrine-infos">' + "".join(
        f'<li>{ICONES_VITRINE[i]}<span>{esc(lbl)} : <strong>{esc(val)}</strong></span></li>' for i, lbl, val in infos) + "</ul>"
    offres = "".join(f'<span class="chip">{esc(o)}</span>' for o in p.get("offres", []))
    pres = f'<p class="vitrine-pres">{esc(p["presentation"])}</p>' if p.get("presentation") else ""
    if exemple:
        boutons = ('<span class="btn btn-signal btn-small vitrine-faux" aria-hidden="true">Appeler</span>'
                   '<span class="btn btn-ghost btn-small vitrine-faux" aria-hidden="true">Écrire</span>')
    else:
        boutons = ""
        tel = re.sub(r"[^\d+]", "", p.get("telephone") or "")
        if len(tel) >= 8:
            # Compté comme « Téléphone et itinéraire » (-carte) : les mêmes colonnes que les loueurs dans le tableau de bord.
            boutons += (f'<a class="btn btn-signal btn-small" href="tel:{esc(tel)}" data-clic="{cible}-carte">Appeler {esc(p["telephone"])}'
                        f'<span class="visually-hidden"> ({esc(nom)})</span></a>')
        if p.get("email"):
            sujet = quote("Cours de conduite (trouvé sur Créno)")
            boutons += (f'<a class="btn btn-ghost btn-small" href="mailto:{esc(p["email"])}?subject={sujet}" data-clic="{cible}-email">Écrire'
                        f'<span class="visually-hidden"> à {esc(nom)}</span></a>')
        if p.get("site"):
            boutons += (f'<a class="btn btn-ghost btn-small" href="{esc(avec_utm(p["site"], "moniteurs"))}" target="_blank" rel="noopener nofollow" '
                        f'data-clic="{cible}-site">Son site<span class="visually-hidden"> ({esc(nom)})</span></a>')
    classe = "vitrine vitrine-partenaire" if est_partenaire(p) and not exemple else "vitrine"
    note, noter = avis_html(L, p, exemple) if p.get("type") != "auto-ecole" else ("", "")
    return (f'<article class="{classe}" id="moniteur-{esc(id_pro(p))}"><div class="vitrine-tete"><span class="vitrine-avatar" aria-hidden="true">{esc(initiales(nom))}</span>'
            f'<div class="vitrine-qui"><h3>{esc(nom)}</h3><p>{esc(sous)}</p></div><div class="vitrine-badges">{badges}</div></div>'
            f'{note}{pres}{prix_html}{infos_html}<p class="rank-chips">{offres}</p><div class="rank-actions">{boutons}</div>{noter}</article>')


def pros_html(L, pros, dep=None):
    """Vitrines des moniteurs indépendants et auto-écoles vérifiés (data/pros.json), de tout Créno ou d'un département."""
    # Un moniteur Créno Pro peut être visible dans 3 départements au plus (champ deps de data/pros.json).
    items = [p for p in pros if p.get("verifie", True) and (dep is None or p.get("dep") == dep or dep in p.get("deps", []))]
    if not items:
        return "" if dep else ('<p class="empty-state">L\'annuaire démarre : aucun moniteur vérifié pour l\'instant. '
                               'Laisse ta demande ci-dessous, on te met en relation avec un pro de ton département.</p>')
    # Partenaires Créno Pro d'abord (signalés), puis les avis des élèves (moyenne ajustée), puis l'ordre alphabétique.
    items.sort(key=lambda p: (not est_partenaire(p), p.get("type") != "moniteur", -round(score_avis(p), 3), p.get("nom", "")))
    mention = mention_moniteurs(L, any(est_partenaire(p) for p in items))
    return f'<div class="vitrines">{"".join(vitrine_html(L, p) for p in items)}</div>{mention}'


def moniteurs_section(L, pros, code, lieu):
    """Moniteurs indépendants vérifiés d'un département, sur sa page et sur celles de ses villes (rien s'il n'y en a pas)."""
    v = pros_html(L, pros, code)
    if not v:
        return ""
    return f'''
  <section class="block" aria-labelledby="mon-dep-title">
    <h2 id="mon-dep-title">Moniteurs indépendants {esc(lieu)}</h2>
    <p class="small">Vérifiés par Créno : autorisation d'enseigner et auto-école de rattachement. Pour des heures, un bilan ou un examen blanc. Le jour de l'examen d'un candidat libre, l'accompagnateur reste un proche, pas un moniteur.</p>
    {v}
    <a class="link-strong" href="{L("moniteurs/")}">Tous les moniteurs</a>
  </section>'''


# Largeur des caractères d'Arial (pour 1000 px de police), pour que les textes du badge tiennent dans leur case.
ARIAL_CHARS = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ’«»…·–—°€'
ARIAL_W = {
    "r": [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,556,556,556,500,556,556,556,556,278,278,556,556,556,556,556,500,944,889,667,667,667,722,667,667,667,667,278,278,778,778,722,722,722,667,1000,1000,222,556,556,1000,333,556,1000,400,556],
    "b": [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,556,556,556,556,556,556,556,556,278,278,611,611,611,611,611,556,944,889,722,722,722,722,667,667,667,667,278,278,778,778,722,722,722,667,1000,1000,278,556,556,1000,333,556,1000,400,556],
}


def largeur(txt, taille, gras=False):
    w = ARIAL_W["b" if gras else "r"]
    return sum(w[ARIAL_CHARS.index(c)] if c in ARIAL_CHARS else 600 for c in txt) * taille / 1000


def ajuster(txt, max_w, taille, taille_min, gras=False):
    """Réduit la police jusqu'à ce que le texte tienne ; sinon le coupe avec « … »."""
    t = taille
    while t > taille_min and largeur(txt, t, gras) > max_w:
        t = round(t - 0.5, 1)
    while largeur(txt, t, gras) > max_w and len(txt) > 4:
        txt = txt[:-2].rstrip() + "…"
    return txt, t


def badge_svg(e, rang, nb, dep_nom, dep_code, mois):
    """Badge à afficher sur le site d'une auto-école du top 10 de son département (280 x 88).
    Les textes sont mesurés pour ne jamais dépasser de leur case."""
    max_w = 196
    # Nom : une ligne si possible, sinon deux lignes (coupées entre deux mots)
    if largeur(e["nom"], 10.5) <= max_w:
        nom, t_nom = ajuster(e["nom"], max_w, 12.5, 10.5)
        lignes_nom = [(nom, 26)]
    else:
        t_nom = 10.5
        mots, l1 = e["nom"].split(), ""
        while mots and largeur((l1 + " " + mots[0]).strip(), t_nom) <= max_w:
            l1 = (l1 + " " + mots.pop(0)).strip()
        l2, t_nom2 = ajuster(" ".join(mots), max_w, t_nom, 9.5)
        if not l1:
            l1, l2 = ajuster(e["nom"], max_w, t_nom, 9.5)[0], ""
        t_nom = min(t_nom, t_nom2)
        lignes_nom = [(l1, 18), (l2, 30)] if l2 else [(l1, 26)]
    nom_svg = "".join(
        f'\n  <text x="15" y="{y}" font-family="Arial, Helvetica, sans-serif" font-size="{t_nom}" fill="#55606B">{esc(t)}</text>'
        for t, y in lignes_nom)
    for essai in (f"{rang_txt(rang)} sur {nb} {en_dep(dep_nom)}", f"{rang_txt(rang)} sur {nb} auto-écoles"):
        ligne1, t1 = ajuster(essai, max_w, 19, 14, True)
        if not ligne1.endswith("…"):
            break
    ligne2, t2 = ajuster(f"Classement Créno · {mois}", max_w, 10.5, 8.5)
    t_dep = 22 if len(dep_code) <= 2 else 18
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="280" height="88" viewBox="0 0 280 88" role="img" aria-label="{esc(e["nom"])} : {esc(rang_txt(rang))} sur {nb} {esc(en_dep(dep_nom))}, classement Créno, {esc(mois)}">
  <rect x="1" y="1" width="278" height="86" rx="9" fill="#FFFFFF" stroke="#1A1F25" stroke-width="2"/>
  <rect x="226" y="1" width="53" height="86" rx="9" fill="#0A4F8F"/>
  <rect x="226" y="1" width="12" height="86" fill="#0A4F8F"/>
  <text x="252.5" y="52" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="{t_dep}" font-weight="700" fill="#FFFFFF">{esc(dep_code)}</text>
  {nom_svg.strip()}
  <text x="15" y="{55 if len(lignes_nom) == 2 else 52}" font-family="Arial, Helvetica, sans-serif" font-size="{t1}" font-weight="700" fill="#1A1F25">{esc(ligne1)}</text>
  <text x="15" y="{76 if len(lignes_nom) == 2 else 73}" font-family="Arial, Helvetica, sans-serif" font-size="{t2}" fill="#55606B">{esc(ligne2)}</text>
</svg>
'''


# ---------------------------------------------------------------- gabarit
def page(L, path, kind, title, description, body, jsonld=None, section=None, dep_code=None, absolute_root=None, noindex=False):
    canonical = f"{SITE_URL}/{path}"
    root_attr = absolute_root if absolute_root is not None else L.root
    current = ' aria-current="page"'
    nav = "".join(
        f'<a href="{L(p)}"{current if section == key else ""}>{esc(label)}</a>'
        for p, label, key in NAV)
    # « Annonces » n'est plus un onglet (il poussait « Nous contacter » hors de l'écran) : bouton en haut à droite.
    # Dans le menu à trois barres du téléphone, il reste aussi dans la liste (classe nav-tel).
    ici_annonces = current if section == "annonces" and path != "messages/" else ""
    nav = nav.replace(f'<a href="{L("alertes/")}"', f'<a class="nav-tel" href="{L("annonces/")}"{ici_annonces}>Annonces</a><a href="{L("alertes/")}"', 1)
    ld = ""
    for block in (jsonld or []):
        ld += '<script type="application/ld+json">' + json.dumps(block, ensure_ascii=False).replace("</", "<\\/") + "</script>\n"
    verif = f'<meta name="google-site-verification" content="{esc(GSV)}">\n' if GSV else ""
    if noindex:
        verif += '<meta name="robots" content="noindex">\n'
    stats_js = '<script defer src="/_vercel/insights/script.js"></script>\n' if ANALYTICS and not L.explicit else ""
    footer = "".join(f'<a href="{L(p)}">{esc(label)}</a>' for p, label in FOOTER)
    return f'''<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{esc(title)}</title>
<meta name="description" content="{esc(description)}">
<link rel="canonical" href="{esc(canonical)}">
{verif}<meta property="og:type" content="website">
<meta property="og:site_name" content="Créno">
<meta property="og:locale" content="fr_FR">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(description)}">
<meta property="og:url" content="{esc(canonical)}">
<meta property="og:image" content="{esc(SITE_URL)}/assets/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#2A2F35">
<link rel="icon" href="{root_attr}assets/icone-creno.svg" type="image/svg+xml">
<link rel="icon" href="{root_attr}assets/icone-creno-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="{root_attr}assets/icone-creno-180.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400&family=Overpass:wght@500;700;800;900&display=swap">
<link rel="stylesheet" href="{root_attr}assets/style.css">
{ld}</head>
<body data-root="{root_attr}" data-page="{kind}"{f' data-dep="{esc(dep_code)}"' if dep_code else ""}{' data-links="explicit"' if L.explicit else ""}>
<a class="skip" href="#main">Aller au contenu</a>
<header class="site-header">
  <div class="wrap header-row">
    <button class="menu-btn" type="button" aria-expanded="false" aria-controls="site-nav" aria-label="Ouvrir le menu" hidden>
      <svg class="menu-ico-ouvrir" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 6.5H20M4 12H20M4 17.5H20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      <svg class="menu-ico-fermer" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M6 6L18 18M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
    </button>
    <a class="logo" href="{L("")}" aria-label="Créno, accueil">
      <svg class="logo-mark" viewBox="0 0 64 64" aria-hidden="true">
        <rect x="2" y="2" width="60" height="60" rx="12" fill="var(--signal)"/>
        <rect x="5.5" y="5.5" width="53" height="53" rx="9" fill="none" stroke="var(--signal-ink)" stroke-width="2"/>
        <path d="M44.4 19.6A17.5 17.5 0 1 0 44.4 44.4" fill="none" stroke="var(--signal-ink)" stroke-width="8" stroke-linecap="round"/>
        <path d="M11 32H18M32 11V18M32 46V53M17.2 17.2L22.1 22.1M17.2 46.8L22.1 41.9" fill="none" stroke="var(--signal)" stroke-width="2.2"/>
        <circle cx="32" cy="32" r="6.5" fill="var(--chantier)"/>
        <circle cx="32" cy="32" r="2.2" fill="var(--signal)"/>
      </svg>
      <span class="logo-word">créno</span>
    </a>
    <a class="annonce-btn" href="{L("annonces/")}"{ici_annonces}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 5V19M5 12H19" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>
      <span class="annonce-long">Publier une annonce</span><span class="annonce-court">Annonce</span>
    </a>
    <a class="compte-btn msg-btn" href="{L("messages/")}"{current if path == "messages/" else ""} data-messages-btn hidden aria-label="Mes messages" title="Mes messages">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 7l8 6 8-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
      <span class="msg-pastille" data-messages-nb hidden></span>
    </a>
    <a class="compte-btn" href="{L("compte/")}"{current if kind == "compte" else ""} data-compte-btn aria-label="Se connecter ou créer un compte" title="Se connecter">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 21c0-4.4 3.6-7.5 8-7.5s8 3.1 8 7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <span class="compte-btn-txt">Compte</span>
    </a>
    <nav class="site-nav" id="site-nav" aria-label="Sections">{nav}</nav>
  </div>
</header>
<main id="main" tabindex="-1">
{body}
</main>
<footer class="site-footer">
  <div class="wrap footer-row">
    <p><strong>Créno, le bon créneau pour ton permis.</strong> Projet indépendant, sans lien avec l'administration ni avec RdvPermis. Taux de réussite : Sécurité routière.</p>
    <nav aria-label="Pied de page">{footer}</nav>
  </div>
</footer>
<script src="{root_attr}assets/config.js"></script>
<script src="{root_attr}assets/app.js"></script>
{stats_js}</body>
</html>
'''


def fill(template, values):
    def rep(m):
        key = m.group(1)
        if key not in values:
            raise KeyError(f"Valeur manquante pour {{{{{key}}}}} dans un modèle")
        return str(values[key])
    return re.sub(r"\{\{(\w+)\}\}", rep, template)


# ---------------------------------------------------------------- construction
def build(out_dir=ROOT, explicit=False, only=None):
    """only : None (tout) ou ensemble de codes département à générer (aperçu)."""
    index = json.loads((DATA / "index.json").read_text(encoding="utf-8"))
    loueurs = json.loads((DATA / "loueurs.json").read_text(encoding="utf-8")).get("loueurs", [])
    meta = index["meta"]
    deps = index["departements"]
    for d in deps:
        d["slug"] = f'{slug(d["nom"])}-{d["code"].lower()}'
        d["url"] = f'auto-ecoles/{d["slug"]}/'
    deps_by_code = {d["code"]: d for d in deps}
    date_import = date_fr(meta["importe_le"])
    mois_badge = date_import.split(" ", 1)[1] if " " in date_import else date_import  # ex. « octobre 2026 »
    common = {
        "nb_classees": fr_int(meta["nb_avec_taux"]),
        "nb_auto_ecoles": fr_int(meta["nb_auto_ecoles"]),
        "moyenne_nationale": pct(meta["moyenne_nationale"]),
        "date_import": date_import,
        "min_declarations": MIN_DECL,
        "prix_creno_pro_moniteur": esc(PRIX_CRENO_PRO_MONITEUR),
        "prix_examens": esc(PRIX_EXAMENS),
        # Payer au contact (moniteurs) : ces textes n'apparaissent que si site.json « paiement_au_contact » vaut true.
        "note_contact_moniteur": (f'<p class="notice">Répondre à une demande d\'élève coûte 1 crédit de contact ({esc(PRIX_CONTACT)}). '
                                  'Tu achètes tes crédits dans ton compte : tu paies seulement quand un élève a vraiment besoin d\'un moniteur.</p>'
                                  if PAIEMENT_AU_CONTACT else ""),
        "liste_contact_moniteur": f" ({esc(PRIX_CONTACT)} par réponse)" if PAIEMENT_AU_CONTACT else "",
        "note_contact_demandes": (f'<li>Moniteurs indépendants : chaque réponse coûte 1 crédit de contact ({esc(PRIX_CONTACT)}), '
                                  'acheté dans ton compte. Gratuit pour les auto-écoles et les loueurs.</li>' if PAIEMENT_AU_CONTACT else ""),
        "confidentialite_contacts": ('<p>Crédits de contact (moniteurs) : on garde chaque paiement vérifié (montant, nombre de crédits), '
                                     'relié à ton compte, et on compte les réponses payées avec un crédit. Rien d\'autre.</p>'
                                     if PAIEMENT_AU_CONTACT else ""),
        "cgv_contacts": (f'<p>Crédits de contact (moniteurs indépendants) : répondre à une demande d\'élève coûte 1 crédit de '
                         f'{esc(PRIX_CONTACT)}, acheté par paquet en paiement unique. Le crédit est utilisé quand la réponse part à '
                         'l\'élève, que l\'élève donne suite ou non. Les crédits n\'expirent pas. Les crédits non utilisés sont '
                         'remboursés sur demande si le moniteur supprime son compte ou si sa vitrine ne peut pas être vérifiée.</p>'
                         if PAIEMENT_AU_CONTACT else ""),
    }

    if out_dir == ROOT:
        for d in GENERATED_DIRS:
            shutil.rmtree(ROOT / d, ignore_errors=True)

    pages = []          # (chemin, priorité)
    search_deps, search_villes = [], []   # index de recherche

    def write(path, content, priority=0.5, sitemap=True):
        target = out_dir / (path + "index.html" if path.endswith("/") or path == "" else path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        if sitemap and (path.endswith("/") or path == ""):
            pages.append((path, priority))

    options_deps = "".join(f'<option value="{esc(d["code"])}">{esc(d["nom"])} ({esc(d["code"])})</option>' for d in deps)
    stats = {"departements": 0, "villes": 0}
    badges = {"deps": {}, "top": {}}
    pros = json.loads((DATA / "pros.json").read_text(encoding="utf-8")).get("pros", []) if (DATA / "pros.json").exists() else []
    top_defaut = ""
    poteau_villes = []

    # --- départements et villes
    for d in deps:
        if only is not None and d["code"] not in only and d["code"] not in (DEP_DEFAUT, DEP_ACCUEIL):
            continue
        dep = json.loads((DATA / "departements" / f'{d["code"]}.json').read_text(encoding="utf-8"))
        dep["ecoles"] = [e for e in dep["ecoles"] if e["id"] not in FERMEES]
        for e in dep["ecoles"]:
            # Adresse corrigée à la main (data/tarifs.json, champ adresse) : déménagement plus récent que le fichier officiel
            if (TARIFS.get(e["id"]) or {}).get("adresse"):
                e["adresse"] = TARIFS[e["id"]]["adresse"]
            # Nom d'usage (enseigne) quand le fichier officiel donne la raison sociale ou un ancien nom (data/tarifs.json, champ nom)
            if (TARIFS.get(e["id"]) or {}).get("nom") and TARIFS[e["id"]]["nom"] != e["nom"]:
                e["nom_officiel"], e["nom"] = e["nom"], TARIFS[e["id"]]["nom"]
            pa = PARTENAIRES.get(e["id"])
            if pa:
                e["partenaire"] = True
                for k in ("code_promo", "reduction"):
                    if pa.get(k):
                        e[k] = pa[k]
        res = classer(dep)
        rows = res["rows"]
        nb = len(rows)
        if not nb:
            continue
        search_deps.append([d["code"], d["nom"], d["url"], nb])
        if d["code"] == DEP_ACCUEIL:
            LH = Links(depuis(""), explicit)
            top_defaut = "".join(ligne(r, res["moyenne"], "compact", avec_prix=res["avec_prix"],
                                       href=f'{LH(d["url"])}#ae-{esc(r["e"]["id"])}') for r in rows[:5])
        if only is not None and d["code"] not in only:
            continue
        stats["departements"] += 1
        badges["deps"][d["code"]] = d["url"]
        (out_dir / "badges").mkdir(exist_ok=True)
        # Rang de chaque auto-école (affiché dans le compte des pros) : {agrément: [rang, nb, indice]}
        (out_dir / "data" / "rangs").mkdir(parents=True, exist_ok=True)
        (out_dir / "data" / "rangs" / f'{d["code"]}.json').write_text(
            json.dumps({r["e"]["id"]: [r["rang"], nb, r["indice"]] for r in rows}, separators=(",", ":")), encoding="utf-8")
        for r in rows[:TOP_BADGE]:
            badges["top"][r["e"]["id"]] = [r["rang"], nb]
            (out_dir / "badges" / f'{r["e"]["id"]}.svg').write_text(
                badge_svg(r["e"], r["rang"], nb, d["nom"], d["code"], mois_badge), encoding="utf-8")
        path = d["url"]
        L = Links(depuis(path), explicit)

        # villes du département
        villes = {}
        for e in dep["ecoles"]:
            villes.setdefault(e["ville"], []).append(e)
        rank_by_id = {r["e"]["id"]: r for r in rows}
        ville_pages = {}
        used = set()
        for v, ecoles in villes.items():
            classees = [rank_by_id[e["id"]] for e in ecoles if e["id"] in rank_by_id]
            cps = sorted({e["cp"] for e in ecoles})
            nom = ville_affichee(v)
            if len(ecoles) >= VILLE_MIN and classees:
                s = slug(nom)
                if s in used:
                    s = f"{s}-{cps[0]}"
                used.add(s)
                ville_pages[v] = {"nom": nom, "slug": s, "url": f'{path}{s}/', "ecoles": ecoles, "classees": classees, "cps": cps}
            # [nom, codes postaux, département, slug de la page ville ("" = pas de page : on filtre la page département), nb]
            search_villes.append([nom, " ".join(cps), d["code"], ville_pages[v]["slug"] if v in ville_pages else "", len(ecoles)])

        if d["code"] == DEP_DEFAUT:
            poteau_villes = sorted(ville_pages.values(), key=lambda x: (-len(x["ecoles"]), x["nom"]))[:4]

        # page département
        sans_taux = [e for e in dep["ecoles"] if "taux" not in e]
        crumbs = [("Accueil", ""), ("Auto-écoles", "auto-ecoles/"), (f'{d["nom"]} ({d["code"]})', None)]
        ville_links = "".join(
            f'<li><a href="{L(vp["url"])}">{esc(vp["nom"])}</a><span>{len(vp["ecoles"])}</span></li>'
            for vp in sorted(ville_pages.values(), key=lambda x: (-len(x["ecoles"]), x["nom"])))
        dep_options = "".join(
            f'<option value="{esc(x["url"])}"{" selected" if x["code"] == d["code"] else ""}>{esc(x["nom"])} ({esc(x["code"])})</option>'
            for x in deps if x["nb_taux"])
        price_note = (f'{plural(res["nb_prix"], "auto-école a", "auto-écoles ont")} des prix déclarés par les élèves dans ce département.'
                      if res["avec_prix"] else
                      "Aucun prix déclaré pour l'instant dans ce département : l'indice se base sur la réussite. Le coût réel apparaîtra avec les déclarations des élèves.")
        nb_acc = sum(1 for r in rows if accelere(r["e"]) is not None)
        acc_attr = "" if nb_acc else " disabled"
        acc_note = "" if nb_acc else ' <span class="small">(pas encore d\'info dans ce département)</span>'
        nb_pas = sum(1 for r in rows if passerelle(r["e"]) is not None)
        pas_attr = "" if nb_pas else " disabled"
        pas_note = "" if nb_pas else ' <span class="small">(pas encore d\'info dans ce département)</span>'
        champ_budget = garder_inconnus = ""
        if FILTRE_BUDGET:
            champ_budget = ('        <div class="field">\n'
                            '          <label for="f-budget">Budget maximum : <output id="f-budget-out" for="f-budget">pas de limite</output></label>\n'
                            '          <input id="f-budget" type="range" min="800" max="3000" step="50" value="3000">\n'
                            '        </div>\n')
            garder_inconnus = ('        <label class="check-inline crit-unknown" for="f-unknown">\n'
                               '          <input id="f-unknown" type="checkbox" checked>\n'
                               "          Garder les auto-écoles dont le prix n'est pas encore déclaré\n"
                               '        </label>\n')
        unranked = ""
        if sans_taux:
            items = "".join(f'<li data-q="{esc(norm(e["nom"] + " " + ville_affichee(e["ville"]) + " " + e["cp"]))}"><strong>{esc(e["nom"])}</strong><span>{esc(ville_affichee(e["ville"]))}</span></li>'
                            for e in sorted(sans_taux, key=lambda e: (e["ville"], e["nom"])))
            unranked = f'''<details class="disclose unranked" id="unranked">
      <summary>{plural(len(sans_taux), "auto-école", "auto-écoles")} sans taux de réussite publié</summary>
      <p class="small">Elles enseignent le permis B, mais n'ont pas encore de taux publié, souvent parce qu'elles sont récentes ou présentent peu d'élèves. Elles ne sont donc pas classées.</p>
      <ul class="unranked-list">{items}</ul>
    </details>'''
        villes_block = f'''<section class="block" id="villes" aria-labelledby="villes-title">
    <h2 id="villes-title">Auto-écoles par {mot_villes(d["code"])} {esc(en_dep(d["nom"]))}</h2>
    <nav class="raccourcis" aria-label="Raccourcis">
      <a class="btn btn-ghost btn-small" href="#classement"><span aria-hidden="true">↑&nbsp;</span>Auto-écoles du département</a>
      <a class="btn btn-ghost btn-small" href="#declarer"><span aria-hidden="true">↓&nbsp;</span>Tu as passé ton permis récemment ?</a>
    </nav>
    <ul class="city-links">{ville_links}</ul>
  </section>''' if ville_links else ""
        # Raccourcis sous les filtres : la liste des villes et le formulaire de prix sont tout en bas de la page.
        lien_villes = (f'\n    <a class="btn btn-ghost btn-small" href="#villes"><span aria-hidden="true">↓&nbsp;</span>Auto-écoles par {mot_villes(d["code"])}</a>'
                       if ville_links else "")
        raccourcis = f'''<nav class="raccourcis raccourcis-haut" aria-label="Raccourcis">{lien_villes}
    <a class="btn btn-ghost btn-small" href="#declarer"><span aria-hidden="true">↓&nbsp;</span>Tu as passé ton permis récemment ?</a>
  </nav>'''
        title = f'Auto-écoles {d["nom"]} ({d["code"]}) : classement et taux de réussite | Créno'
        best = rows[0]["e"]
        description = (f'Compare les {nb} auto-écoles du {d["code"]} sur leur taux de réussite officiel au permis B. '
                       f'Réussite moyenne au 1er passage : {pct(res["moyenne"])}. N°1 : {best["nom"]} ({pct(best["taux"])}).')
        body = f'''<div class="wrap stack-lg page-pad">
  {fil_ariane(L, crumbs)}
  <header class="view-head">
    <h1>Auto-écoles {esc(en_dep(d["nom"]))} ({esc(d["code"])})</h1>
    <p class="lede">Classement des {plural(nb, "auto-école", "auto-écoles")} du département qui ont un taux de réussite officiel au permis B. Réussite moyenne au 1er passage : {pct(res["moyenne"])}, contre {pct(meta["moyenne_nationale"])} en France.</p>
  </header>

  <form class="filters" id="filters" onsubmit="return false" data-js-only hidden>
    <div class="field field-search">
      <label for="f-search">Ville, code postal ou nom</label>
      <input id="f-search" type="search" placeholder="Ex. {esc(ville_affichee(rows[0]["e"]["ville"]))}" autocomplete="off">
    </div>
    <details class="more-filters" open>
      <summary>Plus de filtres</summary>
      <div class="more-grid">
        <div class="field">
          <label for="f-zone">Département</label>
          <select id="f-zone">{dep_options}</select>
        </div>
{champ_budget}        <div class="field">
          <label for="f-sort">Trier par</label>
          <select id="f-sort">
            <option value="indice">Indice Créno</option>
            <option value="taux">Taux de réussite</option>
            <option value="cout">Coût réel le plus bas</option>
          </select>
        </div>
        <fieldset class="crit">
          <legend>Seulement les auto-écoles qui proposent</legend>
          <label class="check-inline" for="f-1euro"><input id="f-1euro" type="checkbox" data-label="permis1euro"> Le permis à 1 € par jour</label>
          <label class="check-inline" for="f-qualite"><input id="f-qualite" type="checkbox" data-label="qualite"> Le label qualité</label>
          <label class="check-inline" for="f-aac"><input id="f-aac" type="checkbox" data-label="aac"> La conduite accompagnée</label>
          <label class="check-inline" for="f-cs"><input id="f-cs" type="checkbox" data-label="cs"> La conduite supervisée</label>
          <label class="check-inline" for="f-acc"><input id="f-acc" type="checkbox" data-label="accelere"{acc_attr}> La formation accélérée{acc_note}</label>
          <label class="check-inline" for="f-pas"><input id="f-pas" type="checkbox" data-label="passerelle"{pas_attr}> La passerelle boîte auto → boîte manuelle{pas_note}</label>
        </fieldset>
{garder_inconnus}      </div>
    </details>
  </form>
  {raccourcis}

  <div class="summary-block" id="classement">
    <p class="zone-summary" id="zone-summary" aria-live="polite">{plural(nb, "auto-école classée", "auto-écoles classées")} dans le {esc(d["code"])}.</p>
    <p class="small">{price_note} Données de la Sécurité routière, fichier du {date_import}. <a href="{L("methode/")}">Comment on calcule l'indice</a></p>
    <p class="rank-hint">Touche une auto-école pour la contacter : téléphone, itinéraire ou message tout prêt. Le permis demande au moins 20 heures de conduite (13 h en boîte automatique) : c'est souvent ce que comprend le forfait, les heures en plus se paient à l'unité.</p>
  </div>
  {mises_en_avant(L, rows, nb, d["code"], path)}
  <ol class="ranking" id="ranking" data-dynamic>
    {"".join(ligne(r, res["moyenne"], "complet", avec_prix=res["avec_prix"]) for r in rows)}
  </ol>
  <p class="empty" id="ranking-empty" hidden>Aucune auto-école ne correspond. Retire un filtre{" ou monte ton budget" if FILTRE_BUDGET else ""}.</p>
  <button class="btn btn-ghost" type="button" id="ranking-more" hidden>Afficher plus</button>
  {unranked}{moniteurs_section(L, pros, d["code"], en_dep(d["nom"]))}
  {villes_block}
  {formulaire_prix(d, dep["ecoles"])}
  <nav class="raccourcis raccourcis-bas" aria-label="Haut de page">
    <a class="btn btn-ghost btn-small" href="#top"><span aria-hidden="true">↑&nbsp;</span>Remonter tout en haut</a>
  </nav>
</div>'''
        jsonld = [jsonld_ariane([("Accueil", ""), ("Auto-écoles", "auto-ecoles/"), (f'{d["nom"]} ({d["code"]})', path)]),
                  jsonld_liste(rows, f'Auto-écoles {en_dep(d["nom"])} classées par Créno')]
        write(path, page(L, path, "departement", title, description, body, jsonld, "auto-ecoles", d["code"]),
              0.8 if d["code"] in IDF else 0.7)

        # pages ville
        autres = sorted(ville_pages.values(), key=lambda x: (-len(x["ecoles"]), x["nom"]))
        for v, vp in ville_pages.items():
            stats["villes"] += 1
            vpath = vp["url"]
            LV = Links(depuis(vpath), explicit)
            cl = sorted(vp["classees"], key=lambda r: r["rang"])
            n_ok = sum(r["e"]["presentes"] for r in cl)
            moy_v = sum(r["e"]["taux"] * r["e"]["presentes"] for r in cl) / n_ok
            sans = [e for e in vp["ecoles"] if e["id"] not in rank_by_id]
            cps = ", ".join(vp["cps"])
            vcrumbs = [("Accueil", ""), ("Auto-écoles", "auto-ecoles/"), (f'{d["nom"]} ({d["code"]})', path), (vp["nom"], None)]
            comp = "au-dessus de" if moy_v > res["moyenne"] + 0.005 else ("en dessous de" if moy_v < res["moyenne"] - 0.005 else "comme")
            sans_html = ""
            if sans:
                items = "".join(f'<li><strong>{esc(e["nom"])}</strong><span>{esc(e.get("adresse", ""))}</span></li>' for e in sans)
                sans_html = f'''<section class="block" aria-labelledby="sans-title">
    <h2 id="sans-title">Sans taux de réussite publié</h2>
    <p class="small">Ces auto-écoles enseignent le permis B à {esc(vp["nom"])}, mais n'ont pas encore de taux publié. Elles ne sont pas classées.</p>
    <ul class="unranked-list">{items}</ul>
  </section>'''
            others = "".join([f'<li><a href="{LV(o["url"])}">{esc(o["nom"])}</a><span>{len(o["ecoles"])}</span></li>'
                              for o in autres if o["url"] != vpath][:16])
            loc = loueurs_html(LV, loueurs, d["code"])
            loueurs_block = f'<ul class="renters">{loc}</ul>{MENTION_LOUEURS}' if loc else ""
            vtitle = f'Auto-écoles à {vp["nom"]} ({vp["cps"][0]}) : taux de réussite et classement | Créno'
            best = cl[0]["e"]
            vdesc = (f'{plural(len(vp["ecoles"]), "auto-école enseigne", "auto-écoles enseignent")} le permis B à {vp["nom"]}. '
                     f'Réussite moyenne au 1er passage : {pct(moy_v)}. Meilleure : {best["nom"]} ({pct(best["taux"])}).')
            vbody = f'''<div class="wrap stack-lg page-pad">
  {fil_ariane(LV, vcrumbs)}
  <header class="view-head">
    <h1>Auto-écoles à {esc(vp["nom"])}</h1>
    <p class="lede">{plural(len(vp["ecoles"]), "auto-école enseigne", "auto-écoles enseignent")} le permis B à {esc(vp["nom"])} ({esc(cps)}). Réussite moyenne au 1er passage : {pct(moy_v)}, {comp} la moyenne du département ({pct(res["moyenne"])}).</p>
  </header>
  <p class="rank-hint">Touche une auto-école pour la contacter : téléphone, itinéraire ou message tout prêt. Le permis demande au moins 20 heures de conduite (13 h en boîte automatique) : c'est souvent ce que comprend le forfait, les heures en plus se paient à l'unité.</p>
  {mises_en_avant(LV, cl, nb, d["code"], path, v)}
  {filtres_ville(cl)}
  <ol class="ranking ranking-city">
    {"".join(ligne(r, res["moyenne"], "ville", nb, d["code"], res["avec_prix"], decl_href=f'{LV(path)}?ae={esc(r["e"]["id"])}#declarer') for r in cl)}
  </ol>
  <p class="small">Le rang compare chaque auto-école à toutes celles du {esc(d["code"])}. Données de la Sécurité routière, fichier du {date_import}. <a href="{LV("methode/")}">Comment on calcule l'indice</a></p>
  {sans_html}
  <section class="block note-block" aria-labelledby="cl-title">
    <h2 id="cl-title">Passer le permis en candidat libre près de {esc(vp["nom"])}</h2>
    <p>Sans forfait : tu t'entraînes avec un proche, tu réserves toi-même ta date d'examen et tu loues une voiture à double commande pour le jour J.</p>
    {loueurs_block}
    <a class="link-strong" href="{LV("candidat-libre/")}">Comment passer le permis en candidat libre</a>
  </section>{moniteurs_section(LV, pros, d["code"], "près de " + vp["nom"])}
  <section class="block" aria-labelledby="autres-title">
    <h2 id="autres-title">{"Autres arrondissements de Paris" if d["code"] == "75" else f'Autres villes en {esc(d["nom"])}'}</h2>
    <ul class="city-links">{others}</ul>
    <a class="link-strong" href="{LV(path)}">Tout le classement du {esc(d["code"])}</a>
  </section>
  <section class="block" aria-labelledby="decl-cta">
    <h2 id="decl-cta">Tu as passé ton permis à {esc(vp["nom"])} ?</h2>
    <p>Dis combien tu as vraiment payé : ça aide les prochains élèves à choisir.</p>
    <a class="btn" href="{LV(path)}#declarer">Déclarer mon prix</a>
  </section>
</div>'''
            vjsonld = [jsonld_ariane([("Accueil", ""), ("Auto-écoles", "auto-ecoles/"), (f'{d["nom"]} ({d["code"]})', path), (vp["nom"], vpath)]),
                       jsonld_liste(cl, f'Auto-écoles à {vp["nom"]}')]
            write(vpath, page(LV, vpath, "ville", vtitle, vdesc, vbody, vjsonld, "auto-ecoles", d["code"]),
                  0.6 if d["code"] in IDF else 0.5)

    # --- liste des départements
    path = "auto-ecoles/"
    L = Links(depuis(path), explicit)
    shown = [d for d in deps if d["nb_taux"]]
    body = f'''<div class="wrap stack-lg page-pad">
  {fil_ariane(L, [("Accueil", ""), ("Auto-écoles", None)])}
  <header class="view-head">
    <h1>Classement des auto-écoles par département</h1>
    <p class="lede">{common["nb_classees"]} auto-écoles ont un taux de réussite officiel au permis B. Choisis ton département ou cherche ta ville.</p>
  </header>
  <div class="finder-band">{recherche(L, prefill=True)}</div>
  <section class="block" aria-labelledby="idf2-title">
    <h2 id="idf2-title">Île-de-France</h2>
    <ul class="dep-grid">{"".join(dep_card(L, deps_by_code[c]) for c in IDF if c in deps_by_code)}</ul>
  </section>
  <section class="block" aria-labelledby="all-title">
    <h2 id="all-title">Tous les départements</h2>
    <ul class="dep-grid dep-grid-dense">{"".join(dep_card(L, d) for d in shown if d["code"] not in IDF)}</ul>
  </section>
</div>'''
    write(path, page(L, path, "departements", "Classement des auto-écoles par département | Créno",
                     f'Trouve la meilleure auto-école de ton département : {common["nb_classees"]} auto-écoles comparées sur leur taux de réussite officiel au permis B.',
                     body, [jsonld_ariane([("Accueil", ""), ("Auto-écoles", path)])], "auto-ecoles"), 0.9)

    # --- accueil
    L = Links("", explicit)
    dd = deps_by_code[DEP_DEFAUT]
    da = deps_by_code[DEP_ACCUEIL]
    accueil = fill((TPL / "accueil.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, "recherche": recherche(L), "top_defaut": top_defaut,
        "dep_defaut_en": "à Paris" if da["code"] == "75" else f'en {da["nom"]}',
        "dep_defaut_url": da["url"] + ("index.html" if explicit else ""),
        "dep_defaut_nb": fr_int(da["nb_taux"]), "dep_defaut_moyenne": pct(da["moyenne"]),
        "deps_idf": "".join(dep_card(L, deps_by_code[c]) for c in IDF if c in deps_by_code),
        "poteau": poteau(L, poteau_villes, dd["nom"]), "prix_pack": esc(PRIX_PACK),
    })
    if explicit:
        accueil = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', accueil)
    write("", page(L, "", "accueil", "Créno : compare les auto-écoles et le vrai prix du permis",
                   f'Taux de réussite officiels de {common["nb_classees"]} auto-écoles, coût réel du permis, conseils pour passer en candidat libre. Gratuit et indépendant.',
                   accueil, [{"@context": "https://schema.org", "@type": "WebSite", "name": "Créno",
                              "alternateName": ["Créno permis", "crénopermis.fr"], "url": SITE_URL + "/", "inLanguage": "fr-FR"},
                             {"@context": "https://schema.org", "@type": "Organization", "name": "Créno", "url": SITE_URL + "/",
                              "logo": SITE_URL + "/assets/icone-creno-180.png"}]), 1.0)

    # --- pages fixes
    fixes = [
        ("candidat-libre/", "candidat-libre.html", "candidat-libre", "Passer le permis en candidat libre : étapes, voiture, date d'examen | Créno",
         "Comment passer le permis B en candidat libre : NEPH, RdvPermis, accompagnateur, location d'une voiture à double commande, et le test pour savoir si tu peux.",
         "Candidat libre", 0.8),
        ("cout-du-permis/", "cout-du-permis.html", "cout-du-permis", "Prix du permis de conduire : calcule le coût réel de ton devis | Créno",
         "Calcule ce que ton permis va vraiment coûter : forfait, heures en plus, frais d'examen. Compare avec ton budget.",
         "Coût du permis", 0.8),
        ("examen/", "examen.html", "examen", "Jour de l'examen du permis : la checklist du candidat libre | Créno",
         "Ce qu'il faut avoir le jour de l'examen pratique du permis B en candidat libre, quand arrive le résultat, et que faire en cas d'échec.",
         "Jour de l'examen", 0.6),
        ("methode/", "methode.html", None, "Méthode du classement des auto-écoles | Créno",
         "Comment Créno classe les auto-écoles : taux de réussite officiel au 1er passage, coût réel déclaré par les élèves, formule publique.",
         "Méthode", 0.4),
        ("confidentialite/", "confidentialite.html", None, "Confidentialité | Créno",
         "Ce que Créno garde quand tu remplis un formulaire, et pourquoi.", "Confidentialité", 0.2),
        ("alertes/", "alertes.html", "alertes", "Alertes places d'examen du permis, partagées par les candidats | Créno",
         "Sois prévenu par e-mail quand un candidat signale des places d'examen du permis dans ton département. Signale toi aussi les places que tu vois.",
         "Alertes places", 0.8),
        ("pack-candidat-libre/", "pack.html", "pack", "Pack candidat libre : le guide complet pour passer le permis sans auto-école | Créno",
         "Dossier, accompagnateur, voiture double commande, programme en 12 séances en boîte manuelle ou automatique, examen blanc sur 31 points, jour J.",
         "Pack candidat libre", 0.8),
        ("moniteurs/", "moniteurs.html", None, "Moniteur pour examen blanc ou présentation à l'examen du permis | Créno",
         "Faire appel à un moniteur dans les règles : examen blanc, heures à l'unité, présentation à l'examen par une auto-école agréée.",
         "Moniteurs", 0.6),
        ("contact/", "contact.html", "contact", "Nous contacter | Créno",
         "Une question sur ton permis ou sur Créno, une erreur sur une fiche : écris-nous, élève ou pro, on te répond.",
         "Nous contacter", 0.3),
        ("pro/", "pro.html", "pro", "Créno pour les auto-écoles, moniteurs et loueurs | Créno",
         "Badge du top 10, demandes d'élèves, référencement des loueurs de voitures à double commande : ce que Créno apporte aux pros.",
         "Espace pros", 0.5),
        ("mentions-legales/", "mentions-legales.html", None, "Mentions légales | Créno",
         "Éditeur, hébergement et sources des données de Créno.", "Mentions légales", 0.1),
        ("cgv/", "cgv.html", None, "Conditions de vente | Créno",
         "Conditions de vente du Pack candidat libre et de l'abonnement aux Alertes.", "Conditions de vente", 0.1),
    ]
    etats = [
        ("alertes/confirmer/", "Confirmation de ton alerte", "confirmer", "Confirmation en cours…", "alertes/", "Revenir aux alertes"),
        ("alertes/merci/", "Merci pour ton paiement", "paiement", "Vérification du paiement…", "alertes/", "Revenir aux alertes"),
        ("alertes/desabonner/", "Arrêter les alertes", "desabonner", "Désabonnement en cours…", "alertes/", "Revenir aux alertes"),
        ("pro/demandes/fermer/", "Fermer ma demande", "fermer", "Fermeture de ta demande…", "annonces/", "Revenir aux annonces"),
        ("pack-candidat-libre/acces/", "Ton Pack candidat libre", "pack", "Vérification de ton achat…", "candidat-libre/", "Revenir au guide candidat libre"),
    ]
    contact_txt = (f'Écris à <a href="mailto:{esc(CONTACT)}">{esc(CONTACT)}</a>.' if CONTACT
                   else "L'adresse de contact sera indiquée ici dès l'ouverture des formulaires.")
    a_completer = '<span class="todo">à compléter</span>'
    ed = {k: (EDITEUR.get(k) or "").strip() for k in ("nom", "statut", "adresse", "siren", "directeur_publication")}
    editeur_html = (
        f'<p>Nom ou raison sociale : {esc(ed["nom"]) or a_completer}{(", " + esc(ed["statut"])) if ed["statut"] else ""}<br>'
        f'Adresse : {esc(ed["adresse"]) or a_completer}<br>'
        f'SIREN : {esc(ed["siren"]) or a_completer}<br>'
        f'Directeur de la publication : {esc(ed["directeur_publication"] or ed["nom"]) or a_completer}<br>'
        f'Contact : {(f"<a href=\"mailto:{esc(CONTACT)}\">{esc(CONTACT)}</a>") if CONTACT else a_completer}</p>')
    mediateur_html = (f"Médiateur de la consommation : {esc(MEDIATEUR)}." if MEDIATEUR
                      else f"Médiateur de la consommation : {a_completer}.")
    if ALERTES_PAYANTES:
        offre_alertes = (f"<strong>{ESSAI_ALERTES} jours gratuits</strong>, sans carte bancaire. Ensuite, si tu veux continuer : "
                         f"{esc(PRIX_ALERTES)} par mois, sans engagement.")
        bouton_alertes = f"Essayer {ESSAI_ALERTES} jours gratuits"
        faq_prix = (f'<details><summary>Combien ça coûte ?</summary><p>Les {ESSAI_ALERTES} premiers jours sont gratuits et tu ne donnes '
                    f'pas ta carte bancaire. Quelques jours avant la fin de l\'essai, tu reçois un e-mail : si tu veux continuer, '
                    f'tu t\'abonnes pour {esc(PRIX_ALERTES)} par mois sur la page sécurisée de Stripe. Sinon, tu ne fais rien : '
                    f'les alertes s\'arrêtent et rien n\'est prélevé.</p></details>'
                    f'<details><summary>Comment arrêter l\'abonnement ?</summary><p>En un clic, avec le lien « Ne plus recevoir '
                    f'd\'alertes » en bas de chaque e-mail. L\'abonnement s\'arrête tout de suite et tu n\'es plus prélevé. '
                    f'Aucun engagement de durée.</p></details>')
    else:
        offre_alertes = ("<strong>Gratuit pour un département.</strong> Tu confirmes ton e-mail en un clic, et c'est parti. "
                         "Avec le pack, tu suis tous les départements que tu veux.")
        bouton_alertes = "Suivre mon département"
        faq_prix = ('<details><summary>C\'est vraiment gratuit ?</summary><p>Oui, pour un département à la fois. Si tu choisis un autre '
                    'département, il remplace le premier. Pour en suivre plusieurs en même temps (utile si tu es prêt à passer l\'examen '
                    'loin de chez toi), prends le <a href="../pack-candidat-libre/">Pack candidat libre</a>. Si un jour les alertes '
                    'deviennent payantes, tu seras prévenu par e-mail à l\'avance, et rien ne sera jamais prélevé sans ton accord.</p></details>')
    if ALERTES_PAYANTES:
        cgv = {
            "cgv_lede": "le Pack candidat libre, les examens blancs du code, l'abonnement aux Alertes et Créno Pro pour les pros.",
            "cgv_offre_alertes": (f"<li><strong>Alertes places d'examen</strong> : des e-mails envoyés quand des candidats signalent des places "
                                  f"d'examen dans le département choisi. Les {ESSAI_ALERTES} premiers jours sont gratuits, sans carte bancaire et "
                                  f"sans engagement. Pour continuer ensuite, abonnement de {esc(PRIX_ALERTES)} TTC par mois, renouvelé chaque mois "
                                  f"jusqu'à ce que tu l'arrêtes. Aucun abonnement ne commence sans ton accord.</li>"),
            "cgv_paiement_alertes": " L'abonnement aux alertes est prélevé chaque mois, à la date anniversaire de ton abonnement.",
            "cgv_resil_alertes": (
                '\n  <section class="block" aria-labelledby="cgv-resil">\n'
                '    <h2 id="cgv-resil">Arrêter l\'abonnement aux alertes</h2>\n'
                '    <p>Tu peux l\'arrêter à tout moment, sans frais et sans justification, en un clic : lien « Ne plus recevoir '
                'd\'alertes » en bas de chaque e-mail. L\'arrêt prend effet tout de suite : aucun nouveau prélèvement n\'a lieu. '
                'Le mois en cours déjà payé n\'est pas remboursé, sauf si tu exerces ton droit de rétractation.</p>\n'
                '  </section>\n'),
            "cgv_retract_alertes": ("<p><strong>Abonnement aux alertes :</strong> le service commence dès le paiement, à ta demande (case à cocher "
                                    "avant de payer). Tu peux te rétracter dans les 14 jours en nous écrivant ; tu es alors remboursé, moins le "
                                    "montant correspondant à la période déjà fournie (article L221-25 du Code de la consommation).</p>"),
        }
    else:
        cgv = {
            "cgv_lede": "le Pack candidat libre, les examens blancs du code, et Créno Pro pour les pros. Les alertes places d'examen sont gratuites pour un département.",
            "cgv_offre_alertes": ("<li><strong>Alertes places d'examen</strong> : gratuites pour un département à la fois (le pack permet d'en suivre "
                                  "plusieurs), aucun paiement n'est demandé. Si elles deviennent "
                                  "payantes un jour, tu seras prévenu à l'avance et rien ne sera prélevé sans ton accord.</li>"),
            "cgv_paiement_alertes": "",
            "cgv_resil_alertes": "",
            "cgv_retract_alertes": "",
        }
    noms_deps = {d["code"]: d["nom"] for d in deps}

    def onglets_pack(L, actif):
        cur = ' aria-current="page"'
        liens = "".join(f'<a href="{L(p)}"{cur if k == actif else ""}>{esc(lbl)}</a>' for p, lbl, k in ONGLETS_PACK)
        return f'<nav class="code-onglets pack-onglets" aria-label="Le pack">{liens}</nav>'

    def choix_parcours(L, actif):
        """Les deux sortes de parcours côte à côte, pour ne jamais les confondre : examen (bleu) et apprendre à conduire (vert)."""
        cartes = [("examen", "pack-candidat-libre/parcours/", "Parcours d'examen", "Autour de ton centre, environ 30 min, comme le jour J"),
                  ("libre", "pack-candidat-libre/mon-parcours/", "Apprendre à conduire", "D'où tu veux, durée libre : 30 min, 1 h, 3 h")]
        return ('<nav class="choix-parcours" aria-label="Quel parcours veux-tu ?">' + "".join(
            f'<a class="cp-{k}" href="{L(p)}"{" aria-current=" + chr(34) + "page" + chr(34) if k == actif else ""}><strong>{esc(t)}</strong><span>{esc(d)}</span></a>'
            for k, p, t, d in cartes) + "</nav>")

    def section_parcours(L):
        """Parcours d'examen sur la page du pack : ouverts à tous (parcours_gratuits) ou réservés aux acheteurs."""
        par_dep = {}
        for c in sorted(PARCOURS_CENTRES + PARCOURS_ALIAS, key=lambda c: (c["dep"], c["ville"], c["id"])):
            par_dep.setdefault(c["dep"], []).append(c)
        if par_dep:
            liste = '<ul class="parcours-deps">' + "".join(
                f'<li><strong><span class="dep-code">{esc(d)}</span> {esc(noms_deps.get(d, ""))}</strong> '
                + " · ".join(esc(v) + (f" ({n} centres)" if n > 1 else "")
                             for v, n in dict.fromkeys((c["ville"], sum(1 for x in cs if x["ville"] == c["ville"])) for c in cs))
                + "</li>" for d, cs in sorted(par_dep.items())) + "</ul>"
        else:
            liste = "<p>Les premiers centres arrivent très bientôt.</p>"
        # recherche des centres (ville, commune, département, code postal), écrite dans la page : elle marche tout de suite,
        # même avant la réponse du serveur. Les centres connus sans parcours y sont aussi, marqués « pas encore prêt ».
        from parcours_examen import charger_centres
        nb = {c["id"]: c.get("nb", 0) for c in PARCOURS_CENTRES}
        tous = charger_centres(sorted(_json("data/centres_examen.json", {}).get("departements", {})))
        lieux = {c["id"]: c for c in tous}
        donnees = []
        def dep_du_cp(cp):  # « cp » n'est donné que pour un centre hors du département de ses candidats (Créteil pour Paris)
            if not cp:
                return ""
            if cp.startswith("97"):
                return cp[:3]
            if cp.startswith("20"):
                return "2A" if cp[2] in "01" else "2B"
            return cp[:2]
        for c in tous:
            hors = dep_du_cp(c.get("cp", ""))
            donnees.append({"i": c["id"], "v": c["ville"], "d": c["dep"], "c": c.get("commune", ""), "p": c.get("cp", ""),
                            "l": c.get("lieu", ""), "n": nb.get(c["id"], 0), "r": hors if hors != c["dep"] else ""})
        for a in PARCOURS_ALIAS:  # Paris passe aussi à Bobigny, Massy… : même centre, montré dans les deux départements
            cible = lieux.get(a["id"], {})
            donnees.append({"i": a["id"], "v": a["ville"], "d": a["dep"], "c": cible.get("commune", ""), "p": cible.get("cp", ""),
                            "l": cible.get("lieu", ""), "n": nb.get(a["id"], 0), "r": dep_du_cp(cible.get("cp", "")) or cible.get("dep", ""),
                            "a": 1})
        donnees = [{k: v for k, v in x.items() if v or k in ("i", "v", "d", "n")} for x in donnees]
        # le centre-ville « Paris » d'un alias n'est pas un vrai centre parisien : « r » = département où se trouve le centre
        recherche_json = json.dumps({"centres": donnees, "deps": {d: noms_deps.get(d, "") for d in sorted({x["d"] for x in donnees} | {x.get("r", "") for x in donnees} - {""})}},
                                    ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
        tries = sorted(PARCOURS_CENTRES, key=lambda c: c["id"])
        defaut = next((c["id"] for c in tries if c["dep"] == DEP_DEFAUT), tries[0]["id"] if tries else "")
        nb_prets = fr_int(len(PARCOURS_CENTRES))
        return fill((TPL / "parcours-section.html").read_text(encoding="utf-8"), {
            "root": L.root, "choix_parcours": choix_parcours(L, "examen"), "parcours_liste": liste, "parcours_recherche": recherche_json, "parcours_defaut": esc(defaut),
            "nb_centres_parcours": nb_prets, "prix_pack": esc(PRIX_PARCOURS + " par mois"),
            "parcours_gratuit": "1" if PARCOURS_GRATUITS else "0",
            "parcours_badge": "Nouveau · gratuit pour l'instant" if PARCOURS_GRATUITS else "Pack complet",
            "parcours_atouts_titre": "Ce que tu as avec les parcours" if PARCOURS_GRATUITS else "Avec l'abonnement, pour chaque centre",
            "parcours_garanties": "" if PARCOURS_GRATUITS else (
                '<ul class="parcours-garanties"><li>' + nb_prets + " centres prêts</li><li>Sans engagement</li>"
                "<li>Résiliable en 2 clics</li><li>Accès dès le paiement</li></ul>"),
            "parcours_vente": "" if PARCOURS_GRATUITS else vente_parcours(L, nb_prets, fr_int(len(tous)))})

    def vente_parcours(L, nb_prets, nb_tous):
        """Ce qui donne envie de prendre le pack (masqué pour un compte qui l'a déjà) : le coût d'un échec avec les VRAIS prix
        relevés par Créno (data/tarifs.json, data/loueurs.json), les 3 étapes, l'appel à acheter et les questions."""
        ecoles = _json("data/tarifs.json", {}).get("ecoles", {})
        def moyenne(champ):
            v = [(a, float(e[champ])) for a, e in ecoles.items() if isinstance(e, dict) and e.get(champ)]
            return (round(sum(x for _, x in v) / len(v)), len(v), {a[3:6] for a, _ in v}) if len(v) >= 5 else None
        def ou(deps3):  # agrément E + année + département sur 3 chiffres (078, 091…)
            return " d'Île-de-France" if deps3 and deps3 <= {"075", "077", "078", "091", "092", "093", "094", "095"} else ""
        cartes = []
        h = moyenne("prix_heure")
        if h:
            cartes.append(("Une heure de conduite en plus", f"{h[0]} €", f"en moyenne, d'après les prix affichés par {h[1]} auto-écoles{ou(h[2])}"))
        f = moyenne("frais_examen")
        if f:
            cartes.append(("Repasser l'examen avec une auto-école", f"{f[0]} €", f"de frais d'examen en moyenne, d'après {f[1]} auto-écoles{ou(f[2])}, sans compter les heures en plus"))
        for lo in loueurs:
            m = re.search(r"Jour de l'examen : dès (\d+) €", lo.get("prix", ""))
            if m:
                cartes.append(("Repasser en candidat libre", f"dès {m.group(1)} €", f"pour louer la voiture double commande le jour J, chez {esc(lo['nom'])} ({esc(lo.get('ville', ''))})"))
                break
        calcul = "".join(f'<li><span class="vc-quoi">{q}</span><strong>{v}</strong><span class="vc-src">{src}</span></li>' for q, v, src in cartes)
        calcul += (f'<li class="vc-pack"><span class="vc-quoi">Un mois de parcours d\'examen, Apprendre à conduire et guide compris</span><strong>{esc(PRIX_PARCOURS)}</strong>'
                   '<span class="vc-src">par mois, sans engagement : tu arrêtes après ton examen</span></li>')
        suite = L.root + "compte/?suite=" + "pack-candidat-libre/parcours/"
        formules = L("pack-candidat-libre/") + "?formule=parcours#acheter"
        faq = [
            ("Ce sont les parcours de l'inspecteur ?",
             "Non. L'inspecteur choisit son trajet le jour de l'examen, et il peut changer à chaque fois. Les parcours de Créno passent "
             "par les rues autour de ton centre, pour que tu y aies déjà roulé : ses giratoires, ses stops, ses priorités à droite."),
            ("C'est un abonnement ?",
             f"Oui : {esc(PRIX_PARCOURS)} par mois, sans engagement. Tu le prends quand ta date approche et tu l'arrêtes après "
             "ton examen, en 2 clics depuis ton compte. Tu gardes les parcours jusqu'à la fin du mois déjà payé, puis plus rien "
             f"n'est prélevé. Apprendre à conduire, le guide du candidat libre et les alertes sans limite sont compris."),
            ("Mon centre a déjà ses parcours ?",
             f"Cherche-le plus haut : {nb_prets} centres sur {nb_tous} sont prêts. S'il est marqué « pas encore prêt », ne t'abonne pas "
             f"pour ça : <a href=\"{L.root}contact/\">écris-nous</a> le lieu exact du départ, on l'ajoute après vérification."),
            ("Je suis en auto-école : ça me sert aussi ?",
             "Oui. Revois les parcours avant tes leçons et montre-les à ton moniteur pour travailler autour du centre. En conduite "
             "accompagnée ou supervisée, fais-les avec ton accompagnateur."),
            ("Comment on s'en sert dans la voiture ?",
             "Le passager tient le téléphone et lance le guidage : la voix annonce chaque virage, chaque stop et chaque giratoire. "
             "Le conducteur ne touche jamais le téléphone. Sur iPhone et iPad, enlève le mode silencieux : sinon Safari coupe la voix."),
        ]
        return (
            '<div class="parcours-vente" id="parcours-vente">'
            '<h3>Un examen raté, ça coûte combien ?</h3>'
            f'<ul class="vente-calcul">{calcul}</ul>'
            '<p class="small">Un échec, c\'est aussi une nouvelle place d\'examen à retrouver. Les parcours ne garantissent pas la réussite : '
            'ils t\'aident à arriver prêt, sur des rues que tu as déjà roulées.</p>'
            '<h3>Comment ça marche</h3><ol class="vente-etapes">'
            '<li><strong>Cherche ton centre</strong><span>et regarde gratuitement le début d\'un de ses parcours.</span></li>'
            f'<li><strong>Abonne-toi</strong><span>{esc(PRIX_PARCOURS)} par mois, sans engagement : les parcours de tous les centres s\'ouvrent tout de suite.</span></li>'
            '<li><strong>Entraîne-toi sur place</strong><span>avec ton accompagnateur, guidé rue par rue par la voix.</span></li></ol>'
            '<div class="vente-appel"><h3>Le jour J, les rues ne te surprendront plus</h3>'
            f'<p>Les parcours de {nb_prets} centres, Apprendre à conduire (tes parcours depuis chez toi), le guide du candidat libre et les alertes places : tout est dans le Pack complet.</p>'
            f'<div class="rank-actions"><a class="btn btn-signal" href="{formules}">Débloquer les parcours · {esc(PRIX_PARCOURS)} par mois</a></div>'
            f'<p class="small">Sans engagement, résiliable en 2 clics. Déjà abonné ? <a href="{suite}">Connecte-toi</a>.</p></div>'
            '<h3>Questions sur les parcours</h3><div class="vente-faq">'
            + "".join(f"<details><summary>{q}</summary><p>{r}</p></details>" for q, r in faq) + "</div></div>")

    for path, tpl, section, title, desc, crumb, prio in fixes:
        L = Links(depuis(path), explicit)
        body = fill((TPL / tpl).read_text(encoding="utf-8"), {
            **common, "root": L.root, "fil_ariane": fil_ariane(L, [("Accueil", ""), (crumb, None)]),
            "fil_ariane_clair": fil_ariane(L, [("Accueil", ""), (crumb, None)], "crumbs-dark"),
            "loueurs": loueurs_html(L, loueurs) or '<li><span>Aucune agence pour l\'instant.</span></li>',
            "mention_loueurs": MENTION_LOUEURS,
            "options_departements": options_deps, "formulaire_prix": formulaire_prix(deps=deps), "contact": contact_txt,
            "prix_pack": esc(PRIX_PACK), "prix_alertes": esc(PRIX_ALERTES), "essai_alertes": ESSAI_ALERTES,
            "offre_alertes": offre_alertes, "bouton_alertes": bouton_alertes,
            "faq_prix": faq_prix, "prix_creno_pro": esc(PRIX_CRENO_PRO), **cgv,
            "test_eligibilite_cl": test_eligibilite(L, L("pack-candidat-libre/")), "delai_dossier": DELAI_DOSSIER,
            "prix_pack_ddt": esc(PRIX_PACK_DDT), "prix_parcours": esc(PRIX_PARCOURS),
            "nb_centres_parcours": fr_int(len(PARCOURS_CENTRES)),
            "li_parcours": (f'<li><strong>Les parcours d\'examen</strong> autour de ton centre : {fr_int(len(PARCOURS_CENTRES))} centres déjà prêts '
                            f'(<a href="{L("pack-candidat-libre/parcours/")}">voir le tien</a>)</li>' if PARCOURS_CENTRES and not PARCOURS_GRATUITS else ""),
            "pack_onglets": onglets_pack(L, "formules") if path == "pack-candidat-libre/" else "",
            # les deux formules sont décrites dans leurs cartes (pack.html) : plus de phrase en plus au-dessus
            "formules_parcours": "",
            "ddt_parcours": " (guide, parcours d'examen et alertes)" if PARCOURS_CENTRES and not PARCOURS_GRATUITS else "",
            "redirection_parcours": (
                # anciens liens vers les parcours (page du pack + #parcours, #centre-…, ?perso=, ?rues=) : vers leur onglet
                '<script>(function(){var h=location.hash,s=location.search;if(/^#(parcours|centre-)/.test(h)||/[?&](perso|rues)=/.test(s))'
                f'location.replace("{L("pack-candidat-libre/parcours/")}"+s+(h==="#parcours"?"":h))}})()</script>'
                if PARCOURS_CENTRES and path == "pack-candidat-libre/" else ""),
            "pas_parcours": ("<li>Les parcours d'entraînement ne sont pas ceux de l'inspecteur : il choisit son trajet le jour J. "
                             "Ils servent à t'entraîner sur les rues autour du centre.</li>" if PARCOURS_CENTRES and not PARCOURS_GRATUITS else ""),
            # depuis le 28 décembre 2026, les parcours sont dans l'abonnement (cgv.html) ; le pack acheté avant les garde
            "cgv_parcours": (". Acheté avant le 29 décembre 2026 (14,99 €), il comprend aussi, sans abonnement, l'accès aux parcours "
                             "d'entraînement décrits ci-dessous" if PARCOURS_CENTRES and not PARCOURS_GRATUITS else ""),
            # Parcours payants : ils sont, comme le guide, un contenu numérique fourni tout de suite (rétractation, L221-28).
            "case_contenus": ("le guide et les parcours d'entraînement tout de suite après le paiement et je renonce à mon droit de "
                              "rétractation pour ces contenus numériques" if PARCOURS_CENTRES and not PARCOURS_GRATUITS else
                              "le guide tout de suite après le paiement et je renonce à mon droit de rétractation pour ce contenu numérique"),
            "cgv_retract_pack": ("<strong>Le guide et les parcours d'entraînement :</strong> ce sont des contenus "
                                 "numériques fournis tout de suite. Avant de payer le pack ou l'abonnement, tu demandes à y accéder "
                                 "immédiatement et tu renonces à ton droit de rétractation pour eux" if PARCOURS_CENTRES and not PARCOURS_GRATUITS else
                                 "<strong>Le guide :</strong> c'est un contenu numérique fourni tout de suite. Avant "
                                 "de payer, tu demandes à y accéder immédiatement et tu renonces à ton droit de rétractation pour le guide"),
            "hero_parcours": ('<p class="hero-sub"><a class="lien-clair" href="' + L("pack-candidat-libre/parcours/") + '">Nouveau : les '
                              'parcours d\'examen autour de ton centre, sur la vraie carte' + (', gratuits pour l\'instant' if PARCOURS_GRATUITS else '')
                              + ' →</a></p>' if PARCOURS_CENTRES and path == "pack-candidat-libre/" else ""),
            "contact_direct": (f'<p class="small">Tu préfères un e-mail ? Écris à <a href="mailto:{esc(CONTACT)}">{esc(CONTACT)}</a>.</p>'
                               if CONTACT else ""),
            "pros": pros_html(L, pros), "vitrine_exemple": vitrine_html(L, VITRINE_EXEMPLE, exemple=True), "editeur": editeur_html, "mediateur": mediateur_html,
            "nb_pages_villes": fr_int(stats["villes"]), "nb_pages_deps": fr_int(stats["departements"]),
        })
        if explicit:
            body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
        write(path, page(L, path, section or "autre", title, desc, body,
                         [jsonld_ariane([("Accueil", ""), (crumb, path)])], section), prio)

    # --- le code : accueil, fiches de révision (avec les panneaux), examens blancs, inscription à l'examen
    def onglets_code(L, actif):
        cur = ' aria-current="page"'
        liens = "".join(f'<a href="{L(p)}"{cur if k == actif else ""}>{esc(lbl)}</a>' for p, lbl, k in ONGLETS_CODE)
        return f'<nav class="code-onglets" aria-label="Le code">{liens}</nav>'

    def img_panneau(L, code, alt, taille=72):
        if not (ROOT / "assets" / "panneaux" / f"{code}.svg").exists():
            return ""
        return (f'<img class="pan-img" src="{L.root}assets/panneaux/{esc(code)}.svg" alt="{esc(alt)}" '
                f'width="{taille}" height="{taille}" loading="lazy" decoding="async">')

    def fix_explicit(body):
        if explicit:
            return re.sub(r'href="((?:\\.\\./)*[a-z0-9\\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
        return body

    fiches = CODE_FICHES["fiches"]
    pans = [p for p in CODE_PANNEAUX["panneaux"] if (ROOT / "assets" / "panneaux" / f'{p["code"]}.svg').exists()]
    # le cours complet (data/code/cours.json) : chaque leçon est une fiche (ou la page des panneaux), lue dans l'ordre d'un manuel
    CHAPS = CODE_COURS.get("chapitres", [])
    titres_lecons = {**{f["slug"]: f["titre"] for f in fiches}, "panneaux": "Les panneaux de signalisation"}
    ordre_cours = [(ci, l) for ci, c in enumerate(CHAPS) for l in c["lecons"]]
    place_cours = {l: (ci, k) for ci, c in enumerate(CHAPS) for k, l in enumerate(c["lecons"])}

    def chemin_chap(c):
        return f'code/cours/{c["slug"]}/'

    def eyebrow_cours(slug, defaut):
        if slug not in place_cours:
            return esc(defaut)
        ci, k = place_cours[slug]
        return f'Chapitre {ci + 1} · {esc(CHAPS[ci]["titre"])} · leçon {k + 1} sur {len(CHAPS[ci]["lecons"])}'

    def ariane_cours(slug, titre):
        if slug not in place_cours:
            return None
        ci, _ = place_cours[slug]
        return [("Accueil", ""), ("Le code", "code/"), ("Le cours complet", "code/cours/"),
                (f"Chapitre {ci + 1}", chemin_chap(CHAPS[ci])), (titre, None)]

    def nav_cours(L, slug):
        """Leçon précédente / suivante dans l'ordre du cours ; après la dernière leçon d'un chapitre : son test."""
        if slug not in place_cours:
            return ""
        i = next(n for n, (_, l) in enumerate(ordre_cours) if l == slug)
        ci, k = place_cours[slug]
        if i > 0:
            pci, pl = ordre_cours[i - 1]
            gauche = f'<a href="{L("code/fiches/" + pl + "/")}"><span>← Leçon précédente</span>{esc(titres_lecons[pl])}</a>'
        else:
            gauche = f'<a href="{L("code/cours/")}"><span>← Le cours complet</span>Le sommaire</a>'
        if k + 1 < len(CHAPS[ci]["lecons"]):
            nl = CHAPS[ci]["lecons"][k + 1]
            droite = f'<a class="suiv" href="{L("code/fiches/" + nl + "/")}"><span>Leçon suivante →</span>{esc(titres_lecons[nl])}</a>'
        else:
            droite = (f'<a class="suiv" href="{L(chemin_chap(CHAPS[ci]))}#test"><span>Fin du chapitre {ci + 1} →</span>'
                      f'Le test : {len(CHAPS[ci].get("test", []))} questions</a>')
        return f'<nav class="fiche-nav" aria-label="Leçons du cours">{gauche}{droite}</nav>'

    def bloc_questions(L, questions, qid, titre, consigne, extra=None):
        """Questions à cocher (même moteur que l'examen blanc : initQuiz d'app.js) et correction expliquée."""
        nb = len(questions)
        html_q = ""
        for n, qu in enumerate(questions, 1):
            img = img_panneau(L, qu["img"], "Panneau de la question", 110) if qu.get("img") else ""
            choix = "".join(f'<label class="quiz-choix"><input type="checkbox" name="{qid}-q{n}" value="{k}"><span class="quiz-lettre">{"ABCD"[k]}</span>'
                            f'<span>{esc(c)}</span></label>' for k, c in enumerate(qu["choix"]))
            html_q += (f'<fieldset class="quiz-q" data-n="{n}"><legend><span class="quiz-num">Question {n} sur {nb}</span>'
                       f'<span class="quiz-texte">{esc(qu["q"])}</span></legend>{img}<div class="quiz-choix-liste">{choix}</div></fieldset>')
        donnees = {"questions": [{"bonnes": qu["bonnes"], "explication": qu["explication"],
                                  "fiche": L("code/fiches/" + qu["fiche"] + "/") if qu.get("fiche") else "",
                                  "fiche_titre": titres_lecons.get(qu.get("fiche"), "")} for qu in questions], **(extra or {})}
        donnees = json.dumps(donnees, ensure_ascii=False).replace("</", "<\\/")
        return f"""<section class="block quiz" id="test" aria-labelledby="{qid}-t" data-quiz="{qid}">
    <h2 id="{qid}-t">{esc(titre)}</h2>
    <p class="small">{consigne}</p>
    <noscript><p class="note">Active JavaScript pour répondre et voir ta correction.</p></noscript>
    <form class="quiz-form" novalidate>
      {html_q}
      <div class="quiz-actions"><button type="submit" class="btn btn-signal">Voir mon résultat</button></div>
    </form>
    <div class="quiz-resultat" hidden aria-live="polite"></div>
    <script type="application/json" id="{qid}">{donnees}</script>
  </section>"""
    nb_q1 = len(CODE_EXAMEN_1["questions"])
    nb_visuels = sum(len(x) for v in CODE_VISUELS.values() for x in v.get("sections", {}).values())
    nb_situations = sum(len(v.get("situations", [])) for v in CODE_VISUELS.values())

    # accueil du code
    path = "code/"
    L = Links(depuis(path), explicit)
    ariane = [("Accueil", ""), ("Le code", None)]
    themes_html = "".join(
        f'<li><strong>{esc(th)}</strong>'
        + "".join(f' <a href="{L("code/fiches/" + f["slug"] + "/")}">{esc(f["titre"])}</a>' for f in fiches if f["theme"] == th)
        + "</li>" for th in CODE_FICHES["themes"])
    body = f"""<div class="wrap stack-lg page-pad">
  {fil_ariane(L, ariane)}
  <header class="view-head code-tete">
    <p class="eyebrow">Le code de la route</p>
    <h1>Réviser et réussir ton code</h1>
    <p class="lede">Un cours complet, dans l'ordre comme un manuel, avec des schémas animés, des mises en situation et un test à la fin de chaque chapitre. Puis des examens blancs de 40 questions. Le cours est gratuit.</p>
  </header>
  {onglets_code(L, None)}
  <ul class="code-chiffres" aria-label="L'examen en chiffres">
    <li><strong>40</strong><span>questions</span></li>
    <li><strong>35</strong><span>bonnes réponses pour réussir</span></li>
    <li><strong>30 €</strong><span>l'examen, partout</span></li>
    <li><strong>5 ans</strong><span>de validité</span></li>
  </ul>
  <div class="offer-grid code-cartes">
    <a class="option option-link cours-carte" href="{L("code/cours/")}">
      <h2>Le cours complet</h2>
      <p>{len(CHAPS)} chapitres, {len(ordre_cours)} leçons et {sum(len(c.get("test", [])) for c in CHAPS)} questions corrigées, dans l'ordre d'un manuel. Gratuit.</p>
    </a>
    <a class="option option-link" href="{L("code/fiches/")}">
      <h2>Fiches de révision</h2>
      <p>{len(fiches)} fiches avec {nb_visuels} schémas et {nb_situations} mises en situation animées, et {len(pans)} panneaux expliqués. Gratuit.</p>
    </a>
    <a class="option option-link" href="{L("code/examens-blancs/")}">
      <h2>Examens blancs</h2>
      <p>Un examen de {nb_q1} questions gratuit, corrigé et expliqué. Les suivants se débloquent une seule fois pour {esc(PRIX_EXAMENS)}.</p>
    </a>
    <a class="option option-link" href="{L("code/inscription/")}">
      <h2>S'inscrire à l'examen</h2>
      <p>Ton numéro NEPH et les 5 centres agréés, avec leurs liens officiels. 30 € partout.</p>
    </a>
  </div>
  <section class="block" aria-labelledby="code-themes">
    <h2 id="code-themes">Les 10 thèmes de l'examen</h2>
    <ul class="code-themes">{themes_html}</ul>
  </section>
</div>"""
    write(path, page(L, path, "code", "Code de la route : fiches de révision, panneaux et examens blancs | Créno",
                     "Réviser le code de la route : fiches gratuites sur les 10 thèmes de l'examen, les panneaux expliqués, un examen blanc de 40 questions corrigé.",
                     fix_explicit(body), [jsonld_ariane([("Accueil", ""), ("Le code", path)])], "code"), 0.8)

    # liste des fiches
    path = "code/fiches/"
    L = Links(depuis(path), explicit)
    blocs = ""
    for th in CODE_FICHES["themes"]:
        fs = [f for f in fiches if f["theme"] == th]
        if not fs:
            continue
        cartes = "".join(f'<a class="option option-link" href="{L("code/fiches/" + f["slug"] + "/")}"><h3>{esc(f["titre"])}</h3>'
                         f'<p>{esc(f["resume"])}</p></a>' for f in fs)
        blocs += f'<section class="block code-theme"><h2>{esc(th)}</h2><div class="offer-grid">{cartes}</div></section>'
    apercu = "".join(img_panneau(L, c, "", 48) for c in ("AB4", "AB3a", "B14", "A13b", "B1", "AB6") if c in {p["code"] for p in pans})
    body = f"""<div class="wrap stack-lg page-pad">
  {fil_ariane(L, [("Accueil", ""), ("Le code", "code/"), ("Fiches de révision", None)])}
  <header class="view-head code-tete">
    <p class="eyebrow">Fiches de révision</p>
    <h1>Les fiches du code de la route</h1>
    <p class="lede">L'essentiel de chaque thème, en phrases simples, avec des schémas animés, des mises en situation pour te tester et les chiffres à retenir. Les règles viennent du code de la route et des fiches officielles de service-public.fr.</p>
  </header>
  {onglets_code(L, "fiches")}
  <a class="code-panneaux-carte" href="{L("code/fiches/panneaux/")}">
    <span class="code-panneaux-imgs" aria-hidden="true">{apercu}</span>
    <span><strong>Les panneaux de signalisation</strong><span>{len(pans)} panneaux expliqués : danger, priorités, interdictions, obligations, indications.</span></span>
  </a>
  {blocs}
</div>"""
    write(path, page(L, path, "code", "Fiches de révision du code de la route (gratuites) | Créno",
                     f"{len(fiches)} fiches gratuites pour réviser le code : priorités, vitesses, distances, alcool, premiers secours, panneaux…",
                     fix_explicit(body), [jsonld_ariane([("Accueil", ""), ("Le code", "code/"), ("Fiches de révision", path)])], "code"), 0.7)

    # une page par fiche
    import visuels_code
    for i, f in enumerate(fiches):
        path = f'code/fiches/{f["slug"]}/'
        L = Links(depuis(path), explicit)
        vis = CODE_VISUELS.get(f["slug"], {})
        vis_sections = vis.get("sections", {})
        inconnues = set(vis_sections) - {s["titre"] for s in f["sections"]}
        if inconnues:
            raise SystemExit(f"data/code/visuels.json : section inconnue dans la fiche {f['slug']} : {sorted(inconnues)}")
        sections = "".join(
            f'<section class="block fiche-section"><h2>{esc(s["titre"])}</h2>'
            + "".join(visuels_code.rendre_visuel(v, L) for v in vis_sections.get(s["titre"], []) if v.get("place") == "avant")
            + "<ul>" + "".join(f"<li>{pt}</li>" for pt in s["points"]) + "</ul>"
            + "".join(visuels_code.rendre_visuel(v, L) for v in vis_sections.get(s["titre"], []) if v.get("place") != "avant")
            + "</section>" for s in f["sections"])
        sits = vis.get("situations", [])
        situations = ""
        if sits:
            situations = ('<section class="block fiche-situations" aria-labelledby="situations-t"><h2 id="situations-t">Mets-toi en situation</h2>'
                          '<p class="small">Choisis ta réponse : le schéma s\'anime pour te montrer ce qui se passe.</p>'
                          + "".join(visuels_code.rendre_situation(x, L, k + 1) for k, x in enumerate(sits)) + "</section>")
        nb_sch = sum(len(x) for x in vis_sections.values())
        compte = []
        if nb_sch:
            compte.append(f"{nb_sch} {'schémas' if nb_sch > 1 else 'schéma'}")
        if sits:
            compte.append(f"{len(sits)} {'mises en situation' if len(sits) > 1 else 'mise en situation'}")
        compte_html = f'<p class="fiche-compte">Dans cette fiche : {" · ".join(compte)}</p>' if compte else ""
        noms_pan = {p["code"]: p["nom"] for p in pans}
        pan_liste = "".join(
            f'<li><a href="{L("code/fiches/panneaux/")}#panneau-{esc(c.lower())}">{img_panneau(L, c, noms_pan[c], 58)}<span>{esc(noms_pan[c])}</span></a></li>'
            for c in f.get("panneaux", []) if c in noms_pan)
        pan_fiche = (f'<section class="block" aria-label="Les panneaux de cette fiche"><ul class="fiche-panneaux">{pan_liste}</ul></section>'
                     if pan_liste else "")
        prec = fiches[i - 1] if i > 0 else None
        suiv = fiches[i + 1] if i + 1 < len(fiches) else None
        nav_f = nav_cours(L, f["slug"])
        if not nav_f:  # fiche hors du cours : ordre de data/code/fiches.json
            nav_f = '<nav class="fiche-nav" aria-label="Autres fiches">'
            nav_f += (f'<a href="{L("code/fiches/" + prec["slug"] + "/")}"><span>← Fiche précédente</span>{esc(prec["titre"])}</a>' if prec else "<span></span>")
            nav_f += (f'<a class="suiv" href="{L("code/fiches/" + suiv["slug"] + "/")}"><span>Fiche suivante →</span>{esc(suiv["titre"])}</a>' if suiv else "<span></span>")
            nav_f += "</nav>"
        ariane_f = ariane_cours(f["slug"], f["titre"]) or [("Accueil", ""), ("Le code", "code/"), ("Fiches de révision", "code/fiches/"), (f["titre"], None)]
        if f["slug"] in place_cours:
            chap = CHAPS[place_cours[f["slug"]][0]]
            cta = (f'<div class="fiche-cta"><p><strong>Teste-toi sur ce chapitre</strong> : {len(chap.get("test", []))} questions corrigées, gratuites.</p>'
                   f'<a class="btn btn-signal" href="{L(chemin_chap(chap))}#test">Le test du chapitre {place_cours[f["slug"]][0] + 1}</a></div>')
        else:
            cta = ('<div class="fiche-cta"><p><strong>Teste-toi</strong> avec l\'examen blanc gratuit : 40 questions corrigées.</p>'
                   f'<a class="btn btn-signal" href="{L("code/examens-blancs/")}#examen">Passer l\'examen blanc gratuit</a></div>')
        body = f"""<div class="wrap stack-lg page-pad" data-lecon="{esc(f["slug"])}">
  {fil_ariane(L, ariane_f)}
  <header class="view-head code-tete">
    <p class="eyebrow">{eyebrow_cours(f["slug"], f["theme"])}</p>
    <h1>{esc(f["titre"])}</h1>
    <p class="lede">{esc(f["resume"])}</p>
    {compte_html}
  </header>
  {onglets_code(L, "cours" if f["slug"] in place_cours else "fiches")}
  <div class="fiche-corps">
    {pan_fiche}
    {sections}
    {situations}
    <aside class="block fiche-retenir" aria-labelledby="retenir-{esc(f["slug"])}">
      <h2 id="retenir-{esc(f["slug"])}">À retenir</h2>
      <ul>{"".join(f"<li>{esc(r)}</li>" for r in f["retenir"])}</ul>
    </aside>
  </div>
  {cta}
  {nav_f}
  <p class="small">Sources : {esc(" · ".join(f["sources"]))}. Fiche écrite par Créno pour réviser : en cas de doute, c'est le code de la route qui fait foi.</p>
</div>"""
        write(path, page(L, path, "code", f'{f["titre"]} : fiche de révision du code de la route | Créno', f["resume"],
                         fix_explicit(body), [jsonld_ariane([(n, h if h is not None else path) for n, h in ariane_f])], "code"), 0.6)

    # les panneaux (dans les fiches)
    path = "code/fiches/panneaux/"
    L = Links(depuis(path), explicit)
    cats = CODE_PANNEAUX["categories"]
    sauts, sections_p = "", ""
    for cle, (titre_c, desc_c) in cats.items():
        ps = [p for p in pans if p["cat"] == cle]
        if not ps:
            continue
        sauts += f'<a href="#pan-{cle}">{esc(titre_c)} <span>{len(ps)}</span></a>'
        cartes = "".join(
            f'<li class="pan-carte" id="panneau-{esc(p["code"].lower())}">{img_panneau(L, p["code"], p["nom"])}'
            f'<div><h3>{esc(p["nom"])}</h3><p>{esc(p["texte"])}</p><span class="pan-code">{esc(p["code"])}</span></div></li>' for p in ps)
        sections_p += (f'<section class="block pan-cat" id="pan-{cle}" aria-labelledby="pan-{cle}-t"><h2 id="pan-{cle}-t">{esc(titre_c)}</h2>'
                       f'<p class="pan-desc">{esc(desc_c)}</p><ul class="pan-grille">{cartes}</ul></section>')
    cred = "".join(
        f'<li>{esc(p["code"])} : {esc(CODE_CREDITS[p["code"]].get("auteur") or "auteur inconnu")}, '
        f'<a href="{esc(CODE_CREDITS[p["code"]].get("licence_url") or CODE_CREDITS[p["code"]].get("page") or "")}" rel="noopener" target="_blank">'
        f'{esc(CODE_CREDITS[p["code"]].get("licence") or "")}</a>, '
        f'<a href="{esc(CODE_CREDITS[p["code"]].get("page") or "")}" rel="noopener" target="_blank">fichier d’origine</a></li>'
        for p in pans if p["code"] in CODE_CREDITS)
    ariane_p = ariane_cours("panneaux", "Panneaux") or [("Accueil", ""), ("Le code", "code/"), ("Fiches de révision", "code/fiches/"), ("Panneaux", None)]
    body = f"""<div class="wrap stack-lg page-pad" data-lecon="panneaux">
  {fil_ariane(L, ariane_p)}
  <header class="view-head code-tete">
    <p class="eyebrow">{eyebrow_cours("panneaux", "Fiches de révision")}</p>
    <h1>Les panneaux de signalisation</h1>
    <p class="lede">{len(pans)} panneaux à connaître pour le code, classés par famille, avec ce qu'ils veulent dire et ce que tu dois faire.</p>
  </header>
  {onglets_code(L, "cours" if "panneaux" in place_cours else "fiches")}
  <section class="block pan-formes" aria-labelledby="pan-formes-t">
    <h2 id="pan-formes-t">Reconnaître un panneau à sa forme</h2>
    <ul>
      <li><strong>Triangle rouge pointe en haut</strong> : un danger arrive.</li>
      <li><strong>Rond à bord rouge</strong> : une interdiction.</li>
      <li><strong>Rond bleu</strong> : une obligation.</li>
      <li><strong>Rond blanc barré</strong> : la fin d'une interdiction.</li>
      <li><strong>Carré ou rectangle</strong> : une indication.</li>
      <li><strong>Octogone rouge « STOP »</strong> et <strong>triangle pointe en bas</strong> : le stop et le cédez-le-passage, les seuls panneaux avec ces formes.</li>
    </ul>
  </section>
  <nav class="pan-sauts" aria-label="Familles de panneaux">{sauts}</nav>
  {sections_p}
  <details class="pan-credits" id="credits"><summary>Crédits des dessins</summary>
    <p class="small">Dessins de Wikimedia Commons, réutilisés selon leur licence (domaine public, ou Creative Commons avec le nom de l'auteur). Fichiers nettoyés (métadonnées retirées), sous la même licence. Les textes sont écrits par Créno.</p>
    <ul class="small">{cred}</ul>
  </details>
  {nav_cours(L, "panneaux")}
</div>"""
    write(path, page(L, path, "code", "Panneaux de signalisation du code de la route expliqués | Créno",
                     f"Les {len(pans)} panneaux à connaître pour l'examen du code : danger, priorités, interdictions, obligations, indications, avec leur signification.",
                     fix_explicit(body), [jsonld_ariane([(n, h if h is not None else path) for n, h in ariane_p])], "code"), 0.7)

    # --- le cours complet : sommaire et une page par chapitre (leçons dans l'ordre + test de 10 questions, gratuit)
    nb_lecons = len(ordre_cours)
    nb_q_cours = sum(len(c.get("test", [])) for c in CHAPS)
    if CHAPS:
        path = "code/cours/"
        L = Links(depuis(path), explicit)
        cartes = ""
        for ci, c in enumerate(CHAPS):
            lecons = "".join(f'<li data-lecon-liste="{esc(l)}">{esc(titres_lecons[l])}</li>' for l in c["lecons"])
            cartes += (f'<li class="cours-chap" data-chap="{esc(c["slug"])}" data-nb="{len(c["lecons"])}">'
                       f'<a class="cours-chap-lien" href="{L(chemin_chap(c))}"><span class="cours-num" aria-hidden="true">{ci + 1}</span>'
                       f'<span class="cours-chap-txt"><strong>Chapitre {ci + 1} · {esc(c["titre"])}</strong><span>{esc(c["resume"])}</span>'
                       f'<span class="cours-etat" data-etat></span></span></a>'
                       f'<ul class="cours-lecons">{lecons}</ul></li>')
        body = f"""<div class="wrap stack-lg page-pad">
  {fil_ariane(L, [("Accueil", ""), ("Le code", "code/"), ("Le cours complet", None)])}
  <header class="view-head code-tete">
    <p class="eyebrow">Le cours complet</p>
    <h1>Le cours complet du code de la route</h1>
    <p class="lede">Tout le code, dans l'ordre, comme un manuel : {len(CHAPS)} chapitres, {nb_lecons} leçons avec des schémas animés et des mises en situation, et un test corrigé à la fin de chaque chapitre ({nb_q_cours} questions en tout). Gratuit.</p>
  </header>
  {onglets_code(L, "cours")}
  <div class="cours-progres" id="cours-progres" hidden><p><strong data-progres-txt></strong></p><div class="cours-barre" aria-hidden="true"><span></span></div>
    <p class="small">Ta progression est gardée sur cet appareil seulement : rien n'est envoyé à Créno.</p></div>
  <ol class="cours-sommaire">{cartes}</ol>
  <div class="fiche-cta"><p><strong>Tout le cours est fait ?</strong> Entraîne-toi en conditions réelles : 40 questions, 35 bonnes réponses pour réussir.</p>
    <a class="btn btn-signal" href="{L("code/examens-blancs/")}#examen">Passer l'examen blanc gratuit</a></div>
  <p class="small">Cours écrit par Créno à partir du code de la route et des fiches officielles (service-public.fr, Sécurité routière). Les schémas sont dessinés par Créno. En cas de doute, c'est le code de la route qui fait foi.</p>
</div>"""
        write(path, page(L, path, "code", "Cours complet du code de la route gratuit : 8 chapitres et tests corrigés | Créno",
                         f"Le code de la route complet et gratuit : {len(CHAPS)} chapitres, {nb_lecons} leçons avec schémas animés, et un test corrigé à la fin de chaque chapitre.",
                         fix_explicit(body), [jsonld_ariane([("Accueil", ""), ("Le code", "code/"), ("Le cours complet", path)])], "code"), 0.8)
        for ci, c in enumerate(CHAPS):
            path = chemin_chap(c)
            L = Links(depuis(path), explicit)
            resumes = {**{f["slug"]: f["resume"] for f in fiches}, "panneaux": f"{len(pans)} panneaux expliqués, classés par famille."}
            lecons = "".join(
                f'<li><a class="option option-link cours-lecon" href="{L("code/fiches/" + l + "/")}" data-lecon-lien="{esc(l)}">'
                f'<span class="cours-lecon-num">Leçon {k + 1}</span><h3>{esc(titres_lecons[l])}</h3><p>{esc(resumes.get(l, ""))}</p>'
                f'<span class="cours-lu" hidden>✓ Lue</span></a></li>' for k, l in enumerate(c["lecons"]))
            nb_t = len(c.get("test", []))
            seuil = -(-nb_t * 35 // 40)
            test = bloc_questions(L, c.get("test", []), f"test-{c['slug']}", f"Le test du chapitre {ci + 1}",
                                  f"{nb_t} questions sur tout le chapitre. Coche toutes les bonnes réponses : il peut y en avoir une ou plusieurs. "
                                  f"Comme à l'examen, il faut presque tout bon : au moins {seuil} sur {nb_t}.",
                                  {"seuil": seuil, "cle": c["slug"], "mode": "chapitre"})
            prec_c, suiv_c = (CHAPS[ci - 1] if ci > 0 else None), (CHAPS[ci + 1] if ci + 1 < len(CHAPS) else None)
            nav_c = '<nav class="fiche-nav" aria-label="Chapitres">'
            nav_c += (f'<a href="{L(chemin_chap(prec_c))}"><span>← Chapitre {ci}</span>{esc(prec_c["titre"])}</a>' if prec_c
                      else f'<a href="{L("code/cours/")}"><span>← Le cours complet</span>Le sommaire</a>')
            nav_c += (f'<a class="suiv" href="{L(chemin_chap(suiv_c))}"><span>Chapitre {ci + 2} →</span>{esc(suiv_c["titre"])}</a>' if suiv_c
                      else f'<a class="suiv" href="{L("code/examens-blancs/")}#examen"><span>Fin du cours →</span>L\'examen blanc gratuit</a>')
            nav_c += "</nav>"
            ariane_c = [("Accueil", ""), ("Le code", "code/"), ("Le cours complet", "code/cours/"), (f"Chapitre {ci + 1}", None)]
            body = f"""<div class="wrap stack-lg page-pad" data-chapitre="{esc(c["slug"])}">
  {fil_ariane(L, ariane_c)}
  <header class="view-head code-tete">
    <p class="eyebrow">Chapitre {ci + 1} sur {len(CHAPS)}</p>
    <h1>{esc(c["titre"])}</h1>
    <p class="lede">{esc(c["resume"])}</p>
  </header>
  {onglets_code(L, "cours")}
  <section class="block" aria-labelledby="lecons-t"><h2 id="lecons-t">Les leçons du chapitre</h2>
    <p class="small">Lis-les dans l'ordre, puis fais le test en bas de la page.</p>
    <ol class="offer-grid cours-lecons-grille">{lecons}</ol></section>
  {test}
  {nav_c}
  <p class="small">Questions écrites par Créno à partir du code de la route et des fiches officielles. Ce ne sont pas les questions de l'examen officiel, qui ne sont pas publiques.</p>
</div>"""
            write(path, page(L, path, "code", f'Chapitre {ci + 1} : {c["titre"]} | Cours du code de la route | Créno',
                             f'{c["resume"]} {len(c["lecons"])} leçons et un test de {nb_t} questions corrigées, gratuit.',
                             fix_explicit(body), [jsonld_ariane([(n, h if h is not None else path) for n, h in ariane_c])], "code"), 0.7)

    # examens blancs : examen en vraies conditions (40 questions, 20 s chacune, sans retour), entraînement par thème
    # (correction après chaque réponse) et « Mes erreurs » (gardées sur l'appareil). Lecteur : initExamensBlancs d'app.js.
    path = "code/examens-blancs/"
    L = Links(depuis(path), explicit)
    themes = CODE_FICHES.get("themes", [])
    theme_de = {f["slug"]: f["theme"] for f in fiches}
    theme_de["panneaux"] = "La circulation routière"  # la signalisation fait partie du thème « circulation routière »

    def sans_balises(t):
        return re.sub(r"<[^>]+>", "", str(t or "")).strip()

    # questions gratuites, pour l'entraînement : l'examen n° 1, les tests du cours et les mises en situation des fiches
    publiques = []
    for k, qu in enumerate(CODE_EXAMEN_1["questions"], 1):
        publiques.append({"id": f"e1-{k}", "src": "Examen blanc n° 1", **{c: qu[c] for c in ("q", "choix", "bonnes", "explication")},
                          **({"fiche": qu["fiche"]} if qu.get("fiche") else {}), **({"img": qu["img"]} if qu.get("img") else {})})
    for c in CHAPS:
        for k, qu in enumerate(c.get("test", []), 1):
            publiques.append({"id": f"c-{c['slug']}-{k}", "src": "Test du cours", **{x: qu[x] for x in ("q", "choix", "bonnes", "explication")},
                              **({"fiche": qu["fiche"]} if qu.get("fiche") else {}), **({"img": qu["img"]} if qu.get("img") else {})})
    for f in fiches:
        for k, sit in enumerate(CODE_VISUELS.get(f["slug"], {}).get("situations", []), 1):
            ordre = sorted(range(len(sit["choix"])), key=lambda j: hashlib.md5((sit["question"] + "|" + str(j)).encode()).hexdigest())
            qu = {"id": f"s-{f['slug']}-{k}", "src": "Mise en situation", "q": sit["question"], "choix": [sit["choix"][j] for j in ordre],
                  "bonnes": [ordre.index(sit.get("bonne", 0))], "explication": sans_balises(sit["explication"]), "fiche": f["slug"]}
            if sit.get("scene"):
                qu["scene"] = visuels_code.rendre_scene(sit["scene"], L)
            publiques.append(qu)
    for qu in publiques:
        qu["theme"] = theme_de.get(qu.get("fiche"), "")
    sans_theme = [qu["id"] for qu in publiques if qu["theme"] not in themes]
    if sans_theme:
        raise SystemExit(f"Questions sans thème officiel (fiche inconnue) : {sans_theme[:5]}")
    (ROOT / "data" / "code" / "entrainement.json").write_text(json.dumps(
        {"explication": "Généré par build_site.py : les questions GRATUITES de l'entraînement par thème (examen n° 1, tests du cours, "
                        "mises en situation des fiches). Ne pas modifier à la main.", "questions": publiques},
        ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    par_theme = {t: sum(1 for qu in publiques if qu["theme"] == t) for t in themes}

    nb_payants = len(CODE_EXAMENS)
    q_payants = sum(int(e.get("nb", 0)) for e in CODE_EXAMENS)
    if nb_payants:
        texte_payants = (f"{nb_payants} examen{'s' if nb_payants > 1 else ''} de plus ({q_payants} questions), l'examen tiré au hasard, "
                         f"l'entraînement sur toutes les questions, et les examens qui viendront ensuite, avec un seul paiement de {esc(PRIX_EXAMENS)}.")
    else:
        texte_payants = f"Bientôt : de nouveaux examens de 40 questions, débloqués avec un seul paiement de {esc(PRIX_EXAMENS)}."
    cartes_examens = (f'<li class="exb-carte"><span class="examen-etat gratuit">Gratuit</span><h3>Examen blanc n° 1</h3>'
                      f'<p>{nb_q1} questions sur tous les thèmes.</p>'
                      f'<button type="button" class="btn btn-signal" data-exb-examen="1">Commencer</button></li>')
    if CODE_EXAMENS:
        cartes_examens += (f'<li class="exb-carte exb-payant exb-hasard"><span class="examen-etat">🔒 Payant</span><h3>Examen au hasard</h3>'
                           f'<p>40 questions tirées de toutes les questions ({len(publiques) + q_payants}), sur les 10 thèmes : un nouveau tirage à chaque fois.</p>'
                           f'<button type="button" class="btn btn-ghost" data-exb-examen="hasard">🔒 Débloquer</button></li>')
        nums = "".join(f'<button type="button" class="btn btn-ghost exb-num-btn" data-exb-examen="{int(e["numero"])}" '
                       f'aria-label="{esc(e["titre"])}">🔒 n° {int(e["numero"])}</button>' for e in CODE_EXAMENS)
        premier, dernier = int(CODE_EXAMENS[0]["numero"]), int(CODE_EXAMENS[-1]["numero"])
        cartes_examens += (f'<li class="exb-carte exb-payant exb-serie"><span class="examen-etat">🔒 Payant</span>'
                           f'<h3>Examens blancs n° {premier} à {dernier}</h3><p>{nb_payants} examens de 40 questions, toujours les mêmes : '
                           f'refais-les pour voir tes progrès.</p><div class="exb-nums">{nums}</div></li>')
    cartes_themes = "".join(
        f'<li><button type="button" class="exb-theme" data-exb-theme="{esc(t)}"><span class="exb-theme-num" aria-hidden="true">{k + 1}</span>'
        f'<span class="exb-theme-txt"><strong>{esc(t)}</strong><span data-exb-compte="{esc(t)}">{par_theme[t]} question{"s" if par_theme[t] > 1 else ""}</span></span></button></li>'
        for k, t in enumerate(themes))
    titres_fiches = json.dumps({**{f["slug"]: f["titre"] for f in fiches}, "panneaux": "Les panneaux"}, ensure_ascii=False).replace("</", "<\\/")
    reglages = json.dumps({"entrainement": L("data/code/entrainement.json"), "themes": themes, "theme_de": theme_de,
                           "examen1": [{"id": f"e1-{k}", **qu} for k, qu in enumerate(CODE_EXAMEN_1["questions"], 1)],
                           "payants": [{"numero": int(e["numero"]), "titre": e["titre"], "nb": int(e.get("nb", 0))} for e in CODE_EXAMENS]},
                          ensure_ascii=False).replace("</", "<\\/")
    body = f"""<div class="wrap stack-lg page-pad" id="exb">
  {fil_ariane(L, [("Accueil", ""), ("Le code", "code/"), ("Examens blancs", None)])}
  <header class="view-head code-tete">
    <p class="eyebrow">Examens blancs</p>
    <h1>Examens blancs et entraînement au code</h1>
    <p class="lede">Entraîne-toi thème par thème avec la correction tout de suite, refais tes erreurs, puis passe l'examen en vraies conditions : 40 questions, 20 secondes chacune, sans retour en arrière. Il faut 35 bonnes réponses pour réussir.</p>
  </header>
  {onglets_code(L, "examens")}
  <noscript><p class="note">Active JavaScript pour t'entraîner et passer les examens : tout se passe dans ton navigateur.</p></noscript>
  <nav class="exb-menu" aria-label="Choisir comment réviser">
    <a href="#examen"><strong>Examen en vraies conditions</strong><span>40 questions · 20 s chacune</span></a>
    <a href="#themes"><strong>Entraînement par thème</strong><span>Correction après chaque question</span></a>
    <a href="#erreurs"><strong>Mes erreurs</strong><span data-exb-nb-erreurs>Refais ce que tu as raté</span></a>
  </nav>
  <section class="block exb-jeu" id="exb-jeu" aria-labelledby="exb-jeu-t" hidden>
    <div class="exb-jeu-tete"><h2 id="exb-jeu-t" tabindex="-1">Examen</h2><button type="button" class="btn btn-ghost exb-quitter" data-exb-quitter>Quitter</button></div>
    <div class="exb-jeu-corps" aria-live="off"></div>
  </section>
  <section class="block" id="examen" aria-labelledby="examen-t">
    <h2 id="examen-t">Examen en vraies conditions</h2>
    <ul class="exb-regles">
      <li><strong>40 questions</strong> sur les 10 thèmes officiels, une ou plusieurs bonnes réponses.</li>
      <li><strong>20 secondes</strong> par question : à zéro, ta réponse est validée telle quelle.</li>
      <li><strong>Pas de retour en arrière</strong>, et la correction seulement à la fin.</li>
      <li><strong>35 bonnes réponses</strong> pour réussir, comme le jour J.</li>
    </ul>
    <ul class="exb-cartes">{cartes_examens}</ul>
    {f'<p class="small exb-prix-note" id="exb-prix-note">Les examens payants se débloquent tous ensemble : {esc(PRIX_EXAMENS)} une seule fois, sans abonnement. <a href="#examens-payants">Voir l\'offre</a></p>' if CODE_EXAMENS else ''}
    <p class="small">Astuce : sur un ordinateur, les touches A, B, C, D cochent les réponses et Entrée valide.</p>
  </section>
  <section class="block" id="themes" aria-labelledby="themes-t">
    <h2 id="themes-t">Entraînement par thème</h2>
    <p>Choisis un thème : 20 questions au hasard, sans chrono. Après chaque réponse, tu vois tout de suite si c'est juste, avec l'explication et le lien vers la leçon. Les mises en situation s'animent après ta réponse.</p>
    <ul class="exb-themes">{cartes_themes}</ul>
    <p class="small" id="exb-themes-note">{len(publiques)} questions gratuites. Avec les examens payants, toutes leurs questions s'ajoutent à l'entraînement.</p>
  </section>
  <section class="block" id="erreurs" aria-labelledby="erreurs-t">
    <h2 id="erreurs-t">Mes erreurs</h2>
    <p>Chaque question ratée, à l'entraînement comme à l'examen, est gardée ici. Refais-les jusqu'à les avoir justes : une question réussie sort de la liste.</p>
    <p><button type="button" class="btn btn-signal" data-exb-erreurs disabled>Pas encore d'erreur</button></p>
    <p class="small">Ta liste d'erreurs est gardée seulement sur cet appareil : rien n'est envoyé à Créno.</p>
  </section>
  <section class="block examens-payants" id="examens-payants" aria-labelledby="examens-payants-t">
    <h2 id="examens-payants-t">Débloquer tous les examens</h2>
    <p class="form-status is-ok" id="mes-examens-merci" hidden>Merci ! Ton paiement est bien arrivé : tes examens sont débloqués.</p>
    <p class="exb-debloque" id="exb-debloque" hidden>✓ Tes examens sont débloqués sur ton compte : choisis-en un plus haut, ou entraîne-toi sur toutes les questions.</p>
    <div id="examens-offre">
      <p>{texte_payants}</p>
      <ul class="examens-points">
        <li>Les mêmes règles que l'examen gratuit, en vraies conditions.</li>
        <li>Chaque erreur est expliquée, avec un lien vers la bonne leçon.</li>
        <li>Un seul paiement, pas d'abonnement : tout reste sur ton compte Créno, et les nouveaux examens sont compris.</li>
      </ul>
      <p class="notice" data-sans-config="lienExamensCode">Le paiement ouvre très bientôt.</p>
      <form class="form-grid examens-achat" id="examens-achat" data-si-config="lienExamensCode" hidden novalidate>
        <label class="check-inline field-wide" for="examens-renonce"><input id="examens-renonce" name="renonce" type="checkbox" required>
          <span>Je veux accéder aux examens tout de suite après le paiement, et je renonce à mon droit de rétractation de 14 jours
          (contenu numérique, <a href="{L("cgv/")}#examens">voir les CGV</a>).</span></label>
        <div class="field-wide"><button type="submit" class="btn btn-signal">Débloquer les examens pour {esc(PRIX_EXAMENS)}</button></div>
        <p class="form-status field-wide" aria-live="polite"></p>
        <p class="small field-wide">Il faut un compte Créno (gratuit) : les examens y sont rattachés. Paiement sécurisé par Stripe.</p>
      </form>
    </div>
    <p class="form-status" id="examens-etat" aria-live="polite" hidden></p>
  </section>
  <script type="application/json" id="fiches-titres">{titres_fiches}</script>
  <script type="application/json" id="exb-reglages">{reglages}</script>
  <p class="small">Questions écrites par Créno à partir du code de la route et des fiches officielles. Ce ne sont pas les questions de l'examen officiel, qui ne sont pas publiques, et elles n'ont pas les photos et vidéos du vrai examen : nos mises en situation sont des schémas animés.</p>
</div>"""
    write(path, page(L, path, "code", "Examens blancs du code de la route : entraînement par thème et examen chronométré | Créno",
                     "Entraîne-toi au code par thème avec la correction après chaque question, refais tes erreurs, et passe un examen blanc gratuit en vraies conditions : 40 questions, 20 secondes chacune.",
                     fix_explicit(body), [jsonld_ariane([("Accueil", ""), ("Le code", "code/"), ("Examens blancs", path)])], "code"), 0.8)

    # s'inscrire à l'examen (ancienne page « Passer le code »)
    path = "code/inscription/"
    L = Links(depuis(path), explicit)
    body = fill((TPL / "code-inscription.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, "code_onglets": onglets_code(L, "inscription"),
        "fil_ariane": fil_ariane(L, [("Accueil", ""), ("Le code", "code/"), ("S'inscrire à l'examen", None)])})
    write(path, page(L, path, "code", "S'inscrire à l'examen du code : 30 €, NEPH, centres agréés | Créno",
                     "Comment passer l'examen du code : numéro NEPH, 40 questions et 35 bonnes réponses, les 5 centres agréés et leurs liens officiels, 30 € partout.",
                     fix_explicit(body), [jsonld_ariane([("Accueil", ""), ("Le code", "code/"), ("S'inscrire à l'examen", path)])], "code"), 0.7)

    # --- annonces (28 décembre 2026) : les offres des pros, les demandes des élèves (avec leur prix), la messagerie
    def onglets_annonces(L, actif):
        cur = ' aria-current="page"'
        liens = "".join(f'<a href="{L(p)}"{cur if k == actif else ""}>{esc(lbl)}</a>' for p, lbl, k in ONGLETS_ANNONCES)
        return f'<nav class="code-onglets annonces-onglets" aria-label="Annonces">{liens}</nav>'
    ecoles_prix = _json("data/tarifs.json", {}).get("ecoles", {})
    heures_connues = [float(e["prix_heure"]) for e in ecoles_prix.values() if isinstance(e, dict) and e.get("prix_heure")]
    for path, tpl, actif, titre, desc, crumb, prio in [
        ("annonces/", "annonces.html", "offres", "Annonces : offres des auto-écoles, moniteurs et loueurs | Créno",
         "Présentation à l'examen, heures de conduite, examen blanc, location de voiture à double commande : les prix publiés par les pros. "
         "Écris-leur sur Créno, sans commission.", "Annonces", 0.7),
        ("annonces/demandes/", "annonces-demandes.html", "demandes", "Annonces : demandes des élèves, à leur prix | Créno",
         "Les élèves proposent leur prix pour être présentés à l'examen, des heures de conduite ou une voiture à double commande. "
         "Auto-écoles, moniteurs et loueurs : acceptez ou proposez le vôtre.", "Demandes des élèves", 0.6),
    ]:
        L = Links(depuis(path), explicit)
        ariane = [("Accueil", ""), ("Annonces", None)] if path == "annonces/" else [("Accueil", ""), ("Annonces", "annonces/"), (crumb, None)]
        body = fill((TPL / tpl).read_text(encoding="utf-8"), {
            **common, "root": L.root, "options_departements": options_deps, "annonces_onglets": onglets_annonces(L, actif),
            "fil_ariane_clair": fil_ariane(L, ariane, "crumbs-dark"),
            "note_contact_demandes": (f'<p class="small field-wide">Moniteurs indépendants : chaque réponse coûte 1 crédit de contact ({esc(PRIX_CONTACT)}).</p>'
                                      if PAIEMENT_AU_CONTACT else ""),
        })
        if heures_connues and len(heures_connues) >= 5:
            body = body.replace("une heure de conduite coûte souvent entre 50 et 70 €.",
                                f"une heure de conduite coûte en moyenne {round(sum(heures_connues) / len(heures_connues))} €, d'après les prix "
                                f"affichés par {len(heures_connues)} auto-écoles relevés par Créno.")
        else:
            body = body.replace(" Pour t'aider : une heure de conduite coûte souvent entre 50 et 70 €.", "")
        body = fix_explicit(body) if explicit else body
        write(path, page(L, path, "annonces", titre, desc, body,
                         [jsonld_ariane([(n, h if h is not None else path) for n, h in ariane])], "annonces"), prio)

    # messagerie (privée, pas dans Google)
    path = "messages/"
    L = Links(depuis(path), explicit)
    body = fill((TPL / "messages.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, 
        "fil_ariane": fil_ariane(L, [("Accueil", ""), ("Mes messages", None)])})
    write(path, page(L, path, "messages", "Mes messages | Créno", "Tes échanges avec les pros (ou les élèves) sur Créno.",
                     fix_explicit(body) if explicit else body, noindex=True), sitemap=False)

    # ancienne adresse des demandes (pro/demandes/) : vers l'onglet des annonces (les liens des anciens e-mails y mènent)
    path = "pro/demandes/"
    L = Links(depuis(path), explicit)
    cible = L("annonces/demandes/")
    write(path, page(L, path, "annonces", "Demandes d'élèves | Créno", "Les demandes des élèves sont maintenant dans les annonces.",
                     f'<div class="wrap page-pad"><p>Les demandes des élèves sont maintenant dans les annonces : '
                     f'<a href="{cible}">les voir</a>.</p></div><script>location.replace("{cible}"+location.hash)</script>',
                     noindex=True), sitemap=False)

    # --- demander une place en candidat libre. Les démarches de chaque département sont réservées au pack :
    # elles sont dans Supabase (table ddt_demarches), plus dans le dépôt public.
    path = "candidat-libre/demander-une-place/"
    L = Links(depuis(path), explicit)
    body = fill((TPL / "demande-place.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, "options_departements": options_deps, "prix_pack": esc(PRIX_PACK),
        "prix_pack_ddt": esc(PRIX_PACK_DDT),
        "fil_ariane": fil_ariane(L, [("Accueil", ""), ("Candidat libre", "candidat-libre/"), ("Pas de place : tes solutions", None)]),
    })
    if explicit:
        body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
    write(path, page(L, path, "candidat-libre", "Pas de place d'examen en candidat libre : tes solutions | Créno",
                     "Pas de place candidat libre sur RdvPermis ? Une auto-école peut te présenter à l'examen, parfois sans tout un forfait. "
                     "Les solutions, et les papiers à préparer pour rester en candidat libre.",
                     body, [jsonld_ariane([("Accueil", ""), ("Candidat libre", "candidat-libre/"), ("Pas de place : tes solutions", path)])],
                     "candidat-libre"), 0.8)

    # --- pages privées (pas dans Google) : continuer les alertes, tableau de bord, rapport envoyé aux pros
    prives = [
        ("alertes/continuer/", "alertes-continuer.html", "Continuer les alertes", "Continuer à recevoir les alertes places d'examen."),
        ("admin/", "admin.html", "Tableau de bord", "Tableau de bord de Créno."),
        ("rapport/", "rapport.html", "Rapport Créno", "Les élèves envoyés par Créno à votre établissement."),
        ("compte/", "compte.html", "Mon compte", "Gérer ton compte Créno : ton pack, tes alertes, tes demandes, ou ton établissement si tu es un pro."),
    ]
    for path, tpl, titre, desc in prives:
        L = Links(depuis(path), explicit)
        body = fill((TPL / tpl).read_text(encoding="utf-8"), {
            **common, "root": L.root, "prix_alertes": esc(PRIX_ALERTES), "essai_alertes": ESSAI_ALERTES,
            "prix_creno_pro": esc(PRIX_CRENO_PRO), "contact": contact_txt, "options_departements": options_deps,
            "delai_dossier": DELAI_DOSSIER, "prix_pack": esc(PRIX_PACK), "prix_pack_ddt": esc(PRIX_PACK_DDT),
            "prix_parcours": esc(PRIX_PARCOURS)})
        if explicit:
            body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
        write(path, page(L, path, "compte" if path == "compte/" else "prive", f"{titre} | Créno", desc, body, noindex=True), sitemap=False)

    # --- noter un moniteur (formulaire réservé aux comptes élèves, pas dans Google)
    path = "moniteurs/noter/"
    L = Links(depuis(path), explicit)
    mons = [p for p in pros if p.get("verifie", True) and p.get("type", "moniteur") == "moniteur"]
    options_mon = "".join(f'<option value="{esc(id_pro(p))}">{esc(p["nom"])} · {esc(p.get("ville", ""))} ({esc(p.get("dep", ""))})</option>'
                          for p in sorted(mons, key=lambda p: (p.get("dep", ""), p["nom"])))
    options_presta = "".join(f'<option value="{k}">{esc(v)}</option>' for k, v in PRESTATIONS.items())
    body = fill((TPL / "moniteurs-noter.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, "options_moniteurs": options_mon, "options_prestations": options_presta,
        "aucun_moniteur": "hidden" if mons else "", "avec_moniteurs": "" if mons else "hidden"})
    write(path, page(L, path, "prive", "Noter un moniteur | Créno", "Donne ton avis sur un moniteur indépendant présent sur Créno.",
                     body, noindex=True), sitemap=False)

    # --- onglet « Parcours d'examen » du pack (28 décembre 2026) : la recherche des centres, l'aperçu gratuit et, pour un acheteur,
    # les parcours en entier. L'onglet « Le pack » est la page du pack (pack-candidat-libre/).
    if PARCOURS_CENTRES:
        path = "pack-candidat-libre/parcours/"
        L = Links(depuis(path), explicit)
        ariane_pc = [("Accueil", ""), ("Pack candidat libre", "pack-candidat-libre/"), ("Parcours d'examen", None)]
        rappel = ("" if PARCOURS_GRATUITS else
                  f'<p class="hero-sub">Dans la formule Pack complet : {esc(PRIX_PARCOURS)} par mois, sans engagement, '
                  'Apprendre à conduire et guide du candidat libre compris. Sans abonnement : un aperçu gratuit.</p>'
                  f'<a class="btn btn-plate" href="{L("pack-candidat-libre/")}?formule=parcours#acheter">Débloquer les parcours</a>')
        body = f"""<div class="road road-slim">
  <div class="wrap road-inner">
    {fil_ariane(L, ariane_pc, "crumbs-dark")}
    {onglets_pack(L, "parcours")}
    <div class="hero-main pc-hero">
      <p class="eyebrow eyebrow-clair">{"Nouveau · gratuit pour l'instant" if PARCOURS_GRATUITS else "Pack complet"}</p>
      <h1 class="hero-title" id="parcours-titre">Parcours d'examen&nbsp;: entraîne-toi autour de ton centre</h1>
      {rappel}
    </div>
  </div>
  <div class="lane" aria-hidden="true"></div>
</div>
<div class="wrap stack-lg page-pad">
{section_parcours(L)}
</div>"""
        write(path, page(L, path, "pack", "Parcours d'examen du permis autour de ton centre | Créno",
                         f"Entraîne-toi sur les rues autour de ton centre d'examen : {fr_int(len(PARCOURS_CENTRES))} centres, 5 parcours chacun, "
                         "giratoires, stops et priorités à droite, guidage à la voix. Aperçu gratuit, parcours complets avec l'abonnement, sans engagement.",
                         body, [jsonld_ariane([(n, h if h is not None else path) for n, h in ariane_pc])], "pack"), 0.8)

        # « Crée ton parcours » (30 décembre 2026) : l'élève trace sa boucle depuis n'importe où, sans limite de durée (initMonParcours)
        path = "pack-candidat-libre/mon-parcours/"
        L = Links(depuis(path), explicit)
        ariane_mp = [("Accueil", ""), ("Pack candidat libre", "pack-candidat-libre/"), ("Apprendre à conduire", None)]
        body = fill((TPL / "mon-parcours.html").read_text(encoding="utf-8"), {
            "root": L.root, "fil_ariane_clair": fil_ariane(L, ariane_mp, "crumbs-dark"), "pack_onglets": onglets_pack(L, "mon-parcours"), "choix_parcours": choix_parcours(L, "libre"),
            "eyebrow": "Nouveau · gratuit pour l'instant" if PARCOURS_GRATUITS else "Pack complet",
            "parcours_gratuit": "1" if PARCOURS_GRATUITS else "0", "prix_parcours": esc(PRIX_PARCOURS)})
        if explicit:
            body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
        write(path, page(L, path, "pack", "Apprendre à conduire : crée ton parcours autour de chez toi | Créno",
                         "Choisis ton point de départ, touche la carte là où tu veux passer : ton parcours d'entraînement à la conduite revient "
                         "toujours chez toi, sans limite de durée, avec le GPS à la voix.",
                         body, [jsonld_ariane([(n, h if h is not None else path) for n, h in ariane_mp])], "pack"), 0.8)

    # --- pages de confirmation (alertes, accès au pack) : pas dans Google
    for path, titre, etat, attente, retour, retour_txt in etats:
        L = Links(depuis(path), explicit)
        body = fill((TPL / "etat.html").read_text(encoding="utf-8"), {
            "root": L.root, "titre": esc(titre), "etat": etat, "attente": esc(attente),
            "retour_url": retour + ("index.html" if explicit else ""), "retour_txt": esc(retour_txt)})
        write(path, page(L, path, "etat", f"{titre} | Créno", titre, body, noindex=True), sitemap=False)

    (out_dir / "data").mkdir(exist_ok=True)
    # Réglages lus par les fonctions pros et compte (payer au contact) : une seule source, site.json.
    (out_dir / "data" / "pros-reglages.json").write_text(json.dumps(
        {"paiement_au_contact": PAIEMENT_AU_CONTACT, "prix_contact_centimes": PRIX_CONTACT_CENTIMES,
         "parcours_gratuits": PARCOURS_GRATUITS,
         "pack_centimes": centimes(PRIX_PACK), "parcours_centimes": centimes(PRIX_PARCOURS)}), encoding="utf-8")
    (out_dir / "data" / "badges.json").write_text(json.dumps(badges, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    # Moniteurs qu'on peut noter : lu par la fonction compte (un avis ne peut viser qu'un moniteur de cette liste).
    # proposition = numéro de sa demande de vitrine (table pros_proposes) : relie la vitrine à son compte pro.
    (out_dir / "data" / "moniteurs-index.json").write_text(json.dumps(
        [{"id": id_pro(p), "nom": p["nom"], "dep": p.get("dep", ""), "ville": p.get("ville", ""), "proposition": p.get("proposition")}
         for p in pros if p.get("verifie", True) and p.get("type", "moniteur") == "moniteur"],
        ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # --- page 404 (servie à n'importe quelle profondeur : liens absolus)
    base_path = re.sub(r"^https?://[^/]+", "", SITE_URL) + "/"
    L = Links(base_path, False)
    body404 = f'''<div class="wrap stack-lg page-pad">
  <header class="view-head">
    <h1>Cette page n'existe pas</h1>
    <p class="lede">Le lien est peut-être ancien. Cherche ta ville pour retrouver les auto-écoles près de chez toi.</p>
  </header>
  <div class="finder-band">{recherche(L)}</div>
  <a class="link-strong" href="{L("")}">Revenir à l'accueil</a>
</div>'''
    (out_dir / "404.html").write_text(
        page(L, "404.html", "autre", "Page introuvable | Créno", "Cette page n'existe pas.", body404, noindex=True), encoding="utf-8")

    # --- index de recherche, sitemap, robots
    search_villes.sort(key=lambda x: (-x[4], x[0]))
    (out_dir / "data").mkdir(exist_ok=True)
    (out_dir / "data" / "recherche.json").write_text(
        json.dumps({"d": search_deps, "v": search_villes}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    lastmod = meta["importe_le"]
    urls = "\n".join(
        f"  <url><loc>{html.escape(SITE_URL + '/' + p)}</loc><lastmod>{lastmod}</lastmod><priority>{prio:.1f}</priority></url>"
        for p, prio in sorted(pages, key=lambda x: (-x[1], x[0])))
    (out_dir / "sitemap.xml").write_text(
        f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n{urls}\n</urlset>\n',
        encoding="utf-8")
    (out_dir / "robots.txt").write_text(f"User-agent: *\nAllow: /\n\nSitemap: {SITE_URL}/sitemap.xml\n", encoding="utf-8")
    return stats, len(pages)


def main():
    stats, n = build()
    print(f"{n} pages générées : {stats['departements']} départements, {stats['villes']} villes, plus les pages fixes.")
    print(f"Adresse du site utilisée pour Google : {SITE_URL} (à changer dans site.json si besoin).")


if __name__ == "__main__":
    main()
