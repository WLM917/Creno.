#!/usr/bin/env python3
"""Trouve la fiche Google Maps exacte de chaque auto-école (Places API (New), Text Search).

Ce qu'on garde : SEULEMENT l'identifiant Google de la fiche (place_id), dans data/google_places.json.
Les conditions de Google interdisent de stocker le reste (site, téléphone, horaires...) ; le place_id,
lui, peut être gardé sans limite. build_site.py s'en sert pour que « Téléphone et itinéraire » ouvre
directement la bonne fiche Google Maps, où l'élève trouve le site, le téléphone et les horaires.

Prix (novembre 2026) : on demande les champs id, displayName, formattedAddress, businessStatus, types
= SKU « Text Search Pro », 5 000 demandes gratuites par mois. Le script ne dépasse jamais
MAX_PAR_MOIS (4 900) par mois civil, ni MAX_PAR_PASSAGE (950) par lancement : 0 €.

Lancement (GitHub Actions, workflow google-places.yml) :
  GOOGLE_PLACES_KEY=... python3 scripts/google_places.py --dep 91 --limite 10
La clé ne doit JAMAIS être dans le dépôt ni dans une conversation : secret GitHub GOOGLE_PLACES_KEY.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from explorer_auto_ecoles import adresse_cle, memes_rues, norm, ressemblance  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SORTIE = DATA / "google_places.json"
URL = "https://places.googleapis.com/v1/places:searchText"
CHAMPS = "places.id,places.displayName,places.formattedAddress,places.businessStatus,places.types"
MAX_PAR_PASSAGE = 950
MAX_PAR_MOIS = 4_900   # gratuit jusqu'à 5 000 par mois (SKU Text Search Pro) : on garde une marge
REVOIR_APRES_JOURS = 180  # une auto-école « non trouvée » est recherchée de nouveau après 6 mois


def charger() -> dict:
    if SORTIE.exists():
        return json.loads(SORTIE.read_text(encoding="utf-8"))
    return {"meta": {}, "ecoles": {}, "non_trouvees": {}}


def enregistrer(d: dict) -> None:
    d["meta"].update({
        "description": "Identifiant Google Maps (place_id) de chaque auto-école, par numéro d'agrément. "
                       "Seul contenu Google qu'on a le droit de garder (conditions Google Maps Platform). "
                       "Généré par scripts/google_places.py, ne pas modifier à la main.",
        "nb": len(d["ecoles"]),
    })
    d["ecoles"] = dict(sorted(d["ecoles"].items()))
    d["non_trouvees"] = dict(sorted(d["non_trouvees"].items()))
    SORTIE.write_text(json.dumps(d, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def officiel(deps: list[str]) -> list[dict]:
    fermees = {}
    if (DATA / "fermees.json").exists():
        fermees = json.loads((DATA / "fermees.json").read_text(encoding="utf-8")).get("ecoles") or {}
    ecoles = []
    for code in deps:
        f = DATA / "departements" / f"{code}.json"
        if not f.exists():
            print(f"::warning::Département {code} inconnu (pas de data/departements/{code}.json).")
            continue
        d = json.loads(f.read_text(encoding="utf-8"))
        # Les auto-écoles classées d'abord (par taux de réussite), puis les autres.
        liste = sorted(d.get("ecoles") or [], key=lambda e: -(e.get("taux") or -1))
        # Les doublons « _33 » (auto-écoles en ligne recopiées dans chaque département) ont la même fiche que l'original :
        # build_site.py reprend celle de l'agrément sans suffixe, donc aucune demande pour eux.
        ecoles += [e for e in liste if e["id"] not in fermees and "_" not in e["id"]]
    return ecoles


def chercher(cle: str, e: dict) -> list[dict]:
    texte = f'auto-école {e["nom"]}, {e.get("adresse") or ""}, {e.get("cp") or ""} {e.get("ville") or ""}'
    corps = json.dumps({"textQuery": texte, "languageCode": "fr", "regionCode": "FR", "pageSize": 5}).encode()
    req = urllib.request.Request(URL, data=corps, method="POST", headers={
        "Content-Type": "application/json", "X-Goog-Api-Key": cle, "X-Goog-FieldMask": CHAMPS})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode()).get("places") or []


RAISONS: dict[str, int] = {}
STATS: dict[str, int] = {}
# Google ne renvoie pas de type « auto-école » (aucun des 554 cas « même numéro » du 30 novembre) :
# on reconnaît une auto-école à son nom sur Google.
NOM_AUTO_ECOLE = re.compile(r"\b(auto ?ecoles?|auto ?moto|ecole de conduite|conduite|permis|driving|drive|cer|ecf|stych)\b")


DERNIERE = {"raison": ""}


def refus(raison: str) -> None:
    RAISONS[raison] = RAISONS.get(raison, 0) + 1
    DERNIERE["raison"] = raison


def choisir(e: dict, places: list[dict]) -> dict | None:
    """La bonne fiche, ou None. Mieux vaut aucun lien qu'un lien vers une autre auto-école."""
    if not places:
        refus("aucun résultat")
        return None
    num_e, rue_e = adresse_cle(e.get("adresse"))
    cp = e.get("cp") or ""
    meilleur, note_max = None, 0.0
    for p in places:
        nom = (p.get("displayName") or {}).get("text") or ""
        adr = p.get("formattedAddress") or ""
        types = p.get("types") or []
        nom_ok = ressemblance(nom, e["nom"])
        # Même numéro et même rue que l'adresse officielle ?
        num_p, rue_p = adresse_cle(adr.split(",")[0])
        ville = norm(e.get("ville"))
        meme_lieu = (bool(cp) and cp in adr) or (bool(ville) and ville in norm(adr))
        # Même numéro, même rue ET même ville : « 12 avenue du Général Leclerc » existe dans beaucoup de villes.
        meme_adresse = bool(num_e) and num_p == num_e and memes_rues(rue_p, rue_e) and meme_lieu
        ecole = "driving_school" in types or bool(NOM_AUTO_ECOLE.search(norm(nom)))
        rue_proche = bool(num_e) and num_p == num_e and SequenceMatcher(None, rue_p, rue_e).ratio() >= 0.75
        if meme_adresse and (nom_ok >= 0.5 or ecole):
            note = 1.0 + nom_ok
        elif rue_proche and ecole and bool(cp) and cp in adr:  # « Av. du Gal Leclerc » / « avenue Leclerc »…
            note = 0.9 + nom_ok
        elif nom_ok >= 0.8 and meme_lieu and ecole:
            note = nom_ok
        else:
            continue
        if note > note_max:
            meilleur, note_max = p, note
    if meilleur is None:
        if not num_e:
            refus("adresse officielle sans numéro, nom trop différent")
        elif any(adresse_cle((p.get("formattedAddress") or "").split(",")[0])[0] == num_e for p in places):
            refus("même numéro, mais rue ou nom différents")
            # Statistiques pour régler la règle plus tard (des nombres seulement, aucun contenu Google gardé).
            for p in places:
                num_p, rue_p = adresse_cle((p.get("formattedAddress") or "").split(",")[0])
                if num_p != num_e:
                    continue
                r = SequenceMatcher(None, rue_p, rue_e).ratio()
                cle = (f"rue {'>=0.8' if r >= 0.8 else '0.6-0.8' if r >= 0.6 else '<0.6'}"
                       f", {'auto-école' if 'driving_school' in (p.get('types') or []) or NOM_AUTO_ECOLE.search(norm((p.get('displayName') or {}).get('text'))) else 'autre commerce'}"
                       f", nom {'>=0.5' if ressemblance((p.get('displayName') or {}).get('text'), e['nom']) >= 0.5 else '<0.5'}"
                       f", {'même CP' if cp and cp in (p.get('formattedAddress') or '') else 'autre CP'}")
                STATS[cle] = STATS.get(cle, 0) + 1
        else:
            refus("autre adresse (déménagement ?)")
    return meilleur


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dep", default="91", help="départements séparés par des virgules (ex. 91,75), ou « tout »")
    ap.add_argument("--limite", type=int, default=10)
    ap.add_argument("--reessayer", default="", help="« tout » : rechercher aussi les auto-écoles déjà non trouvées ; « meme » : seulement celles "
                    "refusées pour « même numéro » ou sans raison notée")
    args = ap.parse_args()
    cle = os.environ.get("GOOGLE_PLACES_KEY", "").strip()
    if not cle:
        raise SystemExit("Il manque le secret GitHub GOOGLE_PLACES_KEY (Settings > Secrets and variables > Actions).")

    d = charger()
    d.setdefault("meta", {}).setdefault("demandes_par_mois", {})
    d.setdefault("ecoles", {})
    d.setdefault("non_trouvees", {})
    # Google compte les mois à l'heure de la Californie : on fait pareil pour ne jamais déborder sur un mois.
    try:
        from zoneinfo import ZoneInfo
        mois = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m")
    except Exception:
        mois = (datetime.now(timezone.utc) - timedelta(hours=8)).strftime("%Y-%m")
    deja = d["meta"]["demandes_par_mois"].get(mois, 0)
    budget = min(max(0, args.limite), MAX_PAR_PASSAGE, MAX_PAR_MOIS - deja)
    if budget <= 0:
        print(f"Limite du mois atteinte ({deja} demandes en {mois}) : rien à faire avant le mois prochain, 0 € dépensé.")
        return

    aujourd_hui = date.today()
    a_faire = []
    if args.dep.strip() == "tout":  # Île-de-France d'abord, puis les départements qui ont le plus d'auto-écoles
        idf = ["91", "75", "92", "93", "94", "77", "78", "95"]
        deps = json.loads((DATA / "index.json").read_text(encoding="utf-8"))["departements"]
        codes = idf + [x["code"] for x in sorted(deps, key=lambda x: -x["nb"]) if x["code"] not in idf]
    else:
        codes = [x.strip() for x in args.dep.split(",") if x.strip()]
    for e in officiel(codes):
        if e["id"] in d["ecoles"]:
            continue
        nt = d["non_trouvees"].get(e["id"])
        quand = nt.get("date") if isinstance(nt, dict) else nt
        raison = nt.get("raison", "") if isinstance(nt, dict) else ""
        encore = args.reessayer == "tout" or (args.reessayer == "meme" and (not raison or raison.startswith("même numéro")))
        if quand and not encore and (aujourd_hui - date.fromisoformat(quand)).days < REVOIR_APRES_JOURS:
            continue
        a_faire.append(e)
    a_faire = a_faire[:budget]
    print(f"{len(a_faire)} auto-écoles à chercher (déjà {deja} demandes ce mois-ci, plafond {MAX_PAR_MOIS}).")
    if not a_faire:
        print("Rien à chercher : ces départements ont déjà tous été cherchés. 0 demande.")
        return

    trouvees, non, a_verifier, faites = 0, 0, [], 0
    for e in a_faire:
        try:
            places = chercher(cle, e)
        except urllib.error.HTTPError as err:
            detail = err.read().decode(errors="replace")[:300]
            print(f"::error::Google a refusé la demande ({err.code}) : {detail}")
            break  # clé fausse, API pas activée, quota... : on s'arrête tout de suite
        except Exception as err:  # réseau : on passe à la suivante
            print(f"{e['id']} : {err}")
            faites += 1
            continue
        faites += 1
        p = choisir(e, places)
        if p:
            d["ecoles"][e["id"]] = {"place_id": p["id"], "verifie": aujourd_hui.isoformat()}
            d["non_trouvees"].pop(e["id"], None)
            trouvees += 1
            if p.get("businessStatus") == "CLOSED_PERMANENTLY":
                a_verifier.append(e)
        else:
            d["non_trouvees"][e["id"]] = {"date": aujourd_hui.isoformat(), "raison": DERNIERE["raison"]}
            non += 1
        time.sleep(0.15)

    d["meta"]["demandes_par_mois"][mois] = deja + faites
    d["meta"]["mis_a_jour"] = aujourd_hui.isoformat()
    enregistrer(d)

    lignes = [f"### Fiches Google Maps", "",
              f"- Demandes ce passage : **{faites}** (ce mois-ci : {deja + faites} sur {MAX_PAR_MOIS} gratuites)",
              f"- Bonne fiche trouvée : **{trouvees}** · pas trouvée (ou pas sûre) : {non}",
              f"- Total des auto-écoles avec leur fiche exacte : **{len(d['ecoles'])}**"]
    if RAISONS:
        lignes.append("- Pas retenues : " + " · ".join(f"{r} : {n}" for r, n in sorted(RAISONS.items(), key=lambda x: -x[1])))
    if STATS:
        lignes.append("- Détail « même numéro » : " + " · ".join(f"{k} : {n}" for k, n in sorted(STATS.items(), key=lambda x: -x[1])))
    if a_verifier:
        lignes += ["", "**Peut-être fermées : à vérifier à la main sur Google Maps** (rien n'est retiré tout seul) :"]
        for e in a_verifier:
            q = urllib.parse.quote(f'{e["nom"]}, {e.get("adresse") or ""}, {e.get("cp") or ""} {e.get("ville") or ""}')
            pid = urllib.parse.quote(d["ecoles"][e["id"]]["place_id"])
            lignes.append(f'- {e["nom"]} ({e.get("ville")}, {e["id"]}) : '
                          f'https://www.google.com/maps/search/?api=1&query={q}&query_place_id={pid}')
    texte = "\n".join(lignes)
    print(texte)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(texte + "\n")


if __name__ == "__main__":
    main()
