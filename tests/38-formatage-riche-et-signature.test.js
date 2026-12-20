/**
 * Formatage riche dans l'éditeur (gras `**...**` et URL cliquables `<a href>`)
 * et signature paramétrable avec formule de politesse.
 */
const fs = require('fs'), vm = require('vm');

let fails = 0;
const check = (n, a, p) => {
  const ok = p(a);
  if (!ok) fails++;
  console.log((ok ? '  OK   ' : '  ECHEC') + ' ' + n);
  if (!ok) console.log('        obtenu : ' + JSON.stringify(a));
};

const ctx = {
  JSON, Object, Array, String, Number, Math, Date, RegExp, Error, Promise
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('extension/modeles.js', 'utf8'), ctx);
const lib = ctx.PE_MODELES;

console.log('\n1. Transformation du gras (**texte** et ** texte ** avec espaces)');
{
  const htmlEspaces = lib.convertirBrouillonEnHtmlRiche('Cliquez sur ** Paramètres ** puis sur **Sécurité**.');
  check('** Paramètres ** (avec espaces internes) converti en <strong>', htmlEspaces,
    (h) => h.includes('<strong>Paramètres</strong>'));
  check('**Sécurité** (sans espace) converti en <strong> sur la même ligne', htmlEspaces,
    (h) => h.includes('<strong>Sécurité</strong>'));
  check('aucun double astérisque résiduel', htmlEspaces, (h) => !h.includes('**'));

  const htmlXss = lib.convertirBrouillonEnHtmlRiche('Test **<img src=x onerror=alert(1)>** sûr.');
  check('échappement HTML strict à l\'intérieur du gras (anti-XSS)', htmlXss,
    (h) => h.includes('<strong>&lt;img src=x onerror=alert(1)&gt;</strong>') && !h.includes('<img'));
}

console.log('\n2. Transformation des URL en liens cliquables <a href="...">');
{
  const texteLiens = [
    '1. Ouvrez https://g.co/recover.',
    '2. Vérifiez vos sessions (https://myaccount.google.com/device-activity).',
    '3. Consultez le [guide complet](https://faucheux.bzh/recuperer-compte-google) ou g.co/recover.'
  ].join('\n');

  const html = lib.convertirBrouillonEnHtmlRiche(texteLiens);
  check('liste numérotée convertie en <ol><li>', html, (h) => h.startsWith('<ol><li>') && h.endsWith('</li></ol>'));
  check('URL brute convertie en <a href> avec point final hors du lien', html,
    (h) => h.includes('<a href="https://g.co/recover" target="_blank" rel="noopener noreferrer">https://g.co/recover</a>.'));
  check('URL entre parenthèses exclut la parenthèse fermante et le point', html,
    (h) => h.includes('(<a href="https://myaccount.google.com/device-activity" target="_blank" rel="noopener noreferrer">https://myaccount.google.com/device-activity</a>).'));
  check('lien Markdown [Libellé](URL) converti en <a href>', html,
    (h) => h.includes('<a href="https://faucheux.bzh/recuperer-compte-google" target="_blank" rel="noopener noreferrer">guide complet</a>'));
  check('raccourci g.co/recover sans https:// reçoit https:// dans href', html,
    (h) => h.includes('<a href="https://g.co/recover" target="_blank" rel="noopener noreferrer">g.co/recover</a>.'));
}

console.log('\n3. Formule de politesse et prénom paramétrables');
{
  const corpsFr = 'Bonjour Marie,\n\n1. Ouvrez https://g.co/recover.';
  const signeFr = lib.apposerClotureEtSignature(corpsFr, {
    langue: 'fr',
    signature: 'Fabrice',
    closingFormulaFr: 'Bonne journée,'
  });
  check('formule personnalisée + prénom apposés en français', signeFr,
    (t) => t.endsWith('\n\nBonne journée,\nFabrice'));

  const idempotent = lib.apposerClotureEtSignature(signeFr, {
    langue: 'fr',
    signature: 'Fabrice',
    closingFormulaFr: 'Bonne journée,'
  });
  check('aucune double signature si déjà signé', idempotent, (t) => t === signeFr);

  const avecDoublonIa = lib.apposerClotureEtSignature('Bonjour Marie,\n\nVoici la marche à suivre.\n\nCordialement,', {
    langue: 'fr',
    signature: 'Fabrice',
    closingFormulaFr: 'Bien cordialement,'
  });
  check('remplace une clôture générique de l\'IA au lieu de l\'empiler', avecDoublonIa,
    (t) => t === 'Bonjour Marie,\n\nVoici la marche à suivre.\n\nBien cordialement,\nFabrice');

  const signeEn = lib.apposerClotureEtSignature('Hello John,\n\n1. Open https://g.co/recover.', {
    langue: 'en',
    signature: 'Fabrice'
  });
  check('formule anglaise par défaut employée sur un fil en anglais', signeEn,
    (t) => t.endsWith('\n\nBest regards,\nFabrice'));

  const sansFormule = lib.apposerClotureEtSignature(corpsFr, {
    langue: 'fr',
    signature: '',
    closingFormulaFr: ''
  });
  check('champs volontairement vidés : rien n\'est imposé', sansFormule, (t) => t === corpsFr);
}

