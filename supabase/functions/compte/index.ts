// Créno : espace « Gérer mon compte » des élèves et des pros (fonction serveur Supabase, Deno).
//
// La connexion elle-même (inscription, mot de passe) passe par Supabase Auth, directement depuis le site.
// Cette fonction reçoit le jeton de connexion { jeton } et ne renvoie que ce qui appartient au compte :
//   moi        {}                                -> profil, pack acheté (et sa formule : ddt), alertes, demandes (avec les réponses des pros),
//                                                   établissements reliés (pros) et leurs chiffres une fois vérifiés.
//                                                   Formule Pack + DDT : aussi les démarches des départements (table
//                                                   ddt_demarches), réservées à cette formule.
//   profil     { prenom?, telephone?, departement? } -> met à jour les informations (toutes facultatives)
//   pack       {}                                -> lien de téléchargement du pack (1 heure), si le compte l'a acheté
//   pack_email {}                                -> envoie ce lien par e-mail (valable 7 jours)
//   places     { departement? }                  -> places d'examen signalées ces 30 derniers jours dans le département
//   dossier    { departement, ville?, code_ok, libre_ok, accompagnateur_ok, voiture_ok, appris_proches,
//                autres_departements?, message? } -> formule Pack + DDT : demande que William prépare sa demande de place
//                                                   pour la DDT (envoyée par e-mail). Aucune pièce d'identité demandée.
//   lier       { pro_type, departement, auto_ecole_id? | nom }  -> un pro relie son compte à son auto-école
//                                                   ou à son agence. William vérifie avant que les chiffres s'affichent.
//   supprimer  { confirmation: "SUPPRIMER" }      -> supprime le compte et ses données (demandes, alertes, liens)
//   contacts   { session_id? }                   -> moniteurs : crédits de contact (payer au contact). Avec session_id
//                                                   (retour de Stripe), vérifie le paiement contacts-<compte> et l'ajoute.
//   examens    { session_id?, numero? }          -> examens blancs du code payants : débloqués ou pas, liste des examens
//                                                   (numéro, titre, nombre de questions) ; avec session_id (retour de
//                                                   Stripe), vérifie le paiement examens-<compte> ; avec numero, renvoie
//                                                   les questions de cet examen, seulement si le compte a payé.
//   abonnement { session_id?, resilier?, reprendre? } -> abonnement « Pack complet » (Stripe, chaque mois, sans
//                                                   engagement) : avec session_id (retour de Stripe), vérifie le paiement
//                                                   parcours-<compte> ; resilier: true l'arrête à la fin du mois payé (e-mail de
//                                                   confirmation) ; reprendre: true annule cette résiliation avant la date.
//   parcours   { id? }                           -> Pack complet : liste des centres d'examen qui ont des parcours
//                                                   d'entraînement ; avec id, les parcours de ce centre (plan, étapes).
//                                                   Sans compte tant que site.json « parcours_gratuits » vaut true.
//                                                   Avec rues: true, le plan des rues du centre (pour tracer son parcours).
//                                                   Avec apercu: true (sans compte) : la vitrine, seulement le début du
//                                                   parcours 1, les panneaux autour du départ et la liste des parcours.
//   conversations {}                             -> la messagerie : les conversations du compte (élève ou pro), la plus récente
//                                                   d'abord, avec le nombre de messages non lus et le dernier message
//   conversation { id, apres? }                  -> les messages d'une conversation du compte (apres : seulement les nouveaux),
//                                                   et la marque comme lue
//   ecrire     { id, texte }                     -> envoie un message (l'autre est prévenu par e-mail au 1er message non lu)
//   contacter  { offre, texte }                  -> compte élève : écrit au pro d'une offre (ouvre la conversation)
//   non_lus    {}                                -> nombre de messages non lus (pastille de l'en-tête)
//   bloquer    { id, debloquer? }                -> ne plus recevoir de messages dans cette conversation (ou le permettre à nouveau)
//   signaler   { id, raison? }                   -> signale la conversation à William (il peut alors la lire)
//   avis      { moniteur, note, prestation, experience, texte?, auteur?, atteste } -> compte élève : note (1 à 5 étoiles)
//                                                   d'un moniteur de data/moniteurs-index.json. Un avis par compte et par
//                                                   moniteur : le renvoyer le remplace et le remet en contrôle (William le
//                                                   publie ou le refuse avec un motif depuis le tableau de bord).
//   mes_avis   {}                                -> les avis du compte, avec leur état et le motif d'un refus
//   avis_supprimer { id }                        -> supprime un de ses avis
//   avis_recus {}                                -> moniteur : les avis sur sa vitrine (relié par la proposition de vitrine)
//   avis_reponse { id, reponse }                 -> moniteur : répond à un avis publié (vide = retire la réponse)
//
// Tout est rattaché au compte (user_id), jamais à une simple adresse e-mail : tant que les e-mails ne sont pas
// confirmés à l'inscription, une adresse ne prouve pas qu'on en est le propriétaire.
//
// Secrets utilisés : SITE_URL, RESEND_API_KEY, ALERTES_EXPEDITEUR, ADMIN_EMAIL, STRIPE_SECRET_KEY, PACK_FICHIER,
// EXAMENS_MONTANT_CENTIMES (facultatif, 400 par défaut).
// Prix du pack et de l'abonnement : site.json (prix_pack, prix_parcours), publiés par le site dans data/pros-reglages.json
// (pack_centimes, parcours_centimes) : une seule source pour le site et le serveur.
// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont fournis automatiquement par Supabase.

// .trim() : un secret collé depuis un téléphone garde parfois un espace ou un retour à la ligne.
const env = (k: string, d = "") => (Deno.env.get(k) ?? "").trim() || d;
const SUPABASE_URL = env("SUPABASE_URL");
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const SITE_URL = env("SITE_URL", "https://creno-tan.vercel.app").replace(/\/$/, "");
// Logo en haut de chaque e-mail (image du site : rien à payer, rien en pièce jointe)
const avecLogo = (html: string) =>
  `<p style="margin:0 0 18px;font-family:Arial,sans-serif;font-size:22px;font-weight:bold;color:#0A4F8F">` +
  `<img src="${SITE_URL}/assets/icone-creno-180.png" width="48" height="48" alt="" style="vertical-align:middle;border:0;border-radius:9px;margin-right:10px">` +
  `<span style="vertical-align:middle">Créno</span></p>${html}`;
const MAX_LIENS = 5;
// Même phrase secrète que la fonction stats : le compte d'un pro vérifié donne le lien de son rapport complet.
const SEL = env("CRENO_SEL") || env("ALERTES_SEL") || SERVICE_KEY.slice(-16);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const DEPARTEMENT = /^([0-9]{2,3}|2[AB])$/;
const AGREMENT = /^[A-Z0-9_]{6,24}$/;
const TELEPHONE = /^[0-9 +().-]{6,20}$/;

class Refus extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { apikey: SERVICE_KEY, "Content-Type": "application/json" };
  if (!SERVICE_KEY.startsWith("sb_")) h.Authorization = `Bearer ${SERVICE_KEY}`;
  return h;
}

async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init.headers as Record<string, string> ?? {}) },
  });
  if (res.status === 400 || res.status === 409) {
    console.error("Refus de la base", await res.text());
    throw new Refus("Vérifie tes réponses : une valeur n'est pas acceptée.");
  }
  if (!res.ok) throw new Error(`Base de données : ${res.status} ${await res.text()}`);
  const text = await res.text();
  return { data: text ? JSON.parse(text) : null, headers: res.headers };
}

