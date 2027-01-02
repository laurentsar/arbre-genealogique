/* branch.js — branche trouvée en ligne (WikiTree) : ancêtres d'une fiche déjà
   reliée à un profil, avec leurs frères et sœurs, ajoutés en une validation.
   br = { key: profil de départ, people: [{ i, n, fa, mo, f }] } : identifiant,
   nom de profil, identifiants du père et de la mère, champs (WikiTree.toFields).
   Fonctions pures, sans réseau ni interface. */
(function (global) {
  'use strict';

  var Store = global.Store;

  function year(ev) { var m = ev && /(\d{4})/.exec(ev.date || ''); return m ? +m[1] : 0; }
  function norm(s) { return Store.normalizeName(s || ''); }

  // Peut-être vivante : ajoutée seulement si `living` (réglage de l'appareil).
  function dead(f, nowYear, living) {
    var b = year(f.naissance);
    return !!(f.prenom && f.nom && (living || f.decede || year(f.deces) || (b && b <= nowYear - 100)));
  }

  // Même personne, sachant qu'elle occupe déjà la même place dans la famille.
  function compatible(p, f) {
    if (p.wikitree && f.wikitree) return p.wikitree === f.wikitree;
    if (norm(p.nom) !== norm(f.nom) || norm(p.prenom).split(' ')[0] !== norm(f.prenom).split(' ')[0]) return false;
    if (/[HF]/.test(p.sexe || '') && /[HF]/.test(f.sexe || '') && p.sexe !== f.sexe) return false;
    return ['naissance', 'deces'].every(function (k) { var a = year(p[k]), b = year(f[k]); return !a || !b || a === b; });
  }

  // `id` est-il `ancestorId` ou l'un de ses descendants ?
  function isDescendant(state, id, ancestorId) {
    var seen = {}, todo = [ancestorId];
    while (todo.length) {
      var x = todo.pop();
      if (x === id) return true;
      if (seen[x]) continue;
      seen[x] = true;
      Store.getChildren(state, x).forEach(function (c) { todo.push(c.id); });
    }
    return false;
  }

  // Parent local qui occupe la place cherchée. `undefined` : place libre ;
  // `null` : place prise par quelqu'un d'autre, la lignée en ligne est écartée.
  function parentAt(state, childId, f, sexe) {
    var l = Store.getParents(state, childId);
    var same = l.filter(function (x) { return compatible(x, f); })[0];
    if (same) return same;
    if (l.length >= 2 || l.some(function (x) { return x.sexe === sexe || !/[HF]/.test(x.sexe || ''); })) return null;
    return undefined;
  }

  // Déjà ailleurs dans l'arbre : même profil, ou même nom avec dates concordantes.
  function elsewhere(state, f, excludeId) {
    var byKey = Store.allPersons(state).filter(function (x) { return f.wikitree && x.wikitree === f.wikitree; })[0];
    if (byKey) return byKey;
    var s = Store.findSimilar(state, f, excludeId).filter(function (x) { return x.score >= 3 && (!x.person.wikitree || !f.wikitree); })[0];
    return s ? s.person : null;
  }

  // Personnes retenues, du départ vers le haut : [{ n, id, isNew, link, rel, of, gen, f, adds }].
  // opts : { no: { profil: true } (décochés), sibs: false (sans frères et sœurs), living: true (vivants compris), year }.
  function plan(state, startId, br, opts) {
    opts = opts || {};
    var no = opts.no || {}, nowYear = opts.year || new Date().getFullYear(), rows = [], byId = {}, got = {};
    br.people.forEach(function (q) { byId[q.i] = q; });
    var start = br.people.filter(function (q) { return q.n === br.key; })[0];
    if (!start || !state.persons[startId]) return rows;
    got[start.i] = { id: startId };

    function keep(q, local, link, rel, child, gen) {
      var row = { i: q.i, n: q.n, id: local ? local.id : null, isNew: !local, link: !!(local && link), rel: rel, of: Store.fullName(child.f), gen: gen, f: q.f,
        adds: local ? global.AutoFill.changes(local, { f: q.f, parents: [] }) : [] };
      got[q.i] = row; rows.push(row);
      return row;
    }

    // Page collée : la personne n° 1 est complétée aussi.
    if (br.src === 'geneanet' && !no[start.n] && compatible(state.persons[startId], start.f)) keep(start, state.persons[startId], false, 'Fiche', start, 0);

    var level = [start], gen = 0;
    while (level.length) {
      var next = [];
      gen++;
      level.forEach(function (c) {
        var cid = got[c.i].id;
        [['fa', 'H', 'Père'], ['mo', 'F', 'Mère']].forEach(function (t) {
          var q = byId[c[t[0]]];
          if (!q || got[q.i] || no[q.n]) return;
          var local = cid ? parentAt(state, cid, q.f, t[1]) : undefined, link = false;
          if (local === null) return;
          // Écarté : sert quand même d'appui s'il est déjà dans l'arbre.
          if (!local && !dead(q.f, nowYear, opts.living)) return;
          if (!local) {
            local = elsewhere(state, q.f, cid); link = true;
            if (local && cid && isDescendant(state, local.id, cid)) return; // jamais de boucle
          }
          keep(q, local, link, t[2], c, gen);
          next.push(q);
        });
        if (opts.sibs === false) return;
        br.people.forEach(function (q) {
          if (q.i === c.i || got[q.i] || no[q.n] || !dead(q.f, nowYear, opts.living)) return;
          if (!(q.fa && q.fa === c.fa && got[q.fa]) && !(q.mo && q.mo === c.mo && got[q.mo])) return;
          var local = cid ? Store.getSiblings(state, cid).filter(function (x) { return compatible(x, q.f); })[0] : null, link = false;
          if (!local) {
            local = elsewhere(state, q.f, cid); link = true;
            if (local && Store.getParents(state, local.id).length) return; // déjà dans une autre famille
          }
          keep(q, local, link, q.f.sexe === 'F' ? 'Sœur' : q.f.sexe === 'H' ? 'Frère' : 'Frère ou sœur', c, gen - 1);
        });
      });
      level = next;
    }
    return rows;
  }

  // Lignes qui apportent quelque chose (les autres servent seulement d'appui).
  function useful(rows) { return rows.filter(function (r) { return r.isNew || r.link || r.adds.length; }); }

  // Ajoute la branche ; renvoie { added, completed }.
  function apply(state, startId, br, opts) {
    var rows = plan(state, startId, br, opts), ids = {}, stats = { added: 0, completed: 0 }, people = {};
    br.people.forEach(function (q) { people[q.i] = q; if (q.n === br.key) ids[q.i] = startId; });
    rows.forEach(function (r) {
      var f = Object.assign(JSON.parse(JSON.stringify(r.f)), { notes: br.src === 'geneanet' ? ['Importé de Geneanet (page copiée)', r.f.notes].filter(Boolean).join('. ')
        : 'Importé de WikiTree — https://www.wikitree.com/wiki/' + r.n });
      if (r.isNew) { ids[r.i] = Store.addPerson(state, f).id; stats.added++; return; }
      ids[r.i] = r.id;
      if (!r.adds.length && !r.link) return;
      global.AutoFill.apply(state, r.id, { f: f, parents: [] }, r.adds.map(function (a) { return a.id; }));
      stats.completed++;
    });
    Object.keys(ids).forEach(function (i) {
      var cid = ids[i], have = Store.getParents(state, cid), add = [];
      [['fa', 'H'], ['mo', 'F']].forEach(function (t) {
        var pid = ids[people[i][t[0]]];
        if (!pid || pid === cid || have.some(function (x) { return x.id === pid || x.sexe === t[1]; })) return;
        if (have.length + add.length >= 2 || isDescendant(state, pid, cid)) return;
        add.push(pid);
      });
      // Les deux à la fois : une seule union, celle du couple.
      if (add.length === 2) Store.addChildToUnion(state, Store.findOrCreateUnion(state, add).id, cid);
      else if (add.length) Store.setParent(state, cid, add[0], have.length);
    });
    Store.save(state);
    return stats;
  }

  // Profils dont les parents connus en ligne sont dans la réponse : inutile de
  // les redemander. Les autres (bord de la branche) feront l'objet d'une suite.
  function covered(br) {
    var byId = {};
    br.people.forEach(function (q) { byId[q.i] = true; });
    return br.people.filter(function (q) { return q.n === br.key || ((!q.fa || byId[q.fa]) && (!q.mo || byId[q.mo])); }).map(function (q) { return q.n; });
  }

  global.GenBranch = { compatible: compatible, plan: plan, useful: useful, apply: apply, covered: covered };
})(typeof window !== 'undefined' ? window : globalThis);
