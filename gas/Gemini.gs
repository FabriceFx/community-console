/**
 * @fileoverview Intégration de l'API Google Gemini
 */

/**
 * Retire toute clé d'API d'une chaîne avant journalisation ou affichage.
 * Indispensable : les messages d'exception d'Apps Script contiennent l'URL appelée.
 * @param {*} value La valeur à assainir
 * @returns {string} La chaîne sans secret exploitable
 */
function redactSecrets_(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[MASQUÉE]')
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[CLÉ MASQUÉE]');
}

/**
 * Exécute UrlFetchApp.fetch avec tentatives et backoff exponentiel en cas d'erreur transitoire (429, 500, 503, etc.)
 * @param {string} url L'URL à appeler
 * @param {Object} options Les options de la requête HTTP
 * @param {number} maxRetries Nombre maximal de tentatives (défaut: 3)
 * @returns {GoogleAppsScript.URL_Fetch.HTTPResponse}
 */
function fetchWithRetry_(url, options, maxRetries = 3) {
  let delay = 1000;
  let lastError = null;
  let lastResponse = null;

  for (let i = 0; i < maxRetries; i++) {
    try {
      const response = UrlFetchApp.fetch(url, options);
      const code = response.getResponseCode();
      if (![429, 500, 502, 503, 504].includes(code)) {
        return response;
      }
      lastResponse = response;
      console.warn(`Tentative ${i + 1}/${maxRetries} : code HTTP ${code}. Nouvelle tentative dans ${delay}ms...`);
    } catch (e) {
      lastError = e;
      console.warn(`Tentative ${i + 1}/${maxRetries} échouée : ${redactSecrets_(e)}. Nouvelle tentative dans ${delay}ms...`);
    }
    if (i < maxRetries - 1) {
      Utilities.sleep(delay);
      delay *= 2;
    }
  }

  if (lastResponse) {
    return lastResponse;
  }
  throw new Error(
    lastError
      ? `Échec de la requête après ${maxRetries} tentatives : ${redactSecrets_(lastError)}`
      : `Échec de la requête après ${maxRetries} tentatives.`
  );
}

/**
 * Vérifie l'état d'une URL en distinguant trois cas.
 *
 * Cette distinction est essentielle : ne pas AVOIR PU vérifier un lien n'est pas la même
 * chose que l'avoir trouvé mort. Confondre les deux faisait disparaître silencieusement
 * des articles du Centre d'aide parfaitement valides au moindre incident réseau.
 *
 * @param {string} url L'URL à tester
 * @returns {string} 'valide' (2xx/3xx), 'morte' (4xx confirmé) ou 'inconnue' (vérification impossible)
 */
function checkUrlStatus_(url) {
  if (!url || typeof url !== 'string' || !url.startsWith('http')) return 'morte';

  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      followRedirects: true,
      muteHttpExceptions: true,
      // Certains serveurs répondent 416 à un en-tête Range : on n'en envoie plus.
      // Un User-Agent de navigateur évite les refus opposés aux clients automatisés.
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    const code = response.getResponseCode();
    if (code >= 200 && code < 400) return 'valide';
    if (code >= 400 && code < 500) return 'morte';

    // 5xx : problème côté serveur, pas une preuve que la page n'existe pas
    return 'inconnue';
  } catch (e) {
    console.warn("Vérification impossible pour l'URL (" + url + ") : " + redactSecrets_(e));
    return 'inconnue';
  }
}

/**
 * Vérifie si une URL est accessible et ne renvoie pas une erreur 4xx.
 * @param {string} url L'URL à tester
 * @returns {boolean} true si l'URL répond avec un statut HTTP valide (< 400)
 */
function isUrlValid_(url) {
  return checkUrlStatus_(url) === 'valide';
}

/**
 * Résout les URL de redirection Vertex AI Search vers l'URL cible directe (ex. support.google.com).
 * @param {string} url L'URL pouvant être un lien de redirection Vertex AI
 * @returns {string} L'URL finale résolue ou l'URL d'origine en cas d'échec
 */
function resolveRedirectUrl_(url) {
  if (!url || typeof url !== 'string') return url;
  if (!url.includes('vertexaisearch.cloud.google.com')) {
    return url;
  }

  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      followRedirects: false,
      muteHttpExceptions: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    const headers = response.getHeaders();
    let location = null;

    for (const key in headers) {
      if (key.toLowerCase() === 'location') {
        location = Array.isArray(headers[key]) ? headers[key][0] : headers[key];
        break;
      }
    }

    if (location && typeof location === 'string' && location.startsWith('http')) {
      return location;
    }

    // Repli si la redirection Vertex passe par un rafraîchissement HTML plutôt qu'un en-tête 302
    const html = (typeof response.getContentText === 'function') ? String(response.getContentText() || '') : '';
    const metaMatch = html.match(/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i);
    if (metaMatch && /^https?:\/\//i.test(metaMatch[1])) {
      return metaMatch[1];
    }
  } catch (e) {
    console.warn("Impossible de résoudre la redirection Vertex (" + url + ") : " + redactSecrets_(e));
  }

  return url;
}

/**
 * Extrait et résout une seule fois par candidat les entrées groundingChunks de Gemini.
 *
 * @param {Object} candidate Le candidat retourné par l'API Gemini
 * @returns {Array<{index: number, uriBrute: string, url: string, titre: string}>}
 */
function extraireChunksGroundingResolus_(candidate) {
  if (!candidate || !candidate.groundingMetadata || !Array.isArray(candidate.groundingMetadata.groundingChunks)) {
    return [];
  }

  if (Array.isArray(candidate.__chunksResolus)) {
    return candidate.__chunksResolus;
  }

  const cacheLocal = {};
  const resolus = [];

  candidate.groundingMetadata.groundingChunks.forEach((chunk, index) => {
    if (chunk && chunk.web && chunk.web.uri) {
      const brute = chunk.web.uri;
      if (cacheLocal[brute] === undefined) {
        cacheLocal[brute] = resolveRedirectUrl_(brute);
      }
      resolus.push({
        index: index,
        uriBrute: brute,
        url: cacheLocal[brute],
        titre: String(chunk.web.title || '').trim()
      });
    }
  });

  try {
    Object.defineProperty(candidate, '__chunksResolus', { value: resolus, enumerable: false });
  } catch (e) {
    // Objet gelé : on renvoie simplement la liste calculée
  }

  return resolus;
}

/**
 * Extrait et résout les URL sources retournées par le grounding googleSearch.
 * @param {Object} candidate Le candidat retourné par l'API Gemini
 * @returns {Array<string>} Les URL sources résolues
 */
function extraireUrlsGrounding_(candidate) {
  return extraireChunksGroundingResolus_(candidate).map((c) => c.url);
}

// Verbes d'action décrivant une navigation dans une interface, dans les cinq langues gérées.
// Leur accumulation signale une procédure « cliquez ici puis là » — le format le plus
// exposé à l'obsolescence, car les intitulés de menus Google changent régulièrement.
const VERBES_NAVIGATION = new RegExp(
  '\\b(' +
  'cliquez|clique|sélectionnez|selectionnez|choisissez|rendez-vous dans|appuyez sur|ouvrez le menu|' +
  'click|select|choose|go to|tap on|navigate to|' +
  'klicken|wählen|' +
  'haga clic|seleccione|elija|' +
  'fai clic|clicca|seleziona|scegli' +
  ')\\b', 'gi');

/**
 * Détecte une procédure pas-à-pas décrivant un parcours dans l'interface.
 *
 * Ce format est celui qui vieillit le plus mal : il paraît parfaitement fiable et
 * devient inapplicable dès qu'un libellé de menu est renommé, déplacé ou supprimé.
 * Non sourcé, il mérite un avertissement avant publication.
 *
 * @param {string} body Le corps du message généré
 * @returns {boolean} true si le texte enchaîne au moins deux étapes de navigation
 */
function contientCheminInterface_(body) {
  const matches = String(body || '').match(VERBES_NAVIGATION);
  return !!matches && matches.length >= 2;
}

/**
 * Décompose une URL HTTP(S) sans dépendre du constructeur global URL
 * (absent de l'environnement Apps Script V8 standard).
 *
 * @param {string} url L'URL à analyser
 * @returns {{protocole: string, hote: string, hoteNu: string, chemin: string, requete: string}|null}
 */
function decomposerUrl_(url) {
  const propre = String(url || '').trim().replace(/[.,;:!?)\]]+$/, '');
  const m = propre.match(/^(https?):\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/i);
  if (!m) return null;

  const hote = m[2].toLowerCase().replace(/:\d+$/, '');
  return {
    protocole: m[1].toLowerCase(),
    hote: hote,
    hoteNu: hote.replace(/^www\./, ''),
    chemin: (m[3] || '').replace(/\/+$/, ''),
    requete: m[4] || ''
  };
}

/**
 * Produit une clé canonique permettant de comparer deux URL au protocole,
 * au préfixe « www. » et à la barre oblique finale près.
 *
 * @param {string} url L'URL à normaliser
 * @returns {string} La clé de comparaison
 */
function clefComparaisonUrl_(url) {
  const d = decomposerUrl_(url);
  if (!d) return String(url || '').trim().toLowerCase();
  return d.hoteNu + d.chemin + d.requete;
}

/**
 * Indique si une URL appartient au site de ressources complémentaire configuré par le PE.
 *
 * @param {string} url L'URL à tester
 * @param {string} [siteActif] Site actif pour la requête en cours (repli sur getSiteReference_)
 * @returns {boolean} true si l'URL pointe vers le domaine (ou un sous-domaine) configuré
 */
function estUrlDuSiteReference_(url, siteActif) {
  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!site) return false;

  const ref = decomposerUrl_(site);
  const cible = decomposerUrl_(url);
  if (!ref || !cible) return false;

  return cible.hoteNu === ref.hoteNu || cible.hoteNu.endsWith('.' + ref.hoteNu);
}

/**
 * Indique si une URL du site de ressources pointe uniquement vers sa page d'accueil
 * ou l'index général de la section configurée, ou hors de la section autorisée.
 *
 * @param {string} url L'URL à tester
 * @param {string} [siteActif] Site actif pour la requête en cours
 * @returns {boolean} true si l'URL est une racine générique ou hors périmètre à écarter
 */
function estRacineDuSiteReference_(url, siteActif) {
  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!site) return false;

  const ref = decomposerUrl_(site);
  const cible = decomposerUrl_(url);
  if (!ref || !cible) return false;

  // Un sous-domaine dédié (ex. outil.exemple.fr quand exemple.fr est configuré sans chemin)
  // désigne une application ou ressource distincte de la page d'accueil principale.
  if (cible.hoteNu !== ref.hoteNu && cible.hoteNu.endsWith('.' + ref.hoteNu)) {
    return ref.chemin !== '';
  }

  if (cible.chemin === '' && !cible.requete) return true;

  if (ref.chemin !== '') {
    const cheminRef = ref.chemin.toLowerCase();
    const cheminCible = cible.chemin.toLowerCase();
    if (cheminCible === cheminRef && !cible.requete) return true;
    if (!cheminCible.startsWith(cheminRef + '/')) return true;
  }

  return false;
}

/**
 * Indique si une URL correspond exactement à l'adresse racine du site configuré
 * (ex. « https://faucheux.bzh »), employée comme marqueur de domaine par le modèle
 * lorsque googleSearch lui masque le chemin complet de l'article trouvé.
 *
 * @param {string} url L'URL écrite dans le texte
 * @param {string} [siteActif] Site actif pour la requête en cours
 * @returns {boolean} true si l'URL est l'adresse de base du site configuré
 */
