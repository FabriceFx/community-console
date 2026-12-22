// Le numéro de version permet de vérifier d'un coup d'œil que le rechargement de
// l'extension a bien pris effet — un content script obsolète reste sinon invisible.
console.log(
  "%c[PE Tracker] v" +
  ((chrome.runtime && chrome.runtime.getManifest) ? chrome.runtime.getManifest().version : '?') +
  " activé.",
  'color:#1a73e8;font-weight:bold'
);

// Longueur de question transmise à Gemini lorsque le sélecteur précis a fonctionné
const MAX_CONTENT = 10000;
// Plafond bien plus bas pour le repli générique sur les <p> de la page, très bruité
const MAX_FALLBACK_CONTENT = 2000;

/**
 * Enveloppe chrome.storage.local.get dans une Promise, avec repli sur l'ancien
 * stockage synchronisé pour les configurations antérieures à la v1.6.0.
 * @param {Array<string>} keys
 * @returns {Promise<Object>}
 */
function getStorage(keys) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(keys, (result) => {
        const local = result || {};
        // « false » et « » sont des réglages, pas des absences : les confondre rendait
        // sans effet la désactivation des raccourcis et l'effacement de la formule.
        if (Object.keys(local).some((k) => local[k] !== undefined)) {
          resolve(local);
          return;
        }
        chrome.storage.sync.get(keys, (legacy) => resolve(legacy || {}));
      });
    } catch (e) {
      resolve({});
    }
  });
}

/**
 * Enveloppe chrome.runtime.sendMessage dans une Promise.
 * @param {Object} message
 * @returns {Promise<Object>}
 */
function sendMessage(message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve(response);
        }
      });
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Vérifie si un élément du DOM est visible à l'écran.
 * @param {HTMLElement} el
 * @returns {boolean}
 */
function estVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

let alerteVersionAffichee = false;

/**
 * Compose le message d'un échec en y rattachant sa cause probable.
 *
 * Un backend resté en arrière refuse les requêtes pour des raisons qui n'ont aucun
 * sens vu du navigateur : la v1.13.0 a retiré le suivi Google Sheets, et l'ancien
 * code réclame encore l'URL du fil pour retrouver une ligne qui n'existe plus.
 * L'avertissement de version n'apparaissant qu'une fois par page, le message d'échec
 * doit porter l'explication à lui seul.
 *
 * Reçoit la réponse complète du service worker, et non la seule charge utile : un
 * échec de transport — WebApp introuvable, déploiement archivé, page de connexion —
 * n'a pas de `data`, et son explication vit dans `error`.
 *
 * @param {Object} reponse La réponse du service worker ({success, data, error})
 * @returns {string}
 */
function messageEchec_(reponse) {
  if (!reponse) return "aucune réponse de l'extension.";

  // Échec de transport : le service worker a déjà rédigé l'explication
  if (!reponse.success) return reponse.error || "réponse invalide de la WebApp.";

  const data = reponse.data;
  if (!data) return "réponse invalide de la WebApp.";

  const locale = (chrome.runtime && chrome.runtime.getManifest)
    ? chrome.runtime.getManifest().version : '';
  const desaccord = locale && data.backendVersion && data.backendVersion !== locale;

  const detail = data.message || 'erreur inconnue';
  if (!desaccord) return detail;

  return detail +
    "\n\n⚠️ Cause probable : le backend n'a pas été redéployé." +
    "\nExtension : v" + locale + "  —  Apps Script : v" + data.backendVersion + "." +
    "\n\nDans l'éditeur Apps Script : Déployer > Gérer les déploiements > ✏️ > " +
    "Version : Nouvelle version > Déployer. Recopier les fichiers ne suffit pas, " +
    "la WebApp sert la version de déploiement.";
}

/**
 * Compare la version du backend à celle de l'extension.
 *
 * Le projet Apps Script et l'extension se déploient séparément : recharger l'extension
 * ne met pas à jour la WebApp. Un backend resté en arrière renvoie d'anciens messages
 * et ignore les nouveaux champs, ce qui produit des symptômes sans rapport apparent
 * avec la cause. Mieux vaut le dire explicitement.
 *
 * @param {Object} data La réponse reçue du backend
 */
function verifierVersionBackend(data) {
  if (!data || !data.backendVersion || alerteVersionAffichee) return;

  const locale = (chrome.runtime && chrome.runtime.getManifest)
    ? chrome.runtime.getManifest().version : '';

  if (!locale || data.backendVersion === locale) return;

  alerteVersionAffichee = true;
  console.log(
    "%c[PE Tracker] Backend en v" + data.backendVersion + ", extension en v" + locale + ".",
    'color:#d93025;font-weight:bold'
  );
  alert(
    "⚠️ Backend non redéployé\n\n" +
    "Extension : v" + locale + "\n" +
    "Apps Script : v" + data.backendVersion + "\n\n" +
    "Le projet Apps Script et l'extension se mettent à jour séparément. Copiez les fichiers " +
    "du dossier gas/ dans votre projet, puis créez une NOUVELLE VERSION de déploiement " +
    "(Déployer > Gérer les déploiements > ✏️ > Version : Nouvelle version).\n\n" +
    "Sans cela, la WebApp continue de servir l'ancien code."
  );
}

// Dernier contenu connu de l'éditeur.
// Seul usage restant : servir de repère au traitement d'une relance, quand votre message
// doit être localisé dans le fil par recouvrement de mots. Rien n'en sort de la page.
let contenuEditeurMemorise = '';

/**
 * Lit le texte d'un élément d'édition, qu'il s'agisse d'un champ de formulaire
 * ou d'une zone `contenteditable`.
 * @param {HTMLElement} el
 * @returns {string}
 */
function lireTexteEditeur(el) {
  if (!el) return '';
  return String(el.value !== undefined ? el.value : (el.innerText || '')).trim();
}

/**
 * Mémorise en continu le contenu de la zone de réponse pendant la saisie.
 * Sert de repère pour situer votre message dans le fil lors d'une relance.
 */
document.addEventListener('input', (event) => {
  const el = event.target;
  if (!el || el.id === 'pe-tracker-btn') return;

  const estZoneEdition =
    el.tagName === 'TEXTAREA' ||
    el.isContentEditable ||
    (el.getAttribute && el.getAttribute('role') === 'textbox');

  if (!estZoneEdition) return;

  const texte = lireTexteEditeur(el);
  if (texte.length >= 40) {
    contenuEditeurMemorise = texte;
  }
}, true);

/**
 * Recherche le bouton "Répondre" / "Reply" dans le DOM de la Community Console.
 * @returns {HTMLElement|null}
 */
function trouverBoutonRepondre() {
  const registreSel = (typeof globalThis !== 'undefined' && globalThis.PE_SELECTEURS)
    ? globalThis.PE_SELECTEURS
    : null;
  const selectors = (registreSel && registreSel.SELECTEURS && registreSel.SELECTEURS.boutonRepondre)
    ? registreSel.SELECTEURS.boutonRepondre
    : [
      'button[aria-label*="Répondre"]',
      'button[aria-label*="Reply"]',
      '[role="button"][aria-label*="Répondre"]',
      '[role="button"][aria-label*="Reply"]',
      '.scTailwindThreadPostReplybutton',
      '.scTailwindThreadQuestionQuestioncardreply-button',
      '.scTailwindThreadPost_footerReplybutton',
      '[data-stats-id="reply-button"]',
      'button.reply-button',
      '.thread-reply-button',
      'a.reply-button'
    ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && estVisible(el) && (!registreSel || !registreSel.estActionPubliqueInterdite(el))) {
      return el;
    }
  }

  const candidateNodes = Array.from(document.querySelectorAll('button, [role="button"], a, div.button'));
  for (const el of candidateNodes) {
    if (el.id === 'pe-tracker-btn' || el.id === 'pe-draft-btn' || el.id === 'pe-templates-btn') continue;
    if (registreSel && registreSel.estActionPubliqueInterdite(el)) continue;
    const text = (el.innerText || el.textContent || '').trim().toLowerCase();
    const aria = ((el.getAttribute && el.getAttribute('aria-label')) || '').toLowerCase();
    if ((text.includes('répondre') || text.includes('reply') || aria.includes('répondre') || aria.includes('reply')) && estVisible(el)) {
      return el;
    }
  }

  return null;
}


/**
 * Recherche la commande « Ajouter un commentaire » qui suit un message donné.
 *
 * Dans la Community Console, « Répondre » ouvre une NOUVELLE réponse au fil : c'est la
 * commande de la première intervention. Une relance se commente, et la commande à
 * actionner est celle placée SOUS le message du demandeur — pas celle de la réponse
 * du Product Expert, qui se trouve plus haut dans le fil.
 *
 * @param {HTMLElement} [messageCible] Le message après lequel chercher la commande
 * @returns {HTMLElement|null}
 */
function trouverBoutonCommenter(messageCible) {
  const estCommande = (el) => {
    const texte = ((el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label') || ''))
      .trim().toLowerCase();
    return /ajouter un commentaire|add a comment|commenter\b|^comment$/.test(texte) && texte.length < 40;
  };

  const candidats = Array.from(document.querySelectorAll('button, [role="button"], a'))
    .filter((el) => estCommande(el) && estVisible(el));

  if (!candidats.length) return null;

  // La bonne commande est la première qui suit le message visé dans l'ordre du document
  if (messageCible && messageCible.compareDocumentPosition) {
    const SUIT = (typeof Node !== 'undefined' && Node.DOCUMENT_POSITION_FOLLOWING) ? Node.DOCUMENT_POSITION_FOLLOWING : 4;
    const apres = candidats.filter((c) => (messageCible.compareDocumentPosition(c) & SUIT) !== 0);
    if (apres.length) return apres[0];
  }

  // À défaut, la dernière commande de la page correspond à l'échange le plus récent
  return candidats[candidats.length - 1];
}

/**
 * Recherche l'élément d'édition de la réponse (Contenteditable ou Textarea).
 * @returns {HTMLElement|null}
 */
function trouverEditeurReponse() {
  const editables = Array.from(document.querySelectorAll('[contenteditable="true"], [role="textbox"], textarea'));
  for (const el of editables) {
    if (el.id === 'pe-tracker-btn') continue;
    if (estVisible(el)) {
      return el;
    }
  }

  const selectors = [
    '.scTailwindEditorEditorcontent [contenteditable="true"]',
    '.scTailwindEditorEditorcontent',
    '.editor-content [contenteditable="true"]',
    '.editor-content',
    'textarea'
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && estVisible(el)) return el;
  }

  const iframes = Array.from(document.querySelectorAll('iframe'));
  for (const iframe of iframes) {
    try {
      if (iframe.contentDocument && iframe.contentDocument.body) {
        const body = iframe.contentDocument.body;
        if (body.isContentEditable || body.getAttribute('contenteditable') === 'true') {
          return body;
        }
      }
    } catch (e) {
      // Ignorer iframes cross-domain
    }
  }

  return null;
}

/**
 * Attend l'apparition de l'éditeur de réponse après un clic.
 * @param {number} timeoutMs
 * @returns {Promise<HTMLElement|null>}
 */
function attendreEditeur(timeoutMs = 5000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const interval = setInterval(() => {
      const el = trouverEditeurReponse();
      if (el) {
        clearInterval(interval);
        resolve(el);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(interval);
        resolve(null);
      }
    }, 200);
  });
}

/**
 * Échappe le HTML pour une insertion sécurisée.
 * @param {string} str
 * @returns {string}
 */
function echapperHtml(str) {
  const div = document.createElement('div');
  div.innerText = str;
  return div.innerHTML;
}

/**
 * Ouvre la zone d'édition appropriée et y insère le texte généré.
 *
 * Deux commandes distinctes selon le contexte :
 *  - « Répondre » ouvre une NOUVELLE réponse au fil : c'est la première intervention ;
 *  - « Ajouter un commentaire » poursuit l'échange sous une réponse existante, ce qui
 *    est le geste attendu pour traiter une relance.
 *
 * @param {string} text Le texte de la réponse.
 * @param {string} [mode] 'reponse' (défaut) ou 'commentaire'
 * @param {HTMLElement} [messageCible] Message sous lequel commenter (le dernier du fil)
 * @returns {Promise<boolean>}
 */
async function injecterReponse(text, mode, messageCible) {
  if (!text) return false;

  const enCommentaire = mode === 'commentaire';

  try {
    // En mode commentaire, on ouvre systématiquement la zone visée : un éditeur déjà
    // présent serait celui d'une nouvelle réponse, au mauvais endroit du fil.
    let editorEl = enCommentaire ? null : trouverEditeurReponse();

    if (!editorEl) {
      const bouton = enCommentaire ? trouverBoutonCommenter(messageCible) : trouverBoutonRepondre();

      if (!bouton && enCommentaire) {
        console.warn("❌ Commande « Ajouter un commentaire » introuvable.");
        return false;
      }

      if (bouton) {
        const registreSel = (typeof globalThis !== 'undefined' && globalThis.PE_SELECTEURS) ? globalThis.PE_SELECTEURS : null;
        if (registreSel && typeof registreSel.cliquerOuvertureEditeurSeulement === 'function') {
          registreSel.cliquerOuvertureEditeurSeulement(bouton);
        } else {
          bouton.click();
        }
        editorEl = await attendreEditeur(5000);
      }
    }

    if (!editorEl) {
      console.warn("❌ Éditeur de réponse introuvable.");
      return false;
    }

    console.log("✅ Éditeur de réponse localisé :", editorEl);
    editorEl.focus();

    let success = false;

    if (editorEl.isContentEditable || editorEl.getAttribute('contenteditable') === 'true' || editorEl.tagName === 'DIV') {
      const htmlRiche = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.convertirBrouillonEnHtmlRiche)
        ? globalThis.PE_MODELES.convertirBrouillonEnHtmlRiche(text)
        : text.split('\n').map(line => line.trim() ? `<p>${echapperHtml(line)}</p>` : '<br>').join('');

      try {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editorEl);
        selection.removeAllRanges();
        selection.addRange(range);

        success = document.execCommand('insertHTML', false, htmlRiche);
      } catch (cmdErr) {
        console.log("[PE Tracker] execCommand insertHTML indisponible, repli DOM riche.", cmdErr);
      }

      if (!success || !lireTexteEditeur(editorEl)) {
        remplirDomContentEditable(editorEl, text);
      }

      editorEl.dispatchEvent(new Event('input', { bubbles: true }));
      editorEl.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (editorEl.tagName === 'TEXTAREA' || editorEl.tagName === 'INPUT') {
      const nettoyeur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.nettoyerMarkdownPourTexteBrut)
        ? globalThis.PE_MODELES.nettoyerMarkdownPourTexteBrut
        : (s) => s;
      editorEl.value = nettoyeur(text);
      editorEl.dispatchEvent(new Event('input', { bubbles: true }));
      editorEl.dispatchEvent(new Event('change', { bubbles: true }));
    }

    editorEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;

  } catch (e) {
    console.error("Erreur lors de l'injection dans la zone de réponse :", e);
    return false;
  }
}

/**
 * Extrait les informations du thread depuis le DOM : titre, auteur, produit, question.
 * `corps` est la question seule ; `content` y ajoute les détails techniques. Les distinguer
 * permet de voir qu'un corps manque, ce que les détails masquaient.
 * @returns {{title: string, author: string, product: string, corps: string, content: string}}
 */
