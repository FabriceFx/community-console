/**
 * @fileoverview Fichier de configuration et gestion des propriétés.
 *
 * L'outil ne conserve aucune question ni aucune réponse : chaque demande est
 * traitée puis oubliée. Le classeur Google Sheets n'héberge plus qu'un panneau
 * de réglages — clé API de repli, secret partagé, signature, formules de clôture —
 * que doPost lit à chaque requête de l'extension.
 */

// Version du backend, seule source du numéro côté Apps Script : le fichier VERSION
// la contrôle (atelier verifier) et extension/manifest.json doit la suivre.
// L'extension la compare à la sienne : le projet Apps Script et l'extension se
// déploient séparément, et un backend resté en arrière produit des comportements
// incompréhensibles côté navigateur.
const COMMUNITY_CONSOLE_VERSION = "1.18.1";

const CONFIG = {
  VERSION: COMMUNITY_CONSOLE_VERSION,

  // Budget de génération. Large à dessein : sur un modèle qui raisonne avant de répondre,
  // les jetons de réflexion se déduisent de cette enveloppe et tronquaient le texte visible.
  MAX_OUTPUT_TOKENS: 4096,

  // Recouvrement maximal toléré entre une réponse de relance et la réponse déjà publiée.
  // Au-delà, la proposition reformule ce qui a déjà été dit — précisément ce que la
  // personne vient de signaler comme inopérant.
  MAX_FOLLOWUP_OVERLAP: 0.6,

  // Valeurs de produit considérées comme « non identifié »
  // (évite les accueils du type « bienvenue sur la communauté de Inconnu »)
  UNKNOWN_PRODUCTS: ["", "inconnu", "unknown", "google", "n/a"],

  // URL officielles et stables, jamais soumises à la validation HTTP.
  // Ce sont des raccourcis de redirection : une vérification réseau y est à la fois
  // inutile (l'URL est connue exacte) et risquée (un échec réseau ponctuel ferait
  // silencieusement disparaître un lien que l'on veut systématiquement présent).
  TRUSTED_URLS: [
    "https://g.co/recover"
  ]
};

/**
 * Récupère la clé API Gemini enregistrée par l'utilisateur
 * @returns {string} La clé API ou une chaîne vide
 */
function getGeminiApiKey_() {
  return PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY') || '';
}

/**
 * Enregistre la clé API Gemini
 * @param {string} key La clé API à sauvegarder
 */
function setGeminiApiKey_(key) {
  PropertiesService.getUserProperties().setProperty('GEMINI_API_KEY', key);
}

/**
 * Récupère le nom du modèle Gemini enregistré
 * @returns {string} Le nom du modèle ou 'gemini-3.8-flash' par défaut
 */
function getGeminiModelName_() {
  return PropertiesService.getUserProperties().getProperty('GEMINI_MODEL') || 'gemini-3.8-flash';
}

/**
 * Enregistre le nom du modèle Gemini
 * @param {string} modelName Le modèle à sauvegarder
 */
function setGeminiModelName_(modelName) {
  PropertiesService.getUserProperties().setProperty('GEMINI_MODEL', modelName);
}

/**
 * Récupère le secret partagé protégeant la WebApp publique.
 * Stocké dans les propriétés du SCRIPT (et non de l'utilisateur) car la WebApp
 * s'exécute au nom du propriétaire pour des appelants anonymes.
 * @returns {string} Le secret, ou une chaîne vide s'il n'est pas configuré
 */
function getSharedSecret_() {
  return PropertiesService.getScriptProperties().getProperty('PE_SHARED_SECRET') || '';
}

/**
 * Enregistre le secret partagé protégeant la WebApp publique.
 * @param {string} secret Le secret à sauvegarder
 */
function setSharedSecret_(secret) {
  PropertiesService.getScriptProperties().setProperty('PE_SHARED_SECRET', String(secret || '').trim());
}

/**
 * Vérifie qu'un appelant externe est autorisé à utiliser la WebApp.
 * La WebApp étant déployée en accès « N'importe qui », c'est la seule barrière
 * empêchant un tiers de consommer le quota Gemini et d'écrire dans la feuille.
 *
 * @param {string} providedSecret Le secret transmis par l'appelant
 * @throws {Error} Si aucun secret n'est configuré, ou si le secret transmis est incorrect
 */
function assertAuthorized_(providedSecret) {
  const expected = getSharedSecret_();

  if (!expected) {
    throw new Error(
      "Accès refusé : aucun secret partagé n'est configuré côté serveur. " +
      "Ouvrez « 🛠️ Suivi PE > Ouvrir le panneau de contrôle » dans Google Sheets pour en définir un."
    );
  }

  if (String(providedSecret || '').trim() !== expected) {
    throw new Error("Accès refusé : secret partagé invalide ou manquant.");
  }
}

