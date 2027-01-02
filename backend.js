/* backend.js — synchronisation CHIFFRÉE de l'arbre avec Home Assistant, AUTONOME.
 *
 * Plusieurs personnes peuvent modifier l'arbre en même temps : chaque appareil
 * lit la version du serveur toutes les quelques secondes, fusionne (merge.js) et
 * renvoie le résultat. Le serveur refuse un envoi fondé sur une version dépassée.
 *
 * Sécurité : les données sont chiffrées côté client (AES-GCM 256, clé dérivée
 * d'un mot de passe famille via PBKDF2). HA ne stocke qu'un blob chiffré ; le
 * fichier /local public est donc illisible sans le mot de passe, et une écriture
 * forgée ne peut pas être déchiffrée. Seuls la date, l'appareil et le
 * numéro de version restent en clair.
 *
 * CONFIG — deux sources, dans l'ordre (modèle gesthote : rien de secret dans le
 * build public) :
 *   1. window.GENEALOGIE_BACKEND (backend-config.js) — présent sur l'instance HA
 *      servie (URLs RELATIVES, même origine). Prioritaire.
 *   2. localStorage "genealogie:backend" = { baseUrl, webhookId } — saisi par
 *      l'utilisateur dans le panneau réglages (bouton ☁ auto-injecté). C'est ce
 *      qui rend l'APK Release PUBLIC fonctionnel sans embarquer le moindre secret.
 * Non configuré → aucune sync, l'app reste 100 % locale (localStorage).
 *
 * ⚠️ crypto.subtle exige un contexte sécurisé : OK en https (Nabu Casa) et sur
 * l'APK (https://localhost), PAS en http LAN. Sinon on n'écrit rien (fail-safe).
 * ⚠️ Depuis un navigateur, une URL HA ABSOLUE tombe sous le coup du CORS. Ça
 * marche sur l'APK (CapacitorHttp = requêtes natives) et sur la page servie par
 * HA (même origine, URLs relatives). github.io reste donc une démo.
 */