async function rpc(name: string, args: Record<string, unknown>) {
  const { data } = await db(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
  return data;
}

async function compte(path: string) {
  const { headers } = await db(path, { headers: { Prefer: "count=exact", Range: "0-0" } });
  return Number((headers.get("content-range") ?? "*/0").split("/")[1]) || 0;
}

const n = (v: unknown) => Number(v ?? 0) || 0;
function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
function clean(s: unknown, max: number) {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
}
function slug(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

async function sha256(t: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function lienRapport(p: string, departement: unknown) {
  const k = (await sha256(`${SEL}|rapport|${p}`)).slice(0, 20);
  return `${SITE_URL}/rapport/?p=${encodeURIComponent(p)}` + (departement ? `&d=${encodeURIComponent(String(departement))}` : "") + `&k=${k}`;
}

// ---------------------------------------------------------------- qui est connecté
type Utilisateur = { id: string; email: string; meta: Record<string, unknown>; cree: string };
async function utilisateur(jeton: unknown): Promise<Utilisateur> {
  const t = String(jeton ?? "");
  if (t.length < 20) throw new Refus("Connecte-toi à ton compte.", 401);
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${t}` } });
  if (!res.ok) throw new Refus("Ta connexion a expiré : reconnecte-toi.", 401);
  const u = await res.json();
  if (!u?.id) throw new Refus("Ta connexion a expiré : reconnecte-toi.", 401);
  return { id: u.id, email: String(u.email ?? "").toLowerCase(), meta: u.user_metadata ?? {}, cree: u.created_at };
}

// Le profil est créé à la première visite, à partir du choix fait à l'inscription (élève ou pro).
async function profil(u: Utilisateur) {
  const { data } = await db(`profils?user_id=eq.${u.id}&select=*`);
  if (data?.[0]) return data[0];
  const type = u.meta.type === "pro" ? "pro" : "eleve";
  const proType = ["auto-ecole", "moniteur", "loueur"].includes(String(u.meta.pro_type)) ? String(u.meta.pro_type) : null;
  const { data: cree } = await db("profils?on_conflict=user_id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({ user_id: u.id, type, pro_type: type === "pro" ? proType : null }),
  });
  return cree?.[0] ?? { user_id: u.id, type, pro_type: proType };
}

// ---------------------------------------------------------------- pack
// Le Pack candidat libre (guide + alertes sans limite) se paie une seule fois, référence « pack-<compte> », au prix de
// site.json (prix_pack, 9,99 € depuis le 28 décembre 2026 ; 14,99 € avant). Les parcours d'examen sont à part, dans
// l'abonnement « Pack complet » (plus bas). Un paiement du pack d'au moins ANCIEN_PACK_CENTIMES (1499 : le pack
// d'avant, qui promettait les parcours) les garde ouverts pour toujours. Le Pack + DDT (PACK_DDT_MONTANT_CENTIMES, 2499)
// n'est plus vendu depuis le 28 décembre 2026 : ses acheteurs gardent leurs démarches et leur demande de place préparée.
// Les achats sont notés dans achats_pack (fonction pack) ; sinon, ou pour un passage à la formule + DDT, on cherche
// dans les derniers paiements Stripe. stripe = false : seulement la table (comptes pros).
const PACK_DDT_MIN = () => Number(env("PACK_DDT_MONTANT_CENTIMES", "2499")) || 2499;
const ANCIEN_PACK_CENTIMES = 1499;
type Achat = { session_id: string; created_at: string; total: number; ddt: boolean; ancien: boolean };

async function packAchete(u: Utilisateur, stripe = true): Promise<Achat | null> {
  const ref = `pack-${u.id}`;
  const { data } = await db(`achats_pack?ref=eq.${ref}&select=session_id,created_at,montant&order=created_at`);
  const lignes = ((data ?? []) as { session_id: string; created_at: string; montant: number }[]).map((l) => ({ ...l }));
  const somme = () => lignes.reduce((t, l) => t + n(l.montant), 0);
  const key = env("STRIPE_SECRET_KEY");
  if (key && stripe && somme() < PACK_DDT_MIN()) {
    const vus = new Set(lignes.map((l) => l.session_id));
    let apres = "";
    for (let page = 0; page < 3; page++) {
      const r = await fetch("https://api.stripe.com/v1/checkout/sessions?limit=100" + (apres ? `&starting_after=${apres}` : ""),
        { headers: { Authorization: `Bearer ${key}` } });
      if (!r.ok) break;
      const j = await r.json();
      const liste = (j.data ?? []) as Record<string, unknown>[];
      for (const x of liste) {
        if (x.client_reference_id !== ref || x.payment_status !== "paid" || n(x.amount_total) <= 0 || vus.has(String(x.id))) continue;
        const achat = { session_id: String(x.id), ref, montant: n(x.amount_total), created_at: new Date(n(x.created) * 1000).toISOString() };
        await db("achats_pack?on_conflict=session_id", {
          method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(achat),
        });
        lignes.push({ session_id: achat.session_id, created_at: achat.created_at, montant: achat.montant });
        vus.add(achat.session_id);
      }
      if (!j.has_more || !liste.length) break;
      apres = String(liste[liste.length - 1].id);
    }
  }
  const total = somme();
  if (!lignes.length || total < (await reglagesPros()).packCentimes) return null;
  lignes.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return { session_id: lignes[0].session_id, created_at: lignes[0].created_at, total, ddt: total >= PACK_DDT_MIN(),
    ancien: lignes.some((l) => n(l.montant) >= ANCIEN_PACK_CENTIMES) };
}

// ---------------------------------------------------------------- abonnement « Pack complet »
// Payé chaque mois chez Stripe, sans engagement (lien de paiement en mode abonnement, client_reference_id=parcours-<compte>,
// prix_parcours de site.json). Recopié dans la table abonnements et revérifié chez Stripe toutes les 6 heures (ou dès que la
// période payée est passée). Accès offert depuis le tableau de bord : ligne « offert-<uuid> », sans fin.
type Abo = { id: string; statut: string; fin_periode: string | null; resilie: boolean; montant: number | null; verifie_le: string; created_at: string };
const ABO_STATUTS_OK = new Set(["active", "trialing", "past_due"]);
const REVERIFIER_MS = 6 * 3600 * 1000;

function aboActif(a: Abo | null, min: number) {
  if (!a) return false;
  if (a.id.startsWith("offert-")) return a.statut === "active";
  if (!ABO_STATUTS_OK.has(a.statut) || n(a.montant) < min) return false;
  // résilié : ouvert jusqu'à la fin du mois payé
  return !(a.resilie && a.fin_periode && new Date(a.fin_periode).getTime() < Date.now());
}

async function stripe(path: string, init: RequestInit = {}) {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new Refus("La vérification des paiements n'est pas encore branchée. Écris-nous, on règle ça à la main.", 503);
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("Stripe", r.status, JSON.stringify(j).slice(0, 300));
    throw new Refus(r.status === 404 ? "Abonnement introuvable chez Stripe." : "Stripe ne répond pas. Réessaie dans quelques minutes.", r.status === 404 ? 404 : 502);
  }
  return j as Record<string, any>;
}

// Abonnement Stripe -> ligne de la table (la fin de période est dans l'abonnement ou, depuis 2025, dans ses lignes).
function lireAbo(sub: Record<string, any>) {
  const items = (sub.items?.data ?? []) as Record<string, any>[];
  const fin = n(sub.current_period_end) || Math.max(0, ...items.map((i) => n(i.current_period_end)));
  const montant = items.reduce((t, i) => t + n(i.price?.unit_amount ?? i.plan?.amount) * (n(i.quantity) || 1), 0) || n(sub.plan?.amount);
  return {
    statut: String(sub.status ?? "inconnu"),
    fin_periode: fin ? new Date(fin * 1000).toISOString() : null,
    resilie: sub.cancel_at_period_end === true || (!!sub.cancel_at && String(sub.status) !== "canceled"),
    montant,
  };
}

async function noterAbo(uid: string, subId: string, sub: Record<string, any>, session_id?: string) {
  const ligne: Record<string, unknown> = { id: subId, user_id: uid, ...lireAbo(sub), verifie_le: new Date().toISOString() };
  if (session_id) ligne.session_id = session_id;
  const { data } = await db("abonnements?on_conflict=id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(ligne),
  });
  return (data?.[0] ?? ligne) as Abo;
}

// Sans ligne (retour de Stripe manqué) : on cherche dans les derniers paiements Stripe de ce compte.
async function chercherAbos(u: Utilisateur) {
  if (!env("STRIPE_SECRET_KEY")) return;
  const ref = `parcours-${u.id}`;
  let apres = "";
  for (let page = 0; page < 3; page++) {
    let j: Record<string, any>;
    try { j = await stripe("checkout/sessions?limit=100" + (apres ? `&starting_after=${apres}` : "")); } catch (_) { return; }
    const liste = (j.data ?? []) as Record<string, any>[];
    for (const x of liste) {
      if (x.client_reference_id !== ref || x.mode !== "subscription" || x.status !== "complete" || !x.subscription) continue;
      const subId = String(typeof x.subscription === "string" ? x.subscription : x.subscription.id);
      try { await noterAbo(u.id, subId, await stripe(`subscriptions/${subId}`), String(x.id)); } catch (_) { /* suivant */ }
    }
    if (!j.has_more || !liste.length) break;
    apres = String(liste[liste.length - 1].id);
  }
}

// L'abonnement du compte (le plus utile : en cours d'abord, sinon le plus récent), revérifié chez Stripe s'il le faut.
async function abonnementDu(u: Utilisateur, chercher = true): Promise<Abo | null> {
  const lire = async () => ((await db(`abonnements?user_id=eq.${u.id}&produit=eq.parcours&select=id,statut,fin_periode,resilie,montant,verifie_le,created_at` +
    "&order=created_at.desc")).data ?? []) as Abo[];
  let liste = await lire();
  if (!liste.length && chercher) { await chercherAbos(u); liste = await lire(); }
  const min = (await reglagesPros()).parcoursCentimes;
  for (let i = 0; i < liste.length; i++) {
    const a = liste[i];
    if (a.id.startsWith("offert-") || a.statut === "canceled" || a.statut === "incomplete_expired") continue;
    const vieux = Date.now() - new Date(a.verifie_le).getTime() > REVERIFIER_MS;
    const passe = !!a.fin_periode && new Date(a.fin_periode).getTime() < Date.now();
    if (vieux || passe) {
      try { liste[i] = await noterAbo(u.id, a.id, await stripe(`subscriptions/${a.id}`)); } catch (_) { /* on garde la dernière vue */ }
    }
  }
  return liste.find((a) => aboActif(a, min)) ?? liste[0] ?? null;
}

const vueAbo = (a: Abo | null, min: number) => a ? {
  actif: aboActif(a, min), statut: a.statut, fin_periode: a.fin_periode, resilie: a.resilie, offert: a.id.startsWith("offert-"),
  montant: a.montant, depuis: a.created_at,
} : null;

// Les parcours d'examen : abonnement en cours, ou pack acheté avant le 28 décembre 2026 (au moins 14,99 €).
async function parcoursOuverts(u: Utilisateur) {
  const min = (await reglagesPros()).parcoursCentimes;
  if (aboActif(await abonnementDu(u, false), min)) return true;
  if ((await packAchete(u))?.ancien) return true;
  return aboActif(await abonnementDu(u, true), min);
}

const dateFr = (iso: string | null) => iso
  ? new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }) : "";

async function abonnement(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const min = (await reglagesPros()).parcoursCentimes;
  const sid = String(body.session_id ?? "");
  if (sid) {
    if (!/^cs_[A-Za-z0-9_]{10,250}$/.test(sid)) throw new Refus("Paiement introuvable.", 404);
    const x = await stripe(`checkout/sessions/${sid}`);
    if (x.client_reference_id !== `parcours-${u.id}`) {
      throw new Refus("Ce paiement n'a pas été fait avec ce compte. Connecte-toi avec le compte qui a payé.", 403);
    }
    if (x.mode !== "subscription" || !x.subscription) throw new Refus("Ce paiement n'est pas l'abonnement Pack complet.", 400);
    if (x.status !== "complete") throw new Refus("Ce paiement n'est pas encore validé. Réessaie dans quelques minutes.", 409);
    const subId = String(typeof x.subscription === "string" ? x.subscription : x.subscription.id);
    const a = await noterAbo(u.id, subId, await stripe(`subscriptions/${subId}`), sid);
    if (n(a.montant) < min) throw new Refus("Le prix de cet abonnement ne correspond pas au Pack complet. Écris-nous, on regarde ça.", 402);
  }
  let a = await abonnementDu(u);
  if (body.resilier === true || body.reprendre === true) {
    if (!a || !aboActif(a, min)) throw new Refus("Tu n'as pas d'abonnement en cours.", 404);
    if (a.id.startsWith("offert-")) throw new Refus("Cet accès t'a été offert : il n'y a rien à payer ni à résilier.", 400);
    const resilier = body.resilier === true;
    const sub = await stripe(`subscriptions/${a.id}`, { method: "POST", body: `cancel_at_period_end=${resilier ? "true" : "false"}` });
    a = await noterAbo(u.id, a.id, sub);
    await db(`abonnements?id=eq.${encodeURIComponent(a.id)}`, {
      method: "PATCH", body: JSON.stringify({ resilie_le: resilier ? new Date().toISOString() : null }),
    });
    if (resilier) {
      // La loi demande de confirmer la résiliation et sa date d'effet (code de la consommation, L. 215-1-1).
      const fin = dateFr(a.fin_periode);
      await sendEmail({
        to: [u.email], subject: "Ta résiliation est enregistrée",
        html: `<div style="font-family:Arial,sans-serif;color:#1A1F25;max-width:540px;line-height:1.5">
          <p style="font-size:20px;font-weight:bold">Ta résiliation est enregistrée</p>
          <p>Ton abonnement Pack complet s'arrête ${fin ? `le <strong>${esc(fin)}</strong>, à la fin du mois que tu as déjà payé` : "à la fin du mois que tu as déjà payé"}.
          Tu gardes les parcours jusque-là, et rien ne sera plus prélevé.</p>
          <p>Tu peux changer d'avis avant cette date depuis ton compte : ${esc(SITE_URL)}/compte/#abonnement</p>
          <p style="color:#55606B;font-size:13px">Créno, crénopermis.fr</p></div>`,
        text: `Ta résiliation est enregistrée. Ton abonnement Pack complet s'arrête ${fin ? `le ${fin}` : "à la fin du mois payé"}. ` +
          `Tu gardes les parcours jusque-là, et rien ne sera plus prélevé. Ton compte : ${SITE_URL}/compte/#abonnement`,
      }).catch(() => false);
    }
  }
  const achat = await packAchete(u, false);
  return reply(200, { ok: true, abonnement: vueAbo(a, min), ancien_pack: !!achat?.ancien, prix_centimes: min });
}