/**
 * Récupère les formules de clôture personnalisées pour une langue.
 *
 * Ces phrases sont la signature du Product Expert : elles doivent être les siennes,
 * pas celles imaginées par un tiers. Une ligne vide dans la liste signifie
 * « aucune formule de clôture » — une réponse peut très bien s'arrêter sur le fond.
 *
 * @param {string} lang Code de langue ('fr', 'en', 'de', 'es', 'it')
 * @returns {Array<string>|null} Les formules personnalisées, ou null si non configurées
 */
function getCustomClosings_(lang) {
  const raw = PropertiesService.getScriptProperties().getProperty('PE_CLOSINGS_' + lang);
  if (raw === null || raw === undefined) return null;

  // Chaque ligne est une variante ; « - » déclare explicitement une clôture vide.
  // La propriété étant supprimée quand la saisie est vide (voir setCustomClosings_),
  // sa seule présence signifie que le choix est délibéré — y compris « aucune formule ».
  const list = String(raw).split('\n').map(function (line) {
    const trimmed = line.trim();
    return trimmed === '-' ? '' : trimmed;
  });

  return list.length ? list : null;
}

/**
 * Enregistre les formules de clôture personnalisées pour une langue.
 * @param {string} lang Code de langue
 * @param {string} text Une formule par ligne ; « - » pour une clôture vide
 */
function setCustomClosings_(lang, text) {
  const props = PropertiesService.getScriptProperties();
  const clean = String(text || '').trim();

  if (!clean) {
    props.deleteProperty('PE_CLOSINGS_' + lang);
    return;
  }

  props.setProperty('PE_CLOSINGS_' + lang, clean);
}

/**
 * Récupère la signature apposée au bas des messages générés.
 *
 * Stockée dans les propriétés du SCRIPT, comme le secret partagé et les formules de
 * clôture : la WebApp s'exécute au nom du propriétaire pour des appelants anonymes,
 * et la signature doit être la même quel que soit le point d'entrée — extension,
 * que la requête vienne d'une question ou d'une relance.
 *
 * Une signature vide est un choix légitime : tous les bénévoles ne signent pas leurs
 * messages, et le message s'arrête alors sur sa formule de clôture.
 *
 * @returns {string} La signature, ou une chaîne vide si aucune n'est configurée
 */
function getSignature_() {
  return String(PropertiesService.getScriptProperties().getProperty('PE_SIGNATURE') || '').trim();
}

/**
 * Enregistre la signature apposée au bas des messages générés.
 * @param {string} signature Le prénom ou le nom à apposer ; vide pour ne pas signer
 */
function setSignature_(signature) {
  const props = PropertiesService.getScriptProperties();
  const clean = String(signature || '').trim();

  if (!clean) {
    props.deleteProperty('PE_SIGNATURE');
    return;
  }

  props.setProperty('PE_SIGNATURE', clean);
}

/**
 * Normalise et valide le domaine ou l'URL d'un site de ressources complémentaire.
 *
 * Comme la signature, ce réglage appartient à chaque Product Expert et ne doit jamais
 * être codé en dur dans un projet sous licence MIT. Une chaîne vide désactive le réglage.
 *
 * @param {string} valeur Le domaine ou l'URL saisis (ex. « faucheux.bzh » ou « https://faucheux.bzh/ »)
 * @returns {string} L'URL canonique en https sans barre oblique finale, ou une chaîne vide
 * @throws {Error} Si la valeur saisie n'est pas un domaine ou une URL http(s) valide
 */
