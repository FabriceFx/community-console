/**
 * Service Worker de l'extension Chrome (Manifest V3).
 *
 * Responsabilités :
 * - Exécuter tous les appels réseau IA (Gemini et Claude) hors du contexte de la page
 *   pour qu'aucune clé API n'apparaisse jamais dans le DOM ou la console du fil ;
 * - Appliquer un délai d'expiration de 30 s, un verrou d'unicité par onglet dans
 *   `chrome.storage.session` (aucun état en variable globale) et un compteur quotidien
 *   d'appels dans `chrome.storage.local` ;
 * - Purger automatiquement les brouillons en cache expirés (> 48 h) ;
 * - Conserver la compatibilité avec le relais `sendToWebapp` existant.
 */

if (typeof importScripts === 'function') {
  try {
    importScripts('modeles.js', 'i18n.js');
  } catch (e) {
    // Exécution isolée dans un banc de test Node VM
  }
}

const DELAI_EXPIRATION_IA_MS = 30000;
const DUREE_VERROU_ONGLET_MS = 35000;
const DUREE_EXPIRATION_CACHE_MS = 48 * 60 * 60 * 1000;

const MODELES_PAR_DEFAUT_SW = {
  gemini: 'gemini-3.8-flash',
  claude: 'claude-haiku-4-5-20251001'
};

// Registre éphémère des AbortController liés aux requêtes HTTP actuellement en vol
// dans cette instance active du Service Worker (permet une annulation immédiate au clic sur « Arrêter »).
const CONTROLEURS_EN_VOL = {};

/**
 * Masque toute clé API (Gemini `AIza...`, Anthropic `sk-ant-...`, paramètre `key=`)
 * avant renvoi d'un message d'erreur. Aucune clé n'est jamais écrite dans la console.
 *
 * @param {*} valeur
 * @returns {string}
 */
function masquerSecrets(valeur) {
  return String(valeur === null || valeur === undefined ? '' : valeur)
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[MASQUÉE]')
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[CLÉ_MASQUÉE]')
    .replace(/sk-ant-[0-9A-Za-z\-_]{10,}/g, '[CLÉ_MASQUÉE]');
}

/**
 * Renvoie une chaîne traduite via `PE_I18N` si chargé, ou un message de secours.
 * @param {string} cle
 * @param {string} secours
 * @returns {string}
 */
function messageTraduit(cle, secours) {
  if (typeof globalThis !== 'undefined' && globalThis.PE_I18N && typeof globalThis.PE_I18N.t === 'function') {
    return globalThis.PE_I18N.t(cle);
  }
  return secours;
}

/**
 * Lit des clés depuis une zone `chrome.storage` sous forme de Promise.
 * @param {Object} zone `chrome.storage.local` ou `chrome.storage.session`
 * @param {Array<string>|null} cles
 * @returns {Promise<Object>}
 */
function lireStockage(zone, cles) {
  return new Promise((resolve) => {
    if (!zone || typeof zone.get !== 'function') {
      resolve({});
      return;
    }
    zone.get(cles, (res) => resolve(res || {}));
  });
}

/**
 * Écrit un objet dans une zone `chrome.storage` sous forme de Promise.
 * @param {Object} zone
 * @param {Object} valeurs
 * @returns {Promise<void>}
 */
function ecrireStockage(zone, valeurs) {
  return new Promise((resolve) => {
    if (!zone || typeof zone.set !== 'function') {
      resolve();
      return;
    }
    zone.set(valeurs, () => resolve());
  });
}

/**
 * Supprime une ou plusieurs clés d'une zone `chrome.storage` sous forme de Promise.
 * @param {Object} zone
 * @param {string|Array<string>} cles
 * @returns {Promise<void>}
 */
function supprimerStockage(zone, cles) {
  return new Promise((resolve) => {
    if (!zone || typeof zone.remove !== 'function') {
      resolve();
      return;
    }
    zone.remove(cles, () => resolve());
  });
}

/**
 * Zone de stockage éphémère de session pour les verrous d'onglets (survit au réveil du SW).
 * Replie sur `chrome.storage.local` si `session` n'est pas exposée par le banc de test.
 * @returns {Object|null}
 */
function zoneSession() {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    return chrome.storage.session || chrome.storage.local || null;
  }
  return null;
}

/**
 * Zone de stockage local permanent (clés API, compteur quotidien, cache 48 h).
 * @returns {Object|null}
 */
function zoneLocale() {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    return chrome.storage.local;
  }
  return null;
}

/**
 * Date courante au format `YYYY-MM-DD` (fuseau local) pour le compteur journalier.
 * @returns {string}
 */
