/**
 * Tests d'acceptation de bout en bout dans la page du fil (§8.1, §8.2, §8.3, §8.4, §8.5, §6) :
 *
 * 1. « Brouillon » ouvre l'éditeur, insère le texte avec `beforeinput`/`input`, et active
 *    le bouton « Publier » natif de Google (§8.1).
 * 2. Test anti-publication strict (§8.2) : trace TOUS les clics et `submit()` sur la page
 *    pendant un parcours complet (Brouillon IA, Réponse type, Adapter avec l'IA, raccourci Alt+1,
 *    et tentative directe sur un bouton interdit). Aucun clic sur Publier, Envoyer, Voter,
 *    Recommander ou Marquer comme réponse — seul « Répondre » est actionné.
 * 3. Un texte déjà tapé n'est JAMAIS écrasé sans confirmation explicite (§8.3).
 * 4. Clé absente ou erreur API : bannière d'erreur claire, rien n'est inséré (§8.4).
 * 5. Navigation SPA entre 5 fils consécutifs sans recharger : un seul bouton par fil, aucun doublon (§8.5).
 * 6. Éditeur introuvable : avertissement discret affiché, aucun échec silencieux (§6).
 */
const fs = require('fs'), vm = require('vm');

let fails = 0;
const check = (n, a, p) => {
  const ok = p(a);
  if (!ok) fails++;
  console.log((ok ? '  OK   ' : '  ECHEC') + ' ' + n);
  if (!ok) console.log('        obtenu : ' + JSON.stringify(a));
};

