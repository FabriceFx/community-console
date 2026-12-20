/**
 * Bibliothèque des 6 réponses types, variables, export/import JSON, i18n et conformité MV3 (F2, §5, §6, §8.6).
 */
const fs = require('fs'), vm = require('vm');

let fails = 0;
const check = (n, a, p) => {
  const ok = p(a);
  if (!ok) fails++;
  console.log((ok ? '  OK   ' : '  ECHEC') + ' ' + n);
  if (!ok) console.log('        obtenu : ' + JSON.stringify(a));
};

function creerEnvModeles() {
  const syncStore = {};
  let ecritureRefusee = false;
  const ctx = {
    JSON, Object, Array, String, Number, Math, Date, RegExp, Error, Promise,
    chrome: {
      runtime: { lastError: null },
      storage: {
        sync: {
          get(cles, cb) {
            if (cles === null) { cb(Object.assign({}, syncStore)); return; }
            const out = {};
            (Array.isArray(cles) ? cles : [cles]).forEach((k) => { if (k in syncStore) out[k] = syncStore[k]; });
            cb(out);
          },
          set(valeurs, cb) {
            if (ecritureRefusee) {
              ctx.chrome.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
              if (cb) cb();
              ctx.chrome.runtime.lastError = null;
              return;
            }
            Object.assign(syncStore, valeurs);
            if (cb) cb();
          },
          remove(cles, cb) { (Array.isArray(cles) ? cles : [cles]).forEach((k) => { delete syncStore[k]; }); if (cb) cb(); }
        }
      }
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('extension/modeles.js', 'utf8'), ctx);
  return {
    lib: ctx.PE_MODELES,
    syncStore,
    refuserEcriture: () => { ecritureRefusee = true; },
    accepterEcriture: () => { ecritureRefusee = false; }
  };
}

(async () => {
  console.log('\n1. Les 6 modèles par défaut et le remplacement de {prenom}, {produit}, {langue} (§8.6)');
  {
    const { lib } = creerEnvModeles();
    const defauts = lib.obtenirModelesParDefaut();

    check('exactement 6 modèles par défaut', defauts.length, (n) => n === 6);
    check('raccourcis Alt+1 à Alt+6 attribués', defauts.map((m) => m.raccourci).join(','),
      (s) => s === 'Alt+1,Alt+2,Alt+3,Alt+4,Alt+5,Alt+6');

    defauts.forEach((m, i) => {
      const rendu = lib.remplacerVariablesModele(m.contenu, {
        prenom: 'Camille Dupont',
        produit: 'ProduitDuFil',
        langue: 'fr'
      });
      check('modèle ' + (i + 1) + ' : aucune variable brute restante', rendu,
        (t) => !/\{(prenom|produit|langue)\}/.test(t) && t.includes('Bonjour Camille,'));
      check('modèle ' + (i + 1) + ' : ni compte du fil ni code de langue dans le texte public', rendu,
        (t) => !t.includes('ProduitDuFil') && !t.includes('(fr)'));
    });

    const sansPrenom = lib.remplacerVariablesModele('Bonjour {prenom},\nCompte {produit} ({langue}).', {
      prenom: 'Auteur inconnu',
      produit: 'Inconnu',
      langue: 'fr'
    });
    check('prénom inconnu donne « Bonjour, » sans espace parasite', sansPrenom,
      (t) => t === 'Bonjour,\nCompte Google (fr).');

    // Une bibliothèque enregistrée avant la correction porte encore l'ancienne mention
    const ancien = creerEnvModeles();
    ancien.syncStore.reponsesTypes = [{ id: 'a', titre: 'A', raccourci: '', contenu: 'Sécuriser votre compte {produit} ({langue}), puis ma note sur {produit}.' }];
    check('mention retirée des modèles déjà enregistrés, le reste intact',
      (await ancien.lib.chargerModelesSync())[0].contenu, (t) => t === 'Sécuriser votre compte Google, puis ma note sur {produit}.');

    const antiRegex = lib.remplacerVariablesModele('Bonjour {prenom},', { prenom: '$&Test' });
    check('protection contre les séquences spéciales $& de replace()', antiRegex,
      (t) => t === 'Bonjour $&Test,');
  }

  console.log('\n2. Aller-retour Export JSON → Import JSON et stockage chrome.storage.sync (§8.6)');
  {
    const { lib, syncStore } = creerEnvModeles();
    const personnalises = lib.obtenirModelesParDefaut();
    personnalises[0].contenu += '\nNote personnelle ajoutée.';

    const exporte = lib.exporterModelesJson(personnalises);
    const reimporte = lib.importerModelesJson(exporte);
    check('export puis import JSON restitue les 6 modèles à l\'identique',
      JSON.stringify(reimporte) === JSON.stringify(personnalises), (v) => v === true);

    await lib.sauvegarderModelesSync(reimporte);
    const relus = await lib.chargerModelesSync();
    check('aller-retour chrome.storage.sync identique',
      JSON.stringify(relus) === JSON.stringify(personnalises), (v) => v === true);

    // Test de segmentation automatique au-delà de 6 Ko (limite QUOTA_BYTES_PER_ITEM de sync)
    const volumineux = lib.obtenirModelesParDefaut().map((m) => Object.assign({}, m, {
      contenu: m.contenu + '\n' + 'Détail complémentaire. '.repeat(60)
    }));
    await lib.sauvegarderModelesSync(volumineux);
    check('segmentation activée pour les bibliothèques volumineuses', typeof syncStore.reponsesTypesNbSegments, (t) => t === 'number');
    const relusVolumineux = await lib.chargerModelesSync();
    check('bibliothèque segmentée restituée sans perte',
      JSON.stringify(relusVolumineux) === JSON.stringify(volumineux), (v) => v === true);

    // Une écriture refusée (quota de Chrome Sync) ne doit pas emporter la bibliothèque en place
    const refus = creerEnvModeles();
    await refus.lib.sauvegarderModelesSync(volumineux);
    refus.refuserEcriture();
    let rejet = false;
    try { await refus.lib.sauvegarderModelesSync(personnalises); } catch (e) { rejet = true; }
    refus.accepterEcriture();
    check('écriture refusée signalée', rejet, (v) => v === true);
    check('bibliothèque précédente intacte après un refus',
      JSON.stringify(await refus.lib.chargerModelesSync()) === JSON.stringify(volumineux), (v) => v === true);

    // Passage segmenté → direct : les anciens segments ne doivent ni gagner ni traîner
    const court = [{ id: 'a', titre: 'A', raccourci: '', contenu: 'Bref.' }];
    await lib.sauvegarderModelesSync(court);
    check('retour à une petite bibliothèque, sans reste de segments',
      JSON.stringify(await lib.chargerModelesSync()) === JSON.stringify(court) && Object.keys(syncStore).join() === 'reponsesTypes',
      (v) => v === true);
  }

  console.log('\n3. Raccourcis clavier compatibles AZERTY (Digit1..Digit6)');
  {
    const { lib } = creerEnvModeles();
    check('Alt + Digit1 sur clavier AZERTY (key="&", shiftKey=false) → Alt+1',
      lib.raccourciDepuisEvenement({ altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, code: 'Digit1', key: '&' }),
      (r) => r === 'Alt+1');
  }

  console.log('\n4. Parité bilingue _locales/fr et _locales/en & conformité Manifest V3 (§5 & §6)');
  {
    const fr = JSON.parse(fs.readFileSync('extension/_locales/fr/messages.json', 'utf8'));
    const en = JSON.parse(fs.readFileSync('extension/_locales/en/messages.json', 'utf8'));
    const clesFr = Object.keys(fr).sort();
    const clesEn = Object.keys(en).sort();
    check('mêmes clés dans _locales/fr et _locales/en', JSON.stringify(clesFr) === JSON.stringify(clesEn), (v) => v === true);
    check('aucun message vide', clesFr.every((k) => fr[k].message && en[k].message), (v) => v === true);

    const manifest = JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8'));
    check('manifest_version 3', manifest.manifest_version, (v) => v === 3);
    check('permission limitée à storage uniquement', JSON.stringify(manifest.permissions), (p) => p === '["storage"]');
    // Les deux domaines Apps Script servent à la WebApp : sans eux, Chrome masque ses pages
    // d'erreur au service worker, et expliquerReponseInattendue n'a plus rien à expliquer.
    check('host_permissions limitées à la Console, aux 2 API IA et à la WebApp',
      JSON.stringify(manifest.host_permissions.slice().sort()),
      (h) => h === JSON.stringify([
        'https://api.anthropic.com/*',
        'https://generativelanguage.googleapis.com/*',
        'https://script.google.com/*',
        'https://script.googleusercontent.com/*',
        'https://support.google.com/s/community/*'
      ]));

    ['extension/options.html', 'extension/popup.html'].forEach((fichier) => {
      const html = fs.readFileSync(fichier, 'utf8');
      check(fichier + ' : aucun gestionnaire inline onclick/onchange (CSP MV3)',
        /\bon(click|change|input|submit)\s*=/i.test(html), (v) => v === false);
    });
  }

  console.log('\n' + (fails === 0 ? 'Tous les tests passent.' : fails + ' test(s) en échec.'));
  process.exit(fails ? 1 : 0);
})();
