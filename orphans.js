/* orphans.js — fiches « orphelines » : isolées, ou groupées en petites branches
   sans aucun lien avec l'arbre principal (celui de la racine). Cherche dans
   l'arbre la même personne, pour proposer de fusionner et raccrocher la branche.
   Tout se passe sur l'appareil : rien n'est envoyé. Règles seules, testées dans
   tests/orphans.test.mjs ; la validation se fait dans autofill.js. */
(function (global) {
  'use strict';

  var Store = global.Store;

  function shortKey(p) {
    var f = Store.normalizeName(p.prenom).split(' ')[0], n = Store.normalizeName(p.nom);
    return f && n ? f + '|' + n : '';
  }
  function fullKey(p) { return Store.normalizeName((p.prenom || '') + ' ' + (p.nom || '')); }
  function sexClash(a, b) { return !!(a.sexe && b.sexe && a.sexe !== '?' && b.sexe !== '?' && a.sexe !== b.sexe); }

  // Groupes de fiches reliées entre elles ; le premier est l'arbre principal.
  function groups(state) {
    var near = {}, seen = {}, out = [];
    function link(a, b) { if (near[a] && near[b] && a !== b) { near[a].push(b); near[b].push(a); } }
    Object.keys(state.persons).forEach(function (id) { near[id] = []; });
    Object.keys(state.persons).forEach(function (id) { (state.persons[id].parentIds || []).forEach(function (x) { link(id, x); }); });
    Object.keys(state.unions || {}).forEach(function (k) {
      var all = (state.unions[k].partnerIds || []).concat(state.unions[k].childIds || []);
      all.forEach(function (x) { link(all[0], x); });
    });
    Object.keys(near).forEach(function (id) {
      if (seen[id]) return;
      var g = [], todo = [id];
      seen[id] = true;
      while (todo.length) {
        var x = todo.pop();
        g.push(x);
        near[x].forEach(function (y) { if (!seen[y]) { seen[y] = true; todo.push(y); } });
      }
      out.push(g);
    });
    var root = state.rootId;
    return out.sort(function (a, b) {
      return (b.indexOf(root) !== -1) - (a.indexOf(root) !== -1) || b.length - a.length;
    });
  }

  // Indices tirés de la famille : parents, conjoints ou enfants de même nom.
  // null = incompatible (pères ou mères différents).
  function family(state, a, b) {
    var score = 0, bad = false;
    [[Store.getParents, true], [Store.getSpouses], [Store.getChildren]].forEach(function (k) {
      var A = k[0](state, a.id), B = k[0](state, b.id), same = 0;
      A.forEach(function (x) { if (shortKey(x) && B.some(function (y) { return shortKey(y) === shortKey(x) && !Store.matchScore(x, y).contradiction; })) same++; });
      score += Math.min(same, 2) * 3;
      if (k[1]) ['H', 'F'].forEach(function (s) {
        var x = A.filter(function (p) { return p.sexe === s; })[0], y = B.filter(function (p) { return p.sexe === s; })[0];
        if (x && y && shortKey(x) && shortKey(y) && shortKey(x) !== shortKey(y)) bad = true;
      });
    });
    return bad ? null : score;
  }

  function birth(p, est) {
    var m = /^(\d{4})/.exec((p.naissance && p.naissance.date) || ''), e = est[p.id];
    return m ? [+m[1], +m[1]] : e ? [e.min, e.max] : [-Infinity, Infinity];
  }

  // Fusionne `dropId` dans `keepId`, puis leurs proches de même nom (sinon une
  // personne se retrouverait avec deux fois le même père sous deux fiches).
  function mergeCore(state, keepId, dropId) {
    var todo = [[keepId, dropId]];
    for (var n = 0; todo.length && n < 500; n++) {
      var t = todo.shift(), keep = state.persons[t[0]], drop = state.persons[t[1]];
      if (!keep || !drop || keep === drop) continue;
      [Store.getParents, Store.getSpouses, Store.getChildren].forEach(function (get) {
        var A = get(state, keep.id), used = {};
        get(state, drop.id).forEach(function (x) {
          var l = A.filter(function (y) {
            return y.id !== x.id && !used[y.id] && shortKey(x) && shortKey(y) === shortKey(x) && !sexClash(x, y) && !Store.matchScore(x, y).contradiction;
          });
          if (l.length === 1) { used[l[0].id] = true; todo.push([l[0].id, x.id]); }
        });
      });
      Store.mergeInto(state, keep.id, drop.id, true);
    }
  }

  // Essai sur une copie : refusé si quelqu'un aurait plus de deux parents, ou
  // deviendrait son propre ancêtre.
  function safe(state, keepId, dropId) {
    var copy = JSON.parse(JSON.stringify(state, function (k, v) { return k === 'photo' ? undefined : v; })), ps, mark = {}, ok = true;
    mergeCore(copy, keepId, dropId);
    ps = copy.persons;
    Object.keys(ps).forEach(function (id) {
      if ((ps[id].parentIds || []).length > 2 && (ps[id].parentIds.length > ((state.persons[id] || {}).parentIds || []).length)) ok = false;
    });
    // Parcours vers les ancêtres, sans récursion : 1 = en cours, 2 = terminé.
    var stack = [[keepId, 0]];
    mark[keepId] = 1;
    while (ok && stack.length) {
      var top = stack[stack.length - 1], up = (ps[top[0]] && ps[top[0]].parentIds) || [];
      if (top[1] >= up.length) { mark[top[0]] = 2; stack.pop(); continue; }
      var next = up[top[1]++];
      if (mark[next] === 1) ok = false;
      else if (!mark[next]) { mark[next] = 1; stack.push([next, 0]); }
    }
    return ok;
  }

  // Rapprochements à proposer, les plus sûrs d'abord, groupés par branche :
  // [{ keep, drop, conf, size, key }]
  function matches(state, rejected) {
    var gs = groups(state), main = {}, count = {}, out = [];
    if (gs.length < 2) return out;
    var est = global.AutoFill.estimates(state);
    gs[0].forEach(function (id) { var k = shortKey(state.persons[id]); if (k) (main[k] = main[k] || []).push(state.persons[id]); });
    gs.forEach(function (g) { g.forEach(function (id) { var k = fullKey(state.persons[id]); count[k] = (count[k] || 0) + 1; }); });
    gs.slice(1).forEach(function (g) {
      var found = [];
      g.forEach(function (id) {
        var a = state.persons[id], ra = birth(a, est), no = rejected ? rejected(id) : [];
        (main[shortKey(a)] || []).forEach(function (b) {
          if (no.indexOf('orph:' + b.id) !== -1 || sexClash(a, b)) return;
          var m = Store.matchScore(a, b), rb = birth(b, est);
          if (m.contradiction || ra[0] > rb[1] || rb[0] > ra[1]) return;
          var fam = family(state, a, b);
          if (fam === null) return;
          var s = m.score + fam, same = fullKey(a) === fullKey(b);
          // Le nom seul ne suffit que s'il n'existe qu'une fois de chaque côté.
          var conf = s >= 5 ? 'forte' : s >= 3 ? 'moyenne' : same && count[fullKey(a)] === 2 ? 'nom' : '';
          if (conf) found.push({ keep: b.id, drop: id, conf: conf, score: s + (same ? 1 : 0), size: g.length, key: 'orph:' + b.id });
        });
      });
      found.sort(function (x, y) { return y.score - x.score; });
      // Trop d'homonymes aussi probables les uns que les autres : rien de fiable.
      if (found.filter(function (x) { return x.drop === found[0].drop && x.score === found[0].score; }).length > 3) return;
      if (found.length) out.push(found);
    });
    return out.sort(function (x, y) { return y[0].score - x[0].score || y[0].size - x[0].size; });
  }

  global.Orphans = { groups: groups, matches: matches, safe: safe,
    merge: function (state, keepId, dropId) { mergeCore(state, keepId, dropId); Store.save(state); } };
})(window);