function dateDuJour() {
  const d = new Date();
  const annee = d.getFullYear();
  const mois = String(d.getMonth() + 1).padStart(2, '0');
  const jour = String(d.getDate()).padStart(2, '0');
  return annee + '-' + mois + '-' + jour;
}

/**
 * Lit le nombre d'appels IA effectués aujourd'hui sans l'incrémenter.
 * @returns {Promise<{date: string, total: number}>}
 */
async function lireCompteurQuotidien() {
  const aujourdHui = dateDuJour();
  const donnees = await lireStockage(zoneLocale(), ['compteurAppelsJour']);
  const c = donnees.compteurAppelsJour;
  if (!c || c.date !== aujourdHui || typeof c.total !== 'number') {
    return { date: aujourdHui, total: 0 };
  }
  return { date: aujourdHui, total: c.total };
}

/**
 * Incrémente d'une unité le compteur quotidien d'appels IA dans `chrome.storage.local`.
 * @returns {Promise<number>} Le nouveau total du jour
 */
async function incrementerCompteurQuotidien() {
  const actuel = await lireCompteurQuotidien();
  const suivant = { date: actuel.date, total: actuel.total + 1 };
  await ecrireStockage(zoneLocale(), { compteurAppelsJour: suivant });
  return suivant.total;
}

/**
 * Tente de poser un verrou de génération pour un onglet donné.
 * Refuse si un verrou actif (< 35 s) existe déjà pour cet onglet.
 *
 * @param {string} cleVerrou Identifiant du verrou d'onglet
 * @returns {Promise<boolean>} true si le verrou est acquis
 */
async function acquerirVerrouOnglet(cleVerrou) {
  const session = zoneSession();
  if (!session) return true;

  const maintenant = Date.now();
  const lu = await lireStockage(session, [cleVerrou]);
  const horodatage = lu[cleVerrou];

  if (typeof horodatage === 'number' && (maintenant - horodatage) < DUREE_VERROU_ONGLET_MS) {
    return false;
  }

  await ecrireStockage(session, { [cleVerrou]: maintenant });
  return true;
}

/**
 * Libère le verrou de génération d'un onglet.
 * @param {string} cleVerrou
 * @returns {Promise<void>}
 */
async function libererVerrouOnglet(cleVerrou) {
  await supprimerStockage(zoneSession(), cleVerrou);
}

/**
 * Purge les brouillons pré-générés en cache dans `chrome.storage.local`.
 * Supprime soit uniquement les entrées de plus de 48 h, soit la totalité si `toutVider` vaut true.
 *
 * @param {boolean} [toutVider]
 * @returns {Promise<number>} Nombre d'entrées supprimées
 */
async function purgerCacheBrouillons(toutVider) {
  const local = zoneLocale();
  if (!local) return 0;

  const tout = await lireStockage(local, null);
  const maintenant = Date.now();
  const aSupprimer = [];

  Object.keys(tout).forEach((cle) => {
    if (!cle.startsWith('brouillon_cache_')) return;
    const entree = tout[cle];
    const creeLe = entree && typeof entree.creeLe === 'number' ? entree.creeLe : 0;
    if (toutVider || !creeLe || (maintenant - creeLe) >= DUREE_EXPIRATION_CACHE_MS) {
      aSupprimer.push(cle);
    }
  });

  if (aSupprimer.length > 0) {
    await supprimerStockage(local, aSupprimer);
  }
  return aSupprimer.length;
}

/**
 * Enregistre un brouillon pré-généré dans `chrome.storage.local` sous la clé du fil.
 * @param {string} idFil
 * @param {{texte: string, titre?: string, provider?: string, model?: string, creeLe?: number}} donnees
 * @returns {Promise<void>}
 */
async function enregistrerBrouillonCache(idFil, donnees) {
  const propre = String(idFil || '').trim();
  if (!propre || !donnees || !donnees.texte) return;
  const cle = 'brouillon_cache_' + propre;
  await ecrireStockage(zoneLocale(), {
    [cle]: {
      id: propre,
      texte: String(donnees.texte),
      titre: String(donnees.titre || ''),
      provider: String(donnees.provider || ''),
      model: String(donnees.model || ''),
      extraitSeul: donnees.extraitSeul !== false,
      creeLe: typeof donnees.creeLe === 'number' ? donnees.creeLe : Date.now()
    }
  });
}

/**
 * Lit le brouillon en cache d'un fil après purge automatique des entrées de plus de 48 h.
 * @param {string} idFil
 * @returns {Promise<Object|null>}
 */