function normaliserSiteReference_(valeur) {
  const brut = String(valeur === null || valeur === undefined ? '' : valeur).trim();
  if (!brut) return '';

  if (/[\s"'<>\\?#@]/.test(brut)) {
    throw new Error("Site de ressources invalide : saisissez un nom de domaine ou une adresse https:// valide (ex. https://exemple.fr).");
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(brut) && !/^https?:\/\//i.test(brut)) {
    throw new Error("Site de ressources invalide : seules les adresses http:// ou https:// sont acceptées.");
  }

  const avecProtocole = /^https?:\/\//i.test(brut) ? brut : ('https://' + brut);
  const correspondance = avecProtocole.match(/^(https?):\/\/((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(\/[a-z0-9._~:/!$&'()*+,;=-]*)?$/i);
  if (!correspondance) {
    throw new Error("Site de ressources invalide : saisissez un nom de domaine ou une adresse https:// valide (ex. https://exemple.fr).");
  }

  const hote = correspondance[2].toLowerCase();
  const hoteNu = hote.replace(/^www\./, '');
  if (hoteNu === 'support.google.com' || hoteNu === 'g.co') {
    throw new Error("Le Centre d'aide Google (support.google.com) est déjà consulté par défaut : indiquez uniquement votre propre site, ou laissez le champ vide.");
  }

  const chemin = (correspondance[3] || '').replace(/\/+$/, '');
  return 'https://' + hote + chemin;
}

/**
 * Récupère le site de ressources complémentaire configuré par le Product Expert.
 *
 * Stocké dans les propriétés du SCRIPT pour être lu par doPost lors des requêtes
 * de l'extension Chrome. Vide par défaut : aucun site tiers n'est privilégié tant
 * que le Product Expert n'a pas configuré le sien.
 *
 * @returns {string} L'URL canonique du site (ex. « https://faucheux.bzh »), ou une chaîne vide
 */
function getSiteReference_() {
  return String(PropertiesService.getScriptProperties().getProperty('PE_REFERENCE_SITE') || '').trim();
}

/**
 * Enregistre ou supprime le site de ressources complémentaire du Product Expert.
 * @param {string} site Le domaine ou l'URL du site ; vide pour désactiver
 * @returns {string} La valeur normalisée enregistrée
 */
function setSiteReference_(site) {
  const props = PropertiesService.getScriptProperties();
  const normalise = normaliserSiteReference_(site);

  if (!normalise) {
    props.deleteProperty('PE_REFERENCE_SITE');
    return '';
  }

  props.setProperty('PE_REFERENCE_SITE', normalise);
  return normalise;
}

/**
 * Extrait la cible utilisable avec l'opérateur « site: » de Google Search
 * (domaine sans protocole ni « www. », suivi de son éventuel chemin de section).
 *
 * @param {string} [site] L'URL du site de référence (par défaut celle enregistrée)
 * @returns {string} La cible de recherche (ex. « faucheux.bzh » ou « exemple.fr/blog »), ou « »
 */
function cibleRechercheSiteReference_(site) {
  const source = (site !== undefined) ? String(site || '').trim() : getSiteReference_();
  if (!source) return '';
  return source
    .replace(/^https?:\/\/(?:www\.)?/i, '')
    .replace(/\/+$/, '');
}

/**
 * Détermine le site de ressources applicable à la requête en cours.
 *
 * Un site transmis dynamiquement par l'extension Chrome prime sur le réglage du
 * panneau Google Sheets sans jamais être persisté côté serveur. Si la valeur
 * transmise est absente ou malformée, on replie proprement sur le réglage serveur.
 *
 * @param {string} [siteTransmis] Valeur optionnelle reçue dans la requête doPost
 * @returns {string} L'URL canonique du site actif, ou une chaîne vide
 */
function resoudreSiteReferenceActif_(siteTransmis) {
  const candidat = String(siteTransmis === null || siteTransmis === undefined ? '' : siteTransmis).trim();
  if (candidat) {
    try {
      return normaliserSiteReference_(candidat);
    } catch (e) {
      console.warn("Site de ressources transmis ignoré : " + e.message);
    }
  }
  return getSiteReference_();
}

/**
 * Indique si une URL fait partie des liens officiels de confiance.
 * Ces URL contournent la validation HTTP et ne peuvent jamais être supprimées d'une réponse.
 *
 * @param {string} url L'URL à tester
 * @returns {boolean} true si l'URL est un lien officiel connu
 */
function isTrustedUrl_(url) {
  const normalized = String(url || '').trim().replace(/[.,;:!?)\]]+$/, '').replace(/\/+$/, '').toLowerCase();
  return CONFIG.TRUSTED_URLS.some(function (trusted) {
    return normalized === trusted.toLowerCase().replace(/\/+$/, '');
  });
}

/**
 * Renvoie la forme canonique d'un lien officiel (sans ponctuation ni barre oblique finale).
 * Évite qu'un point de fin de phrase ne soit intégré à l'URL cliquable dans Google Sheets.
 *
 * @param {string} url L'URL à normaliser
 * @returns {string} L'URL officielle exacte, ou l'URL d'origine si elle n'est pas connue
 */
function canonicalTrustedUrl_(url) {
  const normalized = String(url || '').trim().replace(/[.,;:!?)\]]+$/, '').replace(/\/+$/, '').toLowerCase();
  const found = CONFIG.TRUSTED_URLS.filter(function (trusted) {
    return normalized === trusted.toLowerCase().replace(/\/+$/, '');
  });
  return found.length ? found[0] : url;
}

/**
 * Indique si le nom de produit extrait est exploitable dans une formule d'accueil.
 * @param {string} product Le nom de produit
 * @returns {boolean} true si le produit est réellement identifié
 */
function isKnownProduct_(product) {
  const normalized = String(product || '').trim().toLowerCase();
  return normalized !== '' && CONFIG.UNKNOWN_PRODUCTS.indexOf(normalized) === -1;
}
