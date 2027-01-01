// Créno : demandes d'élèves et formulaires des pros (fonction serveur Supabase, Deno).
//
// Le site appelle cette fonction en POST avec un JSON { action, ... } :
// Les actions demande, repondre et les formulaires des pros demandent { jeton } : le jeton de connexion du compte.
//   demande    { besoin, departement, budget, heures?, quand?, boite?, precisions?, ville?, disponibilites?, email,
//                telephone?, partage_tel?, consentement }
//              -> un élève publie sa demande AVEC SON PRIX. Elle apparaît chez les pros SANS son nom ni son contact.
//   liste      { departement? }  -> demandes ouvertes, sans aucun contact (onglet « Demandes des élèves » des annonces)
//   repondre   { demande, pro_type, departement_pro, auto_ecole_id? | loueur?, nom?, accepte | prix, contact?, message?, engagement }
//              -> un pro accepte le prix de l'élève ou propose le sien : une conversation s'ouvre dans la messagerie
//                 Créno (table conversations), l'élève est prévenu par e-mail, et tu es prévenu.
//   offres     { departement?, type? } -> offres publiées par les pros, encore valables (onglet « Offres des pros »)
//   offre_publier { lien, type, titre, description?, prix, unite, heures?, boite?, villes?, fin, engagement }
//              -> un compte pro dont l'établissement (lien) a été vérifié par Créno publie une offre
//   offre_retirer { id }  -> le pro retire son offre
//   mes_offres {}         -> les offres du compte pro, avec leur état
//   fermer     { t }              -> l'élève ferme sa demande (lien dans ses e-mails)
//   formulaire { type: pro | contact_pro | tarifs | loueur | creno_pro, ... } -> enregistre le formulaire et te prévient par e-mail
//
// Qui peut répondre : une auto-école de la liste officielle (ou un de ses moniteurs), ou un loueur référencé
// sur Créno. 3 réponses au plus par demande, une seule par pro. Une demande reste ouverte 30 jours.
//
// Secrets à définir dans Supabase > Edge Functions > Secrets :
//   SITE_URL            https://creno-tan.vercel.app (la fonction y lit la liste officielle des auto-écoles)
//   RESEND_API_KEY      clé Resend (envoi des e-mails)
//   ALERTES_EXPEDITEUR  expéditeur des e-mails, ex. "Créno <bonjour@creno.fr>"
//   ADMIN_EMAIL         ton e-mail : tu reçois chaque demande, chaque réponse de pro et chaque formulaire
//   CRENO_SEL           la même phrase secrète que pour les autres fonctions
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
const SEL = env("CRENO_SEL") || env("ALERTES_SEL") || SERVICE_KEY.slice(-16);
const BLEU = "#0A4F8F";
const MAX_REPONSES = 3;
const JOURS_OUVERTE = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEPARTEMENT = /^([0-9]{2,3}|2[AB])$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGREMENT = /^[A-Z0-9_]{6,24}$/;
const MAX_OFFRES = 10;
const QUAND: Record<string, string> = {
  "vite": "le plus vite possible", "1-mois": "dans moins d'un mois", "1-3-mois": "dans 1 à 3 mois",
  "3-mois-plus": "dans plus de 3 mois", "date": "il a déjà une date d'examen",
};
const BOITES: Record<string, string> = { manuelle: "boîte manuelle", automatique: "boîte automatique", "les-deux": "boîte manuelle ou automatique" };
const TYPES_OFFRE: Record<string, { nom: string; pour: string[] }> = {
  // Présentation à l'examen : seulement une auto-école (c'est elle qui a les places d'examen ; un moniteur indépendant passe par
  // l'auto-école à laquelle il est rattaché, et un pro ne peut pas être payé pour accompagner un candidat libre).
  "presentation-examen": { nom: "Présentation à l'examen", pour: ["auto-ecole"] },
  "heures": { nom: "Heures de conduite", pour: ["auto-ecole", "moniteur"] },
  "examen-blanc": { nom: "Examen blanc", pour: ["auto-ecole", "moniteur"] },
  "location-voiture": { nom: "Location de voiture à double commande", pour: ["loueur"] },
  "promo-location": { nom: "Bon plan location", pour: ["loueur"] },
};
const BESOINS: Record<string, string> = {
  "examen-blanc": "une évaluation ou un examen blanc",
  "presentation-examen": "être présenté à l'examen par une auto-école",
  "heures": "des heures de conduite avec un moniteur",
  "location-voiture": "louer une voiture à double commande",
};
// Limites anti-abus : [nombre maximum, fenêtre en minutes]
const LIMITES: Record<string, [number, number]> = {
  demande: [3, 60], repondre: [30, 1440], formulaire: [6, 60], offre: [10, 1440],
};