// ---------------------------------------------------------------- messagerie élèves / pros
// Une conversation par paire de comptes (table conversations, ouverte par une réponse à une demande ou par « Ça m'intéresse »
// sur une offre), ses messages dans la table messages. Seuls les deux comptes la lisent ; William seulement si elle est signalée.
// Supprimée 12 mois après le dernier message (tâche du jour de la fonction alertes) et avec l'un des deux comptes.
type Conv = { id: number; created_at: string; maj_le: string; eleve_id: string; pro_id: string; pro_nom: string; pro_type: string;
  pro_verifie: boolean; sujet: string; demande_id: number | null; offre_id: number | null; non_lu_eleve: number; non_lu_pro: number;
  bloquee_par: string | null; signalee: boolean };
const CHAMPS_CONV = "id,created_at,maj_le,eleve_id,pro_id,pro_nom,pro_type,pro_verifie,sujet,demande_id,offre_id,non_lu_eleve,non_lu_pro,bloquee_par,signalee";
const MESSAGES_10_MIN = 30;

async function maConversation(u: Utilisateur, idBrut: unknown) {
  const id = Number(idBrut);
  if (!Number.isInteger(id) || id <= 0) throw new Refus("Conversation introuvable.", 404);
  const { data } = await db(`conversations?id=eq.${id}&select=${CHAMPS_CONV}`);
  const c = data?.[0] as Conv | undefined;
  const moi = c ? (c.eleve_id === u.id ? "eleve" : c.pro_id === u.id ? "pro" : null) : null;
  if (!c || !moi) throw new Refus("Conversation introuvable.", 404);
  return { c, moi: moi as "eleve" | "pro" };
}

async function prenoms(ids: string[]) {
  if (!ids.length) return {} as Record<string, string>;
  const { data } = await db(`profils?user_id=in.(${[...new Set(ids)].join(",")})&select=user_id,prenom`);
  const r: Record<string, string> = {};
  for (const p of (data ?? []) as { user_id: string; prenom: string | null }[]) if (p.prenom) r[p.user_id] = p.prenom;
  return r;
}

// Ce que chacun voit de l'autre : le pro par le nom de son établissement, l'élève par son prénom (s'il l'a donné).
function vueConv(c: Conv, moi: "eleve" | "pro", noms: Record<string, string>) {
  return {
    id: c.id, sujet: c.sujet, maj_le: c.maj_le, moi,
    autre: moi === "eleve" ? c.pro_nom : (noms[c.eleve_id] ? `${noms[c.eleve_id]}, élève` : "Un élève"),
    autre_type: moi === "eleve" ? c.pro_type : "eleve", pro_verifie: c.pro_verifie,
    non_lu: moi === "eleve" ? c.non_lu_eleve : c.non_lu_pro,
    bloquee: !!c.bloquee_par, bloquee_par_moi: c.bloquee_par === moi, signalee: c.signalee,
  };
}

async function emailDe(uid: string) {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${uid}`, { headers: authHeaders() });
  if (!r.ok) return null;
  const j = await r.json();
  return j?.email ? String(j.email) : null;
}

async function ouvrirConversation(c: { eleve: string; pro: string; proNom: string; proType: string; verifie: boolean; sujet: string;
  demande?: number; offre?: number }): Promise<number> {
  const { data: deja } = await db(`conversations?eleve_id=eq.${c.eleve}&pro_id=eq.${c.pro}&select=id,bloquee_par`);
  const maj: Record<string, unknown> = { pro_nom: c.proNom, pro_type: c.proType, pro_verifie: c.verifie, sujet: c.sujet.slice(0, 200),
    maj_le: new Date().toISOString() };
  if (c.demande) maj.demande_id = c.demande;
  if (c.offre) maj.offre_id = c.offre;
  if (deja?.[0]) {
    if (deja[0].bloquee_par) return -1;
    await db(`conversations?id=eq.${deja[0].id}`, { method: "PATCH", body: JSON.stringify(maj) });
    return Number(deja[0].id);
  }
  const { data } = await db("conversations", {
    method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ eleve_id: c.eleve, pro_id: c.pro, ...maj }),
  });
  return Number(data[0].id);
}

// Ajoute le message et compte un non-lu chez l'autre. Au 1er message non lu, l'autre reçoit un e-mail.
async function posterMessage(c: Conv, auteur: "eleve" | "pro", texte: string, contexte: string | null, nomAuteur: string) {
  await db("messages", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ conversation_id: c.id, auteur, texte, contexte }) });
  const champ = auteur === "pro" ? "non_lu_eleve" : "non_lu_pro";
  const avant = n(auteur === "pro" ? c.non_lu_eleve : c.non_lu_pro);
  await db(`conversations?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ [champ]: avant + 1, maj_le: new Date().toISOString() }) });
  if (avant > 0) return;
  const dest = await emailDe(auteur === "pro" ? c.eleve_id : c.pro_id);
  if (!dest) return;
  const lien = `${SITE_URL}/messages/?c=${c.id}`;
  const extrait = texte.length > 300 ? texte.slice(0, 300) + "…" : texte;
  await sendEmail({
    to: [dest], subject: `Nouveau message de ${nomAuteur} sur Créno`,
    html: `<div style="font-family:Arial,sans-serif;color:#1A1F25;max-width:540px;line-height:1.5">
      <p style="font-size:20px;font-weight:bold">Nouveau message sur Créno</p>
      <p><strong>${esc(nomAuteur)}</strong>${contexte ? ` · ${esc(contexte)}` : ""}</p>
      <p style="white-space:pre-line;border-left:4px solid #0A4F8F;padding-left:12px">${esc(extrait)}</p>
      <p><a href="${lien}" style="display:inline-block;background:#0A4F8F;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none;font-weight:bold">Répondre sur Créno</a></p>
      <p style="color:#55606B;font-size:13px">Ne réponds pas à cet e-mail : réponds sur Créno. Tu ne reçois qu'un e-mail tant que tu n'as pas lu le message.
      Un souci avec ce contact ? Ouvre la conversation et touche « Signaler ».</p></div>`,
    text: `Nouveau message de ${nomAuteur} sur Créno : ${extrait}\nRépondre : ${lien}`,
  }).catch(() => false);
}

