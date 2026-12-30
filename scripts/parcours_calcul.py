"""Calcul des parcours d'entraînement autour d'un centre d'examen (utilisé par scripts/parcours_examen.py).

Entrée : le centre, son point géocodé et les éléments OpenStreetMap (rues + leurs nœuds, format Overpass JSON).
Sortie : un dictionnaire JSON compact, rangé dans Supabase et dessiné par le site (plan en SVG, étapes, lien Google Maps).

Méthode (pas de magie, et pas les parcours de l'inspecteur) :
  1. graphe des rues praticables en voiture (sens uniques respectés), partie connectée la plus grande ;
  2. repérage des situations d'examen cartographiées : giratoires, feux, stops, cédez-le-passage, insertions sur voie
     rapide, zones 30, intersections sans panneau connu (priorité à droite probable) ;
  3. trois boucles qui partent du centre et y reviennent (20 à 30 minutes chacune), chacune dans une direction et avec
     un thème (en ville / giratoires et voie rapide / mixte), sans demi-tour, en évitant de repasser au même endroit ;
  4. les étapes dans l'ordre (noms des rues, sens de rotation, numéro de sortie des giratoires) et les endroits à travailler.
"""
import heapq
import math
import random
import re
import sys

VERSION = 2  # 2 : au moins 5 parcours par centre (27 décembre 2026)
CLASSES = {
    "motorway": ("grand", 110), "trunk": ("grand", 90), "primary": ("grand", 50), "secondary": ("moyen", 50),
    "tertiary": ("moyen", 45), "unclassified": ("rue", 40), "residential": ("rue", 30), "living_street": ("rue", 15),
    "road": ("rue", 30), "motorway_link": ("grand", 60), "trunk_link": ("grand", 50), "primary_link": ("grand", 40),
    "secondary_link": ("moyen", 35), "tertiary_link": ("moyen", 30),
}
MINEURES = {"residential", "unclassified", "living_street", "tertiary", "road"}
RAPIDES = {"motorway", "trunk"}
RANG = {"motorway": 6, "trunk": 5, "primary": 4, "secondary": 3, "tertiary": 2, "unclassified": 1, "residential": 1,
        "road": 1, "living_street": 0, "motorway_link": 1, "trunk_link": 1, "primary_link": 1, "secondary_link": 1,
        "tertiary_link": 1}  # une bretelle cède le passage à la route qu'elle rejoint
ACCES_INTERDITS = {"no", "private", "agricultural", "forestry", "delivery", "emergency"}
PROFILS = [
    ("en ville", {"feux": 3, "priorite": 3, "zone30": 2, "stop": 2, "giratoire": 1, "cedez": 1}),
    ("giratoires et voie rapide", {"insertion": 4, "giratoire": 3, "cedez": 2, "feux": 1}),
    ("mixte", {"stop": 3, "giratoire": 2, "feux": 2, "cedez": 2, "priorite": 2, "zone30": 1}),
    ("priorités et stops", {"priorite": 4, "stop": 3, "cedez": 2, "zone30": 2, "feux": 1}),
    ("feux et carrefours", {"feux": 4, "giratoire": 2, "cedez": 2, "stop": 2, "insertion": 1}),
]
NB_MIN = 5  # au moins 5 parcours par centre (demande de William, 27 décembre 2026)
RECOUVREMENT_MAX = 0.6  # un parcours qui reprend plus de 60 % d'un autre n'en est pas un nouveau
# Durées (29 décembre 2026, William : « le jour du permis, c'est minimum 30 minutes ») : l'épreuve dure 32 minutes, dont au
# moins 25 minutes de conduite (service-public.fr). Durées estimées à allure prudente (Graphe.temps).
CIBLE_MIN, CIBLE_MAX = 34 * 60, 44 * 60  # durée visée de la boucle dessinée (secondes) ; celle que Google reproduit est un peu plus courte
REPRISE_MAX = 0.35  # part d'une boucle « libre » (petite île) qui peut repasser par ses propres rues
ESSAIS_LIBRES = 400  # tirages de carrefours pour ces boucles, par règle de recouvrement
DUREE_PLANCHER = 30 * 60  # en dessous, la boucle n'est pas gardée (William : « minimum 30 minutes »)
DUREE_PLAFOND = 55 * 60  # au-dessus non plus (Toulouse Lalande avait une boucle de 59 min)
RAYON_BASE = 4000  # rayon habituel des rues téléchargées (RAYON de parcours_examen.py)
ECHELLE = 1.0  # rayon du centre / RAYON_BASE : un centre en montagne (champ « rayon ») cherche ses étapes plus loin


# ---------------------------------------------------------------- outils
def vitesse_tag(v, defaut):
    if not v:
        return None
    v = str(v).strip().lower()
    table = {"fr:urban": 50, "fr:rural": 80, "fr:zone30": 30, "fr:walk": 20, "fr:motorway": 130, "fr:zone20": 20,
             "walk": 20, "none": defaut}
    if v in table:
        return table[v]
    m = re.match(r"^(\d{1,3})", v)
    if m:
        n = int(m.group(1))
        if "mph" in v:
            n = round(n * 1.609)
        return n if 5 <= n <= 130 else None
    return None


def angle(dx, dy):
    """Cap en degrés, 0 = nord, sens des aiguilles d'une montre."""
    return math.degrees(math.atan2(dx, dy)) % 360


def ecart(a, b):
    """b - a ramené entre -180 et 180 (positif = vers la droite)."""
    return (b - a + 180) % 360 - 180


def rdp(pts, tol):
    """Simplification d'une ligne (Ramer-Douglas-Peucker), sans récursion."""
    if len(pts) < 3:
        return pts
    garder = [False] * len(pts)
    garder[0] = garder[-1] = True
    pile = [(0, len(pts) - 1)]
    while pile:
        i, j = pile.pop()
        (x1, y1), (x2, y2) = pts[i], pts[j]
        dx, dy = x2 - x1, y2 - y1
        n = math.hypot(dx, dy)
        loin, k = -1.0, -1
        for m in range(i + 1, j):
            if n < 1e-6:  # boucle fermée (départ = arrivée) : distance au point de départ
                d = math.hypot(pts[m][0] - x1, pts[m][1] - y1)
            else:
                d = abs(dy * (pts[m][0] - x1) - dx * (pts[m][1] - y1)) / n
            if d > loin:
                loin, k = d, m
        if loin > tol:
            garder[k] = True
            pile.append((i, k))
            pile.append((k, j))
    return [p for p, g in zip(pts, garder) if g]


def chemin_svg(pts):
    """Ligne en chemin SVG compact (mètres arrondis, y vers le bas)."""
    if not pts:
        return ""
    xs = [round(x) for x, _ in pts]
    ys = [round(-y) for _, y in pts]
    s = f"M{xs[0]} {ys[0]}"
    for i in range(1, len(xs)):
        dx, dy = xs[i] - xs[i - 1], ys[i] - ys[i - 1]
        if dx or dy:
            s += f"l{dx} {dy}"
    return s


