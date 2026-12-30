"""Parcours d'entraînement autour des centres d'examen du permis B (réservés au Pack candidat libre).

Lancé par .github/workflows/parcours-examen.yml (le bac à sable de Claude n'a pas accès à ces serveurs).

Pour chaque centre de data/centres_examen.json (source officielle, ville + lieu) :
  1. géocodage avec la Base Adresse Nationale (Géoplateforme de l'IGN, sinon api-adresse.data.gouv.fr) ;
  2. les rues autour (rayon RAYON m) depuis OpenStreetMap (Overpass), avec les feux, stops, cédez-le-passage,
     giratoires et limitations de vitesse qui y sont cartographiés ;
  3. calcul de parcours en boucle de 20 à 30 minutes (voir calculer()), avec les étapes (noms de rues) et les
     endroits à travailler. Ce ne sont PAS les parcours de l'inspecteur : des parcours d'entraînement, à vérifier.

Modes :
  --brut DOSSIER     écrit seulement les données téléchargées (un fichier par centre), pour mettre au point le calcul
  --depuis DOSSIER   calcule à partir de données déjà téléchargées (sans réseau)
  --supabase         range les parcours calculés dans la table parcours_centres (SUPABASE_URL, SUPABASE_SERVICE_KEY)
  --index            met à jour data/parcours_index.json (liste PUBLIQUE : centre, ville, nombre de parcours, date)
  --sortie DOSSIER   écrit aussi les parcours calculés en fichiers (pour les regarder)
  --dep 91,92 | idf  départements (idf par défaut) ; --max N : N centres au plus

Données : © les contributeurs d'OpenStreetMap, licence ODbL (attribution sur la page des parcours et /methode/).
"""
import argparse
import gzip
import json
import math
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from parcours_calcul import NB_MIN, calculer  # noqa: E402

RACINE = Path(__file__).resolve().parent.parent
CENTRES = RACINE / "data" / "centres_examen.json"
INDEX = RACINE / "data" / "parcours_index.json"
IDF = ["75", "77", "78", "91", "92", "93", "94", "95"]
RAYON = 4000  # mètres autour du centre
UA = "CrenoBot/1.0 (+https://www.xn--crnopermis-c7a.fr/methode/ ; parcours d'entrainement)"
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
            "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
GEOCODEURS = ["https://data.geopf.fr/geocodage/search", "https://api-adresse.data.gouv.fr/search/"]
ROUTES = ("motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|road|"
          "motorway_link|trunk_link|primary_link|secondary_link|tertiary_link")
TYPES_VOIE = (r"rue|avenue|av\.|boulevard|bd|chemin|route|allée|allee|place|impasse|quai|cours|square|esplanade|voie|"
              r"sentier|sente|parvis|rond-point|rocade|promenade|mail|chaussée|chaussee|traverse|montée|montee")


MOTS_VIDES = set("rue avenue av boulevard bd chemin route allee place impasse quai cours square esplanade voie sentier sente "
                 "parvis rond point rocade promenade mail traverse montee zone za zi zac artisanale industrielle "
                 "de du des la le les l d au aux et en sur sous bis ter saint sainte st ste".split())


# mots trop courants pour identifier un lieu nommé : « Parking Intermarché » ne doit pas donner n'importe quel « Parking »
GENERIQUES_POI = set("parking salle centre espace complexe maison zone sports jeux aire stade place gare sncf quartier".split())


def mots(s):
    """Mots utiles d'un nom de rue (« 1 rond-point de Bréhuel » -> {« brehuel »}) : sans type de voie, article ni numéro."""
    s = re.sub(r"[’'`-]", " ", str(s))
    return {m for m in plat(s).split() if len(m) > 1 and not m.isdigit() and m not in MOTS_VIDES}


def mots_liste(s):
    """Comme mots(), dans l'ordre du texte."""
    s = re.sub(r"[’'`-]", " ", str(s))
    return [m for m in plat(s).split() if len(m) > 1 and not m.isdigit() and m not in MOTS_VIDES]


def distance(a, t):
    """Nombre de lettres à changer, ajouter ou enlever (Levenshtein), arrêté à 2."""
    if abs(len(a) - len(t)) > 1:
        return 2
    avant = list(range(len(t) + 1))
    for i, ca in enumerate(a, 1):
        ligne = [i]
        for j, ct in enumerate(t, 1):
            ligne.append(min(avant[j] + 1, ligne[j - 1] + 1, avant[j - 1] + (ca != ct)))
        avant = ligne
    return avant[-1]


def proches(a, t):
    # une seule faute permise, et seulement pour un mot d'au moins 4 lettres (« marche » n'est pas « mace »)
    return a == t or (min(len(a), len(t)) >= 4 and distance(a, t) <= 1)


