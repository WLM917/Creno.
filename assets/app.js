/* Créno : recherche de ville, filtres du classement, calculateur, formulaires, checklist.
   Les pages sont générées par scripts/build_site.py et lisibles sans JavaScript.
   Ce fichier ajoute seulement l'interactivité. */
(function () {
  "use strict";

  var CONFIG = window.CRENO_CONFIG || {};
  var BODY = document.body;
  var ROOT = BODY.getAttribute("data-root") || "";
  var EXPLICIT = BODY.getAttribute("data-links") === "explicit";
  var PAGE = 30;
  var BUDGET_MAX = 3000;

  /* ---------- Outils ---------- */
  var store = {
    get: function (key, fallback) {
      try { var v = window.localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
      catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* stockage indisponible */ }
    }
  };
  var eurFmt = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
  var intFmt = new Intl.NumberFormat("fr-FR");
  function eur(n) { return n == null || isNaN(n) ? "—" : eurFmt.format(n); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function norm(s) {
    return String(s || "").toLowerCase().replace(/œ/g, "oe").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }
  function plural(n, one, many) { return intFmt.format(n) + " " + (n > 1 ? many : one); }
  function link(path) {
    var url = ROOT + path;
    if (EXPLICIT) url = url.replace(/\/(\?|#|$)/, "/index.html$1");
    return url;
  }
  function fetchJSON(path) {
    return fetch(ROOT + path, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }
  function supabaseReady() { return !!(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey); }
  function supaHeaders(extra) {
    var h = { "apikey": CONFIG.supabaseAnonKey, "Content-Type": "application/json" };
    if (CONFIG.supabaseAnonKey.indexOf("sb_") !== 0) h.Authorization = "Bearer " + CONFIG.supabaseAnonKey;
    for (var k in (extra || {})) h[k] = extra[k];
    return h;
  }
  function supaInsert(table, row, keepalive) {
    return fetch(CONFIG.supabaseUrl.replace(/\/$/, "") + "/rest/v1/" + table, {
      method: "POST", keepalive: !!keepalive,
      headers: supaHeaders({ "Prefer": "return=minimal" }),
      body: JSON.stringify(row)
    });
  }
  // Appelle une fonction serveur Supabase (supabase/functions/<nom>). Renvoie le JSON, ou lève une erreur lisible.
  function callFn(name, body) {
    return fetch(CONFIG.supabaseUrl.replace(/\/$/, "") + "/functions/v1/" + name, {
      method: "POST", headers: supaHeaders(), body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var e = new Error(j.erreur || "Le service ne répond pas. Réessaie dans quelques minutes.");
          e.status = r.status;
          throw e;
        }
        return j;
      });
    }, function () { throw new Error("Pas de connexion. Vérifie ton réseau et réessaie."); });
  }
  function setStatus(el, ok, text) {
    el.textContent = text;
    el.className = "form-status " + (ok ? "is-ok" : "is-error");
  }

  function queryParam(name) {
    var m = new RegExp("[?&]" + name + "=([^&#]*)").exec(location.search);
    return m ? decodeURIComponent(m[1].replace(/\+/g, " ")) : "";
  }

  /* ---------- Compte : connexion par e-mail et mot de passe (Supabase Auth, sans bibliothèque) ---------- */
  // La session est gardée sur l'appareil. Son jeton est envoyé aux fonctions serveur, qui vérifient elles-mêmes
  // qui est connecté : le site ne lit jamais la base directement.
  var SESSION = "creno-session";
  var AUTH_ERREURS = {
    invalid_credentials: "E-mail ou mot de passe incorrect.",
    invalid_grant: "E-mail ou mot de passe incorrect.",
    email_not_confirmed: "Confirme d'abord ton adresse : clique sur le lien reçu par e-mail.",
    user_already_exists: "Un compte existe déjà avec cet e-mail. Connecte-toi (onglet « Se connecter »).",
    email_exists: "Un compte existe déjà avec cet e-mail. Connecte-toi (onglet « Se connecter »).",
    weak_password: "Mot de passe trop faible : 8 caractères au moins, avec des lettres et des chiffres.",
    same_password: "Choisis un mot de passe différent de l'ancien.",
    email_address_invalid: "Cette adresse e-mail n'est pas valide.",
    validation_failed: "Vérifie ton e-mail et ton mot de passe.",
    over_request_rate_limit: "Trop d'essais d'un coup. Attends quelques minutes puis réessaie.",
    over_email_send_rate_limit: "Trop d'e-mails envoyés. Attends un peu puis réessaie.",
    signup_disabled: "Les inscriptions sont fermées pour le moment.",
    email_address_not_authorized: "L'envoi d'e-mails n'est pas encore branché. Écris-nous depuis la page Nous contacter, on t'aide.",
    session_not_found: "Ta connexion a expiré : reconnecte-toi.",
    refresh_token_not_found: "Ta connexion a expiré : reconnecte-toi.",
    reauthentication_needed: "Pour changer ton mot de passe, reconnecte-toi d'abord."
  };
  function authFetch(path, body, jeton, method) {
    var h = { "apikey": CONFIG.supabaseAnonKey, "Content-Type": "application/json" };
    if (jeton) h.Authorization = "Bearer " + jeton;
    else if (CONFIG.supabaseAnonKey.indexOf("sb_") !== 0) h.Authorization = "Bearer " + CONFIG.supabaseAnonKey;
    return fetch(CONFIG.supabaseUrl.replace(/\/$/, "") + "/auth/v1/" + path, {
      method: method || "POST", headers: h, body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.ok) return j;
        var code = j.error_code || j.error || "";
        if (!AUTH_ERREURS[code] && /already registered/i.test(j.msg || "")) code = "user_already_exists";
        var e = new Error(AUTH_ERREURS[code] || (r.status === 429 ? AUTH_ERREURS.over_request_rate_limit
          : "Ça n'a pas marché. Vérifie tes réponses et réessaie."));
        e.code = code; e.status = r.status;
        throw e;
      });
    }, function () { throw new Error("Pas de connexion. Vérifie ton réseau et réessaie."); });
  }
  var rafraichir = null;
  var auth = {
    session: function () {
      var s = store.get(SESSION, null);
      return s && s.access_token && s.user && s.user.id ? s : null;
    },
    garder: function (j, user) {
      var u = user || j.user;
      var s = {
        access_token: j.access_token, refresh_token: j.refresh_token,
        expires_at: Number(j.expires_at) || Math.floor(Date.now() / 1000) + (Number(j.expires_in) || 3600),
        user: { id: u.id, email: u.email, type: (u.user_metadata || {}).type === "pro" ? "pro" : "eleve", pro_type: (u.user_metadata || {}).pro_type || "" }
      };
      store.set(SESSION, s);
      majIconeCompte();
      return s;
    },
    oublier: function () {
      try { window.localStorage.removeItem(SESSION); } catch (e) { /* rien */ }
      majIconeCompte();
    },
    // Un jeton valable (renouvelé tout seul quand il expire), ou null si personne n'est connecté.
    jeton: function () {
      var s = auth.session();
      if (!s) return Promise.resolve(null);
      if (s.expires_at - 60 > Date.now() / 1000) return Promise.resolve(s.access_token);
      if (!rafraichir) {
        rafraichir = authFetch("token?grant_type=refresh_token", { refresh_token: s.refresh_token }).then(function (j) {
          rafraichir = null;
          return auth.garder(j).access_token;
        }, function (e) {
          rafraichir = null;
          if (e.status && e.status < 500) { auth.oublier(); return null; }
          throw e;
        });
      }
      return rafraichir;
    },
    connexion: function (email, mdp) {
      return authFetch("token?grant_type=password", { email: email, password: mdp }).then(function (j) { return auth.garder(j); });
    },
    // Renvoie la session, ou null si un e-mail de confirmation doit d'abord être ouvert.
    inscription: function (email, mdp, donnees, retour) {
      return authFetch("signup?redirect_to=" + encodeURIComponent(retour), { email: email, password: mdp, data: donnees }).then(function (j) {
        return j.access_token ? auth.garder(j) : null;
      });
    },
    depuisLien: function (p) {
      return authFetch("user", null, p.access_token, "GET").then(function (u) { return auth.garder(p, u); });
    },
    oubli: function (email, retour) {
      return authFetch("recover?redirect_to=" + encodeURIComponent(retour), { email: email });
    },
    motDePasse: function (mdp) {
      return auth.jeton().then(function (t) {
        if (!t) throw new Error(AUTH_ERREURS.session_not_found);
        return authFetch("user", { password: mdp }, t, "PUT");
      });
    },
    deconnexion: function () {
      var s = auth.session();
      auth.oublier();
      if (s) authFetch("logout", {}, s.access_token).catch(function () { /* la session est déjà oubliée ici */ });
    }
  };
  // Appelle une fonction serveur avec le jeton du compte. Sans connexion (ou connexion expirée) : erreur 401.
  function callFnCompte(name, body) {
    return auth.jeton().then(function (t) {
      if (!t) { var e = new Error("Connecte-toi à ton compte pour continuer."); e.status = 401; throw e; }
      body.jeton = t;
      return callFn(name, body);
    }).catch(function (e) {
      if (e.status === 401) auth.oublier();
      throw e;
    });
  }
  // Icône du compte (en haut à droite) : « Se connecter » ou « Gérer mon compte »
  function majIconeCompte() {
    var s = auth.session();
    $all("[data-compte-btn]").forEach(function (a) {
      a.classList.toggle("is-connecte", !!s);
      a.setAttribute("aria-label", s ? "Gérer mon compte (connecté)" : "Se connecter ou créer un compte");
      a.title = s ? "Gérer mon compte" : "Se connecter";
    });
  }
  // Adresse du compte, avec la page où revenir ensuite (chemin interne seulement)
  function suiteValide(s) { return !!s && /^[a-z0-9\-\/]+(#[a-z0-9\-]+)?$/.test(s) && s.indexOf("//") === -1; }
  function lienCompte(suite, extra) {
    return link("compte/") + "?suite=" + encodeURIComponent(suite || "") + (extra || "");
  }

  /* ---------- Formulaires réservés aux comptes (pack, alertes, demandes, espace pros) ---------- */
  // data-compte="tous" (élève ou pro) ou "pro" ; data-suite = où revenir après la connexion ;
  // data-compte-txt = pourquoi il faut un compte ; data-compte-pro = activité préchoisie à l'inscription.
  function initGates() {
    // /annonces/demandes/#presentation-examen : besoin déjà choisi, et gardé après la connexion.
    var dem = location.hash === "#presentation-examen" && $("#demande-form");
    if (dem) {
      $("#dem-besoin", dem).value = "presentation-examen";
      dem.setAttribute("data-suite", "annonces/demandes/#presentation-examen");
    }
    var forms = $all("form[data-compte]");
    if (!forms.length || !supabaseReady()) return;
    var s = auth.session();
    forms.forEach(function (form) {
      var qui = form.getAttribute("data-compte");
      var suite = form.getAttribute("data-suite") || "";
      var pro = form.getAttribute("data-compte-pro") || "";
      var extra = qui === "pro" ? "&type=pro" + (pro ? "&pro=" + pro : "") : "";
      var box = document.createElement("div");
      box.className = "compte-gate";
      if (!s || (qui === "pro" && s.user.type !== "pro") || (qui === "eleve" && s.user.type === "pro")) {
        if (!s && form.hasAttribute("data-compte-inline")) {
          connexionIntegree(box, form, qui, pro, suite, extra);
        } else if (!s) {
          box.innerHTML = '<p><strong>' + (qui === "pro" ? "Connecte-toi à ton compte pro pour continuer." : "Connecte-toi pour continuer.") +
            "</strong> " + esc(form.getAttribute("data-compte-txt") || "") + "</p>" +
            '<div class="rank-actions"><a class="btn btn-signal btn-small" href="' + esc(lienCompte(suite, extra)) + '">Se connecter</a>' +
            '<a class="btn btn-ghost btn-small" href="' + esc(lienCompte(suite, extra + "&onglet=inscription")) + '">Créer un compte</a></div>';
        } else if (qui === "eleve") {
          box.innerHTML = "<p><strong>Les avis sont réservés aux comptes élèves.</strong> Tu es connecté avec un compte pro (" +
            esc(s.user.email) + ") : un pro ne peut pas noter un moniteur.</p>";
        } else {
          box.innerHTML = "<p><strong>Ce formulaire est réservé aux comptes pros.</strong> Tu es connecté avec un compte élève (" +
            esc(s.user.email) + "). Pour ton établissement, crée un compte pro avec une autre adresse e-mail.</p>" +
            '<div class="rank-actions"><button class="btn btn-ghost btn-small" type="button" data-sortir>Me déconnecter et créer un compte pro</button></div>';
          $("[data-sortir]", box).addEventListener("click", function () {
            auth.deconnexion();
            location.href = lienCompte(suite, extra + "&onglet=inscription");
          });
        }
        form.parentNode.insertBefore(box, form);
        form.hidden = true;
        return;
      }
      remplirCompte(form);
      box.className = "compte-qui";
      box.innerHTML = "Connecté : <strong>" + esc(s.user.email) + '</strong> · <a href="' + esc(link("compte/")) + '">Gérer mon compte</a>';
      var titre = form.firstElementChild && /^H[23]$/.test(form.firstElementChild.tagName) ? form.firstElementChild : null;
      form.insertBefore(box, titre ? titre.nextSibling : form.firstChild);
    });
  }
  // Connexion et inscription dans la page (espace moniteurs) : pas besoin d'aller sur « Gérer mon compte ».
  function connexionIntegree(box, form, qui, pro, suite, extra) {
    var id = (form.id || "form") + "-acces";
    box.className = "compte-gate compte-inline";
    box.innerHTML = "<h3>Connexion et inscription</h3><p>" + esc(form.getAttribute("data-compte-txt") || "") + "</p>" +
      '<div class="compte-inline-modes" role="group" aria-label="Tu as déjà un compte ?">' +
      '<button type="button" class="btn btn-small" data-mode="inscription" aria-pressed="true">Créer mon compte</button>' +
      '<button type="button" class="btn btn-small btn-ghost" data-mode="connexion" aria-pressed="false">Se connecter</button></div>' +
      '<form class="form-stack">' +
      '<div class="field"><label for="' + id + '-email">E-mail</label><input id="' + id + '-email" name="email" type="email" required autocomplete="email" maxlength="200"></div>' +
      '<div class="field"><label for="' + id + '-mdp">Mot de passe (8 caractères au moins)</label><input id="' + id + '-mdp" name="password" type="password" required autocomplete="new-password" minlength="8" maxlength="72"></div>' +
      '<label class="check-inline" for="' + id + '-ok" data-inscription><input id="' + id + '-ok" type="checkbox" required><span>J\'ai lu la page <a href="' +
      esc(link("confidentialite/#compte")) + '">Confidentialité</a> : mon e-mail sert à me connecter et à recevoir ce que je demande. Rien n\'est vendu ni partagé.</span></label>' +
      '<div class="form-actions"><button class="btn btn-signal" type="submit">Créer mon compte</button><p class="form-status" role="status"></p></div></form>' +
      '<p class="small"><a href="' + esc(lienCompte(suite, extra)) + '">Mot de passe oublié ?</a></p>';
    var f = $("form", box), mode = "inscription";
    function changer(m) {
      mode = m;
      $all("[data-mode]", box).forEach(function (b) {
        var on = b.getAttribute("data-mode") === m;
        b.setAttribute("aria-pressed", on ? "true" : "false");
        b.classList.toggle("btn-ghost", !on);
      });
      var ok = $("[data-inscription]", box);
      ok.hidden = m !== "inscription";
      $("input", ok).required = m === "inscription";
      f.password.setAttribute("autocomplete", m === "inscription" ? "new-password" : "current-password");
      $("button[type=submit]", f).textContent = m === "inscription" ? "Créer mon compte" : "Me connecter";
      $(".form-status", f).textContent = "";
    }
    $all("[data-mode]", box).forEach(function (b) {
      b.addEventListener("click", function () { changer(b.getAttribute("data-mode")); });
    });
    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var st = $(".form-status", f), bt = $("button[type=submit]", f);
      var email = f.email.value.trim(), mdp = f.password.value;
      bt.disabled = true;
      st.textContent = "Un instant…"; st.className = "form-status";
      var promesse;
      if (mode === "inscription") {
        var meta = { type: qui === "pro" ? "pro" : "eleve" };
        if (qui === "pro" && pro) meta.pro_type = pro;
        store.set("creno-suite", suite);
        promesse = auth.inscription(email, mdp, meta, new URL(link("compte/"), location.href).href);
      } else {
        promesse = auth.connexion(email, mdp);
      }
      promesse.then(function (sess) {
        if (sess) {
          var h = suite.split("#")[1];
          if (h && history.replaceState) history.replaceState(null, "", "#" + h);
          location.reload();
          return;
        }
        bt.disabled = false;
        setStatus(st, true, "Presque fini : ouvre l'e-mail qu'on vient de t'envoyer et clique sur le lien pour activer ton compte.");
      }, function (e) {
        bt.disabled = false;
        setStatus(st, false, e.message);
      });
    });
  }
  // Connecté : l'e-mail du compte est prérempli (ou fixé, pour les alertes). Aussi après chaque envoi (form.reset()).
  function remplirCompte(form) {
    var s = auth.session();
    if (!s || !form.hasAttribute("data-compte")) return;
    $all("input[type=email][name=email]", form).forEach(function (f) {
      if (!f.value) f.value = s.user.email;
      if (f.hasAttribute("data-email-compte")) {
        f.required = false;
        f.closest(".field").hidden = true;
      }
    });
  }

  /* ---------- Bouton « œil » des mots de passe : voir ce qu'on tape ---------- */
  var OEIL = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  var OEIL_BARRE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 20 20 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  function initMotsDePasse() {
    $all('input[type="password"]').forEach(function (input) {
      var boite = document.createElement("div");
      boite.className = "mdp-champ";
      input.parentNode.insertBefore(boite, input);
      boite.appendChild(input);
      var b = document.createElement("button");
      b.type = "button";
      b.className = "mdp-oeil";
      b.setAttribute("aria-controls", input.id);
      boite.appendChild(b);
      function montrer(oui) {
        input.type = oui ? "text" : "password";
        b.setAttribute("aria-pressed", oui ? "true" : "false");
        b.setAttribute("aria-label", oui ? "Masquer le mot de passe" : "Afficher le mot de passe");
        b.title = oui ? "Masquer" : "Afficher";
        b.innerHTML = oui ? OEIL_BARRE : OEIL;
      }
      montrer(false);
      b.addEventListener("click", function () {
        montrer(input.type === "password");
        input.focus();
      });
      // Avant l'envoi, le mot de passe redevient masqué (le navigateur peut alors proposer de l'enregistrer)
      if (input.form) {
        input.form.addEventListener("submit", function () { montrer(false); }, true);
        input.form.addEventListener("reset", function () { montrer(false); });
      }
    });
  }

  /* ---------- Page « Gérer mon compte » ---------- */
  var PRO_TYPES = { "auto-ecole": "Auto-école", moniteur: "Moniteur indépendant", loueur: "Loueur de voitures à double commande" };
  var SUITE_TXT = {
    "pack-candidat-libre": "Pour acheter le pack, connecte-toi ou crée ton compte. Ton PDF y restera : tu pourras le retélécharger quand tu veux.",
    "alertes": "Pour recevoir les alertes, connecte-toi ou crée ton compte. Tu y verras aussi toutes les places signalées dans ton département.",
    "moniteurs": "Pour publier ta demande, connecte-toi ou crée ton compte : les réponses des pros s'y afficheront aussi.",
    "pro": "Pour cette démarche, connecte-toi à ton compte pro, ou crée-le en une minute. C'est gratuit."
  };
  function jourTxt(iso) { return new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }); }

  /* ---------- Avis des élèves sur les moniteurs ---------- */
  var PRESTATIONS = { heures: "Heures de conduite", bilan: "Bilan de niveau", "examen-blanc": "Examen blanc", parcours: "Repérage des parcours",
    presentation: "Présentation à l'examen", autre: "Autre cours" };
  var STATUTS_AVIS = { en_attente: ["En contrôle", ""], publie: ["Publié", "chip-ok"], refuse: ["Refusé", "chip-flag"], retire: ["Retiré", "chip-flag"] };
  function etoilesHtml(note) {
    return '<span class="etoiles etoiles-petites" style="--note:' + Number(note) + '" role="img" aria-label="' + Number(note) + ' sur 5"></span>';
  }
  function moisTxt(m) {
    var p = String(m || "").split("-");
    return p.length === 2 ? new Date(+p[0], +p[1] - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }) : "";
  }
  // Compte élève : ses avis (état, motif d'un refus), modifier ou supprimer. Compte moniteur : les avis sur sa vitrine, répondre.
  function afficherAvisCompte(pro, proType) {
    var zone = $(pro ? "#avis-recus-zone" : "#avis-zone");
    if (!zone) return;
    if (pro && proType !== "moniteur") { $("#avis-recus").hidden = true; return; }
    if (pro) $("#avis-recus").hidden = false;
    zone.innerHTML = '<p class="small">Chargement…</p>';
    callFnCompte("compte", { action: pro ? "avis_recus" : "mes_avis" }).then(function (j) {
      var avis = j.avis || [];
      if (!pro) {
        zone.innerHTML = avis.length ? '<ul class="compte-liste">' + avis.map(function (a) {
          var st = STATUTS_AVIS[a.statut] || [a.statut, ""];
          return '<li><p>' + etoilesHtml(a.note) + " <strong>" + esc(a.moniteur_nom) + '</strong> <span class="chip ' + st[1] + '">' + st[0] + "</span></p>" +
            (a.texte ? '<p class="small">« ' + esc(a.texte) + " »</p>" : "") +
            '<p class="small">' + esc(PRESTATIONS[a.prestation] || "") + " · cours en " + esc(moisTxt(a.experience)) + " · envoyé le " + esc(jourTxt(a.modifie_le || a.created_at)) + "</p>" +
            (a.motif && (a.statut === "refuse" || a.statut === "retire") ? '<p class="form-status is-error">Raison : ' + esc(a.motif) + "</p>" : "") +
            (a.reponse ? '<p class="small"><strong>Réponse du moniteur :</strong> ' + esc(a.reponse) + "</p>" : "") +
            '<div class="rank-actions">' + (a.moniteur_existe ? '<a class="btn btn-ghost btn-small" href="' + esc(link("moniteurs/noter/") + "?m=" + encodeURIComponent(a.moniteur)) + '">Modifier</a>' : "") +
            '<button class="btn btn-ghost btn-small" type="button" data-avis-suppr="' + a.id + '">Supprimer</button></div></li>';
        }).join("") + "</ul>" : '<p class="small">Tu n\'as encore noté aucun moniteur. Tu as pris un cours avec un moniteur indépendant de Créno ? ' +
          '<a href="' + esc(link("moniteurs/")) + '">Trouve-le et note-le</a>.</p>';
        return;
      }
      if (!(j.vitrines || []).length) {
        zone.innerHTML = '<p class="small">Ta vitrine n\'est pas encore reliée à ce compte. Elle l\'est quand ta vitrine, envoyée depuis ce compte, est publiée. ' +
          'Un souci ? <a href="' + esc(link("contact/")) + '">Écris-nous</a>.</p>';
        return;
      }
      zone.innerHTML = '<p class="small">' + (j.en_attente ? plural(j.en_attente, "avis", "avis") + " en cours de contrôle par Créno. " : "") +
        'Tu peux répondre une fois à chaque avis publié : ta réponse s\'affiche sous l\'avis, sur ta vitrine. Reste courtois. Un avis ne respecte pas les règles ? ' +
        '<a href="' + esc(link("contact/")) + '">Signale-le</a>.</p>' +
        (avis.length ? '<ul class="compte-liste">' + avis.map(function (a) {
          return '<li><p>' + etoilesHtml(a.note) + " <strong>" + esc(a.auteur || "Un élève") + "</strong> · " + esc(PRESTATIONS[a.prestation] || "") +
            " · publié le " + esc(jourTxt(a.publie_le)) + "</p>" + (a.texte ? '<p class="small">« ' + esc(a.texte) + " »</p>" : "") +
            '<form class="form-stack avis-repondre" data-avis-rep="' + a.id + '"><div class="field"><label for="rep-' + a.id + '">Ta réponse</label>' +
            '<textarea id="rep-' + a.id + '" name="reponse" rows="3" maxlength="600">' + esc(a.reponse || "") + "</textarea></div>" +
            '<div class="form-actions"><button class="btn btn-ghost btn-small" type="submit">' + (a.reponse ? "Modifier ma réponse" : "Répondre") + '</button><p class="form-status" role="status"></p></div></form></li>';
        }).join("") + "</ul>" : '<p class="small">Aucun avis publié pour l\'instant.</p>');
    }).catch(function (e) { zone.innerHTML = '<p class="form-status is-error">' + esc(e.message) + "</p>"; });
    if (zone.getAttribute("data-pret")) return;
    zone.setAttribute("data-pret", "1");
    zone.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-avis-suppr]");
      if (!b) return;
      if (b.getAttribute("data-confirme") !== "1") { b.setAttribute("data-confirme", "1"); b.textContent = "Supprimer pour de bon ?"; return; }
      b.disabled = true;
      callFnCompte("compte", { action: "avis_supprimer", id: Number(b.getAttribute("data-avis-suppr")) })
        .then(function () { b.closest("li").innerHTML = '<p class="form-status is-ok">Avis supprimé. Il disparaît de la vitrine à la prochaine mise à jour du site.</p>'; })
        .catch(function (e) { b.disabled = false; alertStatus(b, e.message); });
    });
    zone.addEventListener("submit", function (ev) {
      var f = ev.target.closest && ev.target.closest("[data-avis-rep]");
      if (!f) return;
      ev.preventDefault();
      var st = $(".form-status", f), bouton = $("button", f);
      bouton.disabled = true;
      callFnCompte("compte", { action: "avis_reponse", id: Number(f.getAttribute("data-avis-rep")), reponse: f.reponse.value })
        .then(function () { setStatus(st, true, f.reponse.value.trim() ? "Réponse enregistrée : elle s'affiche sur ta vitrine à la prochaine mise à jour du site." : "Réponse retirée."); })
        .catch(function (e) { setStatus(st, false, e.message); })
        .then(function () { bouton.disabled = false; });
    });
  }

  // Page « Noter un moniteur » (/moniteurs/noter/?m=<id>)
  function initNoter() {
    var form = $("#avis-form");
    if (!form) return;
    var m = queryParam("m");
    if (m) {
      form.setAttribute("data-suite", "moniteurs/noter/?m=" + encodeURIComponent(m));
      if ($('option[value="' + m.replace(/["\\]/g, "") + '"]', form.moniteur)) form.moniteur.value = m;
    }
    // le mois du cours : pas dans le futur, pas plus de 2 ans
    var d = new Date(), mm = function (x) { return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0"); };
    form.experience.max = mm(d);
    form.experience.min = mm(new Date(d.getFullYear() - 2, d.getMonth(), 1));
    var SENS = ["", "très mauvais", "mauvais", "moyen", "bien", "excellent"], sens = $("[data-etoiles-sens]", form);
    form.addEventListener("change", function (ev) {
      if (ev.target.name === "note" && sens) sens.textContent = ev.target.value + (ev.target.value === "1" ? " étoile : " : " étoiles : ") + SENS[+ev.target.value];
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var st = $(".form-status", form), note = form.querySelector('input[name="note"]:checked');
      if (!form.moniteur.value) { setStatus(st, false, "Choisis le moniteur."); form.moniteur.focus(); return; }
      if (!note) { setStatus(st, false, "Choisis ta note, de 1 à 5 étoiles."); $("#note-1").focus(); return; }
      if (!/^\d{4}-\d{2}$/.test(form.experience.value)) { setStatus(st, false, "Indique le mois de ton cours."); form.experience.focus(); return; }
      if (!form.atteste.checked) { setStatus(st, false, "Coche l'attestation : il faut avoir pris au moins un cours avec ce moniteur."); form.atteste.focus(); return; }
      var bouton = $('button[type="submit"]', form);
      bouton.disabled = true;
      st.className = "form-status"; st.textContent = "Envoi…";
      callFnCompte("compte", { action: "avis", moniteur: form.moniteur.value, note: Number(note.value), prestation: form.prestation.value,
        experience: form.experience.value, texte: form.texte.value, auteur: form.auteur.value, atteste: true })
        .then(function (j) {
          setStatus(st, true, (j.modifie ? "Ton avis est modifié." : "Merci, ton avis est envoyé !") +
            " Créno le lit sous 7 jours avant de le publier. Tu le retrouves dans ton compte.");
        })
        .catch(function (e) { setStatus(st, false, e.message); })
        .then(function () { bouton.disabled = false; });
    });
  }

  function initCompte() {
    var page = $("#compte-page");
    if (!page) return;
    if (!supabaseReady()) { $("#compte-off").hidden = false; return; }
    var hors = $("#compte-hors"), dedans = $("#compte-in"), nouveau = $("#compte-nouveau-mdp");
    var retour = (($("link[rel=canonical]") || {}).href || location.href).replace(/[?#].*$/, "");
    var suite = queryParam("suite");
    if (!suiteValide(suite)) suite = "";

    function apresConnexion(depuisEmail) {
      var s = suite;
      if (depuisEmail) { s = store.get("creno-suite", ""); }
      store.set("creno-suite", "");
      if (suiteValide(s)) { location.href = link(s); return; }
      charger();
    }

    /* --- pas connecté : se connecter / créer un compte --- */
    function afficherHors(message) {
      dedans.hidden = true; nouveau.hidden = true; hors.hidden = false;
      var cle = suite.split("/")[0];
      if (SUITE_TXT[cle]) $("#compte-lede").textContent = SUITE_TXT[cle];
      if (message) setStatus($("#compte-hors-etat"), false, message);
      var type = queryParam("type") === "pro" ? "pro" : "eleve";
      var radio = $('#inscription-form input[name=type][value="' + type + '"]');
      if (radio) radio.checked = true;
      var pt = $("#ins-protype");
      if (PRO_TYPES[queryParam("pro")]) pt.value = queryParam("pro");
      majTypeInscription();
      onglet(queryParam("onglet") === "inscription" ? 1 : 0, false);
    }
    var tabs = $all("#compte-hors [role=tab]");
    function onglet(i, focus) {
      tabs.forEach(function (t, k) {
        var on = k === i;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      });
      if (focus) tabs[i].focus();
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { onglet(i, false); });
      t.addEventListener("keydown", function (ev) {
        if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
        ev.preventDefault();
        onglet(1 - i, true);
      });
    });
    function majTypeInscription() {
      var pro = ($("#inscription-form input[name=type]:checked") || {}).value === "pro";
      $("#ins-protype-champ").hidden = !pro;
      $("#ins-protype").required = pro;
    }
    $all("#inscription-form input[name=type]").forEach(function (r) { r.addEventListener("change", majTypeInscription); });

    function envoi(form, promesse, ok) {
      var statusEl = $(".form-status", form), button = $("button[type=submit]", form);
      button.disabled = true;
      statusEl.textContent = "Un instant…"; statusEl.className = "form-status";
      return promesse().then(function (r) {
        button.disabled = false;
        statusEl.textContent = "";
        ok(r, statusEl);
      }, function (e) {
        button.disabled = false;
        setStatus(statusEl, false, e.message);
      });
    }
    $("#connexion-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      envoi(f, function () { return auth.connexion(f.email.value.trim(), f.password.value); }, function () {
        f.reset();
        apresConnexion(false);
      });
    });
    $("#inscription-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      var type = ($("input[name=type]:checked", f) || {}).value === "pro" ? "pro" : "eleve";
      var meta = { type: type };
      if (type === "pro") meta.pro_type = f.pro_type.value;
      if (suite) store.set("creno-suite", suite);
      envoi(f, function () { return auth.inscription(f.email.value.trim(), f.password.value, meta, retour); }, function (s, statusEl) {
        if (s) { f.reset(); apresConnexion(false); return; }
        setStatus(statusEl, true, "Presque fini : ouvre l'e-mail qu'on vient de t'envoyer et clique sur le lien pour activer ton compte.");
      });
    });
    $("#oubli-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      envoi(f, function () { return auth.oubli(f.email.value.trim(), retour); }, function (r, statusEl) {
        setStatus(statusEl, true, "Si un compte existe avec cette adresse, tu vas recevoir un e-mail avec un lien pour choisir un nouveau mot de passe. Pense à regarder dans les spams.");
      });
    });
    $("#nouveau-mdp-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      envoi(f, function () { return auth.motDePasse(f.password.value); }, function () {
        f.reset();
        nouveau.hidden = true;
        charger("Ton nouveau mot de passe est enregistré.");
      });
    });

    /* --- connecté --- */
    function charger(message) {
      hors.hidden = true; nouveau.hidden = true; dedans.hidden = false;
      var s = auth.session();
      $("#compte-email").textContent = s ? s.user.email : "";
      var etat = $("#compte-etat");
      etat.textContent = "Chargement de ton compte…"; etat.className = "form-status";
      callFnCompte("compte", { action: "moi" }).then(function (j) {
        if (message) setStatus(etat, true, message); else { etat.textContent = ""; etat.className = "form-status"; }
        afficher(j);
      }).catch(function (e) {
        if (e.status === 401) { afficherHors(e.message); return; }
        setStatus(etat, false, e.message);
      });
    }
    function afficher(j) {
      var p = j.profil || {};
      var pro = p.type === "pro";
      $("#compte-type").textContent = pro ? "Compte pro" + (p.pro_type ? " · " + (PRO_TYPES[p.pro_type] || p.pro_type) : "") : "Compte élève";
      $("#compte-eleve").hidden = pro;
      $("#compte-pro").hidden = !pro;
      // Mes informations
      var f = $("#profil-form");
      f.prenom.value = p.prenom || "";
      f.telephone.value = p.telephone || "";
      f.departement.value = p.departement || "";
      $("#profil-email").textContent = j.user.email;
      $("#profil-cree").textContent = j.user.cree ? "Compte créé le " + jourTxt(j.user.cree) + "." : "";
      if (!pro) afficherEleve(j); else afficherPro(j);
      afficherAvisCompte(pro, p.pro_type);
      // Arrivée sur une partie précise (#pack, #alertes...) une fois le contenu en place
      var cible = location.hash && document.getElementById(location.hash.slice(1));
      if (cible && dedans.contains(cible)) setTimeout(function () { cible.scrollIntoView({ block: "start" }); }, 0);
    }

    // Démarches des départements (table ddt_demarches), réservées aux acheteurs du pack
    var MODES_DDT = { formulaire: "Formulaire en ligne", dossier: "Sur dossier, par e-mail", email: "Demande par e-mail",
      rdvpermis: "Directement sur RdvPermis", ferme: "Formulaire fermé" };
    function lienSur(u) { return /^https?:\/\/[^\s"<>]+$/.test(String(u || "")); }
    function mailSur(m) { return /^[^@\s"<>]+@[^@\s"<>]+\.[^@\s"<>]+$/.test(String(m || "")); }
    function ficheDdt(code, nom, f) {
      var alerte = f.mode === "ferme" || f.a_confirmer;
      var liste = function (t, items) {
        return items && items.length ? "<h4>" + t + '</h4><ul class="tips">' + items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "";
      };
      var contact = mailSur(f.contact) ? '<p>Écris à <a href="mailto:' + esc(f.contact) + '">' + esc(f.contact) + "</a>" +
        (f.telephone ? " ou appelle le " + esc(f.telephone) : "") + " pour connaître la démarche.</p>" : "";
      if (mailSur(f.contact_questions)) contact += '<p class="small">Une question sur le formulaire : <a href="mailto:' + esc(f.contact_questions) + '">' + esc(f.contact_questions) + "</a>.</p>";
      return '<div class="ddt-carte"><div class="ddt-tete"><span class="dep-code">' + esc(code) + "</span><h3>" + esc(nom) + "</h3>" +
        '<span class="chip' + (alerte ? " chip-flag" : "") + '">' + esc(MODES_DDT[f.mode] || "Démarche") + "</span>" +
        (f.a_confirmer ? '<span class="chip chip-flag">À confirmer</span>' : "") + "</div>" +
        (f.service ? '<p class="small">' + esc(f.service) + "</p>" : "") + (f.resume ? "<p>" + esc(f.resume) + "</p>" : "") + contact +
        liste("Les conditions", f.conditions) + liste("Les papiers à joindre", f.pieces) +
        (lienSur(f.lien) ? '<div class="rank-actions"><a class="btn btn-small btn-signal" href="' + esc(f.lien) + '" target="_blank" rel="noopener">' +
          esc(f.lien_txt || "Ouvrir la démarche officielle") + "</a></div>" : "") +
        (lienSur(f.source_url) ? '<p class="small">Source : <a href="' + esc(f.source_url) + '" target="_blank" rel="noopener">' + esc(f.source || "source officielle") + "</a>" +
          (f.verifie_le ? ". Vérifié le " + esc(jourTxt(f.verifie_le)) : "") + ".</p>" : "") + "</div>";
    }
    function afficherDemarches(j) {
      var box = $("#demarches");
      if (!box) return;
      var achete = !!(j.pack && j.pack.achete && j.pack.ddt);
      box.hidden = !achete;
      if (!achete) return;
      var fiches = {};
      (j.ddt || []).forEach(function (r) { if (r && r.fiche) fiches[r.departement] = r.fiche; });
      var sel = $("#demarches-dep"), zone = $("#demarches-zone");
      function montrer() {
        var dep = sel.value;
        if (!dep) {
          zone.innerHTML = '<p class="small">' + plural(Object.keys(fiches).length, "département vérifié", "départements vérifiés") + " pour l'instant. Choisis le tien.</p>";
          return;
        }
        var opt = sel.options[sel.selectedIndex];
        var nom = String(opt ? opt.textContent : dep).replace(/\s*\([0-9AB]+\)\s*$/, "");
        zone.innerHTML = fiches[dep] ? ficheDdt(dep, nom, fiches[dep])
          : '<div class="ddt-inconnu"><p><strong>On n\'a pas encore vérifié la démarche de ce département.</strong> Envoie « Préparer ma demande de place » juste en dessous : on demande à sa DDT comment elle fonctionne, puis on te prépare ta demande.</p></div>';
      }
      if (!sel.value) sel.value = (j.profil && j.profil.departement) || ((j.alertes || [])[0] || {}).departement || "";
      if (!sel.getAttribute("data-pret")) { sel.setAttribute("data-pret", "1"); sel.addEventListener("change", montrer); }
      montrer();
    }

    // Demande de place préparée (comprise dans le pack) : William la prépare et l'envoie par e-mail
    function afficherDossier(j) {
      var box = $("#dossier");
      if (!box) return;
      var achete = !!(j.pack && j.pack.achete && j.pack.ddt);
      box.hidden = !achete;
      if (!achete) return;
      var liste = $("#dossier-liste");
      var ds = j.dossiers || [];
      function ligne(d) {
        return '<li><span class="dep-code">' + esc(d.departement) + "</span><span>Demande envoyée le " + esc(jourTxt(d.created_at)) + " · " +
          (d.traite ? "ta demande préparée t'a été envoyée par e-mail" : "en préparation") + "</span></li>";
      }
      liste.innerHTML = ds.map(ligne).join("");
      liste.hidden = !ds.length;
      var f = $("#dossier-form");
      if (!f.departement.value && j.profil && j.profil.departement) f.departement.value = j.profil.departement;
      if (f.getAttribute("data-pret")) return;
      f.setAttribute("data-pret", "1");
      f.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var st = $(".form-status", f), btn = $("button[type=submit]", f);
        var corps = { action: "dossier" };
        $all("input[name], select[name], textarea[name]", f).forEach(function (c) {
          if (c.type === "radio") { if (c.checked) corps[c.name] = c.value; return; }
          corps[c.name] = c.value.trim();
        });
        btn.disabled = true; st.textContent = "Envoi…"; st.className = "form-status";
        callFnCompte("compte", corps).then(function (r) {
          btn.disabled = false;
          setStatus(st, true, "C'est envoyé. Tu reçois ta demande préparée par e-mail sous " + r.delai + " jours, à " + j.user.email + ".");
          liste.innerHTML = ligne({ departement: corps.departement, created_at: new Date().toISOString(), traite: false }) + liste.innerHTML;
          liste.hidden = false;
          f.reset();
        }).catch(function (e) { btn.disabled = false; setStatus(st, false, e.message); });
      });
    }

    // Mon abonnement « Pack complet » : état, prochain prélèvement, résiliation en 2 clics (Résilier, puis Confirmer).
    function afficherAbonnement(j) {
      var z = $("#abo-zone");
      if (!z) return;
      var a = j.abonnement, p = j.pack || {};
      var parcours = '<a class="link-strong" href="' + esc(link("pack-candidat-libre/parcours/")) + '">Ouvrir les parcours d\'examen</a>';
      if (!a || !a.actif) {
        z.innerHTML = (p.ancien
          ? "<p>Ton Pack candidat libre, acheté avant le 29 décembre 2026, comprend les parcours d'examen, sans abonnement.</p>" + parcours
          : "<p>Pas d'abonnement en cours. Le Pack complet t'ouvre les parcours autour de ton centre, avec le guidage à la voix, et comprend Apprendre à conduire (tes parcours depuis chez toi), le guide et les alertes. Sans engagement.</p>" +
            '<a class="link-strong" href="' + esc(link("pack-candidat-libre/")) + '?formule=parcours#acheter">Voir l\'abonnement</a>') +
          (a && !a.actif && a.fin_periode ? '<p class="small">Ton dernier abonnement s\'est arrêté le ' + esc(jourTxt(a.fin_periode)) + ".</p>" : "");
        return;
      }
      var prix = a.montant ? new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(a.montant / 100) + " par mois" : "";
      var etat;
      if (a.offert) etat = "<p><strong>Pack complet</strong> · accès offert par Créno. Rien n'est prélevé.</p>";
      else if (a.resilie) etat = "<p><strong>Pack complet</strong> · résilié. Tu gardes les parcours jusqu'au <strong>" + esc(jourTxt(a.fin_periode)) +
        "</strong>, puis plus rien n'est prélevé.</p>";
      else etat = "<p><strong>Pack complet</strong>" + (prix ? " · " + esc(prix) : "") + ", sans engagement." +
        (a.fin_periode ? " Prochain prélèvement le <strong>" + esc(jourTxt(a.fin_periode)) + "</strong>." : "") + "</p>" +
        (a.statut === "past_due" ? '<p class="small">Le dernier paiement n\'est pas passé : Stripe réessaie dans les prochains jours. Vérifie ta carte dans l\'e-mail de Stripe.</p>' : "");
      z.innerHTML = '<div class="abo-etat">' + etat + parcours +
        (a.offert ? "" : a.resilie
          ? '<div class="rank-actions"><button class="btn btn-ghost btn-small" type="button" data-abo="reprendre">Garder mon abonnement</button></div>'
          : '<div class="rank-actions"><button class="btn btn-ghost btn-small" type="button" data-abo="resilier">Résilier mon abonnement</button></div>') +
        '<div class="abo-confirmer" hidden><p>Tu gardes les parcours jusqu\'au <strong>' + esc(jourTxt(a.fin_periode)) +
        "</strong>. Ensuite, plus rien n'est prélevé. Tu reçois un e-mail de confirmation.</p>" +
        '<div class="rank-actions"><button class="btn btn-signal btn-small" type="button" data-abo="confirmer">Confirmer la résiliation</button>' +
        '<button class="btn btn-ghost btn-small" type="button" data-abo="annuler">Garder mon abonnement</button></div></div>' +
        '<p class="form-status" role="status" id="abo-statut"></p></div>';
      var conf = $(".abo-confirmer", z), st = $("#abo-statut");
      function envoyer(corps, bouton) {
        bouton.disabled = true; st.textContent = "Un instant…"; st.className = "form-status";
        callFnCompte("compte", corps).then(function (r) {
          j.abonnement = r.abonnement;
          afficherAbonnement(j);
          setStatus($("#abo-statut"), true, corps.resilier ? "C'est fait : ta résiliation est enregistrée. Un e-mail de confirmation part à " + j.user.email + "."
            : "C'est fait : ton abonnement continue.");
        }).catch(function (e) { bouton.disabled = false; setStatus(st, false, e.message); });
      }
      $all("[data-abo]", z).forEach(function (b) {
        b.addEventListener("click", function () {
          var quoi = b.getAttribute("data-abo");
          if (quoi === "resilier") { conf.hidden = false; $("[data-abo=confirmer]", conf).focus(); }
          else if (quoi === "annuler") { conf.hidden = true; $("[data-abo=resilier]", z).focus(); }
          else if (quoi === "confirmer") envoyer({ action: "abonnement", resilier: true }, b);
          else if (quoi === "reprendre") envoyer({ action: "abonnement", reprendre: true }, b);
        });
      });
    }

    function afficherEleve(j) {
      afficherAbonnement(j);
      // Mon pack (le guide est aussi compris dans l'abonnement en cours)
      var zp = $("#pack-zone");
      var abo = !!(j.abonnement && j.abonnement.actif);
      if ((j.pack && j.pack.achete) || abo) {
        zp.innerHTML = "<p>" + (j.pack && j.pack.achete ? "Acheté le " + esc(jourTxt(j.pack.date)) + "." : "Compris dans ton abonnement Pack complet.") +
          " Le lien de téléchargement marche pendant une heure : redemande-le ici quand tu veux.</p>" +
          '<div class="rank-actions"><button class="btn btn-signal btn-small" type="button" id="pack-dl">Télécharger le PDF</button>' +
          '<button class="btn btn-ghost btn-small" type="button" id="pack-mail">Me l\'envoyer par e-mail</button></div>' +
          '<p class="form-status" role="status" id="pack-etat"></p>' +
          (j.pack && j.pack.ddt
            ? '<p>Formule + DDT : tu as aussi la démarche de ton département, ta demande de place préparée et les alertes de tous les départements que tu veux. <a class="link-strong" href="#demarches">La démarche de mon département</a></p>'
            : '<p>Tu as aussi les alertes de tous les départements que tu veux' + (abo || (j.pack && j.pack.ancien) ? " et les parcours d'examen." : ". Les parcours d'examen sont dans l'abonnement Pack complet.") + "</p>");
        $("#pack-dl").addEventListener("click", function () {
          var b = this, st = $("#pack-etat");
          b.disabled = true; st.textContent = "Préparation du lien…"; st.className = "form-status";
          callFnCompte("compte", { action: "pack" }).then(function (r) {
            b.disabled = false;
            st.innerHTML = 'C\'est prêt. <a href="' + esc(r.url) + '" target="_blank" rel="noopener">Ouvrir le Pack candidat libre (PDF)</a>';
            st.className = "form-status is-ok";
            window.open(r.url, "_blank", "noopener");
          }).catch(function (e) { b.disabled = false; setStatus(st, false, e.message); });
        });
        $("#pack-mail").addEventListener("click", function () {
          var b = this, st = $("#pack-etat");
          b.disabled = true; st.textContent = "Envoi…"; st.className = "form-status";
          callFnCompte("compte", { action: "pack_email" }).then(function () {
            b.disabled = false;
            setStatus(st, true, "C'est envoyé à " + j.user.email + ". Le lien marche pendant 7 jours.");
          }).catch(function (e) { b.disabled = false; setStatus(st, false, e.message); });
        });
      } else {
        zp.innerHTML = "<p>Tu n'as pas encore le pack. Il te guide du dossier jusqu'au jour J et te permet de suivre tous les départements que tu veux.</p>" +
          '<a class="link-strong" href="' + esc(link("pack-candidat-libre/")) + '">Découvrir le pack</a>' +
          '<p class="small">Tu l\'as acheté avant d\'avoir un compte ? Utilise le lien reçu après ton paiement, ou écris-nous : on le relie à ton compte.</p>';
      }
      afficherDemarches(j);
      afficherDossier(j);
      // Mes alertes
      var za = $("#alertes-zone");
      var al = j.alertes || [];
      za.innerHTML = al.length ? '<ul class="compte-liste">' + al.map(function (a) {
        var etat = a.statut === "actif" ? "Active" + (a.expire_le && (j.alertes_payantes || a.plan === "abonne") ? " jusqu'au " + jourTxt(a.expire_le) : "")
          : a.statut === "en_attente" ? (j.emails ? "À confirmer : clique sur le lien reçu par e-mail" : "Enregistrée : les e-mails d'alerte arrivent bientôt. En attendant, les places signalées s'affichent ici.")
          : "Arrêtée";
        return '<li><span class="dep-code">' + esc(a.departement) + "</span><span>" + esc(etat) + "</span>" +
          (a.arreter ? ' <a class="link-strong compte-arreter" href="' + esc(a.arreter) + '">Arrêter</a>' : "") + "</li>";
      }).join("") + "</ul>" : '<p>Tu ne suis aucun département pour l\'instant.</p>';
      var pack = !!(j.pack && j.pack.achete) || !!(j.abonnement && j.abonnement.actif);
      var actives = al.filter(function (a) { return a.statut === "actif" || a.statut === "en_attente"; }).length;
      za.innerHTML += '<a class="link-strong" href="' + esc(link("alertes/")) + '#suivre">' +
        (!actives ? "Suivre mon département" : pack ? "Suivre un autre département" : "Changer de département") + "</a>" +
        (actives && !pack ? '<p class="small">En gratuit, tu suis un département à la fois. Avec le <a href="' + esc(link("pack-candidat-libre/")) + '">Pack candidat libre</a>, autant que tu veux.</p>' : "");
      var depSel = $("#places-dep");
      var depDefaut = (al[0] && al[0].departement) || (j.profil && j.profil.departement) || "";
      if (depDefaut && !depSel.value) depSel.value = depDefaut;
      chargerPlaces();
      // Mes demandes aux pros
      var zd = $("#demandes-zone");
      var dm = j.demandes || [];
      zd.innerHTML = dm.length ? '<ul class="demandes">' + dm.map(function (d) {
        var ouverte = d.statut === "ouverte";
        return '<li class="demande"><div class="demande-head"><span class="dep-code">' + esc(d.departement) + "</span><strong>" +
          esc(BESOINS[d.besoin] || d.besoin) + "</strong></div>" +
          (d.budget ? '<p class="demande-prix">Ton prix : ' + esc(euro0.format(d.budget)) + "</p>" : "") +
          "<p>" + esc(d.ville || "Ville non précisée") + " · publiée le " + esc(jourTxt(d.created_at)) + " · " + (ouverte ? "ouverte" : "fermée") + "</p>" +
          (d.reponses && d.reponses.length ? '<ul class="compte-reponses">' + d.reponses.map(function (r) {
            return "<li><strong>" + esc(r.pro_nom) + "</strong> <span class=\"small\">(" + esc(PRO_TYPES[r.pro_type] || r.pro_type) + ", le " + esc(jourTxt(r.created_at)) + ")</span>" +
              "<p><strong>" + (r.accepte ? "✔ Accepte ton prix" : r.prix ? "Te propose " + esc(euro0.format(r.prix)) : "Te répond") + "</strong></p>" +
              (r.message ? "<p>« " + esc(r.message) + " »</p>" : "") +
              (r.conversation_id ? '<p><a class="btn btn-signal btn-small" href="' + esc(link("messages/") + "?c=" + r.conversation_id) + '">Lui répondre sur Créno</a></p>' : "") +
              (r.contact ? '<p class="small">Son contact : <strong>' + esc(r.contact) + "</strong></p>" : "") + "</li>";
          }).join("") + "</ul>" : '<p class="small">Pas encore de réponse. Les pros de ton département la voient dans les annonces.</p>') +
          (ouverte ? '<a class="btn btn-ghost btn-small" href="' + esc(link("pro/demandes/fermer/")) + "?t=" + encodeURIComponent(d.token) + '">J\'ai trouvé : fermer ma demande</a>' : "") +
          "</li>";
      }).join("") + "</ul>" : "<p>Tu n'as publié aucune demande. Besoin d'un examen blanc, d'heures avec un moniteur ou d'une voiture à double commande ?</p>";
      zd.innerHTML += '<a class="link-strong" href="' + esc(link("annonces/demandes/")) + '#publier">Publier une demande à mon prix</a>';
    }
    function chargerPlaces() {
      var dep = $("#places-dep").value;
      var ul = $("#places-liste"), st = $("#places-etat");
      ul.innerHTML = "";
      if (!dep) { st.textContent = "Choisis un département pour voir les places signalées."; return; }
      st.textContent = "Chargement…";
      callFnCompte("compte", { action: "places", departement: dep }).then(function (r) {
        var pl = r.places || [];
        st.textContent = pl.length ? plural(pl.length, "signalement", "signalements") + " dans le " + dep + " ces 30 derniers jours. Une place signalée peut déjà être prise."
          : "Aucune place signalée dans le " + dep + " ces 30 derniers jours.";
        ul.innerHTML = pl.map(function (x) {
          return "<li><span><strong>" + esc(x.centre) + "</strong>" + (x.creneau ? " · " + esc(x.creneau) : "") + "</span>" +
            '<span class="sub">' + esc(ilYa(x.created_at)) + (x.details ? " · " + esc(x.details) : "") + "</span></li>";
        }).join("");
      }).catch(function (e) { st.textContent = e.message; });
    }
    $("#places-dep").addEventListener("change", chargerPlaces);

    // Crédits de contact (moniteurs) : la section reste cachée tant que le paiement au contact est éteint
    // (site.json paiement_au_contact) et que le compte n'a rien acheté. Retour de Stripe : ?contacts=<session>.
    function afficherContacts() {
      var sec = $("#contacts");
      if (!sec) return;
      var sid = queryParam("contacts");
      var corps = { action: "contacts" };
      if (sid) corps.session_id = sid;
      callFnCompte("compte", corps).then(function (c) {
        if (sid && history.replaceState) history.replaceState(null, "", location.pathname + "#contacts");
        if (!c.actif && !c.achetes) { sec.hidden = true; return; }
        sec.hidden = false;
        var s = auth.session() || { user: {} };
        var lien = CONFIG.lienContactsMoniteur;
        var prix = eur(c.prix_centimes / 100);
        $("#contacts-zone").innerHTML = '<p class="compte-chiffre"><strong>' + intFmt.format(c.solde) + "</strong> " +
          (c.solde > 1 ? "crédits" : "crédit") + " de contact</p>" +
          "<p>Répondre à une demande d'élève coûte 1 crédit (" + esc(prix) + "). " +
          (c.utilises ? plural(c.utilises, "crédit utilisé", "crédits utilisés") + " depuis le début." : "") + "</p>" +
          (lien ? '<a class="btn btn-signal" href="' + esc(lien + (lien.indexOf("?") === -1 ? "?" : "&") + "client_reference_id=contacts-" + s.user.id +
            (s.user.email ? "&prefilled_email=" + encodeURIComponent(s.user.email) : "")) + '">Acheter des crédits</a>'
            : '<p class="notice">L\'achat de crédits arrive bientôt.</p>') +
          (sid ? '<p class="form-status is-ok">Merci ! Ton paiement est bien arrivé : tes crédits sont ajoutés.</p>' : "");
      }).catch(function (e) {
        sec.hidden = false;
        $("#contacts-zone").innerHTML = '<p class="form-status is-error">' + esc(e.message) + "</p>";
      });
    }

    // Les offres publiées par le pro dans les annonces (fonction pros, mes_offres / offre_retirer)
    function afficherMesOffres() {
      var z = $("#mes-offres-zone");
      if (!z) return;
      z.innerHTML = '<p class="small">Chargement…</p>';
      callFnCompte("pros", { action: "mes_offres" }).then(function (j) {
        var os = j.offres || [], auj = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
        var publier = '<a class="link-strong" href="' + esc(link("annonces/")) + '#publier-offre">Publier une offre</a>';
        if (!(j.liens || []).length) {
          z.innerHTML = "<p>Pour publier des offres dans les annonces, relie d'abord ton établissement (ci-dessus). Dès que Créno l'a vérifié, c'est ouvert.</p>";
          return;
        }
        z.innerHTML = (os.length ? '<ul class="compte-liste">' + os.map(function (o) {
          var enLigne = o.statut === "publiee" && o.fin >= auj;
          var etat = enLigne ? "en ligne jusqu'au " + dateCourte(o.fin) : o.statut === "retiree_admin" ? "retirée par Créno" + (o.motif ? " : " + o.motif : "")
            : o.statut === "retiree" ? "retirée" : "terminée";
          return "<li><span>" + esc(o.titre) + " · " + esc(euro0.format(o.prix)) + " · " + esc(etat) + "</span>" +
            (enLigne ? ' <button class="lien-bouton" type="button" data-retirer-offre="' + o.id + '">Retirer</button>' : "") + "</li>";
        }).join("") + "</ul>" : "<p>Tu n'as pas encore publié d'offre.</p>") + publier;
        $all("[data-retirer-offre]", z).forEach(function (b) {
          b.addEventListener("click", function () {
            b.disabled = true;
            callFnCompte("pros", { action: "offre_retirer", id: Number(b.getAttribute("data-retirer-offre")) }).then(afficherMesOffres)
              .catch(function (e) { b.disabled = false; z.insertAdjacentHTML("beforeend", '<p class="form-status is-error">' + esc(e.message) + "</p>"); });
          });
        });
      }).catch(function (e) { z.innerHTML = '<p class="form-status is-error">' + esc(e.message) + "</p>"; });
    }

    function afficherPro(j) {
      afficherMesOffres();
      var p = j.profil || {};
      if (p.pro_type === "moniteur") afficherContacts(); else $("#contacts").hidden = true;
      var liens = j.liens || [];
      var zl = $("#liens-zone");
      var lf = $("#lier-form");
      if (!lf.pro_type.value && p.pro_type) lf.pro_type.value = p.pro_type;
      majLier();
      $("#lier-titre").textContent = liens.length ? "Ajouter un autre établissement" : "Relier mon établissement";
      if (!liens.length) {
        zl.innerHTML = "<p>Relie ton compte à ton auto-école ou à ton agence : tu verras ton rang, ton badge, les élèves qui ont cliqué pour te contacter et ton abonnement Créno Pro.</p>";
        $("#cpro-zone").innerHTML = "<p>Relie d'abord ton établissement, juste au-dessus.</p>";
      } else {
        zl.innerHTML = '<ul class="compte-etabs">' + liens.map(function (l, i) {
          return '<li class="panel compte-etab" data-lien="' + i + '"><h3>' + esc(l.nom) + "</h3>" +
            '<p class="small">' + esc(l.departement ? "Département " + l.departement : "") + "</p>" +
            (l.statut === "verifie" ? '<div class="compte-etab-detail">Chargement…</div>'
              : l.statut === "refuse" ? '<p class="form-status is-error">Nous n\'avons pas pu vérifier que tu représentes cet établissement. Écris-nous si c\'est une erreur.</p>'
              : '<p class="notice">En attente de vérification. On t\'appelle ou on t\'écrit pour vérifier que c\'est bien toi, puis tes chiffres s\'affichent ici.</p>') +
            "</li>";
        }).join("") + "</ul>";
        Promise.all([fetchJSON("data/badges.json").catch(function () { return { top: {}, deps: {} }; }),
                     fetchJSON("data/partenaires.json").catch(function () { return {}; }), chargerLoueurs()]).then(function (r) {
          var badges = r[0], partenaires = (r[1] && r[1].auto_ecoles) || {}, loueurs = r[2];
          var cpro = [];
          liens.forEach(function (l, i) {
            var zone = $('[data-lien="' + i + '"] .compte-etab-detail', zl);
            var ae = l.pro_ref.indexOf("ae-") === 0;
            var id = ae ? l.pro_ref.slice(3) : "";
            var loueur = l.pro_ref.indexOf("loueur-") === 0 ? loueurs.filter(function (x) { return "loueur-" + slugJS(x.nom) === l.pro_ref; })[0] : null;
            if (l.statut === "verifie") {
              cpro.push({ nom: l.nom, ae: ae, actif: ae ? !!partenaires[id] : !!(loueur && loueur.formule === "partenaire"),
                          depuis: ae && partenaires[id] ? partenaires[id].depuis : "", id: id, pro_ref: l.pro_ref });
            }
            if (!zone) return;
            detailEtab(zone, l, ae, id, loueur, badges);
          });
          afficherCrenoPro(cpro, j.user.email);
        });
      }
      // Mes réponses aux élèves
      var rz = $("#reponses-zone");
      var env = j.reponses_envoyees || [];
      rz.innerHTML = (env.length ? '<ul class="compte-liste compte-liste-col">' + env.map(function (r) {
        var d = r.demandes_pros || {};
        return "<li><strong>" + esc(BESOINS[d.besoin] || d.besoin || "Demande") + "</strong>" +
          '<span class="sub">' + esc([d.ville, d.departement].filter(Boolean).join(", ")) + " · le " + esc(jourTxt(r.created_at)) +
          (d.statut && d.statut !== "ouverte" ? " · demande fermée" : "") + "</span>" +
          (r.message ? '<span class="sub">Ton message : « ' + esc(r.message) + " »</span>" : "") + "</li>";
      }).join("") + "</ul>" : "<p>Tu n'as encore répondu à aucune demande.</p>") +
        '<p class="small">L\'élève reçoit ta réponse par e-mail, avec ton contact : il te répond directement, par e-mail ou par téléphone.</p>' +
        '<a class="link-strong" href="' + esc(link("annonces/demandes/")) + '">Voir les demandes d\'élèves</a>';
    }
    function detailEtab(zone, l, ae, id, loueur, badges) {
      var mois = (l.mois || []).slice().sort(function (a, b) { return a.mois < b.mois ? 1 : -1; });
      var dernier = mois[0];
      var total = mois.reduce(function (t, m) { return t + (m.personnes_action || 0); }, 0);
      var chiffres = '<dl class="facts compte-facts">' +
        "<div><dt>" + intFmt.format(dernier ? dernier.personnes_action : 0) + "</dt><dd>élèves ont cliqué pour te contacter" +
        (dernier ? " en " + esc(moisTxt(dernier.mois)) : " ce mois-ci") + "</dd></div>" +
        "<div><dt>" + intFmt.format(total) + "</dt><dd>depuis le début</dd></div>" +
        "<div><dt>" + intFmt.format(l.reponses_demandes || 0) + "</dt><dd>élèves contactés grâce aux demandes</dd></div></dl>" +
        (l.rapport ? '<a class="link-strong" href="' + esc(l.rapport) + '">Voir mon rapport complet</a>' : "");
      if (!ae) {
        zone.innerHTML = (loueur ? "<p>Ton agence est affichée sur Créno (" + esc(loueur.ville) + ")" +
          (loueur.formule === "partenaire" ? ", en tête de liste avec Créno Pro." : ", avec l'inscription gratuite.") + "</p>"
          : l.pro_ref.indexOf("loueur-") === 0 ? '<p>Ton agence n\'est pas encore affichée sur Créno. <a href="' + esc(link("pro/")) + '#inscrire-agence">Inscris-la</a> (gratuit).</p>' : "") +
          chiffres;
        return;
      }
      fetchJSON("data/rangs/" + encodeURIComponent(l.departement) + ".json").catch(function () { return {}; }).then(function (rangs) {
        var r = rangs[id];
        var fiche = badges.deps && badges.deps[l.departement] ? link(badges.deps[l.departement]) + "#ae-" + encodeURIComponent(id) : "";
        var rangTxt = r ? '<p class="compte-rang"><span class="rank-plate">' + r[0] + "</span> <span><strong>" + r[0] + (r[0] === 1 ? "re" : "e") +
          " sur " + intFmt.format(r[1]) + "</strong> auto-écoles classées dans le " + esc(l.departement) + " (indice " + r[2] + " sur 100)</span></p>"
          : "<p>Ton auto-école n'a pas encore de taux de réussite publié : elle est listée à part, sans rang. Elle sera classée dès que la Sécurité routière publiera son taux.</p>";
        var badge = badges.top && badges.top[id] ? '<div class="compte-badge"><img src="' + esc(ROOT + "badges/" + id + ".svg") + '" alt="Badge Créno : top 10 du département" width="200" loading="lazy">' +
          '<a class="link-strong" href="' + esc(link("pro/")) + '#badge">Mettre le badge sur mon site</a></div>' : "";
        zone.innerHTML = rangTxt + (fiche ? '<a class="link-strong" href="' + esc(fiche) + '">Voir ma fiche dans le classement</a>' : "") + badge + chiffres;
      });
    }
    function afficherCrenoPro(liste, email) {
      var z = $("#cpro-zone");
      if (!liste.length) { z.innerHTML = "<p>Ton abonnement s'affiche ici dès que ton établissement est vérifié.</p>"; return; }
      var gerer = CONFIG.lienGererAbonnement
        ? '<a class="btn btn-ghost btn-small" href="' + esc(CONFIG.lienGererAbonnement) + (email ? "?prefilled_email=" + encodeURIComponent(email) : "") +
          '" target="_blank" rel="noopener">Gérer mon abonnement (factures, carte, arrêt)</a>'
        : '<a class="btn btn-ghost btn-small" href="' + esc(link("contact/")) + '">Arrêter ou modifier : écris-nous</a>';
      z.innerHTML = '<ul class="compte-liste compte-liste-col">' + liste.map(function (c) {
        return "<li><strong>" + esc(c.nom) + "</strong><span class=\"sub\">" + (c.actif ? "Créno Pro actif" + (c.depuis ? " depuis le " + esc(jourTxt(c.depuis)) : "") +
          " : mis en avant, avec la mention « Partenaire payant ». Ton rang ne change pas." : "Pas d'abonnement Créno Pro (facultatif).") + "</span>" +
          (c.actif ? "" : '<a class="link-strong" href="' + esc(link("pro/")) + (c.ae ? "#creno-pro" : "#inscrire-agence") + '">Passer à Créno Pro (' +
            esc(page.getAttribute("data-prix-pro") || "") + " par mois)</a>") + "</li>";
      }).join("") + "</ul>" +
        (liste.some(function (c) { return c.actif; }) ? '<div class="rank-actions">' + gerer + "</div>" : "");
    }
    // Relier un établissement
    var lf = $("#lier-form");
    initSchoolPicker(lf);
    function majLier() {
      var t = lf.pro_type.value;
      $("#lier-ae").hidden = t !== "auto-ecole";
      $("#lier-nom-champ").hidden = !(t === "loueur" || t === "moniteur");
      $("#lier-ecole").required = t === "auto-ecole";
      $("#lier-nom").required = t === "loueur" || t === "moniteur";
      $("#lier-nom-label").textContent = t === "loueur" ? "Nom de ton agence" : "Ton nom et ton auto-école de rattachement";
    }
    lf.pro_type.addEventListener("change", majLier);
    lf.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var corps = { action: "lier", pro_type: lf.pro_type.value, departement: lf.departement.value };
      if (corps.pro_type === "auto-ecole") {
        corps.auto_ecole_id = lf.auto_ecole_id.value;
        if (!corps.auto_ecole_id) { setStatus($(".form-status", lf), false, "Choisis ton auto-école dans la liste qui s'affiche quand tu tapes son nom."); return; }
      } else corps.nom = lf.nom.value.trim();
      envoi(lf, function () { return callFnCompte("compte", corps); }, function () {
        lf.reset();
        charger("C'est envoyé. On vérifie que tu représentes bien cet établissement, puis tes chiffres s'affichent ici.");
      });
    });
    // Mes informations
    $("#profil-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      envoi(f, function () {
        return callFnCompte("compte", { action: "profil", prenom: f.prenom.value.trim(), telephone: f.telephone.value.trim(), departement: f.departement.value });
      }, function (r, statusEl) { setStatus(statusEl, true, "C'est enregistré."); });
    });
    $("#mdp-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      envoi(f, function () { return auth.motDePasse(f.password.value); }, function (r, statusEl) {
        f.reset();
        setStatus(statusEl, true, "Ton nouveau mot de passe est enregistré.");
      });
    });
    $("#deconnexion").addEventListener("click", function () {
      auth.deconnexion();
      afficherHors();
      setStatus($("#compte-hors-etat"), true, "Tu es déconnecté.");
      window.scrollTo(0, 0);
    });
    $("#supprimer-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      if (f.confirmation.value.trim() !== "SUPPRIMER") { setStatus($(".form-status", f), false, "Écris SUPPRIMER en majuscules pour confirmer."); return; }
      envoi(f, function () { return callFnCompte("compte", { action: "supprimer", confirmation: "SUPPRIMER" }); }, function () {
        auth.oublier();
        dedans.hidden = true;
        hors.hidden = false;
        setStatus($("#compte-hors-etat"), true, "Ton compte est supprimé, avec tes demandes et tes alertes. À bientôt sur la route !");
        onglet(0, false);
      });
    });

    /* --- démarrage : retour d'un lien e-mail (#access_token=...), sinon session de l'appareil --- */
    var h = location.hash.slice(1);
    if (/(^|&)(access_token|error_description)=/.test(h)) {
      var p = {};
      h.split("&").forEach(function (kv) {
        var i = kv.indexOf("=");
        if (i > 0) p[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, " "));
      });
      if (history.replaceState) history.replaceState(null, "", location.pathname + location.search);
      if (p.error_description || !p.access_token) {
        afficherHors("Ce lien ne marche plus : il a peut-être expiré ou déjà servi. Connecte-toi, ou redemande un lien avec « Mot de passe oublié ».");
        return;
      }
      auth.depuisLien(p).then(function () {
        if (p.type === "recovery") {
          hors.hidden = true; dedans.hidden = true; nouveau.hidden = false;
          $("#nouveau-mdp").focus();
          return;
        }
        apresConnexion(true);
      }).catch(function (e) { afficherHors(e.message); });
      return;
    }
    if (auth.session()) charger(); else afficherHors();
  }

  /* ---------- Recherche de ville ---------- */
  var searchIndex = null;
  // data/recherche.json : { d: [[code, nom, url, nb]], v: [[nom, codes postaux, code dép., slug, nb]] }
  function expandSearch(raw) {
    var deps = {};
    var list = raw.d.map(function (d) {
      deps[d[0]] = d;
      return { t: "d", n: d[1], s: "Département " + d[0], u: d[2], c: d[3], k: norm(d[1] + " " + d[0]) };
    });
    raw.v.forEach(function (v) {
      var dep = deps[v[2]];
      if (!dep) return;
      var cps = v[1].split(" ");
      list.push({
        t: "v", n: v[0], s: cps.slice(0, 2).join(", ") + ", " + dep[1], c: v[4], k: norm(v[0] + " " + v[1]),
        u: v[3] ? dep[2] + v[3] + "/" : dep[2] + "?q=" + encodeURIComponent(norm(v[0])).replace(/%20/g, "+")
      });
    });
    return list;
  }
  function loadSearch() {
    if (!searchIndex) {
      searchIndex = fetchJSON("data/recherche.json").then(expandSearch).catch(function (e) { searchIndex = null; throw e; });
    }
    return searchIndex;
  }

  function findMatches(list, q) {
    var nq = norm(q);
    if (!nq) return [];
    var digits = /^\d{2,5}$/.test(nq.replace(/\s/g, ""));
    var out = [];
    for (var i = 0; i < list.length && out.length < 40; i++) {
      var it = list[i];
      var keys = it.k;
      var score = -1;
      if (digits) {
        var d = nq.replace(/\s/g, "");
        if ((" " + keys + " ").indexOf(" " + d) !== -1) score = it.t === "d" && keys.slice(-d.length) === d ? 3 : 2;
      } else if (keys.indexOf(nq) === 0) {
        score = 3;
      } else if ((" " + keys).indexOf(" " + nq) !== -1) {
        score = 2;
      } else if (nq.length >= 3 && keys.indexOf(nq) !== -1) {
        score = 1;
      }
      if (score >= 0) out.push({ it: it, score: score });
    }
    out.sort(function (a, b) {
      return b.score - a.score || (a.it.t === "d" ? -1 : 0) - (b.it.t === "d" ? -1 : 0) || b.it.c - a.it.c;
    });
    return out.slice(0, 8).map(function (x) { return x.it; });
  }

  function initFinder(form) {
    var input = $("input[type=search]", form);
    var list = $(".finder-list", form);
    var msg = $(".finder-msg", form);
    var results = [];
    var active = -1;

    function close() {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      active = -1;
    }
    function setActive(i) {
      var items = $all("[role=option]", list);
      items.forEach(function (el, j) { el.setAttribute("aria-selected", j === i ? "true" : "false"); });
      active = i;
      if (items[i]) input.setAttribute("aria-activedescendant", items[i].id);
    }
    function render() {
      var q = input.value;
      msg.textContent = "";
      if (norm(q).length < 2) { close(); return; }
      loadSearch().then(function (data) {
        if (input.value !== q) return;
        results = findMatches(data, q);
        if (!results.length) {
          close();
          msg.textContent = "Aucune ville ni département trouvé pour « " + q + " ». Vérifie l'orthographe ou tape le code postal.";
          return;
        }
        list.innerHTML = results.map(function (it, i) {
          var count = it.t === "d" ? plural(it.c, "auto-école classée", "auto-écoles classées") : plural(it.c, "auto-école", "auto-écoles");
          return '<li role="option" id="finder-opt-' + i + '" aria-selected="false">' +
            '<a href="' + esc(link(it.u)) + '" tabindex="-1">' +
            '<span class="opt-name">' + esc(it.n) + '</span>' +
            '<span class="opt-sub">' + esc(it.s) + '</span>' +
            '<span class="opt-count">' + count + '</span></a></li>';
        }).join("");
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        setActive(0);
      }).catch(function () {
        msg.textContent = "La recherche n'a pas pu se charger. Vérifie ta connexion.";
      });
    }
    function go(i) {
      if (results[i]) location.href = link(results[i].u);
    }

    input.addEventListener("input", render);
    input.addEventListener("focus", function () { loadSearch().catch(function () {}); if (input.value) render(); });
    input.addEventListener("keydown", function (ev) {
      if (list.hidden) return;
      if (ev.key === "ArrowDown") { ev.preventDefault(); setActive(Math.min(active + 1, results.length - 1)); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); setActive(Math.max(active - 1, 0)); }
      else if (ev.key === "Escape") { close(); }
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (results.length && !list.hidden) { go(active < 0 ? 0 : active); return; }
      var q = input.value;
      if (norm(q).length < 2) { msg.textContent = "Tape au moins deux lettres ou un code postal."; return; }
      loadSearch().then(function (data) {
        results = findMatches(data, q);
        if (results.length) go(0);
        else msg.textContent = "Aucune ville ni département trouvé pour « " + q + " ».";
      });
    });
    document.addEventListener("click", function (ev) { if (!form.contains(ev.target)) close(); });

    if (input.hasAttribute("data-prefill")) {
      var q = queryParam("q");
      if (q) { input.value = q; render(); }
    }
  }

  /* ---------- Filtres d'une page ville ---------- */
  function initFiltresVille() {
    var form = $("#filtres-ville");
    if (!form) return;
    form.hidden = false;
    var lignes = $all(".ranking-city > li[data-labels]");
    var cases = $all("#filtres-ville input[data-label]");
    function appliquer() {
      var voulus = cases.filter(function (c) { return c.checked; }).map(function (c) { return c.getAttribute("data-label"); });
      var nb = 0;
      lignes.forEach(function (li) {
        var labels = (li.getAttribute("data-labels") || "").split(" ");
        var ok = voulus.every(function (v) { return labels.indexOf(v) !== -1; });
        li.hidden = !ok;
        if (ok) nb++;
      });
      $("#ville-vide").hidden = nb > 0;
    }
    cases.forEach(function (c) { c.addEventListener("change", appliquer); });
  }

  /* ---------- Classement d'un département ---------- */
  function initRanking() {
    var ol = $("#ranking[data-dynamic]");
    if (!ol) return;
    var filters = $("#filters");
    filters.hidden = false;
    var dep = BODY.getAttribute("data-dep");

    var rows = $all("li.rank-row", ol).map(function (li) {
      var cout = li.getAttribute("data-cout");
      return {
        li: li,
        id: li.id,
        rang: Number(li.getAttribute("data-rang")),
        taux: Number(li.getAttribute("data-taux")),
        cout: cout === "" ? null : Number(cout),
        labels: (li.getAttribute("data-labels") || "").split(" "),
        q: li.getAttribute("data-q") || ""
      };
    });
    var avecPrix = rows.some(function (r) { return r.cout != null; });
    // La barre « Budget maximum » n'existe que si filtre_budget vaut true dans site.json.
    var fBudget = $("#f-budget"), fUnknown = $("#f-unknown");
    var unranked = $all("#unranked li[data-q]");
    var crits = $all("#filters input[data-label]");
    var saved = store.get("creno-filtres", null) || {};
    var state = {
      search: queryParam("q") || "",
      budget: fBudget ? saved.budget || BUDGET_MAX : BUDGET_MAX,
      sort: saved.sort || "indice",
      unknown: fUnknown && typeof saved.unknown === "boolean" ? saved.unknown : true,
      crit: saved.crit || {},
      limit: PAGE
    };

    $("#f-search").value = state.search;
    if (fBudget) fBudget.value = state.budget;
    $("#f-sort").value = state.sort;
    if (fUnknown) fUnknown.checked = state.unknown;
    crits.forEach(function (c) {
      if (c.disabled) state.crit[c.getAttribute("data-label")] = false;
      c.checked = !!state.crit[c.getAttribute("data-label")];
    });
    if (fBudget) fBudget.disabled = !avecPrix;
    if (fUnknown) fUnknown.disabled = !avecPrix;
    if (window.matchMedia && window.matchMedia("(max-width: 600px)").matches) $(".more-filters").open = false;

    // Arrivée depuis un lien vers une auto-école précise (#ae-...) : on la montre.
    var target = location.hash && location.hash.indexOf("#ae-") === 0 ? location.hash.slice(1) : "";

    function save() {
      store.set("creno-filtres", { budget: state.budget, sort: state.sort, unknown: state.unknown, crit: state.crit });
    }

    function render() {
      var q = norm(state.search);
      var wanted = Object.keys(state.crit).filter(function (k) { return state.crit[k]; });
      var shown = rows.filter(function (r) {
        if (q && r.q.indexOf(q) === -1) return false;
        for (var i = 0; i < wanted.length; i++) if (r.labels.indexOf(wanted[i]) === -1) return false;
        if (!avecPrix) return true;
        if (r.cout == null) return state.unknown;
        return state.budget >= BUDGET_MAX || r.cout <= state.budget;
      });
      if (state.sort === "taux") shown.sort(function (a, b) { return b.taux - a.taux || a.rang - b.rang; });
      else if (state.sort === "cout") shown.sort(function (a, b) {
        if (a.cout == null && b.cout == null) return a.rang - b.rang;
        if (a.cout == null) return 1;
        if (b.cout == null) return -1;
        return a.cout - b.cout;
      });
      else shown.sort(function (a, b) { return a.rang - b.rang; });

      var limit = state.limit;
      if (target) {
        var pos = shown.map(function (r) { return r.id; }).indexOf(target);
        if (pos >= limit) limit = pos + 1;
      }
      var visible = {};
      shown.forEach(function (r, i) { if (i < limit) visible[r.id] = true; });
      rows.forEach(function (r) { r.li.hidden = !visible[r.id]; });
      shown.forEach(function (r) { ol.appendChild(r.li); });
      rows.forEach(function (r) { if (!visible[r.id]) ol.appendChild(r.li); });

      $("#ranking-empty").hidden = shown.length > 0;
      var more = $("#ranking-more");
      var left = shown.length - limit;
      more.hidden = left <= 0;
      if (left > 0) more.textContent = "Afficher " + Math.min(PAGE, left) + " de plus (" + intFmt.format(left) + " restantes)";

      // Les auto-écoles sans taux publié suivent aussi la recherche.
      var nbSans = 0;
      unranked.forEach(function (li) {
        var ok = !q || (li.getAttribute("data-q") || "").indexOf(q) !== -1;
        li.hidden = !ok;
        if (ok) nbSans++;
      });
      var details = $("#unranked");
      if (details && q) details.open = nbSans > 0 && nbSans < unranked.length;

      var summary = plural(rows.length, "auto-école classée", "auto-écoles classées") + " dans le " + dep + ".";
      if (shown.length !== rows.length) {
        summary += shown.length ? " " + plural(shown.length, "correspond", "correspondent") + " à ta recherche." : " Aucune ne correspond à ta recherche.";
      }
      $("#zone-summary").textContent = summary;
      var empty = $("#ranking-empty");
      empty.textContent = q && !shown.length && nbSans
        ? "Aucune auto-école classée ici, mais " + plural(nbSans, "auto-école sans taux publié correspond", "auto-écoles sans taux publié correspondent") + " : elles sont listées plus bas."
        : "Aucune auto-école ne correspond. Retire un filtre" + (fBudget ? " ou monte ton budget." : ".");
      if (fBudget) $("#f-budget-out").textContent = state.budget >= BUDGET_MAX ? "pas de limite" : eur(state.budget);
    }

    function update() { state.limit = PAGE; target = ""; render(); save(); }

    $("#f-search").addEventListener("input", function (ev) { state.search = ev.target.value; update(); });
    if (fBudget) fBudget.addEventListener("input", function (ev) { state.budget = Number(ev.target.value); update(); });
    $("#f-sort").addEventListener("change", function (ev) { state.sort = ev.target.value; update(); });
    if (fUnknown) fUnknown.addEventListener("change", function (ev) { state.unknown = ev.target.checked; update(); });
    crits.forEach(function (c) {
      c.addEventListener("change", function () { state.crit[c.getAttribute("data-label")] = c.checked; update(); });
    });
    $("#f-zone").addEventListener("change", function (ev) { location.href = link(ev.target.value); });
    $("#ranking-more").addEventListener("click", function () { state.limit += PAGE; render(); });

    render();
    if (target && document.getElementById(target)) {
      var el = document.getElementById(target);
      el.classList.add("is-target");
      el.scrollIntoView({ block: "center" });
    }
  }

  /* ---------- Calculateur ---------- */
  function initCalc() {
    if (!$("#calc")) return;
    var ids = ["calc-forfait", "calc-incluses", "calc-prix", "calc-besoin", "calc-frais", "calc-budget"];
    var saved = store.get("creno-calc", null);
    if (saved) ids.forEach(function (id) { if (saved[id] != null) $("#" + id).value = saved[id]; });

    function val(id) { var n = parseFloat($("#" + id).value); return isNaN(n) ? 0 : n; }
    function update() {
      var forfait = val("calc-forfait"), incluses = val("calc-incluses"), prix = val("calc-prix");
      var besoin = val("calc-besoin"), frais = val("calc-frais"), budget = val("calc-budget");
      var enPlus = Math.max(0, besoin - incluses);
      var total = forfait + enPlus * prix + frais;
      $("#calc-total").textContent = eur(total);
      $("#calc-lines").innerHTML =
        '<div><dt>Forfait</dt><dd>' + eur(forfait) + '</dd></div>' +
        '<div><dt>' + enPlus + (enPlus > 1 ? " heures" : " heure") + ' en plus × ' + eur(prix) + '</dt><dd>' + eur(enPlus * prix) + '</dd></div>' +
        '<div><dt>Présentation à l\'examen</dt><dd>' + eur(frais) + '</dd></div>';
      var verdict = $("#calc-verdict");
      if (budget > 0) {
        var diff = budget - total;
        verdict.textContent = diff >= 0
          ? "Dans ton budget, il te reste " + eur(diff) + "."
          : "Au-dessus de ton budget de " + eur(-diff) + ".";
      } else {
        verdict.textContent = "";
      }
      var snap = {}; ids.forEach(function (id) { snap[id] = $("#" + id).value; });
      store.set("creno-calc", snap);
    }
    ids.forEach(function (id) { $("#" + id).addEventListener("input", update); });
    update();
  }

  /* ---------- Offres cachées tant que leur lien de paiement est vide (config.js) ---------- */
  // <section data-si-config="lienCrenoProMoniteur" hidden> : visible seulement si ce lien est rempli.
  function initSiConfig() {
    $all("[data-si-config]").forEach(function (el) {
      if (CONFIG[el.getAttribute("data-si-config")]) el.hidden = false;
    });
    // <p data-sans-config="lienExamensCode"> : le contraire, visible tant que ce lien est vide (« bientôt »).
    $all("[data-sans-config]").forEach(function (el) {
      if (CONFIG[el.getAttribute("data-sans-config")]) el.hidden = true;
    });
  }

  /* ---------- Formulaires ---------- */
  // Chaque formulaire va dans sa table Supabase (voir supabase/migrations).
  var TABLES = {
    declaration: "declarations", loueur: "loueurs_proposes", alerte: "alertes",
    demande_pro: "demandes_pros", pro: "pros_proposes", contact_pro: "contacts_pros", tarifs: "tarifs_proposes"
  };
  var NUMBERS = ["forfait", "heures_incluses", "prix_heure", "heures_total", "frais_examen", "heures_forfait", "prix_bilan", "budget", "heures"];
  // Ces formulaires passent par la fonction serveur « pros » : elle enregistre et te prévient par e-mail.
  var VIA_PROS = { demande_pro: true, pro: true, contact_pro: true, tarifs: true, loueur: true, creno_pro: true };
  var MERCI = {
    declaration: "Merci, ta réponse est envoyée.",
    demande_pro: "C'est en ligne ! Les pros d'accord avec ton prix l'acceptent, les autres te proposent le leur : leurs réponses arrivent dans tes messages (enveloppe en haut de la page) et par e-mail.",
    pro: "Merci ! On vérifie ton autorisation d'enseigner et ton auto-école, puis on publie ta vitrine. On revient vers toi par téléphone ou par e-mail.",
    contact_pro: "Merci, ton message est envoyé. On te répond vite.",
    tarifs: "Merci ! On vérifie tes tarifs (avec ta page de tarifs ou par téléphone) avant de les afficher sur ta fiche.",
    loueur: "Merci ! On vérifie ton agence et on l'ajoute sur Créno, gratuitement.",
    loueur_pro: "Merci ! On te recontacte très vite pour activer Créno Pro.",
    creno_pro: "Merci ! On te recontacte très vite pour activer Créno Pro."
  };

  function initSchoolPicker(form) {
    var input = $("input[name=auto_ecole_nom][list]", form);
    if (!input) return;
    var hidden = $("input[name=auto_ecole_id]", form);
    var datalist = document.getElementById(input.getAttribute("list"));
    function resolve() {
      hidden.value = "";
      $all("option", datalist).forEach(function (o) { if (o.value === input.value) hidden.value = o.getAttribute("data-id") || ""; });
    }
    input.addEventListener("input", resolve);
    input.addEventListener("change", resolve);

    var depSel = $("select[data-load-ecoles]", form);
    if (depSel) {
      depSel.addEventListener("change", function () {
        datalist.innerHTML = "";
        input.value = ""; hidden.value = "";
        if (!depSel.value) return;
        fetchJSON("data/departements/" + encodeURIComponent(depSel.value) + ".json").then(function (dep) {
          datalist.innerHTML = dep.ecoles.map(function (e) {
            return '<option value="' + esc(e.nom + ", " + e.ville) + '" data-id="' + esc(e.id) + '"></option>';
          }).join("");
        }).catch(function () { /* la saisie libre reste possible */ });
      });
    }
  }

  /* ---------- Piège à robots des formulaires ---------- */
  // Un champ invisible (les robots le remplissent, pas les gens) et le temps passé sur la page :
  // un robot envoie le formulaire en moins de 2 secondes. Le serveur ignore alors l'envoi sans le dire.
  var DEBUT_PAGE = Date.now();
  function poserPiege(form) {
    if ($("[data-piege]", form)) return;
    var d = document.createElement("div");
    d.className = "piege";
    d.setAttribute("aria-hidden", "true");
    d.innerHTML = '<label>Laisse ce champ vide <input type="text" data-piege tabindex="-1" autocomplete="off"></label>';
    form.appendChild(d);
  }
  function piegeRempli(form) {
    var i = $("[data-piege]", form);
    return !!(i && i.value.trim());
  }
  function antiRobot(form, corps) {
    corps._hp = ($("[data-piege]", form) || { value: "" }).value;
    corps._t = Date.now() - DEBUT_PAGE;
    return corps;
  }

  function initForms() {
    $all("form[data-form-type]").forEach(function (form) {
      var type = form.getAttribute("data-form-type");
      initSchoolPicker(form);
      poserPiege(form);
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var statusEl = $(".form-status", form);
        var button = $("button[type=submit]", form);
        var row = {};
        $all("input[name], select[name], textarea[name]", form).forEach(function (f) {
          if (f.type === "radio") { if (f.checked) row[f.name] = f.value; return; }
          if (f.type === "checkbox" && f.hasAttribute("data-liste")) {
            if (f.checked) row[f.name] = (row[f.name] ? row[f.name] + ", " : "") + f.value;
            else if (!(f.name in row)) row[f.name] = null;
            return;
          }
          if (f.type === "checkbox") { row[f.name] = f.checked; return; }
          var v = f.value.trim();
          if (NUMBERS.indexOf(f.name) !== -1) row[f.name] = v === "" ? null : Math.round(Number(v));
          else row[f.name] = v === "" ? null : v;
        });

        function done(ok, text) {
          statusEl.textContent = text;
          statusEl.className = "form-status " + (ok ? "is-ok" : "is-error");
          button.disabled = false;
          if (ok) { form.reset(); remplirCompte(form); }
        }

        var req = null;
        if (supabaseReady() && VIA_PROS[type]) {
          var corps = {};
          for (var k in row) corps[k] = row[k];
          if (type === "demande_pro") corps.action = "demande";
          else { corps.action = "formulaire"; corps.type_formulaire = type; }
          antiRobot(form, corps);
          button.disabled = true;
          (form.hasAttribute("data-compte") ? callFnCompte : callFn)("pros", corps).then(function (j) {
            // Créno Pro (auto-école, ou loueur qui choisit Créno Pro) : direction le paiement Stripe
            var pro = type === "creno_pro" || ((type === "loueur" || type === "pro") && row.formule === "partenaire");
            // Trois produits Stripe : auto-écoles, loueurs (sinon le lien des auto-écoles), moniteurs indépendants.
            var lien = type === "creno_pro" ? CONFIG.lienCrenoPro : type === "pro" ? CONFIG.lienCrenoProMoniteur
              : (CONFIG.lienCrenoProLoueur || CONFIG.lienCrenoPro);
            if (pro && lien && j.id) {
              var mail = (auth.session() || { user: {} }).user.email || row.email;
              location.href = lien + (lien.indexOf("?") === -1 ? "?" : "&") + "client_reference_id=pro-" +
                (type === "creno_pro" ? "ae-" : type === "pro" ? "moniteur-" : "loueur-") + j.id +
                (mail ? "&prefilled_email=" + encodeURIComponent(mail) : "");
              return;
            }
            done(true, MERCI[type === "loueur" && pro ? "loueur_pro" : type] || "Merci, c'est envoyé.");
          }).catch(function (e) {
            if (e.status === 401 && form.hasAttribute("data-compte")) {
              done(false, e.message);
              location.href = lienCompte(form.getAttribute("data-suite") || "", form.getAttribute("data-compte") === "pro" ? "&type=pro" : "");
              return;
            }
            done(false, e.message);
          });
          return;
        }
        if (piegeRempli(form)) { done(true, MERCI[type] || "Merci, c'est envoyé."); return; }
        if (supabaseReady()) {
          req = supaInsert(TABLES[type], row);
        } else if (CONFIG.formEndpoint) {
          req = fetch(CONFIG.formEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ type: type, envoye_le: new Date().toISOString(), reponses: row })
          });
        }

        button.disabled = true;
        if (!req) {
          var pending = store.get("creno-envois", []);
          pending.push({ type: type, envoye_le: new Date().toISOString(), reponses: row });
          store.set("creno-envois", pending);
          done(true, "Enregistré sur cet appareil. L'envoi en ligne n'est pas encore branché.");
          return;
        }
        req.then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          done(true, MERCI[type] || "Merci, c'est envoyé.");
        }).catch(function () {
          done(false, "L'envoi n'a pas marché. Vérifie tes réponses et ta connexion, puis réessaie.");
        });
      });
    });
  }

  /* ---------- Checklist ---------- */
  function initChecklist() {
    var boxes = $all("#checklist input[type=checkbox]");
    if (!boxes.length) return;
    var saved = store.get("creno-checklist", {});
    boxes.forEach(function (b) { b.checked = !!saved[b.id]; });
    function update() {
      var state = {}; var done = 0;
      boxes.forEach(function (b) { state[b.id] = b.checked; if (b.checked) done++; });
      var p = $("#check-progress");
      p.textContent = done === boxes.length ? "Tout est prêt" : done + " sur " + boxes.length + " prêts";
      p.classList.toggle("is-done", done === boxes.length);
      store.set("creno-checklist", state);
    }
    boxes.forEach(function (b) { b.addEventListener("change", update); });
    update();
  }

  /* ---------- Alertes partagées ---------- */
  // En gratuit, on suit un département à la fois : le nouveau remplace l'ancien (le pack enlève la limite).
  function remplaceTxt(j) {
    if (!j.remplace || !j.remplace.length) return "";
    return " Tu ne suis plus le " + j.remplace.join(", le ") + " : en gratuit, c'est un département à la fois. Avec le Pack candidat libre, tu en suis autant que tu veux.";
  }

  function initAlertes() {
    var forms = $all("form[data-alertes]");
    if (!forms.length) return;
    if (!supabaseReady()) {
      $all("[data-alertes-off]").forEach(function (el) { el.hidden = false; });
      forms.forEach(function (f) { $all("button[type=submit]", f).forEach(function (b) { b.disabled = true; }); });
      return;
    }
    forms.forEach(function (form) {
      var action = form.getAttribute("data-alertes");
      if (action === "signaler") poserPiege(form);
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var statusEl = $(".form-status", form);
        var button = $("button[type=submit]", form);
        var body = { action: action };
        $all("input[name], select[name]", form).forEach(function (f) { body[f.name] = f.value.trim(); });
        if (action === "signaler") antiRobot(form, body);
        button.disabled = true;
        statusEl.textContent = "Envoi…";
        statusEl.className = "form-status";
        (form.hasAttribute("data-compte") ? callFnCompte : callFn)("alertes", body).then(function (j) {
          if (j.paiement) { location.href = j.paiement; return; }
          if (j.continuer) { location.href = j.continuer; return; }
          button.disabled = false;
          if (j.deja) {
            setStatus(statusEl, true, "Tu suis déjà le " + j.departement + " : tes alertes sont actives" + (j.payant || j.plan === "abonne" ? " jusqu'au " + j.expire_txt : "") + ".");
          } else if (j.compte && j.echec) {
            setStatus(statusEl, false, "C'est noté : tu suis le " + j.departement + ", mais l'e-mail de confirmation n'a pas pu partir. Réessaie dans quelques minutes. En attendant, les places signalées s'affichent dans ton compte (Gérer mon compte)." + remplaceTxt(j));
          } else if (j.compte && !j.confirmation) {
            setStatus(statusEl, true, "C'est noté : tu suis le " + j.departement + ". Les places signalées s'affichent dans ton compte (Gérer mon compte), et les e-mails d'alerte arrivent très bientôt." + remplaceTxt(j));
          } else if (j.confirmation) {
            setStatus(statusEl, true, "C'est presque fini : on t'a envoyé un e-mail. Clique sur le lien pour activer " +
              (j.payant ? "ton essai gratuit de " + j.essai_jours + " jours." : "tes alertes.") + remplaceTxt(j));
            form.reset();
            remplirCompte(form);
          } else if (action === "signaler") {
            setStatus(statusEl, true, j.prevenus
              ? "Merci ! " + plural(j.prevenus, "candidat a été prévenu", "candidats ont été prévenus") + "."
              : "Merci, ton signalement est enregistré.");
            form.reset();
          }
        }).catch(function (e) {
          button.disabled = false;
          setStatus(statusEl, false, e.message);
          if (e.status === 401 && form.hasAttribute("data-compte")) location.href = lienCompte(form.getAttribute("data-suite") || "");
        });
      });
    });
  }

  /* ---------- Test « Peux-tu passer en candidat libre ? » (rien n'est envoyé) ---------- */
  function initTestEligibilite() {
    var form = $("form[data-test-elig]");
    if (!form) return;
    var box = $(".test-resultat", form);
    function lienBtn(href, txt, fort) {
      return '<a class="btn btn-small ' + (fort ? "btn-signal" : "btn-ghost") + '" href="' + esc(href) + '">' + esc(txt) + "</a>";
    }
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var r = {};
      $all("input[type=radio]:checked", form).forEach(function (i) { r[i.name] = i.value; });
      var a = {
        pack: form.getAttribute("data-pack"), ddt: form.getAttribute("data-ddt"), moniteurs: form.getAttribute("data-moniteurs"),
        ae: form.getAttribute("data-auto-ecoles"), cl: form.getAttribute("data-candidat-libre")
      };
      var classe = "", titre = "", texte = [], liens = [];
      if (r.accompagnateur === "non") {
        classe = "is-non";
        titre = "Le candidat libre n'est pas possible pour toi aujourd'hui";
        texte.push("Sans un proche bénévole pour t'accompagner le jour de l'examen, tu ne peux pas passer en candidat libre. Un moniteur ou un pro payé ne peut pas t'accompagner en candidat libre.");
        texte.push("La solution : une auto-école peut te présenter à l'examen avec sa voiture et son moniteur, parfois sans tout un forfait.");
        liens.push(lienBtn(link("annonces/demandes/") + "#presentation-examen", "Demander une présentation à l'examen", true), lienBtn(a.ae, "Comparer les auto-écoles"));
      } else if (r.mandat === "non") {
        classe = "is-non";
        titre = "D'abord, ton auto-école";
        texte.push("Tant qu'une auto-école t'a sous mandat, c'est elle qui réserve ta place d'examen. Demande-lui une date.");
        texte.push("Si tu veux passer en candidat libre, préviens-la par écrit que tu arrêtes, puis inscris-toi en candidat libre sur RdvPermis.");
        liens.push(lienBtn(a.cl, "Les étapes du candidat libre", true));
      } else if (r.code === "non") {
        classe = "is-attention";
        titre = "Commence par le code et ton NEPH";
        texte.push("Il te faut le code (réussi il y a moins de 5 ans) et ton numéro NEPH, que tu obtiens en t'inscrivant au permis sur le site de l'ANTS. Ensuite seulement, tu pourras demander une place.");
        liens.push(lienBtn(a.cl, "Les étapes du candidat libre", true));
      } else {
        classe = r.appris === "non" || r.voiture === "non" ? "is-attention" : "";
        titre = "Bonne nouvelle : tu remplis les conditions de base";
        texte.push("Tu peux chercher une place d'examen en candidat libre sur RdvPermis. Elles sont rares : si tu n'en trouves pas, une auto-école peut te présenter à l'examen.");
        if (r.appris === "non") texte.push("Attention : certains départements, comme la Somme, réservent leurs places à ceux qui ont appris avec des proches, sans cours payants.");
        if (r.voiture === "non") texte.push("Il te faudra une voiture à double commande assurée pour le jour de l'examen.");
        liens.push(lienBtn(a.pack, "Voir le Pack candidat libre", true), lienBtn(a.ddt, "Pas de place ? Tes solutions"));
      }
      box.className = "test-resultat " + classe;
      box.innerHTML = "<h3>" + esc(titre) + "</h3>" + texte.map(function (t) { return "<p>" + esc(t) + "</p>"; }).join("") +
        '<div class="rank-actions">' + liens.join("") + "</div>";
      box.hidden = false;
      box.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
  }

  /* ---------- Pages de confirmation (alertes, accès au pack) ---------- */
  function initEtat() {
    var msg = $("#etat-msg");
    if (!msg) return;
    var etat = msg.getAttribute("data-etat");
    function show(ok, text) { msg.textContent = text; msg.classList.toggle("is-error", !ok); }
    if (!supabaseReady()) { show(false, "Ce service ouvre très bientôt."); return; }

    if (etat === "pack") {
      var sid = queryParam("session_id") || store.get("creno-pack-session", "");
      if (!sid) { show(false, "Aucun achat trouvé sur cet appareil. Ouvre le lien reçu après ton paiement, ou écris-nous."); return; }
      callFn("pack", { session_id: sid }).then(function (j) {
        store.set("creno-pack-session", sid);
        show(true, "C'est tout bon, ton pack est prêt.");
        var a = $("#etat-bouton");
        a.href = j.url;
        a.textContent = "Télécharger le Pack candidat libre (PDF)";
        $("#etat-actions").hidden = false;
        var note = $("#etat-note");
        note.textContent = "Le lien de téléchargement marche pendant une heure. Ensuite, retrouve ton pack dans ton compte (icône en haut à droite, « Gérer mon compte ») : tu peux le retélécharger quand tu veux." +
          (j.ddt ? " Formule + DDT : c'est aussi dans ton compte que tu trouves la démarche de ton département et que tu prépares ta demande de place." : "");
        note.hidden = false;
      }).catch(function (e) { show(false, e.message); });
      return;
    }

    if (etat === "fermer") {
      if (!queryParam("t")) { show(false, "Ce lien est incomplet. Ouvre-le directement depuis ton e-mail."); return; }
      callFn("pros", { action: "fermer", t: queryParam("t") }).then(function () {
        show(true, "C'est fait : ta demande est fermée. Plus aucun pro ne pourra y répondre. Bonne route !");
      }).catch(function (e) { show(false, e.message); });
      return;
    }
    var params = { confirmer: { action: "confirmer", t: queryParam("t") },
                   paiement: { action: "paiement", session_id: queryParam("session_id") },
                   desabonner: { action: "desabonner", t: queryParam("t") } }[etat];
    if (!params || !(params.t || params.session_id)) { show(false, "Ce lien est incomplet. Ouvre-le directement depuis ton e-mail."); return; }
    callFn("alertes", params).then(function (j) {
      if (j.continuer) { location.href = j.continuer; return; }
      if (etat === "desabonner") {
        if (j.abonnement && !j.resilie) show(false, "Les alertes sont arrêtées, mais ton abonnement n'a pas pu être résilié automatiquement. Écris-nous et on l'arrête tout de suite.");
        else show(true, "C'est fait : tu ne recevras plus d'alertes pour ce département." + (j.abonnement ? " Ton abonnement est résilié : tu ne seras plus prélevé." : ""));
      } else if (j.plan === "abonne") {
        show(true, "C'est activé : ton abonnement aux alertes du " + j.departement + " est en place. Prochain renouvellement vers le " +
          j.expire_txt + ". Tu peux l'arrêter à tout moment avec le lien en bas de chaque e-mail.");
      } else if (j.plan === "essai" && j.payant) {
        show(true, "C'est activé : ton essai gratuit court jusqu'au " + j.expire_txt + ". Tu recevras les alertes du " + j.departement +
          ". Quelques jours avant la fin, on t'enverra un e-mail si tu veux continuer.");
      } else {
        show(true, "C'est activé : tu recevras les alertes du " + j.departement + (j.payant && j.expire_txt ? " jusqu'au " + j.expire_txt + "." :
          ". Elles sont gratuites et restent actives tant que tu ne les arrêtes pas (lien en bas de chaque e-mail)."));
      }
    }).catch(function (e) { show(false, e.message); });
  }

  /* ---------- Achat du pack ---------- */
  // Deux formules (28 décembre 2026) : le Pack candidat libre (prix_pack, une seule fois, lienPaiementPack, référence
  // pack-<compte>) et le Pack complet (prix_parcours par mois, sans engagement, lienPackParcours, référence
  // parcours-<compte>). ?formule=parcours (ou #acheter-parcours, après la connexion) choisit l'abonnement.
  function initPack() {
    var form = $("#pack-form");
    if (!form) return;
    var prix = { pack: form.getAttribute("data-prix-pack"), parcours: form.getAttribute("data-prix-parcours") };
    function formule() { var r = $("input[name=formule]:checked", form); return r ? r.value : "pack"; }
    function choisir(f) {
      var r = $("input[name=formule][value=" + f + "]", form);
      if (r) { r.checked = true; majFormule(); }
    }
    function majFormule() {
      var f = formule(), abo = f === "parcours";
      $("#pack-prix").textContent = (prix[f] || "") + (abo ? " / mois" : "");
      var note = $("#pack-prix-note");
      if (note) note.textContent = abo ? "Chaque mois, sans engagement. Résiliable en 2 clics depuis ton compte." : "Une seule fois. Paiement sécurisé par Stripe.";
      $("#pack-payer").textContent = abo ? "M'abonner · " + (prix.parcours || "") + " par mois" : "Payer " + (prix.pack || "");
      $all("[data-si-formule]", form).forEach(function (el) { el.hidden = el.getAttribute("data-si-formule") !== f; });
      var suite = abo ? "pack-candidat-libre/#acheter-parcours" : "pack-candidat-libre/#acheter";
      form.setAttribute("data-suite", suite);
      // Sans compte, le formulaire est remplacé par « Se connecter / Créer un compte » : on y garde la formule choisie.
      var gate = form.previousElementSibling;
      if (gate && gate.classList.contains("compte-gate")) {
        $all("a[href*='suite=']", gate).forEach(function (l) {
          l.setAttribute("href", l.getAttribute("href").replace(/suite=[^&]*/, "suite=" + encodeURIComponent(suite)));
        });
        var qui = $(".pack-gate-formule", gate) || document.createElement("p");
        qui.className = "small pack-gate-formule";
        qui.textContent = abo ? "Formule choisie : Pack complet, " + (prix.parcours || "") + " par mois, sans engagement."
          : "Formule choisie : Pack candidat libre, " + (prix.pack || "") + ", une seule fois.";
        if (!qui.parentNode) gate.appendChild(qui);
      }
    }
    $all("input[name=formule]", form).forEach(function (r) { r.addEventListener("change", majFormule); });
    $all("[data-formule]").forEach(function (a) {
      a.addEventListener("click", function () { choisir(a.getAttribute("data-formule")); });
    });
    if (/[?&]formule=parcours/.test(location.search) || location.hash === "#acheter-parcours") {
      choisir("parcours");
      if (location.hash === "#acheter-parcours") { var ach = $("#acheter"); if (ach) ach.scrollIntoView(); }
    }
    majFormule();
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var statusEl = $(".form-status", form);
      var button = $("button[type=submit]", form);
      var f = formule(), abo = f === "parcours";
      var lien = abo ? CONFIG.lienPackParcours : CONFIG.lienPaiementPack;
      if (!lien) { setStatus(statusEl, false, "Le paiement de cette formule ouvre très bientôt. Reviens dans quelques jours."); return; }
      var s = auth.session();
      if (!s) { location.href = lienCompte(abo ? "pack-candidat-libre/#acheter-parcours" : "pack-candidat-libre/#acheter"); return; }
      button.disabled = true;
      statusEl.textContent = "Un instant…"; statusEl.className = "form-status";
      // Le paiement est relié au compte : le PDF et l'abonnement se retrouvent dans « Gérer mon compte ».
      callFnCompte("compte", { action: "moi" }).then(function (j) {
        var p = j.pack || {}, a = j.abonnement || {};
        var deja = abo ? (a.actif || p.ancien) : (p.achete || a.actif);
        if (deja) {
          button.disabled = false;
          statusEl.innerHTML = (abo
            ? (a.actif ? "Tu as déjà l'abonnement Pack complet sur ce compte." : "Ton pack, acheté avant le 29 décembre 2026, comprend déjà les parcours d'examen.") +
              ' <a href="' + esc(link("pack-candidat-libre/parcours/")) + '">Ouvrir les parcours</a>'
            : (a.actif ? "Ton abonnement comprend déjà le pack." : "Tu as déjà le Pack candidat libre sur ce compte.") +
              ' <a href="' + esc(link("compte/")) + '#pack">Le retrouver dans ton compte</a>');
          statusEl.className = "form-status is-ok";
          return;
        }
        location.href = lien + (lien.indexOf("?") === -1 ? "?" : "&") +
          "client_reference_id=" + (abo ? "parcours-" : "pack-") + s.user.id + "&prefilled_email=" + encodeURIComponent(s.user.email);
      }).catch(function (e) {
        button.disabled = false;
        if (e.status === 401) { location.href = lienCompte(abo ? "pack-candidat-libre/#acheter-parcours" : "pack-candidat-libre/#acheter"); return; }
        setStatus(statusEl, false, e.message);
      });
    });
  }

  /* ---------- Badge des auto-écoles (espace pros) ---------- */
  // Transforme le badge (SVG) en image PNG nette (3 fois sa taille) et la télécharge.
  function telechargerBadge(url, nom, statusEl) {
    fetch(url).then(function (r) { return r.text(); }).then(function (svg) {
      var img = new Image();
      var blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      img.onload = function () {
        var canvas = document.createElement("canvas");
        canvas.width = 840; canvas.height = 264;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, 840, 264);
        URL.revokeObjectURL(blobUrl);
        canvas.toBlob(function (blob) {
          var a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = nom;
          document.body.appendChild(a); a.click(); a.remove();
          setStatus(statusEl, true, "Image téléchargée.");
        }, "image/png");
      };
      img.onerror = function () { setStatus(statusEl, false, "Le téléchargement n'a pas marché. Réessaie."); };
      img.src = blobUrl;
    }).catch(function () { setStatus(statusEl, false, "Le téléchargement n'a pas marché. Réessaie."); });
  }

  function initBadge() {
    var depSel = $("#badge-dep");
    if (!depSel) return;
    var input = $("#badge-ecole");
    var list = $("#badge-ecoles");
    var result = $("#badge-result");
    var canonical = ($("link[rel=canonical]") || {}).href || location.href;
    var base = canonical.replace(/pro\/?(index\.html)?$/, "");
    var badges = null;
    var ecoles = [];

    function getBadges() {
      if (!badges) badges = fetchJSON("data/badges.json");
      return badges;
    }
    depSel.addEventListener("change", function () {
      input.value = ""; list.innerHTML = ""; result.hidden = true; input.disabled = true;
      if (!depSel.value) return;
      fetchJSON("data/departements/" + encodeURIComponent(depSel.value) + ".json").then(function (dep) {
        ecoles = dep.ecoles;
        list.innerHTML = ecoles.map(function (e) { return '<option value="' + esc(e.nom + ", " + e.ville) + '"></option>'; }).join("");
        input.disabled = false;
        input.focus();
      });
    });
    var affiche = "";
    function show() {
      var e = null;
      ecoles.forEach(function (x) { if (x.nom + ", " + x.ville === input.value) e = x; });
      if (!e) { result.hidden = true; affiche = ""; return; }
      // Déjà affiché : on ne refait pas le bloc (sinon un clic sur ses boutons serait perdu)
      if (affiche === e.id && !result.hidden) return;
      affiche = e.id;
      getBadges().then(function (b) {
        var depUrl = b.deps[depSel.value];
        var fiche = base + depUrl + "#ae-" + e.id;
        var top = b.top[e.id];
        if (!top) {
          result.innerHTML = '<p>Le badge est réservé aux 10 premières auto-écoles de chaque département. ' +
            (e.taux == null ? "Ton auto-école n'a pas encore de taux de réussite publié." : "Ta fiche est en ligne :") +
            ' <a href="' + esc(depUrl ? link(depUrl) + "#ae-" + e.id : "#") + '">Voir ma fiche</a></p>';
        } else {
          var rang = top[0] === 1 ? "1re" : top[0] + "e";
          var code = '<a href="' + fiche + '" title="Classement Créno des auto-écoles"><img src="' + base + 'badges/' + e.id +
            '.svg" alt="' + esc(e.nom) + ' : ' + rang + ' sur ' + top[1] + ' auto-écoles, classement Créno" width="280" height="88"' +
            ' onerror="this.parentNode.style.display=\'none\'"></a>';
          result.innerHTML =
            '<p><strong>Bravo, ' + esc(e.nom) + ' est ' + rang + ' sur ' + top[1] + ' dans le ' + esc(depSel.value) + '.</strong> Voici ton badge :</p>' +
            '<p><img src="' + ROOT + 'badges/' + esc(e.id) + '.svg" alt="" width="280" height="88"></p>' +
            '<div class="field"><label for="badge-code">Code à coller sur ton site</label>' +
            '<textarea id="badge-code" rows="4" readonly>' + esc(code) + '</textarea></div>' +
            '<div class="rank-actions"><button class="btn" type="button" id="badge-copy">Copier le code pour mon site</button>' +
            '<button class="btn btn-ghost" type="button" id="badge-png">Télécharger l\'image</button></div> <span class="form-status" role="status"></span>' +
            '<p class="small">Sur ton site, le badge se met à jour tout seul à chaque nouveau classement. Si ton auto-école sort du top 10, il disparaît de ton site sans laisser de trou. ' +
            'L\'image téléchargée, elle, ne change pas : elle porte le mois du classement.</p>';
          $("#badge-png").addEventListener("click", function () {
            telechargerBadge(ROOT + "badges/" + e.id + ".svg", "badge-creno-" + slugJS(e.nom) + ".png", $(".form-status", result));
          });
          $("#badge-copy").addEventListener("click", function () {
            var ta = $("#badge-code");
            var st = $(".form-status", result);
            var ok = function () { setStatus(st, true, "Copié."); };
            if (navigator.clipboard) navigator.clipboard.writeText(ta.value).then(ok, function () { ta.select(); });
            else { ta.select(); }
          });
        }
        result.hidden = false;
      });
    }
    input.addEventListener("change", show);
    input.addEventListener("input", show);
  }

  /* ---------- Clics vers les partenaires (preuve des clients envoyés) ---------- */
  // Compte un clic vers une auto-école ou un loueur (fonction serveur « stats »).
  // Une même personne compte une fois par jour et par bouton : le serveur s'en occupe.
  var dejaCompte = {};
  function compter(cible) {
    if (!supabaseReady() || !cible || dejaCompte[cible]) return;
    dejaCompte[cible] = true;
    try {
      fetch(CONFIG.supabaseUrl.replace(/\/$/, "") + "/functions/v1/stats", {
        method: "POST", keepalive: true, headers: supaHeaders(),
        body: JSON.stringify({ action: "clic", cible: cible, page: location.pathname, dep: BODY.getAttribute("data-dep") || "" })
      }).catch(function () { /* sans importance */ });
    } catch (e) { /* sans importance */ }
  }

  function initClics() {
    document.addEventListener("click", function (ev) {
      var a = ev.target.closest && ev.target.closest("[data-clic]");
      if (a) compter(a.getAttribute("data-clic"));
    });
    // Ouvrir le volet « Contacter » d'une auto-école compte aussi (sauf ouverture automatique par un lien).
    document.addEventListener("toggle", function (ev) {
      var d = ev.target;
      if (!d.matches || !d.matches("details[data-pro]") || !d.open) return;
      if (d.getAttribute("data-auto")) { d.removeAttribute("data-auto"); return; }
      compter(d.getAttribute("data-pro") + "-ouvert");
    }, true);
  }

  /* ---------- Contacter une auto-école du classement ---------- */
  var MESSAGES = {
    ae: "Bonjour, j'ai trouvé votre auto-école sur Créno. Je voudrais connaître le prix de votre forfait permis B, " +
      "le nombre d'heures comprises et le prix d'une heure en plus. Merci !",
    loueur: "Bonjour, j'ai trouvé votre agence sur Créno. Je voudrais louer une voiture à double commande pour m'entraîner " +
      "et pour le jour de mon examen du permis. Quels sont vos prix et vos disponibilités ? Merci !"
  };

  function prefillDecl(id) {
    var form = $("#contrib-form");
    if (!form || !id) return false;
    var opt = $all("#decl-ecoles option", form).filter(function (o) { return o.getAttribute("data-id") === id; })[0];
    if (!opt) return false;
    $("#decl-ecole", form).value = opt.value;
    $("input[name=auto_ecole_id]", form).value = id;
    return true;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error("copie impossible"));
    });
  }

  function initContact() {
    var rows = $all(".rank-row");
    $all("[data-message]").forEach(function (b) { b.hidden = false; });
    rows.forEach(function (li) { if ($(".rank-more", li)) li.classList.add("is-clickable"); });

    document.addEventListener("click", function (ev) {
      var t = ev.target;
      // Bouton « Copier un message tout prêt »
      var btn = t.closest && t.closest("[data-message]");
      if (btn) {
        var msg = $(".rank-msg", btn.closest(".rank-panel, .renter"));
        var texte = MESSAGES[btn.getAttribute("data-message")] || MESSAGES.ae;
        copyText(texte).then(function () {
          msg.textContent = "Message copié. Colle-le dans un SMS, un e-mail ou le formulaire de leur site : « " + texte + " »";
        }, function () {
          msg.textContent = "Copie ce message : « " + texte + " »";
        });
        msg.hidden = false;
        return;
      }
      // « J'y suis inscrit » : on préremplit le formulaire de la page
      var decl = t.closest && t.closest("[data-decl]");
      if (decl) {
        if ((decl.getAttribute("href") || "").charAt(0) === "#") prefillDecl(decl.getAttribute("data-decl"));
        return;
      }
      // Toucher la carte d'une auto-école ouvre ou ferme son volet « Contacter »
      var li = t.closest && t.closest(".rank-row.is-clickable");
      if (!li || t.closest("a, button, summary, input, select, label, .rank-panel")) return;
      var d = $(".rank-more", li);
      d.open = !d.open;
    });

    // Arrivée depuis un lien vers une auto-école (#ae-...) : son volet est ouvert
    if (location.hash.indexOf("#ae-") === 0) {
      var el = document.getElementById(location.hash.slice(1));
      var det = el && $(".rank-more", el);
      if (det) { det.setAttribute("data-auto", "1"); det.open = true; }
    }
    // Arrivée depuis une page ville avec ?ae=... : l'auto-école est déjà choisie dans le formulaire
    var ae = queryParam("ae");
    if (ae) prefillDecl(ae);
  }

  /* ---------- Continuer les alertes après l'essai ---------- */
  function initContinuer() {
    var form = $("#cont-form");
    if (!form) return;
    var msg = $("#cont-msg");
    function show(ok, text) { msg.textContent = text; msg.classList.toggle("is-error", !ok); }
    if (!supabaseReady()) { show(false, "Ce service ouvre très bientôt."); return; }
    var t = queryParam("t");
    if (!t) { show(false, "Ce lien est incomplet. Ouvre-le directement depuis ton e-mail."); return; }
    var lien = "";
    callFn("alertes", { action: "continuer", t: t }).then(function (j) {
      if (j.deja) { show(true, "Tu es déjà abonné aux alertes du " + j.departement + ", jusqu'au " + j.expire_txt + " au moins. Tu n'as rien à faire."); return; }
      if (j.gratuit) { show(true, "Bonne nouvelle : les alertes sont gratuites pendant le lancement. Tu n'as rien à payer."); return; }
      lien = j.paiement;
      show(true, "Continue à recevoir les places signalées dans le " + j.departement + ", dès qu'un candidat les voit.");
      $("#cont-offre").hidden = false;
    }).catch(function (e) { show(false, e.message); });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (lien) location.href = lien;
    });
  }

  /* ---------- Noms des auto-écoles et des loueurs (tableau de bord, rapport) ---------- */
  var depCache = {};
  function chargerDep(code) {
    if (!depCache[code]) depCache[code] = fetchJSON("data/departements/" + encodeURIComponent(code) + ".json").catch(function () { return { ecoles: [] }; });
    return depCache[code];
  }
  var loueursCache = null;
  function chargerLoueurs() {
    if (!loueursCache) loueursCache = fetchJSON("data/loueurs.json").then(function (j) { return j.loueurs || []; }).catch(function () { return []; });
    return loueursCache;
  }
  function slugJS(s) { return norm(s).replace(/ /g, "-"); }
  var prosCache = null;
  function chargerPros() {
    if (!prosCache) prosCache = fetchJSON("data/pros.json").then(function (j) { return j.pros || []; }).catch(function () { return []; });
    return prosCache;
  }
  // Renvoie { nom, lieu, type, e } pour « ae-<agrément> », « loueur-<nom> » ou « moniteur-<nom>-<dép> »
  function decrirePro(p, dep) {
    if (p.indexOf("moniteur-") === 0) {
      return chargerPros().then(function (ps) {
        var m = ps.filter(function (x) { return "moniteur-" + slugJS(x.nom) + "-" + slugJS(x.dep || "") === p; })[0];
        return { type: "moniteur", nom: m ? m.nom + " (moniteur)" : p.slice(9), lieu: m ? m.ville + " (" + m.dep + ")" : "" };
      });
    }
    if (p.indexOf("loueur-") === 0) {
      return chargerLoueurs().then(function (ls) {
        var l = ls.filter(function (x) { return "loueur-" + slugJS(x.nom) === p; })[0];
        return { type: "loueur", nom: l ? l.nom : p.slice(7), lieu: l ? l.ville + " (" + l.dep + ")" : "" };
      });
    }
    var id = p.slice(3);
    if (!dep) return Promise.resolve({ type: "ae", nom: "Auto-école " + id, lieu: "" });
    return chargerDep(dep).then(function (d) {
      var e = (d.ecoles || []).filter(function (x) { return x.id === id; })[0];
      return { type: "ae", e: e, nom: e ? e.nom : "Auto-école " + id, lieu: e ? e.ville + " (" + dep + ")" : "Département " + dep };
    });
  }
  var moisFmt = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
  function moisTxt(m) { var p = String(m).split("-"); return moisFmt.format(new Date(Number(p[0]), Number(p[1]) - 1, 1)); }
  function dateTxt(iso) { var p = String(iso).split("-"); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }); }
  function baseSite() {
    var canonical = ($("link[rel=canonical]") || {}).href || location.href;
    return canonical.replace(/(admin|rapport)\/?(index\.html)?(\?.*)?$/, "");
  }

  /* ---------- Tableau de bord (page privée /admin/) ---------- */
  function initAdmin() {
    var form = $("#admin-form");
    if (!form) return;
    var statusEl = $(".form-status", form);
    var board = $("#admin-board");
    var saved = "";
    try { saved = window.sessionStorage.getItem("creno-admin") || ""; } catch (e) { saved = ""; }
    if (saved) $("#admin-code").value = saved;
    var prixPro = parseFloat(String(board.getAttribute("data-prix-pro") || "").replace(/[^0-9,.]/g, "").replace(",", ".")) || 19.99;
    var prixProMoniteur = parseFloat(String(board.getAttribute("data-prix-pro-moniteur") || "").replace(/[^0-9,.]/g, "").replace(",", ".")) || 9.99;
    var etat = { per: "j30", code: "", j: null, noms: {}, cles: {}, limite: 50, partenaires: {}, loueursPro: 0 };
    try { etat.per = window.sessionStorage.getItem("creno-admin-per") || "j30"; } catch (e) { etat.per = "j30"; }
    var PER = { j7: "ces 7 derniers jours", j30: "ces 30 derniers jours", tout: "depuis le début" };
    var eur2 = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

    // Textes fixes et nombres seulement : les noms (données) passent toujours par esc().
    function fact(n, txt, sub) { return "<div><dt>" + n + "</dt><dd>" + txt + (sub ? '<span class="sub">' + sub + "</span>" : "") + "</dd></div>"; }
    function somme(rows, k) { return rows.reduce(function (s, r) { return s + (Number(r[k]) || 0); }, 0); }
    function pct(a, b) { return b ? Math.round(100 * a / b) + " %" : "—"; }
    function jourIso(decalage) { return new Date(Date.now() - decalage * 86400000).toLocaleDateString("en-CA", { timeZone: "Europe/Paris" }); }
    function jourLong(iso) { return new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }); }
    function jourCourt(iso) { return new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" }); }

    function lienRapport(p, dep) {
      return baseSite() + "rapport/?p=" + encodeURIComponent(p) + (dep ? "&d=" + encodeURIComponent(dep) : "") + "&k=" + (etat.cles[p] || "");
    }
    function actionsRapport(p, dep) {
      var url = lienRapport(p, dep);
      return '<div class="rap-actions"><button class="btn btn-small btn-ghost" type="button" data-copier="' + esc(url) + '">Copier le lien</button>' +
        '<a class="btn btn-small btn-ghost" href="' + esc(url) + '" target="_blank" rel="noopener">Voir</a></div>';
    }
    function num(v, label) { return '<td class="num" data-label="' + label + '">' + intFmt.format(v || 0) + "</td>"; }

    function lignes() { return (etat.j && etat.j.periodes && etat.j.periodes[etat.per]) || []; }

    function afficher() {
      var j = etat.j, rows = lignes();
      $all(".adm-per").forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-per") === etat.per ? "true" : "false"); });
      var ae = rows.filter(function (r) { return String(r.p).indexOf("ae-") === 0; });
      var lou = rows.filter(function (r) { return String(r.p).indexOf("loueur-") === 0 || String(r.p).indexOf("moniteur-") === 0; });
      var envoyes = somme(rows, "action"), personnes = somme(rows, "personnes");

      // L'essentiel
      var v = j.ventes || {};
      var ventesEur = v.ok ? ["pack", "pro_ae", "pro_loueur", "pro_moniteur", "contacts", "examens", "parcours"].reduce(function (s, k) { return s + ((v[k] && v[k][etat.per] && v[k][etat.per].eur) || 0); }, 0) : null;
      var dm = j.demandes || {};
      var demandes = etat.per === "j7" ? dm.recues_7j : etat.per === "j30" ? dm.recues_30j : dm.recues_tout;
      var a = j.alertes || {};
      $("#adm-kpis").innerHTML =
        fact(intFmt.format(envoyes), "élèves envoyés aux pros " + PER[etat.per], "une personne qui clique pour contacter un pro, une fois par jour") +
        fact(intFmt.format(somme(rows, "ouvert")), "fiches « Contacter » ouvertes") +
        fact(pct(envoyes, personnes), "des personnes qui ouvrent une fiche cliquent ensuite pour contacter") +
        fact(ventesEur == null ? "—" : eur2.format(ventesEur), "de ventes " + PER[etat.per], v.ok ? "pack et Créno Pro, avant frais Stripe" : "ventes indisponibles") +
        fact(intFmt.format(demandes || 0), "demandes d'élèves reçues") +
        fact(intFmt.format(a.actifs || 0), "abonnés aux alertes places", "en ce moment");

      // Les clics par bouton
      $("#adm-boutons").innerHTML =
        fact(intFmt.format(somme(rows, "ouvert")), "fiches ouvertes") +
        fact(intFmt.format(somme(rows, "carte")), "Téléphone et itinéraire") +
        fact(intFmt.format(somme(rows, "site")), "Site web") +
        fact(intFmt.format(somme(rows, "email")), "E-mail", "auto-écoles") +
        fact(intFmt.format(somme(rows, "message")), "Message tout prêt copié") +
        fact(intFmt.format(somme(rows, "reserver")), "Réserver", "loueurs");

      tableAe(ae);
      tableLoueurs(lou);
      departements(rows);
      etat.parcours = j.parcours || {};
      ventes(v);
      var sig = etat.per === "j7" ? a.signalements_7j : a.signalements_30j;
      $("#admin-alertes").innerHTML =
        fact(intFmt.format(a.actifs || 0), "abonnés actifs") +
        fact(intFmt.format(a.en_attente || 0), "en attente de confirmation par e-mail") +
        fact(intFmt.format(sig || 0), "places signalées " + (etat.per === "j7" ? PER.j7 : PER.j30)) +
        (a.payantes ? fact(intFmt.format(a.abonnes || 0), "abonnés payants") + fact(eur(a.revenu_mensuel || 0), "par mois (avant frais Stripe)") : "");
    }

    function nomDe(r) { return (etat.noms[r.p] || {}).nom || r.p; }
    function tableAe(ae) {
      var q = norm($("#adm-ae-q").value), tri = $("#adm-ae-tri").value;
      var liste = ae.filter(function (r) {
        var d = etat.noms[r.p] || {};
        return !q || norm((d.nom || "") + " " + (d.lieu || "") + " " + (r.departement || "")).indexOf(q) !== -1;
      });
      liste.sort(tri === "nom"
        ? function (x, y) { return nomDe(x).localeCompare(nomDe(y), "fr"); }
        : function (x, y) { return (y[tri] || 0) - (x[tri] || 0) || (y.action || 0) - (x.action || 0); });
      var pros = {};
      ((etat.j && etat.j.pros) || []).forEach(function (p) { pros[p.p] = p; });
      var dem = etat.per === "j7" ? "demandes_7j" : etat.per === "j30" ? "demandes_30j" : "demandes";
      $("#adm-ae").innerHTML = liste.slice(0, etat.limite).map(function (r) {
        var d = etat.noms[r.p] || {}, p = pros[r.p] || {};
        var id = String(r.p).slice(3);
        return '<tr><td class="cell-titre"><strong>' + esc(d.nom || r.p) + "</strong>" +
          (etat.partenaires[id] ? ' <span class="chip chip-flag">Créno Pro</span>' : "") +
          '<span class="sub">' + esc(d.lieu || "") + "</span>" +
          (p[dem] ? '<span class="sub">' + plural(p[dem], "élève contacté", "élèves contactés") + " via les demandes</span>" : "") + "</td>" +
          num(r.ouvert, "Fiches ouvertes") + num(r.carte, "Téléphone et itinéraire") + num(r.site, "Site web") +
          num(r.email, "E-mail") + num(r.message, "Message copié") +
          '<td class="num adm-fort" data-label="Élèves envoyés">' + intFmt.format(r.action || 0) + "</td>" +
          '<td data-label="Rapport">' + actionsRapport(r.p, r.departement) + "</td></tr>";
      }).join("");
      $("#adm-ae-vide").hidden = liste.length > 0;
      var reste = liste.length - etat.limite, plus = $("#adm-ae-plus");
      plus.hidden = reste <= 0;
      if (reste > 0) plus.textContent = "Afficher " + Math.min(50, reste) + " de plus (" + intFmt.format(reste) + " restantes)";
    }

    function tableLoueurs(lou) {
      lou = lou.slice().sort(function (x, y) { return (y.action || 0) - (x.action || 0); });
      $("#adm-lou").innerHTML = lou.map(function (r) {
        var d = etat.noms[r.p] || {};
        return '<tr><td class="cell-titre"><strong>' + esc(d.nom || r.p) + '</strong><span class="sub">' + esc(d.lieu || "") + "</span></td>" +
          num(r.ouvert, "Fiches ouvertes") + num((r.reserver || 0) + (r.site || 0), "Réserver ou site") +
          num(r.carte, "Téléphone et itinéraire") + num(r.message, "Message copié") +
          '<td class="num adm-fort" data-label="Élèves envoyés">' + intFmt.format(r.action || 0) + "</td>" +
          '<td data-label="Rapport">' + actionsRapport(r.p, r.departement) + "</td></tr>";
      }).join("");
      $("#adm-lou-vide").hidden = lou.length > 0;
    }

    function departements(rows) {
      var par = {};
      rows.forEach(function (r) { if (r.departement && r.action) par[r.departement] = (par[r.departement] || 0) + r.action; });
      var liste = Object.keys(par).map(function (k) { return { dep: k, n: par[k] }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 10);
      var max = liste.length ? liste[0].n : 0;
      var ol = $("#adm-deps");
      ol.textContent = "";
      liste.forEach(function (x) {
        var li = document.createElement("li");
        var nom = document.createElement("span"); nom.className = "adm-dep-nom"; nom.textContent = x.dep;
        var piste = document.createElement("span"); piste.className = "adm-dep-piste";
        var barre = document.createElement("span"); barre.className = "adm-dep-barre"; barre.style.width = (100 * x.n / max) + "%";
        piste.appendChild(barre);
        var val = document.createElement("span"); val.className = "adm-dep-val"; val.textContent = plural(x.n, "élève", "élèves");
        li.appendChild(nom); li.appendChild(piste); li.appendChild(val);
        ol.appendChild(li);
      });
      $("#adm-deps-vide").hidden = liste.length > 0;
    }

    function ventes(v) {
      var actifsAe = Object.keys(etat.partenaires).length, actifs = actifsAe + etat.loueursPro;
      var html = "";
      if (v.ok) {
        var per = function (k) { return (v[k] && v[k][etat.per]) || { n: 0, eur: 0 }; };
        html += fact(intFmt.format(per("pack").n), "packs vendus " + PER[etat.per], eur2.format(per("pack").eur)) +
          fact(intFmt.format(per("pro_ae").n), "paiements Créno Pro d'auto-écoles", eur2.format(per("pro_ae").eur)) +
          fact(intFmt.format(per("pro_loueur").n), "paiements Créno Pro de loueurs", eur2.format(per("pro_loueur").eur)) +
          (per("pro_moniteur").n ? fact(intFmt.format(per("pro_moniteur").n), "paiements Créno Pro de moniteurs", eur2.format(per("pro_moniteur").eur)) : "") +
          (per("contacts").n ? fact(intFmt.format(per("contacts").n), "packs de crédits de contact (moniteurs)", eur2.format(per("contacts").eur)) : "") +
          fact(intFmt.format(per("examens").n), "examens blancs du code vendus", eur2.format(per("examens").eur)) +
          fact(intFmt.format(per("parcours").n), "nouveaux abonnements Pack complet " + PER[etat.per], eur2.format(per("parcours").eur) + " (1er mois)");
      }
      var pc = etat.parcours || {};
      html += fact(intFmt.format(pc.abonnes || 0), "abonnés Pack complet en cours",
        (pc.resilies ? plural(pc.resilies, "résilié", "résiliés") + " à la fin du mois · " : "") + eur2.format(pc.revenu_mensuel || 0) + " par mois" +
        (pc.offerts ? " · " + plural(pc.offerts, "accès offert", "accès offerts") : ""));
      var monPro = etat.moniteursPro || 0;
      html += fact(intFmt.format(actifs + monPro), "pros Créno Pro affichés sur le site", plural(actifsAe, "auto-école", "auto-écoles") + ", " +
          plural(etat.loueursPro, "loueur", "loueurs") + (monPro ? ", " + plural(monPro, "moniteur", "moniteurs") : "")) +
        fact(eur2.format(actifs * prixPro + monPro * prixProMoniteur), "par mois avec ces abonnements Créno Pro");
      $("#adm-ventes").innerHTML = html;
      $("#adm-ventes-note").textContent = v.ok
        ? "Montants lus chez Stripe, avant frais, remboursements non déduits. Seuls les paiements de Créno sont comptés (pas ceux de tes autres sites)."
        : "Ventes Stripe indisponibles : " + (v.raison || "erreur inconnue") + " Vérifie le secret STRIPE_SECRET_KEY sur GitHub, puis relance le robot.";
    }

    // Courbe des 30 derniers jours : une barre par jour, détail au toucher ou au clavier.
    function courbe(jours) {
      var box = $("#adm-chart"), axe = $("#adm-chart-x"), tip = $("#adm-tip"), tbody = $("#adm-jours");
      var parJour = {};
      (jours || []).forEach(function (d) { parJour[d.jour] = d; });
      var liste = [];
      for (var i = 29; i >= 0; i--) {
        var iso = jourIso(i), x = parJour[iso] || {};
        liste.push({ iso: iso, eleves: Number(x.eleves) || 0, fiches: Number(x.fiches) || 0 });
      }
      var max = Math.max.apply(null, liste.map(function (l) { return l.eleves; }));
      $("#adm-chart-max").textContent = max ? "max. " + intFmt.format(max) : "Aucun élève envoyé pour l'instant";
      box.textContent = "";
      function montrer(l, b) {
        tip.textContent = "";
        var fort = document.createElement("strong"); fort.textContent = plural(l.eleves, "élève envoyé", "élèves envoyés");
        var jour = document.createElement("span"); jour.textContent = jourLong(l.iso);
        var fi = document.createElement("span"); fi.textContent = plural(l.fiches, "fiche ouverte", "fiches ouvertes");
        tip.appendChild(fort); tip.appendChild(jour); tip.appendChild(fi);
        tip.hidden = false;
        var centre = b.offsetLeft + b.offsetWidth / 2, w = tip.offsetWidth, W = box.parentNode.offsetWidth;
        tip.style.left = Math.max(0, Math.min(W - w, centre - w / 2)) + "px";
      }
      liste.forEach(function (l) {
        var b = document.createElement("button");
        b.type = "button"; b.className = "adm-col";
        b.setAttribute("aria-label", jourLong(l.iso) + " : " + plural(l.eleves, "élève envoyé", "élèves envoyés") + ", " + plural(l.fiches, "fiche ouverte", "fiches ouvertes"));
        var barre = document.createElement("span");
        barre.style.height = max ? (100 * l.eleves / max) + "%" : "0";
        b.appendChild(barre);
        ["pointerenter", "focus", "click"].forEach(function (ev) { b.addEventListener(ev, function () { montrer(l, b); }); });
        ["pointerleave", "blur"].forEach(function (ev) { b.addEventListener(ev, function () { tip.hidden = true; }); });
        box.appendChild(b);
      });
      axe.textContent = "";
      [liste[0], liste[15], liste[29]].forEach(function (l, k) {
        var s = document.createElement("span"); s.textContent = k === 2 ? "aujourd'hui" : jourCourt(l.iso); axe.appendChild(s);
      });
      tbody.textContent = "";
      liste.slice().reverse().forEach(function (l) {
        var tr = document.createElement("tr");
        [jourLong(l.iso), intFmt.format(l.eleves), intFmt.format(l.fiches)].forEach(function (t, k) {
          var td = document.createElement("td"); td.textContent = t; if (k) td.className = "num"; tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
    }

    function charger(code) {
      if (!supabaseReady()) { setStatus(statusEl, false, "Supabase n'est pas encore branché (assets/config.js)."); return; }
      statusEl.textContent = "Chargement…"; statusEl.className = "form-status";
      $("#adm-maj").textContent = "Chargement…";
      callFn("stats", { action: "admin", code: code }).then(function (j) {
        try { window.sessionStorage.setItem("creno-admin", code); } catch (e) { /* sans importance */ }
        etat.code = code; etat.j = j;
        statusEl.textContent = "";
        form.hidden = true;
        board.hidden = false;
        (j.pros || []).forEach(function (p) { etat.cles[p.p] = p.k; });
        var tous = ((j.periodes && j.periodes.tout) || []).concat(j.pros || []);
        var vus = {};
        var noms = tous.filter(function (r) { if (vus[r.p]) return false; vus[r.p] = 1; return true; }).map(function (r) {
          return decrirePro(r.p, r.departement).then(function (d) { etat.noms[r.p] = d; });
        });
        var part = fetchJSON("data/partenaires.json").then(function (x) { etat.partenaires = (x && x.auto_ecoles) || {}; }).catch(function () { etat.partenaires = {}; });
        var lpro = chargerLoueurs().then(function (ls) {
          etat.loueursPro = ls.filter(function (l) { return l.formule === "partenaire" || l.partenaire; }).length;
        });
        var mpro = chargerPros().then(function (ps) {
          etat.moniteursPro = ps.filter(function (x) { return x.formule === "partenaire" || x.partenaire; }).length;
        });
        return Promise.all(noms.concat([part, lpro, mpro])).then(function () {
          courbe(j.jours);
          afficher();
          afficherDemandes(j, code);
          afficherAvisAdmin(j, code);
          afficherAnnoncesAdmin(j, code);
          if (etat.apresChargement) etat.apresChargement();
          $("#adm-maj").textContent = "Mis à jour à " + new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) + ".";
        });
      }).catch(function (e) { setStatus(statusEl, false, e.message); $("#adm-maj").textContent = ""; });
    }

    form.addEventListener("submit", function (ev) { ev.preventDefault(); charger($("#admin-code").value.trim()); });
    $all(".adm-per").forEach(function (b) {
      b.addEventListener("click", function () {
        etat.per = b.getAttribute("data-per"); etat.limite = 50;
        try { window.sessionStorage.setItem("creno-admin-per", etat.per); } catch (e) { /* sans importance */ }
        if (etat.j) afficher();
      });
    });
    $("#adm-actualiser").addEventListener("click", function () { if (etat.code) charger(etat.code); });
    // Accès de créateur : PDF du pack et formules offertes (fonction stats, actions pack_pdf / offrir)
    var bpdf = $("#adm-pdf");
    if (bpdf) bpdf.addEventListener("click", function () {
      var st = $("#adm-pdf-etat");
      if (!etat.code) { setStatus(st, false, "Ouvre d'abord le tableau de bord avec ton code."); return; }
      bpdf.disabled = true; st.textContent = "Préparation du lien…"; st.className = "form-status";
      callFn("stats", { action: "pack_pdf", code: etat.code }).then(function (r) {
        bpdf.disabled = false;
        st.innerHTML = 'C\'est prêt (lien valable une heure) : <a href="' + esc(r.url) + '" target="_blank" rel="noopener">ouvrir le PDF du pack</a>';
        st.className = "form-status is-ok";
      }).catch(function (e) { bpdf.disabled = false; setStatus(st, false, e.message); });
    });
    var fo = $("#offrir-form");
    function offrir(retirer) {
      var st = $(".form-status", fo);
      if (!etat.code) { setStatus(st, false, "Ouvre d'abord le tableau de bord avec ton code."); return; }
      if (!fo.email.value.trim()) { setStatus(st, false, "Écris l'e-mail du compte."); return; }
      var f = ($("input[name=formule]:checked", fo) || {}).value || "ddt";
      st.textContent = "Un instant…"; st.className = "form-status";
      callFn("stats", { action: "offrir", code: etat.code, email: fo.email.value.trim(), formule: f, retirer: retirer }).then(function (r) {
        var nomF = r.formule === "examens" ? "les examens blancs du code" : r.formule === "pack" ? "le Pack candidat libre" : "le Pack candidat libre + DDT";
        var pro = r.type === "pro" ? " Attention : c'est un compte pro, il ne voit pas l'espace élève. Crée plutôt un compte élève." : "";
        setStatus(st, true, r.retire ? "C'est fait : l'accès offert est retiré." + pro
          : r.deja ? "Ce compte a déjà " + nomF + "." + pro
          : "C'est fait : ce compte a maintenant " + nomF + "." + (r.formule === "examens"
            ? " Connecte-toi avec lui et ouvre Le code > Examens blancs." : " Connecte-toi avec lui et ouvre « Gérer mon compte ».") + pro);
      }).catch(function (e) { setStatus(st, false, e.message); });
    }
    if (fo) {
      fo.addEventListener("submit", function (ev) { ev.preventDefault(); offrir(false); });
      $("#offrir-retirer").addEventListener("click", function () { offrir(true); });
    }

    // Démarches des départements, réservées au pack (fonction stats, actions ddt_enregistrer / ddt_supprimer)
    var fd = $("#ddt-admin-form");
    var MODES_ADM = { formulaire: "Formulaire en ligne", email: "Demande par e-mail", dossier: "Sur dossier",
      rdvpermis: "Directement sur RdvPermis", ferme: "Formulaire fermé" };
    function listeDdt() {
      var rows = (etat.j && etat.j.ddt) || [];
      $("#adm-ddt-liste").innerHTML = rows.map(function (r) {
        var f = r.fiche || {};
        return '<tr><td class="cell-titre"><strong>' + esc(r.departement) + "</strong></td>" +
          '<td data-label="Démarche">' + esc(MODES_ADM[f.mode] || f.mode || "") + (f.a_confirmer ? " · à confirmer" : "") + "</td>" +
          '<td data-label="Vérifiée le">' + esc(f.verifie_le || "") + "</td>" +
          '<td data-label="Actions"><div class="rap-actions"><button class="btn btn-small btn-ghost" type="button" data-ddt-modifier="' + esc(r.departement) + '">Modifier</button>' +
          '<button class="btn btn-small btn-ghost" type="button" data-ddt-supprimer="' + esc(r.departement) + '">Supprimer</button></div></td></tr>';
      }).join("") || '<tr><td colspan="4">Aucune démarche pour l\'instant.</td></tr>';
    }
    etat.apresChargement = listeDdt;
    if (fd) {
      $("#adm-ddt-liste").addEventListener("click", function (ev) {
        var m = ev.target.closest && ev.target.closest("[data-ddt-modifier]");
        var d = ev.target.closest && ev.target.closest("[data-ddt-supprimer]");
        var rows = (etat.j && etat.j.ddt) || [];
        if (m) {
          var dep = m.getAttribute("data-ddt-modifier");
          var r = rows.filter(function (x) { return x.departement === dep; })[0];
          var f = (r && r.fiche) || {};
          fd.departement.value = dep;
          ["mode", "service", "resume", "lien", "lien_txt", "contact", "telephone", "source", "source_url", "verifie_le"].forEach(function (k) { fd[k].value = f[k] || ""; });
          fd.conditions.value = (f.conditions || []).join("\n");
          fd.pieces.value = (f.pieces || []).join("\n");
          fd.a_confirmer.checked = !!f.a_confirmer;
          $("#ddt-admin-titre").scrollIntoView({ block: "start" });
        }
        if (d && etat.code) {
          var depS = d.getAttribute("data-ddt-supprimer");
          d.disabled = true;
          callFn("stats", { action: "ddt_supprimer", code: etat.code, departement: depS }).then(function () {
            etat.j.ddt = rows.filter(function (x) { return x.departement !== depS; });
            listeDdt();
          }).catch(function (e) { d.disabled = false; alertStatus(d, e.message); });
        }
      });
      fd.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var st = $(".form-status", fd), btn = $("button[type=submit]", fd);
        if (!etat.code) { setStatus(st, false, "Ouvre d'abord le tableau de bord avec ton code."); return; }
        var fiche = {};
        ["mode", "service", "resume", "lien", "lien_txt", "contact", "telephone", "source", "source_url", "verifie_le", "conditions", "pieces"]
          .forEach(function (k) { fiche[k] = fd[k].value.trim(); });
        fiche.a_confirmer = fd.a_confirmer.checked;
        btn.disabled = true; st.textContent = "Enregistrement…"; st.className = "form-status";
        callFn("stats", { action: "ddt_enregistrer", code: etat.code, departement: fd.departement.value, fiche: fiche }).then(function (r) {
          btn.disabled = false;
          var rows = ((etat.j && etat.j.ddt) || []).filter(function (x) { return x.departement !== r.departement; });
          rows.push({ departement: r.departement, fiche: r.fiche });
          rows.sort(function (a, b) { return a.departement.localeCompare(b.departement, "fr", { numeric: true }); });
          etat.j.ddt = rows;
          listeDdt();
          setStatus(st, true, "C'est enregistré : les acheteurs du pack + DDT voient la démarche du " + r.departement + " dans leur compte.");
          fd.reset();
        }).catch(function (e) { btn.disabled = false; setStatus(st, false, e.message); });
      });
    }

    // Prévenir les abonnés d'un département (fonction alertes, action annonce)
    var fa = $("#annonce-form");
    if (fa) fa.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var st = $(".form-status", fa), btn = $("button[type=submit]", fa);
      if (!etat.code) { setStatus(st, false, "Ouvre d'abord le tableau de bord avec ton code."); return; }
      btn.disabled = true; st.textContent = "Envoi…"; st.className = "form-status";
      callFn("alertes", { action: "annonce", code: etat.code, departement: fa.departement.value, titre: fa.titre.value.trim(), message: fa.message.value.trim() })
        .then(function (j) {
          btn.disabled = false;
          setStatus(st, true, j.abonnes ? "C'est parti : " + plural(j.prevenus, "abonné prévenu", "abonnés prévenus") + " sur " + intFmt.format(j.abonnes) + "."
            : "Personne ne suit ce département pour l'instant : aucun e-mail n'est parti.");
          if (j.abonnes) fa.reset();
        }).catch(function (e) { btn.disabled = false; setStatus(st, false, e.message); });
    });
    $("#adm-ae-q").addEventListener("input", function () { etat.limite = 50; if (etat.j) tableAe(lignes().filter(function (r) { return String(r.p).indexOf("ae-") === 0; })); });
    $("#adm-ae-tri").addEventListener("change", function () { if (etat.j) tableAe(lignes().filter(function (r) { return String(r.p).indexOf("ae-") === 0; })); });
    $("#adm-ae-plus").addEventListener("click", function () { etat.limite += 50; tableAe(lignes().filter(function (r) { return String(r.p).indexOf("ae-") === 0; })); });
    document.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-copier]");
      if (!b) return;
      copyText(b.getAttribute("data-copier")).then(function () { b.textContent = "Lien copié"; }, function () { b.textContent = "Copie impossible"; });
    });
    if (saved) charger(saved);
  }

  // Tableau de bord : demandes d'élèves, réponses des pros, formulaires à traiter
  function afficherDemandes(j, code) {
    var box = $("#admin-demandes");
    if (!box) return;
    var dm = j.demandes || { liste: [], reponses: [] };
    var at = j.a_traiter || {};
    function fact(n, txt) { return "<div><dt>" + n + "</dt><dd>" + txt + "</dd></div>"; }
    function date(iso) { return new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }); }
    var cpt = j.comptes || {};
    $("#admin-dem-faits").innerHTML = fact(intFmt.format(cpt.eleves || 0), "comptes élèves") +
      fact(intFmt.format(cpt.pros || 0), "comptes pros") +
      fact(intFmt.format(dm.ouvertes || 0), "demandes ouvertes") +
      fact(intFmt.format(dm.recues_30j || 0), "demandes reçues ces 30 jours") +
      fact(intFmt.format((dm.reponses || []).length), "réponses de pros (50 dernières)");
    $("#admin-reponses").innerHTML = (dm.reponses || []).map(function (r) {
      var d = r.demandes_pros || {};
      return '<tr><td class="cell-titre"><strong>' + esc(r.pro_nom) + '</strong><span class="sub">' + esc(r.pro_type) + " · " + esc(r.contact) + "</span></td>" +
        '<td data-label="Demande"><span>' + esc(BESOINS[d.besoin] || d.besoin || "") + '<span class="sub">' + esc((d.ville ? d.ville + ", " : "") + (d.departement || "")) + "</span></span></td>" +
        '<td data-label="Date">' + date(r.created_at) + "</td></tr>";
    }).join("") || '<tr><td colspan="3">Aucune réponse de pro pour l\'instant.</td></tr>';

    function on(v) { return v === true ? "oui" : v === false ? "non" : "?"; }
    var blocs = [
      ["dossiers", "Demandes de place à préparer (acheteurs du pack)", "Envoyé", function (x) {
        return '<strong><a href="mailto:' + esc(x.email) + '">' + esc(x.email) + "</a></strong> · " + esc(x.departement) + (x.ville ? ", " + esc(x.ville) : "") +
          '<span class="sub">Code et NEPH : ' + on(x.code_ok) + " · Plus en auto-école : " + on(x.libre_ok) + " · Accompagnateur : " + on(x.accompagnateur_ok) +
          " · Voiture double commande : " + on(x.voiture_ok) + " · Appris avec des proches : " + on(x.appris_proches) + "</span>" +
          (x.autres_departements ? '<span class="sub">Prêt à aller aussi : ' + esc(x.autres_departements) + "</span>" : "") +
          (x.message ? '<span class="sub">« ' + esc(x.message) + " »</span>" : "") +
          '<span class="sub">Envoie-lui par e-mail la démarche de sa DDT (rubrique « Démarches des départements »), le formulaire ou l\'e-mail à envoyer et la liste des papiers. Démarche inconnue : écris à sa DDT et envoie-lui un modèle de demande écrite. Puis clique « Envoyé ».</span>';
      }],
      ["liens", "Comptes pros à vérifier", "Valider", function (x) {
        var ae = String(x.pro_ref || "").indexOf("ae-") === 0;
        return "<strong>" + esc(x.nom) + "</strong>" + (x.departement ? " (" + esc(x.departement) + ")" : "") +
          " · " + esc(PRO_TYPES[x.pro_type] || (ae ? "Auto-école" : x.pro_ref)) +
          '<span class="sub">Compte : ' + esc([x.email, x.telephone].filter(Boolean).join(" · ") || "contact inconnu") + "</span>" +
          '<span class="sub">' + (ae ? "Appelle l'auto-école (numéro sur sa fiche Google) et demande si cette personne en fait partie. Agrément " + esc(String(x.pro_ref).slice(3)) + "."
            : "Vérifie que cette personne représente bien l'établissement (site, appel).") +
          " « Valider » lui montre ses chiffres ; « Supprimer » refuse le lien.</span>";
      }],
      ["creno_pro", "Auto-écoles qui veulent Créno Pro", "C'est fait", function (x) {
        return "<strong>" + esc(x.auto_ecole_nom) + "</strong>" + (x.departement ? " (" + esc(x.departement) + ")" : "") +
          '<span class="sub">' + esc([x.contact, x.email].filter(Boolean).join(" · ")) + "</span>" +
          (x.message ? '<span class="sub">Réduction proposée : ' + esc(x.message) + "</span>" : "") +
          '<span class="sub">Vérifie le paiement dans Stripe, puis ajoute-la dans data/partenaires.json.</span>';
      }],
      ["tarifs", "Tarifs envoyés par des auto-écoles", "Publier", function (x) {
        return "<strong>" + esc(x.auto_ecole_nom) + "</strong> (" + esc(x.departement) + ") : forfait " + eur(x.forfait) +
          (x.heures_forfait ? " pour " + x.heures_forfait + " h" : "") + ", heure en plus " + eur(x.prix_heure) +
          (x.frais_examen != null ? ", examen " + eur(x.frais_examen) : "") + (x.accelere ? ", formation accélérée" + (x.accelere_details ? " (" + esc(x.accelere_details) + ")" : "") : "") +
          '<span class="sub">' + esc(x.contact) + (x.lien ? ' · <a href="' + esc(x.lien) + '" target="_blank" rel="noopener">leur page de tarifs</a>' : "") + "</span>";
      }],
      ["loueurs", "Loueurs qui veulent s'inscrire", "C'est fait", function (x) {
        return "<strong>" + esc(x.nom) + "</strong>, " + esc(x.ville) + (x.departement ? " (" + esc(x.departement) + ")" : "") +
          " · " + esc(x.formule === "partenaire" ? "Créno Pro (payant)" : "inscription gratuite") +
          '<span class="sub">' + esc([x.contact, x.email, x.site].filter(Boolean).join(" · ")) + "</span>";
      }],
      ["pros", "Pros qui proposent leurs services", "C'est fait", function (x) {
        var dip = { ecsr: "Titre pro ECSR", bepecaser: "BEPECASER", autre: "autre diplôme" }[x.diplome] || "";
        return "<strong>" + esc(x.nom) + "</strong> (" + esc(x.type) + "), " + esc(x.ville) + " (" + esc(x.departement) + ")" +
          (x.secteur ? ", " + esc(x.secteur) : "") +
          (x.formule === "partenaire" ? ' <span class="chip chip-flag">Créno Pro choisi : vérifie le paiement pro-moniteur-' + esc(x.id) + "</span>" : "") +
          '<span class="sub">' + esc(["Rattaché à " + (x.etablissement || "?"), x.numero_agrement ? "autorisation " + x.numero_agrement : "", dip].filter(Boolean).join(" · ")) + "</span>" +
          '<span class="sub">' + esc([x.prix_heure != null ? x.prix_heure + " € l'heure" : "", x.prix_bilan != null ? "bilan " + x.prix_bilan + " €" : "", x.prix,
            x.vehicule || x.boite ? "voiture : " + [x.vehicule, x.boite].filter(Boolean).join(", ") : "", x.offres].filter(Boolean).join(" · ")) + "</span>" +
          '<span class="sub">' + esc([x.contact, x.email].filter(Boolean).join(" · ")) + "</span>" +
          (x.presentation ? '<span class="sub">« ' + esc(x.presentation) + " »</span>" : "") +
          (x.type === "moniteur" ? '<span class="sub">' + (x.engagement ? "Engagement coché" : "Engagement NON coché") + " · " + (x.publication ? "publication acceptée" : "publication NON acceptée") + "</span>" : "");
      }],
      ["messages", "Messages reçus (page Nous contacter)", "Lu", function (x) {
        var qui = { eleve: "élève ou parent", "auto-ecole": "auto-école", moniteur: "moniteur", loueur: "loueur", autre: "autre" }[x.type] || x.type;
        return "<strong>" + esc(x.nom || "Sans nom") + "</strong> (" + esc(qui) + ")" + (x.ville ? ", " + esc(x.ville) : "") +
          '<span class="sub">' + esc(x.contact) + "</span>" + (x.message ? '<span class="sub">« ' + esc(x.message) + " »</span>" : "");
      }]
    ];
    $("#admin-a-traiter").innerHTML = blocs.map(function (b) {
      var items = at[b[0]] || [];
      return '<section class="block"><h3>' + b[1] + " (" + items.length + ")</h3>" +
        (items.length ? '<ul class="a-traiter">' + items.map(function (x) {
          return '<li><p>' + b[3](x) + '</p><p class="small">' + date(x.created_at) + "</p>" +
            '<div class="rap-actions"><button class="btn btn-small" type="button" data-traiter="' + b[0] + '" data-id="' + x.id + '">' + b[2] + "</button>" +
            '<button class="btn btn-small btn-ghost" type="button" data-traiter="' + b[0] + '" data-id="' + x.id + '" data-decision="supprimer">Supprimer</button></div></li>';
        }).join("") + "</ul>" : '<p class="small">Rien à traiter.</p>') + "</section>";
    }).join("");
    box.hidden = false;
    var zone = $("#admin-a-traiter");
    if (zone.getAttribute("data-pret")) return;
    zone.setAttribute("data-pret", "1");
    zone.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-traiter]");
      if (!b) return;
      var decision = b.getAttribute("data-decision") || "ok";
      b.disabled = true;
      callFn("stats", { action: "traiter", code: code, quoi: b.getAttribute("data-traiter"), id: Number(b.getAttribute("data-id")), decision: decision })
        .then(function () {
          var li = b.closest("li");
          li.innerHTML = '<p class="form-status is-ok">' + (decision === "supprimer" ? (b.getAttribute("data-traiter") === "liens" ? "Refusé." : "Supprimé.") :
            b.getAttribute("data-traiter") === "liens" ? "Validé : le pro voit maintenant ses chiffres dans son compte." :
            b.getAttribute("data-traiter") === "tarifs" ? "Validé : les prix s'afficheront sur sa fiche à la prochaine mise à jour du site." : "C'est noté.") + "</p>";
        }).catch(function (e) { b.disabled = false; alertStatus(b, e.message); });
    });
  }
  // Tableau de bord : contrôle des avis (publier, refuser avec un motif envoyé à l'auteur, retirer, retirer une réponse)
  var MOTIFS_AVIS = ["Propos injurieux, diffamatoires ou discriminatoires", "Informations personnelles (nom de famille, téléphone, adresse)",
    "Publicité ou lien", "L'avis ne parle pas d'un cours avec ce moniteur", "Avis écrit par le moniteur, un proche ou un concurrent",
    "Doute sérieux sur la réalité du cours"];
  // Tableau de bord : offres des pros en ligne (Retirer) et conversations signalées (Bloquer / Débloquer)
  function afficherAnnoncesAdmin(j, code) {
    var box = $("#admin-annonces"), zone = $("#admin-annonces-zone");
    if (!box || !j.annonces) return;
    box.hidden = false;
    var os = j.annonces.offres || [], cs = j.annonces.signalees || [];
    zone.innerHTML = "<h3>Offres en ligne (" + os.length + ")</h3>" + (os.length ? '<ul class="a-traiter">' + os.map(function (o) {
      return "<li><p><strong>" + esc(o.titre) + "</strong> · " + esc(o.pro_nom) + " (" + esc(o.departement) + ") · " + esc(euro0.format(o.prix)) +
        " · jusqu'au " + esc(dateCourte(o.fin)) + '</p><div class="rank-actions"><button class="btn btn-ghost btn-small" type="button" data-offre-retirer="' + o.id + '">Retirer</button></div></li>';
    }).join("") + "</ul>" : "<p>Aucune offre en ligne.</p>") +
      "<h3>Conversations signalées (" + cs.length + ")</h3>" + (cs.length ? '<ul class="a-traiter">' + cs.map(function (c) {
        return "<li><p>N° " + c.id + " · " + esc(c.pro_nom) + " · " + esc(c.sujet) + (c.bloquee_par ? " · bloquée (" + esc(c.bloquee_par) + ")" : "") + "</p>" +
          '<div class="rank-actions"><button class="btn btn-ghost btn-small" type="button" data-conv-bloquer="' + c.id + '" data-bloquer="' + (c.bloquee_par === "admin" ? "0" : "1") + '">' +
          (c.bloquee_par === "admin" ? "Débloquer" : "Bloquer") + "</button></div></li>";
      }).join("") + "</ul>" : "<p>Aucune conversation signalée.</p>") + '<p class="form-status" role="status" id="adm-annonces-etat"></p>';
    $all("[data-offre-retirer]", zone).forEach(function (b) {
      b.addEventListener("click", function () {
        b.disabled = true;
        callFn("stats", { action: "annonce_admin", code: code, offre: Number(b.getAttribute("data-offre-retirer")) }).then(function () {
          b.closest("li").remove();
        }).catch(function (e) { b.disabled = false; setStatus($("#adm-annonces-etat"), false, e.message); });
      });
    });
    $all("[data-conv-bloquer]", zone).forEach(function (b) {
      b.addEventListener("click", function () {
        b.disabled = true;
        var bloq = b.getAttribute("data-bloquer") === "1";
        callFn("stats", { action: "annonce_admin", code: code, conversation: Number(b.getAttribute("data-conv-bloquer")), bloquer: bloq }).then(function () {
          b.disabled = false; b.setAttribute("data-bloquer", bloq ? "0" : "1"); b.textContent = bloq ? "Débloquer" : "Bloquer";
        }).catch(function (e) { b.disabled = false; setStatus($("#adm-annonces-etat"), false, e.message); });
      });
    });
  }
  function afficherAvisAdmin(j, code) {
    var box = $("#admin-avis"), zone = $("#admin-avis-zone");
    if (!box || !j.avis) return;
    box.hidden = false;
    var options = MOTIFS_AVIS.map(function (m) { return "<option>" + esc(m) + "</option>"; }).join("");
    function motifHtml(id, quoi) {
      return '<div class="field"><label for="motif-' + quoi + id + '">Motif (envoyé à l\'auteur)</label><select id="motif-' + quoi + id + '" data-motif>' +
        '<option value="">Choisis le motif</option>' + options + "</select></div>";
    }
    var attente = j.avis.attente || [], publies = j.avis.publies || [];
    zone.innerHTML = "<h3>À contrôler (" + attente.length + ")</h3>" + (attente.length ? '<ul class="a-traiter">' + attente.map(function (a) {
      return '<li data-avis="' + a.id + '"><p>' + etoilesHtml(a.note) + " <strong>" + esc(a.moniteur) + "</strong> · " + esc(PRESTATIONS[a.prestation] || a.prestation) +
        " · cours en " + esc(moisTxt(a.experience)) + (a.contact_creno ? ' <span class="chip chip-ok">mis en relation par Créno</span>' : "") +
        (a.modifie_le ? ' <span class="chip">modifié</span>' : "") + "</p>" +
        (a.texte ? "<p>« " + esc(a.texte) + " »</p>" : '<p class="small">Sans commentaire.</p>') +
        '<p class="small">Signé « ' + esc(a.auteur || "Un élève") + " » · reçu le " + esc(jourTxt(a.modifie_le || a.created_at)) + "</p>" +
        motifHtml(a.id, "r") + '<div class="rap-actions"><button class="btn btn-small" type="button" data-avis-dec="publier">Publier</button>' +
        '<button class="btn btn-small btn-ghost" type="button" data-avis-dec="refuser">Refuser avec ce motif</button></div></li>';
    }).join("") + "</ul>" : '<p class="small">Aucun avis à contrôler.</p>') +
      "<h3>Derniers avis publiés</h3>" + (publies.length ? '<ul class="a-traiter">' + publies.map(function (a) {
        return '<li data-avis="' + a.id + '"><p>' + etoilesHtml(a.note) + " <strong>" + esc(a.moniteur) + "</strong> · publié le " + esc(jourTxt(a.publie_le)) + "</p>" +
          (a.texte ? '<p class="small">« ' + esc(a.texte) + " »</p>" : "") +
          (a.reponse ? '<p class="small"><strong>Réponse du moniteur :</strong> ' + esc(a.reponse) + "</p>" : "") +
          motifHtml(a.id, "t") + '<div class="rap-actions"><button class="btn btn-small btn-ghost" type="button" data-avis-dec="retirer">Retirer l\'avis avec ce motif</button>' +
          (a.reponse ? '<button class="btn btn-small btn-ghost" type="button" data-avis-dec="sans_reponse">Retirer la réponse du moniteur</button>' : "") + "</div></li>";
      }).join("") + "</ul>" : '<p class="small">Aucun avis publié pour l\'instant.</p>');
    if (zone.getAttribute("data-pret")) return;
    zone.setAttribute("data-pret", "1");
    zone.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-avis-dec]");
      if (!b) return;
      var li = b.closest("li"), dec = b.getAttribute("data-avis-dec"), sel = $("[data-motif]", li);
      if ((dec === "refuser" || dec === "retirer") && !sel.value) { alertStatus(b, "Choisis d'abord le motif."); sel.focus(); return; }
      b.disabled = true;
      callFn("stats", { action: "avis", code: code, id: Number(li.getAttribute("data-avis")), decision: dec, motif: sel ? sel.value : "" })
        .then(function (r) {
          li.innerHTML = '<p class="form-status is-ok">' + ({ publier: "Publié : il apparaîtra sur la vitrine à la prochaine mise à jour du site.",
            refuser: "Refusé.", retirer: "Retiré.", sans_reponse: "Réponse retirée." }[dec]) +
            (dec === "refuser" || dec === "retirer" ? (r && r.auteur_prevenu ? " L'auteur a reçu le motif par e-mail." : " L'e-mail n'est pas parti : l'auteur verra le motif dans son compte.") : "") + "</p>";
        }).catch(function (e) { b.disabled = false; alertStatus(b, e.message); });
    });
  }
  function alertStatus(el, text) {
    var p = document.createElement("p"); p.className = "form-status is-error"; p.textContent = text; el.parentNode.appendChild(p);
  }

  /* ---------- Rapport envoyé à une auto-école ou un loueur (page /rapport/) ---------- */
  function initRapport() {
    var box = $("#rap-contenu");
    if (!box) return;
    var lieu = $("#rap-lieu");
    function erreur(text) { lieu.textContent = text; lieu.classList.add("is-error"); }
    if (!supabaseReady()) { erreur("Ce service ouvre très bientôt."); return; }
    var p = queryParam("p"), k = queryParam("k"), dep = queryParam("d");
    if (!p || !k) { erreur("Ce lien de rapport est incomplet. Demandez un nouveau lien à Créno."); return; }
    Promise.all([callFn("stats", { action: "rapport", p: p, k: k }), decrirePro(p, dep), fetchJSON("data/badges.json").catch(function () { return null; })])
      .then(function (res) {
        var j = res[0], d = res[1], badges = res[2];
        var loueur = d.type === "loueur";
        $("#rap-nom").textContent = d.nom;
        document.title = "Rapport Créno : " + d.nom;
        lieu.textContent = (d.lieu ? d.lieu + " · " : "") + (j.depuis ? "chiffres depuis le " + dateTxt(j.depuis) : "aucun contact compté pour l'instant");
        var total = loueur ? j.total.personnes_action : j.total.personnes;
        $("#rap-total").textContent = intFmt.format(total);
        $("#rap-total-txt").textContent = loueur
          ? (total > 1 ? "élèves ont cliqué pour réserver chez vous ou vous contacter depuis Créno" : "élève a cliqué pour réserver chez vous ou vous contacter depuis Créno")
          : (total > 1 ? "élèves ont cliqué sur « Contacter » sur votre fiche Créno" : "élève a cliqué sur « Contacter » sur votre fiche Créno");
        var ceMois = (j.mois || []).filter(function (m) { return m.mois === j.ce_mois; })[0] || { personnes: 0, personnes_action: 0 };
        var facts = '<div><dt>' + intFmt.format(loueur ? ceMois.personnes_action : ceMois.personnes) + '</dt><dd>en ' + esc(moisTxt(j.ce_mois)) + '</dd></div>';
        if (!loueur) facts += '<div><dt>' + intFmt.format(j.total.personnes_action) + '</dt><dd>ont ensuite cliqué pour vous appeler, venir ou aller sur votre site</dd></div>';
        if (j.demandes && j.demandes.total) {
          facts += '<div><dt>' + intFmt.format(j.demandes.total) + '</dt><dd>' + (j.demandes.total > 1 ? "élèves contactés" : "élève contacté") +
            " grâce aux demandes publiées sur Créno" + (j.demandes.ce_mois ? ", dont " + intFmt.format(j.demandes.ce_mois) + " ce mois-ci" : "") + "</dd></div>";
        }
        if (d.e && d.e.taux != null) {
          var top = badges && badges.top && badges.top[d.e.id];
          facts += '<div><dt>' + Math.round(d.e.taux * 100) + ' %</dt><dd>de réussite au 1er passage' +
            (top ? ", " + (top[0] === 1 ? "1re" : top[0] + "e") + " sur " + top[1] + " dans le " + esc(dep) + " au classement Créno" : ", taux officiel de la Sécurité routière") + '</dd></div>';
        }
        $("#rap-facts").innerHTML = facts;
        var cols = loueur
          ? [["personnes_action", "Élèves"], ["reserver", "Réserver"], ["site", "Site web"], ["carte", "Téléphone et itinéraire"], ["message", "Message copié"]]
          : [["personnes", "Élèves"], ["carte", "Téléphone et itinéraire"], ["site", "Site web"], ["email", "E-mail"], ["message", "Message copié"]];
        cols = cols.filter(function (c, i) { return i === 0 || (j.mois || []).some(function (m) { return m[c[0]] > 0; }) || c[0] === "carte"; });
        $("#rap-table thead").innerHTML = "<tr><th scope=\"col\">Mois</th>" + cols.map(function (c) { return '<th scope="col" class="num">' + c[1] + "</th>"; }).join("") + "</tr>";
        $("#rap-table tbody").innerHTML = (j.mois || []).slice().reverse().map(function (m) {
          return "<tr><th scope=\"row\">" + esc(moisTxt(m.mois)) + "</th>" + cols.map(function (c) { return '<td class="num" data-label="' + esc(c[1]) + '">' + intFmt.format(m[c[0]]) + "</td>"; }).join("") + "</tr>";
        }).join("") || '<tr><td colspan="' + (cols.length + 1) + '">Pas encore de chiffres. Revenez dans quelques jours.</td></tr>';
        box.hidden = false;
      }).catch(function (e) { erreur(e.message); });
  }

  /* ---------- Demandes d'élèves, vues par les pros (/annonces/demandes/) ---------- */
  var QUAND = { "vite": "le plus vite possible", "1-mois": "dans moins d'un mois", "1-3-mois": "dans 1 à 3 mois",
    "3-mois-plus": "dans plus de 3 mois", "date": "a déjà une date d'examen" };
  var BOITES = { manuelle: "boîte manuelle", automatique: "boîte automatique", "les-deux": "boîte manuelle ou automatique" };
  var euro0 = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
  var BESOINS = {
    "examen-blanc": "Une évaluation ou un examen blanc",
    "presentation-examen": "Être présenté à l'examen par une auto-école",
    "heures": "Des heures de conduite avec un moniteur",
    "location-voiture": "Louer une voiture à double commande"
  };
  function ilYa(iso) {
    var j = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    return j <= 0 ? "aujourd'hui" : j === 1 ? "hier" : "il y a " + j + " jours";
  }
  function initDemandesPros() {
    var liste = $("#dem-liste");
    if (!liste) return;
    var etatEl = $("#dem-etat");
    var form = $("#rep-form");
    var filtre = $("#dem-filtre-dep");
    var repondues = store.get("creno-reponses", {}) || {};
    var demandes = [];
    if (!supabaseReady()) { etatEl.textContent = "Les demandes d'élèves ouvrent très bientôt."; return; }

    // Formulaire de réponse : champs selon le type de pro
    initSchoolPicker(form);
    var typeSel = $("#rep-type", form);
    function majType() {
      var t = typeSel.value;
      $all("[data-pour]", form).forEach(function (el) {
        var pour = el.getAttribute("data-pour");
        el.hidden = !((pour === "ae" && (t === "auto-ecole" || t === "moniteur")) || pour === t);
      });
      $("#rep-dep", form).required = $("#rep-ecole", form).required = (t === "auto-ecole" || t === "moniteur");
      $("#rep-nom", form).required = t === "moniteur";
      $("#rep-loueur", form).required = t === "loueur";
    }
    typeSel.addEventListener("change", majType);
    majType();
    chargerLoueurs().then(function (ls) {
      $("#rep-loueur", form).innerHTML = '<option value="">Choisis</option>' + ls.map(function (l) {
        return '<option value="' + esc(slugJS(l.nom)) + '">' + esc(l.nom + " (" + l.ville + ")") + "</option>";
      }).join("");
    });

    function afficher() {
      var dep = filtre.value;
      var vis = demandes.filter(function (d) { return !dep || d.departement === dep; });
      etatEl.textContent = vis.length
        ? plural(vis.length, "demande ouverte", "demandes ouvertes") + (dep ? " dans le " + dep : "") + "."
        : "Aucune demande ouverte" + (dep ? " dans le " + dep : "") + " pour l'instant. Reviens bientôt.";
      liste.innerHTML = vis.map(function (d) {
        var deja = repondues[d.id];
        var projet = [d.heures ? plural(d.heures, "heure de conduite", "heures de conduite") : "", d.quand ? (d.quand === "date" ? "a déjà une date d'examen" : "examen " + QUAND[d.quand]) : "",
          d.boite ? BOITES[d.boite] : ""].filter(Boolean).join(" · ");
        return '<li class="demande" data-id="' + d.id + '"><div class="demande-head"><span class="dep-code">' + esc(d.departement) + "</span>" +
          "<strong>" + esc(BESOINS[d.besoin] || d.besoin) + "</strong></div>" +
          (d.budget ? '<p class="demande-prix">Son prix : ' + esc(euro0.format(d.budget)) + "</p>" : "") +
          (projet ? "<p>" + esc(projet) + "</p>" : "") +
          "<p>" + esc(d.ville || "Ville non précisée") + " · " + ilYa(d.created_at) + "</p>" +
          (d.disponibilites ? '<p class="small">Disponibilités : ' + esc(d.disponibilites) + "</p>" : "") +
          (d.precisions ? '<p class="small">« ' + esc(d.precisions) + " »</p>" : "") +
          '<p class="small">' + d.nb_reponses + " réponse" + (d.nb_reponses > 1 ? "s" : "") + " sur 3</p>" +
          (deja ? '<p class="form-status is-ok">Tu as répondu à cette demande.</p>'
                : '<button class="btn btn-signal btn-small" type="button" data-repondre="' + d.id + '">Répondre à cet élève</button>') +
          "</li>";
      }).join("");
    }
    function charger() {
      callFn("pros", { action: "liste" }).then(function (j) { demandes = j.demandes || []; afficher(); })
        .catch(function (e) { etatEl.textContent = e.message; });
    }
    filtre.addEventListener("change", afficher);
    liste.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-repondre]");
      if (!b) return;
      var li = b.closest("li");
      var sess = auth.session();
      if (!sess) { location.href = lienCompte("annonces/demandes/", "&type=pro"); return; }
      var dd = demandes.filter(function (x) { return String(x.id) === b.getAttribute("data-repondre"); })[0] || {};
      $("#rep-budget", form).textContent = dd.budget ? euro0.format(dd.budget) : "son prix";
      if (sess.user.type !== "pro") {
        var msgEl = $(".compte-gate", li) || document.createElement("p");
        msgEl.className = "compte-gate";
        msgEl.innerHTML = "Pour répondre, il faut un compte pro. Tu es connecté avec un compte élève. " +
          '<a href="' + esc(link("compte/")) + '">Gérer mon compte</a>';
        li.appendChild(msgEl);
        return;
      }
      if (!typeSel.value && sess.user.pro_type) { typeSel.value = sess.user.pro_type; majType(); }
      if (!$(".compte-qui", form)) {
        var qui = document.createElement("p");
        qui.className = "compte-qui";
        qui.innerHTML = "Connecté : <strong>" + esc(sess.user.email) + '</strong> · <a href="' + esc(link("compte/")) + '">Gérer mon compte</a>';
        form.insertBefore(qui, form.firstElementChild.nextSibling);
      }
      var d = demandes.filter(function (x) { return String(x.id) === b.getAttribute("data-repondre"); })[0];
      form.elements.demande.value = d.id;
      if (!form.elements.message.value) {
        form.elements.message.value = "Bonjour, j'ai vu ta demande sur Créno (" + (BESOINS[d.besoin] || "").toLowerCase() +
          "). Je peux t'aider : réponds-moi ici pour en parler.";
      }
      if (!$("#rep-dep", form).value && d.departement) {
        $("#rep-dep", form).value = d.departement;
        $("#rep-dep", form).dispatchEvent(new Event("change"));
      }
      $(".form-status", form).textContent = "";
      $all("[data-repondre]", liste).forEach(function (x) { x.hidden = false; });
      b.hidden = true;
      li.appendChild(form);
      form.hidden = false;
      typeSel.focus();
    });
    function majPrix() {
      var propose = $("#rep-propose", form).checked;
      $("#rep-prix-champ", form).hidden = !propose;
      $("#rep-prix", form).required = propose;
    }
    $all("input[name=reponse]", form).forEach(function (r) { r.addEventListener("change", majPrix); });
    majPrix();
    $("#rep-annuler").addEventListener("click", function () {
      form.hidden = true;
      $all("[data-repondre]", liste).forEach(function (x) { x.hidden = false; });
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var statusEl = $(".form-status", form);
      var button = $("button[type=submit]", form);
      var corps = { action: "repondre" };
      $all("input[name], select[name], textarea[name]", form).forEach(function (f) {
        if (f.type === "radio") return;
        corps[f.name] = f.type === "checkbox" ? f.checked : f.value.trim();
      });
      corps.demande = Number(corps.demande);
      corps.accepte = $("#rep-accepte", form).checked;
      corps.prix = corps.accepte ? null : Number(corps.prix);
      button.disabled = true;
      statusEl.textContent = "Envoi…"; statusEl.className = "form-status";
      callFnCompte("pros", corps).then(function (j) {
        button.disabled = false;
        repondues[corps.demande] = true;
        store.set("creno-reponses", repondues);
        var li = form.closest("li");
        form.hidden = true;
        document.querySelector("main") ? $("main").appendChild(form) : document.body.appendChild(form);
        var msg = "C'est envoyé : l'élève reçoit ta réponse et peut t'écrire dans ta messagerie Créno." +
          (j.telephone ? " Il accepte aussi d'être appelé : " + j.telephone + "." : "");
        if (li) {
          var ok = document.createElement("p");
          ok.className = "form-status is-ok";
          ok.textContent = msg;
          if (j.conversation) {
            var al = document.createElement("a");
            al.href = link("messages/") + "?c=" + j.conversation;
            al.textContent = " Ouvrir la conversation";
            ok.appendChild(al);
          }
          var btn = $("[data-repondre]", li);
          if (btn) btn.replaceWith(ok); else li.appendChild(ok);
        }
        form.elements.message.value = "";
      }).catch(function (e) {
        button.disabled = false;
        setStatus(statusEl, false, e.message);
        if (e.status === 401) location.href = lienCompte("annonces/demandes/", "&type=pro");
      });
    });
    charger();
  }

  /* ---------- Annonces : les offres des pros (/annonces/) ---------- */
  var TYPES_OFFRE = { "presentation-examen": "Présentation à l'examen", "heures": "Heures de conduite", "examen-blanc": "Examen blanc",
    "location-voiture": "Location de voiture", "promo-location": "Bon plan location" };
  var PRO_NOMS = { "auto-ecole": "auto-école", "moniteur": "moniteur", "loueur": "loueur" };
  var UNITES = { forfait: "", heure: " de l'heure", jour: " par jour" };
  function dateCourte(iso) { return new Date(iso + (iso.length === 10 ? "T12:00:00" : "")).toLocaleDateString("fr-FR", { day: "numeric", month: "long" }); }
  function initOffres() {
    var liste = $("#off-liste");
    if (!liste) return;
    var etatEl = $("#off-etat"), fDep = $("#off-dep"), fType = $("#off-type"), form = $("#off-ecrire");
    var offres = [];
    if (!supabaseReady()) { etatEl.textContent = "Les annonces ouvrent très bientôt."; return; }
    var s0 = auth.session();
    function afficher() {
      var dep = fDep.value, type = fType.value;
      var vis = offres.filter(function (o) { return (!dep || o.departement === dep) && (!type || o.type === type); });
      etatEl.textContent = vis.length ? plural(vis.length, "offre en ligne", "offres en ligne") + (dep ? " dans le " + dep : "") + "."
        : "Pas encore d'offre" + (dep ? " dans le " + dep : "") + (type ? " de ce type" : "") + ". Publie ta demande à ton prix : les pros te répondent.";
      liste.innerHTML = vis.map(function (o) {
        var details = [o.unite === "forfait" ? "forfait" : "", o.heures ? plural(o.heures, "heure comprise", "heures comprises") : "", o.boite ? BOITES[o.boite] : ""].filter(Boolean).join(" · ");
        return '<li class="annonce" id="offre-' + o.id + '"><div class="annonce-tete"><span class="dep-code">' + esc(o.departement) + "</span>" +
          '<span class="annonce-type' + (o.type === "promo-location" ? " is-promo" : "") + '">' + esc(TYPES_OFFRE[o.type] || o.type) + "</span></div>" +
          "<h3>" + esc(o.titre) + "</h3>" +
          '<p class="annonce-prix"><strong>' + esc(euro0.format(o.prix)) + "</strong>" + esc((UNITES[o.unite] || "").trim()) + (details ? " <span>" + esc(details) + "</span>" : "") + "</p>" +
          '<p class="annonce-pro">' + esc(o.pro_nom) + ' <span class="small">(' + esc(PRO_NOMS[o.pro_type] || o.pro_type) + ')</span> <span class="badge-verif">✔ établissement vérifié par Créno</span></p>' +
          (o.villes ? '<p class="small">Où : ' + esc(o.villes) + "</p>" : "") +
          (o.description ? "<p>" + esc(o.description) + "</p>" : "") +
          '<p class="small">Publiée ' + ilYa(o.created_at) + " · valable jusqu'au " + esc(dateCourte(o.fin)) + "</p>" +
          '<button class="btn btn-signal btn-small" type="button" data-ecrire="' + o.id + '">Ça m\'intéresse : écrire au pro</button></li>';
      }).join("");
    }
    fDep.addEventListener("change", afficher);
    fType.addEventListener("change", afficher);
    callFn("pros", { action: "offres" }).then(function (j) {
      offres = j.offres || [];
      if (!fDep.value && s0 && s0.user && s0.user.departement) fDep.value = s0.user.departement;
      afficher();
      var cible = /^#offre-\d+$/.test(location.hash) && $(location.hash);
      if (cible) cible.scrollIntoView({ block: "start" });
    }).catch(function (e) { etatEl.textContent = e.message; });
    liste.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-ecrire]");
      if (!b) return;
      var li = b.closest("li"), sess = auth.session();
      if (!sess) { location.href = lienCompte("annonces/#offre-" + b.getAttribute("data-ecrire")); return; }
      if (sess.user.type === "pro") {
        var m = $(".compte-gate", li) || document.createElement("p");
        m.className = "compte-gate";
        m.textContent = "Pour répondre à une offre, connecte-toi avec un compte élève (tu es connecté avec un compte pro).";
        li.appendChild(m);
        return;
      }
      var o = offres.filter(function (x) { return String(x.id) === b.getAttribute("data-ecrire"); })[0];
      form.elements.offre.value = o.id;
      form.elements.texte.value = "Bonjour, votre offre « " + o.titre + " » (" + euro0.format(o.prix) + ") m'intéresse. ";
      $(".form-status", form).textContent = "";
      $all("[data-ecrire]", liste).forEach(function (x) { x.hidden = false; });
      b.hidden = true;
      li.appendChild(form);
      form.hidden = false;
      form.elements.texte.focus();
    });
    $("#off-annuler").addEventListener("click", function () {
      form.hidden = true;
      $all("[data-ecrire]", liste).forEach(function (x) { x.hidden = false; });
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var st = $(".form-status", form), btn = $("button[type=submit]", form);
      btn.disabled = true; st.textContent = "Envoi…"; st.className = "form-status";
      callFnCompte("compte", { action: "contacter", offre: Number(form.elements.offre.value), texte: form.elements.texte.value.trim() }).then(function (j) {
        btn.disabled = false;
        st.className = "form-status is-ok";
        st.innerHTML = 'C\'est envoyé. Le pro te répond dans tes messages. <a href="' + esc(link("messages/") + "?c=" + j.conversation) + '">Ouvrir la conversation</a>';
        form.elements.texte.value = "";
      }).catch(function (e) {
        btn.disabled = false;
        if (e.status === 401) { location.href = lienCompte("annonces/"); return; }
        setStatus(st, false, e.message);
      });
    });
  }

  /* ---------- Annonces : un pro publie son offre ---------- */
  function initOffreForm() {
    var form = $("#offre-form");
    if (!form || !supabaseReady()) return;
    var s = auth.session();
    if (!s || s.user.type !== "pro") return;  // sans compte pro, initGates montre « Se connecter »
    var sel = $("#offre-lien", form), aide = $("#offre-lien-aide", form), typeSel = $("#offre-type", form), fin = $("#offre-fin", form);
    var liens = [];
    function iso(d) { return d.toLocaleDateString("en-CA", { timeZone: "Europe/Paris" }); }
    function proType() {
      var ref = sel.value || "";
      return ref.indexOf("ae-") === 0 ? "auto-ecole" : ref.indexOf("moniteur-") === 0 ? "moniteur" : ref.indexOf("loueur-") === 0 ? "loueur" : "";
    }
    function maj() {
      var t = proType();
      $all("option[data-pour]", typeSel).forEach(function (o) {
        var ok = !t || o.getAttribute("data-pour").split(" ").indexOf(t) !== -1;
        o.hidden = !ok; o.disabled = !ok;
        if (!ok && o.selected) typeSel.value = "";
      });
      var l = liens.filter(function (x) { return x.pro_ref === sel.value; })[0];
      if (l && l.departement && !form.elements.departement.value) form.elements.departement.value = l.departement;
      var jours = typeSel.value === "promo-location" ? 31 : 90;
      fin.min = iso(new Date());
      fin.max = iso(new Date(Date.now() + jours * 86400000));
      if (!fin.value || fin.value > fin.max) fin.value = iso(new Date(Date.now() + (typeSel.value === "promo-location" ? 7 : 30) * 86400000));
    }
    sel.addEventListener("change", maj);
    typeSel.addEventListener("change", maj);
    callFnCompte("pros", { action: "mes_offres" }).then(function (j) {
      liens = j.liens || [];
      if (!liens.length) {
        sel.innerHTML = '<option value="">Aucun établissement vérifié</option>';
        aide.innerHTML = 'Relie d\'abord ton établissement dans <a href="' + esc(link("compte/")) + '#etablissement">ton compte</a>. Dès que Créno l\'a vérifié (on appelle l\'établissement), tu peux publier.';
        $all("input, select, textarea, button", form).forEach(function (f) { if (f !== sel) f.disabled = true; });
        return;
      }
      sel.innerHTML = (liens.length > 1 ? '<option value="">Choisis</option>' : "") + liens.map(function (l) {
        return '<option value="' + esc(l.pro_ref) + '">' + esc(l.nom) + "</option>";
      }).join("");
      aide.textContent = "Ton offre est publiée sous ce nom, avec la mention « établissement vérifié par Créno ».";
      maj();
    }).catch(function (e) { aide.textContent = e.message; });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var st = $(".form-status", form), btn = $("button[type=submit]", form);
      var corps = { action: "offre_publier" };
      $all("input[name], select[name], textarea[name]", form).forEach(function (f) { corps[f.name] = f.type === "checkbox" ? f.checked : f.value.trim(); });
      corps.prix = Number(corps.prix);
      corps.heures = corps.heures === "" ? null : Number(corps.heures);
      antiRobot(form, corps);
      btn.disabled = true; st.textContent = "Publication…"; st.className = "form-status";
      callFnCompte("pros", corps).then(function () {
        btn.disabled = false;
        setStatus(st, true, "C'est en ligne. Tu la retrouves (et tu la retires) dans ton compte, rubrique « Mes offres ».");
        form.elements.titre.value = ""; form.elements.description.value = ""; form.elements.prix.value = "";
        form.elements.engagement.checked = false;
      }).catch(function (e) { btn.disabled = false; setStatus(st, false, e.message); });
    });
  }

  /* ---------- Messagerie (/messages/) et pastille des messages non lus ---------- */
  function majPastilleMessages(nb) {
    $all("[data-messages-nb]").forEach(function (el) { el.hidden = !nb; el.textContent = nb > 9 ? "9+" : String(nb || ""); });
    $all("[data-messages-btn]").forEach(function (a) { a.setAttribute("aria-label", nb ? "Mes messages, " + nb + " non lu" + (nb > 1 ? "s" : "") : "Mes messages"); });
  }
  function initMessagesBtn() {
    var s = auth.session();
    var btns = $all("[data-messages-btn]");
    if (!btns.length || !supabaseReady()) return;
    btns.forEach(function (b) { b.hidden = false; }); // sans compte : la page propose de se connecter
    if (!s) return;
    var cache = null;
    try { cache = JSON.parse(sessionStorage.getItem("creno-non-lus") || "null"); } catch (e) { cache = null; }
    if (cache && Date.now() - cache.t < 60000 && cache.u === s.user.id) { majPastilleMessages(cache.n); return; }
    callFnCompte("compte", { action: "non_lus" }).then(function (j) {
      majPastilleMessages(j.non_lus || 0);
      try { sessionStorage.setItem("creno-non-lus", JSON.stringify({ t: Date.now(), n: j.non_lus || 0, u: s.user.id })); } catch (e) { /* rien */ }
    }).catch(function () { /* sans importance */ });
  }
  function initMessagerie() {
    var box = $("#messagerie");
    if (!box) return;
    var etatEl = $("#msg-etat"), grille = $("#msg-grille"), ul = $("#msg-convs"), fil = $("#msg-fil"), ol = $("#msg-messages");
    var form = $("#msg-form"), texte = $("#msg-texte");
    var s = auth.session();
    if (!supabaseReady()) { etatEl.textContent = "La messagerie ouvre très bientôt."; return; }
    if (!s) {
      etatEl.hidden = true;
      var gate = document.createElement("div");
      gate.className = "compte-gate";
      gate.innerHTML = "<p><strong>Il faut un compte pour envoyer et recevoir des messages.</strong> C'est gratuit, et c'est le même compte pour publier une annonce.</p>" +
        '<div class="rank-actions"><a class="btn btn-signal btn-small" href="' + esc(lienCompte("messages/")) + '">Se connecter</a>' +
        '<a class="btn btn-ghost btn-small" href="' + esc(lienCompte("messages/", "&onglet=inscription")) + '">Créer un compte</a></div>';
      box.appendChild(gate);
      return;
    }
    var convs = [], ouverte = null, dernierId = 0, minuteurFil = null, minuteurListe = null;
    function heure(iso) {
      var d = new Date(iso), auj = new Date();
      return d.toDateString() === auj.toDateString() ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
        : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    }
    function liste() {
      etatEl.textContent = convs.length ? "" : "Pas encore de message. " + (s.user.type === "pro"
        ? "Les élèves intéressés par ton offre, et tes échanges avec ceux à qui tu réponds, arrivent ici."
        : "Les réponses des pros à ta demande, et tes échanges sur leurs offres, arrivent ici.");
      grille.hidden = !convs.length;
      ul.innerHTML = convs.map(function (c) {
        return '<li><button type="button" class="msg-conv" data-conv="' + c.id + '"' + (ouverte && ouverte.id === c.id ? ' aria-current="true"' : "") + ">" +
          "<strong><span>" + esc(c.autre) + "</span>" + (c.non_lu ? '<span class="msg-nb">' + c.non_lu + "</span>" : "") + "</strong>" +
          "<span>" + esc(c.sujet) + "</span>" +
          (c.dernier ? "<span>" + (c.dernier.de_moi ? "Toi : " : "") + esc(c.dernier.texte) + "</span>" : "") + "</button></li>";
      }).join("");
      majPastilleMessages(convs.reduce(function (t, c) { return t + (c.non_lu || 0); }, 0));
      try { sessionStorage.removeItem("creno-non-lus"); } catch (e) { /* rien */ }
    }
    function chargerListe() {
      return callFnCompte("compte", { action: "conversations" }).then(function (j) { convs = j.conversations || []; liste(); })
        .catch(function (e) { etatEl.textContent = e.message; if (e.status === 401) location.href = lienCompte("messages/"); });
    }
    function bulle(m) {
      return '<li class="msg' + (m.de_moi ? " de-moi" : "") + '">' + (m.contexte ? '<span class="msg-ctx">' + esc(m.contexte) + "</span>" : "") +
        esc(m.texte) + '<span class="msg-heure">' + esc(heure(m.created_at)) + "</span></li>";
    }
    function majActions() {
      $("#msg-bloquer").textContent = ouverte.bloquee_par_moi ? "Débloquer" : "Bloquer";
      $("#msg-bloquer").hidden = ouverte.bloquee && !ouverte.bloquee_par_moi;
      var bloq = ouverte.bloquee;
      texte.disabled = $("button[type=submit]", form).disabled = bloq;
      texte.placeholder = bloq ? (ouverte.bloquee_par_moi ? "Tu as bloqué cette conversation." : "Cette personne ne reçoit plus de messages.") : "Écris ton message";
    }
    function ouvrir(id, focus) {
      clearInterval(minuteurFil);
      callFnCompte("compte", { action: "conversation", id: id }).then(function (j) {
        ouverte = j.conversation;
        var ms = j.messages || [];
        dernierId = ms.length ? ms[ms.length - 1].id : 0;
        $("#msg-titre").textContent = ouverte.autre + (ouverte.moi === "eleve" && ouverte.pro_verifie ? " ✔" : "");
        $("#msg-sujet").textContent = ouverte.sujet + (ouverte.moi === "eleve" && ouverte.pro_verifie ? " · établissement vérifié par Créno" : "");
        ol.innerHTML = ms.map(bulle).join("");
        fil.hidden = false;
        grille.classList.add("fil-ouvert");
        ol.scrollTop = ol.scrollHeight;
        majActions();
        convs.forEach(function (c) { if (c.id === id) c.non_lu = 0; });
        liste();
        if (history.replaceState) history.replaceState(null, "", location.pathname + "?c=" + id);
        if (focus) texte.focus();
        minuteurFil = setInterval(nouveaux, 10000);
      }).catch(function (e) { etatEl.textContent = e.message; });
    }
    function nouveaux() {
      if (!ouverte || document.hidden) return;
      callFnCompte("compte", { action: "conversation", id: ouverte.id, apres: dernierId }).then(function (j) {
        var ms = j.messages || [];
        if (!ms.length) return;
        dernierId = ms[ms.length - 1].id;
        ol.insertAdjacentHTML("beforeend", ms.map(bulle).join(""));
        ol.scrollTop = ol.scrollHeight;
      }).catch(function () { /* on réessaie au prochain tour */ });
    }
    ul.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest("[data-conv]");
      if (b) ouvrir(Number(b.getAttribute("data-conv")), true);
    });
    $("#msg-retour").addEventListener("click", function () {
      grille.classList.remove("fil-ouvert"); fil.hidden = true; ouverte = null; clearInterval(minuteurFil);
      if (history.replaceState) history.replaceState(null, "", location.pathname);
      var b = $("[data-conv]", ul); if (b) b.focus();
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (!ouverte) return;
      var st = $(".form-status", form), btn = $("button[type=submit]", form), t = texte.value.trim();
      if (!t) return;
      btn.disabled = true; st.textContent = "Envoi…"; st.className = "form-status";
      callFnCompte("compte", { action: "ecrire", id: ouverte.id, texte: t }).then(function () {
        btn.disabled = false; st.textContent = ""; texte.value = "";
        nouveaux();
        chargerListe();
      }).catch(function (e) { btn.disabled = false; setStatus(st, false, e.message); });
    });
    texte.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit")); }
    });
    $("#msg-bloquer").addEventListener("click", function () {
      if (!ouverte) return;
      var deb = ouverte.bloquee_par_moi;
      callFnCompte("compte", { action: "bloquer", id: ouverte.id, debloquer: deb }).then(function () {
        ouverte.bloquee = !deb; ouverte.bloquee_par_moi = !deb; majActions();
        setStatus($(".form-status", form), true, deb ? "Conversation débloquée." : "C'est bloqué : cette personne ne peut plus t'écrire ici.");
      }).catch(function (e) { setStatus($(".form-status", form), false, e.message); });
    });
    var signal = $("#msg-signaler"), attente = false;
    signal.addEventListener("click", function () {
      if (!ouverte) return;
      if (!attente) { attente = true; signal.textContent = "Confirmer le signalement"; return; }
      attente = false; signal.textContent = "Signaler à Créno";
      callFnCompte("compte", { action: "signaler", id: ouverte.id }).then(function () {
        setStatus($(".form-status", form), true, "Merci : Créno va regarder cette conversation. Tu peux aussi la bloquer.");
      }).catch(function (e) { setStatus($(".form-status", form), false, e.message); });
    });
    chargerListe().then(function () {
      var c = Number((location.search.match(/[?&]c=(\d+)/) || [])[1]);
      if (c) ouvrir(c, false);
      else if (convs.length && window.matchMedia("(min-width: 721px)").matches) ouvrir(convs[0].id, false);
    });
    minuteurListe = setInterval(function () { if (!document.hidden) chargerListe(); }, 30000);
  }

  /* ---------- Compteur public (espace pros) ---------- */
  function initTotal() {
    var el = $("#total-contacts");
    if (!el || !supabaseReady()) return;
    callFn("stats", { action: "total" }).then(function (j) {
      if (!j.total || j.total < 50) return; // on n'affiche pas un chiffre trop petit
      el.innerHTML = "<strong>" + intFmt.format(j.total) + "</strong> fois, un élève a déjà cliqué sur Créno pour contacter une auto-école ou un loueur.";
      el.hidden = false;
    }).catch(function () { /* sans importance */ });
  }

  /* ---------- Onglets de l'espace pros (auto-écoles, moniteurs, loueurs) ---------- */
  // Sans JavaScript, les trois parties restent affichées l'une sous l'autre.
  function initProTabs() {
    var tabs = $all(".pro-tabs [role=tab]");
    if (!tabs.length) return;
    var panels = tabs.map(function (t) { return document.getElementById(t.getAttribute("aria-controls")); });
    function activer(i, focus) {
      tabs.forEach(function (t, k) {
        var on = k === i;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        panels[k].hidden = !on;
      });
      if (focus) tabs[i].focus();
    }
    // Quel onglet ouvrir : celui du lien (#pour-loueurs) ou celui qui contient l'élément visé (#badge, #inscrire-agence...)
    function depuisAdresse() {
      var id = location.hash.slice(1);
      var cible = id && document.getElementById(id);
      var i = 0;
      panels.forEach(function (p, k) { if (cible && (p === cible || p.contains(cible))) i = k; });
      activer(i, false);
      if (cible && panels.indexOf(cible) === -1) setTimeout(function () { cible.scrollIntoView({ block: "start" }); }, 0);
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function (ev) {
        ev.preventDefault();
        activer(i, false);
        if (history.replaceState) history.replaceState(null, "", "#" + panels[i].id);
      });
      t.addEventListener("keydown", function (ev) {
        var n = { ArrowRight: 1, ArrowLeft: -1 }[ev.key];
        if (ev.key === "Home") n = -i; else if (ev.key === "End") n = tabs.length - 1 - i;
        if (n === undefined) return;
        ev.preventDefault();
        var j = (i + n + tabs.length) % tabs.length;
        activer(j, true);
        if (history.replaceState) history.replaceState(null, "", "#" + panels[j].id);
      });
    });
    // Liens internes vers une partie d'un autre onglet (ex. « Donner mes tarifs »)
    document.addEventListener("click", function (ev) {
      var a = ev.target.closest && ev.target.closest('a[href^="#"]');
      if (!a || a.getAttribute("role") === "tab") return;
      var cible = document.getElementById(a.getAttribute("href").slice(1));
      if (!cible) return;
      panels.forEach(function (p, k) { if (p.contains(cible) && p.hidden) activer(k, false); });
    });
    window.addEventListener("hashchange", depuisAdresse);
    depuisAdresse();
  }

  /* ---------- Examens blancs du code : une question à la fois, correction expliquée ---------- */
  // L'examen gratuit est écrit dans la page (data-quiz = id de ses réponses en JSON) ; les examens payants sont
  // chargés depuis la fonction compte, puis lancés de la même façon (initExamensPayants).
  // ---- Schémas animés et mises en situation des fiches du code (scripts/visuels_code.py)
  // Chaque véhicule .sc-v porte son trajet (data-p), son départ (data-t0) et sa durée (data-d), en secondes.
  // Prépare l'animation d'un schéma (figure [data-scene]) et renvoie { jouer, debut }, ou null s'il n'a rien à animer.
  var SCENE_REDUIT = matchMedia("(prefers-reduced-motion: reduce)").matches;
  function preparerScene(fig) {
    var reduit = SCENE_REDUIT;
    function douce(u) { return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; }
      var vehs = $all(".sc-v[data-p]", fig).map(function (g) {
        var pts = g.getAttribute("data-p").split(" ").map(function (p) { return p.split(",").map(Number); }), cumul = [0];
        for (var i = 1; i < pts.length; i++) cumul.push(cumul[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        return { g: g, corps: $(".sc-corps", g), pts: pts, cumul: cumul, t0: +g.getAttribute("data-t0") || 0, d: +g.getAttribute("data-d") || 2.5 };
      });
      var situation = fig.hasAttribute("data-situation");
      if (!vehs.length && !situation) return null;
      var fin = Math.max.apply(null, [0].concat(vehs.map(function (v) { return v.t0 + v.d; }))), anim = null, joue = false;
      function poser(v, u) {
        var L = v.cumul[v.cumul.length - 1] * u, i = 1;
        while (i < v.cumul.length - 1 && v.cumul[i] < L) i++;
        var a = v.pts[i - 1], b = v.pts[i], seg = v.cumul[i] - v.cumul[i - 1] || 1, k = Math.max(0, Math.min(1, (L - v.cumul[i - 1]) / seg));
        // direction lissée sur quelques points, pour tourner en douceur
        var p = v.pts[Math.max(0, i - 3)], q = v.pts[Math.min(v.pts.length - 1, i + 2)];
        v.g.setAttribute("transform", "translate(" + (a[0] + (b[0] - a[0]) * k).toFixed(1) + " " + (a[1] + (b[1] - a[1]) * k).toFixed(1) + ")");
        if (q[0] !== p[0] || q[1] !== p[1]) v.corps.setAttribute("transform", "rotate(" + (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI).toFixed(1) + ")");
      }
      function a(t) {
        vehs.forEach(function (v) { poser(v, douce(Math.max(0, Math.min(1, (t - v.t0) / v.d)))); });
      }
      function jouer() {
        if (anim) cancelAnimationFrame(anim);
        joue = true;
        fig.classList.add("sc-en-cours");
        fig.classList.remove("sc-fini");
        if (reduit) { a(fin); fig.classList.remove("sc-en-cours"); fig.classList.add("sc-fini"); return; }
        var debut = null;
        function image(ts) {
          if (debut === null) debut = ts;
          var t = (ts - debut) / 1000;
          a(t);
          if (t < fin + 0.2) anim = requestAnimationFrame(image);
          else { anim = null; fig.classList.remove("sc-en-cours"); fig.classList.add("sc-fini"); }
        }
        anim = requestAnimationFrame(image);
      }
      var ctrl = { jouer: function () { jouer(); }, debut: function () { a(0); } };
      // schéma d'une question d'entraînement : il s'anime seulement quand le lecteur le demande, après la réponse
      if (fig.hasAttribute("data-apres")) return ctrl;
      var bouton = $("[data-jouer]", fig);
      if (bouton) {
        bouton.addEventListener("click", function () { a(0); jouer(); bouton.textContent = "↺ Rejouer"; });
      }
      if (situation) {
        var rep = $(".sit-rep", fig), verdict = $(".sit-verdict", fig), repondu = false;
        function reveler(choisi) {
          if (repondu) return;
          repondu = true;
          $all(".sit-choix", fig).forEach(function (b) {
            b.disabled = true;
            if (b.hasAttribute("data-bon")) b.classList.add("sit-bon");
            else if (b === choisi) b.classList.add("sit-faux");
          });
          if (choisi) verdict.textContent = choisi.hasAttribute("data-bon") ? "Bonne réponse !" : "Pas tout à fait.";
          verdict.className = "sit-verdict " + (choisi ? (choisi.hasAttribute("data-bon") ? "is-ok" : "is-error") : "");
          fig.classList.add("sc-montre-ordre");
          rep.open = true;
          if (!vehs.length) return;
          if (bouton) bouton.hidden = false;
          a(0);
          setTimeout(jouer, reduit ? 0 : 350);
        }
        $all(".sit-choix", fig).forEach(function (b) { b.addEventListener("click", function () { reveler(b); }); });
        rep.addEventListener("toggle", function () { if (rep.open && !repondu) reveler(null); });
        return ctrl;
      }
      if (bouton) bouton.hidden = false;
      // un schéma simple se joue tout seul la première fois qu'on le voit
      if (!reduit && "IntersectionObserver" in window) {
        var obs = new IntersectionObserver(function (entrees) {
          entrees.forEach(function (e) {
            if (e.isIntersecting && !joue) { obs.disconnect(); setTimeout(function () { jouer(); if (bouton) bouton.textContent = "↺ Rejouer"; }, 400); }
          });
        }, { threshold: 0.6 });
        obs.observe(fig);
      }
      return ctrl;
  }
  function initScenes() {
    $all("[data-scene]").forEach(function (fig) { if (!fig.hasAttribute("data-apres")) preparerScene(fig); });

    // distance d'arrêt : route sèche ou mouillée
    $all("[data-barres]").forEach(function (bloc) {
      bloc.addEventListener("click", function (ev) {
        var b = ev.target.closest("[data-route]");
        if (!b) return;
        bloc.classList.toggle("vd-est-mouille", b.getAttribute("data-route") === "mouille");
        $all("[data-route]", bloc).forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      });
    });
  }

  /* ---------- Cours complet : progression gardée sur cet appareil (leçons lues, meilleur score de chaque test) ---------- */
  var COURS_CLE = "creno-cours";
  function coursLire() {
    try { var o = JSON.parse(localStorage.getItem(COURS_CLE) || "{}"); return o && typeof o === "object" ? o : {}; }
    catch (e) { return {}; }
  }
  function coursNoter(quoi, cle, bonnes, total) {
    try {
      var o = coursLire();
      o[quoi] = o[quoi] || {};
      if (quoi === "lu") o.lu[cle] = 1;
      else {
        var avant = o.tests[cle];
        if (!avant || bonnes > avant[0]) o.tests[cle] = [bonnes, total];
      }
      localStorage.setItem(COURS_CLE, JSON.stringify(o));
    } catch (e) { /* stockage indisponible (navigation privée) : rien n'est gardé */ }
  }
  function initCours() {
    var lecon = $("[data-lecon]");
    if (lecon) coursNoter("lu", lecon.getAttribute("data-lecon"));
    var o = coursLire(), lu = o.lu || {}, tests = o.tests || {};
    $all("[data-lecon-lien]").forEach(function (a) {
      var m = $(".cours-lu", a);
      if (m && lu[a.getAttribute("data-lecon-lien")]) m.hidden = false;
    });
    var chaps = $all(".cours-chap");
    if (!chaps.length) return;
    var faits = 0, lus = 0, total = 0;
    chaps.forEach(function (c) {
      var slug = c.getAttribute("data-chap");
      var ls = $all("[data-lecon-liste]", c);
      var nbLus = ls.filter(function (li) { var ok = !!lu[li.getAttribute("data-lecon-liste")]; li.classList.toggle("lu", ok); return ok; }).length;
      lus += nbLus; total += ls.length;
      var t = tests[slug], etat = $("[data-etat]", c), bouts = [];
      if (nbLus) bouts.push(nbLus + " leçon" + (nbLus > 1 ? "s" : "") + " lue" + (nbLus > 1 ? "s" : "") + " sur " + ls.length);
      if (t) bouts.push("test : " + t[0] + "/" + t[1]);
      var reussi = t && t[0] >= Math.ceil(t[1] * 35 / 40);
      if (reussi) faits++;
      c.classList.toggle("cours-fait", !!reussi);
      if (etat) etat.textContent = bouts.length ? (reussi ? "✓ " : "") + bouts.join(" · ") : "";
    });
    var box = $("#cours-progres");
    if (box && (lus || faits)) {
      box.hidden = false;
      $("[data-progres-txt]", box).textContent = faits + " chapitre" + (faits > 1 ? "s" : "") + " réussi" + (faits > 1 ? "s" : "") + " sur " + chaps.length +
        " · " + lus + " leçon" + (lus > 1 ? "s" : "") + " lue" + (lus > 1 ? "s" : "") + " sur " + total;
      $(".cours-barre span", box).style.width = Math.round((lus / Math.max(1, total)) * 50 + (faits / chaps.length) * 50) + "%";
    }
  }

  function initQuiz() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-quiz]"), function (sec) {
      var dataEl = document.getElementById(sec.getAttribute("data-quiz"));
      if (!dataEl) return;
      var data;
      try { data = JSON.parse(dataEl.textContent); } catch (e) { return; }
      lancerQuiz(sec, data);
    });
  }
  function lancerQuiz(sec, data) {
      var form = sec.querySelector(".quiz-form");
      var res = sec.querySelector(".quiz-resultat");
      if (!form || !res) return;
      res.hidden = true;
      form.hidden = false;
      var qs = Array.prototype.slice.call(form.querySelectorAll(".quiz-q"));
      if (!qs.length) return;
      var actions = form.querySelector(".quiz-actions");
      var barre = document.createElement("div");
      barre.className = "quiz-barre";
      barre.setAttribute("aria-hidden", "true");
      barre.innerHTML = "<span></span>";
      form.insertBefore(barre, qs[0]);
      var alerte = document.createElement("p");
      alerte.className = "quiz-alerte";
      alerte.setAttribute("role", "alert");
      alerte.hidden = true;
      var nav = document.createElement("div");
      nav.className = "quiz-nav";
      var prec = document.createElement("button");
      prec.type = "button";
      prec.className = "btn btn-ghost";
      prec.textContent = "Question précédente";
      var suiv = document.createElement("button");
      suiv.type = "button";
      suiv.className = "btn btn-signal";
      nav.appendChild(prec);
      nav.appendChild(suiv);
      if (actions) { actions.hidden = true; form.insertBefore(alerte, actions); form.insertBefore(nav, actions); }
      else { form.appendChild(alerte); form.appendChild(nav); }
      var i = 0;

      function choisies(q) {
        return Array.prototype.filter.call(q.querySelectorAll("input"), function (x) { return x.checked; })
          .map(function (x) { return +x.value; });
      }
      function montrer(n, focus) {
        i = n;
        qs.forEach(function (q, k) { q.hidden = k !== n; });
        barre.firstChild.style.width = Math.round(n / qs.length * 100) + "%";
        prec.disabled = n === 0;
        suiv.textContent = n === qs.length - 1 ? "Voir mon résultat" : "Question suivante";
        alerte.hidden = true;
        if (focus) {
          var premier = qs[n].querySelector("input");
          sec.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
          if (premier) premier.focus({ preventScroll: true });
        }
      }
      function texteChoix(q, k) {
        var lab = q.querySelectorAll(".quiz-choix")[k];
        var spans = lab ? lab.querySelectorAll("span") : [];
        return spans.length ? spans[spans.length - 1].textContent : "";
      }
      function corriger() {
        var bonnes = 0;
        var erreurs = [];
        qs.forEach(function (q, k) {
          var attendu = (data.questions[k] || {}).bonnes || [];
          var donne = choisies(q);
          var juste = attendu.length === donne.length && attendu.every(function (a) { return donne.indexOf(a) >= 0; });
          if (juste) bonnes++;
          else erreurs.push({ k: k, q: q, attendu: attendu, donne: donne });
        });
        var total = qs.length;
        var seuil = data.seuil || Math.ceil(total * 35 / 40);
        var reussi = bonnes >= seuil;
        var chapitre = data.mode === "chapitre";
        if (chapitre && data.cle) coursNoter("tests", data.cle, bonnes, total);
        var html = '<div class="quiz-score ' + (reussi ? "reussi" : "rate") + '"><strong>' + bonnes + " / " + total + "</strong>"
          + "<p>" + (chapitre
            ? (reussi ? "Chapitre réussi : tu peux passer au suivant."
              : "Pas encore : il faut au moins " + seuil + " bonnes réponses. Relis les leçons de tes erreurs et recommence.")
            : (reussi ? "Réussi : le jour de l'examen, avec ce score, tu aurais ton code."
              : "Pas encore : il faut au moins " + seuil + " bonnes réponses. Relis les fiches de tes erreurs et recommence.")) + "</p></div>";
        if (erreurs.length) {
          html += "<h3>Tes " + erreurs.length + " erreur" + (erreurs.length > 1 ? "s" : "") + ", expliquées</h3><ul class=\"quiz-erreurs\">";
          erreurs.forEach(function (e) {
            var info = data.questions[e.k] || {};
            var titre = e.q.querySelector(".quiz-texte");
            html += "<li><strong>Question " + (e.k + 1) + " : " + esc(titre ? titre.textContent : "") + "</strong>"
              + "<p>Ta réponse : " + (e.donne.length ? e.donne.map(function (d) { return esc(texteChoix(e.q, d)); }).join(" ; ") : "aucune") + "</p>"
              + '<p class="bonne">Bonne réponse : ' + e.attendu.map(function (d) { return esc(texteChoix(e.q, d)); }).join(" ; ") + "</p>"
              + "<p>" + esc(info.explication || "") + "</p>"
              + (info.fiche ? '<p><a href="' + esc(info.fiche) + '">' + (chapitre ? "Revoir la leçon « " : "Revoir la fiche « ") + esc(info.fiche_titre || "") + " »</a></p>" : "")
              + "</li>";
          });
          html += "</ul>";
        }
        html += '<div class="quiz-nav"><button type="button" class="btn btn-signal" data-quiz-reprendre>' + (chapitre ? "Recommencer le test" : "Recommencer l\'examen") + "</button></div>";
        res.innerHTML = html;
        form.hidden = true;
        res.hidden = false;
        res.setAttribute("tabindex", "-1");
        res.focus();
        var rep = res.querySelector("[data-quiz-reprendre]");
        if (rep) rep.addEventListener("click", function () {
          form.reset();
          res.hidden = true;
          form.hidden = false;
          montrer(0, true);
        });
      }
      prec.addEventListener("click", function () { if (i > 0) montrer(i - 1, true); });
      suiv.addEventListener("click", function () {
        if (!choisies(qs[i]).length) {
          alerte.textContent = "Coche au moins une réponse.";
          alerte.hidden = false;
          return;
        }
        if (i < qs.length - 1) montrer(i + 1, true);
        else corriger();
      });
      form.onsubmit = function (e) { e.preventDefault(); };
      montrer(0, false);
  }

  /* ---------- Examens blancs : examen en vraies conditions, entraînement par thème, mes erreurs ---------- */
  // Questions gratuites : data/code/entrainement.json (généré par build_site.py) et l'examen n° 1 (#exb-reglages).
  // Examens payants (4 € une seule fois) : la fonction compte (action examens) vérifie le paiement et renvoie les questions
  // d'un examen (numero) ou de tous (tout: true) au compte qui a payé. Tout se corrige dans le navigateur : rien n'est envoyé.
  // Les questions ratées sont gardées sur l'appareil (localStorage « creno-erreurs ») ; réussie, une question sort de la liste.
  var ERREURS_CLE = "creno-erreurs";
  var EXB_SECONDES = 20, EXB_NB_EXAMEN = 40, EXB_NB_SERIE = 20, EXB_SEUIL = 35;
  function erreursLire() {
    try { var o = JSON.parse(localStorage.getItem(ERREURS_CLE) || "{}"); return o && typeof o === "object" ? o : {}; }
    catch (e) { return {}; }
  }
  function erreursNoter(id, juste) {
    if (!id) return;
    try {
      var o = erreursLire();
      if (juste) delete o[id]; else o[id] = Date.now();
      localStorage.setItem(ERREURS_CLE, JSON.stringify(o));
    } catch (e) { /* stockage indisponible (navigation privée) : la liste n'est pas gardée */ }
  }
  function melanger(t) {
    t = t.slice();
    for (var i = t.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), x = t[i]; t[i] = t[j]; t[j] = x; }
    return t;
  }
  // 40 questions sur tous les thèmes, à proportion du nombre de questions de chaque thème (au moins une par thème)
  function tirageExamen(pool, themes, nb) {
    var groupes = {}, total = 0;
    pool.forEach(function (q) { (groupes[q.theme] = groupes[q.theme] || []).push(q); });
    themes.forEach(function (t) { total += (groupes[t] || []).length; });
    if (!total) return melanger(pool).slice(0, nb);
    var parts = themes.map(function (t) {
      var n = (groupes[t] || []).length;
      return { t: t, n: n, k: n ? Math.max(1, Math.floor(nb * n / total)) : 0, reste: nb * n / total % 1 };
    });
    var somme = parts.reduce(function (s, p) { return s + p.k; }, 0);
    parts.slice().sort(function (a, b) { return b.reste - a.reste; }).forEach(function (p) {
      if (somme < nb && p.k < p.n) { p.k++; somme++; }
    });
    while (somme > nb) {
      var plus = parts.filter(function (p) { return p.k > 1; }).sort(function (a, b) { return b.k - a.k; })[0];
      if (!plus) break;
      plus.k--; somme--;
    }
    var choix = [];
    parts.forEach(function (p) { choix = choix.concat(melanger(groupes[p.t] || []).slice(0, p.k)); });
    return melanger(choix);
  }

  function initExamensBlancs() {
    var racine = $("#exb");
    if (!racine) return;
    var R = {}, titres = {};
    try { R = JSON.parse($("#exb-reglages").textContent); } catch (e) { return; }
    try { titres = JSON.parse($("#fiches-titres").textContent); } catch (e) { /* liens vers les leçons sans titre */ }
    var themes = R.themes || [];
    var jeu = $("#exb-jeu"), corps = $(".exb-jeu-corps", jeu), titreJeu = $("#exb-jeu-t");
    var etatEl = $("#examens-etat"), form = $("#examens-achat");
    var publiques = null, payantes = null, achete = false, chargement = null;
    var partie = null;  // la série en cours
    var suite = "code/examens-blancs/#examens-payants";

    function etat(ok, html) {
      etatEl.hidden = !html;
      etatEl.className = "form-status " + (ok ? "is-ok" : "is-error");
      etatEl.innerHTML = html || "";
    }
    function lienLecon(q) { return q.fiche ? link("code/fiches/" + q.fiche + "/") : ""; }
    function chargerPubliques() {
      if (publiques) return Promise.resolve(publiques);
      return fetch(R.entrainement).then(function (r) {
        if (!r.ok) throw new Error("Les questions n'ont pas pu être chargées. Vérifie ta connexion et réessaie.");
        return r.json();
      }).then(function (j) { publiques = j.questions || []; return publiques; });
    }
    function versQuestions(ex) {
      return (ex.questions || []).map(function (q, k) {
        return { id: "p" + ex.numero + "-" + (k + 1), src: ex.titre, q: q.q, choix: q.choix || [], bonnes: q.bonnes || [],
          explication: q.explication || "", fiche: q.fiche || "", img: q.img || "", theme: (R.theme_de || {})[q.fiche] || "" };
      });
    }
    function chargerPayantes() {
      if (!achete) return Promise.resolve([]);
      if (payantes) return Promise.resolve(payantes);
      return callFnCompte("compte", { action: "examens", tout: true }).then(function (j) {
        payantes = [];
        (j.tous || []).forEach(function (ex) { payantes = payantes.concat(versQuestions(ex)); });
        return payantes;
      });
    }
    function toutes() {
      if (!chargement) chargement = Promise.all([chargerPubliques(), chargerPayantes()]).then(function (r) {
        return r[0].concat(r[1]);
      });
      chargement.catch(function () { chargement = null; });
      return chargement;
    }
    function majComptes() {
      return toutes().then(function (pool) {
        themes.forEach(function (t) {
          var n = pool.filter(function (q) { return q.theme === t; }).length;
          $all("[data-exb-compte]").forEach(function (el) {
            if (el.getAttribute("data-exb-compte") === t) el.textContent = n + " question" + (n > 1 ? "s" : "");
          });
        });
        var note = $("#exb-themes-note");
        if (note && achete) note.textContent = pool.length + " questions en tout, avec celles de tes examens.";
      }).catch(function () { /* les compteurs gardent les questions gratuites */ });
    }
    function majErreurs() {
      var n = Object.keys(erreursLire()).length;
      var b = $("[data-exb-erreurs]");
      if (b) {
        b.disabled = !n;
        b.textContent = n ? "Refaire mes " + n + " erreur" + (n > 1 ? "s" : "") : "Pas encore d'erreur";
      }
      var m = $("[data-exb-nb-erreurs]");
      if (m) m.textContent = n ? n + " question" + (n > 1 ? "s" : "") + " à refaire" : "Refais ce que tu as raté";
    }
    function debloquer() {
      achete = true;
      chargement = null;
      $all(".exb-payant").forEach(function (li) {
        var e = $(".examen-etat", li);
        if (e) { e.textContent = "Débloqué"; e.classList.add("gratuit"); }
      });
      $all(".exb-payant [data-exb-examen]").forEach(function (b) {
        if (b.classList.contains("exb-num-btn")) b.textContent = "n° " + b.getAttribute("data-exb-examen");
        else { b.className = "btn btn-signal"; b.textContent = "Commencer"; }
      });
      var note = $("#exb-prix-note");
      if (note) note.hidden = true;
      $("#examens-offre").hidden = true;
      $("#exb-debloque").hidden = false;
      majComptes();
    }

    /* --- le lecteur : une question à la fois --- */
    function arreterChrono() { if (partie && partie.chrono) { clearInterval(partie.chrono); partie.chrono = null; } }
    function fermer() {
      arreterChrono();
      partie = null;
      jeu.hidden = true;
      corps.innerHTML = "";
    }
    function demarrer(questions, mode, titre, retour) {
      if (!questions.length) { etat(false, "Aucune question à proposer ici pour l'instant."); return; }
      etat(true, "");
      arreterChrono();
      partie = { qs: questions, mode: mode, i: 0, reponses: [], titre: titre, retour: retour || "#examen", chrono: null, valide: false };
      titreJeu.textContent = titre;
      jeu.hidden = false;
      if (mode === "examen") accueilExamen();
      else montrer();
      jeu.scrollIntoView({ block: "start" });
      titreJeu.focus({ preventScroll: true });
    }
    function accueilExamen() {
      corps.innerHTML = '<div class="exb-accueil"><p><strong>' + partie.qs.length + " questions</strong>, " + EXB_SECONDES +
        " secondes par question. Tu ne pourras pas revenir en arrière, et la correction s'affiche à la fin.</p>" +
        "<p>Mets-toi au calme, comme le jour de l'examen. Il faut au moins " + Math.ceil(partie.qs.length * EXB_SEUIL / 40) + " bonnes réponses.</p>" +
        '<button type="button" class="btn btn-signal" data-exb-go>Je suis prêt, on commence</button></div>';
      $("[data-exb-go]", corps).addEventListener("click", function () { montrer(); });
    }
    function htmlQuestion(q) {
      var media = "";
      if (q.scene) media = '<figure class="vis vis-scene exb-scene" data-scene data-apres><div class="sc-cadre">' + q.scene + "</div></figure>";
      else if (q.img) media = '<img class="pan-img exb-img" src="' + esc(link("assets/panneaux/" + q.img + ".svg")) +
        '" alt="Panneau de la question" width="120" height="120" decoding="async">';
      var choix = (q.choix || []).map(function (c, j) {
        return '<label class="quiz-choix" data-k="' + j + '"><input type="checkbox" value="' + j + '"><span class="quiz-lettre">' +
          "ABCD".charAt(j) + "</span><span>" + esc(c) + "</span></label>";
      }).join("");
      return media + '<p class="exb-texte" id="exb-q-texte">' + esc(q.q) + "</p>" +
        '<div class="exb-choix" role="group" aria-labelledby="exb-q-texte">' + choix + "</div>";
    }
    function montrer() {
      var p = partie, q = p.qs[p.i], examen = p.mode === "examen";
      p.valide = false;
      var bonnesSoFar = p.reponses.filter(function (r) { return r.juste; }).length;
      corps.innerHTML = '<div class="exb-haut"><p class="exb-num">Question ' + (p.i + 1) + " sur " + p.qs.length + "</p>" +
        (examen ? '<div class="exb-chrono" role="timer" aria-label="Temps restant"><span class="exb-chrono-barre"><span></span></span>' +
          '<span class="exb-chrono-s">' + EXB_SECONDES + " s</span></div>"
          : '<p class="exb-score">' + (p.i ? bonnesSoFar + " bonne" + (bonnesSoFar > 1 ? "s" : "") + " sur " + p.i : "") + "</p>") +
        '</div><div class="exb-barre" aria-hidden="true"><span style="width:' + Math.round(p.i / p.qs.length * 100) + '%"></span></div>' +
        '<div class="exb-q">' + htmlQuestion(q) + '<p class="quiz-alerte" role="alert" hidden></p><div class="exb-correction" hidden aria-live="polite"></div>' +
        '<div class="exb-actions"><button type="button" class="btn btn-signal" data-exb-valider>Valider</button></div></div>' +
        '<p class="visually-hidden" aria-live="assertive" data-exb-annonce></p>';
      var fig = $(".exb-scene", corps);
      p.scene = fig ? preparerScene(fig) : null;
      $("[data-exb-valider]", corps).addEventListener("click", function () { valider(false); });
      if (examen) lancerChrono();
      var premier = $(".exb-choix input", corps);
      if (premier && p.i > 0) premier.focus({ preventScroll: true });
    }
    function lancerChrono() {
      var p = partie, debut = Date.now(), annonce = false;
      var barre = $(".exb-chrono-barre span", corps), sec = $(".exb-chrono-s", corps), boite = $(".exb-chrono", corps);
      function tic() {
        var reste = Math.max(0, EXB_SECONDES - (Date.now() - debut) / 1000);
        barre.style.width = (reste / EXB_SECONDES * 100) + "%";
        sec.textContent = Math.ceil(reste) + " s";
        boite.classList.toggle("exb-presse", reste <= 5);
        if (reste <= 5 && !annonce) { annonce = true; var a = $("[data-exb-annonce]", corps); if (a) a.textContent = "Plus que 5 secondes."; }
        if (reste <= 0) valider(true);
      }
      tic();
      p.chrono = setInterval(tic, 200);
    }
    function choisies() {
      return $all(".exb-choix input", corps).filter(function (x) { return x.checked; }).map(function (x) { return +x.value; });
    }
    function estJuste(q, donne) {
      var attendu = q.bonnes || [];
      return attendu.length === donne.length && attendu.every(function (a) { return donne.indexOf(a) >= 0; });
    }
    function valider(tempsEcoule) {
      var p = partie;
      if (!p || p.valide) return;
      var q = p.qs[p.i], donne = choisies();
      if (!donne.length && !tempsEcoule) {
        var al = $(".quiz-alerte", corps);
        al.textContent = "Coche au moins une réponse.";
        al.hidden = false;
        return;
      }
      p.valide = true;
      arreterChrono();
      $(".quiz-alerte", corps).hidden = true;
      var juste = estJuste(q, donne);
      p.reponses.push({ q: q, donne: donne, juste: juste });
      erreursNoter(q.id, juste);
      majErreurs();
      if (p.mode === "examen") { suivante(); return; }
      // entraînement : la correction tout de suite
      $all(".exb-choix input", corps).forEach(function (x) { x.disabled = true; });
      $all(".exb-choix .quiz-choix", corps).forEach(function (lab) {
        var k = +lab.getAttribute("data-k"), bon = q.bonnes.indexOf(k) >= 0, pris = donne.indexOf(k) >= 0;
        if (bon) lab.classList.add(pris ? "exb-bon" : "exb-manque");
        else if (pris) lab.classList.add("exb-faux");
      });
      var c = $(".exb-correction", corps), lien = lienLecon(q);
      c.innerHTML = '<p class="exb-verdict ' + (juste ? "is-ok" : "is-error") + '">' + (juste ? "✓ Bonne réponse !" : "✗ Pas tout à fait.") + "</p>" +
        (juste ? "" : '<p class="bonne">Bonne réponse : ' + q.bonnes.map(function (k) { return esc(q.choix[k]); }).join(" ; ") + "</p>") +
        "<p>" + esc(q.explication) + "</p>" +
        (lien ? '<p><a href="' + esc(lien) + '" target="_blank" rel="noopener">Revoir la leçon « ' + esc(titres[q.fiche] || "") + " »</a></p>" : "");
      c.hidden = false;
      var fig = $(".exb-scene", corps);
      if (fig) fig.classList.add("sc-montre-ordre");
      if (p.scene) { p.scene.debut(); setTimeout(p.scene.jouer, SCENE_REDUIT ? 0 : 300); }
      var b = $("[data-exb-valider]", corps);
      b.textContent = p.i < p.qs.length - 1 ? "Question suivante" : "Voir mon résultat";
      b.removeAttribute("data-exb-valider");
      b.addEventListener("click", suivante);
      b.focus({ preventScroll: true });
    }
    function suivante() {
      var p = partie;
      if (!p) return;
      if (p.i < p.qs.length - 1) { p.i++; montrer(); if (p.mode !== "examen") jeu.scrollIntoView({ block: "start" }); }
      else resultat();
    }
    function resultat() {
      var p = partie, examen = p.mode === "examen", total = p.qs.length;
      var bonnes = p.reponses.filter(function (r) { return r.juste; }).length;
      var seuil = Math.ceil(total * EXB_SEUIL / 40), reussi = bonnes >= seuil;
      var erreurs = p.reponses.filter(function (r) { return !r.juste; });
      var html = '<div class="quiz-score ' + (reussi ? "reussi" : "rate") + '"><strong>' + bonnes + " / " + total + "</strong><p>" +
        (examen ? (reussi ? "Réussi : le jour de l'examen, avec ce score, tu aurais ton code."
          : "Pas encore : il faut au moins " + seuil + " bonnes réponses. Entraîne-toi sur tes erreurs et recommence.")
          : (reussi ? "Très bien : ce thème est solide." : "Continue : refais tes erreurs, puis une nouvelle série.")) + "</p></div>";
      if (erreurs.length) {
        var parTheme = {};
        erreurs.forEach(function (r) { if (r.q.theme) parTheme[r.q.theme] = (parTheme[r.q.theme] || 0) + 1; });
        var aRevoir = Object.keys(parTheme).sort(function (a, b) { return parTheme[b] - parTheme[a]; });
        if (examen && aRevoir.length) {
          html += '<div class="exb-revoir"><p><strong>Les thèmes à revoir :</strong></p><ul>' + aRevoir.map(function (t) {
            return '<li><button type="button" class="exb-lien" data-exb-theme="' + esc(t) + '">' + esc(t) + "</button> · " +
              parTheme[t] + " erreur" + (parTheme[t] > 1 ? "s" : "") + "</li>";
          }).join("") + "</ul></div>";
        }
        html += "<h3>Tes " + erreurs.length + " erreur" + (erreurs.length > 1 ? "s" : "") + ", expliquées</h3><ul class=\"quiz-erreurs\">";
        erreurs.forEach(function (r) {
          var q = r.q, lien = lienLecon(q);
          html += "<li><strong>Question " + (p.qs.indexOf(q) + 1) + " : " + esc(q.q) + "</strong>" +
            "<p>Ta réponse : " + (r.donne.length ? r.donne.map(function (k) { return esc(q.choix[k]); }).join(" ; ") : "aucune (temps écoulé)") + "</p>" +
            '<p class="bonne">Bonne réponse : ' + q.bonnes.map(function (k) { return esc(q.choix[k]); }).join(" ; ") + "</p>" +
            "<p>" + esc(q.explication) + "</p>" +
            (lien ? '<p><a href="' + esc(lien) + '">Revoir la leçon « ' + esc(titres[q.fiche] || "") + " »</a></p>" : "") + "</li>";
        });
        html += "</ul>";
      }
      html += '<div class="quiz-nav">' + (erreurs.length ? '<button type="button" class="btn btn-signal" data-exb-refaire>Refaire ces ' + erreurs.length +
        " erreur" + (erreurs.length > 1 ? "s" : "") + "</button>" : "") +
        '<a class="btn btn-ghost" href="' + esc(p.retour) + '" data-exb-retour>' + (examen ? "Passer un autre examen" : "Choisir un autre thème") + "</a></div>";
      corps.innerHTML = html;
      var refaire = $("[data-exb-refaire]", corps);
      if (refaire) refaire.addEventListener("click", function () {
        demarrer(melanger(erreurs.map(function (r) { return r.q; })), "entrainement", "Mes erreurs", "#erreurs");
      });
      $("[data-exb-retour]", corps).addEventListener("click", function () { fermer(); });
      titreJeu.textContent = p.titre + " · résultat";
      jeu.scrollIntoView({ block: "start" });
      titreJeu.focus({ preventScroll: true });
      partie = null;
    }

    /* --- les boutons de la page --- */
    function attente(b, txt) { b.disabled = true; var avant = b.textContent; b.textContent = txt; return function () { b.disabled = false; b.textContent = avant; }; }
    racine.addEventListener("click", function (ev) {
      var t = ev.target.closest ? ev.target.closest("[data-exb-examen],[data-exb-theme],[data-exb-erreurs],[data-exb-quitter]") : null;
      if (!t) return;
      if (t.hasAttribute("data-exb-quitter")) {
        if (partie && partie.mode === "examen" && partie.reponses.length && !confirmerQuitter()) return;
        var ret = partie ? partie.retour : "#examen";
        fermer();
        var cible = $(ret);
        if (cible) cible.scrollIntoView({ block: "start" });
        return;
      }
      if (t.hasAttribute("data-exb-examen")) {
        var num = t.getAttribute("data-exb-examen");
        if (num === "1") { demarrer((R.examen1 || []).map(function (q) { return Object.assign({ theme: (R.theme_de || {})[q.fiche] || "" }, q); }), "examen", "Examen blanc n° 1", "#examen"); return; }
        if (!achete) { $("#examens-payants").scrollIntoView({ block: "start" }); return; }
        var fin = attente(t, "Ouverture…");
        if (num === "hasard") {
          toutes().then(function (pool) { fin(); demarrer(tirageExamen(pool, themes, EXB_NB_EXAMEN), "examen", "Examen au hasard", "#examen"); })
            .catch(function (e) { fin(); etat(false, esc(e.message)); });
          return;
        }
        callFnCompte("compte", { action: "examens", numero: +num }).then(function (j) {
          fin();
          var ex = j.examen || {};
          ex.numero = ex.numero || +num;
          demarrer(versQuestions(ex), "examen", ex.titre || "Examen blanc", "#examen");
        }).catch(function (e) {
          fin();
          if (e.status === 401) { location.href = lienCompte(suite); return; }
          etat(false, esc(e.message));
        });
        return;
      }
      if (t.hasAttribute("data-exb-theme")) {
        var theme = t.getAttribute("data-exb-theme");
        var fin2 = attente(t, "Chargement…");
        toutes().then(function (pool) {
          fin2();
          var qs = pool.filter(function (q) { return q.theme === theme; });
          demarrer(melanger(qs).slice(0, EXB_NB_SERIE), "entrainement", theme, "#themes");
        }).catch(function (e) { fin2(); etat(false, esc(e.message)); });
        return;
      }
      if (t.hasAttribute("data-exb-erreurs")) {
        var ids = erreursLire();
        var fin3 = attente(t, "Chargement…");
        toutes().then(function (pool) {
          fin3();
          var qs = pool.filter(function (q) { return ids[q.id]; });
          if (!qs.length) { etat(false, achete ? "Tes erreurs ne sont plus dans les questions actuelles." : "Tes erreurs viennent des examens payants : connecte-toi avec ton compte pour les refaire."); majErreurs(); return; }
          demarrer(melanger(qs).slice(0, EXB_NB_EXAMEN), "entrainement", "Mes erreurs", "#erreurs");
        }).catch(function (e) { fin3(); etat(false, esc(e.message)); });
      }
    });
    function confirmerQuitter() {
      // pas de boîte de dialogue du navigateur : le bouton demande une 2e touche pour confirmer
      var b = $("[data-exb-quitter]", jeu);
      if (b.getAttribute("data-confirmer") === "1") { b.removeAttribute("data-confirmer"); b.textContent = "Quitter"; return true; }
      b.setAttribute("data-confirmer", "1");
      b.textContent = "Quitter l'examen ? Touche encore";
      setTimeout(function () { b.removeAttribute("data-confirmer"); b.textContent = "Quitter"; }, 4000);
      return false;
    }
    // clavier, comme sur la tablette de l'examen : A B C D cochent, Entrée valide
    document.addEventListener("keydown", function (ev) {
      if (!partie || jeu.hidden || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      var cible = ev.target, tag = (cible.tagName || "").toLowerCase();
      if (tag === "textarea" || (tag === "input" && cible.type !== "checkbox")) return;
      var k = "abcd".indexOf((ev.key || "").toLowerCase());
      if (k >= 0 && !partie.valide) {
        var inp = $all(".exb-choix input", corps)[k];
        if (inp && !inp.disabled) { inp.checked = !inp.checked; ev.preventDefault(); }
        return;
      }
      if (ev.key === "Enter" && tag !== "button" && tag !== "a") {
        var b = $(".exb-actions .btn", corps);
        if (b) { ev.preventDefault(); b.click(); }
      }
    });

    /* --- l'achat (4 € une seule fois, relié au compte) --- */
    majErreurs();
    var sid = queryParam("examens");
    if (auth.session() || sid) {
      var corpsAppel = { action: "examens" };
      if (sid) corpsAppel.session_id = sid;
      callFnCompte("compte", corpsAppel).then(function (j) {
        if (sid) {
          if (history.replaceState) history.replaceState(null, "", location.pathname + "#examens-payants");
          $("#mes-examens-merci").hidden = !j.achete;
          $("#examens-payants").scrollIntoView({ block: "start" });
        }
        if (j.achete) debloquer();
      }).catch(function (e) {
        if (!sid) return;
        $("#examens-payants").scrollIntoView({ block: "start" });
        if (e.status === 401) {
          etat(false, 'Connecte-toi avec le compte qui a payé : tes examens se débloqueront tout seuls. <a href="' +
            esc(lienCompte(suite)) + '">Me connecter</a>');
        } else etat(false, esc(e.message));
      });
    }
    if (!form) return;
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var st = $(".form-status", form);
      var btn = $("button[type=submit]", form);
      var lien = CONFIG.lienExamensCode;
      if (!lien) { setStatus(st, false, "Le paiement ouvre très bientôt."); return; }
      if (!form.renonce.checked) { setStatus(st, false, "Coche la case pour accéder aux examens juste après le paiement."); return; }
      var s = auth.session();
      if (!s) { location.href = lienCompte(suite); return; }
      btn.disabled = true;
      st.textContent = "Un instant…";
      st.className = "form-status";
      callFnCompte("compte", { action: "examens" }).then(function (j) {
        btn.disabled = false;
        if (j.achete) { st.textContent = ""; debloquer(); return; }
        location.href = lien + (lien.indexOf("?") === -1 ? "?" : "&") + "client_reference_id=examens-" + s.user.id +
          "&prefilled_email=" + encodeURIComponent(s.user.email);
      }).catch(function (e) {
        btn.disabled = false;
        if (e.status === 401) { location.href = lienCompte(suite); return; }
        setStatus(st, false, e.message);
      });
    });
  }

  /* ---------- Parcours d'entraînement autour des centres d'examen (Pack candidat libre) ---------- */
  // La fonction compte (action parcours) renvoie la liste des centres, puis le plan et les étapes d'un centre,
  // seulement pour un compte qui a acheté le pack. Le plan est dessiné en SVG (pas de carte externe ni de bibliothèque).
  var PARCOURS_TYPES = {
    giratoire: ["G", "Giratoire"], feux: ["F", "Feux"], stop: ["S", "Stop"], cedez: ["C", "Cédez-le-passage"],
    priorite: ["!", "Priorité à droite à vérifier"], insertion: ["V", "Insertion sur voie rapide"], sortie: ["V", "Sortie de voie rapide"],
    vitesse: ["", "Limitation de vitesse"], interdit: ["X", "Sens interdit possible"],
    pietons: ["", "Passage piéton"], ralentisseur: ["", "Ralentisseur"], prioritaire: ["", "Tu es prioritaire"], pn: ["P", "Passage à niveau"], tram: ["T", "Tramway"]
  };
  // Vrais panneaux du code de la route sur la carte (dessins de Wikimedia Commons déjà sur le site, CC BY-SA, crédits sous la carte).
  // Ils montrent la règle à appliquer à cet endroit, pas forcément un panneau posé (une priorité à droite n'a souvent aucun panneau).
  var PARCOURS_PANNEAUX = { giratoire: "AB25", feux: "A17", stop: "AB4", cedez: "AB3a", priorite: "AB1",
    insertion: "C107", sortie: "C107", pn: "A7", tram: "A9b", interdit: "B1",
    pietons: "C20a", ralentisseur: "A2b", prioritaire: "AB2" };
  function panneauParcours(t, taille) {
    var code = PARCOURS_PANNEAUX[t];
    return code ? '<img class="pc-panneau" src="' + esc(ROOT + "assets/panneaux/" + code + ".svg") + '" alt="" width="' + taille + '" height="' + taille + '" decoding="async">' : "";
  }
  // Tous les panneaux du secteur (data.zone écrit par le robot) : code court -> type
  var PARCOURS_ZONE = { S: "stop", C: "cedez", F: "feux", G: "giratoire", P: "pn", T: "tram", "!": "priorite" };
  // Ce qu'il faut faire à chaque endroit (textes Créno, d'après le code de la route)
  var PARCOURS_CONSEILS = {
    stop: "Arrête-toi complètement à la ligne, roues immobiles, même si personne ne vient. Regarde à gauche, à droite, encore à gauche, puis repars quand c'est libre.",
    priorite: "Aucun stop ni cédez-le-passage connu ici : la priorité à droite s'applique sans doute. Ralentis en arrivant, regarde à droite et laisse passer ceux qui viennent de ta droite. Vérifie sur place qu'il n'y a pas de panneau.",
    cedez: "Ralentis et prépare-toi à t'arrêter : laisse passer les véhicules de la route que tu rejoins. Si c'est libre, tu peux passer sans t'arrêter.",
    feux: "Anticipe en arrivant : au feu orange, arrête-toi, sauf si tu es trop près pour freiner sans danger. Au rouge, arrêt avant la ligne.",
    giratoire: "Ralentis, laisse passer ceux qui tournent déjà dans le giratoire (sauf panneau contraire), choisis ta voie, puis mets ton clignotant à droite juste avant ta sortie.",
    insertion: "Sur la voie d'insertion, mets ton clignotant à gauche et prends de la vitesse pour rouler comme les autres. Laisse passer ceux qui sont déjà sur la voie et glisse-toi dans un espace libre.",
    sortie: "Mets ton clignotant à droite assez tôt, prends la voie de sortie, puis ralentis sur la bretelle, pas avant.",
    pn: "Ralentis et regarde. Ne t'engage jamais si les feux rouges clignotent ou si les barrières bougent, et ne t'arrête jamais sur les voies.",
    interdit: "La carte de l'IGN et OpenStreetMap ne sont pas d'accord ici. Si tu vois le panneau sens interdit, ne prends pas la rue : fais le tour et rejoins le parcours plus loin.",
    pietons: "Ralentis en arrivant et regarde les deux trottoirs. Laisse passer le piéton qui traverse ou qui montre qu'il veut traverser.",
    ralentisseur: "Freine avant, pas dessus : 30 km/h au maximum sur un dos-d'âne. Regarde ton rétroviseur avant de freiner.",
    prioritaire: "La rue que tu croises a un stop ou un cédez-le-passage : tu passes en premier. Lève quand même le pied et regarde, l'autre peut ne pas t'avoir vu.",
    tram: "Laisse passer le tramway. Regarde des deux côtés avant de traverser les voies, et ne t'arrête jamais dessus."
  };
  // ---- Voix du guidage (synthèse vocale du navigateur, sans bibliothèque), partagée par l'aperçu et les parcours.
  // iPhone / iPad : la 1re phrase doit partir pendant le toucher (sinon Safari la bloque sans rien dire) ; certaines voix
  // « fantaisie » d'Apple (Eddy, Flo, Grand-mère…) sont proposées mais restent parfois muettes : on prend la voix française
  // par défaut de l'appareil. « playback » fait passer la voix malgré le mode silencieux (Safari 17 et plus).
  var VOIX_FANTAISIE = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|eddy|flo|grand|reed|rocko|sandy|shelley|jacques)\b/i;
  var voixEtat = { debloque: 0, gardees: [] };
  function voixDispo() { return "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function"; }
  function voixFr() {
    var vs = [];
    try { vs = window.speechSynthesis.getVoices() || []; } catch (err) { return null; }
    var fr = vs.filter(function (v) { return /^fr([-_]|$)/i.test(v.lang || "") && !VOIX_FANTAISIE.test(v.name || ""); });
    var france = fr.filter(function (v) { return /^fr[-_]FR$/i.test(v.lang); });
    return fr.filter(function (v) { return v.default; })[0] || france.filter(function (v) { return v.localService; })[0] ||
      france[0] || null;  // aucune : la langue fr-FR suffit, l'appareil choisit
  }
  // à appeler au début de chaque toucher qui peut faire parler (Écouter, Voix, Lancer, Suivant, Suivre ma position)
  function voixDebloquer() {
    if (!voixDispo()) return;
    var sy = window.speechSynthesis;
    try {
      if (navigator.audioSession && navigator.audioSession.type !== "playback") navigator.audioSession.type = "playback";
    } catch (err) { /* pas d'audioSession : tant pis */ }
    try { if (sy.paused) sy.resume(); } catch (err) { /* rien */ }
    if (voixEtat.debloque) return;
    voixEtat.debloque = Date.now();
    try { var u = new SpeechSynthesisUtterance(" "); u.volume = 0; u.lang = "fr-FR"; sy.speak(u); voixEtat.gardees.push(u); } catch (err) { /* rien */ }
  }
  // dit txt ; attendre = après la phrase en cours (sinon on la coupe) ; souci(code) si la voix ne part pas
  function voixDire(txt, attendre, souci) {
    if (!txt || !voixDispo()) return;
    var sy = window.speechSynthesis, u;
    try {
      if (navigator.audioSession && navigator.audioSession.type !== "playback") navigator.audioSession.type = "playback";
    } catch (err) { /* rien */ }
    try { u = new SpeechSynthesisUtterance(txt); } catch (err) { if (souci) souci("aucune"); return; }
    u.lang = "fr-FR";
    u.volume = 1;
    var v = voixEtat.sansVoix ? null : voixFr();
    if (v) u.voice = v;
    var parti = false;
    // la voix choisie ne marche pas sur cet appareil : on réessaie une fois avec la voix par défaut (langue fr-FR seule)
    function sansVoix() {
      if (!v || voixEtat.sansVoix) return false;
      voixEtat.sansVoix = true;
      voixDire(txt, true, souci);
      return true;
    }
    u.onstart = u.onend = function () { parti = true; };
    u.onerror = function (ev) {
      var e = (ev && ev.error) || "";
      parti = true;  // coupée par la phrase suivante (« interrupted ») : pas un souci
      if (e === "interrupted" || e === "canceled") return;
      if (/unavailable|synthesis-failed/.test(e) && sansVoix()) return;
      if (souci) souci(e || "erreur");
    };
    voixEtat.gardees.push(u);  // gardée en mémoire : certains navigateurs coupent une phrase « oubliée »
    if (voixEtat.gardees.length > 4) voixEtat.gardees.shift();
    try { if (sy.paused) sy.resume(); } catch (err) { /* rien */ }
    // juste après le déblocage (même toucher) : on met la phrase à la suite, sans rien couper
    var memeToucher = Date.now() - voixEtat.debloque < 600;
    try {
      if (!attendre && !memeToucher && (sy.speaking || sy.pending)) {
        sy.cancel();  // pas de cancel() collé à speak() : Safari perdait la phrase
        setTimeout(function () { try { sy.speak(u); } catch (err) { /* rien */ } }, 150);
      } else sy.speak(u);
    } catch (err) { if (souci) souci("erreur"); return; }
    setTimeout(function () {
      if (!parti && !sy.speaking && !sy.pending && !sansVoix() && souci) souci("silence");
    }, 3000);
  }
  // Sur iPhone et iPad, le mode silencieux coupe la voix dans Safari (pas dans Chrome) : trouvé le 29 décembre 2026 avec William.
  // La phrase est « dite » sans aucun son ni erreur : impossible à détecter, d'où l'astuce affichée avant même qu'on cherche.
  var APPAREIL_APPLE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var ASTUCE_SON = "Pas de voix ? Enlève le mode silencieux : sur iPhone et iPad, il coupe la voix dans Safari. Sur iPad, touche la " +
    "cloche barrée dans le centre de contrôle ; sur iPhone, utilise le bouton sur le côté. Puis monte le son.";
  var VOIX_AIDE = "La voix ne démarre pas. Sur iPhone ou iPad, enlève d'abord le mode silencieux (il coupe la voix dans Safari) et " +
    "monte le son, puis réessaie. Toujours rien : Réglages > Accessibilité > Contenu énoncé > Voix > Français, et choisis une voix.";
  function etiquetteVoix(b, on) {
    if (!b) return;
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.textContent = on ? "Voix activée" : "Écouter";
  }
  if (voixDispo()) { try { window.speechSynthesis.getVoices(); } catch (err) { /* charge la liste des voix */ } }

  var PARCOURS_DIRE = { stop: "Stop. Arrêt complet.", priorite: "Priorité à droite probable. Regarde à droite.", cedez: "Cédez-le-passage.",
    feux: "Feux tricolores.", pn: "Passage à niveau.", tram: "Voies de tramway. Laisse passer le tram." };
  // annonce des panneaux et carrefours du parcours : « Attention, stop dans 100 mètres. Arrêt complet. »
  var PARCOURS_NOMS = { stop: "stop", priorite: "priorité à droite probable", cedez: "cédez-le-passage", feux: "feux tricolores",
    pn: "passage à niveau", tram: "voies de tramway", interdit: "sens interdit possible" };
  var PARCOURS_CONSIGNES = { stop: "Arrêt complet.", priorite: "Regarde à droite.", tram: "Laisse passer le tram.",
    interdit: "Ne prends pas la rue si tu vois le panneau. Suis les panneaux." };
  function arrondiParcours(m) { return m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50; }
  function phraseParcours(e, dist) {
    if (e.t === "depart") return e.txt;
    if (PARCOURS_NOMS[e.t]) {
      return ("Attention, " + PARCOURS_NOMS[e.t] + (dist >= 30 ? " dans " + arrondiParcours(dist) + " mètres. " : ". ") + (PARCOURS_CONSIGNES[e.t] || "")).trim();
    }
    var quoi = PARCOURS_DIRE[e.t] || e.txt || "";
    return dist >= 30 ? "Dans " + arrondiParcours(dist) + " mètres. " + quoi : quoi;
  }
  var PIEGES_POIDS = { pn: 6, tram: 5, insertion: 5, stop: 4, priorite: 3, sortie: 3, cedez: 2, giratoire: 2, feux: 1 };
  function llParcours(o, x, y) {
    return [o[0] - y / 110540, o[1] + x / (Math.cos(o[0] * Math.PI / 180) * 111320)];
  }
  function xyParcours(o, lat, lon) {
    return [(lon - o[1]) * Math.cos(o[0] * Math.PI / 180) * 111320, (o[0] - lat) * 110540];
  }
  function lienStreetView(o, x, y) {
    var p = llParcours(o, x, y);
    return "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=" + p[0].toFixed(6) + "," + p[1].toFixed(6);
  }
  // Les pièges du secteur : endroits délicats de tous les parcours, sans doublon, les plus délicats d'abord (8 au plus)
  function piegesParcours(ps) {
    var tous = [];
    ps.forEach(function (p, i) {
      (p.points || []).concat((p.etapes || []).filter(function (e) { return e.t === "giratoire"; })).forEach(function (e) {
        if (!PIEGES_POIDS[e.t]) return;
        var deja = tous.filter(function (q) { return q.t === e.t && Math.abs(q.x - e.x) + Math.abs(q.y - e.y) < 50; })[0];
        if (deja) { if (deja.parcours.indexOf(i) < 0) deja.parcours.push(i); return; }
        tous.push({ t: e.t, x: e.x, y: e.y, txt: e.txt, parcours: [i] });
      });
    });
    tous.forEach(function (q) { q.score = PIEGES_POIDS[q.t] + 0.8 * (q.parcours.length - 1); });
    tous.sort(function (a, b) { return b.score - a.score || a.x - b.x || a.y - b.y; });
    var choisis = [], parType = {};
    tous.forEach(function (q) {
      if (choisis.length >= 8 || (parType[q.t] || 0) >= 3) return;  // 3 au plus du même type, pour varier
      parType[q.t] = (parType[q.t] || 0) + 1;
      choisis.push(q);
    });
    choisis.forEach(function (q, i) { q.num = i + 1; });
    return choisis;
  }
  function conseilHtml(o, t, x, y, txt) {
    var nom = (PARCOURS_TYPES[t] || [, ""])[1];
    return '<div class="pc-bulle">' + panneauParcours(t, 28) + "<strong>" + esc(nom) + "</strong>" +
      (txt && t === "giratoire" ? "<p>" + esc(txt) + "</p>" : "") +
      (PARCOURS_CONSEILS[t] ? "<p>" + esc(PARCOURS_CONSEILS[t]) + "</p>" : "") +
      (o ? '<a href="' + esc(lienStreetView(o, x, y)) + '" target="_blank" rel="noopener">Voir l\'endroit dans Street View</a>' : "") + "</div>";
  }
  // ---- Parcours créés par l'élève : il touche la carte, l'itinéraire passe par les vraies rues (service de calcul
  // d'itinéraire de la Géoplateforme, IGN, BD TOPO, gratuit et sans clé), part du centre et y revient. Gardés sur l'appareil.
  var PERSO_CLE = "creno-parcours-perso", PERSO_MAX_POINTS = 8;
  function persoLire() { try { return JSON.parse(localStorage.getItem(PERSO_CLE) || "{}") || {}; } catch (e) { return {}; } }
  function persoEcrire(t) { try { localStorage.setItem(PERSO_CLE, JSON.stringify(t)); majMesListes(); return true; } catch (e) { return false; } }
  // L'IGN écrit « R DES VIGNES » : on affiche (et la voix dit) « rue des Vignes »
  var VOIES = { R: "rue", RUE: "rue", AV: "avenue", AVENUE: "avenue", BD: "boulevard", BOULEVARD: "boulevard", RTE: "route", ROUTE: "route", CHE: "chemin", CHEM: "chemin",
    CHEMIN: "chemin", IMP: "impasse", IMPASSE: "impasse", PL: "place", PLACE: "place", ALL: "allée", ALLEE: "allée", SQ: "square", QU: "quai", QUAI: "quai", CRS: "cours",
    RPT: "rond-point", PONT: "pont", SEN: "sente", SENTE: "sente", VC: "voie communale", CR: "chemin rural", PASS: "passage", FG: "faubourg", ROC: "rocade", ZA: "zone d'activité" };
  function joliNomRue(n) {
    n = n.trim();
    if (!n || /[a-zà-ÿ]/.test(n) || /^[A-Z]{1,2}\s?\d/.test(n)) return n;
    return n.split(/\s+/).map(function (m, i, l) {
      if (i === 0 && l.length > 1 && VOIES[m]) return VOIES[m];
      if (i > 0 && /^(DE|DU|DES|LA|LE|LES|ET|A|AU|AUX|EN|SUR|SOUS)$/.test(m)) return m.toLowerCase();
      return m.toLowerCase().replace(/(^|[-'’])([a-zà-ÿ])/g, function (x, a, b) { return a + b.toUpperCase(); }).replace(/^([DL])(['’])/, function (x, a, b) { return a.toLowerCase() + b; });
    }).join(" ");
  }
  function nomRue(a) { return joliNomRue(nomRueBrut(a)); }
  function nomRueBrut(a) {
    var n = a && a.name;
    if (typeof n === "string") return n.trim();
    if (n && typeof n === "object") {
      var cles = Object.keys(n).sort(function (x, y) { return (/nom/i.test(y) ? 1 : 0) - (/nom/i.test(x) ? 1 : 0); });
      for (var i = 0; i < cles.length; i++) if (typeof n[cles[i]] === "string" && n[cles[i]].trim()) return n[cles[i]].trim();
    }
    return "";
  }
  function phraseVirage(ins, rue, sortieNum) {
    var type = (ins && ins.type) || "", mod = (ins && ins.modifier) || "";
    var sur = rue ? " sur " + rue : "";
    if (/roundabout|rotary/.test(type) && !/exit/.test(type))
      return { t: "giratoire", txt: "Au giratoire, prends la " + (sortieNum ? (sortieNum === 1 ? "1re" : sortieNum + "e") + " sortie" : "sortie") + (rue ? " vers " + rue : "") + "." };
    if (mod === "uturn") return { t: "droit", txt: "Demi-tour" + sur + " : seulement là où c'est permis et sans danger." };
    if (/left/.test(mod)) return { t: "gauche", txt: (/slight/.test(mod) ? "Prends légèrement à gauche" : "Tourne à gauche") + sur + "." };
    if (/right/.test(mod)) return { t: "droite", txt: (/slight/.test(mod) ? "Prends légèrement à droite" : "Tourne à droite") + sur + "." };
    return { t: "droit", txt: "Continue tout droit" + sur + "." };
  }
  function nomPerso(resume, cap) {
    var dirs = ["au nord", "au nord-est", "à l'est", "au sud-est", "au sud", "au sud-ouest", "à l'ouest", "au nord-ouest"];
    var traits = [];
    if ((resume.giratoire || 0) >= 2) traits.push([1.5 * resume.giratoire, "giratoires"]);
    if ((resume.feux || 0) >= 2) traits.push([resume.feux, "feux"]);
    if ((resume.priorite || 0) >= 2) traits.push([1.2 * resume.priorite, "priorités à droite"]);
    var sc = (resume.stop || 0) + (resume.cedez || 0);
    if (sc >= 2) traits.push([1.2 * sc, (resume.stop || 0) >= (resume.cedez || 0) ? "stops" : "cédez-le-passage"]);
    traits.sort(function (a, b) { return b[0] - a[0]; });
    return dirs[Math.floor(((cap + 22.5) % 360) / 45)] + ", " + (traits.slice(0, 2).map(function (t) { return t[1]; }).join(" et ") || "rues calmes");
  }
  // Demande l'itinéraire à la Géoplateforme et le met au format des parcours de Créno
  // opts (parcours autour de chez toi) : { depart, arrivee : textes ; sansAutoroute }. Beaucoup de points : plusieurs demandes à la suite.
  function demanderBoucle(lls, opts) {
    var lonlat = function (p) { return p[1].toFixed(6) + "," + p[0].toFixed(6); };
    var PAQUET = 9, morceaux = [];
    for (var i = 0; i < lls.length - 1; i += PAQUET) morceaux.push(lls.slice(i, i + PAQUET + 1));
    var tout = null;
    return morceaux.reduce(function (suite, m) {
      return suite.then(function () {
        var url = "https://data.geopf.fr/navigation/itineraire?resource=bdtopo-osrm&profile=car&optimization=fastest" +
          "&start=" + lonlat(m[0]) + "&end=" + lonlat(m[m.length - 1]) +
          (m.length > 2 ? "&intermediates=" + encodeURIComponent(m.slice(1, -1).map(lonlat).join("|")) : "") +
          "&getSteps=true&geometryFormat=geojson&distanceUnit=meter&timeUnit=second&waysAttributes=name" +
          (opts.sansAutoroute ? "&constraints=" + encodeURIComponent('{"constraintType":"banned","key":"wayType","operator":"=","value":"autoroute"}') : "");
        return fetch(url).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            if (!r.ok || j.status === "ERROR" || !j.geometry) throw new Error(opts.erreur || (j && j.message) || "Le calcul d'itinéraire n'a pas répondu. Réessaie dans un moment.");
            if (!tout) { tout = j; return; }
            tout.geometry.coordinates = tout.geometry.coordinates.concat(j.geometry.coordinates || []);
            tout.portions = (tout.portions || []).concat(j.portions || []);
            tout.distance = +tout.distance + +j.distance;
            tout.duration = +tout.duration + +j.duration;
          });
        }, function () { throw new Error("Pas de connexion au calcul d'itinéraire. Vérifie ton réseau et réessaie."); });
      });
    }, Promise.resolve()).then(function () { return tout; });
  }
  // demi-tour sur un point de passage (l'IGN ne l'annonce pas) : la portion suivante repart d'où l'on vient
  function demiTourEntre(o, avant, apres) {
    var pts = function (por) {
      var l = [];
      ((por || {}).steps || []).forEach(function (st) {
        (((st.geometry || {}).coordinates) || []).forEach(function (c) {
          var q = xyParcours(o, c[1], c[0]), f = l[l.length - 1];
          if (!f || Math.hypot(f[0] - q[0], f[1] - q[1]) > 1) l.push(q);
        });
      });
      return l;
    };
    var a = pts(avant), b = pts(apres);
    if (a.length < 2 || b.length < 2) return false;
    var cap = function (p, q) { return (Math.atan2(q[0] - p[0], -(q[1] - p[1])) * 180 / Math.PI + 360) % 360; };
    return ecartCap(cap(a[a.length - 2], a[a.length - 1]), cap(b[0], b[1])) > 150;
  }
  function calculerPerso(d, pointsXY, opts) {
    opts = opts || {};
    var txtDepart = opts.depart || "Départ du centre d'examen", txtArrivee = opts.arrivee || "Arrivée au centre d'examen.";
    var o = origineParcours(d), dep = (d.carte || {}).depart;
    if (!o || !dep) return Promise.reject(new Error("Ce centre n'a pas encore de point de départ sur la carte."));
    var s0 = llParcours(o, dep[0], dep[1]);
    var pts = pointsXY.map(function (q) { return llParcours(o, q[0], q[1]); });
    return demanderBoucle([s0].concat(pts, [s0]), opts).then(function (j) {
      // tracé en mètres autour de l'origine du centre
      var coords = (j.geometry.coordinates || []).map(function (c) { return xyParcours(o, c[1], c[0]); });
      var trace = [], x0 = null, y0 = null, dstr = "";
      coords.forEach(function (c) {
        var x = Math.round(c[0]), y = Math.round(c[1]);
        if (x0 === null) dstr = "M" + x + " " + y;
        else if (x !== x0 || y !== y0) dstr += "l" + (x - x0) + " " + (y - y0);
        else return;
        x0 = x; y0 = y; trace.push([x, y]);
      });
      // étapes : une par instruction ; les arrivées aux points de l'élève ne sont pas annoncées
      var etapes = [], dist = 0, nbPortions = (j.portions || []).length, demiTours = [], finsPortions = [];
      (j.portions || []).forEach(function (por, ip) {
        if (ip > 0 && demiTourEntre(o, j.portions[ip - 1], por)) {
          var dt = pointsXY[ip - 1] || [0, 0];
          demiTours.push(ip);
          etapes.push({ t: "droit", txt: "Ici, le parcours repart dans l'autre sens : fais demi-tour plus loin, seulement là où c'est permis et sans danger.",
            d: Math.round(dist), x: Math.round(dt[0]), y: Math.round(dt[1]) });
        }
        (por.steps || []).forEach(function (st) {
          var g = ((st.geometry || {}).coordinates || [])[0], ins = st.instruction || {}, rue = nomRue(st.attributes);
          var xy = g ? xyParcours(o, g[1], g[0]) : [0, 0];
          var e = null;
          if (ins.type === "depart" && ip === 0) e = { t: "depart", txt: txtDepart + (rue ? ", par " + rue : "") + "." };
          else if (ins.type === "arrive" && ip === nbPortions - 1) e = { t: "arrivee", txt: txtArrivee };
          else if (ins.type && !/^(depart|arrive)$/.test(ins.type) && !/exit (roundabout|rotary)/.test(ins.type) && !(ins.type === "new name" && /straight/.test(ins.modifier || "")))
            e = phraseVirage(ins, rue, ins.exit);
          if (e) { e.d = Math.round(dist); e.x = Math.round(xy[0]); e.y = Math.round(xy[1]); etapes.push(e); }
          dist += +st.distance || 0;
        });
        finsPortions.push(dist);
      });
      var total = +j.distance || dist;
      if (!etapes.length || etapes[etapes.length - 1].t !== "arrivee") {
        etapes.push({ t: "arrivee", txt: txtArrivee, d: Math.round(total), x: dep[0], y: dep[1] });
      }
      // stops, feux, cédez, priorités, passages à niveau du secteur qui sont SUR le parcours (à moins de 10 m du tracé)
      var cum = [0];
      for (var i = 1; i < trace.length; i++) cum.push(cum[i - 1] + Math.hypot(trace[i][0] - trace[i - 1][0], trace[i][1] - trace[i - 1][1]));
      var k = cum[cum.length - 1] ? total / cum[cum.length - 1] : 1;
      var points = [];
      (d.zone || []).forEach(function (z) {
        var t = PARCOURS_ZONE[z[2]];
        if (!t || t === "giratoire") return;
        var mieux = { dist: Infinity, s: 0 };
        for (var i = 1; i < trace.length; i++) {
          var a = trace[i - 1], b = trace[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
          var u = l2 ? Math.max(0, Math.min(1, ((z[0] - a[0]) * dx + (z[1] - a[1]) * dy) / l2)) : 0;
          var dd = Math.hypot(a[0] + u * dx - z[0], a[1] + u * dy - z[1]);
          if (dd < mieux.dist) mieux = { dist: dd, s: (cum[i - 1] + u * (cum[i] - cum[i - 1])) * k };
        }
        if (mieux.dist <= 10) points.push({ t: t, d: Math.round(mieux.s), x: z[0], y: z[1], txt: PARCOURS_DIRE[t] || (PARCOURS_TYPES[t] || [, ""])[1] });
      });
      var resume = {};
      points.concat(etapes.filter(function (e) { return e.t === "giratoire"; })).forEach(function (e) { resume[e.t] = (resume[e.t] || 0) + 1; });
      var mx = 0, my = 0;
      trace.forEach(function (p) { mx += p[0]; my += p[1]; });
      var cap = (Math.atan2(mx / (trace.length || 1) - dep[0], -(my / (trace.length || 1) - dep[1])) * 180 / Math.PI + 360) % 360;
      return { km: Math.round(total / 100) / 10, min: Math.max(1, Math.round((+j.duration || 0) / 60)), d: dstr, etapes: etapes, points: points,
        resume: resume, titre: nomPerso(resume, cap), duree: +j.duration || 0, demiTours: demiTours, portions: finsPortions, cap: Math.round(cap) };
    });
  }
  var PARCOURS_RESUME = [["giratoire", "giratoire", "giratoires"], ["feux", "feu", "feux"], ["stop", "stop", "stops"],
    ["interdit", "sens interdit possible", "sens interdits possibles"], ["cedez", "cédez-le-passage", "cédez-le-passage"], ["priorite", "priorité à droite à vérifier", "priorités à droite à vérifier"],
    ["insertion", "insertion sur voie rapide", "insertions sur voie rapide"], ["pn", "passage à niveau", "passages à niveau"],
    ["prioritaire", "carrefour où tu es prioritaire", "carrefours où tu es prioritaire"], ["pietons", "passage piéton", "passages piétons"], ["ralentisseur", "ralentisseur", "ralentisseurs"]];
  // ---- Tracer son parcours rue par rue. Plan des rues calculé par le robot (graphe_rues de parcours_calcul.py) :
  // carrefours [x, y] et tronçons (rue entre deux carrefours). Un « arc » est un tronçon pris dans un sens :
  // arc 2i = de a vers b, arc 2i + 1 = de b vers a. Jamais de demi-tour, sauf au bout d'une impasse.
  function planRues(r) {
    var N = r.noeuds || [], T = r.troncons || [], nb = N.length;
    var sortants = [], troncsDuNoeud = [], geo = [], cumul = [];
    for (var i = 0; i < nb; i++) { sortants.push([]); troncsDuNoeud.push([]); }
    T.forEach(function (t, i) {
      var pts = [N[t[0]].slice()], x = N[t[0]][0], y = N[t[0]][1], p = t[2] || [];
      for (var k = 0; k + 1 < p.length; k += 2) { x += p[k]; y += p[k + 1]; pts.push([x, y]); }
      pts.push(N[t[1]].slice());
      var c = [0];
      for (var j = 1; j < pts.length; j++) c.push(c[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
      geo.push(pts);
      cumul.push(c);
      if (t[4] >= 0) sortants[t[0]].push(2 * i);
      if (t[5] >= 0) sortants[t[1]].push(2 * i + 1);
      troncsDuNoeud[t[0]].push(i);
      if (t[1] !== t[0]) troncsDuNoeud[t[1]].push(i);
    });
    function tr(e) { return T[e >> 1]; }
    function de(e) { return e & 1 ? tr(e)[1] : tr(e)[0]; }
    function vers(e) { return e & 1 ? tr(e)[0] : tr(e)[1]; }
    function temps(e) { return e & 1 ? tr(e)[5] : tr(e)[4]; }
    function longueur(e) { return tr(e)[3]; }
    function nom(e) { return (r.noms || [])[tr(e)[6]] || ""; }
    function drap(e) { return tr(e)[7] || 0; }
    function rond(e) { return !!(drap(e) & 1); }
    function rapide(e) { return !!(drap(e) & 4); }
    function rang(e) { return drap(e) >> 3; }
    function pts(e) { var p = geo[e >> 1]; return e & 1 ? p.slice().reverse() : p; }
    function cap(a, b) { return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI + 360) % 360; }
    // direction au début et à la fin d'un arc (sur les 25 premiers / derniers mètres)
    function capDebut(e) {
      var p = pts(e), a = p[0], b = p[1];
      for (var k = 1; k < p.length; k++) { b = p[k]; if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 25) break; }
      return cap(a, b);
    }
    function capFin(e) {
      var p = pts(e), b = p[p.length - 1], a = p[p.length - 2];
      for (var k = p.length - 2; k >= 0; k--) { a = p[k]; if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 25) break; }
      return cap(a, b);
    }
    function virage(ep, e) { return ((capDebut(e) - capFin(ep) + 540) % 360) - 180; }  // > 0 : à droite
    function sorties(n) { return sortants[n] || []; }
    // les rues qu'on peut prendre en arrivant par l'arc ep (sans demi-tour ; au bout d'une impasse, le demi-tour),
    // seulement celles d'où l'on peut encore revenir au centre (une rue qui sort du plan des rues n'est pas proposée)
    function options(ep) {
      var toutes = ep == null ? sorties(depart) : sorties(vers(ep));
      var l = toutes.filter(function (e) { return e !== (ep == null ? -1 : ep ^ 1) && retour[vers(e)] < Infinity; });
      if (!l.length && ep != null && toutes.indexOf(ep ^ 1) >= 0) l = [ep ^ 1];
      return l;
    }

    // index spatial des carrefours et des morceaux de rue (pour le toucher et les panneaux du secteur)
    var CN = 40, cellN = {}, CS = 60, cellS = {};
    N.forEach(function (p, i) { var k = Math.floor(p[0] / CN) + "," + Math.floor(p[1] / CN); (cellN[k] = cellN[k] || []).push(i); });
    geo.forEach(function (p, i) {
      for (var j = 1; j < p.length; j++) {
        var x0 = Math.floor(Math.min(p[j - 1][0], p[j][0]) / CS), x1 = Math.floor(Math.max(p[j - 1][0], p[j][0]) / CS);
        var y0 = Math.floor(Math.min(p[j - 1][1], p[j][1]) / CS), y1 = Math.floor(Math.max(p[j - 1][1], p[j][1]) / CS);
        for (var cx = x0; cx <= x1; cx++) for (var cy = y0; cy <= y1; cy++) { var k = cx + "," + cy; (cellS[k] = cellS[k] || []).push(i * 4096 + j); }
      }
    });
    function noeudProche(x, y, rayon) {
      var mieux = null, dm = rayon, cx = Math.floor(x / CN), cy = Math.floor(y / CN), pas = Math.ceil(rayon / CN);
      for (var a = cx - pas; a <= cx + pas; a++) for (var b = cy - pas; b <= cy + pas; b++) {
        (cellN[a + "," + b] || []).forEach(function (n) { var d = Math.hypot(N[n][0] - x, N[n][1] - y); if (d <= dm) { dm = d; mieux = n; } });
      }
      return mieux;
    }
    // le tronçon le plus proche d'un point : { i, s (mètres depuis a), dist }
    function troncProche(x, y, rayon) {
      var mieux = null, cx = Math.floor(x / CS), cy = Math.floor(y / CS), pas = Math.ceil(rayon / CS), vus = {};
      for (var a = cx - pas; a <= cx + pas; a++) for (var b = cy - pas; b <= cy + pas; b++) {
        (cellS[a + "," + b] || []).forEach(function (v) {
          if (vus[v]) return;
          vus[v] = 1;
          var i = Math.floor(v / 4096), j = v % 4096, p = geo[i], A = p[j - 1], B = p[j];
          var dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy;
          var u = l2 ? Math.max(0, Math.min(1, ((x - A[0]) * dx + (y - A[1]) * dy) / l2)) : 0;
          var d = Math.hypot(A[0] + u * dx - x, A[1] + u * dy - y);
          if (d <= rayon && (!mieux || d < mieux.dist)) mieux = { i: i, dist: d, s: cumul[i][j - 1] + u * (cumul[i][j] - cumul[i][j - 1]) };
        });
      }
      return mieux;
    }

    // panneaux du secteur rattachés aux carrefours (feux, stop, priorité…) ou le long des tronçons
    var auNoeud = {}, leLong = {};
    (r.zone || []).forEach(function (z) {
      var t = PARCOURS_ZONE[z[2]];
      if (!t || t === "giratoire") return;  // les giratoires viennent des tronçons eux-mêmes
      var n = noeudProche(z[0], z[1], 12);
      if (n !== null) { (auNoeud[n] = auNoeud[n] || []).push({ t: t, x: z[0], y: z[1] }); return; }
      var q = troncProche(z[0], z[1], 12);
      if (!q) return;
      var L = T[q.i][3];
      // un stop ou un cédez-le-passage hors du carrefour est pour le sens qui arrive au carrefour le plus proche
      var arcs = t === "stop" || t === "cedez" ? [2 * q.i + (q.s > L / 2 ? 0 : 1)] : [2 * q.i, 2 * q.i + 1];
      arcs.forEach(function (e) { (leLong[e] = leLong[e] || []).push({ t: t, s: e & 1 ? L - q.s : q.s, x: z[0], y: z[1] }); });
    });
    // ce qu'on rencontre en prenant l'arc e après ep (s = mètres depuis le début de e)
    function evenements(ep, e) {
      var ev = [], a = N[de(e)], b = N[vers(e)];
      if (rond(e) && !(ep != null && rond(ep))) ev.push({ t: "giratoire", s: 0, x: a[0], y: a[1] });
      if (rapide(e) && !(ep != null && rapide(ep))) ev.push({ t: "insertion", s: 0, x: a[0], y: a[1] });
      (leLong[e] || []).forEach(function (z) { ev.push({ t: z.t, s: z.s, x: z.x, y: z.y }); });
      var zs = auNoeud[vers(e)];
      if (zs) {
        var rangs = troncsDuNoeud[vers(e)].map(function (i) { return (T[i][7] || 0) >> 3; });
        var rmin = Math.min.apply(null, rangs), rmax = Math.max.apply(null, rangs);
        zs.forEach(function (z) {
          // au carrefour, le stop et le cédez-le-passage sont pour la rue la moins importante
          if ((z.t === "stop" || z.t === "cedez") && rmax > rmin && rang(e) > rmin) return;
          ev.push({ t: z.t, s: longueur(e), x: z.x, y: z.y });
        });
      }
      return ev;
    }

    // temps pour rentrer au centre depuis chaque carrefour (sens uniques respectés)
    var depart = r.depart || 0, retour = new Float64Array(nb).fill(Infinity), entrants = [];
    for (i = 0; i < nb; i++) entrants.push([]);
    for (var e = 0; e < 2 * T.length; e++) if (temps(e) >= 0) entrants[vers(e)].push(e);
    (function () {
      var tas = [[0, depart]];
      retour[depart] = 0;
      while (tas.length) {
        var it = tasSortir(tas);
        if (it[0] > retour[it[1]]) continue;
        entrants[it[1]].forEach(function (e) {
          var t = it[0] + temps(e), u = de(e);
          if (t < retour[u]) { retour[u] = t; tasMettre(tas, [t, u]); }
        });
      }
    })();
    // plus court chemin (en temps) sans demi-tour : depuis l'arc ep (ou depuis le centre si ep est null)
    // jusqu'au premier arc qui vérifie cible(e) ; renvoie la liste des arcs, ou null
    function chemin(ep, cible) {
      var dist = new Float64Array(2 * T.length).fill(Infinity), prec = new Int32Array(2 * T.length).fill(-1), tas = [];
      options(ep).forEach(function (e) {
        if (temps(e) < dist[e]) { dist[e] = temps(e); tasMettre(tas, [dist[e], e]); }
      });
      while (tas.length) {
        var it = tasSortir(tas), d = it[0], e = it[1];
        if (d > dist[e]) continue;
        if (cible(e)) { var l = []; for (var x = e; x >= 0; x = prec[x]) l.unshift(x); return l; }
        options(e).forEach(function (f) {
          var nd = d + temps(f);
          if (nd < dist[f]) { dist[f] = nd; prec[f] = e; tasMettre(tas, [nd, f]); }
        });
      }
      return null;
    }
    return { N: N, depart: depart, de: de, vers: vers, temps: temps, longueur: longueur, nom: nom, rond: rond, rapide: rapide,
      pts: pts, capDebut: capDebut, virage: virage, sorties: sorties, options: options, evenements: evenements, retour: retour,
      chemin: chemin, noeudProche: noeudProche, troncProche: troncProche, tronc: function (e) { return e >> 1; } };
  }
  // petit tas binaire (file de priorité) pour les plus courts chemins
  function tasMettre(t, v) {
    t.push(v);
    for (var i = t.length - 1; i > 0;) { var p = (i - 1) >> 1; if (t[p][0] <= t[i][0]) break; var x = t[p]; t[p] = t[i]; t[i] = x; i = p; }
  }
  function tasSortir(t) {
    var haut = t[0], bas = t.pop();
    if (t.length) {
      t[0] = bas;
      for (var i = 0; ;) {
        var g = 2 * i + 1, d = g + 1, m = i;
        if (g < t.length && t[g][0] < t[m][0]) m = g;
        if (d < t.length && t[d][0] < t[m][0]) m = d;
        if (m === i) break;
        var x = t[m]; t[m] = t[i]; t[i] = x; i = m;
      }
    }
    return haut;
  }
  function ordinalSortie(n) { return n === 1 ? "1re" : n + "e"; }
  // un parcours tracé (liste d'arcs, du centre au centre) au format des parcours de Créno
  function parcoursTrace(plan, chem, o) {
    var dep = plan.N[plan.depart], dstr = "M" + dep[0] + " " + dep[1], px = dep[0], py = dep[1];
    var etapes = [], points = [], dist = 0, temps = 0, sx = 0, sy = 0, np = 0;
    chem.forEach(function (e, k) {
      var ep = k ? chem[k - 1] : null, n = plan.N[plan.de(e)];
      if (ep === null) etapes.push({ t: "depart", txt: "Départ du centre d'examen" + (plan.nom(e) ? ", par " + plan.nom(e) : "") + ".", d: 0, x: n[0], y: n[1] });
      else if (plan.rond(e) && !plan.rond(ep)) {
        // giratoire : on compte les sorties jusqu'à la nôtre
        var sortie = 0, rue = "";
        for (var j = k; j < chem.length && plan.rond(chem[j]); j++) {
          if (plan.sorties(plan.vers(chem[j])).some(function (f) { return !plan.rond(f); })) sortie++;
          if (j + 1 < chem.length && !plan.rond(chem[j + 1])) { rue = plan.nom(chem[j + 1]); break; }
        }
        etapes.push({ t: "giratoire", txt: "Au giratoire, prends la " + (sortie ? ordinalSortie(sortie) + " sortie" : "sortie") + (rue ? " vers " + rue : "") + ".",
          d: Math.round(dist), x: n[0], y: n[1] });
      } else if (!plan.rond(ep)) {
        var autres = plan.options(ep), v = plan.virage(ep, e), rue2 = plan.nom(e), sur = rue2 ? " sur " + rue2 : "";
        var fourche = autres.some(function (f) { return f !== e && Math.abs(plan.virage(ep, f)) < 40; });
        var txt = null, t = "droit";
        if (autres.length > 1 || autres[0] === (ep ^ 1)) {
          if (autres[0] === (ep ^ 1) && autres.length === 1) txt = "Au bout de l'impasse, fais demi-tour.";
          else if (v >= 60) { t = "droite"; txt = "Tourne à droite" + sur + "."; }
          else if (v <= -60) { t = "gauche"; txt = "Tourne à gauche" + sur + "."; }
          else if (v >= 25) { t = "droite"; txt = "Prends légèrement à droite" + sur + "."; }
          else if (v <= -25) { t = "gauche"; txt = "Prends légèrement à gauche" + sur + "."; }
          else if (fourche || (rue2 && rue2 !== plan.nom(ep))) txt = "Continue tout droit" + sur + ".";
        }
        if (txt) etapes.push({ t: t, txt: txt, d: Math.round(dist), x: n[0], y: n[1] });
      }
      plan.evenements(ep, e).forEach(function (z) {
        if (z.t === "giratoire") return;  // déjà dans les étapes
        points.push({ t: z.t, d: Math.round(dist + z.s), x: z.x, y: z.y, txt: PARCOURS_DIRE[z.t] || (PARCOURS_TYPES[z.t] || [, ""])[1] });
      });
      plan.pts(e).slice(1).forEach(function (q) {
        var x = Math.round(q[0]), y = Math.round(q[1]);
        if (x !== px || y !== py) { dstr += "l" + (x - px) + " " + (y - py); px = x; py = y; sx += x; sy += y; np++; }
      });
      dist += plan.longueur(e);
      temps += plan.temps(e);
    });
    etapes.push({ t: "arrivee", txt: "Arrivée au centre d'examen.", d: Math.round(dist), x: dep[0], y: dep[1] });
    var resume = {};
    points.concat(etapes.filter(function (e) { return e.t === "giratoire"; })).forEach(function (e) { resume[e.t] = (resume[e.t] || 0) + 1; });
    var capMoyen = (Math.atan2(sx / (np || 1) - dep[0], -(sy / (np || 1) - dep[1])) * 180 / Math.PI + 360) % 360;
    return { km: Math.round(dist / 100) / 10, min: Math.max(1, Math.round(temps / 60)), d: dstr, etapes: etapes, points: points,
      resume: resume, titre: nomPerso(resume, capMoyen), rueParRue: true };
  }
  // les carrefours du parcours tracé (pour le garder et le partager) : [x, y] de chaque fin de rue
  function traceVersPoints(plan, chem) { return chem.map(function (e) { var n = plan.N[plan.vers(e)]; return [Math.round(n[0]), Math.round(n[1])]; }); }
  function pointsVersTrace(plan, pts) {
    var chem = [];
    for (var k = 0; k < pts.length; k++) {
      var n = plan.noeudProche(pts[k][0], pts[k][1], 25);
      if (n === null) return null;
      var bout = chem.length ? chem[chem.length - 1] : null;
      if (bout !== null && plan.vers(bout) === n) continue;
      var morceau = plan.chemin(bout, function (e) { return plan.vers(e) === n; });
      if (!morceau || morceau.length > 40) return null;
      chem = chem.concat(morceau);
    }
    return chem.length && plan.vers(chem[chem.length - 1]) === plan.depart ? chem : null;
  }
  // lien partagé : carrefours en mètres, écarts depuis le précédent, en base 36 (« a.-b_c.d »)
  function coderTrace(pts) {
    var px = 0, py = 0;
    return pts.map(function (p) { var s = (p[0] - px).toString(36) + "." + (p[1] - py).toString(36); px = p[0]; py = p[1]; return s; }).join("_");
  }
  function decoderTrace(s) {
    var px = 0, py = 0, out = [];
    (s || "").split("_").forEach(function (m) {
      var q = m.split(".");
      if (q.length !== 2) return;
      var dx = parseInt(q[0], 36), dy = parseInt(q[1], 36);
      if (!isFinite(dx) || !isFinite(dy)) return;
      px += dx; py += dy;
      out.push([px, py]);
    });
    return out.slice(0, 600);
  }
  // « Aide-moi » : pour chaque rue qu'on peut prendre, ce qu'on y trouve (en la suivant sur 400 m) et un conseil
  var AIDE_POIDS = { giratoire: 3, priorite: 2.5, stop: 2, insertion: 2, cedez: 1.5, feux: 1.5, pn: 1, tram: 1 };
  function conseilsTrace(plan, chem) {
    var ep = chem.length ? chem[chem.length - 1] : null, n0 = ep === null ? plan.depart : plan.vers(ep);
    var dejaTroncs = {}, dejaTypes = {}, fait = 0;
    chem.forEach(function (e, k) {
      dejaTroncs[plan.tronc(e)] = 1;
      fait += plan.temps(e);
      plan.evenements(k ? chem[k - 1] : null, e).forEach(function (z) { dejaTypes[z.t] = (dejaTypes[z.t] || 0) + 1; });
    });
    fait /= 60;
    var retour0 = plan.retour[n0] / 60;
    var DIRS = ["vers le nord", "vers le nord-est", "vers l'est", "vers le sud-est", "vers le sud", "vers le sud-ouest", "vers l'ouest", "vers le nord-ouest"];
    var liste = plan.options(ep).map(function (e) {
      // la rue choisie, puis tout droit (même nom de rue de préférence) jusqu'à 400 m
      var prec = ep, f = e, long = 0, types = {}, garde = 0;
      while (f !== null && long < 400 && garde++ < 15) {
        plan.evenements(prec, f).forEach(function (z) { types[z.t] = (types[z.t] || 0) + 1; });
        long += plan.longueur(f);
        if (plan.rond(f)) break;
        var suite = plan.options(f).filter(function (g) { return g !== (f ^ 1) && Math.abs(plan.virage(f, g)) < 35; });
        var meme = suite.filter(function (g) { return plan.nom(g) && plan.nom(g) === plan.nom(f); });
        suite = (meme.length ? meme : suite).sort(function (a, b) { return Math.abs(plan.virage(f, a)) - Math.abs(plan.virage(f, b)); });
        prec = f;
        f = suite.length ? suite[0] : null;
      }
      var score = 0, tags = [];
      Object.keys(types).forEach(function (t) { score += (AIDE_POIDS[t] || 0) * (dejaTypes[t] ? 0.4 : 1); });
      var deja = !!dejaTroncs[plan.tronc(e)], impasse = ep !== null && e === (ep ^ 1) ||
        plan.options(e).length === 1 && plan.options(e)[0] === (e ^ 1);
      if (deja) { score -= 4; tags.push("déjà prise"); }
      if (impasse) { score -= 3; tags.push(e === (ep ^ 1) ? "demi-tour" : "impasse"); }
      var r1 = plan.retour[plan.vers(e)] / 60, ecart = r1 - retour0;
      if (fait < 12) score += Math.max(-1, Math.min(1, ecart));
      else if (fait >= 20) score -= 2 * ecart;
      if (fait + plan.temps(e) / 60 + r1 > 33) score -= 3;
      if (types.insertion && dejaTypes.insertion) score -= 1;
      if (ecart <= -0.5) tags.push("te rapproche du centre");
      else if (ecart >= 0.5) tags.push("t'éloigne du centre");
      var dir;
      if (ep === null) dir = DIRS[Math.floor(((plan.capDebut(e) + 22.5) % 360) / 45)];
      else if (e === (ep ^ 1)) dir = "demi-tour";
      else {
        var v = plan.virage(ep, e);
        dir = v >= 60 ? "à droite" : v <= -60 ? "à gauche" : v >= 25 ? "légèrement à droite" : v <= -25 ? "légèrement à gauche" : "tout droit";
        if (plan.rond(e) && !plan.rond(ep)) dir = "dans le giratoire";
      }
      var contenu = PARCOURS_RESUME.filter(function (r) { return types[r[0]]; }).map(function (r) {
        return types[r[0]] + " " + (types[r[0]] > 1 ? r[2] : r[1]);
      });
      return { e: e, score: score, dir: dir, rue: plan.nom(e), contenu: contenu, tags: tags };
    });
    var meilleur = null;
    liste.forEach(function (c) { if (!meilleur || c.score > meilleur.score) meilleur = c; });
    if (meilleur && liste.length > 1) meilleur.conseille = true;
    var conseil;
    if (!chem.length) conseil = "Commence par t'éloigner un peu du centre, puis reviens par d'autres rues.";
    else if (n0 === plan.depart) conseil = "Tu es revenu au centre. Touche « Terminer », ou continue.";
    else if (fait >= 20) conseil = "Ça fait déjà " + Math.round(fait) + " min : rapproche-toi du centre (environ " + Math.max(1, Math.round(retour0)) +
      " min pour rentrer), ou touche « Ramène-moi au centre ».";
    else conseil = "Cherche des giratoires, des stops et des priorités à droite que tu n'as pas encore faits : ce sont eux qui comptent à l'examen.";
    return { liste: liste, conseil: conseil, fait: fait, retour: retour0 };
  }
  // Recherche d'un centre d'examen (section des parcours) : ville, commune, département (nom ou numéro) ou code postal.
  // La liste des centres est écrite dans la page (#parcours-centres) : rien à télécharger, rien n'est envoyé.
  function depDuCodePostal(cp) {
    if (/^97\d/.test(cp)) return cp.slice(0, 3);
    if (/^20\d/.test(cp)) return cp.charAt(2) <= "1" ? "2A" : "2B";
    return cp.slice(0, 2);
  }
  function rechercheCentres(sec, quandChoisi) {
    var input = $("#parcours-recherche", sec), list = $("#parcours-resultats", sec), msg = $("#parcours-recherche-msg", sec);
    var brut = $("#parcours-centres", sec);
    var donnees = { centres: [], deps: {} };
    try { donnees = JSON.parse(brut.textContent); } catch (e) { /* liste absente : la recherche reste vide */ }
    var deps = donnees.deps || {};
    var centres = (donnees.centres || []).map(function (c) {
      var vrai = c.r || c.d;
      return {
        c: c, vrai: vrai,
        k: norm(c.v + " " + (c.c || "")), dn: norm(deps[c.d] || ""), l: norm(c.l || ""),
        nom: c.v, sous: (deps[vrai] || "") + " (" + vrai + ")" + (c.r ? " · pour les candidats du " + c.d : "")
      };
    });
    var resultats = [], actif = -1;

    function motDebut(champ, t) { return (" " + champ).indexOf(" " + t) !== -1; }
    function noteMot(x, t) {
      var d = x.c.d.toLowerCase();
      if (/^\d+$/.test(t)) {
        if (t.length === 5) return x.c.p === t ? 9 : (x.c.d === depDuCodePostal(t) ? 6 : 0);
        if (t.length >= 3) {
          if (deps[t]) return d === t ? 6 : 0;                       // 971, 974…
          return x.c.p && x.c.p.indexOf(t) === 0 ? 7 : (x.c.d === depDuCodePostal(t) ? 5 : 0);
        }
        if (t === "20") return d === "2a" || d === "2b" ? 5 : 0;
        if (t.length === 2) return d === t ? 6 : 0;
        return d.indexOf(t) === 0 ? 1 : 0;                           // un seul chiffre : « 9 » -> 91, 92…
      }
      if (t === "2a" || t === "2b") return d === t ? 6 : 0;
      if (x.k.indexOf(t) === 0) return 6;
      if (motDebut(x.k, t)) return 4;
      if (motDebut(x.dn, t)) return 3;
      if (t.length >= 3 && x.k.indexOf(t) !== -1) return 2;
      if (t.length >= 3 && motDebut(x.l, t)) return 1;
      return 0;
    }
    function chercher(q) {
      var mots = norm(q).split(" ").filter(Boolean);
      if (!mots.length) return [];
      var meilleurs = {};
      centres.forEach(function (x) {
        var total = 0;
        for (var i = 0; i < mots.length; i++) {
          var n = noteMot(x, mots[i]);
          if (!n) return;
          total += n;
        }
        if (x.c.r) total -= 0.1;                                     // centre situé dans un autre département (Paris) : ceux du département d'abord
        var avant = meilleurs[x.c.i];
        if (!avant || total > avant.score) meilleurs[x.c.i] = { x: x, score: total };
      });
      var liste = Object.keys(meilleurs).map(function (k) { return meilleurs[k]; });
      var haut = liste.reduce(function (m, r) { return Math.max(m, r.score); }, 0);
      // « paris » ne doit pas sortir Givors (« rue de la Commune de Paris ») au milieu des centres des Parisiens
      return liste.filter(function (r) { return r.score >= haut / 2; }).sort(function (a, b) {
        return b.score - a.score || (b.x.c.n ? 1 : 0) - (a.x.c.n ? 1 : 0) ||
          a.x.vrai.localeCompare(b.x.vrai) || a.x.nom.localeCompare(b.x.nom, "fr");
      }).slice(0, 40).map(function (r) { return r.x; });
    }
    function fermer() {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      actif = -1;
    }
    function activer(i) {
      var items = $all("[role=option]", list);
      items.forEach(function (el, j) { el.setAttribute("aria-selected", j === i ? "true" : "false"); });
      actif = i;
      if (items[i]) {
        input.setAttribute("aria-activedescendant", items[i].id);
        var el = items[i], haut = el.offsetTop, bas = haut + el.offsetHeight;
        if (haut < list.scrollTop) list.scrollTop = haut;
        else if (bas > list.scrollTop + list.clientHeight) list.scrollTop = bas - list.clientHeight;
      }
    }
    function messageVide(q) {
      var t = norm(q).replace(/\s/g, "");
      var dep = /^\d{5}$/.test(t) ? depDuCodePostal(t) : (/^(\d{2,3}|2[ab])$/.test(t) ? t.toUpperCase() : "");
      if (dep && /^97/.test(dep)) return "Ce territoire d'outre-mer n'est pas encore dans Créno.";
      return "Aucun centre trouvé pour « " + q.trim() + " ». Essaie le nom de la ville, le département ou le code postal.";
    }
    function afficher() {
      var q = input.value;
      msg.textContent = "";
      resultats = norm(q) ? chercher(q) : [];
      if (!resultats.length) {
        fermer();
        list.innerHTML = "";
        if (norm(q)) msg.textContent = messageVide(q);
        return;
      }
      list.innerHTML = resultats.map(function (x, i) {
        var etat = x.c.n ? plural(x.c.n, "parcours", "parcours") : "pas encore prêt";
        return '<li role="option" id="centre-opt-' + i + '" aria-selected="false" data-i="' + i + '"' + (x.c.n ? "" : ' class="sans-parcours"') + ">" +
          '<span class="opt-name">' + esc(x.nom) + "</span>" +
          '<span class="opt-sub">' + esc(x.sous) + (x.c.l ? " · " + esc(x.c.l) : "") + "</span>" +
          '<span class="opt-count">' + esc(etat) + "</span></li>";
      }).join("");
      list.scrollTop = 0;
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      activer(0);
    }
    function prendre(x) {
      input.value = x.nom + " (" + x.vrai + ")";
      fermer();
      msg.textContent = "";
      quandChoisi(x.c);
    }
    input.addEventListener("input", afficher);
    input.addEventListener("focus", function () { if (input.value) input.select(); });
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        if (list.hidden) { afficher(); return; }
        activer(Math.min(actif + 1, resultats.length - 1));
      } else if (ev.key === "ArrowUp") {
        if (list.hidden) return;
        ev.preventDefault();
        activer(Math.max(actif - 1, 0));
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        if (!list.hidden && resultats[actif < 0 ? 0 : actif]) prendre(resultats[actif < 0 ? 0 : actif]);
        else if (norm(input.value)) { afficher(); if (resultats.length === 1) prendre(resultats[0]); }
      } else if (ev.key === "Escape") {
        if (!list.hidden) { ev.preventDefault(); fermer(); }
      }
    });
    list.addEventListener("mousedown", function (ev) { ev.preventDefault(); }); // garde le focus dans le champ
    list.addEventListener("click", function (ev) {
      var li = ev.target.closest("[role=option]");
      if (li) prendre(resultats[+li.getAttribute("data-i")]);
    });
    document.addEventListener("click", function (ev) { if (!sec.contains(ev.target) || (!list.contains(ev.target) && ev.target !== input)) fermer(); });
    return {
      choisir: function (id) {
        var x = centres.filter(function (y) { return y.c.i === id && !y.c.a; })[0] || centres.filter(function (y) { return y.c.i === id; })[0];
        if (x) prendre(x);
      }
    };
  }

  // Flèches du guidage, partagées par le guidage complet et par l'aperçu gratuit
  var PARCOURS_FLECHES = {
    droite: "M9 21V12a4 4 0 0 1 4-4h6M16 4.5 19.5 8 16 11.5", gauche: "M15 21V12a4 4 0 0 0-4-4H5M8 4.5 4.5 8 8 11.5",
    droit: "M12 21V4M7.5 8.5 12 4l4.5 4.5", depart: "M12 21V4M7.5 8.5 12 4l4.5 4.5",
    arrivee: "M12 21v-7M12 14c-3 0-5-2.5-5-5.5a5 5 0 0 1 10 0c0 3-2 5.5-5 5.5Z"
  };
  function iconeEtapeParcours(e) {
    if (PARCOURS_PANNEAUX[e.t]) return panneauParcours(e.t, 40);
    return '<svg viewBox="0 0 24 24" width="40" height="40"><path d="' + (PARCOURS_FLECHES[e.t] || PARCOURS_FLECHES.droit) +
      '" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function cadenasParcours(taille, ouvert) {
    return '<svg class="cadenas" viewBox="0 0 24 24" width="' + taille + '" height="' + taille + '" aria-hidden="true">' +
      '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.2" fill="currentColor"/>' +
      '<path d="' + (ouvert ? "M8 10.5V7.5a4 4 0 0 1 7.6-1.7" : "M8 10.5V7.5a4 4 0 0 1 8 0v3") + '" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
  }

  // ---- GPS plein écran, façon appli de navigation (demande de William, 29 décembre 2026 : « on copie Google Maps ») :
  // carte inclinée qui tourne avec la route (MapLibre GL JS, copiée dans assets/vendor/maplibre/, chargée seulement ici),
  // trajet de ta position jusqu'au centre d'examen (calcul d'itinéraire de la Géoplateforme, IGN, gratuit et sans clé),
  // puis le parcours enchaîne tout seul. « Recentrer » quand on a bougé la carte, temps restant et heure d'arrivée en bas.
  // La position reste sur l'appareil (comme « Suivre ma position ») ; seuls ses points de départ et d'arrivée partent à l'IGN
  // pour calculer le trajet jusqu'au centre (page Confidentialité).
  var maplibrePromesse = null;
  function chargerMaplibre() {
    if (window.maplibregl && window.maplibregl.Map) return Promise.resolve(window.maplibregl);
    if (maplibrePromesse) return maplibrePromesse;
    maplibrePromesse = new Promise(function (ok, ko) {
      var css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = link("assets/vendor/maplibre/maplibre-gl.css");
      document.head.appendChild(css);
      var s = document.createElement("script");
      s.src = link("assets/vendor/maplibre/maplibre-gl.js");
      s.onload = function () { if (window.maplibregl && window.maplibregl.Map) ok(window.maplibregl); else ko(new Error("MapLibre")); };
      s.onerror = function () { maplibrePromesse = null; ko(new Error("MapLibre")); };
      document.head.appendChild(s);
    });
    return maplibrePromesse;
  }
  function webglDispo() {
    try { var c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch (e) { return false; }
  }
  var NAV_STYLE = "https://data.geopf.fr/annexes/ressources/vectorTiles/styles/PLAN.IGN/standard.json";
  var NAV_RASTER = { version: 8, sources: { plan: { type: "raster", tileSize: 256, maxzoom: 18,
    tiles: ["https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2" +
      "&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"] } },
    layers: [{ id: "fond", type: "background", paint: { "background-color": "#e9e7e1" } }, { id: "plan", type: "raster", source: "plan" }] };
  var NAV_ATTRIB = 'Fond : Plan IGN © <a href="https://www.ign.fr/" target="_blank" rel="noopener">IGN</a> · Parcours : © ' +
    '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs d\'OpenStreetMap</a>';
  var NAV_TOURNANTS = { droite: 1, gauche: 1, giratoire: 1, droit: 1, arrivee: 1 };
  // un tracé en mètres (x vers l'est, y vers le sud) avec la distance depuis le départ à chaque point ; total = longueur voulue
  function navTrace(pts, total) {
    var cum = [0];
    for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    var fin = cum[cum.length - 1] || 1, k = total ? total / fin : 1;
    return { pts: pts, cum: cum.map(function (c) { return c * k; }), total: total || fin };
  }
  function navProjeter(tr, x, y, debut, fin) {
    var mieux = { dist: Infinity, s: 0 };
    for (var i = 1; i < tr.pts.length; i++) {
      if (tr.cum[i] < debut || tr.cum[i - 1] > fin) continue;
      var a = tr.pts[i - 1], b = tr.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      var u = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
      var d = Math.hypot(a[0] + u * dx - x, a[1] + u * dy - y);
      if (d < mieux.dist) mieux = { dist: d, s: tr.cum[i - 1] + u * (tr.cum[i] - tr.cum[i - 1]) };
    }
    return mieux;
  }
  function navPoint(tr, s) {
    var p = tr.pts;
    if (!p.length) return [0, 0];
    if (s <= 0) return p[0];
    for (var i = 1; i < p.length; i++) {
      if (tr.cum[i] >= s) {
        var u = (s - tr.cum[i - 1]) / ((tr.cum[i] - tr.cum[i - 1]) || 1);
        return [p[i - 1][0] + u * (p[i][0] - p[i - 1][0]), p[i - 1][1] + u * (p[i][1] - p[i - 1][1])];
      }
    }
    return p[p.length - 1];
  }
  function navCap(tr, s) {  // direction de la route à cet endroit, en degrés depuis le nord (sens des aiguilles d'une montre)
    var a = navPoint(tr, Math.max(0, s - 5)), b = navPoint(tr, Math.min(tr.total, s + 35));
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 2) return null;
    return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI + 360) % 360;
  }
  function navDuree(sec) {
    var m = Math.max(1, Math.round(sec / 60));
    return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60 < 10 ? "0" : "") + (m % 60);
  }
  // comment nommer le départ : un centre d'examen, ou l'endroit choisi par l'élève (« Crée ton parcours »)
  var LIEU_CENTRE = { le: "le centre d'examen", au: "au centre d'examen", a: "au centre" };
  var LIEU_DEPART = { le: "ton point de départ", au: "à ton point de départ", a: "à ton départ", perso: true };
  // trajet de ta position jusqu'au départ du parcours (Géoplateforme), au format du guidage
  // via : point de passage [lat, lon] (pour contourner un virage interdit), facultatif
  function navItineraire(o, lat, lon, arrivee, via, lieu) {
    lieu = lieu || LIEU_CENTRE;
    var fin = llParcours(o, arrivee[0], arrivee[1]);
    var url = "https://data.geopf.fr/navigation/itineraire?resource=bdtopo-osrm&profile=car&optimization=fastest" +
      "&start=" + lon.toFixed(6) + "," + lat.toFixed(6) + "&end=" + fin[1].toFixed(6) + "," + fin[0].toFixed(6) +
      (via ? "&intermediates=" + via[1].toFixed(6) + "," + via[0].toFixed(6) : "") +
      "&getSteps=true&geometryFormat=geojson&distanceUnit=meter&timeUnit=second&waysAttributes=name";
    return fetch(url).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.status === "ERROR" || !j.geometry) throw new Error("itinéraire");
        return j;
      });
    }).then(function (j) {
      var pts = (j.geometry.coordinates || []).map(function (c) { return xyParcours(o, c[1], c[0]); });
      var items = [], dist = 0, portions = j.portions || [];
      portions.forEach(function (por, ip) {
        (por.steps || []).forEach(function (st) {
          var g = ((st.geometry || {}).coordinates || [])[0], ins = st.instruction || {}, rue = nomRue(st.attributes);
          var xy = g ? xyParcours(o, g[1], g[0]) : [0, 0], e = null;
          if (ins.type === "depart") e = ip === 0 ? { t: "depart", txt: "Direction " + lieu.le + (rue ? ", par " + rue : "") + "." } : null;
          else if (ins.type === "arrive") e = null;   // le point de passage n'est pas annoncé
          else if (ins.type && !/exit (roundabout|rotary)/.test(ins.type) && !(ins.type === "new name" && /straight/.test(ins.modifier || "")))
            e = phraseVirage(ins, rue, ins.exit);
          if (e) { e.d = Math.round(dist); e.x = xy[0]; e.y = xy[1]; items.push(e); }
          dist += +st.distance || 0;
        });
      });
      var total = +j.distance || dist;
      items.push({ t: "arrivee", txt: "Tu arrives " + lieu.au + ". Le parcours commence ici.", d: Math.round(total), x: arrivee[0], y: arrivee[1] });
      return { tr: navTrace(pts, total), items: items, duree: +j.duration || total / 8 };
    });
  }
  // ---- Sens interdits (29 décembre 2026, après l'essai de William : l'IGN l'envoyait à contresens près de chez lui).
  // Le calcul de l'IGN ne connaît pas toujours un sens unique. Chaque trajet est donc vérifié :
  //  1. avec les virages que l'élève a signalés « interdits » (gardés SUR SON APPAREIL, localStorage « creno-interdits ») ;
  //  2. avec les rues à sens unique d'OpenStreetMap le long du trajet (serveur Overpass, mis en cache pendant la séance).
  // S'il prend un virage interdit, on redemande le trajet en le faisant passer tout droit, à droite ou à gauche à cet
  // endroit ; sans solution, le GPS prévient « sens interdit possible, suis les panneaux ». Les panneaux passent toujours avant.
  var INTERDITS_CLE = "creno-interdits";
  function ecartCap(a, b) { var d = Math.abs(((a - b) % 360 + 360) % 360); return d > 180 ? 360 - d : d; }
  function interditsLus() {
    try { var v = JSON.parse(localStorage.getItem(INTERDITS_CLE) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function interditsEcrire(v) {
    try { if (v.length) localStorage.setItem(INTERDITS_CLE, JSON.stringify(v.slice(-50))); else localStorage.removeItem(INTERDITS_CLE); } catch (e) { /* refusé */ }
  }
  function interditAjouter(lat, lon, cap) {
    var v = interditsLus().filter(function (i) {
      return !(Math.abs(i.a - lat) < 0.0002 && Math.abs(i.o - lon) < 0.0003 && ecartCap(i.c, cap) < 40);
    });
    v.push({ a: +lat.toFixed(6), o: +lon.toFixed(6), c: Math.round(cap), t: Date.now() });
    interditsEcrire(v);
  }
  // les passages du trajet par un virage interdit, du premier au dernier : [{ s, x, y, c, cin }]
  // (c = direction interdite en sortant du point, cin = direction en arrivant, null au tout début du trajet)
  function navViolations(o, tr, interdits) {
    var res = [];
    interdits.forEach(function (it) {
      var p = xyParcours(o, it.a, it.o), passe = null;
      var fin = function () {
        if (!passe) return;
        var c = navCap(tr, passe.s + 10);
        if (c !== null && ecartCap(c, it.c) < 40) {
          res.push({ s: passe.s, x: p[0], y: p[1], c: it.c, cin: passe.s > 30 ? navCap(tr, Math.max(0, passe.s - 45)) : null, osm: !!it.osm });
        }
        passe = null;
      };
      for (var i = 1; i < tr.pts.length; i++) {
        var a = tr.pts[i - 1], b = tr.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        var u = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
        var d = Math.hypot(a[0] + u * dx - p[0], a[1] + u * dy - p[1]);
        if (d <= 20) { if (!passe || d < passe.d) passe = { d: d, s: tr.cum[i - 1] + u * (tr.cum[i] - tr.cum[i - 1]) }; }
        else fin();
      }
      fin();
    });
    return res.sort(function (a, b) { return a.s - b.s; });
  }
  // rues à sens unique d'OpenStreetMap autour des trajets (Overpass), gardées pendant la séance
  var SENS_UNIQUES = { ways: {}, couvert: [], pause: 0 };
  var OVERPASS_URL = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
  var PAS_VOITURE = /^(footway|cycleway|path|pedestrian|steps|bridleway|corridor|platform|busway|bus_guideway|construction|proposed)$/;
  function sensUniquesAutour(o, tr) {
    var manque = [], run = [], runs = [];
    for (var s = 0; s <= tr.total + 39; s += 40) {
      var q = navPoint(tr, Math.min(s, tr.total)), ll = llParcours(o, q[0], q[1]);
      var vu = SENS_UNIQUES.couvert.some(function (c) { return Math.abs(c[0] - ll[0]) < 0.00027 && Math.abs(c[1] - ll[1]) < 0.0004; });
      if (vu) { if (run.length) runs.push(run); run = []; }
      else { run.push(ll); manque.push(ll); }
    }
    if (run.length) runs.push(run);
    if (!manque.length || Date.now() < SENS_UNIQUES.pause) return Promise.resolve();
    var morceaux = runs.map(function (r) {
      if (r.length === 1) r = [r[0], r[0]];
      return 'way(around:25,' + r.map(function (c) { return c[0].toFixed(5) + "," + c[1].toFixed(5); }).join(",") + ')["highway"]["oneway"~"^(yes|-1|1|true)$"];';
    });
    var corps = "data=" + encodeURIComponent("[out:json][timeout:20];(" + morceaux.join("") + ");out tags geom;");
    var essai = function (k) {
      var ctl = window.AbortController ? new AbortController() : null;
      var minuteur = setTimeout(function () { if (ctl) ctl.abort(); }, 9000);
      return fetch(OVERPASS_URL[k], { method: "POST", body: corps, headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: ctl ? ctl.signal : undefined }).then(function (r) {
        clearTimeout(minuteur);
        if (!r.ok) throw new Error("overpass " + r.status);
        return r.json();
      }).catch(function (e) {
        clearTimeout(minuteur);
        if (k + 1 < OVERPASS_URL.length) return essai(k + 1);
        throw e;
      });
    };
    return essai(0).then(function (j) {
      (j.elements || []).forEach(function (w) {
        var t = w.tags || {};
        if (!w.geometry || w.geometry.length < 2 || PAS_VOITURE.test(t.highway || "") || t["oneway:motor_vehicle"] === "no") return;
        var pts = w.geometry.map(function (g) { return [g.lat, g.lon]; });
        if (t.oneway === "-1") pts.reverse();
        SENS_UNIQUES.ways[w.id] = pts;
      });
      SENS_UNIQUES.couvert = SENS_UNIQUES.couvert.concat(manque).slice(-6000);
    }).catch(function () { SENS_UNIQUES.pause = Date.now() + 60000; });  // serveur occupé : on réessaiera dans une minute
  }
  // endroits où le trajet remonte une rue à sens unique d'OpenStreetMap (au moins 20 m), au format des virages interdits
  function contreSensOsm(o, tr) {
    var grille = {}, T = 25, cle = function (x, y) { return Math.floor(x / T) + ":" + Math.floor(y / T); };
    Object.keys(SENS_UNIQUES.ways).forEach(function (id) {
      var xy = SENS_UNIQUES.ways[id].map(function (c) { return xyParcours(o, c[0], c[1]); });
      for (var i = 1; i < xy.length; i++) {
        var a = xy[i - 1], b = xy[i], seg = { a: a, b: b, cap: (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI + 360) % 360 };
        var n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / T)), deja = {};
        for (var k = 0; k <= n; k++) {
          var cx = cle(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
          if (!deja[cx]) { deja[cx] = 1; (grille[cx] = grille[cx] || []).push(seg); }
        }
      }
    });
    var res = [], debut = null, dernier = null;
    var clore = function () {
      if (debut !== null && dernier - debut >= 20) {
        var p = navPoint(tr, debut), ll = llParcours(o, p[0], p[1]), c = navCap(tr, debut + 10);
        if (c !== null) res.push({ a: ll[0], o: ll[1], c: c, osm: true });
      }
      debut = dernier = null;
    };
    for (var s = 0; s <= tr.total; s += 5) {
      var p = navPoint(tr, s), q = navPoint(tr, Math.min(tr.total, s + 5)), r0 = navPoint(tr, Math.max(0, s - 5));
      var capR = (Math.atan2(q[0] - r0[0], -(q[1] - r0[1])) * 180 / Math.PI + 360) % 360;
      var anti = false, para = false, gx = Math.floor(p[0] / T), gy = Math.floor(p[1] / T);
      for (var ix = -1; ix <= 1; ix++) for (var iy = -1; iy <= 1; iy++) {
        (grille[(gx + ix) + ":" + (gy + iy)] || []).forEach(function (sg) {
          var dx = sg.b[0] - sg.a[0], dy = sg.b[1] - sg.a[1], l2 = dx * dx + dy * dy;
          var u = l2 ? Math.max(0, Math.min(1, ((p[0] - sg.a[0]) * dx + (p[1] - sg.a[1]) * dy) / l2)) : 0;
          var d = Math.hypot(sg.a[0] + u * dx - p[0], sg.a[1] + u * dy - p[1]), e = ecartCap(capR, sg.cap);
          if (d <= 7 && e > 150) anti = true;
          if (d <= 16 && e < 30) para = true;   // chaussées séparées : l'autre sens est juste à côté
        });
      }
      if (anti && !para) { if (debut === null) debut = s; dernier = s; } else clore();
    }
    clore();
    return res;
  }
  // trajet de l'IGN vérifié : contourne les virages interdits connus (signalés, ou sens uniques d'OpenStreetMap)
  function navItineraireSur(o, lat, lon, arrivee, lieu) {
    return navItineraire(o, lat, lon, arrivee, null, lieu).then(function (r) {
      var verifier = function (route) {
        return sensUniquesAutour(o, route.tr).then(function () {
          return navViolations(o, route.tr, interditsLus().concat(contreSensOsm(o, route.tr)));
        });
      };
      return verifier(r).then(function (v) {
        if (!v.length) return r;
        var pv = v[0], cin = pv.cin === null ? (pv.c + 180) % 360 : pv.cin, meilleur = null, suite = Promise.resolve();
        [0, 90, -90].map(function (dc) { return (cin + dc + 360) % 360; })
          .filter(function (c) { return ecartCap(c, pv.c) >= 40; })
          .forEach(function (c) {
            suite = suite.then(function () {
              var rad = c * Math.PI / 180, q = llParcours(o, pv.x + 45 * Math.sin(rad), pv.y - 45 * Math.cos(rad));
              return navItineraire(o, lat, lon, arrivee, q, lieu).then(function (r2) {
                if (r2.tr.total > 3 * r.tr.total + 3000) return;
                return verifier(r2).then(function (v2) {
                  // le contournement ne doit plus passer par CE virage, ni par un autre avant lui
                  var encore = v2.filter(function (x) { return Math.hypot(x.x - pv.x, x.y - pv.y) < 25 || x.s < pv.s - 50; });
                  if (!encore.length && (!meilleur || r2.duree < meilleur.duree)) { meilleur = r2; meilleur.reste = v2; }
                });
              }).catch(function () { /* cet essai n'a pas répondu */ });
            });
          });
        return suite.then(function () {
          var garde = meilleur || r, restes = meilleur ? meilleur.reste : v;
          if (meilleur) meilleur.contourne = pv;
          else r.alerte = pv;
          // virages interdits qu'on n'a pas pu éviter : une alerte juste avant chacun
          restes.forEach(function (x) {
            garde.items.push({ t: "interdit", txt: "Attention : sens interdit possible ici. Ne prends pas la rue si tu vois le panneau.",
              d: Math.max(0, Math.round(x.s - 5)), x: x.x, y: x.y });
          });
          garde.items.sort(function (a, b) { return a.d - b.d; });
          return garde;
        });
      });
    });
  }
  var NAV_ICONES = {
    recentrer: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 11l18-8-8 18-2-8z" fill="currentColor"/></svg>',
    voix: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    muet: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16.5 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    vue: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 18l6-12h6l6 12z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 6v12M5.5 13h13" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    interdit: '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><circle cx="12" cy="12" r="10.5" fill="#d1232a" stroke="#fff" stroke-width="1.5"/><rect x="5.5" y="10" width="13" height="4" rx="0.6" fill="#fff"/></svg>'
  };
  // opts : { o, parcours: { nom, d, min }, items, zone, depart: [x, y], lieu, secours(), decor (panneaux montrés sans annonce), limites }
  function ouvrirNavigation(opts) {
    var lieu = opts.lieu || LIEU_CENTRE;
    var o = opts.o, p = opts.parcours || {}, reduit = matchMedia("(prefers-reduced-motion: reduce)").matches;
    var ptsBoucle = [], x = 0, y = 0, re = /([Ml])(-?\d+) (-?\d+)/g, m;
    while ((m = re.exec(p.d || ""))) {
      if (m[1] === "M") { x = +m[2]; y = +m[3]; } else { x += +m[2]; y += +m[3]; }
      ptsBoucle.push([x, y]);
    }
    var itemsBoucle = (opts.items || []).slice();
    var boucle = navTrace(ptsBoucle, (itemsBoucle[itemsBoucle.length - 1] || {}).d || 0);
    var depart = ptsBoucle[0] || opts.depart || [0, 0];
    var dureeBoucle = (+p.min || 20) * 60;
    var etat = { phase: "attente", s: 0, dits: {}, voix: voixDispo(), suivi: true, vue3d: true, cap: 0, approche: null,
      horsCompte: 0, dernierCalcul: 0, calcul: false, watch: null, veille: null, fin: false, lat: null, lon: null };
    voixDebloquer();  // pendant le toucher sur « Démarrer le GPS »

    var ov = document.createElement("div");
    ov.className = "nav-gps";
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.setAttribute("aria-label", "GPS du parcours");
    ov.innerHTML = '<div class="nav-carte"></div>' +
      '<div class="nav-haut"><div class="nav-man"><span class="nav-ico" aria-hidden="true"></span><span class="nav-man-txt">' +
      '<span class="nav-dist"></span><span class="nav-txt" aria-live="polite"></span></span></div>' +
      '<div class="nav-puis" hidden><span>Puis</span><span class="nav-puis-ico" aria-hidden="true"></span></div>' +
      '<p class="nav-info" aria-live="polite"></p>' +
      '<div class="nav-avis" role="note"><div><p><strong>Les panneaux passent avant le GPS.</strong> Sens interdit, demi-tour interdit, rue fermée : ' +
      "ne la prends jamais, même si le GPS te la montre. Continue : le trajet se recalcule. Rue interdite sur le trajet ? Touche le panneau rouge.</p>" +
      (APPAREIL_APPLE ? "<p><strong>Pas de voix ?</strong> Enlève le mode silencieux : sur iPhone et iPad, il coupe la voix dans Safari.</p>" : "") +
      '</div><button type="button" data-nav="compris">Compris</button></div></div>' +
      '<div class="nav-cotes"><span class="nav-limite disque-limite" role="img" hidden></span><button type="button" class="nav-rond nav-signaler" data-nav="signaler" aria-label="Rue interdite ? Signaler">' + NAV_ICONES.interdit + '</button>' +
      '<button type="button" class="nav-rond" data-nav="voix" aria-pressed="true" aria-label="Voix activée">' + NAV_ICONES.voix + '</button>' +
      '<button type="button" class="nav-rond" data-nav="vue" aria-pressed="true" aria-label="Vue inclinée (3D)">' + NAV_ICONES.vue + "</button></div>" +
      '<div class="nav-feuille" role="dialog" aria-modal="true" aria-labelledby="nav-feuille-titre" hidden><div class="nav-feuille-boite">' +
      '<h2 id="nav-feuille-titre">Le GPS t\'envoie dans une rue interdite ?</h2>' +
      "<p><strong>Ne la prends pas.</strong> Continue sans manœuvre interdite : le trajet se recalcule tout seul.</p>" +
      '<div class="nav-eviter-zone"></div>' +
      '<p class="nav-feuille-petit">Le trajet jusqu\'' + lieu.au + " " + (lieu.perso ? "et ton parcours viennent" : "vient") + ' du calcul d\'itinéraire de l\'IGN. Pour faire corriger sa carte, pour tout le monde : ' +
      'application Cartes IGN, bouton « Signaler », ou <a href="https://cartes.gouv.fr/" target="_blank" rel="noopener">cartes.gouv.fr</a>, ' +
      'menu « Carte » puis « Signaler une anomalie ».' + (lieu.perso ? "" : " Les parcours autour du centre viennent d'OpenStreetMap : " +
      '<a href="' + esc(link("contact/")) + '" target="_blank" rel="noopener">dis-le-nous</a>, on corrige le parcours.') + "</p>" +
      '<button type="button" class="nav-feuille-fermer" data-nav="fermer-feuille">Fermer</button></div></div>' +
      '<button type="button" class="nav-recentrer" data-nav="recentrer" hidden>' + NAV_ICONES.recentrer + "Recentrer</button>" +
      '<div class="nav-bas"><div class="nav-bas-txt"><span class="nav-phase"></span><span class="nav-reste"></span><span class="nav-km"></span></div>' +
      '<button type="button" class="nav-quitter" data-nav="quitter">Quitter</button></div>';
    document.body.appendChild(ov);
    document.documentElement.classList.add("nav-ouverte");
    var q = function (s) { return ov.querySelector(s); };
    var carteEl = q(".nav-carte");
    function info(t) { q(".nav-info").textContent = t || ""; }
    function dire(t, attendre) { if (etat.voix && t) voixDire(t, attendre, function () { info(VOIX_AIDE); }); }
    q(".nav-quitter").focus();

    var map = null, marqueurs = [], moi = null, ml = null, poseA = 0, limiteDite = null;
    // limitation de vitesse à l'endroit où l'on est (OpenStreetMap), en rond à côté des boutons
    function majLimite() {
      var v = 0;
      if (etat.phase === "parcours" && !etat.fin) (opts.limites || []).forEach(function (l) { if (l[0] <= etat.s + 5) v = l[1]; });
      var el = q(".nav-limite");
      el.hidden = !v;
      el.textContent = v || "";
      el.setAttribute("aria-label", v ? "Limitation à " + v + " kilomètres à l'heure" : "");
      if (v && v !== limiteDite) { limiteDite = v; dire("Limitation à " + v + ".", true); }
    }
    function ll(xy) { var a = llParcours(o, xy[0], xy[1]); return [a[1], a[0]]; }
    function ligne(tr) { return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: tr ? tr.pts.map(ll) : [] } }; }
    function couches() {
      if (!map.getSource("nav-boucle")) map.addSource("nav-boucle", { type: "geojson", data: ligne(boucle) });
      if (!map.getSource("nav-approche")) map.addSource("nav-approche", { type: "geojson", data: ligne(etat.approche && etat.approche.tr) });
      var ajoute = function (id, src, couleur, large) {
        if (map.getLayer(id)) return;
        map.addLayer({ id: id, type: "line", source: src, layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": couleur, "line-width": ["interpolate", ["linear"], ["zoom"], 12, large / 3, 17, large] } });
      };
      ajoute("nav-boucle-bord", "nav-boucle", "#ffffff", 15);
      ajoute("nav-boucle-ligne", "nav-boucle", "#1a5fd0", 10);
      ajoute("nav-approche-bord", "nav-approche", "#0b4f7a", 15);
      ajoute("nav-approche-ligne", "nav-approche", "#4cc3f5", 10);
    }
    function poserMarqueurs() {
      marqueurs.forEach(function (mk) { mk.remove(); });
      marqueurs = [];
      // très long parcours (plus de 150 gros panneaux) : seulement les 8 km qui viennent, pour que la carte reste fluide
      var ou = etat.phase === "parcours" ? etat.s : 0;
      var beaucoup = itemsBoucle.filter(function (e) { return PARCOURS_PANNEAUX[e.t]; }).length > 150;
      poseA = ou;
      itemsBoucle.concat(opts.decor || []).forEach(function (e) {
        if (!PARCOURS_PANNEAUX[e.t] && !e.v) return;
        // stops, feux, giratoires… sur tout le parcours ; petits panneaux (passages piétons, limitations…) aux environs
        if (e.m ? e.d < ou - 200 || e.d > ou + 1300 : beaucoup && (e.d < ou - 500 || e.d > ou + 8000)) return;
        var el = document.createElement("div");
        el.className = "nav-panneau" + (e.m ? " nav-petit" : "");
        el.innerHTML = e.v ? disqueLimite(e.v) : panneauParcours(e.t, e.m ? 22 : 30);
        marqueurs.push(new ml.Marker({ element: el, anchor: "bottom" }).setLngLat(ll([e.x, e.y])).addTo(map));
      });
      var d = document.createElement("div");
      d.className = "nav-depart";
      d.textContent = "D";
      marqueurs.push(new ml.Marker({ element: d }).setLngLat(ll(depart)).addTo(map));
    }
    function camera(lat, lon, instant) {
      if (!map || !etat.suivi) return;
      var h = carteEl.clientHeight || 600;
      map.easeTo({ center: [lon, lat], bearing: etat.vue3d ? etat.cap : 0, pitch: etat.vue3d ? 60 : 0, zoom: etat.vue3d ? 17.3 : 16,
        offset: [0, Math.round(h * (etat.vue3d ? 0.24 : 0.12))], duration: instant || reduit ? 0 : 950, easing: function (t) { return t; } });
    }

    // ---- bandeau du haut et barre du bas
    function prochain(items, s) {
      var k = 0;
      while (k < items.length - 1 && items[k].d <= s + 8) k++;
      return k;
    }
    function afficher() {
      var items = etat.phase === "approche" && etat.approche ? etat.approche.items : itemsBoucle;
      var k = prochain(items, etat.s), e = items[k] || {}, dist = Math.max(0, (e.d || 0) - etat.s);
      if (etat.phase === "attente") {
        q(".nav-ico").innerHTML = NAV_ICONES.recentrer;
        q(".nav-dist").textContent = "GPS";
        q(".nav-txt").textContent = "Recherche de ta position…";
      } else if (etat.fin) {
        q(".nav-ico").innerHTML = '<svg viewBox="0 0 24 24" width="40" height="40"><path d="M5 12.5l4.5 4.5L19 7" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        q(".nav-dist").textContent = "Terminé";
        q(".nav-txt").textContent = "Parcours terminé. Bravo !";
      } else {
        q(".nav-ico").innerHTML = iconeEtapeParcours(e);
        q(".nav-dist").textContent = e.t === "depart" ? "Départ" : dist >= 30 ? (dist >= 1000 ? (Math.round(dist / 100) / 10).toString().replace(".", ",") + " km" : arrondiParcours(dist) + " m") : "Maintenant";
        q(".nav-txt").textContent = e.txt || "";
      }
      var suivant = null;
      for (var j = k + 1; j < items.length; j++) if (NAV_TOURNANTS[items[j].t]) { suivant = items[j]; break; }
      var puis = q(".nav-puis");
      puis.hidden = !suivant || etat.phase === "attente" || etat.fin || !NAV_TOURNANTS[e.t];
      if (suivant) q(".nav-puis-ico").innerHTML = iconeEtapeParcours(suivant);
      // temps restant, kilomètres, heure d'arrivée
      var resteM = 0, resteS = 0;
      if (etat.phase === "approche" && etat.approche) {
        var ra = Math.max(0, etat.approche.tr.total - etat.s);
        resteM = ra + boucle.total;
        resteS = etat.approche.duree * ra / (etat.approche.tr.total || 1) + dureeBoucle;
      } else if (etat.phase === "parcours") {
        var rb = Math.max(0, boucle.total - etat.s);
        resteM = rb;
        resteS = dureeBoucle * rb / (boucle.total || 1);
      } else { resteM = boucle.total; resteS = dureeBoucle; }
      var arrivee = new Date(Date.now() + resteS * 1000);
      q(".nav-phase").textContent = etat.phase === "approche" ? "Vers " + lieu.le + ", puis le parcours" : (p.nom || "Parcours");
      q(".nav-reste").textContent = etat.fin ? "Fini" : navDuree(resteS);
      q(".nav-km").textContent = etat.fin ? "" : (Math.round(resteM / 100) / 10).toString().replace(".", ",") + " km · arrivée " +
        arrivee.getHours() + ":" + (arrivee.getMinutes() < 10 ? "0" : "") + arrivee.getMinutes();
    }
    function annoncer(items) {
      var a = [];
      for (var j = prochain(items, etat.s); j < items.length && items[j].d - etat.s <= 260; j++) {
        var e = items[j], dist = e.d - etat.s, cle = etat.phase + j;
        if (NAV_TOURNANTS[e.t]) {
          if (dist <= 45 && !etat.dits[cle + "p"]) { etat.dits[cle + "p"] = etat.dits[cle + "l"] = 1; a.push(e.txt); }
          else if (dist > 45 && !etat.dits[cle + "l"]) { etat.dits[cle + "l"] = 1; a.push(phraseParcours(e, dist)); }
        } else if (dist <= 120 && !etat.dits[cle + "e"]) { etat.dits[cle + "e"] = 1; a.push(phraseParcours(e, dist)); }
      }
      if (a.length) dire(a.join(" "), true);
    }

    // ---- trajet jusqu'au centre
    function calculerApproche(lat, lon, nouveau) {
      if (etat.calcul) return;
      etat.calcul = true;
      etat.dernierCalcul = Date.now();
      var n = etat.calcN = (etat.calcN || 0) + 1;   // seul le dernier calcul demandé compte
      info(nouveau ? "Nouvel itinéraire…" : "Calcul du trajet jusqu'" + lieu.au + "…");
      navItineraireSur(o, lat, lon, depart, lieu).then(function (r) {
        if (n !== etat.calcN) return;
        etat.calcul = false;
        if (etat.phase !== "approche" && etat.phase !== "attente") return;
        etat.approche = r;
        etat.phase = "approche";
        etat.s = 0;
        etat.dits = {};
        info(r.contourne ? (r.contourne.osm ? "Trajet corrigé : la carte de l'IGN ne connaît pas un sens unique sur ce trajet." :
          "Trajet corrigé : il évite le virage que tu as signalé interdit.") : "");
        if (r.contourne) setTimeout(function () { if (etat.approche === r && !etat.calcul) info(""); }, 9000);
        if (map && map.getSource("nav-approche")) map.getSource("nav-approche").setData(ligne(r.tr));
        dire(nouveau ? (r.contourne ? "Nouvel itinéraire, sans le sens interdit." : "Nouvel itinéraire.") :
          "C'est parti. " + prevenir() + "Direction " + lieu.le + ", à " +
          (r.tr.total >= 1000 ? (Math.round(r.tr.total / 100) / 10).toString().replace(".", ",") + " kilomètres." : arrondiParcours(r.tr.total) + " mètres."));
        afficher();
      }).catch(function () {
        if (n !== etat.calcN) return;
        etat.calcul = false;
        etat.phase = etat.phase === "attente" ? "approche" : etat.phase;
        info("Le trajet jusqu'" + lieu.au + " n'a pas pu être calculé. Rends-toi " + lieu.au + " : le parcours commence dès que tu y es.");
        afficher();
      });
    }
    function commencerBoucle() {
      etat.phase = "parcours";
      etat.s = 0;
      etat.dits = {};
      etat.horsCompte = 0;
      if (map && map.getSource("nav-approche")) map.getSource("nav-approche").setData(ligne(null));
      dire("Tu es " + lieu.au + ". Le parcours commence. " + prevenir() + ((itemsBoucle[0] || {}).txt || ""), true);
      etat.dits["parcours0e"] = etat.dits["parcours0l"] = etat.dits["parcours0p"] = 1;
    }

    // ---- position
    function position(pos) {
      if (etat.fin && etat.phase === "fini") return;
      var c = pos.coords, xy = xyParcours(o, c.latitude, c.longitude), precis = c.accuracy < 60;
      etat.lat = c.latitude;
      etat.lon = c.longitude;
      if (etat.phase === "attente") {
        var aLaBoucle = navProjeter(boucle, xy[0], xy[1], 0, 400);
        if (Math.hypot(xy[0] - depart[0], xy[1] - depart[1]) <= 120 || aLaBoucle.dist <= 30) commencerBoucle();
        else calculerApproche(c.latitude, c.longitude, false);
      }
      var tr = null, r = null;
      if (etat.phase === "approche" && etat.approche) {
        tr = etat.approche.tr;
        r = navProjeter(tr, xy[0], xy[1], etat.s - 100, etat.s + 1500);
        if (r.dist > 50) { var r2 = navProjeter(tr, xy[0], xy[1], -Infinity, Infinity); if (r2.dist + 20 < r.dist) r = r2; }
        if (Math.hypot(xy[0] - depart[0], xy[1] - depart[1]) <= 35 || (r.dist <= 50 && r.s >= tr.total - 25)) { commencerBoucle(); tr = boucle; r = navProjeter(boucle, xy[0], xy[1], 0, 300); }
        else if (r.dist > 50 && precis) {
          etat.horsCompte++;
          if (etat.horsCompte >= 2 && Date.now() - etat.dernierCalcul > 15000) { etat.horsCompte = 0; calculerApproche(c.latitude, c.longitude, true); }
        } else etat.horsCompte = 0;
      } else if (etat.phase === "approche") {
        // pas de trajet calculé (service indisponible) : on attend d'être au centre, et on réessaie de temps en temps
        if (Math.hypot(xy[0] - depart[0], xy[1] - depart[1]) <= 60) { commencerBoucle(); tr = boucle; r = navProjeter(boucle, xy[0], xy[1], 0, 300); }
        else if (Date.now() - etat.dernierCalcul > 30000) calculerApproche(c.latitude, c.longitude, false);
      }
      if (etat.phase === "parcours" && tr !== boucle) {
        tr = boucle;
        r = navProjeter(tr, xy[0], xy[1], etat.s - 100, etat.s + 1200);
        if (r.dist > 60) { var r3 = navProjeter(tr, xy[0], xy[1], -Infinity, Infinity); if (r3.dist + 20 < r.dist) r = r3; }
        if (r.dist > 60) {
          info("Tu es à " + arrondiParcours(r.dist) + " m du parcours : rejoins-le, le guidage reprendra.");
          if (!etat.ditHors && precis) { etat.ditHors = true; dire("Tu es sorti du parcours."); }
        } else { etat.ditHors = false; if (!etat.calcul) info(""); }
      }
      if (tr && r && r.dist <= 60) {
        etat.s = Math.max(etat.phase === "parcours" ? etat.s - 30 : 0, r.s);  // jamais de grand retour en arrière d'un coup
        var cap = navCap(tr, etat.s);
        if (cap !== null) etat.cap = cap;
        annoncer(tr === boucle ? itemsBoucle : etat.approche.items);
        if (tr === boucle && etat.s >= boucle.total - 25 && !etat.fin) {
          etat.fin = true;
          dire("Parcours terminé. Bravo !", true);
        }
      } else if (c.heading != null && !isNaN(c.heading) && c.speed > 2) etat.cap = c.heading;
      if (moi) { moi.setLngLat([c.longitude, c.latitude]); moi.setRotation(etat.cap); }
      camera(c.latitude, c.longitude, false);
      if (map && ml && opts.decor && Math.abs(etat.s - poseA) > 300 && etat.phase === "parcours") poserMarqueurs();
      majLimite();
      afficher();
    }
    function erreurPosition(err) {
      info(err.code === 1 ? "Position refusée. Réglages > Confidentialité et sécurité > Service de localisation > « Sites web Safari » " +
        "(ou « Chrome ») > « Lorsque l'app est active », puis recharge la page." : "Position perdue pour l'instant (tunnel, bâtiments…) : le guidage reprend dès qu'elle revient.");
    }
    if (navigator.geolocation) {
      etat.watch = navigator.geolocation.watchPosition(position, erreurPosition, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    } else info("Cet appareil ne donne pas sa position.");
    if (navigator.wakeLock) navigator.wakeLock.request("screen").then(function (w) { if (ov.isConnected) etat.veille = w; else w.release(); }).catch(function () {});

    // ---- la carte
    function fermer() {
      if (etat.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(etat.watch);
      etat.watch = null;
      if (voixDispo()) { try { speechSynthesis.cancel(); } catch (e) { /* rien */ } }
      if (etat.veille) { try { etat.veille.release(); } catch (e) { /* rien */ } }
      if (map) { try { map.remove(); } catch (e) { /* rien */ } }
      document.removeEventListener("keydown", clavier);
      document.documentElement.classList.remove("nav-ouverte");
      ov.remove();
      if (opts.fermer) opts.fermer();
    }
    // rappel dit une fois par GPS ouvert
    function prevenir() {
      if (etat.prevenu) return "";
      etat.prevenu = true;
      return "Les panneaux passent toujours avant le GPS. ";
    }
    // « Rue interdite ? » : le prochain virage du trajet vers le centre (ou celui qu'on vient de passer)
    function virageAEviter() {
      if (etat.phase !== "approche" || !etat.approche) return null;
      var items = etat.approche.items;
      for (var j = 0; j < items.length; j++) {
        var dd = items[j].d - etat.s;
        if (dd >= -40 && dd <= 600 && /^(gauche|droite|droit|giratoire)$/.test(items[j].t) && items[j].d > 0) return items[j];
      }
      return null;
    }
    function remplirFeuille() {
      var e = virageAEviter(), n = interditsLus().length, h = "";
      if (e) {
        var dd = e.d - etat.s;
        h += "<p>Virage du GPS : « " + esc(e.txt) + " »" + (dd > 30 ? " (dans " + arrondiParcours(dd) + " m)" : dd < -10 ? " (juste derrière toi)" : "") + ".</p>" +
          '<button type="button" class="nav-eviter" data-nav="eviter">' + NAV_ICONES.interdit + "Ce virage est interdit : l'éviter</button>" +
          '<p class="nav-feuille-petit">Le GPS l\'évitera à chaque fois sur cet appareil. Rien n\'est envoyé à Créno.</p>';
      } else if (etat.phase === "parcours") {
        h += "<p>Pendant le parcours, le tracé est fixe : ne prends pas la rue, fais le tour par les rues autorisées et rejoins le parcours plus loin.</p>";
      }
      if (n) h += '<p class="nav-feuille-petit">' + n + (n > 1 ? " virages notés interdits" : " virage noté interdit") + " sur cet appareil. " +
        '<button type="button" class="nav-lien" data-nav="effacer">Les effacer</button></p>';
      q(".nav-eviter-zone").innerHTML = h;
    }
    function ouvrirFeuille() {
      remplirFeuille();
      q(".nav-feuille").hidden = false;
      var b = q(".nav-eviter") || q(".nav-feuille-fermer");
      if (b) b.focus();
    }
    function fermerFeuille() {
      q(".nav-feuille").hidden = true;
      q(".nav-signaler").focus();
    }
    function clavier(ev) {
      if (ev.key !== "Escape") return;
      if (!q(".nav-feuille").hidden) fermerFeuille(); else fermer();
    }
    document.addEventListener("keydown", clavier);
    ov.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-nav]");
      if (!b) return;
      var a = b.getAttribute("data-nav");
      if (a === "quitter") fermer();
      else if (a === "compris") q(".nav-avis").hidden = true;
      else if (a === "signaler") ouvrirFeuille();
      else if (a === "fermer-feuille") fermerFeuille();
      else if (a === "effacer") { interditsEcrire([]); remplirFeuille(); }
      else if (a === "eviter") {
        var e = virageAEviter(), c = e ? navCap(etat.approche.tr, e.d + 10) : null;
        if (!e || c === null) return;
        var ll0 = llParcours(o, e.x, e.y);
        interditAjouter(ll0[0], ll0[1], c);
        fermerFeuille();
        info("Virage noté interdit. Nouveau trajet…");
        dire("D'accord, j'évite ce virage.", true);
        if (etat.lat != null) { etat.calcul = false; calculerApproche(etat.lat, etat.lon, true); }
      }
      else if (a === "recentrer") {
        etat.suivi = true;
        b.hidden = true;
        if (etat.lat != null) camera(etat.lat, etat.lon, false);
      } else if (a === "voix") {
        etat.voix = !etat.voix && voixDispo();
        if (etat.voix) voixDebloquer(); else if (voixDispo()) speechSynthesis.cancel();
        b.setAttribute("aria-pressed", String(etat.voix));
        b.setAttribute("aria-label", etat.voix ? "Voix activée" : "Voix coupée");
        b.innerHTML = etat.voix ? NAV_ICONES.voix : NAV_ICONES.muet;
        if (etat.voix) dire("Voix activée.");
      } else if (a === "vue") {
        etat.vue3d = !etat.vue3d;
        b.setAttribute("aria-pressed", String(etat.vue3d));
        b.setAttribute("aria-label", etat.vue3d ? "Vue inclinée (3D)" : "Vue du dessus (2D)");
        etat.suivi = true;
        q(".nav-recentrer").hidden = true;
        if (etat.lat != null) camera(etat.lat, etat.lon, false);
        else if (map) map.easeTo({ pitch: etat.vue3d ? 60 : 0, bearing: etat.vue3d ? etat.cap : 0, duration: reduit ? 0 : 600 });
      }
    });
    afficher();
    (webglDispo() ? chargerMaplibre() : Promise.reject(new Error("WebGL"))).then(function (lib) {
      if (!ov.isConnected) return;
      ml = lib;
      var debut = ll(depart);
      map = new ml.Map({ container: carteEl, style: NAV_STYLE, center: debut, zoom: 15.5, pitch: 60, bearing: navCap(boucle, 0) || 0,
        attributionControl: false, maxPitch: 70, dragRotate: true });
      map.addControl(new ml.AttributionControl({ compact: true, customAttribution: NAV_ATTRIB }), "bottom-left");
      var erreurs = 0, tuileVue = false, raster = false;
      map.on("data", function (e) { if (e.dataType === "source" && e.tile) tuileVue = true; });
      map.on("error", function () {
        erreurs++;
        if (!raster && !tuileVue && erreurs >= 3) { raster = true; map.setStyle(NAV_RASTER); }  // fond vectoriel indisponible : Plan IGN en images
      });
      setTimeout(function () { if (map && !raster && !tuileVue && !map.isStyleLoaded()) { raster = true; map.setStyle(NAV_RASTER); } }, 12000);
      map.on("style.load", couches);
      var loin = function () { ov.classList.toggle("nav-loin", map.getZoom() < 13.5); };  // de loin : seulement les gros panneaux
      map.on("zoom", loin);
      poserMarqueurs();
      var el = document.createElement("div");
      el.className = "nav-moi";
      el.innerHTML = '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="#fff"/>' +
        '<circle cx="20" cy="20" r="15" fill="#1a73e8"/><path d="M20 8l8 20-8-5-8 5z" fill="#fff"/></svg>';
      moi = new ml.Marker({ element: el, rotationAlignment: "map", pitchAlignment: "map" }).setLngLat(debut);
      moi.addTo(map);
      var bouge = function (e) { if (e.originalEvent && etat.suivi) { etat.suivi = false; q(".nav-recentrer").hidden = false; } };
      ["dragstart", "zoomstart", "rotatestart", "pitchstart"].forEach(function (ev) { map.on(ev, bouge); });
      if (etat.lat != null) { moi.setLngLat([etat.lon, etat.lat]); camera(etat.lat, etat.lon, true); }
    }).catch(function () {
      fermer();
      if (opts.secours) opts.secours();  // pas de carte 3D sur cet appareil : le GPS habituel
    });
    return { fermer: fermer };
  }

  function initParcours() {
    var sec = $("[data-parcours]");
    if (!sec) return;
    var app = $("#parcours-app"), zone = $("#parcours-zone"), etatEl = $("#parcours-etat");
    // data-gratuit="1" (site.json parcours_gratuits) : ouverts à tous, sans compte. Sinon : compte qui a acheté le pack.
    var gratuit = sec.getAttribute("data-gratuit") === "1";
    var appel = function (corps) { return gratuit ? callFn("compte", corps) : callFnCompte("compte", corps); };
    var km = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
    function distance(m) { return m < 1000 ? Math.round(m / 10) * 10 + " m" : km.format(m / 1000) + " km"; }
    var recherche = rechercheCentres(sec, function (c) {
      if (history.replaceState) history.replaceState(null, "", "#centre-" + c.i);
      if (c.n) { charger(c.i); return; }
      atoutsGeneraux(true);
      if (arreterGuidage) arreterGuidage();
      if (vueActuelle) { vueActuelle.detruire(); vueActuelle = null; }
      etatEl.textContent = "";
      zone.innerHTML = '<div class="notice"><p><strong>' + esc(c.v) + "</strong>" + (c.l ? " · " + esc(c.l) : "") + "</p>" +
        "<p>Pas encore de parcours pour ce centre : la liste officielle ne donne pas assez précisément son point de départ " +
        "(un parking, une salle, une zone sans adresse), alors on préfère ne rien inventer.</p>" +
        '<p>Tu connais l\'endroit exact du départ ? <a href="' + esc(link("contact/")) + '">Écris-nous</a> avec l\'adresse ou le lien Google Maps : ' +
        "on l'ajoute après vérification.</p>" +
        '<p>En attendant, <a href="' + esc(link("pack-candidat-libre/mon-parcours/")) + '">crée un parcours pour apprendre à conduire</a>, d\'où tu veux.</p></div>';
    });
    function depart() {
      var voulu = (/^#centre-([0-9A-Za-z-]+)$/.exec(location.hash) || [])[1] || sec.getAttribute("data-defaut") || "";
      if (voulu) recherche.choisir(voulu);
    }
    window.addEventListener("hashchange", function () {   // lien #centre-… suivi sans recharger la page
      if (/^#centre-/.test(location.hash) && !app.hidden) depart();
    });
    // Sans le pack, chaque centre montre un aperçu gratuit (fonction compte, action parcours + apercu) : le début du
    // parcours 1 sur la vraie carte, les panneaux autour du départ, la liste des 5 parcours. Le reste s'ouvre avec le pack.
    // déclarées avant le premier depart() : sans compte, il est appelé tout de suite (pas après une réponse du serveur)
    var vueActuelle = null, panneauxPrets = null, detailsOuverts = false, arreterGuidage = null, demandeApercu = 0;
    var mode = gratuit ? "complet" : "apercu";
    var vente = $("#parcours-vente"), statut = $("#parcours-statut");
    var prixPack = sec.getAttribute("data-prix-pack") || "";
    var retourAbo = (location.search.match(/[?&]abonnement=(cs_[A-Za-z0-9_]+)/) || [])[1];
    if (retourAbo && history.replaceState) {  // l'adresse de retour ne doit pas rester dans l'historique ni être partagée
      history.replaceState(null, "", location.pathname + location.search.replace(/[?&]abonnement=[^&#]*/, "").replace(/^&/, "?") + location.hash);
    }
    function verifierAbo() {
      if (!retourAbo) return Promise.resolve();
      return callFnCompte("compte", { action: "abonnement", session_id: retourAbo }).then(function () {
        if (statut) { statut.hidden = false; statut.className = "form-status is-ok"; statut.textContent = "C'est activé : tes parcours d'examen sont ouverts. Ton abonnement est dans ton compte (« Mon abonnement »).";
          if (attenteLire()) statut.insertAdjacentHTML("beforeend", ' <a href="' + esc(link("pack-candidat-libre/mon-parcours/")) + '">Retrouver la boucle que tu as dessinée</a>'); }
      }).catch(function (e) {
        if (statut) { statut.hidden = false; statut.className = "form-status is-error"; statut.textContent = e.message; }
      });
    }
    if (retourAbo && !auth.session() && statut) {
      statut.hidden = false;
      statut.innerHTML = 'Paiement reçu. <a href="' + esc(lienCompte("pack-candidat-libre/parcours/")) + '">Connecte-toi avec le compte qui a payé</a> pour ouvrir tes parcours.';
    }
    if (gratuit || !auth.session()) depart();
    else {
      verifierAbo().then(function () { return appel({ action: "parcours" }); }).then(function () {
        mode = "complet";
        if (vente) vente.hidden = true;  // il a déjà le pack : plus besoin de le lui vendre
        depart();
      }).catch(function (e) {
        if (e.status === 402 && statut) {
          statut.hidden = false;
          statut.textContent = "Ton compte n'a pas encore les parcours : voici un aperçu gratuit. Les parcours en entier sont dans la formule Pack complet, sans engagement.";
        }
        depart();
      });
    }
    function chargerApercu(id) {
      var n = ++demandeApercu;
      etatEl.textContent = "Chargement de l'aperçu…";
      etatEl.className = "form-status";
      if (arreterGuidage) arreterGuidage();
      if (vueActuelle) { vueActuelle.detruire(); vueActuelle = null; }
      zone.innerHTML = "";
      callFn("compte", { action: "parcours", id: id, apercu: true }).then(function (j) {
        if (n !== demandeApercu) return;  // un autre centre a été choisi entre-temps
        etatEl.textContent = "";
        dessinerApercu((j.centre || {}).donnees || {}, id);
        atoutsGeneraux(false);
      }).catch(function (e) { if (n === demandeApercu) { setStatus(etatEl, false, e.message); atoutsGeneraux(true); } });
    }
    function pluriel(nb, un, plusieurs) { return nb + " " + (nb > 1 ? plusieurs : un); }
    // « de Évry » -> « d'Évry », « de Le Havre » -> « du Havre », « à Le Havre » -> « au Havre »
    function deVille(v) {
      if (/^Les /.test(v)) return "des " + v.slice(4);
      if (/^Le /.test(v)) return "du " + v.slice(3);
      return (/^[aeiouyàâäéèêëîïôöûùüh]/i.test(v) ? "d'" : "de ") + v;
    }
    function aVille(v) {
      if (/^Les /.test(v)) return "aux " + v.slice(4);
      if (/^Le /.test(v)) return "au " + v.slice(3);
      return "à " + v;
    }
    // la liste générale « Avec le pack » est remplacée par les vrais chiffres du centre quand l'aperçu est là
    function atoutsGeneraux(montrer) {
      $all(".parcours-atouts-titre, .parcours-section > .parcours-atouts", sec).forEach(function (el) { el.hidden = !montrer; });
    }
    function dessinerApercu(d, cid) {
      var c = d.centre || {}, p0 = (d.parcours || [])[0] || {}, liste = d.liste || [];
      var items = (p0.points || []).concat(p0.etapes || []).sort(function (a, b) { return a.d - b.d; });
      var n = liste.length, mins = liste.map(function (p) { return +p.min || 0; });
      var tot = {};
      liste.forEach(function (p) { var r = p.resume || {}; Object.keys(r).forEach(function (k) { tot[k] = (tot[k] || 0) + (+r[k] || 0); }); });
      var ville = c.ville || "", reste = Math.max(0, (+p0.km || 0) - (+d.metres || 0) / 1000);
      var boutons = '<a class="btn btn-signal" href="' + esc(link("pack-candidat-libre/") + "?formule=parcours#acheter") + '">Débloquer les ' + n + " parcours · " + esc(prixPack) + "</a>" +
        (auth.session() ? "" : '<a class="btn btn-ghost" href="' + esc(lienCompte("pack-candidat-libre/parcours/#centre-" + cid)) + '">Je suis déjà abonné</a>');
      var cartes = [[n > 1 ? n + " parcours guidés" : "1 parcours guidé",
        (mins.length ? "de " + Math.min.apply(null, mins) + " à " + Math.max.apply(null, mins) + " min, " : "") + "à la voix, du départ jusqu'au retour au centre", "voix"]];
      if (tot.giratoire) cartes.push([pluriel(tot.giratoire, "giratoire", "giratoires"), "avec le numéro de la sortie à prendre", "giratoire"]);
      if ((tot.stop || 0) + (tot.cedez || 0)) cartes.push([pluriel((tot.stop || 0) + (tot.cedez || 0), "stop ou cédez-le-passage", "stops et cédez-le-passage"), "avec ce qu'il faut faire à chaque fois", "stop"]);
      if (tot.priorite) cartes.push([pluriel(tot.priorite, "priorité à droite", "priorités à droite"), "là où aucun panneau n'est connu : à vérifier sur place", "priorite"]);
      if (tot.feux) cartes.push([pluriel(tot.feux, "feu", "feux"), "sur l'ensemble des parcours", "feux"]);
      if (tot.insertion) cartes.push([pluriel(tot.insertion, "insertion sur voie rapide", "insertions sur voie rapide"), "pour t'entraîner à prendre de la vitesse", "insertion"]);
      cartes.push(["Les pièges du secteur", "numérotés sur la carte, à revoir avant en Street View", "piege"]);
      var VOIX = '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M7 15h7l9-7v24l-9-7H7z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/>' +
        '<path d="M28 14a8 8 0 0 1 0 12M32 10a13 13 0 0 1 0 20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>';
      var cartesHtml = cartes.map(function (x) {
        var ico = x[2] === "voix" ? VOIX : x[2] === "piege" ? '<img src="' + esc(ROOT + "assets/panneaux/A14.svg") + '" alt="" width="40" height="40">' : panneauParcours(x[2], 40);
        return "<li>" + ico + "<div><strong>" + esc(x[0]) + "</strong><span>" + esc(x[1]) + "</span></div></li>";
      }).join("");
      var lis = liste.map(function (p, i) {
        var r = p.resume || {};
        var puces = PARCOURS_RESUME.filter(function (x) { return r[x[0]]; }).map(function (x) {
          return "<li>" + panneauParcours(x[0], 18) + r[x[0]] + " " + (r[x[0]] > 1 ? x[2] : x[1]) + "</li>";
        }).join("");
        return '<li class="' + (i === 0 ? "ap-ouvert" : "ap-ferme") + '"><span class="ap-ico">' + cadenasParcours(20, i === 0) + "</span><div><strong>" + esc(p.nom || "Parcours " + (i + 1)) +
          '</strong><span class="small"> · ' + km.format(+p.km || 0) + " km · environ " + (+p.min || 0) + " min" + (i === 0 ? " · le début en aperçu" : "") + "</span>" +
          (puces ? '<ul class="parcours-resume">' + puces + "</ul>" : "") + "</div></li>";
      }).join("");
      zone.innerHTML = '<div class="parcours-tete"><p><strong>' + esc(c.ville || "") + "</strong>" + (c.lieu ? " · " + esc(c.lieu) : "") + "</p>" +
        (c.precision && c.precision !== "housenumber" ? '<p class="small">Point de départ approximatif : la rue du centre, sans numéro. Le vrai départ peut être un peu plus loin.</p>' : "") +
        "</div>" +
        '<div class="apercu"><p class="apercu-titre"><span class="apercu-pastille">Aperçu gratuit</span> Le début du parcours 1, sur la vraie carte : ' +
        distance(+d.metres || 0) + " sur " + km.format(+p0.km || 0) + " km.</p>" +
        '<div class="parcours-carte"><div class="guidage apercu-guidage" role="region" aria-label="Essai du guidage rue par rue">' +
        '<div class="gd-haut"><span class="gd-ico" aria-hidden="true"></span><span class="gd-textes"><span class="gd-dist"></span><span class="gd-txt" aria-live="polite"></span></span><span class="gd-num"></span></div>' +
        '<div class="gd-boutons"><button type="button" data-a="prec">← Précédent</button><button type="button" data-a="suiv">Suivant →</button>' +
        '<button type="button" data-a="voix" aria-pressed="false">Écouter</button></div>' +
        '<p class="gd-info gd-voix" aria-live="polite"></p></div>' +
        '<div class="parcours-map" role="region" aria-label="Aperçu du parcours 1 autour du centre"></div></div>' +
        '<p class="small parcours-legende"><span class="pl-item"><span class="pl-bleu"></span>le début du parcours 1</span>' +
        '<span class="pl-item">' + cadenasParcours(16) + "la suite, avec l'abonnement</span>" +
        ((d.zone || []).length ? '<span class="pl-item">' + panneauParcours("stop", 16) + "en zoomant : les panneaux autour du départ</span>" : "") +
        '<span class="pl-item">touche un panneau pour savoir quoi faire</span></p>' +
        '<div class="apercu-verrou"><span class="av-ico">' + cadenasParcours(34) + "</span><div><h3>" + esc(ville ? (n > 1 ? "Les " + n + " parcours " : "Le parcours ") + deVille(ville) : (n > 1 ? "Les " + n + " parcours de ton centre" : "Le parcours de ton centre")) +
        (n > 1 ? " sont prêts" : " est prêt") + "</h3><p>Tu viens de voir le début du parcours 1. Avec le Pack complet (sans engagement) : " + (n > 1 ? "les " + n + " parcours en entier" : "le parcours en entier") +
        ", le guidage à la voix du départ jusqu'au retour, les pièges du secteur numérotés, et Apprendre à conduire pour créer tes parcours depuis chez toi.</p>" +
        '<div class="rank-actions">' + boutons + "</div></div></div>" +
        '<h3 class="apercu-h">Ce que tu débloques ' + esc(ville ? aVille(ville) : "pour ce centre") + '</h3><ul class="parcours-atouts apercu-chiffres">' + cartesHtml + "</ul>" +
        (n ? '<h3 class="apercu-h">' + (n > 1 ? "Les " + n + " parcours de ce centre" : "Le parcours de ce centre") + '</h3><ol class="apercu-liste">' + lis + "</ol>" : "") +
        "</div>";
      var conteneur = $(".parcours-map", zone), bandeau = $(".apercu-guidage", zone);
      var bPrec = $('[data-a="prec"]', bandeau), bSuiv = $('[data-a="suiv"]', bandeau), bVoix = $('[data-a="voix"]', bandeau);
      var k = 0, voix = false;
      function arrondi(m) { return m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50; }
      function dire(txt) {
        if (!voix) return;
        voixDire(txt, false, function () { $(".gd-voix", bandeau).textContent = VOIX_AIDE; });
      }
      function montrer(bouger) {
        var fini = k >= items.length, e = items[k] || {}, avant = items[k - 1];
        if (fini) {
          $(".gd-ico", bandeau).innerHTML = cadenasParcours(40);
          $(".gd-dist", bandeau).textContent = "La suite est dans l'abonnement";
          $(".gd-txt", bandeau).textContent = "Le parcours 1 continue sur " + km.format(reste) + " km" + (n > 1 ? ", puis " + pluriel(n - 1, "autre parcours", "autres parcours") : "") + ".";
          $(".gd-num", bandeau).textContent = "";
          if (bouger && vueActuelle && d.fin) { vueActuelle.curseur(d.fin[0], d.fin[1]); vueActuelle.centrer(d.fin[0], d.fin[1], 16); }
          dire("La suite du parcours est dans l'abonnement.");
        } else {
          var dist = avant ? e.d - avant.d : 0;
          $(".gd-ico", bandeau).innerHTML = iconeEtapeParcours(e);
          $(".gd-dist", bandeau).textContent = e.t === "depart" ? "Départ" : dist >= 30 ? arrondi(dist) + " m" : "Maintenant";
          $(".gd-txt", bandeau).textContent = e.txt || "";
          $(".gd-num", bandeau).textContent = (k + 1) + " / " + items.length + " de l'aperçu";
          if (bouger && vueActuelle) { vueActuelle.curseur(e.x, e.y); vueActuelle.centrer(e.x, e.y, 17); }
          dire(phraseParcours(e, dist));
        }
        bPrec.disabled = k === 0;
        bSuiv.disabled = fini;
      }
      bandeau.addEventListener("click", function (ev) {
        var b = ev.target.closest("button[data-a]");
        if (!b) return;
        var a = b.getAttribute("data-a");
        if (voix || a === "voix") voixDebloquer();
        if (a === "prec") k = Math.max(0, k - 1);
        if (a === "suiv") k = Math.min(items.length, k + 1);
        if (a === "voix") {
          voix = !voix && voixDispo();
          etiquetteVoix(b, voix);
          $(".gd-voix", bandeau).textContent = !voixDispo() ? "Pas de voix sur cet appareil : lis les étapes à l'écran." :
            voix && APPAREIL_APPLE ? ASTUCE_SON : "";
          if (!voix && voixDispo()) window.speechSynthesis.cancel();
        }
        montrer(a !== "voix");
      });
      montrer(false);
      chargerLeaflet().then(function (L) {
        if (!zone.contains(conteneur)) return;  // un autre centre a été choisi pendant le chargement de la carte
        vueActuelle = vueLeaflet(L, conteneur, d, []);
        vueActuelle.choisir(0);
      }).catch(function () {
        conteneur.classList.add("parcours-map-vide");
        conteneur.innerHTML = '<p class="note">La carte ne s\'affiche pas sur cet appareil. Les étapes du début du parcours restent dans le bandeau ci-dessus.</p>';
      });
    }
    function charger(id) {
      if (mode === "apercu") { chargerApercu(id); return; }
      etatEl.textContent = "Chargement des parcours…";
      etatEl.className = "form-status";
      if (arreterGuidage) arreterGuidage();
      if (vueActuelle) { vueActuelle.detruire(); vueActuelle = null; }
      zone.innerHTML = "";
      appel({ action: "parcours", id: id }).then(function (j) {
        etatEl.textContent = "";
        donneesBrutes = (j.centre || {}).donnees || {};
        var tous = avecPersos(donneesBrutes), mien = queryParam("mien"), rang = 0;
        tous.parcours.forEach(function (p, i) { if (mien && p.perso === mien) rang = i; });
        if (mien && history.replaceState) history.replaceState(null, "", location.pathname + location.hash);
        dessiner(tous, rang);
        majMesListes();
        persoDepuisLien();
      }).catch(function (e) { setStatus(etatEl, false, e.message); });
    }
    var donneesBrutes = null, plansRues = {};  // plan des rues de chaque centre, chargé une fois (tracé rue par rue)
    function chargerRues(cid) {
      if (plansRues[cid]) return plansRues[cid].promesse;
      var promesse = appel({ action: "parcours", id: cid, rues: true }).then(function (j) {
        var plan = planRues(j.rues || {});
        if (!plan.options(null).length) throw new Error("Le plan des rues de ce centre est vide.");
        plansRues[cid].plan = plan;
        return plan;
      });
      plansRues[cid] = { promesse: promesse };
      promesse.catch(function () { delete plansRues[cid]; });
      return promesse;
    }
    function avecPersos(d) {
      var cid = (d.centre || {}).id, liste = persoLire()[cid] || [];
      var base = (d.parcours || []).filter(function (p) { return !p.perso; });
      return Object.assign({}, d, { parcours: base.concat(liste.map(function (x, i) {
        return Object.assign({}, x.p, { perso: x.id, pts: x.pts, rues: x.rues, nom: "Mon parcours d'examen " + (i + 1) + " : " + (x.p.titre || "") });
      })) });
    }
    // quoi = { pts: points touchés (calcul IGN) } ou { rues: carrefours du tracé rue par rue }
    function persoGarder(cid, quoi, p) {
      var t = persoLire(), l = t[cid] || [];
      var cle = JSON.stringify(quoi.pts || quoi.rues);
      if (!l.some(function (x) { return JSON.stringify(x.pts || x.rues) === cle; })) l.push(Object.assign({ id: "p" + Date.now().toString(36), p: p, ville: ((donneesBrutes || {}).centre || {}).ville || "" }, quoi));
      if (l.length > 10) l = l.slice(-10);
      t[cid] = l;
      return persoEcrire(t) ? l.length - 1 : -1;
    }
    // lien partagé : ?perso=x,y;x,y (en mètres autour du centre)#centre-<id>
    function persoDepuisLien() {
      var cid = (donneesBrutes && donneesBrutes.centre || {}).id, r = /[?&]rues=([^&#]+)/.exec(location.search);
      if (r && donneesBrutes) {  // parcours tracé rue par rue : ?rues=<carrefours codés>#centre-<id>
        if (history.replaceState) history.replaceState(null, "", location.pathname + location.hash);
        etatEl.textContent = "Chargement du parcours partagé…";
        chargerRues(cid).then(function (plan) {
          var chem = pointsVersTrace(plan, decoderTrace(decodeURIComponent(r[1])));
          if (!chem) throw new Error("Ce parcours partagé ne correspond plus aux rues du secteur.");
          etatEl.textContent = "";
          var p = parcoursTrace(plan, chem, origineParcours(donneesBrutes));
          persoGarder(cid, { rues: traceVersPoints(plan, chem) }, p);
          var d2 = avecPersos(donneesBrutes);
          dessiner(d2, d2.parcours.length - 1);
        }).catch(function (e) { setStatus(etatEl, false, e.message || "Ce parcours partagé n'a pas pu être chargé."); });
        return;
      }
      var m = /[?&]perso=([^&#]+)/.exec(location.search);
      if (!m || !donneesBrutes) return;
      var pts = decodeURIComponent(m[1]).split(";").map(function (s) { return s.split(",").map(Number); })
        .filter(function (q) { return q.length === 2 && isFinite(q[0]) && isFinite(q[1]); }).slice(0, PERSO_MAX_POINTS);
      if (history.replaceState) history.replaceState(null, "", location.pathname + location.hash);
      if (!pts.length) return;
      etatEl.textContent = "Calcul du parcours partagé…";
      calculerPerso(donneesBrutes, pts).then(function (p) {
        etatEl.textContent = "";
        persoGarder(cid, { pts: pts }, p);
        var d2 = avecPersos(donneesBrutes);
        dessiner(d2, d2.parcours.length - 1);
      }).catch(function (e) { setStatus(etatEl, false, e.message); });
    }
    function dessiner(d, iDepart) {
      var ps = d.parcours || [];
      var c = d.centre || {};
      var pieges = piegesParcours(ps);
      var o = origineParcours(d);
      d.signaux = true;  // tous les panneaux du parcours, comme « Apprendre à conduire »
      zone.innerHTML = '<div class="parcours-tete"><p><strong>' + esc(c.ville || "") + "</strong>" + (c.lieu ? " · " + esc(c.lieu) : "") + "</p>" +
        (c.precision && c.precision !== "housenumber" ? '<p class="small">Point de départ approximatif : la rue du centre, sans numéro. Le vrai départ peut être un peu plus loin.</p>' : "") +
        "</div>" +
        '<div class="parcours-onglets" role="tablist">' + ps.map(function (p, i) {
          // « Parcours 1 : au nord-est, priorités à droite et feux » -> onglet court « Parcours 1 / au nord-est · 23 min »
          var m = /^((?:Mon parcours d'examen|Parcours) \d+)\s*:\s*(.*)$/.exec(p.nom || "") || [null, p.nom || "Parcours " + (i + 1), ""];
          var cote = m[2].split(", ")[0];
          return '<button type="button" role="tab" class="parcours-onglet' + (p.perso ? " perso" : "") + '" data-p="' + i + '" aria-selected="' + (i === 0) + '" title="' + esc(p.nom) + '">' +
            esc(m[1]) + '<span class="sub">' + (cote ? esc(cote) + " · " : "") + p.min + " min</span></button>";
        }).join("") + "</div>" +
        '<div class="perso-barre"><button type="button" class="btn btn-ghost" data-perso-creer hidden>+ Crée ton parcours d\'examen (environ 30 min)</button></div>' +
        '<div class="perso-mode perso-points" hidden><p><strong>Touche la carte</strong> pour choisir les endroits où tu veux passer (' + PERSO_MAX_POINTS +
        ' au plus). Le parcours part du centre, passe par tes points dans l\'ordre et revient au centre, par les vraies rues.</p>' +
        '<p class="perso-compte" aria-live="polite">Aucun point pour l\'instant.</p><div class="perso-boutons"><button type="button" class="btn btn-signal" data-pm="calculer" disabled>Calculer mon parcours</button>' +
        '<button type="button" class="btn btn-ghost" data-pm="annuler" disabled>Retirer le dernier point</button><button type="button" class="btn btn-ghost" data-pm="quitter">Quitter</button></div>' +
        '<p class="form-status perso-etat" aria-live="polite"></p>' +
        '<p class="small perso-autre" hidden><button type="button" class="lien" data-pm="rues">Ou trace-le toi-même, rue par rue</button></p></div>' +
        '<div class="guidage-lancer"><button type="button" class="btn btn-signal gps-demarrer" data-guidage="gps">' +
        '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 11l18-8-8 18-2-8z" fill="currentColor"/></svg>Démarrer le GPS</button>' +
        '<button type="button" class="btn btn-ghost" data-guidage="etapes">Étape par étape, sans GPS</button>' +
        '<span class="small">La voix t\'annonce chaque virage, puis « Attention, stop dans 100 mètres », les priorités à droite, les feux… ' +
        'Pose le téléphone sur un support, ou le passager le tient : ne le touche pas en conduisant. ' +
        '<strong>Les panneaux passent toujours avant le GPS</strong> : sens interdit, demi-tour interdit, ne la prends jamais.' +
        (APPAREIL_APPLE ? " <strong>Sur iPhone ou iPad, enlève le mode silencieux</strong> : sinon Safari coupe la voix." : "") + '</span></div>' +
        '<div class="parcours-carte">' +
        '<div class="guidage" role="region" aria-label="Guidage rue par rue" hidden><div class="gd-haut"><span class="gd-ico" aria-hidden="true"></span>' +
        '<span class="gd-textes"><span class="gd-dist"></span><span class="gd-txt" aria-live="polite"></span></span><span class="gd-num"></span></div>' +
        '<div class="gd-boutons"><button type="button" data-g="prec">← Précédent</button><button type="button" data-g="suiv">Suivant →</button>' +
        '<button type="button" data-g="voix" aria-pressed="true">Voix activée</button><button type="button" data-g="gps" aria-pressed="false">Suivre ma position</button>' +
        '<button type="button" data-g="stop">Arrêter</button></div>' +
        '<p class="gd-info" aria-live="polite"></p><p class="gd-info gd-voix" aria-live="polite"></p></div>' +
        '<div class="parcours-map" role="region" aria-label="Carte du parcours autour du centre"></div></div>' +
        // tracé rue par rue (plan des rues du robot), SOUS la carte : ce qui change ici ne fait jamais bouger la carte
        '<div class="perso-mode perso-trace" hidden><p class="perso-compte trace-compteur">0 min · 0 km</p>' +
        '<p class="form-status trace-etat" aria-live="polite"></p><div class="perso-boutons">' +
        '<button type="button" class="btn btn-ghost" data-tm="retour" disabled>↶ Retour</button>' +
        '<button type="button" class="btn btn-ghost" data-tm="aide" aria-expanded="false">Aide-moi</button>' +
        '<button type="button" class="btn btn-ghost" data-tm="rentrer" disabled>Ramène-moi au centre</button>' +
        '<button type="button" class="btn btn-signal" data-tm="fin" disabled>Terminer</button>' +
        '<button type="button" class="btn btn-ghost" data-tm="quitter">Quitter</button></div>' +
        '<div class="trace-aide" role="region" aria-label="Aide pour choisir la prochaine rue" hidden></div>' +
        '<p class="small perso-autre"><button type="button" class="lien" data-tm="points">Ou laisse-nous tracer : touche seulement les endroits où tu veux passer</button></p></div>' +
        '<p class="small parcours-legende"><span class="pl-item"><span class="pl-bleu"></span>le parcours choisi</span>' +
        (ps.length > 1 ? '<span class="pl-item"><span class="pl-rouge"></span>les rues des autres parcours</span>' : "") +
        (pieges.length ? '<span class="pl-item"><span class="pl-num">1</span>les pièges du secteur</span>' : "") +
        ((d.zone || []).length ? '<span class="pl-item">' + panneauParcours("stop", 16) + "en zoomant : passages piétons, priorités, limitations et panneaux du secteur</span>" : "") +
        '<span class="pl-item">touche un panneau pour savoir quoi faire</span></p>' +
        '<div class="parcours-detail"></div>' +
        (pieges.length ? '<section class="parcours-pieges" aria-labelledby="pieges-titre"><h3 id="pieges-titre">Les pièges du secteur</h3>' +
          '<p class="small">Les endroits les plus délicats de tes parcours, numérotés comme sur la carte. Regarde-les avant en Street View.</p><ol>' +
          pieges.map(function (q, k) {
            var avant = pieges.slice(0, k).filter(function (r) { return r.t === q.t; })[0];
            var conseil = avant ? "Même conseil qu'au n° " + avant.num + "." : PARCOURS_CONSEILS[q.t] || q.txt || "";
            return '<li><span class="pg-num" aria-hidden="true">' + q.num + "</span>" + panneauParcours(q.t, 32) +
              '<div><strong>' + esc((PARCOURS_TYPES[q.t] || [, ""])[1]) + "</strong>" +
              '<span class="small"> · parcours ' + q.parcours.map(function (i) { return i + 1; }).join(", ") + "</span>" +
              (q.t === "giratoire" && q.txt ? "<p>" + esc(q.txt) + "</p>" : "") +
              "<p>" + esc(conseil) + "</p>" +
              '<p class="pg-liens"><button type="button" class="lien" data-x="' + (+q.x) + '" data-y="' + (+q.y) + '">Voir sur la carte</button>' +
              (o ? ' · <a href="' + esc(lienStreetView(o, q.x, q.y)) + '" target="_blank" rel="noopener">Voir dans Street View</a>' : "") + "</p></div></li>";
          }).join("") + "</ol></section>" : "") +
        (d.genere_le ? '<p class="small">Parcours calculés le ' + esc(new Date(d.genere_le).toLocaleDateString("fr-FR")) + " avec les données d'OpenStreetMap.</p>" : "");
      var conteneur = $(".parcours-map", zone);
      var actif = 0, itemsActifs = [];
      var reduit = matchMedia("(prefers-reduced-motion: reduce)").matches;
      function versCarte(x, y) {
        vueActuelle.centrer(x, y);
        conteneur.scrollIntoView({ block: "center", behavior: reduit ? "auto" : "smooth" });
      }
      function brancher(vue) {
        vueActuelle = vue;
        $all(".parcours-onglet", zone).forEach(function (b) {
          b.addEventListener("click", function () { choisir(+b.getAttribute("data-p")); });
        });
        $all(".parcours-pieges button[data-x]", zone).forEach(function (b) {
          b.addEventListener("click", function () { versCarte(+b.getAttribute("data-x"), +b.getAttribute("data-y")); });
        });
        if (vue.peutCreer && o && (d.carte || {}).depart && donneesBrutes) $("[data-perso-creer]", zone).hidden = false;
        if (ps.length) choisir(Math.max(0, Math.min(ps.length - 1, iDepart || 0)));
      }

      // ---- guidage rue par rue, avec la voix (synthèse vocale du navigateur) et, si on veut, la position GPS
      var bandeau = $(".guidage", zone), gd = null;
      var iconeEtape = iconeEtapeParcours;
      function arrondi(m) { return m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50; }
      var phrase = phraseParcours;
      // iPhone / iPad : la voix du navigateur se tait en mode silencieux ; « playback » la fait passer comme une vidéo
      // (Safari 17 et plus), et on ne coupe une phrase en cours qu'avec une petite pause (sinon Safari perd la suivante).
      function parler(txt, attendre) {
        if (!gd || !gd.voix) return;
        voixDire(txt, attendre, function () { if (gd && gd.voix) $(".gd-voix", bandeau).textContent = VOIX_AIDE; });
      }
      function info(txt) { $(".gd-info", bandeau).textContent = txt || ""; }
      function montrer(dist) {
        var e = gd.items[gd.i];
        if (!e) return;
        $(".gd-ico", bandeau).innerHTML = iconeEtape(e);
        $(".gd-dist", bandeau).textContent = e.t === "depart" ? "Départ" : dist >= 30 ? arrondi(dist) + " m" : "Maintenant";
        $(".gd-txt", bandeau).textContent = e.txt || "";
        $(".gd-num", bandeau).textContent = (gd.i + 1) + " / " + gd.items.length;
      }
      function aller(k) {
        if (!gd) return;
        k = Math.max(0, Math.min(gd.items.length - 1, k));
        gd.i = k;
        var e = gd.items[k], avant = gd.items[k - 1];
        var dist = avant ? e.d - avant.d : 0;
        montrer(dist);
        parler(phrase(e, dist));
        if (gd.gps) { gd.s = avant ? avant.d : 0; gd.dits = {}; }  // « Suivant » en suivant la position : on repart de là
        if (vueActuelle) { vueActuelle.curseur(e.x, e.y); vueActuelle.centrer(e.x, e.y, 16); }
      }
      // Le tracé du parcours, en mètres, avec la distance depuis le départ à chaque point (pour savoir où on en est)
      function trace(p, items) {
        var pts = [], x = 0, y = 0, re = /([Ml])(-?\d+) (-?\d+)/g, m;
        while ((m = re.exec(p.d || ""))) {
          if (m[1] === "M") { x = +m[2]; y = +m[3]; } else { x += +m[2]; y += +m[3]; }
          pts.push([x, y]);
        }
        var cum = [0];
        for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        var total = (items[items.length - 1] || {}).d || cum[cum.length - 1] || 1;
        var k = cum[cum.length - 1] ? total / cum[cum.length - 1] : 1;  // le tracé est un peu simplifié : on recale sur les étapes
        return { pts: pts, cum: cum.map(function (c) { return c * k; }) };
      }
      function projeter(tr, x, y, debut, fin) {
        var mieux = { dist: Infinity, s: 0 };
        for (var i = 1; i < tr.pts.length; i++) {
          if (tr.cum[i] < debut || tr.cum[i - 1] > fin) continue;
          var a = tr.pts[i - 1], b = tr.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
          var t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
          var d = Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y);
          if (d < mieux.dist) mieux = { dist: d, s: tr.cum[i - 1] + t * (tr.cum[i] - tr.cum[i - 1]) };
        }
        return mieux;
      }
      var TOURNANTS = { droite: 1, gauche: 1, giratoire: 1, droit: 1, arrivee: 1 };
      function arreterGps() {
        if (gd && gd.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(gd.watch);
        if (gd) { gd.watch = null; gd.gps = false; }
        if (vueActuelle) vueActuelle.position(null);
        var b = $('[data-g="gps"]', bandeau);
        if (b) b.setAttribute("aria-pressed", "false");
      }
      function suivreGps() {
        if (!navigator.geolocation) { info("Cet appareil ne donne pas sa position : avance avec « Suivant »."); return; }
        if (!o) { info("Position impossible à placer sur ce parcours : avance avec « Suivant »."); return; }
        gd.gps = true;
        gd.tr = trace(ps[actif], gd.items);
        gd.s = gd.i > 0 ? gd.items[gd.i - 1].d : 0;
        gd.dits = {};
        $('[data-g="gps"]', bandeau).setAttribute("aria-pressed", "true");
        info("Recherche de ta position… Laisse l'écran allumé.");
        gd.watch = navigator.geolocation.watchPosition(function (pos) {
          if (!gd) return;
          var xy = xyParcours(o, pos.coords.latitude, pos.coords.longitude);
          if (vueActuelle) vueActuelle.position(xy[0], xy[1], true);
          // où en est-on sur le parcours ? d'abord un peu avant et après l'endroit précédent (une boucle peut se croiser)
          var r = projeter(gd.tr, xy[0], xy[1], gd.s - 100, gd.s + 1200);
          if (r.dist > 60) {
            var r2 = projeter(gd.tr, xy[0], xy[1], -Infinity, Infinity);
            if (r2.dist + 20 < r.dist) r = r2;
          }
          if (r.dist > 60) {
            if (!gd.surParcours) {
              info("Rends-toi au départ du parcours (à " + arrondi(r.dist) + " m) : le guidage commence dès que tu y es." +
                (pos.coords.accuracy > 60 ? " (Position encore imprécise.)" : ""));
              if (!gd.ditDepart && pos.coords.accuracy < 60) { gd.ditDepart = true; parler("Rends-toi au départ du parcours. Le guidage commence dès que tu y es.", true); }
              return;
            }
            info("Tu es à " + arrondi(r.dist) + " m du parcours : rejoins-le, le guidage reprendra." +
              (pos.coords.accuracy > 60 ? " (Position encore imprécise.)" : ""));
            if (!gd.ditHors && pos.coords.accuracy < 60) { gd.ditHors = true; parler("Tu es sorti du parcours."); }
            return;
          }
          gd.surParcours = true;
          gd.ditHors = false;
          info("");
          gd.s = r.s;
          // la prochaine étape, et ce qu'il faut annoncer dans les 260 prochains mètres
          var k = 0;
          while (k < gd.items.length - 1 && gd.items[k].d <= gd.s + 8) k++;
          if (k !== gd.i) {
            gd.i = k;
            if (vueActuelle) vueActuelle.curseur(gd.items[k].x, gd.items[k].y);
          }
          var dire = [];
          for (var j = k; j < gd.items.length && gd.items[j].d - gd.s <= 260; j++) {
            var e = gd.items[j], dist = e.d - gd.s;
            if (TOURNANTS[e.t]) {
              if (dist <= 45 && !gd.dits[j + "p"]) { gd.dits[j + "p"] = gd.dits[j + "l"] = 1; dire.push(e.txt); }
              else if (dist > 45 && dist <= 260 && !gd.dits[j + "l"]) { gd.dits[j + "l"] = 1; dire.push(phrase(e, dist)); }
            } else if (dist <= 120 && !gd.dits[j + "e"]) { gd.dits[j + "e"] = 1; dire.push(phrase(e, dist)); }
          }
          if (dire.length) parler(dire.join(" "), true);
          montrer(gd.items[k].d - gd.s);
        }, function (err) {
          info(err.code === 1 ? "Position refusée. Sur iPhone et iPad : Réglages > Confidentialité et sécurité > Service de localisation > " +
            "« Sites web Safari » (ou « Chrome » si tu es sur Chrome) > « Lorsque l'app est active ». Puis recharge la page et touche de nouveau " +
            "« Démarrer le GPS ». En attendant, avance avec « Suivant »." :
            "Position perdue pour l'instant (tunnel, bâtiments…) : le guidage reprend dès qu'elle revient.");
          if (err.code === 1) arreterGps();  // un signal perdu un moment n'arrête pas le guidage
        }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
      }
      function lancerGuidage(ev) {
        var avecGps = !!(ev && ev.currentTarget && ev.currentTarget.getAttribute("data-guidage") === "gps");
        if (arreterGuidage) arreterGuidage();
        gd = { items: itemsActifs.slice(), i: 0, voix: voixDispo(), gps: false, watch: null, annonce: -1 };
        voixDebloquer();  // pendant le toucher sur « Lancer le guidage » : sinon iPhone et iPad gardent la voix muette
        bandeau.hidden = false;
        etiquetteVoix($('[data-g="voix"]', bandeau), gd.voix);
        info("");
        $(".gd-voix", bandeau).textContent = !gd.voix ? "Pas de voix sur cet appareil : lis les étapes à l'écran." :
          APPAREIL_APPLE ? ASTUCE_SON : "";
        if (navigator.wakeLock) navigator.wakeLock.request("screen").then(function (w) { if (gd) gd.veille = w; else w.release(); }).catch(function () {});
        $(".guidage-lancer", zone).hidden = true;
        arreterGuidage = function () {
          arreterGps();
          if ("speechSynthesis" in window) { try { speechSynthesis.cancel(); } catch (err) { /* rien */ } }
          if (gd && gd.veille) { try { gd.veille.release(); } catch (err) { /* rien */ } }
          gd = null;
          arreterGuidage = null;
          bandeau.hidden = true;
          var l = $(".guidage-lancer", zone);
          if (l) l.hidden = false;
          if (vueActuelle) vueActuelle.curseur(null);
        };
        bandeau.scrollIntoView({ block: "start", behavior: reduit ? "auto" : "smooth" });
        aller(0);
        if (avecGps) suivreGps();  // même toucher : Safari demande la position tout de suite
      }
      $all("[data-guidage]", zone).forEach(function (b) {
        b.addEventListener("click", function (ev) {
          if (b.getAttribute("data-guidage") !== "gps" || !o) { lancerGuidage(ev); return; }
          // GPS plein écran (carte inclinée, trajet jusqu'au centre puis le parcours) ; sans carte 3D : le GPS habituel
          if (arreterGuidage) arreterGuidage();
          ouvrirNavigation({ o: o, parcours: ps[actif], items: itemsActifs.slice(), depart: (d.carte || {}).depart,
            decor: decorParcours(ps[actif]), limites: ps[actif].limites,
            secours: function () { lancerGuidage({ currentTarget: b }); } });
        });
      });
      bandeau.addEventListener("click", function (ev) {
        var b = ev.target.closest("[data-g]");
        if (!b || !gd) return;
        var g = b.getAttribute("data-g");
        if (g !== "stop" && (gd.voix || g === "voix")) voixDebloquer();
        if (g === "prec") aller(gd.i - 1);
        else if (g === "suiv") aller(gd.i + 1);
        else if (g === "stop") arreterGuidage();
        else if (g === "voix") {
          gd.voix = !gd.voix && voixDispo();
          etiquetteVoix(b, gd.voix);
          if (!gd.voix) { if (voixDispo()) speechSynthesis.cancel(); $(".gd-voix", bandeau).textContent = ""; }
          else { if (APPAREIL_APPLE) $(".gd-voix", bandeau).textContent = ASTUCE_SON; parler(phrase(gd.items[gd.i], 0)); }
        } else if (g === "gps") {
          if (gd.gps) { arreterGps(); info(""); } else suivreGps();
        }
      });

      // ---- « Crée ton propre parcours » : rue par rue (par défaut) ou en touchant des points (calcul IGN)
      var cid = (c.id || (donneesBrutes && (donneesBrutes.centre || {}).id) || "");
      var boutonCreer = $("[data-perso-creer]", zone);
      var persoPts = [], persoMode = $(".perso-points", zone), persoEtat = $(".perso-etat", zone);
      var traceMode = $(".perso-trace", zone), traceEtat = $(".trace-etat", zone), traceAide = $(".trace-aide", zone);
      var tr = null;  // { plan, chem: [arcs], pas: [nombre d'arcs ajoutés à chaque geste], aide: bool, quitter: bool }
      function persoMaj() {
        // une seule ligne de texte, toujours là : la carte ne bouge pas sous le doigt quand on ajoute un point
        $(".perso-compte", persoMode).textContent = !persoPts.length ? "Aucun point pour l'instant." :
          persoPts.length + (persoPts.length > 1 ? " points choisis" : " point choisi") + " (" + PERSO_MAX_POINTS + " au plus)";
        $('[data-pm="calculer"]', zone).disabled = !persoPts.length;
        $('[data-pm="annuler"]', zone).disabled = !persoPts.length;
        if (vueActuelle) vueActuelle.marques(persoPts);
      }
      function persoQuitter() {
        persoPts = [];
        tr = null;
        persoMode.hidden = true;
        traceMode.hidden = true;
        traceAide.hidden = true;
        boutonCreer.hidden = false;
        if (vueActuelle) { vueActuelle.surClic(null); vueActuelle.marques([]); vueActuelle.trace(null); }
      }
      function modePoints() {
        tr = null;
        traceMode.hidden = true;
        traceAide.hidden = true;
        vueActuelle.trace(null);
        persoPts = [];
        persoMode.hidden = false;
        persoEtat.textContent = "";
        $(".perso-autre", persoMode).hidden = !(plansRues[cid] && plansRues[cid].plan);
        persoMaj();
        vueActuelle.surClic(function (x, y) {
          if (persoPts.length >= PERSO_MAX_POINTS) { setStatus(persoEtat, false, PERSO_MAX_POINTS + " points au plus."); return; }
          persoPts.push([Math.round(x), Math.round(y)]);
          persoEtat.textContent = "";
          persoMaj();
        });
      }
      // ---- tracé rue par rue
      var TRACE_AIDE = "Touche une rue en vert pour avancer, ou une rue plus loin pour y aller par le plus court chemin.";
      function traceDire(ok, txt) {
        traceEtat.className = "form-status trace-etat" + (ok === false ? " is-error" : ok ? " is-ok" : "");
        traceEtat.textContent = txt || TRACE_AIDE;
      }
      function traceTemps() { return tr.chem.reduce(function (t, e) { return t + tr.plan.temps(e); }, 0); }
      function traceMaj(message) {
        var plan = tr.plan, chem = tr.chem, ep = chem.length ? chem[chem.length - 1] : null;
        var n = ep === null ? plan.depart : plan.vers(ep), auCentre = chem.length && n === plan.depart;
        var t = traceTemps() / 60, m = chem.reduce(function (s, e) { return s + plan.longueur(e); }, 0);
        $(".trace-compteur", zone).textContent = Math.round(t) + " min · " + km.format(Math.round(m / 100) / 10) + " km" +
          (chem.length && !auCentre ? " · retour : " + Math.max(1, Math.round(plan.retour[n] / 60)) + " min" : "");
        $('[data-tm="retour"]', zone).disabled = !tr.pas.length;
        $('[data-tm="rentrer"]', zone).disabled = !chem.length || auCentre;
        $('[data-tm="fin"]', zone).disabled = chem.length < 2;
        var aide = conseilsTrace(plan, chem), opts = aide.liste;
        if (message) traceDire(message[0], message[1]);
        else if (auCentre) traceDire(true, "Tu es revenu au centre : touche « Terminer », ou continue.");
        else if (t + plan.retour[n] / 60 >= 35) traceDire(null, "Avec le retour, tu dépasses 35 minutes : l'examen dure environ 30 minutes. Touche « Ramène-moi au centre ».");
        else if (t >= 20 && !tr.aide) traceDire(null, aide.conseil);
        else if (!opts.length) traceDire(false, "Plus aucune rue possible d'ici : touche « Retour ».");
        else traceDire(null, "");
        var p = plan.N[n];
        vueActuelle.trace({
          chemin: chem.reduce(function (l, e) { return l.concat(plan.pts(e).slice(1)); }, chem.length ? [plan.N[plan.depart]] : []),
          position: chem.length ? p : null,
          options: opts.map(function (o, i) {
            return { e: o.e, pts: plan.pts(o.e), num: tr.aide ? i + 1 : 0, conseille: tr.aide && o.conseille, deja: o.tags.indexOf("déjà prise") >= 0 };
          })
        });
        // l'aide : une carte par rue possible, par-dessus le bas de la carte (rien ne bouge au-dessus)
        traceAide.hidden = !tr.aide;
        $('[data-tm="aide"]', zone).setAttribute("aria-expanded", String(!!tr.aide));
        $('[data-tm="aide"]', zone).textContent = tr.aide ? "Fermer l'aide" : "Aide-moi";
        if (tr.aide) {
          traceAide.innerHTML = '<p class="ta-tete">' + esc(aide.conseil) + "</p>" +
            '<ol class="ta-liste">' + opts.map(function (o, i) {
              return '<li' + (o.conseille ? ' class="ta-conseille"' : "") + '><span class="ta-num" aria-hidden="true">' + (i + 1) + '</span><div>' +
                "<strong>" + esc(o.dir.charAt(0).toUpperCase() + o.dir.slice(1)) + "</strong>" + (o.rue ? ", " + esc(o.rue) : "") +
                (o.conseille ? ' <span class="ta-badge">Conseillé</span>' : "") +
                '<span class="small">' + esc(o.contenu.length ? "Dans les 400 m : " + o.contenu.join(", ") : "Rue calme sur 400 m") +
                (o.tags.length ? " · " + esc(o.tags.join(", ")) : "") + '</span></div>' +
                '<button type="button" class="btn btn-ghost" data-prendre="' + i + '">Prendre</button></li>';
            }).join("") + "</ol>";
        }
      }
      // ajoute des rues au tracé (un geste), puis avance tout seul tant qu'il n'y a qu'une seule rue possible
      function tracePrendre(arcs, message) {
        var plan = tr.plan, nb = arcs.length;
        tr.chem = tr.chem.concat(arcs);
        for (var garde = 0; garde < 60; garde++) {
          var ep = tr.chem[tr.chem.length - 1];
          if (plan.vers(ep) === plan.depart) break;
          var o = plan.options(ep);
          if (o.length !== 1 || o[0] === (ep ^ 1)) break;
          tr.chem.push(o[0]);
          nb++;
        }
        tr.pas.push(nb);
        tr.quitter = false;
        $('[data-tm="quitter"]', zone).textContent = "Quitter";
        traceMaj(message);
        var fin = tr.plan.N[tr.plan.vers(tr.chem[tr.chem.length - 1])];
        vueActuelle.voir(fin[0], fin[1]);
      }
      function traceToucher(x, y, tolerance, option) {
        if (!tr) return;
        if (option && option.e != null) { tracePrendre([option.e]); return; }  // flèche touchée
        var plan = tr.plan, ep = tr.chem.length ? tr.chem[tr.chem.length - 1] : null;
        var q = plan.troncProche(x, y, Math.max(15, Math.min(60, tolerance || 30)));
        if (!q) { traceDire(false, "Touche une rue : celles en vert sont celles que tu peux prendre maintenant."); return; }
        var direct = plan.options(ep).filter(function (e) { return plan.tronc(e) === q.i; });
        if (direct.length) { tracePrendre([direct[0]]); return; }
        var ch = plan.chemin(ep, function (e) { return plan.tronc(e) === q.i; });
        if (!ch) { traceDire(false, "Impossible de rejoindre cette rue d'ici (sens interdit, ou rue hors du plan)."); return; }
        tracePrendre(ch, [true, "Tu rejoins cette rue par le plus court chemin. « Retour » pour annuler."]);
      }
      function modeTrace(plan) {
        persoMode.hidden = true;
        vueActuelle.marques([]);
        tr = { plan: plan, chem: [], pas: [], aide: false, quitter: false };
        traceMode.hidden = false;
        $('[data-tm="quitter"]', zone).textContent = "Quitter";
        vueActuelle.surClic(traceToucher);
        traceMaj();
        var p = plan.N[plan.depart];
        vueActuelle.centrer(p[0], p[1], 17);
      }
      boutonCreer.addEventListener("click", function () {
        if (arreterGuidage) arreterGuidage();
        boutonCreer.hidden = true;
        traceMode.hidden = false;
        traceDire(null, "Chargement du plan des rues…");
        conteneur.scrollIntoView({ block: "start", behavior: reduit ? "auto" : "smooth" });
        chargerRues(cid).then(modeTrace).catch(function () {
          // plan des rues pas encore prêt pour ce centre : on garde l'outil avec des points
          traceMode.hidden = true;
          modePoints();
          persoEtat.className = "form-status perso-etat";
          persoEtat.textContent = "Le tracé rue par rue n'est pas encore prêt pour ce centre : touche les endroits où tu veux passer.";
        });
      });
      traceMode.addEventListener("click", function (ev) {
        var b = ev.target.closest("[data-tm]");
        if (!b || !tr) return;
        var a = b.getAttribute("data-tm"), plan = tr.plan, ep = tr.chem.length ? tr.chem[tr.chem.length - 1] : null;
        if (a === "retour" && tr.pas.length) { tr.chem.splice(tr.chem.length - tr.pas.pop()); traceMaj(); }
        else if (a === "aide") { tr.aide = !tr.aide; traceMaj(); }
        else if (a === "points") modePoints();
        else if (a === "rentrer" && ep !== null) {
          var ch = plan.chemin(ep, function (e) { return plan.vers(e) === plan.depart; });
          if (ch) tracePrendre(ch, [true, "Retour au centre ajouté par le plus court chemin. « Retour » pour l'enlever."]);
          else traceDire(false, "Pas de chemin vers le centre d'ici : touche « Retour ».");
        } else if (a === "quitter") {
          if (tr.chem.length > 2 && !tr.quitter) { tr.quitter = true; b.textContent = "Quitter sans garder ?"; return; }
          persoQuitter();
        } else if (a === "fin" && tr.chem.length) {
          var chem = tr.chem.slice();
          if (plan.vers(chem[chem.length - 1]) !== plan.depart) {
            var retour = plan.chemin(chem[chem.length - 1], function (e) { return plan.vers(e) === plan.depart; });
            if (!retour) { traceDire(false, "Pas de chemin vers le centre d'ici : touche « Retour »."); return; }
            chem = chem.concat(retour);
          }
          var p = parcoursTrace(plan, chem, o);
          if (persoGarder(cid, { rues: traceVersPoints(plan, chem) }, p) < 0) {
            traceDire(false, "Impossible de garder le parcours sur cet appareil (navigation privée ?).");
            return;
          }
          var d2 = avecPersos(donneesBrutes);
          dessiner(d2, d2.parcours.length - 1);
        }
      });
      traceAide.addEventListener("click", function (ev) {
        if (!tr) return;
        var b = ev.target.closest("[data-prendre]");
        if (!b) return;
        var c2 = conseilsTrace(tr.plan, tr.chem).liste[+b.getAttribute("data-prendre")];
        if (c2) tracePrendre([c2.e]);
      });
      persoMode.addEventListener("click", function (ev) {
        var b = ev.target.closest("[data-pm]");
        if (!b) return;
        var a = b.getAttribute("data-pm");
        if (a === "annuler") { persoPts.pop(); persoMaj(); }
        else if (a === "quitter") persoQuitter();
        else if (a === "rues" && plansRues[cid] && plansRues[cid].plan) modeTrace(plansRues[cid].plan);
        else if (a === "calculer" && persoPts.length) {
          b.disabled = true;
          persoEtat.className = "form-status perso-etat";
          persoEtat.textContent = "Calcul de ton parcours par les vraies rues…";
          var pts = persoPts.slice();
          calculerPerso(donneesBrutes, pts).then(function (p) {
            if (persoGarder(cid, { pts: pts }, p) < 0) {
              setStatus(persoEtat, false, "Impossible de garder le parcours sur cet appareil (navigation privée ?).");
              b.disabled = false;
              return;
            }
            var d2 = avecPersos(donneesBrutes);
            dessiner(d2, d2.parcours.length - 1);
          }).catch(function (e) { setStatus(persoEtat, false, e.message); b.disabled = false; });
        }
      });
      $(".parcours-detail", zone).addEventListener("click", function (ev) {  // recréé à chaque dessin : pas d'écouteur en double
        var p = ps[actif];
        if (!p || !p.perso) return;
        var msg = $(".perso-msg", zone);
        if (ev.target.closest("[data-perso-suppr]")) {
          var t = persoLire(), cid = (donneesBrutes.centre || {}).id;
          t[cid] = (t[cid] || []).filter(function (x) { return x.id !== p.perso; });
          persoEcrire(t);
          dessiner(avecPersos(donneesBrutes), 0);
        } else if (ev.target.closest("[data-perso-lien]")) {
          var lien = location.origin + location.pathname + (p.rues ? "?rues=" + encodeURIComponent(coderTrace(p.rues)) :
            "?perso=" + encodeURIComponent((p.pts || []).map(function (q) { return q[0] + "," + q[1]; }).join(";"))) +
            "#centre-" + ((donneesBrutes.centre || {}).id || "");
          var fini = function () { setStatus(msg, true, "Lien copié : envoie-le à ton accompagnateur."); };
          if (navigator.share) navigator.share({ title: "Mon parcours d'entraînement (Créno)", url: lien }).catch(function () {});
          else if (navigator.clipboard) navigator.clipboard.writeText(lien).then(fini, function () { msg.textContent = lien; });
          else msg.textContent = lien;
        }
      });

      // parcours sans tous ses panneaux (créé par l'élève, ou calculé avant le 30 décembre 2026) : on les cherche dans OpenStreetMap
      function chercherPanneaux(p) {
        var tr = navTrace(pointsDuTrace(p.d), ((p.etapes || [])[(p.etapes || []).length - 1] || {}).d);
        if (!o || !p.d || p.cherche) return;
        p.cherche = 1;
        chargerOsm(o, tr, true).then(function () {
          fusionnerPanneaux(p, analyserTrace(o, tr, p.etapes));
          if (p.perso) {
            var t = persoLire(), cid = (donneesBrutes && donneesBrutes.centre || {}).id;
            (t[cid] || []).forEach(function (x) { if (x.id === p.perso) ["points", "limites", "resume", "sig"].forEach(function (k) { x.p[k] = p[k]; }); });
            persoEcrire(t);
          }
        }).catch(function (e) { if (window.console) console.warn("Panneaux :", e); p.echec = 1; }).then(function () {
          p.cherche = 0;
          if (panneauxPrets) panneauxPrets(p);  // la carte affichée maintenant (elle a pu être redessinée entre-temps)
        });
      }
      panneauxPrets = function (p) { if (zone.contains(conteneur) && vueActuelle && ps[actif] === p) choisir(actif, true); };
      function choisir(i, maj) {  // maj : seulement les panneaux et le détail, sans bouger la carte ni couper le guidage
        if (!maj && arreterGuidage) arreterGuidage();
        actif = i;
        var p = ps[i];
        $all(".parcours-onglet", zone).forEach(function (b, k) { b.setAttribute("aria-selected", k === i ? "true" : "false"); });
        if (!maj) { vueActuelle.choisir(i); p.echec = 0; }
        if (vueActuelle.signaux) vueActuelle.signaux(p);
        if (!p.sig && !p.echec) chercherPanneaux(p);
        var items = (p.points || []).filter(function (e) { return !e.m; }).concat(p.etapes || []).sort(function (a, b) {
          return a.d - b.d || (a.t === "arrivee") - (b.t === "arrivee") || (PARCOURS_TYPES[b.t] ? 1 : 0) - (PARCOURS_TYPES[a.t] ? 1 : 0);
        });
        itemsActifs = items;
        var puces = pucesParcours(p);
        var nbEtapes = (p.etapes || []).length;
        $(".parcours-detail", zone).innerHTML = '<p class="parcours-nom"><strong>' + esc(p.nom) + "</strong> · " + km.format(p.km) +
          " km · environ " + p.min + " min</p>" + (puces ? '<ul class="parcours-resume">' + puces + "</ul>" : "") +
          (p.sig ? "" : '<p class="small" aria-live="polite">' + (p.echec ? "Les passages piétons et les limitations n'ont pas pu être chargés (serveur occupé). Touche de nouveau le parcours pour réessayer." :
            "Recherche des passages piétons, des ralentisseurs et des limitations…") + "</p>") +
          '<p class="small parcours-duree">Durée estimée à allure prudente, arrêts aux feux et aux stops compris.</p>' +
          (p.perso ? '<div class="perso-actions"><p class="small">' + (p.rueParRue ? "Ton parcours, tracé rue par rue et gardé sur cet appareil. " +
            "Rues, sens uniques, stops, feux et priorités viennent d'OpenStreetMap : vérifie toujours sur place." :
            "Ton parcours, gardé sur cet appareil. Itinéraire calculé par le service de la Géoplateforme (IGN) ; les stops, feux et " +
            "priorités viennent des données du secteur : vérifie toujours sur place.") + "</p>" +
            '<p><button type="button" class="btn btn-ghost" data-perso-lien>Copier le lien pour le partager</button> ' +
            '<button type="button" class="btn btn-ghost" data-perso-suppr>Supprimer ce parcours</button></p><p class="form-status perso-msg" aria-live="polite"></p></div>' : "") +
          '<details class="parcours-details"' + (detailsOuverts ? " open" : "") + '><summary><span class="pd-titre">Voir les détails du parcours' +
          '<span class="sub">' + nbEtapes + " étapes, rue par rue</span></span>" +
          '<svg class="pd-fleche" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 15l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>' +

          '<ol class="parcours-etapes">' + items.map(function (e) {
            var ev = PARCOURS_TYPES[e.t] && e.t !== "giratoire";
            return '<li class="' + (ev ? "pe-evt pe-" + esc(e.t) : "pe-etape") + '"><button type="button" data-x="' + (+e.x) + '" data-y="' + (+e.y) + '">' +
              '<span class="pe-d">' + distance(e.d) + "</span><span>" + (ev ? panneauParcours(e.t, 20) : "") + esc(e.txt) + "</span></button></li>";
          }).join("") + "</ol></details>";
        var det = $(".parcours-details", zone);
        det.addEventListener("toggle", function () { detailsOuverts = det.open; });
        $all(".parcours-etapes button", zone).forEach(function (b) {
          b.addEventListener("click", function () { versCarte(+b.getAttribute("data-x"), +b.getAttribute("data-y")); });
        });
      }
      chargerLeaflet().then(function (L) { brancher(vueLeaflet(L, conteneur, d, pieges)); })
        .catch(function (e) {
          if (window.console) console.warn("Carte interactive indisponible, plan simplifié :", e);
          conteneur.className = "parcours-map";
          brancher(vueSvg(conteneur, d));
        });
    }
  }

  /* ---------- « Crée ton parcours » : une boucle depuis n'importe où (demande de William, 30 décembre 2026) ---------- */
  // L'élève choisit son départ (adresse ou position), touche la carte là où il veut passer : la boucle se redessine à chaque
  // point et revient toujours au départ, sans limite de durée. Itinéraire : Géoplateforme (IGN). En gardant le parcours,
  // on le vérifie avec OpenStreetMap (Overpass) : rues à sens unique, stops, cédez-le-passage, feux, passages à niveau.
  // Rien n'est envoyé à Créno : les parcours restent sur l'appareil (localStorage « creno-mes-parcours »).
  var MES_CLE = "creno-mes-parcours", MES_MAX = 20, MES_POINTS = 40;
  function mesLire() { try { var v = JSON.parse(localStorage.getItem(MES_CLE) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  // boucle dessinée sans abonnement, mise de côté quand l'élève touche « Garder » : elle revient toute seule une fois abonné
  var MES_ATTENTE = "creno-parcours-attente";
  function attenteLire() { try { var x = JSON.parse(localStorage.getItem(MES_ATTENTE) || "null"); return x && x.dep && x.pts && x.pts.length ? x : null; } catch (e) { return null; } }
  function attenteEcrire(x) { try { if (x) localStorage.setItem(MES_ATTENTE, JSON.stringify(x)); else localStorage.removeItem(MES_ATTENTE); return true; } catch (e) { return false; } }
  function mesEcrire(l) { try { localStorage.setItem(MES_CLE, JSON.stringify(l)); return true; } catch (e) { return false; } }
  function nomLibre(x) { return x.nom || "Depuis " + (x.ville || x.label) + " : " + (x.p.titre || ""); }
  // « Mes parcours », sur les deux pages : ceux d'examen (bleu) et ceux pour apprendre à conduire (vert), jamais mélangés
  function majMesListes() {
    var el = $("[data-mes-parcours]");
    if (!el) return;
    var ici = el.getAttribute("data-mes-parcours"), km = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
    var ligne = function (nom, sous, p, bouton) {
      return "<li><div><strong>" + esc(nom) + '</strong><span class="small">' + esc(sous) + " · " + km.format(p.km) + " km · environ " + navDuree(p.min * 60) + "</span></div>" + bouton + "</li>";
    };
    var t = persoLire(), examen = [], libres = mesLire();
    Object.keys(t).forEach(function (cid) {
      (t[cid] || []).forEach(function (x, i) {
        var ville = x.ville || cid.replace(/^[^-]+-/, "").replace(/(^|-)([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
        examen.push(ligne("Mon parcours d'examen " + (i + 1) + " : " + (x.p.titre || ""), "Centre d'examen : " + ville, x.p,
          '<a class="btn btn-signal" href="' + esc(link("pack-candidat-libre/parcours/") + "?mien=" + encodeURIComponent(x.id) + "#centre-" + cid) + '">Ouvrir</a>'));
      });
    });
    var libre = libres.map(function (x) {
      return ligne(nomLibre(x), "Départ : " + x.label, x.p, ici === "libre" ? '<button type="button" class="btn btn-libre" data-voir="' + esc(x.id) + '">Ouvrir</button>' :
        '<a class="btn btn-libre" href="' + esc(link("pack-candidat-libre/mon-parcours/") + "?mien=" + encodeURIComponent(x.id)) + '">Ouvrir</a>');
    });
    var groupes = [["examen", "Parcours d'examen", "autour d'un centre, environ 30 min", examen], ["libre", "Pour apprendre à conduire", "d'où tu veux, durée libre", libre]];
    if (ici === "libre") groupes.reverse();
    el.innerHTML = !examen.length && !libre.length ? "" : "<h2>Mes parcours enregistrés</h2>" + groupes.map(function (g) {
      return !g[3].length ? "" : '<section class="mp-groupe mp-' + g[0] + '"><h3><span class="mp-badge">' + g[1] + '</span> <span class="small">' + g[2] + '</span></h3><ul class="mp-parcours">' + g[3].join("") + "</ul></section>";
    }).join("");
  }
  function pointsDuTrace(dstr) {
    var pts = [], x = 0, y = 0, re = /([Ml])(-?\d+) (-?\d+)/g, m;
    while ((m = re.exec(dstr || ""))) {
      if (m[1] === "M") { x = +m[2]; y = +m[3]; } else { x += +m[2]; y += +m[3]; }
      pts.push([x, y]);
    }
    return pts;
  }
  // tracé allégé (Douglas-Peucker, tolérance en mètres) : la demande à OpenStreetMap reste courte, même pour 3 heures de route
  function alleger(pts, tol) {
    if (pts.length < 3) return pts.slice();
    var garde = {}, pile = [[0, pts.length - 1]];
    garde[0] = garde[pts.length - 1] = 1;
    while (pile.length) {
      var s = pile.pop(), a = pts[s[0]], b = pts[s[1]], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, pire = tol, k = -1;
      for (var i = s[0] + 1; i < s[1]; i++) {
        var u = l2 ? Math.max(0, Math.min(1, ((pts[i][0] - a[0]) * dx + (pts[i][1] - a[1]) * dy) / l2)) : 0;
        var e = Math.hypot(a[0] + u * dx - pts[i][0], a[1] + u * dy - pts[i][1]);
        if (e > pire) { pire = e; k = i; }
      }
      if (k >= 0) { garde[k] = 1; pile.push([s[0], k], [k, s[1]]); }
    }
    return pts.filter(function (p, i) { return garde[i]; });
  }
  function overpassDemander(requete, insister) {
    var corps = "data=" + encodeURIComponent(requete);
    var essai = function (k) {
      var ctl = window.AbortController ? new AbortController() : null;
      var minuteur = setTimeout(function () { if (ctl) ctl.abort(); }, 15000);
      return fetch(OVERPASS_URL[k], { method: "POST", body: corps, headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: ctl ? ctl.signal : undefined }).then(function (r) {
        if (!r.ok) throw new Error("overpass " + r.status);
        return r.json();
      }).then(function (j) {
        clearTimeout(minuteur);
        if (j.remark && /error|timed out/i.test(j.remark)) throw new Error("overpass incomplet");
        return j;
      }).catch(function (e) {
        clearTimeout(minuteur);
        if (k + 1 < OVERPASS_URL.length) return essai(k + 1);
        throw e;
      });
    };
    // serveurs publics souvent occupés (« attends 10 secondes ») : un 2e tour après 11 s avant d'abandonner
    return essai(0).catch(function (e) {
      if (!insister) throw e;
      return new Promise(function (ok) { setTimeout(ok, 11000); }).then(function () { return essai(0); });
    });
  }
  // ---- OpenStreetMap le long du parcours (rues, limitations, panneaux), gardé en mémoire : on ne redemande que ce qui manque
  var OSM = { ways: {}, nodes: {}, couvert: {}, file: Promise.resolve(), enCours: 0, cases: {}, secteur: {} };
  var OSM_RUES = "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$";
  var OSM_NOEUDS = '"^(stop|give_way|traffic_signals)$"', OSM_RAIL = '"^(level_crossing|tram_level_crossing)$"';
  function osmCle(ll, dx, dy) { return (Math.round(ll[0] / 0.00027) + (dx || 0)) + ":" + (Math.round(ll[1] / 0.0004) + (dy || 0)); }
  function osmCouvert(ll) {
    for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) if (OSM.couvert[osmCle(ll, a, b)]) return true;
    return false;
  }
  function osmRanger(j) {
    (j.elements || []).forEach(function (e) {
      var t = e.tags || {};
      if (e.type === "node") { OSM.nodes[e.id] = e; return; }
      if (!e.geometry || !e.nodes || e.geometry.length < 2) return;
      OSM.ways[e.id] = e;
      if (/^(yes|-1|1|true)$/.test(t.oneway || "") && t["oneway:motor_vehicle"] !== "no") {
        var g = e.geometry.map(function (q) { return [q.lat, q.lon]; });
        if (t.oneway === "-1") g.reverse();
        SENS_UNIQUES.ways[e.id] = g;
      }
    });
  }
  // une demande à la fois (les serveurs publics refusent les rafales)
  function osmAttendre(fn) {
    OSM.enCours++;
    var r = OSM.file.then(fn, fn);
    OSM.file = r.then(function () { OSM.enCours--; }, function () { OSM.enCours--; });
    return r;
  }
  function chargerOsm(o, tr, insister) {
    return osmAttendre(function () {
      var runs = [], run = [];
      for (var s = 0; s <= tr.total + 39; s += 40) {
        var q = navPoint(tr, Math.min(s, tr.total));
        if (osmCouvert(llParcours(o, q[0], q[1]))) { if (run.length) runs.push(run); run = []; } else run.push(q);
      }
      if (run.length) runs.push(run);
      var lots = [], lot = [], n = 0;   // environ 120 points de tracé par demande
      runs.forEach(function (r) {
        for (var i = 0; i < r.length; i += 200) {
          var m = r.slice(i, i + 201), l = alleger(m, 4);
          if (l.length === 1) l = [l[0], l[0]];
          if (n + l.length > 120 && lot.length) { lots.push(lot); lot = []; n = 0; }
          lot.push({ points: m, ligne: l });
          n += l.length;
        }
      });
      if (lot.length) lots.push(lot);
      return lots.reduce(function (suite, lo) {
        return suite.then(function () {
          var ways = lo.map(function (m) {
            var c = m.ligne.map(function (p) { var q = llParcours(o, p[0], p[1]); return q[0].toFixed(5) + "," + q[1].toFixed(5); }).join(",");
            return "way(around:20," + c + ')["highway"~"' + OSM_RUES + '"];way(around:20,' + c + ')["highway"="service"]["oneway"];';
          }).join("");
          return overpassDemander("[out:json][timeout:15];(" + ways + ")->.w;.w out body geom;(node(w.w)[\"highway\"~\"^(stop|give_way|traffic_signals|crossing)$\"];" +
            'node(w.w)["railway"~' + OSM_RAIL + '];node(w.w)["traffic_calming"];);out;', insister).then(function (j) {
            osmRanger(j);
            lo.forEach(function (m) {
              m.points.forEach(function (p) {
                var ll = llParcours(o, p[0], p[1]);
                OSM.couvert[osmCle(ll)] = 1;
                SENS_UNIQUES.couvert.push(ll);
              });
            });
            SENS_UNIQUES.couvert = SENS_UNIQUES.couvert.slice(-6000);
          });
        });
      }, Promise.resolve());
    });
  }
  // panneaux du coin (avant même de tracer) : par cases d'environ 2 km, seulement quand on a assez zoomé
  function chargerSecteur(b) {
    if (OSM.enCours) return Promise.resolve(false);
    var manque = [], la, lo;
    for (la = Math.floor(b[0] / 0.02); la <= Math.floor(b[2] / 0.02); la++)
      for (lo = Math.floor(b[1] / 0.03); lo <= Math.floor(b[3] / 0.03); lo++) if (!OSM.cases[la + ":" + lo]) manque.push([la, lo]);
    if (!manque.length || manque.length > 16) return Promise.resolve(false);
    return osmAttendre(function () {
      var las = manque.map(function (c) { return c[0]; }), los = manque.map(function (c) { return c[1]; });
      var bb = "(" + [Math.min.apply(null, las) * 0.02, Math.min.apply(null, los) * 0.03, (Math.max.apply(null, las) + 1) * 0.02, (Math.max.apply(null, los) + 1) * 0.03]
        .map(function (v) { return v.toFixed(3); }).join(",") + ")";
      return overpassDemander('[out:json][timeout:15];(node["highway"~' + OSM_NOEUDS + "]" + bb + ';node["railway"~' + OSM_RAIL + "]" + bb + ";);out;" +
        'way["junction"="roundabout"]["highway"]' + bb + ";out center;").then(function (j) {
        (j.elements || []).forEach(function (e) {
          var g = e.tags || {}, c = e.center || e;
          var t = e.type === "way" ? "giratoire" : typeSigne(g);
          if (t) OSM.secteur[e.type + e.id] = { t: t, la: c.lat, lo: c.lon };
        });
        manque.forEach(function (c) { OSM.cases[c[0] + ":" + c[1]] = 1; });
        return true;
      });
    });
  }
  function typeSigne(g) {
    if (g.railway) return g.railway === "level_crossing" ? "pn" : "tram";
    return { stop: "stop", give_way: "cedez", traffic_signals: "feux" }[g.highway] || "";
  }
  function osmLimite(t, avant) {
    var v = t[avant ? "maxspeed:forward" : "maxspeed:backward"] || t.maxspeed || "";
    var mots = { "FR:urban": 50, "FR:zone30": 30, "FR:zone20": 20, "FR:walk": 20, "FR:rural": 80, "FR:motorway": 130, walk: 20 };
    if (mots[v]) return mots[v];
    if (/^\d{1,3}$/.test(v) && +v >= 5 && +v <= 130) return +v;
    return !v && t.highway === "living_street" ? 20 : 0;
  }
  // Ce qu'on rencontre sur le parcours, dans l'ordre. m = 1 : montré sur la carte, pas annoncé par la voix.
  // Renvoie { points: [{ t, d, x, y, txt, m }], limites: [[d, vitesse ou 0 (inconnue), x, y]] }.
  function analyserTrace(o, tr, etapes) {
    var T = 25, cle = function (x, y) { return Math.floor(x / T) + ":" + Math.floor(y / T); };
    var capDe = function (a, b) { return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI + 360) % 360; };
    var PETITES = /^(residential|unclassified|living_street|tertiary|road)$/;
    var SU = /^(yes|-1|1|true)$/;
    // le tracé, tous les 8 mètres
    var ech = [], grilleT = {}, i, k;
    for (var s = 0, pas = 1; s <= tr.total; s += 8) {
      while (pas < tr.pts.length - 1 && tr.cum[pas] < s) pas++;
      var u = Math.max(0, Math.min(1, (s - tr.cum[pas - 1]) / ((tr.cum[pas] - tr.cum[pas - 1]) || 1))), a = tr.pts[pas - 1], b = tr.pts[pas];
      var e = { s: s, p: [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])] };
      (grilleT[cle(e.p[0], e.p[1])] = grilleT[cle(e.p[0], e.p[1])] || []).push(ech.length);
      ech.push(e);
    }
    if (ech.length < 3) return { points: [], limites: [] };
    var pt = function (s) { return ech[Math.max(0, Math.min(ech.length - 1, Math.round(s / 8)))].p; };
    ech.forEach(function (e, i) { e.c = capDe(ech[Math.max(0, i - 1)].p, ech[Math.min(ech.length - 1, i + 1)].p); });
    // les rues autour du tracé seulement
    var W = {}, parNoeud = {}, grille = {};
    Object.keys(OSM.ways).forEach(function (id) {
      var w = OSM.ways[id], g = w.geometry.map(function (q) { return xyParcours(o, q.lat, q.lon); });
      var pres = false;
      for (i = 0; i < g.length && !pres; i++) {
        var gx = Math.floor(g[i][0] / T), gy = Math.floor(g[i][1] / T);
        for (var ax = -2; ax <= 2 && !pres; ax++) for (var ay = -2; ay <= 2; ay++) if (grilleT[(gx + ax) + ":" + (gy + ay)]) { pres = true; break; }
        if (!pres && i && Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]) > 100) pres = true;
      }
      if (!pres) return;
      var t = w.tags || {}, su = SU.test(t.oneway || "") || t.junction === "roundabout" || t.highway === "motorway";
      W[id] = { id: id, t: t, g: g, n: w.nodes, cl: t.highway, su: su ? (t.oneway === "-1" ? -1 : 1) : 0, rond: /^(roundabout|circular)$/.test(t.junction || "") };
      w.nodes.forEach(function (n, i) { (parNoeud[n] = parNoeud[n] || []).push({ w: W[id], i: i }); });
      for (i = 1; i < g.length; i++) {
        var nb = Math.max(1, Math.ceil(Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]) / T)), vu = {};
        for (k = 0; k <= nb; k++) {
          var c = cle(g[i - 1][0] + (g[i][0] - g[i - 1][0]) * k / nb, g[i - 1][1] + (g[i][1] - g[i - 1][1]) * k / nb);
          if (!vu[c]) { vu[c] = 1; (grille[c] = grille[c] || []).push({ w: W[id], a: g[i - 1], b: g[i], cap: capDe(g[i - 1], g[i]) }); }
        }
      }
    });
    // sur quelle rue roule-t-on ? (proche, et dans la même direction)
    var avantW = null;
    ech.forEach(function (e) {
      var mieux = null, gx = Math.floor(e.p[0] / T), gy = Math.floor(e.p[1] / T);
      for (var ax = -1; ax <= 1; ax++) for (var ay = -1; ay <= 1; ay++) (grille[(gx + ax) + ":" + (gy + ay)] || []).forEach(function (sg) {
        var dx = sg.b[0] - sg.a[0], dy = sg.b[1] - sg.a[1], l2 = dx * dx + dy * dy;
        var u = l2 ? Math.max(0, Math.min(1, ((e.p[0] - sg.a[0]) * dx + (e.p[1] - sg.a[1]) * dy) / l2)) : 0;
        var d = Math.hypot(sg.a[0] + u * dx - e.p[0], sg.a[1] + u * dy - e.p[1]), ec = ecartCap(e.c, sg.cap), av = ec <= 90;
        if (!av) ec = 180 - ec;
        if (d > 14 || ec > 40) return;
        var note = d + ec * 0.3 - (sg.w === avantW ? 4 : 0) + (sg.w.su && (sg.w.su === 1) !== av ? 15 : 0);
        if (!mieux || note < mieux.note) mieux = { note: note, w: sg.w, av: av };
      });
      e.w = mieux ? mieux.w : null;
      e.av = mieux ? mieux.av : true;
      avantW = e.w;
    });
    var rueA = function (s) { return ech[Math.max(0, Math.min(ech.length - 1, Math.round(s / 8)))]; };
    // passages du tracé à moins de tol mètres d'un point : [abscisse]
    var passages = function (p, tol) {
      var l = [], gx = Math.floor(p[0] / T), gy = Math.floor(p[1] / T);
      for (var ax = -1; ax <= 1; ax++) for (var ay = -1; ay <= 1; ay++) (grilleT[(gx + ax) + ":" + (gy + ay)] || []).forEach(function (i) {
        var d = Math.hypot(ech[i].p[0] - p[0], ech[i].p[1] - p[1]);
        if (d <= tol) l.push([i, d]);
      });
      l.sort(function (a, b) { return a[0] - b[0]; });
      var res = [], cour = null;
      l.forEach(function (x) {
        if (!cour || x[0] - cour.f > 5) { cour = { f: x[0], d: x[1], s: ech[x[0]].s }; res.push(cour); }
        cour.f = x[0];
        if (x[1] < cour.d) { cour.d = x[1]; cour.s = ech[x[0]].s; }
      });
      return res.map(function (c) { return c.s; });
    };
    var sensRue = function (r) { return capDe(r.w.g[Math.max(0, r.i - 1)], r.w.g[Math.min(r.w.g.length - 1, r.i + 1)]); };
    // un stop, un cédez ou un feu est-il pour quelqu'un qui roule dans cette direction ?
    var pour = function (n, cap, rue) {
      var t = n.tags || {}, feu = t.highway === "traffic_signals", sens = (feu && t["traffic_signals:direction"]) || t.direction || "", ok = false, vu = false;
      (parNoeud[n.id] || []).forEach(function (r) {
        var e = ecartCap(cap, sensRue(r));
        if (r.w.cl === "service" && r.w !== rue) return;  // stop d'une voie de parking à côté : pas pour nous
        if (e > 40 && e < 140) return;
        vu = true;
        var av = e <= 40;
        if (sens === "forward" || sens === "backward") { ok = ok || (sens === "forward") === av; return; }
        if (feu || r.w.su || t.stop === "all") { ok = true; return; }
        // sans direction notée : pour ceux qui vont vers le bout de rue le plus proche (le carrefour)
        var la = 0, lb = 0, k;
        for (k = 1; k <= r.i; k++) la += Math.hypot(r.w.g[k][0] - r.w.g[k - 1][0], r.w.g[k][1] - r.w.g[k - 1][1]);
        for (k = r.i + 1; k < r.w.g.length; k++) lb += Math.hypot(r.w.g[k][0] - r.w.g[k - 1][0], r.w.g[k][1] - r.w.g[k - 1][1]);
        ok = ok || (av ? lb <= la : la <= lb);
      });
      return ok || (feu && !vu);
    };
    var res = [], ajoute = function (t, s, p, txt, m) { var o = { t: t, d: Math.round(s), x: Math.round(p[0]), y: Math.round(p[1]) }; if (txt) o.txt = txt; if (m) o.m = 1; res.push(o); };
    Object.keys(parNoeud).forEach(function (id) {
      var n = OSM.nodes[id];
      if (!n) return;
      var g = n.tags || {}, p = xyParcours(o, n.lat, n.lon), t = typeSigne(g);
      passages(p, 12).forEach(function (s) {
        var cap = rueA(s - 12).c, dessus = (parNoeud[id] || []).some(function (r) { var e = ecartCap(cap, sensRue(r)); return e <= 40 || e >= 140; });
        if (t === "pn" || t === "tram") { if (dessus) ajoute(t, s, p, PARCOURS_DIRE[t]); }
        else if (t) { if (pour(n, cap, rueA(s - 12).w)) ajoute(t, s, p, PARCOURS_DIRE[t]); }
        else if (g.highway === "crossing" && dessus && !/^(traffic_signals|unmarked|informal|no)$/.test(g.crossing || "") && g["crossing:signals"] !== "yes" && g["crossing:markings"] !== "no") ajoute("pietons", s, p, "", 1);
        if (dessus && /^(bump|hump|table|cushion|yes)$/.test(g.traffic_calming || "")) ajoute("ralentisseur", s, p, "", 1);
      });
    });
    var controles = res.filter(function (e) { return /^(stop|cedez|feux)$/.test(e.t); });
    // carrefours : priorité à droite probable, ou tu es prioritaire (l'autre rue a un stop ou un cédez)
    Object.keys(parNoeud).forEach(function (id) {
      var r = parNoeud[id], bras = [];
      if (r.some(function (x) { return x.w.rond; })) return;
      r.forEach(function (x) {
        if (x.w.cl === "service") return;
        [-1, 1].forEach(function (d) {
          var j = x.i + d;
          if (j < 0 || j >= x.w.g.length) return;
          // de ce bras, peut-on arriver au carrefour ? et y a-t-il un stop ou un cédez avant ?
          var arrive = !x.w.su || (x.w.su === 1) === (d < 0), dist = 0, cede = false;
          for (var k = j, prec = x.i; k >= 0 && k < x.w.g.length && dist <= 35; prec = k, k += d) {
            dist += Math.hypot(x.w.g[k][0] - x.w.g[prec][0], x.w.g[k][1] - x.w.g[prec][1]);
            var sg = OSM.nodes[x.w.n[k]], st = sg && dist <= 35 ? typeSigne(sg.tags || {}) : "";
            if (st === "stop" || st === "cedez") {
              var dir = sg.tags.direction || "";
              if (!/^(forward|backward)$/.test(dir) || (dir === "forward") === (d < 0)) cede = true;
            }
            if (st === "feux") cede = "feux";
          }
          bras.push({ cap: capDe(x.w.g[x.i], x.w.g[j]), cl: x.w.cl, arrive: arrive, cede: cede });
        });
      });
      if (bras.length < 3) return;
      var p = r[0].w.g[r[0].i], ici = OSM.nodes[id];
      if (ici && typeSigne(ici.tags || {}) === "feux") return;
      passages(p, 9).forEach(function (s) {
        if (s < 15 || s > tr.total - 15) return;
        if (controles.some(function (c) { return c.d >= s - 40 && c.d <= s + 12; })) return;
        var ce = capDe(pt(s - 24), pt(s - 8)), cs = capDe(pt(s + 8), pt(s + 24)), rueE = rueA(s - 16).w, rueS = rueA(s + 16).w;
        var autres = bras.filter(function (b) { return b.arrive && ecartCap(b.cap, (ce + 180) % 360) > 35 && ecartCap(b.cap, cs) > 35; });
        if (autres.some(function (b) { return b.cede === "feux"; })) return;
        if (autres.some(function (b) { return b.cede; })) { ajoute("prioritaire", s, p, "", 1); return; }
        if (!rueE || !rueS || rueE.rond || rueS.rond || !PETITES.test(rueE.cl) || !PETITES.test(rueS.cl)) return;
        if (rueE.t.priority_road && rueE.t.priority_road !== "end") return;
        if (autres.some(function (b) { var a = (b.cap - ce + 540) % 360 - 180; return a >= 30 && a <= 150 && (PETITES.test(b.cl) || b.cl === "secondary"); }))
          ajoute("priorite", s, p, PARCOURS_DIRE.priorite);
      });
    });
    // giratoires que l'itinéraire n'annonce pas, voies rapides, limitations
    var giros = (etapes || []).filter(function (e) { return e.t === "giratoire"; });
    var rapide = function (e) { return !!(e.w && (e.w.cl === "motorway" || (e.w.cl === "trunk" && (e.w.su || e.w.t.motorroad === "yes")))); };
    var suites = function (f) {  // [début, fin, valeur] ; un trou de moins de 120 m sans rue reconnue ne coupe pas
      var l = [];
      ech.forEach(function (e) {
        var v = e.w ? f(e) : null, d = l[l.length - 1];
        if (v === null) { if (d && e.s - d[1] <= 120) return; v = 0; }
        if (d && d[2] === v) d[1] = e.s; else l.push([e.s, e.s, v]);
      });
      return l;
    };
    suites(function (e) { return e.w.rond ? 1 : 0; }).forEach(function (r) {
      if (r[2] && r[1] - r[0] >= 8 && !giros.some(function (g) { return g.d >= r[0] - 70 && g.d <= r[1] + 70; })) ajoute("giratoire", r[0], pt(r[0]), "Giratoire : laisse passer ceux qui tournent déjà.");
    });
    suites(function (e) { return rapide(e) ? 1 : 0; }).forEach(function (r) {
      if (!r[2] || r[1] - r[0] < 120) return;
      var auto = rueA((r[0] + r[1]) / 2).w, nom = auto && auto.cl === "motorway" ? "l'autoroute" : "la voie rapide";
      if (r[0] > 30) ajoute("insertion", r[0], pt(r[0]), "Insertion sur " + nom + " : clignotant à gauche, prends de la vitesse.");
      if (r[1] < tr.total - 60) ajoute("sortie", r[1], pt(r[1]), "Tu quittes " + nom + " : ralentis sur la bretelle.");
    });
    var limites = [], ls = suites(function (e) { return osmLimite(e.w.t, e.av); }).filter(function (r) { return r[1] - r[0] >= 50; });
    ls.forEach(function (r) {
      var d = limites[limites.length - 1];
      if (d && d[1] === r[2]) return;
      var p = pt(r[0]);
      limites.push([Math.round(r[0]), r[2], Math.round(p[0]), Math.round(p[1])]);
    });
    res.sort(function (a, b) { return a.d - b.d; });
    var ecarts = { pietons: 15, ralentisseur: 15, priorite: 20, prioritaire: 60 }, dernier = {};
    return { limites: limites, points: res.filter(function (e) {  // un grand carrefour a plusieurs feux : une seule annonce
      if (dernier[e.t] !== undefined && e.d - dernier[e.t] < (ecarts[e.t] || 45)) return false;
      dernier[e.t] = e.d;
      return true;
    }) };
  }
  // panneaux + sens interdits possibles, rangés dans le parcours p
  function completerParcours(o, p, insister) {
    var tr = navTrace(pointsDuTrace(p.d), p.etapes[p.etapes.length - 1].d);
    return chargerOsm(o, tr, insister).then(function () {
      var a = analyserTrace(o, tr, p.etapes);
      p.points = a.points.concat(navViolations(o, tr, interditsLus().concat(contreSensOsm(o, tr))).map(function (f) {
        return { t: "interdit", d: Math.max(0, Math.round(f.s - 5)), x: Math.round(f.x), y: Math.round(f.y), txt: "Attention : sens interdit possible ici. Ne prends pas la rue si tu vois le panneau." };
      }));
      p.limites = a.limites;
      p.verifie = true;
      p.sig = 1;
      p.resume = {};
      p.points.concat(p.etapes.filter(function (e) { return e.t === "giratoire"; })).forEach(function (e) { p.resume[e.t] = (p.resume[e.t] || 0) + 1; });
      p.titre = nomPerso(p.resume, p.cap || 0);
      return p;
    });
  }
  // Parcours d'examen : on garde ce que le robot a trouvé et on ajoute ce qui manque (passages piétons, ralentisseurs,
  // carrefours où tu es prioritaire, limitations, panneaux oubliés). Utilisé aussi par le robot (scripts/panneaux_parcours.mjs).
  function fusionnerPanneaux(p, a) {
    var l = (p.points || []).filter(function (e) { return e.t !== "vitesse" && !e.m; });  // vitesse : remplacé par p.limites ; m : recalculés
    var giros = (p.etapes || []).filter(function (e) { return e.t === "giratoire"; }), base = l.concat(giros);
    var pres = function (types, e, m) {
      return base.some(function (q) { return types.test(q.t) && Math.abs(q.d - e.d) < 250 && Math.hypot(q.x - e.x, q.y - e.y) < m; });
    };
    var REGLE = /^(stop|cedez|feux|priorite|giratoire)$/;
    a.points.forEach(function (e) {
      if (e.t === "prioritaire" ? pres(REGLE, e, 35) : e.t === "priorite" ? pres(REGLE, e, 45) :
        /^(stop|cedez|feux)$/.test(e.t) ? pres(/^(stop|cedez|feux)$/, e, 45) : e.t === "giratoire" ? pres(/^giratoire$/, e, 90) :
        /^(insertion|sortie)$/.test(e.t) ? pres(new RegExp("^" + e.t + "$"), e, 250) : !e.m && pres(new RegExp("^" + e.t + "$"), e, 45)) return;
      // un vrai panneau connu l'emporte sur une priorité à droite « probable »
      if (/^(stop|cedez|feux)$/.test(e.t)) l = l.filter(function (q) { return q.t !== "priorite" || Math.hypot(q.x - e.x, q.y - e.y) > 25 || Math.abs(q.d - e.d) > 60; });
      l.push(e);
    });
    p.points = l.sort(function (x, y) { return x.d - y.d; });
    p.limites = a.limites;
    p.resume = {};
    p.points.concat(giros).forEach(function (e) { p.resume[e.t] = (p.resume[e.t] || 0) + 1; });
    p.sig = 1;
    return p;
  }
  function decorParcours(p) {  // montré dans le GPS sans annonce : passages piétons, ralentisseurs, priorités, limitations
    return (p.points || []).filter(function (e) { return e.m; }).concat((p.limites || []).filter(function (l) { return l[1]; })
      .map(function (l) { return { v: l[1], d: l[0], x: l[2], y: l[3], m: 1 }; }));
  }
  function pucesParcours(p) {
    var res = p.resume || {}, v = {};
    (p.limites || []).forEach(function (l) { if (l[1]) v[l[1]] = 1; });
    return PARCOURS_RESUME.filter(function (r) { return res[r[0]]; }).map(function (r) {
      return "<li>" + panneauParcours(r[0], 20) + res[r[0]] + " " + (res[r[0]] > 1 ? r[2] : r[1]) + "</li>";
    }).join("") + Object.keys(v).sort(function (a, b) { return a - b; }).map(function (x) { return "<li>" + disqueLimite(x) + "km/h</li>"; }).join("");
  }
  function disqueLimite(v) { return '<span class="disque-limite" aria-hidden="true">' + (+v) + "</span>"; }
  function initMonParcours() {
    var sec = $("[data-mon-parcours]");
    if (!sec) return;
    var app = $("#mp-app"), etatEl = $("#mp-etat"), zone = $("#mp-zone"), listeEl = $("#mp-liste");
    var champ = $("#mp-adresse"), choix = $("#mp-choix"), msg = $("#mp-msg");
    var km = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
    var reduit = matchMedia("(prefers-reduced-motion: reduce)").matches;
    var vue = null, cree = null, tour = 0;  // cree = { dep: [lat, lon], label, pts, p, sansAutoroute, id }
    var OPTS = { depart: "Départ", arrivee: "Te voilà revenu à ton point de départ.",
      erreur: "Pas d'itinéraire en voiture par ces points. Retire le dernier point, ou touche plus près d'une route." };
    function options() { return Object.assign({}, OPTS, { sansAutoroute: !!cree.sansAutoroute }); }
    function donnees(dep, ps) { return { carte: { origine: dep, depart: [0, 0] }, parcours: ps || [], zone: [], titreDepart: "Ton point de départ et d'arrivée", couleurVar: "--libre" }; }
    function fermerVue() { tour++; if (vue) { vue.detruire(); vue = null; } }

    // Ouvert à tous (site.json parcours_gratuits), abonné, ou ESSAI (30 décembre 2026, choix de William) : sans abonnement, on
    // dessine sa boucle sur la carte (points, durée, kilomètres, nombre de panneaux) ; la garder, voir les panneaux et le GPS : Pack complet.
    var modeEssai = false;
    function verifierAcces() { return callFnCompte("compte", { action: "parcours" }); }
    if (sec.getAttribute("data-gratuit") === "1") ouvrir();
    else if (!auth.session()) { modeEssai = true; ouvrir(); }
    else {
      etatEl.textContent = "Vérification de ton accès…";
      verifierAcces().catch(function (e) {
        modeEssai = true;
        return e.status === 401 || e.status === 402 ? "" : "Ton abonnement n'a pas pu être vérifié : " + e.message;
      }).then(function (souci) {
        etatEl.textContent = "";
        ouvrir();
        if (modeEssai && souci) setStatus(etatEl, false, souci);
      });
    }
    function ouvrir() {
      app.hidden = false;
      $("#mp-essai").hidden = !modeEssai;
      var mien = queryParam("mien"), gardes = mesLire(), x = mien && gardes.filter(function (y) { return y.id === mien; })[0];
      if (mien && history.replaceState) history.replaceState(null, "", location.pathname);
      if (modeEssai) {
        listeEl.innerHTML = !gardes.length ? "" : '<p class="note">' + (gardes.length > 1 ? "Tes " + gardes.length + " parcours gardés sont toujours sur cet appareil : tu les retrouves" :
          "Ton parcours gardé est toujours sur cet appareil : tu le retrouves") + " avec le Pack complet.</p>";
        return;
      }
      majMesListes();
      var att = attenteLire();
      if (x) setTimeout(function () { montrer(x); }, 0);
      else if (att) setTimeout(function () {
        champ.value = att.label || "";
        commencer(att);
        setStatus(etatEl, true, "Ta boucle t'attendait : touche « Garder ce parcours » pour l'enregistrer et lancer le GPS.");
      }, 0);
    }
    // « Garder » ou « GPS » sans abonnement : la boucle est mise de côté, puis on explique ce que le Pack complet ouvre
    function proposer(quoi) {
      var c = cree;
      attenteEcrire({ dep: c.dep, label: c.label, ville: c.ville, pts: c.pts, sansAutoroute: !!c.sansAutoroute, nom: $("#mp-nom").value.trim() });
      var montrerOffre = function () {
        var z = $(".mp-offre", zone);
        if (!z || c !== cree) return;
        z.innerHTML = '<div class="apercu-verrou"><span class="av-ico">' + cadenasParcours(24) + '</span><div><h3 tabindex="-1">' +
          (quoi === "gps" ? "Le GPS est dans le Pack complet" : "Garde ta boucle avec le Pack complet") + "</h3>" +
          "<p>Avec l'abonnement, tu enregistres tes parcours, tu vois tous les panneaux sur la carte, et le GPS te guide à la voix rue par rue. Les parcours d'examen et le guide du candidat libre sont compris.</p>" +
          "<p><strong>" + esc(sec.getAttribute("data-prix")) + " par mois, sans engagement.</strong> Ta boucle reste sur cet appareil : tu la retrouves ici après.</p>" +
          '<p class="perso-boutons"><a class="btn btn-signal" href="' + esc(link("pack-candidat-libre/")) + '?formule=parcours#acheter">Prendre le Pack complet</a> ' +
          (auth.session() ? "" : '<a class="btn btn-ghost" href="' + esc(lienCompte("pack-candidat-libre/mon-parcours/")) + '">Je suis déjà abonné</a>') + "</p></div></div>";
        var h = $("h3", z);
        h.focus({ preventScroll: true });
        z.scrollIntoView({ block: "center", behavior: reduit ? "auto" : "smooth" });
      };
      if (!auth.session()) { montrerOffre(); return; }
      // abonné entre-temps (paiement dans un autre onglet) : on ouvre tout sans recharger la page
      dire(null, "Vérification de ton accès…");
      verifierAcces().then(function () {
        if (c !== cree) return;
        modeEssai = false;
        $("#mp-essai").hidden = true;
        majMesListes();
        garder();
      }).catch(function (e) {
        if (c !== cree) return;
        if (e.status === 401 || e.status === 402) { dire(null, ""); montrerOffre(); } else dire(false, e.message);
      });
    }

    // ---- le départ : adresse (Base Adresse Nationale) ou position
    var props = [], actif = -1, minuteur = null, demande = 0;
    function fermerChoix() { choix.hidden = true; champ.setAttribute("aria-expanded", "false"); champ.removeAttribute("aria-activedescendant"); actif = -1; }
    function activer(i) {
      $all("[role=option]", choix).forEach(function (el, j) { el.setAttribute("aria-selected", String(j === i)); });
      actif = i;
      champ.setAttribute("aria-activedescendant", "mp-opt-" + i);
    }
    function chercher(prendrePremier) {
      var q = champ.value.trim(), n = ++demande;
      clearTimeout(minuteur);
      msg.textContent = "";
      if (q.length < 3) { props = []; fermerChoix(); return; }
      fetch("https://data.geopf.fr/geocodage/search?limit=6&autocomplete=1&q=" + encodeURIComponent(q.slice(0, 200))).then(function (r) {
        if (!r.ok) throw new Error();
        return r.json();
      }).then(function (j) {
        if (n !== demande) return;
        props = (j.features || []).filter(function (f) { return f.geometry && f.geometry.coordinates; }).map(function (f) {
          var a = f.properties || {};
          return { label: a.label || a.name || q, sous: a.context || "", ville: a.city || a.label, dep: [f.geometry.coordinates[1], f.geometry.coordinates[0]] };
        });
        if (!props.length) { fermerChoix(); msg.textContent = "Aucune adresse trouvée. Essaie « numéro, rue, ville »."; return; }
        if (prendrePremier) { prendre(props[0]); return; }
        choix.innerHTML = props.map(function (x, i) {
          return '<li role="option" id="mp-opt-' + i + '" aria-selected="false" data-i="' + i + '"><span class="opt-name">' + esc(x.label) + '</span><span class="opt-sub">' + esc(x.sous) + "</span></li>";
        }).join("");
        choix.hidden = false;
        champ.setAttribute("aria-expanded", "true");
      }).catch(function () { if (n === demande) { fermerChoix(); msg.textContent = "La recherche d'adresse ne répond pas. Réessaie, ou touche « Partir de ma position »."; } });
    }
    function prendre(x) {
      demande++;
      champ.value = x.label;
      fermerChoix();
      commencer({ dep: x.dep, label: x.label, ville: x.ville, pts: [], sansAutoroute: true });
    }
    champ.addEventListener("input", function () { clearTimeout(minuteur); demande++; minuteur = setTimeout(chercher, 300); });
    champ.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowDown" && !choix.hidden) { ev.preventDefault(); activer(Math.min(actif + 1, props.length - 1)); }
      else if (ev.key === "ArrowUp" && !choix.hidden) { ev.preventDefault(); activer(Math.max(actif - 1, 0)); }
      else if (ev.key === "Escape") fermerChoix();
      else if (ev.key === "Enter") {
        ev.preventDefault();
        if (!choix.hidden && props.length) prendre(props[Math.max(0, actif)]); else chercher(true);
      }
    });
    choix.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
    choix.addEventListener("click", function (ev) { var li = ev.target.closest("[role=option]"); if (li) prendre(props[+li.getAttribute("data-i")]); });
    document.addEventListener("click", function (ev) { if (ev.target !== champ && !choix.contains(ev.target)) fermerChoix(); });
    $("#mp-position").addEventListener("click", function () {
      var b = this;
      if (!navigator.geolocation) { msg.textContent = "Cet appareil ne donne pas sa position : écris une adresse."; return; }
      b.disabled = true;
      msg.textContent = "Recherche de ta position…";
      navigator.geolocation.getCurrentPosition(function (pos) {
        var ici = { dep: [pos.coords.latitude, pos.coords.longitude], label: "Ma position", ville: "ma position" };
        fetch("https://data.geopf.fr/geocodage/reverse?limit=1&lon=" + ici.dep[1].toFixed(6) + "&lat=" + ici.dep[0].toFixed(6)).then(function (r) { return r.json(); }).then(function (j) {
          var a = ((j.features || [])[0] || {}).properties || {};
          if (a.label) { ici.label = "Près de " + a.label; ici.ville = a.city || ici.ville; }
        }).catch(function () { /* on garde « Ma position » */ }).then(function () { b.disabled = false; msg.textContent = ""; prendre(ici); });
      }, function (e) {
        b.disabled = false;
        msg.textContent = e.code === 1 ? "Position refusée : autorise-la dans les réglages de ton navigateur, ou écris une adresse." : "Position introuvable pour l'instant : réessaie, ou écris une adresse.";
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    });

    // ---- la création : chaque point touché redessine la boucle
    function commencer(c) {
      fermerVue();
      cree = c;
      cree.p = null;
      etatEl.textContent = "";
      var ici = tour;
      zone.innerHTML = '<div class="perso-mode"><p><strong>Touche la carte là où tu veux passer.</strong> Ton parcours se dessine tout seul et revient toujours à ton départ (D). ' +
        "Ajoute des points tant que tu veux rouler plus longtemps : 30 minutes, 1 heure, 3 heures.</p>" +
        '<p class="perso-compte mp-compteur" aria-live="polite">0 min · 0 km</p><p class="form-status trace-etat mp-info" aria-live="polite"></p></div>' +
        '<div class="parcours-carte"><div class="parcours-map" role="region" aria-label="Carte pour créer ton parcours"></div></div>' +
        '<p class="small mp-panneaux" aria-live="polite"></p><ul class="parcours-resume mp-puces"></ul>' +
        '<div class="perso-mode perso-trace"><div class="perso-boutons">' +
        '<button type="button" class="btn btn-ghost" data-mp="annuler" disabled>↶ Retirer le dernier point</button>' +
        '<button type="button" class="btn btn-ghost" data-mp="effacer" disabled>Tout effacer</button></div>' +
        '<label class="mp-case"><input type="checkbox" data-mp-autoroute' + (cree.sansAutoroute ? " checked" : "") + "> Éviter les autoroutes</label>" +
        '<div class="field"><label for="mp-nom">Donne-lui un nom (si tu veux)</label><input id="mp-nom" type="text" maxlength="60" autocomplete="off" placeholder="Ma boucle du dimanche" value="' + esc(cree.nom || "") + '"></div>' +
        (modeEssai ? '<div class="perso-boutons"><button type="button" class="btn btn-signal" data-mp="garder" disabled>' + cadenasParcours(18) + ' Garder ce parcours</button>' +
          '<button type="button" class="btn btn-ghost" data-mp="gps" disabled>' + cadenasParcours(18) + ' Démarrer le GPS</button></div><div class="mp-offre" aria-live="polite"></div>'
          : '<button type="button" class="btn btn-signal" data-mp="garder" disabled>Garder ce parcours</button>') + "</div>";
      chargerLeaflet().then(function (L) {
        if (ici !== tour) return;
        vue = vueLeaflet(L, $(".parcours-map", zone), donnees(cree.dep), []);
        vue.surClic(function (x, y) {
          if (cree.occupe) return;
          if (cree.pts.length >= MES_POINTS) { dire(false, MES_POINTS + " points au plus : touche plus loin pour rallonger."); return; }
          cree.pts.push([Math.round(x), Math.round(y)]);
          recalculer(true);
        });
        if (!modeEssai) brancherSecteur(ici);
        maj();
        if (cree.pts.length) recalculer();
      }).catch(function () { if (ici === tour) setStatus(etatEl, false, "La carte ne s'affiche pas. Vérifie ton réseau, puis recharge la page."); });
      zone.scrollIntoView({ block: "start", behavior: reduit ? "auto" : "smooth" });
    }
    // panneaux du coin : chargés quand la carte s'arrête de bouger, si OpenStreetMap n'est pas déjà occupé avec le parcours
    function brancherSecteur(ici) {
      var attente = null, v = vue;
      var charger = function () {
        clearTimeout(attente);
        attente = setTimeout(function () {
          var c = ici === tour && v.cadre();
          if (!c) return;
          var montrerSecteur = function () { if (ici === tour) v.secteur(Object.keys(OSM.secteur).map(function (k) { return OSM.secteur[k]; })); };
          montrerSecteur();
          chargerSecteur(c).then(function (neuf) { if (neuf) montrerSecteur(); }).catch(function () { /* occupé : au prochain mouvement de la carte */ });
        }, 900);
      };
      v.surVue(charger);
      charger();
    }
    function direPanneaux(t) { var e = $(".mp-panneaux", zone); if (e) e.textContent = t || ""; }
    // panneaux du parcours en cours de création, avec de nouveaux essais si le serveur est occupé
    function chercherPanneaux(c, p, essai) {
      direPanneaux("Recherche des panneaux de ton parcours…");
      completerParcours(c.dep, p, false).then(function () {
        if (c !== cree || c.p !== p || !vue) return;
        $(".mp-puces", zone).innerHTML = pucesParcours(p);
        if (modeEssai) {
          direPanneaux($(".mp-puces", zone).textContent.trim() ? "C'est ce que tu vas croiser. Avec le Pack complet, tu les vois sur la carte et le GPS te les annonce à la voix." :
            "Avec le Pack complet, tu vois les panneaux sur la carte et le GPS te guide à la voix.");
          return;
        }
        vue.signaux(p);
        direPanneaux("Sur ton parcours. Zoome pour voir aussi les priorités, les passages piétons et les limitations.");
      }).catch(function (e) {
        if (window.console) console.warn("Panneaux :", e);
        if (c !== cree || c.p !== p) return;
        direPanneaux(essai < 4 ? "Le serveur des panneaux est occupé : nouvel essai dans quelques secondes…" : modeEssai ? "Les panneaux ne répondent pas pour l'instant." : "Les panneaux ne répondent pas pour l'instant. Garde ton parcours : ils s'ajouteront quand tu l'ouvriras.");
        if (essai < 4) setTimeout(function () { if (c === cree && c.p === p && !c.occupe) chercherPanneaux(c, p, essai + 1); }, 12000);
      });
    }
    function dire(ok, txt) { var e = $(".mp-info", zone); if (e) { e.className = "form-status trace-etat mp-info" + (ok === false ? " is-error" : ok ? " is-ok" : ""); e.textContent = txt || ""; } }
    function maj() {
      if (!vue || !cree) return;
      vue.marques(cree.pts);
      vue.trace(cree.p ? { chemin: pointsDuTrace(cree.p.d), options: [], position: null } : null);
      $(".mp-compteur", zone).textContent = cree.p && cree.pts.length ? "Environ " + navDuree(cree.p.min * 60) + " · " + km.format(cree.p.km) + " km, retour compris" : "0 min · 0 km";
      $('[data-mp="annuler"]', zone).disabled = $('[data-mp="effacer"]', zone).disabled = !cree.pts.length || !!cree.occupe;
      $all('[data-mp="garder"], [data-mp="gps"]', zone).forEach(function (b) { b.disabled = !cree.p || !!cree.calcul || !!cree.occupe; });
    }
    function recalculer(ajout) {
      var c = cree, n = c.n = (c.n || 0) + 1;
      if (vue) vue.signaux(null);
      $(".mp-puces", zone).innerHTML = "";
      direPanneaux("");
      if (!c.pts.length) { c.p = null; c.calcul = false; dire(null, ""); maj(); return; }
      c.calcul = true;
      maj();
      dire(null, "Calcul de ta boucle…");
      calculerPerso(donnees(c.dep), c.pts, options()).then(function (p) {
        if (c !== cree || n !== c.n) return;
        c.calcul = false;
        c.p = p;
        dire(null, p.demiTours.length ? "Au point " + p.demiTours.join(" et au point ") + ", tu repars par où tu es venu. Pour une vraie boucle, ajoute un point sur une autre route." :
          "Touche encore la carte pour rallonger, ou garde ce parcours.");
        maj();
        setTimeout(function () { if (c === cree && c.p === p && !c.occupe) chercherPanneaux(c, p, 0); }, 700);
      }).catch(function (e) {
        if (c !== cree || n !== c.n) return;
        c.calcul = false;
        if (ajout) { c.pts.pop(); }   // le point ne mène nulle part : on garde la boucle d'avant
        else c.p = null;
        dire(false, ajout ? "Impossible de passer par cet endroit en voiture : touche plus près d'une route." + (/connexion/.test(e.message) ? " (" + e.message + ")" : "") : e.message);
        maj();
      });
    }
    // sens interdits : on fait passer la boucle ailleurs quand c'est possible, sinon on prévient
    function corriger(c, p, reste) {
      var o = c.dep, tr = navTrace(pointsDuTrace(p.d), p.etapes[p.etapes.length - 1].d);
      var fautes = navViolations(o, tr, interditsLus().concat(contreSensOsm(o, tr)));
      if (!fautes.length || !reste) return Promise.resolve({ p: p, tr: tr, fautes: fautes });
      var f = fautes[0], cin = f.cin === null ? (f.c + 180) % 360 : f.cin, mieux = null;
      var leg = 0;
      while (leg < p.portions.length - 1 && p.portions[leg] <= f.s) leg++;
      var avant = c.via || c.pts, suite = Promise.resolve();
      [0, 90, -90].map(function (x) { return (cin + x + 360) % 360; }).filter(function (x) { return ecartCap(x, f.c) >= 40; }).forEach(function (cap) {
        suite = suite.then(function () {
          var r = cap * Math.PI / 180, q = [Math.round(f.x + 45 * Math.sin(r)), Math.round(f.y - 45 * Math.cos(r))];
          var pts = avant.slice(0, leg).concat([q], avant.slice(leg));
          return calculerPerso(donnees(c.dep), pts, options()).then(function (p2) {
            if (p2.km > p.km + 5 || p2.demiTours.length > p.demiTours.length) return;
            var t2 = navTrace(pointsDuTrace(p2.d), p2.etapes[p2.etapes.length - 1].d);
            return chargerOsm(o, t2, false).then(function () {
              var v2 = navViolations(o, t2, interditsLus().concat(contreSensOsm(o, t2)));
              if (v2.some(function (x) { return Math.hypot(x.x - f.x, x.y - f.y) < 25; }) || v2.length >= fautes.length) return;
              if (!mieux || p2.duree < mieux.p.duree) mieux = { p: p2, pts: pts };
            });
          }).catch(function () { /* cet essai n'a rien donné */ });
        });
      });
      return suite.then(function () {
        if (!mieux) return { p: p, tr: tr, fautes: fautes };
        c.via = mieux.pts;
        return corriger(c, mieux.p, reste - 1);
      });
    }
    function garder() {
      var c = cree;
      c.occupe = true;
      c.via = null;
      maj();
      dire(null, "Vérification des sens interdits, stops et feux… (jusqu'à 30 secondes si OpenStreetMap est occupé)");
      var tr0 = navTrace(pointsDuTrace(c.p.d), c.p.etapes[c.p.etapes.length - 1].d), p0 = c.p;
      // au bout de 40 secondes, on garde quand même : les panneaux s'ajoutent à l'ouverture du parcours
      var limite = new Promise(function (ok, ko) { setTimeout(function () { ko(new Error("trop long")); }, 40000); });
      Promise.race([limite, chargerOsm(c.dep, tr0, true).then(function () {
        return corriger(c, p0, 4);
      }).then(function (r) { return completerParcours(c.dep, r.p, true); })]).catch(function (e) {
        if (window.console) console.warn("Vérification :", e);
        p0.points = p0.points || [];
        p0.verifie = !!p0.sig;
        return p0;
      }).then(function (p) {
        c.occupe = false;
        if (c !== cree) return;
        var nom = $("#mp-nom").value.trim();
        var x = { id: c.id || "m" + Date.now().toString(36), nom: nom, label: c.label, ville: c.ville, dep: [+c.dep[0].toFixed(6), +c.dep[1].toFixed(6)], pts: c.pts, sansAutoroute: !!c.sansAutoroute, p: p };
        var l = mesLire(), i = l.map(function (y) { return y.id; }).indexOf(x.id);
        if (i < 0 && l.length >= MES_MAX) { dire(false, "Tu as déjà " + MES_MAX + " parcours : supprime-en un avant de garder celui-ci."); maj(); return; }
        if (i >= 0) l[i] = x; else l.push(x);
        if (!mesEcrire(l)) { dire(false, "Impossible de garder le parcours sur cet appareil (navigation privée, ou mémoire pleine)."); maj(); return; }
        attenteEcrire(null);
        etatEl.textContent = "";
        lister();
        montrer(x);
      });
    }
    zone.addEventListener("change", function (ev) {
      if (cree && ev.target.matches("[data-mp-autoroute]")) { cree.sansAutoroute = ev.target.checked; recalculer(); }
    });
    zone.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-mp]");
      if (!b) return;
      var a = b.getAttribute("data-mp");
      if (a === "annuler" && cree) { cree.pts.pop(); recalculer(); }
      else if (a === "effacer" && cree) { cree.pts = []; recalculer(); }
      else if ((a === "garder" || a === "gps") && cree && cree.p) { if (modeEssai) proposer(a); else garder(); }
    });

    // ---- les parcours gardés
    var nomDe = nomLibre, lister = majMesListes;
    listeEl.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-voir]");
      var x = b && mesLire().filter(function (y) { return y.id === b.getAttribute("data-voir"); })[0];
      if (x) montrer(x);
    });
    function montrer(x, discret) {
      fermerVue();
      cree = null;
      var p = x.p, ici = tour, d = donnees(x.dep, [p]);
      d.signaux = true;
      var items = (p.points || []).filter(function (e) { return !e.m; }).concat(p.etapes || []).sort(function (a, b) { return a.d - b.d || (a.t === "arrivee") - (b.t === "arrivee"); });
      var decor = decorParcours(p);
      zone.innerHTML = '<p class="mp-libre"><span class="mp-badge">Pour apprendre à conduire</span></p><h2 class="mp-titre" tabindex="-1">' + esc(nomDe(x)) + '</h2><p class="parcours-nom">' + km.format(p.km) + " km · environ " + navDuree(p.min * 60) +
        " · départ et arrivée : " + esc(x.label) + "</p>" +
        '<ul class="parcours-resume">' + pucesParcours(p) + "</ul>" +
        (p.sig ? "" : '<div class="notice mp-attente"><p><strong>Sens interdits, stops et feux pas encore vérifiés.</strong> <span class="mp-attente-txt" aria-live="polite">Recherche des panneaux…</span></p>' +
          '<button type="button" class="btn btn-ghost" data-mv="verifier" hidden>Réessayer maintenant</button></div>') +
        '<div class="guidage-lancer"><button type="button" class="btn btn-signal gps-demarrer" data-mv="gps"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 11l18-8-8 18-2-8z" fill="currentColor"/></svg>Démarrer le GPS</button>' +
        '<span class="small">Le passager tient le téléphone, ou il est sur un support. <strong>Les panneaux passent toujours avant le GPS.</strong>' +
        (APPAREIL_APPLE ? " Sur iPhone ou iPad, enlève le mode silencieux, sinon Safari coupe la voix." : "") + '</span></div><p class="form-status mp-gps" aria-live="polite"></p>' +
        '<div class="parcours-carte"><div class="parcours-map" role="region" aria-label="Carte de ton parcours"></div></div>' +
        '<p class="small">Touche un panneau pour savoir quoi faire, et zoome pour voir les priorités, les passages piétons et les limitations. Durée sans bouchons : compte un peu plus. Une priorité à droite est « probable » quand aucun panneau n\'est connu, et un panneau peut manquer : sur place, regarde toujours les vrais.</p>' +
        '<div class="perso-boutons mp-actions"><button type="button" class="btn btn-ghost" data-mv="modifier">Modifier</button>' +
        '<button type="button" class="btn btn-ghost" data-mv="nouveau">Créer un autre parcours</button><button type="button" class="btn btn-ghost" data-mv="supprimer">Supprimer</button></div>' +
        '<details class="parcours-details"><summary><span class="pd-titre">Voir les rues du parcours<span class="sub">' + (p.etapes || []).length + ' étapes</span></span></summary><ol class="parcours-etapes">' +
        items.map(function (e) {
          var ev = PARCOURS_TYPES[e.t] && e.t !== "giratoire";
          return '<li class="' + (ev ? "pe-evt pe-" + esc(e.t) : "pe-etape") + '"><button type="button" data-x="' + (+e.x) + '" data-y="' + (+e.y) + '"><span class="pe-d">' +
            (e.d < 1000 ? Math.round(e.d / 10) * 10 + " m" : km.format(e.d / 1000) + " km") + "</span><span>" + (ev ? panneauParcours(e.t, 20) : "") + esc(e.txt) + "</span></button></li>";
        }).join("") + "</ol></details>";
      var carte = $(".parcours-map", zone);
      chargerLeaflet().then(function (L) { if (ici === tour) { vue = vueLeaflet(L, carte, d, []); vue.choisir(0); vue.signaux(p); brancherSecteur(ici); } })
        .catch(function () { if (ici === tour) { carte.classList.add("parcours-map-vide"); carte.innerHTML = '<p class="note">La carte ne s\'affiche pas. Les étapes restent plus bas.</p>'; } });
      $all("[data-mv]", zone).forEach(function (b) {
        b.addEventListener("click", function () {
          var a = b.getAttribute("data-mv");
          if (a === "gps") {
            $(".mp-gps", zone).textContent = "";
            ouvrirNavigation({ o: x.dep, parcours: { nom: nomDe(x), d: p.d, min: p.min }, items: items, decor: decor, limites: p.limites, depart: [0, 0], lieu: LIEU_DEPART,
              secours: function () { setStatus($(".mp-gps", zone), false, "Le GPS ne s'ouvre pas sur cet appareil. Suis les étapes plus bas avec ton accompagnateur."); $(".parcours-details", zone).open = true; } });
          } else if (a === "modifier") commencer({ id: x.id, nom: x.nom, dep: x.dep, label: x.label, ville: x.ville, pts: x.pts.slice(), sansAutoroute: x.sansAutoroute });
          else if (a === "verifier") { b.hidden = true; completer(0);
          } else if (a === "nouveau") { fermerVue(); zone.innerHTML = ""; champ.value = ""; sec.scrollIntoView({ block: "start" }); champ.focus(); }
          else if (b.getAttribute("data-sur") !== "1") { b.setAttribute("data-sur", "1"); b.textContent = "Supprimer pour de bon ?"; }
          else { mesEcrire(mesLire().filter(function (y) { return y.id !== x.id; })); fermerVue(); zone.innerHTML = ""; lister(); champ.focus(); }
        });
      });
      $all(".parcours-etapes button", zone).forEach(function (b) {
        b.addEventListener("click", function () { if (vue) { vue.centrer(+b.getAttribute("data-x"), +b.getAttribute("data-y")); carte.scrollIntoView({ block: "center", behavior: reduit ? "auto" : "smooth" }); } });
      });
      // parcours gardé sans ses panneaux (serveur occupé, ou gardé avant) : on les cherche maintenant
      function completer(essai) {
        var txt = $(".mp-attente-txt", zone);
        if (txt) txt.textContent = "Recherche des panneaux…";
        completerParcours(x.dep, p, true).then(function () {
          mesEcrire(mesLire().map(function (y) { return y.id === x.id ? Object.assign(y, { p: p }) : y; }));
          lister();
          if (ici === tour) montrer(x, true);
        }).catch(function (e) {
          if (window.console) console.warn("Panneaux :", e);
          if (ici !== tour) return;
          if (essai < 3) { txt.textContent = "OpenStreetMap est occupé : nouvel essai dans quelques secondes…"; setTimeout(function () { if (ici === tour) completer(essai + 1); }, 10000); return; }
          txt.textContent = "OpenStreetMap ne répond pas pour l'instant. En attendant, ne te fie qu'aux panneaux de la route.";
          $('[data-mv="verifier"]', zone).hidden = false;
        });
      }
      if (!p.sig) completer(0);
      if (discret) return;
      var h = $(".mp-titre", zone);
      h.focus({ preventScroll: true });
      h.scrollIntoView({ block: "start", behavior: reduit ? "auto" : "smooth" });
    }
  }

  // Carte interactive (Leaflet, copié dans assets/vendor/leaflet/) avec le fond Plan IGN de la Géoplateforme
  // (gratuit, sans clé, données ouvertes de l'IGN). Chargée seulement sur la page qui en a besoin.
  var leafletPromesse = null;
  function chargerLeaflet() {
    if (window.L && window.L.map) return Promise.resolve(window.L);
    if (leafletPromesse) return leafletPromesse;
    leafletPromesse = new Promise(function (ok, ko) {
      var css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = link("assets/vendor/leaflet/leaflet.css");
      document.head.appendChild(css);
      var s = document.createElement("script");
      s.src = link("assets/vendor/leaflet/leaflet.js");
      s.onload = function () { if (window.L && window.L.map) ok(window.L); else ko(new Error("Leaflet")); };
      s.onerror = function () { leafletPromesse = null; ko(new Error("Leaflet")); };
      document.head.appendChild(s);
    });
    return leafletPromesse;
  }
  // Les tracés sont en mètres autour d'une origine (x vers l'est, y vers le bas) : on les replace en latitude / longitude.
  function origineParcours(d) {
    var carte = d.carte || {};
    if (carte.origine) return carte.origine;
    // anciens calculs : origine retrouvée grâce au point de départ du lien Google Maps
    var p = (d.parcours || [])[0] || {};
    var m = /origin=(-?[\d.]+),(-?[\d.]+)/.exec(p.gmaps || "");
    var dep = carte.depart || [0, 0];
    if (!m) return null;
    var lat0 = +m[1] + dep[1] / 110540;
    return [lat0, +m[2] - dep[0] / (Math.cos(lat0 * Math.PI / 180) * 111320)];
  }
  function lettreParcours(t) { return (PARCOURS_TYPES[t] || [""])[0]; }
  function vueLeaflet(L, el, d, pieges) {
    var o = origineParcours(d);
    if (!o) throw new Error("origine inconnue");
    var kx = Math.cos(o[0] * Math.PI / 180) * 111320, ky = 110540;
    var reduit = matchMedia("(prefers-reduced-motion: reduce)").matches;
    function ll(x, y) { return [o[0] - y / ky, o[1] + x / kx]; }
    function points(dstr) {
      var pts = [], x = 0, y = 0, re = /([Ml])(-?\d+) (-?\d+)/g, m;
      while ((m = re.exec(dstr || ""))) {
        if (m[1] === "M") { x = +m[2]; y = +m[3]; } else { x += +m[2]; y += +m[3]; }
        pts.push(ll(x, y));
      }
      return pts;
    }
    var sigCalques = [L.layerGroup(), L.layerGroup(), L.layerGroup()], secteurCalque = L.layerGroup(), sigPoints = [];
    function majSignaux() {
      var z = map.getZoom();
      [10, 13.5, 15].forEach(function (min, i) { if (z >= min) sigCalques[i].addTo(map); else map.removeLayer(sigCalques[i]); });
      if (z >= 14) secteurCalque.addTo(map); else map.removeLayer(secteurCalque);
    }
    function iconeZone(t, taille) {
      taille = taille || 18;
      return L.divIcon({ className: "pc-ico pc-img " + (taille > 18 ? "pc-mid" : "pc-zone"), html: panneauParcours(t, taille), iconSize: [taille, taille], iconAnchor: [taille / 2, taille / 2] });
    }
    function icone(t, lettre, titre) {
      var img = panneauParcours(t, 28);
      if (img) return L.divIcon({ className: "pc-ico pc-img pc-" + t, html: '<span title="' + esc(titre) + '">' + img + "</span>", iconSize: [28, 28], iconAnchor: [14, 14] });
      return L.divIcon({ className: "pc-ico pc-" + t, html: '<span title="' + esc(titre) + '">' + esc(lettre) + "</span>", iconSize: [24, 24], iconAnchor: [12, 12] });
    }
    var map = L.map(el, { scrollWheelZoom: false, zoomSnap: 0.5, minZoom: 7, maxZoom: 19, zoomControl: true });
    L.tileLayer("https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2" +
      "&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}", {
      minZoom: 7, maxZoom: 19, maxNativeZoom: 18,
      attribution: 'Fond : Plan IGN © <a href="https://www.ign.fr/" target="_blank" rel="noopener">IGN</a> · Parcours : © ' +
        '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs d\'OpenStreetMap</a>'
    }).addTo(map);
    map.attributionControl.setPrefix(false);
    // molette de la souris seulement après un clic sur la carte : la page défile normalement
    var clicPerso = null, persoCalque = L.layerGroup().addTo(map), traceCalque = L.layerGroup().addTo(map), actifCarte = 0;
    map.on("click", function (ev) {
      map.scrollWheelZoom.enable();
      if (clicPerso && o) {
        // tolérance du toucher : environ 22 pixels, en mètres au zoom actuel
        var mpp = 156543.03 * Math.cos(o[0] * Math.PI / 180) / Math.pow(2, map.getZoom());
        var xy = xyParcours(o, ev.latlng.lat, ev.latlng.lng);
        clicPerso(xy[0], xy[1], 22 * mpp);
      }
    });
    el.addEventListener("mouseleave", function () { map.scrollWheelZoom.disable(); });
    var dep = (d.carte || {}).depart || [0, 0];
    map.setView(ll(dep[0], dep[1]), 14);  // une vue d'abord : Leaflet ne dessine les tracés qu'une fois la carte placée
    var couleur = (getComputedStyle(document.documentElement).getPropertyValue(d.couleurVar || "--signal") || "").trim() || "#0A4F8F";
    var ps = d.parcours || [];
    var halo = null;
    var lignes = ps.map(function (p) { return L.polyline(points(p.d), { color: couleur, weight: 3, opacity: 0.3 }).addTo(map); });
    lignes.forEach(function (l, i) {
      l.on("click", function () {
        if (clicPerso) return;  // en création, toucher la carte sert à tracer
        var b = $('.parcours-onglet[data-p="' + i + '"]');
        if (b) b.click();
      });
    });
    var marqueurs = L.layerGroup().addTo(map);
    var rouge = (getComputedStyle(document.documentElement).getPropertyValue("--stop") || "").trim() || "#B3141B";
    // tous les panneaux du secteur, en petit, quand on zoome assez (sinon la carte serait illisible)
    var zoneCalque = L.layerGroup();
    (d.zone || []).forEach(function (z) {
      var t = PARCOURS_ZONE[z[2]];
      if (!t || !PARCOURS_PANNEAUX[t]) return;
      L.marker(ll(z[0], z[1]), { icon: iconeZone(t), keyboard: false })
        .bindPopup(function () { return conseilHtml(o, t, z[0], z[1]); }).addTo(zoneCalque);
    });
    function majZone() { if (map.getZoom() >= 15) zoneCalque.addTo(map); else map.removeLayer(zoneCalque); }
    map.on("zoomend", majZone);
    map.on("zoomend", majSignaux);
    // les pièges du secteur, numérotés
    (pieges || []).forEach(function (q) {
      L.marker(ll(q.x, q.y), { icon: L.divIcon({ className: "pc-piege", html: "<span>" + q.num + "</span>", iconSize: [22, 22], iconAnchor: [-6, 26] }),
        zIndexOffset: 900, keyboard: false, title: "Piège n° " + q.num })
        .bindPopup(function () { return "<p class=\"pc-bulle-num\">Piège n° " + q.num + "</p>" + conseilHtml(o, q.t, q.x, q.y, q.txt); }).addTo(map);
    });
    var curseur = null, moi = null;
    L.marker(ll(dep[0], dep[1]), { icon: icone("depart", "D", d.titreDepart || "Centre d'examen : départ et arrivée"), zIndexOffset: 1000, keyboard: false }).addTo(map);
    if (d.fin) L.marker(ll(d.fin[0], d.fin[1]), { zIndexOffset: 1100, keyboard: false, title: "La suite du parcours est dans l'abonnement",
      icon: L.divIcon({ className: "pc-fin", html: "<span>" + cadenasParcours(18) + "</span>", iconSize: [34, 34], iconAnchor: [17, 17] }) })
      .bindPopup('<p><strong>La suite est dans l\'abonnement</strong></p><p>Le parcours continue d\'ici et revient au centre.</p><p><a href="' + esc(link("pack-candidat-libre/") + "?formule=parcours#acheter") + '">Débloquer les parcours</a></p>').addTo(map);
    setTimeout(function () { map.invalidateSize(); }, 0);
    return {
      choisir: function (i) {
        actifCarte = i;
        lignes.forEach(function (l, k) {
          l.setStyle(k === i ? { color: couleur, weight: 6, opacity: 0.95 } : { color: rouge, weight: 3, opacity: 0.6 });
        });
        if (!lignes[i]) return;
        if (halo) map.removeLayer(halo);
        halo = L.polyline(lignes[i].getLatLngs(), { color: "#ffffff", weight: 10, opacity: 0.9, interactive: false }).addTo(map);
        lignes[i].bringToFront();
        marqueurs.clearLayers();
        var p = ps[i];
        if (!d.signaux) (p.points || []).concat((p.etapes || []).filter(function (e) { return e.t === "giratoire"; })).forEach(function (e) {
          if (!lettreParcours(e.t)) return;
          L.marker(ll(e.x, e.y), { icon: icone(e.t, lettreParcours(e.t), PARCOURS_TYPES[e.t][1]), keyboard: false })
            .bindPopup(function () { return conseilHtml(o, e.t, e.x, e.y, e.txt); }).addTo(marqueurs);
        });
        map.fitBounds(lignes[i].getBounds(), { padding: [24, 24], animate: false });
        majZone();
      },
      centrer: function (x, y, z) { map.setView(ll(x, y), z || 17, { animate: !reduit }); },
      curseur: function (x, y) {
        if (curseur) { map.removeLayer(curseur); curseur = null; }
        if (x == null) return;
        curseur = L.circleMarker(ll(x, y), { radius: 14, color: "#F2B705", weight: 4, fill: false, interactive: false }).addTo(map);
      },
      position: function (x, y, suivre) {
        if (x == null) { if (moi) { map.removeLayer(moi); moi = null; } return; }
        if (!moi) moi = L.circleMarker(ll(x, y), { radius: 8, color: "#fff", weight: 3, fillColor: "#1B66B3", fillOpacity: 1, interactive: false }).addTo(map);
        else moi.setLatLng(ll(x, y));
        if (suivre) map.setView(ll(x, y), Math.max(map.getZoom(), 16), { animate: !reduit });  // la carte suit, comme un GPS
      },
      // panneaux du parcours (plus on zoome, plus il y en a) et panneaux du coin
      signaux: function (p) {
        sigCalques.forEach(function (c) { c.clearLayers(); });
        sigPoints = p ? (p.points || []).concat((p.etapes || []).filter(function (e) { return e.t === "giratoire"; })) : [];
        sigPoints.forEach(function (e) {
          if (!PARCOURS_PANNEAUX[e.t]) return;
          var n = /^(pietons|ralentisseur)$/.test(e.t) ? 2 : /^(priorite|prioritaire)$/.test(e.t) ? 1 : 0;
          L.marker(ll(e.x, e.y), { icon: n ? iconeZone(e.t, 22) : icone(e.t, "", PARCOURS_TYPES[e.t][1]), keyboard: false, zIndexOffset: n ? 100 : 400 })
            .bindPopup(function () { return conseilHtml(o, e.t, e.x, e.y, e.txt); }).addTo(sigCalques[n]);
        });
        ((p && p.limites) || []).forEach(function (l) {
          if (!l[1]) return;
          L.marker(ll(l[2], l[3]), { icon: L.divIcon({ className: "pc-limite", html: disqueLimite(l[1]), iconSize: [26, 26], iconAnchor: [-4, 13] }), keyboard: false, zIndexOffset: 200 })
            .bindPopup("<div class=\"pc-bulle\"><strong>Limitation à " + (+l[1]) + " km/h</strong><p>À partir d'ici, tu ne dépasses pas " + (+l[1]) + " km/h. Le panneau sur place passe avant la carte.</p></div>").addTo(sigCalques[1]);
        });
        majSignaux();
      },
      secteur: function (liste) {
        secteurCalque.clearLayers();
        var b = map.getBounds().pad(0.3);
        liste.forEach(function (e) {
          if (!b.contains([e.la, e.lo])) return;
          var xy = xyParcours(o, e.la, e.lo);
          if (sigPoints.some(function (q) { return Math.abs(q.x - xy[0]) + Math.abs(q.y - xy[1]) < 35; })) return;
          L.marker([e.la, e.lo], { icon: iconeZone(e.t), keyboard: false }).bindPopup(function () { return conseilHtml(o, e.t, xy[0], xy[1]); }).addTo(secteurCalque);
        });
        majSignaux();
      },
      surVue: function (fn) { map.on("moveend", fn); },
      cadre: function () { var b = map.getBounds(); return map.getZoom() >= 14 ? [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()] : null; },
      surClic: function (fn) { clicPerso = fn; el.classList.toggle("pc-creation", !!fn); },
      // tracé rue par rue : le chemin déjà tracé (violet), la position, et les rues possibles au prochain carrefour (vert)
      trace: function (t) {
        traceCalque.clearLayers();
        lignes.forEach(function (l, k) { l.setStyle({ opacity: t ? 0.12 : k === actifCarte ? 0.95 : 0.6 }); });
        if (halo) halo.setStyle({ opacity: t ? 0 : 0.9 });
        [marqueurs].concat(sigCalques).forEach(function (c) { c.eachLayer(function (m) { m.setOpacity(t ? 0.35 : 1); }); });
        if (!t) return;
        var vert = (getComputedStyle(document.documentElement).getPropertyValue("--ok") || "").trim() || "#1D7A45";
        if (t.chemin.length > 1) {
          var lls = t.chemin.map(function (p) { return ll(p[0], p[1]); });
          L.polyline(lls, { color: "#ffffff", weight: 11, opacity: 0.9, interactive: false }).addTo(traceCalque);
          L.polyline(lls, { color: "#6A2C91", weight: 6, opacity: 0.95, interactive: false }).addTo(traceCalque);
        }
        t.options.forEach(function (op) {
          var lls = op.pts.map(function (p) { return ll(p[0], p[1]); });
          L.polyline(lls, { color: "#ffffff", weight: 12, opacity: 0.85, interactive: false }).addTo(traceCalque);
          L.polyline(lls, { color: vert, weight: 8, opacity: 0.9, dashArray: op.deja ? "4 10" : null, interactive: false }).addTo(traceCalque);
          // flèche à 40 m du carrefour (au milieu si la rue est plus courte), dans le sens de la rue ; on peut la toucher
          var p = op.pts, total = 0, k;
          for (k = 1; k < p.length; k++) total += Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]);
          var reste = Math.min(40, total / 2), a = p[0], b = p[p.length - 1], ici = p[0];
          for (k = 1; k < p.length; k++) {
            a = p[k - 1]; b = p[k];
            var l = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (l >= reste || k === p.length - 1) { var u = l ? Math.min(1, reste / l) : 0; ici = [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])]; break; }
            reste -= l;
          }
          var angle = Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI;
          L.marker(ll(ici[0], ici[1]), { zIndexOffset: 1200, keyboard: false,
            icon: L.divIcon({ className: "tr-fleche" + (op.conseille ? " tr-conseille" : ""), iconSize: [34, 34], iconAnchor: [17, 17],
              html: '<span class="tr-rond" style="transform:rotate(' + Math.round(angle) + 'deg)"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
                '<path d="M12 19V6M6.5 11 12 5.5l5.5 5.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
                (op.num ? '<span class="tr-num">' + op.num + "</span>" : "") })
          }).on("click", function () { if (clicPerso) clicPerso(ici[0], ici[1], 5, op); })
            .addTo(traceCalque);
        });
        // où l'on est (au-dessus des panneaux, sous les flèches)
        if (t.position) L.marker(ll(t.position[0], t.position[1]), { zIndexOffset: 1150, keyboard: false, interactive: false,
          icon: L.divIcon({ className: "tr-moi", html: "<span></span>", iconSize: [24, 24], iconAnchor: [12, 12] }) }).addTo(traceCalque);
      },
      voir: function (x, y) { map.panInside(ll(x, y), { padding: [110, 110], animate: !reduit }); },
      marques: function (liste) {
        persoCalque.clearLayers();
        (liste || []).forEach(function (q, i) {
          L.marker(ll(q[0], q[1]), { icon: L.divIcon({ className: "pc-perso", html: "<span>" + (i + 1) + "</span>", iconSize: [26, 26], iconAnchor: [13, 13] }),
            zIndexOffset: 1100, keyboard: false, interactive: false }).addTo(persoCalque);
        });
      },
      peutCreer: true,
      detruire: function () { map.remove(); }
    };
  }
  // Secours sans Leaflet : plan dessiné en SVG avec les rues autour (fond calculé par le robot).
  function vueSvg(el, d) {
    var vb = (d.carte || {}).vb || [0, 0, 1000, 1000];
    var fond = (d.carte || {}).fond || {};
    var dep = (d.carte || {}).depart || [0, 0];
    var ps = d.parcours || [];
    el.classList.add("parcours-map-svg");
    el.innerHTML = '<svg viewBox="' + vb.join(" ") + '" role="img" aria-label="Plan du parcours autour du centre">' +
      '<path class="pc-rue" d="' + esc(fond.rue || "") + '"/><path class="pc-moyen" d="' + esc(fond.moyen || "") + '"/>' +
      '<path class="pc-grand" d="' + esc(fond.grand || "") + '"/>' +
      ps.map(function (p, i) { return '<path class="pc-trace" data-p="' + i + '" d="' + esc(p.d) + '"/>'; }).join("") +
      '<g class="pc-points"></g>' +
      '<g class="pc-depart pc-repere" data-x="' + (+dep[0]) + '" data-y="' + (+dep[1]) + '"><title>Centre d\'examen (départ et arrivée)</title>' +
      '<circle r="10"/><text dy="4">D</text></g></svg>' +
      '<div class="parcours-zoom"><button type="button" class="btn btn-ghost" data-z="0.7" aria-label="Zoomer">+</button>' +
      '<button type="button" class="btn btn-ghost" data-z="1.4" aria-label="Dézoomer">−</button>' +
      '<button type="button" class="btn btn-ghost" data-z="0" aria-label="Voir tout le parcours">Tout</button></div>';
    var svg = $("svg", el);
    var vue = vb.slice();
    function majReperes() {
      var r = svg.getBoundingClientRect();
      var k = Math.max(vue[2] / (r.width || 600), vue[3] / (r.height || 600));
      $all(".pc-repere", el).forEach(function (g) {
        g.setAttribute("transform", "translate(" + g.getAttribute("data-x") + " " + g.getAttribute("data-y") + ") scale(" + k.toFixed(3) + ")");
      });
    }
    function appliquer() { svg.setAttribute("viewBox", vue.map(function (v) { return Math.round(v); }).join(" ")); majReperes(); }
    function zoomer(f, cx, cy) {
      if (!f) { vue = vb.slice(); appliquer(); return; }
      var nw = Math.min(vb[2] * 1.5, Math.max(150, vue[2] * f)), nh = vue[3] * nw / vue[2];
      cx = cx === undefined ? vue[0] + vue[2] / 2 : cx;
      cy = cy === undefined ? vue[1] + vue[3] / 2 : cy;
      vue = [cx - nw / 2, cy - nh / 2, nw, nh];
      appliquer();
    }
    $all(".parcours-zoom [data-z]", el).forEach(function (b) {
      b.addEventListener("click", function () { zoomer(+b.getAttribute("data-z")); });
    });
    var glisse = null;
    svg.addEventListener("pointerdown", function (e) {
      glisse = { x: e.clientX, y: e.clientY, v: vue.slice() };
      if (svg.setPointerCapture) svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener("pointermove", function (e) {
      if (!glisse) return;
      var r = svg.getBoundingClientRect();
      var k = Math.max(vue[2] / r.width, vue[3] / r.height);
      vue = [glisse.v[0] - (e.clientX - glisse.x) * k, glisse.v[1] - (e.clientY - glisse.y) * k, vue[2], vue[3]];
      appliquer();
    });
    ["pointerup", "pointercancel"].forEach(function (t) { svg.addEventListener(t, function () { glisse = null; }); });
    return {
      choisir: function (i) {
        $all(".pc-trace", el).forEach(function (t) { t.classList.toggle("actif", +t.getAttribute("data-p") === i); });
        var actif = $('.pc-trace[data-p="' + i + '"]', el);
        if (actif) actif.parentNode.insertBefore(actif, $(".pc-points", el));
        var p = ps[i];
        $(".pc-points", el).innerHTML = (p.points || []).concat((p.etapes || []).filter(function (e) { return e.t === "giratoire"; }))
          .filter(function (e) { return lettreParcours(e.t); }).map(function (e) {
            var code = PARCOURS_PANNEAUX[e.t];
            return '<g class="pc-repere pc-' + esc(e.t) + '" data-x="' + (+e.x) + '" data-y="' + (+e.y) + '"><title>' +
              esc(PARCOURS_TYPES[e.t][1]) + "</title>" + (code ? '<image href="' + esc(ROOT + "assets/panneaux/" + code + ".svg") +
              '" x="-10" y="-10" width="20" height="20"/>' : '<circle r="8"/><text dy="3.5">' + esc(lettreParcours(e.t)) + "</text>") + "</g>";
          }).join("");
        majReperes();
      },
      curseur: function () {},
      position: function () {},
      trace: function () {},
      voir: function () {},
      centrer: function (x, y) {
        var w = Math.min(vb[2], 800);
        vue = [0, 0, w, w * vb[3] / vb[2]];
        zoomer(1, x, y);
      },
      detruire: function () { el.innerHTML = ""; }
    };
  }

  /* ---------- Menu à trois barres (téléphone) ---------- */
  // Sans JavaScript, le bouton reste caché et les onglets restent affichés comme avant.
  function initMenu() {
    var btn = $(".menu-btn");
    var header = $(".site-header");
    if (!btn || !header) return;
    document.documentElement.classList.add("js-menu");
    btn.hidden = false;
    function ouvrir(oui, rendreFocus) {
      header.classList.toggle("menu-ouvert", oui);
      btn.setAttribute("aria-expanded", oui ? "true" : "false");
      btn.setAttribute("aria-label", oui ? "Fermer le menu" : "Ouvrir le menu");
      if (!oui && rendreFocus) btn.focus();
    }
    btn.addEventListener("click", function () { ouvrir(btn.getAttribute("aria-expanded") !== "true", false); });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && header.classList.contains("menu-ouvert")) ouvrir(false, true);
    });
    document.addEventListener("click", function (ev) {
      if (header.classList.contains("menu-ouvert") && !header.contains(ev.target)) ouvrir(false, false);
    });
    $all(".site-nav a", header).forEach(function (a) { a.addEventListener("click", function () { ouvrir(false, false); }); });
  }

  /* ---------- Démarrage ---------- */
  function start() {
    initMenu();
    majIconeCompte();
    initSiConfig();
    initNoter(); // avant initGates : le retour après connexion garde le moniteur choisi (?m=)
    initGates();
    initMotsDePasse();
    initCompte();
    $all("form[data-finder]").forEach(initFinder);
    initRanking();
    initFiltresVille();
    initCalc();
    initForms();
    initChecklist();
    initAlertes();
    initTestEligibilite();
    initEtat();
    initPack();
    initBadge();
    initClics();
    initContact();
    initContinuer();
    initAdmin();
    initRapport();
    initTotal();
    initDemandesPros();
    initOffres();
    initOffreForm();
    initMessagerie();
    initMessagesBtn();
    initProTabs();
    initQuiz();
    initCours();
    initScenes();
    initExamensBlancs();
    initParcours();
    initMonParcours();
    // lien vers un volet replié (#credits de la page des panneaux) : on l'ouvre
    var volet = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (volet && volet.tagName === "DETAILS") volet.open = true;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
