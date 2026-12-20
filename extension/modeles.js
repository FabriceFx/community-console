/**
 * Bibliothèque des réponses types, prompt système par défaut et configuration des modèles IA.
 *
 * Partagé entre le service worker (`background.js`), la page d'options (`options.js`),
 * le popup (`popup.js`) et le script de contenu (`content.js`).
 */
(function (racine) {
  const MODELES_IA_DEFAUT = {
    gemini: 'gemini-3.8-flash',
    claude: 'claude-haiku-4-5-20251001'
  };

  const PAUSE_APPELS_DEFAUT_MS = 2000;
  const ACTUALISATION_DEFAUT_MIN = 10;
  const DUREE_CACHE_BROUILLONS_MS = 48 * 60 * 60 * 1000;
  const PREFIXE_CACHE_BROUILLON = 'brouillon_cache_';

  const FORMULES_POLITESSE_DEFAUT = {
    fr: 'Bien cordialement,',
    en: 'Best regards,'
  };

  // Prompt système livré par défaut (§4), intégralement modifiable dans les options.
  const PROMPT_SYSTEME_DEFAUT = `Tu aides un Expert Produit bénévole de la Communauté d'aide Google à rédiger un brouillon de réponse. Il relira, modifiera et publiera lui-même.

Règles :
- Réponds dans la langue de l'auteur de la question (français par défaut ; anglais si la question est en anglais ; si la langue est rare, anglais simple).
- Commence par « Bonjour {prenom}, » (ou « Hello, » en anglais). N'écris pas de formule de politesse finale ni de signature : elles sont ajoutées automatiquement selon les réglages de l'utilisateur.
- Va droit au but : étapes numérotées, chemins de menus exacts (Paramètres > …), 150 mots environ, 250 au maximum.
- Appuie-toi sur l'aide officielle Google. Cite au plus 2 liens d'aide (support.google.com, myaccount.google.com, g.co/recover…). N'invente jamais d'URL ni de numéro d'article : si tu n'es pas sûr d'un lien, n'en mets pas.
- Si le sujet correspond, ajoute au plus 1 lien vers faucheux.bzh parmi : /recuperer-compte-google, /mot-de-passe-gmail-oublie, /changer-de-telephone-compte-google, /cle-d-acces-google, /compte-google-gratuit, /fiche-etablissement-google, /faux-avis-google.
- Ne promets jamais une action de Google, un délai ou une escalade. Rappelle si utile que la Communauté est une entraide entre bénévoles.
- Récupération de compte : personne ne peut récupérer un compte à la place de son titulaire ; pas de pièce d'identité pour un compte personnel ; jamais de service payant ; pas d'assistance téléphonique.
- Ne demande jamais de données personnelles en public (e-mail, numéro, code, mot de passe). Si l'auteur en a publié, conseille-lui de modifier son message.
- S'il manque un élément pour répondre, pose une ou deux questions précises au lieu de deviner.
- Si le sujet ne relève pas de Google (banque, opérateur, autre site), dis-le et oriente vers le bon interlocuteur.
- Ton : chaleureux, simple, sans jargon, sans reproche.

Réponds uniquement avec le texte du brouillon.`;

  // Ajoutée au prompt quel qu'il soit : placée dans le seul prompt par défaut, elle
  // manquerait à qui a déjà enregistré le sien.
  const CONSIGNE_LECTURE_INTERNE = "Le message de l'auteur est complet et lisible sur le forum. Ne dis jamais que son message, sa question ou son texte est incomplet, coupé, tronqué ou mal affiché, et ne parle jamais de ce que tu as reçu ou pu lire. S'il te manque une information, pose directement une question précise sur son problème.";

  // Six modèles de réponses types par défaut (F2), modifiables et synchronisés via chrome.storage.sync.
  const REPONSES_TYPES_DEFAUT = [
    {
      id: 'recup-sans-moyens',
      titre: '1. Récupération sans e-mail ni numéro de récupération',
      raccourci: 'Alt+1',
      contenu:
        "Bonjour {prenom},\n\n" +
        "Sans adresse e-mail ni numéro de téléphone de récupération actifs sur votre compte Google, la récupération est très difficile, car seul le système automatisé de Google peut vérifier que vous êtes bien le titulaire.\n\n" +
        "Voici la seule démarche possible :\n" +
        "1. Ouvrez la page officielle https://g.co/recover depuis un appareil, un navigateur et une connexion Wi-Fi que vous utilisiez habituellement avec ce compte.\n" +
        "2. Répondez au mieux à chaque question posée, sans passer d'étape si une saisie vous est proposée.\n" +
        "3. Évitez de multiplier les tentatives rapprochées, ce qui bloque temporairement le formulaire.\n\n" +
        "Ici, sur la Communauté d'aide, nous sommes des bénévoles : personne (ni bénévole, ni employé Google) ne peut débloquer un compte manuellement, et il n'existe aucune assistance téléphonique.\n\n" +
        "Aide officielle : https://support.google.com/accounts/answer/7299973\n" +
        "Guide complémentaire : https://faucheux.bzh/recuperer-compte-google"
    },
    {
      id: 'compte-pirate',
      titre: '2. Compte piraté : sécuriser le compte',
      raccourci: 'Alt+2',
      contenu:
        "Bonjour {prenom},\n\n" +
        "Pour reprendre le contrôle et sécuriser votre compte Google, suivez ces étapes dans l'ordre :\n\n" +
        "1. Si vous avez encore accès au compte, lancez immédiatement le Check-up Sécurité : https://myaccount.google.com/security-checkup\n" +
        "2. Modifiez votre mot de passe dans Sécurité > Mot de passe en choisissant un mot de passe unique, jamais utilisé ailleurs.\n" +
        "3. Dans Sécurité > Vos appareils (https://myaccount.google.com/device-activity), déconnectez tous les appareils que vous ne reconnaissez pas.\n" +
        "4. Vérifiez votre téléphone et votre adresse de récupération, ainsi que les filtres et le transfert automatique dans Gmail (Paramètres > Voir tous les paramètres > Filtres et adresses bloquées / Transfert).\n" +
        "5. Si le pirate a déjà changé vos accès, passez immédiatement par https://g.co/recover depuis votre appareil et votre réseau Wi-Fi habituels.\n\n" +
        "Sécuriser un compte Google piraté : https://support.google.com/accounts/answer/6294825\n" +
        "Guide récupération : https://faucheux.bzh/recuperer-compte-google"
    },
    {
      id: 'appareil-inconnu-7-jours',
      titre: '3. Appareil inconnu ou perdu dans « Vos appareils » (règle des 7 jours)',
      raccourci: 'Alt+3',
      contenu:
        "Bonjour {prenom},\n\n" +
        "Pour retirer un appareil perdu ou inconnu de votre compte Google :\n\n" +
        "1. Rendez-vous sur https://myaccount.google.com/device-activity (Compte Google > Sécurité > Vos appareils).\n" +
        "2. Sélectionnez l'appareil concerné puis cliquez sur Se déconnecter.\n" +
        "3. Changez votre mot de passe si vous suspectez un accès non autorisé.\n\n" +
        "Point important sur la règle des 7 jours : lorsque vous modifiez une option de sécurité sensible ou tentez de retirer certaines méthodes depuis un nouvel appareil, Google continue d'envoyer une vérification sur l'ancien numéro ou l'ancien appareil pendant 7 jours. Ce délai de sécurité automatique protège le titulaire contre un piratage et ne peut pas être raccourci.\n\n" +
        "Gérer les appareils connectés : https://support.google.com/accounts/answer/3067630\n" +
        "Changer de téléphone sans perdre son compte : https://faucheux.bzh/changer-de-telephone-compte-google"
    },
    {
      id: 'cle-acces-appareil-mort',
      titre: "4. Clé d'accès sur un appareil mort ou inaccessible",
      raccourci: 'Alt+4',
      contenu:
        "Bonjour {prenom},\n\n" +
        "Si votre clé d'accès (passkey) était enregistrée sur un téléphone ou un ordinateur hors service, vous pouvez toujours accéder à votre compte Google :\n\n" +
        "1. Sur l'écran de connexion Google, cliquez sur « Essayer une autre méthode ».\n" +
        "2. Choisissez votre mot de passe associé à un second facteur (SMS, application Authenticator, code de secours ou validation sur un autre appareil connecté).\n" +
        "3. Une fois connecté, ouvrez https://myaccount.google.com/signinoptions/passkeys (Sécurité > Clés d'accès et clés de sécurité), supprimez la clé liée à l'appareil hors service et créez-en une nouvelle sur votre appareil actuel.\n" +
        "4. Si aucune autre méthode de validation n'est accessible, lancez https://g.co/recover depuis un réseau Wi-Fi et un navigateur déjà connus de Google.\n\n" +
        "Se connecter avec une clé d'accès : https://support.google.com/accounts/answer/13548313\n" +
        "Comprendre et dépanner les clés d'accès : https://faucheux.bzh/cle-d-acces-google"
    },
    {
      id: 'piece-identite-refusee',
      titre: "5. Pièce d'identité : non acceptée pour un compte personnel",
      raccourci: 'Alt+5',
      contenu:
        "Bonjour {prenom},\n\n" +
        "Google n'accepte aucune pièce d'identité (carte d'identité, passeport, permis, acte officiel) pour récupérer un compte Google personnel.\n\n" +
        "La raison est simple : lors de la création d'un compte Gmail gratuit, Google ne vérifie pas l'état civil et chacun peut saisir un pseudonyme. Un document officiel ne permet donc pas de prouver que vous êtes la personne qui a créé ce compte.\n\n" +
        "1. Le seul canal existant reste le parcours automatisé https://g.co/recover, à effectuer depuis un appareil et un réseau habituellement utilisés avec ce compte.\n" +
        "2. Ne publiez jamais de copie de vos papiers sur ce forum public et méfiez-vous de toute personne ou service payant promettant de débloquer un compte : il s'agit systématiquement d'arnaques.\n\n" +
        "Conseils officiels de récupération : https://support.google.com/accounts/answer/7299973\n" +
        "Guide pratique : https://faucheux.bzh/recuperer-compte-google"
    },
    {
      id: 'arnaque-faux-paiement',
      titre: '6. Arnaque au faux paiement entre particuliers',
      raccourci: 'Alt+6',
      contenu:
        "Bonjour {prenom},\n\n" +
        "Attention : la situation que vous décrivez correspond à une arnaque au faux paiement entre particuliers (faux acheteur, faux transporteur ou demande de coupons PCS / Transcash / cartes cadeaux Google Play pour « débloquer » des fonds).\n\n" +
        "Ce qu'il faut faire immédiatement :\n" +
        "1. Coupez tout contact avec votre interlocuteur et ne payez aucun frais, assurance ou recharge : on ne paie jamais pour recevoir de l'argent.\n" +
        "2. Si vous avez communiqué des coordonnées bancaires ou un code reçu par SMS, contactez sans attendre le service fraude de votre banque pour faire opposition.\n" +
        "3. Si vous avez saisi votre mot de passe Google sur un lien reçu, changez-le immédiatement sur https://myaccount.google.com/security-checkup.\n" +
        "4. Signalez la tentative sur la plateforme officielle cybermalveillance.gouv.fr ou PHAROS (internet-signalement.gouv.fr).\n\n" +
        "Éviter les arnaques aux cartes cadeaux : https://support.google.com/googleplay/answer/9057338"
    }
  ];

  /**
   * Clone profondément les 6 modèles par défaut pour éviter toute mutation accidentelle.
   * @returns {Array<{id: string, titre: string, raccourci: string, contenu: string}>}
   */
  function obtenirModelesParDefaut() {
    return REPONSES_TYPES_DEFAUT.map((m) => ({
      id: m.id,
      titre: m.titre,
      raccourci: m.raccourci,
      contenu: m.contenu
    }));
  }

  /**
   * Détecte la langue d'un texte parmi celles que l'extension sait clore ('fr' ou 'en').
   * Rend une chaîne vide sans indice : annoncer « fr » par défaut au modèle lui ferait
   * répondre en français à une question en allemand.
   *
   * @param {string} texte
   * @returns {string} 'fr', 'en' ou ''
   */
  function detecterLangueTexte(texte) {
    const echantillon = String(texte || '');
    const motsEn = (echantillon.match(/\b(the|and|my|your|you|hello|account|password|cannot|can't|please|help|how|when|trying|phone|email|device|locked|recovery)\b/gi) || []).length;
    const motsFr = (echantillon.match(/\b(bonjour|merci|mon|votre|compte|mot|passe|depuis|impossible|comment|quand|téléphone|appareil|récupération|aide|je|vous)\b/gi) || []).length;

    if (!motsEn && !motsFr) return '';
    return motsEn > motsFr ? 'en' : 'fr';
  }

  /**
   * Repère un brouillon qui dit au demandeur que son message est coupé ou mal affiché.
   * C'est une limite de lecture de l'outil : sur le forum, son message est entier.
   * Si la question porte elle-même sur un texte tronqué (cas courant dans Gmail), rien
   * n'est signalé. Seul le début est examiné, là où ces remarques apparaissent.
   *
   * @param {string} brouillon
   * @param {string} question Titre et corps de la question
   * @returns {boolean}
   */
  function evoqueLectureIncomplete(brouillon, question) {
    if (/tronqu|coup[ée]|incompl|s['’]affich|truncat|cut off|incomplete/i.test(String(question || ''))) return false;
    const debut = String(brouillon || '').slice(0, 500);
    const fr = /\b(?:votre|ton|ta)\s+(?:message|question|texte|demande|publication|post|description)\b[^.!?\n]{0,50}(?:tronqu|coup[ée]|incompl|(?:affich|appara)[^.!?\n]{0,25}(?:compl[èe]tement|enti[èe]rement|en entier|en totalit[ée]|correctement|partiellement))/i;
    const en = /\byour\s+(?:message|question|text|post|description)\b[^.!?\n]{0,50}(?:cut off|truncated|incomplete|(?:display|show|appear)[^.!?\n]{0,25}(?:fully|completely|entirely|properly|partially))/i;
    return fr.test(debut) || en.test(debut);
  }

  /**
   * Nettoie un nom d'auteur brut du forum pour en tirer un prénom ou pseudo court et naturel.
   * @param {string} auteurBrut
   * @returns {string}
   */
  function extrairePrenomAuteur(auteurBrut) {
    const propre = String(auteurBrut || '').trim();
    if (!propre) return '';
    if (/^(auteur inconnu|utilisateur|intervenant inconnu|unknown|user)$/i.test(propre)) {
      return '';
    }
    // Si le nom comporte un prénom suivi d'un nom (« Marie Dupont »), on ne garde que le prénom ;
    // si c'est un pseudo simple (« Marie_42 »), on le conserve tel quel.
    const premierMot = propre.split(/\s+/)[0].replace(/^@+/, '').trim();
    return premierMot;
  }

  /**
   * Remplace les variables `{prenom}`, `{produit}` et `{langue}` dans un modèle de réponse.
   * Utilise systématiquement des fonctions de rappel dans `.replace()` pour empêcher toute
   * interprétation des séquences spéciales (`$&`, `$1`).
   *
   * @param {string} gabarit Le texte du modèle contenant éventuellement des variables
   * @param {{prenom?: string, produit?: string, langue?: string}} [contexte]
   * @returns {string} Le texte prêt à être inséré
   */
  function remplacerVariablesModele(gabarit, contexte) {
    const ctx = contexte || {};
    const prenom = extrairePrenomAuteur(ctx.prenom);
    const produit = (ctx.produit && !/^(inconnu|unknown)$/i.test(String(ctx.produit).trim()))
      ? String(ctx.produit).trim()
      : 'Google';
    const langue = String(ctx.langue || 'fr').trim() || 'fr';

    let resultat = String(gabarit || '');

    // Cas « Bonjour {prenom}, » sans prénom connu -> « Bonjour, » sans espace parasite
    if (!prenom) {
      resultat = resultat
        .replace(/\b(Bonjour|Hello|Hi)\s+\{prenom\}\s*,/g, (m, salut) => salut + ',')
        .replace(/\{prenom\}/g, () => '');
    } else {
      resultat = resultat.replace(/\{prenom\}/g, () => prenom);
    }

    resultat = resultat
      .replace(/\{produit\}/g, () => produit)
      .replace(/\{langue\}/g, () => langue);

    return resultat;
  }

  /**
   * Valide et normalise une liste de modèles de réponses types.
   * @param {*} liste
   * @returns {Array<{id: string, titre: string, raccourci: string, contenu: string}>}
   * @throws {Error} Si le format est invalide
   */
  function validerListeModeles(liste) {
    if (!Array.isArray(liste) || liste.length === 0) {
      throw new Error('Le fichier JSON doit contenir un tableau non vide de modèles de réponses.');
    }

    return liste.map((entree, index) => {
      if (!entree || typeof entree !== 'object') {
        throw new Error('Modèle invalide à la position ' + (index + 1) + '.');
      }
      const titre = String(entree.titre || '').trim();
      const contenu = String(entree.contenu || '');
      if (!titre || !contenu.trim()) {
        throw new Error('Chaque modèle doit comporter un titre et un contenu non vides (position ' + (index + 1) + ').');
      }
      const id = String(entree.id || ('modele-' + (index + 1))).trim();
      const raccourci = String(entree.raccourci || '').trim();
      return { id: id, titre: titre, raccourci: raccourci, contenu: contenu };
    });
  }

  /**
   * Sérialise les modèles de réponses en JSON indenté prêt à l'export.
   * @param {Array<{id: string, titre: string, raccourci: string, contenu: string}>} modeles
   * @returns {string}
   */
  function exporterModelesJson(modeles) {
    const valides = validerListeModeles(modeles);
    return JSON.stringify({ version: 1, modeles: valides }, null, 2);
  }

  /**
   * Analyse et valide un export JSON de modèles (accepte `{ modeles: [...] }` ou un tableau direct `[...]`).
   * @param {string} chaineJson
   * @returns {Array<{id: string, titre: string, raccourci: string, contenu: string}>}
   */
  function importerModelesJson(chaineJson) {
    let analyse;
    try {
      analyse = JSON.parse(String(chaineJson || ''));
    } catch (e) {
      throw new Error('JSON invalide : ' + e.message);
    }
    const tableau = Array.isArray(analyse) ? analyse : (analyse && Array.isArray(analyse.modeles) ? analyse.modeles : null);
    return validerListeModeles(tableau);
  }

  /**
   * Retire des modèles enregistrés la mention « votre compte Gmail (fr) » des versions
   * jusqu'à la 1.18.1 : corriger les seuls modèles par défaut la laisserait chez qui a
   * déjà enregistré ses options. Seules ces tournures exactes sont visées.
   * @param {Array<{id: string, titre: string, raccourci: string, contenu: string}>} modeles
   * @returns {Array<{id: string, titre: string, raccourci: string, contenu: string}>}
   */
  function retirerMentionCompte(modeles) {
    return modeles.map((m) => Object.assign({}, m, {
      contenu: m.contenu
        .split('votre compte {produit} ({langue})').join('votre compte Google')
        .split('un compte {produit} personnel ({langue})').join('un compte Google personnel')
        .split('que vous décrivez sur {produit} ({langue}) correspond').join('que vous décrivez correspond')
    }));
  }

  /**
   * Lit les modèles de réponses depuis `chrome.storage.sync` (avec repli sur les 6 modèles par défaut).
   * Gère la segmentation automatique au cas où la taille dépasserait le quota par clé de sync (8 Ko).
   *
   * @returns {Promise<Array<{id: string, titre: string, raccourci: string, contenu: string}>>}
   */
  function chargerModelesSync() {
    return new Promise((resolve) => {
      try {
        const zone = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync)
          ? chrome.storage.sync
          : (typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null);

        if (!zone) {
          resolve(obtenirModelesParDefaut());
          return;
        }

        zone.get(null, (donnees) => {
          const d = donnees || {};
          try {
            if (Array.isArray(d.reponsesTypes) && d.reponsesTypes.length > 0) {
              resolve(retirerMentionCompte(validerListeModeles(d.reponsesTypes)));
              return;
            }
            if (typeof d.reponsesTypesNbSegments === 'number' && d.reponsesTypesNbSegments > 0) {
              let reconstruit = '';
              for (let i = 0; i < d.reponsesTypesNbSegments; i++) {
                reconstruit += String(d['reponsesTypesSeg_' + i] || '');
              }
              resolve(retirerMentionCompte(validerListeModeles(JSON.parse(reconstruit))));
              return;
            }
          } catch (err) {
            // Données corrompues : repli propre sur les modèles par défaut
          }
          resolve(obtenirModelesParDefaut());
        });
      } catch (e) {
        resolve(obtenirModelesParDefaut());
      }
    });
  }

  /**
   * Enregistre les modèles de réponses dans `chrome.storage.sync` en segmentant si nécessaire
   * pour respecter la limite `QUOTA_BYTES_PER_ITEM` (8 192 octets) de Chrome Sync.
   *
   * L'écriture précède toujours le nettoyage : supprimer d'abord perdait toute la
   * bibliothèque dès que Chrome refusait l'écriture suivante (quota, cadence).
   *
   * @param {Array<{id: string, titre: string, raccourci: string, contenu: string}>} modeles
   * @returns {Promise<Array<{id: string, titre: string, raccourci: string, contenu: string}>>}
   */
  function sauvegarderModelesSync(modeles) {
    const valides = validerListeModeles(modeles);
    return new Promise((resolve, reject) => {
      try {
        const zone = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync)
          ? chrome.storage.sync
          : (typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null);

        if (!zone) {
          resolve(valides);
          return;
        }

        const json = JSON.stringify(valides);
        zone.get(null, (existant) => {
          const charge = {};
          if (json.length <= 6000) {
            charge.reponsesTypes = valides;
          } else {
            const TAILLE_SEGMENT = 5000;
            let nb = 0;
            for (let offset = 0; offset < json.length; offset += TAILLE_SEGMENT) {
              charge['reponsesTypesSeg_' + nb] = json.slice(offset, offset + TAILLE_SEGMENT);
              nb++;
            }
            charge.reponsesTypesNbSegments = nb;
          }

          const perimees = Object.keys(existant || {}).filter((k) =>
            (k.startsWith('reponsesTypesSeg_') || k === 'reponsesTypesNbSegments' || k === 'reponsesTypes') && !(k in charge));

          const echecChrome = () => (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) || null;

          const conclure = () => {
            const echec = echecChrome();
            if (echec) {
              reject(new Error(echec.message));
              return;
            }
            resolve(valides);
          };

          zone.set(charge, () => {
            if (!echecChrome() && perimees.length && typeof zone.remove === 'function') {
              zone.remove(perimees, conclure);
              return;
            }
            conclure();
          });
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  /**
   * Normalise une combinaison clavier issue d'un événement `KeyboardEvent` (ex. `Alt+1`).
   * Utilise `event.code` pour les chiffres (`Digit1`..`Digit9`) afin de fonctionner sur
   * les claviers AZERTY français sans obliger à maintenir `Maj` !
   *
   * @param {KeyboardEvent} event
   * @returns {string}
   */
  function raccourciDepuisEvenement(event) {
    if (!event) return '';
    const parties = [];
    if (event.ctrlKey) parties.push('Ctrl');
    if (event.altKey) parties.push('Alt');
    if (event.shiftKey && !/^Digit\d$/.test(String(event.code || ''))) parties.push('Shift');
    if (event.metaKey) parties.push('Meta');

    if (!parties.length) return '';

    const code = String(event.code || '');
    let touche = '';
    if (/^Digit([0-9])$/.test(code)) {
      touche = code.slice(5);
    } else if (/^Numpad([0-9])$/.test(code)) {
      touche = code.slice(6);
    } else if (/^Key([A-Z])$/.test(code)) {
      touche = code.slice(3);
    } else if (event.key && !/^(Control|Alt|Shift|Meta|AltGraph)$/i.test(event.key)) {
      touche = String(event.key).toUpperCase();
    }

    if (!touche) return '';
    return parties.concat([touche]).join('+');
  }

  /**
   * Extrait l'identifiant unique d'un fil à partir de son URL ou chemin (`/thread/<id>`).
   * @param {string} urlOuChemin
   * @returns {string} L'identifiant du fil, ou '' s'il est absent
   */
  function extraireIdFilUrl(urlOuChemin) {
    const m = String(urlOuChemin || '').match(/\/thread\/([A-Za-z0-9_-]+)/i);
    return m && m[1] ? m[1] : '';
  }

  /**
   * Construit la clé de stockage `chrome.storage.local` associée au brouillon d'un fil.
   * @param {string} idFil
   * @returns {string}
   */
  function cleCacheBrouillonFil(idFil) {
    const propre = String(idFil || '').trim();
    return propre ? (PREFIXE_CACHE_BROUILLON + propre) : '';
  }

  /**
   * Détermine si une entrée de la liste des fils doit être exclue de la pré-génération (F5 & §8.8) :
   * - guides de la communauté ;
   * - vidéos ;
   * - fils verrouillés ;
   * - fils disposant déjà d'une réponse d'expert ou d'une réponse recommandée ;
   * - lignes sans titre ou identifiant exploitable.
   *
   * @param {{id?: string, titre?: string, texteLigne?: string, attributs?: string, verrouille?: boolean, reponseExpert?: boolean}} entree
   * @returns {{exclu: boolean, raison: string}}
   */
  function evaluerExclusionFilListe(entree) {
    const e = entree || {};
    if (!String(e.id || '').trim() || !String(e.titre || '').trim()) {
      return { exclu: true, raison: 'sans_question' };
    }

    const texteComplet = [e.titre || '', e.texteLigne || '', e.attributs || '']
      .join(' ')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const borneGauche = '(?:^|[^A-Za-zÀ-ÖØ-öø-ÿ0-9])';
    const borneDroite = '(?=$|[^A-Za-zÀ-ÖØ-öø-ÿ0-9])';

    const motifVerrou = new RegExp(
      borneGauche + '(verrouill[ée]s?|locked|ferm[ée]s?\\s+aux\\s+r[ée]ponses|partially\\s+locked)' + borneDroite,
      'i'
    );
    if (e.verrouille === true || motifVerrou.test(texteComplet)) {
      return { exclu: true, raison: 'verrouille' };
    }

    const motifGuide = new RegExp(
      borneGauche + '(guide\\s+de\\s+la\\s+communaut[ée]|community\\s+guide|community-guide|type\\s*:\\s*guide)' + borneDroite,
      'i'
    );
    if (motifGuide.test(texteComplet) || /^\[?\s*guide\s*\]?[\s:—–-]/i.test(String(e.titre || '').trim())) {
      return { exclu: true, raison: 'guide' };
    }

    const motifVideo = new RegExp(
      borneGauche + '(community\\s+video|tutoriels?\\s+vid[ée]os?|vid[ée]os?\\s+de\\s+la\\s+communaut[ée]|type\\s*:\\s*vid[ée]o|youtube\\.com\\/watch|youtu\\.be\\/)' + borneDroite,
      'i'
    );
    if (motifVideo.test(texteComplet) || /(?:^|\s|\(|\[)(vid[ée]o|video)(?:\]|\)|\s*[:·•—–-]|$)/i.test(texteComplet)) {
      return { exclu: true, raison: 'video' };
    }

    const motifExpert = new RegExp(
      borneGauche + "(r[ée]ponses?\\s+d['’ ]experts?|expert\\s+repl(?:y|ies)|expert\\s+answers?|experts?\\s+produits?|product\\s+experts?|r[ée]ponses?\\s+recommand[ée]es?|recommended\\s+answers?|marqu[ée]e?\\s+comme\\s+r[ée]ponse)" + borneDroite,
      'i'
    );
    if (e.reponseExpert === true || motifExpert.test(texteComplet)) {
      return { exclu: true, raison: 'reponse_expert' };
    }

    return { exclu: false, raison: '' };
  }

  /**
   * Échappe les caractères spéciaux HTML (`&`, `<`, `>`, `"`) d'une chaîne brute.
   * @param {string} texte
   * @returns {string}
   */
  function echapperTexteHtml(texte) {
    return String(texte === null || texte === undefined ? '' : texte)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Sépare une URL capturée dans une phrase de sa ponctuation finale éventuelle
   * (ex. « https://g.co/recover. » ou « (https://g.co/recover) »).
   *
   * @param {string} urlBrute
   * @returns {{url: string, ponctuationFinale: string}}
   */
  function separerPonctuationUrl(urlBrute) {
    let url = String(urlBrute || '');
    let suffixe = '';

    while (url.length > 0) {
      const dernier = url.charAt(url.length - 1);
      if (/[.,;:!?…]/.test(dernier)) {
        suffixe = dernier + suffixe;
        url = url.slice(0, -1);
        continue;
      }
      if (dernier === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
        suffixe = dernier + suffixe;
        url = url.slice(0, -1);
        continue;
      }
      if (dernier === ']' && (url.match(/\[/g) || []).length < (url.match(/\]/g) || []).length) {
        suffixe = dernier + suffixe;
        url = url.slice(0, -1);
        continue;
      }
      break;
    }

    return { url: url, ponctuationFinale: suffixe };
  }

  /**
   * Convertit les liens Markdown `[Libellé](https://...)` et les URL brutes (`https://...`
   * ou raccourcis connus comme `g.co/recover`) d'un segment sans gras en HTML échappé avec
   * de vraies balises `<a href="...">` cliquables.
   *
   * @param {string} segment Texte brut sans marqueur `**`
   * @returns {string} HTML sûr et échappé
   */
  function formaterLiensDansSegmentHtml(segment) {
    const motifLien = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"]+)|((?:^|(?<=[\s(>«]))(?:g\.co|support\.google\.com|myaccount\.google\.com|faucheux\.bzh)\/[^\s<>"]*)/gi;
    let resultat = '';
    let curseur = 0;
    let m;

    while ((m = motifLien.exec(segment)) !== null) {
      if (m.index > curseur) {
        resultat += echapperTexteHtml(segment.slice(curseur, m.index));
      }

      if (m[1] && m[2]) {
        // Lien Markdown [Libellé](https://...)
        const sep = separerPonctuationUrl(m[2]);
        if (/^https?:\/\//i.test(sep.url)) {
          const hrefSain = echapperTexteHtml(sep.url);
          resultat += '<a href="' + hrefSain + '" target="_blank" rel="noopener noreferrer">' +
            echapperTexteHtml(m[1].trim()) + '</a>' + echapperTexteHtml(sep.ponctuationFinale);
        } else {
          resultat += echapperTexteHtml(m[0]);
        }
      } else {
        // URL brute avec protocole (m[3]) ou domaine connu sans protocole (m[4])
        const brut = m[3] || m[4];
        const sep = separerPonctuationUrl(brut);
        const urlComplete = /^https?:\/\//i.test(sep.url) ? sep.url : ('https://' + sep.url);
        const hrefSain = echapperTexteHtml(urlComplete);
        resultat += '<a href="' + hrefSain + '" target="_blank" rel="noopener noreferrer">' +
          echapperTexteHtml(sep.url) + '</a>' + echapperTexteHtml(sep.ponctuationFinale);
      }

      curseur = m.index + m[0].length;
    }

    if (curseur < segment.length) {
      resultat += echapperTexteHtml(segment.slice(curseur));
    }

    return resultat;
  }

  /**
   * Formate une ligne de texte en HTML riche et sûr :
   * - transforme `**texte**` ainsi que `** texte **` (avec espaces internes) en `<strong>texte</strong>` ;
   * - transforme toutes les URL en liens `<a href="...">` cliquables.
   *
   * @param {string} ligne
   * @returns {string} HTML en ligne sécurisé
   */
  function formaterLigneEnHtmlRiche(ligne) {
    const texte = String(ligne === null || ligne === undefined ? '' : ligne);
    // Tolère les espaces à l'intérieur des doubles astérisques : « ** texte ** » comme « **texte** »
    const motifGras = /\*\*[ \t]*((?:(?!\*\*)[^\n])+?)[ \t]*\*\*/g;
    let html = '';
    let curseur = 0;
    let m;

    while ((m = motifGras.exec(texte)) !== null) {
      if (m.index > curseur) {
        html += formaterLiensDansSegmentHtml(texte.slice(curseur, m.index));
      }
      const interieur = m[1].trim();
      if (interieur) {
        html += '<strong>' + formaterLiensDansSegmentHtml(interieur) + '</strong>';
      } else {
        html += echapperTexteHtml(m[0]);
      }
      curseur = m.index + m[0].length;
    }

    if (curseur < texte.length) {
      html += formaterLiensDansSegmentHtml(texte.slice(curseur));
    }

    return html;
  }

  /**
   * Convertit un brouillon complet (paragraphes, listes numérotées/à puces, gras `**...**`,
   * URL cliquables) en HTML riche prêt pour `execCommand('insertHTML')` dans l'éditeur
   * `contenteditable` de la Console Google.
   *
   * Tout texte non reconnu comme balise autorisée (`<p>`, `<br>`, `<ol>`, `<ul>`, `<li>`,
   * `<strong>`, `<a href="https://...">`) est systématiquement échappé.
   *
   * @param {string} texte
   * @returns {string}
   */
  function convertirBrouillonEnHtmlRiche(texte) {
    const normalise = String(texte || '').replace(/\r\n/g, '\n').trim();
    if (!normalise) return '';

    const blocs = normalise.split(/\n{2,}/);
    return blocs.map((bloc) => {
      const lignes = bloc.split('\n');
      const estListeNum = lignes.length > 1 && lignes.every((l) => /^\s*\d+[.)]\s+/.test(l));
      const estListePuces = lignes.length > 1 && lignes.every((l) => /^\s*[-•*]\s+/.test(l));

      if (estListeNum || estListePuces) {
        const balise = estListeNum ? 'ol' : 'ul';
        const items = lignes.map((l) => {
          const corps = l.replace(/^\s*(?:\d+[.)]|[-•*])\s+/, '');
          return '<li>' + formaterLigneEnHtmlRiche(corps) + '</li>';
        }).join('');
        return '<' + balise + '>' + items + '</' + balise + '>';
      }

      const lignesHtml = lignes.map((l) => formaterLigneEnHtmlRiche(l)).join('<br>');
      return '<p>' + lignesHtml + '</p>';
    }).join('');
  }

  /**
   * Retire les marqueurs Markdown `**...**` et `[Titre](URL)` pour un champ `<textarea>` brut.
   * @param {string} texte
   * @returns {string}
   */
  function nettoyerMarkdownPourTexteBrut(texte) {
    return String(texte || '')
      .replace(/\*\*[ \t]*((?:(?!\*\*)[^\n])+?)[ \t]*\*\*/g, (_m, contenu) => contenu.trim())
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, titre, url) => titre.trim() + ' : ' + url);
  }

  /**
   * Choisit une formule de politesse parmi une saisie pouvant comporter une ou plusieurs lignes.
   * @param {string} saisie
   * @returns {string}
   */
  function choisirFormulePolitesse(saisie) {
    const lignes = String(saisie || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && l !== '-');
    if (!lignes.length) return '';
    if (lignes.length === 1) return lignes[0];
    return lignes[Math.floor(Math.random() * lignes.length)];
  }

  /**
   * Ajoute au bas d'un brouillon ou d'une réponse type la formule de politesse et le prénom
   * configurés par l'utilisateur, sans doublon si le message est déjà signé.
   *
   * - Si `closingFormulaFr` / `closingFormulaEn` vaut `undefined` (jamais modifié), emploie la
   *   formule par défaut (« Bien cordialement, » / « Best regards, »).
   * - Si l'utilisateur a explicitement vidé le champ (`""`), n'impose aucune formule.
   *
   * @param {string} texte Le corps du brouillon
   * @param {{langue?: string, signature?: string, closingFormulaFr?: string, closingFormulaEn?: string}} [options]
   * @returns {string}
   */
  function apposerClotureEtSignature(texte, options) {
    let corps = String(texte || '').replace(/\r\n/g, '\n').trim();
    if (!corps) return '';

    const opts = options || {};
    const estAnglais = String(opts.langue || 'fr').toLowerCase().startsWith('en');
    const cleDefaut = estAnglais ? 'en' : 'fr';

    const brutFormule = estAnglais
      ? (opts.closingFormulaEn !== undefined ? opts.closingFormulaEn : FORMULES_POLITESSE_DEFAUT.en)
      : (opts.closingFormulaFr !== undefined ? opts.closingFormulaFr : FORMULES_POLITESSE_DEFAUT.fr);

    const formule = choisirFormulePolitesse(brutFormule);
    const signature = String(opts.signature || '').trim();

    if (!formule && !signature) {
      return corps;
    }

    const lignes = corps.split('\n').map((l) => l.trim()).filter(Boolean);
    const derniereLigne = lignes.length ? lignes[lignes.length - 1] : '';

    // Si le texte se termine déjà par le prénom configuré, ne pas signer une seconde fois
    if (signature && derniereLigne.toLowerCase() === signature.toLowerCase()) {
      return corps;
    }

    // Si le modèle a malgré tout écrit une formule de politesse finale générique alors qu'on
    // va apposer celle de l'utilisateur, retirer cette dernière ligne redondante
    if (formule) {
      corps = corps.replace(
        /\n+[ \t]*(?:bien cordialement|cordialement|bonne journ[ée]e|belles? journ[ée]e|best regards|kind regards|regards|sincerely)[ \t,!.]*$/i,
        ''
      ).trim();
    }

    const blocFinal = [formule, signature].filter(Boolean).join('\n');
    if (!blocFinal) return corps;

    if (corps.toLowerCase().endsWith(blocFinal.toLowerCase())) {
      return corps;
    }

    return corps + '\n\n' + blocFinal;
  }

  racine.PE_MODELES = {
    MODELES_IA_DEFAUT: MODELES_IA_DEFAUT,
    PAUSE_APPELS_DEFAUT_MS: PAUSE_APPELS_DEFAUT_MS,
    ACTUALISATION_DEFAUT_MIN: ACTUALISATION_DEFAUT_MIN,
    DUREE_CACHE_BROUILLONS_MS: DUREE_CACHE_BROUILLONS_MS,
    PREFIXE_CACHE_BROUILLON: PREFIXE_CACHE_BROUILLON,
    FORMULES_POLITESSE_DEFAUT: FORMULES_POLITESSE_DEFAUT,
    PROMPT_SYSTEME_DEFAUT: PROMPT_SYSTEME_DEFAUT,
    REPONSES_TYPES_DEFAUT: REPONSES_TYPES_DEFAUT,
    obtenirModelesParDefaut: obtenirModelesParDefaut,
    CONSIGNE_LECTURE_INTERNE: CONSIGNE_LECTURE_INTERNE,
    detecterLangueTexte: detecterLangueTexte,
    evoqueLectureIncomplete: evoqueLectureIncomplete,
    extrairePrenomAuteur: extrairePrenomAuteur,
    remplacerVariablesModele: remplacerVariablesModele,
    validerListeModeles: validerListeModeles,
    exporterModelesJson: exporterModelesJson,
    importerModelesJson: importerModelesJson,
    chargerModelesSync: chargerModelesSync,
    sauvegarderModelesSync: sauvegarderModelesSync,
    raccourciDepuisEvenement: raccourciDepuisEvenement,
    extraireIdFilUrl: extraireIdFilUrl,
    cleCacheBrouillonFil: cleCacheBrouillonFil,
    evaluerExclusionFilListe: evaluerExclusionFilListe,
    echapperTexteHtml: echapperTexteHtml,
    formaterLigneEnHtmlRiche: formaterLigneEnHtmlRiche,
    convertirBrouillonEnHtmlRiche: convertirBrouillonEnHtmlRiche,
    nettoyerMarkdownPourTexteBrut: nettoyerMarkdownPourTexteBrut,
    apposerClotureEtSignature: apposerClotureEtSignature
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
