/* cross.js — croisement des sources : chaque source en ligne confirme-t-elle la
   fiche, ou la contredit-elle ? Sert à la fiabilité affichée sur chaque fiche.
   Rien n'est écrit dans l'arbre. Fonctions pures, sans réseau ni interface.
   Fait = ce qu'une source dit d'une personne, gardé tel quel :
   { s: source, k: identifiant, l: 1 si profil déjà relié, n: [date, lieu],
     d: [date, lieu], p: [[prénom, nom, sexe]] }. Comparé à la fiche au moment de
   l'affichage : une correction compte aussitôt. */
(function (global) {
  'use strict';

  var Store = global.Store;
  var SRC = { insee: 'Fichier des décès', wt: 'WikiTree', oa: 'Open Archives', wd: 'Wikidata' };
  // Source d'où viennent déjà les données de la fiche : elle ne se confirme pas elle-même.
  var ORIGIN = { insee: /INSEE|matchID|fichier des décès/i, wt: /WikiTree/i, oa: /Open ?Archives|openarch/i, wd: /Wikidata/i };
  var LABEL = { n: 'naissance', d: 'décès', nl: 'lieu de naissance', dl: 'lieu de décès', H: 'père', F: 'mère' };
  var EV = { n: 'naissance', d: 'deces' };

  function norm(s) { return Store.normalizeName(s || ''); }
  function first(s) { return norm(s).split(' ')[0]; }
  function town(s) { return norm((s || '').split(',')[0]); }
  function samePlace(a, b) {
    var x = ' ' + town(a) + ' ', y = ' ' + town(b) + ' ';
    return x.trim() !== '' && y.trim() !== '' && (x.indexOf(y) !== -1 || y.indexOf(x) !== -1);
  }
  // 'oui', 'non', ou '' (rien à comparer, ou écart de quelques jours : baptême,
  // déclaration — ni une confirmation, ni une contradiction).
  function sameDate(a, b) {
    if (!/^\d{4}/.test(a || '') || !/^\d{4}/.test(b || '')) return '';
    var n = Math.min(a.length, b.length);
    if (a.slice(0, n) === b.slice(0, n)) return 'oui';
    if (a.length === 10 && b.length === 10 && Math.abs(Date.parse(a) - Date.parse(b)) <= 7 * 86400000) return '';
    return 'non';
  }

  // Ce que la source dit est-il bien à propos de cette personne ? Même nom, et
  // une date exacte, ou une année avec le même lieu. Un nom et une année seuls
  // ne suffisent pas : trop d'homonymes.
  function sure(p, x) {
    if (x.l) return true;
    return ['n', 'd'].some(function (e) {
      var ev = p[EV[e]] || {}, y = x[e] || [];
      return sameDate(ev.date, y[0]) === 'oui' && ((ev.date.length === 10 && y[0].length === 10) || samePlace(ev.lieu, y[1]));
    });
  }

  function fact(p, src, key, f, parents) {
    if (!key) return null;
    var linked = src === 'wt' && p.wikitree === key;
    if (!linked && (norm(p.nom) !== norm(f.nom) || !first(p.prenom) || first(p.prenom) !== first(f.prenom))) return null;
    if (!linked && /[HF]/.test(p.sexe || '') && /[HF]/.test(f.sexe || '') && p.sexe !== f.sexe) return null;
    function ev(e) { return e && (e.date || e.lieu) ? [e.date || '', (e.lieu || '').slice(0, 80)] : undefined; }
    var x = { s: src, k: key, n: ev(f.naissance), d: ev(f.deces) };
    if (linked) x.l = 1;
    var l = (parents || []).filter(function (q) { return q.nom && q.prenom && /[HF]/.test(q.sexe || ''); }).map(function (q) { return [q.prenom, q.nom, q.sexe]; });
    if (l.length) x.p = l;
    return sure(p, x) ? x : null;
  }

  // -> { ok: { champ: [sources] }, no: [{ k, champ, source, valeur }] }
  // kept : { 'd|1981-05-05': true } = valeurs que l'utilisateur a écartées.
  function compare(state, p, facts, kept) {
    var ok = {}, no = [], seen = {};
    (facts || []).forEach(function (x) { if (SRC[x.s] && sure(p, x)) (seen[x.s] = seen[x.s] || []).push(x); });
    var parents = Store.getParents(state, p.id);
    Object.keys(seen).forEach(function (s) {
      var bad = [], good = {}, own = ORIGIN[s].test(p.notes || '');
      seen[s].forEach(function (x) {
        ['n', 'd'].forEach(function (e) {
          var ev = p[EV[e]] || {}, y = x[e] || [], v = sameDate(ev.date, y[0]);
          if (v === 'oui') good[e] = true;
          if (v === 'non') bad.push({ k: x.k, f: e, s: s, v: y[0] });
          if (samePlace(ev.lieu, y[1])) good[e + 'l'] = true; // lieux : trop d'écritures possibles pour conclure à une erreur
        });
        (x.p || []).forEach(function (q) {
          var mine = parents.filter(function (m) { return m.sexe === q[2]; })[0];
          if (!mine) return;
          var a = norm(mine.nom) === norm(q[1]), b = first(mine.prenom) === first(q[0]);
          if (a && b) good[q[2]] = true;
          else if (!a && !b) bad.push({ k: x.k, f: q[2], s: s, v: q[0] + ' ' + q[1] });
        });
      });
      if (!own) Object.keys(good).forEach(function (f) { (ok[f] = ok[f] || []).push(s); });
      // Plusieurs homonymes crédibles dans une même source : pas de conclusion.
      if (seen[s].length > 1 && s !== 'oa') return;
      bad.forEach(function (b) { if (!good[b.f] && !(kept || {})[b.f + '|' + b.v] && !no.some(function (o) { return o.s === b.s && o.f === b.f; })) no.push(b); });
    });
    return { ok: ok, no: no };
  }

  // Fiabilité : 'doute' (désaccord ou date impossible), 'solide' (deux sources
  // indépendantes), 'confirmee' (une), 'nonverifiee'.
  function trust(state, p, facts, dateIssue, kept) {
    var c = compare(state, p, facts, kept), by = {};
    // Seules une date ou une parenté confirment ; un lieu seul ne suffit pas.
    Object.keys(c.ok).forEach(function (f) { if (!/l$/.test(f)) c.ok[f].forEach(function (s) { by[s] = true; }); });
    var n = Object.keys(by).length;
    return { level: dateIssue || c.no.length ? 'doute' : n >= 2 ? 'solide' : n ? 'confirmee' : 'nonverifiee', sources: Object.keys(by), ok: c.ok, no: c.no, issue: dateIssue || '' };
  }

  // Correction à proposer pour une fiche, ou null : { f, from, to, sources }.
  // f : 'n' ou 'd' (date donnée par une source), 'swap' (naissance et décès
  // inversés), 'mort' (née il y a trop longtemps pour être en vie).
  // codes : problèmes de dates relevés par Store.scanDates pour cette fiche.
  function fix(state, p, facts, codes, kept) {
    var c = compare(state, p, facts, kept), best = null, y = function (s) { return +(s || '').slice(0, 4); };
    kept = kept || {};
    ['n', 'd'].forEach(function (f) {
      var by = {};
      c.no.forEach(function (o) { if (o.f === f) (by[o.v] = by[o.v] || []).push(o.s); });
      Object.keys(by).forEach(function (v) {
        // Une source confirme la fiche : il en faut davantage pour proposer autre chose.
        if (by[v].length <= (c.ok[f] || []).length) return;
        var b = f === 'n' ? v : (p.naissance || {}).date, d = f === 'd' ? v : (p.deces || {}).date;
        if (y(b) && y(d) && y(d) < y(b)) return;
        if (!best || by[v].length > best.sources.length) best = { f: f, from: p[EV[f]].date, to: v, sources: by[v] };
      });
    });
    if (best) return best;
    var nb = (p.naissance || {}).date, nd = (p.deces || {}).date;
    if (codes.indexOf('deces-avant') !== -1 && y(nb) - y(nd) <= 105 && !kept['swap|' + nb + '/' + nd]) return { f: 'swap', from: nb + '/' + nd, to: nb + '/' + nd, sources: [] };
    if (codes.indexOf('trop-age') !== -1 && !kept['mort|' + nb]) return { f: 'mort', from: '', to: nb, sources: [] };
    return null;
  }
  function applyFix(p, x) {
    if (x.f === 'swap') { var n = p.naissance.date; p.naissance.date = p.deces.date; p.deces.date = n; p.decede = true; }
    else if (x.f === 'mort') p.decede = true;
    else { p[EV[x.f]].date = x.to; if (x.f === 'd') p.decede = true; }
  }

  global.GenCross = { fix: fix, applyFix: applyFix, SRC: SRC, LABEL: LABEL, fact: fact, compare: compare, trust: trust, sameDate: sameDate };
})(typeof window !== 'undefined' ? window : globalThis);