async function lireBrouillonCacheFil(idFil) {
  await purgerCacheBrouillons(false);
  const propre = String(idFil || '').trim();
  if (!propre) return null;
  const cle = 'brouillon_cache_' + propre;
  const lu = await lireStockage(zoneLocale(), [cle]);
  return lu[cle] || null;
}

/**
 * Renvoie la liste des identifiants de fils qui disposent actuellement d'un brouillon
 * valide (< 48 h) dans `chrome.storage.local`.
 *
 * @param {Array<string>} [filtreIds] Liste optionnelle d'IDs à tester
 * @returns {Promise<Array<string>>}
 */
async function listerIdsBrouillonsPrets(filtreIds) {
  await purgerCacheBrouillons(false);
  const tout = await lireStockage(zoneLocale(), null);
  const prets = Object.keys(tout)
    .filter((k) => k.startsWith('brouillon_cache_') && tout[k] && tout[k].texte)
    .map((k) => k.slice('brouillon_cache_'.length));

  if (Array.isArray(filtreIds) && filtreIds.length > 0) {
    const ensemble = {};
    filtreIds.forEach((id) => { ensemble[String(id)] = true; });
    return prets.filter((id) => !!ensemble[id]);
  }
  return prets;
}

/**
 * Construit le prompt système final en remplaçant `{prenom}` si le prénom de l'auteur est connu.
 * @param {string} promptConfigure
 * @param {string} prenom
 * @returns {string}
 */
function preparerPromptSysteme(promptConfigure, prenom) {
  const defaut = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES)
    ? globalThis.PE_MODELES.PROMPT_SYSTEME_DEFAUT
    : "Tu aides un Expert Produit bénévole de la Communauté d'aide Google à rédiger un brouillon de réponse.";

  const consigne = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES)
    ? '\n\n' + globalThis.PE_MODELES.CONSIGNE_LECTURE_INTERNE
    : '';
  const base = (String(promptConfigure || '').trim() || defaut) + consigne;
  const prenomPropre = String(prenom || '').trim();

  if (!prenomPropre) {
    return base
      .replace(/Bonjour\s+\{prenom\}\s*,/g, () => 'Bonjour,')
      .replace(/\{prenom\}/g, () => '');
  }
  return base.replace(/\{prenom\}/g, () => prenomPropre);
}

/**
 * Compose le message utilisateur structuré transmis au fournisseur d'IA à partir des éléments du fil.
 *
 * @param {Object} donneesFil Informations extraites de la page du fil
 * @returns {string}
 */
function construireMessageUtilisateur(donneesFil) {
  const d = donneesFil || {};
  const lignes = [];

  if (d.produit || d.categorie) {
    const etiquetteProduit = [d.produit, d.categorie].filter(Boolean).join(' · ');
    lignes.push('Produit et catégorie : ' + etiquetteProduit);
  }
  if (d.plateforme) {
    lignes.push('Plateforme : ' + d.plateforme);
  }
  if (d.prenom || d.auteur) {
    lignes.push("Prénom ou pseudo de l'auteur : " + (d.prenom || d.auteur));
  }
  if (d.langue) {
    lignes.push('Langue détectée de la question : ' + d.langue);
  }
  if (d.titre) {
    lignes.push('\nTitre du fil :\n' + d.titre);
  }

  lignes.push('\nCorps de la question :\n"""\n' + String(d.corps || d.contenu || '').trim() + '\n"""');

  if (d.extraitSeul) {
    lignes.push("\nConsigne interne, à ne jamais évoquer dans la réponse : ne suppose aucun détail qui ne figure pas ci-dessus. Si un élément décisif manque, pose une question précise sur le problème.");
  }

  if (Array.isArray(d.reponsesExistantes) && d.reponsesExistantes.length > 0) {
    const apercuReponses = d.reponsesExistantes
      .slice(0, 6)
      .map((r, idx) => (idx + 1) + '. ' + (r.author || 'Intervenant') + ' : ' + String(r.text || '').slice(0, 600))
      .join('\n\n');
    lignes.push('\nRéponses déjà publiées dans ce fil (ne répète pas ce qui a déjà été essayé sans succès) :\n"""\n' + apercuReponses + '\n"""');
  }

  if (d.modeleBase) {
    lignes.push(
      "\nMODÈLE DE RÉPONSE TYPE À ADAPTER :\n" +
      "Adapte le modèle ci-dessous à la langue de l'auteur et aux détails précis de sa question, en conservant ses règles de fond et ses liens utiles :\n" +
      '"""\n' + String(d.modeleBase).trim() + '\n"""'
    );
  }

  return lignes.join('\n');
}

