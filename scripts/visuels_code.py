"""Schémas, mises en situation animées et visuels des fiches du code de la route (dessinés par Créno).

Tout est écrit en SVG ou en HTML DANS la page (pas d'image à télécharger, thème clair et sombre par les variables CSS).
Les descriptions sont dans data/code/visuels.json (par fiche : visuels sous chaque section, et « situations »).
L'animation (voitures qui passent dans l'ordre) est faite par initScenes d'app.js : chaque véhicule porte son trajet
(data-p = points x,y), son départ (data-t0, secondes) et sa durée (data-d). Sans JavaScript, le schéma reste lisible.

Types de visuels :
  scene      vue de dessus : carrefour (croix ou T), giratoire, route (2 voies ou ville), autoroute
  chiffres   les chiffres à retenir, en grand
  vitesses   les vitesses maximales avec de vrais panneaux dessinés
  bareme     une échelle de sanctions (de la moins grave à la plus grave)
  etapes     des étapes numérotées avec un pictogramme
  compare    deux colonnes : permis / interdit
  icones     une grille de pictogrammes avec un texte court
  jauge      le taux d'alcool (sang et air)
  points     le permis probatoire : les points année par année
  feux_tri   le feu tricolore et ce que veut dire chaque couleur
  barres     la distance d'arrêt (réaction + freinage), route sèche ou mouillée au choix
"""
import hashlib
import html
import json
import math

esc = html.escape

COULEURS = {"toi": "#1B66B3", "rouge": "#C62828", "jaune": "#E0A800", "vert": "#2E7D32", "gris": "#78828C",
            "blanc": "#F4F6F5", "violet": "#6A2C91", "orange": "#E86A10", "noir": "#2A2F35"}
C = 180  # centre des carrefours (toile 360 × 360)
DIRS = {"s": 0, "o": 90, "n": 180, "e": 270}  # rotation (sens des aiguilles d'une montre) du repère « arrive du sud »
_compteur = [0]


def _id(prefixe):
    _compteur[0] += 1
    return f"{prefixe}{_compteur[0]}"


def _r(v):
    return f"{v:.1f}".rstrip("0").rstrip(".")


def _rot(p, cote):
    t = math.radians(DIRS[cote])
    x, y = p[0] - C, p[1] - C
    return (C + x * math.cos(t) - y * math.sin(t), C + x * math.sin(t) + y * math.cos(t))


def _arc(cx, cy, r, a0, a1, n=10):
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * k / n)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * k / n)))
            for k in range(n + 1)]


def _angle(p, q):
    return math.degrees(math.atan2(q[1] - p[1], q[0] - p[0]))


