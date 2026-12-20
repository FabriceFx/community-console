/**
 * Logique de la page d'options complète de l'extension (§5).
 *
 * - Clés API stockées exclusivement dans `chrome.storage.local` ;
 * - Réponses types stockées dans `chrome.storage.sync` avec export et import JSON ;
 * - Construction DOM pure sans `innerHTML` sur des données saisies (protection XSS).
 */
document.addEventListener('DOMContentLoaded', async () => {
  const i18n = globalThis.PE_I18N;
  const libModeles = globalThis.PE_MODELES;

  if (i18n && typeof i18n.traduireDocument === 'function') {
    i18n.traduireDocument(document);
  }

  const providerSelect = document.getElementById('aiProvider');
  const modelInput = document.getElementById('aiModel');
  const geminiKeyInput = document.getElementById('geminiApiKey');
  const claudeKeyInput = document.getElementById('claudeApiKey');
  const toggleGeminiBtn = document.getElementById('toggleGeminiKey');
  const toggleClaudeBtn = document.getElementById('toggleClaudeKey');
  const testBtn = document.getElementById('testConnectionBtn');
  const testStatus = document.getElementById('testConnectionStatus');
  const dailyCallsEl = document.getElementById('dailyCallsValue');

  const systemPromptInput = document.getElementById('systemPrompt');
  const resetPromptBtn = document.getElementById('resetPromptBtn');

  const peSignatureInput = document.getElementById('peSignature');
  const closingFormulaFrInput = document.getElementById('closingFormulaFr');
  const closingFormulaEnInput = document.getElementById('closingFormulaEn');

  const templatesContainer = document.getElementById('templatesContainer');
  const addTemplateBtn = document.getElementById('addTemplateBtn');
  const resetTemplatesBtn = document.getElementById('resetTemplatesBtn');
  const exportTemplatesBtn = document.getElementById('exportTemplatesBtn');
  const importTemplatesBtn = document.getElementById('importTemplatesBtn');
  const importTemplatesFile = document.getElementById('importTemplatesFile');

  const peDisplayNameInput = document.getElementById('peDisplayName');
  const callDelayInput = document.getElementById('callDelayMs');
  const autoRefreshInput = document.getElementById('autoRefreshMinutes');
  const shortcutsEnabledInput = document.getElementById('shortcutsEnabled');
  const clearCacheBtn = document.getElementById('clearCacheBtn');
  const cacheStatus = document.getElementById('cacheStatus');

  const saveOptionsBtn = document.getElementById('saveOptionsBtn');
  const globalSaveStatus = document.getElementById('globalSaveStatus');

  // Mémorise le modèle propre à chaque fournisseur lorsqu'on bascule le menu déroulant
  const modelesParFournisseur = {
    gemini: libModeles.MODELES_IA_DEFAUT.gemini,
    claude: libModeles.MODELES_IA_DEFAUT.claude
  };

  /**
   * Affiche un message d'état accessible avec coloration succès/erreur.
   * @param {HTMLElement} cible
   * @param {string} texte
   * @param {boolean} estErreur
   */
  function afficherStatut(cible, texte, estErreur) {
    if (!cible) return;
    cible.textContent = texte;
    cible.className = 'inline-status ' + (estErreur ? 'ko' : 'ok');
  }

  /**
   * Associe un bouton œil (👁️/🙈) à un champ de clé API masqué.
   * @param {HTMLElement} bouton
   * @param {HTMLInputElement} champ
   */
  function cablerMasquage(bouton, champ) {
    if (!bouton || !champ) return;
    bouton.addEventListener('click', () => {
      const masque = champ.type === 'password';
      champ.type = masque ? 'text' : 'password';
      bouton.textContent = masque ? '🙈' : '👁️';
    });
  }

  cablerMasquage(toggleGeminiBtn, geminiKeyInput);
  cablerMasquage(toggleClaudeBtn, claudeKeyInput);

  /**
   * Construit les cartes d'édition des modèles de réponses types dans le DOM.
   * @param {Array<{id: string, titre: string, raccourci: string, contenu: string}>} liste
   */
  function afficherModeles(liste) {
    templatesContainer.textContent = '';

    liste.forEach((modele, index) => {
      const bloc = document.createElement('div');
      bloc.className = 'template-item';
      bloc.dataset.templateId = modele.id || ('modele-' + (index + 1));

      const entete = document.createElement('div');
      entete.className = 'template-item-header';

      // Champ Titre
      const divTitre = document.createElement('div');
      const lblTitre = document.createElement('label');
      const idTitre = 'tpl_title_' + index;
      lblTitre.setAttribute('for', idTitre);
      lblTitre.textContent = 'Titre du modèle';
      const inpTitre = document.createElement('input');
      inpTitre.type = 'text';
      inpTitre.id = idTitre;
      inpTitre.className = 'tpl-title';
      inpTitre.value = modele.titre || '';
      divTitre.appendChild(lblTitre);
      divTitre.appendChild(inpTitre);

      // Champ Raccourci
      const divRaccourci = document.createElement('div');
      const lblRaccourci = document.createElement('label');
      const idRaccourci = 'tpl_shortcut_' + index;
      lblRaccourci.setAttribute('for', idRaccourci);
      lblRaccourci.textContent = 'Raccourci';
      const inpRaccourci = document.createElement('input');
      inpRaccourci.type = 'text';
      inpRaccourci.id = idRaccourci;
      inpRaccourci.className = 'tpl-shortcut';
      inpRaccourci.placeholder = 'ex. Alt+1';
      inpRaccourci.value = modele.raccourci || '';
      divRaccourci.appendChild(lblRaccourci);
      divRaccourci.appendChild(inpRaccourci);

      // Bouton Supprimer
      const btnSuppr = document.createElement('button');
      btnSuppr.type = 'button';
      btnSuppr.className = 'btn btn-danger';
      btnSuppr.textContent = 'Supprimer';
      btnSuppr.addEventListener('click', () => {
        if (templatesContainer.querySelectorAll('.template-item').length <= 1) {
          afficherStatut(globalSaveStatus, 'Conservez au moins un modèle dans la bibliothèque.', true);
          return;
        }
        bloc.remove();
      });

      entete.appendChild(divTitre);
      entete.appendChild(divRaccourci);
      entete.appendChild(btnSuppr);

      // Zone Contenu
      const divContenu = document.createElement('div');
      const lblContenu = document.createElement('label');
      const idContenu = 'tpl_body_' + index;
      lblContenu.setAttribute('for', idContenu);
      lblContenu.textContent = 'Texte de la réponse type';
      const txtContenu = document.createElement('textarea');
      txtContenu.id = idContenu;
      txtContenu.rows = 6;
      txtContenu.className = 'tpl-body';
      txtContenu.value = modele.contenu || '';
      divContenu.appendChild(lblContenu);
      divContenu.appendChild(txtContenu);

      bloc.appendChild(entete);
      bloc.appendChild(divContenu);
      templatesContainer.appendChild(bloc);
    });
  }

  /**
   * Collecte les modèles actuellement saisis dans l'éditeur DOM.
   * @returns {Array<{id: string, titre: string, raccourci: string, contenu: string}>}
   */
  function collecterModelesSaisis() {
    const blocs = Array.from(templatesContainer.querySelectorAll('.template-item'));
    const bruts = blocs.map((bloc, idx) => ({
      id: bloc.dataset.templateId || ('modele-' + (idx + 1)),
      titre: (bloc.querySelector('.tpl-title') || {}).value || '',
      raccourci: (bloc.querySelector('.tpl-shortcut') || {}).value || '',
      contenu: (bloc.querySelector('.tpl-body') || {}).value || ''
    }));
    return libModeles.validerListeModeles(bruts);
  }

  // Chargement initial depuis chrome.storage.local et chrome.storage.sync
  chrome.storage.local.get([
    'aiProvider',
    'aiModel',
    'geminiModel',
    'claudeModel',
    'geminiApiKey',
    'claudeApiKey',
    'systemPrompt',
    'peSignature',
    'closingFormulaFr',
    'closingFormulaEn',
    'peDisplayName',
    'callDelayMs',
    'autoRefreshMinutes',
    'shortcutsEnabled'
  ], (cfg) => {
    const c = cfg || {};
    const fournisseur = c.aiProvider === 'claude' ? 'claude' : 'gemini';
    modelesParFournisseur.gemini = c.geminiModel || (fournisseur === 'gemini' && c.aiModel) || libModeles.MODELES_IA_DEFAUT.gemini;
    modelesParFournisseur.claude = c.claudeModel || (fournisseur === 'claude' && c.aiModel) || libModeles.MODELES_IA_DEFAUT.claude;

    providerSelect.value = fournisseur;
    modelInput.value = modelesParFournisseur[fournisseur];
    modelInput.placeholder = libModeles.MODELES_IA_DEFAUT[fournisseur];

    if (c.geminiApiKey) geminiKeyInput.value = c.geminiApiKey;
    if (c.claudeApiKey) claudeKeyInput.value = c.claudeApiKey;
    systemPromptInput.value = c.systemPrompt || libModeles.PROMPT_SYSTEME_DEFAUT;
    if (peSignatureInput) peSignatureInput.value = c.peSignature || '';
    if (closingFormulaFrInput) {
      closingFormulaFrInput.value = c.closingFormulaFr !== undefined
        ? c.closingFormulaFr
        : libModeles.FORMULES_POLITESSE_DEFAUT.fr;
    }
    if (closingFormulaEnInput) {
      closingFormulaEnInput.value = c.closingFormulaEn !== undefined
        ? c.closingFormulaEn
        : libModeles.FORMULES_POLITESSE_DEFAUT.en;
    }
    if (c.peDisplayName) peDisplayNameInput.value = c.peDisplayName;
    callDelayInput.value = typeof c.callDelayMs === 'number' ? c.callDelayMs : libModeles.PAUSE_APPELS_DEFAUT_MS;
    autoRefreshInput.value = typeof c.autoRefreshMinutes === 'number' ? c.autoRefreshMinutes : libModeles.ACTUALISATION_DEFAUT_MIN;
    shortcutsEnabledInput.checked = c.shortcutsEnabled !== false;

    // Si la signature a été synchronisée depuis un autre poste via sync mais pas encore en local
    if (chrome.storage.sync && c.peSignature === undefined && c.closingFormulaFr === undefined) {
      chrome.storage.sync.get(['peSignature', 'closingFormulaFr', 'closingFormulaEn'], (syncCfg) => {
        const sc = syncCfg || {};
        if (peSignatureInput && sc.peSignature) peSignatureInput.value = sc.peSignature;
        if (closingFormulaFrInput && sc.closingFormulaFr !== undefined) closingFormulaFrInput.value = sc.closingFormulaFr;
        if (closingFormulaEnInput && sc.closingFormulaEn !== undefined) closingFormulaEnInput.value = sc.closingFormulaEn;
      });
    }
  });

  const modelesInitiaux = await libModeles.chargerModelesSync();
  afficherModeles(modelesInitiaux);

  // Lecture du compteur d'appels du jour auprès du Service Worker
  chrome.runtime.sendMessage({ action: 'lireCompteurQuotidien' }, (rep) => {
    if (rep && rep.success && typeof rep.dailyCalls === 'number') {
      dailyCallsEl.textContent = String(rep.dailyCalls);
    }
  });

  // Bascule entre Gemini et Claude sans perdre le nom de modèle de l'autre fournisseur
  let fournisseurCourant = 'gemini';
  providerSelect.addEventListener('focus', () => {
    fournisseurCourant = providerSelect.value;
  });
  providerSelect.addEventListener('change', () => {
    modelesParFournisseur[fournisseurCourant] = modelInput.value.trim() || libModeles.MODELES_IA_DEFAUT[fournisseurCourant];
    fournisseurCourant = providerSelect.value;
    modelInput.value = modelesParFournisseur[fournisseurCourant] || libModeles.MODELES_IA_DEFAUT[fournisseurCourant];
    modelInput.placeholder = libModeles.MODELES_IA_DEFAUT[fournisseurCourant];
  });

  // Rétablir le prompt système par défaut
  resetPromptBtn.addEventListener('click', () => {
    systemPromptInput.value = libModeles.PROMPT_SYSTEME_DEFAUT;
    afficherStatut(globalSaveStatus, 'Prompt par défaut rétabli (pensez à enregistrer).', false);
  });

  // Ajouter un modèle vierge
  addTemplateBtn.addEventListener('click', () => {
    const actuels = Array.from(templatesContainer.querySelectorAll('.template-item')).map((bloc, idx) => ({
      id: bloc.dataset.templateId || ('modele-' + (idx + 1)),
      titre: (bloc.querySelector('.tpl-title') || {}).value || ('Nouveau modèle ' + (idx + 1)),
      raccourci: (bloc.querySelector('.tpl-shortcut') || {}).value || '',
      contenu: (bloc.querySelector('.tpl-body') || {}).value || 'Bonjour {prenom},\n\n'
    }));
    actuels.push({
      id: 'modele-perso-' + Date.now(),
      titre: (actuels.length + 1) + '. Nouveau modèle',
      raccourci: '',
      contenu: 'Bonjour {prenom},\n\n'
    });
    afficherModeles(actuels);
  });

  // Rétablir les 6 modèles par défaut
  resetTemplatesBtn.addEventListener('click', () => {
    afficherModeles(libModeles.obtenirModelesParDefaut());
    afficherStatut(globalSaveStatus, 'Les 6 modèles par défaut ont été rétablis (pensez à enregistrer).', false);
  });

  // Export JSON
  exportTemplatesBtn.addEventListener('click', () => {
    try {
      const json = libModeles.exporterModelesJson(collecterModelesSaisis());
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const lien = document.createElement('a');
      lien.href = url;
      lien.download = 'reponses-types-community-console.json';
      lien.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      afficherStatut(globalSaveStatus, 'Export JSON téléchargé.', false);
    } catch (err) {
      afficherStatut(globalSaveStatus, err.message, true);
    }
  });

  // Import JSON
  importTemplatesBtn.addEventListener('click', () => {
    importTemplatesFile.value = '';
    importTemplatesFile.click();
  });

  importTemplatesFile.addEventListener('change', async () => {
    const fichier = importTemplatesFile.files && importTemplatesFile.files[0];
    if (!fichier) return;
    try {
      const texte = await fichier.text();
      const importes = libModeles.importerModelesJson(texte);
      afficherModeles(importes);
      await libModeles.sauvegarderModelesSync(importes);
      afficherStatut(globalSaveStatus, importes.length + ' modèle(s) importé(s) et synchronisé(s).', false);
    } catch (err) {
      afficherStatut(globalSaveStatus, 'Échec de l\'import : ' + err.message, true);
    }
  });

  // Tester la connexion IA en direct via le Service Worker
  testBtn.addEventListener('click', () => {
    const fournisseur = providerSelect.value === 'claude' ? 'claude' : 'gemini';
    const modele = modelInput.value.trim() || libModeles.MODELES_IA_DEFAUT[fournisseur];
    const cle = fournisseur === 'claude' ? claudeKeyInput.value.trim() : geminiKeyInput.value.trim();

    testBtn.disabled = true;
    afficherStatut(testStatus, 'Test en cours…', false);

    chrome.runtime.sendMessage({
      action: 'testerConnexion',
      provider: fournisseur,
      model: modele,
      apiKey: cle
    }, (rep) => {
      testBtn.disabled = false;
      if (!rep || !rep.success) {
        afficherStatut(testStatus, '❌ ' + ((rep && rep.error) || 'Échec de la connexion.'), true);
        return;
      }
      if (typeof rep.dailyCalls === 'number') {
        dailyCallsEl.textContent = String(rep.dailyCalls);
      }
      afficherStatut(testStatus, '✅ Connexion réussie (' + rep.model + ', ' + rep.latencyMs + ' ms).', false);
    });
  });

  // Vider le cache des brouillons
  clearCacheBtn.addEventListener('click', () => {
    clearCacheBtn.disabled = true;
    chrome.runtime.sendMessage({ action: 'viderCacheBrouillons', toutVider: true }, (rep) => {
      clearCacheBtn.disabled = false;
      const nb = (rep && typeof rep.removedCount === 'number') ? rep.removedCount : 0;
      afficherStatut(cacheStatus, i18n.t('optCacheCleared') + ' (' + nb + ')', false);
    });
  });

  // Enregistrer toutes les options
  saveOptionsBtn.addEventListener('click', async () => {
    saveOptionsBtn.disabled = true;
    try {
      const fournisseur = providerSelect.value === 'claude' ? 'claude' : 'gemini';
      const modeleSaisi = modelInput.value.trim() || libModeles.MODELES_IA_DEFAUT[fournisseur];
      modelesParFournisseur[fournisseur] = modeleSaisi;

      const modelesValides = collecterModelesSaisis();
      const pause = Math.max(500, Math.min(30000, parseInt(callDelayInput.value, 10) || libModeles.PAUSE_APPELS_DEFAUT_MS));
      callDelayInput.value = String(pause);
      // 0 est un choix (« jamais »), pas une absence : seule une saisie illisible rend le défaut
      const minutesSaisies = parseInt(autoRefreshInput.value, 10);
      const actualisation = Number.isNaN(minutesSaisies)
        ? libModeles.ACTUALISATION_DEFAUT_MIN
        : Math.max(0, Math.min(240, minutesSaisies));
      autoRefreshInput.value = String(actualisation);

      const signatureVal = peSignatureInput ? peSignatureInput.value.trim() : '';
      const formuleFrVal = closingFormulaFrInput ? closingFormulaFrInput.value.trim() : libModeles.FORMULES_POLITESSE_DEFAUT.fr;
      const formuleEnVal = closingFormulaEnInput ? closingFormulaEnInput.value.trim() : libModeles.FORMULES_POLITESSE_DEFAUT.en;

      await new Promise((resolve, reject) => {
        chrome.storage.local.set({
          aiProvider: fournisseur,
          aiModel: modeleSaisi,
          geminiModel: modelesParFournisseur.gemini,
          claudeModel: modelesParFournisseur.claude,
          geminiApiKey: geminiKeyInput.value.trim(),
          claudeApiKey: claudeKeyInput.value.trim(),
          systemPrompt: systemPromptInput.value.trim() || libModeles.PROMPT_SYSTEME_DEFAUT,
          peSignature: signatureVal,
          closingFormulaFr: formuleFrVal,
          closingFormulaEn: formuleEnVal,
          peDisplayName: peDisplayNameInput.value.trim(),
          callDelayMs: pause,
          autoRefreshMinutes: actualisation,
          shortcutsEnabled: shortcutsEnabledInput.checked
        }, () => {
          if (chrome.runtime && chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve();
          }
        });
      });

      if (chrome.storage.sync) {
        await new Promise((resolve) => {
          chrome.storage.sync.set({
            peSignature: signatureVal,
            closingFormulaFr: formuleFrVal,
            closingFormulaEn: formuleEnVal
          }, () => resolve());
        });
      }

      await libModeles.sauvegarderModelesSync(modelesValides);
      afficherStatut(globalSaveStatus, '✅ ' + i18n.t('optSavedSuccess'), false);
    } catch (err) {
      afficherStatut(globalSaveStatus, '❌ ' + err.message, true);
    } finally {
      saveOptionsBtn.disabled = false;
    }
  });
});