function reply(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", ...extra } });
}

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { apikey: SERVICE_KEY, "Content-Type": "application/json" };
  if (!SERVICE_KEY.startsWith("sb_")) h.Authorization = `Bearer ${SERVICE_KEY}`;
  return h;
}

class Refus extends Error {
  constructor(message: string, public status = 400) { super(message); }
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

async function compte(path: string) {
  const { headers } = await db(path, { headers: { Prefer: "count=exact", Range: "0-0" } });
  return Number((headers.get("content-range") ?? "*/0").split("/")[1]) || 0;
}

function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function clean(s: unknown, max: number) {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
}

function cleanText(s: unknown, max: number) {
  const v = String(s ?? "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return v ? v.slice(0, max) : null;
}

async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function slug(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function jourParis(d = new Date()) {
  return d.toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
}

async function empreinte(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  return await sha256(`${SEL}|${jourParis()}|${ip}|${req.headers.get("user-agent") ?? ""}`);
}

// Refuse si l'appareil a déjà trop agi récemment, sinon note l'action.
async function limiter(emp: string, action: string) {
  const [max, minutes] = LIMITES[action];
  const depuis = new Date(Date.now() - minutes * 60000).toISOString();
  if (await compte(`limites?empreinte=eq.${emp}&action=eq.${action}&created_at=gte.${depuis}&select=id`) >= max) {
    throw new Refus("Tu as déjà envoyé plusieurs formulaires. Réessaie un peu plus tard.", 429);
  }
  await db("limites", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ empreinte: emp, action }) });
}

// ---------------------------------------------------------------- e-mails
const expediteur = () => env("ALERTES_EXPEDITEUR", "Créno <onboarding@resend.dev>");

async function sendEmail(message: Record<string, unknown>) {
  const key = env("RESEND_API_KEY");
  if (!key) return false;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: expediteur(), ...message, html: avecLogo(String(message.html ?? "")) }),
  });
  if (!res.ok) console.error("Resend", res.status, await res.text());
  return res.ok;
}

function bouton(href: string, texte: string) {
  return `<p><a href="${href}" style="display:inline-block;background:${BLEU};color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none;font-weight:bold">${esc(texte)}</a></p>`;
}

function layout(title: string, body: string) {
  return `<div style="font-family:Arial,sans-serif;color:#1A1F25;max-width:540px;line-height:1.5">
    <p style="font-size:20px;font-weight:bold;margin:0 0 12px">${esc(title)}</p>${body}
    <p style="color:#55606B;font-size:13px">Créno, le bon créneau pour ton permis.</p></div>`;
}

// Te prévient (ADMIN_EMAIL) : une ligne par information.
async function prevenirAdmin(sujet: string, lignes: Array<[string, unknown]>) {
  const to = env("ADMIN_EMAIL");
  if (!to) return;
  const rows = lignes.filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `<tr><td style="color:#55606B;padding:4px 12px 4px 0;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("");
  await sendEmail({
    to: [to], subject: `[Créno] ${sujet}`,
    html: layout(sujet, `<table style="border-collapse:collapse;font-size:14px">${rows}</table>
      <p><a href="${SITE_URL}/admin/">Ouvrir le tableau de bord</a></p>`),
    text: `${sujet}\n` + lignes.map(([k, v]) => `${k} : ${v ?? ""}`).join("\n"),
  });
}

// ---------------------------------------------------------------- comptes (Supabase Auth)
type Utilisateur = { id: string; email: string; type: string };
// Vérifie le jeton de connexion envoyé par le site. Renvoie null si absent ou expiré.
async function utilisateur(jeton: unknown): Promise<Utilisateur | null> {
  const t = String(jeton ?? "");
  if (t.length < 20) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${t}` } });
  if (!res.ok) return null;
  const u = await res.json();
  if (!u?.id) return null;
  return { id: u.id, email: String(u.email ?? "").toLowerCase(), type: String(u.user_metadata?.type ?? "eleve") };
}
async function connecte(body: Record<string, unknown>, quoi: string) {
  const u = await utilisateur(body.jeton);
  if (!u) throw new Refus(`Connecte-toi à ton compte pour ${quoi}.`, 401);
  return u;
}