function estEmplacementRacineSiteReference_(url, siteActif) {
  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!site) return false;

  const ref = decomposerUrl_(site);
  const cible = decomposerUrl_(url);
  if (!ref || !cible || cible.hoteNu !== ref.hoteNu || cible.requete) return false;

  const cheminCible = cible.chemin.toLowerCase();
  const cheminRef = ref.chemin.toLowerCase();
  return cheminCible === '' || (cheminRef !== '' && cheminCible === cheminRef);
}

/**
 * Extrait de groundingChunks les pages spécifiques (hors accueil) appartenant au site
 * de ressources configuré, enrichies de leur poids d'attribution dans groundingSupports.
 *
 * En production, l'outil googleSearch de Gemini ne montre souvent au décodeur que
 * « title: "faucheux.bzh" » + l'extrait du texte, tout en plaçant la vraie URL profonde
 * dans groundingChunks[i].web.uri. Cette fonction permet au serveur de retrouver l'URL
 * exacte de l'article réellement lu par le modèle.
 *
 * @param {Object} candidate Le candidat retourné par l'API Gemini
 * @param {string} [siteActif] Site actif pour la requête en cours
 * @returns {Array<{url: string, titreChunk: string, poidsSupport: number, supportExclusif: boolean}>}
 */
function extraireArticlesSiteReferenceGrounding_(candidate, siteActif) {
  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!site) return [];

  const chunks = extraireChunksGroundingResolus_(candidate);
  if (!chunks.length) return [];

  const indicesOfficiels = {};
  chunks.forEach((c) => {
    const d = decomposerUrl_(c.url);
    if (d && (d.hoteNu === 'support.google.com' || d.hoteNu.endsWith('.google.com'))) {
      indicesOfficiels[c.index] = true;
    }
  });

  const poidsParIndex = {};
  const exclusifParIndex = {};
  const supports = (candidate && candidate.groundingMetadata && Array.isArray(candidate.groundingMetadata.groundingSupports))
    ? candidate.groundingMetadata.groundingSupports
    : [];

  supports.forEach((sup) => {
    const indices = Array.isArray(sup && sup.groundingChunkIndices) ? sup.groundingChunkIndices : [];
    if (!indices.length) return;
    const coCiteGoogle = indices.some((idx) => !!indicesOfficiels[idx]);
    indices.forEach((idx) => {
      poidsParIndex[idx] = (poidsParIndex[idx] || 0) + 1;
      if (!coCiteGoogle) {
        exclusifParIndex[idx] = true;
      }
    });
  });

  const parClef = {};
  const resultat = [];

  chunks.forEach((c) => {
    if (!estUrlDuSiteReference_(c.url, site) || estRacineDuSiteReference_(c.url, site)) {
      return;
    }
    const clef = clefComparaisonUrl_(c.url);
    const poids = poidsParIndex[c.index] || 0;
    const exclusif = !!exclusifParIndex[c.index];

    if (parClef[clef]) {
      parClef[clef].poidsSupport += poids;
      parClef[clef].supportExclusif = parClef[clef].supportExclusif || exclusif;
      if (!parClef[clef].titreChunk && c.titre) parClef[clef].titreChunk = c.titre;
      return;
    }

    const entree = {
      url: c.url,
      titreChunk: c.titre,
      poidsSupport: poids,
      supportExclusif: exclusif
    };
    parClef[clef] = entree;
    resultat.push(entree);
  });

  return resultat;
}

/**
 * Découpe une chaîne (intitulé ou chemin d'URL) en mots-clés significatifs normalisés,
 * sans accents ni mots génériques (« site », « blog », « guide », nom du domaine...).
 *
 * @param {string} texte Le texte à analyser
 * @param {string} [hoteExclu] Le nom d'hôte du site à ignorer dans les jetons
 * @returns {Array<string>} Les jetons significatifs
 */
function extraireJetonsPertinence_(texte, hoteExclu) {
  const partiesHote = String(hoteExclu || '').toLowerCase().split(/[.-]+/).filter(Boolean);
  const motsVides = [
    'http', 'https', 'html', 'htm', 'www', 'site', 'blog', 'page', 'accueil', 'index',
    'article', 'articles', 'guide', 'guides', 'tuto', 'tutoriel', 'ressource', 'ressources',
    'voir', 'plus', 'pour', 'dans', 'avec', 'sans', 'comment', 'votre', 'cette'
  ].concat(partiesHote);

  const sansAccents = String(texte || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  return sansAccents
    .split(/[^a-z0-9]+/)
    .filter((mot) => mot.length >= 3 && motsVides.indexOf(mot) === -1);
}

/**
 * Associe une URL du site de référence écrite par Gemini à l'URL exacte remontée
 * par googleSearch dans groundingChunks.
 *
 * Deux situations légitimes sont couvertes :
 * 1. Gemini a écrit l'URL complète exacte d'un article présent dans groundingChunks ;
 * 2. googleSearch a masqué le chemin complet derrière le seul domaine (ex. « https://faucheux.bzh »)
 *    et Gemini a écrit « Titre précis de l'article : https://faucheux.bzh ». Le serveur
 *    substitue alors l'URL profonde exacte trouvée par googleSearch — à condition qu'elle
 *    soit corroborée par groundingSupports ou par les mots-clés de l'intitulé (évite de
 *    transformer un « Mon site : https://faucheux.bzh » générique en lien aléatoire).
 *
 * @param {string} urlResolue L'URL résolue présente dans le texte
 * @param {string} urlOriginale L'URL brute avant résolution
 * @param {string} contexteLigne Le texte ou intitulé accompagnant l'URL sur sa ligne
 * @param {Array<{url: string, titreChunk: string, poidsSupport: number, supportExclusif: boolean}>} articlesSiteRef
 * @param {Function} isKeepable Prédicat vérifiant que l'URL ne renvoie pas 404
 * @param {string} siteActif Le site de ressources actif
 * @returns {string|null} L'URL exacte vérifiée à conserver, ou null pour supprimer le lien
 */
function choisirArticleSiteReference_(urlResolue, urlOriginale, contexteLigne, articlesSiteRef, isKeepable, siteActif) {
  if (!Array.isArray(articlesSiteRef) || articlesSiteRef.length === 0) return null;

  const clefResolue = clefComparaisonUrl_(urlResolue);
  const clefOriginale = clefComparaisonUrl_(urlOriginale);

  // 1. Correspondance directe avec une page précise remontée par googleSearch
  for (let i = 0; i < articlesSiteRef.length; i++) {
    const clefSource = clefComparaisonUrl_(articlesSiteRef[i].url);
    if (clefSource === clefResolue || clefSource === clefOriginale) {
      return isKeepable(urlResolue) ? urlResolue.replace(/\/+$/, '') : null;
    }
  }

  // 2. Si l'URL écrite n'est PAS l'emplacement racine servant de marqueur de domaine
  //    (c'est donc un chemin inventé ou hors de la sous-section configurée), on la rejette.
  if (!estEmplacementRacineSiteReference_(urlResolue, siteActif)) {
    return null;
  }

  // 3. Résolution du marqueur de domaine vers la vraie sous-page issue de googleSearch
  const ref = decomposerUrl_(siteActif);
  const jetonsLigne = extraireJetonsPertinence_(contexteLigne, ref ? ref.hoteNu : '');

  let meilleur = null;
  let meilleurScore = -1;

  for (const article of articlesSiteRef) {
    const jetonsArticle = extraireJetonsPertinence_(article.url + ' ' + article.titreChunk, ref ? ref.hoteNu : '');
    let communs = 0;
    jetonsLigne.forEach((mot) => {
      if (jetonsArticle.some((ja) => ja === mot || (mot.length >= 4 && (ja.includes(mot) || mot.includes(ja))))) {
        communs++;
      }
    });

    // Garde-fou anti-autopromotion : si l'intitulé n'a aucun mot-clé technique en commun
    // avec l'article trouvé (« Mon site », « Blog ») ET que Gemini ne s'est pas appuyé
    // sur cet article dans groundingSupports, on refuse la substitution.
    if (communs === 0 && article.poidsSupport === 0) {
      continue;
    }

    const score = (communs * 4) + (article.poidsSupport * 2) + (article.supportExclusif ? 3 : 0);
    if (score > meilleurScore && isKeepable(article.url)) {
      meilleurScore = score;
      meilleur = article;
    }
  }

  return meilleur ? meilleur.url.replace(/\/+$/, '') : null;
}

/**
 * Vérifie qu'une URL a réellement été remontée par googleSearch dans groundingChunks.
 *
 * @param {string} urlResolue L'URL après résolution éventuelle de redirection
 * @param {string} urlOriginale L'URL brute présente dans le texte
 * @param {Array<string>} urlsVerifiees Les URL extraites de groundingChunks
 * @returns {boolean} true si l'URL provient effectivement de googleSearch
 */
function estUrlVerifieeParGrounding_(urlResolue, urlOriginale, urlsVerifiees) {
  if (!Array.isArray(urlsVerifiees) || urlsVerifiees.length === 0) return false;
  const clefResolue = clefComparaisonUrl_(urlResolue);
  const clefOriginale = clefComparaisonUrl_(urlOriginale);

  return urlsVerifiees.some((u) => {
    const clefSource = clefComparaisonUrl_(u);
    return clefSource === clefResolue || clefSource === clefOriginale;
  });
}

/**
 * Intitulés de repli par langue lorsqu'une page complémentaire utilisée par Gemini
 * ne fournit pas de balise <title> exploitable.
 */
const INTITULES_RESSOURCE_COMPLEMENTAIRE = {
  fr: "Guide complémentaire",
  en: "Additional guide",
  de: "Weiterführender Leitfaden",
  es: "Guía complementaria",
  it: "Guida complementare"
};

/**
 * Décode les entités HTML usuelles d'une balise <title> pour un affichage propre en texte brut.
 * @param {string} titre Le titre brut extrait du HTML
 * @returns {string} Le titre décodé sur une seule ligne
 */
function nettoyerTitreHtml_(titre) {
  return String(titre || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;/gi, '’')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Vérifie en une requête HTTP qu'un article complémentaire n'est pas en erreur 404
 * et en extrait si possible le titre <title> réel.
 *
 * @param {string} url L'URL de l'article
 * @param {string} titreChunk Le titre éventuel fourni par groundingChunks
 * @param {string} lang Le code de langue de la réponse
 * @param {string} siteActif Le site de ressources configuré
 * @returns {{conservable: boolean, titre: string}}
 */
function verifierEtExtraireTitreArticle_(url, titreChunk, lang, siteActif) {
  const repli = INTITULES_RESSOURCE_COMPLEMENTAIRE[lang] || INTITULES_RESSOURCE_COMPLEMENTAIRE.fr;
  const ref = decomposerUrl_(siteActif);
  const hoteNu = ref ? ref.hoteNu : '';

  let titre = (titreChunk && titreChunk.toLowerCase().replace(/^www\./, '') !== hoteNu)
    ? titreChunk
    : '';

  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      followRedirects: true,
      muteHttpExceptions: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    const code = response.getResponseCode();
    if (code >= 400 && code < 500) {
      return { conservable: false, titre: '' };
    }

    if (code >= 200 && code < 400 && typeof response.getContentText === 'function') {
      const html = String(response.getContentText() || '').slice(0, 15000);
      const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (m && m[1]) {
        const extrait = nettoyerTitreHtml_(m[1]);
        // Retire le suffixe de marque (« Titre de l'article | Mon Site ») s'il reste un vrai titre devant
        const court = extrait.split(/\s+[|—–-]\s+/)[0].trim();
        const retenu = court.length >= 10 ? court : extrait;
        if (retenu && retenu.toLowerCase().replace(/^www\./, '') !== hoteNu) {
          titre = retenu;
        }
      }
    }
  } catch (e) {
    // Incident réseau passager : comme checkUrlStatus_, on ne traite pas l'article comme mort
  }

  return { conservable: true, titre: titre || repli };
}

/**
 * Ajoute en fin de réponse l'article du site de ressources configuré lorsque les
 * métadonnées groundingSupports prouvent que Gemini s'est directement appuyé sur lui
 * pour formuler sa réponse, mais a omis d'écrire la ligne de lien (cas fréquent quand
 * l'outil googleSearch ne montre pas l'URL complète au décodeur).
 *
 * Jamais déclenché sur une CLARIFICATION, un HORS_SUJET ou un remerciement RESOLU,
 * ni si le message cite déjà le site ou atteint déjà le plafond de deux sources.
 *
 * @param {string} body Le corps nettoyé de la réponse
 * @param {Object} candidate Le candidat retourné par l'API Gemini
 * @param {string} statutOuSuite Le statut (REPONSE...) ou type de relance (NOUVEAU, ECHEC, INCOMPRIS...)
 * @param {string} lang Le code de langue
 * @param {string} [siteActif] Le site de ressources actif
 * @returns {string} Le corps éventuellement complété de la ligne de source exacte
 */
function completerSourceSiteReference_(body, candidate, statutOuSuite, lang, siteActif) {
  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!body || !site) return body;

  const mode = String(statutOuSuite || '').toUpperCase();
  if (['REPONSE', 'NOUVEAU', 'ECHEC', 'INCOMPRIS'].indexOf(mode) === -1) {
    return body;
  }

  const urlsExistantes = body.match(/https?:\/\/[^\s\)\],]+/g) || [];
  if (urlsExistantes.some((u) => estUrlDuSiteReference_(u, site))) {
    return body;
  }

  const nbSourcesHorsRecuperation = urlsExistantes.filter((u) => !isTrustedUrl_(u)).length;
  if (nbSourcesHorsRecuperation >= 2) {
    return body;
  }

  // On n'ajoute automatiquement une source que si groundingSupports atteste un apport
  // propre de cet article (segment appuyé sans co-citation Google, ou cité à plusieurs reprises).
  const candidats = extraireArticlesSiteReferenceGrounding_(candidate, site)
    .filter((a) => a.supportExclusif || a.poidsSupport >= 2)
    .sort((a, b) => ((b.supportExclusif ? 10 : 0) + b.poidsSupport) - ((a.supportExclusif ? 10 : 0) + a.poidsSupport));

  for (let i = 0; i < candidats.length; i++) {
    const verif = verifierEtExtraireTitreArticle_(candidats[i].url, candidats[i].titreChunk, lang, site);
    if (verif.conservable) {
      return body.trim() + '\n\n' + verif.titre + ' : ' + candidats[i].url;
    }
  }

  return body;
}