/**
 * Exécute une requête `fetch` encadrée par un délai d'expiration strict de 30 secondes.
 *
 * Le corps est lu ici, et non par l'appelant : `fetch` aboutit dès les en-têtes reçus, et un
 * corps qui n'arrive jamais échapperait sinon au délai comme au bouton « Arrêter ».
 *
 * @param {string} url
 * @param {Object} optionsFetch
 * @param {number} [delaiMs]
 * @param {string} [cleAnnulation] Clé sous laquelle la requête peut être interrompue
 * @returns {Promise<{status: number, ok: boolean, texte: string}>}
 */
async function fetchAvecDelai(url, optionsFetch, delaiMs, cleAnnulation) {
  const budget = typeof delaiMs === 'number' && delaiMs > 0 ? delaiMs : DELAI_EXPIRATION_IA_MS;

  const lireReponse = async (options) => {
    const reponse = await fetch(url, options);
    return { status: reponse.status, ok: reponse.ok, texte: await reponse.text() };
  };

  if (typeof AbortController === 'undefined') {
    return lireReponse(optionsFetch);
  }

  const controleur = new AbortController();
  let annuleManuellement = false;

  if (cleAnnulation) {
    CONTROLEURS_EN_VOL[cleAnnulation] = {
      annuler() {
        annuleManuellement = true;
        controleur.abort();
      }
    };
  }

  let minuteur = null;
  if (typeof setTimeout === 'function') {
    minuteur = setTimeout(() => controleur.abort(), budget);
  }

  try {
    return await lireReponse(Object.assign({}, optionsFetch, { signal: controleur.signal }));
  } catch (err) {
    if (err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || '')))) {
      if (annuleManuellement) {
        const erreurAnnulation = new Error('Génération interrompue par l\'utilisateur.');
        erreurAnnulation.code = 'CANCELLED';
        throw erreurAnnulation;
      }
      const erreurDelai = new Error(messageTraduit('errTimeout', "Délai d'expiration dépassé (30 s). Vérifiez votre connexion ou réessayez."));
      erreurDelai.code = 'TIMEOUT';
      throw erreurDelai;
    }
    throw err;
  } finally {
    if (cleAnnulation) {
      delete CONTROLEURS_EN_VOL[cleAnnulation];
    }
    if (minuteur !== null && typeof clearTimeout === 'function') {
      clearTimeout(minuteur);
    }
  }
}

/**
 * Traduit un code d'erreur HTTP d'API IA en message clair et actionnable pour l'utilisateur.
 *
 * @param {number} statut Code HTTP
 * @param {string} detailFournisseur Message éventuel retourné par l'API (assaini)
 * @returns {string}
 */
function traduireErreurHttpIa(statut, detailFournisseur) {
  const detailPropre = masquerSecrets(detailFournisseur).trim();

  if (statut === 401 || statut === 403) {
    return messageTraduit('errInvalidKey', 'Clé API refusée par le fournisseur. Vérifiez votre clé dans les options.') +
      (detailPropre ? ' (' + detailPropre + ')' : '');
  }
  if (statut === 429) {
    return messageTraduit('errQuota', "Quota ou limite d'appels atteint (HTTP 429). Patientez quelques instants.") +
      (detailPropre ? ' (' + detailPropre + ')' : '');
  }
  if (statut === 404) {
    return 'Modèle IA introuvable (HTTP 404). Vérifiez le nom du modèle configuré dans les options.' +
      (detailPropre ? ' (' + detailPropre + ')' : '');
  }
  return 'Erreur du fournisseur IA (HTTP ' + statut + ')' + (detailPropre ? ' : ' + detailPropre : '.');
}

/**
 * Erreur signalant un brouillon coupé par le plafond de jetons. Un texte amputé ne doit ni
 * être inséré ni être mis en cache : il serait publié par réflexe, signature comprise.
 * @returns {Error}
 */
function creerErreurTroncature() {
  const erreur = new Error(messageTraduit('errTruncated', "Brouillon incomplet : le modèle a atteint sa limite de longueur. Rien n'a été inséré, relancez la génération."));
  erreur.code = 'TRUNCATED';
  return erreur;
}

/**
 * Appelle l'API Google Gemini (`generateContent`) depuis le service worker.
 *
 * @param {{modele: string, cleApi: string, promptSysteme: string, messageUtilisateur: string, maxTokens?: number, delaiMs?: number, cleAnnulation?: string, testSeul?: boolean}} params
 * @returns {Promise<string>} Le texte du brouillon généré
 */