async function conversations(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const { data } = await db(`conversations?or=(eleve_id.eq.${u.id},pro_id.eq.${u.id})&select=${CHAMPS_CONV}&order=maj_le.desc&limit=100`);
  const liste = (data ?? []) as Conv[];
  const noms = await prenoms(liste.map((c) => c.eleve_id));
  const derniers: Record<number, { texte: string; auteur: string; created_at: string }> = {};
  if (liste.length) {
    const { data: ms } = await db(`messages?conversation_id=in.(${liste.map((c) => c.id).join(",")})&select=conversation_id,texte,auteur,created_at` +
      "&order=id.desc&limit=400");
    for (const m of (ms ?? []) as { conversation_id: number; texte: string; auteur: string; created_at: string }[]) {
      if (!derniers[m.conversation_id]) derniers[m.conversation_id] = { texte: m.texte.slice(0, 140), auteur: m.auteur, created_at: m.created_at };
    }
  }
  return reply(200, { ok: true, conversations: liste.map((c) => {
    const moi = c.eleve_id === u.id ? "eleve" : "pro";
    const d = derniers[c.id];
    return { ...vueConv(c, moi, noms), dernier: d ? { texte: d.texte, de_moi: d.auteur === moi, created_at: d.created_at } : null };
  }) });
}

async function conversation(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const { c, moi } = await maConversation(u, body.id);
  const apres = Math.trunc(n(body.apres));
  const { data } = await db(`messages?conversation_id=eq.${c.id}${apres > 0 ? `&id=gt.${apres}` : ""}&select=id,created_at,auteur,texte,contexte` +
    "&order=id.asc&limit=500");
  const champ = moi === "eleve" ? "non_lu_eleve" : "non_lu_pro";
  if (n(c[champ as keyof Conv])) await db(`conversations?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ [champ]: 0 }) });
  const noms = await prenoms([c.eleve_id]);
  return reply(200, { ok: true, conversation: { ...vueConv(c, moi, noms), non_lu: 0 },
    messages: ((data ?? []) as Record<string, unknown>[]).map((m) => ({ ...m, de_moi: m.auteur === moi })) });
}

async function ecrire(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const { c, moi } = await maConversation(u, body.id);
  if (c.bloquee_par) {
    throw new Refus(c.bloquee_par === moi ? "Tu as bloqué cette conversation : débloque-la pour écrire." : "Cette personne ne reçoit plus de messages de ta part.", 403);
  }
  const texte = String(body.texte ?? "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 2000);
  if (!texte) throw new Refus("Écris ton message.");
  const depuis = new Date(Date.now() - 10 * 60000).toISOString();
  if (await compte(`messages?conversation_id=eq.${c.id}&auteur=eq.${moi}&created_at=gte.${depuis}&select=id`) >= MESSAGES_10_MIN) {
    throw new Refus("Tu as envoyé beaucoup de messages d'un coup. Attends quelques minutes.", 429);
  }
  const noms = await prenoms([c.eleve_id]);
  await posterMessage(c, moi, texte, null, moi === "pro" ? c.pro_nom : (noms[c.eleve_id] ? `${noms[c.eleve_id]} (élève)` : "Un élève"));
  return reply(200, { ok: true });
}

const TYPES_OFFRE_NOMS: Record<string, string> = {
  "presentation-examen": "Présentation à l'examen", "heures": "Heures de conduite", "examen-blanc": "Examen blanc",
  "location-voiture": "Location de voiture à double commande", "promo-location": "Bon plan location",
};
const UNITES: Record<string, string> = { forfait: "", heure: " de l'heure", jour: " par jour" };

async function contacter(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const p = await profil(u);
  if (p.type !== "eleve") throw new Refus("Pour répondre à une offre, connecte-toi avec un compte élève.", 403);
  const id = Number(body.offre);
  if (!Number.isInteger(id) || id <= 0) throw new Refus("Offre introuvable.", 404);
  const { data } = await db(`offres_pros?id=eq.${id}&select=id,user_id,pro_ref,pro_type,pro_nom,type,titre,prix,unite,fin,statut`);
  const o = data?.[0];
  const aujourdhui = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
  if (!o || o.statut !== "publiee" || String(o.fin) < aujourdhui) throw new Refus("Cette offre n'est plus en ligne.", 409);
  if (o.user_id === u.id) throw new Refus("C'est ta propre offre.");
  const texte = String(body.texte ?? "").replace(/\r/g, "").trim().slice(0, 2000);
  if (!texte) throw new Refus("Écris ton message au pro.");
  const conv = await ouvrirConversation({ eleve: u.id, pro: String(o.user_id), proNom: String(o.pro_nom), proType: String(o.pro_type),
    verifie: true, sujet: `${TYPES_OFFRE_NOMS[String(o.type)] ?? "Offre"} : ${o.titre}`, offre: id });
  if (conv === -1) throw new Refus("Tu as bloqué ce pro : débloque la conversation dans tes messages pour lui écrire.", 403);
  const { c } = await maConversation(u, conv);
  await posterMessage(c, "eleve", texte, `À propos de l'offre « ${o.titre} » : ${o.prix} €${UNITES[String(o.unite)] ?? ""}`.slice(0, 200),
    p.prenom ? `${p.prenom} (élève)` : "Un élève");
  return reply(200, { ok: true, conversation: conv });
}

async function nonLus(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const [{ data: e }, { data: p }] = await Promise.all([
    db(`conversations?eleve_id=eq.${u.id}&non_lu_eleve=gt.0&select=non_lu_eleve`),
    db(`conversations?pro_id=eq.${u.id}&non_lu_pro=gt.0&select=non_lu_pro`),
  ]);
  const total = ((e ?? []) as { non_lu_eleve: number }[]).reduce((t, x) => t + n(x.non_lu_eleve), 0) +
    ((p ?? []) as { non_lu_pro: number }[]).reduce((t, x) => t + n(x.non_lu_pro), 0);
  return reply(200, { ok: true, non_lus: total });
}

async function bloquer(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const { c, moi } = await maConversation(u, body.id);
  if (body.debloquer === true) {
    if (c.bloquee_par !== moi) throw new Refus("Cette conversation n'a pas été bloquée par toi.");
    await db(`conversations?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ bloquee_par: null }) });
  } else if (!c.bloquee_par) {
    await db(`conversations?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ bloquee_par: moi }) });
  }
  return reply(200, { ok: true });
}