function extraireInfosThread() {
  let title = "Titre inconnu";
  let author = "Auteur inconnu";
  let product = "Inconnu";
  let content = "";
  let corps = "";

  try {
    const titleEl = document.querySelector('.scTailwindThreadQuestionQuestioncardtitle, h1');
    title = titleEl ? titleEl.innerText.trim() : document.title;

    const authorEl = document.querySelector('.scTailwindThreadPost_headerUserinfoname, .user-name, [data-stats-id="user-name"]');
    if (authorEl) {
      author = authorEl.innerText.trim();
    } else {
      const authorNode = document.evaluate('//*[contains(text(), "Auteur d\'origine")]/preceding-sibling::* | //*[contains(text(), "Auteur d\'origine")]/..', document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
      if (authorNode && authorNode.innerText) author = authorNode.innerText.replace("Auteur d'origine", "").trim();
    }

    const productEl = document.querySelector('.scTailwindThreadQuestionForumtitleroot, a[href^="/s/community/forum/"]');
    if (productEl) product = productEl.innerText.trim();

    // Un bloc présent mais encore vide ne doit pas empêcher d'essayer les paragraphes
    const contentEl = document.querySelector('.scTailwindThreadPostcontentroot, .message-content, .thread-message-content');
    content = contentEl ? (contentEl.innerText || '').trim() : '';
    if (!content) {
      const contentEls = document.querySelectorAll('p');
      if (contentEls && contentEls.length > 0) {
        content = Array.from(contentEls).map(el => el.innerText.trim()).filter(t => t).join('\n\n').substring(0, MAX_FALLBACK_CONTENT);
      }
    }

    corps = content;

    const detailsEl = document.querySelector('.scTailwindThreadQuestionQuestiondetailsdetails');
    if (detailsEl) {
      content += "\n\nDétails techniques : " + detailsEl.innerText.trim();
    } else {
      const detailsNode = document.evaluate('//*[text()="Détails"]/following-sibling::*', document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
      if (detailsNode) content += "\n\nDétails techniques : " + detailsNode.innerText.trim();
    }
  } catch (e) {
    console.error("Erreur lors de l'extraction des données DOM :", e);
  }

  return { title: title, author: author, product: product, corps: corps, content: content.substring(0, MAX_CONTENT) };
}

/**
 * Retire d'un corps de question les lignes qui ne font que répéter le titre : la carte les
 * contient toutes deux, et un titre seul passait alors pour une question lue.
 * @param {string} corps
 * @param {string} titre
 * @returns {string}
 */
function retirerTitreDuCorps(corps, titre) {
  const normaliser = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const reference = normaliser(titre);
  return String(corps || '').split('\n').filter((l) => !reference || normaliser(l) !== reference).join('\n').trim();
}

/**
 * Lit le fil en laissant à la Console le temps d'afficher la question (3 s au plus).
 * Le titre arrive souvent avant le corps : un clic rapide ne lisait que l'objet.
 * @returns {Promise<Object>} Le contexte, dont `corps` reste vide si rien n'a pu être lu
 */
function attendreContexteBrouillon() {
  return new Promise((resolve) => {
    const premier = extraireContexteBrouillon();
    if (premier.corps) {
      resolve(premier);
      return;
    }
    let essais = 0;
    const minuteur = setInterval(() => {
      const contexte = extraireContexteBrouillon();
      essais++;
      if (contexte.corps || essais >= 10) {
        clearInterval(minuteur);
        resolve(contexte);
      }
    }, 300);
  });
}

/**
 * Demande s'il faut générer malgré un corps illisible, plutôt que de le faire en silence.
 * @returns {boolean}
 */
function accepterTitreSeul() {
  return confirm(libelleUi('confirmTitleOnly', "Le texte de la question n'a pas pu être lu sur cette page.\n\nGénérer quand même un brouillon à partir du seul titre ?"));
}

/**
 * Retrouve l'auteur d'un bloc de message en remontant dans ses ancêtres.
 *
 * On s'arrête dès qu'un ancêtre contient PLUSIEURS noms d'utilisateur : cela signifie
 * qu'on a dépassé le message et atteint le conteneur du fil entier. Sans cette garde,
 * tous les messages se verraient attribuer le nom du premier intervenant.
 *
 * @param {HTMLElement} contenu Le nœud de contenu du message
 * @returns {string} Le nom de l'auteur, ou '' s'il est introuvable
 */
function auteurDuBloc(contenu) {
  const SELECTEUR_NOM = '.scTailwindThreadPost_headerUserinfoname, [data-stats-id="user-name"], .user-name, .scTailwindUserUsername';

  let el = contenu;
  let dernierNom = '';

  for (let niveau = 0; niveau < 8 && el; niveau++) {
    const noms = el.querySelectorAll ? Array.from(el.querySelectorAll(SELECTEUR_NOM)) : [];

    if (noms.length === 1) {
      dernierNom = (noms[0].innerText || '').trim();
    } else if (noms.length > 1) {
      // Conteneur englobant plusieurs messages : on ne monte pas plus haut
      break;
    }

    el = el.parentElement;
  }

  return dernierNom;
}

// Marqueurs d'interface à retirer du corps d'un message : badges, horodatages, actions.
const LIGNES_PARASITES = [
  // Badges d'auteur
  /^expert produit/i,
  /^product expert/i,
  /^auteur d[e'’ ]origine$/i,
  /^original poster$/i,
  // Horodatages
  /^il y a .{1,20}$/i,
  /^\d+\s*(min|h|j|mois|an)s?$/i,
  /^\d+\s*(minute|hour|day|month|year)s?$/i,
  // Actions proposées sous chaque message
  /^recommander$/i,
  /^recommend$/i,
  /^ajouter un commentaire$/i,
  /^add a comment$/i,
  /^répondre( au post d[e'’ ]origine)?$/i,
  /^reply( to original post)?$/i,
  // Motifs fermés par « $ » : ouverts, ils effaçaient des questions entières, comme
  // « Locked out of my account… » ou « J'ai la même question que… ».
  /^j[e'’ ]ai la même question\s*(\(\d+\))?$/i,
  /^i have the same question\s*(\(\d+\))?$/i,
  /^se désabonner$/i,
  /^s[e'’ ]abonner$/i,
  /^(un)?subscribe$/i,
  // Compteurs et états affichés dans la carte de question
  /^\d+\s*(vue|view)s?(\s.{0,20})?$/i,
  /^\d+\s*(recommandation|recommendation|réponse|reponse|answer|reply|replies)s?(\s.{0,20})?$/i,
  /^verrouillée?(\s+partiellement)?$/i,
  /^(partially\s+)?locked(\s+partially)?$/i,
  /^cette question est partiellement verrouillée/i,
  /^this question is partially locked/i,
  // Avertissement de bas de carte
  /^il se peut que les contenus de la communauté/i,
  /^community content may not be verified/i,
  /^en savoir plus$/i,
  /^learn more$/i,
  /^détails$/i,
  /^details$/i,
  // Niveaux d'expertise apparaissant entre parenthèses à côté du nom
  /^\(expert produit[^)]*\)$/i,
  /^\(product expert[^)]*\)$/i
];

// Cartes qui ne sont pas des messages : notifications système comportant elles aussi
// un lien vers un profil, ce qui les fait passer pour des réponses.
// Note : \b est fondé sur l'alphabet ASCII en JavaScript. Après « recommandé », le « é »
// n'étant pas un caractère de mot, aucune limite de mot n'existe à cet endroit et un
// motif terminé par \b n'y correspond jamais. Les mots accentués sont donc laissés nus.
const CARTES_NON_MESSAGES = [
  /^.{0,90}\ba recommandé/i,
  /^.{0,90}\brecommended this\b/i,
  /^.{0,90}\ba marqué.{0,40}réponse/i,
  /^.{0,90}\bmarked this as\b/i,
  /^.{0,90}\ba épinglé/i,
  /^.{0,90}\bpinned this\b/i
];

/**
 * Nettoie un nom d'auteur extrait du lien de profil.
 *
 * Les badges (« Auteur d'origine », niveau d'expertise) sont imbriqués dans le lien :
 * leur texte remonte avec le nom et donnait des libellés du type
 * « Ornella PASSAAuteur d'origine ».
 *
 * @param {string} brut Le texte du lien de profil
 * @returns {string} Le nom seul
 */
function nettoyerNomAuteur(brut) {
  const lignes = String(brut || '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !LIGNES_PARASITES.some((r) => r.test(l)));

  return lignes.length ? lignes[0] : '';
}

// Mentions signalant qu'un fil est verrouillé, totalement ou en partie
const MARQUEURS_VERROU = /verrouill[ée]|partially locked|this question is locked/i;

/**
 * Détecte l'état de verrouillage du fil.
 *
 * Un fil partiellement verrouillé n'accepte que les réponses des Product Experts et
 * de l'auteur d'origine : c'est une information utile au suivi, et elle explique
 * pourquoi personne d'autre n'intervient.
 *
 * @returns {boolean}
 */
function filVerrouille() {
  const texte = (document.body && document.body.innerText) ? document.body.innerText : '';
  return MARQUEURS_VERROU.test(texte);
}

/**
 * Nettoie le texte d'une carte de message des éléments d'interface qui l'entourent.
 * @param {string} texte Le texte brut de la carte
 * @param {string} auteur Le nom de l'auteur, à retirer de l'en-tête
 * @returns {string}
 */
function nettoyerCorpsMessage(texte, auteur) {
  // Cette interface emploie des espaces insécables : sans normalisation, les motifs
  // écrits avec une espace ordinaire ne reconnaissent pas « 2<nbsp>vues ».
  return String(texte || '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (auteur && l === auteur) return false;
      return !LIGNES_PARASITES.some((r) => r.test(l));
    })
    .join('\n')
    .trim();
}

/**
 * Repère les cartes de réponse à partir des liens vers les profils utilisateurs.
 *
 * Cette voie ne dépend d'aucun nom de classe : elle s'appuie sur la structure même
 * de la page — chaque réponse porte un lien vers le profil de son auteur. Les classes
 * `scTailwind*` sont générées et peuvent changer sans préavis.
 *
 * @returns {Array<{author: string, text: string, isOriginalPoster: boolean}>}
 */
function cartesParLienProfil() {
  const SELECTEUR_PROFIL = 'a[href*="/community/user/"], a[href*="/profile/"], a[href*="/user/"]';
  const liens = Array.from(document.querySelectorAll(SELECTEUR_PROFIL));
  const cartes = [];
  const dejaVues = [];

  liens.forEach((lien) => {
    const auteur = nettoyerNomAuteur(lien.innerText);
    if (!auteur || auteur.length > 60) return;

    let el = lien.parentElement;
    let carte = null;

    for (let niveau = 0; niveau < 8 && el; niveau++) {
      // Un ancêtre contenant plusieurs liens de profil englobe plusieurs réponses :
      // on ne monte pas plus haut sous peine de fusionner les messages.
      // Seuls comptent les liens portant un nom : l'avatar mène au même profil sans texte,
      // et le compter faisait perdre la carte entière — donc le corps de la question.
      if (Array.from(el.querySelectorAll(SELECTEUR_PROFIL)).filter((l) => nettoyerNomAuteur(l.innerText)).length > 1) break;
      if ((el.innerText || '').trim().length > 60) carte = el;
      el = el.parentElement;
    }

    if (!carte || dejaVues.indexOf(carte) !== -1) return;
    dejaVues.push(carte);

    const brut = (carte.innerText || '').trim();
    const corps = nettoyerCorpsMessage(brut, auteur);
    if (corps.length < 10) return;

    // Écarter les notifications système : elles portent un lien de profil sans
    // constituer un message du fil.
    if (CARTES_NON_MESSAGES.some((r) => r.test(corps))) return;

    cartes.push({
      author: auteur,
      text: corps,
      // Référence conservée pour retrouver les commandes propres à cette carte
      element: carte,
      // Badge posé par le forum sur les messages de la personne ayant posé la question
      isOriginalPoster: /auteur d[e\u0027\u2019 ]origine|original poster/i.test(brut)
    });
  });

  return cartes;
}

/**
 * Extrait le fil structuré : chaque message avec son auteur, dans l'ordre d'affichage.
 *
 * Deux voies, la plus robuste d'abord : la structure de la page (liens de profil),
 * puis les noms de classes connus en secours.
 *
 * @returns {Array<{author: string, text: string, isOriginalPoster: boolean}>}
 */
function extraireFilStructure() {
  const parStructure = cartesParLienProfil();
  if (parStructure.length) return parStructure;

  const selecteurs = [
    '.scTailwindThreadPostcontentroot',
    '.scTailwindThreadMessageroot',
    '.thread-message-content',
    '.message-content'
  ];

  for (const sel of selecteurs) {
    const noeuds = Array.from(document.querySelectorAll(sel));
    if (!noeuds.length) continue;

    const messages = noeuds
      .map((n) => ({
        author: auteurDuBloc(n),
        text: (n.innerText || '').trim(),
        element: n,
        isOriginalPoster: false
      }))
      .filter((m) => m.text.length > 10);

    if (messages.length) return messages;
  }

  return [];
}

/**
 * Détermine l'auteur de la question à partir du badge « Auteur d'origine ».
 *
 * Bien plus fiable que de supposer qu'il s'agit du premier message : sous
 * « Toutes les réponses », le premier message est celui du Product Expert,
 * la question figurant dans un encart séparé au-dessus.
 *
 * @param {Array} messages Le fil structuré
 * @returns {string} Le nom du demandeur, ou '' s'il n'est pas identifiable
 */
function trouverDemandeur(messages) {
  const marque = (messages || []).filter((m) => m.isOriginalPoster);
  if (marque.length) return marque[0].author;
  return '';
}

/**
 * Diagnostic à exécuter dans la console du navigateur pour vérifier l'extraction.
 * Affiche ce qui a été reconnu, afin d'ajuster les sélecteurs si l'interface évolue.
 */
let diagnosticAffiche = false;
let tentativesDiagnostic = 0;

// La Community Console rend son contenu après coup : les premières inspections du DOM
// tombent régulièrement à vide. Le constat n'est donc établi qu'après plusieurs essais.
const MAX_TENTATIVES_DIAGNOSTIC = 12;

// Passe à true dès que le fil a été lu, ou que le quota d'essais est épuisé.
// Évite de relancer une extraction coûteuse à chaque mutation du DOM.
let analyseTerminee = false;

/**
 * Affiche une fois par page le résultat de la lecture du fil.
 *
 * Un content script s'exécute dans un monde isolé : une fonction exposée sur `window`
 * n'est pas appelable depuis la console, qui vise par défaut le contexte de la page.
 * Le diagnostic doit donc s'afficher de lui-même.
 */
function diagnostiquerUneFois() {
  if (diagnosticAffiche) return;
  diagnosticAffiche = true;

  const messages = extraireFilStructure();

  if (!messages.length) {
    tentativesDiagnostic++;

    // Tant que le quota d'essais n'est pas épuisé, l'absence de contenu signifie
    // simplement que la page n'a pas fini de se construire : rien à signaler.
    // Le drapeau doit être RENDU à false, sinon la garde de tête coupe court à tous
    // les appels suivants : le compteur restait bloqué à 1, les onze autres essais
    // n'avaient jamais lieu, aucun diagnostic ne s'affichait, et `analyseTerminee`
    // ne passant jamais à true, le fil était réanalysé à chaque mutation du DOM.
    if (tentativesDiagnostic < MAX_TENTATIVES_DIAGNOSTIC) {
      diagnosticAffiche = false;
      return;
    }

    analyseTerminee = true;
    // console.log et non console.warn : un avertissement émis par un content script est
    // consigné comme une erreur dans la page des extensions, ce qui alarme sans raison.
    console.log(
      "%c[PE Tracker] Aucun message lu après " + MAX_TENTATIVES_DIAGNOSTIC + " tentatives. " +
      "Liens de profil trouvés : " + document.querySelectorAll('a[href*="/user/"], a[href*="/community/user/"], a[href*="/profile/"]').length +
      " — si ce nombre est nul, les sélecteurs doivent être adaptés à cette interface.",
      'color:#5f6368'
    );
    return;
  }

  analyseTerminee = true;

  const demandeur = trouverDemandeur(messages);
  console.log(
    "%c[PE Tracker] " + messages.length + " message(s) lu(s) — demandeur : " +
    (demandeur || 'non identifié') + (filVerrouille() ? ' — fil verrouillé' : ''),
    'color:#0f9d58'
  );
  messages.forEach((m, i) => {
    console.log(
      "  " + (i + 1) + ". " + (m.author || '(auteur inconnu)') +
      (m.isOriginalPoster ? ' [auteur d\'origine]' : '') +
      ' — ' + m.text.slice(0, 60).replace(/\n/g, ' ') + '…'
    );
  });

  // Expliciter la décision d'affichage du bouton de relance : sans cela, un bouton
  // absent ou présent à tort ne peut être diagnostiqué que par tâtonnement.
  getStorage(['peDisplayName']).then((config) => {
    const nom = config.peDisplayName || '';

    if (!nom) {
      console.log("%c[PE Tracker] Nom d'affichage non renseigné : vos messages ne peuvent pas être distingués. À saisir dans les options de l'extension.", 'color:#f29900');
      return;
    }

    const miens = messages.filter((m) => memeAuteur(m.author, nom));
    const posterieurs = isolerRelanceStructuree(messages, nom, '').messages;
    const affiche = doitAfficherRelance(messages, nom);

    let raison;
    if (!miens.length) raison = "vous n'êtes pas encore intervenu sur ce fil";
    else if (!posterieurs.length) raison = 'votre message est le dernier du fil';
    else raison = posterieurs.length + ' message(s) posté(s) depuis votre réponse';

    console.log(
      "%c[PE Tracker] Nom configuré : « " + nom + " » — " + miens.length + " message(s) à vous — " +
      "bouton de relance " + (affiche ? 'affiché' : 'masqué') + " (" + raison + ")",
      affiche ? 'color:#f29900' : 'color:#5f6368'
    );
  });
}

window.__peTrackerDiagnostic = function () {
  const messages = extraireFilStructure();
  console.log('%c=== Diagnostic PE Tracker ===', 'font-weight:bold');
  console.log('Messages détectés :', messages.length);
  messages.forEach((m, i) => {
    console.log(
      (i + 1) + '. ' + (m.author || '(auteur inconnu)') +
      (m.isOriginalPoster ? '  [AUTEUR D\'ORIGINE]' : '') +
      ' — ' + m.text.slice(0, 70).replace(/\n/g, ' ') + '…'
    );
  });
  console.log('Demandeur identifié :', trouverDemandeur(messages) || '(aucun)');
  console.log('Fil verrouillé :', filVerrouille() ? 'oui' : 'non');
  return messages;
};

/**
 * Conserve la compatibilité avec les appels ne nécessitant que les textes.
 * @returns {Array<string>}
 */
function extraireMessagesDuFil() {
  return extraireFilStructure().map((m) => m.text);
}

/**
 * Compare deux noms d'affichage de façon tolérante (casse, accents, espaces).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function memeAuteur(a, b) {
  const normaliser = (v) => String(v || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');

  const x = normaliser(a);
  const y = normaliser(b);
  return !!x && !!y && (x === y || x.indexOf(y) !== -1 || y.indexOf(x) !== -1);
}

/**
 * Isole les messages postés APRÈS le dernier message du Product Expert.
 *
 * Trois stratégies, de la plus fiable à la plus dégradée :
 *  1. par nom d'affichage du PE — le seul repère stable d'une session à l'autre ;
 *  2. par recouvrement de mots avec sa réponse, si elle est encore en mémoire ;
 *  3. dernier message du fil, en signalant l'incertitude.
 *
 * @param {Array<{author: string, text: string}>} messages Le fil structuré
 * @param {string} nomPe Nom d'affichage du Product Expert sur le forum
 * @param {string} reponsePe Sa réponse publiée, si elle est connue
 * @returns {{messages: Array, methode: string, fiable: boolean}}
 */
function isolerRelanceStructuree(messages, nomPe, reponsePe) {
  if (!messages || !messages.length) {
    return { messages: [], methode: 'aucun message', fiable: false };
  }

  // 1. Repérage par nom d'affichage
  if (nomPe) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (memeAuteur(messages[i].author, nomPe)) {
        return {
          messages: messages.slice(i + 1),
          methode: 'nom du Product Expert',
          fiable: true,
          // Le message du Product Expert lui-même : c'est ce que la personne a lu,
          // et donc la référence pour ne pas le reformuler.
          messagePe: messages[i]
        };
      }
    }
  }

  // 2. Repérage par recouvrement avec la réponse publiée
  const normaliser = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const reference = normaliser(reponsePe);

  if (reference) {
    const motsRef = reference.split(' ').filter((m) => m.length > 4);
    if (motsRef.length) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const courant = normaliser(messages[i].text);
        const communs = motsRef.filter((m) => courant.indexOf(m) !== -1).length;
        if (communs / motsRef.length >= 0.5) {
          return {
            messages: messages.slice(i + 1),
            methode: 'contenu de votre réponse',
            fiable: true,
            messagePe: messages[i]
          };
        }
      }
    }
  }

  // 3. Repli : le dernier message, sans certitude sur son auteur
  return { messages: messages.slice(-1), methode: 'dernier message du fil', fiable: false, messagePe: null };
}

/**
 * Met en forme les messages de relance en indiquant qui parle.
 *
 * L'attribution est indispensable : un fil peut contenir la réponse d'un autre Product
 * Expert en plus de celle du demandeur, et les deux n'appellent pas le même traitement.
 *
 * @param {Array<{author: string, text: string}>} messages
 * @param {string} demandeur Nom de l'auteur de la question d'origine
 * @returns {string}
 */
function formaterRelance(messages, demandeur) {
  return messages.map((m) => {
    const auteur = m.author || 'Intervenant inconnu';
    const role = (demandeur && memeAuteur(auteur, demandeur))
      ? ' (auteur de la question)'
      : (m.author ? ' (autre intervenant)' : '');
    return auteur + role + ' :\n' + m.text;
  }).join('\n\n---\n\n');
}

/**
 * Affiche le bouton de traitement d'une relance.
 * Présent dès qu'un fil compte plusieurs messages : le Product Expert décide lui-même
 * si la situation s'y prête, plutôt que de laisser une heuristique trancher à sa place.
 */
function afficherBoutonRelance() {
  if (document.getElementById('pe-followup-btn') || boutonRelanceEnCours) return;

  const messages = extraireFilStructure();
  if (messages.length < 2) return;

  // La décision dépend du nom d'affichage, lu de façon asynchrone : un drapeau évite
  // que l'observateur du DOM ne déclenche deux créations pendant cette attente.
  boutonRelanceEnCours = true;

  getStorage(['peDisplayName']).then((config) => {
    if (!doitAfficherRelance(messages, config.peDisplayName)) {
      boutonRelanceEnCours = false;
      return;
    }
    const premiere = !!config.peDisplayName &&
      !messages.some((m) => memeAuteur(m.author, config.peDisplayName));
    creerBoutonRelance(premiere);
    boutonRelanceEnCours = false;
  });
}

let boutonRelanceEnCours = false;

/**
 * Détermine s'il y a réellement une relance à traiter sur ce fil.
 *
 * Trois situations ne le justifient pas : une question sans aucune réponse, un fil où
 * le Product Expert n'est pas encore intervenu, et un fil où sa réponse est le dernier
 * message. Afficher le bouton dans ces cas n'apporte rien et brouille la lecture.
 *
 * @param {Array} messages Le fil structuré
 * @param {string} nomPe Nom d'affichage du Product Expert
 * @returns {boolean}
 */
function doitAfficherRelance(messages, nomPe) {
  // Une seule carte : la question, sans échange
  if (!messages || messages.length < 2) return false;

  // Sans nom d'affichage, l'appartenance des messages est indéterminable :
  // le bouton reste proposé, et le clic explique ce qui manque.
  if (!nomPe) return true;

  const estIntervenu = messages.some((m) => memeAuteur(m.author, nomPe));

  // Fil auquel un autre bénévole a répondu sans que le Product Expert soit intervenu :
  // il peut légitimement compléter, à condition de ne rien répéter. Une réponse
  // initiale générée à l'aveugle reproduirait justement le message du collègue.
  if (!estIntervenu) return messages.length >= 2;

  return isolerRelanceStructuree(messages, nomPe, '').messages.length > 0;
}

/**
 * Crée et pose le bouton de traitement d'une relance.
 */
function creerBoutonRelance(premiereIntervention) {
  if (document.getElementById('pe-followup-btn')) return;

  const btn = document.createElement('button');
  btn.id = 'pe-followup-btn';
  btn.innerHTML = premiereIntervention ? '💬 Compléter le fil' : '💬 Répondre à la relance';
  btn.title = premiereIntervention
    ? "Intervenir sur ce fil sans répéter la réponse déjà publiée par un autre bénévole"
    : "Générer une réponse au dernier message, sans répéter ce qui a déjà été dit";
  const libelleInitial = btn.innerHTML;

  btn.addEventListener('click', async () => {
    if (signalerPagePerimee()) return;
    const config = await getStorage(['webappUrl', 'sharedSecret', 'peDisplayName', 'geminiApiKey', 'referenceSite']);
    if (!config.webappUrl || !config.sharedSecret) {
      alert("Configurez d'abord l'URL de la WebApp et le secret partagé dans les options de l'extension.");
      return;
    }

    const messages = extraireFilStructure();
    if (!messages.length) {
      alert("Aucune réponse n'a pu être lue dans ce fil.\n\nOuvrez la console du navigateur (F12) et exécutez __peTrackerDiagnostic() pour voir ce qui est détecté.");
      return;
    }

    if (!config.peDisplayName) {
      alert("Votre nom d'affichage sur le forum n'est pas renseigné.\n\nSans lui, votre propre message ne peut pas être identifié de façon fiable dans le fil. Ajoutez-le dans les options de l'extension (par exemple « Fabrice_Fx »).");
    }

    const isolation = isolerRelanceStructuree(
      messages,
      config.peDisplayName,
      contenuEditeurMemorise
    );

    if (!isolation.messages.length) {
      alert("Aucun message postérieur à votre réponse n'a été trouvé dans ce fil.");
      return;
    }

    if (!isolation.fiable) {
      const suite = confirm(
        "⚠️ Votre message n'a pas pu être localisé dans le fil.\n\n" +
        "Seul le dernier message a été retenu comme relance : s'il provient d'un autre Product Expert, " +
        "la réponse générée portera à côté.\n\n" +
        "Continuer quand même ?"
      );
      if (!suite) return;
    }

    // Le badge « Auteur d'origine » désigne le demandeur ; à défaut, le premier message
    const demandeur = trouverDemandeur(messages) || (messages[0] ? messages[0].author : '');
    const relance = formaterRelance(isolation.messages, demandeur);
    console.log("💬 Relance isolée par « " + isolation.methode + " » — " + isolation.messages.length + " message(s).");

    btn.disabled = true;
    btn.innerHTML = '⏳ Analyse de la relance...';
    const filDemande = idFilAffiche();

    try {
      const response = await sendMessage({
        action: 'sendToWebapp',
        webappUrl: config.webappUrl,
        payload: {
          action: 'followUp',
          followUpText: relance.substring(0, MAX_CONTENT),
          peADejaRepondu: !premiereIntervention,
          // Le backend ne conserve rien : tout le contexte du fil part avec la demande.
          // La question d'origine est le premier message, votre réponse celle repérée
          // par isolerRelanceStructuree. C'est la source la plus fiable qui soit — elle
          // reflète le fil tel qu'il est, y compris les messages écrits hors de l'outil.
          question: messages[0] ? messages[0].text.substring(0, MAX_CONTENT) : '',
          previousAnswerFromThread: isolation.messagePe ? isolation.messagePe.text.substring(0, MAX_CONTENT) : '',
          author: demandeur || '',
          product: extraireInfosThread().product,
          apiKey: config.geminiApiKey || '',
          referenceSite: config.referenceSite || '',
          secret: config.sharedSecret
        }
      });

      const data = (response && response.success) ? response.data : null;
      verifierVersionBackend(data);

      if (!data || data.status !== 'success') {
        alert("Échec de l'analyse de la relance.\n\n" + messageEchec_(response));
        btn.innerHTML = libelleInitial;
        btn.disabled = false;
        return;
      }

      if (idFilAffiche() !== filDemande) {
        alert("Vous avez changé de fil pendant l'analyse.\n\nLa proposition n'a pas été insérée : elle répond à la relance du fil précédent.");
        return;
      }

      if (data.suite === 'RESOLU') {
        alert("✅ Relance classée « résolue »\n\nLa personne confirme que c'est réglé. La proposition est un simple accusé de réception.");
      }
      if (data.repeatsPrevious) {
        alert("⚠️ Redite détectée\n\nLa proposition reprend " + data.overlap + " % de votre réponse précédente. La personne vient justement d'indiquer que cela n'a pas fonctionné : réécrivez ce texte plutôt que de le publier.");
      }
      if (!data.hadPreviousAnswer) {
        // Sans référence, le garde-fou anti-redite ne peut pas fonctionner : l'avertissement
        // est le seul filet restant. Renseigner votre nom d'affichage le rend très rare.
        alert("ℹ️ Votre réponse précédente n'a pas pu être localisée dans le fil\n\nLa proposition a donc été rédigée sans savoir ce que vous aviez déjà écrit, et le contrôle anti-redite n'a pas pu s'appliquer. Relisez-la attentivement.");
      }
      if (data.truncated) {
        alert("❌ Réponse incomplète : ne publiez pas ce texte tel quel.");
      }

      if (data.nothingToAdd) {
        alert("ℹ️ Rien à ajouter\n\nLa réponse déjà publiée traite correctement la demande. Aucun texte n'a été inséré : un message redondant encombrerait le fil.\n\nConstat de l'analyse :\n" + (data.summary || ''));
        btn.innerHTML = 'ℹ️ Rien à ajouter';
        setTimeout(() => { btn.innerHTML = libelleInitial; btn.disabled = false; }, 4000);
        return;
      }

      const texte = data.summary || '';
      if (texte && !data.truncated) {
        // On commente sous le dernier message du fil, c'est-à-dire celui du demandeur
        const dernier = isolation.messages[isolation.messages.length - 1];
        const place = await injecterReponse(texte, 'commentaire', dernier ? dernier.element : null);
        if (!place) {
          try { await navigator.clipboard.writeText(texte); } catch (e) { /* presse-papier indisponible */ }
        }
        btn.innerHTML = place ? '✅ Réponse placée' : '✅ Réponse copiée 📋';
      } else if (texte) {
        try { await navigator.clipboard.writeText(texte); } catch (e) { /* presse-papier indisponible */ }
        btn.innerHTML = '❌ Incomplète (copiée)';
      }
    } catch (e) {
      console.error("Erreur lors du traitement de la relance :", e);
      btn.innerHTML = '❌ Erreur';
    }

    setTimeout(() => {
      btn.innerHTML = libelleInitial;
      btn.disabled = false;
    }, 4000);
  });

  obtenirDock().appendChild(btn);
}

/**
 * Applique un état visuel à un bouton.
 *
 * Par classe et non par `style.backgroundColor` : une couleur de fond posée en ligne
 * n'emporte pas la couleur du texte, et le bleu du bouton secondaire devenait
 * illisible sur un fond vert ou rouge.
 *
 * @param {HTMLElement} btn
 * @param {string|null} etat 'succes', 'erreur', 'alerte', ou null pour revenir au repos
 */
function etatBouton(btn, etat) {
  btn.classList.remove('pe-etat-succes', 'pe-etat-erreur', 'pe-etat-alerte');
  if (etat) btn.classList.add('pe-etat-' + etat);
}

/**
 * Renvoie le conteneur des boutons, en le créant au besoin.
 *
 * Un seul élément est positionné : les boutons s'y empilent naturellement. Chacun
 * portait auparavant ses propres coordonnées fixes, ce qui obligeait à réserver un
 * décalage vertical par bouton et laissait un trou quand l'un d'eux était absent.
 *
 * @returns {HTMLElement}
 */
function obtenirDock() {
  let dock = document.getElementById('pe-tracker-dock');
  if (!dock) {
    dock = document.createElement('div');
    dock.id = 'pe-tracker-dock';
    document.body.appendChild(dock);
  }
  accorderAuTheme_(dock);
  return dock;
}

/**
 * Aligne la teinte des boutons sur celle de la console.
 *
 * `prefers-color-scheme` décrit le réglage du système, pas celui de la page : un
 * navigateur en thème sombre affichant une console claire donnait des boutons
 * sombres posés sur du blanc. On lit donc le fond réellement peint par la page.
 *
 * @param {HTMLElement} dock
 */
function accorderAuTheme_(dock) {
  // `body` d'abord, `html` ensuite : beaucoup de pages ne peignent le fond que sur
  // l'élément racine, et le corps reste alors transparent — un fond transparent lu
  // comme du noir aurait fait basculer en variante sombre une console claire.
  const luminance = luminanceDuFond_(document.body);
  const retenue = (luminance === null) ? luminanceDuFond_(document.documentElement) : luminance;

  // Sans information exploitable, la variante claire, par défaut, reste en place
  dock.classList.toggle('pe-sombre', retenue !== null && retenue < 128);
}

/**
 * Luminance perçue (Rec. 601) du fond d'un élément.
 * @param {HTMLElement} el
 * @returns {number|null} La luminance, ou null si le fond est transparent ou illisible
 */
function luminanceDuFond_(el) {
  if (!el) return null;

  let fond = '';
  try {
    fond = window.getComputedStyle(el).backgroundColor || '';
  } catch (e) {
    return null;
  }

  const m = fond.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/i);
  if (!m) return null;

  const alpha = (m[4] === undefined) ? 1 : parseFloat(m[4]);
  if (!alpha) return null;

  return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
}