# ---------------------------------------------------------------- graphe
class Graphe:
    def __init__(self, elements, lat0, lon0):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = math.cos(math.radians(lat0)) * 111320.0
        self.ky = 110540.0
        self.noeuds = {}       # id -> (x, y, tags)
        self.ways = []         # (tags, [ids])
        for e in elements:
            if e.get("type") == "node":
                self.noeuds[e["id"]] = ((e["lon"] - lon0) * self.kx, (e["lat"] - lat0) * self.ky, e.get("tags") or {})
        for e in elements:
            if e.get("type") != "way":
                continue
            t = e.get("tags") or {}
            hw = t.get("highway")
            if hw not in CLASSES or t.get("area") == "yes":
                continue
            if (t.get("access") in ACCES_INTERDITS or t.get("motor_vehicle") in ACCES_INTERDITS
                    or t.get("motorcar") in ACCES_INTERDITS or t.get("vehicle") in ACCES_INTERDITS):
                continue
            ids = [n for n in e.get("nodes", []) if n in self.noeuds]
            if len(ids) >= 2:
                self.ways.append((t, ids))
        # arêtes orientées
        self.de, self.vers, self.way, self.long = [], [], [], []
        self.sortants, self.entrants = {}, {}
        self.ways_du_noeud = {}
        for wi, (t, ids) in enumerate(self.ways):
            hw = t["highway"]
            ow = str(t.get("oneway", "")).lower()
            rond = t.get("junction") in ("roundabout", "circular")
            sens_unique = ow in ("yes", "true", "1") or (rond and ow != "no") or (hw in ("motorway", "motorway_link") and ow != "no")
            inverse = ow == "-1"
            for a, b in zip(ids, ids[1:]):
                if a == b:
                    continue
                if not inverse:
                    self._arete(a, b, wi)
                if inverse or not sens_unique:
                    self._arete(b, a, wi)
            for n in ids:
                self.ways_du_noeud.setdefault(n, set()).add(wi)
        self.inverse = {}
        index = {(self.de[k], self.vers[k], self.way[k]): k for k in range(len(self.de))}
        for k in range(len(self.de)):
            r = index.get((self.vers[k], self.de[k], self.way[k]))
            if r is not None:
                self.inverse[k] = r
        self.vitesse = []
        for k in range(len(self.de)):
            t = self.ways[self.way[k]][0]
            defaut = CLASSES[t["highway"]][1]
            v = vitesse_tag(t.get("maxspeed"), defaut)
            self.vitesse.append(v)
        self.garder_plus_grande_partie()

    def _arete(self, a, b, wi):
        xa, ya, _ = self.noeuds[a]
        xb, yb, _ = self.noeuds[b]
        k = len(self.de)
        self.de.append(a)
        self.vers.append(b)
        self.way.append(wi)
        self.long.append(math.hypot(xb - xa, yb - ya))
        self.sortants.setdefault(a, []).append(k)
        self.entrants.setdefault(b, []).append(k)

    def garder_plus_grande_partie(self):
        """Composante fortement connexe la plus grande (Kosaraju, sans récursion)."""
        noeuds = list(self.sortants.keys() | self.entrants.keys())
        vu, ordre = set(), []
        for s in noeuds:
            if s in vu:
                continue
            vu.add(s)
            pile = [(s, iter(self.sortants.get(s, [])))]
            while pile:
                n, it = pile[-1]
                avance = False
                for k in it:
                    m = self.vers[k]
                    if m not in vu:
                        vu.add(m)
                        pile.append((m, iter(self.sortants.get(m, []))))
                        avance = True
                        break
                if not avance:
                    ordre.append(n)
                    pile.pop()
        comp, meilleure, taille = {}, None, 0
        for s in reversed(ordre):
            if s in comp:
                continue
            groupe, pile = [s], [s]
            comp[s] = s
            while pile:
                n = pile.pop()
                for k in self.entrants.get(n, []):
                    m = self.de[k]
                    if m not in comp:
                        comp[m] = s
                        groupe.append(m)
                        pile.append(m)
            if len(groupe) > taille:
                meilleure, taille = s, len(groupe)
        self.actifs = {n for n, c in comp.items() if c == meilleure}

    # -- infos
    def tags_way(self, k):
        return self.ways[self.way[k]][0]

    def classe(self, k):
        return self.tags_way(k)["highway"]

    def rond(self, k):
        return self.tags_way(k).get("junction") in ("roundabout", "circular")

    def nom(self, k):
        t = self.tags_way(k)
        if t.get("name"):
            return t["name"]
        if t.get("ref"):
            return t["ref"]
        if t["highway"].endswith("_link"):
            return "la bretelle"
        return ""

    def xy(self, n):
        x, y, _ = self.noeuds[n]
        return x, y

    def latlon(self, n):
        x, y, _ = self.noeuds[n]
        return round(self.lat0 + y / self.ky, 6), round(self.lon0 + x / self.kx, 6)

    def tag_noeud(self, n):
        return self.noeuds[n][2]

    def cap(self, k):
        (xa, ya), (xb, yb) = self.xy(self.de[k]), self.xy(self.vers[k])
        return angle(xb - xa, yb - ya)

    def temps(self, k):
        v = self.vitesse[k] or CLASSES[self.classe(k)][1]
        facteur = 0.8 if v >= 70 else 0.62
        t = self.long[k] / (v / 3.6 * facteur)
        tags = self.tag_noeud(self.vers[k])
        hw = tags.get("highway")
        if hw == "traffic_signals":
            t += 12
        elif hw in ("stop", "give_way"):
            t += 5
        return t

    def degre(self, n):
        """Nombre de branches de rue au nœud (2 = simple point de passage)."""
        voisins = set()
        for k in self.sortants.get(n, []):
            voisins.add(self.vers[k])
        for k in self.entrants.get(n, []):
            voisins.add(self.de[k])
        return len(voisins)

    def plus_proche(self, x, y):
        meilleur, d = None, 1e18
        for n in self.actifs:
            if not self.sortants.get(n):
                continue
            nx, ny = self.xy(n)
            dd = (nx - x) ** 2 + (ny - y) ** 2
            if dd < d:
                meilleur, d = n, dd
        return meilleur

    def plus_proches(self, x, y, nombre=10, rayon=500):
        """Points de départ de secours, du plus proche au plus loin (rayon en mètres) : d'abord des carrefours,
        écartés d'au moins 40 m les uns des autres, pour essayer des rues différentes."""
        tous = []
        for n in self.actifs:
            if not self.sortants.get(n) or not self.entrants.get(n):
                continue
            nx, ny = self.xy(n)
            dd = (nx - x) ** 2 + (ny - y) ** 2
            if dd <= rayon * rayon:
                tous.append((dd, n))
        tous.sort()
        choisis = []
        for carrefour_seulement in (True, False):
            for _, n in tous:
                if len(choisis) >= nombre:
                    return choisis
                if n in choisis or (carrefour_seulement and self.degre(n) < 3):
                    continue
                nx, ny = self.xy(n)
                if all((nx - self.xy(m)[0]) ** 2 + (ny - self.xy(m)[1]) ** 2 >= 40 ** 2 for m in choisis):
                    choisis.append(n)
        return choisis

    # -- recherche du plus court chemin par arêtes (pas de demi-tour)
    def chemin(self, depart_aretes, cible, poids):
        """depart_aretes : [(arête, coût initial)] ; cible : un nœud, ou ("a", arête) pour passer par cette arête précise
        (une bretelle d'insertion). Renvoie la liste d'arêtes."""
        dist, prec, tas = {}, {}, []
        for k, c in depart_aretes:
            if self.vers[k] not in self.actifs:
                continue
            dist[k] = c
            prec[k] = None
            heapq.heappush(tas, (c, k))
        while tas:
            c, k = heapq.heappop(tas)
            if c > dist.get(k, 1e18):
                continue
            v = self.vers[k]
            if (k == cible[1] if isinstance(cible, tuple) else v == cible) and (prec[k] is not None or c > 0):
                chem = [k]
                while prec[chem[-1]] is not None:
                    chem.append(prec[chem[-1]])
                return chem[::-1]
            for s in self.sortants.get(v, []):
                if self.vers[s] not in self.actifs or self.vers[s] == self.de[k]:
                    continue  # jamais de demi-tour (et les rues coupées au bord de la zone sont des impasses)
                nc = c + poids(s)
                if nc < dist.get(s, 1e18):
                    dist[s] = nc
                    prec[s] = k
                    heapq.heappush(tas, (nc, s))
        return None


# ---------------------------------------------------------------- situations repérées
def controle_proche(g, n, k_entree, rayon=30):
    """Feux, stop ou cédez-le-passage sur le nœud n ou juste avant, sur l'arête d'arrivée."""
    hw = g.tag_noeud(n).get("highway")
    if hw in ("traffic_signals", "stop", "give_way"):
        return hw
    dist, k = 0.0, k_entree
    while k is not None and dist < rayon:
        u = g.de[k]
        hw = g.tag_noeud(u).get("highway")
        if hw in ("traffic_signals", "stop", "give_way"):
            return hw
        dist += g.long[k]
        avant = [e for e in g.entrants.get(u, []) if g.way[e] == g.way[k]]
        k = avant[0] if avant else None
    return None


def sens_avant(g, k):
    """True si l'arête k suit l'ordre des nœuds de sa rue dans OpenStreetMap."""
    ids = g.ways[g.way[k]][1]
    try:
        return ids.index(g.de[k]) < ids.index(g.vers[k])
    except ValueError:
        return True


def controle_applicable(g, trajet, i, hw):
    """Le feu, le stop ou le cédez-le-passage du nœud atteint par trajet[i] est-il pour nous ?"""
    k = trajet[i]
    n = g.vers[k]
    t = g.tag_noeud(n)
    d = t.get("direction") or t.get(f"{hw}:direction") or t.get("traffic_signals:direction")
    if d in ("forward", "backward"):
        return (d == "forward") == sens_avant(g, k)
    if hw == "stop" and t.get("stop") == "all":
        return True
    ways = g.ways_du_noeud.get(n, set())
    if len(ways) >= 2:
        if hw == "traffic_signals":
            return True
        # nœud de l'intersection : pour nous seulement si on arrive par la rue la moins importante
        autres = [RANG[g.ways[w][0]["highway"]] for w in ways if w != g.way[k]]
        return bool(autres) and RANG[g.classe(k)] < max(autres)
    # nœud juste avant l'intersection : pour nous si l'intersection est devant (40 m), pas derrière
    dist, j = 0.0, i + 1
    while j < len(trajet) and dist <= 40:
        if g.degre(g.de[trajet[j]]) >= 3 and g.de[trajet[j]] != n:
            return True
        dist += g.long[trajet[j]]
        j += 1
    return g.degre(n) >= 3


def priorite_a_droite(g, k_in, k_out):
    """Intersection sans panneau connu où une rue arrive par la droite : priorité à droite probable."""
    n = g.vers[k_in]
    if g.degre(n) < 3 or g.rond(k_in) or g.rond(k_out):
        return False
    if g.classe(k_in) not in MINEURES or g.classe(k_out) not in MINEURES:
        return False
    if controle_proche(g, n, k_in):
        return False
    cap_in = g.cap(k_in)
    for e in g.entrants.get(n, []):
        if e == k_in or g.de[e] == g.vers[k_out]:
            continue
        if g.classe(e) not in MINEURES and g.classe(e) not in ("secondary",):
            continue
        if g.rond(e):
            continue
        # direction d'où vient cette rue, vue depuis l'arrivée
        x0, y0 = g.xy(n)
        x1, y1 = g.xy(g.de[e])
        a = ecart(cap_in, angle(x1 - x0, y1 - y0))
        if 30 <= a <= 150:  # elle arrive de la droite
            return True
    return False