async function signaler(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const { c, moi } = await maConversation(u, body.id);
  const raison = String(body.raison ?? "").trim().slice(0, 500);
  await db(`conversations?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ signalee: true }) });
  const admin = env("ADMIN_EMAIL");
  if (admin) {
    const { data } = await db(`messages?conversation_id=eq.${c.id}&select=created_at,auteur,texte&order=id.desc&limit=15`);
    const lignes = ((data ?? []) as { created_at: string; auteur: string; texte: string }[]).reverse()
      .map((m) => `<p><strong>${m.auteur === "pro" ? esc(c.pro_nom) : "Élève"}</strong> (${esc(m.created_at.slice(0, 16).replace("T", " "))}) : ${esc(m.texte)}</p>`).join("");
    await sendEmail({
      to: [admin], reply_to: u.email, subject: `[Créno] Conversation signalée (n° ${c.id})`,
      html: `<p>Signalée par ${moi === "pro" ? "le pro" : "l'élève"} (${esc(u.email)}). Pro : ${esc(c.pro_nom)}. Sujet : ${esc(c.sujet)}.</p>
        ${raison ? `<p>Raison : ${esc(raison)}</p>` : ""}<p>Les 15 derniers messages :</p>${lignes}
        <p>Pour la bloquer : <a href="${SITE_URL}/admin/">tableau de bord</a>, « Conversations signalées ».</p>`,
      text: `Conversation ${c.id} signalée par ${u.email}. ${raison}`,
    }).catch(() => false);
  }
  return reply(200, { ok: true });
}

// ---------------------------------------------------------------- crédits de contact des moniteurs
// Payer au contact : allumé ou éteint dans site.json (paiement_au_contact), publié par le site dans data/pros-reglages.json.
type Reglages = { actif: boolean; prix: number; parcoursGratuits: boolean; packCentimes: number; parcoursCentimes: number };
let reglagesCache: { t: number; r: Reglages } | null = null;
async function reglagesPros(): Promise<Reglages> {
  if (reglagesCache && Date.now() - reglagesCache.t < 60000) return reglagesCache.r;
  try {
    const r = await fetch(`${SITE_URL}/data/pros-reglages.json`, { headers: { "Cache-Control": "no-cache" } });
    if (r.ok) {
      const j = await r.json();
      const res = { actif: j.paiement_au_contact === true, prix: Math.max(1, n(j.prix_contact_centimes) || 200),
        parcoursGratuits: j.parcours_gratuits === true,
        packCentimes: n(j.pack_centimes) || Number(env("PACK_MONTANT_CENTIMES", "999")) || 999,
        parcoursCentimes: n(j.parcours_centimes) || 1990 };
      reglagesCache = { t: Date.now(), r: res };
      return res;
    }
  } catch (_) { /* site injoignable : éteint par défaut */ }
  return { actif: false, prix: 200, parcoursGratuits: false,
    packCentimes: Number(env("PACK_MONTANT_CENTIMES", "999")) || 999, parcoursCentimes: 1990 };
}

async function soldeContacts(uid: string) {
  const { data } = await db(`achats_contacts?user_id=eq.${uid}&select=credits`);
  const achetes = ((data ?? []) as { credits: number }[]).reduce((s, x) => s + n(x.credits), 0);
  const utilises = await compte(`reponses_demandes?user_id=eq.${uid}&credit=eq.true&select=id`);
  return { achetes, utilises, solde: Math.max(0, achetes - utilises) };
}

async function contacts(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const r = await reglagesPros();
  const sid = String(body.session_id ?? "");
  if (sid) {
    if (!/^cs_[A-Za-z0-9_]{10,250}$/.test(sid)) throw new Refus("Paiement introuvable.", 404);
    const key = env("STRIPE_SECRET_KEY");
    if (!key) throw new Refus("La vérification du paiement n'est pas encore branchée. Écris-nous : on ajoute tes crédits à la main.", 503);
    const s = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sid}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!s.ok) throw new Refus("Paiement introuvable chez Stripe.", 404);
    const x = await s.json();
    if (x.client_reference_id !== `contacts-${u.id}`) {
      throw new Refus("Ce paiement n'a pas été fait avec ce compte. Connecte-toi avec le compte qui a payé.", 403);
    }
    if (x.payment_status !== "paid") throw new Refus("Ce paiement n'est pas encore validé. Réessaie dans quelques minutes.", 409);
    const credits = Math.floor(n(x.amount_total) / r.prix);
    if (credits > 0) {
      await db("achats_contacts?on_conflict=session_id", {
        method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify({ session_id: sid, user_id: u.id, credits, montant: n(x.amount_total) }),
      });
    }
  }
  return reply(200, { ok: true, actif: r.actif, prix_centimes: r.prix, ...await soldeContacts(u.id) });
}

// ---------------------------------------------------------------- examens blancs du code
// Un seul paiement (EXAMENS_MONTANT_CENTIMES, 400 par défaut : site.json prix_examens_code) débloque tous les examens
// payants, présents et à venir. Paiement Stripe avec client_reference_id=examens-<compte>, noté dans achats_examens.
// Les questions sont dans la table examens_code (rangées par le robot « Ranger les examens du code »).
const EXAMENS_MIN = () => Number(env("EXAMENS_MONTANT_CENTIMES", "400")) || 400;

async function noterAchatExamens(uid: string, x: Record<string, unknown>) {
  await db("achats_examens?on_conflict=session_id", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({
      session_id: String(x.id), user_id: uid, montant: n(x.amount_total),
      created_at: new Date((n(x.created) || Date.now() / 1000) * 1000).toISOString(),
    }),
  });
}

async function totalExamens(uid: string) {
  const { data } = await db(`achats_examens?user_id=eq.${uid}&select=montant`);
  return ((data ?? []) as { montant: number }[]).reduce((t, l) => t + n(l.montant), 0);
}

// Sans ligne dans achats_examens (retour de Stripe manqué), on cherche dans les derniers paiements Stripe.
async function examensAchetes(u: Utilisateur): Promise<boolean> {
  if (await totalExamens(u.id) >= EXAMENS_MIN()) return true;
  const key = env("STRIPE_SECRET_KEY");
  if (!key) return false;
  const ref = `examens-${u.id}`;
  let apres = "";
  let trouve = false;
  for (let page = 0; page < 3; page++) {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions?limit=100" + (apres ? `&starting_after=${apres}` : ""),
      { headers: { Authorization: `Bearer ${key}` } });
    if (!r.ok) break;
    const j = await r.json();
    const liste = (j.data ?? []) as Record<string, unknown>[];
    for (const x of liste) {
      if (x.client_reference_id !== ref || x.payment_status !== "paid" || n(x.amount_total) <= 0) continue;
      await noterAchatExamens(u.id, x);
      trouve = true;
    }
    if (!j.has_more || !liste.length) break;
    apres = String(liste[liste.length - 1].id);
  }
  return trouve && await totalExamens(u.id) >= EXAMENS_MIN();
}

async function examens(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const sid = String(body.session_id ?? "");
  let paye = false;
  if (sid) {
    if (!/^cs_[A-Za-z0-9_]{10,250}$/.test(sid)) throw new Refus("Paiement introuvable.", 404);
    const key = env("STRIPE_SECRET_KEY");
    if (!key) throw new Refus("La vérification du paiement n'est pas encore branchée. Écris-nous : on débloque tes examens à la main.", 503);
    const s = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sid}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!s.ok) throw new Refus("Paiement introuvable chez Stripe.", 404);
    const x = await s.json();
    if (x.client_reference_id !== `examens-${u.id}`) {
      throw new Refus("Ce paiement n'a pas été fait avec ce compte. Connecte-toi avec le compte qui a payé.", 403);
    }
    if (x.payment_status !== "paid") throw new Refus("Ce paiement n'est pas encore validé. Réessaie dans quelques minutes.", 409);
    if (n(x.amount_total) > 0) await noterAchatExamens(u.id, x);
    paye = true;
  }
  const achete = await examensAchetes(u);
  if (paye && !achete) throw new Refus("Le montant payé ne correspond pas aux examens. Écris-nous, on regarde ça.", 402);
  const { data: liste } = await db("examens_code?select=numero,titre,nb&order=numero");
  const res: Record<string, unknown> = { ok: true, achete, examens: liste ?? [] };
  if (body.numero !== undefined && body.numero !== null && body.numero !== "") {
    if (!achete) throw new Refus("Débloque les examens blancs pour passer celui-ci.", 402);
    const num = Math.trunc(n(body.numero));
    const { data } = await db(`examens_code?numero=eq.${num}&select=numero,titre,questions`);
    if (!data?.[0]) throw new Refus("Cet examen n'existe pas (encore).", 404);
    res.examen = data[0];
  }
  // toutes les questions des examens payants, pour l'entraînement par thème et l'examen tiré au hasard
  if (body.tout === true) {
    if (!achete) throw new Refus("Débloque les examens blancs pour t'entraîner sur toutes les questions.", 402);
    const { data } = await db("examens_code?select=numero,titre,questions&order=numero");
    res.tous = data ?? [];
  }
  return reply(200, res);
}

// ---------------------------------------------------------------- parcours d'entraînement (Pack complet)
// Calculés par le robot « Parcours d'examen » (table parcours_centres). Réservés à l'abonnement (et aux acheteurs du pack
// d'avant le 28 décembre 2026 : parcoursOuverts).
// site.json parcours_gratuits = true (publié dans data/pros-reglages.json) : ouverts à tous, sans compte (période de test).
async function parcours(body: Record<string, unknown>) {
  // vitrine de la page du pack : un aperçu public, sans compte (début du parcours 1 et panneaux autour du départ)
  if (body.apercu === true) return await apercuParcours(String(body.id ?? ""));
  if (!(await reglagesPros()).parcoursGratuits) {
    const u = await utilisateur(body.jeton);
    if (!await parcoursOuverts(u)) throw new Refus("Les parcours d'examen sont dans la formule Pack complet.", 402);
  }
  const id = String(body.id ?? "");
  if (id && body.rues === true) {  // plan des rues pour tracer son propre parcours (chargé seulement à la demande)
    if (!/^[0-9A-Za-z-]{3,80}$/.test(id)) throw new Refus("Centre inconnu.", 404);
    const { data } = await db(`parcours_centres?id=eq.${encodeURIComponent(id)}&select=id,rues`);
    if (!data?.[0]?.rues) throw new Refus("Le plan des rues de ce centre n'est pas encore prêt.", 404);
    return reply(200, { ok: true, rues: data[0].rues });
  }
  if (id) {
    if (!/^[0-9A-Za-z-]{3,80}$/.test(id)) throw new Refus("Centre inconnu.", 404);
    const { data } = await db(`parcours_centres?id=eq.${encodeURIComponent(id)}&select=id,donnees,updated_at`);
    if (!data?.[0]) throw new Refus("Pas encore de parcours pour ce centre.", 404);
    return reply(200, { ok: true, centre: data[0] });
  }
  const { data } = await db("parcours_centres?select=id,departement,ville,lieu,nb,updated_at&nb=gt.0&order=departement,ville");
  return reply(200, { ok: true, centres: data ?? [] });
}

// Aperçu pour ceux qui n'ont pas le pack : le début du parcours 1 (APERCU_METRES), ses étapes et ses panneaux sur ce bout,
// les panneaux du secteur à moins de APERCU_RAYON du départ, et la liste des parcours (nom, durée, ce qu'ils contiennent).
// Jamais le reste du tracé, ni les liens Google Maps, ni le plan des rues : ils restent réservés au pack.
const APERCU_METRES = 1300, APERCU_RAYON = 1000;
type Etape = { d?: number; x?: number; y?: number; t?: string; txt?: string; m?: number };
async function apercuParcours(id: string) {
  if (!/^[0-9A-Za-z-]{3,80}$/.test(id)) throw new Refus("Centre inconnu.", 404);
  const { data } = await db(`parcours_centres?id=eq.${encodeURIComponent(id)}&select=id,donnees`);
  const d = (data?.[0]?.donnees ?? {}) as Record<string, any>;
  const ps = (Array.isArray(d.parcours) ? d.parcours : []) as Record<string, any>[];
  if (!ps.length) throw new Refus("Pas encore de parcours pour ce centre.", 404);
  const carte = (d.carte ?? {}) as Record<string, any>;
  const dep = (Array.isArray(carte.depart) ? carte.depart : [0, 0]).map(Number);
  let origine = carte.origine;
  if (!Array.isArray(origine)) {  // anciens calculs : origine retrouvée par le départ du lien Google Maps (comme le site)
    const m = /origin=(-?[\d.]+),(-?[\d.]+)/.exec(String(ps[0].gmaps ?? ""));
    if (!m) throw new Refus("Aperçu indisponible pour ce centre.", 404);
    const lat0 = +m[1] + dep[1] / 110540;
    origine = [lat0, +m[2] - dep[0] / (Math.cos(lat0 * Math.PI / 180) * 111320)];
  }
  // tracé « M x y l dx dy … » en mètres : on le coupe à APERCU_METRES
  const p0 = ps[0];
  const re = /([Ml])(-?\d+) (-?\d+)/g;
  let m: RegExpExecArray | null, x = 0, y = 0, fait = 0, chemin = "";
  while ((m = re.exec(String(p0.d ?? "")))) {
    if (m[1] === "M") { x = +m[2]; y = +m[3]; chemin = `M${x} ${y}`; continue; }
    const dx = +m[2], dy = +m[3], l = Math.hypot(dx, dy);
    if (fait + l >= APERCU_METRES) {
      const k = l ? (APERCU_METRES - fait) / l : 0;
      const cx = Math.round(dx * k), cy = Math.round(dy * k);
      chemin += `l${cx} ${cy}`; x += cx; y += cy; fait = APERCU_METRES;
      break;
    }
    chemin += `l${dx} ${dy}`; x += dx; y += dy; fait += l;
  }
  const garde = (e: Etape) => ({ d: Number(e.d) || 0, x: Number(e.x) || 0, y: Number(e.y) || 0, t: String(e.t ?? ""), txt: String(e.txt ?? "") });
  // m = 1 : petits panneaux montrés sans annonce (passages piétons…), réservés aux parcours complets
  const sur = (l: unknown) => (Array.isArray(l) ? l : []).filter((e: Etape) => (Number(e.d) || 0) <= fait && !e.m).map(garde);
  const zone = (Array.isArray(d.zone) ? d.zone : []).filter((z: unknown[]) =>
    Array.isArray(z) && Math.hypot(Number(z[0]) - dep[0], Number(z[1]) - dep[1]) <= APERCU_RAYON);
  const c = (d.centre ?? {}) as Record<string, unknown>;
  return reply(200, { ok: true, apercu: true, centre: { id, donnees: {
    centre: { id: c.id, dep: c.dep, ville: c.ville, lieu: c.lieu, precision: c.precision },
    carte: { origine, depart: dep },
    zone,
    parcours: [{ nom: p0.nom, km: p0.km, min: p0.min, d: chemin, etapes: sur(p0.etapes), points: sur(p0.points) }],
    fin: [x, y], metres: Math.round(fait),
    liste: ps.map((p) => ({ nom: p.nom, km: p.km, min: p.min, resume: p.resume ?? {} })),
  } } });
}

async function lienPack(secondes: number) {
  const fichier = env("PACK_FICHIER", "pack-candidat-libre.pdf");
  const sign = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/pack/${encodeURIComponent(fichier)}`, {
    method: "POST", headers: authHeaders(), body: JSON.stringify({ expiresIn: secondes }),
  });
  if (!sign.ok) {
    console.error("Stockage", sign.status, await sign.text());
    throw new Refus("Le pack n'est pas disponible pour le moment. Écris-nous, on te l'envoie.", 503);
  }
  const { signedURL } = await sign.json();
  return `${SUPABASE_URL}/storage/v1${signedURL}`;
}