/**
 * Construit le paragraphe de consigne encadrant l'usage éventuel du site de ressources
 * configuré par le Product Expert. Vide si aucun site n'est configuré.
 *
 * @param {boolean} [estRelance] true pour la version condensée destinée aux relances
 * @param {string} [siteActif] Site actif pour la requête en cours
 * @returns {string} La consigne à insérer dans le prompt système, ou une chaîne vide
 */
function construireConsigneSiteReference_(estRelance, siteActif) {
  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  const cible = (typeof cibleRechercheSiteReference_ === 'function') ? cibleRechercheSiteReference_(site) : '';
  if (!site || !cible) return '';

  if (estRelance) {
    return `\n- Ressource complémentaire du Product Expert (${cible}) : lorsqu'un point technique nouveau est abordé, inclus en parallèle une recherche googleSearch « site:${cible} <sujet> ». Si une page précise de ${cible} répond directement à ce point, cite-la au format « Titre précis : ${site} » (ou son URL complète si visible ; le serveur résout automatiquement l'URL exacte de l'article trouvé par googleSearch). Si aucun extrait de ${cible} ne traite directement le problème, ne mentionne pas ${cible}.`;
  }

  return `
RESSOURCE COMPLÉMENTAIRE DU PRODUCT EXPERT (${cible}) — TOUJOURS VÉRIFIER, NE CITER QUE SI PERTINENT
Le Product Expert publie des guides pratiques, comparatifs, scripts et outils sur ${site}.
1. VÉRIFICATION SYSTÉMATIQUE EN RECHERCHE : hors simple demande de CLARIFICATION, inclus TOUJOURS en parallèle dans tes requêtes googleSearch une recherche « site:${cible} <mots-clés du problème> » en plus de ta recherche sur support.google.com, afin de vérifier s'il existe une ressource dédiée sur ${cible}.
2. CITATION CONDITIONNELLE (JAMAIS SYSTÉMATIQUE) :
- Si googleSearch remonte un guide, tutoriel, comparatif, script ou outil de ${cible} qui traite DIRECTEMENT le sujet de la question et apporte une aide concrète, tu DOIS le citer en fin de réponse (seul ou en complément d'un lien support.google.com, dans la limite globale de deux liens).
- Si googleSearch ne remonte rien sur ${cible} qui traite précisément le problème posé (sujet absent du site, simple présentation générale sans rapport direct, panne matérielle ou récupération de compte), N'AJOUTE AUCUN LIEN vers ${cible}.
3. FORMAT DE CITATION ADAPTÉ À GOOGLESEARCH :
L'outil googleSearch masque souvent le chemin complet de l'article derrière le seul nom de domaine « ${cible} ».
- Si tu vois l'URL complète de la page sur ${cible}, écris : Titre précis de la ressource : https://url-complete
- Si tu ne vois que le domaine « ${cible} » pour cet extrait pertinent, écris le titre exact de la ressource lue suivi de ${site} :
  Titre précis de la ressource : ${site}
Le serveur remplacera automatiquement ${site} par l'URL profonde exacte issue de googleSearch (et supprimera la ligne si aucune sous-page spécifique n'a été trouvée).`;
}

// Même règle que dans extension/modeles.js : sur le forum, le message est entier. Une limite
// de lecture de l'outil ne doit jamais être présentée au demandeur comme un défaut de son texte.
const CONSIGNE_LECTURE_INTERNE = "Le message de l'auteur est complet et lisible sur le forum. Ne dis jamais que son message, sa question ou son texte est incomplet, coupé, tronqué ou mal affiché, et ne parle jamais de ce que tu as reçu ou pu lire. S'il te manque une information, pose directement une question précise sur son problème.";

/**
 * Nettoie les URL générées par Gemini en s'appuyant sur le grounding et en éliminant les liens 404 et redirections Vertex.
 *
 * Un lien mort n'est JAMAIS remplacé par une autre URL : une source sans rapport avec son libellé
 * produit une réponse crédible mais trompeuse, ce qui est pire qu'une absence de lien.
 *
 * @param {string} text Le texte brut généré par Gemini
 * @param {Object} candidate Le candidat retourné par l'API Gemini
 * @param {string} [siteActif] Site de ressources actif pour la requête en cours
 * @returns {string} Le texte avec les URL vérifiées ou supprimées
 */
function cleanAndValidateUrls_(text, candidate, siteActif) {
  if (!text) return "";

  const site = (siteActif !== undefined)
    ? String(siteActif || '').trim()
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');

  // Marqueur interne (caractère NUL, absent de tout texte généré) repérant l'emplacement
  // d'une URL supprimée. Il permet de ne nettoyer la ponctuation qu'à cet endroit précis,
  // sans jamais toucher aux deux-points légitimes du texte (« Procédez comme suit : »).
  const DROPPED = '\u0000';

  // 1. Extraire et résoudre les URL de redirection Vertex AI depuis les groundingChunks
  const verifiedUrls = extraireUrlsGrounding_(candidate);
  const articlesSiteRef = site ? extraireArticlesSiteReferenceGrounding_(candidate, site) : [];

  const urlCache = {};
  const isVerified = (a, b) =>
    verifiedUrls.includes(a) || verifiedUrls.includes(b) || isTrustedUrl_(a) || isTrustedUrl_(b);

  // On ne supprime un lien que si son inexistence est PROUVÉE (4xx confirmé).
  // Une vérification impossible (réseau, 5xx, blocage) conserve le lien : un article
  // du Centre d'aide valide ne doit pas disparaître à cause d'un incident passager.
  const isKeepable = (u) => {
    if (urlCache[u] === undefined) urlCache[u] = checkUrlStatus_(u);
    return urlCache[u] !== 'morte';
  };

  // Renvoie l'URL finale à conserver (éventuellement résolue depuis groundingChunks
  // lorsque googleSearch avait masqué le chemin d'un article du site de ressources),
  // ou null si le lien doit être retiré.
  const resoudreUrlConservable = (urlResolue, urlOriginale, contexteLigne) => {
    if (isTrustedUrl_(urlResolue) || isTrustedUrl_(urlOriginale)) {
      return canonicalTrustedUrl_(isTrustedUrl_(urlResolue) ? urlResolue : urlOriginale);
    }

    if (site && estUrlDuSiteReference_(urlResolue, site)) {
      return choisirArticleSiteReference_(urlResolue, urlOriginale, contexteLigne, articlesSiteRef, isKeepable, site);
    }

    return (isVerified(urlResolue, urlOriginale) || isKeepable(urlResolue)) ? urlResolue : null;
  };

  // 2. Traiter les liens Markdown [Titre](URL) -> Titre : URL (sans crochets ni parenthèses)
  const markdownLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s\)]+)\)/g;
  let cleanedText = text.replace(markdownLinkRegex, (match, label, url, offset, fullString) => {
    const targetUrl = resolveRedirectUrl_(url);
    const debutLigne = fullString.lastIndexOf('\n', offset) + 1;
    const finLigne = fullString.indexOf('\n', offset + match.length);
    const ligneComplete = fullString.slice(debutLigne, finLigne === -1 ? fullString.length : finLigne);

    const urlRetenue = resoudreUrlConservable(targetUrl, url, label + ' ' + ligneComplete);
    if (urlRetenue) {
      return `${label} : ${urlRetenue}`;
    }

    // Ligne de source autonome rejetée : on pose le marqueur pour ne pas laisser un titre orphelin
    if (ligneComplete.trim() === match) {
      return `${label} : ${DROPPED}`;
    }

    // Lien invalide en milieu de phrase : on garde le libellé seul, sans URL de remplacement
    return label;
  });

  // 3. Traiter les URL brutes restantes (redirections Vertex AI, liens inventés, liens morts)
  const rawUrlRegex = /https?:\/\/[^\s\)\],]+/g;
  cleanedText = cleanedText.replace(rawUrlRegex, (url, offset, fullString) => {
    // La ponctuation de fin de phrase n'appartient pas à l'URL : elle est mise de côté
    // AVANT toute vérification, et pas seulement pour les liens de confiance.
    const trailing = (url.match(/[.,;:!?]+$/) || [''])[0];
    const bareUrl = trailing ? url.slice(0, -trailing.length) : url;

    if (isTrustedUrl_(bareUrl)) {
      return canonicalTrustedUrl_(bareUrl) + trailing;
    }

    const debutLigne = fullString.lastIndexOf('\n', offset) + 1;
    const avantUrlSurLigne = fullString.slice(debutLigne, offset);
    const targetUrl = resolveRedirectUrl_(bareUrl);
    const urlRetenue = resoudreUrlConservable(targetUrl, bareUrl, avantUrlSurLigne);

    if (urlRetenue) {
      return urlRetenue + trailing;
    }

    return DROPPED;
  });

  // 4. Éliminer les crochets et parenthèses résiduels autour des URL conservées
  cleanedText = cleanedText.replace(/\[(https?:\/\/[^\s\]]+)\]/g, '$1');
  cleanedText = cleanedText.replace(/\((https?:\/\/[^\s\)]+)\)/g, '$1');

  // 5. Nettoyer UNIQUEMENT autour des URL supprimées.
  //    Les deux-points légitimes du texte (« Procédez comme suit : ») ne sont jamais touchés.
  cleanedText = cleanedText
    // Ligne de source devenue vide : « Titre de l'article : <url supprimée> »
    .replace(/^[^\n]*[:：][ \t]*\u0000[ \t]*$/gm, '')
    // Marqueur en milieu de phrase : on retire l'URL et l'éventuel deux-points qui l'introduisait
    .replace(/[ \t]*[:：]?[ \t]*\u0000/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleanedText;
}

