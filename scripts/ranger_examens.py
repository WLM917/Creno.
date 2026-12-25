"""Range les examens blancs payants du code dans Supabase (lancé par .github/workflows/examens-code.yml).

Les questions des examens payants ne sont jamais dans le dépôt en clair (il est public) : elles y sont chiffrées,
un fichier par examen, data/code/prive/examen-<n>.cms (format CMS d'OpenSSL, clé RSA de 4096 bits + AES-256).

  - La clé publique est dans le dépôt (data/code/prive/cle-publique.pem) : n'importe qui peut chiffrer un nouvel
    examen avec (scripts/chiffrer_examens.py), personne ne peut le relire.
  - La clé privée est seulement dans Supabase (table cles_privees, lue avec la clé service_role). Au premier
    passage, ce script la crée lui-même et écrit la clé publique dans le dépôt (le workflow la publie).
  - Chaque examen est déchiffré, vérifié puis rangé dans la table examens_code, que seule la fonction compte lit
    (pour un compte qui a payé). Rien n'est jamais affiché : ni la clé, ni les questions.

Variables d'environnement : SUPABASE_URL, SUPABASE_SERVICE_KEY. Sans elles, le script ne fait rien.
"""
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from datetime import datetime, timezone

RACINE = pathlib.Path(__file__).resolve().parent.parent
PRIVE = RACINE / "data" / "code" / "prive"
CERT = PRIVE / "cle-publique.pem"
NOM_CLE = "examens"


# ---------------------------------------------------------------- vérification d'un examen (partagée avec chiffrer_examens.py)
def fiches_connues():
    try:
        # « panneaux » : la page des panneaux (code/fiches/panneaux/), qui fait partie des fiches.
        return {f["slug"] for f in json.loads((RACINE / "data/code/fiches.json").read_text(encoding="utf-8"))["fiches"]} | {"panneaux"}
    except (OSError, ValueError, KeyError):
        return set()


def valider(ex, source="examen"):
    """Renvoie (examen nettoyé, liste d'erreurs). Un examen avec une erreur n'est pas rangé."""
    erreurs = []
    if not isinstance(ex, dict):
        return None, [f"{source} : ce n'est pas un objet JSON"]
    num = ex.get("numero")
    if not isinstance(num, int) or num < 2:
        erreurs.append(f"{source} : numero doit être un entier à partir de 2 (le n° 1 est gratuit et public)")
    titre = str(ex.get("titre") or "").strip()
    if not titre:
        erreurs.append(f"{source} : titre manquant")
    qs = ex.get("questions")
    if not isinstance(qs, list) or not qs:
        return None, erreurs + [f"{source} : aucune question"]
    fiches = fiches_connues()
    propres = []
    for i, q in enumerate(qs, 1):
        ou = f"{source}, question {i}"
        if not isinstance(q, dict):
            erreurs.append(f"{ou} : pas un objet"); continue
        texte = str(q.get("q") or "").strip()
        choix = q.get("choix")
        bonnes = q.get("bonnes")
        expl = str(q.get("explication") or "").strip()
        if not texte:
            erreurs.append(f"{ou} : texte manquant")
        if not isinstance(choix, list) or not 2 <= len(choix) <= 4 or not all(isinstance(c, str) and c.strip() for c in choix):
            erreurs.append(f"{ou} : il faut 2 à 4 réponses"); continue
        if (not isinstance(bonnes, list) or not bonnes or len(set(bonnes)) != len(bonnes)
                or not all(isinstance(b, int) and 0 <= b < len(choix) for b in bonnes)):
            erreurs.append(f"{ou} : bonnes réponses invalides")
        if not expl:
            erreurs.append(f"{ou} : explication manquante")
        fiche = q.get("fiche") or ""
        if fiche and fiches and fiche not in fiches:
            erreurs.append(f"{ou} : fiche inconnue « {fiche} »")
        img = q.get("img") or ""
        if img and (not re.fullmatch(r"[A-Za-z0-9-]{1,12}", img) or not (RACINE / "assets/panneaux" / f"{img}.svg").exists()):
            erreurs.append(f"{ou} : dessin de panneau introuvable « {img} »")
        propres.append({"q": texte, "choix": [c.strip() for c in choix], "bonnes": sorted(bonnes) if isinstance(bonnes, list) else [],
                        "explication": expl, **({"fiche": fiche} if fiche else {}), **({"img": img} if img else {})})
    return {"numero": num, "titre": titre, "questions": propres}, erreurs


# ---------------------------------------------------------------- Supabase
def api(methode, chemin, corps=None, prefer=None):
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
        with urllib.request.urlopen(req, timeout=60) as r:
            t = r.read().decode()
            return json.loads(t) if t else None
    except urllib.error.HTTPError as e:
        # Seulement le code et le message de l'erreur : le « details » de Postgres peut recopier la ligne envoyée
        # (donc des questions), et les journaux d'un dépôt public sont lisibles par tout le monde.
        try:
            j = json.loads(e.read().decode(errors="replace"))
            quoi = f"{j.get('code', '')} {j.get('message', '')}".strip()[:200]
        except ValueError:
            quoi = ""
        raise RuntimeError(f"Supabase a répondu {e.code} {quoi}") from None