async function sendEmail(message: Record<string, unknown>) {
  const key = env("RESEND_API_KEY");
  if (!key) return false;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env("ALERTES_EXPEDITEUR", "Créno <onboarding@resend.dev>"), ...message, html: avecLogo(String(message.html ?? "")) }),
  });
  if (!res.ok) console.error("Resend", res.status, await res.text());
  return res.ok;
}

// ---------------------------------------------------------------- actions
async function moi(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const p = await profil(u);
  const [achat, abo, alertes, demandes, liens, envoyees, dossiers] = await Promise.all([
    packAchete(u, p.type === "eleve"),
    p.type === "eleve" ? abonnementDu(u) : Promise.resolve(null),
    // « Arrêter » : le lien de désabonnement de chaque alerte (le même que dans les e-mails), jamais le jeton seul.
    db(`abonnes_alertes?user_id=eq.${u.id}&select=departement,statut,plan,expire_le,created_at,token&order=created_at.desc`)
      .then((r) => ((r.data ?? []) as Array<Record<string, unknown>>).map(({ token, ...a }) => ({
        ...a, arreter: a.statut === "actif" || a.statut === "en_attente" ? `${SITE_URL}/alertes/desabonner/?t=${token}` : null,
      }))),
    db(`demandes_pros?user_id=eq.${u.id}&select=id,created_at,besoin,departement,ville,statut,nb_reponses,token,budget,heures,quand&order=created_at.desc&limit=20`)
      .then((r) => r.data ?? []),
    db(`liens_pros?user_id=eq.${u.id}&select=id,created_at,pro_ref,nom,departement,statut&order=created_at`).then((r) => r.data ?? []),
    // Pros : les réponses qu'ils ont envoyées aux demandes d'élèves (l'élève leur répond ensuite par e-mail ou téléphone)
    p.type === "pro"
      ? db(`reponses_demandes?user_id=eq.${u.id}&select=created_at,pro_nom,message,demandes_pros(besoin,ville,departement,statut)` +
        "&order=created_at.desc&limit=30").then((r) => r.data ?? [])
      : Promise.resolve([]),
    p.type === "eleve"
      ? db(`dossiers_ddt?user_id=eq.${u.id}&select=created_at,departement,traite&order=created_at.desc&limit=10`)
        .then((r) => r.data ?? []).catch(() => [])
      : Promise.resolve([]),
  ]);
  // Démarches pour demander une place, département par département : réservées aux acheteurs du pack
  const ddt = achat?.ddt
    ? await db("ddt_demarches?select=departement,fiche,maj_le&order=departement").then((r) => r.data ?? []).catch(() => [])
    : [];
  // Réponses des pros aux demandes de l'élève
  const ids = (demandes as { id: number }[]).map((d) => d.id);
  const reponses = ids.length
    ? (await db(`reponses_demandes?demande_id=in.(${ids.join(",")})&select=demande_id,created_at,pro_type,pro_nom,contact,message,prix,accepte,conversation_id&order=created_at`)).data ?? []
    : [];
  for (const d of demandes as Record<string, unknown>[]) {
    d.reponses = (reponses as Record<string, unknown>[]).filter((r) => r.demande_id === d.id);
  }
  // Chiffres de chaque établissement vérifié (les mêmes que dans le rapport envoyé aux pros)
  for (const l of liens as Record<string, unknown>[]) {
    if (l.statut !== "verifie") continue;
    const p2 = String(l.pro_ref);
    const [mois, reponsesPro] = await Promise.all([
      rpc("stats_pro", { p: p2 }).then((r) => r ?? []),
      compte(`reponses_demandes?pro_ref=eq.${p2}&select=id`),
    ]);
    l.mois = (mois as Record<string, unknown>[]).map((m) => ({
      mois: m.mois, personnes_action: n(m.personnes_action), ouvert: n(m.ouvert), carte: n(m.carte), site: n(m.site),
      email: n(m.email), message: n(m.message), reserver: n(m.reserver),
    }));
    l.reponses_demandes = reponsesPro;
    l.rapport = await lienRapport(p2, l.departement);
  }
  return reply(200, {
    ok: true,
    user: { email: u.email, cree: u.cree },
    profil: { type: p.type, pro_type: p.pro_type, prenom: p.prenom ?? null, telephone: p.telephone ?? null, departement: p.departement ?? null },
    pack: achat ? { achete: true, date: achat.created_at, ddt: achat.ddt, ancien: achat.ancien } : { achete: false },
    abonnement: vueAbo(abo, (await reglagesPros()).parcoursCentimes),
    alertes, demandes, liens, reponses_envoyees: envoyees, dossiers, ddt,
    emails: !!env("RESEND_API_KEY"),
    // Alertes gratuites : pas de date de fin à montrer (la tâche du jour les prolonge toute seule).
    alertes_payantes: !!env("ALERTES_LIEN_STRIPE"),
  });
}

async function majProfil(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  await profil(u);
  const prenom = clean(body.prenom, 60);
  const telephone = clean(body.telephone, 20);
  const departement = String(body.departement ?? "").toUpperCase() || null;
  if (telephone && !TELEPHONE.test(telephone)) throw new Refus("Ce numéro de téléphone n'est pas valide.");
  if (departement && !DEPARTEMENT.test(departement)) throw new Refus("Choisis un département de la liste.");
  await db(`profils?user_id=eq.${u.id}`, { method: "PATCH", body: JSON.stringify({ prenom, telephone, departement }) });
  return reply(200, { ok: true });
}

// Le guide : acheté avec le pack, ou compris dans l'abonnement en cours.
async function guideOuvert(u: Utilisateur) {
  if (await packAchete(u)) return true;
  return aboActif(await abonnementDu(u), (await reglagesPros()).parcoursCentimes);
}

async function pack(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  if (!await guideOuvert(u)) throw new Refus("Aucun achat du pack sur ce compte. Si tu l'as acheté avec un autre compte, connecte-toi avec celui-là.", 404);
  return reply(200, { ok: true, url: await lienPack(3600) });
}

async function packEmail(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  if (!await guideOuvert(u)) throw new Refus("Aucun achat du pack sur ce compte.", 404);
  if (!env("RESEND_API_KEY")) {
    throw new Refus("L'envoi par e-mail n'est pas encore disponible. Télécharge ton pack avec le bouton « Télécharger ».", 503);
  }
  const url = await lienPack(7 * 86400);
  const ok = await sendEmail({
    to: [u.email], subject: "Ton Pack candidat libre",
    html: `<div style="font-family:Arial,sans-serif;color:#1A1F25;max-width:540px;line-height:1.5">
      <p style="font-size:20px;font-weight:bold">Ton Pack candidat libre</p>
      <p>Voici ton lien de téléchargement. Il marche pendant 7 jours. Tu peux en redemander un à tout moment depuis ton compte Créno.</p>
      <p><a href="${esc(url)}" style="display:inline-block;background:#0A4F8F;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none;font-weight:bold">Télécharger le pack</a></p>
      <p style="color:#55606B;font-size:13px">Usage personnel : merci de ne pas partager ce lien.</p></div>`,
    text: `Ton Pack candidat libre (lien valable 7 jours) : ${url}`,
  });
  if (!ok) throw new Refus("L'e-mail n'a pas pu partir. Télécharge ton pack avec le bouton « Télécharger ».", 503);
  return reply(200, { ok: true });
}

