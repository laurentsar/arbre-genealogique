/* autofill.js — complète l'arbre tout seul, l'utilisateur ne fait que valider.
   En tâche de fond, cherche ce qui manque (dates, lieux, sexe, parents, photo) dans
   le Fichier des décès (INSEE), sur WikiTree, Open Archives (Belgique,
   Pays-Bas) et Wikidata, et range chaque trouvaille dans une file « À valider ». Rien n'est écrit dans l'arbre sans accord.

   Vie privée : les personnes vivantes sont cherchées aussi, comme annoncé au
   moment de l'accord. Décoché (« Inclure les personnes vivantes »), seules les
   personnes décédées ou nées il y a plus de 100 ans le sont (année connue, ou
   estimée avec marge d'après la famille).
   La recherche ne démarre qu'après activation explicite. Chargé APRÈS online.js. */
(function (global) {
  'use strict';

  var Store = global.Store, U = global.GenUtil;
  var KEY = 'genealogie:autofill:v1'; // propre à l'appareil, jamais exporté ni synchronisé
  var DAY = 86400000;
  var RECHECK = 30 * DAY;       // une fiche inchangée n'est revérifiée qu'après 30 jours
  var DAILY_MAX = 400;          // recherches par jour : sources gratuites, à ménager
  var PAUSE = 4000;             // entre deux recherches
  var BACKOFF = 30 * 60000;     // source en panne ou saturée : on la laisse tranquille
  var MAX_WAITING = 300;        // fiches en attente : au-delà, on laisse l'utilisateur valider d'abord
  var MAX_PHOTOS = 40;          // photos en attente : au-delà, trouvailles gardées sans photo (stockage limité)
  var MAX_CHOICES = 3;          // au-delà, homonymes indépartageables : rien n'est proposé

  // --- Règles (fonctions pures, testées dans tests/autofill.test.mjs) --------

  function year(ev) { var m = ev && /^(\d{4})/.exec(ev.date || ''); return m ? +m[1] : 0; }
  function full(ev) { return !!(ev && /^\d{4}-\d{2}-\d{2}$/.test(ev.date || '')); }

  // Année de naissance possible de chaque personne, déduite de sa famille :
  // enfants, parents, décès, mariages, de proche en proche dans tout l'arbre.
  //  - `max` : au plus tard, marges très larges (parent à 13 ans, père à 75 ans,
  //    60 ans d'écart dans un couple).
  //    Seule cette borne décide qu'une personne est née il y a plus de 100 ans.
  //  - `from`–`to` : fourchette habituelle (parent entre 15 et 50 ans), pour
  //    l'affichage et le tri des homonymes.
  function spread(state, young, old, couple) {
    var R = {}, all = Store.allPersons(state), changed = true, unions = Object.keys(state.unions || {}).map(function (k) { return state.unions[k]; });
    all.forEach(function (p) {
      var b = year(p.naissance), d = year(p.deces);
      R[p.id] = b ? [b, b, true] : d ? [d - 105, d, false] : [-Infinity, Infinity, false];
    });
    function limit(id, lo, hi) {
      var r = R[id];
      if (!r || r[2]) return; // année connue : jamais corrigée par une estimation
      if (lo > r[0]) { r[0] = lo; changed = true; }
      if (hi < r[1]) { r[1] = hi; changed = true; }
    }
    unions.forEach(function (u) {
      var m = year({ date: u.dateDebut });
      if (m) (u.partnerIds || []).forEach(function (id) { limit(id, m - 80, m - young); });
    });
    for (var turn = 0; changed && turn < 60; turn++) {
      changed = false;
      unions.forEach(function (u) {
        var c = (u.partnerIds || []).filter(function (id) { return R[id]; });
        c.forEach(function (a) { c.forEach(function (b) { if (a !== b) limit(a, R[b][0] - couple, R[b][1] + couple); }); });
      });
      all.forEach(function (p) {
        (p.parentIds || []).forEach(function (pid) {
          if (!R[pid] || !R[p.id]) return;
          limit(pid, R[p.id][0] - old, R[p.id][1] - young);
          limit(p.id, R[pid][0] + young, R[pid][1] + old);
        });
      });
    }
    return R;
  }

  function estimates(state) {
    var wide = spread(state, 13, 75, 60), usual = spread(state, 15, 50, 25), out = {};
    Store.allPersons(state).forEach(function (p) {
      var w = wide[p.id], u = usual[p.id];
      if (year(p.naissance) || w[0] > w[1]) return; // dates de la famille incohérentes : aucune conclusion
      var e = { min: w[0], max: w[1] };
      // Au-delà de 80 ans d'écart, la fourchette ne départage plus personne.
      if (u[0] <= u[1] && u[1] - u[0] <= 80) { e.from = u[0]; e.to = u[1]; }
      if (isFinite(e.min) || isFinite(e.max)) out[p.id] = e;
    });
    return out;
  }

  // Personnes vivantes comprises ? Réglage de l'appareil, donné par l'interface.
  var living = false;
  function setLiving(v) { living = !!v; }
  function maybeAlive(p, now) {
    var b = year(p.naissance);
    return !p.decede && !year(p.deces) && !(b && b <= new Date(now).getFullYear() - 100);
  }

  function searchable(p, now, est) {
    if (!p || !p.prenom || !p.nom) return false;
    var b = year(p.naissance), d = year(p.deces);
    if (living) return !!(b || d || (est && est.from));
    // Sans aucune année, même estimée, impossible de départager des homonymes.
    if (!b && !d) return !!(est && est.from && (p.decede || est.max <= new Date(now).getFullYear() - 100));
    return !!(p.decede || d || (b && b <= new Date(now).getFullYear() - 100));
  }

  function hasGap(p) {
    return !full(p.naissance) || !p.naissance.lieu || !full(p.deces) || !p.deces.lieu || !p.sexe || p.sexe === '?';
  }

  function sourcesFor(p) {
    var out = [], d = year(p.deces), b = year(p.naissance);
    // Année seulement estimée : INSEE et Open Archives exigent une année précise.
    if (!b && !d) return ['wt', 'wd'];
    // Le fichier INSEE ne couvre que les décès depuis 1970.
    if (hasGap(p) && (!d || d >= 1970) && (!b || b >= 1860)) out.push('insee');
    var alone = (p.parentIds || []).length < 2; // un seul parent connu : l'autre se cherche aussi
    if (alone || !p.photo || (!p.wikitree && hasGap(p))) out.push('wt');
    if (alone || hasGap(p)) out.push('oa');
    if (alone || !p.photo || hasGap(p)) out.push('wd');
    return out;
  }

  function samePlace(a, b) {
    var x = Store.normalizeName((a || '').split(',')[0]), y = Store.normalizeName((b || '').split(',')[0]);
    return !!(x && y && (x === y || (' ' + x + ' ').indexOf(' ' + y + ' ') !== -1 || (' ' + y + ' ').indexOf(' ' + x + ' ') !== -1));
  }

  // Même personne ? '' = non ; 'forte' = date exacte, ou année et lieu ;
  // 'moyenne' = même nom et même année seulement.
  // 'estimee' = même nom, et naissance dans la fourchette estimée.
  function confidence(p, f, est) {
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
    if (bad) return '';
    if (!sameYear && est && est.from && !year(p.naissance) && !year(p.deces)) {
      var fb = year(f.naissance);
      return fb >= est.from && fb <= est.to ? 'estimee' : '';
    }
    if (!sameYear) return '';
    return exact || place ? 'forte' : 'moyenne';
  }

  // Candidats déjà complets (Open Archives, Wikidata) : même tri que les autres.
  function pickReady(p, list, src, rejected, est) {
    var byKey = {};
    list.forEach(function (c) { byKey[c.key] = c; });
    return pick(p, list.map(function (c) { return Object.assign({}, c.f, { id: c.key }); }), src, rejected, est).map(function (o) {
      var c = byKey[o.key];
      o.f = c.f; o.url = c.url; o.file = c.file || ''; o.parents = c.parents;
      return o;
    });
  }

  // Parent trouvé, présentable seulement s'il est sûrement décédé.
  function deadParent(child, q, nowYear) {
    if (!q.prenom || !q.nom) return false;
    if (living) return true;
    var b = year(q.naissance), cb = year(child.naissance);
    return !!(year(q.deces) || (b && b <= nowYear - 100) || (!b && cb && cb <= nowYear - 90));
  }

  // Retient les candidats présentables, les plus sûrs d'abord.
  function pick(p, list, src, rejected, est) {
    var out = [];
    list.forEach(function (f) {
      var key = src === 'insee' ? 'insee:' + f.id : src === 'wt' ? f.wikitree : f.id;
      if (!key || key === 'insee:' || rejected.indexOf(key) !== -1) return;
      var c = confidence(p, f, est);
      // Fiche non marquée décédée : même nom et même année ne suffisent pas pour
      // lui attribuer un décès, c'est le plus souvent un homonyme.
      if (c && c !== 'forte' && (f.decede || year(f.deces)) && maybeAlive(p, Date.now())) return;
      if (c) out.push({ src: src, key: key, f: f, conf: c, parents: [], est: c === 'estimee' ? [est.from, est.to] : undefined });
    });
    var strong = out.filter(function (o) { return o.conf === 'forte'; });
    if (strong.length) return strong.slice(0, MAX_CHOICES);
    return out.length <= MAX_CHOICES ? out : [];
  }

  function sameParent(x, q) {
    if (x.wikitree && q.wikitree) return x.wikitree === q.wikitree;
    var n = Store.normalizeName;
    if (n(x.nom) !== n(q.nom) || n(x.prenom).split(' ')[0] !== n(q.prenom).split(' ')[0]) return false;
    return ['naissance', 'deces'].every(function (k) { var a = year(x[k]), b = year(q[k]); return !a || !b || a === b; });
  }
  // Rangs des parents trouvés à proposer : tous si aucun n'est connu ; si un seul
  // l'est, l'autre, à condition que la trouvaille confirme celui déjà saisi.
  function missingParents(p, found, state) {
    var have = p.parentIds || [], all = found.map(function (q, i) { return i; });
    if (!have.length) return all;
    var known = state && state.persons[have[0]];
    if (have.length > 1 || !known || found.length !== 2) return [];
    var rest = all.filter(function (i) { return !sameParent(known, found[i]); });
    return rest.length === 1 ? rest : [];
  }

  // Parent manquant déduit des frères et sœurs : ils ont un parent en commun avec
  // la fiche, et tous ceux dont les deux parents sont connus ont le même second
  // parent. Calcul local. -> [{ id, parent, via: [fratrie], key }]
  function fromSiblings(state) {
    var kids = {}, out = [];
    Store.allPersons(state).forEach(function (p) { (p.parentIds || []).forEach(function (x) { (kids[x] = kids[x] || []).push(p); }); });
    Store.allPersons(state).forEach(function (p) {
      var l = p.parentIds || [], known = l.length === 1 && state.persons[l[0]], other = {};
      if (!known) return;
      (kids[known.id] || []).forEach(function (s) {
        if (s.id === p.id || s.parentIds.length !== 2) return;
        var o = s.parentIds[0] === known.id ? s.parentIds[1] : s.parentIds[0];
        (other[o] = other[o] || []).push(s.id);
      });
      var ids = Object.keys(other), q = ids.length === 1 && state.persons[ids[0]]; // remariage : impossible de trancher
      if (!q || q.id === p.id) return;
      var b = year(p.naissance), qb = year(q.naissance), qd = year(q.deces);
      if (b && qb && (b - qb < 13 || b - qb > (q.sexe === 'F' ? 55 : 80))) return;
      if (b && qd && qd < b - (q.sexe === 'F' ? 0 : 1)) return;
      if (isDescendant(state, q.id, p.id)) return;
      out.push({ id: p.id, parent: q.id, via: other[q.id], key: 'fratrie:' + q.id });
    });
    return out;
  }

  // Ce que la proposition apporterait : champs vides, ou date plus précise.
  // Une valeur déjà saisie n'est jamais contredite ni remplacée.
  // `state` (facultatif) : permet de proposer le second parent d'une fiche qui n'en a qu'un.
  function changes(p, prop, state) {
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
    missingParents(p, prop.parents || [], state).forEach(function (i) {
      var q = prop.parents[i];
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
    var wanted = changes(p, prop, state).filter(function (c) { return ids.indexOf(c.id) !== -1; });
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
    return [p.prenom, p.nom, p.naissance && p.naissance.date, p.deces && p.deces.date, (p.parentIds || []).length === 1 ? 'un' : (p.parentIds || []).length ? 1 : 0].join('|');
  }

  // Ordre de passage : les ancêtres les plus proches de la racine d'abord, chaque
  // génération suivie de ses frères et sœurs : ils mènent aux mêmes parents.
  function ordered(state) {
    var seen = {}, out = [], level = state.rootId ? [state.rootId] : [], kids = {};
    Store.allPersons(state).forEach(function (p) { (p.parentIds || []).forEach(function (x) { (kids[x] = kids[x] || []).push(p); }); });
    while (level.length) {
      var next = [];
      level.forEach(function (id) {
        if (seen[id] || !state.persons[id]) return;
        seen[id] = true; out.push(state.persons[id]);
        next = next.concat(state.persons[id].parentIds || []);
      });
      level.forEach(function (id) {
        ((state.persons[id] || {}).parentIds || []).forEach(function (x) {
          (kids[x] || []).forEach(function (s) { if (!seen[s.id] && level.indexOf(s.id) === -1) { seen[s.id] = true; out.push(s); } });
        });
      });
      level = next;
    }
    Store.allPersons(state).forEach(function (p) { if (!seen[p.id]) out.push(p); });
    return out;
  }

  // Recherches à faire ou à refaire : `visit(tâche, heure de la dernière)`, 0 si
  // jamais faite ou si la fiche a changé. Un retour `true` arrête le parcours.
  function eachJob(state, checked, now, known, visit) {
    var list = ordered(state), est = known || estimates(state);
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var e = est[p.id];
      if (!searchable(p, now, e)) continue;
      var c = checked[p.id] || {}, sig = signature(p), src = sourcesFor(p);
      if (!year(p.naissance) && !year(p.deces)) sig += '|~' + e.from + '-' + e.to;
      for (var j = 0; j < src.length; j++) {
        if (visit({ person: p, src: src[j], sig: sig, est: e }, (c.s === sig && c[src[j]]) || 0)) return;
      }
    }
  }

  // Jamais cherché d'abord, puis le plus ancien : avec la limite par jour, tout
  // l'arbre est couvert avant qu'une fiche proche de la racine ne repasse.
  // `skip` : fiches en échec (« id|source » -> heure), passées pour ne pas bloquer les suivantes.
  function nextJob(state, checked, now, blocked, skip, known) {
    var best = null, oldest = Infinity;
    eachJob(state, checked, now, known, function (job, last) {
      if (blocked[job.src] > now || (skip && skip[job.person.id + '|' + job.src] > now)) return false;
      if ((last && now - last < RECHECK) || last >= oldest) return false;
      best = job; oldest = last;
      return !last;
    });
    return best;
  }

  // Croisement des sources : quand il ne reste rien à compléter, les fiches déjà
  // remplies sont comparées aux sources pas encore consultées, deux fois par an.
  var VERIFY = 180 * DAY;
  function verifyJob(state, checked, now, blocked, skip) {
    var list = ordered(state), best = null, oldest = Infinity;
    for (var i = 0; i < list.length; i++) {
      var p = list[i], b = year(p.naissance), d = year(p.deces);
      if (!(b || d) || !searchable(p, now)) continue;
      var c = checked[p.id] || {}, sig = signature(p), gap = sourcesFor(p);
      var src = ['insee', 'wt', 'oa', 'wd'].filter(function (s) { return gap.indexOf(s) === -1 && (s !== 'insee' || ((!d || d >= 1970) && (!b || b >= 1860))); });
      for (var j = 0; j < src.length; j++) {
        var last = (c.s === sig && c[src[j]]) || 0;
        if (blocked[src[j]] > now || (skip && skip[p.id + '|' + src[j]] > now) || (last && now - last < VERIFY) || last >= oldest) continue;
        best = { person: p, src: src[j], sig: sig, verify: true }; oldest = last;
        if (!last) return best;
      }
    }
    return best;
  }

  // Avancement du tour de l'arbre, en recherches (une fiche × une source).
  function progress(state, checked, now, known) {
    var r = { total: 0, done: 0 };
    eachJob(state, checked, now, known, function (job, last) {
      r.total++;
      if (last && now - last < RECHECK) r.done++;
    });
    r.days = Math.ceil((r.total - r.done) / DAILY_MAX);
    return r;
  }

  global.AutoFill = {
    estimates: estimates, searchable: searchable, sourcesFor: sourcesFor, confidence: confidence, pick: pick,
    pickReady: pickReady, deadParent: deadParent, setLiving: setLiving, fromSiblings: fromSiblings, verifyJob: verifyJob, changes: changes, apply: apply, nextJob: nextJob, progress: progress, signature: signature
  };

  // --- Interface -------------------------------------------------------------

  var App = global.GenApp;
  if (!App || !App.online) return; // tests : règles seules
  var $ = U.$, escapeHtml = U.escapeHtml;
  var bar = $('#reviewBar'), dlg = $('#reviewDialog'), box = $('#reviewBody');
  var toggle = $('#autoFillOn'), statusEl = $('#autoFillStatus'), nowBtn = $('#btnAutoFillNow'), sibsToggle = $('#autoFillSibs'), livingToggle = $('#autoFillLiving');

  var mem = { on: null, checked: {}, pending: {}, branch: {}, cross: {}, cov: {}, brNo: {}, day: '', count: 0 };
  try { Object.assign(mem, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
  // v3 : photos, et deux sources de plus. Repasser une fois sur WikiTree, et
  // redemander l'accord : il ne valait que pour les sources annoncées alors.
  if (!(mem.v >= 3)) Object.keys(mem.checked).forEach(function (k) { delete mem.checked[k].wt; });
  // v4 : personnes vivantes comprises. L'accord d'avant les excluait : le redemander.
  if (mem.v !== 4) {
    if (mem.on) mem.on = null;
    mem.v = 4;
  }
  setLiving(mem.living !== false);
  // Propositions déjà traitées aux lancements précédents : libérer la place (photos).
  Object.keys(mem.pending).forEach(function (id) {
    var p = App.state.persons[id];
    mem.pending[id] = p ? mem.pending[id].filter(function (o) {
      return App.online.rejectedKeysFor(id).indexOf(o.key) === -1 && changes(p, o, App.state).length;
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
        return rejected.indexOf(o.key) === -1 && !later[id + o.key] && confidence(p, o.f, o.est && { from: o.est[0], to: o.est[1] }) && changes(p, o, App.state).length;
      });
      // Une source après l'autre : les homonymes d'une même source sont des choix exclusifs.
      if (props.length) out.push({ person: p, prop: props[0], others: props.filter(function (o) { return o.src === props[0].src; }).length - 1 });
    });
    return out;
  }

  // Branches orphelines à raccrocher (calcul local, même recherche désactivée).
  var orphRev = -1, orphList = [];
  function orphanQueue() {
    if (orphRev !== Store.getRevision()) { orphList = global.Orphans.matches(App.state, App.online.rejectedKeysFor); orphRev = Store.getRevision(); }
    return orphList.map(function (l) {
      var ok = l.filter(function (o) { return !later[o.drop + o.key]; });
      // Passe les fusions qui donneraient un arbre incohérent (vérifié une fois).
      while (ok.length && (ok[0].ok === undefined ? (ok[0].ok = global.Orphans.safe(App.state, ok[0].keep, ok[0].drop)) : ok[0].ok) === false) ok.shift();
      return ok.length ? { orphan: ok[0], others: ok.filter(function (o) { return o.drop === ok[0].drop && o.ok !== false; }).length - 1 } : null;
    }).filter(Boolean);
  }
  // Parents déduits des frères et sœurs (calcul local, même recherche désactivée).
  var kinRev = -1, kinList = [];
  function kinQueue() {
    if (kinRev !== Store.getRevision()) { kinList = fromSiblings(App.state); kinRev = Store.getRevision(); }
    return kinList.filter(function (k) { return !later[k.id + k.key] && App.online.rejectedKeysFor(k.id).indexOf(k.key) === -1; }).map(function (k) { return { kin: k }; });
  }
  function showKin(total) {
    var k = current.kin, S = App.state.persons, p = S[k.id], q = S[k.parent], known = S[p.parentIds[0]];
    var names = k.via.map(function (id) { return Store.fullName(S[id]); });
    box.innerHTML = '<p class="muted review-count">' + total + ' à valider</p><div class="review-head">' + App.avatarHTML(p) + '<div><h2>' + escapeHtml(Store.fullName(p)) + '</h2>' +
      '<div class="person-line-sub">' + escapeHtml(dates(p)) + '</div></div></div>' +
      '<p class="review-src"><strong>🟠 À vérifier : d’après ses frères et sœurs</strong><br><span class="muted">' +
      escapeHtml(names.slice(0, 4).join(', ') + (names.length > 4 ? '…' : '')) + ' : même parent connu (' + escapeHtml(Store.fullName(known)) + '), et l’autre parent est ci-dessous. Attention aux demi-frères et demi-sœurs.</span></p>' +
      '<div class="review-head">' + App.avatarHTML(q) + '<div><small>' + (q.sexe === 'F' ? 'Mère' : q.sexe === 'H' ? 'Père' : 'Parent') + ' à relier</small><br><strong>' + escapeHtml(Store.fullName(q)) + '</strong>' +
      '<div class="person-line-sub">' + escapeHtml(dates(q)) + '</div></div></div>' +
      '<div class="dialog-actions review-actions"><button type="button" class="btn btn-ghost" data-act="later">Plus tard</button>' +
      '<button type="button" class="btn" data-act="no">Pas son parent</button>' +
      '<button type="button" class="btn btn-accent" data-act="yes">✓ Relier</button></div>';
  }
  function reviewKin(act) {
    var k = current.kin;
    if (act === 'later') later[k.id + k.key] = true;
    if (act === 'no') { App.online.addRejected(k.id, k.key); kinRev = -1; }
    if (act === 'yes' && App.state.persons[k.parent] && (App.state.persons[k.id] || { parentIds: [] }).parentIds.length === 1) {
      App.withUndo('avant ajout de parent', '✓ Parent relié à ' + Store.fullName(App.state.persons[k.id]) + '.', function () { Store.setParent(App.state, k.id, k.parent, 1); });
      App.refreshAll();
    }
    showNext();
  }

  // Branches à valider (plan recalculé quand l'arbre change).
  var brRev = -1, brList = [];
  function branchQueue() {
    if (brRev !== Store.getRevision()) {
      brList = [];
      Object.keys(mem.branch).forEach(function (id) {
        var rows = global.GenBranch.useful(global.GenBranch.plan(App.state, id, mem.branch[id], branchOpts()));
        if (rows.length) brList.push({ branch: mem.branch[id], id: id, rows: rows });
        else delete mem.branch[id]; // tout est déjà dans l'arbre
      });
      brRev = Store.getRevision();
    }
    return brList.filter(function (b) { return !later['br' + b.id]; });
  }
  function toReview() { return fixQueue().concat(mem.on ? branchQueue().concat(queue()) : [], kinQueue(), orphanQueue()); }

  var TITLE = document.title;
  function renderBar() {
    var n = toReview().length;
    document.title = (n ? '(' + n + ') ' : '') + TITLE;
    if (mem.on === null && Object.keys(App.state.persons).length) {
      bar.innerHTML = '<span>✨ Compléter l’arbre tout seul ?</span><button type="button" class="btn btn-sm btn-accent" data-act="intro">Voir</button>';
      bar.hidden = false;
    } else if (n) {
      bar.innerHTML = '<span>✨ ' + n + ' fiche' + (n > 1 ? 's' : '') + ' à valider</span><button type="button" class="btn btn-sm btn-accent" data-act="open">Valider</button>';
      bar.hidden = false;
    } else bar.hidden = true;
  }

  var estRev = -1, estState = null, estCache = null;
  function estNow() {
    if (estState !== App.state || estRev !== Store.getRevision()) { estCache = estimates(App.state); estState = App.state; estRev = Store.getRevision(); }
    return estCache;
  }

  function renderStatus(msg) {
    toggle.checked = !!mem.on;
    sibsToggle.checked = mem.brSibs !== false;
    livingToggle.checked = living;
    nowBtn.hidden = !mem.on;
    var lost = global.Orphans.groups(App.state).slice(1), toLink = orphanQueue().length, orphBtn = $('#btnOrphans');
    $('#orphanStatus').textContent = lost.length ? lost.reduce(function (n, g) { return n + g.length; }, 0) + ' fiche(s) sans lien avec l’arbre, en ' + lost.length + ' groupe(s). ' +
      (toLink ? toLink + ' groupe(s) à rattacher, à valider.' : 'Aucune ressemblance fiable trouvée pour l’instant.') : 'Toutes les fiches sont reliées à l’arbre.';
    orphBtn.hidden = !toLink;
    if (!mem.on) { statusEl.textContent = 'Désactivé : rien n’est cherché.'; return; }
    var all = Store.allPersons(App.state), now = Date.now();
    var est = estNow(), noYear = 0, young = 0;
    all.forEach(function (p) {
      if (year(p.naissance) || year(p.deces)) return;
      var e = est[p.id];
      if (searchable(p, now, e)) return;
      if (e && e.from && !p.decede) young++; else noYear++;
    });
    var down = ['insee', 'wt', 'oa', 'wd'].filter(function (s) { return blocked[s] > now; });
    var txt = msg || (mem.count >= DAILY_MAX && mem.day === today() ? 'Limite du jour atteinte, la suite demain.'
      : queue().length >= MAX_WAITING ? 'En pause : valide d’abord les fiches en attente.'
      : !nextJob(App.state, mem.checked, now, {}, null, est) ? (verifyJob(App.state, mem.checked, now, {}) ? 'Rien à compléter : croisement des sources en cours.' : 'Toutes les fiches cherchables sont vérifiées.')
      : down.length ? down.map(function (s) { return SOURCES[s]; }).join(' et ') + (down.length > 1 ? ' ne répondent' : ' ne répond') + ' pas pour l’instant, nouvel essai dans ' +
        Math.max(1, Math.ceil((Math.min.apply(null, down.map(function (s) { return blocked[s]; })) - now) / 60000)) + ' min.' + (down.length < 4 ? ' Les autres sources continuent.' : '')
      : !owner && asked ? 'La recherche tourne déjà dans un autre onglet.' : 'Recherche en cours, même dans un onglet en arrière-plan.');
    var tour = progress(App.state, mem.checked, now, est);
    statusEl.textContent = txt + ' ' + queue().length + ' à valider.' +
      (tour.total ? ' Tour de l’arbre : ' + Math.floor(100 * tour.done / tour.total) + ' % (' + tour.done + ' recherches sur ' + tour.total + ')' +
        (tour.days ? ', encore ' + tour.days + ' jour' + (tour.days > 1 ? 's' : '') + ' au moins' : '') + '. Aujourd’hui : ' + (mem.day === today() ? mem.count : 0) + ' sur ' + DAILY_MAX + '.' : '') +
      (noYear ? ' ' + noYear + ' fiche(s) sans année, même estimée : ajoute une date à un proche pour les débloquer.' : '') +
      (young ? ' ' + young + ' fiche(s) sans date, peut-être vivantes : non cherchées.' : '');
  }

  function today() { return new Date().toISOString().slice(0, 10); }
  function refreshUi() { renderBar(); renderStatus(); }

  function showIntro() {
    current = null;
    box.innerHTML = '<h2>✨ Compléter l’arbre tout seul</h2>' +
      '<p>L’appli cherche les dates, lieux, parents et photos qui manquent. Tu n’as plus qu’à valider : rien n’est ajouté sans ton accord.</p>' +
      '<p class="muted">Pour chercher, elle envoie le nom et l’année de naissance ou de décès à quatre sites : le Fichier des décès (INSEE, via matchID), WikiTree, Open Archives (Belgique, Pays-Bas) et Wikidata. Les personnes vivantes sont comprises : leur nom et leur année de naissance partent donc aussi vers ces sites. Décoche la case pour t’en tenir aux personnes décédées ou nées il y a plus de 100 ans.</p>' +
      '<label class="check-inline review-toggle"><input id="introLiving" type="checkbox"' + (living ? ' checked' : '') + '> Inclure les personnes vivantes</label>' +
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

  var ORPHAN_CONF = { forte: '🟢 Très probable : même nom, et dates ou famille concordantes', moyenne: '🟠 À vérifier : même nom et un indice concordant',
    nom: '🟠 À vérifier de près : même nom seulement, unique dans l’arbre' };
  function family(id) {
    return [['Parents', Store.getParents], ['Conjoint(s)', Store.getSpouses], ['Enfants', Store.getChildren]].map(function (k) {
      var l = k[1](App.state, id).map(Store.fullName);
      return l.length ? '<br><small>' + k[0] + ' : ' + escapeHtml(l.slice(0, 6).join(', ') + (l.length > 6 ? '…' : '')) + '</small>' : '';
    }).join('');
  }
  function showOrphan(total) {
    var o = current.orphan, keep = App.state.persons[o.keep], drop = App.state.persons[o.drop];
    function side(title, p) {
      return '<p class="muted review-side">' + title + '</p><div class="review-head">' + App.avatarHTML(p) + '<div><strong>' + escapeHtml(Store.fullName(p)) + '</strong>' +
        '<div class="person-line-sub">' + (escapeHtml(dates(p)) || 'sans date') + family(p.id) + '</div></div></div>';
    }
    box.innerHTML = '<p class="muted review-count">' + total + ' à valider</p><h2>🧩 Est-ce la même personne ?</h2>' +
      side('Fiche sans lien' + (o.size > 1 ? ' (groupe de ' + o.size + ' fiches)' : ''), drop) + side('Dans l’arbre', keep) +
      '<p class="review-src"><strong>' + ORPHAN_CONF[o.conf] + '</strong>' +
      (current.others > 0 ? '<br><span class="muted">' + current.others + ' autre(s) personne(s) possible(s)</span>' : '') + '</p>' +
      '<p class="muted">Si oui, les deux fiches n’en font plus qu’une' + (o.size > 1 ? ' et tout le groupe rejoint l’arbre' : '') + '. Tu pourras annuler juste après.</p>' +
      '<div class="dialog-actions review-actions"><button type="button" class="btn btn-ghost" data-act="later">Plus tard</button>' +
      '<button type="button" class="btn" data-act="no">Pas la même</button>' +
      '<button type="button" class="btn btn-accent" data-act="yes">✓ C’est la même</button></div>';
  }

  function showBranch(total) {
    var b = current, p = b.id ? App.state.persons[b.id] : b.branch.people[0].f, paste = !!b.paste;
    var fresh = b.rows.filter(function (r) { return r.isNew; }).length, old = b.rows.length - fresh;
    var sibs = b.rows.filter(function (r) { return !/^(Père|Mère)$/.test(r.rel); }).length;
    box.innerHTML = (paste ? '' : '<p class="muted review-count">' + total + ' à valider</p>') + '<h2>🌿 ' + (paste ? 'Ascendance lue' : 'Branche trouvée') + '</h2>' +
      '<div class="review-head">' + App.avatarHTML(p) + '<div><strong>Famille de ' + escapeHtml(Store.fullName(p)) + '</strong>' +
      '<div class="person-line-sub">' + [fresh ? fresh + ' à ajouter' : '', old ? old + ' à compléter ou relier' : ''].filter(Boolean).join(', ') + '</div></div></div>' +
      '<p class="muted">' + (paste ? 'Source : page Geneanet collée, ' + b.branch.people.length + ' personne(s) lue(s). Vérifie les noms et prénoms. ' + (b.left ? b.left + ' écartée(s) : ' + (living ? '' : 'peut-être vivantes, ou ') + 'en désaccord avec ta famille déjà saisie. ' : '') : 'Source : WikiTree, profil ' + escapeHtml(b.branch.key) + '. ') + 'Décoche ce qui ne va pas : les ancêtres au-dessus d’une personne décochée ne sont pas ajoutés non plus. Tu pourras annuler juste après.</p>' +
      (paste ? '' : '<label class="check-inline review-toggle"><input id="branchSibs" type="checkbox"' + (mem.brSibs !== false ? ' checked' : '') + '> Avec les frères et sœurs' + (sibs ? ' (' + sibs + ')' : '') + '</label>') +
      '<div class="review-changes">' + b.rows.map(function (r) {
        return '<label><input type="checkbox" checked value="' + escapeHtml(r.n) + '"><span><small>' + escapeHtml(r.rel + ' de ' + r.of) +
          (r.isNew ? '' : r.adds.length ? ' · déjà dans l’arbre, ajoute : ' + escapeHtml(r.adds.map(function (a) { return a.label.toLowerCase(); }).join(', ')) : ' · déjà dans l’arbre, à relier') + '</small>' +
          escapeHtml(Store.fullName(r.f)) + '<small>' + escapeHtml(dates(r.f)) + '</small></span></label>';
      }).join('') + '</div>' +
      (paste ? '' : '<button type="button" class="btn btn-ghost btn-sm" data-act="see">Voir la source ↗</button>') +
      '<div class="dialog-actions review-actions">' + (paste ? '' : '<button type="button" class="btn btn-ghost" data-act="later">Plus tard</button>') +
      '<button type="button" class="btn" data-act="no">Ne rien ajouter</button>' +
      '<button type="button" class="btn btn-accent" data-act="yes">✓ Ajouter la branche</button></div>';
  }
  function reviewBranch(act) {
    var b = current, boxes = U.$all('#reviewBody .review-changes input');
    if (b.paste) { savePasted(act, boxes); return; }
    if (act === 'see') { App.openExternal('https://www.wikitree.com/wiki/' + encodeURIComponent(b.branch.key)); return; }
    if (act === 'later') later['br' + b.id] = true;
    if (act === 'no' || act === 'yes') {
      var off = boxes.filter(function (i) { return act === 'no' || !i.checked; });
      if (act === 'yes' && off.length === boxes.length) { App.toast('Coche au moins une personne, ou choisis « Ne rien ajouter ».'); return; }
      off.forEach(function (i) { mem.brNo[i.value] = true; });
      delete mem.branch[b.id];
      if (act === 'yes') {
        App.withUndo('avant ajout de branche', '✓ Branche ajoutée à ' + Store.fullName(App.state.persons[b.id]) + '.', function () {
          global.GenBranch.apply(App.state, b.id, b.branch, branchOpts());
        });
        App.refreshAll();
      }
      brRev = -1;
      persist();
    }
    showNext();
  }

  // Page collée : même écran, sans rien mémoriser. Sans `id`, la personne n° 1 est créée.
  App.reviewPasted = function (id, br) {
    var tmp = App.state, sid = id;
    if (!id) { tmp = JSON.parse(JSON.stringify(App.state)); sid = br.key; tmp.persons[sid] = Object.assign(JSON.parse(JSON.stringify(br.people[0].f)), { id: sid, parentIds: [], unionIds: [] }); }
    var kept = global.GenBranch.plan(tmp, sid, br, { sibs: false, living: living }), rows = global.GenBranch.useful(kept);
    if (!rows.length) { App.toast('Rien à ajouter : ces personnes sont déjà dans l’arbre' + (living ? '' : ', peut-être vivantes,') + ' ou en désaccord avec ta famille déjà saisie.'); return; }
    current = { paste: true, id: id, branch: br, rows: rows, left: br.people.length - 1 - kept.filter(function (r) { return r.n !== br.key; }).length };
    showBranch(0);
    openReview();
  };
  function savePasted(act, boxes) {
    var b = current, no = {};
    boxes.forEach(function (i) { if (!i.checked) no[i.value] = true; });
    if (act === 'yes') {
      if (!boxes.some(function (i) { return i.checked; })) { App.toast('Coche au moins une personne, ou choisis « Ne rien ajouter ».'); return; }
      App.withUndo('avant ajout Geneanet', '✓ Ascendance de ' + Store.fullName(b.branch.people[0].f) + ' ajoutée.', function () {
        var id = b.id || Store.addPerson(App.state, JSON.parse(JSON.stringify(b.branch.people[0].f))).id;
        global.GenBranch.apply(App.state, id, b.branch, { no: no, sibs: false, living: living });
      });
      App.refreshAll();
    }
    current = null;
    dlg.close();
  }

  var onlyOrphans = false;
  function showNext() {
    var q = onlyOrphans ? orphanQueue() : toReview();
    if (!q.length) {
      current = null;
      if (dlg.open) { dlg.close(); App.toast('✓ Tout est validé.'); }
      refreshUi();
      return;
    }
    current = q[0];
    if (current.fix) { showFix(q.length); openReview(); return; }
    if (current.kin) { showKin(q.length); openReview(); return; }
    if (current.orphan) { showOrphan(q.length); openReview(); return; }
    if (current.branch) { showBranch(q.length); openReview(); return; }
    var p = current.person, o = current.prop;
    box.innerHTML = '<p class="muted review-count">' + q.length + ' à valider</p>' +
      '<div class="review-head">' + App.avatarHTML(p) + '<div><h2>' + escapeHtml(Store.fullName(p)) + '</h2>' +
      '<div class="person-line-sub">' + escapeHtml(dates(p)) + '</div></div></div>' +
      '<p class="review-src"><strong>' + (o.conf === 'forte' ? '🟢 Très probable' : o.est ? '🟠 À vérifier de près : même nom, naissance estimée entre ' + (+o.est[0]) + ' et ' + (+o.est[1]) + ' d’après la famille' : '🟠 À vérifier : même nom et même année') + '</strong><br>' +
      '<span class="muted">Trouvé : ' + escapeHtml(Store.fullName(o.f) + ', ' + dates(o.f)) + '<br>Source : ' +
      escapeHtml(SOURCES[o.src] + (o.src === 'wt' ? ', profil ' + o.key : '')) +
      (current.others ? ' · ' + current.others + ' autre(s) personne(s) possible(s)' : '') + '</span></p>' +
      '<div class="review-changes">' + changes(p, o, App.state).map(function (c) {
        return '<label><input type="checkbox" checked value="' + escapeHtml(c.id) + '">' +
          (c.id === 'photo' ? '<button type="button" class="photo-open" data-act="zoom" aria-label="Agrandir la photo"><img class="review-photo" alt="Photo trouvée" src="' + U.validPhoto(o.photo) + '"></button>' : '') + '<span><small>' + escapeHtml(c.label) + '</small>' + escapeHtml(c.value) + '</span></label>';
      }).join('') + '</div>' +
      (sourceUrl(o) ? '<button type="button" class="btn btn-ghost btn-sm" data-act="see">Voir la source ↗</button>' : '') +
      '<div class="dialog-actions review-actions"><button type="button" class="btn btn-ghost" data-act="later">Plus tard</button>' +
      '<button type="button" class="btn" data-act="no">Pas la bonne</button>' +
      '<button type="button" class="btn btn-accent" data-act="yes">✓ Valider</button></div>';
    openReview();
  }
  function openReview() {
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
    renderBar();
  }

  function allowLiving(v) {
    mem.living = v; setLiving(v); brRev = -1;
    if (v) mem.cov = {}; // les branches déjà vues sont redemandées
    persist(); refreshUi();
  }
  function setOn(v) {
    mem.on = v; persist(); refreshUi();
    if (v) tick();
  }

  bar.addEventListener('click', function (e) {
    if (e.target.closest('[data-act="intro"]')) showIntro();
    else if (e.target.closest('[data-act="open"]')) { onlyOrphans = false; showNext(); }
  });
  dlg.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var act = b.dataset.act;
    if (act === 'on' || act === 'off') { if (act === 'on' && $('#introLiving')) allowLiving($('#introLiving').checked); dlg.close(); setOn(act === 'on'); return; }
    if (act === 'close') { dlg.close(); return; }
    if (!current) return;
    if (current.branch) { reviewBranch(act); return; }
    if (current.fix) { reviewFix(act); return; }
    if (current.kin) { reviewKin(act); return; }
    if (current.orphan) {
      var m = current.orphan;
      if (act === 'later') later[m.drop + m.key] = true;
      if (act === 'no') { App.online.addRejected(m.drop, m.key); orphRev = -1; }
      if (act === 'yes') {
        App.withUndo('avant rattachement', '✓ ' + Store.fullName(App.state.persons[m.keep]) + ' : fiches réunies.', function () { global.Orphans.merge(App.state, m.keep, m.drop); });
        App.refreshAll();
      }
      showNext();
      return;
    }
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
      o.no = (o.no || []).concat(changes(App.state.persons[id], o, App.state).map(function (c) { return c.id; }));
      persist();
      App.refreshAll();
      tick(); // la fiche ou le parent ajouté est cherché aussitôt
    }
    showNext();
  });
  dlg.addEventListener('close', refreshUi);
  livingToggle.addEventListener('change', function () { allowLiving(livingToggle.checked); });
  toggle.addEventListener('change', function () { setOn(toggle.checked); });
  sibsToggle.addEventListener('change', function () { setSibs(sibsToggle.checked); });
  dlg.addEventListener('change', function (e) {
    if (e.target.id === 'branchSibs') { setSibs(e.target.checked); showNext(); }
  });
  $('#btnOrphans').addEventListener('click', function () { onlyOrphans = true; later = {}; showNext(); });
  nowBtn.addEventListener('click', function () { blocked = { insee: 0, wt: 0, oa: 0, wd: 0 }; fails = {}; skip = {}; later = {}; refreshUi(); tick(); });

  // --- Recherche en tâche de fond ---------------------------------------------

  var fails = {}, skip = {};
  // Minuteries : dans un onglet en arrière-plan, le navigateur ralentit
  // setTimeout (jusqu'à une fois par minute), mais pas les « workers ». Un petit
  // worker donne donc la cadence ; setTimeout reste en secours.
  var alarms = [];
  function ring(a) {
    var i = alarms.indexOf(a);
    if (i !== -1) { alarms.splice(i, 1); a.fn(); } // une seule fois, par le premier des deux
  }
  function wakeUp() { alarms.filter(function (a) { return a.at <= Date.now(); }).forEach(ring); }
  function after(ms, fn) {
    var a = { at: Date.now() + ms, fn: fn };
    alarms.push(a);
    setTimeout(function () { ring(a); }, ms);
  }
  function wait(ms) { return new Promise(function (r) { after(ms, r); }); }

  var lastBeat = 0;
  function startClock() {
    try {
      var clock = new Worker(URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},1000)'], { type: 'text/javascript' })));
      clock.onmessage = function () {
        if (!document.hidden) return; // à l'écran, les minuteries normales suffisent
        wakeUp();
        if (Date.now() - lastBeat > 30000) { lastBeat = Date.now(); renderBar(); tick(); }
      };
    } catch (e) { /* worker refusé : recherche plus lente en arrière-plan */ }
  }

  // Un seul onglet cherche à la fois. Le verrou évite aussi que le navigateur
  // mette l'onglet en sommeil. Absent sans https : on s'en passe.
  var owner = !(global.navigator && navigator.locks), asked = false;
  function takeLock() {
    if (owner || asked) return;
    asked = true;
    navigator.locks.request('genealogie-recherche', function () {
      owner = true;
      // Un autre onglet a pu avancer entre-temps : repartir de son état.
      try { Object.assign(mem, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
      refreshUi(); tick();
      return new Promise(function () {}); // gardé jusqu'à la fermeture de l'onglet
    }).catch(function () { owner = true; });
  }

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
        // Parent peut-être vivant : seulement si le réglage l'autorise.
        .filter(function (f) { return f.nom && f.prenom && (living || f.decede || (year(f.naissance) && year(f.naissance) <= new Date().getFullYear() - 100)); });
      return { parents: parents, f: global.WikiTree.toFields(rel.person), path: global.WikiTree.photoPath(rel.person, living) };
    });
  }

  // --- Branches WikiTree ------------------------------------------------------
  // Une fiche reliée à un profil : ses ancêtres, frères et sœurs compris, en
  // une seule recherche. `mem.cov` : profils déjà couverts par une branche reçue.

  var BRANCH_GEN = 7, BRANCH_PEOPLE = 300, MAX_BRANCHES = 4;
  function branchJob() {
    var now = Date.now();
    if (blocked.wt > now || Object.keys(mem.branch).length >= MAX_BRANCHES) return null;
    var est = estNow();
    return ordered(App.state).filter(function (p) {
      return p.wikitree && !mem.branch[p.id] && !(now - mem.cov[p.wikitree] < RECHECK) && !(skip[p.id + '|br'] > now) && searchable(p, now, est[p.id]);
    })[0] || null;
  }
  function searchBranch(p) {
    return global.WikiTree.getBranch(p.wikitree, BRANCH_GEN, BRANCH_PEOPLE).then(function (br) {
      var now = Date.now();
      mem.cov[p.wikitree] = now; // même si WikiTree a renommé le profil
      global.GenBranch.covered(br).forEach(function (n) { mem.cov[n] = now; });
      if (global.GenBranch.useful(global.GenBranch.plan(App.state, p.id, br, branchOpts())).length) mem.branch[p.id] = br;
      brRev = -1;
    });
  }
  function branchOpts() { return { no: mem.brNo, sibs: mem.brSibs !== false, living: living }; }
  function setSibs(v) {
    mem.brSibs = v; brRev = -1;
    if (v) mem.cov = {}; // les branches déjà vues sont redemandées
    persist(); refreshUi();
  }

  function photosFull() {
    return Object.keys(mem.pending).reduce(function (n, id) { return n + mem.pending[id].filter(function (o) { return o.photo; }).length; }, 0) >= MAX_PHOTOS;
  }

  // Retient en silence ce que la source dit de cette personne (voir cross.js).
  function noteFacts(p, src, list, more) {
    var facts = list.map(function (c) { return global.GenCross.fact(p, src, c.key, c.f, c.parents); }).filter(Boolean).slice(0, 4);
    var keep = (mem.cross[p.id] || []).filter(function (x) { return x.s !== src || (more && !facts.some(function (y) { return y.k === x.k; })); }).concat(facts);
    if (keep.length) mem.cross[p.id] = keep; else delete mem.cross[p.id];
    factRev++;
  }
  // --- Fiabilité ---
  var dateRev = -1, dateBad = {}, dateCodes = {}, factRev = 0;
  function readDates() {
    if (dateRev !== Store.getRevision()) {
      dateBad = {}; dateCodes = {}; dateRev = Store.getRevision();
      Store.scanDates(App.state).forEach(function (b) { dateBad[b.id] = dateBad[b.id] || b.reason; (dateCodes[b.id] = dateCodes[b.id] || []).push(b.code); });
    }
  }
  function factsOf(p) {
    var rejected = App.online.rejectedKeysFor(p.id), kept = {};
    rejected.forEach(function (k) { if (k.indexOf('garde:') === 0) kept[k.slice(6)] = true; });
    return { list: (mem.cross[p.id] || []).filter(function (x) { return rejected.indexOf(x.k) === -1; }), kept: kept };
  }
  function trustOf(p) {
    readDates();
    var x = factsOf(p);
    return global.GenCross.trust(App.state, p, x.list, dateBad[p.id], x.kept);
  }

  // Corrections à valider : une source contredit la fiche, ou une date est impossible.
  var fixKey = '', fixList = [];
  function fixQueue() {
    var key = Store.getRevision() + '|' + factRev;
    if (fixKey !== key) {
      readDates(); fixKey = key; fixList = [];
      Object.keys(Object.assign({}, mem.cross, dateCodes)).forEach(function (id) {
        var p = App.state.persons[id];
        if (!p) return;
        var x = factsOf(p), f = global.GenCross.fix(App.state, p, x.list, dateCodes[id] || [], x.kept);
        if (f) fixList.push({ fix: f, id: id, key: 'garde:' + f.f + '|' + f.to });
      });
    }
    return fixList.filter(function (x) { return !later[x.id + x.key]; });
  }
  function showFix(total) {
    var x = current.fix, p = App.state.persons[current.id], n = p.naissance || {}, d = p.deces || {}, C = global.GenCross, D = U.formatDateFr;
    var what = x.f === 'swap' ? ['Décès avant la naissance : les deux dates semblent inversées.', 'né(e) ' + D(n.date) + ', décédé(e) ' + D(d.date), 'né(e) ' + D(d.date) + ', décédé(e) ' + D(n.date)]
      : x.f === 'mort' ? ['Né(e) en ' + n.date.slice(0, 4) + ', mais pas marqué(e) décédé(e).', 'en vie', 'décédé(e), date inconnue']
      : ['Date de ' + C.LABEL[x.f] + ' différente selon ' + x.sources.map(function (s) { return C.SRC[s]; }).join(' et ') + '.', D(x.from), D(x.to)];
    box.innerHTML = '<p class="muted review-count">' + total + ' à valider</p><div class="review-head">' + App.avatarHTML(p) + '<div><h2>' + escapeHtml(Store.fullName(p)) + '</h2>' +
      '<div class="person-line-sub">' + escapeHtml(dates(p)) + '</div></div></div>' +
      '<p class="review-src"><strong>🔧 Correction proposée</strong><br><span class="muted">' + escapeHtml(what[0]) + '</span></p>' +
      '<p>Dans ta fiche : <strong>' + escapeHtml(what[1]) + '</strong><br>Proposé : <strong>' + escapeHtml(what[2]) + '</strong></p>' +
      '<div class="dialog-actions review-actions"><button type="button" class="btn btn-ghost" data-act="later">Plus tard</button>' +
      '<button type="button" class="btn" data-act="no">Garder ma valeur</button>' +
      '<button type="button" class="btn btn-accent" data-act="yes">✓ Corriger</button></div>';
  }
  function reviewFix(act) {
    var c = current, p = App.state.persons[c.id];
    if (act === 'later') later[c.id + c.key] = true;
    if (act === 'no') { App.online.addRejected(c.id, c.key); factRev++; }
    if (act === 'yes' && p) {
      App.withUndo('avant correction', '✓ ' + Store.fullName(p) + ' corrigé(e).', function () { global.GenCross.applyFix(p, c.fix); Store.save(App.state); });
      App.refreshAll();
    }
    showNext();
  }
  var TRUST = { solide: '🟢 Solide', confirmee: '🟡 Confirmée', nonverifiee: '⚪ Non vérifiée', doute: '🔴 À vérifier' };
  function valueOf(x) { return /^\d{4}/.test(x.v) ? U.formatDateFr(x.v) : x.v; }
  App.trustHTML = function (id) {
    var p = App.state.persons[id], C = global.GenCross;
    if (!p) return '';
    var t = trustOf(p), year0 = new Date().getFullYear() - 100;
    var alive = !p.decede && !year(p.deces) && !(year(p.naissance) && year(p.naissance) <= year0);
    if (alive && !living && !t.issue) return ''; // jamais cherchée, rien à noter
    var lines = [];
    if (t.issue) lines.push(t.issue);
    t.no.forEach(function (x) { lines.push(C.SRC[x.s] + ' indique : ' + C.LABEL[x.f] + ' ' + valueOf(x)); });
    Object.keys(t.ok).forEach(function (f) { lines.push(C.LABEL[f].charAt(0).toUpperCase() + C.LABEL[f].slice(1) + ' : ' + t.ok[f].map(function (s) { return C.SRC[s]; }).join(', ')); });
    if (!lines.length) lines.push('Aucune source indépendante n’a encore confirmé cette fiche. Elle n’est pas fausse pour autant.');
    return '<details class="detail-trust"' + (t.level === 'doute' ? ' open' : '') + '><summary>Fiabilité : <strong>' + TRUST[t.level] + '</strong></summary><ul>' +
      lines.map(function (l) { return '<li>' + escapeHtml(l) + '</li>'; }).join('') + '</ul>' +
      (t.no.length ? '<button type="button" class="btn btn-ghost btn-sm" data-trust-no>Ce n’est pas la même personne</button>' : '') + '</details>';
  };
  App.rejectFacts = function (id) {
    var p = App.state.persons[id];
    if (p) trustOf(p).no.forEach(function (x) { App.online.addRejected(id, x.k); });
    factRev++; refreshUi();
  };
  // Pour « Qualité » : nombre de fiches par niveau, et désaccords.
  App.trustSummary = function () {
    var r = { solide: 0, confirmee: 0, total: 0, no: [] };
    Store.allPersons(App.state).forEach(function (p) {
      r.total++;
      if (!mem.cross[p.id]) return;
      var t = trustOf(p);
      if (r[t.level] !== undefined) r[t.level]++;
      if (t.no.length) r.no.push({ id: p.id, text: global.GenCross.LABEL[t.no[0].f] + ' ' + valueOf(t.no[0]) + ' selon ' + global.GenCross.SRC[t.no[0].s] });
    });
    return r;
  };

  function lookup(job) {
    var p = job.person, rejected = App.online.rejectedKeysFor(p.id);
    if (job.src === 'insee') {
      return global.InseeDeces.search(p.prenom, p.nom, year(p.naissance) || '').then(function (l) { noteFacts(p, 'insee', l.map(function (f) { return { key: f.id && 'insee:' + f.id, f: f }; })); return pick(p, l, 'insee', rejected); });
    }
    if (job.src === 'oa' || job.src === 'wd') {
      var S = global.GenSources, by = year(p.naissance), dy = year(p.deces), nowYear = new Date().getFullYear();
      return (job.src === 'oa' ? S.searchOpenArchives(p, by, dy) : S.searchWikidata(p, by, dy, job.est)).then(function (l) {
        noteFacts(p, job.src, l);
        var props = pickReady(p, l, job.src, rejected, job.est);
        return props.reduce(function (chain, o) {
          o.parents = o.parents.filter(function (q) { return deadParent(o.f, q, nowYear); });
          return chain.then(function () { return p.photo || photosFull() ? '' : thumb(o.file, S.getCommonsPhoto); }).then(function (img) { o.photo = img; });
        }, Promise.resolve()).then(function () { return props; });
      });
    }
    var found;
    // Profil déjà relié : il ne manque que les parents.
    if (p.wikitree) found = Promise.resolve(rejected.indexOf(p.wikitree) !== -1 ? [] : [{ src: 'wt', key: p.wikitree, conf: 'forte', parents: [], f: {
      prenom: p.prenom, nom: p.nom, sexe: p.sexe, naissance: Object.assign({}, p.naissance), deces: Object.assign({}, p.deces), decede: p.decede, wikitree: p.wikitree, notes: '' } }]);
    else found = global.WikiTree.search(p.prenom, p.nom, 50).then(function (l) { 
      l = l.map(global.WikiTree.toFields);
      noteFacts(p, 'wt', l.map(function (f) { return { key: f.wikitree, f: f }; }));
      return pick(p, l, 'wt', rejected, job.est);
    });
    return found.then(function (props) {
      return props.reduce(function (chain, o) {
        return chain.then(function () { return wait(1500); }).then(function () { return details(o.key); }).then(function (x) {
          o.parents = x.parents;
          noteFacts(p, 'wt', [{ key: o.key, f: x.f, parents: x.parents }], true);
          return p.photo || photosFull() ? '' : thumb(x.path, global.WikiTree.getPhoto);
        }).then(function (img) { o.photo = img; });
      }, Promise.resolve()).then(function () { return props; });
    });
  }

  function tick() {
    if (busy || !mem.on || navigator.onLine === false) return;
    if (!owner) { takeLock(); return; }
    if (mem.day !== today()) { mem.day = today(); mem.count = 0; }
    if (mem.count >= DAILY_MAX || queue().length >= MAX_WAITING) return;
    // Une branche apporte toute une lignée en une recherche : elle passe d'abord.
    var top = branchJob();
    var job = top ? { person: top, src: 'wt', branch: true } : nextJob(App.state, mem.checked, Date.now(), blocked, skip, estNow()) || verifyJob(App.state, mem.checked, Date.now(), blocked, skip);
    if (!job) return;
    busy = true; mem.count++;
    var id = job.person.id;
    (top ? searchBranch(top) : lookup(job)).then(function (props) {
      if (job.branch) { fails.wt = 0; return; }
      var c = mem.checked[id];
      if (!c || c.s !== job.sig) c = mem.checked[id] = { s: job.sig };
      c[job.src] = Date.now();
      fails[job.src] = 0;
      if (job.verify) props = props.filter(function (o) { return changes(App.state.persons[id] || job.person, o, App.state).length; });
      props.forEach(function (o) {
        var old = (mem.pending[id] || []).filter(function (x) { return x.key === o.key; })[0];
        if (old && old.no) o.no = old.no;
      });
      mem.pending[id] = (mem.pending[id] || []).filter(function (o) { return o.src !== job.src; }).concat(props);
      if (!mem.pending[id].length) delete mem.pending[id];
    }, function (err) {
      // Panne, hors ligne, limite : fiche non marquée, réessayée plus tard.
      // Coup isolé : courte pause ; échecs de suite : on laisse la source tranquille.
      var n = fails[job.src] = (fails[job.src] || 0) + 1;
      // Le site dit « trop de demandes » : longue pause tout de suite.
      var limited = /\b429\b|saturé/.test(err && err.message);
      blocked[job.src] = Date.now() + (n < 3 && !limited ? n * 3 * 60000 : BACKOFF);
      skip[id + '|' + (job.branch ? 'br' : job.src)] = Date.now() + 6 * 3600000;
    }).then(function () {
      // Fiches supprimées : rien à garder.
      [mem.checked, mem.pending, mem.branch, mem.cross].forEach(function (m) { Object.keys(m).forEach(function (k) { if (!App.state.persons[k]) delete m[k]; }); });
      busy = false;
      persist();
      refreshUi();
      after(PAUSE, tick);
    });
  }

  refreshUi();
  setTimeout(tick, 3000);
  startClock();
  setInterval(function () { renderBar(); tick(); }, 30000); // nouvelles fiches, retour du réseau, lendemain
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
})(typeof window !== 'undefined' ? window : globalThis);