// ---------------------------------------------------------------- vérification des pros
async function autoEcoleOfficielle(dep: string, id: string) {
  if (!DEPARTEMENT.test(dep) || !AGREMENT.test(id)) return null;
  const res = await fetch(`${SITE_URL}/data/departements/${dep}.json`);
  if (!res.ok) return null;
  const data = await res.json();
  return (data.ecoles ?? []).find((e: { id: string }) => e.id === id) ?? null;
}

async function loueurReference(nomSlug: string) {
  const res = await fetch(`${SITE_URL}/data/loueurs.json`);
  if (!res.ok) return null;
  const data = await res.json();
  return (data.loueurs ?? []).find((l: { nom: string }) => slug(l.nom) === nomSlug) ?? null;
}

// ---------------------------------------------------------------- messagerie (aussi dans la fonction compte)
// Une conversation par paire élève / pro (table conversations), ses messages dans la table messages.
async function proVerifie(uid: string, proRef: string) {
  return await compte(`liens_pros?user_id=eq.${uid}&pro_ref=eq.${encodeURIComponent(proRef)}&statut=eq.verifie&select=id`) > 0;
}
// Ouvre (ou reprend) la conversation entre l'élève et le pro. -1 : l'élève l'a bloquée.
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
async function ecrireMessage(conv: number, auteur: "eleve" | "pro", texte: string, contexte?: string) {
  await db("messages", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ conversation_id: conv, auteur, texte: texte.slice(0, 2000), contexte: contexte ? contexte.slice(0, 200) : null }) });
  const { data } = await db(`conversations?id=eq.${conv}&select=non_lu_eleve,non_lu_pro`);
  const champ = auteur === "pro" ? "non_lu_eleve" : "non_lu_pro";
  await db(`conversations?id=eq.${conv}`, { method: "PATCH",
    body: JSON.stringify({ [champ]: (Number(data?.[0]?.[champ]) || 0) + 1, maj_le: new Date().toISOString() }) });
}

// ---------------------------------------------------------------- offres des pros
const proTypeDe = (ref: string) => ref.startsWith("ae-") ? "auto-ecole" : ref.startsWith("moniteur-") ? "moniteur" : ref.startsWith("loueur-") ? "loueur" : "";
const CHAMPS_OFFRE = "id,created_at,pro_type,pro_nom,departement,villes,type,titre,description,prix,unite,heures,boite,fin";

async function offres(body: Record<string, unknown>) {
  const dep = String(body.departement ?? "").toUpperCase();
  const type = String(body.type ?? "");
  const aujourdhui = jourParis();
  const { data } = await db(`offres_pros?statut=eq.publiee&fin=gte.${aujourdhui}` +
    (DEPARTEMENT.test(dep) ? `&departement=eq.${dep}` : "") + (TYPES_OFFRE[type] ? `&type=eq.${type}` : "") +
    `&select=${CHAMPS_OFFRE}&order=created_at.desc&limit=200`);
  return reply(200, { offres: data ?? [] }, { "Cache-Control": "public, max-age=60" });
}

async function liensVerifies(uid: string) {
  const { data } = await db(`liens_pros?user_id=eq.${uid}&statut=eq.verifie&select=pro_ref,nom,departement`);
  return (data ?? []) as { pro_ref: string; nom: string; departement: string | null }[];
}

