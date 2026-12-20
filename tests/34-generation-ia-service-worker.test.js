/**
 * Génération de brouillons IA dans le Service Worker (F3, §7, §8.4, §8.7, §8.8 cache 48 h).
 *
 * Vérifie :
 * - Gemini par défaut (`gemini-3.8-flash`), clé passée en en-tête `x-goog-api-key` ;
 * - Claude en option (`api.anthropic.com/v1/messages` + `anthropic-dangerous-direct-browser-access: true`) ;
 * - Question en anglais produisant un brouillon en anglais avec contexte complet ;
 * - Erreurs explicites (clé absente, 401/403, quota 429, délai 30 s) et masquage des clés ;
 * - Verrou d'unicité par onglet (`chrome.storage.session`) et compteur quotidien ;
 * - Purge automatique à 48 h et vidage manuel du cache des brouillons.
 */
const fs = require('fs'), vm = require('vm');

let fails = 0;
const check = (n, a, p) => {
  const ok = p(a);
  if (!ok) fails++;
  console.log((ok ? '  OK   ' : '  ECHEC') + ' ' + n);
  if (!ok) console.log('        obtenu : ' + JSON.stringify(a));
};

function creerServiceWorker(stockageLocalInitial, gestionnaireFetch) {
  const local = Object.assign({}, stockageLocalInitial || {});
  const session = {};
  const requetesHttp = [];
  let ecouteurMessage = null;

  const creerZone = (magasin) => ({
    get(cles, cb) {
      if (cles === null || cles === undefined) {
        cb(Object.assign({}, magasin));
        return;
      }
      const liste = Array.isArray(cles) ? cles : [cles];
      const out = {};
      liste.forEach((k) => { if (k in magasin) out[k] = magasin[k]; });
      cb(out);
    },
    set(valeurs, cb) {
      Object.assign(magasin, valeurs);
      if (cb) cb();
    },
    remove(cles, cb) {
      const liste = Array.isArray(cles) ? cles : [cles];
      liste.forEach((k) => { delete magasin[k]; });
      if (cb) cb();
    }
  });

  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Date, Math, JSON, Promise, String, Object, Array, Number, RegExp, Error,
    encodeURIComponent,
    AbortController,
    setTimeout,
    clearTimeout,
    chrome: {
      i18n: { getUILanguage: () => 'fr', getMessage: () => '' },
      storage: {
        local: creerZone(local),
        session: creerZone(session)
      },
      runtime: {
        onInstalled: { addListener() {} },
        onMessage: { addListener(fn) { ecouteurMessage = fn; } }
      }
    },
    fetch: async (url, options) => {
      requetesHttp.push({ url, options });
      return gestionnaireFetch(url, options);
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('extension/i18n.js', 'utf8'), ctx);
  vm.runInContext(fs.readFileSync('extension/modeles.js', 'utf8'), ctx);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), ctx);

  return {
    local,
    session,
    requetesHttp,
    envoyer(message, idOnglet = 1) {
      return new Promise((resolve) => {
        ecouteurMessage(message, { tab: { id: idOnglet } }, resolve);
      });
    }
  };
}

const reponseJson = (statut, obj) => ({
  status: statut,
  ok: statut >= 200 && statut < 300,
  text: async () => JSON.stringify(obj)
});