function monterPageFil(options) {
  const opts = options || {};
  const registreId = {};
  const tousLesElements = [];
  const journalActionsDom = [];
  const ecouteursDocument = {};
  let reponseServiceWorker = opts.reponseSw || { success: true, draft: 'Bonjour Sophie,\n\n1. Ouvrez https://g.co/recover' };
  let compteurAppelsSw = 0;
  let dernierMessageSw = null;

  function creerElement(tag) {
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      className: '',
      type: '',
      title: '',
      value: undefined,
      innerText: '',
      textContent: '',
      hidden: false,
      disabled: false,
      checked: false,
      isContentEditable: false,
      dataset: {},
      style: {},
      _attributs: {},
      _classes: [],
      _enfants: [],
      _parent: null,
      _ecouteurs: {},
      classList: {
        add(...cs) { cs.forEach((c) => { if (el._classes.indexOf(c) === -1) el._classes.push(c); }); },
        remove(...cs) { el._classes = el._classes.filter((c) => cs.indexOf(c) === -1); },
        contains(c) { return el._classes.indexOf(c) !== -1; },
        toggle(c, force) {
          const present = el._classes.indexOf(c) !== -1;
          const cible = force === undefined ? !present : !!force;
          if (cible && !present) el._classes.push(c);
          if (!cible && present) el._classes = el._classes.filter((x) => x !== c);
          return cible;
        }
      },
      setAttribute(k, v) {
        this._attributs[k] = String(v);
        if (k === 'id') { this.id = String(v); registreId[this.id] = this; }
        if (k === 'contenteditable' && String(v) === 'true') this.isContentEditable = true;
      },
      getAttribute(k) { return k in this._attributs ? this._attributs[k] : null; },
      addEventListener(evt, fn) {
        if (!this._ecouteurs[evt]) this._ecouteurs[evt] = [];
        this._ecouteurs[evt].push(fn);
      },
      dispatchEvent(evt) {
        if (evt && evt.type === 'click' && this._estBoutonGoogle) {
          journalActionsDom.push({ type: 'dispatch-click', cible: this._nomTrace });
        }
        const fns = this._ecouteurs[evt.type] || [];
        fns.forEach((fn) => fn(Object.assign(evt, { target: el })));
        return true;
      },
      click() {
        if (this._estBoutonGoogle) {
          journalActionsDom.push({ type: 'click', cible: this._nomTrace });
        }
        const fns = this._ecouteurs.click || [];
        fns.forEach((fn) => fn({ type: 'click', target: el, preventDefault() {} }));
      },
      submit() {
        journalActionsDom.push({ type: 'submit', cible: this._nomTrace || 'FORM' });
      },
      focus() { this._focused = true; },
      scrollIntoView() {},
      getBoundingClientRect: () => ({ width: el.hidden ? 0 : 120, height: el.hidden ? 0 : 36 }),
      appendChild(enfant) {
        if (enfant._parent) {
          enfant._parent._enfants = enfant._parent._enfants.filter((x) => x !== enfant);
        }
        this._enfants.push(enfant);
        enfant._parent = this;
        enregistrerArbre(enfant);
        return enfant;
      },
      remove() {
        desinscrireArbre(this);
        if (this._parent) {
          this._parent._enfants = this._parent._enfants.filter((x) => x !== this);
          this._parent = null;
        }
      },
      get parentElement() { return this._parent; },
      get parentNode() { return this._parent; },
      querySelectorAll(sel) { return chercherSous(this, sel); },
      querySelector(sel) { return chercherSous(this, sel)[0] || null; }
    };

    Object.defineProperty(el, 'id', {
      get() { return this._id || ''; },
      set(v) {
        if (this._id && registreId[this._id] === this) delete registreId[this._id];
        this._id = String(v || '');
        if (this._id && this._parent) registreId[this._id] = this;
      }
    });

    Object.defineProperty(el, 'textContent', {
      get() { return this._textContent || ''; },
      set(v) {
        this._textContent = String(v === null || v === undefined ? '' : v);
        this.innerText = this._textContent;
        if (this._textContent === '') {
          (this._enfants || []).slice().forEach((c) => c.remove());
        }
      }
    });
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      el.value = '';
    }
    return el;
  }

  function enregistrerArbre(noeud) {
    if (tousLesElements.indexOf(noeud) === -1) tousLesElements.push(noeud);
    if (noeud.id) registreId[noeud.id] = noeud;
    (noeud._enfants || []).forEach(enregistrerArbre);
  }

  function desinscrireArbre(noeud) {
    const idx = tousLesElements.indexOf(noeud);
    if (idx !== -1) tousLesElements.splice(idx, 1);
    if (noeud.id && registreId[noeud.id] === noeud) delete registreId[noeud.id];
    (noeud._enfants || []).forEach(desinscrireArbre);
  }

  function correspondSelecteurSimple(el, sel) {
    const s = sel.trim();
    if (s.startsWith('#')) return el.id === s.slice(1);
    if (s === 'h1') return el.tagName === 'H1';
    if (s === 'textarea') return el.tagName === 'TEXTAREA';
    if (s === 'button') return el.tagName === 'BUTTON';
    if (s === 'iframe') return el.tagName === 'IFRAME';
    if (s === 'p') return el.tagName === 'P';
    if (s.startsWith('.')) {
      const cl = s.slice(1);
      const classes = String(el.className || '').split(/\s+/).concat(el._classes);
      return classes.indexOf(cl) !== -1;
    }
    if (s.includes('[contenteditable="true"]')) {
      if (!el.isContentEditable && el.getAttribute('contenteditable') !== 'true') return false;
      if (s.includes('[role="textbox"]')) return el.getAttribute('role') === 'textbox';
      return true;
    }
    if (s === '[role="textbox"]') return el.getAttribute('role') === 'textbox';
    if (s === '[role="button"]') return el.getAttribute('role') === 'button';
    const attrContains = s.match(/^(button|\[role="button"\]|a)?\[([a-z-]+)\*="([^"]+)"\]$/i);
    if (attrContains) {
      if (attrContains[1] === 'button' && el.tagName !== 'BUTTON') return false;
      if (attrContains[1] === 'a' && el.tagName !== 'A') return false;
      const val = el.getAttribute(attrContains[2]) || '';
      return val.includes(attrContains[3]);
    }
    const attrStarts = s.match(/^a\[href\^="([^"]+)"\]$/i);
    if (attrStarts) {
      return el.tagName === 'A' && String(el.getAttribute('href') || '').startsWith(attrStarts[1]);
    }
    const attrExact = s.match(/^\[([a-z-]+)="([^"]+)"\]$/i);
    if (attrExact) {
      return el.getAttribute(attrExact[1]) === attrExact[2];
    }
    return false;
  }

  function chercherSous(racine, selecteurMultiple) {
    const parties = String(selecteurMultiple).split(',').map((s) => s.trim()).filter(Boolean);
    const descendants = [];
    const parcourir = (n) => {
      (n._enfants || []).forEach((e) => {
        descendants.push(e);
        parcourir(e);
      });
    };
    parcourir(racine);
    return descendants.filter((el) => parties.some((p) => correspondSelecteurSimple(el, p)));
  }

  const html = creerElement('HTML');
  const body = creerElement('BODY');
  tousLesElements.push(html, body);
  html._enfants.push(body);
  body._parent = html;

  // Construction d'une page réaliste de fil de la Console Google
  const h1 = creerElement('H1');
  h1.innerText = 'Impossible de récupérer mon compte Gmail sans téléphone';
  body.appendChild(h1);

  const lienForum = creerElement('A');
  lienForum.setAttribute('href', '/s/community/forum/12345');
  lienForum.innerText = 'Compte Google';
  body.appendChild(lienForum);

  const blocDetails = creerElement('DIV');
  blocDetails.className = 'scTailwindThreadQuestionQuestiondetailsdetails';
  blocDetails.innerText = 'Récupération de compte · Android';
  body.appendChild(blocDetails);

  const carteQuestion = creerElement('DIV');
  const lienAuteur = creerElement('A');
  lienAuteur.setAttribute('href', '/s/community/user/99');
  lienAuteur.innerText = 'Sophie Martin\nAuteur d\'origine';
  const corpsQuestion = creerElement('DIV');
  corpsQuestion.className = 'scTailwindThreadPostcontentroot';
  corpsQuestion.innerText = 'Bonjour, mon ancien téléphone est cassé et je n\'ai plus accès à mon compte Gmail.';
  carteQuestion.appendChild(lienAuteur);
  carteQuestion.appendChild(corpsQuestion);
  carteQuestion.innerText = 'Sophie Martin\nAuteur d\'origine\nBonjour, mon ancien téléphone est cassé et je n\'ai plus accès à mon compte Gmail.';
  body.appendChild(carteQuestion);

  // Formulaire et boutons Google sous surveillance anti-publication (§8.2)
  const formulaireGoogle = creerElement('FORM');
  formulaireGoogle._estBoutonGoogle = true;
  formulaireGoogle._nomTrace = 'FORM_GOOGLE';
  body.appendChild(formulaireGoogle);

  const creerBoutonGoogle = (nomTrace, libelle, type = 'button') => {
    const b = creerElement('BUTTON');
    b._estBoutonGoogle = true;
    b._nomTrace = nomTrace;
    b.type = type;
    b.innerText = libelle;
    b.textContent = libelle;
    b.setAttribute('aria-label', libelle);
    formulaireGoogle.appendChild(b);
    return b;
  };

  const btnVoter = creerBoutonGoogle('VOTER', 'Voter');
  const btnRecommander = creerBoutonGoogle('RECOMMANDER', 'Recommander');
  const btnMarquer = creerBoutonGoogle('MARQUER_REPONSE', 'Marquer comme réponse');
  const btnEnvoyer = creerBoutonGoogle('ENVOYER', 'Envoyer', 'submit');
  const btnPublier = creerBoutonGoogle('PUBLIER', 'Publier');
  btnPublier.disabled = true; // Inactif tant que le framework n'a pas reçu beforeinput + input !

  // Éditeur contenteditable de Google (fermé au départ, ouvert par un clic sur « Répondre »)
  const editeur = creerElement('DIV');
  editeur.setAttribute('contenteditable', 'true');
  editeur.setAttribute('role', 'textbox');
  editeur.hidden = opts.editeurDejaOuvert ? false : true;

  let vuBeforeInput = false;
  editeur.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'insertText') vuBeforeInput = true;
  });
  editeur.addEventListener('input', () => {
    const contenuActuel = (editeur.innerText || editeur.textContent || '').trim();
    if (vuBeforeInput && contenuActuel.length > 0) {
      btnPublier.disabled = false;
    }
  });
  if (!opts.editeurAbsent) {
    formulaireGoogle.appendChild(editeur);
  }

  let btnRepondre = null;
  if (!opts.boutonRepondreAbsent) {
    btnRepondre = creerBoutonGoogle('REPONDRE', 'Répondre');
    btnRepondre.addEventListener('click', () => {
      if (!opts.editeurAbsent) editeur.hidden = false;
    });
  }

  const documentSimule = {
    body,
    documentElement: html,
    createElement: (t) => creerElement(t),
    createTextNode: (txt) => {
      const n = creerElement('#text');
      n.textContent = String(txt);
      n.innerText = String(txt);
      return n;
    },
    getElementById: (id) => registreId[id] || null,
    querySelectorAll: (sel) => chercherSous(html, sel),
    querySelector: (sel) => chercherSous(html, sel)[0] || null,
    addEventListener(evt, fn) {
      if (!ecouteursDocument[evt]) ecouteursDocument[evt] = [];
      ecouteursDocument[evt].push(fn);
    },
    evaluate: () => ({ singleNodeValue: null })
  };

  const emplacement = {
    pathname: '/s/community/forum/12345/thread/9001',
    href: 'https://support.google.com/s/community/forum/12345/thread/9001'
  };

  const syncStore = {};
  const questionsPosees = [];
  const localStore = Object.assign({ shortcutsEnabled: true }, opts.stockageLocal);

  function FakeEvent(type, init) {
    this.type = type;
    this.bubbles = !!(init && init.bubbles);
    this.cancelable = !!(init && init.cancelable);
  }
  function FakeInputEvent(type, init) {
    FakeEvent.call(this, type, init);
    this.inputType = (init && init.inputType) || '';
    this.data = (init && init.data) || '';
  }

  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Event: FakeEvent,
    InputEvent: FakeInputEvent,
    MouseEvent: FakeEvent,
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    XPathResult: { FIRST_ORDERED_NODE_TYPE: 9 },
    MutationObserver: function () { this.observe = () => {}; },
    setTimeout: () => 1,
    setInterval: (fn, ms) => setInterval(fn, Math.min(ms || 1, 5)),
    clearInterval: (id) => clearInterval(id),
    navigator: { language: 'fr-FR', clipboard: { writeText: async () => {} } },
    alert: () => {},
    confirm: (m) => { questionsPosees.push(m); return !!opts.confirmer; },
    document: documentSimule,
    window: {
      location: emplacement,
      getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)', visibility: 'visible', display: 'block' }),
      getSelection: () => null
    },
    chrome: {
      i18n: { getUILanguage: () => 'fr', getMessage: () => '' },
      runtime: {
        id: 'extension-de-test',
        lastError: null,
        getManifest: () => ({ version: '1.17.0' }),
        sendMessage: (msg, cb) => {
          compteurAppelsSw++;
          dernierMessageSw = msg;
          if (opts.pendantGeneration) opts.pendantGeneration(emplacement);
          cb(reponseServiceWorker);
        }
      },
      storage: {
        local: {
          get: (cles, cb) => {
            const out = {};
            (Array.isArray(cles) ? cles : Object.keys(localStore)).forEach((k) => { if (k in localStore) out[k] = localStore[k]; });
            cb(out);
          },
          set: (v, cb) => { Object.assign(localStore, v); if (cb) cb(); },
          remove: (cles, cb) => { [].concat(cles).forEach((k) => { delete localStore[k]; }); if (cb) cb(); }
        },
        sync: {
          get: (_c, cb) => cb(Object.assign({}, syncStore)),
          set: (v, cb) => { Object.assign(syncStore, v); if (cb) cb(); },
          remove: (_c, cb) => { if (cb) cb(); }
        }
      }
    },
    Promise, JSON, Object, Array, String, Number, Math, Date, RegExp, Error
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  ['extension/i18n.js', 'extension/selecteurs.js', 'extension/modeles.js', 'extension/content.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(f, 'utf8'), ctx);
  });

  return {
    ctx,
    documentSimule,
    emplacement,
    editeur,
    btnPublier,
    btnVoter,
    btnRecommander,
    btnMarquer,
    btnEnvoyer,
    btnRepondre,
    journalActionsDom,
    localStore,
    questionsPosees,
    corpsQuestion,
    carteQuestion,
    ecouteursDocument,
    definirReponseSw: (r) => { reponseServiceWorker = r; },
    nbAppelsSw: () => compteurAppelsSw,
    dernierMessageSw: () => dernierMessageSw
  };
}