def openssl(*args, entree=None):
    r = subprocess.run(["openssl", *args], input=entree, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(f"openssl {args[0]} a échoué : {r.stderr.decode(errors='replace')[:300]}")
    return r.stdout


def cle_privee(dossier):
    """Écrit la clé privée et le certificat dans dossier (droits 600) ; les crée au premier passage."""
    lignes = api("GET", f"cles_privees?nom=eq.{NOM_CLE}&select=cle,certificat") or []
    cree = False
    if not lignes:
        cle_tmp, cert_tmp = dossier / "neuve.key", dossier / "neuve.pem"
        openssl("req", "-x509", "-newkey", "rsa:4096", "-nodes", "-keyout", str(cle_tmp), "-out", str(cert_tmp),
                "-days", "36500", "-subj", "/CN=Creno - examens blancs du code")
        try:
            api("POST", "cles_privees", {"nom": NOM_CLE, "cle": cle_tmp.read_text(), "certificat": cert_tmp.read_text()},
                prefer="return=minimal")
            cree = True
        except RuntimeError:
            pass  # un autre lancement l'a créée en même temps : on relit la sienne
        lignes = api("GET", f"cles_privees?nom=eq.{NOM_CLE}&select=cle,certificat") or []
    if not lignes:
        raise RuntimeError("Impossible de lire ou de créer la clé des examens dans Supabase.")
    cle, cert = dossier / "examens.key", dossier / "examens.pem"
    fd = os.open(cle, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(lignes[0]["cle"])
    cert.write_text(lignes[0]["certificat"])
    return cle, cert, cree


def main():
    resume = ["## Ranger les examens du code", ""]
    if not os.environ.get("SUPABASE_URL") or not os.environ.get("SUPABASE_SERVICE_KEY"):
        print("Secrets Supabase pas encore réglés : rien à faire.")
        return 0
    erreur = False
    with tempfile.TemporaryDirectory() as d:
        dossier = pathlib.Path(d)
        os.chmod(dossier, 0o700)
        cle, cert, cree = cle_privee(dossier)
        # La clé publique du dépôt doit toujours aller avec la clé privée de Supabase.
        nouveau = cert.read_text()
        if not CERT.exists() or CERT.read_text() != nouveau:
            PRIVE.mkdir(parents=True, exist_ok=True)
            CERT.write_text(nouveau)
            resume.append("- Clé publique " + ("créée" if cree else "remise à jour") +
                          " : `data/code/prive/cle-publique.pem` (publiée dans le dépôt par ce lancement).")
        fichiers = sorted(PRIVE.glob("examen-*.cms"), key=lambda p: int(re.sub(r"\D", "", p.stem) or 0))
        if not fichiers:
            resume.append("- Aucun examen chiffré dans `data/code/prive/` pour l'instant.")
        ranges = []
        for f in fichiers:
            try:
                brut = openssl("cms", "-decrypt", "-binary", "-inform", "DER", "-in", str(f), "-inkey", str(cle), "-recip", str(cert))
                ex, erreurs = valider(json.loads(brut.decode("utf-8")), f.name)
            except (RuntimeError, ValueError) as e:
                ex, erreurs = None, [f"{f.name} : impossible de le lire ({str(e)[:200]})"]
            if erreurs or ex is None:
                erreur = True
                resume.append(f"- ❌ {f.name} n'est pas rangé :")
                resume += [f"  - {e}" for e in erreurs[:15]]
                continue
            attendu = re.sub(r"\D", "", f.stem)
            if str(ex["numero"]) != attendu:
                erreur = True
                resume.append(f"- ❌ {f.name} : le numéro dans le fichier ({ex['numero']}) ne correspond pas au nom.")
                continue
            api("POST", "examens_code?on_conflict=numero",
                {"numero": ex["numero"], "titre": ex["titre"], "nb": len(ex["questions"]), "questions": ex["questions"],
                 "updated_at": datetime.now(timezone.utc).isoformat()},
                prefer="resolution=merge-duplicates,return=minimal")
            ranges.append(ex["numero"])
            resume.append(f"- ✅ Examen n° {ex['numero']} : {len(ex['questions'])} questions rangées.")
        if ranges:
            restants = api("GET", "examens_code?select=numero&order=numero") or []
            orphelins = [r["numero"] for r in restants if r["numero"] not in ranges]
            if orphelins:
                resume.append(f"- Examens dans Supabase sans fichier dans le dépôt (gardés) : {', '.join(map(str, orphelins))}.")
    texte = "\n".join(resume) + "\n"
    print(texte)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as s:
            s.write(texte)
    return 1 if erreur else 0


if __name__ == "__main__":
    sys.exit(main())