/**
 * Retire les boutons et barres d'outils de la page.
 *
 * Indispensable sur une application monopage : sans cela, les boutons posés sur un fil
 * survivaient au retour vers la liste des questions, où ils recouvraient le panneau de
 * notifications de la console — jusqu'à sa croix de fermeture.
 */
function retirerDock() {
  const dock = document.getElementById('pe-tracker-dock');
  if (dock) dock.remove();
  const barreEnLigne = document.getElementById('pe-draft-toolbar');
  if (barreEnLigne) barreEnLigne.remove();
}

/**
 * Retire ce qui n'a de sens que sur un fil, sans toucher à la barre de liste : elle partage
 * le dock, et le supprimer à chaque mutation effacerait sa progression et « Arrêter ».
 */
function retirerBoutonsDeFil() {
  if (!document.getElementById('pe-list-pregen-bar')) {
    retirerDock();
    return;
  }
  // Une analyse lancée sur le fil peut poser son bouton après le retour à la liste
  ['pe-tracker-btn', 'pe-followup-btn', 'pe-draft-toolbar'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.remove();
  });
}

/**
 * Retire la barre de pré-génération de la liste des fils lorsqu'on quitte la liste.
 */
function retirerBarreListePreGeneration() {
  const barreListe = document.getElementById('pe-list-pregen-bar');
  if (barreListe) barreListe.remove();
}