console.log('\n4. Intégration de bout en bout avec le Service Worker et execCommand("insertHTML")');
(async () => {
  let commandeExec = null;
  let valeurExec = null;

  // Vérifie que background.js signe bien le brouillon généré
  let ecouteurSw = null;
  const localSw = {
    geminiApiKey: 'AIzaCleTest123456789',
    peSignature: 'Fabrice',
    closingFormulaFr: 'Très bonne journée,'
  };
  const ctxSw = {
    console: { log() {}, warn() {}, error() {} },
    Date, Math, JSON, Promise, String, Object, Array, Number, RegExp, Error, encodeURIComponent,
    chrome: {
      storage: {
        local: {
          get: (cles, cb) => {
            if (cles === null) { cb(Object.assign({}, localSw)); return; }
            const o = {};
            (Array.isArray(cles) ? cles : [cles]).forEach((k) => { if (k in localSw) o[k] = localSw[k]; });
            cb(o);
          },
          set: (v, cb) => { Object.assign(localSw, v); if (cb) cb(); },
          remove: (_c, cb) => { if (cb) cb(); }
        },
        session: {
          get: (_c, cb) => cb({}),
          set: (_v, cb) => { if (cb) cb(); },
          remove: (_c, cb) => { if (cb) cb(); }
        }
      },
      runtime: {
        onInstalled: { addListener() {} },
        onMessage: { addListener: (fn) => { ecouteurSw = fn; } }
      }
    },
    fetch: async () => ({
      status: 200,
      ok: true,
      text: async () => JSON.stringify({
        candidates: [{
          content: {
            parts: [{ text: 'Bonjour Paul,\n\nAllez dans ** Paramètres ** sur https://g.co/recover.' }]
          }
        }]
      })
    })
  };
  ctxSw.globalThis = ctxSw;
  vm.createContext(ctxSw);
  vm.runInContext(fs.readFileSync('extension/i18n.js', 'utf8'), ctxSw);
  vm.runInContext(fs.readFileSync('extension/modeles.js', 'utf8'), ctxSw);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), ctxSw);

  const repSw = await new Promise((res) => {
    ecouteurSw({
      action: 'genererBrouillon',
      thread: { titre: 'Test', corps: 'Question en français', prenom: 'Paul', langue: 'fr' }
    }, { tab: { id: 7 } }, res);
  });

  check('le Service Worker renvoie un brouillon signé avec formule + prénom', repSw.draft,
    (d) => d.endsWith('Très bonne journée,\nFabrice'));

  // Vérifie que content.js appelle bien execCommand('insertHTML', false, htmlRiche) avec <strong> et <a href>
  const editeurMock = {
    tagName: 'DIV',
    isContentEditable: true,
    innerText: '',
    textContent: '',
    getAttribute: (k) => (k === 'contenteditable' ? 'true' : null),
    getBoundingClientRect: () => ({ width: 300, height: 100 }),
    focus() {},
    scrollIntoView() {},
    dispatchEvent() { return true; },
    appendChild() {}
  };

  const ctxContent = {
    console: { log() {}, warn() {}, error() {} },
    Event: function (t) { this.type = t; },
    InputEvent: function (t, i) { this.type = t; Object.assign(this, i || {}); },
    MutationObserver: function () { this.observe = () => {}; },
    setTimeout: () => 1,
    setInterval: () => 1,
    clearInterval: () => {},
    navigator: { language: 'fr-FR' },
    window: {
      location: { pathname: '/s/community/forum/1/thread/2', href: 'https://support.google.com/s/community/forum/1/thread/2' },
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', backgroundColor: 'rgb(255,255,255)' }),
      getSelection: () => ({ removeAllRanges() {}, addRange() {} })
    },
    document: {
      body: { appendChild() {}, querySelectorAll: () => [] },
      documentElement: {},
      addEventListener() {},
      getElementById: () => null,
      querySelectorAll: (sel) => (String(sel).includes('contenteditable') ? [editeurMock] : []),
      querySelector: () => null,
      createRange: () => ({ selectNodeContents() {} }),
      execCommand: (cmd, _ui, val) => {
        commandeExec = cmd;
        valeurExec = val;
        editeurMock.innerText = 'Rempli via insertHTML';
        return true;
      }
    },
    chrome: {
      runtime: { getManifest: () => ({ version: '1.18.1' }), sendMessage: (_m, cb) => cb({}) },
      storage: { local: { get: (_k, cb) => cb({}) }, sync: { get: (_k, cb) => cb({}) } }
    },
    Promise, JSON, Object, Array, String, Number, Math, Date, RegExp, Error
  };
  ctxContent.globalThis = ctxContent;
  vm.createContext(ctxContent);
  ['extension/i18n.js', 'extension/selecteurs.js', 'extension/modeles.js', 'extension/content.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(f, 'utf8'), ctxContent);
  });

  await ctxContent.insererBrouillonEditeur(repSw.draft);
  check('execCommand emploie désormais "insertHTML" (et non plus "insertText" brut)',
    commandeExec, (c) => c === 'insertHTML');
  check('le HTML injecté dans l\'éditeur contient <strong>, <a href> et la signature',
    valeurExec,
    (v) => v.includes('<strong>Paramètres</strong>') &&
           v.includes('<a href="https://g.co/recover"') &&
           v.includes('Très bonne journée,<br>Fabrice'));

  console.log('\n' + (fails === 0 ? 'Tous les tests passent.' : fails + ' test(s) en échec.'));
  process.exit(fails ? 1 : 0);
})();
