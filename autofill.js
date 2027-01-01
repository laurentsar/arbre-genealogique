/* autofill.js — complète l'arbre tout seul, l'utilisateur ne fait que valider.
   En tâche de fond, cherche ce qui manque (dates, lieux, sexe, parents, photo) dans
   le Fichier des décès (INSEE), sur WikiTree, Open Archives (Belgique,
   Pays-Bas) et Wikidata, et range chaque trouvaille dans une file « À valider ». Rien n'est écrit dans l'arbre sans accord.

   Vie privée : seules les personnes décédées, ou nées il y a plus de 100 ans,
   sont cherchées. Le nom d'une personne peut-être vivante ne part jamais.
   La recherche ne démarre qu'après activation explicite. Chargé APRÈS online.js. */
(function (global) {
  'use strict';

  var Store = global.Store, U = global.GenUtil;
  var KEY = 'genealogie:autofill:v1'; // propre à l'appareil, jamais exporté ni synchronisé
  var DAY = 86400000;
  var RECHECK = 30 * DAY;       // une fiche inchangée n'est revérifiée qu'après 30 jours
  var DAILY_MAX = 200;          // recherches par jour : sources gratuites, à ménager
  var PAUSE = 4000;             // entre deux recherches
  var BACKOFF = 30 * 60000;     // source en panne ou saturée : on la laisse tranquille
  var MAX_WAITING = 40;         // fiches en attente : au-delà, on laisse l'utilisateur valider d'abord
  var MAX_CHOICES = 3;          // au-delà, homonymes indépartageables : rien n'est proposé

  // --- Règles (fonctions pures, testées dans tests/autofill.test.mjs) --------

  function year(ev) { var m = ev && /^(\d{4})/.exec(ev.date || ''); return m ? +m[1] : 0; }
  function full(ev) { return !!(ev && /^\d{4}-\d{2}-\d{2}$/.test(ev.date || '')); }

  function searchable(p, now) {
    if (!p || !p.prenom || !p.nom) return false;
    var b = year(p.naissance), d = year(p.deces);
    if (!b && !d) return false; // sans aucune année, impossible de départager des homonymes
    return !!(p.decede || d || (b && b <= new Date(now).getFullYear() - 100));
  }

  function hasGap(p) {
    return !full(p.naissance) || !p.naissance.lieu || !full(p.deces) || !p.deces.lieu || !p.sexe || p.sexe === '?';
  }

  function sourcesFor(p) {
    var out = [], d = year(p.deces), b = year(p.naissance);
    // Le fichier INSEE ne couvre que les décès depuis 1970.
    if (hasGap(p) && (!d || d >= 1970) && (!b || b >= 1860)) out.push('insee');
    if (!(p.parentIds || []).length || !p.photo || (!p.wikitree && hasGap(p))) out.push('wt');
    if (!(p.parentIds || []).length || hasGap(p)) out.push('oa');
    if (!(p.parentIds || []).length || !p.photo || hasGap(p)) out.push('wd');
    return out;
  }

  function samePlace(a, b) {
    var x = Store.normalizeName((a || '').split(',')[0]), y = Store.normalizeName((b || '').split(',')[0]);
    return !!(x && y && (x === y || (' ' + x + ' ').indexOf(' ' + y + ' ') !== -1 || (' ' + y + ' ').indexOf(' ' + x + ' ') !== -1));
  }

  // Même personne ? '' = non ; 'forte' = date exacte, ou année et lieu ;
  // 'moyenne' = même nom et même année seulement.
  function confidence(p, f) {
    if (Store.normalizeName(p.nom) !== Store.normalizeName(f.nom)) return '';
    var a = Store.normalizeName(p.prenom).split(' '), c = Store.normalizeName(f.prenom).split(' ');
    if (!a[0] || a[0] !== c[0]) return '';
    if (p.sexe && p.sexe !== '?' && f.sexe && f.sexe !== '?' && p.sexe !== f.sexe) return '';
    var sameYear = false, exact = false, place = false, bad = false;
    ['naissance', 'deces'].forEach(function (k) {
      var x = p[k] || {}, y = f[k] || {}, yx = year(x), yy = year(y);
      if (samePlace(x.lieu, y.lieu)) place = true;
      if (!yx || !yy) return;
      // Dates comparées à la précision commune : « 1920 » et « 1920-05-03 » s'accordent.
      var n = Math.min(x.date.length, y.date.length);
      if (x.date.slice(0, n) !== y.date.slice(0, n)) { bad = true; return; }
      sameYear = true;
      if (full(x) && full(y)) exact = true;
    });
    if (bad || !sameYear) return '';
    return exact || place ? 'forte' : 'moyenne';
  }

  // Candidats déjà complets (Open Archives, Wikidata) : même tri que les autres.
  function pickReady(p, list, src, rejected) {
    var byKey = {};
    list.forEach(function (c) { byKey[c.key] = c; });
    return pick(p, list.map(function (c) { return Object.assign({}, c.f, { id: c.key }); }), src, rejected).map(function (o) {
      var c = byKey[o.key];
      o.f = c.f; o.url = c.url; o.file = c.file || ''; o.parents = c.parents;
      return o;
    });
  }

  // Parent trouvé, présentable seulement s'il est sûrement décédé.
  function deadParent(child, q, nowYear) {
    if (!q.prenom || !q.nom) return false;
    var b = year(q.naissance), cb = year(child.naissance);
    return !!(year(q.deces) || (b && b <= nowYear - 100) || (!b && cb && cb <= nowYear - 90));
  }

  // Retient les candidats présentables, les plus sûrs d'abord.
  function pick(p, list, src, rejected) {
    var out = [];
    list.forEach(function (f) {
      var key = src === 'insee' ? 'insee:' + f.id : src === 'wt' ? f.wikitree : f.id;
      if (!key || key === 'insee:' || rejected.indexOf(key) !== -1) return;
      var c = confidence(p, f);
      if (c) out.push({ src: src, key: key, f: f, conf: c, parents: [] });
    });
    var strong = out.filter(function (o) { return o.conf === 'forte'; });
    if (strong.length) return strong.slice(0, MAX_CHOICES);
    return out.length <= MAX_CHOICES ? out : [];
  }

  // Ce que la proposition apporterait : champs vides, ou date plus précise.
  // Une valeur déjà saisie n'est jamais contredite ni remplacée.
  function changes(p, prop) {
    var f = prop.f, out = [];
    function add(id, label, value) { out.push({ id: id, label: label, value: value }); }
    [['naissance', 'Naissance', 'Lieu de naissance'], ['deces', 'Décès', 'Lieu de décès']].forEach(function (t) {
      var x = p[t[0]] || {}, y = f[t[0]] || {};
      if (y.date && y.date !== x.date && (!x.date || (y.date.length > x.date.length && y.date.indexOf(x.date) === 0))) {
        add(t[0] + '.date', t[1], U.formatDateFr(y.date));
      }
      if (y.lieu && !x.lieu) add(t[0] + '.lieu', t[2], y.lieu);
    });
    if ((!p.sexe || p.sexe === '?') && f.sexe && f.sexe !== '?') add('sexe', 'Sexe', f.sexe === 'H' ? 'Homme' : 'Femme');
    if (!(p.parentIds || []).length) (prop.parents || []).forEach(function (q, i) {
      var b = year(q.naissance), d = year(q.deces);
      add('parent.' + i, q.sexe === 'F' ? 'Mère' : q.sexe === 'H' ? 'Père' : 'Parent',
        Store.fullName(q) + (b || d ? ' (' + (b || '?') + '–' + (d || '?') + ')' : ''));
    });
    if (!p.photo && U.validPhoto(prop.photo)) add('photo', 'Photo', 'Est-ce bien son portrait ?');
    // Informations décochées lors d'une validation : ne pas les reproposer.
    return out.filter(function (c) { return (prop.no || []).indexOf(c.id) === -1; });
  }

  function isDescendant(state, id, ancestorId) {
    var seen = {}, todo = [ancestorId];
    while (todo.length) {
      var x = todo.pop();
      if (seen[x]) continue;
      seen[x] = true;
      if (x === id) return true;
      Store.getChildren(state, x).forEach(function (c) { todo.push(c.id); });
    }
    return false;
  }

  // Applique les changements cochés (`ids`) ; renvoie la personne modifiée.
  function apply(state, personId, prop, ids) {
    var p = state.persons[personId], f = prop.f;
    if (!p) return null;
    var wanted = changes(p, prop).filter(function (c) { return ids.indexOf(c.id) !== -1; });
    wanted.forEach(function (c) {
      var k = c.id.split('.');
      if (k[0] === 'sexe') p.sexe = f.sexe;
      else if (k[0] === 'photo') p.photo = prop.photo;
      else if (k[0] === 'parent') {
        var q = prop.parents[+k[1]];
        // Déjà dans l'arbre (même profil, ou même nom et même année) : on relie, sans doublon.
        var known = Store.allPersons(state).filter(function (x) { return q.wikitree && x.wikitree === q.wikitree; })[0];
        if (!known) {
          var s = Store.findSimilar(state, q, personId).filter(function (x) { return x.score >= 3; })[0];
          known = s && s.person;
        }
        if (known && isDescendant(state, known.id, personId)) return; // jamais de boucle
        var parent = known || Store.addPerson(state, JSON.parse(JSON.stringify(q)));
        Store.setParent(state, personId, parent.id, (p.parentIds || []).length);
      } else {
        p[k[0]] = p[k[0]] || { date: '', lieu: '' };
        p[k[0]][k[1]] = f[k[0]][k[1]];
      }
    });
    if (f.decede) p.decede = true;
    if (f.wikitree && !p.wikitree) p.wikitree = f.wikitree;
    if (f.notes && (p.notes || '').indexOf(f.notes) === -1) p.notes = p.notes ? p.notes + '\n' + f.notes : f.notes;
    Store.save(state);
    return p;
  }

  // Signature des données qui servent à chercher : si elles changent, on recherche à nouveau.
  function signature(p) {
    return [p.prenom, p.nom, p.naissance && p.naissance.date, p.deces && p.deces.date, (p.parentIds || []).length ? 1 : 0].join('|');
  }

  // Ordre de passage : les ancêtres les plus proches de la racine d'abord.
  function ordered(state) {
    var seen = {}, out = [], level = state.rootId ? [state.rootId] : [];
    while (level.length) {
      var next = [];
      level.forEach(function (id) {
        if (seen[id] || !state.persons[id]) return;
        seen[id] = true; out.push(state.persons[id]);
        next = next.concat(state.persons[id].parentIds || []);
      });
      level = next;
    }
    Store.allPersons(state).forEach(function (p) { if (!seen[p.id]) out.push(p); });
    return out;
  }

  function nextJob(state, checked, now, blocked) {
    var list = ordered(state);
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!searchable(p, now)) continue;
      var c = checked[p.id] || {}, sig = signature(p), src = sourcesFor(p);
      for (var j = 0; j < src.length; j++) {
        if (blocked[src[j]] > now) continue;
        if (c.s === sig && c[src[j]] && now - c[src[j]] < RECHECK) continue;
        return { person: p, src: src[j], sig: sig };
      }
    }
    return null;
  }

  global.AutoFill = {
    searchable: searchable, sourcesFor: sourcesFor, confidence: confidence, pick: pick,
    pickReady: pickReady, deadParent: deadParent, changes: changes, apply: apply, nextJob: nextJob, signature: signature
  };

  // --- Interface -------------------------------------------------------------

  var App = global.GenApp;
  if (!App || !App.online) return; // tests : règles seules
  var $ = U.$, escapeHtml = U.escapeHtml;
  var bar = $('#reviewBar'), dlg = $('#reviewDialog'), box = $('#reviewBody');
  var toggle = $('#autoFillOn'), statusEl = $('#autoFillStatus'), nowBtn = $('#btnAutoFillNow');

  var mem = { on: null, checked: {}, pending: {}, day: '', count: 0 };
  try { Object.assign(mem, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
  // v3 : photos, et deux sources de plus. Repasser une fois sur WikiTree, et
  // redemander l'accord : il ne valait que pour les sources annoncées alors.
  if (mem.v !== 3) {
    Object.keys(mem.checked).forEach(function (k) { delete mem.checked[k].wt; });
    if (mem.on) mem.on = null;
    mem.v = 3;
  }
  // Propositions déjà traitées aux lancements précédents : libérer la place (photos).
  Object.keys(mem.pending).forEach(function (id) {
    var p = App.state.persons[id];
    mem.pending[id] = p ? mem.pending[id].filter(function (o) {
      return App.online.rejectedKeysFor(id).indexOf(o.key) === -1 && changes(p, o).length;
    }) : [];
    if (!mem.pending[id].length) delete mem.pending[id];
  });
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) {} }

  var blocked = { insee: 0, wt: 0, oa: 0, wd: 0 }, later = {}, busy = false, current = null;

  // File visible. Recalculée à partir de l'arbre : une proposition déjà
  // appliquée n'apporte plus rien et disparaît ; si l'on annule, elle revient.
  function queue() {
    var out = [];
    Object.keys(mem.pending).forEach(function (id) {
      var p = App.state.persons[id];
      if (!p) return;
      var rejected = App.online.rejectedKeysFor(id);
      var props = mem.pending[id].filter(function (o) {
        return rejected.indexOf(o.key) === -1 && !later[id + o.key] && confidence(p, o.f) && changes(p, o).length;
      });
      // Une source après l'autre : les homonymes d'une même source sont des choix exclusifs.
      if (props.length) out.push({ person: p, prop: props[0], others: props.filter(function (o) { return o.src === props[0].src; }).length - 1 });
    });
    return out;
  }

  function renderBar() {
    var n = mem.on ? queue().length : 0;
    if (mem.on === null && Object.keys(App.state.persons).length) {
      bar.innerHTML = '<span>✨ Compléter l’arbre tout seul ?</span><button type="button" class="btn btn-sm btn-accent" data-act="intro">Voir</button>';
      bar.hidden = false;
    } else if (n) {
      bar.innerHTML = '<span>✨ ' + n + ' fiche' + (n > 1 ? 's' : '') + ' à valider</span><button type="button" class="btn btn-sm btn-accent" data-act="open">Valider</button>';
      bar.hidden = false;
    } else bar.hidden = true;
  }

  function renderStatus(msg) {
    toggle.checked = !!mem.on;
    nowBtn.hidden = !mem.on;
    if (!mem.on) { statusEl.textContent = 'Désactivé : rien n’est cherché.'; return; }
    var all = Store.allPersons(App.state), now = Date.now();
    var noYear = all.filter(function (p) { return !year(p.naissance) && !year(p.deces); }).length;
    var txt = msg || (mem.count >= DAILY_MAX && mem.day === today() ? 'Limite du jour atteinte, la suite demain.'
      : queue().length >= MAX_WAITING ? 'En pause : valide d’abord les fiches en attente.'
      : !nextJob(App.state, mem.checked, now, {}) ? 'Toutes les fiches cherchables sont vérifiées.'
      : ['insee', 'wt', 'oa', 'wd'].some(function (s) { return blocked[s] > now; }) ? 'Une source ne répond pas, nouvel essai dans 30 min.'
      : 'Recherche en cours pendant que l’appli est ouverte.');
    statusEl.textContent = txt + ' ' + queue().length + ' à valider.' +
      (noYear ? ' ' + noYear + ' fiche(s) sans aucune année : impossible de les chercher.' : '');
  }

  function today() { return new Date().toISOString().slice(0, 10); }
  function refreshUi() { renderBar(); renderStatus(); }

  function showIntro() {
    current = null;
    box.innerHTML = '<h2>✨ Compléter l’arbre tout seul</h2>' +
      '<p>L’appli cherche les dates, lieux, parents et photos qui manquent. Tu n’as plus qu’à valider : rien n’est ajouté sans ton accord.</p>' +
      '<p class="muted">Pour chercher, elle envoie le nom et l’année de naissance ou de décès à quatre sites : le Fichier des décès (INSEE, via matchID), WikiTree, Open Archives (Belgique, Pays-Bas) et Wikidata. Seulement pour les personnes décédées ou nées il y a plus de 100 ans, jamais pour les autres.</p>' +
      '<div class="dialog-actions"><button type="button" class="btn btn-ghost" data-act="off">Non merci</button>' +
      '<button type="button" class="btn btn-accent" data-act="on">Activer</button></div>';
    if (!dlg.open) dlg.showModal();
  }

  var SOURCES = { insee: 'Fichier des décès (INSEE)', wt: 'WikiTree', oa: 'Open Archives (Belgique, Pays-Bas)', wd: 'Wikidata' };
  function sourceUrl(o) { return o.src === 'wt' ? 'https://www.wikitree.com/wiki/' + encodeURIComponent(o.key) : o.url || ''; }

  function dates(x) {
    return [x.naissance && (x.naissance.date || x.naissance.lieu) ? 'né(e) ' + [U.formatDateFr(x.naissance.date), x.naissance.lieu].filter(Boolean).join(', ') : '',
      x.deces && (x.deces.date || x.deces.lieu) ? 'décédé(e) ' + [U.formatDateFr(x.deces.date), x.deces.lieu].filter(Boolean).join(', ') : ''].filter(Boolean).join(' · ');
  }

  function showNext() {
    var q = queue();
    if (!q.length) {
      current = null;
      if (dlg.open) { dlg.close(); App.toast('✓ Tout est validé.'); }
      refreshUi();
      return;
    }
    current = q[0];
    var p = current.person, o = current.prop;
    box.innerHTML = '<p class="muted review-count">' + q.length + ' à valider</p>' +
      '<div class="review-head">' + App.avatarHTML(p) + '<div><h2>' + escapeHtml(Store.fullName(p)) + '</h2>' +
      '<div class="person-line-sub">' + escapeHtml(dates(p)) + '</div></div></div>' +
      '<p class="review-src"><strong>' + (o.conf === 'forte' ? '🟢 Très probable' : '🟠 À vérifier : même nom et même année') + '</strong><br>' +
      '<span class="muted">Trouvé : ' + escapeHtml(Store.fullName(o.f) + ', ' + dates(o.f)) + '<br>Source : ' +
      escapeHtml(SOURCES[o.src] + (o.src === 'wt' ? ', profil ' + o.key : '')) +
      (current.others ? ' · ' + current.others + ' autre(s) personne(s) possible(s)' : '') + '</span></p>' +
      '<div class="review-changes">' + changes(p, o).map(function (c) {
        return '<label><input type="checkbox" checked value="' + escapeHtml(c.id) + '">' +
          (c.id === 'photo' ? '<button type="button" class="photo-open" data-act="zoom" aria-label="Agrandir la photo"><img class="review-photo" alt="Photo trouvée" src="' + U.validPhoto(o.photo) + '"></button>' : '') + '<span><small>' + escapeHtml(c.label) + '</small>' + escapeHtml(c.value) + '</span></label>';
      }).join('') + '</div>' +
      (sourceUrl(o) ? '<button type="button" class="btn btn-ghost btn-sm" data-act="see">Voir la source ↗</button>' : '') +
      '<div class="dialog-actions review-actions"><button type="button" class="btn btn-ghost" data-act="later">Plus tard</button>' +
      '<button type="button" class="btn" data-act="no">Pas la bonne</button>' +
      '<button type="button" class="btn btn-accent" data-act="yes">✓ Valider</button></div>';
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
    renderBar();
  }

  function setOn(v) { mem.on = v; persist(); refreshUi(); if (v) tick(); }

  bar.addEventListener('click', function (e) {
    if (e.target.closest('[data-act="intro"]')) showIntro();
    else if (e.target.closest('[data-act="open"]')) showNext();
  });
  dlg.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var act = b.dataset.act;
    if (act === 'on' || act === 'off') { dlg.close(); setOn(act === 'on'); return; }
    if (act === 'close') { dlg.close(); return; }
    if (!current) return;
    var id = current.person.id, o = current.prop;
    if (act === 'see') { App.openExternal(sourceUrl(o)); return; }
    if (act === 'zoom') { e.preventDefault(); App.openPhoto(o.photo, Store.fullName(o.f)); return; }
    if (act === 'later') later[id + o.key] = true;
    if (act === 'no') App.online.addRejected(id, o.key);
    if (act === 'yes') {
      var ids = U.$all('#reviewBody .review-changes input:checked').map(function (i) { return i.value; });
      if (!ids.length) { App.toast('Coche au moins une information, ou choisis « Pas la bonne ».'); return; }
      App.withUndo('avant complétion', '✓ ' + Store.fullName(current.person) + ' complété(e).', function () {
        apply(App.state, id, o, ids);
      });
      // Décoché, ou impossible à appliquer (parent qui créerait une boucle) : ne pas le reproposer.
      o.no = (o.no || []).concat(changes(App.state.persons[id], o).map(function (c) { return c.id; }));
      persist();
      App.refreshAll();
      tick(); // la fiche ou le parent ajouté est cherché aussitôt
    }
    showNext();
  });
  dlg.addEventListener('close', refreshUi);
  toggle.addEventListener('change', function () { setOn(toggle.checked); });
  nowBtn.addEventListener('click', function () { blocked = { insee: 0, wt: 0, oa: 0, wd: 0 }; later = {}; refreshUi(); tick(); });

  // --- Recherche en tâche de fond ---------------------------------------------

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // Miniature de la photo du profil. Sans photo, ou si elle ne se charge pas,
  // la proposition reste valable : on rend simplement ''.
  function thumb(path, load) {
    if (!path) return Promise.resolve('');
    return Promise.race([load(path).then(App.photoThumb), wait(25000).then(function () { return ''; })])
      .catch(function () { return ''; });
  }

  function details(key) {
    return global.WikiTree.getRelatives(key).then(function (rel) {
      var parents = [rel.parents[rel.fatherId], rel.parents[rel.motherId]].filter(function (x) { return x && x.Name; })
        .map(global.WikiTree.toFields)
        // Un parent peut-être vivant n'est pas importé.
        .filter(function (f) { return f.nom && (f.decede || (year(f.naissance) && year(f.naissance) <= new Date().getFullYear() - 100)); });
      return { parents: parents, path: global.WikiTree.photoPath(rel.person) };
    });
  }

  function lookup(job) {
    var p = job.person, rejected = App.online.rejectedKeysFor(p.id);
    if (job.src === 'insee') {
      return global.InseeDeces.search(p.prenom, p.nom, year(p.naissance) || '').then(function (l) { return pick(p, l, 'insee', rejected); });
    }
    if (job.src === 'oa' || job.src === 'wd') {
      var S = global.GenSources, by = year(p.naissance), dy = year(p.deces), nowYear = new Date().getFullYear();
      return (job.src === 'oa' ? S.searchOpenArchives(p, by, dy) : S.searchWikidata(p, by, dy)).then(function (l) {
        var props = pickReady(p, l, job.src, rejected);
        return props.reduce(function (chain, o) {
          o.parents = o.parents.filter(function (q) { return deadParent(o.f, q, nowYear); });
          return chain.then(function () { return p.photo ? '' : thumb(o.file, S.getCommonsPhoto); }).then(function (img) { o.photo = img; });
        }, Promise.resolve()).then(function () { return props; });
      });
    }
    var found;
    // Profil déjà relié : il ne manque que les parents.
    if (p.wikitree) found = Promise.resolve(rejected.indexOf(p.wikitree) !== -1 ? [] : [{ src: 'wt', key: p.wikitree, conf: 'forte', parents: [], f: {
      prenom: p.prenom, nom: p.nom, sexe: p.sexe, naissance: Object.assign({}, p.naissance), deces: Object.assign({}, p.deces), decede: p.decede, wikitree: p.wikitree, notes: '' } }]);
    else found = global.WikiTree.search(p.prenom, p.nom, 50).then(function (l) { return pick(p, l.map(global.WikiTree.toFields), 'wt', rejected); });
    return found.then(function (props) {
      return props.reduce(function (chain, o) {
        return chain.then(function () { return wait(1500); }).then(function () { return details(o.key); }).then(function (x) {
          o.parents = x.parents;
          return p.photo ? '' : thumb(x.path, global.WikiTree.getPhoto);
        }).then(function (img) { o.photo = img; });
      }, Promise.resolve()).then(function () { return props; });
    });
  }

  function tick() {
    if (busy || !mem.on || document.hidden || navigator.onLine === false) return;
    if (mem.day !== today()) { mem.day = today(); mem.count = 0; }
    if (mem.count >= DAILY_MAX || queue().length >= MAX_WAITING) return;
    var job = nextJob(App.state, mem.checked, Date.now(), blocked);
    if (!job) return;
    busy = true; mem.count++;
    var id = job.person.id;
    lookup(job).then(function (props) {
      var c = mem.checked[id];
      if (!c || c.s !== job.sig) c = mem.checked[id] = { s: job.sig };
      c[job.src] = Date.now();
      props.forEach(function (o) {
        var old = (mem.pending[id] || []).filter(function (x) { return x.key === o.key; })[0];
        if (old && old.no) o.no = old.no;
      });
      mem.pending[id] = (mem.pending[id] || []).filter(function (o) { return o.src !== job.src; }).concat(props);
      if (!mem.pending[id].length) delete mem.pending[id];
    }, function () {
      blocked[job.src] = Date.now() + BACKOFF; // panne, hors ligne, limite : fiche non marquée, réessayée plus tard
    }).then(function () {
      // Fiches supprimées : rien à garder.
      [mem.checked, mem.pending].forEach(function (m) { Object.keys(m).forEach(function (k) { if (!App.state.persons[k]) delete m[k]; }); });
      busy = false;
      persist();
      refreshUi();
      setTimeout(tick, PAUSE);
    });
  }

  refreshUi();
  setTimeout(tick, 3000);
  setInterval(function () { renderBar(); tick(); }, 30000); // nouvelles fiches, retour du réseau, lendemain
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
})(typeof window !== 'undefined' ? window : globalThis);