async function offrePublier(body: Record<string, unknown>, req: Request) {
  if (robot(body)) return reply(200, { ok: true });
  const u = await connecte(body, "publier une offre");
  if (u.type !== "pro") return reply(403, { erreur: "Les offres sont réservées aux comptes pros." });
  const liens = await liensVerifies(u.id);
  if (!liens.length) {
    return reply(403, { erreur: "Relie d'abord ton établissement dans ton compte (Gérer mon compte). Dès que Créno l'a vérifié, tu peux publier tes offres." });
  }
  const lien = liens.find((l) => l.pro_ref === String(body.lien ?? "")) ?? (liens.length === 1 ? liens[0] : null);
  if (!lien) return reply(400, { erreur: "Choisis l'établissement qui publie l'offre." });
  const proType = proTypeDe(lien.pro_ref);
  const type = String(body.type ?? "");
  if (!TYPES_OFFRE[type] || !TYPES_OFFRE[type].pour.includes(proType)) return reply(400, { erreur: "Choisis le type d'offre." });
  const titre = clean(body.titre, 90);
  if (!titre || titre.length < 4) return reply(400, { erreur: "Donne un titre à ton offre (4 caractères au moins)." });
  const prix = Math.round(Number(body.prix));
  if (!Number.isFinite(prix) || prix < 1 || prix > 5000) return reply(400, { erreur: "Indique ton prix en euros (entre 1 et 5 000)." });
  const unite = ["forfait", "heure", "jour"].includes(String(body.unite)) ? String(body.unite) : "";
  if (!unite) return reply(400, { erreur: "Dis si le prix est un forfait, par heure ou par jour." });
  const heures = body.heures === null || body.heures === undefined || body.heures === "" ? null : Math.round(Number(body.heures));
  if (heures !== null && (!Number.isFinite(heures) || heures < 0 || heures > 60)) return reply(400, { erreur: "Le nombre d'heures doit être entre 0 et 60." });
  const fin = String(body.fin ?? "");
  const maxJours = type === "promo-location" ? 31 : 90;
  const tFin = Date.parse(fin + "T12:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fin) || !Number.isFinite(tFin) || fin < jourParis() || tFin > Date.now() + maxJours * 86400000) {
    return reply(400, { erreur: `Choisis jusqu'à quand l'offre est valable (${maxJours} jours au plus).` });
  }
  if (body.engagement !== true) return reply(400, { erreur: "Coche la case d'engagement pour publier." });
  if (await compte(`offres_pros?user_id=eq.${u.id}&statut=eq.publiee&fin=gte.${jourParis()}&select=id`) >= MAX_OFFRES) {
    return reply(409, { erreur: `Tu as déjà ${MAX_OFFRES} offres en ligne. Retire-en une dans ton compte pour en publier une nouvelle.` });
  }
  await limiter(await empreinte(req), "offre");
  const departement = DEPARTEMENT.test(String(body.departement ?? "").toUpperCase()) ? String(body.departement).toUpperCase()
    : (lien.departement ?? "");
  if (!DEPARTEMENT.test(departement)) return reply(400, { erreur: "Choisis le département de ton offre." });
  const row = {
    user_id: u.id, pro_ref: lien.pro_ref, pro_type: proType, pro_nom: lien.nom, departement, villes: clean(body.villes, 160),
    type, titre, description: cleanText(body.description, 800), prix, unite, heures,
    boite: BOITES[String(body.boite ?? "")] ? String(body.boite) : null, fin,
  };
  const { data } = await db("offres_pros", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
  await prevenirAdmin(`Nouvelle offre : ${lien.nom}`, [
    ["Établissement", lien.nom], ["Type", TYPES_OFFRE[type].nom], ["Titre", titre], ["Prix", `${prix} € (${unite})`],
    ["Département", departement], ["Villes", row.villes], ["Valable jusqu'au", fin], ["Description", row.description], ["Compte", u.email],
  ]);
  return reply(200, { ok: true, id: data?.[0]?.id });
}

async function offreRetirer(body: Record<string, unknown>) {
  const u = await connecte(body, "retirer ton offre");
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return reply(400, { erreur: "Offre introuvable." });
  await db(`offres_pros?id=eq.${id}&user_id=eq.${u.id}`, { method: "PATCH", body: JSON.stringify({ statut: "retiree" }) });
  return reply(200, { ok: true });
}

async function mesOffres(body: Record<string, unknown>) {
  const u = await connecte(body, "voir tes offres");
  const [{ data }, liens] = await Promise.all([
    db(`offres_pros?user_id=eq.${u.id}&select=${CHAMPS_OFFRE},statut,motif&order=created_at.desc&limit=50`),
    liensVerifies(u.id),
  ]);
  return reply(200, { offres: data ?? [], liens, max: MAX_OFFRES });
}

// ---------------------------------------------------------------- actions
async function demande(body: Record<string, unknown>, req: Request) {
  if (robot(body)) {
    console.log("Robot ignoré : demande");
    return reply(200, { ok: true });
  }
  const besoin = String(body.besoin ?? "");
  const departement = String(body.departement ?? "").toUpperCase();
  const u = await connecte(body, "publier ta demande");
  const email = String(body.email || u.email).trim().toLowerCase();
  const telephone = clean(body.telephone, 30);
  if (!BESOINS[besoin]) return reply(400, { erreur: "Choisis ce dont tu as besoin." });
  if (!DEPARTEMENT.test(departement)) return reply(400, { erreur: "Choisis un département." });
  if (!EMAIL.test(email) || email.length > 200) return reply(400, { erreur: "Cette adresse e-mail n'est pas valide." });
  if (body.consentement !== true) return reply(400, { erreur: "Coche la case pour accepter que les pros voient ta demande." });
  const budget = Math.round(Number(body.budget));
  if (!Number.isFinite(budget) || budget < 1 || budget > 5000) return reply(400, { erreur: "Indique le prix que tu proposes, en euros (entre 1 et 5 000)." });
  const heures = body.heures === null || body.heures === undefined || body.heures === "" ? null : Math.round(Number(body.heures));
  if (heures !== null && (!Number.isFinite(heures) || heures < 0 || heures > 60)) return reply(400, { erreur: "Le nombre d'heures doit être entre 0 et 60." });
  const quand = QUAND[String(body.quand ?? "")] ? String(body.quand) : null;
  const boite = BOITES[String(body.boite ?? "")] ? String(body.boite) : null;
  await limiter(await empreinte(req), "demande");

  const row = {
    besoin, departement, email, contact: email, telephone, partage_tel: body.partage_tel === true && !!telephone,
    ville: clean(body.ville, 80), disponibilites: clean(body.disponibilites, 300), consentement: true, user_id: u.id,
    budget, heures, quand, boite, precisions: cleanText(body.precisions, 500),
  };
  const { data } = await db("demandes_pros", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
  const d = data[0];
  const fermer = `${SITE_URL}/pro/demandes/fermer/?t=${d.token}`;
  await sendEmail({
    to: [email], subject: "Ta demande est en ligne sur Créno",
    html: layout("Ta demande est en ligne", `<p>Tu cherches ${esc(BESOINS[besoin])} dans le ${esc(departement)}${row.ville ? ` (${esc(row.ville)})` : ""}, pour <strong>${budget} €</strong>.</p>
      <p>Les auto-écoles, moniteurs et loueurs de Créno voient ta demande, <strong>sans ton nom ni ton e-mail</strong>. Ceux qui sont d'accord avec ton prix l'acceptent, les autres peuvent te proposer le leur. Tu discutes ensuite avec eux dans ta messagerie Créno. Au plus ${MAX_REPONSES} réponses.</p>
      <p>${bouton(`${SITE_URL}/messages/`, "Ouvrir mes messages")}</p>
      <p style="color:#55606B;font-size:13px">Tu as trouvé ? <a href="${fermer}">Fermer ma demande</a>. Sinon, elle se ferme toute seule dans ${JOURS_OUVERTE} jours.</p>`),
    text: `Ta demande est en ligne sur Créno (${budget} €). Les pros te répondront dans ta messagerie Créno : ${SITE_URL}/messages/ . Fermer ta demande : ${fermer}`,
  });
  await prevenirAdmin("Nouvelle demande d'élève", [
    ["Besoin", BESOINS[besoin]], ["Prix proposé", `${budget} €`], ["Heures", heures], ["Quand", quand ? QUAND[quand] : null],
    ["Boîte", boite ? BOITES[boite] : null], ["Département", departement], ["Ville", row.ville], ["Disponibilités", row.disponibilites],
    ["Précisions", row.precisions],
  ]);
  return reply(200, { ok: true });
}

async function liste(body: Record<string, unknown>) {
  const dep = String(body.departement ?? "").toUpperCase();
  const depuis = new Date(Date.now() - JOURS_OUVERTE * 86400000).toISOString();
  const filtreDep = DEPARTEMENT.test(dep) ? `&departement=eq.${dep}` : "";
  const { data } = await db(`demandes_pros?statut=eq.ouverte&consentement=eq.true&nb_reponses=lt.${MAX_REPONSES}` +
    `&email=not.is.null&created_at=gte.${depuis}${filtreDep}&select=id,created_at,besoin,departement,ville,disponibilites,nb_reponses,` +
    "budget,heures,quand,boite,precisions" +
    `&order=created_at.desc&limit=200`);
  return reply(200, { demandes: data ?? [], max: MAX_REPONSES }, { "Cache-Control": "public, max-age=60" });
}

// Payer au contact : réglage publié par le site (data/pros-reglages.json, tiré de site.json). Éteint si le site ne répond pas.
async function reglagesPros() {
  try {
    const r = await fetch(`${SITE_URL}/data/pros-reglages.json`, { headers: { "Cache-Control": "no-cache" } });
    if (r.ok) {
      const j = await r.json();
      return { actif: j.paiement_au_contact === true };
    }
  } catch (_) { /* éteint */ }
  return { actif: false };
}

async function repondre(body: Record<string, unknown>, req: Request) {
  const u = await connecte(body, "répondre à un élève");
  const id = Number(body.demande);
  const type = String(body.pro_type ?? "");
  const contact = clean(body.contact, 200);
  const message = cleanText(body.message, 600);
  const accepte = body.accepte === true;
  const prixPro = accepte ? null : Math.round(Number(body.prix));
  if (!Number.isInteger(id) || id <= 0) return reply(400, { erreur: "Demande introuvable." });
  if (!["auto-ecole", "moniteur", "loueur"].includes(type)) return reply(400, { erreur: "Dis-nous qui tu es." });
  if (contact && contact.length < 4) return reply(400, { erreur: "Ton e-mail ou ton téléphone est trop court." });
  if (!accepte && (!Number.isFinite(prixPro) || (prixPro as number) < 1 || (prixPro as number) > 5000)) {
    return reply(400, { erreur: "Accepte le prix de l'élève, ou indique le tien (en euros)." });
  }
  if (body.engagement !== true) return reply(400, { erreur: "Coche la case d'engagement pour répondre." });

  // Qui répond : vérifié dans la liste officielle ou dans les loueurs référencés
  let proRef = "", proNom = "", depPro: string | null = null;
  if (type === "loueur") {
    const l = await loueurReference(slug(String(body.loueur ?? "")));
    if (!l) return reply(403, { erreur: "Seules les agences référencées sur Créno peuvent répondre. Inscris ton agence depuis l'espace pros." });
    proRef = `loueur-${slug(l.nom)}`;
    proNom = `${l.nom} (${l.ville})`;
    depPro = l.dep ?? null;
  } else {
    depPro = String(body.departement_pro ?? "").toUpperCase();
    const ae = await autoEcoleOfficielle(depPro, String(body.auto_ecole_id ?? ""));
    if (!ae) return reply(403, { erreur: "Choisis ton auto-école dans la liste officielle (département, puis nom)." });
    proRef = `ae-${ae.id}`;
    if (type === "moniteur") {
      const nom = clean(body.nom, 80);
      if (!nom || nom.length < 2) return reply(400, { erreur: "Indique ton nom de moniteur." });
      proNom = `${nom}, moniteur à ${ae.nom} (${ae.ville})`;
    } else {
      proNom = `${ae.nom} (${ae.ville})`;
    }
  }

  const { data: ds } = await db(`demandes_pros?id=eq.${id}&select=id,created_at,besoin,departement,ville,email,telephone,partage_tel,statut,nb_reponses,token,user_id,budget`);
  const d = ds?.[0];
  const depuis = Date.now() - JOURS_OUVERTE * 86400000;
  if (!d || !d.email || d.statut !== "ouverte" || new Date(d.created_at).getTime() < depuis) {
    return reply(409, { erreur: "Cette demande est fermée : l'élève a peut-être déjà trouvé." });
  }
  if (d.nb_reponses >= MAX_REPONSES) return reply(409, { erreur: "Cette demande a déjà reçu assez de réponses." });
  if (await compte(`reponses_demandes?demande_id=eq.${id}&pro_ref=eq.${proRef}&select=id`) > 0) {
    return reply(409, { erreur: "Tu as déjà répondu à cette demande." });
  }
  if (d.user_id && d.user_id === u.id) return reply(400, { erreur: "C'est ta propre demande." });
  // Payer au contact (éteint tant que site.json « paiement_au_contact » vaut false) : un moniteur utilise 1 crédit par réponse.
  let credit = false;
  if (type === "moniteur") {
    const r = await reglagesPros();
    if (r.actif) {
      const { data: achats } = await db(`achats_contacts?user_id=eq.${u.id}&select=credits`);
      const achetes = ((achats ?? []) as { credits: number }[]).reduce((s, x) => s + (Number(x.credits) || 0), 0);
      const utilises = await compte(`reponses_demandes?user_id=eq.${u.id}&credit=eq.true&select=id`);
      if (achetes - utilises <= 0) {
        return reply(402, { erreur: "Répondre à une demande coûte 1 crédit de contact. Achète tes crédits dans ton compte (Gérer mon compte, « Mes crédits de contact »)." });
      }
      credit = true;
    }
  }
  const emp = await empreinte(req);
  await limiter(emp, "repondre");

  const fermer = `${SITE_URL}/pro/demandes/fermer/?t=${d.token}`;
  const quoi = type === "loueur" ? "Un loueur de voitures à double commande" : type === "moniteur" ? "Un moniteur" : "Une auto-école";
  const verifie = await proVerifie(u.id, proRef);
  const offreTxt = accepte ? (d.budget ? `accepte ton prix de ${d.budget} €` : "accepte ta demande") : `te propose ${prixPro} €`;
  // La conversation dans la messagerie Créno (demandes récentes : rattachées à un compte élève)
  let conv: number | null = null;
  if (d.user_id) {
    conv = await ouvrirConversation({
      eleve: d.user_id, pro: u.id, proNom, proType: type, verifie, sujet: BESOINS[d.besoin] ?? d.besoin, demande: id,
    });
    if (conv === -1) return reply(403, { erreur: "Cet élève ne souhaite plus recevoir de messages de ta part." });
    await ecrireMessage(conv, "pro",
      (message || `Bonjour, j'ai vu ta demande sur Créno. ${accepte ? "Ton prix me convient." : `Je te propose ${prixPro} €.`}`) +
      (contact ? `\n\nMon contact : ${contact}` : ""),
      `Réponse à ta demande : ${proNom} ${offreTxt}`);
  }
  const lienConv = conv ? `${SITE_URL}/messages/?c=${conv}` : `${SITE_URL}/compte/#demandes`;
  const envoye = await sendEmail({
    to: [d.email],
    reply_to: contact && EMAIL.test(contact) ? contact : undefined,
    subject: `${quoi} ${offreTxt} sur Créno`,
    html: layout(`${quoi} ${offreTxt}`, `<p>Pour ta demande (${esc(BESOINS[d.besoin] ?? d.besoin)}, ${esc(d.departement)}${d.ville ? `, ${esc(d.ville)}` : ""}) :</p>
      <p style="font-size:17px"><strong>${esc(proNom)}</strong>${verifie ? " · établissement vérifié par Créno" : ""}</p>
      <p style="font-size:17px">${accepte ? `✔ Accepte ton prix${d.budget ? ` : <strong>${d.budget} €</strong>` : ""}` : `Te propose <strong>${prixPro} €</strong>`}</p>
      ${message ? `<p style="white-space:pre-line;border-left:4px solid ${BLEU};padding-left:12px">${esc(message)}</p>` : ""}
      ${bouton(lienConv, "Lui répondre sur Créno")}
      ${contact ? `<p><strong>Son contact :</strong> ${esc(contact)}</p>` : ""}
      <p style="color:#55606B;font-size:13px">Tu n'es pas obligé de donner suite. Créno vérifie que les auto-écoles sont dans la liste officielle et que les loueurs sont référencés, mais ne garantit ni leurs prix ni leurs disponibilités. Dis-leur que tu viens de Créno !</p>
      <p style="color:#55606B;font-size:13px">Tu as trouvé ? <a href="${fermer}">Fermer ma demande</a> : tu ne recevras plus de réponses.</p>`),
    text: `${quoi} ${offreTxt} sur Créno : ${proNom}. ${message ?? ""} Lui répondre : ${lienConv}${contact ? ` (son contact : ${contact})` : ""}. Fermer ta demande : ${fermer}`,
  });
  // Même si l'e-mail ne part pas (e-mails pas encore branchés), la réponse est gardée :
  // l'élève la voit dans son compte, rubrique « Mes demandes ».
  if (!envoye) console.error("Réponse gardée sans e-mail à l'élève", id);

  await db("reponses_demandes", {
    method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ demande_id: id, pro_type: type, pro_ref: proRef, pro_nom: proNom, departement_pro: depPro, contact, message,
      empreinte: emp, user_id: u.id, credit, accepte, prix: prixPro, conversation_id: conv }),
  });
  await db(`demandes_pros?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ nb_reponses: d.nb_reponses + 1 }) });
  await prevenirAdmin(`${proNom} a répondu à un élève`, [
    ["Pro", proNom], ["Type", type], ["Établissement vérifié", verifie ? "oui" : "non"], ["Réponse", offreTxt], ["Contact du pro", contact],
    ["Demande", `${BESOINS[d.besoin] ?? d.besoin}, ${d.departement}${d.ville ? `, ${d.ville}` : ""}`],
    ["Réponses reçues", `${d.nb_reponses + 1} sur ${MAX_REPONSES}`], ["Message", message],
  ]);
  return reply(200, { ok: true, telephone: d.partage_tel ? d.telephone : null, conversation: conv });
}

async function fermer(body: Record<string, unknown>) {
  const t = String(body.t ?? "");
  if (!UUID.test(t)) return reply(400, { erreur: "Lien invalide." });
  await db(`demandes_pros?token=eq.${t}`, { method: "PATCH", body: JSON.stringify({ statut: "fermee" }) });
  return reply(200, { ok: true });
}

// Piège à robots : un champ invisible (_hp) que seuls les robots remplissent, et le temps passé
// sur la page avant l'envoi (_t, en millisecondes) : un robot envoie en moins de 2 secondes.
// Le robot reçoit une réponse « ok » pour ne pas comprendre qu'il est bloqué ; rien n'est enregistré.
function robot(body: Record<string, unknown>) {
  if (String(body._hp ?? "").trim() !== "") return true;
  const t = Number(body._t);
  return body._t !== undefined && body._t !== null && Number.isFinite(t) && t < 2000;
}

// Formulaires des pros : champs acceptés pour chaque table
const FORMULAIRES: Record<string, { table: string; champs: string[]; titre: string; compte?: boolean }> = {
  pro: { table: "pros_proposes", titre: "Un pro propose ses services", compte: true,
    champs: ["type", "nom", "etablissement", "numero_agrement", "ville", "departement", "offres", "prix", "contact",
      "diplome", "secteur", "prix_heure", "prix_bilan", "vehicule", "boite", "email", "presentation", "engagement", "publication", "formule"] },
  contact_pro: { table: "contacts_pros", titre: "Nouveau message (page Nous contacter)",
    champs: ["type", "nom", "ville", "contact", "message", "auto_ecole_id"] },
  tarifs: { table: "tarifs_proposes", titre: "Une auto-école envoie ses tarifs", compte: true,
    champs: ["auto_ecole_id", "auto_ecole_nom", "departement", "forfait", "heures_forfait", "prix_heure", "frais_examen",
      "accelere", "accelere_details", "lien", "contact"] },
  creno_pro: { table: "creno_pro_demandes", titre: "Une auto-école veut Créno Pro", compte: true,
    champs: ["auto_ecole_id", "auto_ecole_nom", "departement", "contact", "email", "message"] },
  loueur: { table: "loueurs_proposes", titre: "Un loueur veut s'inscrire", compte: true,
    champs: ["nom", "ville", "departement", "adresse", "site", "contact", "email", "prix_heure", "boite", "formule"] },
};

async function formulaire(body: Record<string, unknown>, req: Request) {
  const f = FORMULAIRES[String(body.type_formulaire ?? "")];
  if (!f) return reply(400, { erreur: "Formulaire inconnu." });
  if (robot(body)) {
    console.log("Robot ignoré :", f.table);
    return reply(200, { ok: true, id: null });
  }
  const u = f.compte ? await connecte(body, "envoyer ce formulaire") : null;
  await limiter(await empreinte(req), "formulaire");
  const row: Record<string, unknown> = {};
  for (const c of f.champs) {
    const v = body[c];
    if (v === undefined || v === null || v === "") continue;
    row[c] = typeof v === "string" ? v.trim().slice(0, 1000) : v;
  }
  // Vitrine d'un moniteur indépendant : les deux engagements sont obligatoires (cours dans une auto-école agréée,
  // pas d'accompagnement payant d'un candidat libre le jour de l'examen ; accord pour une vitrine publique).
  if (f.table === "pros_proposes" && row.type === "moniteur" && (row.engagement !== true || row.publication !== true)) {
    return reply(400, { erreur: "Coche les deux cases d'engagement pour envoyer ta vitrine." });
  }
  if (u) {
    row.user_id = u.id;
    // L'e-mail d'une vitrine est affiché publiquement : on ne le remplit pas à la place du moniteur.
    if (f.champs.includes("email") && !row.email && f.table !== "pros_proposes") row.email = u.email;
  }
  const { data } = await db(f.table, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
  await prevenirAdmin(f.titre, Object.entries(row));
  return reply(200, { ok: true, id: data?.[0]?.id ?? null });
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
      case "demande": return await demande(body, req);
      case "offres": return await offres(body);
      case "offre_publier": return await offrePublier(body, req);
      case "offre_retirer": return await offreRetirer(body);
      case "mes_offres": return await mesOffres(body);
      case "liste": return await liste(body);
      case "repondre": return await repondre(body, req);
      case "fermer": return await fermer(body);
      case "formulaire": return await formulaire(body, req);
      default: return reply(400, { erreur: "Action inconnue." });
    }
  } catch (e) {
    if (e instanceof Refus) return reply(e.status, { erreur: e.message });
    console.error(e);
    return reply(500, { erreur: "Une erreur est survenue. Réessaie dans quelques minutes." });
  }
});
