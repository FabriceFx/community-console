/**
 * Pré-génération séquentielle depuis la liste des fils (F5, §8.2 & §8.8).
 *
 * Vérifie :
 * 1. Exclusion stricte des guides de la communauté, des vidéos, des fils verrouillés
 *    et des fils disposant déjà d'une réponse d'expert (§8.8).
 * 2. Traitement strictement séquentiel avec pause configurable entre les appels,
 *    mise en cache dans `chrome.storage.local` (clé par ID de fil) et pose de la
 *    pastille « brouillon prêt » sur chaque ligne éligible.
 * 3. Non-regénération d'un fil déjà présent dans le cache (< 48 h), et purge automatique
 *    d'une entrée expirée (> 48 h) (§8.8).
 * 4. À l'ouverture d'un fil préparé, proposition « Insérer le brouillon préparé »
 *    qui insère le texte dans l'éditeur sans nouvel appel IA et active « Publier ».
 * 5. Anti-publication (§8.2) : aucun clic sur un lien de fil ni sur une action publique
 *    pendant toute la pré-génération F5 puis l'insertion.
 */
const fs = require('fs'), vm = require('vm');

let fails = 0;
const check = (n, a, p) => {
  const ok = p(a);
  if (!ok) fails++;
  console.log((ok ? '  OK   ' : '  ECHEC') + ' ' + n);
  if (!ok) console.log('        obtenu : ' + JSON.stringify(a));
};