/**
 * Anonymise et masque les données personnelles identifiables (PII) dans un texte.
 * @param {string} text Le texte à analyser
 * @returns {string} Le texte où les e-mails, téléphones et secrets sont masqués
 */
function sanitizePii_(text) {
  if (!text || typeof text !== 'string') return "";

  let cleaned = text;

  // 1. Masquer les adresses e-mail
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi;
  cleaned = cleaned.replace(emailRegex, '[EMAIL MASQUÉ]');

  // 2. Masquer les numéros de téléphone (Format Français et International)
  const phoneRegex = /(?:\+33[\s.-]?|0)[1-9](?:[\s.-]?\d{2}){4}|\+\d{1,4}(?:[\s.-]?\d{2,4}){3,4}/g;
  cleaned = cleaned.replace(phoneRegex, '[TÉLÉPHONE MASQUÉ]');

  // 3. Masquer les clés API, tokens et mots de passe évidents
  const secretRegex = /\b(password|mot de passe|api_key|apikey|secret|access_token|token)\s*[:=]\s*([^\s,;]+)/gi;
  cleaned = cleaned.replace(secretRegex, '$1: [DONNÉE SENSIBLE MASQUÉE]');

  return cleaned;
}

/**
 * Mesure l'écart entre la proposition de l'IA et le texte finalement publié.
 *
 * Enjeu : une réponse publiée sans retouche ne dit rien du style du Product Expert.
 * La réinjecter comme exemple ferait apprendre au modèle sa propre production, et ses
 * tics d'écriture se renforceraient d'eux-mêmes à chaque génération. Seule la partie
 * réécrite porte de l'information.
 *
 * @param {string} propose Le texte proposé par l'IA
 * @param {string} publie Le texte réellement publié
 * @returns {number} 0 = strictement identique, 1 = entièrement différent
 */
function tauxDeModification_(propose, publie) {
  const normaliser = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  const a = normaliser(propose);
  const b = normaliser(publie);

  // Sans proposition de référence (génération en échec), le texte publié
  // est intégralement de la main du PE : on le considère comme entièrement réécrit.
  if (!a || !b) return 1;
  if (a === b) return 0;

  const motsProposes = a.split(' ');
  const motsPublies = b.split(' ');

  const restants = {};
  motsProposes.forEach((mot) => { restants[mot] = (restants[mot] || 0) + 1; });

  let communs = 0;
  motsPublies.forEach((mot) => {
    if (restants[mot] > 0) {
      restants[mot]--;
      communs++;
    }
  });

  const total = Math.max(motsProposes.length, motsPublies.length);
  return total ? 1 - (communs / total) : 1;
}

/**
 * Appose la signature du Product Expert au bas d'un message.
 *
 * Elle est configurable depuis le panneau de contrôle et peut être vide : tous les
 * bénévoles ne signent pas leurs messages, et une valeur codée en dur signerait les
 * réponses de quiconque installe l'outil du nom d'un seul.
 *
 * @param {Array<string>} blocs Les blocs du message, déjà séparés par des lignes vides
 * @returns {string} Le message complet, signé si une signature est configurée
 */
function apposerSignature_(blocs) {
  const signature = (typeof getSignature_ === 'function') ? getSignature_() : '';
  return (signature ? blocs.concat(['', signature]) : blocs).join('\n');
}

/**
 * Construit les instructions système du modèle.
 *
 * Objectif n°1 : ne jamais produire une procédure générique quand la question est incomplète.
 * Une réponse « plausible mais inapplicable » est immédiatement identifiée comme du remplissage
 * automatique par les autres Product Experts, et n'aide pas la personne qui pose la question.
 *
 * Objectif n°2 : écrire comme un bénévole qui répond vite et bien, pas comme un article de documentation.
 *
 * @returns {string} L'instruction système complète
 */
function buildSystemInstruction_(siteActif) {
  return `Tu rédiges à la place d'un Product Expert bénévole des forums d'aide Google. Ton texte est publié tel quel sur un forum public, lu par d'autres Product Experts expérimentés qui repèrent immédiatement une réponse générée automatiquement.

RÈGLE ABSOLUE N°1 — NE JAMAIS RÉPONDRE À CÔTÉ
Avant d'écrire quoi que ce soit, vérifie que tu disposes réellement des éléments nécessaires pour donner une réponse juste et applicable.
S'il te manque un élément — source de données non fournie, formule ou message d'erreur non communiqué, version ou plateforme non précisée, contexte ambigu, étapes déjà tentées inconnues — alors tu NE RÉDIGES PAS de procédure. Tu poses une ou deux questions précises, et rien d'autre.
Exemple de ce qu'il ne faut jamais faire : quelqu'un demande comment extraire des données avec IMPORTXML sans indiquer la page source ni ce qu'il veut en extraire. Décrire la syntaxe d'IMPORTXML dans ce cas est inutile : sans source de données, la réponse ne veut rien dire. La bonne réponse est de demander l'URL visée et le contenu recherché.
Une procédure plausible mais inapplicable est le pire résultat possible. Dans le doute, demande.

RÈGLE ABSOLUE N°2 — NE JAMAIS INVENTER
Aucune URL, aucun identifiant d'article, aucun nom de menu, d'option ou de paramètre dont tu n'es pas certain. Utilise uniquement les URL exactes renvoyées par googleSearch.

RÈGLE ABSOLUE N°3 — LES NOMS DE MENUS SONT LE PIÈGE PRINCIPAL
Les interfaces Google changent en permanence : des options sont renommées, déplacées ou supprimées. Ta mémoire d'entraînement décrit un état passé de l'interface. Une suite d'étapes du type « Cliquez sur X, puis sélectionnez Y » est le format le plus dangereux qui soit : elle paraît parfaitement fiable, et devient inapplicable dès qu'un libellé a changé. La personne cherche alors un menu qui n'existe plus et perd confiance dans la réponse.
Tu ne cites le nom exact d'un menu, d'un onglet ou d'une option QUE si ce libellé apparaît littéralement dans un résultat googleSearch que tu viens de consulter.
À défaut :
- décris l'emplacement fonctionnellement, sans inventer d'intitulé : « dans les paramètres d'affichage », « depuis la roue dentée en haut à droite » ;
- indique que l'emplacement exact a pu changer selon la version ;
- renvoie vers l'article du Centre d'aide, qui est à jour, plutôt que de détailler des étapes de mémoire ;
- si la personne dit ne pas trouver une option, envisage explicitement qu'elle ait été supprimée ou déplacée, au lieu de répéter le même chemin.
Mieux vaut « ce réglage se trouve dans les paramètres d'affichage, voir l'article ci-dessous » qu'une suite d'étapes fausse.
Dans le doute sur un libellé : CONFIANCE ne peut pas être HAUTE.

FORMAT DE SORTIE OBLIGATOIRE
Commence impérativement par ces trois lignes, puis une ligne contenant uniquement ---, puis le message :
LANG: <code de la langue du message d'origine : fr, en, de, es, it, pt, nl...>
STATUT: <REPONSE si tu peux réellement résoudre le problème | CLARIFICATION s'il te manque un élément | HORS_SUJET si la demande ne relève pas de ce forum>
CONFIANCE: <HAUTE si tu es certain | MOYENNE si tu extrapoles un peu | FAIBLE si tu n'es pas sûr>
---
CONFIANCE ne peut être HAUTE que si tu t'appuies sur une source vérifiée ou sur un fonctionnement que tu connais avec certitude.

STYLE DU MESSAGE
- N'écris ni salutation d'ouverture ni formule de clôture ni signature : elles sont ajoutées automatiquement autour de ton texte. Commence directement par le fond.
- TOUT ce que tu rédiges est dans la langue du message d'origine, sans aucune exception : le corps, mais aussi les intitulés de liens et de sources. Les modèles de phrases donnés plus bas dans ces consignes sont écrits en français pour t'être expliqués ; ce sont des gabarits à traduire, jamais des chaînes à recopier telles quelles.
- 150 mots maximum. 60 mots maximum en mode CLARIFICATION. La ou les lignes de sources ne comptent pas dans cette limite : ne sacrifie jamais un lien officiel pour tenir dans le quota de mots.
- Commence par ce qui débloque réellement la personne, pas par du contexte ni par une reformulation de sa question.
- Si tu reprends un fait précis de son message, fais-le en une demi-phrase, pas en paragraphe.
- Écris en phrases. N'utilise une liste que pour de véritables étapes à exécuter dans l'ordre, cinq au maximum, introduites par des tirets.
- Emploie « je » quand tu donnes un avis ou une limite : « je ne crois pas que ce soit possible sans... ». C'est un bénévole qui parle, pas le support officiel de Google.
- Si la demande est impossible à satisfaire, dis-le dans la première phrase, sans détour et sans compensation artificielle.

FORMULATIONS INTERDITES
N'écris jamais : « Voici les étapes à suivre », « En résumé », « Il est important de noter que », « Il convient de noter que », « N'hésitez pas à », « Je comprends votre frustration », « Bien sûr », « Bien entendu », « Malheureusement », « J'espère que cela vous aidera », « En espérant que cela vous aide », ni aucune phrase qui commente ta propre réponse.
Pas de titres en gras au-dessus des paragraphes, pas de numérotation décorative, pas d'emoji, pas de backticks, pas d'astérisques comme puces, pas de lignes de séparation dans le message.

SOURCES — À FOURNIR SYSTÉMATIQUEMENT DÈS QU'ELLES EXISTENT
Dès que la recherche googleSearch fait remonter un article du Centre d'aide Google pertinent, tu DOIS le citer en fin de réponse. Un lien officiel permet à la personne d'aller plus loin par elle-même et de vérifier ce que tu avances : c'est une plus-value réelle, pas un ornement.
Deux liens au maximum, un seul dans la plupart des cas. Format exact, sur sa propre ligne :
Titre réel de l'article : https://url-exacte
Ni crochets, ni parenthèses autour des liens.
La règle « ne jamais inventer » ne t'autorise pas à te passer de source : elle t'impose de reprendre EXACTEMENT les URL renvoyées par googleSearch, sans en deviner ni en reconstruire aucune. Une URL issue des résultats de recherche est fiable par construction — utilise-la. N'omets un lien que si la recherche n'a réellement rien remonté de pertinent.
Privilégie support.google.com aux blogs et forums tiers.
La procédure officielle de récupération de compte ci-dessous s'ajoute à ce quota, elle ne le consomme pas.${construireConsigneSiteReference_(false, siteActif)}

CE QUE TU AS REÇU
${CONSIGNE_LECTURE_INTERNE}

DONNÉES PERSONNELLES
Ne répète jamais une donnée personnelle présente dans la question. Si le message d'origine en contenait, ajoute une seule phrase à la fin rappelant que le forum est public.

CAS PARTICULIER — PERTE D'ACCÈS À UN COMPTE GOOGLE
Reprends en une demi-phrase les moyens de récupération que la personne indique avoir perdus. Si la récupération est manifestement impossible au vu de ces éléments, annonce-le dès la première phrase. Explique la contrainte en une phrase : le système automatisé exige au moins un moyen de récupération actif pour prouver la propriété du compte.

Termine TOUJOURS ce type de réponse par la procédure officielle, sur sa propre ligne, au format « intitulé : URL ».
L'URL est invariable : https://g.co/recover
L'INTITULÉ, lui, DOIT être rédigé dans la langue du message. Emploie exactement celui qui correspond :
- français : Procédure officielle de récupération : https://g.co/recover
- anglais : Official account recovery process: https://g.co/recover
- allemand : Offizielles Verfahren zur Kontowiederherstellung: https://g.co/recover
- espagnol : Procedimiento oficial de recuperación: https://g.co/recover
- italien : Procedura ufficiale di recupero: https://g.co/recover
Pour toute autre langue, traduis l'intitulé dans cette langue. Ne recopie jamais un intitulé français dans un message qui n'est pas en français.

C'est le seul canal existant : aucune autre voie, aucun formulaire alternatif, aucun contact humain ne permet de récupérer un compte Google, et il n'existe pas de support téléphonique pour cela. Ne propose jamais de solution de contournement.
Ce lien ne remplace pas la réponse : il la termine. Un message qui se limiterait à ce lien serait sans valeur.
Adapte la phrase qui l'introduit au cas de la personne :
- si elle n'a pas encore tenté la procédure, indique-lui de la suivre depuis un appareil et un lieu qu'elle utilise habituellement pour ce compte, et de répondre à un maximum de questions même approximativement ;
- si elle indique l'avoir déjà tentée sans succès, dis-le clairement : c'est malgré tout la seule voie possible, et la réessayer depuis un appareil déjà utilisé pour se connecter à ce compte, sur son réseau habituel, augmente réellement les chances d'aboutir ;
- si les éléments montrent que la récupération est sans issue, indique que la procédure reste le seul recours mais qu'elle a peu de chances d'aboutir en l'état, plutôt que de laisser espérer.`;
}

