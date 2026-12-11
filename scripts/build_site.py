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
PRIX_PACK = CFG.get("prix_pack", "14,99 €")
PRIX_PACK_DDT = CFG.get("prix_pack_ddt", "24,99 €")
PRIX_ALERTES = CFG.get("prix_alertes", "9,99 €")
ESSAI_ALERTES = int(CFG.get("essai_alertes_jours", 15))
PRIX_CRENO_PRO = CFG.get("prix_creno_pro", "19,99 €")
# Créno Pro des moniteurs indépendants : affiché seulement quand lienCrenoProMoniteur (assets/config.js) est rempli.
PRIX_CRENO_PRO_MONITEUR = CFG.get("prix_creno_pro_moniteur", "9,99 €")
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
NAV = [
    ("auto-ecoles/", "Auto-écoles", "auto-ecoles"),
    ("candidat-libre/", "Candidat libre", "candidat-libre"),
    ("centres-examen/", "Centres d'examen", "centres"),
    ("alertes/", "Alertes places", "alertes"),
    ("pack-candidat-libre/", "Le pack", "pack"),
    ("pro/", "Espace pros", "pro"),
    ("contact/", "Nous contacter", "contact"),
]
FOOTER = [
    ("auto-ecoles/", "Auto-écoles"), ("candidat-libre/", "Candidat libre"), ("centres-examen/", "Centres d'examen"),
    ("alertes/", "Alertes places"),
    ("pack-candidat-libre/", "Pack candidat libre"), ("moniteurs/", "Moniteurs"), ("cout-du-permis/", "Coût du permis"),
    ("examen/", "Jour de l'examen"), ("pro/", "Espace pros"), ("methode/", "Méthode"),
    ("contact/", "Nous contacter"), ("confidentialite/", "Confidentialité"), ("mentions-legales/", "Mentions légales"),
    ("cgv/", "Conditions de vente"),
]
GENERATED_DIRS = ["auto-ecoles", "candidat-libre", "examen", "cout-du-permis", "methode", "confidentialite",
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


# ---------------------------------------------------------------- centres d'examen (onglet « Centres d'examen »)
# Difficulté d'un département = réussite au 1er passage des élèves de ses auto-écoles (fichier officiel, data/index.json).
# Centres = data/centres_examen.json, rempli seulement depuis des sources officielles (DRIEAT, préfectures, DDT).
CENTRES_EXAMEN = json.loads((DATA / "centres_examen.json").read_text(encoding="utf-8")) if (DATA / "centres_examen.json").exists() else {}
NIVEAUX_DIFFICULTE = ["Très dur", "Dur", "Dans la moyenne", "Plus facile", "Le plus facile"]


def centres_path(d):
    return f'centres-examen/{slug(d["nom"])}-{d["code"].lower()}/'


def maps_recherche(q):
    return "https://www.google.com/maps/search/?api=1&query=" + quote(q)


# Carte de France en tuiles (une case par département, à peu près à sa place) : colonne, ligne. Faite à la main
# depuis la position des départements, Île-de-France groupée autour de Paris. Outre-mer : rangée à part.
_TUILES_LIGNES = {
    0: {7: "62"},
    1: {5: "76", 6: "80", 7: "60", 8: "59"},
    2: {3: "50", 4: "14", 5: "27", 6: "95", 7: "93", 8: "02", 9: "08", 10: "55"},
    3: {2: "22", 3: "35", 4: "61", 5: "78", 6: "92", 7: "75", 8: "77", 9: "51", 10: "54", 11: "57", 12: "67"},
    4: {1: "29", 2: "56", 3: "53", 4: "72", 5: "28", 6: "91", 7: "94", 8: "89", 9: "10", 10: "52", 11: "88", 12: "68"},
    5: {3: "44", 4: "49", 5: "37", 6: "41", 7: "45", 8: "58", 9: "21", 10: "70", 11: "25", 12: "90"},
    6: {3: "85", 4: "79", 5: "86", 6: "36", 7: "18", 8: "03", 9: "71", 10: "39", 11: "74"},
    7: {3: "17", 4: "16", 5: "87", 6: "23", 7: "63", 8: "42", 9: "69", 10: "01", 11: "73"},
    8: {4: "33", 5: "24", 6: "19", 7: "15", 8: "43", 9: "07", 10: "38", 11: "05"},
    9: {3: "40", 4: "47", 5: "82", 6: "46", 7: "12", 8: "48", 9: "84", 10: "26", 11: "04"},
    10: {3: "64", 4: "32", 5: "31", 6: "81", 7: "34", 8: "30", 9: "13", 10: "83", 11: "06"},
    11: {4: "65", 5: "09", 6: "11", 7: "66", 12: "2B"},
    12: {12: "2A"},
}
TUILES = {code: (col, lig) for lig, cases in _TUILES_LIGNES.items() for col, code in cases.items()}
OUTRE_MER = ["971", "972", "973", "974", "976", "975", "977", "98"]


def voisins_tuiles(code):
    """Départements voisins sur la carte en tuiles (les 8 cases autour)."""
    if code not in TUILES:
        return []
    c, l = TUILES[code]
    autour = {(c + dc, l + dl) for dc in (-1, 0, 1) for dl in (-1, 0, 1) if (dc, dl) != (0, 0)}
    return [k for k, v in TUILES.items() if v in autour]


def centres_du_dep(code):
    return ((CENTRES_EXAMEN.get("departements") or {}).get(code) or {})


def ville_sans_parentheses(v):
    return re.sub(r"\s*\(.*\)", "", v)


def requete_centre(c):
    ville = ville_sans_parentheses(c["ville"])
    return (f'{c["lieu"]}, {ville}' if c.get("lieu") else f"Centre d'examen du permis de conduire, {ville}") + ", France"


def id_centre(c, i):
    return f'centre-{slug(ville_sans_parentheses(c["ville"]))}-{i + 1}'


ICONES_CE = {
    "pin": '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="9.5" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    "examen": '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 4h6l1 2h3v14H5V6h3z M9 12l2 2 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    "ecole": '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 9.5 12 5l9 4.5-9 4.5z M7 11.5V16c1.5 1.4 3.2 2 5 2s3.5-.6 5-2v-4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    "cloche": '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z M10 20.5a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    "voiture": '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 16.5V12l2-5h10l2 5v4.5M5 16.5h14M5 16.5V19M19 16.5V19M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
}


def jauge_html(niv):
    """Cinq barres de difficulté : niv 0 = « Très dur » (5 barres pleines), 4 = « Le plus facile » (1 barre)."""
    pleines = 5 - niv
    barres = "".join(f'<span class="{"plein" if i < pleines else ""}"></span>' for i in range(5))
    return f'<span class="ce-barres niv-{niv}" aria-hidden="true">{barres}</span>'


def carte_tuiles_svg(L, deps_by_code, rang_diff, niv_de, nb_cl):
    """Carte de France en tuiles colorées selon la difficulté (rampe d'un seul bleu, du plus facile au plus dur,
    validée clair et sombre). Chaque tuile est un lien vers la page du département ; l'info est aussi dans le texte."""
    T, G = 44, 48
    out = []

    def tuile(code, x, y):
        d = deps_by_code.get(code)
        if not d:
            return ""
        if code in rang_diff:
            niv = niv_de(code)
            classe = f"niv-{niv}"
            info = f'{pct(d["moyenne"])} de réussite, {rang_txt(rang_diff[code])} plus dur sur {nb_cl}, {NIVEAUX_DIFFICULTE[niv]}'
        else:
            classe, info = "niv-na", "pas de taux publié"
        return (f'<a href="{L(centres_path(d))}" class="tuile" data-code="{esc(code)}" data-nom="{esc(d["nom"])}" '
                f'data-info="{esc(info)}" aria-label="{esc(d["nom"])} ({esc(code)}) : {esc(info)}">'
                f'<rect class="{classe}" x="{x}" y="{y}" width="{T}" height="{T}" rx="6"/>'
                f'<text x="{x + T / 2}" y="{y + T / 2 + 5}" text-anchor="middle">{esc(code)}</text></a>')

    for code, (c, l) in TUILES.items():
        out.append(tuile(code, c * G, l * G))
    om = [c for c in OUTRE_MER if c in deps_by_code]
    y_om = 14 * G
    out.append(f'<text class="tuiles-legende" x="{1 * G}" y="{y_om - 10}">Outre-mer</text>')
    for i, code in enumerate(om):
        out.append(tuile(code, (1 + i) * G, y_om))
    largeur, hauteur = 14 * G, y_om + G
    return (f'<svg class="tuiles" viewBox="0 0 {largeur} {hauteur}" role="group" aria-label="Carte de France des départements, '
            f'du plus dur (bleu foncé) au plus facile (bleu clair)">{"".join(out)}</svg>')


def centres_liste_html(d):
    """Centres d'examen d'un département (source officielle citée), chacun avec « Voir sur la carte » et « Itinéraire »."""
    info = centres_du_dep(d["code"])
    src = ((CENTRES_EXAMEN.get("meta") or {}).get("sources") or {}).get(info.get("source", ""), {})
    source_txt = (f'<p class="small ce-source">Source : {esc(src["nom"])} ({esc(src["date"])}), '
                  f'<a href="{esc(src["url"])}" target="_blank" rel="noopener">document officiel</a>. '
                  'Le lieu exact du rendez-vous est toujours écrit sur ta convocation RdvPermis.</p>') if src else ""
    centres = info.get("centres") or []
    if not centres:
        txt = info.get("remarque") or ("On n'a pas encore la liste officielle des centres de ce département : elle arrive "
                                        "au fur et à mesure, toujours depuis une source officielle. Ta convocation RdvPermis "
                                        "donne l'adresse exacte de ton centre.")
        return (f'<div class="ce-vide">{ICONES_CE["pin"]}<p>{esc(txt)}</p>'
                f'<a class="btn btn-ghost btn-small" href="{esc(maps_recherche("centre examen permis de conduire " + d["nom"]))}" '
                f'target="_blank" rel="noopener">Chercher sur Google Maps</a></div>{source_txt}')
    items = []
    for i, c in enumerate(centres):
        ville = ville_sans_parentheses(c["ville"])
        q = requete_centre(c)
        note = f'<span class="centre-note">{esc(c["note"])}</span>' if c.get("note") else ""
        lieu = f'<span class="centre-lieu">{esc(c["lieu"])}</span>' if c.get("lieu") else ""
        items.append(
            f'<li class="centre" id="{id_centre(c, i)}"><span class="centre-pin" aria-hidden="true">{i + 1}</span>'
            f'<div class="centre-txt"><strong>{esc(c["ville"])}</strong>{lieu}{note}</div>'
            f'<div class="centre-actions"><button class="btn btn-small" type="button" data-carte="{esc(q)}" data-carte-titre="{esc(ville)}" hidden>'
            f'Voir sur la carte<span class="visually-hidden"> : {esc(ville)}</span></button>'
            f'<a class="btn btn-ghost btn-small" href="{esc(maps_recherche(q))}" target="_blank" rel="noopener">'
            f'Itinéraire<span class="visually-hidden"> vers le centre de {esc(ville)}</span></a></div></li>')
    return f'<ol class="centres">{"".join(items)}</ol>{source_txt}'


def panneau_carte(q_defaut, titre_defaut, recherche=False):
    """Carte Google Maps d'un centre, chargée seulement quand on la demande (rien n'est envoyé à Google avant)."""
    note = ("Recherche Google Maps : les résultats ne sont pas vérifiés par Créno." if recherche
            else "La carte vient de Google Maps.")
    return (f'<aside class="ce-carte" data-ce-carte data-q="{esc(q_defaut)}" data-titre="{esc(titre_defaut)}" '
            f'data-recherche="{1 if recherche else 0}" aria-label="Carte">'
            f'<div class="ce-carte-vide">{ICONES_CE["pin"]}<p><strong>La carte des centres</strong></p>'
            f'<p class="small">Elle se charge seulement si tu la demandes : Google reçoit alors ton adresse IP et peut déposer des cookies.</p>'
            f'<button class="btn btn-signal btn-small" type="button" data-carte-ouvrir hidden>Afficher la carte</button>'
            f'<noscript><p class="small">La carte a besoin de JavaScript. Utilise les boutons « Itinéraire ».</p></noscript></div>'
            f'<p class="ce-carte-titre small" hidden></p><p class="small ce-carte-note" hidden>{esc(note)}</p></aside>')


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
    (initTestEligibilite dans app.js). pack_href : lien du bouton vers le pack (#acheter sur la page du pack)."""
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
        data-auto-ecoles="{esc(L("auto-ecoles/"))}" data-candidat-libre="{esc(L("candidat-libre/"))}">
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


MENTION_MONITEURS = ('<p class="small">La vitrine des moniteurs sur Créno est gratuite. Celles marquées « Partenaire » '
                     'ont pris Créno Pro (payant) pour être mises en avant et apparaissent en premier.</p>')


def initiales(nom):
    mots = [m for m in re.split(r"[\s.\-']+", nom or "") if m]
    return "".join(m[0] for m in mots[:2]).upper() or "?"


def vitrine_html(L, p, exemple=False):
    """Vitrine d'un moniteur indépendant (ou d'une auto-école) de data/pros.json : prénom et initiale, diplôme, prix,
    voiture à double commande, secteur, auto-école de rattachement, boutons Appeler / Écrire (clics comptés)."""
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
    return (f'<article class="{classe}"><div class="vitrine-tete"><span class="vitrine-avatar" aria-hidden="true">{esc(initiales(nom))}</span>'
            f'<div class="vitrine-qui"><h3>{esc(nom)}</h3><p>{esc(sous)}</p></div><div class="vitrine-badges">{badges}</div></div>'
            f'{pres}{prix_html}{infos_html}<p class="rank-chips">{offres}</p><div class="rank-actions">{boutons}</div></article>')


def pros_html(L, pros, dep=None):
    """Vitrines des moniteurs indépendants et auto-écoles vérifiés (data/pros.json), de tout Créno ou d'un département."""
    # Un moniteur Créno Pro peut être visible dans 3 départements au plus (champ deps de data/pros.json).
    items = [p for p in pros if p.get("verifie", True) and (dep is None or p.get("dep") == dep or dep in p.get("deps", []))]
    if not items:
        return "" if dep else ('<p class="empty-state">L\'annuaire démarre : aucun moniteur vérifié pour l\'instant. '
                               'Laisse ta demande ci-dessous, on te met en relation avec un pro de ton département.</p>')
    items.sort(key=lambda p: (not est_partenaire(p), p.get("type") != "moniteur", p.get("dep", ""), p.get("ville", ""), p.get("nom", "")))
    mention = MENTION_MONITEURS if any(est_partenaire(p) for p in items) else ""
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
  <p><a class="link-strong" href="{L(centres_path(d))}">Les centres d'examen {esc(en_dep(d["nom"]))} et la difficulté du département</a></p>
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

    # --- centres d'examen : carte de la difficulté, recherche, classement, puis une page par département
    nat = meta.get("moyenne_nationale")
    classes = sorted([d for d in deps if d.get("moyenne") is not None], key=lambda d: (d["moyenne"], d["code"]))
    nb_cl = len(classes)
    rang_diff = {d["code"]: i + 1 for i, d in enumerate(classes)}

    def niv_de(code):
        return min(4, (rang_diff[code] - 1) * 5 // nb_cl)

    def nb_centres(d):
        return len(centres_du_dep(d["code"]).get("centres") or [])

    def niveau_html(d):
        if d["code"] not in rang_diff:
            return '<span class="ce-niveau niv-na">Pas de taux publié</span>'
        n = niv_de(d["code"])
        return (f'<span class="ce-niveau">{jauge_html(n)}<span><strong>{NIVEAUX_DIFFICULTE[n]}</strong> · '
                f'{pct(d["moyenne"])}</span></span>')

    def carte_dep(L, d):
        n = nb_centres(d)
        rang = rang_diff.get(d["code"])
        centres_txt = (plural(n, "centre d'examen", "centres d'examen") if n else
                       ("Aucun centre dans la liste officielle" if centres_du_dep(d["code"]).get("source") else "Adresses bientôt"))
        return (f'<li class="ce-dep" data-code="{esc(d["code"])}" data-rang="{rang or 999}" data-idf="{1 if d["code"] in IDF else 0}" '
                f'data-centres="{n}"><a href="{L(centres_path(d))}"><span class="dep-code">{esc(d["code"])}</span>'
                f'<span class="ce-dep-corps"><span class="ce-dep-nom">{esc(d["nom"])}</span>'
                f'<span class="ce-dep-centres">{centres_txt}</span>{niveau_html(d)}'
                f'<span class="ce-dep-rang">{(rang_txt(rang) + " plus dur sur " + str(nb_cl)) if rang else ""}</span></span></a></li>')

    nb_centres_total = sum(nb_centres(d) for d in deps)
    path = "centres-examen/"
    L = Links(depuis(path), explicit)
    plus_durs, plus_faciles = classes[:5], list(reversed(classes[-5:]))
    podium = lambda liste: "".join(
        f'<li><a href="{L(centres_path(d))}"><span class="podium-rang">{rang_diff[d["code"]]}</span>'
        f'<span class="dep-code">{esc(d["code"])}</span><span class="podium-nom">{esc(d["nom"])}</span>'
        f'<span class="podium-taux">{pct(d["moyenne"])}</span></a></li>' for d in liste)
    index_recherche = []
    for d in deps:
        n = nb_centres(d)
        index_recherche.append({"t": "d", "c": d["code"], "n": d["nom"], "u": L(centres_path(d)),
                                "s": (plural(n, "centre", "centres") + " · " if n else "") +
                                     (f'{NIVEAUX_DIFFICULTE[niv_de(d["code"])]} · {pct(d["moyenne"])}' if d["code"] in rang_diff else "")})
        for i, c in enumerate(centres_du_dep(d["code"]).get("centres") or []):
            index_recherche.append({"t": "c", "c": d["code"], "n": f'Centre d\'examen de {ville_sans_parentheses(c["ville"])}',
                                    "u": L(centres_path(d)) + "#" + id_centre(c, i),
                                    "s": f'{c.get("lieu") or c.get("note") or ""} · {d["nom"]} ({d["code"]})'.strip(" ·")})
    legende = "".join(f'<li><span class="ce-pastille niv-{i}" aria-hidden="true"></span>{n}</li>'
                      for i, n in enumerate(NIVEAUX_DIFFICULTE)) + '<li><span class="ce-pastille niv-na" aria-hidden="true"></span>Pas de taux</li>'
    body = f'''<div class="ce-page">
<section class="ce-hero">
  <div class="wrap stack">
    {fil_ariane(L, [("Accueil", ""), ("Centres d'examen", None)], "crumbs-dark")}
    <p class="ce-kicker">{nb_cl} départements classés · {plural(nb_centres_total, "centre", "centres")} avec adresse · sources officielles</p>
    <h1>Centres d'examen du permis B</h1>
    <p class="ce-lede">Trouve ton centre d'examen, son adresse et l'itinéraire. Et regarde si ton département fait partie des plus durs pour réussir du premier coup.</p>
    <form class="finder ce-finder" role="search" data-ce-recherche onsubmit="return false">
      <label class="finder-label" for="ce-q">Rechercher un département, une ville ou un centre</label>
      <div class="finder-row">
        <input id="ce-q" type="search" placeholder="Ex. Essonne, 91, Massy" autocomplete="off" role="combobox"
          aria-autocomplete="list" aria-expanded="false" aria-controls="ce-liste-res">
      </div>
      <ul class="finder-list" id="ce-liste-res" role="listbox" aria-label="Résultats" hidden></ul>
      <p class="finder-msg" role="status"></p>
    </form>
    <script type="application/json" id="ce-index">{json.dumps(index_recherche, ensure_ascii=False).replace("</", "<\\/")}</script>
  </div>
</section>
<div class="wrap stack-lg page-pad">
  <dl class="ce-stats">
    <div><dt>{pct(nat)}</dt><dd>de réussite au 1er passage en France</dd></div>
    <div><dt>{pct(plus_durs[0]["moyenne"])}</dt><dd>dans le département le plus dur : {esc(plus_durs[0]["nom"])}</dd></div>
    <div><dt>{pct(plus_faciles[0]["moyenne"])}</dt><dd>dans le plus facile : {esc(plus_faciles[0]["nom"])}</dd></div>
    <div><dt>{nb_centres_total}</dt><dd>centres d'examen avec leur adresse (Île-de-France)</dd></div>
  </dl>

  <section class="ce-carte-bloc" aria-labelledby="ce-carte-titre">
    <div class="ce-carte-gauche">
      <h2 id="ce-carte-titre">La carte de la difficulté</h2>
      <p class="small">Plus la case est foncée, plus le permis est dur à décrocher du premier coup. Touche un département pour voir ses centres d'examen.</p>
      <div class="tuiles-cadre" data-tuiles>{carte_tuiles_svg(L, deps_by_code, rang_diff, niv_de, nb_cl)}<div class="tuile-info" role="status" hidden></div></div>
      <ul class="ce-legende">{legende}</ul>
    </div>
    <div class="ce-podiums">
      <div class="ce-podium"><h3>Les plus durs</h3><ol>{podium(plus_durs)}</ol></div>
      <div class="ce-podium"><h3>Les plus faciles</h3><ol>{podium(plus_faciles)}</ol></div>
    </div>
  </section>

  <section class="block" id="classement-difficulte" aria-labelledby="ce-tous">
    <div class="block-head"><h2 id="ce-tous">Tous les départements</h2></div>
    <div class="ce-outils" data-ce-outils hidden>
      <div class="ce-seg" role="group" aria-label="Trier">
        <span class="ce-seg-titre">Trier</span>
        <button type="button" data-tri="dur" aria-pressed="true">Plus durs d'abord</button>
        <button type="button" data-tri="facile" aria-pressed="false">Plus faciles d'abord</button>
        <button type="button" data-tri="num" aria-pressed="false">Par numéro</button>
      </div>
      <div class="ce-seg" role="group" aria-label="Afficher">
        <span class="ce-seg-titre">Afficher</span>
        <button type="button" data-filtre="tous" aria-pressed="true">Tous</button>
        <button type="button" data-filtre="idf" aria-pressed="false">Île-de-France</button>
        <button type="button" data-filtre="centres" aria-pressed="false">Avec les adresses</button>
      </div>
    </div>
    <ul class="ce-deps" data-ce-deps>{"".join(carte_dep(L, d) for d in sorted(deps, key=lambda d: (rang_diff.get(d["code"], 999), d["code"])))}</ul>
  </section>

  <section class="block note-block" aria-labelledby="ce-methode">
    <h2 id="ce-methode">D'où viennent ces chiffres</h2>
    <ul class="tips">
      <li>La difficulté : la réussite au 1er passage de l'examen pratique B des élèves des auto-écoles du département, dans le fichier officiel de la Sécurité routière du {date_import}. Moyenne en France : {pct(nat)}. Les départements sont rangés en 5 niveaux de même taille.</li>
      <li>Ce classement ne mesure pas le délai pour avoir une place d'examen.</li>
      <li>Les adresses des centres : listes officielles de l'État (Île-de-France : DRIEAT, avril 2024). Les autres régions arrivent au fur et à mesure.</li>
    </ul>
    <a class="link-strong" href="{L("methode/")}">La méthode de Créno</a>
  </section>
</div>
</div>'''
    write(path, page(L, path, "centres", "Centres d'examen du permis B : adresses et départements les plus durs | Créno",
                     "Carte des départements où le permis B est le plus dur à décrocher (taux officiels) et adresse des centres d'examen, avec l'itinéraire.",
                     body, [jsonld_ariane([("Accueil", ""), ("Centres d'examen", path)])], "centres"), 0.8)

    for d in deps:
        path = centres_path(d)
        L = Links(depuis(path), explicit)
        code = d["code"]
        centres = centres_du_dep(code).get("centres") or []
        if code in rang_diff:
            n = niv_de(code)
            diff_bloc = (f'<div class="ce-diff panel"><div class="ce-diff-haut">{jauge_html(n)}<div><p class="ce-diff-niveau">{NIVEAUX_DIFFICULTE[n]}</p>'
                         f'<p class="small">{rang_txt(rang_diff[code])} département le plus dur sur {nb_cl} pour réussir du premier coup</p></div></div>'
                         f'<div class="ce-compare" role="img" aria-label="Réussite au 1er passage : {esc(pct(d["moyenne"]))} {esc(en_dep(d["nom"]))}, {esc(pct(nat))} en France">'
                         f'<div class="ce-compare-ligne"><span>{esc(d["nom"])}</span><span class="ce-compare-piste"><span class="ce-compare-barre" style="width:{round(d["moyenne"] * 100, 1)}%"></span></span><strong>{pct(d["moyenne"])}</strong></div>'
                         f'<div class="ce-compare-ligne ce-compare-fr"><span>France</span><span class="ce-compare-piste"><span class="ce-compare-barre" style="width:{round(nat * 100, 1)}%"></span></span><strong>{pct(nat)}</strong></div></div>'
                         f'<p class="small">Réussite au 1er passage de l\'examen pratique B, élèves des auto-écoles (fichier officiel de la Sécurité routière, {date_import}).</p></div>')
        else:
            diff_bloc = '<div class="ce-diff panel"><p>Pas encore de taux de réussite officiel pour ce département.</p></div>'
        if centres:
            q0, t0, rech = requete_centre(centres[0]), ville_sans_parentheses(centres[0]["ville"]), False
        else:
            q0, t0, rech = f"centre d'examen permis de conduire {d['nom']}", d["nom"], True
        voisins = [deps_by_code[v] for v in voisins_tuiles(code) if v in deps_by_code]
        voisins.sort(key=lambda v: rang_diff.get(v["code"], 999))
        voisins_html = "".join(
            f'<li><a href="{L(centres_path(v))}"><span class="dep-code">{esc(v["code"])}</span><span>{esc(v["nom"])}</span>'
            f'{(jauge_html(niv_de(v["code"])) + "<em>" + pct(v["moyenne"]) + "</em>") if v["code"] in rang_diff else ""}</a></li>'
            for v in voisins)
        voisins_bloc = (f'<section class="block" aria-labelledby="ce-voisins"><h2 id="ce-voisins">Les départements voisins</h2>'
                        f'<ul class="ce-voisins">{voisins_html}</ul></section>') if voisins else ""
        lien_ae = (f'<li><a href="{L(d["url"])}">{ICONES_CE["ecole"]}<span><strong>Les auto-écoles</strong> {esc(en_dep(d["nom"]))}, classées par réussite</span></a></li>'
                   if d.get("nb_taux") else "")
        titre_liste = plural(len(centres), "centre d'examen", "centres d'examen") if centres else "Les centres d'examen"
        body = f'''<div class="ce-page">
<section class="ce-hero ce-hero-dep">
  <div class="wrap stack">
    {fil_ariane(L, [("Accueil", ""), ("Centres d'examen", "centres-examen/"), (f'{d["nom"]} ({code})', None)], "crumbs-dark")}
    <div class="ce-dep-tete"><span class="ce-plaque" aria-hidden="true">{esc(code)}</span>
      <div><p class="ce-kicker">Centres d'examen du permis B</p><h1>{esc(d["nom"])}<span class="visually-hidden"> ({esc(code)})</span></h1></div></div>
  </div>
</section>
<div class="wrap stack-lg page-pad">
  {diff_bloc}
  <div class="ce-dep-grille">
    <section class="ce-liste-bloc" aria-labelledby="ce-liste">
      <h2 id="ce-liste">{titre_liste}</h2>
      {centres_liste_html(d)}
    </section>
    {panneau_carte(q0, t0, rech)}
  </div>
  <section class="block" aria-labelledby="ce-prep">
    <h2 id="ce-prep">Préparer ton examen</h2>
    <ul class="ce-liens">
      <li><a href="{L("examen/")}">{ICONES_CE["examen"]}<span><strong>Le jour de l'examen</strong> : quoi apporter, comment ça se passe</span></a></li>
      {lien_ae}
      <li><a href="{L("alertes/")}">{ICONES_CE["cloche"]}<span><strong>Les alertes places</strong> : sois prévenu quand des places sont vues</span></a></li>
      <li><a href="{L("candidat-libre/")}">{ICONES_CE["voiture"]}<span><strong>En candidat libre</strong> : louer une voiture à double commande</span></a></li>
    </ul>
  </section>
  {voisins_bloc}
  <a class="link-strong" href="{L("centres-examen/")}">Tous les départements et la carte de la difficulté</a>
</div>
</div>'''
        write(path, page(L, path, "centres", f'Centres d\'examen du permis B {en_dep(d["nom"])} ({code}) : adresses et difficulté | Créno',
                         (f'{plural(len(centres), "centre", "centres")} d\'examen du permis B {en_dep(d["nom"])} avec l\'itinéraire, et la réussite officielle au 1er passage ({pct(d["moyenne"])}).'
                          if centres and d.get("moyenne") is not None else
                          f'Les centres d\'examen du permis B {en_dep(d["nom"])} et la réussite officielle au 1er passage'
                          + (f' ({pct(d["moyenne"])}).' if d.get("moyenne") is not None else ".")),
                         body, [jsonld_ariane([("Accueil", ""), ("Centres d'examen", "centres-examen/"), (f'{d["nom"]} ({code})', path)])],
                         "centres", code), 0.7 if code in IDF else 0.5)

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
         "Comment passer le permis B en candidat libre : NEPH, RdvPermis, accompagnateur, location d'une voiture à double commande, délais d'annulation.",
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
        ("pro/demandes/fermer/", "Fermer ma demande", "fermer", "Fermeture de ta demande…", "moniteurs/", "Revenir à la page Moniteurs"),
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
            "cgv_lede": "le Pack candidat libre (avec ou sans la formule + DDT), l'abonnement aux Alertes et Créno Pro pour les pros.",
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
            "cgv_lede": "le Pack candidat libre (avec ou sans la formule + DDT), et Créno Pro pour les pros. Les alertes places d'examen sont gratuites pour un département.",
            "cgv_offre_alertes": ("<li><strong>Alertes places d'examen</strong> : gratuites pour un département à la fois (le pack permet d'en suivre "
                                  "plusieurs), aucun paiement n'est demandé. Si elles deviennent "
                                  "payantes un jour, tu seras prévenu à l'avance et rien ne sera prélevé sans ton accord.</li>"),
            "cgv_paiement_alertes": "",
            "cgv_resil_alertes": "",
            "cgv_retract_alertes": "",
        }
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
            "test_eligibilite_pack": test_eligibilite(L, "#formules"), "delai_dossier": DELAI_DOSSIER,
            "prix_pack_ddt": esc(PRIX_PACK_DDT),
            "contact_direct": (f'<p class="small">Tu préfères un e-mail ? Écris à <a href="mailto:{esc(CONTACT)}">{esc(CONTACT)}</a>.</p>'
                               if CONTACT else ""),
            "pros": pros_html(L, pros), "vitrine_exemple": vitrine_html(L, VITRINE_EXEMPLE, exemple=True), "editeur": editeur_html, "mediateur": mediateur_html,
            "nb_pages_villes": fr_int(stats["villes"]), "nb_pages_deps": fr_int(stats["departements"]),
        })
        if explicit:
            body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
        write(path, page(L, path, section or "autre", title, desc, body,
                         [jsonld_ariane([("Accueil", ""), (crumb, path)])], section), prio)

    # --- demandes d'élèves, vues par les pros
    path = "pro/demandes/"
    L = Links(depuis(path), explicit)
    body = fill((TPL / "pro-demandes.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, "options_departements": options_deps,
        "fil_ariane": fil_ariane(L, [("Accueil", ""), ("Espace pros", "pro/"), ("Demandes d'élèves", None)])})
    if explicit:
        body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
    write(path, page(L, path, "pro", "Demandes d'élèves : examens blancs, heures, voitures double commande | Créno",
                     "Les élèves de ton département cherchent un examen blanc, des heures avec un moniteur ou une voiture à double commande. Réponds-leur via Créno.",
                     body, [jsonld_ariane([("Accueil", ""), ("Espace pros", "pro/"), ("Demandes d'élèves", path)])], "pro"), 0.4)

    # --- demander une place en candidat libre. Les démarches de chaque département sont réservées au pack :
    # elles sont dans Supabase (table ddt_demarches), plus dans le dépôt public.
    path = "candidat-libre/demander-une-place/"
    L = Links(depuis(path), explicit)
    body = fill((TPL / "demande-place.html").read_text(encoding="utf-8"), {
        **common, "root": L.root, "options_departements": options_deps, "prix_pack": esc(PRIX_PACK),
        "prix_pack_ddt": esc(PRIX_PACK_DDT),
        "fil_ariane": fil_ariane(L, [("Accueil", ""), ("Candidat libre", "candidat-libre/"), ("Demander une place", None)]),
        "test_eligibilite": test_eligibilite(L, L("pack-candidat-libre/")),
        "options_ddt_form": "".join(f'<option value="DDT du {esc(d["code"])} ({esc(d["nom"])})">{esc(d["nom"])} ({esc(d["code"])})</option>'
                                    for d in deps),
    })
    if explicit:
        body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
    write(path, page(L, path, "candidat-libre", "Demander une place d'examen en candidat libre à la DDT | Créno",
                     "Pas de place candidat libre sur RdvPermis ? Dans la plupart des départements, il faut la demander à la DDT. "
                     "Ce qu'est la DDT, le test pour savoir si tu peux passer en candidat libre, et comment monter ta demande.",
                     body, [jsonld_ariane([("Accueil", ""), ("Candidat libre", "candidat-libre/"), ("Demander une place", path)])],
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
            "delai_dossier": DELAI_DOSSIER, "prix_pack": esc(PRIX_PACK), "prix_pack_ddt": esc(PRIX_PACK_DDT)})
        if explicit:
            body = re.sub(r'href="((?:\.\./)*[a-z0-9\-/]*/)"', lambda m: f'href="{m.group(1)}index.html"', body)
        write(path, page(L, path, "compte" if path == "compte/" else "prive", f"{titre} | Créno", desc, body, noindex=True), sitemap=False)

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
        {"paiement_au_contact": PAIEMENT_AU_CONTACT, "prix_contact_centimes": PRIX_CONTACT_CENTIMES}), encoding="utf-8")
    (out_dir / "data" / "badges.json").write_text(json.dumps(badges, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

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