async function appelerGemini(params) {
  const modele = String(params.modele || MODELES_PAR_DEFAUT_SW.gemini).trim();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(modele) + ':generateContent';

  const corps = {
    systemInstruction: {
      parts: [{ text: params.promptSysteme }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: params.messageUtilisateur }]
      }
    ],
    generationConfig: {
      temperature: 0.4,
      // Budget large : sur un modèle qui raisonne avant de répondre, les jetons de
      // réflexion se déduisent de cette même enveloppe et amputent le texte visible.
      maxOutputTokens: params.maxTokens || 8192
    }
  };

  let reponse;
  try {
    reponse = await fetchAvecDelai(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.cleApi
      },
      body: JSON.stringify(corps)
    }, params.delaiMs, params.cleAnnulation);
  } catch (err) {
    if (err && (err.code === 'TIMEOUT' || err.code === 'CANCELLED')) throw err;
    throw new Error(messageTraduit('errNetwork', "Erreur réseau lors de l'appel au fournisseur d'IA.") + ' ' + masquerSecrets(err.message || err));
  }

  let json = null;
  try {
    json = JSON.parse(reponse.texte);
  } catch (e) {
    throw new Error(traduireErreurHttpIa(reponse.status, 'Réponse non JSON'));
  }

  if (!reponse.ok || (json && json.error)) {
    const detail = (json && json.error && json.error.message) ? json.error.message : '';
    throw new Error(traduireErreurHttpIa(reponse.status || 400, detail));
  }

  // Le test de connexion ne vérifie que la clé et le modèle : l'API les a acceptés.
  if (params.testSeul) return '';

  const candidat = (json && Array.isArray(json.candidates) && json.candidates.length > 0) ? json.candidates[0] : null;
  const parties = (candidat && candidat.content && Array.isArray(candidat.content.parts)) ? candidat.content.parts : [];
  const texte = parties
    .filter((p) => p && typeof p.text === 'string' && p.thought !== true)
    .map((p) => p.text)
    .join('')
    .trim();

  if (candidat && candidat.finishReason === 'MAX_TOKENS') throw creerErreurTroncature();

  if (!texte) {
    throw new Error('Le modèle Gemini n\'a renvoyé aucun texte exploitable.');
  }

  return texte;
}

/**
 * Appelle l'API Anthropic Claude (`/v1/messages`) depuis le service worker avec
 * l'en-tête `anthropic-dangerous-direct-browser-access: true` requis hors serveur intermédiaire.
 *
 * @param {{modele: string, cleApi: string, promptSysteme: string, messageUtilisateur: string, maxTokens?: number, delaiMs?: number, cleAnnulation?: string, testSeul?: boolean}} params
 * @returns {Promise<string>} Le texte du brouillon généré
 */
async function appelerClaude(params) {
  const modele = String(params.modele || MODELES_PAR_DEFAUT_SW.claude).trim();
  const url = 'https://api.anthropic.com/v1/messages';

  const corps = {
    model: modele,
    max_tokens: params.maxTokens || 2048,
    system: params.promptSysteme,
    messages: [
      {
        role: 'user',
        content: params.messageUtilisateur
      }
    ]
  };

  let reponse;
  try {
    reponse = await fetchAvecDelai(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.cleApi,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify(corps)
    }, params.delaiMs, params.cleAnnulation);
  } catch (err) {
    if (err && (err.code === 'TIMEOUT' || err.code === 'CANCELLED')) throw err;
    throw new Error(messageTraduit('errNetwork', "Erreur réseau lors de l'appel au fournisseur d'IA.") + ' ' + masquerSecrets(err.message || err));
  }

  let json = null;
  try {
    json = JSON.parse(reponse.texte);
  } catch (e) {
    throw new Error(traduireErreurHttpIa(reponse.status, 'Réponse non JSON'));
  }

  if (!reponse.ok || (json && json.type === 'error')) {
    const detail = (json && json.error && json.error.message) ? json.error.message : '';
    throw new Error(traduireErreurHttpIa(reponse.status || 400, detail));
  }

  if (params.testSeul) return '';
  if (json && json.stop_reason === 'max_tokens') throw creerErreurTroncature();

  const blocs = (json && Array.isArray(json.content)) ? json.content : [];
  const texte = blocs
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();

  if (!texte) {
    throw new Error('Le modèle Claude n\'a renvoyé aucun texte exploitable.');
  }

  return texte;
}

/**
 * Lit la configuration IA active dans `chrome.storage.local` (sans jamais exposer les clés).
 * @returns {Promise<{fournisseur: string, modele: string, cleApi: string, promptSysteme: string}>}
 */
