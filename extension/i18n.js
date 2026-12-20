/**
 * Utilitaires d'internationalisation FR/EN de l'extension.
 *
 * S'appuie en priorité sur `chrome.i18n.getMessage` (alimenté par `_locales/fr` et
 * `_locales/en`) et dispose d'un dictionnaire de repli embarqué pour les tests
 * unitaires exécutés hors navigateur.
 */
(function (racine) {
  const DICTIONNAIRE_REPLI = {
    fr: {
      btnDraft: 'Brouillon rapide',
      btnSourced: "Réponse avec sources",
      tipDraft: "Rapide : Gemini ou Claude répond de mémoire, sans recherche. Vérifiez les liens et les noms de menus.",
      tipSourced: "Plus complet : recherche dans l'aide officielle et contrôle des liens, via votre WebApp. Le contenu reste à relire.",
      btnDraftGenerating: 'Génération…',
      btnDraftInserted: 'Brouillon inséré',
      btnDraftRegenerate: 'Régénérer',
      btnTemplates: 'Réponses types',
      chkAdaptWithAi: "Adapter avec l'IA",
      confirmOverwriteTitle: "Un texte est déjà présent dans l'éditeur",
      confirmOverwriteBody: 'Voulez-vous remplacer le texte actuellement saisi dans le champ de réponse ?',
      confirmBtnReplace: 'Remplacer le texte actuel',
      confirmBtnRegenerate: 'Régénérer et remplacer',
      confirmBtnCancel: 'Annuler',
      warnEditorNotFound: 'Éditeur introuvable – mise à jour des sélecteurs nécessaire',
      warnReplyButtonNotFound: 'Bouton Répondre introuvable – mise à jour des sélecteurs nécessaire',
      errMissingKeyGemini: "Clé API Gemini manquante. Ouvrez les options de l'extension pour la configurer.",
      errMissingKeyClaude: "Clé API Claude manquante. Ouvrez les options de l'extension pour la configurer.",
      errInvalidKey: 'Clé API refusée par le fournisseur. Vérifiez votre clé dans les options.',
      errQuota: "Quota ou limite d'appels atteint (HTTP 429). Patientez quelques instants.",
      errTimeout: "Délai d'expiration dépassé (30 s). Vérifiez votre connexion ou réessayez.",
      errTabBusy: 'Une génération est déjà en cours sur cet onglet.',
      errNetwork: "Erreur réseau lors de l'appel au fournisseur d'IA.",
      optTitle: 'Options – Brouillons assistés par IA',
      optSubtitle: "Configurez votre fournisseur d'IA, votre prompt système et votre bibliothèque de réponses types. Aucune réponse n'est jamais publiée automatiquement.",
      optSectionProvider: "Fournisseur d'IA et modèle",
      optProviderLabel: 'Fournisseur actif',
      optModelLabel: 'Nom du modèle',
      optGeminiKeyLabel: 'Clé API Gemini (stockée localement)',
      optClaudeKeyLabel: 'Clé API Claude (stockée localement)',
      optDailyCalls: "Appels effectués aujourd'hui :",
      optBtnTestConnection: 'Tester la connexion',
      optSectionPrompt: 'Prompt système',
      optBtnResetPrompt: 'Rétablir par défaut',
      optSectionTemplates: 'Bibliothèque de réponses types',
      optTemplatesHint: 'Variables disponibles : {prenom}, {produit}, {langue}. Synchronisées via votre profil Chrome.',
      optBtnAddTemplate: 'Ajouter un modèle',
      optBtnResetTemplates: 'Rétablir les 6 modèles par défaut',
      optBtnExportJson: 'Exporter en JSON',
      optBtnImportJson: 'Importer un JSON',
      optSectionShortcuts: 'Raccourcis, cadence et cache',
      optDisplayNameLabel: "Nom d'affichage sur le forum (repérage des relances)",
      optDelayLabel: 'Pause entre les appels successifs (ms)',
      optBtnClearCache: 'Vider le cache des brouillons',
      optBtnSave: 'Enregistrer les options',
      optSavedSuccess: 'Options enregistrées.',
      optCacheCleared: 'Cache des brouillons vidé.',
      popupOpenOptions: 'Ouvrir toutes les options (modèles, prompt, test)',
      btnPrepareDrafts: 'Préparer les brouillons',
      btnStopPrepare: 'Arrêter',
      badgeDraftReady: 'brouillon prêt',
      btnInsertPrepared: 'Insérer le brouillon préparé',
      optSectionSignature: 'Formule de politesse et signature',
      optSignatureHint: 'Ajoutées automatiquement à la fin de chaque brouillon et réponse type. Vous pouvez saisir plusieurs formules (une par ligne) pour varier naturellement, ou laisser vide.',
      optSignatureNameLabel: 'Votre prénom ou signature en fin de message',
      optClosingFrLabel: 'Formule(s) de politesse (français)',
      optClosingEnLabel: 'Formule(s) de politesse (anglais)',
      pregenStopped: 'Préparation interrompue',
      errTruncated: "Brouillon incomplet : le modèle a atteint sa limite de longueur. Rien n'a été inséré, relancez la génération.",
      errInternalLeak: "Brouillon écarté : l'IA y disait au demandeur que son message était incomplet. Relancez « Brouillon rapide » depuis le fil.",
      warnReloadPage: "L'extension a été mise à jour : rechargez cette page (copiez d'abord votre texte en cours, s'il y en a un).",
      optAutoRefreshLabel: "Actualiser la page du forum toutes les (minutes, 0 = jamais)",
      optAutoRefreshHint: "Seulement après 2 minutes sans activité. Jamais pendant une génération, ni si un texte est en cours dans l'éditeur.",
      newUnanswered: "question(s) sans réponse pas encore vue(s)",
      warnThreadChanged: "Vous avez changé de fil pendant la génération : le brouillon n'a pas été inséré, il vous attend sur le fil d'origine.",
      confirmTitleOnly: "Le texte de la question n'a pas pu être lu sur cette page.\n\nGénérer quand même un brouillon à partir du seul titre ?",
      preparedFromExcerpt: "Préparé depuis la liste, d'après le titre et l'extrait seulement. Une fois inséré, « Régénérer » lit la question entière.",
      pregenNoExcerpt: "sans extrait lisible"
    },
    en: {
      btnDraft: 'Quick draft',
      btnSourced: "Sourced reply",
      tipDraft: "Fast: Gemini or Claude answers from memory, without searching. Check links and menu names.",
      tipSourced: "More thorough: searches official help and checks links, via your WebApp. Still review the content.",
      btnDraftGenerating: 'Generating…',
      btnDraftInserted: 'Draft inserted',
      btnDraftRegenerate: 'Regenerate',
      btnTemplates: 'Canned replies',
      chkAdaptWithAi: 'Adapt with AI',
      confirmOverwriteTitle: 'Text is already present in the editor',
      confirmOverwriteBody: 'Do you want to replace the text currently typed in the reply box?',
      confirmBtnReplace: 'Replace current text',
      confirmBtnRegenerate: 'Regenerate and replace',
      confirmBtnCancel: 'Cancel',
      warnEditorNotFound: 'Editor not found – selector update required',
      warnReplyButtonNotFound: 'Reply button not found – selector update required',
      errMissingKeyGemini: 'Missing Gemini API key. Open extension options to configure it.',
      errMissingKeyClaude: 'Missing Claude API key. Open extension options to configure it.',
      errInvalidKey: 'API key rejected by provider. Check your key in extension options.',
      errQuota: 'Quota or rate limit reached (HTTP 429). Please wait a moment and try again.',
      errTimeout: 'Request timed out (30s). Check your connection or try again.',
      errTabBusy: 'A draft generation is already running in this tab.',
      errNetwork: 'Network error while contacting the AI provider.',
      optTitle: 'Options – AI-Assisted Drafts',
      optSubtitle: 'Configure your AI provider, system prompt, and canned response library. Replies are never published automatically.',
      optSectionProvider: 'AI provider and model',
      optProviderLabel: 'Active provider',
      optModelLabel: 'Model name',
      optGeminiKeyLabel: 'Gemini API key (stored locally)',
      optClaudeKeyLabel: 'Claude API key (stored locally)',
      optDailyCalls: 'API calls today:',
      optBtnTestConnection: 'Test connection',
      optSectionPrompt: 'System prompt',
      optBtnResetPrompt: 'Reset to default',
      optSectionTemplates: 'Canned response library',
      optTemplatesHint: 'Available variables: {prenom}, {produit}, {langue}. Synced across your Chrome profile.',
      optBtnAddTemplate: 'Add template',
      optBtnResetTemplates: 'Reset 6 default templates',
      optBtnExportJson: 'Export JSON',
      optBtnImportJson: 'Import JSON',
      optSectionShortcuts: 'Shortcuts, pacing, and cache',
      optDisplayNameLabel: 'Forum display name (follow-up detection)',
      optDelayLabel: 'Delay between sequential calls (ms)',
      optBtnClearCache: 'Clear draft cache',
      optBtnSave: 'Save options',
      optSavedSuccess: 'Options saved.',
      optCacheCleared: 'Draft cache cleared.',
      popupOpenOptions: 'Open full options (templates, prompt, test)',
      btnPrepareDrafts: 'Prepare drafts',
      btnStopPrepare: 'Stop',
      badgeDraftReady: 'draft ready',
      btnInsertPrepared: 'Insert prepared draft',
      optSectionSignature: 'Closing formula and signature',
      optSignatureHint: 'Automatically appended to every draft and canned reply. Enter multiple lines to rotate randomly, or leave blank.',
      optSignatureNameLabel: 'Your first name or signature at end of post',
      optClosingFrLabel: 'Closing formula(s) (French)',
      optClosingEnLabel: 'Closing formula(s) (English)',
      pregenStopped: 'Preparation stopped',
      errTruncated: "Incomplete draft: the model hit its length limit. Nothing was inserted, please generate again.",
      errInternalLeak: "Draft discarded: the AI told the author their message was incomplete. Run “Quick draft” again from the thread.",
      warnReloadPage: "The extension was updated: reload this page (copy any text in progress first).",
      optAutoRefreshLabel: "Refresh the forum page every (minutes, 0 = never)",
      optAutoRefreshHint: "Only after 2 minutes without activity. Never during a generation, or while the editor contains text.",
      newUnanswered: "unanswered question(s) not seen yet",
      warnThreadChanged: "You switched threads during generation: the draft was not inserted; it is waiting on the original thread.",
      confirmTitleOnly: "The question text could not be read on this page.\n\nGenerate a draft from the title only?",
      preparedFromExcerpt: "Prepared from the list, using only the title and excerpt. Once inserted, “Regenerate” reads the full question.",
      pregenNoExcerpt: "without a readable excerpt"
    }
  };

  /**
   * Détermine le code de langue de l'interface ('fr' ou 'en') d'après le navigateur.
   * @returns {string}
   */
  function langueInterface() {
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
        const ui = String(chrome.i18n.getUILanguage() || '').toLowerCase();
        if (ui.startsWith('en')) return 'en';
        if (ui.startsWith('fr')) return 'fr';
      }
      if (typeof navigator !== 'undefined' && navigator.language) {
        return String(navigator.language).toLowerCase().startsWith('en') ? 'en' : 'fr';
      }
    } catch (e) {
      // Repli sur français par défaut
    }
    return 'fr';
  }

  /**
   * Récupère une chaîne traduite par sa clé.
   * @param {string} cle Clé du message dans messages.json
   * @param {string} [langueForcee] Code 'fr' ou 'en' optionnel (utile pour les tests)
   * @returns {string}
   */
  function t(cle, langueForcee) {
    if (!langueForcee) {
      try {
        if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
          const msg = chrome.i18n.getMessage(cle);
          if (msg) return msg;
        }
      } catch (e) {
        // Repli sur le dictionnaire embarqué
      }
    }
    const code = langueForcee === 'en' ? 'en' : (langueForcee === 'fr' ? 'fr' : langueInterface());
    const table = DICTIONNAIRE_REPLI[code] || DICTIONNAIRE_REPLI.fr;
    return table[cle] || DICTIONNAIRE_REPLI.fr[cle] || cle;
  }

  /**
   * Applique les traductions à tous les nœuds portant `data-i18n` ou `data-i18n-placeholder`.
   * @param {Document|HTMLElement} [conteneur]
   */
  function traduireDocument(conteneur) {
    const cible = conteneur || (typeof document !== 'undefined' ? document : null);
    if (!cible || !cible.querySelectorAll) return;

    Array.from(cible.querySelectorAll('[data-i18n]')).forEach((el) => {
      const cle = el.getAttribute('data-i18n');
      if (cle) el.textContent = t(cle);
    });

    Array.from(cible.querySelectorAll('[data-i18n-placeholder]')).forEach((el) => {
      const cle = el.getAttribute('data-i18n-placeholder');
      if (cle) el.setAttribute('placeholder', t(cle));
    });
  }

  racine.PE_I18N = {
    langueInterface: langueInterface,
    t: t,
    traduireDocument: traduireDocument,
    DICTIONNAIRE_REPLI: DICTIONNAIRE_REPLI
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