(function () {
  'use strict';

  if (typeof localStorage === 'undefined') return;

  var KEY = 'genealogie:data:v1';   // doit correspondre à store.js
  var PW_KEY = 'genealogie:pw';      // mot de passe famille (mémorisé)
  var SALT_KEY = 'genealogie:salt';  // sel PBKDF2 partagé (base64)
  var CFG_KEY = 'genealogie:backend'; // config saisie à l'exécution (JSON)
  var ITER = 200000;

  var crypto = window.crypto;
  var subtle = crypto && crypto.subtle;

  var deviceId = getDeviceId();
  var pushTimer = null;
  var cryptoKey = null;    // CryptoKey AES-GCM dérivée
  var keyForSalt = null;   // sel avec lequel cryptoKey a été dérivée

  function getDeviceId() {
    var k = 'genealogie:deviceId';
    var v = localStorage.getItem(k);
    if (!v) { v = 'dev' + Math.random().toString(36).slice(2, 10); localStorage.setItem(k, v); }
    return v;
  }

  // --- résolution de la config (bakée > saisie utilisateur) ----------------
  function loadStored() {
    try { return JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); } catch (e) { return {}; }
  }
  function deriveFromStored(st) {
    if (!st || !st.baseUrl || !st.webhookId) return { webhookUrl: '', dataUrl: '' };
    var base = String(st.baseUrl).trim().replace(/\/+$/, '');
    var id = String(st.webhookId).trim();
    return {
      webhookUrl: base + '/api/webhook/' + id,
      dataUrl: base + '/local/genealogie/data/tree.json'
    };
  }
  function resolved() {
    var b = window.GENEALOGIE_BACKEND;
    if (b && b.webhookUrl && b.dataUrl) return { webhookUrl: b.webhookUrl, dataUrl: b.dataUrl };
    return deriveFromStored(loadStored());
  }
  function hasBaked() {
    var b = window.GENEALOGIE_BACKEND;
    return !!(b && b.webhookUrl && b.dataUrl);
  }
  function configured() {
    var r = resolved();
    return !!(r.webhookUrl && r.dataUrl);
  }

  // --- utilitaires base64 <-> octets --------------------------------------
  function bytesToB64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function b64ToBytes(str) {
    var s = atob(str), a = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }
  function strToB64(str) { return btoa(unescape(encodeURIComponent(str))); } // UTF-8

  // --- crypto -------------------------------------------------------------
  function getSaltBytes() {
    var b64 = localStorage.getItem(SALT_KEY);
    if (!b64) {
      var salt = crypto.getRandomValues(new Uint8Array(16));
      b64 = bytesToB64(salt);
      localStorage.setItem(SALT_KEY, b64);
    }
    return b64ToBytes(b64);
  }
  function currentSaltB64() { return localStorage.getItem(SALT_KEY); }

  function deriveKey(password, saltBytes) {
    var enc = new TextEncoder();
    return subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return subtle.deriveKey(
          { name: 'PBKDF2', salt: saltBytes, iterations: ITER, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      });
  }

  // Jeton d'écriture : preuve du mot de passe envoyée avec chaque sauvegarde.
  // Dérivé par PBKDF2 avec un sel FIXE distinct du sel de chiffrement (le
  // jeton ne permet donc pas de déchiffrer). Le serveur n'en garde qu'une
  // empreinte SHA-256 et refuse toute écriture qui ne correspond pas
  // (scripts/genealogie_save.sh côté Home Assistant).
  var authCache = { pw: null, token: null };
  function authToken() {
    return ensurePassword().then(function (pw) {
      if (authCache.pw === pw && authCache.token) return authCache.token;
      var enc = new TextEncoder();
      return subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits'])
        .then(function (base) {
          return subtle.deriveBits(
            { name: 'PBKDF2', salt: enc.encode('genealogie-auth-v1'), iterations: ITER, hash: 'SHA-256' },
            base, 256);
        }).then(function (bits) {
          var hex = Array.prototype.map.call(new Uint8Array(bits), function (b) {
            return ('0' + b.toString(16)).slice(-2);
          }).join('');
          authCache = { pw: pw, token: hex };
          return hex;
        });
    });
  }

  // Garantit une clé dérivée du mot de passe + sel courant (prompt si besoin).
  function ensureKey() {
    var salt = currentSaltB64();
    if (cryptoKey && keyForSalt === salt) return Promise.resolve(cryptoKey);
    return ensurePassword().then(function (pw) {
      var saltBytes = getSaltBytes();
      return deriveKey(pw, saltBytes).then(function (k) {
        cryptoKey = k; keyForSalt = currentSaltB64(); return k;
      });
    });
  }

  // Compression gzip AVANT chiffrement : le JSON généalogie se compresse ~6-10×.
  // Indispensable car HA limite le rendu d'un template (le webhook passe la
  // charge via `{{ trigger.json.b64 }}`) à 262144 caractères — un gros arbre
  // sans compression dépasse et l'écriture échoue. Repli sans zip si l'API
  // CompressionStream est absente (vieux WebView).
  function gzipBytes(str) {
    var enc = new TextEncoder().encode(str);
    if (typeof CompressionStream === 'undefined') return Promise.resolve({ bytes: enc, zip: null });
    try {
      var cs = new CompressionStream('gzip');
      var w = cs.writable.getWriter(); w.write(enc); w.close();
      return new Response(cs.readable).arrayBuffer()
        .then(function (b) { return { bytes: new Uint8Array(b), zip: 'gzip' }; })
        .catch(function () { return { bytes: enc, zip: null }; });
    } catch (e) { return Promise.resolve({ bytes: enc, zip: null }); }
  }
  function gunzipToStr(bytes) {
    var ds = new DecompressionStream('gzip');
    var w = ds.writable.getWriter(); w.write(bytes); w.close();
    return new Response(ds.readable).arrayBuffer()
      .then(function (b) { return new TextDecoder().decode(b); });
  }

  function encryptState(plaintextStr) {
    return ensureKey().then(function (k) {
      return gzipBytes(plaintextStr).then(function (p) {
        var iv = crypto.getRandomValues(new Uint8Array(12));
        return subtle.encrypt({ name: 'AES-GCM', iv: iv }, k, p.bytes)
          .then(function (buf) {
            return { iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(buf)), zip: p.zip };
          });
      });
    });
  }
  function decryptEnvelope(env) {
    return ensureKey().then(function (k) {
      return subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.iv) }, k, b64ToBytes(env.ct))
        .then(function (buf) {
          if (env.zip === 'gzip') return gunzipToStr(new Uint8Array(buf));
          return new TextDecoder().decode(buf);
        });
    });
  }

  // --- saisie du mot de passe (overlay minimal, aucune dépendance) --------
  var pwResolve = null;
  function ensurePassword() {
    var pw = localStorage.getItem(PW_KEY);
    if (pw) return Promise.resolve(pw);
    return askPassword(false);
  }
  function askPassword(isError) {
    return new Promise(function (resolve) {
      pwResolve = resolve;
      showOverlay(isError);
    });
  }
  function showOverlay(isError) {
    if (document.getElementById('genPwOverlay')) {
      var e = document.getElementById('genPwErr');
      if (e) e.style.display = isError ? 'block' : 'none';
      return;
    }
    var wrap = document.createElement('div');
    wrap.id = 'genPwOverlay';
    wrap.setAttribute('style', 'position:fixed;inset:0;z-index:99999;background:rgba(20,15,10,.92);' +
      'display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif');
    wrap.innerHTML =
      '<form id="genPwForm" style="background:#241a12;color:#f0e7db;padding:22px;border-radius:14px;' +
      'width:min(340px,86vw);box-shadow:0 10px 40px rgba(0,0,0,.5)">' +
      '<h2 style="margin:0 0 6px;font-size:18px">🔒 Arbre généalogique</h2>' +
      '<p style="margin:0 0 12px;font-size:13px;opacity:.8">Mot de passe famille (protège la synchronisation).</p>' +
      '<input id="genPwInput" type="password" autocomplete="current-password" ' +
      'style="width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #5a483a;' +
      'background:#1b130d;color:#fff;font-size:15px" placeholder="Mot de passe">' +
      '<p id="genPwErr" style="display:' + (isError ? 'block' : 'none') + ';color:#ff9a8a;font-size:12px;margin:8px 0 0">' +
      'Mot de passe incorrect.</p>' +
      '<button type="submit" style="margin-top:12px;width:100%;padding:11px;border:0;border-radius:8px;' +
      'background:#c8722e;color:#fff;font-size:15px;font-weight:600">Déverrouiller</button></form>';
    document.body.appendChild(wrap);
    var form = document.getElementById('genPwForm');
    var input = document.getElementById('genPwInput');
    setTimeout(function () { input.focus(); }, 50);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var val = input.value;
      if (!val) return;
      localStorage.setItem(PW_KEY, val);
      cryptoKey = null; // force re-dérivation
      wrap.remove();
      var r = pwResolve; pwResolve = null;
      if (r) r(val);
    });
  }
  function badPassword() {
    localStorage.removeItem(PW_KEY);
    cryptoKey = null;
    return askPassword(true);
  }

  // --- configuration DANS l'onglet Réglages (carte #genSyncMount) ---------
  // Rendu inline dans la vue Paramètres (index.html), pas de bouton flottant.
  // Page servie par HA (config bakée) : simple statut. Sinon (APK / public) :
  // formulaire URL + identifiant webhook.
  function syncInputStyle() {
    return 'width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border-radius:8px;' +
      'border:1px solid rgba(128,128,128,.4);background:rgba(0,0,0,.15);color:inherit;font-size:14px';
  }
  function renderSyncSettings() {
    var el = document.getElementById('genSyncMount');
    if (!el) return;
    if (hasBaked()) {
      el.innerHTML = '<p class="muted">Synchronisation activée via Home Assistant (cette page). ' +
        'Plusieurs personnes peuvent modifier l\'arbre en même temps : chaque changement arrive chez les autres en quelques secondes.</p>' + whoField() +
        '<div class="btn-row" style="margin-top:10px"><button id="genSyncNow" class="btn btn-sm" type="button">🔄 Synchroniser maintenant</button></div>' +
        '<p id="genSyncMsg" class="muted" style="margin-top:8px;min-height:1.2em"></p>';
      document.getElementById('genSyncNow').onclick = manualSync;
      bindWho(); showSyncStatus();
      return;
    }
    var st = loadStored();
    var conf = configured();
    el.innerHTML =
      '<p class="muted">Relie l\'app à ton Home Assistant pour partager l\'arbre entre appareils. ' +
      'Données chiffrées (mot de passe famille). Facultatif : sans ça, l\'app reste locale.</p>' +
      '<label style="display:block;font-size:13px;margin:10px 0 0">URL Home Assistant (Nabu Casa)' +
      '<input id="genSyncUrl" type="url" autocapitalize="off" autocomplete="off" ' +
      'style="' + syncInputStyle() + '" placeholder="https://xxxxx.ui.nabu.casa"></label>' +
      '<label style="display:block;font-size:13px;margin:10px 0 0">Identifiant du webhook' +
      '<input id="genSyncHook" type="text" autocapitalize="off" autocomplete="off" ' +
      'style="' + syncInputStyle() + '" placeholder="genealogie_xxxxxxxx"></label>' +
      whoField() +
      '<div class="btn-row" style="margin-top:12px">' +
      '<button id="genSyncSave" class="btn btn-sm" type="button">Enregistrer et tester</button>' +
      (conf ? '<button id="genSyncNow" class="btn btn-sm" type="button">🔄 Synchroniser maintenant</button>' : '') +
      (conf ? '<button id="genSyncForget" class="btn btn-sm btn-ghost" type="button">Oublier</button>' : '') +
      '</div>' +
      '<p id="genSyncMsg" class="muted" style="margin-top:8px;min-height:1.2em">' +
      (conf ? 'État : configuré ✓' : '') + '</p>';
    document.getElementById('genSyncUrl').value = st.baseUrl || '';
    document.getElementById('genSyncHook').value = st.webhookId || '';
    document.getElementById('genSyncSave').onclick = function () {
      saveSyncConfig(document.getElementById('genSyncUrl').value,
                     document.getElementById('genSyncHook').value);
    };
    bindWho(); if (conf) showSyncStatus();
    var now = document.getElementById('genSyncNow');
    if (now) now.onclick = manualSync;
    var forget = document.getElementById('genSyncForget');
    if (forget) forget.onclick = function () { localStorage.removeItem(CFG_KEY); renderSyncSettings(); };
  }
  function saveSyncConfig(urlVal, hookVal) {
    var msg = document.getElementById('genSyncMsg');
    var st2 = { baseUrl: (urlVal || '').trim().replace(/\/+$/, ''), webhookId: (hookVal || '').trim() };
    if (!st2.baseUrl || !st2.webhookId) { if (msg) msg.textContent = 'Renseigne les deux champs.'; return; }
    var d = deriveFromStored(st2);
    if (msg) msg.textContent = 'Test de connexion…';
    netGetJson(d.dataUrl + (d.dataUrl.indexOf('?') === -1 ? '?' : '&') + '_=' + Date.now())
      .then(function () { finishSyncSave(st2, 'Connecté ✓ — synchronisation activée.'); })
      .catch(function (e) {
        // 404 sur tree.json = instance joignable mais pas encore de données : OK.
        if (/HTTP 404/.test(String(e && e.message))) {
          finishSyncSave(st2, 'Connecté ✓ (aucune donnée distante encore).');
        } else if (msg) {
          msg.textContent = 'Échec : ' + (e && e.message || e) + '. Vérifie l\'URL / le webhook.';
        }
      });
  }
  function finishSyncSave(st2, okText) {
    localStorage.setItem(CFG_KEY, JSON.stringify(st2));
    var msg = document.getElementById('genSyncMsg');
    if (msg) msg.textContent = okText;
    sync();
  }

  // --- accès réseau -------------------------------------------------------
  // Sur l'APK on appelle le plugin CapacitorHttp EN DIRECT (comme wikitree.js /
  // insee.js) : le fetch() « patché » passe par un contournement WebView d'un
  // bug Chromium qui peut se bloquer / échouer ("Failed to fetch") et ne mord
  // pas de façon fiable ici. Le natif applique aussi un timeout OkHttp.
  function isNative() {
    var Cap = window.Capacitor;
    return !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform() &&
      Cap.Plugins && Cap.Plugins.CapacitorHttp);
  }
  function netGetJson(url) {
    if (isNative()) {
      return window.Capacitor.Plugins.CapacitorHttp.get({
        url: url, connectTimeout: 8000, readTimeout: 12000
      }).then(function (res) {
        if (res.status && (res.status < 200 || res.status >= 300)) throw new Error('HTTP ' + res.status);
        return (typeof res.data === 'string') ? JSON.parse(res.data) : res.data;
      });
    }
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function netPostJson(url, bodyObj) {
    if (isNative()) {
      return window.Capacitor.Plugins.CapacitorHttp.post({
        url: url, headers: { 'Content-Type': 'application/json' },
        data: bodyObj, connectTimeout: 8000, readTimeout: 15000
      }).then(function (res) {
        return { ok: !!(res.status >= 200 && res.status < 300), status: res.status };
      });
    }
    return fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj)
    }).then(function (r) { return { ok: r.ok, status: r.status }; });
  }

  // Envoi en morceaux : HA limite le rendu d'un template à 262144 caractères,
  // or un gros arbre (photos base64…) dépasse même gzippé. On découpe le b64 en
  // tranches < limite ; le shell_command HA les réassemble (idx/total/id).
  function postInChunks(url, b64, device, auth) {
    // 100 Ko/chunk : sous la limite Linux MAX_ARG_STRLEN (131072 o par argument
    // execve — le chunk est passé en argument de `bash` par le shell_command) ET
    // sous la limite de rendu de template HA (262144).
    var CHUNK = 100000;
    var total = Math.max(1, Math.ceil(b64.length / CHUNK));
    // Id unique même pour un envoi en un morceau : sert à lire le verdict du
    // serveur (data/push_status.json) pour CET envoi.
    var id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var i = 0;
    function next() {
      if (i >= total) return Promise.resolve({ ok: true, status: 200, id: id });
      var idx = i++;
      return netPostJson(url, {
        b64: b64.slice(idx * CHUNK, (idx + 1) * CHUNK),
        device: device, idx: idx, total: total, id: id, auth: auth
      }).then(function (r) {
        if (!r || !r.ok) throw new Error('chunk ' + idx + '/' + total + ' HTTP ' + (r && r.status));
        return next();
      });
    }
    return next();
  }

  // --- travail à plusieurs --------------------------------------------------
  // Le serveur garde UNE version, désignée par `rev` (data/head.json, minuscule,
  // relu toutes les quelques secondes). Un envoi indique la version sur laquelle
  // il se fonde (`parent`) : si elle est dépassée, le serveur le refuse, et on
  // fusionne d'abord (merge.js). `base` = dernière version commune : en mémoire
  // pour cet onglet, et dans IndexedDB pour le prochain lancement.

  var BASE_KEY = 'genealogie:sync:rev', WHO_KEY = 'genealogie:who';
  // Non configuré : simple vérification locale (backend-config.js arrive après ce script).
  var POLL = 3000, POLL_HIDDEN = 60000, POLL_ERROR = 30000;
  var base = null, baseRev = localStorage.getItem(BASE_KEY) || '', applying = false;
  var lastFull = 0, allowed = 0;
  // Révision de l'arbre déjà partagée : rien à comparer tant qu'elle ne bouge pas.
  var cleanRev = -1;
  var running = null, again = false, failed = false, statusText = '';

  function idb(mode, fn) {
    return new Promise(function (resolve, reject) {
      var open = indexedDB.open('genealogie-sync', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('base', { keyPath: 'rev' }); };
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var db = open.result, tx = db.transaction('base', mode), out = fn(tx.objectStore('base'));
        tx.oncomplete = function () { db.close(); resolve(out && out.result); };
        tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
      };
    });
  }
  function loadBase() {
    if (!baseRev) return Promise.resolve();
    return Promise.resolve().then(function () { return idb('readonly', function (s) { return s.get(baseRev); }); })
      .then(function (r) { if (r && r.rev === baseRev) base = JSON.parse(r.json); }).catch(function () {});
  }
  // Quelques versions gardées : deux onglets peuvent ne pas en être au même point.
  function keepBase(rev, json) {
    return Promise.resolve().then(function () {
      return idb('readwrite', function (s) {
        s.put({ rev: rev, json: json, at: Date.now() });
        var all = s.getAll();
        all.onsuccess = function () { all.result.sort(function (a, b) { return b.at - a.at; }).slice(4).forEach(function (x) { s.delete(x.rev); }); };
      });
    }).catch(function () { /* sans elle, la prochaine fusion ne supprime rien */ });
  }

  // Chaque écriture de l'arbre note la version dont il descend : au lancement
  // suivant, `base` n'est utilisée que si elle correspond vraiment.
  var rawSet = localStorage.setItem.bind(localStorage);
  localStorage.setItem = function (k, v) {
    rawSet(k, v);
    if (k !== KEY) return;
    try { rawSet(BASE_KEY, baseRev); } catch (e) {}
    if (!applying) schedulePush();
  };
  function schedulePush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { sync(); }, 900);
  }

  function dataFile(name) { return resolved().dataUrl.replace(/tree\.json(\?.*)?$/, name) + '?_=' + Date.now(); }
  function isMissing(e) { return /HTTP 404/.test(String(e && e.message)); }
  function envRev(env) { return (env.meta && env.meta.rev) || 'legacy-' + ((env.meta && env.meta.updatedAt) || 0); }

  function readHead() {
    return netGetJson(dataFile('head.json')).then(function (h) { return (h && h.rev) || ''; }, function (e) { if (isMissing(e)) return ''; throw e; });
  }
  // -> { rev, state }, ou null s'il n'y a encore aucun arbre sur le serveur.
  function readTree() {
    return netGetJson(dataFile('tree.json')).then(function (env) {
      if (!env) return null;
      if (!(env.enc === 'v1' && env.ct)) return env.persons ? { rev: envRev(env), state: env } : null;
      // adopte le sel du serveur (clé partagée famille)
      if (env.salt && env.salt !== currentSaltB64()) { localStorage.setItem(SALT_KEY, env.salt); cryptoKey = null; }
      return ensureKey().then(function () {
        return decryptEnvelope(env).then(function (plain) { return { rev: envRev(env), state: JSON.parse(plain) }; }, function () {
          return badPassword().then(function () { var e = new Error('mot de passe famille incorrect'); e.retry = true; throw e; });
        });
      });
    }, function (e) { if (isMissing(e)) return null; throw e; });
  }

  function live() { return window.GenApp.state; }
  function count(s) { return Object.keys((s && s.persons) || {}).length; }
  function nameOf(s, id) { var p = s.persons[id]; return p ? window.Store.fullName(p) : 'une fiche'; }
  var FIELD = { prenom: 'prénom', nom: 'nom', sexe: 'sexe', photo: 'photo', decede: 'décès', 'naissance.date': 'date de naissance', 'naissance.lieu': 'lieu de naissance', 'deces.date': 'date de décès', 'deces.lieu': 'lieu de décès' };

  // Intègre la version du serveur dans l'arbre affiché. Sans attente entre la
  // lecture de l'arbre et son remplacement : aucune saisie ne peut se perdre.
  function adopt(remote) {
    var M = window.GenMerge, theirs = remote.state, mine = live();
    theirs.persons = theirs.persons || {}; theirs.unions = theirs.unions || {};
    var ref = base, old = (mine.meta || {}).updatedAt || 0, newer = ((theirs.meta || {}).updatedAt || 0) >= old, m;
    if (!ref && count(mine)) window.Store.checkpoint('avant mise en commun');
    // Premier passage depuis l'ancienne synchronisation : elle reprenait la
    // version du serveur quand elle était plus récente. On fait pareil une fois.
    if (!ref && !baseRev && old && newer && /^legacy-/.test(remote.rev)) m = M.merge(mine, mine, theirs, { keepRoot: true });
    // Sans version commune, la plus récente l'emporte sur un même champ.
    else if (!ref && newer) {
      m = M.merge(null, theirs, mine);
      if (m.state.persons[mine.rootId]) m.state.rootId = mine.rootId;
    } else m = M.merge(ref, mine, theirs, { keepRoot: true });
    var news = M.changed(mine, m.state);
    base = theirs; baseRev = remote.rev; cleanRev = -1;
    applying = true;
    try {
      if (M.sameTree(mine, m.state)) rawSet(BASE_KEY, baseRev);
      else window.GenApp.replaceState(m.state);
    } finally { applying = false; }
    announce(mine, m, news, theirs.meta || {}, !!ref);
  }
  function announce(before, m, news, meta, known) {
    if (!known || !count(before)) return;
    var who = meta.device === deviceId ? '' : meta.by;
    if (news.length) {
      var s = m.state.persons[news[0]] ? m.state : before;
      window.GenApp.toast('🔄 ' + (who ? who + ' a modifié ' : 'Modifié sur un autre appareil : ') + (news.length === 1 ? nameOf(s, news[0]) : news.length + ' fiches') + '.');
    }
    if (m.conflicts.length) {
      var c = m.conflicts[0], plain = typeof c.other === 'string' && c.field !== 'photo' && c.other.length < 60;
      window.GenApp.toast('⚠ ' + nameOf(m.state, c.id) + ' : ' + (FIELD[c.field] || c.field) + ' modifié(e) des deux côtés. Ta version est gardée' +
        (plain ? ' ; l’autre était « ' + (c.other || 'vide') + ' »' : '') + '.' + (m.conflicts.length > 1 ? ' Et ' + (m.conflicts.length - 1) + ' autre(s) cas.' : ''), 'error', null, { sticky: true });
    }
    if (m.dropped.length) window.GenApp.toast('⚠ Parents de ' + nameOf(m.state, m.dropped[0].id) + ' ajoutés des deux côtés : vérifie sa fiche.', 'error', null, { sticky: true });
  }

  // Envoie l'arbre affiché. -> 'ok' | 'conflict' | 'unknown'
  function push() {
    var s = JSON.parse(JSON.stringify(live())), parent = baseRev, at = window.Store.getRevision();
    var rev = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    s.meta = Object.assign({}, s.meta, { updatedAt: Date.now(), device: deviceId, by: localStorage.getItem(WHO_KEY) || '' });
    var plain = JSON.stringify(s);
    return encryptState(plain).then(function (enc) {
      var envelope = { enc: 'v1', salt: currentSaltB64(), iv: enc.iv, ct: enc.ct, zip: enc.zip,
        meta: { updatedAt: s.meta.updatedAt, device: deviceId, rev: rev, parent: parent } };
      return authToken().then(function (auth) { return postInChunks(resolved().webhookUrl, strToB64(JSON.stringify(envelope)), deviceId, auth); });
    }).then(function (r) { return pushVerdict(r.id, rev, parent); }).then(function (v) {
      if (v === 'denied') return badPassword().then(function () { var e = new Error('mot de passe famille incorrect'); e.retry = true; throw e; });
      if (v !== 'ok') return v;
      return keepBase(rev, plain).then(function () {
        base = s; baseRev = rev; cleanRev = at;
        rawSet(BASE_KEY, rev);
        return 'ok';
      });
    });
  }
  // Le webhook répond avant d'avoir traité l'envoi : on lit la version du serveur.
  // Si un autre envoi est passé par-dessus le nôtre, on fusionne, sans dommage.
  function pushVerdict(id, rev, parent) {
    var tries = 0;
    function poll() {
      tries++;
      return new Promise(function (r) { setTimeout(r, tries === 1 ? 600 : 1500); }).then(readHead).then(function (h) {
        if (h === rev) return 'ok';
        if (h && h !== parent) return 'conflict';
        return netGetJson(dataFile('push_status.json')).then(function (st) {
          if (st && st.id === id && !st.ok) return st.reason === 'perime' ? 'conflict' : /^(mot de passe|jeton absent)$/.test(st.reason) ? 'denied' : 'unknown';
          return tries < 8 ? poll() : 'unknown';
        });
      }).catch(function (e) { if (tries < 8) return poll(); throw e; });
    }
    return poll();
  }

  // Un tour complet : recevoir, fusionner, envoyer. Un seul à la fois.
  function sync() {
    if (!configured()) return Promise.resolve('non configuré');
    if (!subtle) return Promise.reject(new Error('chiffrement indisponible (contexte non sécurisé ?)')).catch(function (e) { setStatus('⚠ ' + e.message); return 'erreur'; });
    if (running) { again = true; return running; }
    running = round(0).then(function (r) { failed = false; setStatus(r === 'occupé' ? 'En attente de la fin de ta saisie.' : 'À jour ✓ ' + new Date().toLocaleTimeString('fr-FR')); return r; }, function (e) {
      console.warn('genealogie: synchronisation', e);
      failed = !e.retry; again = again || !!e.retry;
      setStatus('⚠ Pas synchronisé : ' + (e && e.message || e) + '. Tes modifications sont gardées ici et partiront plus tard.');
      return 'erreur';
    }).then(function (r) {
      running = null;
      if (again) { again = false; setTimeout(sync, 300); }
      return r;
    });
    return running;
  }
  function round(n) {
    if (window.GenApp.isBusy()) return Promise.resolve('occupé');
    // Appareil vidé ou réinitialisé : ce n'est pas une demande de tout effacer
    // chez les autres. On repart de l'arbre partagé.
    if (!count(live())) { base = null; baseRev = ''; }
    return readHead().then(function (h) {
      if (h && h === baseRev && base) return false;
      // Serveur d'avant head.json : ne pas relire tout l'arbre sans arrêt.
      if (!h && base && Date.now() - lastFull < 60000) return false;
      lastFull = Date.now();
      return readTree().then(function (remote) {
        if (!remote) { if (baseRev) { base = null; baseRev = ''; } return false; }
        return keepBase(remote.rev, JSON.stringify(remote.state)).then(function () { return remote; });
      });
    }).then(function (remote) {
      // Une fenêtre a pu s'ouvrir pendant le téléchargement.
      if (window.GenApp.isBusy()) return 'occupé';
      if (remote) adopt(remote);
      if (base && cleanRev === window.Store.getRevision()) return 'à jour';
      if (!count(live())) return 'à jour';
      if (base && window.GenMerge.sameTree(base, live())) { cleanRev = window.Store.getRevision(); return 'à jour'; }
      var gone = base ? Object.keys(base.persons).filter(function (id) { return !live().persons[id]; }).length : 0;
      // Import « tout remplacer », ancienne sauvegarde… : demander avant de
      // supprimer beaucoup de fiches chez tout le monde.
      if (gone > Math.max(10, count(base) * 0.1) && gone !== allowed) {
        if (document.hidden) return 'occupé';
        if (!window.confirm(gone + ' fiches de l’arbre partagé ont disparu de cet appareil. Les supprimer aussi pour tout le monde ?\n\nAnnuler : elles sont remises ici.')) { base = null; baseRev = ''; lastFull = 0; return round(n); }
        allowed = gone;
      }
      return push().then(function (v) {
        if (v === 'ok') { allowed = 0; return 'envoyé'; }
        if (n >= 8) throw new Error(v === 'conflict' ? 'beaucoup de modifications en même temps' : 'le serveur ne répond pas');
        // Attente au hasard : deux appareils ne se gênent pas indéfiniment.
        return new Promise(function (r) { setTimeout(r, 200 + Math.random() * 600 * (n + 1)); }).then(function () { return round(n + 1); });
      });
    });
  }
  function beat() {
    setTimeout(function () { sync().then(beat, beat); }, !configured() ? 1000 : document.hidden ? POLL_HIDDEN : failed ? POLL_ERROR : POLL);
  }

  function setStatus(t) { statusText = t; showSyncStatus(); }
  function showSyncStatus() { var m = document.getElementById('genSyncMsg'); if (m && statusText) m.textContent = statusText; }
  function manualSync() {
    var m = document.getElementById('genSyncMsg');
    if (m) m.textContent = 'Synchronisation…';
    clearTimeout(pushTimer);
    sync();
  }
  function whoField() {
    return '<label style="display:block;font-size:13px;margin:10px 0 0">Ton prénom (affiché aux autres quand tu modifies)' +
      '<input id="genSyncWho" type="text" maxlength="30" autocomplete="given-name" style="' + syncInputStyle() + '"></label>';
  }
  function bindWho() {
    var w = document.getElementById('genSyncWho');
    if (!w) return;
    w.value = localStorage.getItem(WHO_KEY) || '';
    w.onchange = function () { localStorage.setItem(WHO_KEY, w.value.trim()); };
  }

  // --- démarrage ----------------------------------------------------------
  function initSyncUI() {
    renderSyncSettings();
    // Re-rend la carte à chaque ouverture de l'onglet Réglages (statut à jour).
    var nav = document.querySelector('.bottombar [data-view="settings"]');
    if (nav) nav.addEventListener('click', function () { setTimeout(renderSyncSettings, 40); });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSyncUI);
  } else {
    initSyncUI();
  }

  loadBase().then(function () {
    sync();
    beat();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') sync();
  });
  window.addEventListener('focus', function () { sync(); });
  window.addEventListener('online', function () { sync(); });
})();