async function lireConfigurationIa() {
  const cles = [
    'aiProvider',
    'aiModel',
    'geminiModel',
    'claudeModel',
    'geminiApiKey',
    'claudeApiKey',
    'systemPrompt',
    'peSignature',
    'closingFormulaFr',
    'closingFormulaEn'
  ];
  const cfg = await lireStockage(zoneLocale(), cles);
  const zoneSync = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) ? chrome.storage.sync : null;
  const cfgSync = zoneSync ? await lireStockage(zoneSync, ['peSignature', 'closingFormulaFr', 'closingFormulaEn']) : {};

  const fournisseur = cfg.aiProvider === 'claude' ? 'claude' : 'gemini';
  const modeleDefaut = MODELES_PAR_DEFAUT_SW[fournisseur];
  const modeleSpecifique = fournisseur === 'claude' ? cfg.claudeModel : cfg.geminiModel;
  const modele = String(modeleSpecifique || cfg.aiModel || modeleDefaut).trim() || modeleDefaut;
  const cleApi = String((fournisseur === 'claude' ? cfg.claudeApiKey : cfg.geminiApiKey) || '').trim();
  const promptSysteme = String(cfg.systemPrompt || '');

  const signature = cfg.peSignature !== undefined ? cfg.peSignature : (cfgSync.peSignature || '');
  const closingFormulaFr = cfg.closingFormulaFr !== undefined ? cfg.closingFormulaFr : cfgSync.closingFormulaFr;
  const closingFormulaEn = cfg.closingFormulaEn !== undefined ? cfg.closingFormulaEn : cfgSync.closingFormulaEn;

  return {
    fournisseur: fournisseur,
    modele: modele,
    cleApi: cleApi,
    promptSysteme: promptSysteme,
    signature: signature,
    closingFormulaFr: closingFormulaFr,
    closingFormulaEn: closingFormulaEn
  };
}

/**
 * Traite une demande de génération de brouillon (`action: "genererBrouillon"`),
 * protégée par un verrou d'onglet et comptabilisée dans le compteur journalier.
 *
 * @param {Object} request
 * @param {Object} sender
 * @returns {Promise<Object>}
 */
async function traiterGenerationBrouillon(request, sender) {
  await purgerCacheBrouillons(false);

  const idOnglet = (sender && sender.tab && sender.tab.id !== undefined)
    ? String(sender.tab.id)
    : String(request.tabKey || 'defaut');
  const cleVerrou = 'verrou_onglet_' + idOnglet;

  const acquis = await acquerirVerrouOnglet(cleVerrou);
  if (!acquis) {
    return {
      success: false,
      code: 'TAB_BUSY',
      error: messageTraduit('errTabBusy', 'Une génération est déjà en cours sur cet onglet.')
    };
  }

  try {
    const config = await lireConfigurationIa();
    if (!config.cleApi) {
      const cleMsg = config.fournisseur === 'claude' ? 'errMissingKeyClaude' : 'errMissingKeyGemini';
      const secours = config.fournisseur === 'claude'
        ? "Clé API Claude manquante. Ouvrez les options de l'extension pour la configurer."
        : "Clé API Gemini manquante. Ouvrez les options de l'extension pour la configurer.";
      return {
        success: false,
        code: 'MISSING_KEY',
        error: messageTraduit(cleMsg, secours)
      };
    }

    const donneesFil = request.thread || {};
    const corpsQuestion = String(donneesFil.corps || donneesFil.contenu || '').trim();
    if (!corpsQuestion && !donneesFil.titre) {
      return {
        success: false,
        code: 'EMPTY_THREAD',
        error: 'Impossible de lire le contenu de la question sur cette page.'
      };
    }

    const promptSysteme = preparerPromptSysteme(config.promptSysteme, donneesFil.prenom);
    const messageUtilisateur = construireMessageUtilisateur(donneesFil);

    const appelsDuJour = await incrementerCompteurQuotidien();
    const appelFournisseur = config.fournisseur === 'claude' ? appelerClaude : appelerGemini;

    const brouillonBrut = await appelFournisseur({
      modele: config.modele,
      cleApi: config.cleApi,
      promptSysteme: promptSysteme,
      messageUtilisateur: messageUtilisateur,
      delaiMs: request.timeoutMs,
      // Le préfixe distingue la pré-génération, que « Arrêter » peut interrompre, d'un
      // brouillon demandé depuis un fil ; l'onglet évite de couper le travail d'un autre.
      cleAnnulation: (request.cacheThreadId && !request.depuisFil ? 'pregen_' : 'brouillon_') + idOnglet
    });

    const signeur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && typeof globalThis.PE_MODELES.apposerClotureEtSignature === 'function')
      ? globalThis.PE_MODELES.apposerClotureEtSignature
      : (txt) => txt;

    if (globalThis.PE_MODELES && globalThis.PE_MODELES.evoqueLectureIncomplete(brouillonBrut, (donneesFil.titre || '') + '\n' + corpsQuestion)) {
      return {
        success: false,
        code: 'INTERNAL_LEAK',
        error: messageTraduit('errInternalLeak', "Brouillon écarté : l'IA y disait au demandeur que son message était incomplet. Relancez « Brouillon rapide » depuis le fil.")
      };
    }

    // La formule suit la langue réellement écrite : une question en langue rare reçoit un
    // brouillon en anglais simple, qu'un « Bien cordialement » viendrait clore à tort.
    const detecteur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.detecterLangueTexte) || (() => '');

    const brouillon = signeur(brouillonBrut, {
      langue: detecteur(brouillonBrut) || donneesFil.langue || 'fr',
      signature: config.signature,
      closingFormulaFr: config.closingFormulaFr,
      closingFormulaEn: config.closingFormulaEn
    });

    if (request.cacheThreadId) {
      await enregistrerBrouillonCache(request.cacheThreadId, {
        texte: brouillon,
        titre: donneesFil.titre || '',
        extraitSeul: !!donneesFil.extraitSeul,
        provider: config.fournisseur,
        model: config.modele
      });
    }

    return {
      success: true,
      draft: brouillon,
      provider: config.fournisseur,
      model: config.modele,
      dailyCalls: appelsDuJour,
      cachedThreadId: request.cacheThreadId || null
    };
  } catch (err) {
    return {
      success: false,
      code: (err && err.code) || 'API_ERROR',
      error: masquerSecrets(err && err.message ? err.message : err)
    };
  } finally {
    await libererVerrouOnglet(cleVerrou);
  }
}