// ---------------------------------------------------------------- demande de place préparée (pack)
const DELAI_DOSSIER = Number(env("DOSSIER_DELAI_JOURS", "7")) || 7;
const ouiNon = (v: unknown) => v === true || v === "oui" ? true : v === false || v === "non" ? false : null;

async function dossier(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const p = await profil(u);
  if (p.type !== "eleve") throw new Refus("Cette demande est réservée aux comptes élèves.");
  const achat = await packAchete(u);
  if (!achat) throw new Refus("La demande de place préparée fait partie de la formule Pack candidat libre + DDT. Prends-la pour l'utiliser.", 402);
  if (!achat.ddt) {
    throw new Refus("La demande de place préparée fait partie de la formule Pack candidat libre + DDT. Écris-nous pour y passer : tu ne paies que la différence.", 402);
  }
  const departement = String(body.departement ?? "").toUpperCase();
  if (!DEPARTEMENT.test(departement)) throw new Refus("Choisis ton département.");
  const depuis = new Date(Date.now() - 86400000).toISOString();
  const { data: recents } = await db(`dossiers_ddt?user_id=eq.${u.id}&created_at=gte.${depuis}&select=id`);
  if ((recents ?? []).length >= 3) throw new Refus("Tu as déjà envoyé plusieurs demandes aujourd'hui. On s'en occupe : réessaie demain si besoin.", 429);
  const row = {
    user_id: u.id, email: u.email, departement, ville: clean(body.ville, 80),
    code_ok: ouiNon(body.code_ok), libre_ok: ouiNon(body.libre_ok), accompagnateur_ok: ouiNon(body.accompagnateur_ok),
    voiture_ok: ouiNon(body.voiture_ok), appris_proches: ouiNon(body.appris_proches),
    autres_departements: clean(body.autres_departements, 200), message: clean(body.message, 1000),
  };
  await db("dossiers_ddt", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(row) });
  const admin = env("ADMIN_EMAIL");
  if (admin) {
    const oui = (b: boolean | null) => b === null ? "?" : b ? "oui" : "non";
    await sendEmail({
      to: [admin], reply_to: u.email, subject: `[Créno] Demande de place à préparer : ${departement}`,
      html: `<p>Un acheteur du pack attend sa demande de place préparée (délai annoncé : ${DELAI_DOSSIER} jours).</p>
        <p>Compte : ${esc(u.email)}<br>Département : ${esc(departement)}${row.ville ? `, ${esc(row.ville)}` : ""}<br>
        Code et NEPH : ${oui(row.code_ok)} · Plus en auto-école : ${oui(row.libre_ok)} · Accompagnateur : ${oui(row.accompagnateur_ok)}<br>
        Voiture double commande : ${oui(row.voiture_ok)} · Appris avec des proches : ${oui(row.appris_proches)}<br>
        Autres départements : ${esc(row.autres_departements ?? "aucun")}</p>
        ${row.message ? `<p>« ${esc(row.message)} »</p>` : ""}
        <p>Réponds à cet e-mail pour lui envoyer sa demande, puis clique « Envoyé » dans <a href="${SITE_URL}/admin/">ton tableau de bord</a>.</p>`,
      text: `Demande de place à préparer pour ${u.email} (${departement}). Tableau de bord : ${SITE_URL}/admin/`,
    });
  }
  return reply(200, { ok: true, delai: DELAI_DOSSIER });
}

async function places(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const p = await profil(u);
  let dep = String(body.departement ?? "").toUpperCase();
  if (!DEPARTEMENT.test(dep)) {
    const { data } = await db(`abonnes_alertes?user_id=eq.${u.id}&select=departement&order=created_at.desc&limit=1`);
    dep = data?.[0]?.departement ?? p.departement ?? "";
  }
  if (!DEPARTEMENT.test(dep)) return reply(200, { ok: true, departement: null, places: [] });
  const depuis = new Date(Date.now() - 30 * 86400000).toISOString();
  const { data } = await db(`signalements?departement=eq.${dep}&valide=eq.true&created_at=gte.${depuis}` +
    "&select=created_at,centre,creneau,details&order=created_at.desc&limit=100");
  return reply(200, { ok: true, departement: dep, places: data ?? [] });
}

async function lier(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const p = await profil(u);
  if (p.type !== "pro") throw new Refus("Seuls les comptes pros peuvent relier un établissement.", 403);
  if (await compte(`liens_pros?user_id=eq.${u.id}&select=id`) >= MAX_LIENS) throw new Refus("Tu as déjà relié 5 établissements. Écris-nous pour en ajouter.");
  const type = String(body.pro_type ?? p.pro_type ?? "");
  const departement = String(body.departement ?? "").toUpperCase();
  if (!DEPARTEMENT.test(departement)) throw new Refus("Choisis ton département.");
  let proRef = "", nom = "";
  if (type === "auto-ecole") {
    const id = String(body.auto_ecole_id ?? "");
    if (!AGREMENT.test(id)) throw new Refus("Choisis ton auto-école dans la liste officielle.");
    const res = await fetch(`${SITE_URL}/data/departements/${departement}.json`);
    const ae = res.ok ? ((await res.json()).ecoles ?? []).find((e: { id: string }) => e.id === id) : null;
    if (!ae) throw new Refus("Cette auto-école n'est pas dans la liste officielle de ce département.");
    proRef = `ae-${ae.id}`;
    nom = `${ae.nom} (${ae.ville})`;
  } else if (type === "loueur" || type === "moniteur") {
    const brut = clean(body.nom, 120);
    if (!brut || brut.length < 2) throw new Refus(type === "loueur" ? "Indique le nom de ton agence." : "Indique ton nom et ton auto-école de rattachement.");
    proRef = `${type}-${slug(brut).slice(0, 60)}`;
    nom = brut;
  } else {
    throw new Refus("Dis-nous si tu es une auto-école, un moniteur ou un loueur.");
  }
  await db("liens_pros?on_conflict=user_id,pro_ref", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ user_id: u.id, pro_ref: proRef, nom, departement }),
  });
  const admin = env("ADMIN_EMAIL");
  if (admin) {
    await sendEmail({
      to: [admin], subject: `[Créno] Un pro veut relier son compte : ${nom}`,
      html: `<p><strong>${esc(nom)}</strong> (${esc(type)}, ${esc(departement)})<br>Compte : ${esc(u.email)}</p>
        <p>Vérifie que c'est bien lui (appelle l'établissement), puis valide dans <a href="${SITE_URL}/admin/">ton tableau de bord</a>, rubrique « À traiter ».</p>`,
      text: `${nom} (${type}, ${departement}) veut relier son compte ${u.email}. Valide dans ${SITE_URL}/admin/`,
    });
  }
  return reply(200, { ok: true, pro_ref: proRef, nom });
}

async function supprimer(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  if (body.confirmation !== "SUPPRIMER") throw new Refus("Écris SUPPRIMER pour confirmer.");
  // Abonnement en cours : arrêté tout de suite chez Stripe, sinon il serait encore prélevé après la suppression du compte.
  const { data: abos } = await db(`abonnements?user_id=eq.${u.id}&select=id,statut`);
  for (const a of (abos ?? []) as { id: string; statut: string }[]) {
    if (a.id.startsWith("offert-") || !ABO_STATUTS_OK.has(a.statut)) continue;
    try { await stripe(`subscriptions/${a.id}`, { method: "DELETE" }); } catch (e) {
      console.error("Abonnement non arrêté", a.id, e);
      throw new Refus("Ton abonnement n'a pas pu être arrêté chez Stripe, donc ton compte n'est pas supprimé. Réessaie dans quelques minutes ou écris-nous.", 502);
    }
  }
  // Données personnelles rattachées au compte : supprimées. Le reste (profil, liens) part avec le compte.
  await db(`demandes_pros?user_id=eq.${u.id}`, { method: "DELETE" });
  await db(`abonnes_alertes?user_id=eq.${u.id}`, { method: "DELETE" });
  await db(`dossiers_ddt?user_id=eq.${u.id}`, { method: "DELETE" }).catch((e) => console.error("Dossiers", e));
  await db(`avis_moniteurs?user_id=eq.${u.id}`, { method: "DELETE" }).catch((e) => console.error("Avis", e));
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers: authHeaders() });
  if (!res.ok) {
    console.error("Suppression du compte", res.status, await res.text());
    throw new Error("Suppression impossible");
  }
  return reply(200, { ok: true });
}

// ---------------------------------------------------------------- avis des élèves sur les moniteurs
const PRESTATIONS = ["heures", "bilan", "examen-blanc", "parcours", "presentation", "autre"];
const MAX_AVIS_JOUR = 5;
type Moniteur = { id: string; nom: string; dep: string; ville: string; proposition?: number | null };

