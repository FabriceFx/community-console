/**
 * Registre centralisé des sélecteurs DOM de la Console de la Communauté d'aide Google,
 * assorti de la barrière anti-publication.
 *
 * Règle de maintenance :
 * 1. Toujours placer en tête les sélecteurs sémantiques stables (`aria-label`, `role`,
 *    `contenteditable`, attributs `href` structurels) avant les classes `scTailwind*`
 *    issues de la compilation Google, susceptibles de changer sans préavis.
 * 2. Toute mise à jour de sélecteur consécutive à une évolution de la Console se fait
 *    exclusivement dans cet objet `PE_SELECTEURS`.
 */
(function (racine) {
  const SELECTEURS = {
    // Zone de saisie de la réponse (contenteditable géré par le framework de la Console)
    editeurReponse: [
      '[contenteditable="true"][role="textbox"]',
      '[role="textbox"][contenteditable="true"]',
      '[contenteditable="true"][aria-label*="Répondre"]',
      '[contenteditable="true"][aria-label*="Reply"]',
      '[contenteditable="true"][aria-label*="réponse"]',
      '[contenteditable="true"][aria-label*="reply"]',
      '.scTailwindEditorEditorcontent [contenteditable="true"]',
      '.editor-content [contenteditable="true"]',
      '[contenteditable="true"]',
      '[role="textbox"]',
      'textarea'
    ],

    // Ouverture de l'éditeur : avec `flecheLigne`, seul élément de Google que l'extension
    // est autorisée à actionner
    boutonRepondre: [
      'button[aria-label*="Répondre"]',
      'button[aria-label*="Reply"]',
      '[role="button"][aria-label*="Répondre"]',
      '[role="button"][aria-label*="Reply"]',
      '[data-stats-id="reply-button"]',
      '.scTailwindThreadPostReplybutton',
      '.scTailwindThreadQuestionQuestioncardreply-button',
      '.scTailwindThreadPost_footerReplybutton',
      'button.reply-button',
      '.thread-reply-button',
      'a.reply-button'
    ],

    // Emplacements d'ancrage de la barre « Brouillon + Réponses types » dans le fil
    ancresBarreOutils: [
      '.scTailwindEditorEditorroot',
      '.scTailwindThreadQuestionQuestioncardactions',
      '.scTailwindThreadPost_footerRoot',
      '[data-stats-id="reply-button"]'
    ],

    // Lecture du fil : titre, auteur, produit, corps, détails techniques
    titreFil: [
      'h1',
      '[role="heading"][aria-level="1"]',
      '.scTailwindThreadQuestionQuestioncardtitle'
    ],

    liensProfilAuteur: 'a[href*="/community/user/"], a[href*="/profile/"], a[href*="/user/"]',

    nomAuteur: [
      '[data-stats-id="user-name"]',
      '.scTailwindThreadPost_headerUserinfoname',
      '.scTailwindUserUsername',
      '.user-name'
    ],

    produitForum: [
      'a[href^="/s/community/forum/"]',
      '.scTailwindThreadQuestionForumtitleroot'
    ],

    corpsMessage: [
      '[data-stats-id="post-content"]',
      '.scTailwindThreadPostcontentroot',
      '.scTailwindThreadMessageroot',
      '.thread-message-content',
      '.message-content'
    ],

    detailsQuestion: [
      '.scTailwindThreadQuestionQuestiondetailsdetails',
      '[aria-label*="Détails"]',
      '[aria-label*="Details"]'
    ],

    // Liste des fils (F5 – Pré-génération depuis les résultats « Aucune réponse »)
    liensFilListe: 'a[href*="/thread/"]',

    // Ce qui cite des fils sans être la liste : panneaux superposés (notifications…) et
    // texte d'une question dépliée
    horsListeFils: '[role="dialog"], ec-notification-card-content, ec-safe-html',

    // Zone du titre dans une ligne, où la Console pose ses propres badges
    zoneTitreLigne: '.title',
    titreLigne: '.title-text',

    // Le texte de la question n'existe dans la page que lorsque sa ligne est dépliée
    ligneFil: '[role="listitem"]',
    boutonDeplierLigne: '.expand-button',
    ligneDepliee: '.expanded',
    corpsLigneDepliee: 'ec-safe-html.body',

    // Compteurs d'une ligne : une réponse suggérée ou recommandée y remplace le mot
    // « réponse » par une icône
    compteursLigne: 'ec-thread-counts',
    reponseSignalee: '.suggested-answers, .suggested-icon, .recommended-icon',

    lignesFilListe: [
      '[role="listitem"]',
      '.scTailwindThreadListThreadrowroot',
      'article',
      'li',
      'tr'
    ],

    conteneursListeFils: [
      '[role="list"]',
      '.scTailwindThreadListThreadlistroot',
      'main'
    ]
  };

  // Motifs identifiant toute action publique formellement interdite à l'extension (§2) :
  // publier, envoyer, voter, recommander, marquer comme réponse, signaler, verrouiller.
  const MOTIF_ACTION_INTERDITE = new RegExp(
    '\\b(' +
    'publier|publish|post\\s+reply|post\\s+answer|post$|envoyer|send|submit|' +
    'voter|vote|upvote|downvote|j.aime|' +
    'recommander|recommend|helpful|utile|' +
    'marquer\\s+comme|mark\\s+as|meilleure\\s+r[ée]ponse|best\\s+answer|' +
    'signaler|report|abuse|supprimer|delete|verrouiller|lock' +
    ')\\b',
    'i'
  );

  // Motifs identifiant exclusivement l'ouverture d'une zone de rédaction locale
  const MOTIF_OUVERTURE_EDITEUR = /r[ée]pondre|reply|ajouter un commentaire|add a comment|commenter\b|^comment$/i;

  /**
   * Vérifie si un élément correspond à une action publique interdite (publication, vote, marquage...).
   * @param {HTMLElement} el
   * @returns {boolean}
   */
  function estActionPubliqueInterdite(el) {
    if (!el) return true;
    const typeAttr = String((el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
    if (typeAttr === 'submit') return true;
    // La propriété `type` d'un <button> sans attribut vaut « submit » par défaut : seule,
    // elle bloquerait « Répondre ». Elle n'envoie quelque chose que rattachée à un formulaire.
    if (!typeAttr && String(el.type || '').toLowerCase() === 'submit' && el.form) return true;

    const etiquette = [
      (el.innerText || el.textContent || ''),
      (el.getAttribute && el.getAttribute('aria-label')) || '',
      (el.getAttribute && el.getAttribute('data-stats-id')) || '',
      (el.getAttribute && el.getAttribute('title')) || ''
    ].join(' ').replace(/\s+/g, ' ').trim();

    if (MOTIF_ACTION_INTERDITE.test(etiquette)) return true;
    return false;
  }

  /**
   * Vérifie qu'un élément est strictement un déclencheur d'ouverture de l'éditeur
   * (« Répondre » ou « Ajouter un commentaire ») et jamais un bouton d'envoi ou de vote.
   *
   * @param {HTMLElement} el
   * @returns {boolean}
   */
  function estOuvertureEditeurAutorisee(el) {
    if (!el || estActionPubliqueInterdite(el)) return false;

    const etiquette = [
      (el.innerText || el.textContent || ''),
      (el.getAttribute && el.getAttribute('aria-label')) || '',
      (el.getAttribute && el.getAttribute('data-stats-id')) || ''
    ].join(' ').replace(/\s+/g, ' ').trim();

    return MOTIF_OUVERTURE_EDITEUR.test(etiquette);
  }

  /**
   * Actionne un bouton d'ouverture d'éditeur après contrôle strict de la règle anti-publication.
   * Lève une erreur explicite si l'élément ressemble de près ou de loin à une action publique.
   *
   * @param {HTMLElement} el Le bouton « Répondre » ou « Ajouter un commentaire »
   * @returns {boolean} true si le clic d'ouverture a été effectué
   */
  function cliquerOuvertureEditeurSeulement(el) {
    if (!estOuvertureEditeurAutorisee(el)) {
      throw new Error("Action bloquée par la règle anti-publication : seul le bouton d'ouverture de l'éditeur est autorisé.");
    }
    if (typeof el.click === 'function') {
      el.click();
    }
    return true;
  }

  /**
   * Déplie ou replie une ligne de la liste, seule façon d'y lire la question. L'action
   * reste dans la page : elle n'envoie rien et ne marque pas le fil comme lu.
   *
   * Reconnaît la flèche à ce qu'elle est, et non à ce qu'elle n'est pas : l'étoile et la
   * case à cocher voisines n'ont pas de libellé que le motif d'interdiction attraperait.
   *
   * @param {HTMLElement} icone L'icône de la flèche
   * @returns {boolean} true si le clic a été effectué
   */
  function cliquerFlecheLigneSeulement(icone) {
    const estLaFleche = !!icone &&
      String(icone.textContent || '').trim() === 'expand_more' &&
      !!icone.closest(SELECTEURS.boutonDeplierLigne) &&
      !!icone.closest(SELECTEURS.ligneFil) &&
      !icone.closest('a, [role="checkbox"]');
    if (!estLaFleche) {
      throw new Error("Action bloquée par la règle anti-publication : seule la flèche qui déplie une ligne est autorisée.");
    }
    icone.click();
    return true;
  }

  racine.PE_SELECTEURS = {
    SELECTEURS: SELECTEURS,
    MOTIF_ACTION_INTERDITE: MOTIF_ACTION_INTERDITE,
    MOTIF_OUVERTURE_EDITEUR: MOTIF_OUVERTURE_EDITEUR,
    estActionPubliqueInterdite: estActionPubliqueInterdite,
    estOuvertureEditeurAutorisee: estOuvertureEditeurAutorisee,
    cliquerOuvertureEditeurSeulement: cliquerOuvertureEditeurSeulement,
    cliquerFlecheLigneSeulement: cliquerFlecheLigneSeulement
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