// ============================================================================
// Brouillons assistés par IA (F1, F2, F4)
// ============================================================================

let brouillonDejaInsereSurCeFil = false;
let generationBrouillonEnCours = false;

// Vrai dès que votre propre message est reconnu dans le fil affiché
let filDejaRepondu = false;
let verificationReponseProgrammee = false;

const DUREE_MEMOIRE_FILS_REPONDUS_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Lit les fils où votre réponse a été constatée, sous la forme { idFil: horodatage }.
 * La liste des questions ne dit pas qui a répondu : seule l'ouverture du fil l'apprend.
 * @returns {Promise<Object>}
 */
async function lireFilsRepondus() {
  const lu = await getStorage(['filsRepondus']);
  return (lu && lu.filsRepondus) || {};
}

/**
 * Retire tout ce qui propose un brouillon lorsque vous avez déjà répondu au fil affiché.
 * Les réponses types restent, et une relance relève de son propre bouton.
 * Sans nom d'affichage configuré, rien n'est masqué : ce serait une supposition.
 * @returns {Promise<void>}
 */
async function masquerBrouillonsSiDejaRepondu() {
  if (filDejaRepondu) return;
  const idFil = idFilAffiche();
  if (!idFil) return;

  const { peDisplayName } = await getStorage(['peDisplayName']);
  if (!peDisplayName || idFilAffiche() !== idFil) return;
  if (!extraireFilStructure().some((m) => memeAuteur(m.author, peDisplayName))) return;

  filDejaRepondu = true;
  ['pe-draft-btn', 'pe-insert-cached-btn'].forEach((id) => {
    const bouton = document.getElementById(id);
    if (bouton) bouton.remove();
  });

  const limite = Date.now() - DUREE_MEMOIRE_FILS_REPONDUS_MS;
  const retenus = Object.fromEntries(
    Object.entries(await lireFilsRepondus()).filter(([, vuLe]) => vuLe > limite)
  );
  retenus[idFil] = Date.now();
  chrome.storage.local.set({ filsRepondus: retenus });
  chrome.storage.local.remove(['brouillon_cache_' + idFil]);
}

/**
 * Revérifie après coup, pour le cas où vous publiez votre réponse page ouverte.
 * Différé et regroupé : relire le fil à chaque mutation forcerait autant de mises en page.
 */
function programmerVerificationReponse() {
  if (filDejaRepondu || verificationReponseProgrammee) return;
  verificationReponseProgrammee = true;
  setTimeout(() => {
    verificationReponseProgrammee = false;
    masquerBrouillonsSiDejaRepondu();
  }, 1500);
}

/**
 * Raccourci de traduction compatible avec les bancs de test isolés.
 * @param {string} cle
 * @param {string} repli
 * @returns {string}
 */
function libelleUi(cle, repli) {
  if (typeof globalThis !== 'undefined' && globalThis.PE_I18N && typeof globalThis.PE_I18N.t === 'function') {
    return globalThis.PE_I18N.t(cle);
  }
  return repli;
}

/**
 * Affiche un message discret (avertissement de sélecteur ou erreur API) dans le conteneur
 * de l'extension, sans utiliser `alert()` bloquant ni échouer en silence (§6).
 *
 * @param {string} message
 * @param {'erreur'|'alerte'|'info'} [niveau]
 */
function afficherNotificationDiscrete(message, niveau = 'alerte') {
  const dock = obtenirDock();
  const ancienne = document.getElementById('pe-toast-notification');
  if (ancienne) ancienne.remove();

  const bloc = document.createElement('div');
  bloc.id = 'pe-toast-notification';
  bloc.className = 'pe-banniere-info' +
    (niveau === 'erreur' ? ' pe-banniere-erreur' : (niveau === 'alerte' ? ' pe-banniere-alerte' : ''));
  bloc.setAttribute('role', 'status');
  bloc.textContent = message;

  dock.appendChild(bloc);
  setTimeout(() => {
    if (bloc._parent || bloc.parentNode) bloc.remove();
  }, 6000);
}

// Identifiant relevé au chargement : Chrome le retire quand l'extension est rechargée,
// alors que ce script continue de tourner dans les onglets déjà ouverts.
const idExtensionAuChargement = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';

/**
 * Signale une page dont l'extension a été rechargée ou mise à jour depuis son ouverture.
 *
 * À vérifier avant toute action : la lecture des réglages échoue alors en silence, et
 * l'on réclamerait à tort une URL ou une clé pourtant enregistrées.
 *
 * @returns {boolean} true si la page doit être rechargée
 */
function signalerPagePerimee() {
  if (!idExtensionAuChargement || (chrome.runtime && chrome.runtime.id)) return false;
  afficherNotificationDiscrete(
    libelleUi('warnReloadPage', "L'extension a été mise à jour : rechargez cette page (copiez d'abord votre texte en cours, s'il y en a un)."),
    'alerte'
  );
  return true;
}

/**
 * Demande une confirmation explicite à l'utilisateur avant d'écraser un texte déjà saisi
 * dans l'éditeur (§3 F1 & §8.3). Ne remplace jamais sans clic sur le bouton de validation.
 *
 * @param {'regenerer'|'remplacer'} mode
 * @returns {Promise<boolean>}
 */
function demanderConfirmationRemplacement(mode) {
  return new Promise((resolve) => {
    const dock = obtenirDock();
    const existante = document.getElementById('pe-confirm-overwrite');
    if (existante) existante.remove();

    const carte = document.createElement('div');
    carte.id = 'pe-confirm-overwrite';
    carte.className = 'pe-banniere-info pe-banniere-alerte';
    carte.setAttribute('role', 'alertdialog');

    const titre = document.createElement('div');
    titre.style.fontWeight = '600';
    titre.textContent = libelleUi('confirmOverwriteTitle', "Un texte est déjà présent dans l'éditeur");

    const corps = document.createElement('div');
    corps.textContent = libelleUi('confirmOverwriteBody', 'Voulez-vous remplacer le texte actuellement saisi dans le champ de réponse ?');

    const barre = document.createElement('div');
    barre.className = 'pe-banniere-actions';

    const btnAnnuler = document.createElement('button');
    btnAnnuler.type = 'button';
    btnAnnuler.id = 'pe-confirm-cancel-btn';
    btnAnnuler.className = 'pe-btn-action pe-btn-tonal';
    btnAnnuler.textContent = libelleUi('confirmBtnCancel', 'Annuler');

    const btnValider = document.createElement('button');
    btnValider.type = 'button';
    btnValider.id = 'pe-confirm-accept-btn';
    btnValider.className = 'pe-btn-action pe-btn-primaire';
    btnValider.textContent = mode === 'regenerer'
      ? libelleUi('confirmBtnRegenerate', 'Régénérer et remplacer')
      : libelleUi('confirmBtnReplace', 'Remplacer le texte actuel');

    btnAnnuler.addEventListener('click', () => {
      carte.remove();
      resolve(false);
    });
    btnValider.addEventListener('click', () => {
      carte.remove();
      resolve(true);
    });

    barre.appendChild(btnAnnuler);
    barre.appendChild(btnValider);
    carte.appendChild(titre);
    carte.appendChild(corps);
    carte.appendChild(barre);
    dock.appendChild(carte);
  });
}

/**
 * Détecte la langue probable de la question.
 * @param {string} texte
 * @returns {string} 'fr', 'en', ou '' si rien ne permet de trancher
 */
function detecterLangueQuestion(texte) {
  return (globalThis.PE_MODELES && globalThis.PE_MODELES.detecterLangueTexte)
    ? globalThis.PE_MODELES.detecterLangueTexte(texte)
    : '';
}

/**
 * Identifiant du fil affiché, ou '' hors d'un fil.
 *
 * Relevé avant une génération puis comparé après : la Console change de fil sans recharger
 * la page, et la réponse arriverait sinon dans l'éditeur de la question suivante.
 *
 * @returns {string}
 */
function idFilAffiche() {
  const m = String((window.location && window.location.href) || '').match(/\/thread\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : '';
}

/**
 * Extrait la catégorie et la plateforme (Android, iOS, Web) à partir du bloc Détails du fil.
 * @param {string} texteDetails
 * @returns {{categorie: string, plateforme: string}}
 */
function analyserMetadonneesDetails(texteDetails) {
  const brut = String(texteDetails || '').replace(/\u00a0/g, ' ').trim();
  if (!brut) return { categorie: '', plateforme: '' };

  let plateforme = '';
  if (/\bandroid\b/i.test(brut)) plateforme = 'Android';
  else if (/\b(ios|iphone|ipad)\b/i.test(brut)) plateforme = 'iOS';
  else if (/\b(web|navigateur|browser|chrome\s*os|windows|mac|ordinateur|desktop)\b/i.test(brut)) plateforme = 'Web';

  const parties = brut
    .split(/[\n·•,|]+/)
    .map((s) => s.trim())
    .filter((s) => s && !/^(détails|details)$/i.test(s) && s.toLowerCase() !== plateforme.toLowerCase());

  return {
    categorie: parties.slice(0, 2).join(' · '),
    plateforme: plateforme
  };
}

/**
 * Rassemble tous les éléments du fil requis par F1 : titre, corps de la question,
 * produit et catégorie, plateforme, prénom/pseudo de l'auteur, langue et réponses publiées.
 *
 * @returns {{titre: string, corps: string, produit: string, categorie: string, plateforme: string, auteur: string, prenom: string, langue: string, reponsesExistantes: Array}}
 */
function extraireContexteBrouillon() {
  const base = extraireInfosThread();
  const messages = extraireFilStructure();
  const demandeur = trouverDemandeur(messages);
  const auteur = demandeur || base.author || '';

  const extracteurPrenom = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.extrairePrenomAuteur)
    ? globalThis.PE_MODELES.extrairePrenomAuteur
    : (nom) => {
      const p = String(nom || '').trim();
      return (!p || /^auteur inconnu$/i.test(p)) ? '' : p.split(/\s+/)[0];
    };

  let texteDetails = '';
  try {
    const selDetails = (typeof globalThis !== 'undefined' && globalThis.PE_SELECTEURS)
      ? globalThis.PE_SELECTEURS.SELECTEURS.detailsQuestion
      : ['.scTailwindThreadQuestionQuestiondetailsdetails'];
    for (const sel of selDetails) {
      const el = document.querySelector(sel);
      if (el && el.innerText) {
        texteDetails = el.innerText.trim();
        break;
      }
    }
  } catch (e) {
    // Pas de bloc détails sur ce fil
  }

  const meta = analyserMetadonneesDetails(texteDetails);
  const corpsCarte = messages.length > 0 && messages[0].isOriginalPoster
    ? retirerTitreDuCorps(messages[0].text, base.title)
    : '';
  const corpsQuestion = corpsCarte || (retirerTitreDuCorps(base.corps, base.title) ? base.content : '');
  const reponsesExistantes = messages.length > 1 ? messages.slice(1) : [];
  const langue = detecterLangueQuestion(base.title + '\n' + corpsQuestion);

  return {
    titre: base.title === 'Titre inconnu' ? '' : base.title,
    corps: corpsQuestion,
    produit: base.product === 'Inconnu' ? '' : base.product,
    categorie: meta.categorie,
    plateforme: meta.plateforme,
    auteur: auteur === 'Auteur inconnu' ? '' : auteur,
    prenom: extracteurPrenom(auteur),
    langue: langue,
    reponsesExistantes: reponsesExistantes
  };
}

/**
 * Construit un événement d'entrée compatible avec les éditeurs `contenteditable` modernes
 * et avec les environnements de test simulés dépourvus de `InputEvent`.
 *
 * @param {'beforeinput'|'input'} type
 * @param {string} texte
 * @returns {Event}
 */
function creerEvenementSaisie(type, texte) {
  const init = {
    bubbles: true,
    cancelable: type === 'beforeinput',
    composed: true,
    inputType: 'insertText',
    data: texte
  };
  if (typeof InputEvent === 'function') {
    return new InputEvent(type, init);
  }
  const evt = new Event(type, { bubbles: true, cancelable: type === 'beforeinput' });
  evt.inputType = 'insertText';
  evt.data = texte;
  return evt;
}

/**
 * Ajoute dans un nœud parent des nœuds texte et des liens `<a href="...">` cliquables,
 * construits exclusivement par API DOM (sans `innerHTML`).
 *
 * @param {HTMLElement} parent
 * @param {string} segment
 */
function ajouterLiensDomDansNoeud(parent, segment) {
  const motifLien = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"]+)|((?:^|(?<=[\s(>«]))(?:g\.co|support\.google\.com|myaccount\.google\.com|faucheux\.bzh)\/[^\s<>"]*)/gi;
  let curseur = 0;
  let m;

  const ajouterTexte = (txt) => {
    if (!txt) return;
    if (typeof document.createTextNode === 'function') {
      parent.appendChild(document.createTextNode(txt));
    } else {
      const span = document.createElement('span');
      span.textContent = txt;
      parent.appendChild(span);
    }
  };

  const couperPonctuation = (u) => {
    let url = String(u || '');
    let fin = '';
    while (url.length > 0) {
      const c = url.charAt(url.length - 1);
      if (/[.,;:!?…]/.test(c) ||
          (c === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) ||
          (c === ']' && (url.match(/\[/g) || []).length < (url.match(/\]/g) || []).length)) {
        fin = c + fin;
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    return { url: url, fin: fin };
  };

  while ((m = motifLien.exec(segment)) !== null) {
    if (m.index > curseur) {
      ajouterTexte(segment.slice(curseur, m.index));
    }

    if (m[1] && m[2]) {
      const dec = couperPonctuation(m[2]);
      const a = document.createElement('a');
      a.setAttribute('href', dec.url);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.textContent = m[1].trim();
      parent.appendChild(a);
      if (dec.fin) ajouterTexte(dec.fin);
    } else {
      const brut = m[3] || m[4];
      const dec = couperPonctuation(brut);
      const href = /^https?:\/\//i.test(dec.url) ? dec.url : ('https://' + dec.url);
      const a = document.createElement('a');
      a.setAttribute('href', href);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.textContent = dec.url;
      parent.appendChild(a);
      if (dec.fin) ajouterTexte(dec.fin);
    }

    curseur = m.index + m[0].length;
  }

  if (curseur < segment.length) {
    ajouterTexte(segment.slice(curseur));
  }
}

/**
 * Ajoute dans un élément bloc (`<p>` ou `<li>`) le contenu enrichi d'une ligne :
 * gras `**texte**` / `** texte **` (`<strong>`) et URL cliquables (`<a href="...">`).
 *
 * @param {HTMLElement} parent
 * @param {string} ligne
 */
function ajouterLigneRicheDom(parent, ligne) {
  const texte = String(ligne || '');
  const motifGras = /\*\*[ \t]*((?:(?!\*\*)[^\n])+?)[ \t]*\*\*/g;
  let curseur = 0;
  let m;

  while ((m = motifGras.exec(texte)) !== null) {
    if (m.index > curseur) {
      ajouterLiensDomDansNoeud(parent, texte.slice(curseur, m.index));
    }
    const interieur = m[1].trim();
    if (interieur) {
      const fort = document.createElement('strong');
      ajouterLiensDomDansNoeud(fort, interieur);
      parent.appendChild(fort);
    } else {
      ajouterLiensDomDansNoeud(parent, m[0]);
    }
    curseur = m.index + m[0].length;
  }

  if (curseur < texte.length) {
    ajouterLiensDomDansNoeud(parent, texte.slice(curseur));
  }
}

/**
 * Remplit proprement un éditeur `contenteditable` en construisant paragraphes, listes,
 * gras (`<strong>`) et liens cliquables (`<a href>`) sans HTML non échappé (F4).
 *
 * @param {HTMLElement} editeur
 * @param {string} texte
 */
function remplirDomContentEditable(editeur, texte) {
  editeur.textContent = '';
  const blocs = String(texte || '').replace(/\r\n/g, '\n').trim().split(/\n{2,}/);

  blocs.forEach((bloc) => {
    const lignes = bloc.split('\n');
    const estListeNum = lignes.length > 1 && lignes.every((l) => /^\s*\d+[.)]\s+/.test(l));
    const estListePuces = lignes.length > 1 && lignes.every((l) => /^\s*[-•*]\s+/.test(l));

    if (estListeNum || estListePuces) {
      const listeEl = document.createElement(estListeNum ? 'ol' : 'ul');
      lignes.forEach((l) => {
        const li = document.createElement('li');
        ajouterLigneRicheDom(li, l.replace(/^\s*(?:\d+[.)]|[-•*])\s+/, ''));
        listeEl.appendChild(li);
      });
      editeur.appendChild(listeEl);
      return;
    }

    const p = document.createElement('p');
    lignes.forEach((ligne, idx) => {
      if (idx > 0) p.appendChild(document.createElement('br'));
      ajouterLigneRicheDom(p, ligne);
    });
    editeur.appendChild(p);
  });

  // Pour les environnements DOM simulés où `innerText` n'est pas recalculé depuis les enfants
  if (!editeur.innerText) {
    const nettoyeur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.nettoyerMarkdownPourTexteBrut)
      ? globalThis.PE_MODELES.nettoyerMarkdownPourTexteBrut
      : (s) => s;
    editeur.innerText = nettoyeur(texte);
  }
}