function monterConsoleListeEtFil() {
  const registreId = {};
  const journalActionsGoogle = [];
  const appelsGeneration = [];
  let enVol = 0;
  let maxConcurrenceObservee = 0;

  // Cache initial : 5007 est frais (1 h), 5099 est expiré (49 h > 48 h)
  const localStore = {
    callDelayMs: 15,
    brouillon_cache_5007: {
      id: '5007',
      titre: 'Fiche établissement suspendue',
      texte: 'Bonjour,\n\nVoici le brouillon déjà en cache pour la fiche.',
      extraitSeul: false,
      creeLe: Date.now() - (1 * 3600 * 1000)
    },
    brouillon_cache_5099: {
      id: '5099',
      titre: 'Ancien fil expiré',
      texte: 'Brouillon périmé de plus de 48 heures.',
      creeLe: Date.now() - (49 * 3600 * 1000)
    }
  };

  function creerElement(tag) {
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      className: '',
      type: '',
      hidden: false,
      disabled: false,
      isContentEditable: false,
      style: {},
      dataset: {},
      _id: '',
      _textContent: '',
      innerText: '',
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
        if (k === 'id') this.id = String(v);
        if (k === 'contenteditable' && String(v) === 'true') this.isContentEditable = true;
      },
      getAttribute(k) { return k in this._attributs ? this._attributs[k] : null; },
      addEventListener(evt, fn) {
        if (!this._ecouteurs[evt]) this._ecouteurs[evt] = [];
        this._ecouteurs[evt].push(fn);
      },
      dispatchEvent(evt) {
        if (evt && evt.type === 'click' && this._surveilleGoogle) {
          journalActionsGoogle.push({ type: 'dispatch-click', cible: this._nomTrace });
        }
        const fns = this._ecouteurs[evt.type] || [];
        fns.forEach((fn) => fn(Object.assign(evt, { target: el })));
        return true;
      },
      click() {
        if (this._surveilleGoogle) {
          journalActionsGoogle.push({ type: 'click', cible: this._nomTrace });
        }
        const fns = this._ecouteurs.click || [];
        fns.forEach((fn) => fn({ type: 'click', target: el, preventDefault() {} }));
      },
      submit() {
        journalActionsGoogle.push({ type: 'submit', cible: this._nomTrace || 'FORM' });
      },
      focus() {},
      scrollIntoView() {},
      getBoundingClientRect: () => ({ width: el.hidden ? 0 : 200, height: el.hidden ? 0 : 32 }),
      appendChild(enfant) {
        if (enfant._parent) enfant._parent._enfants = enfant._parent._enfants.filter((x) => x !== enfant);
        this._enfants.push(enfant);
        enfant._parent = this;
        inscrire(enfant);
        return enfant;
      },
      insertBefore(nouveau, reference) {
        if (nouveau._parent) nouveau._parent._enfants = nouveau._parent._enfants.filter((x) => x !== nouveau);
        const idx = this._enfants.indexOf(reference);
        if (idx === -1) this._enfants.push(nouveau);
        else this._enfants.splice(idx, 0, nouveau);
        nouveau._parent = this;
        inscrire(nouveau);
        return nouveau;
      },
      remove() {
        desinscrire(this);
        if (this._parent) {
          this._parent._enfants = this._parent._enfants.filter((x) => x !== this);
          this._parent = null;
        }
      },
      get parentElement() { return this._parent; },
      get parentNode() { return this._parent; },
      closest(sel) {
        const parties = sel.split(',');
        for (let n = this; n; n = n._parent) if (parties.some((p) => correspond(n, p))) return n;
        return null;
      },
      querySelectorAll(sel) { return chercher(this, sel); },
      querySelector(sel) { return chercher(this, sel)[0] || null; }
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

    return el;
  }

  function inscrire(n) {
    if (n.id) registreId[n.id] = n;
    (n._enfants || []).forEach(inscrire);
  }

  function desinscrire(n) {
    if (n.id && registreId[n.id] === n) delete registreId[n.id];
    (n._enfants || []).forEach(desinscrire);
  }

  function correspond(el, sel) {
    const s = sel.trim();
    if (s.startsWith('#')) return el.id === s.slice(1);
    if (s === 'h1') return el.tagName === 'H1';
    if (s === 'button') return el.tagName === 'BUTTON';
    if (s === 'textarea') return el.tagName === 'TEXTAREA';
    if (s === 'iframe') return el.tagName === 'IFRAME';
    if (s === 'p') return el.tagName === 'P';
    if (s.startsWith('.')) {
      const cl = s.slice(1);
      return String(el.className || '').split(/\s+/).concat(el._classes).indexOf(cl) !== -1;
    }
    if (s === 'a[href*="/thread/"]') {
      return el.tagName === 'A' && String(el.getAttribute('href') || '').includes('/thread/');
    }
    if (s.includes('[contenteditable="true"]')) {
      return el.isContentEditable || el.getAttribute('contenteditable') === 'true';
    }
    const balise = s.match(/^([a-z][a-z-]*)(?:\.([\w-]+))?$/);
    if (balise) {
      return el.tagName === balise[1].toUpperCase() &&
        (!balise[2] || String(el.className || '').split(/\s+/).concat(el._classes).indexOf(balise[2]) !== -1);
    }
    if (s === '[role="listitem"]' || s === '[role="checkbox"]') return el.getAttribute('role') === s.slice(7, -2);
    if (s === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
    if (s === '[role="textbox"]') return el.getAttribute('role') === 'textbox';
    if (s === '[role="button"]') return el.getAttribute('role') === 'button';
    if (s.startsWith('[') && s.endsWith(']') && !s.includes('=')) {
      return el.getAttribute(s.slice(1, -1)) !== null;
    }
    const attrContains = s.match(/^(button|\[role="button"\]|a)?\[([a-z-]+)\*="([^"]+)"\]$/i);
    if (attrContains) {
      if (attrContains[1] === 'button' && el.tagName !== 'BUTTON') return false;
      const val = el.getAttribute(attrContains[2]) || '';
      return val.includes(attrContains[3]);
    }
    return false;
  }

  function chercher(racine, selecteurMultiple) {
    const parties = String(selecteurMultiple).split(',').map((s) => s.trim()).filter(Boolean);
    const descendants = [];
    const parcourir = (n) => {
      (n._enfants || []).forEach((e) => {
        descendants.push(e);
        parcourir(e);
      });
    };
    parcourir(racine);
    return descendants.filter((el) => parties.some((p) => correspond(el, p)));
  }

  const html = creerElement('HTML');
  const body = creerElement('BODY');
  html._enfants.push(body);
  body._parent = html;

  const conteneurListe = creerElement('DIV');
  conteneurListe.setAttribute('role', 'list');
  body.appendChild(conteneurListe);

  function ajouterLigneListe(id, titre, detailOuBadge, attrs = {}) {
    const ligne = creerElement('DIV');
    ligne.setAttribute('role', 'listitem');
    Object.entries(attrs).forEach(([k, v]) => ligne.setAttribute(k, v));

    const lien = creerElement('A');
    lien._surveilleGoogle = true;
    lien._nomTrace = 'LIEN_FIL_' + id;
    lien.setAttribute('href', '/s/community/forum/553472/thread/' + id);
    lien.textContent = titre;

    ligne.appendChild(lien);
    // Comme la vraie Console : le texte de la question n'existe qu'une fois la ligne dépliée,
    // et le texte d'une ligne repliée contient les noms de ses icônes
    const etoile = creerElement('DIV');
    etoile.setAttribute('role', 'checkbox');
    const bouton = creerElement('DIV');
    bouton.className = 'expand-button';
    [[etoile, 'star_border', 'ETOILE_'], [bouton, 'expand_more', 'FLECHE_']].forEach(([parent, nom, trace]) => {
      const icone = creerElement('I');
      icone.textContent = nom;
      icone._surveilleGoogle = true;
      icone._nomTrace = trace + id;
      parent.appendChild(icone);
      ligne.appendChild(parent);
    });
    ligne._question = 'Texte complet de la question ' + id + '.';
    bouton._enfants[0].addEventListener('click', () => {
      if (ligne.classList.contains('deplie-test')) {
        ligne.classList.remove('deplie-test');
        ligne.querySelector('.expanded').remove();
        return;
      }
      ligne.classList.add('deplie-test');
      const panneau = creerElement('DIV');
      panneau.className = 'expanded';
      ligne.appendChild(panneau);
      setTimeout(() => {
        const corps = creerElement('EC-SAFE-HTML');
        corps.className = 'body';
        corps.innerText = ligne._question;
        panneau.appendChild(corps);
      }, 3);
    });
    ligne.innerText = 'star_border\n' + titre + (detailOuBadge ? '\n' + detailOuBadge : '') + '\nexpand_more';
    conteneurListe.appendChild(ligne);
    return ligne;
  }

  // 8 lignes représentatives sur la vue « Aucune réponse »
  ajouterLigneListe('5001', 'Compte Gmail piraté cette nuit', 'Mon mot de passe a été modifié sur Android.');
  ajouterLigneListe('5002', 'Sécuriser son compte Google en 5 étapes', 'Guide de la communauté');
  ajouterLigneListe('5003', '[Vidéo] Créer une clé d\'accès sur Pixel', 'Tutoriel vidéo');
  ajouterLigneListe('5004', 'Impossible de me connecter à YouTube', 'Ce fil est verrouillé');
  ajouterLigneListe('5005', 'Transfert automatique bloqué', '1 réponse · Réponse d\'expert');
  ajouterLigneListe('5006', 'Codes SMS non reçus sur iPhone', 'Je ne reçois plus le code de validation.');
  ajouterLigneListe('5007', 'Fiche établissement suspendue', 'Déjà préparé il y a 1 h.');
  ajouterLigneListe('5099', 'Ancien fil dont le cache a 49 heures', 'Le cache de 48 h a expiré.');

  // Éléments de vue « Fil ouvert » (masqués tant qu'on est sur la liste)
  const vueFil = creerElement('DIV');
  vueFil.hidden = true;
  body.appendChild(vueFil);

  const btnPublier = creerElement('BUTTON');
  btnPublier._surveilleGoogle = true;
  btnPublier._nomTrace = 'PUBLIER';
  btnPublier.textContent = 'Publier';
  btnPublier.setAttribute('aria-label', 'Publier');
  btnPublier.disabled = true;
  vueFil.appendChild(btnPublier);

  const editeur = creerElement('DIV');
  editeur.setAttribute('contenteditable', 'true');
  editeur.setAttribute('role', 'textbox');
  editeur.hidden = true;
  let vuBefore = false;
  editeur.addEventListener('beforeinput', (e) => { if (e.inputType === 'insertText') vuBefore = true; });
  editeur.addEventListener('input', () => {
    if (vuBefore && (editeur.innerText || '').trim().length > 0) btnPublier.disabled = false;
  });
  vueFil.appendChild(editeur);

  const btnRepondre = creerElement('BUTTON');
  btnRepondre._surveilleGoogle = true;
  btnRepondre._nomTrace = 'REPONDRE';
  btnRepondre.textContent = 'Répondre';
  btnRepondre.setAttribute('aria-label', 'Répondre');
  btnRepondre.addEventListener('click', () => { editeur.hidden = false; });
  vueFil.appendChild(btnRepondre);

  const documentSimule = {
    body,
    documentElement: html,
    createElement: creerElement,
    createTextNode: (t) => { const n = creerElement('#text'); n.textContent = String(t); return n; },
    getElementById: (id) => registreId[id] || null,
    querySelectorAll: (sel) => chercher(html, sel),
    querySelector: (sel) => chercher(html, sel)[0] || null,
    addEventListener: () => {},
    evaluate: () => ({ singleNodeValue: null })
  };

  const emplacement = {
    pathname: '/s/community/forum/553472',
    href: 'https://support.google.com/s/community/forum/553472'
  };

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
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)),
    setInterval: (fn, ms) => setInterval(fn, Math.min(ms || 1, 5)),
    clearInterval: (id) => clearInterval(id),
    navigator: { language: 'fr-FR', clipboard: { writeText: async () => {} } },
    alert: () => {},
    confirm: () => false,
    document: documentSimule,
    window: {
      location: emplacement,
      getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)', visibility: 'visible', display: 'block' }),
      getSelection: () => null
    },
    chrome: {
      i18n: { getUILanguage: () => 'fr', getMessage: () => '' },
      runtime: {
        lastError: null,
        getManifest: () => ({ version: '1.18.0' }),
        sendMessage: (msg, cb) => {
          if (msg.action === 'genererBrouillon') {
            enVol++;
            if (enVol > maxConcurrenceObservee) maxConcurrenceObservee = enVol;
            appelsGeneration.push({ corps: msg.thread.corps, id: msg.cacheThreadId, ts: Date.now(), titre: msg.thread.titre });
            setTimeout(() => {
              enVol--;
              const brouillon = 'Bonjour,\n\nBrouillon généré pour le fil ' + msg.cacheThreadId + '.';
              if (msg.cacheThreadId) {
                localStore['brouillon_cache_' + msg.cacheThreadId] = {
                  id: msg.cacheThreadId,
                  titre: msg.thread.titre,
                  texte: brouillon,
                  extraitSeul: false,
                  creeLe: Date.now()
                };
              }
              cb({ success: true, draft: brouillon });
            }, 8);
            return;
          }
          cb({ success: false });
        }
      },
      storage: {
        local: {
          get: (cles, cb) => {
            if (cles === null) { cb(Object.assign({}, localStore)); return; }
            const out = {};
            (Array.isArray(cles) ? cles : [cles]).forEach((k) => { if (k in localStore) out[k] = localStore[k]; });
            cb(out);
          },
          set: (v, cb) => { Object.assign(localStore, v); if (cb) cb(); },
          remove: (cles, cb) => {
            (Array.isArray(cles) ? cles : [cles]).forEach((k) => { delete localStore[k]; });
            if (cb) cb();
          }
        },
        sync: {
          get: (_c, cb) => cb({}),
          set: (_v, cb) => { if (cb) cb(); },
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
    conteneurListe,
    vueFil,
    editeur,
    btnPublier,
    localStore,
    appelsGeneration,
    journalActionsGoogle,
    maxConcurrence: () => maxConcurrenceObservee
  };
}

(async () => {
  console.log('\n1. Liste des fils : filtrage (guides, vidéos, verrouillés, réponses d\'expert) et expiration 48 h (§8.8)');
  const app = monterConsoleListeEtFil();
  app.ctx.initTracker();
  await new Promise((r) => setTimeout(r, 25));

  check('bouton « Préparer les brouillons » injecté sur la liste',
    !!app.documentSimule.getElementById('pe-pregen-btn'), (v) => v === true);
  const barreInitiale = app.documentSimule.getElementById('pe-list-pregen-bar');
  check('barre posée dans le dock, hors de la liste de Google',
    barreInitiale.parentElement.id, (id) => id === 'pe-tracker-dock');
  app.ctx.obtenirDock().appendChild(Object.assign(app.documentSimule.createElement('button'), { id: 'pe-followup-btn' }));
  app.ctx.initTracker();
  check('barre conservée telle quelle quand la page change',
    app.documentSimule.getElementById('pe-list-pregen-bar') === barreInitiale, (v) => v === true);
  check('bouton de fil arrivé en retard retiré de la liste',
    !!app.documentSimule.getElementById('pe-followup-btn'), (v) => v === false);
  {
    const profil = monterConsoleListeEtFil();
    profil.emplacement.pathname = '/s/community/user/123';
    profil.emplacement.href = 'https://support.google.com/s/community/user/123';
    profil.ctx.initTracker();
    check('aucune barre sur un profil, même s\'il cite des fils',
      profil.documentSimule.getElementById('pe-list-pregen-bar'), (v) => v === null);
  }
  check('fil 5007 déjà en cache (< 48 h) affiche d\'emblée sa pastille « brouillon prêt »',
    !!app.documentSimule.getElementById('pe-ready-pill-5007'), (v) => v === true);
  check('fil 5099 expiré (> 48 h) est purgé du cache et n\'a pas de pastille',
    !('brouillon_cache_5099' in app.localStore) && !app.documentSimule.getElementById('pe-ready-pill-5099'),
    (v) => v === true);

  console.log('\n2. Exécution séquentielle avec pause et mise en cache par ID de fil (F5)');
  const bilan = await app.ctx.executerPreGenerationListe();

  check('4 fils exclus (guide, vidéo, verrouillé, réponse d\'expert)', bilan.ignores, (n) => n === 4);
  check('1 fil déjà prêt non régénéré (5007)', bilan.dejaPrets, (n) => n === 1);
  check('3 vrais fils générés (5001, 5006 et 5099 dont le cache avait expiré)', bilan.generes, (n) => n === 3);
  check('seuls 5001, 5006 et 5099 ont déclenché un appel IA',
    app.appelsGeneration.map((a) => a.id).join(','), (s) => s === '5001,5006,5099');
  check('traitement strictement séquentiel (concurrence maximale = 1)', app.maxConcurrence(), (c) => c === 1);
  check('pause respectée entre deux appels successifs',
    app.appelsGeneration[1].ts - app.appelsGeneration[0].ts >= 10, (v) => v === true);

  ['5001', '5006', '5007', '5099'].forEach((id) => {
    check('pastille « brouillon prêt » posée sur le fil éligible ' + id,
      !!app.documentSimule.getElementById('pe-ready-pill-' + id), (v) => v === true);
    check('brouillon stocké dans chrome.storage.local sous la clé du fil ' + id,
      !!(app.localStore['brouillon_cache_' + id] && app.localStore['brouillon_cache_' + id].texte), (v) => v === true);
  });

  ['5002', '5003', '5004', '5005'].forEach((id) => {
    check('aucune pastille ni cache sur le fil exclu ' + id,
      !app.documentSimule.getElementById('pe-ready-pill-' + id) && !('brouillon_cache_' + id in app.localStore),
      (v) => v === true);
  });

  check('seules les flèches des fils à préparer sont actionnées, pour déplier puis replier (§8.2)',
    app.journalActionsGoogle.map((a) => a.cible).join(),
    (s) => s === 'FLECHE_5001,FLECHE_5001,FLECHE_5006,FLECHE_5006,FLECHE_5099,FLECHE_5099');
  check('toutes les lignes sont repliées', app.documentSimule.querySelectorAll('.expanded').length, (n) => n === 0);
  check('l\'IA reçoit la question entière', app.appelsGeneration.map((a) => a.corps).join('|'),
    (s) => s === 'Texte complet de la question 5001.|Texte complet de la question 5006.|Texte complet de la question 5099.');
  app.journalActionsGoogle.length = 0;

  ['.expand-button', '[role="checkbox"]', 'a[href*="/thread/"]'].forEach((sel) => {
    const el = app.conteneurListe.querySelector(sel);
    const cible = sel.startsWith('a') ? el : el._enfants[0];
    let bloque = false;
    try { app.ctx.PE_SELECTEURS.cliquerFlecheLigneSeulement(cible); } catch (e) { bloque = /anti-publication/.test(e.message); }
    check((sel === '.expand-button' ? 'flèche autorisée' : 'barrière : clic refusé') + ' (' + sel + ')',
      bloque, (v) => v === (sel !== '.expand-button'));
  });
  app.ctx.PE_SELECTEURS.cliquerFlecheLigneSeulement(app.conteneurListe.querySelector('.expand-button')._enfants[0]);
  app.journalActionsGoogle.length = 0;

  console.log('\n3. Ouverture d\'un fil préparé : « Insérer le brouillon préparé » sans nouvel appel IA (F5 & §8.2)');
  const nbAppelsAvantOuverture = app.appelsGeneration.length;
  app.conteneurListe.hidden = true;
  app.vueFil.hidden = false;
  app.emplacement.pathname = '/s/community/forum/553472/thread/5001';
  app.emplacement.href = 'https://support.google.com/s/community/forum/553472/thread/5001';

  app.ctx.initTracker();
  await new Promise((r) => setTimeout(r, 25));

  check('barre de liste retirée à l\'ouverture du fil',
    app.documentSimule.getElementById('pe-list-pregen-bar'), (v) => v === null);

  const btnInsererPrepare = app.documentSimule.getElementById('pe-insert-cached-btn');
  check('bouton « Insérer le brouillon préparé » proposé automatiquement', !!btnInsererPrepare, (v) => v === true);

  btnInsererPrepare.click();
  await new Promise((r) => setTimeout(r, 30));

  check('aucun nouvel appel IA déclenché à l\'ouverture ni à l\'insertion',
    app.appelsGeneration.length, (n) => n === nbAppelsAvantOuverture);
  check('brouillon en cache inséré dans l\'éditeur', app.editeur.innerText,
    (t) => t.includes('Brouillon généré pour le fil 5001.'));
  check('bouton Publier natif de Google activé', app.btnPublier.disabled, (v) => v === false);
  check('seul « Répondre » a été actionné, jamais « Publier » (§8.2)',
    app.journalActionsGoogle.map((a) => a.cible).join(','), (s) => s === 'REPONDRE');

  console.log('\n4. Fils auxquels vous avez déjà répondu : ni pastille ni pré-génération');
  {
    const liste = monterConsoleListeEtFil();
    liste.localStore.filsRepondus = { 5001: Date.now(), 5007: Date.now() };
    liste.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 25));
    check('pas de pastille sur le fil répondu 5007',
      !!liste.documentSimule.getElementById('pe-ready-pill-5007'), (v) => v === false);
    const b = await liste.ctx.executerPreGenerationListe();
    check('seuls les fils sans réponse de votre part sont préparés',
      liste.appelsGeneration.map((a) => a.id).join(','), (s) => s === '5006,5099');
    check('fils répondus comptés comme ignorés', b.ignores, (n) => n === 6);
  }

  console.log('\n4 bis. Emplacement de la pastille');
  {
    const liste = monterConsoleListeEtFil();
    const doc = liste.documentSimule;
    const lien = liste.conteneurListe._enfants.map((l) => l._enfants[0]).find((a) => a.getAttribute('href').endsWith('/5007'));
    const zone = doc.createElement('DIV');
    zone.className = 'title';
    lien.appendChild(zone);

    // Notification ouverte citant le même fil, lue avant la liste
    const panneau = doc.createElement('DIV');
    panneau.setAttribute('role', 'dialog');
    const cite = doc.createElement('A');
    cite.setAttribute('href', '/s/community/forum/553472/thread/5007');
    cite.textContent = 'Fiche établissement suspendue';
    panneau.appendChild(cite);
    doc.body.insertBefore(panneau, liste.conteneurListe);

    liste.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 25));
    const pastille = doc.getElementById('pe-ready-pill-5007');
    check('pastille dans la zone de titre de la ligne, pas dans la notification', !!pastille && pastille.parentElement === zone, (v) => v === true);

    lien.innerText = 'Fiche établissement suspendue\n' + pastille.textContent;
    check('texte de la pastille absent du titre lu',
      liste.ctx.extraireFilsVisiblesDeLaListe().find((f) => f.id === '5007').titre, (t) => t === 'Fiche établissement suspendue');

    lien.setAttribute('href', '/s/community/forum/553472/thread/6000');
    liste.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 25));
    check('pastille retirée quand la ligne affiche un autre fil', !!doc.getElementById('pe-ready-pill-5007'), (v) => v === false);
  }

  console.log('\n5. Question sans texte lisible : pas de brouillon sur le seul titre');
  {
    const liste = monterConsoleListeEtFil();
    const ligne = liste.conteneurListe._enfants[0];
    ligne._question = '';
    liste.ctx.initTracker();
    const b = await liste.ctx.executerPreGenerationListe();
    check('5001, sans texte, n\'est pas préparé', liste.appelsGeneration.map((a) => a.id).join(','), (s) => s === '5006,5099');
    check('compté comme ignoré', b.ignores, (n) => n === 5);
    check('sa ligne est repliée malgré tout', liste.documentSimule.querySelectorAll('.expanded').length, (n) => n === 0);

    const ouverte = monterConsoleListeEtFil();
    const premiere = ouverte.conteneurListe._enfants[0];
    premiere.querySelector('.expand-button')._enfants[0].click();
    await new Promise((r) => setTimeout(r, 15));
    ouverte.ctx.initTracker();
    await ouverte.ctx.executerPreGenerationListe();
    check('la question d\'une ligne déjà dépliée est lue', ouverte.appelsGeneration[0].corps, (t) => t === 'Texte complet de la question 5001.');
    check('une ligne que vous aviez dépliée le reste', !!premiere.querySelector('.expanded'), (v) => v === true);

    const ancien = monterConsoleListeEtFil();
    delete ancien.localStore.brouillon_cache_5007.extraitSeul;
    ancien.ctx.initTracker();
    await ancien.ctx.executerPreGenerationListe();
    check('un ancien brouillon tiré du seul titre est refait',
      ancien.appelsGeneration.some((a) => a.id === '5007'), (v) => v === true);
  }

  console.log('\n6. Veille : questions sans réponse apparues depuis le dernier passage');
  {
    const LISTE = '/s/community/forum/553472';
    const ouvrir = async (memoire, preparer) => {
      const liste = monterConsoleListeEtFil();
      liste.documentSimule.title = 'Communauté';
      if (memoire) liste.localStore.questionsVues = memoire;
      if (preparer) preparer(liste);
      liste.ctx.initTracker();
      await new Promise((r) => setTimeout(r, 30));
      return liste;
    };
    const compteur = (l) => l.documentSimule.getElementById('pe-new-questions').textContent;
    const hier = Date.now() - 24 * 3600 * 1000;

    const premiere = await ouvrir(null);
    check('première visite : rien n\'est annoncé', compteur(premiere) + premiere.documentSimule.title, (t) => t === 'Communauté');
    check('mais les 4 questions ouvertes sont retenues',
      Object.keys(premiere.localStore.questionsVues.vues).sort().join(), (s) => s === '5001,5006,5007,5099');

    const memoire = () => ({ vues: { 5001: hier }, listes: { [LISTE]: hier } });
    const retour = await ouvrir(memoire(), (l) => { l.conteneurListe._enfants[7].innerText += '\n2 réponses'; });
    check('2 nouvelles annoncées (déjà vue et déjà répondue écartées)', compteur(retour), (t) => /^🔔 2 /.test(t));
    check('visible dans le titre de l\'onglet', retour.documentSimule.title, (t) => t === '(2) Communauté');
    check('lignes repérées', retour.conteneurListe.querySelectorAll('.pe-ligne-nouvelle').length, (n) => n === 2);
    check('non retenues tant que vous êtes absent', '5006' in retour.localStore.questionsVues.vues, (v) => v === false);
    retour.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 10));
    check('compte et titre stables d\'un passage à l\'autre', compteur(retour) + retour.documentSimule.title, (t) => /^🔔 2 .*\(2\) Communauté$/.test(t));

    retour.ctx.marquerQuestionsVues();
    await new Promise((r) => setTimeout(r, 10));
    check('à votre retour : titre rétabli', retour.documentSimule.title, (t) => t === 'Communauté');
    check('et questions retenues', ['5006', '5007'].every((id) => id in retour.localStore.questionsVues.vues), (v) => v === true);
    check('le compteur reste lisible', compteur(retour), (t) => /^🔔 2 /.test(t));

    const repondu = await ouvrir(memoire(), (l) => { l.localStore.filsRepondus = { 5006: hier }; });
    check('un fil où vous avez répondu n\'est pas annoncé', compteur(repondu), (t) => /^🔔 2 /.test(t) && !repondu.conteneurListe._enfants.some((e) => e.classList && e.classList.contains('pe-ligne-nouvelle') && e.innerText.startsWith('Codes SMS')));
  }

  console.log('\n7. Questions déjà répondues et pastille unique');
  {
    const compter = (liste, i, texte, classe) => {
      const c = liste.documentSimule.createElement('EC-THREAD-COUNTS');
      c.innerText = texte;
      if (classe) {
        const icone = liste.documentSimule.createElement('SPAN');
        icone.className = classe;
        c.appendChild(icone);
      }
      liste.conteneurListe._enfants[i].appendChild(c);
    };
    const liste = monterConsoleListeEtFil();
    compter(liste, 0, '1 réponse');
    compter(liste, 5, '1', 'suggested-icon');
    compter(liste, 6, '1', 'recommended-icon');
    // Repliée, cette ligne ne montre que ses vues ; ses réponses n'apparaissent que dépliée
    compter(liste, 7, '5 vues');
    const fleche = liste.conteneurListe._enfants[7].querySelector('.expand-button')._enfants[0];
    fleche.addEventListener('click', () => {
      liste.conteneurListe._enfants[7].querySelector('ec-thread-counts').innerText = '5 vues\n1 réponse';
    });
    liste.ctx.initTracker();
    await liste.ctx.executerPreGenerationListe();
    check('aucune question répondue n\'est préparée', liste.appelsGeneration.length, (n) => n === 0);
    check('ni pastille sur une question répondue, même avec un brouillon en cache',
      liste.documentSimule.querySelectorAll('.pe-pastille-pret').length, (n) => n === 0);

    // Cas « AVIS HORS SUJET » : question répondue portant déjà deux pastilles
    const lienRepondu = liste.conteneurListe._enfants[6].querySelector('a');
    [1, 2].forEach(() => {
      const p = liste.documentSimule.createElement('SPAN');
      p.className = 'pe-pastille-pret';
      lienRepondu.appendChild(p);
      p.id = 'pe-ready-pill-5007';
    });
    liste.ctx.initTracker();
    await new Promise((r) => setTimeout(r, 25));
    check('deux pastilles sur une question répondue : les deux sont retirées',
      lienRepondu.querySelectorAll('.pe-pastille-pret').length, (n) => n === 0);

    const titre = monterConsoleListeEtFil();
    titre.conteneurListe._enfants[0].querySelector('a').innerText = 'J\'ai reçu 2 réponses contradictoires';
    titre.conteneurListe._enfants[0].innerText = 'J\'ai reçu 2 réponses contradictoires';
    compter(titre, 0, '3 vues');
    titre.ctx.initTracker();
    await titre.ctx.executerPreGenerationListe();
    check('« 2 réponses » dans un titre n\'écarte pas la question',
      titre.appelsGeneration.some((a) => a.id === '5001'), (v) => v === true);

    const lien = titre.conteneurListe._enfants[0].querySelector('a');
    ['pe-ready-pill-5001', 'pe-ready-pill-9999'].forEach((id) => {
      const jumelle = titre.documentSimule.createElement('SPAN');
      jumelle.className = 'pe-pastille-pret';
      lien.appendChild(jumelle);
      jumelle.id = id;
    });
    titre.ctx.poserPastilleBrouillonPret(lien, '5001');
    check('une seule pastille par ligne', lien.querySelectorAll('.pe-pastille-pret').length, (n) => n === 1);
  }

  console.log('\n' + (fails === 0 ? 'Tous les tests passent.' : fails + ' test(s) en échec.'));
  process.exit(fails ? 1 : 0);
})();
