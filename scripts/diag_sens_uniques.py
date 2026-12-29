#!/usr/bin/env python3
"""Diagnostic : le calcul d'itinéraire de la Géoplateforme (IGN) respecte-t-il les sens uniques ?

Pour des rues à sens unique d'après OpenStreetMap, dans quelques communes, on demande à l'IGN
le trajet entre deux points de la rue, dans le bon sens puis dans le sens interdit. Si le trajet
« sens interdit » remonte la rue (presque aussi court que la rue, et collé à elle), l'IGN ne connaît
pas ce sens unique (ou OpenStreetMap se trompe : à vérifier sur place).

Rien n'est gardé : le résultat est écrit dans le Summary du lancement (GITHUB_STEP_SUMMARY).
--cible <sha256> : empreinte d'un nom de rue (minuscules, sans accents) à tester en entier, dont le
nom n'est jamais écrit (on garde seulement « rue ciblée »).

Usage : python3 scripts/diag_sens_uniques.py --communes 91549,35238 [--par-commune 25]
"""
import argparse, hashlib, json, math, os, random, sys, time, unicodedata, urllib.parse, urllib.request

OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
            "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
IGN = "https://data.geopf.fr/navigation/itineraire"
UA = "CrenoBot/1.0 (diagnostic sens uniques ; contact : site crénopermis.fr)"
TYPES = {"residential", "unclassified", "tertiary", "secondary", "living_street", "primary"}

lignes = []
def dire(t=""):
    print(t, flush=True)
    lignes.append(t)

def norm(s):
    s = unicodedata.normalize("NFD", (s or "").lower())
    return " ".join("".join(c for c in s if unicodedata.category(c) != "Mn").replace("-", " ").split())

def empreinte(s):
    return hashlib.sha256(norm(s).encode()).hexdigest()

def http_json(url, data=None, timeout=180):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())

def overpass(insee):
    q = f'[out:json][timeout:150];area["ref:INSEE"="{insee}"]["boundary"="administrative"]->.a;' \
        f'way(area.a)["highway"~"^({"|".join(sorted(TYPES))})$"];out tags geom;'
    for url in OVERPASS:
        try:
            return http_json(url, urllib.parse.urlencode({"data": q}).encode())
        except Exception as e:
            print(f"  Overpass {url} : {e}", flush=True)
            time.sleep(3)
    return None

# --- géométrie en mètres autour d'un point ---
def proj(lat0):
    kx = 111320 * math.cos(math.radians(lat0))
    return lambda lat, lon: ((lon) * kx, lat * 110540)

def longueur(pts):
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))

def point_a(pts, s):
    for a, b in zip(pts, pts[1:]):
        l = math.hypot(b[0] - a[0], b[1] - a[1])
        if s <= l and l > 0:
            u = s / l
            return (a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]))
        s -= l
    return pts[-1]