(async () => {
  console.log('\n1. Gemini par défaut (gemini-3.8-flash) et transmission sécurisée de la clé');
  {
    const sw = creerServiceWorker(
      { geminiApiKey: 'AIzaCleSecreteDeTest12345' },
      async () => reponseJson(200, {
        candidates: [{ content: { parts: [{ text: 'Bonjour Marie,\n\n1. Ouvrez https://g.co/recover.' }] } }]
      })
    );

    const rep = await sw.envoyer({
      action: 'genererBrouillon',
      thread: {
        titre: 'Mot de passe oublié',
        corps: "Je n'arrive plus à accéder à mon compte Gmail sur Android.",
        produit: 'Compte Google',
        categorie: 'Mot de passe perdu',
        plateforme: 'Android',
        prenom: 'Marie',
        langue: 'fr',
        reponsesExistantes: [{ author: 'Autre_PE', text: 'Avez-vous testé le Wi-Fi habituel ?' }]
      }
    });

    check('génération réussie', rep.success, (v) => v === true);
    check('modèle par défaut gemini-3.8-flash utilisé', rep.model, (m) => m === 'gemini-3.8-flash');
    check('URL Gemini v1beta appelée sans clé dans l\'URL', sw.requetesHttp[0].url,
      (u) => u === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent' && !u.includes('AIza'));
    check('clé transmise via x-goog-api-key', sw.requetesHttp[0].options.headers['x-goog-api-key'],
      (k) => k === 'AIzaCleSecreteDeTest12345');

    const chargeEnvoyee = JSON.parse(sw.requetesHttp[0].options.body);
    check('prénom injecté dans le prompt système', chargeEnvoyee.systemInstruction.parts[0].text,
      (t) => t.includes('Bonjour Marie,'));
    check('catégorie, plateforme et réponses existantes transmises', chargeEnvoyee.contents[0].parts[0].text,
      (t) => t.includes('Compte Google · Mot de passe perdu') && t.includes('Android') && t.includes('Autre_PE'));
    check('compteur quotidien incrémenté à 1', rep.dailyCalls, (n) => n === 1);
  }

  console.log('\n2. Fournisseur Claude en option (en-tête direct-browser-access) et question en anglais (§8.7)');
  {
    const sw = creerServiceWorker(
      {
        aiProvider: 'claude',
        claudeModel: 'claude-sonnet-4-5',
        claudeApiKey: 'sk-ant-api03-CleSecreteClaude999'
      },
      async (url, opts) => {
        const body = JSON.parse(opts.body);
        const estAnglais = /Langue détectée de la question : en/.test(body.messages[0].content);
        return reponseJson(200, {
          content: [{ type: 'text', text: estAnglais ? 'Hello John,\n\n1. Go to Settings > Security.' : 'Bonjour,' }]
        });
      }
    );

    const rep = await sw.envoyer({
      action: 'genererBrouillon',
      thread: {
        titre: 'Cannot sign in with passkey on dead phone',
        corps: 'My old phone died and my passkey was on it. How can I sign in to my Google account?',
        produit: 'Google Account',
        plateforme: 'iOS',
        prenom: 'John',
        langue: 'en'
      }
    });

    check('génération Claude réussie', rep.success, (v) => v === true);
    check('brouillon produit en anglais', rep.draft, (t) => t.startsWith('Hello John,'));
    check('endpoint Anthropic officiel appelé', sw.requetesHttp[0].url, (u) => u === 'https://api.anthropic.com/v1/messages');
    check('en-tête anthropic-dangerous-direct-browser-access présent',
      sw.requetesHttp[0].options.headers['anthropic-dangerous-direct-browser-access'], (v) => v === 'true');
    check('modèle Claude personnalisé respecté', JSON.parse(sw.requetesHttp[0].options.body).model, (m) => m === 'claude-sonnet-4-5');
  }

  console.log('\n3. Gestion des erreurs : clé manquante, clé refusée, quota 429, délai 30 s (§8.4)');
  {
    const sansCle = creerServiceWorker({}, async () => reponseJson(200, {}));
    const r1 = await sansCle.envoyer({ action: 'genererBrouillon', thread: { titre: 'Test', corps: 'Question' } });
    check('clé manquante signalée clairement', r1, (r) => r.success === false && r.code === 'MISSING_KEY' && /Clé API Gemini manquante/.test(r.error));
    check('aucun appel réseau déclenché sans clé', sansCle.requetesHttp.length, (n) => n === 0);

    const cleInvalide = creerServiceWorker(
      { geminiApiKey: 'AIzaMauvaiseCleSecrete12345' },
      async () => reponseJson(401, { error: { message: 'Invalid key AIzaMauvaiseCleSecrete12345' } })
    );
    const r2 = await cleInvalide.envoyer({ action: 'genererBrouillon', thread: { titre: 'Test', corps: 'Question' } });
    check('401 expliqué clairement', r2.error, (e) => /Clé API refusée/.test(e));
    check('la clé secrète n\'apparaît jamais dans le message d\'erreur', r2.error, (e) => !e.includes('AIzaMauvaiseCleSecrete12345'));

    const quota = creerServiceWorker(
      { geminiApiKey: 'AIzaCleValide123456789' },
      async () => reponseJson(429, { error: { message: 'Resource exhausted' } })
    );
    const r3 = await quota.envoyer({ action: 'genererBrouillon', thread: { titre: 'Test', corps: 'Question' } });
    check('429 quota signalé', r3.error, (e) => /429/.test(e) && /Quota/i.test(e));

    const lent = creerServiceWorker(
      { geminiApiKey: 'AIzaCleValide123456789' },
      (_url, opts) => new Promise((_res, rej) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted.');
          e.name = 'AbortError';
          rej(e);
        });
      })
    );
    const r4 = await lent.envoyer({ action: 'genererBrouillon', timeoutMs: 30, thread: { titre: 'Test', corps: 'Question' } });
    check('expiration du délai interrompt la requête proprement', r4, (r) => r.success === false && r.code === 'TIMEOUT');
  }

  console.log('\n4. Une seule génération à la fois par onglet + purge cache 48 h');
  {
    let debloquerPremier;
    const sw = creerServiceWorker(
      {
        geminiApiKey: 'AIzaCleValide123456789',
        brouillon_cache_ancien: { texte: 'vieux', creeLe: Date.now() - (49 * 3600 * 1000) },
        brouillon_cache_recent: { texte: 'frais', creeLe: Date.now() - (2 * 3600 * 1000) }
      },
      () => new Promise((resolve) => {
        debloquerPremier = () => resolve(reponseJson(200, {
          candidates: [{ content: { parts: [{ text: 'Brouillon prêt.' }] } }]
        }));
      })
    );

    const pOnglet1A = sw.envoyer({ action: 'genererBrouillon', thread: { titre: 'A', corps: 'Q1' } }, 42);
    await new Promise((r) => setTimeout(r, 10));
    const rOnglet1B = await sw.envoyer({ action: 'genererBrouillon', thread: { titre: 'A', corps: 'Q1' } }, 42);
    check('second appel simultané sur le même onglet bloqué', rOnglet1B, (r) => r.success === false && r.code === 'TAB_BUSY');

    debloquerPremier();
    const rOnglet1A = await pOnglet1A;
    check('premier appel aboutit normalement', rOnglet1A.success, (v) => v === true);
    check('entrée de cache > 48 h purgée automatiquement', 'brouillon_cache_ancien' in sw.local, (v) => v === false);
    check('entrée de cache < 48 h conservée', 'brouillon_cache_recent' in sw.local, (v) => v === true);

    const vidage = await sw.envoyer({ action: 'viderCacheBrouillons', toutVider: true });
    check('bouton Vider le cache supprime le reste', vidage.removedCount === 1 && !('brouillon_cache_recent' in sw.local), (v) => v === true);
  }

  console.log('\n5. « Arrêter » coupe réellement la requête en vol, et seulement celle de son onglet');
  {
    // Promesse tenue jusqu'à l'abandon : sans annulation effective, la requête irait au bout des 30 s.
    const jusquaAbandon = (_url, opts) => new Promise((_res, rej) => {
      opts.signal.addEventListener('abort', () => {
        const e = new Error('The operation was aborted.');
        e.name = 'AbortError';
        rej(e);
      });
    });
    const sw = creerServiceWorker({ geminiApiKey: 'AIzaCleValide123456789' }, jusquaAbandon);
    const demande = (fil) => ({ action: 'genererBrouillon', cacheThreadId: fil, timeoutMs: 400, thread: { titre: 'T', corps: 'Q' } });

    const p7 = sw.envoyer(demande('900'), 7);
    const p8 = sw.envoyer(demande('901'), 8);
    const p9 = sw.envoyer({ action: 'genererBrouillon', timeoutMs: 400, thread: { titre: 'T', corps: 'Q' } }, 7 + 70);
    await new Promise((r) => setTimeout(r, 10));

    const arret = await sw.envoyer({ action: 'annulerPreGeneration' }, 7);
    check('une seule requête annulée', arret.cancelledCount, (n) => n === 1);
    check('la pré-génération de l\'onglet 7 est annulée', (await p7).code, (c) => c === 'CANCELLED');
    check('celle de l\'onglet 8 se poursuit (jusqu\'à son délai)', (await p8).code, (c) => c === 'TIMEOUT');
    check('un brouillon demandé dans un fil n\'est pas touché', (await p9).code, (c) => c === 'TIMEOUT');
  }

  console.log('\n6. Réponse tronquée, test de connexion et corps de réponse qui n\'arrive jamais');
  {
    const coupe = creerServiceWorker({ geminiApiKey: 'AIzaCleValide123456789' }, async () => reponseJson(200, {
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Bonjour,\n\n1. Ouvrez les' }] } }]
    }));
    const r1 = await coupe.envoyer({ action: 'genererBrouillon', cacheThreadId: '77', thread: { titre: 'T', corps: 'Q' } });
    check('brouillon Gemini tronqué refusé', r1, (r) => r.success === false && r.code === 'TRUNCATED');
    check('brouillon tronqué jamais mis en cache', 'brouillon_cache_77' in coupe.local, (v) => v === false);

    const coupeClaude = creerServiceWorker({ aiProvider: 'claude', claudeApiKey: 'sk-ant-api03-abcdefghijkl' }, async () => reponseJson(200, {
      stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Bonjour,\n\n1. Ouvrez les' }]
    }));
    const r2 = await coupeClaude.envoyer({ action: 'genererBrouillon', thread: { titre: 'T', corps: 'Q' } });
    check('brouillon Claude tronqué refusé', r2, (r) => r.success === false && r.code === 'TRUNCATED');

    // Un modèle qui raisonne peut épuiser le petit budget du test sans écrire un mot :
    // la clé et le modèle n'en sont pas moins valides.
    const muet = creerServiceWorker({ geminiApiKey: 'AIzaCleValide123456789' }, async () => reponseJson(200, {
      candidates: [{ finishReason: 'MAX_TOKENS', content: {} }]
    }));
    check('test de connexion réussi même sans texte visible',
      (await muet.envoyer({ action: 'testerConnexion' })).success, (v) => v === true);

    const corpsBloque = creerServiceWorker({ geminiApiKey: 'AIzaCleValide123456789' }, async (_url, opts) => ({
      status: 200, ok: true,
      text: () => new Promise((_res, rej) => {
        // Échappatoire : sans elle, un défaut réintroduit suspendrait le banc au lieu de le faire échouer.
        setTimeout(() => rej(new Error('corps jamais interrompu')), 300);
        opts.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted.');
          e.name = 'AbortError';
          rej(e);
        });
      })
    }));
    const r3 = await corpsBloque.envoyer({ action: 'genererBrouillon', timeoutMs: 30, thread: { titre: 'T', corps: 'Q' } });
    check('le délai couvre aussi la lecture du corps', r3.code, (c) => c === 'TIMEOUT');
  }

  console.log('\n7. Langue : la formule suit le brouillon, une langue inconnue n\'est pas annoncée');
  {
    const sw = creerServiceWorker({ geminiApiKey: 'AIzaCleValide123456789' }, async () => reponseJson(200, {
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Hello,\n\nPlease open your account settings and check the recovery phone.' }] } }]
    }));
    const r = await sw.envoyer({ action: 'genererBrouillon', thread: { titre: 'Konto gesperrt', corps: 'Wie kann ich mich anmelden?', langue: '' } });
    check('brouillon anglais clos en anglais', r.draft, (t) => /Best regards,$/.test(t));
    check('aucune langue annoncée au modèle quand elle est inconnue',
      JSON.parse(sw.requetesHttp[0].options.body).contents[0].parts[0].text, (t) => !t.includes('Langue détectée'));
  }

  console.log('\n8. L\'IA ne parle jamais au demandeur d\'un message mal affiché');
  {
    const repondre = (texte) => async () => reponseJson(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: texte }] } }] });
    const cle = { geminiApiKey: 'AIzaCleValide123456789', systemPrompt: 'Mon prompt personnel.' };
    const demande = (corps) => ({ action: 'genererBrouillon', cacheThreadId: '55', thread: { titre: 'Compte bloqué', corps, extraitSeul: true } });

    const bon = creerServiceWorker(cle, repondre('Bonjour,\n\nQuel message d\'erreur voyez-vous ?'));
    check('brouillon normal accepté', (await bon.envoyer(demande('Je ne peux plus…'))).success, (v) => v === true);
    const envoi = JSON.parse(bon.requetesHttp[0].options.body);
    check('interdiction présente même avec un prompt personnalisé', envoi.systemInstruction.parts[0].text,
      (t) => t.includes('Mon prompt personnel.') && /Ne dis jamais que son message/.test(t));
    check('l\'extrait n\'est plus présenté comme une question non lue', envoi.contents[0].parts[0].text, (t) => !/n'a pas été lue/.test(t));

    for (const phrase of [
      'Le corps de votre message ne s\'affiche pas complètement, pouvez-vous préciser ?',
      'Votre question semble avoir été coupée.',
      'Il semble que votre message soit incomplet.',
      'It looks like your message was cut off.'
    ]) {
      const sw = creerServiceWorker(cle, repondre('Bonjour,\n\n' + phrase));
      const r = await sw.envoyer(demande('Je ne peux plus…'));
      check('refusé et non mis en cache : « ' + phrase.slice(0, 45) + ' »',
        r.code === 'INTERNAL_LEAK' && !('brouillon_cache_55' in sw.local), (v) => v === true);
    }

    const legitime = creerServiceWorker(cle, repondre('Bonjour,\n\nSi votre message est tronqué dans Gmail, cliquez sur « Afficher l\'intégralité ».'));
    check('sujet légitime (message tronqué dans Gmail) non bloqué',
      (await legitime.envoyer(demande('Mes messages sont tronqués dans Gmail'))).success, (v) => v === true);
    const erreur = creerServiceWorker(cle, repondre('Bonjour,\n\nSi le message d\'erreur ne s\'affiche pas complètement, agrandissez la fenêtre.'));
    check('un message d\'erreur mal affiché n\'est pas confondu',
      (await erreur.envoyer(demande('Je ne peux plus…'))).success, (v) => v === true);

    const gemini = fs.readFileSync('gas/Gemini.gs', 'utf8');
    check('même interdiction dans les deux prompts Apps Script',
      (gemini.match(/\$\{CONSIGNE_LECTURE_INTERNE\}/g) || []).length, (n) => n === 2);
  }

  console.log('\n9. Brouillon demandé depuis un fil : conservé, sans devenir annulable par « Arrêter »');
  {
    let repondre;
    const sw = creerServiceWorker({ geminiApiKey: 'AIzaCleValide123456789' }, () => new Promise((resolve) => {
      repondre = () => resolve(reponseJson(200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Bonjour, voici.' }] } }] }));
    }));
    const p = sw.envoyer({ action: 'genererBrouillon', cacheThreadId: '66', depuisFil: true, thread: { titre: 'T', corps: 'Q' } }, 7);
    await new Promise((r) => setTimeout(r, 10));
    check('« Arrêter » ne le coupe pas', (await sw.envoyer({ action: 'annulerPreGeneration' }, 7)).cancelledCount, (n) => n === 0);
    repondre();
    await p;
    check('conservé comme lu en entier', sw.local.brouillon_cache_66, (e) => !!e && e.extraitSeul === false);
  }

  console.log('\n' + (fails === 0 ? 'Tous les tests passent.' : fails + ' test(s) en échec.'));
  process.exit(fails ? 1 : 0);
})();