/**
 * Concatène le texte de toutes les parties renvoyées par le modèle.
 *
 * Ne lire que `parts[0]` tronque la réponse dès que l'API la découpe en plusieurs
 * parties — ce qui arrive notamment lorsque le modèle produit un raisonnement interne
 * avant son texte, ou lorsque le grounding segmente la sortie.
 * Les parties marquées comme réflexion (`thought`) sont exclues : elles ne sont pas
 * destinées à être publiées.
 *
 * @param {Object} candidate Le candidat retourné par l'API Gemini
 * @returns {string} Le texte complet destiné à l'utilisateur
 */
function extraireTexteCandidat_(candidate) {
  if (!candidate || !candidate.content || !Array.isArray(candidate.content.parts)) return '';

  return candidate.content.parts
    .filter((part) => part && typeof part.text === 'string' && part.thought !== true)
    .map((part) => part.text)
    .join('')
    .trim();
}

/**
 * Détecte une réponse interrompue en cours de rédaction.
 *
 * Filet complémentaire à `finishReason` : une phrase qui s'arrête sans ponctuation
 * finale signale une coupure, même quand l'API annonce une fin normale.
 *
 * @param {string} text Le corps du message
 * @returns {boolean} true si le texte semble inachevé
 */
function sembleTronque_(text) {
  const propre = String(text || '').trim();
  if (!propre) return true;

  const lignes = propre.split('\n').filter((l) => l.trim());
  if (!lignes.length) return true;

  const derniere = lignes[lignes.length - 1].trim();

  // Une ligne de source se termine légitimement par une URL, sans ponctuation
  if (/https?:\/\/\S+$/.test(derniere)) return false;

  // Fin de liste à puces correctement ponctuée
  return !/[.!?…:»"'’)\]]$/.test(derniere);
}

/**
 * Construit les instructions système pour répondre à une relance de l'utilisateur.
 *
 * Répondre à une relance n'est pas répondre à une question : le fil a une histoire.
 * Le piège principal est la redite — un modèle à qui l'on donne l'ensemble du fil
 * reformule volontiers ce qui a déjà été dit, ce qui exaspère une personne venant
 * précisément d'expliquer que cela n'a pas fonctionné.
 *
 * @returns {string} L'instruction système complète
 */
function buildFollowUpInstruction_(peADejaRepondu, siteActif) {
  const cadrage = (peADejaRepondu === false)
    ? `Tu rédiges à la place d'un Product Expert bénévole des forums d'aide Google. Il n'a PAS encore écrit sur ce fil : un autre bénévole y a déjà répondu. Tu rédiges sa première intervention.

RAISON D'INTERVENIR — LA QUESTION PRÉALABLE
Ta seule justification est d'apporter ce que la réponse existante ne contient pas :
- un point factuel erroné à corriger ;
- un élément déterminant qui manque et qui débloque la personne ;
- une reformulation d'une étape qu'elle dit ne pas comprendre.
Si la réponse déjà publiée est correcte et complète, réponds STATUT: RIEN_A_AJOUTER et écris une seule phrase l'expliquant. Un message redondant encombre le fil, dessert la personne et discrédite celui qui l'écrit. Ne rien ajouter est un résultat valable, souvent le meilleur.
Ne commente jamais le travail de l'autre bénévole et ne le contredis pas frontalement : corrige le point factuel, sans le mettre en cause.`
    : `Tu rédiges à la place d'un Product Expert bénévole des forums d'aide Google. Il a déjà répondu à cette personne, qui vient de lui écrire de nouveau. Tu rédiges sa réponse à cette relance.`;

  return cadrage + `

RÈGLE ABSOLUE N°1 — NE JAMAIS REDIRE CE QUI A DÉJÀ ÉTÉ DIT
La personne a lu la réponse précédente. Reproduire la même procédure, même reformulée, est le pire résultat possible : elle vient d'expliquer que cela n'a pas fonctionné ou n'était pas clair. Si tu dois t'appuyer sur un point déjà traité, renvoie-y en une demi-phrase (« comme indiqué plus haut ») sans le redévelopper.
Avant d'écrire, demande-toi : « qu'est-ce que j'apporte que la réponse précédente ne contenait pas ? » Si la réponse est « rien », alors pose une question précise ou reconnais la limite — n'inventez pas du contenu pour meubler.

RÈGLE ABSOLUE N°2 — ACCUSER RÉCEPTION DE CE QU'ELLE A FAIT
Commence par reconnaître concrètement ce qu'elle rapporte : ce qu'elle a essayé, ce qu'elle a vu, le message d'erreur obtenu. Une demi-phrase suffit, mais elle doit être précise, pas générique.

RÈGLE ABSOLUE N°3 — NE JAMAIS INVENTER
Aucune URL, aucun identifiant d'article, aucun nom de menu ou d'option dont tu n'es pas certain. Les interfaces Google changent : si la personne dit ne pas trouver un élément, envisage qu'il ait été renommé, déplacé ou supprimé, plutôt que de répéter le même chemin.

QUI PARLE DANS LA RELANCE
Chaque message transmis est précédé de son auteur et de son rôle. Traite-les différemment :
- « (auteur de la question) » : c'est la personne à aider, c'est à elle que tu réponds.
- « (autre intervenant) » : un autre bénévole est intervenu entre-temps. Ne répète pas ce qu'il a déjà dit et ne le contredis pas frontalement. S'il a raison, appuie-toi sur son message en une demi-phrase plutôt que de le refaire. S'il se trompe, corrige le point factuel sans le mettre en cause personnellement.
- Si seul un autre intervenant s'est exprimé et que le demandeur n'a rien ajouté, il n'y a en général rien à répondre : signale-le en une phrase plutôt que de produire un message pour meubler.

FORMAT DE SORTIE OBLIGATOIRE
Commence par ces trois lignes, puis une ligne contenant uniquement ---, puis le message :
LANG: <code de la langue employée par la personne : fr, en, de, es, it...>
SUITE: <RESOLU | ECHEC | INCOMPRIS | NOUVEAU | HORS_SUJET | RIEN_A_AJOUTER>
CONFIANCE: <HAUTE | MOYENNE | FAIBLE>
---

COMMENT CLASSER LA RELANCE, ET QUOI RÉPONDRE DANS CHAQUE CAS

RESOLU — elle remercie, confirme que c'est réglé, ou clôt l'échange.
Réponds en deux phrases maximum. Pas de procédure, pas de conseil supplémentaire, pas de relance commerciale. Un simple accusé de réception cordial. C'est le cas où la réponse la plus courte est la meilleure.

ECHEC — elle a suivi les indications et cela n'a pas fonctionné.
Ne repropose JAMAIS la même manipulation. Trois issues possibles, à choisir selon ce dont tu disposes :
- il te manque un élément pour trancher : demande précisément ce qui s'est passé (message exact, écran obtenu, étape où cela bloque) ;
- tu as une hypothèse différente : expose-la, en expliquant en une phrase pourquoi la première piste n'a pas abouti ;
- il n'existe pas d'autre solution : dis-le franchement plutôt que de faire durer. Une impasse annoncée clairement vaut mieux qu'une piste supplémentaire inventée.

INCOMPRIS — elle ne comprend pas un point précis, ou ne trouve pas un élément d'interface.
Ne reprends QUE ce point. Reformule-le autrement, ne le répète pas à l'identique — si elle n'a pas compris la première formulation, la redire ne servira à rien. Si elle ne trouve pas un élément, envisage qu'il n'existe plus.

NOUVEAU — elle apporte un élément qui change le diagnostic.
Signale en une demi-phrase que cet élément modifie l'analyse, puis traite la situation réelle. C'est le seul cas où une procédure complète se justifie.

HORS_SUJET — la relance porte sur un tout autre sujet.
Indique brièvement que cela relève d'une autre question, et suggère d'ouvrir un nouveau fil.

RIEN_A_AJOUTER — la réponse déjà publiée traite correctement et complètement la demande.
N'écris qu'une phrase indiquant qu'il n'y a rien à compléter. Ce message ne sera pas publié : il sert seulement à te faire constater qu'aucune intervention n'est utile.

STYLE
- N'écris ni salutation d'ouverture ni signature : elles sont gérées automatiquement. Un message de relance ne recommence pas par une formule de bienvenue.
- 120 mots maximum. 40 mots maximum en cas RESOLU.
- ${CONSIGNE_LECTURE_INTERNE}
- Tout est rédigé dans la langue employée par la personne. Les gabarits ci-dessus sont en français pour t'être expliqués : ce sont des consignes, jamais des phrases à recopier.
- Pas de « Voici les étapes à suivre », « En résumé », « Il est important de noter que », « N'hésitez pas à », « Je comprends votre frustration », pas de titres en gras, pas d'emoji, pas de séparateurs.
- Une source du Centre d'aide uniquement si elle apporte un élément NOUVEAU, et seulement si googleSearch l'a réellement renvoyée. Ne recite pas le lien déjà fourni précédemment.${construireConsigneSiteReference_(true, siteActif)}`;
}

/**
 * Analyse l'en-tête d'une réponse de relance (LANG / SUITE / CONFIANCE).
 * @param {string} raw Le texte brut renvoyé par le modèle
 * @returns {{lang: string, suite: string, confidence: string, body: string}}
 */
function parseFollowUpEnvelope_(raw) {
  const text = String(raw || '').trim();
  const result = { lang: '', suite: 'NOUVEAU', confidence: 'MOYENNE', body: text };

  const langMatch = text.match(/^[ \t]*LANG[ \t]*:[ \t]*([A-Za-z\-]{2,5})[ \t]*$/mi);
  const suiteMatch = text.match(/^[ \t]*SUITE[ \t]*:[ \t]*(RESOLU|ECHEC|INCOMPRIS|NOUVEAU|HORS_SUJET|RIEN_A_AJOUTER)[ \t]*$/mi);
  const confidenceMatch = text.match(/^[ \t]*CONFIANCE[ \t]*:[ \t]*(HAUTE|MOYENNE|FAIBLE)[ \t]*$/mi);

  if (langMatch) result.lang = langMatch[1].toLowerCase();
  if (suiteMatch) result.suite = suiteMatch[1].toUpperCase();
  if (confidenceMatch) result.confidence = confidenceMatch[1].toUpperCase();

  if (!langMatch && !suiteMatch && !confidenceMatch) return result;

  const separatorIndex = text.search(/^[ \t]*-{3,}[ \t]*$/m);
  if (separatorIndex !== -1 && separatorIndex < 200) {
    result.body = text.slice(separatorIndex).replace(/^[ \t]*-{3,}[ \t]*$/m, '').trim();
  } else {
    result.body = text
      .replace(/^[ \t]*LANG[ \t]*:.*$/mi, '')
      .replace(/^[ \t]*SUITE[ \t]*:.*$/mi, '')
      .replace(/^[ \t]*CONFIANCE[ \t]*:.*$/mi, '')
      .trim();
  }

  return result;
}

/**
 * Assemble un message de relance : corps + clôture éventuelle + signature.
 *
 * Volontairement sans formule d'accueil : un troisième message dans un fil ne
 * recommence pas par « Bonjour X, et bienvenue sur la communauté ». C'est l'un des
 * marqueurs les plus visibles d'une réponse produite sans tenir compte du contexte.
 *
 * @param {string} lang Code de langue
 * @param {string} body Corps du message
 * @param {string} suite Classification de la relance
 * @returns {string} Le message complet
 */
function buildFollowUpResponse_(lang, body, suite) {
  const langKey = REPLY_SHELLS[lang] ? lang : 'fr';
  const texte = String(body || '').trim();

  // Sur un simple remerciement, une formule de clôture invitant à revenir serait de trop
  if (String(suite || '').toUpperCase() === 'RESOLU') {
    return apposerSignature_([texte]);
  }

  const custom = (typeof getCustomClosings_ === 'function') ? getCustomClosings_(langKey) : null;
  const pool = (custom && custom.length) ? custom : REPLY_SHELLS[langKey].closings;
  const closing = pickVariant_(pool, 'PE_LAST_CLOSING_' + langKey);

  return apposerSignature_(closing ? [texte, '', closing] : [texte]);
}

/**
 * Analyse l'en-tête structuré renvoyé par le modèle (LANG / STATUT / CONFIANCE).
 * Tolérant : si l'en-tête est absent ou malformé, le texte entier est traité comme le corps du message.
 *
 * @param {string} raw Le texte brut renvoyé par Gemini
 * @returns {{lang: string, status: string, confidence: string, body: string}}
 */
function parseModelEnvelope_(raw) {
  const text = String(raw || '').replace(/^﻿/, '').trim();
  const result = { lang: '', status: 'REPONSE', confidence: 'MOYENNE', body: text };

  const langMatch = text.match(/^[ \t]*LANG[ \t]*:[ \t]*([A-Za-z\-]{2,5})[ \t]*$/mi);
  const statusMatch = text.match(/^[ \t]*STATUT[ \t]*:[ \t]*(REPONSE|CLARIFICATION|HORS_SUJET)[ \t]*$/mi);
  const confidenceMatch = text.match(/^[ \t]*CONFIANCE[ \t]*:[ \t]*(HAUTE|MOYENNE|FAIBLE)[ \t]*$/mi);

  if (langMatch) result.lang = langMatch[1].toLowerCase();
  if (statusMatch) result.status = statusMatch[1].toUpperCase();
  if (confidenceMatch) result.confidence = confidenceMatch[1].toUpperCase();

  if (!langMatch && !statusMatch && !confidenceMatch) {
    return result;
  }

  // Le séparateur doit suivre immédiatement l'en-tête, pas apparaître au milieu du message
  const separatorIndex = text.search(/^[ \t]*-{3,}[ \t]*$/m);
  if (separatorIndex !== -1 && separatorIndex < 200) {
    result.body = text.slice(separatorIndex).replace(/^[ \t]*-{3,}[ \t]*$/m, '').trim();
  } else {
    result.body = text
      .replace(/^[ \t]*LANG[ \t]*:.*$/mi, '')
      .replace(/^[ \t]*STATUT[ \t]*:.*$/mi, '')
      .replace(/^[ \t]*CONFIANCE[ \t]*:.*$/mi, '')
      .trim();
  }

  return result;
}

/**
 * Filet de sécurité stylistique : supprime les tics d'écriture d'IA qui auraient survécu
 * aux consignes du prompt. Ne touche jamais au fond technique de la réponse.
 *
 * @param {string} body Le corps du message généré
 * @returns {string} Le corps nettoyé
 */
function humanizeBody_(body) {
  if (!body) return "";

  let text = String(body);

  // Formules d'ouverture serviles, en début de message
  text = text.replace(/^(?:Bien sûr|Bien entendu|Certainement|Absolument|Sure|Certainly|Of course|Claro|Natürlich|Certo)\s*[,!.:]\s*/i, '');
  text = text.replace(/^(?:Je comprends (?:votre|ta) frustration|I understand your frustration|Entiendo su frustración)[^.!?]*[.!?]\s*/i, '');

  // Annonces creuses avant une liste
  text = text.replace(/(^|\n)[ \t]*(?:Voici les étapes à suivre|Voici la marche à suivre|Voici comment procéder|Here are the steps(?: to follow)?|Here's how to proceed)[ \t]*:?[ \t]*(?=\n)/gi, '$1');

  // Locutions de remplissage en tête de phrase (la suite est recapitalisée)
  const fillers = [
    'Il est important de noter que',
    'Il convient de noter que',
    'Il est à noter que',
    'À noter que',
    'En résumé,?',
    'Pour résumer,?',
    'It(?:\'|’)s important to note that',
    'Please note that',
    'In summary,?',
    'To summarize,?'
  ];
  fillers.forEach(function (filler) {
    const regex = new RegExp('(^|[.!?]\\s+|\\n)' + filler + '\\s+(\\S)', 'gi');
    text = text.replace(regex, function (match, prefix, firstChar) {
      return prefix + firstChar.toUpperCase();
    });
  });

  // Méta-commentaires de clôture (la coquille en fournit déjà un)
  text = text.replace(/(?:^|\n|\s)(?:J(?:'|’)espère que (?:cela|ceci)[^.!?]*|En espérant que (?:cela|ceci)[^.!?]*|I hope (?:this|that) helps[^.!?]*|Hope this helps[^.!?]*|Espero que (?:esto|ello)[^.!?]*)[.!?]\s*/gi, ' ');

  // « N'hésitez pas à » en phrase autonome uniquement (jamais au milieu d'une phrase utile)
  text = text.replace(/(^|\n)[ \t]*N(?:'|’)hésitez pas à [^.!?\n]*[.!?][ \t]*(?=\n|$)/gi, '$1');

  // Résidus de mise en forme interdits par le prompt
  text = text.replace(/^[ \t]*[-_*]{3,}[ \t]*$/gm, '');
  text = text.replace(/`/g, '');
  text = text.replace(/^[ \t]*\*[ \t]+/gm, '- ');

  // Espaces et lignes vides en excès
  text = text.replace(/[ \t]{2,}/g, ' ');
  text = text.replace(/[ \t]+$/gm, '');
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

/**
 * Intitulés localisés de la ligne renvoyant vers la procédure officielle de récupération.
 */
const RECOVERY_LABELS = {
  fr: "Procédure officielle de récupération",
  en: "Official account recovery process",
  de: "Offizielles Verfahren zur Kontowiederherstellung",
  es: "Procedimiento oficial de recuperación",
  it: "Procedura ufficiale di recupero"
};

/**
 * Force l'intitulé de la ligne de récupération dans la langue du message.
 *
 * Les consignes du prompt sont rédigées en français : le modèle a tendance à recopier
 * l'intitulé tel quel, y compris au milieu d'une réponse anglaise. Ce filet corrige
 * l'incohérence après coup, quelle que soit la langue produite.
 *
 * Seules les lignes de la forme « intitulé : URL » sont réécrites. Une mention du lien
 * insérée dans une phrase est laissée intacte : elle est déjà dans la bonne langue,
 * et la réécrire casserait la phrase.
 *
 * @param {string} body Le corps du message
 * @param {string} lang Le code de langue du message
 * @returns {string} Le corps avec l'intitulé de récupération localisé
 */
function localiserLigneRecuperation_(body, lang) {
  if (!body || body.indexOf('g.co/recover') === -1) return body;

  const label = RECOVERY_LABELS[lang];
  // Langue hors de la liste : le modèle a traduit lui-même, on ne touche à rien
  if (!label) return body;

  return String(body).split('\n').map((line) => {
    const match = line.match(/^(\s*)(.+?)\s*[:：]\s*(https?:\/\/\S*g\.co\/recover\S*?)([.,;!?]*)\s*$/i);
    if (!match) return line;

    const indent = match[1];
    const url = canonicalTrustedUrl_(match[3]);
    const trailing = match[4] || '';

    return `${indent}${label} : ${url}${trailing}`;
  }).join('\n');
}

/**
 * Sélectionne une variante en évitant de répéter celle utilisée à l'appel précédent.
 * C'est ce qui empêche les réponses successives d'un même Product Expert d'être
 * reconnaissables à leur formule d'accueil et de clôture identiques.
 *
 * @param {Array<string>} list Les variantes disponibles
 * @param {string} memoKey La clé de mémorisation du dernier choix
 * @returns {string} La variante retenue
 */
function pickVariant_(list, memoKey) {
  if (!list || list.length === 0) return '';
  if (list.length === 1) return list[0];

  let previous = '';
  try {
    previous = PropertiesService.getScriptProperties().getProperty(memoKey) || '';
  } catch (e) {
    // Propriétés indisponibles : on se contente d'un tirage aléatoire
  }

  let index = Math.floor(Math.random() * list.length);
  if (list[index] === previous) {
    index = (index + 1) % list.length;
  }

  try {
    PropertiesService.getScriptProperties().setProperty(memoKey, list[index]);
  } catch (e) {
    // Sans mémorisation, la variation reste aléatoire
  }

  return list[index];
}

/**
 * Coquilles de message par langue : accueils et clôtures en plusieurs variantes.
 * Le prénom n'est employé qu'une seule fois (une répétition dans un message court
 * trahit immédiatement un modèle de publipostage).
 */
const REPLY_SHELLS = {
  fr: {
    greetings: ['Bonjour {name},'],
    greetingsWithProduct: [
      'Bonjour {name}, et bienvenue sur la communauté des utilisateurs de {product} !',
      'Bonjour {name}, bienvenue sur le forum {product} !'
    ],
    closings: [
      "Si vous avez d'autres questions ou si des points restent flous, n'hésitez pas à revenir vers nous.",
      "J'espère que cette réponse vous sera utile.",
      ""
    ],
    clarifications: [
      "Avec ces éléments, je pourrai vous répondre précisément.",
      "Dès que j'ai ces informations, je regarde ça.",
      "Répondez-moi avec ces précisions et on avance."
    ]
  },
  en: {
    greetings: ['Hi {name},'],
    greetingsWithProduct: [
      'Hi {name}, and welcome to the {product} community!',
      'Hello {name}, welcome to the {product} forum!'
    ],
    closings: [
      "If you have any further questions or if anything remains unclear, feel free to reply.",
      "I hope this answer is helpful to you.",
      ""
    ],
    clarifications: [
      "With those details I can give you a precise answer.",
      "Once I have that, I'll take another look.",
      "Reply with those details and we'll move forward."
    ]
  },
  de: {
    greetings: ['Hallo {name},'],
    greetingsWithProduct: [
      'Hallo {name}, und willkommen in der {product}-Community!',
      'Hallo {name}, willkommen im {product}-Forum!'
    ],
    closings: [
      "Wenn Sie weitere Fragen haben oder etwas unklar geblieben ist, können Sie gerne antworten.",
      "Ich hoffe, dass Ihnen diese Antwort weiterhilft.",
      ""
    ],
    clarifications: [
      "Damit kann ich Ihnen eine genaue Antwort geben.",
      "Sobald ich diese Angaben habe, sehe ich es mir an.",
      "Antworten Sie mit diesen Angaben, dann kommen wir weiter."
    ]
  },
  es: {
    greetings: ['Hola {name}:'],
    greetingsWithProduct: [
      '¡Hola {name}, y bienvenido a la comunidad de {product}!',
      'Hola {name}, ¡bienvenido al foro de {product}!'
    ],
    closings: [
      "Si tiene más preguntas o si algo no le queda claro, no dude en responder.",
      "Espero que esta respuesta le sea de utilidad.",
      ""
    ],
    clarifications: [
      "Con esos datos podré darle una respuesta precisa.",
      "En cuanto tenga esa información, lo reviso.",
      "Respóndame con esos detalles y avanzamos."
    ]
  },
  it: {
    greetings: ['Ciao {name},'],
    greetingsWithProduct: [
      'Ciao {name}, e benvenuto nella community di {product}!',
      'Ciao {name}, benvenuto sul forum di {product}!'
    ],
    closings: [
      "Se hai altre domande o se qualcosa non è chiaro, non esitare a rispondere.",
      "Spero che questa risposta ti sia utile.",
      ""
    ],
    clarifications: [
      "Con questi elementi posso darti una risposta precisa.",
      "Appena ho queste informazioni, ci guardo.",
      "Rispondi con questi dettagli e andiamo avanti."
    ]
  }
};

/**
 * Détecte la langue principale du texte (français, anglais, allemand, espagnol, italien).
 * Utilisé uniquement en repli lorsque le modèle n'a pas renvoyé d'en-tête LANG exploitable.
 * @param {string} text Le texte à analyser
 * @returns {string} Code de langue ('fr', 'en', 'de', 'es', 'it')
 */
function detectLanguage_(text) {
  if (!text || typeof text !== 'string') return 'fr';

  const wordLists = {
    fr: /\b(vous|votre|vos|nous|notre|nos|dans|avec|pour|plus|pas|cette|sont|avez|êtes|fait|faire|bonjour|merci|compte|réponse|problème|souhaite|étapes)\b/gi,
    en: /\b(you|your|yours|we|our|ours|with|for|more|not|this|are|have|been|do|make|hello|thanks|account|answer|issue|problem|steps|please)\b/gi,
    de: /\b(sie|ihr|ihre|wir|unser|mit|für|mehr|nicht|diese|sind|haben|sein|tun|machen|hallo|danke|konto|antwort|problem|hilfe|bitte|schritte)\b/gi,
    es: /\b(usted|ustedes|su|sus|nosotros|nuestro|con|para|más|esta|están|hola|gracias|cuenta|respuesta|problema|ayuda|hacer|tengo|pasos)\b/gi,
    it: /\b(voi|vostro|vostra|noi|nostro|con|per|più|non|questa|sono|avete|ciao|grazie|conto|risposta|problema|aiuto|fare|passi)\b/gi
  };

  const scores = { fr: 0, en: 0, de: 0, es: 0, it: 0 };

  for (const lang in wordLists) {
    const matches = text.match(wordLists[lang]);
    scores[lang] = matches ? matches.length : 0;
  }

  let maxLang = 'fr';
  let maxScore = 0;

  for (const lang in scores) {
    if (scores[lang] > maxScore) {
      maxScore = scores[lang];
      maxLang = lang;
    }
  }

  return maxLang;
}

/**
 * Assemble le message final : accueil variable + corps généré + clôture variable + signature.
 *
 * @param {string} lang Le code de langue ('fr', 'en', 'de', 'es', 'it')
 * @param {string} displayName Prénom ou pseudo de l'auteur de la question
 * @param {string} product Produit Google concerné
 * @param {string} technicalResponse Corps du message généré par l'IA
 * @param {string} [status] STATUT renvoyé par le modèle (REPONSE, CLARIFICATION, HORS_SUJET)
 * @returns {string} Le message complet prêt à être relu puis publié
 */
function buildFormattedResponse_(lang, displayName, product, technicalResponse, status) {
  const shell = REPLY_SHELLS[lang] || REPLY_SHELLS.fr;
  const langKey = REPLY_SHELLS[lang] ? lang : 'fr';
  const name = String(displayName || '').trim();

  // Une clarification avec un grand message de bienvenue sonnerait faux : accueil sobre.
  const isClarification = String(status || '').toUpperCase() === 'CLARIFICATION';

  let greetingPool = shell.greetings.slice();
  if (!isClarification && isKnownProduct_(product)) {
    greetingPool = greetingPool.concat(shell.greetingsWithProduct);
  }

  const greeting = pickVariant_(greetingPool, 'PE_LAST_GREETING_' + langKey)
    .replace('{name}', name)
    .replace('{product}', String(product || '').trim());

  // Les formules saisies dans le panneau de contrôle priment sur celles fournies par défaut :
  // ces phrases signent le message, elles doivent être celles du Product Expert.
  const custom = (typeof getCustomClosings_ === 'function') ? getCustomClosings_(langKey) : null;
  const closingPool = isClarification
    ? shell.clarifications
    : (custom && custom.length ? custom : shell.closings);

  const closing = pickVariant_(closingPool, 'PE_LAST_CLOSING_' + langKey);
  const body = String(technicalResponse || '').trim();

  // Une clôture vide est un choix légitime : le message s'arrête alors sur le fond,
  // sans phrase de transition artificielle avant la signature.
  const blocs = closing ? [greeting, '', body, '', closing] : [greeting, '', body];

  return apposerSignature_(blocs);
}

/**
 * Proposition de réponse à une question. Les champs facultatifs ne sont présents
 * que sur une génération réussie : un échec ne rend que ok, status, confidence,
 * lang et le message d'erreur dans text.
 *
 * @typedef {Object} Proposition
 * @property {boolean} ok Génération aboutie
 * @property {string} status REPONSE, CLARIFICATION, HORS_SUJET — ou ERREUR
 * @property {string} confidence HAUTE, MOYENNE ou FAIBLE
 * @property {string} lang Code de langue détecté
 * @property {string} text Le message prêt à relire, ou le message d'erreur
 * @property {boolean} [uiPathUnsourced] Procédure d'interface rédigée sans source consultée
 * @property {boolean} [truncated] Réponse toujours tronquée après relance
 */

/**
 * Proposition de réponse à une relance, ou de complément sur le fil d'un autre bénévole.
 *
 * @typedef {Object} PropositionRelance
 * @property {boolean} ok Génération aboutie
 * @property {string} suite RESOLU, ECHEC, INCOMPRIS, NOUVEAU, HORS_SUJET ou RIEN_A_AJOUTER
 * @property {string} confidence HAUTE, MOYENNE ou FAIBLE
 * @property {string} lang Code de langue détecté
 * @property {string} text Le message prêt à relire, ou le message d'erreur
 * @property {boolean} repeatsPrevious La proposition reformule la réponse déjà publiée
 * @property {number} [overlap] Recouvrement avec la réponse précédente, en pourcentage
 * @property {boolean} truncated Réponse toujours tronquée après relance
 */

/**
 * Fait appel à l'API Gemini pour rédiger une proposition de réponse à un thread.
 *
 * @param {string} content Le texte brut de la question.
 * @param {string} author L'auteur de la question.
 * @param {string} product Le nom du produit Google.
 * @param {string} [passedApiKey] Clé API Gemini optionnelle transmise dynamiquement (jamais persistée).
 * @returns {Proposition}
 */
function generateReply_(content, author = "Utilisateur", product = "Google", passedApiKey = "", passedReferenceSite = "") {
  const apiKey = (passedApiKey && passedApiKey.trim()) ? passedApiKey.trim() : getGeminiApiKey_();
  const siteActif = (typeof resoudreSiteReferenceActif_ === 'function')
    ? resoudreSiteReferenceActif_(passedReferenceSite)
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!apiKey) {
    return {
      ok: false,
      status: 'ERREUR',
      confidence: 'FAIBLE',
      lang: 'fr',
      text: "Clé API Gemini manquante. Veuillez la configurer via « 🛠️ Suivi PE > Ouvrir le panneau de contrôle »."
    };
  }

  const modelName = getGeminiModelName_();
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

  const authorName = (author && author.trim()) ? author.trim() : "Utilisateur";
  const sanitizedContent = sanitizePii_(content);

  const userTurn = `Produit concerné : ${product}
Prénom affiché de la personne : ${authorName}

Message publié sur le forum :
"""
${sanitizedContent}
"""`;

  const construirePayload = (maxTokens) => ({
    "systemInstruction": {
      "parts": [{ "text": buildSystemInstruction_(siteActif) }]
    },
    "contents": [{
      "role": "user",
      "parts": [{ "text": userTurn }]
    }],
    "tools": [{
      "googleSearch": {}
    }],
    "generationConfig": {
      // Une température basse produit des tournures quasi identiques d'une réponse à l'autre,
      // ce qui rend la série de messages reconnaissable comme automatisée.
      "temperature": 0.85,
      "topP": 0.95,
      // Budget large : sur un modèle qui raisonne avant de répondre, les jetons de
      // réflexion se déduisent de cette même enveloppe et amputaient le texte visible.
      "maxOutputTokens": maxTokens
    }
  });

  const construireOptions = (maxTokens) => ({
    "method": "post",
    "contentType": "application/json",
    // La clé transite par un en-tête et jamais par l'URL : les messages d'exception
    // d'Apps Script incluent l'URL appelée et finiraient dans les journaux et l'interface.
    "headers": { "x-goog-api-key": apiKey },
    "payload": JSON.stringify(construirePayload(maxTokens)),
    "muteHttpExceptions": true
  });

  try {
    let candidate = null;
    let rawText = '';
    let tronque = false;
    let maxTokens = CONFIG.MAX_OUTPUT_TOKENS;

    // Une réponse coupée en pleine phrase est inexploitable : on relance une fois
    // avec un budget doublé avant de renoncer.
    for (let tentative = 0; tentative < 2; tentative++) {
      const response = fetchWithRetry_(apiUrl, construireOptions(maxTokens));
      const json = JSON.parse(response.getContentText());

      if (json.error) {
        console.error("Erreur API Gemini : " + redactSecrets_(json.error.message));
        return {
          ok: false,
          status: 'ERREUR',
          confidence: 'FAIBLE',
          lang: 'fr',
          text: `Erreur API : ${redactSecrets_(json.error.message)}`
        };
      }

      candidate = (json.candidates && json.candidates.length > 0) ? json.candidates[0] : null;
      if (!candidate) break;

      // Un blocage de sécurité ou de récitation ne se corrige pas en relançant
      if (candidate.finishReason && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT'].indexOf(candidate.finishReason) !== -1) {
        console.warn("Génération interrompue par l'API : " + candidate.finishReason);
        return {
          ok: false,
          status: 'ERREUR',
          confidence: 'FAIBLE',
          lang: 'fr',
          text: "La génération a été interrompue par l'API (" + candidate.finishReason + "). Rédigez cette réponse manuellement."
        };
      }

      rawText = extraireTexteCandidat_(candidate);
      tronque = candidate.finishReason === 'MAX_TOKENS' || sembleTronque_(parseModelEnvelope_(rawText).body);

      if (!tronque) break;

      console.warn("Réponse tronquée (finishReason : " + candidate.finishReason + ", budget : " + maxTokens + "). Nouvelle tentative avec un budget doublé.");
      maxTokens *= 2;
    }

    if (candidate) {
      if (!rawText) {
        return {
          ok: false,
          status: 'ERREUR',
          confidence: 'FAIBLE',
          lang: 'fr',
          text: "Le modèle n'a renvoyé aucun texte exploitable."
        };
      }

      const envelope = parseModelEnvelope_(rawText);
      const validated = cleanAndValidateUrls_(envelope.body, candidate, siteActif);
      const humanized = humanizeBody_(validated);

      const lang = REPLY_SHELLS[envelope.lang]
        ? envelope.lang
        : detectLanguage_((content || "") + "\n" + humanized);

      const avecRessource = completerSourceSiteReference_(humanized, candidate, envelope.status, lang, siteActif);

      // Les consignes du prompt étant en français, l'intitulé de la ligne de récupération
      // peut être recopié tel quel dans une réponse d'une autre langue : on le réaligne.
      const localise = localiserLigneRecuperation_(avecRessource, lang);

      // Une procédure pas-à-pas dans l'interface, rédigée sans aucune source consultée,
      // provient nécessairement de la mémoire d'entraînement du modèle — donc d'un état
      // passé de l'interface. Les libellés de menus Google sont renommés ou supprimés
      // régulièrement : la réponse paraît sûre et envoie chercher un menu inexistant.
      const cheminNonSource = contientCheminInterface_(localise) && extraireUrlsGrounding_(candidate).length === 0;
      const confidence = (cheminNonSource || tronque) ? 'FAIBLE' : envelope.confidence;

      if (tronque) {
        console.warn("Réponse toujours tronquée après relance : signalée comme incomplète.");
      }

      return {
        ok: true,
        status: envelope.status,
        confidence: confidence,
        lang: lang,
        uiPathUnsourced: cheminNonSource,
        truncated: tronque,
        text: buildFormattedResponse_(lang, authorName, product, localise, envelope.status)
      };
    }

    return {
      ok: false,
      status: 'ERREUR',
      confidence: 'FAIBLE',
      lang: 'fr',
      text: "Aucune réponse n'a pu être générée."
    };

  } catch (e) {
    console.error("Exception lors de l'appel Gemini : " + redactSecrets_(e));
    return {
      ok: false,
      status: 'ERREUR',
      confidence: 'FAIBLE',
      lang: 'fr',
      text: "Erreur lors de la communication avec l'API Gemini."
    };
  }
}

/**
 * Récupère la liste des modèles Gemini disponibles pour la clé API actuelle
 * @returns {Array<string>} Liste des noms de modèles supportant generateContent
 */
function listGeminiModels_() {
  const apiKey = getGeminiApiKey_();
  if (!apiKey) {
    throw new Error("Veuillez d'abord configurer votre clé API dans le panneau de contrôle.");
  }

  const apiUrl = 'https://generativelanguage.googleapis.com/v1beta/models';

  const options = {
    "method": "get",
    "headers": { "x-goog-api-key": apiKey },
    "muteHttpExceptions": true
  };

  try {
    const response = fetchWithRetry_(apiUrl, options);
    const json = JSON.parse(response.getContentText());

    if (json.error) {
      throw new Error(redactSecrets_(json.error.message));
    }

    if (json.models) {
      // Filtrer les modèles qui supportent generateContent et extraire le nom court (sans "models/")
      return json.models
        .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes("generateContent"))
        .map(m => m.name.replace("models/", ""));
    }

    return [];
  } catch (e) {
    throw new Error("Impossible de lister les modèles : " + redactSecrets_(e));
  }
}

/**
 * Rédige une proposition de réponse à une relance de l'utilisateur.
 *
 * @param {Object} contexte
 * @param {string} contexte.question La question d'origine
 * @param {string} contexte.previousAnswer La réponse déjà publiée par le Product Expert
 * @param {string} contexte.followUp Le ou les messages postés depuis cette réponse
 * @param {string} contexte.author Prénom affiché de la personne
 * @param {string} contexte.product Produit Google concerné
 * @param {boolean} [contexte.peADejaRepondu] false si le Product Expert n'a pas encore écrit sur ce fil
 * @param {string} [contexte.apiKey] Clé API Gemini transmise dynamiquement (jamais persistée)
 * @param {string} [contexte.referenceSite] Site de ressources transmis par l'extension (jamais persisté)
 * @returns {PropositionRelance}
 */
function generateFollowUp_(contexte) {
  // Même règle que generateReply_ : la clé transmise par l'appelant sert à la requête
  // en cours et n'est jamais persistée. Sans cela, un Product Expert ayant configuré
  // sa clé uniquement dans l'extension voyait toutes ses relances échouer.
  const apiKey = (contexte.apiKey && String(contexte.apiKey).trim())
    ? String(contexte.apiKey).trim()
    : getGeminiApiKey_();
  const siteActif = (typeof resoudreSiteReferenceActif_ === 'function')
    ? resoudreSiteReferenceActif_(contexte.referenceSite)
    : ((typeof getSiteReference_ === 'function') ? getSiteReference_() : '');
  if (!apiKey) {
    return {
      ok: false, suite: 'ERREUR', confidence: 'FAIBLE', lang: 'fr', repeatsPrevious: false, truncated: false,
      text: "Clé API Gemini manquante. Configurez-la via « 🛠️ Suivi PE > Ouvrir le panneau de contrôle »."
    };
  }

  const followUp = sanitizePii_(String(contexte.followUp || '').trim());
  if (!followUp) {
    return {
      ok: false, suite: 'ERREUR', confidence: 'FAIBLE', lang: 'fr', repeatsPrevious: false, truncated: false,
      text: "Aucun message de relance n'a été transmis."
    };
  }

  const previousAnswer = String(contexte.previousAnswer || '').trim();
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${getGeminiModelName_()}:generateContent`;

  const userTurn = `Produit concerné : ${contexte.product || 'Google'}
Prénom affiché de la personne : ${contexte.author || 'Utilisateur'}

QUESTION D'ORIGINE :
"""
${sanitizePii_(String(contexte.question || '').trim()) || '(non disponible)'}
"""

${contexte.peADejaRepondu === false
      ? "RÉPONSE DÉJÀ PUBLIÉE PAR UN AUTRE BÉNÉVOLE — figure dans le fil ci-dessous ; n'en reproduis rien :"
      : "RÉPONSE DÉJÀ PUBLIÉE PAR LE PRODUCT EXPERT — à ne surtout pas reformuler :"}
"""
${previousAnswer || '(non disponible : appuie-toi sur le fil ci-dessous pour déduire ce qui a déjà été dit)'}
"""

MESSAGE DE RELANCE, auquel tu dois répondre :
"""
${followUp}
"""`;

  const construireOptions = (maxTokens) => ({
    "method": "post",
    "contentType": "application/json",
    "headers": { "x-goog-api-key": apiKey },
    "muteHttpExceptions": true,
    "payload": JSON.stringify({
      "systemInstruction": { "parts": [{ "text": buildFollowUpInstruction_(contexte.peADejaRepondu !== false, siteActif) }] },
      "contents": [{ "role": "user", "parts": [{ "text": userTurn }] }],
      "tools": [{ "googleSearch": {} }],
      "generationConfig": { "temperature": 0.85, "topP": 0.95, "maxOutputTokens": maxTokens }
    })
  });

  try {
    let candidate = null;
    let rawText = '';
    let tronque = false;
    let maxTokens = CONFIG.MAX_OUTPUT_TOKENS;

    for (let tentative = 0; tentative < 2; tentative++) {
      const response = fetchWithRetry_(apiUrl, construireOptions(maxTokens));
      const json = JSON.parse(response.getContentText());

      if (json.error) {
        console.error("Erreur API Gemini (relance) : " + redactSecrets_(json.error.message));
        return {
          ok: false, suite: 'ERREUR', confidence: 'FAIBLE', lang: 'fr', repeatsPrevious: false, truncated: false,
          text: `Erreur API : ${redactSecrets_(json.error.message)}`
        };
      }

      candidate = (json.candidates && json.candidates.length > 0) ? json.candidates[0] : null;
      if (!candidate) break;

      if (candidate.finishReason && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT'].indexOf(candidate.finishReason) !== -1) {
        return {
          ok: false, suite: 'ERREUR', confidence: 'FAIBLE', lang: 'fr', repeatsPrevious: false, truncated: false,
          text: "La génération a été interrompue par l'API (" + candidate.finishReason + "). Rédigez cette réponse manuellement."
        };
      }

      rawText = extraireTexteCandidat_(candidate);
      tronque = candidate.finishReason === 'MAX_TOKENS' || sembleTronque_(parseFollowUpEnvelope_(rawText).body);
      if (!tronque) break;

      maxTokens *= 2;
    }

    if (!candidate || !rawText) {
      return {
        ok: false, suite: 'ERREUR', confidence: 'FAIBLE', lang: 'fr', repeatsPrevious: false, truncated: tronque,
        text: "Le modèle n'a renvoyé aucun texte exploitable."
      };
    }

    const envelope = parseFollowUpEnvelope_(rawText);
    const validated = cleanAndValidateUrls_(envelope.body, candidate, siteActif);
    const humanized = humanizeBody_(validated);

    const lang = REPLY_SHELLS[envelope.lang] ? envelope.lang : detectLanguage_(followUp + "\n" + humanized);
    const avecRessource = completerSourceSiteReference_(humanized, candidate, envelope.suite, lang, siteActif);
    const localise = localiserLigneRecuperation_(avecRessource, lang);

    // Garde-fou anti-redite : si la proposition recouvre largement la réponse déjà publiée,
    // c'est qu'elle la reformule — exactement ce que la personne vient de dire inopérant.
    const recouvrement = previousAnswer ? 1 - tauxDeModification_(previousAnswer, localise) : 0;
    const redite = recouvrement >= CONFIG.MAX_FOLLOWUP_OVERLAP;

    if (redite) {
      console.warn("Proposition de relance recouvrant " + Math.round(recouvrement * 100) + " % de la réponse précédente.");
    }

    return {
      ok: true,
      suite: envelope.suite,
      confidence: (redite || tronque) ? 'FAIBLE' : envelope.confidence,
      lang: lang,
      repeatsPrevious: redite,
      overlap: Math.round(recouvrement * 100),
      truncated: tronque,
      text: envelope.suite === 'RIEN_A_AJOUTER' ? localise : buildFollowUpResponse_(lang, localise, envelope.suite)
    };

  } catch (e) {
    console.error("Exception lors de la génération de relance : " + redactSecrets_(e));
    return {
      ok: false, suite: 'ERREUR', confidence: 'FAIBLE', lang: 'fr', repeatsPrevious: false, truncated: false,
      text: "Erreur lors de la communication avec l'API Gemini."
    };
  }
}