/**
 * Insère un brouillon dans l'éditeur de la Console (F4) :
 * - ouvre l'éditeur via « Répondre » si nécessaire (seule interaction autorisée §2) ;
 * - demande confirmation si un texte est déjà présent (§8.3) ;
 * - déclenche `beforeinput`, `execCommand('insertText')` (ou construction DOM) et `input`
 *   pour activer le bouton « Publier » natif de Google (§8.1).
 *
 * @param {string} texte Le brouillon à insérer
 * @param {{modeConfirmation?: 'regenerer'|'remplacer', remplacementConfirme?: boolean}} [options]
 * @returns {Promise<{insere: boolean, annule?: boolean, raison?: string}>}
 */
async function insererBrouillonEditeur(texte, options) {
  const opts = options || {};
  if (!texte || !String(texte).trim()) {
    return { insere: false, raison: 'TEXTE_VIDE' };
  }

  let editeur = trouverEditeurReponse();

  if (!editeur) {
    const boutonRepondre = trouverBoutonRepondre();
    if (!boutonRepondre) {
      afficherNotificationDiscrete(
        libelleUi('warnEditorNotFound', 'Éditeur introuvable – mise à jour des sélecteurs nécessaire'),
        'alerte'
      );
      return { insere: false, raison: 'EDITEUR_INTROUVABLE' };
    }

    const registreSel = (typeof globalThis !== 'undefined' && globalThis.PE_SELECTEURS) ? globalThis.PE_SELECTEURS : null;
    if (registreSel && typeof registreSel.cliquerOuvertureEditeurSeulement === 'function') {
      registreSel.cliquerOuvertureEditeurSeulement(boutonRepondre);
    } else {
      boutonRepondre.click();
    }

    editeur = await attendreEditeur(5000);
  }

  if (!editeur) {
    afficherNotificationDiscrete(
      libelleUi('warnEditorNotFound', 'Éditeur introuvable – mise à jour des sélecteurs nécessaire'),
      'alerte'
    );
    return { insere: false, raison: 'EDITEUR_INTROUVABLE' };
  }

  const dejaSaisi = lireTexteEditeur(editeur);
  if (dejaSaisi.length > 0 && opts.remplacementConfirme !== true) {
    const accepte = await demanderConfirmationRemplacement(opts.modeConfirmation || 'remplacer');
    if (!accepte) {
      return { insere: false, annule: true, raison: 'ANNULE_PAR_UTILISATEUR' };
    }
  }

  const nettoyeurBrut = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.nettoyerMarkdownPourTexteBrut)
    ? globalThis.PE_MODELES.nettoyerMarkdownPourTexteBrut
    : (s) => s;
  const textePropre = nettoyeurBrut(texte);

  if (typeof editeur.focus === 'function') editeur.focus();

  if (typeof editeur.dispatchEvent === 'function') {
    editeur.dispatchEvent(creerEvenementSaisie('beforeinput', textePropre));
  }

  if (editeur.tagName === 'TEXTAREA' || editeur.tagName === 'INPUT') {
    editeur.value = textePropre;
  } else {
    let insereViaExec = false;
    const convertisseurHtml = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.convertirBrouillonEnHtmlRiche)
      ? globalThis.PE_MODELES.convertirBrouillonEnHtmlRiche
      : null;
    const htmlRiche = convertisseurHtml ? convertisseurHtml(texte) : '';

    try {
      if (htmlRiche && typeof window.getSelection === 'function' && typeof document.createRange === 'function' && typeof document.execCommand === 'function') {
        const sel = window.getSelection();
        const plage = document.createRange();
        if (typeof plage.selectNodeContents === 'function' && sel && typeof sel.removeAllRanges === 'function') {
          plage.selectNodeContents(editeur);
          sel.removeAllRanges();
          sel.addRange(plage);
          insereViaExec = document.execCommand('insertHTML', false, htmlRiche);
        }
      }
    } catch (e) {
      insereViaExec = false;
    }

    if (!insereViaExec || !lireTexteEditeur(editeur)) {
      remplirDomContentEditable(editeur, texte);
    }
  }

  if (typeof editeur.dispatchEvent === 'function') {
    editeur.dispatchEvent(creerEvenementSaisie('input', textePropre));
    editeur.dispatchEvent(new Event('change', { bubbles: true }));
    editeur.dispatchEvent(new Event('keyup', { bubbles: true }));
  }

  if (typeof editeur.scrollIntoView === 'function') {
    editeur.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  contenuEditeurMemorise = String(textePropre).trim();
  brouillonDejaInsereSurCeFil = true;
  return { insere: true };
}

/**
 * Exécute la génération d'un brouillon IA via le Service Worker (F1 / F2 « Adapter avec l'IA » / F3)
 * puis l'insère dans l'éditeur (F4).
 *
 * @param {{modeleBase?: string}} [options]
 * @returns {Promise<boolean>}
 */
async function declencherGenerationBrouillon(options) {
  if (signalerPagePerimee()) return false;
  if (generationBrouillonEnCours) {
    afficherNotificationDiscrete(
      libelleUi('errTabBusy', 'Une génération est déjà en cours sur cet onglet.'),
      'alerte'
    );
    return false;
  }

  const opts = options || {};
  const btn = document.getElementById('pe-draft-btn');
  const filDemande = idFilAffiche();

  // Un brouillon existe déjà pour ce fil : l'insérer plutôt que rappeler l'IA. Une fois
  // inséré, le bouton devient « Régénérer » et le clic vaut alors demande explicite.
  if (!opts.modeleBase && !brouillonDejaInsereSurCeFil) {
    const existant = await lireCacheLocalFil(filDemande);
    if (idFilAffiche() !== filDemande) return false;
    if (existant) return insererBrouillonPrepare(existant);
  }

  // Si un texte figure déjà dans l'éditeur ouvert, confirmer AVANT de consommer un appel API
  const editeurExistant = trouverEditeurReponse();
  let remplacementDejaConfirme = false;
  if (editeurExistant && lireTexteEditeur(editeurExistant).length > 0) {
    const mode = brouillonDejaInsereSurCeFil ? 'regenerer' : 'remplacer';
    const ok = await demanderConfirmationRemplacement(mode);
    if (!ok) return false;
    remplacementDejaConfirme = true;
  }

  generationBrouillonEnCours = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = '';
    const sp = document.createElement('span');
    sp.className = 'pe-spinner';
    const txt = document.createElement('span');
    txt.textContent = libelleUi('btnDraftGenerating', 'Génération…');
    btn.appendChild(sp);
    btn.appendChild(txt);
  }

  try {
    const contexte = await attendreContexteBrouillon();
    if (!contexte.corps && !accepterTitreSeul()) return false;
    if (opts.modeleBase) {
      contexte.modeleBase = opts.modeleBase;
    }

    const reponse = await sendMessage({
      action: 'genererBrouillon',
      // Conservé 48 h, il survit à l'actualisation de la page. Pas un modèle adapté : ce
      // serait remplacer le brouillon du fil par une réponse type choisie ponctuellement.
      cacheThreadId: opts.modeleBase ? '' : filDemande,
      depuisFil: true,
      thread: contexte
    });

    if (!reponse || !reponse.success || !reponse.draft) {
      const msgErreur = (reponse && reponse.error)
        ? reponse.error
        : libelleUi('errNetwork', "Erreur réseau lors de l'appel au fournisseur d'IA.");
      afficherNotificationDiscrete(msgErreur, 'erreur');
      return false;
    }

    if (idFilAffiche() !== filDemande) {
      afficherNotificationDiscrete(
        libelleUi('warnThreadChanged', "Vous avez changé de fil pendant la génération : le brouillon n'a pas été inséré, il vous attend sur le fil d'origine."),
        'alerte'
      );
      return false;
    }

    const resultatInsertion = await insererBrouillonEditeur(reponse.draft, {
      modeConfirmation: brouillonDejaInsereSurCeFil ? 'regenerer' : 'remplacer',
      remplacementConfirme: remplacementDejaConfirme
    });

    if (resultatInsertion.insere && btn) {
      btn.textContent = '✨ ' + libelleUi('btnDraftRegenerate', 'Régénérer');
    }
    return resultatInsertion.insere;
  } catch (err) {
    afficherNotificationDiscrete(
      (err && err.message) ? err.message : libelleUi('errNetwork', "Erreur réseau lors de l'appel au fournisseur d'IA."),
      'erreur'
    );
    return false;
  } finally {
    // Sur un autre fil, ces drapeaux décrivent déjà le nouveau : ne pas y toucher
    if (idFilAffiche() === filDemande) generationBrouillonEnCours = false;
    if (btn) {
      btn.disabled = false;
      if (!brouillonDejaInsereSurCeFil) {
        btn.textContent = '⚡ ' + libelleUi('btnDraft', 'Brouillon rapide');
      } else {
        btn.textContent = '✨ ' + libelleUi('btnDraftRegenerate', 'Régénérer');
      }
    }
  }
}

/**
 * Insère un modèle de réponse type (avec remplacement de `{prenom}`, `{produit}`, `{langue}`),
 * ou l'adapte avec l'IA si l'option « Adapter avec l'IA » est cochée (F2).
 *
 * @param {{id: string, titre: string, raccourci: string, contenu: string}} modele
 * @param {boolean} adapterAvecIa
 * @returns {Promise<boolean>}
 */
async function appliquerModeleType(modele, adapterAvecIa) {
  if (!modele || !modele.contenu) return false;
  if (signalerPagePerimee()) return false;

  const contexte = extraireContexteBrouillon();
  const interpolateur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.remplacerVariablesModele)
    ? globalThis.PE_MODELES.remplacerVariablesModele
    : (g) => g;

  const textePrepare = interpolateur(modele.contenu, {
    prenom: contexte.prenom,
    produit: contexte.produit || 'Google',
    langue: contexte.langue || 'fr'
  });

  if (adapterAvecIa) {
    return declencherGenerationBrouillon({ modeleBase: textePrepare });
  }

  const cfgSig = await getStorage(['peSignature', 'closingFormulaFr', 'closingFormulaEn']);
  const signeur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.apposerClotureEtSignature)
    ? globalThis.PE_MODELES.apposerClotureEtSignature
    : (s) => s;

  const texteSigne = signeur(textePrepare, {
    // Langue du modèle inséré, pas celle de la question : le texte n'est pas traduit
    langue: detecterLangueQuestion(textePrepare) || contexte.langue || 'fr',
    signature: cfgSig.peSignature,
    closingFormulaFr: cfgSig.closingFormulaFr,
    closingFormulaEn: cfgSig.closingFormulaEn
  });

  const res = await insererBrouillonEditeur(texteSigne, { modeConfirmation: 'remplacer' });
  return res.insere;
}

/**
 * Localise un conteneur d'actions du fil ou de l'éditeur pour y ancrer la barre « Brouillon rapide » en ligne.
 * @returns {HTMLElement|null}
 */
function trouverAncreBarreBrouillon() {
  const sels = (typeof globalThis !== 'undefined' && globalThis.PE_SELECTEURS)
    ? globalThis.PE_SELECTEURS.SELECTEURS.ancresBarreOutils
    : ['.scTailwindEditorEditorroot', '.scTailwindThreadQuestionQuestioncardactions'];

  for (const sel of sels) {
    const el = document.querySelector(sel);
    if (el && el.parentElement) return el;
  }
  return null;
}

/**
 * Crée la barre d'outils « Brouillon + Réponses types » s'il n'en existe pas déjà une sur le fil.
 * Garantit l'unicité absolue lors des navigations SPA (§8.5).
 */
function creerBarreBrouillon() {
  if (document.getElementById('pe-draft-toolbar') || document.getElementById('pe-draft-btn')) {
    return;
  }

  const barre = document.createElement('div');
  barre.id = 'pe-draft-toolbar';
  barre.className = 'pe-barre-brouillon';

  const btnBrouillon = document.createElement('button');
  btnBrouillon.id = 'pe-draft-btn';
  btnBrouillon.type = 'button';
  btnBrouillon.className = 'pe-btn-action pe-btn-primaire';
  btnBrouillon.title = libelleUi('tipDraft', "Rapide : Gemini ou Claude répond de mémoire, sans recherche. Vérifiez les liens et les noms de menus.");
  btnBrouillon.textContent = '⚡ ' + libelleUi('btnDraft', 'Brouillon rapide');

  btnBrouillon.addEventListener('click', () => {
    declencherGenerationBrouillon();
  });

  const btnModeles = document.createElement('button');
  btnModeles.id = 'pe-templates-btn';
  btnModeles.type = 'button';
  btnModeles.className = 'pe-btn-action pe-btn-tonal';
  btnModeles.setAttribute('aria-expanded', 'false');
  btnModeles.textContent = '📋 ' + libelleUi('btnTemplates', 'Réponses types') + ' ▾';

  const panneauMenu = document.createElement('div');
  panneauMenu.id = 'pe-templates-menu';
  panneauMenu.className = 'pe-menu-modeles';
  panneauMenu.hidden = true;

  let adapterAvecIa = false;

  /**
   * Recharge la liste des modèles depuis `chrome.storage.sync` à l'ouverture du menu.
   */
  async function peuplerMenuModeles() {
    panneauMenu.textContent = '';

    const ligneOption = document.createElement('label');
    ligneOption.className = 'pe-option-ia-ligne';
    const caseIa = document.createElement('input');
    caseIa.type = 'checkbox';
    caseIa.id = 'pe-adapt-ai-checkbox';
    caseIa.checked = adapterAvecIa;
    caseIa.addEventListener('change', () => {
      adapterAvecIa = caseIa.checked;
    });
    const spanIa = document.createElement('span');
    spanIa.textContent = '✨ ' + libelleUi('chkAdaptWithAi', "Adapter avec l'IA");
    ligneOption.appendChild(caseIa);
    ligneOption.appendChild(spanIa);
    panneauMenu.appendChild(ligneOption);

    const chargeur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.chargerModelesSync)
      ? globalThis.PE_MODELES.chargerModelesSync
      : () => Promise.resolve([]);

    const modeles = await chargeur();
    modeles.forEach((m) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'pe-item-modele';
      item.dataset.templateId = m.id;

      const spanTitre = document.createElement('span');
      spanTitre.textContent = m.titre;
      item.appendChild(spanTitre);

      if (m.raccourci) {
        const badge = document.createElement('span');
        badge.className = 'pe-badge-raccourci';
        badge.textContent = m.raccourci;
        item.appendChild(badge);
      }

      item.addEventListener('click', () => {
        panneauMenu.hidden = true;
        btnModeles.setAttribute('aria-expanded', 'false');
        appliquerModeleType(m, caseIa.checked);
      });

      panneauMenu.appendChild(item);
    });
  }

  btnModeles.addEventListener('click', async () => {
    const ouvrir = !!panneauMenu.hidden;
    if (ouvrir) {
      await peuplerMenuModeles();
      panneauMenu.hidden = false;
      btnModeles.setAttribute('aria-expanded', 'true');
    } else {
      panneauMenu.hidden = true;
      btnModeles.setAttribute('aria-expanded', 'false');
    }
  });

  barre.appendChild(btnBrouillon);
  barre.appendChild(btnModeles);
  barre.appendChild(panneauMenu);

  const ancre = trouverAncreBarreBrouillon();
  if (ancre && ancre.parentElement && typeof ancre.parentElement.appendChild === 'function') {
    barre.classList.add('pe-en-ligne');
    accorderAuTheme_(barre);
    ancre.parentElement.appendChild(barre);
  } else {
    obtenirDock().appendChild(barre);
  }

  // F5 : si un brouillon pré-généré (< 48 h) existe en cache pour ce fil, proposer
  // « Insérer le brouillon préparé » immédiatement, sans aucun nouvel appel réseau IA.
  proposerBrouillonPrepareSiDisponible(barre, btnBrouillon);
}