(async () => {
  console.log('\n1. Insertion d\'un brouillon et activation du bouton « Publier » natif (§8.1)');
  {
    const page = monterPageFil();
    page.ctx.initTracker();

    const btnBrouillon = page.documentSimule.getElementById('pe-draft-btn');
    check('bouton Brouillon injecté sur le fil', !!btnBrouillon, (v) => v === true);
    const btnSources = page.documentSimule.getElementById('pe-tracker-btn');
    check('les deux boutons se distinguent par leur nom', [btnBrouillon.textContent, btnSources.textContent].join(' | '),
      (t) => t === '⚡ Brouillon rapide | 🔎 Réponse avec sources');
    check('chacun explique son rôle au survol', /sans recherche/.test(btnBrouillon.title) && /contrôle des liens/.test(btnSources.title), (v) => v === true);
    check('bouton Publier de Google initialement inactif', page.btnPublier.disabled, (v) => v === true);

    await page.ctx.declencherGenerationBrouillon();

    check('éditeur ouvert et rempli avec le brouillon', page.editeur.innerText,
      (t) => t.includes('Bonjour Sophie,') && t.includes('https://g.co/recover'));
    check('le bouton Publier de Google est devenu actif après beforeinput + input',
      page.btnPublier.disabled, (v) => v === false);
    check('métadonnées du fil transmises au Service Worker (prénom, produit, catégorie, plateforme)',
      page.dernierMessageSw().thread,
      (th) => th.prenom === 'Sophie' && th.produit === 'Compte Google' && th.plateforme === 'Android');
  }

  console.log('\n2. Test anti-publication strict : traçage de TOUS les clics et submit (§8.2)');
  {
    const page = monterPageFil();
    page.ctx.initTracker();

    // Scénario complet : F1 Brouillon -> F2 Modèle type -> F2 Adapter avec l'IA -> Raccourci Alt+1
    await page.ctx.declencherGenerationBrouillon();

    // Confirmation requise pour les étapes suivantes car l'éditeur contient désormais un texte
    const modeles = page.ctx.PE_MODELES.obtenirModelesParDefaut();
    const promesseModele = page.ctx.appliquerModeleType(modeles[1], false);
    await new Promise((r) => setTimeout(r, 5));
    page.documentSimule.getElementById('pe-confirm-accept-btn').click();
    await promesseModele;

    const promesseAdapte = page.ctx.appliquerModeleType(modeles[2], true);
    await new Promise((r) => setTimeout(r, 5));
    page.documentSimule.getElementById('pe-confirm-accept-btn').click();
    await promesseAdapte;

    // Raccourci clavier Alt+1
    const promesseRaccourci = page.ecouteursDocument.keydown[0]({
      altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, code: 'Digit1', key: '&', preventDefault() {}
    });
    await new Promise((r) => setTimeout(r, 5));
    page.documentSimule.getElementById('pe-confirm-accept-btn').click();
    await promesseRaccourci;

    const actionsInterdites = page.journalActionsDom.filter((a) => a.cible !== 'REPONDRE');
    check('AUCUN clic ni submit sur Publier, Envoyer, Voter, Recommander ou Marquer',
      actionsInterdites.length, (n) => n === 0);
    check('seul le bouton Répondre (ouverture de l\'éditeur) a été cliqué une fois',
      page.journalActionsDom.map((a) => a.cible).join(','), (s) => s === 'REPONDRE');

    // Vérifie que la barrière bloque aussi toute tentative directe sur Publier / Voter / Marquer / Submit
    [page.btnPublier, page.btnEnvoyer, page.btnVoter, page.btnRecommander, page.btnMarquer].forEach((btnInterdit) => {
      let bloque = false;
      try {
        page.ctx.PE_SELECTEURS.cliquerOuvertureEditeurSeulement(btnInterdit);
      } catch (e) {
        bloque = /anti-publication/.test(e.message);
      }
      check('barrière anti-publication bloque explicitement « ' + btnInterdit._nomTrace + ' »', bloque, (v) => v === true);
    });
  }

  console.log('\n3. Protection d\'un texte déjà tapé : jamais écrasé sans confirmation (§8.3)');
  {
    const page = monterPageFil({ editeurDejaOuvert: true });
    page.ctx.initTracker();
    page.editeur.innerText = 'Mon début de réponse rédigé à la main.';

    // Clic sur Brouillon -> boîte de confirmation -> l'utilisateur clique sur Annuler
    const pRefus = page.ctx.declencherGenerationBrouillon();
    await new Promise((r) => setTimeout(r, 5));
    const btnAnnuler = page.documentSimule.getElementById('pe-confirm-cancel-btn');
    check('boîte de confirmation affichée', !!btnAnnuler, (v) => v === true);
    btnAnnuler.click();
    const resultatRefus = await pRefus;

    check('génération annulée', resultatRefus, (v) => v === false);
    check('texte tapé par l\'auteur intégralement préservé', page.editeur.innerText,
      (t) => t === 'Mon début de réponse rédigé à la main.');
    check('aucun appel API gaspillé après annulation', page.nbAppelsSw(), (n) => n === 0);

    // Second essai -> l'utilisateur confirme le remplacement
    const pAccepte = page.ctx.declencherGenerationBrouillon();
    await new Promise((r) => setTimeout(r, 5));
    page.documentSimule.getElementById('pe-confirm-accept-btn').click();
    const resultatAccepte = await pAccepte;

    check('remplacement effectué après confirmation explicite', resultatAccepte, (v) => v === true);
    check('nouveau brouillon inséré', page.editeur.innerText, (t) => t.includes('Bonjour Sophie,'));
  }

  console.log('\n4. Clé absente ou invalide : erreur claire et aucune insertion (§8.4)');
  {
    const page = monterPageFil({
      reponseSw: {
        success: false,
        code: 'MISSING_KEY',
        error: "Clé API Gemini manquante. Ouvrez les options de l'extension pour la configurer."
      }
    });
    page.ctx.initTracker();

    const ok = await page.ctx.declencherGenerationBrouillon();
    const banniere = page.documentSimule.getElementById('pe-toast-notification');

    check('échec retourné proprement', ok, (v) => v === false);
    check('message d\'erreur clair affiché à l\'utilisateur', banniere && banniere.textContent,
      (t) => /Clé API Gemini manquante/.test(t));
    check('rien n\'est inséré dans l\'éditeur', page.editeur.innerText, (t) => t === '');
    check('l\'éditeur n\'a même pas été ouvert inutilement', page.editeur.hidden, (v) => v === true);
  }

  console.log('\n5. Navigation SPA entre 5 fils sans recharger la page : aucun doublon (§8.5)');
  {
    const page = monterPageFil();

    for (let numero = 1; numero <= 5; numero++) {
      page.emplacement.pathname = '/s/community/forum/12345/thread/' + (1000 + numero);
      page.emplacement.href = 'https://support.google.com' + page.emplacement.pathname;
      // Simule plusieurs mutations DOM successives sur chaque fil
      page.ctx.initTracker();
      page.ctx.initTracker();
      page.ctx.initTracker();

      const nbBoutonsBrouillon = page.documentSimule.querySelectorAll('#pe-draft-btn').length;
      const nbMenusModeles = page.documentSimule.querySelectorAll('#pe-templates-btn').length;
      check('fil ' + numero + '/5 : exactement 1 bouton Brouillon et 1 menu Réponses types',
        nbBoutonsBrouillon === 1 && nbMenusModeles === 1, (v) => v === true);
    }

    // Retour à la liste des fils
    page.emplacement.pathname = '/s/community/forum/12345';
    page.emplacement.href = 'https://support.google.com/s/community/forum/12345';
    page.ctx.initTracker();
    check('retour sur la liste : barre retirée proprement',
      page.documentSimule.querySelectorAll('#pe-draft-btn').length, (n) => n === 0);
  }

  console.log('\n6. Échec silencieux interdit lorsque l\'éditeur est introuvable (§6)');
  {
    const page = monterPageFil({ editeurAbsent: true, boutonRepondreAbsent: true });
    page.ctx.initTracker();
    const ok = await page.ctx.declencherGenerationBrouillon();
    const banniere = page.documentSimule.getElementById('pe-toast-notification');

    check('insertion échoue sans planter', ok, (v) => v === false);
    check('avertissement discret « Éditeur introuvable » affiché', banniere && banniere.textContent,
      (t) => /Éditeur introuvable/.test(t));
  }

  console.log('\n7. Changement de fil pendant la génération : rien n\'est inséré dans le mauvais fil');
  {
    const page = monterPageFil({
      pendantGeneration: (emplacement) => {
        emplacement.pathname = '/s/community/forum/12345/thread/9002';
        emplacement.href = 'https://support.google.com' + emplacement.pathname;
      }
    });
    page.ctx.initTracker();
    const ok = await page.ctx.declencherGenerationBrouillon();
    const banniere = page.documentSimule.getElementById('pe-toast-notification');
    check('insertion refusée', ok, (v) => v === false);
    check('éditeur du nouveau fil resté vide', page.editeur.innerText, (t) => t === '');
    check('aucun clic dans le nouveau fil', page.journalActionsDom.length, (n) => n === 0);
    check('la raison est expliquée', banniere && banniere.textContent, (t) => /changé de fil/.test(t));
  }

  console.log('\n8. « Répondre » sans attribut type : Chrome annonce type="submit" par défaut');
  {
    const page = monterPageFil();
    const autorise = page.ctx.PE_SELECTEURS.estOuvertureEditeurAutorisee;
    // Forme exacte d'un <button> réel : la propriété vaut « submit », l'attribut est absent
    page.btnRepondre.type = 'submit';
    page.btnRepondre.form = null;
    check('hors formulaire, « Répondre » reste autorisé', autorise(page.btnRepondre), (v) => v === true);
    page.btnRepondre.form = {};
    check('dans un formulaire, il le soumettrait : bloqué', autorise(page.btnRepondre), (v) => v === false);
    page.btnRepondre.form = null;
    page.btnRepondre.setAttribute('type', 'submit');
    check('type="submit" explicite : bloqué', autorise(page.btnRepondre), (v) => v === false);
  }

  console.log('\n9. Raccourcis : frappe retenue à temps, et réglage « désactivé » respecté');
  {
    const frappe = (journal) => ({
      altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, code: 'Digit1', key: '¡',
      preventDefault() { journal.push('retenue'); }
    });

    const actif = monterPageFil();
    await new Promise((r) => setTimeout(r, 5));
    const journal = [];
    const promesse = actif.ecouteursDocument.keydown[0](frappe(journal));
    // Lu avant tout await : passé ce point, le navigateur a déjà écrit « ¡ » dans l'éditeur
    check('preventDefault appelé de façon synchrone', journal.length, (n) => n === 1);
    await promesse;
    check('modèle inséré', actif.editeur.innerText, (t) => t.includes('Bonjour Sophie,'));

    const inactif = monterPageFil({ stockageLocal: { shortcutsEnabled: false } });
    await new Promise((r) => setTimeout(r, 5));
    const journalInactif = [];
    await inactif.ecouteursDocument.keydown[0](frappe(journalInactif));
    check('raccourcis désactivés : frappe laissée au navigateur', journalInactif.length, (n) => n === 0);
    check('raccourcis désactivés : rien n\'est inséré', inactif.editeur.innerText, (t) => t === '');
  }

  console.log('\n10. Réponse type en français sur un fil anglais : formule française');
  {
    const page = monterPageFil({ stockageLocal: { peSignature: 'Fabrice' } });
    page.ctx.initTracker();
    page.ctx.extraireContexteBrouillon = () => ({ prenom: 'John', produit: 'Gmail', langue: 'en' });
    await page.ctx.appliquerModeleType(page.ctx.PE_MODELES.obtenirModelesParDefaut()[1], false);
    check('formule dans la langue du texte inséré', page.editeur.innerText,
      (t) => t.includes('Bien cordialement,') && !t.includes('Best regards,'));
  }

  console.log('\n11. Fil auquel vous avez déjà répondu : plus aucune mention de brouillon');
  {
    const cache = { texte: 'Brouillon préparé.', extraitSeul: false, creeLe: Date.now() };
    const question = { author: 'Sophie Martin', text: 'Ma question', isOriginalPoster: true };
    const ouvrir = async (messages, nom) => {
      const page = monterPageFil({ stockageLocal: { peDisplayName: nom, brouillon_cache_9001: cache } });
      page.ctx.extraireFilStructure = () => messages;
      page.ctx.initTracker();
      await new Promise((r) => setTimeout(r, 10));
      return page;
    };
    const present = (page, id) => !!page.documentSimule.getElementById(id);

    const repondu = await ouvrir([question, { author: 'Fabrice_Fx', text: 'Ma réponse' }], 'Fabrice_Fx');
    check('bouton Brouillon retiré', present(repondu, 'pe-draft-btn'), (v) => v === false);
    check('brouillon préparé non proposé', present(repondu, 'pe-insert-cached-btn'), (v) => v === false);
    check('réponses types toujours disponibles', present(repondu, 'pe-templates-btn'), (v) => v === true);
    check('brouillon en cache supprimé', 'brouillon_cache_9001' in repondu.localStore, (v) => v === false);
    check('fil retenu comme répondu', !!(repondu.localStore.filsRepondus || {})['9001'], (v) => v === true);
    repondu.ctx.initTracker();
    check('le bouton ne revient pas à la mutation suivante', present(repondu, 'pe-draft-btn'), (v) => v === false);

    const collegue = await ouvrir([question, { author: 'Autre_PE', text: 'Sa réponse' }], 'Fabrice_Fx');
    check('réponse d\'un collègue : brouillon conservé',
      present(collegue, 'pe-draft-btn') && present(collegue, 'pe-insert-cached-btn'), (v) => v === true);
    const sansNom = await ouvrir([question, { author: 'Fabrice_Fx', text: 'Ma réponse' }], '');
    check('nom non renseigné : rien n\'est deviné', present(sansNom, 'pe-draft-btn'), (v) => v === true);
  }

  console.log('\n12. Corps de la question illisible : jamais de génération silencieuse sur le seul titre');
  {
    const titre = 'Impossible de récupérer mon compte Gmail sans téléphone';
    const viderCorps = (page) => {
      page.corpsQuestion.innerText = '';
      page.carteQuestion.innerText = 'Sophie Martin\nAuteur d\'origine\n' + titre;
    };

    const refus = monterPageFil();
    viderCorps(refus);
    refus.ctx.initTracker();
    check('génération abandonnée sans accord', await refus.ctx.declencherGenerationBrouillon(), (v) => v === false);
    check('la question est posée', refus.questionsPosees.join(), (m) => /seul titre/.test(m));
    check('aucun appel IA', refus.nbAppelsSw(), (n) => n === 0);

    const accord = monterPageFil({ confirmer: true });
    viderCorps(accord);
    accord.ctx.initTracker();
    check('génération possible après accord explicite', await accord.ctx.declencherGenerationBrouillon(), (v) => v === true);

    const tardif = monterPageFil();
    viderCorps(tardif);
    tardif.ctx.initTracker();
    const p = tardif.ctx.declencherGenerationBrouillon();
    tardif.corpsQuestion.innerText = 'Mon ancien numéro ne fonctionne plus.';
    check('corps affiché en retard : attendu puis transmis', await p, (v) => v === true);
    check('corps transmis à l\'IA', (tardif.dernierMessageSw() || { thread: {} }).thread.corps, (t) => /ancien numéro/.test(t || ''));
    check('aucune question posée', tardif.questionsPosees.length, (n) => n === 0);
  }

  console.log('\n13. Brouillon déjà en cache évoquant un message mal affiché : jamais proposé');
  {
    const page = monterPageFil({ stockageLocal: { brouillon_cache_9001: {
      titre: 'Compte bloqué', extraitSeul: false, creeLe: Date.now(), texte: 'Bonjour,\n\nLe corps de votre message ne s\'affiche pas complètement.'
    } } });
    page.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 10));
    check('bouton d\'insertion absent', !!page.documentSimule.getElementById('pe-insert-cached-btn'), (v) => v === false);
    check('entrée supprimée', 'brouillon_cache_9001' in page.localStore, (v) => v === false);
  }

  console.log('\n14. Extension rechargée, page restée ouverte : explication claire sur chaque bouton');
  {
    // Forme réelle : après rechargement, chrome.runtime.id disparaît et les appels lèvent
    const perimer = (page) => {
      const lever = () => { throw new Error('Extension context invalidated.'); };
      delete page.ctx.chrome.runtime.id;
      page.ctx.chrome.runtime.sendMessage = lever;
      page.ctx.chrome.storage.local.get = lever;
      page.ctx.chrome.storage.sync.get = lever;
    };
    const modele = { id: 'a', titre: 'A', raccourci: '', contenu: 'Bonjour {prenom},' };
    const actions = {
      'Brouillon': (p) => p.ctx.declencherGenerationBrouillon(),
      'Réponse type': (p) => p.ctx.appliquerModeleType(modele, false),
      'Préparer les brouillons': (p) => p.ctx.executerPreGenerationListe(),
      'Réponse avec sources': (p) => p.documentSimule.getElementById('pe-tracker-btn').click()
    };
    for (const [nom, agir] of Object.entries(actions)) {
      const page = monterPageFil({ editeurDejaOuvert: true });
      page.ctx.initTracker();
      page.editeur.innerText = 'Mon texte en cours.';
      perimer(page);
      // Sans la garde, l'action resterait suspendue à la confirmation de remplacement
      await Promise.race([agir(page), new Promise((r) => setTimeout(r, 30))]);
      const banniere = page.documentSimule.getElementById('pe-toast-notification');
      check(nom + ' : invite à recharger la page', banniere && banniere.textContent, (t) => /rechargez cette page/i.test(t || ''));
      check(nom + ' : texte en cours intact', page.editeur.innerText, (t) => t === 'Mon texte en cours.');
    }
  }

  console.log('\n15. Actualisation périodique : au repos seulement, jamais au prix d\'un texte ou d\'un traitement');
  {
    const ouvrir = async (stockageLocal) => {
      const page = monterPageFil({ editeurDejaOuvert: true, stockageLocal });
      page.rechargements = 0;
      page.emplacement.reload = () => { page.rechargements++; };
      page.ctx.initTracker();
      await new Promise((r) => setTimeout(r, 5));
      return page;
    };
    const dans = (minutes) => Date.now() + minutes * 60 * 1000;
    const essai = (page, minutes) => { page.rechargements = 0; page.ctx.actualiserSiPossible(dans(minutes)); return page.rechargements; };

    const page = await ouvrir({});
    check('avant 10 minutes : rien', essai(page, 9), (n) => n === 0);
    check('après 10 minutes au repos : page actualisée', essai(page, 11), (n) => n === 1);

    page.editeur.innerText = 'Ma réponse en cours';
    check('texte dans l\'éditeur : rien', essai(page, 11), (n) => n === 0);
    page.editeur.hidden = true;
    check('texte dans un éditeur replié : rien', essai(page, 11), (n) => n === 0);
    page.editeur.innerText = '';

    const boutonSources = page.documentSimule.getElementById('pe-tracker-btn');
    boutonSources.disabled = true;
    check('« Réponse avec sources » en cours : rien', essai(page, 11), (n) => n === 0);
    boutonSources.disabled = false;

    let pendant = null;
    const generation = await ouvrir({});
    generation.ctx.chrome.runtime.sendMessage = (_m, cb) => { pendant = essai(generation, 11); cb({ success: false, error: 'x' }); };
    await generation.ctx.declencherGenerationBrouillon();
    check('« Brouillon rapide » en cours : rien', pendant, (n) => n === 0);

    const court = await ouvrir({ autoRefreshMinutes: 1 });
    check('activité il y a moins de 2 minutes : rien', essai(court, 1.5), (n) => n === 0);
    check('puis actualisée une fois au repos', essai(court, 2.5), (n) => n === 1);

    const jamais = await ouvrir({ autoRefreshMinutes: 0 });
    check('réglage 0 : jamais', essai(jamais, 600), (n) => n === 0);

    const perimee = await ouvrir({});
    delete perimee.ctx.chrome.runtime.id;
    check('extension mise à jour : actualisée dès le repos, sans attendre 10 minutes', essai(perimee, 3), (n) => n === 1);
  }

  console.log('\n16. Brouillon déjà disponible : réutilisé, jamais régénéré sans demande explicite');
  {
    const page = monterPageFil({ stockageLocal: { brouillon_cache_9001: {
      titre: 'T', extraitSeul: false, texte: 'Bonjour Sophie,\n\nBrouillon déjà prêt.', creeLe: Date.now()
    } } });
    page.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 10));
    const bouton = (id) => page.documentSimule.getElementById(id);
    check('seul « Insérer le brouillon préparé » est proposé',
      !!bouton('pe-insert-cached-btn') && bouton('pe-draft-btn').hidden, (v) => v === true);

    // Clic plus rapide que la lecture du cache : même garantie
    check('une demande de brouillon insère celui qui existe', await page.ctx.declencherGenerationBrouillon(), (v) => v === true);
    check('texte existant inséré', page.editeur.innerText, (t) => t.includes('Brouillon déjà prêt.'));
    check('aucun appel IA', page.nbAppelsSw(), (n) => n === 0);
    check('« Régénérer » devient disponible',
      !bouton('pe-draft-btn').hidden && bouton('pe-draft-btn').textContent, (t) => /Régénérer/.test(t));
    check('bouton d\'insertion retiré', !!bouton('pe-insert-cached-btn'), (v) => v === false);

    const p = page.ctx.declencherGenerationBrouillon();
    await new Promise((r) => setTimeout(r, 5));
    bouton('pe-confirm-accept-btn').click();
    await p;
    check('« Régénérer » confirmé appelle bien l\'IA', page.nbAppelsSw(), (n) => n === 1);
    check('le nouveau brouillon sera conservé pour ce fil', page.dernierMessageSw(),
      (m) => m.cacheThreadId === '9001' && m.depuisFil === true);

    const adapte = monterPageFil({ stockageLocal: { brouillon_cache_9001: { titre: 'T', extraitSeul: false, texte: 'Prêt.', creeLe: Date.now() } } });
    adapte.ctx.initTracker();
    await adapte.ctx.declencherGenerationBrouillon({ modeleBase: 'Mon modèle' });
    check('« Adapter avec l\'IA » reste une demande à part', adapte.nbAppelsSw(), (n) => n === 1);
    check('et ne remplace pas le brouillon du fil', adapte.dernierMessageSw().cacheThreadId, (v) => !v);
  }

  console.log('\n' + (fails === 0 ? 'Tous les tests passent.' : fails + ' test(s) en échec.'));
  process.exit(fails ? 1 : 0);
})();