/**
 * Teste la connexion au fournisseur IA sélectionné depuis la page d'options.
 * @param {Object} request Peut transporter des paramètres non encore enregistrés pour test immédiat
 * @returns {Promise<Object>}
 */
async function traiterTestConnexion(request) {
  const stocke = await lireConfigurationIa();
  const fournisseur = (request.provider || stocke.fournisseur) === 'claude' ? 'claude' : 'gemini';
  const modele = String(request.model || stocke.modele || MODELES_PAR_DEFAUT_SW[fournisseur]).trim();
  const cleApi = String((request.apiKey !== undefined ? request.apiKey : stocke.cleApi) || '').trim();

  if (!cleApi) {
    return {
      success: false,
      error: fournisseur === 'claude'
        ? messageTraduit('errMissingKeyClaude', "Clé API Claude manquante. Ouvrez les options de l'extension pour la configurer.")
        : messageTraduit('errMissingKeyGemini', "Clé API Gemini manquante. Ouvrez les options de l'extension pour la configurer.")
    };
  }

  const debut = Date.now();
  try {
    const appelFournisseur = fournisseur === 'claude' ? appelerClaude : appelerGemini;
    await appelFournisseur({
      modele: modele,
      cleApi: cleApi,
      promptSysteme: 'Réponds uniquement par le mot OK.',
      messageUtilisateur: 'Test de connexion.',
      maxTokens: 32,
      testSeul: true,
      delaiMs: request.timeoutMs
    });
    const total = await incrementerCompteurQuotidien();
    return {
      success: true,
      provider: fournisseur,
      model: modele,
      latencyMs: Date.now() - debut,
      dailyCalls: total
    };
  } catch (err) {
    return {
      success: false,
      error: masquerSecrets(err && err.message ? err.message : err)
    };
  }
}

/**
 * Explique une réponse qui n'est pas le JSON attendu (relais WebApp Apps Script historique).
 *
 * @param {string} texte Le corps de la réponse
 * @param {number} statut Le code HTTP
 * @returns {string} Un message expliquant la cause probable et la manœuvre à faire
 */