/**
 * Lit un brouillon en cache depuis `chrome.storage.local` en appliquant l'expiration
 * stricte de 48 h, sans réveiller inutilement le Service Worker au chargement d'un fil.
 *
 * @param {string} idFil
 * @returns {Promise<Object|null>}
 */
function lireCacheLocalFil(idFil) {
  const propre = String(idFil || '').trim();
  if (!propre) return Promise.resolve(null);
  const cle = 'brouillon_cache_' + propre;
  const ttl = 48 * 60 * 60 * 1000;

  return new Promise((resolve) => {
    try {
      if (!chrome || !chrome.storage || !chrome.storage.local) {
        resolve(null);
        return;
      }
      chrome.storage.local.get([cle], (res) => {
        const entree = res && res[cle];
        if (!entree || !entree.texte) {
          resolve(null);
          return;
        }
        const age = Date.now() - (typeof entree.creeLe === 'number' ? entree.creeLe : 0);
        // Brouillons préparés avant ce contrôle : ils ne doivent pas resurgir pendant 48 h
        const aEcarter = globalThis.PE_MODELES && globalThis.PE_MODELES.evoqueLectureIncomplete(entree.texte, entree.titre);
        // Marque des brouillons préparés depuis la liste d'après le seul titre
        const sansQuestion = entree.extraitSeul !== false;
        if (!entree.creeLe || age >= ttl || aEcarter || sansQuestion) {
          if (typeof chrome.storage.local.remove === 'function') {
            chrome.storage.local.remove([cle], () => resolve(null));
          } else {
            resolve(null);
          }
          return;
        }
        resolve(entree);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

/**
 * Insère un brouillon déjà disponible, sans appel IA, puis propose « Régénérer ».
 * @param {{texte: string}} entree Le brouillon en cache
 * @returns {Promise<boolean>}
 */
async function insererBrouillonPrepare(entree) {
  const resultat = await insererBrouillonEditeur(entree.texte, { modeConfirmation: 'remplacer' });
  if (!resultat.insere) return false;

  const btnCache = document.getElementById('pe-insert-cached-btn');
  if (btnCache) btnCache.remove();
  const btnBrouillon = document.getElementById('pe-draft-btn');
  if (btnBrouillon) {
    btnBrouillon.hidden = false;
    btnBrouillon.textContent = '✨ ' + libelleUi('btnDraftRegenerate', 'Régénérer');
  }
  return true;
}

/**
 * Vérifie dans le cache local si un brouillon préparé existe pour le fil courant et,
 * le cas échéant, insère le bouton « Insérer le brouillon préparé » dans la barre d'outils (F5).
 *
 * @param {HTMLElement} barre La barre d'outils du fil
 * @param {HTMLElement} btnReference Le bouton avant lequel placer l'action
 */
async function proposerBrouillonPrepareSiDisponible(barre, btnReference) {
  try {
    const extracteurId = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.extraireIdFilUrl)
      ? globalThis.PE_MODELES.extraireIdFilUrl
      : (u) => { const m = String(u || '').match(/\/thread\/([A-Za-z0-9_-]+)/i); return m ? m[1] : ''; };

    const idFil = extracteurId(window.location && window.location.href);
    if (!idFil) return;

    const entree = await lireCacheLocalFil(idFil);
    if (!entree || !entree.texte || filDejaRepondu || brouillonDejaInsereSurCeFil || generationBrouillonEnCours) return;
    if (document.getElementById('pe-insert-cached-btn')) return;
    if (!barre._parent && !barre.parentNode) return;

    const btnCache = document.createElement('button');
    btnCache.id = 'pe-insert-cached-btn';
    btnCache.type = 'button';
    btnCache.className = 'pe-btn-action pe-btn-cache-pret';
    btnCache.textContent = '⚡ ' + libelleUi('btnInsertPrepared', 'Insérer le brouillon préparé');

    btnCache.addEventListener('click', () => insererBrouillonPrepare(entree));
    // Proposer les deux laisserait relancer l'IA pour un brouillon qui existe déjà
    if (btnReference) btnReference.hidden = true;

    if (typeof barre.insertBefore === 'function' && btnReference) {
      barre.insertBefore(btnCache, btnReference);
    } else {
      barre.appendChild(btnCache);
    }
  } catch (e) {
    // Aucun cache disponible
  }
}

// ============================================================================
// F5 – Pré-génération séquentielle depuis la liste des résultats
// ============================================================================

let preGenerationEnCours = false;
let arretPreGenerationDemande = false;
let debloquerPausePreGeneration = null;

/**
 * Remonte depuis un lien `/thread/<id>` jusqu'au conteneur représentant sa ligne dans la liste,
 * sans jamais englober un ancêtre qui contiendrait un second fil distinct.
 *
 * @param {HTMLElement} lien
 * @param {string} idFil
 * @param {Function} extraireId
 * @returns {HTMLElement}
 */
function trouverConteneurLigneFil(lien, idFil, extraireId) {
  let courant = lien;
  let retenu = lien;

  for (let niveau = 0; niveau < 6 && courant && courant.parentElement; niveau++) {
    const parent = courant.parentElement;
    if (parent.tagName === 'BODY' || parent.tagName === 'HTML') break;

    const sousLiens = parent.querySelectorAll ? Array.from(parent.querySelectorAll('a[href*="/thread/"]')) : [];
    const idsDistincts = {};
    sousLiens.forEach((l) => {
      const id = extraireId((l.getAttribute && l.getAttribute('href')) || l.href || '');
      if (id) idsDistincts[id] = true;
    });

    if (Object.keys(idsDistincts).length > 1) break;
    retenu = parent;
    courant = parent;
  }

  return retenu;
}

/**
 * Collecte les attributs descriptifs d'une ligne (aria-label, attributs data-*, icônes)
 * permettant d'identifier un guide, une vidéo, un verrou ou une réponse d'expert.
 *
 * @param {HTMLElement} ligne
 * @returns {string}
 */
function lireIndicesAttributsLigne(ligne) {
  if (!ligne) return '';
  const morceaux = [];
  const lireSur = (el) => {
    if (!el || !el.getAttribute) return;
    ['aria-label', 'title', 'data-thread-type', 'data-stats-id'].forEach((attr) => {
      const v = el.getAttribute(attr);
      if (v) morceaux.push(v);
    });
    if (el.getAttribute('data-locked') === 'true') morceaux.push('locked');
    if (el.getAttribute('data-has-expert-reply') === 'true') morceaux.push('expert reply');
  };

  lireSur(ligne);
  if (ligne.querySelectorAll) {
    Array.from(ligne.querySelectorAll('[aria-label], [title], [data-thread-type], [data-locked], [data-has-expert-reply]'))
      .forEach(lireSur);
  }
  return morceaux.join(' ');
}

/**
 * Indique si une ligne de la liste annonce au moins une réponse, quel qu'en soit l'auteur.
 * Les compteurs font foi : un titre peut lui-même contenir « 2 réponses ».
 * Une ligne repliée n'affiche parfois que ses votes ou ses vues ; le nombre de réponses
 * n'apparaît alors qu'une fois la ligne dépliée.
 *
 * @param {HTMLElement} ligne
 * @param {string} texteLigne Texte de repli si la ligne n'a pas de compteurs
 * @returns {boolean}
 */
function ligneADejaUneReponse(ligne, texteLigne) {
  const { compteursLigne, reponseSignalee } = globalThis.PE_SELECTEURS.SELECTEURS;
  const compteurs = ligne ? Array.from(ligne.querySelectorAll(compteursLigne)) : [];
  if (compteurs.some((c) => c.querySelector(reponseSignalee))) return true;
  const texte = compteurs.length
    ? compteurs.map((c) => c.innerText || c.textContent || '').join('\n')
    : String(texteLigne || '');
  return /(^|[^\d])[1-9]\d*\s*(réponses?|replies|reply|answers?)/i.test(texte.replace(/\u00a0/g, ' '));
}

/**
 * Extrait tous les fils visibles sur une page de liste de la Console, accompagnés
 * de leur verdict d'éligibilité pour la pré-génération (F5 & §8.8).
 *
 * @returns {Array<{id: string, url: string, titre: string, texteLigne: string, ligne: HTMLElement, exclusion: {exclu: boolean, raison: string}}>}
 */
function extraireFilsVisiblesDeLaListe() {
  const selecteurLiens = (typeof globalThis !== 'undefined' && globalThis.PE_SELECTEURS && globalThis.PE_SELECTEURS.SELECTEURS.liensFilListe)
    ? globalThis.PE_SELECTEURS.SELECTEURS.liensFilListe
    : 'a[href*="/thread/"]';

  const extracteurId = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.extraireIdFilUrl)
    ? globalThis.PE_MODELES.extraireIdFilUrl
    : (u) => { const m = String(u || '').match(/\/thread\/([A-Za-z0-9_-]+)/i); return m ? m[1] : ''; };

  const evaluateur = (typeof globalThis !== 'undefined' && globalThis.PE_MODELES && globalThis.PE_MODELES.evaluerExclusionFilListe)
    ? globalThis.PE_MODELES.evaluerExclusionFilListe
    : () => ({ exclu: false, raison: '' });

  const liens = Array.from(document.querySelectorAll(selecteurLiens));
  if (!liens.length) return [];

  const dejaVus = {};
  const fils = [];

  const horsListe = globalThis.PE_SELECTEURS.SELECTEURS.horsListeFils;

  liens.forEach((lien) => {
    if (!estVisible(lien) || lien.closest(horsListe)) return;
    const href = (lien.getAttribute && lien.getAttribute('href')) || lien.href || '';
    const id = extracteurId(href);
    // Pastille d'un fil précédemment affiché sur cette ligne, que la Console a réemployée
    Array.from(lien.querySelectorAll('.pe-pastille-pret'))
      .forEach((p) => { if (p.id !== 'pe-ready-pill-' + id) p.remove(); });
    if (!id || dejaVus[id]) return;
    dejaVus[id] = true;

    const ligne = trouverConteneurLigneFil(lien, id, extracteurId);
    // Notre pastille est dans le lien : sans ce retrait, son texte passerait pour le titre
    const pastille = lien.querySelector('.pe-pastille-pret');
    const sansPastille = (t) => String(t || '').replace(pastille ? pastille.textContent : '', '').trim();
    // Le lien couvre toute la ligne : date, forum et compteurs passeraient pour le titre
    const zoneTitre = lien.querySelector(globalThis.PE_SELECTEURS.SELECTEURS.titreLigne) || lien;
    const titre = sansPastille(zoneTitre.innerText || zoneTitre.textContent);
    const texteLigne = sansPastille(ligne && (ligne.innerText || ligne.textContent)) || titre;
    const attributs = lireIndicesAttributsLigne(ligne);

    const exclusion = evaluateur({
      id: id,
      titre: titre,
      texteLigne: texteLigne,
      attributs: attributs
    });

    fils.push({
      id: id,
      url: href.startsWith('http') ? href : ('https://support.google.com' + (href.startsWith('/') ? '' : '/') + href),
      titre: titre,
      texteLigne: texteLigne,
      ligne: ligne,
      lien: lien,
      repondue: ligneADejaUneReponse(ligne, texteLigne),
      exclusion: exclusion
    });
  });

  return fils;
}

/**
 * Pose la pastille « brouillon prêt » à côté du titre d'un fil dans la liste, sans doublon (F5).
 * En fin de ligne, elle tombait sous le bloc de la Console, entre deux questions.
 * @param {HTMLElement} lien Le lien du fil, qui contient son titre
 * @param {string} idFil
 */
function poserPastilleBrouillonPret(lien, idFil) {
  // La page a pu changer pendant la lecture du cache ou la génération : la Console
  // réemploie ses lignes, et ce lien peut désormais mener à un autre fil.
  const idActuel = lien ? globalThis.PE_MODELES.extraireIdFilUrl(lien.getAttribute('href') || lien.href || '') : '';
  if (idActuel !== String(idFil)) return;

  const ancre = lien.querySelector(globalThis.PE_SELECTEURS.SELECTEURS.zoneTitreLigne) || lien;
  const idBadge = 'pe-ready-pill-' + idFil;
  // Une seule pastille par ligne et par fil : la Console déplace et réemploie ses lignes,
  // et `getElementById` ne verrait que la première de deux pastilles jumelles.
  const presentes = Array.from(document.querySelectorAll('.pe-pastille-pret'))
    .filter((p) => p.id === idBadge || p.closest('a') === lien);
  const conservee = presentes.find((p) => p.id === idBadge && p.parentElement === ancre);
  presentes.forEach((p) => { if (p !== conservee) p.remove(); });
  if (conservee) return;

  const pastille = document.createElement('span');
  pastille.id = idBadge;
  pastille.className = 'pe-pastille-pret';
  pastille.textContent = '✓ ' + libelleUi('badgeDraftReady', 'brouillon prêt');
  ancre.appendChild(pastille);
}

/**
 * Synchronise l'affichage des pastilles « brouillon prêt » avec le cache local (< 48 h).
 * @param {Array<{id: string, ligne: HTMLElement}>} fils
 * @returns {Promise<Array<string>>} Les identifiants déjà en cache
 */
async function synchroniserPastillesDepuisCache(fils) {
  if (!fils || !fils.length) return [];
  const prets = [];
  const repondus = await lireFilsRepondus();
  for (let i = 0; i < fils.length; i++) {
    if (repondus[fils[i].id] || fils[i].repondue || fils[i].exclusion.exclu) {
      Array.from(document.querySelectorAll('.pe-pastille-pret'))
        .forEach((p) => { if (p.id === 'pe-ready-pill-' + fils[i].id) p.remove(); });
      continue;
    }
    const entree = await lireCacheLocalFil(fils[i].id);
    if (entree && entree.texte) {
      prets.push(fils[i].id);
      poserPastilleBrouillonPret(fils[i].lien, fils[i].id);
    }
  }
  return prets;
}

/**
 * Pause asynchrone entre deux appels successifs de pré-génération (2 s par défaut),
 * immédiatement interruptible dès qu'un clic sur « Arrêter » survient.
 *
 * @param {number} delaiMs
 * @returns {Promise<void>}
 */
function attendrePausePreGeneration(delaiMs) {
  const duree = typeof delaiMs === 'number' && delaiMs >= 0 ? delaiMs : 2000;
  if (duree === 0 || arretPreGenerationDemande) return Promise.resolve();

  return new Promise((resolve) => {
    let fini = false;
    const terminer = () => {
      if (fini) return;
      fini = true;
      debloquerPausePreGeneration = null;
      resolve();
    };
    const timer = setTimeout(terminer, duree);
    debloquerPausePreGeneration = () => {
      if (typeof clearTimeout === 'function') clearTimeout(timer);
      terminer();
    };
  });
}

/**
 * Interrompt immédiatement la pré-génération en cours : coupe la pause inter-appels,
 * annule la requête HTTP active dans le Service Worker et met à jour l'interface sans délai.
 */
function demanderArretPreGeneration() {
  if (!preGenerationEnCours) {
    const btnStopInactif = document.getElementById('pe-pregen-stop-btn');
    if (btnStopInactif) btnStopInactif.hidden = true;
    return;
  }

  arretPreGenerationDemande = true;

  if (typeof debloquerPausePreGeneration === 'function') {
    debloquerPausePreGeneration();
  }

  sendMessage({
    action: 'annulerPreGeneration'
  }).catch(() => {});

  const btnStop = document.getElementById('pe-pregen-stop-btn');
  const statut = document.getElementById('pe-pregen-status');
  if (btnStop) btnStop.hidden = true;
  if (statut) {
    statut.className = 'pe-statut-liste';
    statut.textContent = '⏹️ ' + libelleUi('pregenStopped', 'Préparation interrompue');
  }
}

const DELAI_DEPLIAGE_LIGNE_MS = 3000;

/**
 * Lit le texte d'une question depuis la liste, en dépliant sa ligne le temps de la lecture.
 * La ligne est cherchée à cet instant : entre deux générations, la liste a pu être réaffichée.
 *
 * @param {string} idFil
 * @returns {Promise<{texte: string, repondue: boolean}>} `texte` vaut '' s'il est introuvable
 */
async function lireQuestionDepuisListe(idFil) {
  const { SELECTEURS, cliquerFlecheLigneSeulement } = globalThis.PE_SELECTEURS;
  const fil = extraireFilsVisiblesDeLaListe().find((f) => f.id === idFil);
  const ligne = fil && fil.lien.closest(SELECTEURS.ligneFil);
  const bouton = ligne && ligne.querySelector(SELECTEURS.boutonDeplierLigne);
  const icone = bouton && bouton.querySelector('i');
  if (!icone) return { texte: '', repondue: false };

  const estDepliee = () => !!ligne.querySelector(SELECTEURS.ligneDepliee);
  const lireCorps = () => {
    const corps = ligne.querySelector(SELECTEURS.corpsLigneDepliee);
    return corps ? String(corps.innerText || '').trim() : '';
  };

  const deplieeAuDepart = estDepliee();
  let texte = lireCorps();
  let repondue = false;
  try {
    if (!deplieeAuDepart) cliquerFlecheLigneSeulement(icone);
    const limite = Date.now() + DELAI_DEPLIAGE_LIGNE_MS;
    while (!texte && Date.now() < limite && !arretPreGenerationDemande) {
      await new Promise((r) => setTimeout(r, 25));
      texte = lireCorps();
    }
    // Dépliée, la ligne affiche tous ses compteurs, réponses comprises
    repondue = ligneADejaUneReponse(ligne, '');
    if (!deplieeAuDepart && estDepliee()) cliquerFlecheLigneSeulement(icone);
  } catch (e) {
    console.warn('Lecture de la question impossible :', e.message);
    return { texte: '', repondue: false };
  }

  // Ligne réemployée pour un autre fil pendant l'attente : ce texte n'est pas le bon
  const idActuel = globalThis.PE_MODELES.extraireIdFilUrl(fil.lien.getAttribute('href') || '');
  return idActuel === idFil
    ? { texte: texte.slice(0, MAX_CONTENT), repondue: repondue }
    : { texte: '', repondue: false };
}

/**
 * Exécute séquentiellement la pré-génération des brouillons pour les fils éligibles visibles
 * sur la liste, avec pause configurable entre les appels et pastille par ligne (F5).
 *
 * @returns {Promise<{generes: number, dejaPrets: number, ignores: number}>}
 */
async function executerPreGenerationListe() {
  if (preGenerationEnCours || signalerPagePerimee()) {
    return { generes: 0, dejaPrets: 0, ignores: 0 };
  }

  const btn = document.getElementById('pe-pregen-btn');
  const btnStop = document.getElementById('pe-pregen-stop-btn');
  const statut = document.getElementById('pe-pregen-status');

  const tousLesFils = extraireFilsVisiblesDeLaListe();
  const repondus = await lireFilsRepondus();
  const eligibles = tousLesFils.filter((f) => !f.exclusion.exclu && !f.repondue && !repondus[f.id]);
  let ignores = tousLesFils.length - eligibles.length;

  const dejaEnCache = await synchroniserPastillesDepuisCache(eligibles);
  const ensembleCache = {};
  dejaEnCache.forEach((id) => { ensembleCache[String(id)] = true; });

  const aGenerer = eligibles.filter((f) => !ensembleCache[f.id]);
  let sansTexte = 0;
  let dejaRepondues = 0;

  if (aGenerer.length === 0) {
    if (statut) {
      statut.className = 'pe-statut-liste';
      statut.textContent = (dejaEnCache.length
        ? dejaEnCache.length + ' ' + libelleUi('badgeDraftReady', 'brouillon prêt')
        : libelleUi('pregenNothing', 'Aucune question sans réponse à préparer')) +
        (ignores > 0 ? ' (' + ignores + ' ignoré(s))' : '');
    }
    return { generes: 0, dejaPrets: dejaEnCache.length, ignores: ignores };
  }

  const cfg = await getStorage(['callDelayMs']);
  const pauseMs = (cfg && typeof cfg.callDelayMs === 'number' && cfg.callDelayMs >= 0)
    ? cfg.callDelayMs
    : 2000;

  preGenerationEnCours = true;
  arretPreGenerationDemande = false;

  if (btn) btn.disabled = true;
  if (btnStop) {
    btnStop.disabled = false;
    btnStop.hidden = false;
  }

  let generes = 0;
  let interrompuParUtilisateur = false;

  try {
    for (let i = 0; i < aGenerer.length; i++) {
      if (arretPreGenerationDemande) {
        interrompuParUtilisateur = true;
        break;
      }

      const fil = aGenerer[i];
      if (statut) {
        statut.className = 'pe-statut-liste';
        statut.textContent = (i + 1) + ' / ' + aGenerer.length + ' — ' + fil.titre.slice(0, 48);
      }

      const { texte: question, repondue } = await lireQuestionDepuisListe(fil.id);
      if (arretPreGenerationDemande) {
        interrompuParUtilisateur = true;
        break;
      }
      if (repondue) {
        dejaRepondues++;
        ignores++;
        continue;
      }
      // Un brouillon tiré du seul titre répondrait à côté : la ligne est laissée de côté
      if (!question) {
        sansTexte++;
        ignores++;
        continue;
      }

      const langue = detecterLangueQuestion(fil.titre + '\n' + question);
      const rep = await sendMessage({
        action: 'genererBrouillon',
        cacheThreadId: fil.id,
        thread: {
          titre: fil.titre,
          corps: question,
          langue: langue
        }
      });

      if (arretPreGenerationDemande || (rep && rep.code === 'CANCELLED')) {
        interrompuParUtilisateur = true;
        break;
      }

      if (!rep || !rep.success) {
        if (statut) {
          statut.className = 'pe-statut-liste pe-statut-erreur';
          statut.textContent = (rep && rep.error) ? rep.error : libelleUi('errNetwork', "Erreur réseau lors de l'appel au fournisseur d'IA.");
        }
        // Clé absente ou refusée : inutile de marteler l'API sur le reste de la liste
        if (rep && (rep.code === 'MISSING_KEY' || /401|403|refusée|rejected/i.test(String(rep.error || '')))) {
          break;
        }
      } else {
        generes++;
        poserPastilleBrouillonPret(fil.lien, fil.id);
      }

      if (i < aGenerer.length - 1 && !arretPreGenerationDemande) {
        await attendrePausePreGeneration(pauseMs);
      }

      if (arretPreGenerationDemande) {
        interrompuParUtilisateur = true;
        break;
      }
    }

    if (statut && interrompuParUtilisateur) {
      statut.className = 'pe-statut-liste';
      statut.textContent = '⏹️ ' + libelleUi('pregenStopped', 'Préparation interrompue') +
        ' (' + (generes + dejaEnCache.length) + ' / ' + (eligibles.length - dejaRepondues) + ')';
    } else if (statut && (!statut.className.includes('pe-statut-erreur'))) {
      statut.className = 'pe-statut-liste';
      statut.textContent = (generes + dejaEnCache.length) + ' / ' + (eligibles.length - dejaRepondues) + ' ' +
        libelleUi('badgeDraftReady', 'brouillon prêt') +
        (ignores > 0 ? ' (' + ignores + ' exclu(s))' : '') +
        (sansTexte ? ' — ' + sansTexte + ' ' + libelleUi('pregenNoExcerpt', 'sans texte lisible') : '');
    }
  } finally {
    preGenerationEnCours = false;
    arretPreGenerationDemande = false;
    debloquerPausePreGeneration = null;
    if (btn) btn.disabled = false;
    if (btnStop) btnStop.hidden = true;
  }

  return { generes: generes, dejaPrets: dejaEnCache.length, ignores: ignores, interrompu: interrompuParUtilisateur };
}

// ============================================================================
// Veille des questions sans réponse
// ============================================================================

const DUREE_MEMOIRE_QUESTIONS_MS = 30 * 24 * 60 * 60 * 1000;

// La Console affiche sa liste en plusieurs fois. Passé ce délai, une ligne qui apparaît
// vient d'un défilement : c'est une question ancienne, pas une nouveauté.
const FENETRE_AFFICHAGE_LISTE_MS = 10 * 1000;

const veilleQuestions = { cle: '', debut: 0, premiereVisite: false, vues: null, repondus: {}, nouvelles: new Set(), signalees: false };

/**
 * Indique si une ligne de la liste est une question ouverte à laquelle personne n'a répondu.
 * @param {{id: string, texteLigne: string, exclusion: {exclu: boolean}}} fil
 * @returns {boolean}
 */
function estQuestionSansReponse(fil) {
  return !fil.exclusion.exclu && !fil.repondue && !veilleQuestions.repondus[fil.id];
}

/**
 * Ajoute des questions à celles déjà vues, en relisant le stockage : un autre onglet a pu
 * y écrire depuis. La liste est notée aussi, pour reconnaître sa première visite.
 * @param {Array<string>} ids
 * @returns {Promise<void>}
 */
async function retenirQuestionsVues(ids) {
  ids.forEach((id) => { veilleQuestions.vues[id] = Date.now(); });
  const cle = veilleQuestions.cle;
  const { questionsVues } = await getStorage(['questionsVues']);
  const memoire = questionsVues || {};
  const limite = Date.now() - DUREE_MEMOIRE_QUESTIONS_MS;
  const vues = Object.fromEntries(Object.entries(memoire.vues || {}).filter(([, vueLe]) => vueLe > limite));
  ids.forEach((id) => { vues[id] = Date.now(); });
  try {
    chrome.storage.local.set({ questionsVues: { vues, listes: Object.assign({}, memoire.listes, { [cle]: Date.now() }) } });
  } catch (e) {
    // Extension rechargée : l'actualisation de la page rétablira le stockage
  }
}

/**
 * Affiche ou retire le nombre de questions en tête du titre de l'onglet : c'est la seule
 * chose visible quand le forum est ouvert en arrière-plan.
 * @param {number} nombre
 */
function marquerTitreOnglet(nombre) {
  const titre = String(document.title || '').replace(/^\(\d+\) /, '');
  const voulu = nombre > 0 ? '(' + nombre + ') ' + titre : titre;
  if (document.title !== voulu) document.title = voulu;
}

/**
 * Repère dans la liste affichée les questions sans réponse jamais vues, et les signale.
 * @param {Array<Object>} fils Les fils lus dans la liste
 * @returns {Promise<void>}
 */
async function surveillerQuestions(fils) {
  const cle = window.location.pathname + (window.location.search || '');
  if (veilleQuestions.cle !== cle) {
    Object.assign(veilleQuestions, { cle, debut: Date.now(), vues: null, nouvelles: new Set(), signalees: false });
    const { questionsVues } = await getStorage(['questionsVues']);
    const repondus = await lireFilsRepondus();
    if (veilleQuestions.cle !== cle) return;
    const memoire = questionsVues || {};
    // Première visite d'une liste : tout y serait « nouveau », donc rien ne le serait
    veilleQuestions.premiereVisite = !(memoire.listes || {})[cle];
    veilleQuestions.repondus = repondus;
    veilleQuestions.vues = Object.assign({}, memoire.vues);
  }
  if (!veilleQuestions.vues) return;

  const inconnues = fils.filter((f) => estQuestionSansReponse(f) &&
    !veilleQuestions.vues[f.id] && !veilleQuestions.nouvelles.has(f.id));
  const enSilence = veilleQuestions.premiereVisite || veilleQuestions.signalees ||
    Date.now() - veilleQuestions.debut > FENETRE_AFFICHAGE_LISTE_MS;

  if (inconnues.length && enSilence) {
    retenirQuestionsVues(inconnues.map((f) => f.id));
  } else {
    inconnues.forEach((f) => veilleQuestions.nouvelles.add(f.id));
  }

  const nombre = veilleQuestions.nouvelles.size;
  // Par classe et non par pastille : le texte d'une pastille serait lu comme l'extrait
  fils.forEach((f) => {
    if (f.ligne && veilleQuestions.nouvelles.has(f.id)) f.ligne.classList.add('pe-ligne-nouvelle');
  });
  const compteur = document.getElementById('pe-new-questions');
  if (compteur) {
    const texte = nombre ? '🔔 ' + nombre + ' ' + libelleUi('newUnanswered', 'question(s) sans réponse pas encore vue(s)') : '';
    // N'écrire qu'au changement : chaque écriture est une mutation qui relance l'observateur
    if (compteur.textContent !== texte) compteur.textContent = texte;
  }
  if (!veilleQuestions.signalees) marquerTitreOnglet(nombre);
}

/**
 * Considère les nouvelles questions comme vues dès que vous revenez sur la liste. Tant que
 * vous êtes absent, elles restent signalées d'une actualisation à l'autre. Le repère de
 * ligne et le compteur demeurent jusqu'à la prochaine, pour vous laisser les retrouver.
 */
function marquerQuestionsVues() {
  if (veilleQuestions.signalees || !veilleQuestions.nouvelles.size) return;
  veilleQuestions.signalees = true;
  marquerTitreOnglet(0);
  retenirQuestionsVues(Array.from(veilleQuestions.nouvelles));
}

/**
 * Affiche la barre « Préparer les brouillons » lorsqu'une liste de fils est à l'écran, et
 * synchronise les pastilles existantes (F5).
 * Ne pose rien si la page ne contient aucun fil (paramètres, page vide), ni sur un profil :
 * les fils qu'il cite sont l'activité d'une personne, pas des questions à traiter.
 *
 * La barre est ancrée à l'écran par le dock, hors de la liste. Insérée avant la première ligne, elle
 * suivait la structure de chaque page de Google et changeait de place de l'une à l'autre.
 */
function initialiserPreGenerationListe() {
  const surProfil = /\/(user|profile)\//.test(window.location.pathname);
  const fils = surProfil ? [] : extraireFilsVisiblesDeLaListe();
  if (!fils.length) {
    retirerBarreListePreGeneration();
    return;
  }

  synchroniserPastillesDepuisCache(fils);

  if (document.getElementById('pe-list-pregen-bar')) {
    surveillerQuestions(fils);
    return;
  }

  const barre = document.createElement('div');
  barre.id = 'pe-list-pregen-bar';
  barre.className = 'pe-barre-liste';

  const btnPregen = document.createElement('button');
  btnPregen.id = 'pe-pregen-btn';
  btnPregen.type = 'button';
  btnPregen.className = 'pe-btn-action pe-btn-primaire';
  btnPregen.textContent = '⚡ ' + libelleUi('btnPrepareDrafts', 'Préparer les brouillons');
  btnPregen.addEventListener('click', (evt) => {
    if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
    executerPreGenerationListe();
  });

  const btnStop = document.createElement('button');
  btnStop.id = 'pe-pregen-stop-btn';
  btnStop.type = 'button';
  btnStop.className = 'pe-btn-action pe-btn-tonal';
  btnStop.hidden = true;
  btnStop.textContent = '⏹️ ' + libelleUi('btnStopPrepare', 'Arrêter');
  btnStop.addEventListener('click', (evt) => {
    if (evt && typeof evt.preventDefault === 'function') evt.preventDefault();
    if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
    demanderArretPreGeneration();
  });

  const statut = document.createElement('span');
  statut.id = 'pe-pregen-status';
  statut.className = 'pe-statut-liste';
  statut.setAttribute('aria-live', 'polite');

  barre.appendChild(btnPregen);
  barre.appendChild(btnStop);
  barre.appendChild(statut);

  const nouvelles = document.createElement('span');
  nouvelles.id = 'pe-new-questions';
  nouvelles.className = 'pe-statut-liste pe-nouvelles-questions';
  nouvelles.setAttribute('role', 'status');
  barre.appendChild(nouvelles);

  obtenirDock().appendChild(barre);

  surveillerQuestions(fils);
}

// Raccourcis clavier configurables (ex. Alt+1 à Alt+6) pour insérer une réponse type (F2).
//
// Gardés en mémoire : `preventDefault` n'agit que pendant l'événement. Lire le stockage
// avant de l'appeler laissait le navigateur écrire « ¡ » (Alt+1 sur macOS) dans l'éditeur.
const raccourcisEnMemoire = { charges: false, actifs: true, modeles: [] };

/**
 * Relit les modèles et le réglage d'activation des raccourcis.
 * @returns {Promise<void>}
 */
async function rechargerRaccourcis() {
  const cfg = await getStorage(['shortcutsEnabled']);
  const modeles = await globalThis.PE_MODELES.chargerModelesSync();
  raccourcisEnMemoire.actifs = !(cfg && cfg.shortcutsEnabled === false);
  raccourcisEnMemoire.modeles = modeles;
  raccourcisEnMemoire.charges = true;
}

if (globalThis.PE_MODELES && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  rechargerRaccourcis();
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changements) => {
      if (Object.keys(changements).some((k) => k === 'shortcutsEnabled' || k.startsWith('reponsesTypes'))) {
        rechargerRaccourcis();
      }
    });
  }

  document.addEventListener('keydown', async (event) => {
    if (!window.location || !window.location.pathname || !window.location.pathname.includes('/thread/')) return;
    if (!globalThis.PE_MODELES || typeof globalThis.PE_MODELES.raccourciDepuisEvenement !== 'function') return;

    const combinaison = globalThis.PE_MODELES.raccourciDepuisEvenement(event);
    if (!combinaison) return;

    // Frappe survenue avant la fin du premier chargement : mieux vaut tard que rien
    if (!raccourcisEnMemoire.charges) await rechargerRaccourcis();
    if (!raccourcisEnMemoire.actifs) return;

    const correspondant = raccourcisEnMemoire.modeles.find((m) => String(m.raccourci || '').toLowerCase() === combinaison.toLowerCase());
    if (!correspondant) return;

    if (typeof event.preventDefault === 'function') event.preventDefault();
    await appliquerModeleType(correspondant, false);
  });
}

/**
 * Crée le bouton principal s'il n'est pas déjà présent.
 */
function creerBoutonPrincipal() {
  if (document.getElementById('pe-tracker-btn')) {
    return;
  }

  const btn = document.createElement('button');
  btn.id = 'pe-tracker-btn';
  const libelleAuRepos = '🔎 ' + libelleUi('btnSourced', 'Réponse avec sources');
  btn.textContent = libelleAuRepos;
  btn.title = libelleUi('tipSourced', "Plus complet : recherche dans l'aide officielle et contrôle des liens, via votre WebApp. Le contenu reste à relire.");
  btn.type = 'button';
  
  btn.addEventListener('click', async () => {
    if (signalerPagePerimee()) return;
    btn.disabled = true;
    btn.innerHTML = '⏳ Analyse Gemini...';
    
    try {
      const storageData = await getStorage(['webappUrl', 'geminiApiKey', 'sharedSecret', 'referenceSite']);
      const webappUrl = storageData.webappUrl;
      const geminiApiKey = storageData.geminiApiKey || "";
      const sharedSecret = storageData.sharedSecret || "";
      const referenceSite = storageData.referenceSite || "";

      if (!webappUrl) {
        alert("Veuillez d'abord configurer l'URL de la WebApp Google Apps Script dans les options de l'extension (clic sur l'icône de l'extension dans Chrome).");
        btn.disabled = false;
        btn.textContent = libelleAuRepos;
        return;
      }

      if (!sharedSecret) {
        alert("Secret partagé manquant.\n\nGénérez-le dans Google Sheets via « 🛠️ Suivi PE > Ouvrir le panneau de contrôle », puis recopiez-le dans les options de l'extension.");
        btn.disabled = false;
        btn.textContent = libelleAuRepos;
        return;
      }

      const filDemande = idFilAffiche();

      // Une seule implémentation de l'extraction, partagée avec le parcours de relance.
      // Elle existait ici en double : toute correction de sélecteur devait être portée
      // aux deux endroits, et l'oubli n'était visible dans aucun test.
      const contexteFil = await attendreContexteBrouillon();
      if (!contexteFil.corps && !accepterTitreSeul()) return;
      const infos = extraireInfosThread();
      const { title, author, product } = infos;
      // La carte de l'auteur d'origine prime : le premier bloc de la page peut être une réponse
      const details = infos.content.slice(infos.corps.length);
      const content = (contexteFil.corps.endsWith(details) ? contexteFil.corps : contexteFil.corps + details).substring(0, MAX_CONTENT);

      const payload = {
        title: title,
        url: window.location.href,
        author: author,
        product: product,
        content: content,
        apiKey: geminiApiKey,
        referenceSite: referenceSite,
        secret: sharedSecret
      };

      console.log("📡 Transmission au Service Worker (" + content.length + " caractères de contenu)");

      let response;
      try {
        response = await sendMessage({
          action: 'sendToWebapp',
          webappUrl: webappUrl,
          payload: payload
        });
      } catch (msgErr) {
        console.error("Erreur de communication avec l'extension :", msgErr);
        if (msgErr.message && msgErr.message.includes('invalidated')) {
          alert("L'extension a été rechargée. Veuillez simplement rafraîchir cette page (F5) et cliquer à nouveau sur le bouton.");
        } else {
          alert("Erreur de communication avec l'extension Chrome : " + (msgErr.message || msgErr));
        }
        btn.disabled = false;
        btn.textContent = libelleAuRepos;
        return;
      }

      console.log("Réponse reçue :", response);

      const data = (response && response.success && response.data) ? response.data : null;
      verifierVersionBackend(data);

      // `data` absent = échec de transport : la WebApp n'a pas répondu en JSON.
      // Ce cas était auparavant traité comme un succès, et la page d'erreur HTML de
      // Google atterrissait dans le champ de réponse du forum.
      if (!data || data.status === 'error') {
        alert("La demande n'a pas abouti.\n\n" + messageEchec_(response));
        btn.innerHTML = '❌ Échec';
        etatBouton(btn, 'erreur');
        return;
      }

      if (idFilAffiche() !== filDemande) {
        alert("Vous avez changé de fil pendant la génération.\n\nLa proposition n'a pas été insérée : elle répond à la question précédente.");
        return;
      }

      const summaryText = data ? (data.summary || "") : "";

      // Avertir AVANT relecture quand la proposition ne doit pas être publiée telle quelle.
      // C'est ce garde-fou qui évite de poster une procédure générique sur une question
      // à laquelle il manque un élément (source de données, message d'erreur, version...).
      if (data && data.truncated) {
        alert("❌ Réponse incomplète\n\nLa génération s'est interrompue en cours de rédaction, même après une relance avec un budget doublé.\n\nLe texte n'a pas été placé dans le champ de réponse pour éviter toute publication accidentelle : il a été copié dans le presse-papier. Relancez l'analyse ou rédigez la réponse à la main.");
      } else if (data && data.replyStatus === 'CLARIFICATION') {
        alert("⚠️ Informations insuffisantes\n\nCe thread ne contient pas les éléments nécessaires pour une réponse fiable.\n\nGemini a rédigé une demande de précisions plutôt qu'une procédure : une procédure générique serait plausible mais inapplicable.");
      } else if (data && data.replyStatus === 'HORS_SUJET') {
        alert("⚠️ Demande hors sujet\n\nRelisez entièrement la proposition avant toute publication.");
      } else if (data && data.uiPathUnsourced) {
        alert("⚠️ Chemin d'interface non sourcé\n\nLa réponse décrit une suite d'étapes (« cliquez sur… puis sélectionnez… ») sans qu'aucune source n'ait été consultée : les libellés viennent de la mémoire du modèle, donc d'un état passé de l'interface.\n\nVérifiez chaque nom de menu dans l'interface réelle avant de publier. Les options Google sont fréquemment renommées, déplacées ou supprimées.");
      } else if (data && data.confidence === 'FAIBLE') {
        alert("⚠️ Confiance faible\n\nGemini signale qu'il extrapole sur cette réponse. Vérifiez chaque affirmation avant de publier.");
      }

      if (globalThis.PE_MODELES && globalThis.PE_MODELES.evoqueLectureIncomplete(summaryText, title + '\n' + content)) {
        alert("⚠️ Phrase à retirer\n\nLa proposition dit au demandeur que son message est incomplet ou mal affiché. C'est une limite de lecture de l'outil : supprimez cette phrase avant de publier.");
      }

      if (summaryText && data && data.truncated) {
        // Une phrase coupée en plein milieu ne doit pas atterrir dans le champ de
        // réponse : le risque de la publier par réflexe est trop élevé.
        try { await navigator.clipboard.writeText(summaryText); } catch (clipErr) { /* presse-papier indisponible */ }
        btn.innerHTML = '❌ Réponse incomplète';
        etatBouton(btn, 'erreur');
      } else if (summaryText) {
        const reponsePlacee = await injecterReponse(summaryText);

        if (reponsePlacee) {
          btn.innerHTML = '✅ Réponse placée';
          etatBouton(btn, 'succes');
          // Amorcer la mémoire avec le texte injecté : elle sert de repère pour situer
          // votre message dans le fil si une relance arrive ensuite.
          contenuEditeurMemorise = summaryText.trim();
        } else {
          try {
            await navigator.clipboard.writeText(summaryText);
            btn.innerHTML = '✅ Réponse copiée 📋';
            etatBouton(btn, 'succes');
            alert("Le champ de réponse n'a pas pu être ouvert.\n\nLa proposition a été copiée dans votre presse-papier.");
          } catch (clipErr) {
            btn.innerHTML = '⚠️ Réponse non placée';
            etatBouton(btn, 'alerte');
          }
        }
      } else {
        btn.innerHTML = '⚠️ Aucune réponse générée';
        etatBouton(btn, 'alerte');
      }

    } catch (globalError) {
      console.error("Erreur fatale dans le script de l'extension :", globalError);
      btn.innerHTML = '❌ Erreur Script';
      etatBouton(btn, 'erreur');
    } finally {
      setTimeout(() => {
        btn.textContent = libelleAuRepos;
        etatBouton(btn, null);
        btn.disabled = false;
      }, 4000);
    }
  });

  obtenirDock().appendChild(btn);
}

// ============================================================================
// Actualisation périodique de la page
// ============================================================================

const INACTIVITE_AVANT_ACTUALISATION_MS = 2 * 60 * 1000;
const CADENCE_VERIFICATION_ACTUALISATION_MS = 30 * 1000;

// Le réglage est gardé en mémoire : après une mise à jour de l'extension, le stockage
// n'est plus lisible, alors que c'est le moment où actualiser est le plus utile.
const etatActualisation = { minutes: 0, ouverteLe: Date.now(), activiteLe: Date.now() };

/**
 * Relit l'intervalle d'actualisation choisi dans les options.
 * @returns {Promise<void>}
 */
async function chargerReglageActualisation() {
  const { autoRefreshMinutes } = await getStorage(['autoRefreshMinutes']);
  etatActualisation.minutes = typeof autoRefreshMinutes === 'number'
    ? autoRefreshMinutes
    : globalThis.PE_MODELES.ACTUALISATION_DEFAUT_MIN;
}

/**
 * Indique si actualiser maintenant couperait un traitement ou ferait perdre un texte.
 * @returns {boolean}
 */
function traitementOuSaisieEnCours() {
  if (generationBrouillonEnCours || preGenerationEnCours) return true;

  // Les boutons passant par la WebApp sont désactivés le temps de leur traitement
  if (['pe-tracker-btn', 'pe-followup-btn'].some((id) => (document.getElementById(id) || {}).disabled)) return true;
  if (document.getElementById('pe-confirm-overwrite')) return true;

  const menu = document.getElementById('pe-templates-menu');
  if (menu && !menu.hidden) return true;

  // Tout champ rédactionnel compte, visible ou non. Le champ de recherche est laissé de
  // côté : rempli en permanence sur une liste filtrée, il bloquerait toute actualisation.
  const editeur = trouverEditeurReponse();
  return Array.from(document.querySelectorAll('[contenteditable="true"], textarea'))
    .concat(editeur ? [editeur] : [])
    .some((champ) => lireTexteEditeur(champ).length > 0);
}

/**
 * Actualise la page si l'intervalle est écoulé, ou si l'extension a été mise à jour, et
 * seulement au repos. Sinon rien n'est perdu : la vérification suivante réessaiera.
 * @param {number} maintenant
 * @returns {boolean} true si l'actualisation est lancée
 */
function actualiserSiPossible(maintenant) {
  if (!(etatActualisation.minutes > 0)) return false;

  const pagePerimee = !!idExtensionAuChargement && !(chrome.runtime && chrome.runtime.id);
  const echue = maintenant - etatActualisation.ouverteLe >= etatActualisation.minutes * 60 * 1000;
  if (!echue && !pagePerimee) return false;
  if (maintenant - etatActualisation.activiteLe < INACTIVITE_AVANT_ACTUALISATION_MS) return false;
  if (traitementOuSaisieEnCours()) return false;

  window.location.reload();
  return true;
}

if (globalThis.PE_MODELES && typeof setInterval === 'function') {
  chargerReglageActualisation();
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changements) => {
      if (changements.autoRefreshMinutes) chargerReglageActualisation();
    });
  }
  // En capture : la Console interrompt la propagation de certains événements
  ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll'].forEach((type) => {
    document.addEventListener(type, () => {
      etatActualisation.activiteLe = Date.now();
      marquerQuestionsVues();
    }, { capture: true, passive: true });
  });
  setInterval(() => actualiserSiPossible(Date.now()), CADENCE_VERIFICATION_ACTUALISATION_MS);
}

