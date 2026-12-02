#!/usr/bin/env python3
"""Trouve le site web des auto-écoles qui n'en ont pas encore, gratuitement (lancé par GitHub Actions).

Pour chaque auto-école sans site (fichier officiel, data/tarifs.json, data/sites_auto_ecoles.json) :
1. on fabrique les adresses probables à partir de son nom : « Auto École Voltaire » -> autoecole-voltaire.fr,
   autoecolevoltaire.com, voltaire-auto-ecole.fr... (et le domaine de son e-mail s'il n'est pas un gmail, orange...) ;
2. on garde celles qui existent (DNS) ;
3. on lit poliment la page d'accueil, puis 3 pages « contact / mentions légales / agence » au plus
   (robots.txt respecté, même robot CrenoBot que scripts/explorer_auto_ecoles.py) ;
4. le site n'est retenu QUE s'il montre la preuve que c'est bien cette auto-école :
   - son numéro d'agrément (E 25 075 0028 0), ou
   - son adresse : même numéro, même rue ET même code postal.
   Une page qui contient beaucoup d'adresses (annuaire, réseau) n'est retenue que par le numéro d'agrément.

Résultat : data/sites_trouves.json (agrément -> site, preuve, page où la preuve a été vue).
Les auto-écoles sans résultat sont notées (essais) et recherchées de nouveau après 120 jours.

Aucune clé, aucun service payant, seulement la bibliothèque standard de Python (3.12+). Usage :
    python3 scripts/deviner_sites.py --dep 91,75      # ou --dep tout (Île-de-France d'abord)
    python3 scripts/deviner_sites.py --dep tout --minutes 60
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import csv
import html
import io
import json
import os
import re
import socket
import sys
import time
import urllib.parse
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from explorer_auto_ecoles import (MOTS_VIDES, UA, Lecteur, adresse_cle, autorise, domaine_exclu, lire,  # noqa: E402
                                  memes_rues, norm, ressemblance, rue_norm, site_propre)

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SORTIE = DATA / "sites_trouves.json"
REVOIR_APRES_JOURS = 120
IDF = ["91", "75", "92", "93", "94", "77", "78", "95"]

MESSAGERIES = {"gmail.com", "gmail.fr", "hotmail.fr", "hotmail.com", "orange.fr", "wanadoo.fr", "yahoo.fr", "yahoo.com",
               "free.fr", "sfr.fr", "outlook.fr", "outlook.com", "laposte.net", "live.fr", "live.com", "icloud.com",
               "neuf.fr", "aol.com", "aol.fr", "bbox.fr", "gmx.fr", "gmx.com", "numericable.fr", "club-internet.fr",
               "me.com", "msn.com", "aliceadsl.fr", "cegetel.net", "noos.fr", "protonmail.com", "proton.me"}
FORMES = {"sarl", "sas", "eurl", "sasu", "sa", "scop", "ets", "sci", "snc"}
PREFIXES = (("auto", "moto", "ecole"), ("auto", "ecole"), ("autoecole",), ("auto", "ecoles"),
            ("ecole", "de", "conduite"), ("ecole", "conduite"), ("auto", "moto"), ("centre", "de", "formation"))
MOTS_CONDUITE = ("conduite", "permis", "driv", "auto", "formation", "route")
MOTS_TYPE_RUE = {"rue", "avenue", "boulevard", "place", "chemin", "allee", "route", "impasse", "quai", "square", "cours",
                 "faubourg", "residence", "centre", "commercial", "voie", "sentier", "passage", "rond", "point", "cite",
                 "grande", "petite", "villa", "hameau", "lieu", "dit", "zac", "za", "zi", "parc", "esplanade", "mail"}
RE_PAGE_ADRESSE = re.compile(r"contact|mention|legal|agence|acces|coordonn|trouver|propos|qui-sommes|plan|pratique|adresse", re.I)
RE_CP = re.compile(r"\b(?:0[1-9]|[1-8]\d|9[0-8])\d{3}\b")


# ---------------------------------------------------------------- adresses probables
def coeur(nom: str) -> tuple[list[str], list[str]]:
    """« Auto École du 10EME » -> (["du", "10eme"], ["10eme"]) : le nom sans « auto-école » ni forme juridique."""
    w = [m for m in norm(nom).split() if m not in FORMES]
    change = True
    while change:
        change = False
        for p in PREFIXES:
            if tuple(w[:len(p)]) == p and len(w) > len(p):
                w = w[len(p):]
                change = True
    for p in PREFIXES:  # « EAY Auto Moto École » -> « eay »
        if tuple(w[-len(p):]) == p and len(w) > len(p):
            w = w[:-len(p)]
            break
    complet = w
    utile = [m for m in w if m not in MOTS_VIDES and (len(m) > 1 or m.isdigit())]
    return complet, utile


def ville_slug(ville: str) -> list[str]:
    """« Paris 10e » -> ["paris"] ; « Sainte-Geneviève-des-Bois » -> ["sainte", "genevieve", "des", "bois"]."""
    w = norm(ville).split()
    if w and w[0] in ("paris", "lyon", "marseille"):
        return w[:1]
    return w


def domaines_probables(e: dict) -> list[str]:
    vus: list[str] = []

    tlds = ("fr", "com", "net") + (("paris",) if (e.get("cp") or "").startswith("75") else ())

    def ajouter(label: str):
        label = re.sub(r"-{2,}", "-", label).strip("-")
        if 4 <= len(label) <= 63 and re.fullmatch(r"[a-z0-9-]+", label):
            for tld in tlds:
                d = f"{label}.{tld}"
                if d not in vus:
                    vus.append(d)

    mail = (e.get("email") or "").strip().lower()
    if "@" in mail:
        d = mail.split("@")[-1]
        if d not in MESSAGERIES and "." in d and not domaine_exclu(d):
            vus.append(d)

    complet, utile = coeur(e.get("nom") or "")
    ville = ville_slug(e.get("ville") or "")
    coeurs = []
    for c in (utile, complet):
        if c and c not in coeurs:
            coeurs.append(c)
    for c in coeurs:
        for j in ("-", ""):
            x = j.join(c)
            ajouter(f"autoecole{j}{x}")
            ajouter(f"{x}{j}autoecole")
            if j:
                ajouter(f"auto-ecole-{x}")
                ajouter(f"{x}-auto-ecole")
            if len(c) >= 2 or any(k in x for k in MOTS_CONDUITE):
                ajouter(x)  # « Nation Formation » -> nationformation.fr ; jamais « voltaire.fr » tout seul
            if not any(k in x for k in ("conduite", "permis")):
                ajouter(f"{x}{j}conduite")
                ajouter(f"{x}{j}permis")
    if utile and ville and ville != utile[-len(ville):]:
        for j in ("-", ""):
            ajouter(f"autoecole{j}{j.join(utile)}{j}{j.join(ville)}")
            ajouter(f"{j.join(utile)}{j}{j.join(ville)}")
    # 2e série (30 novembre 2026) : autres formes courantes, essayées après les premières.
    arr = re.search(r"\b(\d{1,2})(?:e|er|eme)?\b", norm(e.get("ville") or "")) if (e.get("cp") or "").startswith(("75", "69013")) else None
    for c in coeurs:
        for j in ("-", ""):
            x = j.join(c)
            ajouter(f"ae{j}{x}")
            ajouter(f"automotoecole{j}{x}")
            ajouter(f"{x}{j}automotoecole")
            ajouter(f"ecole{j}de{j}conduite{j}{x}")
            ajouter(f"permis{j}{x}")
            if "formation" not in x:
                ajouter(f"{x}{j}formation")
            if j:
                ajouter(f"auto-moto-ecole-{x}")
                ajouter(f"{x}-auto-moto-ecole")
            if arr:
                n = arr.group(1)
                ajouter(f"{x}{j}paris{j}{n}")
                ajouter(f"{x}{j}paris{n}")
                ajouter(f"autoecole{j}{x}{j}paris{n}")
    if ville and len("".join(ville)) >= 4 and not arr:
        v = "-".join(ville)
        for j in ("-", ""):
            vj = v.replace("-", j)
            ajouter(f"autoecole{j}{vj}")
            ajouter(f"{vj}{j}conduite")
            ajouter(f"{vj}{j}permis")
            ajouter(f"{vj}{j}autoecole")
        ajouter(f"auto-ecole-{v}")
        ajouter(f"ecole-de-conduite-{v}")
    return vus


def existe(host: str) -> str | None:
    """Nom qui répond au DNS : le domaine, sinon www.domaine ; None si aucun."""
    for h in (host, "www." + host):
        try:
            socket.getaddrinfo(h, 443, proto=socket.IPPROTO_TCP)
            return h
        except (socket.gaierror, UnicodeError, OSError):
            continue
    return None


# ---------------------------------------------------------------- preuve
def agrement_vu(e: dict, texte: str) -> bool:
    num = e["id"].split("_")[0].upper()  # E2507500280 (les doublons du fichier ont « _75 » en plus)
    plat = re.sub(r"[\s.\-/ ]+", "", texte.upper())
    return num in plat or re.search(r"(?<!\d)" + re.escape(num[1:]) + r"(?!\d)", plat) is not None


def rue_utile(e: dict) -> tuple[str, list[str]]:
    """Numéro et mots distinctifs de la rue (sans « rue », « avenue », ni la ville collée à la fin)."""
    num, rue = adresse_cle(e.get("adresse"))
    mots_rue = rue.split()
    ville = set(norm(e.get("ville") or "").split())
    while mots_rue and mots_rue[-1] in ville | {"cedex"}:
        mots_rue.pop()
    return num, [m for m in mots_rue if m not in MOTS_TYPE_RUE and len(m) > 1]


def adresse_vue(e: dict, texte: str) -> bool:
    num, distinctifs = rue_utile(e)
    cp = (e.get("cp") or "").strip()
    if not num or not distinctifs or not re.fullmatch(r"\d{5}", cp):
        return False
    t = norm(texte)
    if cp not in t:
        return False
    num = num.lstrip("0") or "0"  # « 04, place Léon Blum » = « 4 place Léon Blum »
    colle = "".join(distinctifs)
    for m in re.finditer(rf"\b0*{num}\b(?:\s(?:bis|ter|b|t))?\s((?:\S+\s?){{1,9}})", t):
        suite = set(rue_norm(m.group(1)).split())
        # « rue La Fayette » = « rue Lafayette » : on compare aussi les mots collés.
        if all(d in suite for d in distinctifs) or colle in m.group(1).replace(" ", ""):
            return True
    return False


def preuve(e: dict, texte: str) -> str | None:
    if agrement_vu(e, texte):
        return "agrement"
    if adresse_vue(e, texte):
        if len(set(RE_CP.findall(texte))) > 8:
            return None  # annuaire ou page d'un réseau : l'adresse seule ne suffit pas
        return "adresse"
    return None


# ---------------------------------------------------------------- lecture
def lire_page(url: str) -> tuple[str, str, list[tuple[str, str]]]:
    """(adresse finale, texte à vérifier, liens). Lève une exception si la page est illisible ou interdite."""
    if not autorise(url):
        raise PermissionError("robots.txt")
    final, brut = lire(url, timeout=12, maxi=800_000)
    lecteur = Lecteur()
    try:
        lecteur.feed(brut)
    except Exception:
        pass
    # Le texte visible, plus le HTML brut (adresse ou agrément parfois seulement dans les données structurées).
    return final, lecteur.texte() + "\n" + html.unescape(brut), lecteur.liens


def essayer(e: dict, host: str) -> dict | None:
    for base in (f"https://{host}/", f"http://{host}/"):
        try:
            final, texte, liens = lire_page(base)
            break
        except PermissionError:
            return None
        except Exception:
            continue
    else:
        return None
    h_final = (urllib.parse.urlsplit(final).hostname or "").lower()
    if not h_final or domaine_exclu(h_final):
        return None
    p = preuve(e, texte)
    if p:
        return {"site": final, "preuve": p, "page": final}
    # Pages où l'adresse et l'agrément sont souvent écrits : contact, mentions légales, agence...
    vues = {final}
    pages = []
    for href, txt in liens:
        try:
            u = urllib.parse.urljoin(final, (href or "").strip())
        except ValueError:
            continue
        s = urllib.parse.urlsplit(u)
        if s.scheme not in ("http", "https") or (s.hostname or "").lower().removeprefix("www.") != h_final.removeprefix("www."):
            continue
        u = urllib.parse.urlunsplit((s.scheme, s.netloc, s.path or "/", s.query, ""))
        if u in vues or not (RE_PAGE_ADRESSE.search(s.path) or RE_PAGE_ADRESSE.search(norm(txt).replace(" ", "-"))):
            continue
        vues.add(u)
        pages.append(u)
    for u in pages[:3]:
        try:
            _, texte2, _ = lire_page(u)
        except Exception:
            continue
        p = preuve(e, texte2)
        if p:
            return {"site": final, "preuve": p, "page": u}
    return None


def chercher_une(e: dict) -> dict | None:
    for d in domaines_probables(e):
        host = existe(d)
        if not host:
            continue
        r = essayer(e, host)
        if r:
            return r
    return None


# ---------------------------------------------------------------- acceslibre (données publiques)
ACCESLIBRE = "https://www.data.gouv.fr/api/1/datasets/60a528e8b656ce01b4c0c0a6/"


def acceslibre(d: dict) -> dict:
    """Sites web déclarés dans acceslibre (base publique des établissements recevant du public, data.gouv.fr,
    Licence Ouverte 2.0). Une auto-école officielle reçoit le site seulement si acceslibre la place au MÊME
    numéro, dans la MÊME rue et le MÊME code postal (et qu'une seule auto-école officielle est à cette adresse),
    ou si le nom est presque le même dans le même code postal."""
    officielles: dict[str, list[dict]] = {}
    avec_site = deja_un_site() | set(d["ecoles"])
    fermees = set((json.loads((DATA / "fermees.json").read_text(encoding="utf-8")).get("ecoles") or {})
                  if (DATA / "fermees.json").exists() else ())
    for f in sorted((DATA / "departements").glob("*.json")):
        for e in json.loads(f.read_text(encoding="utf-8")).get("ecoles") or []:
            if e["id"] in fermees or re.search(r"_\w+$", e["id"]):
                continue  # doublons « _75 » : l'auto-école est rangée ailleurs
            officielles.setdefault((e.get("cp") or "").strip(), []).append(e)
    _, texte = lire(ACCESLIBRE, timeout=60)
    ressources = [r for r in json.loads(texte).get("resources") or [] if (r.get("format") or "").lower() == "csv"]
    ressources.sort(key=lambda r: r.get("filesize") or 0)
    stats = {"lignes": 0, "auto_ecoles": 0, "avec_site": 0, "reliees": 0, "nouveaux": 0}
    for r in ressources:
        req = urllib.request.Request(r["url"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=120) as rep:
            lecteur = csv.reader(io.TextIOWrapper(rep, encoding="utf-8", errors="replace", newline=""))
            entete = [h.strip().lower() for h in next(lecteur)]
            print("acceslibre :", r.get("title"), "colonnes :", ", ".join(entete[:25]), flush=True)
            col = {k: entete.index(k) for k in ("name", "postal_code", "commune", "numero", "voie", "activite",
                                                 "site_internet", "contact_url", "web_url") if k in entete}
            if "site_internet" not in col or "postal_code" not in col:
                continue  # l'autre fichier n'a pas ces colonnes
            for ligne in lecteur:
                stats["lignes"] += 1
                val = lambda k: (ligne[col[k]] if k in col and col[k] < len(ligne) else "").strip()
                activite, nom = norm(val("activite")), val("name")
                if not ("auto ecole" in activite or "conduite" in activite
                        or re.search(r"\bauto ?(moto )?ecole|ecole de conduite", norm(nom))):
                    continue
                stats["auto_ecoles"] += 1
                site = site_propre(val("site_internet"))
                contact = val("contact_url")
                if not site and contact.lower().startswith(("http", "www.")):
                    site = site_propre(contact)  # parfois le site est seulement dans « contact »
                if not site or "acceslibre" in site:
                    continue
                stats["avec_site"] += 1
                cp = val("postal_code").zfill(5)
                num = re.sub(r"\D.*$", "", val("numero")).lstrip("0")
                rue = rue_norm(val("voie"))
                choix = []
                for e in officielles.get(cp, []):
                    n2, r2 = adresse_cle(e.get("adresse"))
                    if num and n2.lstrip("0") == num and memes_rues(rue, r2):
                        choix.append(e)
                if len(choix) > 1:  # plusieurs auto-écoles officielles à cette adresse : le nom départage
                    choix = [e for e in choix if ressemblance(nom, e["nom"]) >= 0.5]
                if len(choix) != 1:
                    proches = [e for e in officielles.get(cp, []) if ressemblance(nom, e["nom"]) >= 0.8]
                    choix = proches if len(proches) == 1 else []
                if not choix:
                    continue
                stats["reliees"] += 1
                e = choix[0]
                if e["id"] in avec_site:
                    continue
                d["ecoles"][e["id"]] = {"site": site, "preuve": "acceslibre", "page": val("web_url") or "https://acceslibre.beta.gouv.fr/",
                                        "date": date.today().isoformat()}
                d["essais"].pop(e["id"], None)
                avec_site.add(e["id"])
                stats["nouveaux"] += 1
        break
    print(f"acceslibre : {stats}", flush=True)
    return stats


# ---------------------------------------------------------------- données
def charger() -> dict:
    if SORTIE.exists():
        d = json.loads(SORTIE.read_text(encoding="utf-8"))
    else:
        d = {}
    d.setdefault("meta", {})
    d.setdefault("ecoles", {})
    d.setdefault("essais", {})
    return d


def enregistrer(d: dict) -> None:
    d["meta"] = {
        "description": "Sites web trouvés par scripts/deviner_sites.py : adresse probable tirée du nom, puis preuve "
                       "sur le site (numéro d'agrément, ou même numéro + même rue + même code postal). "
                       "essais : auto-écoles sans résultat (date), recherchées de nouveau après 120 jours.",
        "mis_a_jour": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "nb": len(d["ecoles"]),
    }
    d["ecoles"] = dict(sorted(d["ecoles"].items()))
    d["essais"] = dict(sorted(d["essais"].items()))
    SORTIE.write_text(json.dumps(d, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def deja_un_site() -> set[str]:
    ids = set()
    for nom in ("tarifs.json", "sites_auto_ecoles.json"):
        f = DATA / nom
        if f.exists():
            for k, v in (json.loads(f.read_text(encoding="utf-8")).get("ecoles") or {}).items():
                if (v or {}).get("site"):
                    ids.add(k)
    return ids


def a_chercher(codes: list[str], d: dict, reessayer: bool, reessayer_avant: str = "") -> list[dict]:
    fermees = {}
    if (DATA / "fermees.json").exists():
        fermees = json.loads((DATA / "fermees.json").read_text(encoding="utf-8")).get("ecoles") or {}
    avec_site = deja_un_site()
    aujourd_hui = date.today()
    liste = []
    for code in codes:
        f = DATA / "departements" / f"{code}.json"
        if not f.exists():
            print(f"::warning::Département {code} inconnu.")
            continue
        for e in json.loads(f.read_text(encoding="utf-8")).get("ecoles") or []:
            eid = e["id"]
            if "_" in eid:
                continue  # doublon d'une auto-école en ligne : son site est celui de l'original
            if eid in fermees or e.get("site") or eid in avec_site or eid in d["ecoles"]:
                continue
            essai = d["essais"].get(eid)
            if essai and reessayer_avant and essai < reessayer_avant:
                pass  # essayée avant cette date (avec moins de formes d'adresses) : on recommence
            elif essai and not reessayer and (aujourd_hui - date.fromisoformat(essai)).days < REVOIR_APRES_JOURS:
                continue
            e["dep"] = code
            liste.append(e)
    return liste


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dep", default=",".join(IDF), help="départements séparés par des virgules, ou « tout »")
    ap.add_argument("--minutes", type=float, default=float(os.environ.get("MINUTES_MAX") or 60))
    ap.add_argument("--reessayer", action="store_true", help="chercher aussi les auto-écoles déjà essayées")
    ap.add_argument("--reessayer-avant", default="", help="AAAA-MM-JJ : chercher de nouveau celles essayées avant cette date")
    ap.add_argument("--acceslibre", action="store_true", help="d'abord les sites déclarés dans acceslibre (data.gouv.fr)")
    args = ap.parse_args()
    stats_al = None
    if args.acceslibre:
        d0 = charger()
        try:
            stats_al = acceslibre(d0)
            enregistrer(d0)
        except Exception as err:  # la suite (adresses devinées) se fait quand même
            print(f"::warning::acceslibre indisponible : {err}")

    if args.dep.strip() in ("tout", "hors-idf"):
        deps = json.loads((DATA / "index.json").read_text(encoding="utf-8"))["departements"]
        codes = ([] if args.dep.strip() == "hors-idf" else IDF) + [x["code"] for x in sorted(deps, key=lambda x: -x["nb"]) if x["code"] not in IDF]
    else:
        codes = [x.strip() for x in args.dep.split(",") if x.strip()]

    d = charger()
    liste = a_chercher(codes, d, args.reessayer, args.reessayer_avant)
    print(f"{len(liste)} auto-écoles sans site à chercher ({', '.join(codes[:10])}{'…' if len(codes) > 10 else ''}).", flush=True)
    fin = time.monotonic() + args.minutes * 60
    trouves, faits, par_dep, preuves = 0, 0, {}, {"agrement": 0, "adresse": 0}
    aujourd_hui = date.today().isoformat()
    with cf.ThreadPoolExecutor(max_workers=24) as pool:
        en_cours = {}
        it = iter(liste)

        def lancer():
            if time.monotonic() > fin:
                return
            e = next(it, None)
            if e is not None:
                en_cours[pool.submit(chercher_une, e)] = e

        for _ in range(48):
            lancer()
        while en_cours:
            termine, _ = cf.wait(list(en_cours), return_when=cf.FIRST_COMPLETED)
            for fut in termine:
                e = en_cours.pop(fut)
                faits += 1
                try:
                    r = fut.result()
                except Exception:
                    r = None
                if r:
                    r["date"] = aujourd_hui
                    d["ecoles"][e["id"]] = r
                    d["essais"].pop(e["id"], None)
                    trouves += 1
                    preuves[r["preuve"]] += 1
                    par_dep[e["dep"]] = par_dep.get(e["dep"], 0) + 1
                else:
                    d["essais"][e["id"]] = aujourd_hui
                if faits % 100 == 0:
                    print(f"{faits} cherchées, {trouves} sites trouvés…", flush=True)
                    enregistrer(d)
                lancer()
    enregistrer(d)
    reste = len(liste) - faits
    print(f"Fini : {faits} cherchées, {trouves} sites trouvés ({preuves['agrement']} par l'agrément, "
          f"{preuves['adresse']} par l'adresse). Reste {reste}. Total dans le fichier : {len(d['ecoles'])}.")
    resume = os.environ.get("GITHUB_STEP_SUMMARY")
    if resume:
        lignes = ["## Sites des auto-écoles devinés puis vérifiés", ""]
        if stats_al:
            lignes += [f"- acceslibre (data.gouv.fr) : **{stats_al['nouveaux']}** nouveaux sites "
                       f"({stats_al['avec_site']} auto-écoles avec un site dans acceslibre, {stats_al['reliees']} reliées à une auto-école officielle)"]
        lignes += [
                  f"- Auto-écoles cherchées : **{faits}** sur {len(liste)} sans site" + (f" (reste {reste} pour le prochain lancement)" if reste else ""),
                  f"- Sites trouvés et vérifiés : **{trouves}** ({preuves['agrement']} par le numéro d'agrément, "
                  f"{preuves['adresse']} par l'adresse : même numéro, même rue, même code postal)",
                  f"- Total des sites trouvés par ce robot : **{len(d['ecoles'])}**"]
        if par_dep:
            lignes += ["", "Par département : " + ", ".join(f"{k} : {v}" for k, v in sorted(par_dep.items(), key=lambda x: -x[1]))]
        with open(resume, "a", encoding="utf-8") as f:
            f.write("\n".join(lignes) + "\n")


if __name__ == "__main__":
    main()
