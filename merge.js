/* merge.js — fusion à trois de l'arbre, pour modifier à plusieurs en même temps.
   merge(base, mine, theirs) : `base` = dernière version commune, `mine` = cet
   appareil, `theirs` = l'autre version. Fiche par fiche et champ par champ :
   ce qui n'a changé que d'un côté est repris ; un même champ changé des deux
   côtés garde `mine` et est signalé. Une fiche modifiée l'emporte sur sa
   suppression. Sans `base` : réunion des deux, rien n'est supprimé.
   Fonctions pures : aucune entrée n'est modifiée. */
(function (global) {
  'use strict';

  function empty(x) { return x === undefined || x === null || x === ''; }
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function copy(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  // Égalité de contenu : ordre des clés indifférent, champ absent = champ vide.
  function same(a, b) {
    if (a === b || (empty(a) && empty(b))) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every(function (x, i) { return same(x, b[i]); });
    if (!isObj(a) || !isObj(b)) return false;
    for (var k in a) if (!same(a[k], b[k])) return false;
    for (var j in b) if (!(j in a) && !empty(b[j])) return false;
    return true;
  }
  function sameSet(a, b) { return a.length === b.length && a.every(function (x) { return b.indexOf(x) !== -1; }); }

  // Listes d'identifiants : ajouts et retraits des deux côtés.
  function mergeList(b, m, t) {
    b = b || []; m = m || []; t = t || [];
    if (sameSet(t, b)) return m.slice();
    if (sameSet(m, b)) return t.slice();
    return t.filter(function (x) { return m.indexOf(x) !== -1 || b.indexOf(x) === -1; })
      .concat(m.filter(function (x) { return t.indexOf(x) === -1 && b.indexOf(x) === -1; }));
  }

  function mergeValue(b, m, t, path, clash) {
    if (same(m, t) || same(t, b)) return copy(m);
    if (same(m, b)) return copy(t);
    if (Array.isArray(m) || Array.isArray(t)) return mergeList(b, m, t);
    if (isObj(m) && isObj(t)) return mergeRecord(b, m, t, path, clash);
    // Notes : les deux textes sont gardés.
    if (path === 'notes' && typeof m === 'string' && typeof t === 'string') {
      if (m.indexOf(t) !== -1) return m;
      if (t.indexOf(m) !== -1) return t;
      var lines = t.split('\n');
      return lines.concat(m.split('\n').filter(function (l) { return lines.indexOf(l) === -1; })).join('\n');
    }
    // Une valeur l'emporte sur un champ vidé ou jamais rempli.
    if (empty(m) && empty(b)) return copy(t);
    if (empty(t) && empty(b)) return copy(m);
    clash(path, m, t);
    return copy(m);
  }
  function mergeRecord(b, m, t, path, clash) {
    var out = {}; b = isObj(b) ? b : {};
    Object.keys(Object.assign({}, t, m)).forEach(function (k) {
      var v = mergeValue(b[k], m[k], t[k], path ? path + '.' + k : k, clash);
      if (v !== undefined) out[k] = v;
    });
    return out;
  }

  function mergeTable(b, m, t, clash) {
    var out = {};
    Object.keys(Object.assign({}, t, m)).forEach(function (id) {
      var x = b[id], y = m[id], z = t[id];
      if (y && z) {
        // Cas de loin le plus courant : fiche identique des deux côtés.
        var raw = JSON.stringify(y);
        if (raw === JSON.stringify(z)) { out[id] = JSON.parse(raw); return; }
        out[id] = mergeRecord(x, y, z, '', function (path, a, c) { clash(id, path, a, c); });
      }
      // Absente d'un côté : nouvelle (pas dans base), ou supprimée là-bas — gardée
      // seulement si ce côté-ci l'a modifiée entre-temps.
      else if (!x || !same(x, y || z)) out[id] = copy(y || z);
    });
    return out;
  }

  // Remet les liens en accord : aucune référence perdue, deux parents au plus,
  // pas de boucle, parenté identique dans les fiches et dans les unions.
  function repair(s, theirs) {
    var P = s.persons, U = s.unions, dropped = [];
    function uniq(l) { return (l || []).filter(function (x, i, a) { return x && P[x] && a.indexOf(x) === i; }); }
    function above(id, target) {
      var seen = {}, todo = [id];
      while (todo.length) { var x = todo.pop(); if (x === target) return true; if (seen[x] || !P[x]) continue; seen[x] = true; todo = todo.concat(P[x].parentIds || []); }
      return false;
    }
    Object.keys(U).forEach(function (k) { U[k].partnerIds = uniq(U[k].partnerIds); U[k].childIds = uniq(U[k].childIds); });
    Object.keys(P).forEach(function (id) {
      var p = P[id], l = uniq(p.parentIds).filter(function (x) { return x !== id; }), old = (theirs.persons[id] || {}).parentIds || [];
      // Trop de parents, ajoutés chacun de son côté : ceux déjà partagés d'abord.
      if (l.length > 2) {
        var keep = l.filter(function (x) { return old.indexOf(x) !== -1; }).concat(l.filter(function (x) { return old.indexOf(x) === -1; })).slice(0, 2);
        l.forEach(function (x) { if (keep.indexOf(x) === -1) dropped.push({ id: id, parent: x }); });
        l = keep;
      }
      p.parentIds = l;
    });
    Object.keys(P).forEach(function (id) {
      var old = (theirs.persons[id] || {}).parentIds || [];
      P[id].parentIds.slice().forEach(function (x) {
        if (old.indexOf(x) === -1 && above(x, id)) {
          P[id].parentIds = P[id].parentIds.filter(function (y) { return y !== x; });
          dropped.push({ id: id, parent: x });
        }
      });
    });
    Object.keys(U).forEach(function (k) {
      var u = U[k];
      u.childIds = u.childIds.filter(function (c) { return u.partnerIds.every(function (x) { return P[c].parentIds.indexOf(x) !== -1; }); });
      if (!u.partnerIds.length || (u.partnerIds.length === 1 && !u.childIds.length)) delete U[k];
    });
    // Index une fois pour toutes : sinon chaque fiche relirait toutes les unions.
    var ofPartner = {}, ofChild = {};
    function index(map, id, k) { (map[id] = map[id] || []).push(k); }
    Object.keys(U).forEach(function (k) {
      U[k].partnerIds.forEach(function (x) { index(ofPartner, x, k); });
      U[k].childIds.forEach(function (x) { index(ofChild, x, k); });
    });
    Object.keys(P).forEach(function (id) {
      var l = P[id].parentIds, from = ofChild[id] || [];
      var linked = l.every(function (x) { return from.some(function (k) { return U[k].partnerIds.indexOf(x) !== -1; }); });
      if (!l.length || linked) return;
      var key = (ofPartner[l[0]] || []).filter(function (k) { return sameSet(U[k].partnerIds, l); })[0];
      // Identifiant déduit des parents : deux appareils créent la même union.
      if (!key) { key = 'u-' + l.slice().sort().join('-'); U[key] = { id: key, partnerIds: l.slice(), childIds: [], statut: '', dateDebut: '', lieuDebut: '', dateFin: '' }; l.forEach(function (x) { index(ofPartner, x, key); }); }
      U[key].childIds.push(id);
    });
    Object.keys(P).forEach(function (id) {
      var mine = ofPartner[id] || [], old = P[id].unionIds || [];
      P[id].unionIds = old.filter(function (k, i) { return mine.indexOf(k) !== -1 && old.indexOf(k) === i; }).concat(mine.filter(function (k) { return old.indexOf(k) === -1; }));
    });
    return dropped;
  }

  // opts.keepRoot : la personne racine reste celle de `mine` (réglage de chacun).
  // -> { state, conflicts: [{ id, field, kept, other }], dropped: [{ id, parent }] }
  function merge(base, mine, theirs, opts) {
    var b = base || { persons: {}, unions: {} }, conflicts = [], out = {};
    Object.keys(Object.assign({}, theirs, mine)).forEach(function (k) {
      if (k === 'persons' || k === 'unions' || k === 'meta' || k === 'rootId') return;
      out[k] = mergeValue(b[k], mine[k], theirs[k], k, function () {});
    });
    out.persons = mergeTable(b.persons || {}, mine.persons || {}, theirs.persons || {}, function (id, field, kept, other) { conflicts.push({ id: id, field: field, kept: kept, other: other }); });
    out.unions = mergeTable(b.unions || {}, mine.unions || {}, theirs.unions || {}, function () {});
    out.meta = copy(mine.meta || theirs.meta || { version: 1 });
    var dropped = repair(out, { persons: theirs.persons || {} });
    var order = opts && opts.keepRoot ? [mine.rootId, theirs.rootId] : same(mine.rootId, b.rootId) ? [theirs.rootId, mine.rootId] : [mine.rootId, theirs.rootId];
    out.rootId = order.concat(Object.keys(out.persons)).filter(function (x) { return x && out.persons[x]; })[0] || null;
    return { state: out, conflicts: conflicts, dropped: dropped };
  }

  // Même arbre, hors réglages propres à chacun (racine, méta) ?
  function sameTree(a, b) { return same(a.persons || {}, b.persons || {}) && same(a.unions || {}, b.unions || {}); }
  // Fiches qui diffèrent entre deux versions.
  function changed(a, b) {
    return Object.keys(Object.assign({}, a.persons, b.persons)).filter(function (id) { return !has(a.persons, id) || !has(b.persons, id) || !same(a.persons[id], b.persons[id]); });
  }

  global.GenMerge = { merge: merge, same: same, sameTree: sameTree, changed: changed };
})(typeof window !== 'undefined' ? window : globalThis);