/**
 * Point d'entrée, appelé au chargement puis à chaque mutation du DOM.
 *
 * La création du bouton principal est distincte de l'analyse du fil : la première
 * n'a lieu qu'une fois, la seconde doit pouvoir se répéter tant que la Community
 * Console n'a pas fini de construire sa page. Les réunir sous une même garde
 * empêchait toute réévaluation dès le bouton posé.
 */
// Dernière adresse observée. La Community Console est une application monopage :
// on passe d'un fil à l'autre sans rechargement, et rien ne signale le changement.
// Laissée vide au chargement, et non lue depuis window.location : un script de contenu
// ne doit rien exiger de l'environnement avant d'être appelé. Le premier passage dans
// initTracker établit la référence, et la remise à zéro qu'il déclenche est sans effet
// puisque rien n'a encore été posé.
let derniereUrl = '';

/**
 * Remet à zéro tout ce qui décrit le fil courant.
 *
 * Sans cela, l'analyse d'un fil restait valable pour le suivant : `analyseTerminee`
 * demeurant à true, le bouton de relance n'était jamais réévalué et conservait la
 * décision prise sur le fil précédent.
 */
function reinitialiserEtatDuFil() {
  retirerDock();
  retirerBarreListePreGeneration();
  if (preGenerationEnCours) {
    demanderArretPreGeneration();
  }
  contenuEditeurMemorise = '';
  brouillonDejaInsereSurCeFil = false;
  generationBrouillonEnCours = false;
  filDejaRepondu = false;
  if (veilleQuestions.nouvelles.size) marquerTitreOnglet(0);
  Object.assign(veilleQuestions, { cle: '', vues: null, nouvelles: new Set(), signalees: false });
  diagnosticAffiche = false;
  tentativesDiagnostic = 0;
  analyseTerminee = false;
  boutonRelanceEnCours = false;
}