def candidats(g, depart):
    """Endroits intéressants (nœuds) autour du départ, avec leur type."""
    x0, y0 = g.xy(depart)
    out = []

    def ajoute(n, t, cible=None):
        if n not in g.actifs or not g.sortants.get(n):
            return
        x, y = g.xy(n)
        d = math.hypot(x - x0, y - y0)
        if 450 <= d <= 3600 * ECHELLE:
            out.append((n, t, d, angle(x - x0, y - y0), cible if cible is not None else n))

    vus_rond = set()
    for k in range(len(g.de)):
        if g.rond(k) and g.way[k] not in vus_rond:
            vus_rond.add(g.way[k])
            ajoute(g.de[k], "giratoire")
    for n in g.actifs:
        hw = g.tag_noeud(n).get("highway")
        if hw == "traffic_signals":
            ajoute(n, "feux")
        elif hw == "stop":
            ajoute(n, "stop")
        elif hw == "give_way":
            ajoute(n, "cedez")
    for k in range(len(g.de)):
        c = g.classe(k)
        if c in ("motorway_link", "trunk_link"):
            v = g.vers[k]
            if any(g.classe(s) in RAPIDES for s in g.sortants.get(v, [])) and not any(
                    g.classe(e) in RAPIDES for e in g.entrants.get(g.de[k], [])):
                ajoute(v, "insertion", ("a", k))
        elif g.vitesse[k] == 30 and c in MINEURES and g.degre(g.vers[k]) >= 3:
            ajoute(g.vers[k], "zone30")
    for n in g.actifs:
        if g.degre(n) < 3:
            continue
        ks = g.entrants.get(n, [])
        if ks and all(g.classe(k) in ("residential", "unclassified") for k in ks) and not controle_proche(g, n, ks[0]):
            ajoute(n, "priorite")
    # un seul candidat par endroit (50 m) et par type
    garde, cases = [], set()
    for c in sorted(out, key=lambda c: (c[1], c[0])):
        x, y = g.xy(c[0])
        cle = (c[1], round(x / 50), round(y / 50))
        if cle not in cases:
            cases.add(cle)
            garde.append(c)
    return garde


# ---------------------------------------------------------------- boucles
def choisir_etapes(cands, secteur, profil, deja, nb=3):
    poids = profil[1]
    a0, a1 = secteur
    dans = [c for c in cands if (c[3] - a0) % 360 <= (a1 - a0) % 360 and c[1] in poids and c[0] not in deja]

    def note(c):
        d = c[2]
        f = 1.0 if 1200 <= d <= 3300 * ECHELLE else 0.55
        return poids[c[1]] * f + (c[0] % 97) / 1000.0  # départage stable

    dans.sort(key=note, reverse=True)
    choisis = []
    types = {}
    for c in dans:
        if len(choisis) >= nb:
            break
        if types.get(c[1], 0) >= 2:
            continue
        if any(math.hypot(c[2] * math.sin(math.radians(c[3])) - d[2] * math.sin(math.radians(d[3])),
                          c[2] * math.cos(math.radians(c[3])) - d[2] * math.cos(math.radians(d[3]))) < 500 for d in choisis):
            continue
        choisis.append(c)
        types[c[1]] = types.get(c[1], 0) + 1
    choisis.sort(key=lambda c: (c[3] - a0) % 360)
    return choisis


def boucle(g, depart, etapes, utilises_avant, rapide_ok):
    utilises = {}

    def poids(k):
        p = g.temps(k)
        m = 1 + 3 * utilises.get(k, 0) + 3 * utilises.get(g.inverse.get(k, -1), 0) + 0.6 * utilises_avant.get(k, 0)
        if not rapide_ok and g.classe(k) in RAPIDES | {"motorway_link", "trunk_link"}:
            m *= 2.5
        if g.classe(k) == "living_street":
            m *= 3
        return p * m

    trajet = []
    depart_aretes = [(k, poids(k)) for k in g.sortants.get(depart, [])]
    for i, cible in enumerate([e[4] for e in etapes] + [depart]):
        morceau = g.chemin(depart_aretes, cible, poids)
        if not morceau:
            return None, min(i, len(etapes) - 1)
        if trajet and morceau[0] == trajet[-1]:
            morceau = morceau[1:]
        for k in morceau:
            utilises[k] = utilises.get(k, 0) + 1
        trajet += morceau
        depart_aretes = [(trajet[-1], 0.0)]
    return trajet, None


def duree(g, trajet):
    return sum(g.temps(k) for k in trajet)


# ---------------------------------------------------------------- étapes lisibles
def sortie_giratoire(g, aretes_rond, k_sortie):
    """Numéro de la sortie prise : sorties possibles rencontrées sur l'anneau, jusqu'à celle-ci comprise."""
    n = 0
    for k in aretes_rond:
        v = g.vers[k]
        if any(not g.rond(s) for s in g.sortants.get(v, [])):
            n += 1
    return max(1, n)


def ordinal(n):
    return "1re" if n == 1 else f"{n}e"


def decrire(g, trajet, depart):
    etapes, evenements = [], []
    cumul, d_noeud = 0.0, []
    for k in trajet:
        d_noeud.append(cumul)
        cumul += g.long[k]
    total = cumul

    def ev(i, t, txt, n):
        x, y = g.xy(n)
        evenements.append({"d": round(d_noeud[i] + (g.long[trajet[i]] if i < len(trajet) else 0)), "t": t, "txt": txt,
                           "x": round(x), "y": round(-y)})

    def cap_autour(i, avant=True, longueur=25.0):
        """Cap moyen sur ~25 m avant (ou après) la fin de l'arête i."""
        if avant:
            j, dist = i, 0.0
            while j > 0 and dist < longueur:
                dist += g.long[trajet[j]]
                j -= 1
            a, b = g.xy(g.de[trajet[j]]), g.xy(g.vers[trajet[i]])
        else:
            j, dist = i, 0.0
            while j < len(trajet) - 1 and dist < longueur:
                dist += g.long[trajet[j]]
                j += 1
            a, b = g.xy(g.de[trajet[i]]), g.xy(g.vers[trajet[j]])
        return angle(b[0] - a[0], b[1] - a[1])

    nom0 = g.nom(trajet[0]) or "la rue du centre"
    x, y = g.xy(depart)
    etapes.append({"d": 0, "t": "depart", "txt": f"Départ du centre d'examen, par {nom0}.", "x": round(x), "y": round(-y)})
    i = 0
    vitesse_prec = g.vitesse[trajet[0]]
    while i < len(trajet):
        k = trajet[i]
        v = g.vers[k]
        tags = g.tag_noeud(v)
        hw = tags.get("highway")
        if hw in ("traffic_signals", "stop", "give_way") and i + 1 < len(trajet) and controle_applicable(g, trajet, i, hw):
            if hw == "traffic_signals":
                ev(i, "feux", "Feux tricolores.", v)
            elif hw == "stop":
                ev(i, "stop", "Stop : arrêt complet, roues immobilisées, même si la route est vide.", v)
            else:
                ev(i, "cedez", "Cédez-le-passage : laisse passer ceux de la route que tu rejoins.", v)
        if tags.get("railway") == "level_crossing":
            ev(i, "pn", "Passage à niveau : ne t'arrête jamais dessus.", v)
        elif tags.get("railway") == "tram_level_crossing":
            ev(i, "tram", "Traversée de voies de tramway.", v)
        if i + 1 >= len(trajet):
            i += 1
            continue
        k2 = trajet[i + 1]
        # vitesse
        v2 = g.vitesse[k2]
        if v2 and v2 != vitesse_prec and g.long[k2] > 5:
            reste, j = 0.0, i + 1
            while j < len(trajet) and g.vitesse[trajet[j]] == v2 and reste < 120:
                reste += g.long[trajet[j]]
                j += 1
            if reste >= 120 or j >= len(trajet):
                zone = " (zone 30)" if v2 == 30 and str(g.tags_way(k2).get("maxspeed", "")).lower() == "fr:zone30" else ""
                ev(i, "vitesse", f"Limitation à {v2} km/h{zone}.", v)
                vitesse_prec = v2
        # insertion / sortie de voie rapide
        if g.classe(k2) in RAPIDES and g.classe(k) not in RAPIDES:
            ev(i, "insertion", f"Insertion sur {g.nom(k2) or 'la voie rapide'} : prends de la vitesse sur la voie "
                               "d'accélération, rétroviseur et angle mort.", v)
        elif g.classe(k) in RAPIDES and g.classe(k2) not in RAPIDES:
            ev(i, "sortie", "Sortie de la voie rapide : clignotant, puis ralentis sur la bretelle.", v)
        # giratoire
        if g.rond(k2) and not g.rond(k):
            j = i + 1
            while j < len(trajet) and g.rond(trajet[j]):
                j += 1
            anneau = trajet[i + 1:j]
            if j < len(trajet):
                num = sortie_giratoire(g, anneau, trajet[j])
                vers = g.nom(trajet[j])
                x, y = g.xy(v)
                etapes.append({"d": round(d_noeud[i + 1]), "t": "giratoire",
                               "txt": f"Au giratoire, prends la {ordinal(num)} sortie" + (f", vers {vers}." if vers else "."),
                               "x": round(x), "y": round(-y)})
            i = j - 1 if j > i + 1 else i + 1
            continue
        # changement de rue
        n1, n2 = g.nom(k), g.nom(k2)
        lien1, lien2 = g.classe(k).endswith("_link"), g.classe(k2).endswith("_link")
        if lien2 and g.classe(k) in RAPIDES:  # sortie de la voie rapide : l'événement « sortie » suffit
            i += 1
            continue
        if lien1 and g.classe(k2) in RAPIDES:  # fin de la bretelle d'insertion : l'événement « insertion » suffit
            i += 1
            continue
        if lien2 and not lien1:
            j = i + 1
            while j < len(trajet) and g.classe(trajet[j]).endswith("_link"):
                j += 1
            suite = g.nom(trajet[j]) if j < len(trajet) else ""
            if suite and suite != "la bretelle":
                n2 = f"la bretelle vers {suite}"
        if n2 != n1 and not g.rond(k2) and not g.rond(k):
            delta = ecart(cap_autour(i, True), cap_autour(i + 1, False))
            rue = n2 or "la rue suivante"
            if abs(delta) < 25:
                txt = f"Continue tout droit sur {rue}."
                t = "droit"
            elif delta > 0:
                txt = f"Tourne à droite sur {rue}." if delta < 140 else f"Tourne franchement à droite sur {rue}."
                t = "droite"
            else:
                txt = f"Tourne à gauche sur {rue}." if delta > -140 else f"Tourne franchement à gauche sur {rue}."
                t = "gauche"
            if priorite_a_droite(g, k, k2):
                ev(i, "priorite", "Intersection sans panneau connu : priorité à droite probable (à vérifier).", v)
            if not (t == "droit" and not n2):
                x, y = g.xy(v)
                etapes.append({"d": round(d_noeud[i + 1]), "t": t, "txt": txt, "x": round(x), "y": round(-y)})
        elif priorite_a_droite(g, k, k2):
            ev(i, "priorite", "Intersection sans panneau connu : priorité à droite probable (à vérifier).", v)
        i += 1
    x, y = g.xy(depart)
    etapes.append({"d": round(total), "t": "arrivee", "txt": "Retour au centre d'examen.", "x": round(x), "y": round(-y)})
    # fusion : un seul événement du même type au même endroit (30 m)
    propres = []
    for e in sorted(evenements, key=lambda e: e["d"]):
        if propres and propres[-1]["t"] == e["t"] and e["d"] - propres[-1]["d"] < 30:
            continue
        propres.append(e)
    return etapes, propres, total


