# Assistant de réponse Community Console (PE Tracker)

[![Version](https://img.shields.io/badge/version-1.19.0-blue.svg)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest_V3-green.svg)](extension/manifest.json)
[![Google Apps Script](https://img.shields.io/badge/Backend-Google_Apps_Script-blue.svg)](gas/)

*Read this in [English](#english-version).*

Cet outil est destiné aux **Product Experts (PE) Google**. Il rédige une proposition de réponse aux questions (threads) de la Google Community Console et la place directement dans le champ d'édition du forum, depuis une extension Google Chrome.

> **L'outil ne conserve rien.** Aucune question, aucune réponse, aucun historique n'est enregistré : chaque fil est analysé puis oublié. Le classeur Google Sheets n'héberge qu'un panneau de réglages — clé API de repli, secret partagé, signature, formules de clôture — que le backend lit à chaque requête de l'extension.

---

## 🇫🇷 Version Française

### 🚀 Fonctionnalités & Avancées Récentes

#### 🧩 Extension Chrome
- **Bouton flottant « 🔎 Réponse avec sources »** : Injecté automatiquement sur les pages des fils desktop. Il passe par la WebApp : recherche dans l'aide officielle et contrôle des liens. **« ⚡ Brouillon rapide »** interroge Gemini ou Claude en direct, sans recherche.
- **Extraction automatique du DOM** : Titre, auteur, produit Google concerné, corps de la question et détails techniques.
- **Service Worker d'Arrière-Plan (`background.js`)** : Gestion asynchrone des requêtes HTTP Cross-Origin vers Google Apps Script sans blocage CORS.
- **Placement Automatique de la Réponse** :
  - Détection automatique et clic sur le bouton **Répondre** / **Reply**.
  - Localisation de l'éditeur de texte (`contenteditable` ou `textarea`).
  - Injection directe de la réponse formulée par Gemini et défilement fluide (`scrollIntoView`).
- **Fallback Presse-Papier Intelligent** : Copie automatique de la réponse dans le presse-papier si le fil est verrouillé ou le champ non modifiable.
- **Gestionnaire de Clé API Gemini & Secret Partagé** : Champs de saisie sécurisés avec masquage directement dans le popup de l'extension.

#### 🗣️ Qualité et Naturel des Réponses
- **Refus de répondre à côté** : Chaque thread est classé en `REPONSE`, `CLARIFICATION` ou `HORS_SUJET`. Lorsqu'un élément manque (source de données, message d'erreur, version, étapes déjà tentées), l'outil rédige une demande de précisions au lieu d'une procédure générique inapplicable.
- **Niveau de confiance affiché** : `HAUTE`, `MOYENNE` ou `FAIBLE`, signalé par un avertissement avant publication.
- **Alerte sur les chemins d'interface non sourcés** : Une procédure « cliquez ici puis là » rédigée sans qu'aucune source n'ait été consultée provient de la mémoire du modèle, donc d'un état passé de l'interface. Les libellés de menus Google étant fréquemment renommés ou supprimés, ces réponses sont rétrogradées en confiance faible et signalées avant publication.
- **Formules de clôture personnalisables, dans les cinq langues** : Vos propres phrases, saisies dans le panneau de contrôle, une par ligne, tirées sans répétition immédiate. Un champ est proposé pour chacune des langues gérées — français, anglais, allemand, espagnol, italien. Un tiret seul déclare une clôture vide : le message s'arrête alors sur le fond, sans transition artificielle avant la signature.
- **Signature configurable** : Le nom apposé au bas de chaque message se saisit dans le panneau de contrôle et s'applique à toutes les langues. Laissé vide, le message n'est pas signé et s'arrête sur sa formule de clôture.
- **Site de ressources complémentaire (optionnel, pertinent uniquement)** : Un Product Expert qui publie des guides ou des outils techniques peut indiquer son domaine dans le panneau de contrôle Google Sheets ou directement dans le popup de l'extension Chrome. Gemini n'en cite une page **que** si `googleSearch` y trouve un article ou un outil précis répondant directement au problème posé — jamais la page d'accueil, jamais une URL devinée, jamais de façon systématique.
- **Filtre anti-tics** : Suppression automatique des formules « Voici les étapes à suivre », « En résumé », « Il est important de noter que », « J'espère que cela vous aidera », des titres décoratifs et des séparateurs.
- **Procédure officielle de récupération de compte** : Toute réponse portant sur une perte d'accès se termine par `https://g.co/recover`, avec une phrase d'introduction adaptée selon que la personne a déjà tenté la procédure ou non. Ce lien est protégé contre la validation HTTP et ne peut jamais être supprimé d'une réponse.
- **Sources officielles systématiques** : Dès que la recherche fait remonter un article du Centre d'aide pertinent, il est cité en fin de réponse. Un lien n'est supprimé que si son inexistence est **prouvée** (404 confirmé) : un incident réseau ou un 503 ne le fait plus disparaître.
- **Traitement des relances** : Bouton **« 💬 Répondre à la relance »** lorsque la personne a répondu après vous. Le texte est inséré via **« Ajouter un commentaire »** placé sous le message du demandeur — et non via « Répondre », qui ouvrirait une seconde réponse au fil. Aucun clic préalable n'est nécessaire. La relance est classée (`RESOLU`, `ECHEC`, `INCOMPRIS`, `NOUVEAU`, `HORS_SUJET`) et la réponse est adaptée à chaque cas — un remerciement appelle deux phrases, un échec interdit de reproposer la même manipulation. Un garde-fou mesure le recouvrement avec votre réponse précédente — relevée dans le fil — et vous alerte si la proposition la reformule.
- **Intervention sur un fil déjà répondu par un autre bénévole** : Bouton **« 💬 Compléter le fil »**. La consigne exige une justification — point factuel erroné, élément manquant, étape à reformuler — et autorise explicitement le verdict **« rien à ajouter »**, auquel cas aucun texte n'est inséré. Un message redondant encombre le fil et dessert la personne.
- **Relecture humaine obligatoire** : La proposition est placée dans le champ de réponse mais jamais publiée automatiquement.

#### 🔐 Sécurité
- **Secret partagé obligatoire** : La WebApp étant publiée en accès « N'importe qui », chaque requête doit présenter un secret généré depuis le panneau de contrôle. C'est ce qui empêche un tiers connaissant votre URL `/exec` de consommer votre quota Gemini.
- **Aucune donnée conservée** : ni question, ni réponse, ni historique. Ce qui n'est pas stocké ne peut pas fuiter.
- **Champs sensibles masqués par défaut côté UI** : Clé API Gemini et secret partagé sont masqués (`type="password"`) avec bouton d'affichage/masquage discret (👁️/🙈) dans le panneau Google Sheets et le popup de l'extension.
- **Clé API en en-tête HTTP** (`x-goog-api-key`) et filtrage systématique des secrets (`redactSecrets_`) dans les journaux et les messages d'erreur.
- **Aucune page servie par la WebApp** : `doGet` n'est qu'une sonde JSON qui renvoie la version. Une page HtmlService servie à des visiteurs anonymes leur permettrait d'appeler par `google.script.run` toute fonction publique du projet — c'était le cas de la page mobile jusqu'en v1.14.0.
- **Surface `google.script.run` fermée** : seules neuf fonctions restent publiques (points d'entrée, cibles de menu, panneau) ; les trois fonctions du panneau de réglages refusent tout appel qui ne vient pas du propriétaire, depuis le classeur. `tests/31-surface-google-script-run.test.js` échoue si une fonction publique apparaît hors de cette liste.
- **Portée `userinfo.email`** : demandée pour ce seul contrôle d'identité (`Session.getActiveUser()`). Elle donne accès à votre adresse, à rien d'autre.

#### 🤖 Backend Google Apps Script & IA Gemini
- **Alignement Recommandations Google CM (Compte Google)** : Prise en compte des directives officielles pour accuser réception des faits précis, être direct sur la faisabilité et expliquer clairement les règles de sécurité.
- **Support Multilingue Avancé (FR, EN, DE, ES, IT)** : Détection automatique de la langue avec adaptation des formules d'accueil et de clôture.
- **Génération IA avec Google Search Grounding** : Utilisation des modèles Gemini (Gemini 3.7 Flash) avec ancrage temps réel sur Google Search.
- **Protection des Données Personnelles (PII)** : Masquage automatique des e-mails, numéros de téléphone et clés API avant toute transmission à l'IA.
- **Résilience & Tentatives avec Backoff Exponentiel (`fetchWithRetry`)** : Prise en charge des surcharges API temporaires (HTTP 429, 500, 503).

---

### 🛠️ Prérequis
- Un compte Google (Google Sheets & Apps Script).
- Une clé d'API Google Gemini (disponible gratuitement sur Google AI Studio).
- Le navigateur Google Chrome.

---

### 📥 Installation & Configuration

#### 1. Backend (Google Sheets & Apps Script)
1. Créez un nouveau fichier **Google Sheets**.
2. Ouvrez **Extensions > Apps Script**.
3. Copiez l'ensemble des fichiers du dossier `gas/` (`Code.gs`, `Api.gs`, `Gemini.gs`, `Ui.gs`, `Config.gs`, `Sidebar.html`, `appsscript.json`) dans votre projet.
4. Actualisez votre feuille Google Sheets : le menu **"🛠️ Suivi PE"** apparaît.
   - Le classeur sert uniquement de support au panneau de réglages. Aucune feuille n'est à créer, aucune colonne à initialiser.
5. Déployez l'application Web : **Déployer > Nouveau déploiement > Application Web**.
   - *Exécuter en tant que* : Vous (`votre_email@gmail.com`).
   - *Qui a accès* : **N'importe qui** (Anyone).
6. Copiez l'URL de l'application Web générée. Ouverte dans un navigateur, elle doit afficher un court message JSON avec `backendVersion` : c'est le moyen de vérifier quelle version tourne.

#### 2. Configuration de la Clé API Gemini et du Secret Partagé
1. Dans Google Sheets, cliquez sur **"🛠️ Suivi PE" > "Ouvrir le panneau de contrôle"**.
2. Saisissez votre clé d'API Gemini et cliquez sur **Sauvegarder**.
3. Dans la carte **Secret partagé**, cliquez sur **🎲 Générer un nouveau secret**, puis **Sauvegarder**.
   - ⚠️ Ce secret est **obligatoire** : la WebApp étant déployée en accès « N'importe qui », il constitue la seule barrière empêchant un tiers qui connaîtrait votre URL `/exec` de consommer votre quota Gemini.
   - Recopiez-le ensuite dans le popup de l'extension Chrome.
4. Dans la carte **Signature**, saisissez le nom à apposer au bas de vos messages, puis **Sauvegarder**.
   - Tant que ce champ est vide, les messages générés ne sont pas signés. Ce n'est pas une erreur : tous les bénévoles ne signent pas leurs réponses.
5. *(Optionnel)* Dans la carte **Site de ressources complémentaire**, indiquez votre domaine ou site d'articles techniques (par exemple `https://exemple.fr`), puis cliquez sur **Enregistrer**.
   - Seuls les articles précis remontés par `googleSearch` et directement utiles au fil traité pourront être cités en complément du Centre d'aide Google ; la page d'accueil est toujours exclue.
6. Dans la carte **Formules de clôture**, remplacez les phrases proposées par les vôtres, langue par langue.
   - Ces phrases signent votre style autant que votre nom : les valeurs livrées par défaut sont des exemples, pas des recommandations.

#### ⚠️ Mettre à jour le backend
Le projet Apps Script et l'extension Chrome se déploient **séparément**. Recharger l'extension ne met pas à jour la WebApp.

Après toute modification des fichiers `gas/` :
1. Recopiez-les dans votre projet Apps Script.
2. **Déployer > Gérer les déploiements > ✏️ (modifier) > Version : Nouvelle version > Déployer.**

Sans cette seconde étape, la WebApp continue de servir l'ancien code : l'extension détecte l'écart de version et vous en avertit.

Une mise à jour qui ajoute une portée OAuth (c'est le cas de la v1.14.0, avec `userinfo.email`) demande une nouvelle autorisation : ouvrez le panneau de contrôle depuis le classeur et acceptez l'écran d'autorisation **avant** de redéployer.

#### 3. Installation de l'Extension Chrome
1. Ouvrez Chrome et rendez-vous sur `chrome://extensions/`.
2. Activez le **Mode développeur** (en haut à droite).
3. Cliquez sur **Charger l'extension non empaquetée** et sélectionnez le dossier `extension/` du projet.
4. Cliquez sur l'icône de l'extension installée, collez l'URL de votre WebApp Google Apps Script, **le secret partagé** généré à l'étape précédente, et **votre nom d'affichage sur le forum** (par exemple `Fabrice_Fx`).
   - Ce nom permet de repérer vos propres messages dans un fil pour traiter les relances. Recopiez-le exactement tel qu'il apparaît sous vos réponses.

---

### 💡 Utilisation
1. **Depuis la liste des fils (« Aucune réponse »)** : cliquez sur **« ⚡ Préparer les brouillons »** pour pré-générer séquentiellement les brouillons des questions ouvertes visibles (en ignorant automatiquement les guides, vidéos, fils verrouillés et questions ayant déjà reçu une réponse, quel qu'en soit l'auteur). Chaque ligne est dépliée un instant pour lire la question entière, puis repliée ; un fil non lu le reste. Une pastille **« ✓ brouillon prêt »** s'affiche sur chaque ligne prête.
2. **Dans un fil** : cliquez sur **« ⚡ Insérer le brouillon préparé »** (instantané, sans appel réseau) ou sur **« ⚡ Brouillon rapide »** (ou choisissez l'une des **« 📋 Réponses types »** / `Alt+1` à `Alt+6`).
3. L'extension ouvre l'éditeur via **Répondre** et y dépose le texte. **Rien n'est jamais publié automatiquement** : la relecture et le clic sur **Publier** restent exclusivement les vôtres.

---

### ✨ Brouillons IA & Réponses types (Mode autonome dans l'extension)

#### 1. Installation et configuration des clés
1. Rechargez l'extension non empaquetée (`extension/`) dans `chrome://extensions/`.
2. Cliquez sur l'icône de l'extension puis sur **« ⚙️ Ouvrir toutes les options »** (ou clic droit sur l'icône > *Options*).
3. Choisissez votre fournisseur :
   - **Google Gemini** *(par défaut)* : modèle par défaut `gemini-3.8-flash` (modifiable), clé API saisie localement et envoyée uniquement via l'en-tête `x-goog-api-key` à `generativelanguage.googleapis.com`.
   - **Anthropic Claude** *(en option)* : modèle modifiable (ex. `claude-haiku-4-5-20251001` ou `claude-sonnet-4-5`), clé API envoyée uniquement à `api.anthropic.com/v1/messages`.
4. Cliquez sur **Tester la connexion** pour valider la clé et le modèle, renseignez votre **prénom / signature** et votre **formule de politesse**, puis cliquez sur **Enregistrer les options**.
5. Les clés API sont stockées exclusivement dans `chrome.storage.local` (jamais synchronisées dans le cloud, jamais journalisées). Les modèles de réponses types sont stockés dans `chrome.storage.sync` et exportables/importables en JSON.

#### 2. Garanties et limites
- **Zéro action publique automatique** : l'extension s'interdit tout clic sur *Publier*, *Envoyer*, *Voter*, *Recommander* ou *Marquer comme réponse*. La barrière `PE_SELECTEURS.cliquerOuvertureEditeurSeulement` dans `extension/selecteurs.js` bloque structurellement toute action autre que l'ouverture locale de l'éditeur (*Répondre*). Une seule exception, `cliquerFlecheLigneSeulement` : la flèche qui déplie une ligne de la liste, pour y lire la question. Elle n'envoie rien à Google.
- **Protection du texte en cours** : si l'éditeur contient déjà du texte tapé à la main ou un précédent brouillon, une confirmation explicite est toujours demandée avant tout remplacement.
- **Fils où vous avez déjà répondu** : le bouton **« ⚡ Brouillon rapide »**, le brouillon préparé et la pastille **« ✓ brouillon prêt »** disparaissent. Cela suppose votre **nom d'affichage** renseigné. La liste n'indique pas qui a répondu : un fil n'y est reconnu qu'après avoir été ouvert une fois (mémoire de 90 jours, sur cet ordinateur).
- **Pré-génération depuis la liste** : seuls le titre et l'extrait visibles sur la ligne sont transmis à l'IA, pas la question entière ni les réponses déjà publiées. Un brouillon préparé est donc moins précis que celui du bouton **« ⚡ Brouillon rapide »**, qui lit tout le fil. Une ligne sans extrait lisible n'est pas préparée.
- **Actualisation automatique** : la page du forum se recharge toutes les 10 minutes (réglable dans les options, 0 pour désactiver), après 2 minutes sans activité. Jamais pendant une génération ni si l'éditeur contient du texte. Un onglet ouvert avant une mise à jour de l'extension est rechargé dès qu'il est au repos.
- **Pas de régénération inutile** : un brouillon, préparé depuis la liste ou généré dans le fil, est conservé 48 h. Tant qu'il existe, seule son insertion est proposée ; **« ✨ Régénérer »** apparaît ensuite et lit la question entière.
- **Veille des questions sans réponse** : laissez un onglet ouvert sur la liste. À chaque actualisation, les questions sans réponse pas encore vues sont comptées dans la barre (🔔) et dans le titre de l'onglet, « (3) … », et leurs lignes sont repérées d'un trait orange. Elles sont considérées comme vues à votre retour sur la page.
- **Question illisible** : si le corps n'apparaît pas dans les 3 secondes, l'extension demande votre accord avant de générer à partir du seul titre.
- **Cadence et garde-fous** : délai d'expiration de 30 s par appel, une seule génération active à la fois par onglet, compteur quotidien visible dans les options, et purge automatique après 48 h de tout brouillon en cache.

#### 3. Sélecteurs DOM utilisés et méthode de mise à jour
Tous les sélecteurs de la Console sont regroupés dans un fichier unique : `extension/selecteurs.js` (`PE_SELECTEURS.SELECTEURS`). Les attributs stables (`aria-label`, `role`, `contenteditable`, `href`) sont systématiquement interrogés avant les classes compilées `scTailwind*` :

| Rôle | Sélecteurs principaux (`extension/selecteurs.js`) |
|---|---|
| Éditeur de réponse (`editeurReponse`) | `[contenteditable="true"][role="textbox"]`, `.scTailwindEditorEditorcontent [contenteditable="true"]`, `[contenteditable="true"]`, `[role="textbox"]`, `textarea` |
| Bouton d'ouverture (`boutonRepondre`) | `button[aria-label*="Répondre"]`, `button[aria-label*="Reply"]`, `[role="button"][aria-label*="Répondre"]`, `[data-stats-id="reply-button"]`, `.scTailwindThreadPostReplybutton` |
| Ancres de barre d'outils (`ancresBarreOutils`) | `.scTailwindEditorEditorroot`, `.scTailwindThreadQuestionQuestioncardactions`, `.scTailwindThreadPost_footerRoot` |
| Titre du fil (`titreFil`) | `h1`, `[role="heading"][aria-level="1"]`, `.scTailwindThreadQuestionQuestioncardtitle` |
| Auteur & profil (`liensProfilAuteur`, `nomAuteur`) | `a[href*="/community/user/"]`, `a[href*="/profile/"]`, `a[href*="/user/"]`, `[data-stats-id="user-name"]` |
| Produit & détails (`produitForum`, `detailsQuestion`) | `a[href^="/s/community/forum/"]`, `.scTailwindThreadQuestionForumtitleroot`, `.scTailwindThreadQuestionQuestiondetailsdetails` |
| Corps des messages (`corpsMessage`) | `[data-stats-id="post-content"]`, `.scTailwindThreadPostcontentroot`, `.scTailwindThreadMessageroot` |
| Liste des fils F5 (`liensFilListe`, `lignesFilListe`) | `a[href*="/thread/"]`, `[role="listitem"]`, `.scTailwindThreadListThreadrowroot`, `article`, `li`, `tr` |

**Méthode de mise à jour si l'interface de la Console évolue :**
1. Lorsqu'un élément n'est plus reconnu, l'extension affiche l'avertissement discret *« Éditeur introuvable – mise à jour des sélecteurs nécessaire »*.
2. Ouvrez l'inspecteur Chrome (`Clic droit > Inspecter`) sur l'élément concerné dans la Console et relevez en priorité son attribut `role`, `aria-label` ou `data-stats-id` (ou à défaut sa nouvelle classe).
3. Ajoutez ce sélecteur en tête du tableau correspondant dans `extension/selecteurs.js`, lancez `npm test` pour vérifier la non-régression, puis rechargez l'extension dans `chrome://extensions/`.

---

<a name="english-version"></a>
## 🇬🇧 English Version

### 🚀 Features & Recent Developments

#### 🧩 Chrome Extension
- **Floating "🔎 Sourced reply" Button**: Injected automatically on Community Console thread pages. It goes through the Web App, with official help search and link checking. **"⚡ Quick draft"** calls Gemini or Claude directly, without searching.
- **Automated DOM Extraction**: Scrapes thread title, author, product, question content, and technical details.
- **Background Service Worker (`background.js`)**: Handles cross-origin HTTP requests to Apps Script without CORS restrictions.
- **Automatic Reply Placement**:
  - Automatically detects and clicks the **Reply** button.
  - Locates the editor element (`contenteditable` or `textarea`).
  - Directly populates Gemini's generated response and scrolls smoothly to the editor.
- **Smart Clipboard Fallback**: Automatically copies the draft response to the clipboard if the reply button or text box is inaccessible.
- **Gemini API Key & Shared Secret Manager**: Secure masked input fields directly in the extension popup.

#### 🗣️ Response Quality & Tone
- **Refusal to Guess**: Threads are classified into `REPONSE` (Answer), `CLARIFICATION` (Needs info), or `HORS_SUJET` (Off-topic). If essential context is missing (error logs, data sources, OS/versions), it asks targeted questions instead of generating inapplicable steps.
- **Confidence Scoring**: `HAUTE` (High), `MOYENNE` (Medium), or `FAIBLE` (Low), logged in the *Notes* column and flagged to the user.
- **Variable Greetings & Closings**: Multiple opening and closing shells rotated dynamically to prevent repetitive template patterns. Closings are editable from the control panel for each supported language (French, English, German, Spanish, Italian).
- **Configurable Signature**: The name appended to every generated message is set in the control panel and applies to all languages. Left empty, messages are not signed and end on their closing sentence.
- **Optional Complementary Resource Site (Strictly Relevance-Gated)**: If you publish technical guides or tools on your own site, you can configure its domain in the Google Sheets control panel or directly in the Chrome extension popup. Gemini only cites a page from it when real-time `googleSearch` grounding finds a specific article or tool that directly helps solve the thread's issue — never the homepage, never a guessed URL, and never systematically.
- **Anti-AI Boilerplate Filter**: Automatically removes conversational filler ("Here are the steps to follow", "In summary", "It is important to note that", "I hope this helps", decorative markdown headers).
- **Official Account Recovery Protocol**: Any loss-of-access query finishes with `https://g.co/recover`, customized depending on whether the user has already attempted recovery. This trusted link bypasses network pruning and is never omitted.
- **Verified Official Sources**: Cites official Google Help Center articles discovered via real-time search grounding. Links are only dropped when verified as 404 dead links (network errors or 5xx preserve the link).
- **Dynamic Few-Shot Style Learning**: The extension records human-edited published answers in the *Réponse publiée* column. Your 3 latest edited messages are fed back into Gemini's system prompt as few-shot style examples. Unedited proposals are excluded to prevent AI model collapse.
- **Mandatory Human Proofreading**: Proposals are placed in the reply editor but never published automatically.

#### 🔐 Security
- **Mandatory Shared Secret**: Since the WebApp is deployed as "Anyone", incoming requests must provide a shared secret token generated from the control panel.
- **No Data Retained**: no question, no answer, no history is ever stored. What is not kept cannot leak.
- **Masked UI Fields with Visibility Toggle**: Gemini API key and shared secret are masked by default (`type="password"`) with an eye toggle (👁️/🙈) in both the Google Sheets sidebar and Chrome extension popup.
- **API Key via HTTP Header** (`x-goog-api-key`) and automated secret scrubbing (`redactSecrets_`) in logs and exception traces.
- **Server Domain Allowlist**: Restricts server-side fetching strictly to `support.google.com` (anti-SSRF).

#### 🤖 Google Apps Script Backend & Gemini AI
- **Official CM Guidelines Alignment**: Acknowledges specific facts first, stays direct on feasibility, and explains security rationales clearly.
- **Multi-Language Support (FR, EN, DE, ES, IT)**: Language detection with tailored greetings and signatures.
- **PII Protection**: Automatically masks email addresses, phone numbers, and API tokens before AI transmission.
- **Exponential Backoff Retries (`fetchWithRetry`)**: Resilient handling of transient HTTP rate limits (HTTP 429, 500, 503).

---

### 📥 Setup Instructions

#### 1. Backend (Google Sheets & Apps Script)
1. Create a new **Google Sheet**.
2. Navigate to **Extensions > Apps Script**.
3. Copy all files from the `gas/` directory (`Code.gs`, `Api.gs`, `Gemini.gs`, `Ui.gs`, `Config.gs`, `Sidebar.html`, `appsscript.json`) into your Apps Script project.
4. Refresh your Google Sheet to view the **"🛠️ Suivi PE"** menu.
6. Deploy: **Deploy > New deployment > Web App**.
   - *Execute as*: Me.
   - *Who has access*: **Anyone**.
7. Copy the generated Web App URL.

#### 2. Gemini API Key & Shared Secret Setup
1. In Google Sheets, open **"🛠️ Suivi PE" > "Ouvrir le panneau de contrôle"**.
2. Paste your Gemini API key and click **Sauvegarder**.
3. Under the **Secret partagé** card, click **🎲 Générer un nouveau secret**, then **Sauvegarder**.
   - ⚠️ This secret is **mandatory**: it protects your WebApp endpoint from unauthorized access and quota exhaustion.
   - Copy this secret into the Chrome extension popup.
4. Under the **Signature** card, enter the name to append to your messages, then **Sauvegarder**. Leave it empty to send unsigned messages.
5. *(Optional)* Under the **Site de ressources complémentaire** card, enter your technical blog or resource domain (e.g. `https://example.com`), then click **Enregistrer**. Only specific, search-grounded pages that directly address the question can be cited alongside Help Center articles; bare homepages are always stripped.
6. Under the **Formules de clôture** card, replace the shipped sentences with your own, language by language.

#### 3. Chrome Extension Installation
1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` directory.
4. Click the extension icon, paste your Apps Script Web App URL **and the shared secret** (or open **Full Options** to configure direct **Gemini** — default `gemini-3.8-flash` — or **Claude** API keys, edit your system prompt, manage the 6 synced canned replies with `{prenom}`, `{produit}`, `{langue}` variables and JSON import/export, and test the connection directly from the browser service worker).

#### AI Drafts – Limits & DOM Selector Maintenance
- **Never posts automatically**: All public actions (*Publish*, *Send*, *Vote*, *Recommend*, *Mark as answer*) are structurally blocked by `PE_SELECTEURS.cliquerOuvertureEditeurSeulement` in `extension/selecteurs.js`. Existing text in the editor is never overwritten without explicit confirmation.
- **Sequential list pre-generation (F5)**: On unanswered thread lists, **Prepare drafts** pre-generates drafts sequentially (with configurable pacing, 2 s default), skips Community Guides, Videos, Locked threads, and Expert-answered threads, marks ready rows with a **draft ready** pill, and offers **Insert prepared draft** on thread open with automatic 48-hour cache expiration.
- **Updating DOM selectors**: All Community Console selectors live in `extension/selecteurs.js` (`editeurReponse`, `boutonRepondre`, `ancresBarreOutils`, `titreFil`, `liensProfilAuteur`, `produitForum`, `detailsQuestion`, `corpsMessage`, `liensFilListe`, `lignesFilListe`), prioritizing `role`, `aria-label`, `contenteditable`, and structural `href` attributes over compiled classes. Add new selectors at the top of the matching list and run `npm test`.

---

### 🧪 Tests

Le backend Apps Script et l'extension sont couverts par 34 suites de tests automatisés sans dépendance externe (services Google et API Chrome simulés dans une VM Node.js, validant la génération directe Gemini/Claude, le formatage HTML riche gras/liens et la signature paramétrable, la pré-génération séquentielle F5 et son cache 48 h, la barrière anti-publication, les 6 réponses types, le cycle de vie `doPost` sans état, la surface exposée à `google.script.run`, le masquage PII et la parité bilingue FR/EN) :

The Apps Script backend and extension are covered by 34 automated test suites without external dependencies (mocked Google services and Chrome APIs in Node.js VM validating direct Gemini/Claude generation, rich HTML bold/clickable link formatting and configurable signatures, F5 sequential list pre-generation and 48h cache, the anti-publication barrier, the 6 canned replies, the stateless `doPost` lifecycle, the `google.script.run` surface, PII masking, and FR/EN bilingual parity):

```bash
npm test
```

---

### 👤 Author & License
- Développé par **Fabrice Faucheux** — [faucheux.bzh](https://faucheux.bzh)
- Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