function initTracker() {
  if (window.location.href !== derniereUrl) {
    derniereUrl = window.location.href;
    reinitialiserEtatDuFil();
  }

  if (!window.location.pathname.includes('/thread/')) {
    // Hors d'un fil ouvert : retirer les boutons de fil, et proposer F5 uniquement si
    // la page affiche une liste de fils visibles.
    retirerBoutonsDeFil();
    initialiserPreGenerationListe();
    return;
  }

  retirerBarreListePreGeneration();
  creerBoutonPrincipal();
  creerBarreBrouillon();
  if (analyseTerminee) programmerVerificationReponse();
  else masquerBrouillonsSiDejaRepondu();

  // L'analyse s'arrête d'elle-même une fois le fil lu, ou le quota d'essais épuisé :
  // elle lit beaucoup de `innerText`, ce qui force un recalcul de mise en page.
  if (analyseTerminee) return;

  afficherBoutonRelance();
  diagnostiquerUneFois();
}

// Observation DOM pour la gestion SPA.
// Throttle et non debounce : sur une page qui mute en continu (horodatages relatifs,
// indicateurs de présence), un debounce se réarme indéfiniment et le bouton n'apparaît jamais.
let throttleTimer = null;
const observer = new MutationObserver(() => {
  if (throttleTimer) return;
  initTracker();
  throttleTimer = setTimeout(() => {
    throttleTimer = null;
  }, 300);
});

observer.observe(document.body, { childList: true, subtree: true });

// Lancement initial
setTimeout(initTracker, 1500);

// Le rendu de la Community Console peut s'achever bien après le chargement, sans
// qu'aucune mutation ne relance l'observateur. Ces reprises différées couvrent ce cas.
setTimeout(initTracker, 4000);
setTimeout(initTracker, 9000);