async function moniteursIndex(): Promise<Moniteur[]> {
  const res = await fetch(`${SITE_URL}/data/moniteurs-index.json`, { headers: { "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error(`Liste des moniteurs : ${res.status}`);
  return await res.json();
}
// Le compte pro d'un moniteur : celui qui a envoyé sa demande de vitrine (champ proposition de data/pros.json).
async function compteDuMoniteur(m: Moniteur): Promise<string | null> {
  const id = Number(m.proposition);
  if (!Number.isInteger(id) || id <= 0) return null;
  const { data } = await db(`pros_proposes?id=eq.${id}&select=user_id`);
  return data?.[0]?.user_id ?? null;
}
// « Mis en relation par Créno » : ce moniteur a répondu à une demande publiée par cet élève sur Créno.
async function misEnRelation(eleve: string, moniteurUid: string | null) {
  if (!moniteurUid) return false;
  const { data } = await db(`reponses_demandes?user_id=eq.${moniteurUid}&select=demande_id&limit=500`);
  const ids = ((data ?? []) as Array<{ demande_id: number }>).map((r) => Number(r.demande_id)).filter((x) => x > 0);
  if (!ids.length) return false;
  return await compte(`demandes_pros?id=in.(${ids.join(",")})&user_id=eq.${eleve}&select=id`) > 0;
}
function moisParis(decalage = 0) {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Paris" }));
  d.setDate(1);
  d.setMonth(d.getMonth() + decalage);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

async function deposerAvis(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const p = await profil(u);
  if (p.type === "pro") throw new Refus("Les avis sont réservés aux comptes élèves.", 403);
  const m = (await moniteursIndex()).find((x) => x.id === String(body.moniteur ?? ""));
  if (!m) throw new Refus("Choisis un moniteur dans la liste.");
  const note = Number(body.note);
  if (!Number.isInteger(note) || note < 1 || note > 5) throw new Refus("Choisis une note, de 1 à 5 étoiles.");
  const prestation = String(body.prestation ?? "");
  if (!PRESTATIONS.includes(prestation)) throw new Refus("Choisis le type de cours.");
  const experience = String(body.experience ?? "");
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(experience)) throw new Refus("Indique le mois de ton cours.");
  if (experience > moisParis()) throw new Refus("Le mois du cours ne peut pas être dans le futur.");
  if (experience < moisParis(-24)) throw new Refus("Les avis portent sur des cours de moins de 2 ans.");
  if (body.atteste !== true) throw new Refus("Coche l'attestation : il faut avoir pris au moins un cours avec ce moniteur.");
  const texte = clean(body.texte, 800);
  const auteur = clean(body.auteur, 40);
  const uidMoniteur = await compteDuMoniteur(m);
  if (uidMoniteur && uidMoniteur === u.id) throw new Refus("Tu ne peux pas noter ta propre vitrine.", 403);
  const hier = new Date(Date.now() - 86400000).toISOString();
  if (await compte(`avis_moniteurs?user_id=eq.${u.id}&or=(created_at.gte.${hier},modifie_le.gte.${hier})&select=id`) >= MAX_AVIS_JOUR) {
    throw new Refus("Tu as déjà envoyé plusieurs avis aujourd'hui : réessaie demain.", 429);
  }
  const contactCreno = await misEnRelation(u.id, uidMoniteur).catch((e) => { console.error("Mise en relation", e); return false; });
  const ligne = { note, prestation, experience, texte, auteur, atteste: true, contact_creno: contactCreno,
                  statut: "en_attente", motif: null, traite_le: null };
  const { data: ancien } = await db(`avis_moniteurs?user_id=eq.${u.id}&moniteur=eq.${encodeURIComponent(m.id)}&select=id,statut`);
  if (ancien?.[0]) {
    await db(`avis_moniteurs?id=eq.${ancien[0].id}`, { method: "PATCH",
      body: JSON.stringify({ ...ligne, modifie_le: new Date().toISOString() }) });
  } else {
    await db("avis_moniteurs", { method: "POST", body: JSON.stringify({ ...ligne, user_id: u.id, moniteur: m.id }) });
  }
  const admin = env("ADMIN_EMAIL");
  if (admin) {
    await sendEmail({
      to: admin, subject: `Avis à contrôler : ${m.nom} (${"★".repeat(note)}${"☆".repeat(5 - note)})`,
      html: `<p>${ancien?.[0] ? "Avis modifié" : "Nouvel avis"} sur <strong>${esc(m.nom)}</strong> (${esc(m.ville)}, ${esc(m.dep)}) : ` +
        `${note}/5, ${esc(prestation)}, cours en ${esc(experience)}${contactCreno ? ", mis en relation par Créno" : ""}.</p>` +
        (texte ? `<p>« ${esc(texte)} »</p>` : "") +
        `<p>Publie-le ou refuse-le (avec le motif) dans le tableau de bord : ${SITE_URL}/admin/</p>`,
    }).catch((e) => console.error("E-mail avis", e));
  }
  return reply(200, { ok: true, modifie: !!ancien?.[0], contact_creno: contactCreno });
}

async function mesAvis(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const [{ data }, liste] = await Promise.all([
    db(`avis_moniteurs?user_id=eq.${u.id}&select=id,created_at,modifie_le,moniteur,note,texte,auteur,prestation,experience,` +
      "statut,motif,publie_le,reponse,reponse_le&order=created_at.desc"),
    moniteursIndex().catch(() => [] as Moniteur[]),
  ]);
  const noms = new Map(liste.map((m) => [m.id, m]));
  return reply(200, { ok: true, avis: ((data ?? []) as Array<Record<string, unknown>>).map((a) => ({
    ...a, moniteur_nom: noms.get(String(a.moniteur))?.nom ?? a.moniteur, moniteur_existe: noms.has(String(a.moniteur)),
  })) });
}

async function supprimerAvis(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) throw new Refus("Avis inconnu.");
  await db(`avis_moniteurs?id=eq.${id}&user_id=eq.${u.id}`, { method: "DELETE" });
  return reply(200, { ok: true });
}

// Les vitrines de ce compte pro : celles dont la proposition de vitrine vient de lui.
async function mesVitrines(u: Utilisateur) {
  const liste = (await moniteursIndex()).filter((m) => Number(m.proposition) > 0);
  if (!liste.length) return [];
  const { data } = await db(`pros_proposes?id=in.(${liste.map((m) => Number(m.proposition)).join(",")})&user_id=eq.${u.id}&select=id`);
  const miennes = new Set(((data ?? []) as Array<{ id: number }>).map((r) => Number(r.id)));
  return liste.filter((m) => miennes.has(Number(m.proposition)));
}

async function avisRecus(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const vitrines = await mesVitrines(u);
  if (!vitrines.length) return reply(200, { ok: true, vitrines: [], avis: [] });
  const ids = vitrines.map((m) => encodeURIComponent(m.id)).join(",");
  const [{ data }, attente] = await Promise.all([
    db(`avis_moniteurs?moniteur=in.(${ids})&statut=eq.publie&select=id,moniteur,note,texte,auteur,prestation,experience,` +
      "publie_le,modifie_le,contact_creno,reponse,reponse_le&order=publie_le.desc"),
    compte(`avis_moniteurs?moniteur=in.(${ids})&statut=eq.en_attente&select=id`),
  ]);
  return reply(200, { ok: true, vitrines, avis: data ?? [], en_attente: attente });
}

async function repondreAvis(body: Record<string, unknown>) {
  const u = await utilisateur(body.jeton);
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) throw new Refus("Avis inconnu.");
  const vitrines = new Set((await mesVitrines(u)).map((m) => m.id));
  const { data } = await db(`avis_moniteurs?id=eq.${id}&statut=eq.publie&select=id,moniteur`);
  if (!data?.[0] || !vitrines.has(data[0].moniteur)) throw new Refus("Tu ne peux répondre qu'aux avis publiés sur ta vitrine.", 403);
  const reponse = clean(body.reponse, 600);
  await db(`avis_moniteurs?id=eq.${id}`, { method: "PATCH",
    body: JSON.stringify({ reponse, reponse_le: reponse ? new Date().toISOString() : null }) });
  const admin = env("ADMIN_EMAIL");
  if (admin && reponse) {
    await sendEmail({ to: admin, subject: `Réponse d'un moniteur à un avis (${data[0].moniteur})`,
      html: `<p>${esc(reponse)}</p><p>Elle sera publiée à la prochaine mise à jour du site. Tu peux la retirer depuis le tableau de bord.</p>` })
      .catch((e) => console.error("E-mail réponse", e));
  }
  return reply(200, { ok: true });
}

// ---------------------------------------------------------------- point d'entrée
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { erreur: "Méthode non autorisée." });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return reply(400, { erreur: "Requête invalide." });
  }
  try {
    switch (body.action) {
      case "moi": return await moi(body);
      case "profil": return await majProfil(body);
      case "pack": return await pack(body);
      case "pack_email": return await packEmail(body);
      case "places": return await places(body);
      case "dossier": return await dossier(body);
      case "lier": return await lier(body);
      case "supprimer": return await supprimer(body);
      case "contacts": return await contacts(body);
      case "examens": return await examens(body);
      case "parcours": return await parcours(body);
      case "abonnement": return await abonnement(body);
      case "conversations": return await conversations(body);
      case "conversation": return await conversation(body);
      case "ecrire": return await ecrire(body);
      case "contacter": return await contacter(body);
      case "non_lus": return await nonLus(body);
      case "bloquer": return await bloquer(body);
      case "signaler": return await signaler(body);
      case "avis": return await deposerAvis(body);
      case "mes_avis": return await mesAvis(body);
      case "avis_supprimer": return await supprimerAvis(body);
      case "avis_recus": return await avisRecus(body);
      case "avis_reponse": return await repondreAvis(body);
      default: return reply(400, { erreur: "Action inconnue." });
    }
  } catch (e) {
    if (e instanceof Refus) return reply(e.status, { erreur: e.message });
    console.error(e);
    return reply(500, { erreur: "Une erreur est survenue. Réessaie dans quelques minutes." });
  }
});
