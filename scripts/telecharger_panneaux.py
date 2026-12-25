#!/usr/bin/env python3
"""Télécharge les dessins des panneaux de data/code/panneaux.json depuis Wikimedia Commons.

Garde SEULEMENT les licences libres qui permettent la réutilisation (domaine public, CC0, CC BY, CC BY-SA),
lues dans l'API de Commons, nettoie le SVG (aucun script, aucun lien externe) et l'enregistre dans
assets/panneaux/<code>.svg. Auteur, licence et lien sont notés dans data/panneaux_credits.json et AFFICHÉS
sur la page Panneaux (obligatoire pour CC BY et CC BY-SA ; les fichiers nettoyés restent sous la même licence).

Lancé par le workflow « Télécharger les panneaux » (GitHub Actions) : le bac à sable de Claude
n'a pas accès à Wikimedia. Sans clé, gratuit.
"""
import json
import re
import sys
import time
import urllib.parse
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LISTE = ROOT / "data" / "code" / "panneaux.json"
DOSSIER = ROOT / "assets" / "panneaux"
CREDITS = ROOT / "data" / "panneaux_credits.json"
API = "https://commons.wikimedia.org/w/api.php"
UA = "CrenoBot/1.0 (https://www.xn--crnopermis-c7a.fr ; panneaux du code de la route, domaine public)"
LICENCES_OK = ("public domain", "cc0", "pd", "cc by", "cc-by")
ALIAS = {"A9b": ["A9b", "A9"]}


def ouvrir(url):
    """GET poli : en cas de « trop de demandes » (429), attend puis réessaie (3 fois au plus)."""
    for essai in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or essai == 3:
                raise
            time.sleep(30 * (essai + 1))


def api(**params):
    params.update({"format": "json", "formatversion": "2"})
    return json.loads(ouvrir(API + "?" + urllib.parse.urlencode(params)).decode("utf-8"))


def trouver(code):
    """Nom exact « France road sign <code>.svg », sinon le premier fichier « France road sign <code> (...).svg »."""
    exact = f"France road sign {code}.svg"
    res = api(action="query", list="allimages", aiprefix=f"France road sign {code}", ailimit="20")
    noms = [i["name"].replace("_", " ") for i in res.get("query", {}).get("allimages", [])]
    if exact in noms:
        return exact
    for n in noms:
        reste = n[len(f"France road sign {code}"):]
        if n.lower().endswith(".svg") and (reste.startswith(" (") or reste.startswith(" - ")):
            return n
    return None


def infos(nom):
    res = api(action="query", titles="File:" + nom, prop="imageinfo", iiprop="url|extmetadata")
    pages = res.get("query", {}).get("pages", [])
    if not pages or "imageinfo" not in pages[0]:
        return None
    ii = pages[0]["imageinfo"][0]
    meta = ii.get("extmetadata", {})
    val = lambda k: re.sub(r"<[^>]+>", "", (meta.get(k) or {}).get("value", "")).strip()
    return {"url": ii["url"], "page": ii.get("descriptionurl", ""), "licence": val("LicenseShortName"),
            "licence_url": (meta.get("LicenseUrl") or {}).get("value", ""), "auteur": val("Artist")[:120]}


def nettoyer(svg_bytes):
    """Enlève scripts, foreignObject, attributs on*, liens externes ou javascript: (le SVG est servi par Créno)."""
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    racine = ET.fromstring(svg_bytes)
    for parent in list(racine.iter()):
        for enfant in list(parent):
            tag = enfant.tag.split("}")[-1].lower()
            if tag in ("script", "foreignobject", "metadata"):
                parent.remove(enfant)
    for el in racine.iter():
        for att in list(el.attrib):
            nom = att.split("}")[-1].lower()
            v = el.attrib[att].strip().lower()
            if nom.startswith("on"):
                del el.attrib[att]
            elif nom == "href" and not v.startswith("#") and not v.startswith("data:image/"):
                del el.attrib[att]
    return ET.tostring(racine, encoding="unicode")


def main():
    data = json.loads(LISTE.read_text(encoding="utf-8"))
    DOSSIER.mkdir(parents=True, exist_ok=True)
    credits = json.loads(CREDITS.read_text(encoding="utf-8")) if CREDITS.exists() else {}
    refuses, absents, ok = [], [], 0
    for p in data["panneaux"]:
        code = p["code"]
        cible = DOSSIER / f"{code}.svg"
        if cible.exists() and code in credits:
            ok += 1
            continue
        try:
            nom = None
            for c in ALIAS.get(code, [code]):
                nom = trouver(c)
                if nom:
                    break
            if not nom:
                absents.append(code)
                continue
            inf = infos(nom)
            if not inf:
                absents.append(code)
                continue
            lic = inf["licence"].lower()
            if not any(x in lic for x in LICENCES_OK) or "nc" in re.split(r"[\s-]+", lic) or "nd" in re.split(r"[\s-]+", lic):
                refuses.append(f"{code} ({inf['licence']})")
                continue
            propre = nettoyer(ouvrir(inf["url"]))
            cible.write_text(propre, encoding="utf-8")
            credits[code] = {"fichier": nom, "licence": inf["licence"], "licence_url": inf["licence_url"],
                             "auteur": inf["auteur"], "page": inf["page"]}
            ok += 1
        except Exception as e:  # un panneau en erreur n'arrête pas les autres
            absents.append(f"{code} (erreur : {e})")
        time.sleep(1.5)
    CREDITS.write_text(json.dumps(credits, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    resume = [f"## Panneaux : {ok} dessins sur {len(data['panneaux'])}",
              f"Refusés (licence non libre) : {', '.join(refuses) or 'aucun'}",
              f"Introuvables : {', '.join(absents) or 'aucun'}"]
    print("\n".join(resume))
    summary = Path(__import__("os").environ.get("GITHUB_STEP_SUMMARY", "/dev/null"))
    with open(summary, "a", encoding="utf-8") as f:
        f.write("\n\n".join(resume) + "\n")


if __name__ == "__main__":
    sys.exit(main())