GM_ETAPES = 8   # Google Maps accepte 9 étapes dans un lien ; le site y ajoute le centre en 1re étape (lienGpsGoogle d'app.js)


def _grille_aretes(g, pas=30.0):
    """Index des tronçons par case de 30 m (pour savoir si une autre rue passe tout près d'un point)."""
    if getattr(g, "_grille", None) is not None:
        return g._grille
    grille = {}
    for k in range(len(g.de)):
        if k in g.inverse and g.inverse[k] < k:
            continue
        (xa, ya), (xb, yb) = g.xy(g.de[k]), g.xy(g.vers[k])
        n = max(1, int(math.hypot(xb - xa, yb - ya) / pas) + 1)
        vus = set()
        for i in range(n + 1):
            c = (int((xa + (xb - xa) * i / n) // pas), int((ya + (yb - ya) * i / n) // pas))
            if c not in vus:
                vus.add(c)
                grille.setdefault(c, []).append(k)
    g._grille = grille
    return grille


def _isolement(g, x, y, ways_du_trajet, pas=30.0):
    """Distance (m, 40 au plus) entre ce point et la rue la plus proche qui n'est pas la sienne : une 2e chaussée,
    une contre-allée ou un parking tout près, et Google Maps risque d'y poser l'étape (demi-tour, détour)."""
    grille = _grille_aretes(g, pas)
    cx, cy = int(x // pas), int(y // pas)
    mieux = 40.0
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            for k in grille.get((cx + i, cy + j), []):
                if g.way[k] in ways_du_trajet:
                    continue
                (xa, ya), (xb, yb) = g.xy(g.de[k]), g.xy(g.vers[k])
                dx, dy = xb - xa, yb - ya
                l2 = dx * dx + dy * dy
                u = 0 if not l2 else max(0.0, min(1.0, ((x - xa) * dx + (y - ya) * dy) / l2))
                mieux = min(mieux, math.hypot(xa + u * dx - x, ya + u * dy - y))
    return mieux


def temps_gps(g, k):
    """Temps d'un tronçon comme un GPS l'estime (pas notre allure prudente, qui sert aux durées affichées) : 80 % de la
    vitesse limite partout, quelques secondes aux feux et aux stops. Un GPS préfère les grandes rues : notre allure
    prudente (62 % en ville, 12 s par feu) l'en détournait et lui faisait prendre d'autres rues que Google."""
    v = g.vitesse[k] or CLASSES[g.classe(k)][1]
    t = g.long[k] / (v / 3.6 * 0.8)
    hw = g.tag_noeud(g.vers[k]).get("highway")
    if hw == "traffic_signals":
        t += 4
    elif hw in ("stop", "give_way"):
        t += 3
    return t


def cout_gps(g, k, s):
    """Temps pour prendre le tronçon s en arrivant par k, comme le compte un GPS : le temps de la rue, plus un virage
    (à gauche, on coupe la circulation en face : plus long qu'à droite). Sert à reproduire les choix de Google Maps."""
    tc = getattr(g, "_tc", None)
    if tc is None:  # temps et caps calculés une fois (appelé des millions de fois)
        g._tc = tc = [temps_gps(g, q) for q in range(len(g.de))]
        g._cc = [g.cap(q) for q in range(len(g.de))]
    t = tc[s]
    if k is None:
        return t
    d = (g._cc[s] - g._cc[k] + 180) % 360 - 180
    if -30 < d < 30:
        return t
    if d > 150 or d < -150:
        return t + 25
    return t + (4 if d > 0 else 10)


def _plus_rapide(g, k0, limite):
    """Temps le plus court (s) pour parcourir chaque tronçon en partant du bout du tronçon k0, sans demi-tour."""
    dist, tas = {k0: 0.0}, [(0.0, k0)]
    while tas:
        c, k = heapq.heappop(tas)
        if c > dist.get(k, 1e18) or c > limite:
            continue
        v = g.vers[k]
        for s in g.sortants.get(v, []):
            if g.vers[s] not in g.actifs or g.vers[s] == g.de[k]:
                continue
            nc = c + cout_gps(g, k, s)
            if nc < dist.get(s, 1e18):
                dist[s] = nc
                heapq.heappush(tas, (nc, s))
    return dist


def _candidats_google(g, trajet, long_min=50):
    """Points où poser une étape Google Maps : le milieu de chaque portion de rue d'au moins long_min mètres entre deux
    carrefours, hors giratoire, sur une rue prise une seule fois par le parcours. iso = distance à la rue voisine la
    plus proche (une 2e chaussée ou une contre-allée tout près, et Google risque d'y poser l'étape)."""
    n = len(trajet)
    noeuds = [g.de[trajet[0]]] + [g.vers[k] for k in trajet]
    cum = [0.0]
    for k in trajet:
        cum.append(cum[-1] + g.long[k])
    vus = {}
    for k in trajet:
        cle = (min(g.de[k], g.vers[k]), max(g.de[k], g.vers[k]))
        vus[cle] = vus.get(cle, 0) + 1
    carrefours = [0] + [i for i in range(1, n) if g.degre(noeuds[i]) >= 3] + [n]
    cands = []
    for a, b in zip(carrefours, carrefours[1:]):
        L = cum[b] - cum[a]
        if L < long_min or any(g.rond(trajet[i]) or vus[(min(g.de[trajet[i]], g.vers[trajet[i]]), max(g.de[trajet[i]], g.vers[trajet[i]]))] > 1
                               for i in range(a, b)):
            continue
        mi = cum[a] + L / 2
        i = a
        while i < b - 1 and cum[i + 1] < mi:
            i += 1
        k = trajet[i]
        (xa, ya), (xb, yb) = g.xy(g.de[k]), g.xy(g.vers[k])
        u = (mi - cum[i]) / (g.long[k] or 1)
        x, y = xa + u * (xb - xa), ya + u * (yb - ya)
        iso = _isolement(g, x, y, {g.way[trajet[j]] for j in range(a, b)})
        cands.append({"i": i, "s": mi, "x": x, "y": y, "iso": iso, "L": L})
    return cands, cum


def _meilleur(cands, cible, rayon):
    """Le candidat le plus isolé à moins de « rayon » mètres de la position visée (sinon le plus proche)."""
    pres = [c for c in cands if abs(c["s"] - cible) <= rayon]
    if pres:
        return max(pres, key=lambda c: (min(c["iso"], 25), -abs(c["s"] - cible)))
    return min(cands, key=lambda c: abs(c["s"] - cible)) if cands else None


def etapes_google(g, trajet, nb=GM_ETAPES):
    """Points de passage pour que Google Maps suive le parcours.
    1. Jamais sur un carrefour : au milieu d'une portion de rue (voir _candidats_google), la plus isolée possible.
    2. Google prend le chemin le plus rapide d'une étape à l'autre : chaque étape est posée juste avant l'endroit où ce
       chemin le plus rapide quitterait notre parcours (là où le parcours fait exprès un détour), pour l'obliger à le suivre."""
    n = len(trajet)
    if not n:
        return []
    cands, cum = _candidats_google(g, trajet)
    if len(cands) < nb:
        cands, cum = _candidats_google(g, trajet, 30)
    cands = [c for c in cands if 60 < c["s"] < cum[-1] - 150]   # pas d'étape collée au centre : il est départ et arrivée
    if not cands:
        return []
    noeud0 = g.de[trajet[0]]
    temps_route = [0.0]
    for j, k in enumerate(trajet):
        temps_route.append(temps_route[-1] + cout_gps(g, trajet[j - 1] if j else None, k))
    choisis, ancre = [], -1   # ancre : index du tronçon de la dernière étape (-1 = le centre)
    while len(choisis) < nb:
        reste = nb - len(choisis)
        depart_s = choisis[-1]["s"] if choisis else 0.0
        suivants = [c for c in cands if c["i"] > ancre and c["s"] > depart_s + 60]
        if not suivants:
            break
        base = temps_route[ancre + 1] if ancre >= 0 else 0.0
        limite = temps_route[-1] - base + 120
        if ancre < 0:
            dist = {}
            for s0 in g.sortants.get(noeud0, []):
                if g.vers[s0] in g.actifs:
                    for kk, c in _plus_rapide(g, s0, limite).items():
                        c += cout_gps(g, None, s0)
                        if c < dist.get(kk, 1e18):
                            dist[kk] = c
        else:
            dist = _plus_rapide(g, trajet[ancre], limite)
        # 1er tronçon du parcours qu'un autre chemin atteint plus vite (le parcours y fait un détour voulu)
        ecart = n
        for i in range(ancre + 1, n):
            t = temps_route[i + 1] - base
            if dist.get(trajet[i], 1e18) < t - 2 - 0.01 * t:
                ecart = i
                break
        pas = (cum[-1] - depart_s) / (reste + 1)
        avant = [c for c in suivants if c["i"] < ecart]
        if ecart < n and avant and avant[-1]["s"] - depart_s >= pas * 0.5:
            # juste avant le détour : la plus isolée des étapes possibles dans les 250 derniers mètres avant lui
            fin = avant[-1]["s"]
            pris = max((c for c in avant if c["s"] >= fin - 250), key=lambda c: (min(c["iso"], 25), c["s"]))
        else:
            pris = _meilleur(suivants, depart_s + pas, pas / 3)
        choisis.append(pris)
        ancre = pris["i"]
    return [{"i": c["i"], "x": c["x"], "y": c["y"], "iso": c["iso"], "s": c["s"],
             "lat": round(g.lat0 + c["y"] / g.ky, 6), "lon": round(g.lon0 + c["x"] / g.kx, 6)} for c in choisis]


def _dijkstra(g, departs, limite, cibles=None):
    """Plus court chemin (temps GPS, sans demi-tour) depuis des tronçons de départ [(k, coût)] : (dist, prec) par tronçon.
    S'arrête dès que toutes les cibles (tronçons) sont atteintes."""
    dist, prec, tas = {}, {}, []
    reste = set(cibles) if cibles else None
    for k, c in departs:
        if c < dist.get(k, 1e18):
            dist[k], prec[k] = c, None
            heapq.heappush(tas, (c, k))
    while tas:
        c, k = heapq.heappop(tas)
        if c > dist.get(k, 1e18) or c > limite:
            continue
        if reste is not None:
            if k in reste and (prec[k] is not None or c > 0):
                reste.discard(k)
            if not reste:
                break
        for s in g.sortants.get(g.vers[k], []):
            if g.vers[s] not in g.actifs or g.vers[s] == g.de[k]:
                continue
            nc = c + cout_gps(g, k, s)
            if nc < dist.get(s, 1e18):
                dist[s], prec[s] = nc, k
                heapq.heappush(tas, (nc, s))
    return dist, prec


def _chemin_vers(prec, k):
    out = [k]
    while prec.get(out[-1]) is not None:
        out.append(prec[out[-1]])
    return out[::-1]


def google_simule(g, depart, etapes_k, limite=4 * 3600):
    """Le trajet qu'un GPS comme Google Maps ferait : du centre au centre en passant par chaque étape (un point au milieu
    d'une rue, tronçon etapes_k[j]), le plus rapide possible, chaque étape pouvant être passée dans un sens ou dans l'autre
    (Google ne connaît pas notre sens). Programmation dynamique sur le sens de passage de chaque étape. None si impossible."""
    sorties = [(s, cout_gps(g, None, s)) for s in g.sortants.get(depart, []) if g.vers[s] in g.actifs]
    couches = []
    for k in etapes_k:
        couches.append([k] + ([g.inverse[k]] if k in g.inverse else []))
    # meilleur[e] = (coût, chemin complet jusqu'au tronçon e)
    dist, prec = _dijkstra(g, sorties, limite, couches[0] if couches else None)
    meilleur = {e: (dist[e], _chemin_vers(prec, e)) for e in couches[0] if e in dist} if couches else {}
    for j in range(1, len(couches)):
        nouveau = {}
        for e0, (c0, ch0) in meilleur.items():
            d, p = _dijkstra(g, [(e0, 0.0)], limite, couches[j])
            for e in couches[j]:
                if e in d and (e not in nouveau or c0 + d[e] < nouveau[e][0]):
                    nouveau[e] = (c0 + d[e], ch0 + _chemin_vers(p, e)[1:])
        if not nouveau:
            return None
        meilleur = nouveau
    fin = None
    for e0, (c0, ch0) in (meilleur.items() if couches else [(None, (0.0, []))]):
        d, p = _dijkstra(g, [(e0, 0.0)] if e0 is not None else sorties, limite, g.entrants.get(depart, []))
        for e in g.entrants.get(depart, []):
            if e in d and (e0 is None or d[e] > 0) and (fin is None or c0 + d[e] < fin[0]):
                ch = _chemin_vers(p, e)
                fin = (c0 + d[e], ch0 + (ch[1:] if e0 is not None else ch))
    return fin[1] if fin else None


GM_FORCEES = 5  # étapes qui font suivre les détours voulus ; les autres lèvent les hésitations (voir _hesitations)


def _hesitations(g, depart, route, bornes):
    """Pour chaque morceau du trajet entre deux étapes (bornes = index des tronçons des étapes), un autre chemin presque
    aussi rapide existe-t-il ? (même calcul, en rendant le nôtre 30 % plus lent). Un GPS dont les vitesses diffèrent un
    peu des nôtres (Google) pourrait le prendre. Renvoie [(rapport alt/nôtre, début, fin, index de nos tronçons évités)]."""
    out = []
    pts = [-1] + list(bornes) + [len(route) - 1]
    for a, b in zip(pts, pts[1:]):
        if b - a < 3:
            continue
        seg = route[a + 1:b + 1]
        pen = set(seg)
        best = sum(cout_gps(g, route[j - 1] if j > 0 else None, route[j]) for j in range(a + 1, b + 1))
        if a >= 0:
            departs = [(route[a], 0.0)]
        else:
            departs = [(s0, cout_gps(g, None, s0) * (1.3 if s0 in pen else 1)) for s0 in g.sortants.get(depart, [])
                       if g.vers[s0] in g.actifs]
        cible = route[b]
        dist, prec, tas = {}, {}, []
        for k, c in departs:
            dist[k], prec[k] = c, None
            heapq.heappush(tas, (c, k))
        trouve = None
        while tas:
            c, k = heapq.heappop(tas)
            if c > dist.get(k, 1e18) or c > best * 1.6 + 60:
                continue
            if k == cible and (prec[k] is not None or c > 0):
                trouve = k
                break
            for s1 in g.sortants.get(g.vers[k], []):
                if g.vers[s1] not in g.actifs or g.vers[s1] == g.de[k]:
                    continue
                nc = c + cout_gps(g, k, s1) * (1.3 if s1 in pen else 1)
                if nc < dist.get(s1, 1e18):
                    dist[s1], prec[s1] = nc, k
                    heapq.heappush(tas, (nc, s1))
        if trouve is None:
            continue
        alt = _chemin_vers(prec, trouve)
        cout_alt = sum(cout_gps(g, alt[j - 1], alt[j]) for j in range(1, len(alt)))
        if a < 0:
            cout_alt += cout_gps(g, None, alt[0])
        evites = [j for j in range(a + 1, b + 1) if route[j] not in set(alt)]
        if evites:
            out.append((cout_alt / (best or 1), a, b, evites))
    return out


def reproductible(g, depart, trajet, nb=GM_ETAPES):
    """Le parcours tel que Google Maps le ferait avec au plus nb étapes (29 décembre 2026, William : « fais que Google Maps
    puisse reproduire les parcours ») : les étapes sont choisies sur la boucle dessinée (etapes_google), puis la boucle
    devient le trajet que Google ferait avec elles (google_simule : le plus rapide, chaque étape dans un sens ou l'autre).
    Notre carte, notre GPS et Google Maps montrent alors le même trajet (aux différences près entre les vitesses de Google
    et les nôtres). Les étapes en trop servent d'ancres sur les plus longues portions sans étape. Renvoie (trajet, étapes) ;
    « i » de chaque étape = index de son tronçon dans le trajet."""
    wps = etapes_google(g, trajet, min(nb, GM_FORCEES))
    if not wps:
        return trajet, []
    route = google_simule(g, depart, [trajet[w["i"]] for w in wps])
    if not route:
        return trajet, wps
    # place de chaque étape dans le nouveau trajet (son tronçon, dans un sens ou l'autre)
    finales, j0 = [], 0
    for w in wps:
        k = trajet[w["i"]]
        ks = {k, g.inverse.get(k, k)}
        while j0 < len(route) and route[j0] not in ks:
            j0 += 1
        if j0 >= len(route):
            return trajet, wps
        finales.append(dict(w, i=j0))
    # ancres : les étapes libres vont d'abord là où un autre chemin est presque aussi rapide (Google pourrait le prendre),
    # au milieu de la partie de notre trajet que cet autre chemin éviterait ; puis au milieu des plus longues portions sans
    # étape. Le trajet ne change pas (un morceau d'un chemin le plus rapide est lui aussi le plus rapide).
    if len(finales) < nb:
        cands, cum = _candidats_google(g, route)
        cands = [c for c in cands if 60 < c["s"] < cum[-1] - 150]
        for f in finales:
            f["s"] = cum[f["i"]]
        for rapport, a, b, evites in sorted(_hesitations(g, depart, route, [f["i"] for f in finales]))[:nb - len(finales)]:
            if rapport > 1.2 or len(finales) >= nb:
                break
            lo, hi = cum[evites[0]], cum[evites[-1] + 1]
            libres = [c for c in cands if lo <= c["s"] <= hi]
            c = _meilleur(libres, (lo + hi) / 2, (hi - lo) / 2 + 1)
            if c:
                cands.remove(c)
                finales.append({"i": c["i"], "x": c["x"], "y": c["y"], "iso": c["iso"], "s": c["s"],
                                "lat": round(g.lat0 + c["y"] / g.ky, 6), "lon": round(g.lon0 + c["x"] / g.kx, 6)})
        while len(finales) < nb and cands:
            bornes = [0.0] + sorted(f["s"] for f in finales) + [cum[-1]]
            a, b = max(zip(bornes, bornes[1:]), key=lambda ab: ab[1] - ab[0])
            if b - a < 400:
                break
            libres = [c for c in cands if a + 120 < c["s"] < b - 120]
            c = _meilleur(libres, (a + b) / 2, (b - a) / 4)
            if not c:
                break
            cands.remove(c)
            finales.append({"i": c["i"], "x": c["x"], "y": c["y"], "iso": c["iso"], "s": c["s"],
                            "lat": round(g.lat0 + c["y"] / g.ky, 6), "lon": round(g.lon0 + c["x"] / g.kx, 6)})
    finales.sort(key=lambda f: f["i"])
    return route, finales


def lien_google(g, trajet, depart, etapes=None):
    """Lien Google Maps (itinéraire en voiture) qui suit le parcours : etapes = celles de reproductible()."""
    pts = [(e["lat"], e["lon"]) for e in (etapes if etapes is not None else etapes_google(g, trajet))]
    if not pts:   # aucune portion de rue assez longue : 8 points répartis, comme avant
        n = len(trajet)
        pts = [g.latlon(g.vers[trajet[min(n - 1, round(q * n / 9))]]) for q in range(1, 9)] if n else []
    la, lo = g.latlon(depart)
    wp = "|".join(f"{a},{b}" for a, b in pts)
    from urllib.parse import quote
    return ("https://www.google.com/maps/dir/?api=1" f"&origin={la},{lo}&destination={la},{lo}"
            + (f"&waypoints={quote(wp, safe=',')}" if wp else "") + "&travelmode=driving")


# ---------------------------------------------------------------- tout
DIRECTIONS = ["au nord", "au nord-est", "à l'est", "au sud-est", "au sud", "au sud-ouest", "à l'ouest", "au nord-ouest"]


def nom_parcours(resume, cap):
    """Nom tiré de ce que le parcours contient vraiment (pas de « giratoires » sans giratoire) et de son côté."""
    traits = []
    if resume.get("insertion"):
        traits.append((10 + resume["insertion"], "voie rapide"))
    if resume.get("giratoire", 0) >= 2:
        traits.append((1.5 * resume["giratoire"], "giratoires"))
    if resume.get("feux", 0) >= 2:
        traits.append((resume["feux"], "feux"))
    if resume.get("priorite", 0) >= 2:
        traits.append((1.2 * resume["priorite"], "priorités à droite"))
    sc = resume.get("stop", 0) + resume.get("cedez", 0)
    if sc >= 2:
        traits.append((1.2 * sc, "stops" if resume.get("stop", 0) >= resume.get("cedez", 0) else "cédez-le-passage"))
    if resume.get("pn"):
        traits.append((5, "passage à niveau"))
    traits.sort(key=lambda t: -t[0])
    quoi = " et ".join(t[1] for t in traits[:2]) or "rues calmes"
    return f"{DIRECTIONS[int(((cap + 22.5) % 360) // 45)]}, {quoi}"


def chercher_parcours(g, depart, nb_min=NB_MIN):
    """Au moins nb_min boucles différentes autour du départ (si les rues le permettent).
    1er tour : un secteur par profil (5 secteurs de 72°). S'il en manque : secteurs décalés d'un demi-secteur, puis
    secteurs deux fois plus larges (étapes déjà servies permises), puis simples points de passage (carrefours) dans
    8 directions et à 3 distances. Chaque boucle doit durer de DUREE_PLANCHER à DUREE_PLAFOND et ne pas reprendre plus
    de RECOUVREMENT_MAX d'une boucle déjà gardée."""
    dx, dy = g.xy(depart)
    cands = candidats(g, depart)
    g.nb_candidats = len(cands)
    a_insertion = any(c[1] == "insertion" for c in cands)
    n = len(PROFILS)
    largeur = 360.0 / n
    # orientation : celle qui donne le plus de situations intéressantes dans les secteurs
    meilleur = None
    for base in range(0, int(largeur), 12):
        secteurs = [(base + largeur * i, base + largeur * i + largeur) for i in range(n)]
        sc = sum(len(choisir_etapes(cands, sct, PROFILS[i], set())) for i, sct in enumerate(secteurs))
        if meilleur is None or sc > meilleur[0]:
            meilleur = (sc, secteurs)
    secteurs = meilleur[1]
    utilises_avant, deja, gardes, essais = {}, set(), [], set()
    etapes_gm = {}  # id(trajet) -> étapes Google Maps (reproductible)
    g.stats_repro = []
    carrefours = [(m, "passage", math.hypot(g.xy(m)[0] - dx, g.xy(m)[1] - dy), angle(g.xy(m)[0] - dx, g.xy(m)[1] - dy))
                  for m in g.actifs if g.degre(m) >= 3]

    def dans(c, secteur):
        return (c[3] - secteur[0]) % 360 <= (secteur[1] - secteur[0]) % 360

    def passages(secteur, d_min, d_max, combien=1):
        """Carrefours simples dans le secteur, entre d_min et d_max (les plus proches du milieu de la plage d'abord)."""
        milieu = (d_min + d_max) / 2
        ps = sorted((c for c in carrefours if d_min <= c[2] <= d_max and dans(c, secteur) and c[0] not in deja),
                    key=lambda c: (abs(c[2] - milieu), c[0]))
        return [c + (c[0],) for c in ps[:combien]]

    def essayer(etapes, secteur, profil):
        rapide_ok = profil[0].startswith("giratoires") and a_insertion
        trajet = None
        for _ in range(8):
            trajet, echec = boucle(g, depart, etapes, utilises_avant, rapide_ok)
            if not trajet:
                if etapes and echec is not None and len(etapes) > 1:
                    etapes = etapes[:echec] + etapes[echec + 1:]  # étape impossible à rejoindre sans demi-tour
                    continue
                return None, etapes
            t = duree(g, trajet)
            if t > CIBLE_MAX and len(etapes) > 1:
                etapes = sorted(etapes, key=lambda c: c[2])[:-1]
                etapes.sort(key=lambda c: (c[3] - secteur[0]) % 360)
                continue
            if t < CIBLE_MIN and etapes:
                plus = [c for c in cands if c[0] not in {e[0] for e in etapes} and c[2] > max(e[2] for e in etapes) + 300
                        and dans(c, secteur)]
                if not plus:
                    plus = [c + (c[0],) for c in carrefours if c[2] > max(e[2] for e in etapes) + 300 and c[2] <= 3600 * ECHELLE
                            and dans(c, secteur)]
                if plus:
                    plus.sort(key=lambda c: (c[2], c[0]))
                    etapes = sorted(etapes + [plus[0]], key=lambda c: (c[3] - secteur[0]) % 360)
                    continue
            break
        return trajet, etapes

    def cles(trajet):
        return {min(k, g.inverse.get(k, k)) for k in trajet}

    def part_commune(trajet, autres):
        lg = sum(g.long[k] for k in trajet) or 1
        return sum(g.long[k] for k in trajet if min(k, g.inverse.get(k, k)) in autres) / lg

    def garder(etapes, secteur, profil):
        if not etapes:
            return False
        signature = tuple(sorted(e[0] for e in etapes))
        if signature in essais:  # mêmes étapes que lors d'un essai précédent : même boucle
            return False
        essais.add(signature)
        trajet, etapes = essayer(etapes, secteur, profil)
        if trajet:
            dessine = trajet
            trajet, wps = reproductible(g, depart, trajet)  # le trajet que Google Maps fera avec ses 8 étapes
            etapes_gm[id(trajet)] = wps
            g.stats_repro.append((duree(g, dessine), duree(g, trajet)))
        if not trajet or not DUREE_PLANCHER <= duree(g, trajet) <= DUREE_PLAFOND:
            return False  # boucle de quelques minutes (Salbris : 4 min) ou trop longue : inutile pour s'entraîner
        ks = cles(trajet)
        for _, autre_ks, autre, *_ in gardes:
            if part_commune(trajet, autre_ks) > RECOUVREMENT_MAX or part_commune(autre, ks) > RECOUVREMENT_MAX:
                return False
        for k in trajet:
            utilises_avant[k] = utilises_avant.get(k, 0) + 1
        deja.update(e[0] for e in etapes)
        gardes.append((profil, ks, trajet, list(etapes), False))
        return True

    # 1er tour : un secteur par profil
    for i, profil in enumerate(PROFILS):
        garder(choisir_etapes(cands, secteurs[i], profil, deja) or passages(secteurs[i], 1600 * ECHELLE, 2800 * ECHELLE), secteurs[i], profil)
    # tours suivants, tant qu'il en manque
    decales = [(s0 + largeur / 2, s1 + largeur / 2) for s0, s1 in secteurs]
    larges = [(s0 - largeur / 2, s1 + largeur / 2) for s0, s1 in secteurs]
    for tour, libre in ((decales, False), (larges, True)):
        for j, sct in enumerate(tour):
            if len(gardes) >= nb_min:
                break
            profil = PROFILS[(j + 2) % n]
            etapes = choisir_etapes(cands, sct, profil, set() if libre else deja)
            garder(etapes or passages(sct, 1600 * ECHELLE, 2800 * ECHELLE), sct, profil)
    # dernier recours : de simples carrefours à rejoindre, dans 8 directions, à plusieurs distances
    plages = [(1600, 2800), (2400, 3500), (1000, 1800), (700, 1200)]
    if ECHELLE != 1.0:  # centre à grand rayon : d'abord les mêmes plages agrandies, puis les plages habituelles
        plages = [(a * ECHELLE, b * ECHELLE) for a, b in plages] + plages
    for d_min, d_max in plages:
        for j in range(8):
            if len(gardes) >= nb_min:
                break
            sct = (secteurs[0][0] + 45 * j, secteurs[0][0] + 45 * j + 45)
            for combien in (2, 1):
                if garder(passages(sct, d_min, d_max, combien), sct, PROFILS[2]):
                    break
    # tout dernier recours (village, peu de rues : Saint-Pons-de-Thomières en avait 4) : une boucle déjà gardée faite dans
    # L'AUTRE SENS. Mêmes rues, mais d'autres virages, d'autres priorités et d'autres sorties de giratoire ; acceptée seulement
    # si, sens compris, elle reprend moins de RECOUVREMENT_MAX de chaque boucle (sens uniques respectés, pas de demi-tour).
    if len(gardes) < nb_min:
        for profil, ks0, trajet0, etapes0, _ in sorted(list(gardes), key=lambda x: -duree(g, x[2])):
            if len(gardes) >= nb_min:
                break
            if not etapes0:
                continue
            inverse, _ = boucle(g, depart, list(reversed(etapes0)), {}, profil[0].startswith("giratoires") and a_insertion)
            if inverse:
                inverse, wps = reproductible(g, depart, inverse)
                etapes_gm[id(inverse)] = wps
            if not inverse or not DUREE_PLANCHER <= duree(g, inverse) <= DUREE_PLAFOND:
                continue
            sens = set(inverse)
            if any(sum(g.long[k] for k in autre if k in sens) / (sum(g.long[k] for k in autre) or 1) > RECOUVREMENT_MAX
                   for _, _, autre, *_ in gardes):
                continue
            gardes.append((profil, cles(inverse), inverse, [], trajet0))
    # petite île ou bout de vallée (Dzaoudzi n'avait qu'un parcours) : pas assez de rues pour 5 secteurs. On compose des boucles
    # avec 3 à 7 carrefours pris partout dans le secteur (tirage toujours identique d'un calcul à l'autre). D'abord des rues
    # vraiment différentes ; ensuite, sens compris. Une boucle qui repasse trop par ses propres rues (REPRISE_MAX) est refusée.
    if len(gardes) < nb_min:
        tirage = random.Random(len(g.actifs))
        loin = sorted((c for c in carrefours if 250 <= c[2] <= 3600 * ECHELLE), key=lambda c: c[0])
        for avec_sens in (False, True):
            for essai in range(ESSAIS_LIBRES if loin else 0):
                if len(gardes) >= nb_min:
                    break
                choisis = []
                for c in tirage.sample(loin, min(len(loin), 40)):
                    x, y = g.xy(c[0])
                    if all(math.hypot(x - g.xy(e[0])[0], y - g.xy(e[0])[1]) >= 350 for e in choisis):
                        choisis.append(c + (c[0],))
                    if len(choisis) >= 3 + essai % 5:
                        break
                if essai % 2:  # une fois sur deux en tournant autour du départ, sinon dans l'ordre du tirage
                    choisis.sort(key=lambda c: c[3])
                trajet, _ = boucle(g, depart, choisis, utilises_avant, False)
                if not trajet or not DUREE_PLANCHER <= duree(g, trajet) <= DUREE_PLAFOND * 1.1:
                    continue

                def convient(t):
                    if not DUREE_PLANCHER <= duree(g, t) <= DUREE_PLAFOND:
                        return False
                    ks = cles(t)
                    if sum(g.long[k] for k in t) - sum(g.long[k] for k in ks) > REPRISE_MAX * sum(g.long[k] for k in t):
                        return False
                    for _, autre_ks, autre, *_ in gardes:
                        if avec_sens:
                            commun = max(sum(g.long[k] for k in u if k in v) / (sum(g.long[k] for k in u) or 1)
                                         for u, v in ((t, set(autre)), (autre, set(t))))
                        else:
                            commun = max(part_commune(t, autre_ks), part_commune(autre, ks))
                        if commun > RECOUVREMENT_MAX:
                            return False
                    return True

                if not convient(trajet):
                    continue
                trajet, wps = reproductible(g, depart, trajet)
                if not trajet or not convient(trajet):
                    continue
                etapes_gm[id(trajet)] = wps
                for k in trajet:
                    utilises_avant[k] = utilises_avant.get(k, 0) + 1
                gardes.append((PROFILS[2], cles(trajet), trajet, [], False))
    faits = []
    for profil, _, trajet, _, inverse_de in gardes:
        pts = [g.xy(g.de[trajet[0]])] + [g.xy(g.vers[k]) for k in trajet]
        cap = angle(sum(p[0] for p in pts) / len(pts) - dx, sum(p[1] for p in pts) / len(pts) - dy)
        faits.append((cap, trajet, pts, inverse_de))
    faits.sort(key=lambda f: f[0])  # du nord, dans le sens des aiguilles d'une montre
    numeros = {id(f[1]): i + 1 for i, f in enumerate(faits)}
    parcours = []
    for cap, trajet, pts, inverse_de in faits:
        txt_etapes, evts, total = decrire(g, trajet, depart)
        resume = {}
        for e in evts + [x for x in txt_etapes if x["t"] == "giratoire"]:
            resume[e["t"]] = resume.get(e["t"], 0) + 1
        parcours.append({
            "nom": f"Parcours {len(parcours) + 1} : {nom_parcours(resume, cap)}" +
                    (f" (le parcours {numeros.get(id(inverse_de), '?')} dans l'autre sens)" if inverse_de else ""),
            "km": round(total / 1000, 1), "min": max(1, round(duree(g, trajet) / 60)),
            "d": chemin_svg(rdp(pts, 2.0)), "etapes": txt_etapes, "points": evts, "resume": resume,
            "gmaps": lien_google(g, trajet, depart, etapes_gm.get(id(trajet))),
        })
    return parcours


def panneaux_zone(g, minx, maxx, miny, maxy):
    """Les endroits à connaître dans tout le secteur, pas seulement sur les parcours (S stop, C cédez, F feux, G giratoire,
    P passage à niveau, T tramway, ! priorité à droite probable : petites rues sans aucun contrôle connu)."""
    out, vus = [], set()

    def ajoute(x, y, t):
        if not (minx <= x <= maxx and miny <= -y <= maxy):
            return
        cle = (t, round(x / 15), round(y / 15))
        if cle in vus:
            return
        vus.add(cle)
        out.append([round(x), round(-y), t])

    for n in g.actifs:
        tags = g.tag_noeud(n)
        t = {"traffic_signals": "F", "stop": "S", "give_way": "C"}.get(tags.get("highway"))
        if not t and tags.get("railway") in ("level_crossing", "crossing"):
            t = "P"
        if not t and tags.get("railway") == "tram_level_crossing":
            t = "T"
        if t:
            ajoute(*g.xy(n), t)
        elif g.degre(n) >= 3:
            ks = g.entrants.get(n, [])
            if ks and all(g.classe(k) in ("residential", "unclassified") for k in ks) and not any(
                    controle_proche(g, n, k) for k in ks):
                ajoute(*g.xy(n), "!")
    ronds = {}
    for k in range(len(g.de)):
        if g.rond(k) and g.de[k] in g.actifs:
            ronds.setdefault(g.way[k], []).append(g.xy(g.de[k]))
    for pts in ronds.values():
        ajoute(sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts), "G")
    return out


RAYON_RUES = 3000  # rues envoyées au téléphone pour « Crée ton parcours » (environ 30 min de route en boucle)
NOEUDS_MAX = 6000  # au-delà (centre de grande ville), le rayon est réduit pour garder un plan léger


def graphe_rues(g, depart, rayon=RAYON_RUES):
    """Plan des rues autour du centre pour tracer son parcours rue par rue sur le téléphone : carrefours + tronçons
    (rues entre deux carrefours), sens uniques respectés. Compact : un tronçon à double sens n'est écrit qu'une fois.
    noeuds : [x, y] (mètres, y vers le bas) ; troncons : [a, b, poly, longueur, temps a->b, temps b->a, nom, drapeaux]
    (poly = points intermédiaires en écarts depuis le point précédent, temps en secondes, -1 = sens interdit,
    drapeaux : 1 giratoire, 2 grande route, 4 voie rapide, + 8 × importance de la route (RANG, 0 à 6) : au carrefour,
    le stop ou le cédez-le-passage est pour la rue la moins importante)."""
    dx, dy = g.xy(depart)

    def dedans(n):
        x, y = g.xy(n)
        return (x - dx) ** 2 + (y - dy) ** 2 <= rayon * rayon

    def carrefour(n):
        return n == depart or g.degre(n) != 2

    idx, noeuds, noms, nomidx, recs, cles = {}, [], [], {}, [], {}

    def num(n):
        if n not in idx:
            idx[n] = len(noeuds)
            x, y = g.xy(n)
            noeuds.append([round(x), round(-y)])
        return idx[n]

    for a in sorted(g.actifs):
        if not carrefour(a) or not dedans(a):
            continue
        for k in g.sortants.get(a, []):
            if g.vers[k] not in g.actifs:
                continue
            chaine, n = [k], g.vers[k]
            while not carrefour(n) and len(chaine) < 400:
                suiv = [k2 for k2 in g.sortants.get(n, []) if k2 != g.inverse.get(chaine[-1]) and g.vers[k2] in g.actifs]
                if len(suiv) != 1:
                    break
                chaine.append(suiv[0])
                n = g.vers[suiv[0]]
            if not dedans(n):
                continue
            suite = [a] + [g.vers[x] for x in chaine]
            t = round(sum(g.temps(x) for x in chaine))
            inv = cles.get(tuple(reversed(suite)))
            if inv is not None:
                recs[inv][5] = t
                continue
            cles[tuple(suite)] = len(recs)
            pts = rdp([g.xy(m) for m in suite], 3.0)
            poly, px, py = [], round(pts[0][0]), round(-pts[0][1])
            for x, y in pts[1:-1]:
                x, y = round(x), round(-y)
                poly += [x - px, y - py]
                px, py = x, y
            nom = g.nom(chaine[0])
            if nom not in nomidx:
                nomidx[nom] = len(noms)
                noms.append(nom)
            cl = g.classe(chaine[0])
            drap = ((1 if g.rond(chaine[0]) else 0) | (2 if CLASSES[cl][0] == "grand" else 0) | (4 if cl in RAPIDES else 0)
                    | RANG[cl] << 3)
            recs.append([num(a), num(n), poly, round(sum(g.long[x] for x in chaine)), t, -1, nomidx[nom], drap])
    return {"version": 1, "rayon": rayon, "depart": num(depart), "noeuds": noeuds, "noms": noms, "troncons": recs}


def calculer(centre, geo, elements):
    global ECHELLE
    ECHELLE = max(1.0, float(centre.get("rayon") or RAYON_BASE) / RAYON_BASE)
    g = Graphe(elements, geo["lat"], geo["lon"])
    premier = g.plus_proche(0.0, 0.0)
    if premier is None:
        raise RuntimeError("aucune rue praticable autour du point de départ")
    # d'abord le point le plus proche de l'adresse ; s'il ne permet aucune boucle sans demi-tour (bout d'impasse,
    # morceau de sens unique...), des carrefours voisins, à moins de 500 m
    parcours, depart = [], premier
    for depart in [premier] + [n for n in g.plus_proches(0.0, 0.0) if n != premier]:
        parcours = chercher_parcours(g, depart)
        if parcours:
            break
    if parcours and len(parcours) < NB_MIN:
        # moins de NB_MIN boucles : on essaie aussi les carrefours tout proches (150 m) et on garde le meilleur départ
        for autre in [n for n in g.plus_proches(0.0, 0.0, rayon=150) if n != depart][:4]:
            p2 = chercher_parcours(g, autre)
            if len(p2) > len(parcours):
                parcours, depart = p2, autre
            if len(parcours) >= NB_MIN:
                break
    if not parcours:
        px, py = g.xy(premier)
        raise RuntimeError(f"aucun parcours trouvé : {len(g.actifs)} carrefours praticables, rue la plus proche à "
                           f"{math.hypot(px, py):.0f} m de l'adresse, {getattr(g, 'nb_candidats', 0)} étapes possibles")
    dx, dy = g.xy(depart)
    deplace = round(math.hypot(dx, dy)) if depart != premier else 0
    if deplace:
        print(f"  départ déplacé de {deplace} m (aucune boucle possible depuis le point le plus proche)", file=sys.stderr)
    # fond de carte : les rues dans le cadre des parcours (+ 250 m)
    xs, ys = [], []
    for p in parcours:  # cadre à partir des tracés (coordonnées absolues)
        x = y = 0
        for cmd, a, b in re.findall(r"([Ml])(-?\d+) (-?\d+)", p["d"]):
            a, b = int(a), int(b)
            x, y = (a, b) if cmd == "M" else (x + a, y + b)
            xs.append(x)
            ys.append(y)
    marge = 250
    minx, maxx, miny, maxy = min(xs) - marge, max(xs) + marge, min(ys) - marge, max(ys) + marge
    fond = {"grand": [], "moyen": [], "rue": []}
    for t, ids in g.ways:
        pts = [g.xy(n) for n in ids]
        if not any(minx <= x <= maxx and miny <= -y <= maxy for x, y in pts):
            continue
        fond[CLASSES[t["highway"]][0]].append(chemin_svg(rdp(pts, 4.0)))
    zone = panneaux_zone(g, minx, maxx, miny, maxy)
    rues = graphe_rues(g, depart)
    while len(rues["noeuds"]) > NOEUDS_MAX and rues["rayon"] > 1500:  # ville très dense : plan plus petit (téléphone)
        rues = graphe_rues(g, depart, round(rues["rayon"] * 0.8))
    # panneaux de tout le plan des rues (cadre de 2 × RAYON_RUES autour du départ, y vers le bas)
    rr = rues["rayon"]
    rues["zone"] = panneaux_zone(g, dx - rr, dx + rr, -dy - rr, -dy + rr)
    return {
        "rues": rues,  # rangé à part par le robot (colonne rues), chargé seulement pour tracer son parcours
        "version": VERSION,
        # tous les feux, stops, cédez-le-passage, giratoires, passages à niveau et priorités à droite probables du secteur
        # (cadre des parcours) : [x, y, type] en mètres, y vers le bas, comme les étapes
        "zone": zone,
        "centre": {"id": centre["id"], "dep": centre["dep"], "ville": centre["ville"], "lieu": centre["lieu"],
                   "source": centre.get("source", {}), "adresse": geo.get("label"), "precision": geo.get("type")},
        "carte": {"vb": [minx, miny, maxx - minx, maxy - miny], "fond": {k: "".join(v) for k, v in fond.items()},
                  "depart": [round(dx), round(-dy)],
                  # point d'origine des coordonnées (mètres) : x vers l'est, y vers le bas (SVG) ; sert à replacer
                  # les tracés sur une vraie carte (lat = lat0 - y / 110540, lon = lon0 + x / (cos(lat0) × 111320))
                  "origine": [round(g.lat0, 7), round(g.lon0, 7)]},
        "parcours": parcours,
        "deplace": deplace,
        "attribution": "Données © les contributeurs d'OpenStreetMap (licence ODbL)",
    }