def meme_rue(attendus, trouves, dernier=None):
    """Un mot en commun, à une faute près (« Penherr » / « Penher », « Roierie » / « Roirie »). Avec dernier : ce mot-là
    (le nom principal, en fin de nom de rue) doit se retrouver, pas seulement un prénom (« place Henri Bodelot » n'est pas
    « place Henri Cadot »)."""
    if dernier:
        return any(proches(dernier, t) for t in trouves)
    return any(proches(a, t) for a in attendus for t in trouves)


def plat(s):  # « Saint-Marcel » et « saint marcel » se comparent pareil
    s = unicodedata.normalize("NFKD", str(s).replace("œ", "oe").replace("Œ", "Oe")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def slug(s):
    s = unicodedata.normalize("NFD", s.replace("œ", "oe").replace("Œ", "Oe")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def lire(url, data=None, timeout=120):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


# ---------------------------------------------------------------- centres
def charger_centres(deps):
    d = json.loads(CENTRES.read_text(encoding="utf-8"))
    sources = d.get("sources") or d.get("meta", {}).get("sources", {})
    out = []
    for dep in deps:
        info = d.get("departements", {}).get(dep)
        if not info:
            continue
        vus = {}
        for c in info.get("centres", []):
            if c.get("meme_que"):  # même centre qu'un autre département (Paris passe à Bobigny) : pas de nouveau calcul
                continue
            base = f"{dep}-{slug(re.sub(r'[(].*?[)]', '', c['ville']))}"
            vus[base] = vus.get(base, 0) + 1
            ident = base if vus[base] == 1 else f"{base}-{vus[base]}"
            src = sources.get(info.get("source"), {})
            out.append({"id": ident, "dep": dep, "ville": c["ville"], "lieu": c.get("lieu", ""), "note": c.get("note", ""),
                        "commune": c.get("commune", ""), "cp": c.get("cp", ""), "recherche": c.get("recherche", []),
                        "point": c.get("point"), "eviter": c.get("eviter", []), "rayon": c.get("rayon"),
                        "source": {"nom": src.get("nom", ""), "date": src.get("date", ""), "url": src.get("url", "")}})
    return out


# ---------------------------------------------------------------- géocodage (Base Adresse Nationale)
def communes_de(c):
    ville = c["ville"]
    principale = re.sub(r"\s*\(.*?\)", "", ville).strip()
    communes = [principale] + [x.strip() for x in re.findall(r"\((.*?)\)", ville)]
    if c.get("commune"):  # commune exacte donnée par la source (« Vernon » est à Saint-Marcel)
        communes = [c["commune"]]
    morceaux = [x.strip() for x in re.split(r"[,()]", c.get("lieu") or "") if x.strip()]
    if len(morceaux) > 1:  # « …, chemin du Moulin Rouge, Villenoy » : le dernier morceau peut être la commune
        m = morceaux[-1]
        if (not re.search(r"\d|\b(" + TYPES_VOIE + r")\b|parking|zone|\bz[ai]c?\b|parc|centre|caserne|direction|angle|face|stade|public|priv",
                          m, re.I) and len(m) < 40 and m[0].isupper()):
            communes.append(m)
    return communes


def requetes(c):
    communes = communes_de(c)
    lieu = c.get("lieu") or ""
    morceaux = [x.strip() for x in re.split(r"[,()]", lieu) if x.strip()]
    voies = re.findall(r"((?:\d+\s*(?:bis|ter)?\s+)?\b(?:" + TYPES_VOIE + r")\b[^,;()]*?)(?=\s+et\s+|\s*[,;()]|$)", lieu, re.I)
    qs = []
    for v in voies:
        for com in communes:
            qs.append(("address", f"{v.strip()} {com}"))
    for v in voies:  # sans le numéro (« 5 bis boulevard Leclerc » -> « boulevard Leclerc »), en dernier recours
        sans = re.sub(r"^\d+\s*(?:bis|ter)?\s+", "", v.strip(), flags=re.I)
        if sans != v.strip():
            for com in communes:
                qs.append(("address", f"{sans} {com}"))
    if not voies:  # lieu-dit numéroté (« Subdivision, 2 le Haut Dick ») : cherché comme une adresse
        for m in morceaux:
            if re.match(r"^\d+\s*(?:bis|ter)?\s+(?:le|la|les|l')\b", m, re.I):
                for com in communes:
                    qs.append(("address", f"{m} {com}"))
    if not voies and lieu:
        for com in communes:
            qs.append(("poi", f"{lieu} {com}"))
    for r in c.get("recherche") or []:  # requêtes de secours écrites dans data/centres_examen.json (source dans precision)
        if isinstance(r, list) and len(r) == 2 and r[0] in ("address", "poi"):
            qs.append((r[0], r[1]))
    for m in morceaux:  # « Parking du centre commercial X% » : le centre commercial par son nom, en dernier recours
        nom = re.search(r"centre commercial\s+\S.*", m, re.I)
        if voies and nom:
            for com in communes[:1]:
                qs.append(("poi", f"{nom.group(0)} {com}"))
    seen, uniques = set(), []
    for q in qs:
        if q not in seen:
            seen.add(q)
            uniques.append(q)
    return uniques


def geocoder(c):
    dep = c["dep"]
    prefixe = "20" if dep in ("2A", "2B") else dep
    if c.get("cp"):  # centre situé hors du département des candidats (Paris passe à Bobigny) : on suit son code postal
        prefixe = c["cp"][:2]
    meilleur = None
    # mots des communes, retirés des requêtes pour comparer seulement le nom de la rue
    communes = communes_de(c)
    fins = sorted(communes + [c["ville"]], key=len, reverse=True)

    def nom_de_rue(q):  # la requête sans la commune ajoutée à la fin (« Rue de la Forêt Saint-Brice-sous-Forêt »)
        for f in fins:
            if q.lower().endswith(" " + f.lower()):
                return q[: -len(f) - 1]
        return q
    for index, q in requetes(c):
        attendus = mots(nom_de_rue(q)) if index == "address" else set()
        dernier = (mots_liste(nom_de_rue(q)) or [None])[-1] if index == "address" else None
        # lieu nommé (« Aérodrome de Laon-Chambry ») : un mot commun hors noms de communes (« Pont de Petite Synthe » refusé)
        attendus_poi = (mots(nom_de_rue(q)) - mots(" ".join(fins))) if index == "poi" else set()
        if index == "address" and not attendus:  # « avenue Béthune » : aucun nom de rue, la réponse serait n'importe quelle avenue
            continue
        if index == "poi" and not attendus_poi:  # « Zone artisanale » : aucun nom propre, la réponse serait n'importe quel lieu
            continue
        for base in GEOCODEURS:
            if index == "poi" and "geopf" not in base:
                continue
            params = {"q": q, "limit": 3}
            if "geopf" in base:
                params["index"] = index
            try:
                rep = lire(base + "?" + urllib.parse.urlencode(params), timeout=30)
            except Exception as e:  # serveur indisponible : on essaie l'autre
                print(f"  géocodage {base} : {e}", file=sys.stderr)
                continue
            for f in rep.get("features") or []:
                p = f.get("properties") or {}
                cp = str(p.get("postcode") or p.get("postalcode") or "")
                if isinstance(p.get("postcode"), list):
                    cp = str(p["postcode"][0])
                score = float(p.get("score") or 0)
                if not cp.startswith(prefixe) or score < 0.5:
                    continue
                if p.get("type") == "municipality":  # le centre de la commune n'est pas le centre d'examen
                    continue
                if c.get("cp") and cp != c["cp"]:
                    continue
                # même commune que la source (« route de Plouvorn » existe aussi à Saint-Martin-des-Champs)
                ville_r = p.get("city") or p.get("municipality") or ""
                ville_r = " ".join(ville_r) if isinstance(ville_r, list) else str(ville_r)
                if ville_r and not any(plat(x) in plat(ville_r) or plat(ville_r) in plat(x) for x in communes):
                    continue
                if attendus:  # « 1 rond-point de Bréhuel » ne doit pas donner « 1 rond-point de Kerguesten »
                    trouve = mots(str(p.get("street") or p.get("name") or p.get("label") or ""))
                    if trouve and not meme_rue(attendus, trouve, dernier):
                        continue
                if attendus_poi:
                    nom_p = p.get("name") or p.get("label") or ""
                    trouve_p = mots(" ".join(map(str, nom_p)) if isinstance(nom_p, list) else str(nom_p)) - mots(" ".join(fins))
                    # nom fait seulement de la commune (« SAM Expo » donnait « Saint-Amand-Montrond ») : refusé
                    if not trouve_p or not meme_rue(attendus_poi, trouve_p):
                        continue
                    # un mot propre demandé (« Intermarché ») doit se retrouver : un mot courant (« Parking ») ne suffit pas
                    propres = attendus_poi - GENERIQUES_POI
                    if propres and not ((trouve_p - GENERIQUES_POI) and meme_rue(propres, trouve_p - GENERIQUES_POI)):
                        continue
                if c.get("eviter"):  # lieu de même nom ailleurs dans la commune (La Teste : « rue du Maréchal Leclerc » à Cazaux)
                    tout = " ".join(str(p.get(k) or "") for k in ("label", "name", "district", "locality", "oldcity", "context"))
                    if any(plat(e) in plat(tout) for e in c["eviter"]):
                        continue
                lon, lat = f["geometry"]["coordinates"][:2]
                rang = {"housenumber": 3, "street": 2}.get(p.get("type"), 1) + score
                nom = p.get("label") or p.get("name") or q
                nom = ", ".join(map(str, nom)) if isinstance(nom, list) else str(nom)
                if index == "poi" and p.get("city"):  # « Pont de Petite Synthe » -> avec sa commune, pour la relecture
                    ville_p = p["city"]
                    nom += " (" + (", ".join(map(str, ville_p)) if isinstance(ville_p, list) else str(ville_p)) + ")"
                cand = {"lat": round(lat, 6), "lon": round(lon, 6), "label": nom,
                        "score": round(score, 2), "type": p.get("type") or index, "requete": q, "rang": rang}
                if meilleur is None or cand["rang"] > meilleur["rang"]:
                    meilleur = cand
            break  # le premier géocodeur qui répond suffit pour cette requête
        if meilleur and meilleur["type"] == "housenumber" and meilleur["score"] >= 0.7:
            break
        time.sleep(0.2)
    if meilleur:
        meilleur.pop("rang", None)
    return meilleur


# ---------------------------------------------------------------- OpenStreetMap
def osm(lat, lon, rayon=RAYON):
    q = (f'[out:json][timeout:180];way(around:{rayon},{lat},{lon})["highway"~"^({ROUTES})$"]->.r;'
         f'.r out body;node(w.r);out;')
    derniere = ""
    for essai in range(3):
        for url in OVERPASS:
            try:
                rep = lire(url, data=urllib.parse.urlencode({"data": q}).encode(), timeout=200)
                if "error" in (rep.get("remark") or "").lower():
                    raise RuntimeError(rep["remark"][:150])
                if rep.get("elements"):
                    return rep["elements"]
                raise RuntimeError("réponse vide")
            except Exception as e:
                derniere = f"{url} : {e}"
                print(f"  OpenStreetMap {derniere}", file=sys.stderr)
        time.sleep(20 * (essai + 1))
    raise RuntimeError(f"OpenStreetMap ne répond pas ({derniere})")


def rayon_de(c):
    """Rayon des rues à télécharger : RAYON, ou plus pour un centre en montagne (champ « rayon » de data/centres_examen.json :
    Propriano, Corte n'avaient aucune boucle de 30 min dans 4 km)."""
    return max(RAYON, int(c.get("rayon") or RAYON))


def osm_cache(dossier, c, geo, jours=120):
    """Rues déjà téléchargées pour ce centre (cache du robot, actions/cache) : gardées 120 jours, et seulement si le départ
    n'a pas bougé de plus de 30 m. Évite de redemander toute la France à OpenStreetMap à chaque réglage du calcul."""
    f = Path(dossier) / f"{c['id']}.json.gz"
    try:
        d = json.loads(gzip.decompress(f.read_bytes()).decode("utf-8"))
        age = (date.today() - date.fromisoformat(d["date"])).days
        dist = math.hypot((d["lat"] - geo["lat"]) * 110540, (d["lon"] - geo["lon"]) * 111320 * math.cos(math.radians(geo["lat"])))
        if age <= jours and dist <= 30 and d.get("elements") and d.get("rayon", RAYON) >= rayon_de(c):
            return d["elements"]
    except (OSError, ValueError, KeyError):
        pass
    return None


def osm_garder(dossier, c, geo, elements):
    Path(dossier).mkdir(parents=True, exist_ok=True)
    corps = json.dumps({"lat": geo["lat"], "lon": geo["lon"], "date": date.today().isoformat(), "rayon": rayon_de(c),
                        "elements": elements},
                       separators=(",", ":")).encode("utf-8")
    (Path(dossier) / f"{c['id']}.json.gz").write_bytes(gzip.compress(corps, 6))


# ---------------------------------------------------------------- Supabase
def supabase(methode, chemin, corps=None, prefer=None):
    url = os.environ["SUPABASE_URL"].strip().rstrip("/")
    cle = os.environ["SUPABASE_SERVICE_KEY"].strip()
    h = {"apikey": cle, "Content-Type": "application/json"}
    if not cle.startswith("sb_"):
        h["Authorization"] = f"Bearer {cle}"
    if prefer:
        h["Prefer"] = prefer
    req = urllib.request.Request(f"{url}/rest/v1/{chemin}", method=methode, headers=h,
                                 data=json.dumps(corps).encode() if corps is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            t = r.read().decode()
            return json.loads(t) if t else None
    except urllib.error.HTTPError as e:
        try:
            j = json.loads(e.read().decode(errors="replace"))
            quoi = f"{j.get('code', '')} {j.get('message', '')}".strip()[:200]
        except ValueError:
            quoi = ""
        raise RuntimeError(f"Supabase a répondu {e.code} {quoi}") from None


_DEJA_ECRITES = [0]


def tous_les_panneaux(res, elements):
    """Ajoute aux parcours calculés TOUS leurs panneaux (passages piétons, ralentisseurs, priorités, limitations), avec les
    mêmes règles que « Apprendre à conduire » : scripts/panneaux_parcours.mjs lit les fonctions de assets/app.js (Node)."""
    entree = json.dumps({"elements": elements, "origine": res["carte"]["origine"], "parcours": res["parcours"]})
    r = subprocess.run(["node", str(RACINE / "scripts" / "panneaux_parcours.mjs")], input=entree, capture_output=True,
                       text=True, encoding="utf-8", timeout=300)
    if r.returncode:
        raise RuntimeError(f"panneaux : {r.stderr.strip()[-300:]}")
    neufs = json.loads(r.stdout)
    # sécurité : seuls les panneaux changent, jamais le tracé ni les étapes
    if [(p["d"], p["etapes"]) for p in neufs] != [(p["d"], p["etapes"]) for p in res["parcours"]]:
        raise RuntimeError("panneaux : le tracé a changé, résultat refusé")
    res["parcours"] = neufs


def ajouter_panneaux(centres, a, lignes):
    """Mode « panneaux » : complète les parcours déjà rangés dans Supabase, sans recalculer aucun tracé."""
    total, faits, rates = {}, 0, 0
    for c in centres:
        try:
            ligne = supabase("GET", f"parcours_centres?id=eq.{urllib.parse.quote(c['id'])}&select=id,donnees")
            res = (ligne or [{}])[0].get("donnees")
            if not res or not res.get("parcours"):
                continue
            o = (res.get("carte") or {}).get("origine")
            if not o:
                raise RuntimeError("ancien calcul sans origine : à recalculer")
            geo = {"lat": o[0], "lon": o[1]}
            elements = osm_cache(a.cache, c, geo) if a.cache else None
            depuis = "cache"
            if elements is None:
                elements, depuis = osm(geo["lat"], geo["lon"], rayon_de(c)), "OpenStreetMap"
                if a.cache:
                    osm_garder(a.cache, c, geo, elements)
                time.sleep(2)
            avant = len(json.dumps(res, ensure_ascii=False)) // 1024
            tous_les_panneaux(res, elements)
            apres = len(json.dumps(res, ensure_ascii=False)) // 1024
            if a.supabase:
                supabase("PATCH", f"parcours_centres?id=eq.{urllib.parse.quote(c['id'])}", {"donnees": res}, prefer="return=minimal")
        except (RuntimeError, OSError, subprocess.SubprocessError, ValueError, KeyError) as e:
            rates += 1
            lignes.append(f"- ❌ {c['ville']} ({c['dep']}) : {str(e)[:200]}")
            continue
        faits += 1
        evts = {}
        for p in res["parcours"]:
            for k, v in p["resume"].items():
                evts[k] = evts.get(k, 0) + v
                total[k] = total.get(k, 0) + v
        vit = sorted({l[1] for p in res["parcours"] for l in p["limites"] if l[1]})
        lignes.append(f"- ✅ {c['ville']} ({c['dep']}, {depuis}) : " + ", ".join(f"{k} {v}" for k, v in sorted(evts.items())) +
                      f" · limitations {vit} · {avant} -> {apres} Ko")
    lignes += ["", f"**{faits} centres complétés, {rates} échecs.** " + ", ".join(f"{k} {v}" for k, v in sorted(total.items()))]
    resume(lignes)


OSRM = "https://router.project-osrm.org/route/v1/driving/"


def controle_osrm(c, res, lignes):
    """Contrôle des liens Google Maps avec un 2e GPS (OSRM, données OpenStreetMap, autres vitesses que les nôtres) : on lui
    donne le centre et les 8 étapes du lien, et on mesure la part de notre parcours qu'il suit (à 20 m près), et la part de
    son trajet qui sort du nôtre. Google n'est pas testable sans clé payante : OSRM en est une approximation honnête.
    Serveur public de démonstration : 1 demande par seconde au plus, seulement sur demande (--verifier)."""
    import math
    from urllib.parse import urlparse, parse_qs
    o = (res.get("carte") or {}).get("origine")
    if not o:
        return None
    lat0, lon0 = o
    kx, ky = math.cos(math.radians(lat0)) * 111320.0, 110540.0
    def xy(la, lo):
        return ((lo - lon0) * kx, -(la - lat0) * ky)   # y vers le sud, comme les tracés du site
    def points(d):
        x = y = 0
        pts = []
        for t, a1, b1 in re.findall(r"([Ml])(-?\d+) (-?\d+)", d):
            a1, b1 = int(a1), int(b1)
            if t == "M":
                x, y = a1, b1
            else:
                x, y = x + a1, y + b1
            pts.append((x, y))
        return pts
    def densifier(pts, pas=10.0):
        out = []
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            n = max(1, int(math.hypot(bx - ax, by - ay) / pas))
            out += [(ax + (bx - ax) * i / n, ay + (by - ay) * i / n) for i in range(n)]
        return out + pts[-1:]
    def part_proche(a, b, seuil=20.0):
        cases = {}
        for p in b:
            cases.setdefault((int(p[0] // 25), int(p[1] // 25)), []).append(p)
        ok = 0
        for p in a:
            cx, cy = int(p[0] // 25), int(p[1] // 25)
            if any(math.hypot(p[0] - q[0], p[1] - q[1]) <= seuil
                   for i in (-1, 0, 1) for j in (-1, 0, 1) for q in cases.get((cx + i, cy + j), [])):
                ok += 1
        return ok / (len(a) or 1)
    resultats = []
    for p in res["parcours"]:
        q = parse_qs(urlparse(p.get("gmaps", "")).query)
        try:
            dep = tuple(map(float, q["origin"][0].split(",")))
            wps = [tuple(map(float, w.split(","))) for w in q.get("waypoints", [""])[0].split("|") if w]
        except (KeyError, ValueError):
            continue
        coords = ";".join(f"{lo:.6f},{la:.6f}" for la, lo in [dep] + wps + [dep])
        try:
            req = urllib.request.Request(OSRM + coords + "?overview=full&geometries=geojson&continue_straight=true",
                                         headers={"User-Agent": "CrenoBot/1.0 (controle des parcours, crenopermis.fr)"})
            with urllib.request.urlopen(req, timeout=40) as r:
                j = json.loads(r.read())
        except Exception as e:
            lignes.append(f"  - OSRM n'a pas répondu ({str(e)[:80]})")
            time.sleep(2)
            continue
        time.sleep(1.1)
        if j.get("code") != "Ok" or not j.get("routes"):
            continue
        osrm = densifier([xy(la, lo) for lo, la in j["routes"][0]["geometry"]["coordinates"]])
        nous = densifier(points(p["d"]))
        resultats.append((part_proche(nous, osrm), part_proche(osrm, nous), len(wps)))
    if resultats:
        lignes.append(f"  - 🧭 2e GPS (OSRM) avec les étapes du lien Google : parcours suivi à "
                      + ", ".join(f"{a:.0%}" for a, _, _ in resultats) + " ; trajet hors parcours : "
                      + ", ".join(f"{1 - b:.0%}" for _, b, _ in resultats) + f" ({resultats[0][2]} étapes)")
    return resultats


def resume(lignes):
    """Écrit dans le Summary les lignes pas encore écrites (appelé après chaque centre : un lancement coupé garde son bilan)."""
    nouvelles = lignes[_DEJA_ECRITES[0]:]
    _DEJA_ECRITES[0] = len(lignes)
    if not nouvelles:
        return
    texte = "\n".join(nouvelles) + "\n"
    print(texte)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(texte)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dep", default="idf")
    ap.add_argument("--max", type=int, default=0)
    ap.add_argument("--brut")
    ap.add_argument("--depuis")
    ap.add_argument("--sortie")
    ap.add_argument("--supabase", action="store_true")
    ap.add_argument("--verifier", type=int, default=0,
                    help="contrôle les liens Google Maps de N centres avec un 2e GPS (OSRM, serveur public de démonstration)")
    ap.add_argument("--panneaux", action="store_true", help="complète les panneaux des parcours déjà rangés, sans recalculer les tracés")
    ap.add_argument("--index", action="store_true")
    ap.add_argument("--centres", default="", help="seulement ces centres (identifiants séparés par des virgules)")
    ap.add_argument("--cache", default="", help="dossier des rues déjà téléchargées (lu puis complété)")
    ap.add_argument("--moins-de", type=int, default=0,
                    help="seulement les centres qui ont moins de N parcours dans data/parcours_index.json (ou aucun)")
    ap.add_argument("--changements", default="/tmp/parcours_changements.json",
                    help="où noter les changements de la liste des centres faits par ce lancement")
    ap.add_argument("--appliquer", default="", help="rejoue un fichier de changements sur data/parcours_index.json, puis s'arrête")
    a = ap.parse_args(argv)
    if a.appliquer:
        ch = json.loads(Path(a.appliquer).read_text(encoding="utf-8"))
        appliquer_changements(ch.get("faits", []), ch.get("retires", []))
        print(f"Liste des centres : {len(ch.get('faits', []))} ajoutés ou remplacés, {len(ch.get('retires', []))} retirés.")
        return 0
    choisis = {x.strip() for x in a.centres.split(",") if x.strip()}
    if choisis and a.dep.strip().lower() == "idf":  # départements tirés des identifiants (« 29-brest » -> 29)
        a.dep = ",".join(sorted({x.split("-")[0] for x in choisis}))
    if a.dep.strip().lower() == "tout":  # tous les départements de data/centres_examen.json
        deps = sorted(json.loads(CENTRES.read_text(encoding="utf-8")).get("departements", {}))
    else:
        deps = IDF if a.dep.strip().lower() == "idf" else [x.strip().upper() for x in a.dep.split(",") if x.strip()]
    centres = charger_centres(deps)
    if a.moins_de:
        try:
            nb_avant = {x["id"]: x.get("nb", 0) for x in json.loads(INDEX.read_text(encoding="utf-8")).get("centres", [])}
        except (OSError, ValueError):
            nb_avant = {}
        centres = [c for c in centres if nb_avant.get(c["id"], 0) < a.moins_de]
    if choisis:
        inconnus = choisis - {c["id"] for c in centres}
        if inconnus:
            print(f"Centres inconnus : {', '.join(sorted(inconnus))}", file=sys.stderr)
        centres = [c for c in centres if c["id"] in choisis]
    if a.max:
        centres = centres[:a.max]
    lignes = ["## Parcours d'examen", "", f"{len(centres)} centres ({', '.join(deps)}), rayon {RAYON} m.", ""]
    if a.panneaux:
        ajouter_panneaux(centres, a, lignes)
        return 0
    faits = []
    controles = []
    rates = []  # centres non trouvés cette fois : on retire leur ancien résultat (il pourrait être faux)
    for c in centres:
        resume(lignes)
        print(f"== {c['id']} : {c['ville']} | {c['lieu']}")
        if a.depuis:
            brut = json.loads((Path(a.depuis) / f"{c['id']}.json").read_text(encoding="utf-8"))
            geo, elements = brut["geo"], brut["osm"]
        else:
            geo = geocoder(c) if c["lieu"] else None
            if not geo and c.get("point"):
                # place absente de la Base Adresse Nationale : position donnée dans data/centres_examen.json (code plus d'une capture)
                pt = c["point"]
                geo = {"lat": float(pt["lat"]), "lon": float(pt["lon"]), "type": "point", "score": 1,
                       "label": f"point fixé ({pt.get('source', 'centres_examen.json')})"}
            if not geo:
                lignes.append(f"- ❌ {c['ville']} ({c['dep']}) : adresse introuvable (« {c['lieu'] or 'aucun lieu dans la source'} »).")
                rates.append(c["id"])
                continue
            elements = osm_cache(a.cache, c, geo) if a.cache else None
            if elements is None:
                try:
                    elements = osm(geo["lat"], geo["lon"], rayon_de(c))
                except RuntimeError as e:
                    lignes.append(f"- ❌ {c['ville']} ({c['dep']}) : {e}")
                    continue
                if a.cache:
                    osm_garder(a.cache, c, geo, elements)
                time.sleep(2)  # poli avec les serveurs gratuits
        if a.brut:
            Path(a.brut).mkdir(parents=True, exist_ok=True)
            (Path(a.brut) / f"{c['id']}.json").write_text(json.dumps({"centre": c, "geo": geo, "osm": elements}), encoding="utf-8")
            nb_w = sum(1 for e in elements if e["type"] == "way")
            lignes.append(f"- ✅ {c['ville']} ({c['dep']}) : {geo['label']} (score {geo['score']}, {geo['type']}), {nb_w} rues.")
            continue
        try:
            res = calculer(c, geo, elements)
            tous_les_panneaux(res, elements)
        except Exception as e:  # un centre qui échoue n'arrête pas les autres
            lignes.append(f"- ❌ {c['ville']} ({c['dep']}) : calcul impossible ({str(e)[:200]}) · départ trouvé : "
                          f"« {geo.get('label', '?')} ».")
            continue
        res["genere_le"] = date.today().isoformat()
        rues = res.pop("rues", None)  # plan des rues pour « Crée ton parcours » : colonne à part, chargée seulement à la demande
        taille = len(json.dumps(res, ensure_ascii=False)) // 1024
        taille_rues = len(json.dumps(rues, ensure_ascii=False, separators=(",", ":"))) // 1024 if rues else 0
        if a.sortie:
            Path(a.sortie).mkdir(parents=True, exist_ok=True)
            (Path(a.sortie) / f"{c['id']}.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
            if rues:
                (Path(a.sortie) / f"{c['id']}--rues.json").write_text(json.dumps(rues, ensure_ascii=False, separators=(",", ":")),
                                                                     encoding="utf-8")
        if a.verifier and len(controles) < a.verifier:
            controles.append(controle_osrm(c, res, lignes))
        if a.supabase:
            supabase("POST", "parcours_centres?on_conflict=id", {
                "id": c["id"], "departement": c["dep"], "ville": c["ville"], "lieu": c["lieu"],
                "nb": len(res["parcours"]), "donnees": res, "rues": rues, "updated_at": datetime.now(timezone.utc).isoformat()},
                prefer="resolution=merge-duplicates,return=minimal")
        faits.append({"id": c["id"], "dep": c["dep"], "ville": c["ville"], "nb": len(res["parcours"]),
                      "minutes": [p["min"] for p in res["parcours"]], "date": res["genere_le"]})
        details = " ; ".join(f"{p['km']} km, {p['min']} min" for p in res["parcours"])
        # contrôle de qualité (aucun contenu des parcours : seulement des nombres)
        et = [e for p in res["parcours"] for e in p["etapes"]]
        sans_nom = sum(1 for e in et if "la rue suivante" in e["txt"])
        ecarts = [b["d"] - a["d"] for p in res["parcours"] for a, b in zip(p["etapes"], p["etapes"][1:])]
        evts = {}
        for p in res["parcours"]:
            for k, v in p["resume"].items():
                evts[k] = evts.get(k, 0) + v
        details += (f" · {len(et)} étapes dont {sans_nom} sans nom de rue, plus long trajet sans consigne "
                    f"{max(ecarts or [0]) / 1000:.1f} km · " + ", ".join(f"{k} {v}" for k, v in sorted(evts.items())))
        precision = ("" if geo.get("type") in ("housenumber", "point") else " (départ approximatif : rue, sans numéro)")
        precision += f" · départ trouvé : « {geo.get('label', '?')} »"  # pour vérifier que c'est la bonne commune
        if res.get("deplace"):
            precision += f" (départ décalé de {res['deplace']} m pour pouvoir faire une boucle)"
        alerte = "✅" if len(res["parcours"]) >= NB_MIN else "⚠️"
        lignes.append(f"- {alerte} {c['ville']} ({c['dep']}) : {len(res['parcours'])} parcours ({details}), {taille} Ko, plan des rues {taille_rues} Ko{precision}.")
        if a.index:  # liste mise à jour après chaque centre : un lancement coupé (temps dépassé) garde ce qui est fait
            appliquer_changements(faits[-1:], [])
            Path(a.changements).write_text(json.dumps({"faits": faits, "retires": []}, ensure_ascii=False), encoding="utf-8")
    try:
        tous_deps = list(json.loads(CENTRES.read_text(encoding="utf-8")).get("departements", {}))
        valides = {c["id"] for c in charger_centres(tous_deps)}
        anciens = {x["id"] for x in json.loads(INDEX.read_text(encoding="utf-8")).get("centres", [])}
    except (OSError, ValueError):
        valides, anciens = set(), set()
    disparus = sorted(anciens - valides) if valides else []
    for ident in disparus:
        lignes.append(f"- 🧹 {ident} : n'existe plus dans data/centres_examen.json (centre déplacé ou retiré), parcours retirés.")
    rates += [i for i in disparus if i not in rates]
    if a.supabase and rates and not a.brut:
        for ident in rates:
            try:
                supabase("DELETE", f"parcours_centres?id=eq.{urllib.parse.quote(ident)}", prefer="return=minimal")
            except RuntimeError as e:
                lignes.append(f"- ⚠ {ident} : ancien parcours pas retiré ({e}).")
    if a.index and (faits or rates):
        appliquer_changements(faits, rates)
        # les changements de ce lancement, pour les rejouer sur une liste plus récente si quelqu'un a poussé entre-temps
        Path(a.changements).write_text(json.dumps({"faits": faits, "retires": rates}, ensure_ascii=False), encoding="utf-8")
    vus = [x for r in controles if r for x in r]
    if vus:
        moy = sum(a for a, _, _ in vus) / len(vus)
        bons = sum(1 for a, _, _ in vus if a >= 0.9)
        lignes += ["", f"### Contrôle des liens Google Maps (2e GPS : OSRM), {len(vus)} parcours",
                   f"- Parcours suivi en moyenne à {moy:.0%} ; {bons} sur {len(vus)} suivis à 90 % ou plus ; "
                   f"le moins bien : {min(a for a, _, _ in vus):.0%}."]
    resume(lignes)
    return 0


def appliquer_changements(faits, retires):
    """Fusionne dans data/parcours_index.json : centres calculés ajoutés ou remplacés, centres retirés enlevés,
    tous les autres gardés (un autre lancement a pu en ajouter)."""
    try:
        ancien = json.loads(INDEX.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        ancien = {}
    tous = {x["id"]: x for x in ancien.get("centres", [])}
    tous.update({x["id"]: x for x in faits})
    for ident in retires:
        tous.pop(ident, None)
    INDEX.write_text(json.dumps({
        "explication": "Liste PUBLIQUE des centres d'examen qui ont des parcours d'entraînement (réservés au Pack candidat "
                       "libre). Les parcours eux-mêmes sont dans Supabase (table parcours_centres), pas dans le dépôt.",
        "centres": sorted(tous.values(), key=lambda x: (x["dep"], x["ville"]))}, ensure_ascii=False, indent=1) + "\n",
        encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