function expliquerReponseInattendue(texte, statut) {
  const corps = String(texte || '');
  const estHtml = /^\s*<(?:!doctype|html)\b/i.test(corps);

  if (/Page introuvable|Impossible d'ouvrir le fichier|Sorry, unable to open the file/i.test(corps)) {
    return "La WebApp est introuvable à cette adresse.\n\n" +
      "Causes habituelles :\n" +
      "• l'URL enregistrée dans l'extension n'est pas celle du déploiement actif ;\n" +
      "• le déploiement a été archivé ou supprimé ;\n" +
      "• l'URL a été tronquée à la copie (elle doit se terminer par /exec).\n\n" +
      "Dans l'éditeur Apps Script : Déployer > Gérer les déploiements, copiez l'URL " +
      "de l'application web, puis recollez-la dans les options de l'extension.";
  }

  if (/accounts\.google\.com|ServiceLogin|<title>[^<]*(Connexion|Sign in)/i.test(corps)) {
    return "Google demande une connexion au lieu de répondre.\n\n" +
      "Le déploiement n'est probablement pas accessible à « N'importe qui ».\n" +
      "Dans l'éditeur Apps Script : Déployer > Gérer les déploiements > ✏️ > " +
      "Qui a accès : N'importe qui.";
  }

  if (statut >= 500) {
    return "Le serveur Apps Script a renvoyé une erreur " + statut + ".\n\n" +
      "Il s'agit le plus souvent d'un incident passager : réessayez dans quelques instants.";
  }

  if (statut >= 400) {
    return "La WebApp a répondu avec le code HTTP " + statut + ".\n\n" +
      "Vérifiez l'URL enregistrée dans les options de l'extension.";
  }

  if (estHtml) {
    return "La WebApp a renvoyé une page HTML au lieu de données.\n\n" +
      "L'URL enregistrée ne pointe probablement pas vers un déploiement d'application web " +
      "(elle doit se terminer par /exec).";
  }

  return "Réponse inattendue de la WebApp :\n\n" + corps.slice(0, 300);
}

/**
 * Relais historique vers la WebApp Apps Script (`action: "sendToWebapp"`).
 * Conservé intact pour ne rien casser des flux et tests existants.
 *
 * @param {Object} request
 * @param {Function} sendResponse
 * @returns {boolean}
 */
function relayerVersWebapp(request, sendResponse) {
  if (!request.webappUrl) {
    sendResponse({ success: false, error: 'URL de la WebApp manquante.' });
    return false;
  }

  (async () => {
    try {
      const response = await fetch(request.webappUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(request.payload)
      });
      const texte = await response.text();

      let data = null;
      try {
        data = JSON.parse(texte);
      } catch (jsonErr) {
        sendResponse({
          success: false,
          httpStatus: response.status,
          error: expliquerReponseInattendue(texte, response.status)
        });
        return;
      }

      if (!response.ok) {
        sendResponse({
          success: false,
          httpStatus: response.status,
          error: 'La WebApp a répondu avec le code HTTP ' + response.status +
                 (data && data.message ? ' :\n\n' + data.message : '.')
        });
        return;
      }

      sendResponse({ success: true, data: data });
    } catch (error) {
      sendResponse({
        success: false,
        error: "La WebApp n'a pas pu être contactée.\n\n" + masquerSecrets(error) +
               "\n\nVérifiez votre connexion et l'URL enregistrée dans les options de l'extension."
      });
    }
  })();

  return true;
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    purgerCacheBrouillons(false);
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.action) return false;

  if (request.action === 'sendToWebapp') {
    return relayerVersWebapp(request, sendResponse);
  }

  if (request.action === 'genererBrouillon') {
    (async () => {
      const resultat = await traiterGenerationBrouillon(request, sender);
      sendResponse(resultat);
    })();
    return true;
  }

  if (request.action === 'testerConnexion') {
    (async () => {
      const resultat = await traiterTestConnexion(request);
      sendResponse(resultat);
    })();
    return true;
  }

  if (request.action === 'lireCompteurQuotidien') {
    (async () => {
      const compteur = await lireCompteurQuotidien();
      sendResponse({ success: true, dailyCalls: compteur.total, date: compteur.date });
    })();
    return true;
  }

  if (request.action === 'viderCacheBrouillons') {
    (async () => {
      const supprimes = await purgerCacheBrouillons(request.toutVider !== false);
      sendResponse({ success: true, removedCount: supprimes });
    })();
    return true;
  }

  if (request.action === 'lireBrouillonCache') {
    (async () => {
      const entree = await lireBrouillonCacheFil(request.threadId);
      sendResponse({ success: true, cached: entree });
    })();
    return true;
  }

  if (request.action === 'listerBrouillonsCache') {
    (async () => {
      const ids = await listerIdsBrouillonsPrets(request.threadIds);
      sendResponse({ success: true, readyIds: ids });
    })();
    return true;
  }

  if (request.action === 'annulerPreGeneration') {
    const idOnglet = (sender && sender.tab && sender.tab.id !== undefined) ? String(sender.tab.id) : 'defaut';
    const enVol = CONTROLEURS_EN_VOL['pregen_' + idOnglet];
    if (enVol) enVol.annuler();
    sendResponse({ success: true, cancelledCount: enVol ? 1 : 0 });
    return false;
  }

  return false;
});