def _lisser(pts, pas=6.0):
    """Points tous les `pas` pixels (pour une animation régulière)."""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        d = math.hypot(b[0] - a[0], b[1] - a[1])
        n = max(1, int(d // pas))
        for k in range(1, n + 1):
            out.append((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n))
    return out


# ---------------------------------------------------------------- véhicules (dessinés vers la droite, centrés sur 0,0)
def _forme(type_, coul):
    c = COULEURS.get(coul, coul)
    if type_ == "camion":
        return (f'<rect x="-30" y="-10" width="44" height="20" rx="2" fill="{c}" stroke="#1A1F25" stroke-width="1.2"/>'
                f'<rect x="16" y="-9" width="14" height="18" rx="3" fill="{c}" stroke="#1A1F25" stroke-width="1.2"/>'
                '<rect x="24" y="-7" width="4" height="14" rx="1" fill="#CFE6FF"/>')
    if type_ == "bus":
        return (f'<rect x="-34" y="-10" width="68" height="20" rx="3" fill="{c}" stroke="#1A1F25" stroke-width="1.2"/>'
                '<rect x="27" y="-8" width="5" height="16" rx="1" fill="#CFE6FF"/>')
    if type_ == "tram":
        return (f'<rect x="-60" y="-11" width="120" height="22" rx="6" fill="{c}" stroke="#1A1F25" stroke-width="1.2"/>'
                '<path d="M-20-11v22M20-11v22" stroke="#1A1F25" stroke-width="1"/><rect x="52" y="-8" width="5" height="16" rx="1" fill="#CFE6FF"/>')
    if type_ == "pompiers":
        return ('<rect x="-22" y="-10" width="44" height="20" rx="3" fill="#C62828" stroke="#1A1F25" stroke-width="1.2"/>'
                '<rect x="10" y="-8" width="6" height="16" rx="1.5" fill="#CFE6FF"/>'
                '<rect class="sc-gyro" x="2" y="-9" width="5" height="18" rx="2" fill="#2F7CF6"/>')
    if type_ == "velo":
        return ('<rect x="-10" y="-1.5" width="20" height="3" rx="1.5" fill="#1A1F25"/>'
                f'<ellipse cx="-1" cy="0" rx="4" ry="6.5" fill="{c}" stroke="#1A1F25" stroke-width="1"/>'
                '<circle cx="2" cy="0" r="3.2" fill="#F1C9A5" stroke="#1A1F25" stroke-width="0.8"/>')
    if type_ == "moto":
        return ('<rect x="-13" y="-2.5" width="26" height="5" rx="2.5" fill="#1A1F25"/>'
                f'<ellipse cx="-1" cy="0" rx="5" ry="7" fill="{c}" stroke="#1A1F25" stroke-width="1"/>'
                '<circle cx="2" cy="0" r="3.6" fill="#2A2F35" stroke="#fff" stroke-width="0.8"/>')
    if type_ == "trottinette":  # vue de dessus : plateau, guidon, conducteur debout
        return ('<rect x="-9" y="-2" width="18" height="4" rx="2" fill="#1A1F25"/><rect x="7" y="-6" width="2.4" height="12" rx="1.2" fill="#1A1F25"/>'
                f'<ellipse cx="-1" cy="0" rx="4" ry="6" fill="{c}" stroke="#1A1F25" stroke-width="1"/>'
                '<circle cx="1.5" cy="0" r="3.2" fill="#F1C9A5" stroke="#1A1F25" stroke-width="0.8"/>')
    if type_ == "train":
        return (f'<rect x="-80" y="-12" width="160" height="24" rx="5" fill="{c}" stroke="#1A1F25" stroke-width="1.2"/>'
                '<path d="M-28-12v24M24-12v24" stroke="#1A1F25" stroke-width="1"/><rect x="70" y="-9" width="6" height="18" rx="1.5" fill="#CFE6FF"/>')
    if type_ == "pieton":
        return (f'<ellipse cx="0" cy="0" rx="4" ry="8" fill="{c}" stroke="#1A1F25" stroke-width="1"/>'
                '<circle cx="1" cy="0" r="3.6" fill="#F1C9A5" stroke="#1A1F25" stroke-width="0.8"/>')
    # voiture
    return (f'<rect x="-16" y="-9" width="32" height="18" rx="5" fill="{c}" stroke="#1A1F25" stroke-width="1.2"/>'
            '<rect x="3" y="-7" width="6.5" height="14" rx="2" fill="#CFE6FF"/>'
            '<rect x="-12" y="-6.5" width="4" height="13" rx="1.5" fill="#CFE6FF" opacity="0.85"/>'
            '<rect x="13.5" y="-7" width="2" height="3.5" rx="1" fill="#FFE9A6"/><rect x="13.5" y="3.5" width="2" height="3.5" rx="1" fill="#FFE9A6"/>')


def _vehicule(v, trajet, duree=2.6, t0=0.0, eti_dy=-21, k=1.0):
    """trajet : points du chemin (le 1er = position de départ). Un seul point + v['angle'] = véhicule immobile."""
    pts = _lisser(trajet) if len(trajet) > 1 else trajet
    x0, y0 = pts[0]
    a0 = _angle(pts[0], pts[1]) if len(pts) > 1 else v.get("angle", 0)
    toi = v.get("toi") or v.get("lettre") == "Toi"
    coul = "toi" if toi else v.get("couleur", "rouge")
    lettre = "Toi" if toi else v.get("lettre", "")
    data = ""
    if len(pts) > 1:
        data = (f' data-p="{" ".join(_r(x) + "," + _r(y) for x, y in pts)}" data-t0="{_r(t0)}" data-d="{_r(duree)}"'
                f' data-dy="{eti_dy}"')
    eti = ""
    if lettre:
        larg = 30 if lettre == "Toi" else 18
        fond = COULEURS["toi"] if toi else "#1A1F25"
        eti = (f'<g class="sc-etiq" transform="translate(0 {_r(eti_dy * k)}){f" scale({k})" if k != 1 else ""}"><rect x="{-larg / 2}" y="-9" width="{larg}" height="18" rx="9" '
               f'fill="{fond}" stroke="#fff" stroke-width="1.5"/><text x="0" y="4.5" text-anchor="middle">{esc(lettre)}</text>'
               + (f'<g class="sc-ordre"><circle cx="{larg / 2 + 6}" cy="-8" r="8" fill="#F2B705" stroke="#1A1F25"/>'
                  f'<text x="{larg / 2 + 6}" y="-4" text-anchor="middle" class="sc-ordre-t">{v["ordre"]}</text></g>'
                  if v.get("ordre") and v.get("montrer_ordre", True) else "")
               + "</g>")
    clign = ""
    cotes = {"gauche": [-9], "droite": [9], "detresse": [-9, 9]}.get(v.get("clignotant"), [])
    for cy in cotes:
        clign += f'<circle class="sc-clign" cx="12" cy="{cy}" r="3" fill="#F28C05"/><circle class="sc-clign" cx="-13" cy="{cy}" r="3" fill="#F28C05"/>'
    return (f'<g class="sc-v{" sc-toi" if toi else ""}"{data} transform="translate({_r(x0)} {_r(y0)})">'
            f'<g class="sc-corps" transform="rotate({_r(a0)})">'
            + (f'<g transform="scale({k})">{_forme(v.get("type", "voiture"), coul)}{clign}</g>' if k != 1 else _forme(v.get("type", "voiture"), coul) + clign)
            + f'</g>{eti}</g>')


def _fleche(pts, coul="#F2B705"):
    """flèche d'intention (pointillés) le long d'un trajet"""
    p = _lisser(pts, 10)
    if len(p) < 3:
        return ""
    d = "M" + " L".join(f"{_r(x)} {_r(y)}" for x, y in p[:-1])
    a = math.radians(_angle(p[-3], p[-1]))
    x, y = p[-1]
    pointe = [(x, y), (x - 11 * math.cos(a) + 6 * math.sin(a), y - 11 * math.sin(a) - 6 * math.cos(a)),
              (x - 11 * math.cos(a) - 6 * math.sin(a), y - 11 * math.sin(a) + 6 * math.cos(a))]
    return (f'<path class="sc-intention" d="{d}" stroke="{coul}"/>'
            f'<polygon class="sc-intention-p" points="{" ".join(_r(a) + "," + _r(b) for a, b in pointe)}" fill="{coul}"/>')


def _panneau(L, code, x, y, taille=30):
    return (f'<image href="{L("assets/panneaux/" + code + ".svg")}" x="{_r(x - taille / 2)}" y="{_r(y - taille / 2)}" '
            f'width="{taille}" height="{taille}"/>')


def _feu(x, y, couleur, angle=0):
    on = {"rouge": 0, "orange": 1, "orange-cl": 1, "vert": 2}.get(couleur, -1)
    teintes = ["#E53935", "#F5A623", "#2EB84C"]
    cl = ' class="sc-clign"' if couleur == "orange-cl" else ""
    ronds = "".join(f'<circle cx="0" cy="{-9 + 9 * k}" r="3.4" fill="{teintes[k] if k == on else "#4A4F55"}"{cl if k == on else ""}/>' for k in range(3))
    return (f'<g transform="translate({_r(x)} {_r(y)}) rotate({angle})"><rect x="-6" y="-15" width="12" height="30" rx="3" fill="#1A1F25" stroke="#fff" '
            f'stroke-width="1"/>{ronds}</g>')


def _cadre(largeur, hauteur, contenu, alt, classe="", y0=0):
    i = _id("sc")
    return (f'<svg class="sc-svg {classe}" viewBox="0 {y0} {largeur} {hauteur}" role="img" aria-labelledby="{i}" '
            f'xmlns="http://www.w3.org/2000/svg"><title id="{i}">{esc(alt)}</title>{contenu}</svg>')


# ---------------------------------------------------------------- carrefour
def _chemin_carrefour(depuis, vers):
    """trajet dans le repère « arrive du sud » puis tourné"""
    if vers == "droite":
        p = [(200, 250), (200, 240)] + _arc(240, 240, 40, 180, 270)[1:] + [(400, 200)]
    elif vers == "gauche":
        p = [(200, 250), (200, 220)] + _arc(140, 220, 60, 0, -90, 12)[1:] + [(-40, 160)]
    else:
        p = [(200, 250), (200, -40)]
    return [_rot(q, depuis) for q in p]


def _intention_carrefour(depuis, vers):
    """flèche courte qui montre où chaque véhicule veut aller (comme son clignotant)"""
    if vers == "droite":
        p = [(200, 236)] + _arc(240, 236, 40, 180, 270, 8)[1:] + [(262, 196)]
    elif vers == "gauche":
        p = [(200, 236), (200, 220)] + _arc(140, 220, 60, 0, -90, 10)[1:] + [(100, 160)]
    else:
        p = [(200, 236), (200, 120)]
    return [_rot(q, depuis) for q in p]


def scene_carrefour(s, L):
    branches = s.get("branches", ["n", "s", "e", "o"])
    out = ['<rect class="sc-sol" x="0" y="0" width="360" height="360"/>']
    for b in branches:
        p = [_rot(q, b) for q in [(140, 220), (220, 220), (220, 360), (140, 360)]]
        out.append(f'<polygon class="sc-route" points="{" ".join(_r(x) + "," + _r(y) for x, y in p)}"/>')
    out.append('<rect class="sc-route" x="140" y="140" width="80" height="80"/>')
    sig = s.get("signaux", {})
    for b in branches:
        a, z = _rot((180, 236), b), _rot((180, 360), b)
        out.append(f'<line class="sc-axe" x1="{_r(a[0])}" y1="{_r(a[1])}" x2="{_r(z[0])}" y2="{_r(z[1])}"/>')
        t = sig.get(b)
        if t in ("stop", "cedez", "feux"):
            p1, p2 = _rot((181, 232), b), _rot((220, 232), b)
            cl = {"stop": "sc-ligne-stop", "cedez": "sc-ligne-cedez", "feux": "sc-ligne-feu"}[t]
            out.append(f'<line class="{cl}" x1="{_r(p1[0])}" y1="{_r(p1[1])}" x2="{_r(p2[0])}" y2="{_r(p2[1])}"/>')
        px, py = _rot((242, 252), b)
        if t == "stop":
            out.append(_panneau(L, "AB4", px, py))
        elif t == "cedez":
            out.append(_panneau(L, "AB3a", px, py))
        elif t == "prioritaire":
            out.append(_panneau(L, "AB6", px, py))
        elif t == "prio-droite":
            out.append(_panneau(L, "AB1", px, py))
        elif isinstance(t, str) and t.startswith("feux"):
            out.append(_feu(px, py, (s.get("feux", {}) or {}).get(b, "rouge")))
    vehs, fleches = [], []
    for v in s.get("vehicules", []):
        if v.get("vers"):
            tr = _chemin_carrefour(v["depuis"], v["vers"])
        else:
            tr = [_rot((200, 250 + v.get("recul", 0)), v["depuis"])]
            v = dict(v, angle=DIRS[v["depuis"]] - 90)
        if v.get("intention", True) and v.get("vers"):
            fleches.append(_fleche(_intention_carrefour(v["depuis"], v["vers"])))
        o = v.get("ordre") or 0
        vehs.append(_vehicule(v, tr, v.get("duree", 2.6), (o - 1) * s.get("ecart", 1.9) if o else 0))
    out.append('<g class="sc-intentions">' + "".join(fleches) + "</g>")
    out += vehs
    return _cadre(360, 360, "".join(out), s.get("alt", ""))


# ---------------------------------------------------------------- giratoire
R_ANNEAU = 68
A_ENTREE = {"s": 73, "o": 163, "n": 253, "e": 343}
A_SORTIE = {"s": 107, "o": 197, "n": 287, "e": 17}


def _anneau(a_in, sortie):
    a_out = A_SORTIE[sortie]
    while a_out >= a_in:
        a_out -= 360
    while a_in - a_out > 360:
        a_out += 360
    n = max(6, int((a_in - a_out) / 8))
    return _arc(C, C, R_ANNEAU, a_in, a_out, n)


def _sortie(sortie):
    return [_rot((160, 400), sortie)]


def scene_giratoire(s, L):
    out = ['<rect class="sc-sol" x="0" y="0" width="360" height="360"/>']
    for b in "nsoe":
        p = [_rot(q, b) for q in [(140, 240), (220, 240), (220, 360), (140, 360)]]
        out.append(f'<polygon class="sc-route" points="{" ".join(_r(x) + "," + _r(y) for x, y in p)}"/>')
    out.append(f'<circle class="sc-route" cx="{C}" cy="{C}" r="92"/><circle class="sc-ilot" cx="{C}" cy="{C}" r="44"/>')
    for b in "nsoe":
        a, z = _rot((180, 296), b), _rot((180, 360), b)
        out.append(f'<line class="sc-axe" x1="{_r(a[0])}" y1="{_r(a[1])}" x2="{_r(z[0])}" y2="{_r(z[1])}"/>')
        p1, p2 = _rot((181, 276), b), _rot((220, 276), b)
        out.append(f'<line class="sc-ligne-cedez" x1="{_r(p1[0])}" y1="{_r(p1[1])}" x2="{_r(p2[0])}" y2="{_r(p2[1])}"/>')
        px, py = _rot((242, 296), b)
        out.append(_panneau(L, "AB3a", px, py, 26))
    out.append(f'<circle class="sc-anneau-trait" cx="{C}" cy="{C}" r="{R_ANNEAU}"/>')
    vehs, fleches = [], []
    for v in s.get("vehicules", []):
        if v.get("dans") is not None:  # déjà dans l'anneau, à l'angle donné
            a = float(v["dans"])
            tr = (_anneau(a, v["vers"]) + _sortie(v["vers"])) if v.get("vers") else [(C + R_ANNEAU * math.cos(math.radians(a)), C + R_ANNEAU * math.sin(math.radians(a)))]
            if not v.get("vers"):
                v = dict(v, angle=a - 90)
        else:
            b = v["depuis"]
            approche = [_rot((200, 296 + v.get("recul", 0)), b), _rot((200, 268), b)]
            tr = approche + (_anneau(A_ENTREE[b], v["vers"]) + _sortie(v["vers"]) if v.get("vers") else [])
            if not v.get("vers"):
                tr = [approche[0]]
                v = dict(v, angle=DIRS[b] - 90)
        if v.get("vers") and v.get("intention", True):
            fleches.append(_fleche(tr[:-1]))
        o = v.get("ordre") or 0
        vehs.append(_vehicule(v, tr, v.get("duree", 3.2), (o - 1) * s.get("ecart", 1.6) if o else 0))
    out.append('<g class="sc-intentions">' + "".join(fleches) + "</g>")
    out += vehs
    return _cadre(360, 360, "".join(out), s.get("alt", ""))


# ---------------------------------------------------------------- route (vue de côté du trajet : on roule de gauche à droite)
VOIES_ROUTE = {"haut": 90, "bas": 130}  # centre des voies (route à double sens, chaussée de 70 à 150)


def _y_voie(s, voie):
    if isinstance(voie, (int, float)):
        return voie
    if s.get("type") == "autoroute":
        return {"gauche": 52, "milieu": 92, "droite": 132, "bau": 162, "acceleration": 170}[voie]
    return VOIES_ROUTE.get(voie, 130)


def _cote(x1, y1, x2, y2, texte, horizontal=True):
    if horizontal:
        return (f'<g class="sc-cote"><path d="M{_r(x1)} {_r(y1 - 8)}v16M{_r(x2)} {_r(y1 - 8)}v16M{_r(x1)} {_r(y1)}H{_r(x2)}"/>'
                f'<text x="{_r((x1 + x2) / 2)}" y="{_r(y1 - 11)}" text-anchor="middle">{esc(texte)}</text></g>')
    return (f'<g class="sc-cote"><path d="M{_r(x1 - 6)} {_r(y1)}h12M{_r(x1 - 6)} {_r(y2)}h12M{_r(x1)} {_r(y1)}V{_r(y2)}"/>'
            f'<text x="{_r(x1 + 10)}" y="{_r((y1 + y2) / 2 + 5)}">{esc(texte)}</text></g>')


def scene_route(s, L):
    fx = s.get("fx", 0.65)  # descriptions écrites pour 640 px de large ; la toile fait 416 px, bien plus lisible sur téléphone

    def X(v):
        return v * fx
    larg, haut = round(s.get("largeur", 640) * fx), s.get("hauteur", 220)
    out = [f'<rect class="sc-sol{" sc-nuit" if s.get("nuit") else ""}" x="0" y="0" width="{larg}" height="{haut}"/>']
    auto = s.get("type") == "autoroute"
    if auto:
        out.append(f'<rect class="sc-terreplein" x="0" y="14" width="{larg}" height="18"/>'
                   f'<line class="sc-glissiere" x1="0" y1="30" x2="{larg}" y2="30"/>'
                   f'<rect class="sc-route" x="0" y="32" width="{larg}" height="120"/>'
                   f'<rect class="sc-route sc-bau" x="0" y="152" width="{larg}" height="22"/>'
                   f'<line class="sc-bord" x1="0" y1="34" x2="{larg}" y2="34"/>'
                   f'<line class="sc-axe-long" x1="0" y1="72" x2="{larg}" y2="72"/><line class="sc-axe-long" x1="0" y1="112" x2="{larg}" y2="112"/>')
        fin = s.get("acceleration")
        if fin:  # voie d'accélération : de x=0 à fin, puis biseau
            out.append(f'<polygon class="sc-route" points="0,152 {X(fin)},152 {X(fin + 90)},152 {X(fin)},190 0,190"/>'
                       f'<line class="sc-axe-long" x1="0" y1="152" x2="{X(fin + 40)}" y2="152"/>'
                       f'<line class="sc-bord" x1="{X(fin + 90)}" y1="152" x2="{larg}" y2="152"/>')
        else:
            out.append(f'<line class="sc-bord" x1="0" y1="152" x2="{larg}" y2="152"/>')
        out.append(f'<line class="sc-glissiere" x1="0" y1="{200 if fin else 178}" x2="{larg}" y2="{200 if fin else 178}"/>')
    else:
        if s.get("trottoirs"):
            out.append(f'<rect class="sc-trottoir" x="0" y="40" width="{larg}" height="30"/><rect class="sc-trottoir" x="0" y="150" width="{larg}" height="30"/>')
        out.append(f'<rect class="sc-route" x="0" y="70" width="{larg}" height="80"/>')
        if not s.get("trottoirs"):
            out.append(f'<line class="sc-bord" x1="0" y1="73" x2="{larg}" y2="73"/><line class="sc-bord" x1="0" y1="147" x2="{larg}" y2="147"/>')
        axe = s.get("axe", "discontinue")
        if isinstance(axe, list):  # [[x1, x2, "continue" | "discontinue" | "annonce" | "mixte-bas" | "mixte-haut"], ...]
            for x1, x2, t in axe:
                if t.startswith("mixte"):  # continue + discontinue côte à côte : la discontinue est du côté de la voie nommée
                    yd, yc = (114, 106) if t == "mixte-bas" else (106, 114)
                    out.append(f'<line class="sc-ligne-continue" x1="{X(x1)}" y1="{yc}" x2="{X(x2)}" y2="{yc}"/>'
                               f'<line class="sc-axe-long" x1="{X(x1)}" y1="{yd}" x2="{X(x2)}" y2="{yd}"/>')
                    continue
                classe = {"continue": "sc-ligne-continue", "annonce": "sc-axe-annonce"}.get(t, "sc-axe-long")
                out.append(f'<line class="{classe}" x1="{X(x1)}" y1="110" x2="{X(x2)}" y2="110"/>')
        elif axe != "aucun":
            out.append(f'<line class="{"sc-ligne-continue" if axe == "continue" else "sc-axe-long"}" x1="0" y1="110" x2="{larg}" y2="110"/>')
    for e in s.get("elements", []):
        e = dict(e)
        for cle in ("x", "x1", "x2", "tx", "l"):
            if cle in e:
                e[cle] = X(e[cle])
        if "points" in e:
            e["points"] = [[X(a), b] for a, b in e["points"]]
        t = e["type"]
        if t == "passage":  # passage piéton à x
            out.append("".join(f'<rect class="sc-zebra" x="{e["x"]}" y="{74 + k * 12}" width="22" height="7"/>' for k in range(6)))
        elif t == "sas":  # sas vélo devant la ligne du feu (voie du bas)
            out.append(f'<rect class="sc-sas" x="{e["x"]}" y="112" width="{e.get("l", 40)}" height="36"/>'
                       f'<line class="sc-ligne-feu" x1="{e["x"]}" y1="112" x2="{e["x"]}" y2="148"/>'
                       f'<line class="sc-ligne-feu" x1="{e["x"] + e.get("l", 40)}" y1="112" x2="{e["x"] + e.get("l", 40)}" y2="148"/>')
        elif t == "feu":
            out.append(_feu(e["x"], e.get("y", 166), e.get("couleur", "rouge")))
        elif t == "panneau":
            out.append(_panneau(L, e["code"], e["x"], e.get("y", 176), e.get("taille", 30)))
        elif t == "poteau":
            out.append(f'<g class="sc-poteau"><rect x="{e["x"] - 3}" y="{e.get("y", 154)}" width="6" height="22" rx="2"/>'
                       f'<rect x="{e["x"] - 3}" y="{e.get("y", 154) + 4}" width="6" height="5" fill="#E53935"/></g>')
        elif t == "garage":
            out.append(f'<rect class="sc-garage" x="{e["x"]}" y="150" width="{e.get("l", 50)}" height="30"/>'
                       f'<text class="sc-legende" x="{e["x"] + e.get("l", 50) / 2}" y="194" text-anchor="middle">{esc(e.get("texte", "garage"))}</text>')
        elif t == "rue":  # rue qui croise en bas
            out.append(f'<rect class="sc-route" x="{e["x"]}" y="148" width="{e.get("l", 70)}" height="{haut - 148}"/>')
        elif t == "bus":
            out.append(f'<path class="sc-bus" d="M{e["x"]} 146 l10 -8 l10 8 l10 -8 l10 8 l10 -8 l10 8 l10 -8 l10 8"/>'
                       f'<text class="sc-legende" x="{e["x"] + 40}" y="134" text-anchor="middle">BUS</text>')
        elif t == "zone":  # zone colorée (angle mort, faisceau des phares…)
            out.append(f'<polygon class="sc-zone sc-zone-{e.get("ton", "danger")}" points="{" ".join(_r(a) + "," + _r(b) for a, b in e["points"])}"/>')
            if e.get("texte"):
                out.append(f'<text class="sc-legende sc-legende-{e.get("ton", "danger")}" x="{e["tx"]}" y="{e["ty"]}" text-anchor="middle">{esc(e["texte"])}</text>')
        elif t == "cote":
            out.append(_cote(e["x1"], e["y1"], e.get("x2", e["x1"]), e.get("y2", e["y1"]), e["texte"], e.get("sens", "h") == "h"))
        elif t == "marque":  # ✓ ou ✗ dans un rond
            ok = e.get("ok", False)
            out.append(f'<g class="sc-marque {"sc-oui" if ok else "sc-non"}" transform="translate({_r(e["x"])} {e["y"]}) scale(1.25)"><circle r="11"/>'
                       + ('<path d="M-5 0l3.5 4L5-4"/>' if ok else '<path d="M-4.5-4.5l9 9M4.5-4.5l-9 9"/>') + "</g>")
            if e.get("texte"):
                out.append(f'<text class="sc-legende" x="{_r(e["x"])}" y="{e["y"] + (33 if e.get("dessous", True) else -20)}" text-anchor="middle">{esc(e["texte"])}</text>')
        elif t == "texte":
            out.append(f'<text class="sc-legende" x="{e["x"]}" y="{e["y"]}" text-anchor="{e.get("ancre", "middle")}">{esc(e["texte"])}</text>')
        elif t == "triangle":  # triangle de présignalisation posé sur la route
            out.append(f'<path d="M{e["x"]} {e.get("y", 140) - 9}l8 14h-16z" fill="none" stroke="#E53935" stroke-width="3" stroke-linejoin="round"/>')
        elif t == "brouillard":
            out.append(f'<rect class="sc-brouillard" x="{e["x"]}" y="0" width="{larg - e["x"]}" height="{haut}"/>')
        elif t == "rails":  # voie ferrée qui coupe la route (verticale, à x)
            x0 = e["x"]
            out.append(f'<rect class="sc-ballast" x="{_r(x0 - 20)}" y="0" width="40" height="{haut}"/>'
                       + "".join(f'<rect class="sc-traverse" x="{_r(x0 - 17)}" y="{y}" width="34" height="5" rx="1"/>' for y in range(4, haut, 14))
                       + f'<line class="sc-rail" x1="{_r(x0 - 9)}" y1="0" x2="{_r(x0 - 9)}" y2="{haut}"/>'
                       + f'<line class="sc-rail" x1="{_r(x0 + 9)}" y1="0" x2="{_r(x0 + 9)}" y2="{haut}"/>')
        elif t == "barriere":  # demi-barrière rouge et blanche avant la voie ferrée, du côté de la voie du bas
            x0, ferme = e["x"], e.get("ferme", True)
            if ferme:
                out.append(f'<g class="sc-barriere"><rect x="{_r(x0 - 3)}" y="110" width="6" height="40" rx="2" fill="#fff" stroke="#1A1F25"/>'
                           + "".join(f'<rect x="{_r(x0 - 3)}" y="{116 + k * 12}" width="6" height="6" fill="#D32F2F"/>' for k in range(3))
                           + f'<circle cx="{_r(x0)}" cy="156" r="5" fill="#1A1F25"/></g>')
            else:
                out.append(f'<circle cx="{_r(x0)}" cy="156" r="5" fill="#1A1F25"/>')
        elif t == "feu_pn":  # feu rouge clignotant de passage à niveau
            x0, y0 = e["x"], e.get("y", 172)
            out.append(f'<g class="sc-feu-pn"><rect x="{_r(x0 - 9)}" y="{y0 - 9}" width="18" height="18" rx="4" fill="#1A1F25"/>'
                       f'<circle class="sc-clign" cx="{_r(x0)}" cy="{y0}" r="5.5" fill="#E53935"/></g>')
        elif t == "rabattement":  # flèche peinte, légèrement courbée, vers la voie de droite (du bas)
            x0 = e["x"]
            out.append(f'<path class="sc-fleche-sol" d="M{_r(x0)} 92c14 0 22 3 30 9" fill="none"/>'
                       f'<path class="sc-fleche-sol-pointe" d="M{_r(x0 + 33)} 104l-11 -1l6 -7z"/>')
    if s.get("pluie"):
        i = _id("pl")
        out.append(f'<defs><pattern id="{i}" width="18" height="18" patternUnits="userSpaceOnUse"><path d="M14 0l-6 14" stroke="#CFE6FF" '
                   f'stroke-width="1.5" opacity="0.7"/></pattern></defs><rect x="0" y="0" width="{larg}" height="{haut}" fill="url(#{i})"/>')
    vehs = []
    for v in s.get("vehicules", []):
        y = _y_voie(s, v.get("voie", "droite" if auto else "bas"))
        sens = -1 if v.get("voie") == "haut" and not auto else 1
        trajet = v.get("trajet")
        if trajet:  # [[x, voie], ...]
            pts = [(X(x), _y_voie(s, vo)) for x, vo in trajet]
            # changements de voie en douceur : points intermédiaires
            doux = [pts[0]]
            for a, b in zip(pts, pts[1:]):
                if a[1] != b[1]:
                    doux += [(a[0] + (b[0] - a[0]) * k / 6, a[1] + (b[1] - a[1]) * (3 * (k / 6) ** 2 - 2 * (k / 6) ** 3)) for k in range(1, 7)]
                else:
                    doux.append(b)
            tr = doux
        else:
            tr = [(X(v["x"]), y)]
            v = dict(v, angle=v.get("angle", 0 if sens > 0 else 180))
        o = v.get("ordre") or 0
        vehs.append(_vehicule(v, tr, v.get("duree", 3.0), v.get("t0", (o - 1) * s.get("ecart", 1.6) if o else 0), v.get("dy", -21),
                              s.get("echelle", 1.5)))
    out += vehs
    # route simple : on ne garde que la bande utile (de 36 à 204), l'autoroute garde toute sa hauteur
    y0, h = (0, haut) if auto or "hauteur" in s else (36, 168)
    return _cadre(larg, h, "".join(out), s.get("alt", ""), "sc-large", y0)


def rendre_scene(s, L):
    return {"carrefour": scene_carrefour, "giratoire": scene_giratoire}.get(s.get("type"), scene_route)(s, L)


# ---------------------------------------------------------------- pictogrammes (traits, viewBox 32)
ICONES = {
    "telephone": '<rect x="10" y="4" width="12" height="24" rx="2.5"/><path d="M14.5 24.5h3"/>',
    "ecouteurs": '<path d="M7 19v-3a9 9 0 0 1 18 0v3"/><rect x="5" y="18" width="5" height="8" rx="2"/><rect x="22" y="18" width="5" height="8" rx="2"/>',
    "baille": '<circle cx="16" cy="16" r="12"/><path d="M10 12.5h3M19 12.5h3"/><ellipse cx="16" cy="21" rx="3.2" ry="4"/>',
    "oeil": '<path d="M3 16s5-8 13-8 13 8 13 8-5 8-13 8S3 16 3 16z"/><circle cx="16" cy="16" r="3.5"/>',
    "nuque": '<circle cx="15" cy="8" r="4.5"/><path d="M15 13v6M9 28c0-6 2-9 6-9s6 3 6 9"/><path d="M21 10l4-2M21 13l4 1"/>',
    "zigzag": '<path d="M10 29c0-5 9-6 9-11s-9-6-9-11 4-4 4-4"/><path d="M20 4l3 3-3 3"/>',
    "horloge": '<circle cx="16" cy="16" r="12"/><path d="M16 9v7l5 3"/>',
    "sieste": '<path d="M4 24h24M6 24v-6h20v6M6 18v-5"/><circle cx="11" cy="14.5" r="2.5"/><path d="M19 6h5l-5 5h5"/>',
    "gilet": '<path d="M11 4l-6 4v19h22V8l-6-4-5 6z"/><path d="M5 17h22M5 22h22"/>',
    "triangle": '<path d="M16 4l13 23H3z"/><path d="M16 11l7 12H9z"/>',
    "borne": '<rect x="9" y="4" width="14" height="24" rx="2"/><path d="M13 9h6v5h-6zM14 19h4"/>',
    "coeur": '<path d="M16 27S4 19.5 4 11.5A6 6 0 0 1 16 9a6 6 0 0 1 12 2.5C28 19.5 16 27 16 27z"/>',
    "main": '<path d="M11 28V14a2 2 0 0 1 4 0v-4a2 2 0 0 1 4 0v4a2 2 0 0 1 4 0v8c0 4-3 6-6 6z"/><path d="M11 18l-2-2a2 2 0 0 0-3 3l5 6"/>',
    "pls": '<circle cx="8" cy="18" r="3.2"/><path d="M11 20h12l4 4M15 20l-3-6M19 20l3-5"/>',
    "casque": '<path d="M5 20a11 11 0 0 1 22 0v3H5z"/><path d="M11 20h16"/>',
    "verre": '<path d="M9 4h14l-2 11a5 5 0 0 1-10 0z"/><path d="M16 20v7M11 28h10M10 9h12"/>',
    "pilule": '<rect x="5" y="11" width="22" height="10" rx="5" transform="rotate(-35 16 16)"/><path d="M12.5 11l7 10"/>',
    "seringue": '<path d="M22 4l6 6M25 7l-12 12-4 1 1-4 12-12M9 23l-5 5"/>',
    "feu_position": '<path d="M12 9a7 7 0 0 0 0 14z"/><path d="M15 10l5-2M15 16h6M15 22l5 2"/><path d="M27 10l-5-2M27 16h-4M27 22l-5 2" opacity="0"/>',
    "feu_croisement": '<path d="M17 8a8 8 0 0 0 0 16z"/><path d="M14 10l-9 3M14 15l-9 3M14 20l-9 3"/>',
    "feu_route": '<path d="M15 8a8 8 0 0 1 0 16z"/><path d="M4 10h8M4 16h8M4 22h8"/>',
    "brouillard_av": '<path d="M15 8a8 8 0 0 1 0 16z"/><path d="M4 10l7 2M4 16h7M4 22l7-2"/><path d="M8 7c0 6 0 12 0 18" stroke-dasharray="2 2"/>',
    "brouillard_ar": '<path d="M17 8a8 8 0 0 0 0 16z"/><path d="M28 10h-7M28 16h-7M28 22h-7"/><path d="M24 7v18" stroke-dasharray="2 2"/>',
    "detresse": '<path d="M16 5l12 21H4z"/><path d="M16 11l6.5 11h-13z"/>',
    "pneu": '<circle cx="16" cy="16" r="12"/><circle cx="16" cy="16" r="5"/><path d="M16 4v4M16 24v4M4 16h4M24 16h4"/>',
    "jauge": '<path d="M5 22a11 11 0 0 1 22 0"/><path d="M16 22l6-7"/><circle cx="16" cy="22" r="1.8"/>',
    "ceinture": '<circle cx="16" cy="7" r="3.5"/><path d="M10 28V15a6 6 0 0 1 12 0v13"/><path d="M11 13l11 14"/>',
    "siege_enfant": '<path d="M9 5v17a3 3 0 0 0 3 3h12"/><path d="M9 14h9a3 3 0 0 1 3 3v8"/><circle cx="16" cy="9" r="2.8"/>',
    "airbag": '<circle cx="18" cy="14" r="8"/><path d="M5 26c2-4 5-6 8-6M7 28l4-8"/>',
    "animal": '<circle cx="9" cy="10" r="2.5"/><circle cx="16" cy="7" r="2.5"/><circle cx="23" cy="10" r="2.5"/><path d="M16 14c-5 0-8 6-8 9s3 4 8 2c5 2 8 1 8-2s-3-9-8-9z"/>',
    "valise": '<rect x="5" y="10" width="22" height="16" rx="2"/><path d="M12 10V6h8v4M5 17h22"/>',
    "frein_moteur": '<path d="M5 22a11 11 0 0 1 22 0"/><path d="M16 22l-6-6"/><path d="M22 9l-3 3"/>',
    "moteur_off": '<circle cx="16" cy="17" r="10"/><path d="M16 4v10"/>',
    "galerie": '<path d="M5 22h22l-3-7H9z"/><circle cx="10" cy="23" r="2.5"/><circle cx="22" cy="23" r="2.5"/><path d="M8 11h16M10 11V8M22 11V8"/>',
    "velo": '<circle cx="8" cy="21" r="5"/><circle cx="24" cy="21" r="5"/><path d="M8 21l5-9h7l4 9M13 12l3 9h-8M18 8h4"/>',
    "marche": '<circle cx="17" cy="5" r="2.6"/><path d="M17 9l-3 8 4 4 1 7M14 17l-4 9M17 11l5 4M15 12l-5 3"/>',
    "cle": '<circle cx="10" cy="16" r="5.5"/><path d="M15.5 16H28M24 16v4M20 16v3"/>',
    "frein_main": '<path d="M8 26l12-18"/><rect x="17" y="4" width="8" height="8" rx="2"/><path d="M5 26h10"/>',
    "retro": '<rect x="5" y="9" width="20" height="12" rx="5"/><path d="M25 15h3M8 15h6"/>',
    "portiere": '<path d="M6 26V10l6-5h14v21z"/><path d="M6 15h20M20 19h3"/>',
    "appui_tete": '<rect x="10" y="3" width="12" height="7" rx="3"/><path d="M13 10v3M19 10v3M8 14h16l-2 14H10z"/>',
    "volant": '<circle cx="16" cy="16" r="12"/><circle cx="16" cy="16" r="3"/><path d="M4.5 13.5L13 16M27.5 13.5L19 16M16 19v9"/>',
    "eau": '<path d="M16 4s8 9 8 15a8 8 0 0 1-16 0c0-6 8-15 8-15z"/>',
    "flocon": '<path d="M16 3v26M5 9.5l22 13M5 22.5l22-13"/><path d="M12 5l4 3 4-3M12 27l4-3 4 3"/>',
    "brouillard": '<path d="M4 9h24M7 15h22M4 21h24M8 27h18"/>',
    "pont": '<path d="M3 14h26M6 14v12M26 14v12M6 22a10 10 0 0 1 20 0"/>',
    "ombre": '<path d="M16 4l11 16H5z"/><path d="M16 20v8"/>',
    "matin": '<path d="M4 24h24"/><path d="M9 24a7 7 0 0 1 14 0"/><path d="M16 9v3M7 13l2 2M25 13l-2 2"/>',
    "attention": '<path d="M16 4l13 23H3z"/><path d="M16 12v7M16 23v.5"/>',
    "stop": '<path d="M11 4h10l7 7v10l-7 7H11l-7-7V11z"/><path d="M11 16h10"/>',
    "carte": '<path d="M4 8l8-3 8 3 8-3v19l-8 3-8-3-8 3z"/><path d="M12 5v19M20 8v19"/>',
    "manger": '<path d="M10 4v24M7 4v6a3 3 0 0 0 6 0V4M22 4c-3 0-4 4-4 9h4v15"/>',
    "ecran": '<rect x="4" y="6" width="24" height="16" rx="2"/><path d="M12 27h8M16 22v5"/>',
    "lune": '<path d="M21 5a11 11 0 1 0 6 18 9 9 0 0 1-6-18z"/>',
    "soleil": '<circle cx="16" cy="16" r="6"/><path d="M16 3v4M16 25v4M3 16h4M25 16h4M6.8 6.8l2.8 2.8M22.4 22.4l2.8 2.8M6.8 25.2l2.8-2.8M22.4 9.6l2.8-2.8"/>',
    "document": '<path d="M8 4h11l5 5v19H8z"/><path d="M19 4v5h5M12 15h8M12 20h8"/>',
    "outil": '<path d="M20 4a6 6 0 0 0-5 8L5 22l5 5 10-10a6 6 0 0 0 8-5l-4 1-3-3z"/>',
    "vitesse": '<path d="M5 22a11 11 0 0 1 22 0"/><path d="M16 22l7-5"/><path d="M8 14l2 1M16 11v2M24 14l-2 1"/>',
    "anticiper": '<path d="M3 16s5-8 13-8 13 8 13 8-5 8-13 8S3 16 3 16z"/><circle cx="16" cy="16" r="3.5"/><path d="M26 6l3-3M29 8h-3V5"/>',
    "glissiere": '<path d="M3 12h26M3 18h26M7 12v15M16 12v15M25 12v15"/><circle cx="9" cy="6" r="2.5"/><path d="M9 9v3"/>',
    "frein": '<circle cx="16" cy="16" r="12"/><path d="M16 9v8M16 21v1"/>',
    "roues": '<path d="M4 26h24"/><path d="M8 22l6-12h8l2 12"/><path d="M20 26l6-4" stroke-width="3"/>',
    "voiture": '<path d="M5 21v-5l3-6h16l3 6v5z"/><circle cx="10" cy="22" r="2.5"/><circle cx="22" cy="22" r="2.5"/><path d="M8 16h16"/>',
}


def icone(nom, taille=32, classe="vis-ico"):
    return (f'<svg class="{classe}" viewBox="0 0 32 32" width="{taille}" height="{taille}" aria-hidden="true" fill="none" stroke="currentColor" '
            f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{ICONES.get(nom, ICONES["attention"])}</svg>')


def panneau_vitesse(n, taille=46, classe=""):
    return (f'<svg class="vis-limite {classe}" viewBox="0 0 48 48" width="{taille}" height="{taille}" aria-hidden="true">'
            '<circle cx="24" cy="24" r="22" fill="#fff" stroke="#C62828" stroke-width="5"/>'
            f'<text x="24" y="{30.5 if n < 100 else 30}" text-anchor="middle" font-size="{19 if n < 100 else 16}" font-weight="800" '
            f'font-family="Arial, Helvetica, sans-serif" fill="#111">{n}</text></svg>')


# ---------------------------------------------------------------- visuels HTML
def _chiffres(v, L):
    return '<ul class="vis-chiffres">' + "".join(
        f'<li class="vis-ton-{esc(c.get("ton", "info"))}">'
        + (panneau_vitesse(c["limite"], 40) if c.get("limite") else icone(c["icone"], 28) if c.get("icone") else "")
        + f'<strong>{esc(c["n"])}</strong><span>{esc(c["t"])}</span></li>' for c in v["items"]) + "</ul>"


def _vitesses(v, L):
    lignes = "".join(
        f'<tr><th scope="row">{esc(r["route"])}</th>'
        + "".join(f'<td>{panneau_vitesse(x)}<span class="visually-hidden">{x} km/h</span></td>' for x in (r["sec"], r["pluie"], r["jeune"])) + "</tr>"
        for r in v["lignes"])
    return (f'<div class="vis-vitesses"><table><caption class="visually-hidden">{esc(v.get("alt", "Vitesses maximales"))}</caption>'
            '<thead><tr><th scope="col">Route</th><th scope="col">Temps sec</th><th scope="col">Pluie</th><th scope="col">Jeune conducteur</th></tr></thead>'
            f"<tbody>{lignes}</tbody></table>"
            + (f'<p class="vis-vitesses-brouillard">{panneau_vitesse(50, 38)}<span>{esc(v["brouillard"])}</span></p>' if v.get("brouillard") else "")
            + "</div>")


def _bareme(v, L):
    n = len(v["items"])
    return '<ol class="vis-bareme">' + "".join(
        f'<li style="--niv:{k + 1};--nb:{n}"><span class="vb-quoi">{esc(it["quoi"])}</span><span class="vb-barre" aria-hidden="true"></span>'
        f'<span class="vb-sanction">{esc(it["sanction"])}</span></li>' for k, it in enumerate(v["items"])) + "</ol>"


def _etapes(v, L):
    return '<ol class="vis-etapes">' + "".join(
        f'<li><span class="ve-num" aria-hidden="true">{k + 1}</span>{icone(e.get("icone", "attention"), 34)}'
        f'<div><strong>{esc(e["titre"])}</strong>' + (f'<span>{esc(e["texte"])}</span>' if e.get("texte") else "") + "</div></li>"
        for k, e in enumerate(v["items"])) + "</ol>"


def _compare(v, L):
    def col(c, oui):
        return (f'<div class="vis-col {"vis-oui" if oui else "vis-non"}"><p class="vis-col-t">'
                f'<span aria-hidden="true">{"✓" if oui else "✗"}</span> {esc(c["titre"])}</p><ul>'
                + "".join(f"<li>{esc(p)}</li>" for p in c["points"]) + "</ul></div>")
    return f'<div class="vis-compare">{col(v["oui"], True)}{col(v["non"], False)}</div>'


def balise(code, h=78):
    """Dessin simple d'une balise (instruction interministérielle sur la signalisation routière, 1re partie, art. 9-2)."""
    n = "#1A1F25"
    if code in ("J1", "J1bis", "J3"):
        haut = '<path d="M18 8a12 4 0 0 1 24 0v8H18z" fill="#D32F2F"/>' if code == "J1bis" else ""
        bande = "#D32F2F" if code == "J3" else "#DCE3E8"
        dessin = (f'<rect x="18" y="4" width="24" height="70" rx="6" fill="#fff" stroke="{n}" stroke-width="1.5"/>{haut}'
                  f'<rect x="18" y="17" width="24" height="9" fill="{bande}" stroke="{n}" stroke-width="1"/>')
    elif code == "J4":
        chev = "".join(f'<path d="M{10 + k * 15} 22l9 10-9 10" fill="none" stroke="#fff" stroke-width="4.5" stroke-linejoin="miter"/>' for k in range(3))
        dessin = f'<rect x="28" y="54" width="4" height="22" fill="{n}"/><rect x="4" y="18" width="52" height="38" rx="2" fill="#1B4FA0" stroke="{n}"/>{chev}'
    elif code == "J5":
        dessin = (f'<rect x="28" y="56" width="4" height="20" fill="{n}"/><rect x="10" y="12" width="40" height="44" rx="2" fill="#1B4FA0" stroke="{n}"/>'
                  '<path d="M24 20v12l10 10" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="square"/><path d="M38 34v12H26z" fill="#fff"/>')
    elif code == "J6":
        dessin = (f'<path d="M22 6h16l4 70H18z" fill="#fff" stroke="{n}" stroke-width="1.5"/>'
                  f'<path d="M21 14l18-10v16l-18 10z" fill="{n}"/><rect x="26" y="11" width="8" height="10" fill="#EDEFF1" transform="rotate(-30 30 16)"/>')
    elif code.startswith("J10"):
        nb = int(code[-1]) if code[-1].isdigit() and code != "J10" else 3
        bandes = "".join(f'<path d="M20 {30 + k * 13}l20 -9v7l-20 9z" fill="#D32F2F"/>' for k in range(nb))
        dessin = f'<rect x="20" y="4" width="20" height="72" fill="#fff" stroke="{n}" stroke-width="1.5"/>{bandes}'
    elif code == "J11":
        dessin = (f'<rect x="22" y="14" width="16" height="62" rx="3" fill="#fff" stroke="{n}" stroke-width="1.5"/>'
                  f'<rect x="22" y="22" width="16" height="6" fill="#DCE3E8" stroke="{n}" stroke-width="0.8"/>'
                  f'<rect x="22" y="34" width="16" height="6" fill="#DCE3E8" stroke="{n}" stroke-width="0.8"/>')
    elif code == "J13":
        i = _id("j13")
        dessin = (f'<defs><clipPath id="{i}"><path d="M20 4h20l6 72H14z"/></clipPath></defs><g clip-path="url(#{i})"><rect x="0" y="0" width="60" height="80" fill="#fff"/>'
                  + "".join(f'<path d="M0 {y}l60 -35v12L0 {y + 12}z" fill="#1B4FA0"/>' for y in range(10, 110, 24))
                  + f'</g><path d="M20 4h20l6 72H14z" fill="none" stroke="{n}" stroke-width="1.5"/>')
    else:
        dessin = f'<rect x="18" y="4" width="24" height="70" fill="#fff" stroke="{n}"/>'
    return f'<svg class="vis-balise" viewBox="0 0 60 80" width="{round(h * 0.75)}" height="{h}" aria-hidden="true">{dessin}</svg>'


def _balises(v, L):
    return '<ul class="vis-balises">' + "".join(
        f'<li>{balise(b["code"])}<div><strong>{esc(b["titre"])}</strong><span>{esc(b["texte"])}</span>'
        f'<span class="vb-code">{esc(b["code"].replace("J10-", "J10 · "))}</span></div></li>' for b in v["items"]) + "</ul>"


def _icones(v, L):
    return f'<ul class="vis-icones{" vis-icones-" + esc(v["style"]) if v.get("style") else ""}">' + "".join(
        f'<li{(" style=--teinte:" + esc(i["teinte"])) if i.get("teinte") else ""}>'
        + (f'<span class="vi-pastille" aria-hidden="true">{esc(i["pastille"])}</span>' if i.get("pastille") is not None
           else f'<img class="vi-panneau" src="{L("assets/panneaux/" + i["panneau"] + ".svg")}" alt="" width="40" height="40" loading="lazy">' if i.get("panneau")
           else icone(i.get("icone", "attention"), 36))
        + f'<div><strong>{esc(i["titre"])}</strong>' + (f'<span>{esc(i["texte"])}</span>' if i.get("texte") else "") + "</div></li>"
        for i in v["items"]) + "</ul>"


def _jauge(v, L):
    # taux d'alcool : 0 → 1 g/L de sang, seuils marqués
    seuils = v["seuils"]  # [[g/L, mg/L air, texte], ...]
    zones = v["zones"]  # [[de, à, ton, texte], ...]
    def x(t):
        return f"{min(100, t / v.get('max', 1.0) * 100):.1f}%"
    bandes = "".join(f'<span class="vj-zone vis-ton-{z[2]}" style="left:{x(z[0])};width:calc({x(z[1])} - {x(z[0])})"><em>{esc(z[3])}</em></span>' for z in zones)
    marques = "".join(f'<span class="vj-seuil" style="left:{x(s[0])}"><b>{esc(str(s[0]).replace(".", ","))} g/L</b><i>{esc(s[1])} mg/L d\'air</i></span>' for s in seuils)
    lst = "".join(f"<li><strong>{esc(z[3])}</strong> : {esc(z[4])}</li>" for z in zones if len(z) > 4)
    return (f'<div class="vis-jauge" role="img" aria-label="{esc(v.get("alt", ""))}"><div class="vj-barre">{bandes}{marques}</div></div>'
            + (f'<ul class="vj-liste">{lst}</ul>' if lst else ""))


def _points(v, L):
    out = '<div class="vis-points">'
    for piste in v["pistes"]:
        etapes = piste["etapes"]  # [[libellé, points], ...]
        out += f'<div class="vp-piste"><p class="vp-titre">{esc(piste["titre"])}</p><ol>'
        for k, (lib, pts) in enumerate(etapes):
            out += (f'<li><span class="vp-pts" style="--pts:{pts}"><b>{pts}</b> pts</span><span class="vp-lib">{esc(lib)}</span>'
                    + (f'<span class="vp-gain">+{pts - etapes[k - 1][1]}</span>' if k else "") + "</li>")
        out += "</ol></div>"
    return out + "</div>"


def _feux_tri(v, L):
    def boite(on, cl=""):
        teintes = ["#E53935", "#F5A623", "#2EB84C"]
        return ('<svg viewBox="0 0 30 74" width="30" height="74" aria-hidden="true" class="vf-boite ' + cl + '"><rect x="1" y="1" width="28" height="72" rx="7" fill="#1A1F25"/>'
                + "".join(f'<circle cx="15" cy="{14 + 23 * k}" r="8" fill="{teintes[k] if k == on else "#3E444B"}"/>' for k in range(3)) + "</svg>")
    items = [(0, "", "Rouge"), (1, "", "Orange fixe"), (1, "vf-clignote", "Orange clignotant"), (2, "", "Vert")]
    textes = v["textes"]
    return '<ul class="vis-feux">' + "".join(
        f'<li>{boite(on, cl)}<div><strong>{esc(nom)}</strong><span>{esc(textes[k])}</span></div></li>'
        for k, (on, cl, nom) in enumerate(items)) + "</ul>"


def _barres(v, L):
    vit = v["vitesses"]  # km/h
    mx = max((x / 10 * 3) + (x / 10) ** 2 * 1.5 for x in vit)
    lignes = ""
    for x in vit:
        r = x / 10 * 3
        f = (x / 10) ** 2
        lignes += (f'<li style="--r:{r / mx * 100:.2f}%;--f:{f / mx * 100:.2f}%;--fm:{f * 1.5 / mx * 100:.2f}%">'
                   f'<span class="vd-v">{panneau_vitesse(x, 34)}</span><span class="vd-piste"><span class="vd-r"></span><span class="vd-f"></span></span>'
                   f'<span class="vd-tot"><span class="vd-sec">≈ {int(r + f + 0.5)} m</span><span class="vd-mouille">≈ {int(r + f * 1.5 + 0.5)} m</span></span></li>')
    return (f'<div class="vis-distances" data-barres><div class="vd-choix" role="group" aria-label="État de la route">'
            '<button type="button" class="btn btn-ghost" aria-pressed="true" data-route="sec">Route sèche</button>'
            '<button type="button" class="btn btn-ghost" aria-pressed="false" data-route="mouille">Route mouillée</button></div>'
            f'<ul class="vd-liste">{lignes}</ul><p class="vd-legende"><span class="vd-r"></span> pendant ton temps de réaction (1 s)'
            '<span class="vd-f"></span> freinage</p></div>')


def _bande(marque):
    """Petit bout de route (140 × 44) avec un marquage : continue, discontinue, annonce, mixte, rabattement, selection,
    stop, cedez, passage, damier, jaune-discontinue, jaune-continue, zigzag, travaux."""
    w, h = 140, 44
    route = f'<rect class="sc-route" x="0" y="0" width="{w}" height="{h}" rx="3"/>'
    trottoir = f'<rect class="sc-trottoir" x="0" y="0" width="{w}" height="12"/>'
    blanc = "sc-ligne-continue"
    m = {
        "continue": f'<line class="{blanc}" x1="0" y1="22" x2="{w}" y2="22"/>',
        "discontinue": f'<line class="sc-axe-long" x1="0" y1="22" x2="{w}" y2="22"/>',
        "annonce": f'<line class="sc-axe-annonce" x1="0" y1="22" x2="{w}" y2="22"/>',
        "mixte": f'<line class="{blanc}" x1="0" y1="18" x2="{w}" y2="18"/><line class="sc-axe-long" x1="0" y1="26" x2="{w}" y2="26"/>',
        "rabattement": (f'<line class="sc-axe-annonce" x1="0" y1="22" x2="{w}" y2="22"/>'
                        + "".join(f'<path class="sc-fleche-sol" d="M{x} 9c9 0 15 2 20 6" fill="none"/><path class="sc-fleche-sol-pointe" d="M{x + 23} 17l-8 -1l4 -5z"/>'
                                  for x in (12, 58, 104))),
        "selection": ('<path class="sc-fleche-sol" d="M18 12h40" fill="none"/><path class="sc-fleche-sol-pointe" d="M64 12l-9 -5v10z"/>'
                      '<path class="sc-fleche-sol" d="M18 32h28c8 0 10 -4 10 -10" fill="none"/><path class="sc-fleche-sol-pointe" d="M56 15l-5 8h10z"/>'
                      f'<line class="sc-axe-long" x1="0" y1="22" x2="{w}" y2="22"/>'),
        "stop": f'<rect class="sc-marquage-plein" x="96" y="0" width="7" height="{h}"/><text class="sc-sol-texte" x="64" y="27" text-anchor="middle">STOP</text>',
        "cedez": ("".join(f'<rect class="sc-marquage-plein" x="96" y="{y}" width="7" height="6"/>' for y in range(1, h, 10))
                  + '<path class="sc-marquage-vide" d="M52 12l28 10l-28 10z"/>'),
        "passage": "".join(f'<rect class="sc-marquage-plein" x="{x}" y="4" width="9" height="36"/>' for x in range(20, 130, 18)),
        "damier": "".join(f'<rect class="sc-marquage-plein" x="{x}" y="{y}" width="8" height="8"/>'
                          for y in (6, 22) for x in range(30 + (0 if y == 6 else 8), 112, 16)),
        "jaune-discontinue": trottoir + f'<line class="sc-jaune sc-jaune-tirets" x1="0" y1="14" x2="{w}" y2="14"/>',
        "jaune-continue": trottoir + f'<line class="sc-jaune" x1="0" y1="14" x2="{w}" y2="14"/>',
        "zigzag": trottoir + '<path class="sc-jaune" fill="none" d="M4 15l12 10l12 -10l12 10l12 -10l12 10l12 -10l12 10l12 -10l12 10l12 -10"/>',
        "travaux": (f'<line class="sc-axe-long" x1="0" y1="22" x2="{w}" y2="22" opacity="0.35"/>'
                    f'<path class="sc-jaune" fill="none" d="M0 30h40c20 0 24 -14 46 -14h54"/>'),
    }
    return (f'<svg viewBox="0 0 {w} {h}" width="{w}" height="{h}" aria-hidden="true" focusable="false">'
            f'{route}{m.get(marque, m["continue"])}</svg>')


def _marquages(v, L):
    def verdict(i):
        if i.get("ok") is None:
            return ""
        ok = i["ok"]
        return (f'<em class="vm-verdict {"vm-oui" if ok else "vm-non"}"><span aria-hidden="true">{"✓" if ok else "✗"}</span> '
                f'{esc(i.get("verdict", "Tu peux la franchir" if ok else "Interdit de la franchir"))}</em>')
    return '<ul class="vis-marquages">' + "".join(
        f'<li>{_bande(i["marque"])}<div><strong>{esc(i["titre"])}</strong>'
        + (f'<span>{esc(i["texte"])}</span>' if i.get("texte") else "") + verdict(i) + "</div></li>" for i in v["items"]) + "</ul>"


def _agent(pose):
    """Agent de la circulation dessiné simplement (80 × 100) : leve, tendus, profil, lampe."""
    corps = '<circle cx="40" cy="16" r="9"/><path d="M40 25v38M40 63l-10 30M40 63l10 30"/><path d="M31 13h18" stroke-width="3"/>'
    bras = {
        "leve": '<path d="M40 33l14 -2l2 -24"/><path d="M40 33l-12 22"/>',
        "tendus": '<path d="M40 33h-32M40 33h32"/>',
        "profil": '<path d="M40 33h30"/><path d="M40 35l-6 20"/>',
        "lampe": ('<path d="M40 33l-12 22"/><path d="M40 33l18 14"/><circle class="sc-lampe" cx="61" cy="51" r="6"/>'
                  '<path d="M50 70c8 4 18 4 26 -2" stroke-dasharray="3 3"/>'),
    }
    return (f'<svg class="va-dessin" viewBox="0 0 80 100" width="80" height="100" aria-hidden="true" fill="none" stroke="currentColor" '
            f'stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">{corps}{bras.get(pose, bras["leve"])}</svg>')


def _agents(v, L):
    return '<ul class="vis-agents">' + "".join(
        f'<li class="{"va-oui" if i.get("ok") else "va-non"}">{_agent(i["pose"])}<div><strong>{esc(i["titre"])}</strong>'
        + (f'<span>{esc(i["texte"])}</span>' if i.get("texte") else "") + "</div></li>" for i in v["items"]) + "</ul>"


RENDUS = {"balises": _balises, "marquages": _marquages, "agents": _agents, "chiffres": _chiffres, "vitesses": _vitesses, "bareme": _bareme, "etapes": _etapes, "compare": _compare,
          "icones": _icones, "jauge": _jauge, "points": _points, "feux_tri": _feux_tri, "barres": _barres}


def rendre_visuel(v, L):
    """Un visuel sous une section de fiche (figure avec légende)."""
    titre = f'<p class="vis-titre">{esc(v["titre"])}</p>' if v.get("titre") else ""
    leg = f"<figcaption>{v['legende']}</figcaption>" if v.get("legende") else ""
    if v["type"] == "scene":
        s = v["scene"]
        anime = any(len(x.get("trajet") or []) > 1 or x.get("vers") for x in s.get("vehicules", []))
        bouton = ('<button type="button" class="btn btn-ghost sc-jouer" data-jouer hidden>▶ Voir comment ça se passe</button>'
                  if anime else "")
        return (f'<figure class="vis vis-scene" data-scene>{titre}<div class="sc-cadre">{rendre_scene(s, L)}</div>'
                f'{bouton}{leg}</figure>')
    return f'<figure class="vis vis-t-{esc(v["type"])}">{titre}{RENDUS[v["type"]](v, L)}{leg}</figure>'


def rendre_situation(s, L, n):
    """Mise en situation : un schéma, une question, des réponses ; la bonne réponse déclenche l'animation."""
    i = _id("sit")
    bonne = s.get("bonne", 0)
    # ordre des réponses mélangé, mais toujours le même d'une génération à l'autre (la bonne n'est pas toujours la 1re)
    ordre = sorted(range(len(s["choix"])), key=lambda k: hashlib.md5((s["question"] + "|" + str(k)).encode()).hexdigest())
    choix = "".join(f'<li><button type="button" class="sit-choix" data-rep="{k}"{" data-bon" if k == bonne else ""}>{esc(s["choix"][k])}</button></li>'
                    for k in ordre)
    return (f'<figure class="vis situation" data-scene data-situation aria-labelledby="{i}"><p class="sit-num">Situation {n}</p>'
            + (f'<div class="sc-cadre">{rendre_scene(s["scene"], L)}</div>' if s.get("scene") else "") +
            f'<figcaption><p class="sit-q" id="{i}">{esc(s["question"])}</p><ul class="sit-liste">{choix}</ul>'
            f'<details class="sit-rep"><summary>Voir la réponse</summary><p class="sit-verdict" aria-live="polite"></p>'
            f'<p><strong>{esc(s["choix"][bonne])}.</strong> {s["explication"]}</p>'
            '<button type="button" class="btn btn-ghost sc-jouer" data-jouer hidden>↺ Revoir l\'animation</button></details></figcaption></figure>')


def charger(chemin):
    try:
        with open(chemin, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}