def dist_seg(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    l2 = dx * dx + dy * dy
    u = 0 if not l2 else max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
    return math.hypot(a[0] + u * dx - p[0], a[1] + u * dy - p[1])

def part_collee(route, rue, seuil=8):
    """Part (en longueur) du trajet à moins de `seuil` m de la rue."""
    tot = ok = 0
    for a, b in zip(route, route[1:]):
        l = math.hypot(b[0] - a[0], b[1] - a[1])
        m = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        tot += l
        if min(dist_seg(m, c, d) for c, d in zip(rue, rue[1:])) <= seuil:
            ok += l
    return ok / tot if tot else 0

def ign(resource, a, b):
    """a, b = (lat, lon). Renvoie (distance m, [(lat, lon)...]) ou None."""
    q = {"resource": resource, "profile": "car", "optimization": "fastest",
         "start": f"{a[1]:.6f},{a[0]:.6f}", "end": f"{b[1]:.6f},{b[0]:.6f}",
         "geometryFormat": "geojson", "distanceUnit": "meter", "timeUnit": "second", "getSteps": "false"}
    for essai in range(3):
        try:
            j = http_json(IGN + "?" + urllib.parse.urlencode(q), timeout=40)
            time.sleep(0.3)  # 5 requêtes par seconde au plus
            if j.get("geometry"):
                return float(j.get("distance") or 0), [(c[1], c[0]) for c in j["geometry"]["coordinates"]]
            return None
        except Exception as e:
            print(f"  IGN {resource} : {e}", flush=True)
            time.sleep(2 + 3 * essai)
    return None

def tester(way, resources, P):
    """Renvoie {resource: 'respecte' | 'ignore' | 'incertain'} pour une rue à sens unique."""
    geo = [(g["lat"], g["lon"]) for g in way["geometry"]]
    if way["tags"].get("oneway") == "-1":
        geo = geo[::-1]  # dans le sens permis
    xy = [P(*g) for g in geo]
    L = longueur(xy)
    s0, s1 = 0.25 * L, 0.75 * L
    kx = P(0, 1)[0]
    def ll(p):
        return (p[1] / 110540, p[0] / kx)
    a, b = ll(point_a(xy, s0)), ll(point_a(xy, s1))
    utile = s1 - s0
    res = {}
    for r in resources:
        bon, mauvais = ign(r, a, b), ign(r, b, a)
        if not bon or not mauvais:
            res[r] = "incertain"
            continue
        bon_ok = bon[0] <= 1.3 * utile + 40 and part_collee([P(*g) for g in bon[1]], xy) >= 0.6
        remonte = mauvais[0] <= 1.3 * utile + 40 and part_collee([P(*g) for g in mauvais[1]], xy) >= 0.6
        res[r] = "ignore" if remonte else ("respecte" if bon_ok else "incertain")
    return res

def capacites():
    """Ressources, profils et contraintes (« éviter… ») du service d'itinéraire de la Géoplateforme."""
    dire("## Service d'itinéraire de la Géoplateforme : ce qu'il permet")
    try:
        j = http_json("https://data.geopf.fr/navigation/getcapabilities", timeout=60)
    except Exception as e:
        dire(f"- getcapabilities n'a pas répondu : {e}")
        return
    brut = json.dumps(j, ensure_ascii=False)
    dire(f"- Taille de la réponse : {len(brut)} caractères")
    for res in j.get("resources", []):
        dire(f"### {res.get('id')}")
        for op in res.get("availableOperations", []):
            if op.get("id") != "route":
                continue
            for prm in op.get("availableParameters", []):
                pid = prm.get("id")
                vals = prm.get("values")
                if pid in ("profile", "optimization", "constraints", "waysAttributes", "intermediates", "getBbox"):
                    dire(f"- {pid} : " + json.dumps(vals, ensure_ascii=False)[:1500])
    s = os.environ.get("GITHUB_STEP_SUMMARY")
    if s:
        with open(s, "a", encoding="utf-8") as f:
            f.write("\n".join(lignes) + "\n")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--communes", default="91549,91228,91377,35238,69381,75111")
    ap.add_argument("--par-commune", type=int, default=25)
    ap.add_argument("--resources", default="bdtopo-osrm,bdtopo-valhalla,bdtopo-pgr")
    ap.add_argument("--cible", default="")
    ap.add_argument("--muettes", default="91549", help="communes dont on n'écrit pas les noms de rues")
    ap.add_argument("--capacites", action="store_true", help="écrit seulement ce que permet le service d'itinéraire")
    a = ap.parse_args()
    if a.capacites:
        capacites()
        return
    resources = [r for r in a.resources.split(",") if r]
    muettes = set(a.muettes.split(","))
    rnd = random.Random(29122026)
    dire("## Sens uniques : OpenStreetMap comparé au calcul d'itinéraire de l'IGN")
    dire("")
    dire("Pour chaque rue à sens unique (OpenStreetMap), on demande à l'IGN le trajet dans le sens interdit. "
         "« Ignore » = l'IGN fait remonter la rue en sens interdit.")
    dire("")
    total = {r: {"respecte": 0, "ignore": 0, "incertain": 0} for r in resources}
    for insee in [c for c in a.communes.split(",") if c]:
        j = overpass(insee)
        if not j:
            dire(f"### Commune {insee} : OpenStreetMap n'a pas répondu")
            continue
        ways = j.get("elements", [])
        P0 = None
        uniques, cibles = [], []
        for w in ways:
            t = w.get("tags", {})
            if not w.get("geometry") or len(w["geometry"]) < 2:
                continue
            if P0 is None:
                P0 = proj(w["geometry"][0]["lat"])
            if a.cible and empreinte(t.get("name", "")) == a.cible:
                cibles.append(w)
            if t.get("oneway") not in ("yes", "1", "true", "-1") or t.get("junction") in ("roundabout", "circular"):
                continue
            if t.get("access") in ("private", "no") or t.get("motor_vehicle") in ("no", "private") or t.get("dual_carriageway") == "yes":
                continue
            L = longueur([P0(g["lat"], g["lon"]) for g in w["geometry"]])
            if 60 <= L <= 700 and t.get("highway") != "primary":
                uniques.append(w)
        rnd.shuffle(uniques)
        echantillon = uniques[:a.par_commune]
        dire(f"### Commune {insee} : {len(uniques)} rues à sens unique dans OpenStreetMap, {len(echantillon)} testées")
        compte = {r: {"respecte": 0, "ignore": 0, "incertain": 0} for r in resources}
        ignorees = []
        for w in echantillon:
            res = tester(w, resources, P0)
            for r, v in res.items():
                compte[r][v] += 1
                total[r][v] += 1
            if res.get(resources[0]) == "ignore":
                ignorees.append(w["tags"].get("name") or f"(sans nom, way {w['id']})")
        for r in resources:
            c = compte[r]
            dire(f"- {r} : respecte {c['respecte']}, ignore {c['ignore']}, incertain {c['incertain']}")
        if ignorees and insee not in muettes:
            dire(f"- Rues que {resources[0]} remonte en sens interdit : " + ", ".join(sorted(set(ignorees))[:15]))
        if cibles:
            dire(f"- **Rue ciblée** : {len(cibles)} tronçon(s) dans OpenStreetMap")
            for w in cibles:
                t = w["tags"]
                ow = t.get("oneway", "(non renseigné)")
                ligne = f"  - tronçon {t.get('highway')} : sens unique OSM = {ow}"
                if ow in ("yes", "1", "true", "-1"):
                    L = longueur([P0(g["lat"], g["lon"]) for g in w["geometry"]])
                    if L >= 25:
                        res = tester(w, resources, P0)
                        ligne += " ; IGN : " + ", ".join(f"{r} {v}" for r, v in res.items())
                    else:
                        ligne += f" ; trop court pour le test ({L:.0f} m)"
                dire(ligne)
        dire("")
    dire("### Total")
    for r in resources:
        c = total[r]
        n = sum(c.values()) or 1
        dire(f"- {r} : respecte {c['respecte']} ({100 * c['respecte'] / n:.0f} %), ignore {c['ignore']} "
             f"({100 * c['ignore'] / n:.0f} %), incertain {c['incertain']}")
    s = os.environ.get("GITHUB_STEP_SUMMARY")
    if s:
        with open(s, "a", encoding="utf-8") as f:
            f.write("\n".join(lignes) + "\n")

if __name__ == "__main__":
    main()
