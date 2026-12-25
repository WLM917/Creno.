"""Chiffre les examens blancs payants du code avant de les mettre dans le dépôt (qui est public).

    python3 scripts/chiffrer_examens.py /chemin/vers/le/dossier/des/examens

Le dossier contient des fichiers examen-<n>.json EN CLAIR, gardés hors du dépôt (jamais dans creno/) :
  { "numero": 2, "titre": "Examen blanc n° 2",
    "questions": [ { "q": "...", "choix": ["...", "..."], "bonnes": [0], "explication": "...",
                     "fiche": "priorites" (facultatif), "img": "AB4" (facultatif, dessin de assets/panneaux/) } ] }

Pour chacun, le script vérifie les questions (mêmes règles que le robot), le chiffre avec la clé publique du
dépôt (data/code/prive/cle-publique.pem) dans data/code/prive/examen-<n>.cms, puis met à jour la liste publique
data/code/examens.json (numéro, titre, nombre de questions : rien d'autre), lue par build_site.py.
Pousser ensuite : le robot « Ranger les examens du code » déchiffre et range les questions dans Supabase.

La clé publique n'existe qu'après le premier passage du robot (il la crée et la publie) : faire git pull avant.
"""
import json
import pathlib
import re
import subprocess
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from ranger_examens import CERT, PRIVE, RACINE, valider  # noqa: E402

INDEX = RACINE / "data" / "code" / "examens.json"


def main(argv):
    if len(argv) != 2:
        print(__doc__)
        return 2
    source = pathlib.Path(argv[1]).resolve()
    if RACINE in source.parents or source == RACINE:
        print("Le dossier des examens en clair doit être HORS du dépôt (il est public).")
        return 2
    if not CERT.exists():
        print("Pas encore de clé publique : lance le robot « Ranger les examens du code », puis git pull.")
        return 2
    fichiers = sorted(source.glob("examen-*.json"), key=lambda p: int(re.sub(r"\D", "", p.stem) or 0))
    if not fichiers:
        print(f"Aucun fichier examen-<n>.json dans {source}.")
        return 2
    try:
        index = json.loads(INDEX.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        index = {}
    liste = {e["numero"]: e for e in index.get("examens", [])}
    ok = True
    for f in fichiers:
        ex, erreurs = valider(json.loads(f.read_text(encoding="utf-8")), f.name)
        if erreurs:
            ok = False
            print(f"❌ {f.name} :")
            for e in erreurs:
                print("   ", e)
            continue
        if str(ex["numero"]) != re.sub(r"\D", "", f.stem):
            ok = False
            print(f"❌ {f.name} : le numéro ({ex['numero']}) ne correspond pas au nom du fichier.")
            continue
        sortie = PRIVE / f"examen-{ex['numero']}.cms"
        r = subprocess.run(["openssl", "cms", "-encrypt", "-binary", "-aes-256-cbc", "-outform", "DER", "-out", str(sortie),
                            "-recip", str(CERT), "-keyopt", "rsa_padding_mode:oaep"],
                           input=json.dumps(ex, ensure_ascii=False).encode("utf-8"), capture_output=True)
        if r.returncode != 0:
            ok = False
            print(f"❌ {f.name} : openssl a échoué ({r.stderr.decode(errors='replace')[:200]})")
            continue
        liste[ex["numero"]] = {"numero": ex["numero"], "titre": ex["titre"], "nb": len(ex["questions"])}
        print(f"✅ Examen n° {ex['numero']} : {len(ex['questions'])} questions chiffrées dans {sortie.relative_to(RACINE)}")
    index = {"explication": "Liste PUBLIQUE des examens blancs payants (numéro, titre, nombre de questions). Les questions sont "
                            "chiffrées dans data/code/prive/ et rangées dans Supabase par le robot : jamais en clair ici.",
             "examens": [liste[k] for k in sorted(liste)]}
    INDEX.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
