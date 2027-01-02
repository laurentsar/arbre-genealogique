/* FanChart — arbre d'ascendants « en éventail », fait pour être imprimé.
   Le dessin est une page entière (A4 ou A3 paysage) graduée en MILLIMÈTRES :
   les tailles de texte ci-dessous sont donc celles du papier. L'éventail est
   ouvert à 224° pour remplir la feuille. Près du centre, le texte suit l'arc ;
   à partir de la 4e génération, il suit le rayon. Au-delà du nombre de
   générations lisible sur la feuille, l'appli prévient (voir maxGenerations). Couleurs dans le SVG lui-même : l'écran, le
   papier et le fichier exporté sont identiques, quel que soit le thème. */
(function (global) {
  'use strict';

  var PAPERS = { A4: { w: 297, h: 210 }, A3: { w: 420, h: 297 }, A2: { w: 594, h: 420 }, A1: { w: 841, h: 594 }, A0: { w: 1189, h: 841 } };
  var DEFAULT_GEN = 6, TOP_GEN = 10; // TOP_GEN : dernière taille étudiée, pas une limite
  var MARGIN = 8;
  var TILT = 22;            // ouverture sous l'horizontale, de chaque côté (degrés)
  var SPAN = 180 + 2 * TILT;
  var ARC_RINGS = 3;        // générations dont le texte suit l'arc
  var MIN_FONT = 2.3;       // mm, environ 6,5 points : plancher lisible imprimé
  var GOOD_FONT = 2.6;      // mm, environ 7,5 points : taille visée
  var TIGHT_FONT = 1.95;    // mm : accepté seulement pour éviter de couper un nom
  var LINE = 1.16;
  var FONT = 'Arial, Helvetica, sans-serif';
  var INK = '#1c1c1c', RULE = '#8c8c8c';
  // Une teinte par grand-parent, reprise sur toute sa branche.
  var TINTS = [['#cfe2f0', '#e3eef7'], ['#d3e8d3', '#e6f2e6'], ['#fae2bd', '#fceed8'], ['#f4d0d8', '#f9e4e9']];
  var PARENT_TINTS = ['#c3d9ea', '#f0cbd3'];

  function svgEl(tag, attrs, text) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function n2(x) { return Math.round(x * 100) / 100; }

  // Profondeur réelle d'ascendants connus depuis rootId — protection
  // anti-cycle PAR CHEMIN (et non globale), pour ne pas sous-compter une
  // branche qui recroise un ancêtre commun (mariage entre cousins).
  function ancestorDepth(state, rootId) {
    var maxSeen = 0;
    function rec(id, depth, path) {
      if (!id || !state.persons[id] || path[id]) return;
      maxSeen = Math.max(maxSeen, depth);
      path[id] = true;
      (state.persons[id].parentIds || []).forEach(function (pid) { rec(pid, depth + 1, path); });
      delete path[id];
    }
    rec(rootId, 0, {});
    return maxSeen;
  }

  // Géométrie (mm) pour G générations : centre, rayon, et pour chaque anneau
  // { inner, outer, n, angle (degrés), arc (texte le long de l'arc ?) }.
  function plan(G, paperName) {
    var paper = PAPERS[paperName] || PAPERS.A4;
    var R = Math.min(paper.w / 2 - MARGIN, (paper.h - 2 * MARGIN) / (1 + Math.sin(TILT * Math.PI / 180)));
    var rootR = R * 0.1, arcs = Math.min(ARC_RINGS, G), radials = G - arcs;
    var unit = (R - rootR) / (arcs + radials * 2.1), rings = [], r = rootR;
    // Anneaux du centre jamais écrasés par un grand nombre de générations.
    var arcT = radials > 3 ? R * 0.072 : unit, weight = 0;
    // Plus les cases sont étroites, moins elles ont de lignes : on les allonge.
    function w(g) { return g <= 5 ? 1 : g === 6 ? 1.12 : 1.3; }
    for (var k = ARC_RINGS + 1; k <= G; k++) weight += w(k);
    var radT = radials ? (R - rootR - arcs * arcT) / weight : 0;
    for (var g = 1; g <= G; g++) {
      var t = g <= ARC_RINGS ? arcT : radT * w(g), n = Math.pow(2, g);
      rings.push({ inner: r, outer: r + t, n: n, angle: SPAN / n, arc: g <= ARC_RINGS });
      r += t;
    }
    return { paper: paper, cx: paper.w / 2, cy: MARGIN + R, R: R, rootR: rootR, rings: rings };
  }

  // Hauteur disponible pour le texte d'une case (mm), au plus serré.
  function slotHeight(ring) {
    return ring.arc ? ring.outer - ring.inner - 2 : (ring.inner + 1) * ring.angle * Math.PI / 180 - 0.4;
  }

  // Plus grand nombre de générations encore lisible sur ce papier.
  function maxGenerations(paperName) {
    var G = 3;
    while (G < TOP_GEN && slotHeight(plan(G + 1, paperName).rings[G]) >= MIN_FONT) G++;
    return G;
  }
  // 6 générations par défaut, très lisibles dès l'A4. On peut en demander autant
  // que l'arbre en contient : le texte du bord rétrécit alors avec la feuille.
  function pickGenerationCount(realDepth) { return Math.max(1, Math.min(realDepth, DEFAULT_GEN)); }
  // Plus petite feuille où G générations restent lisibles ('' si aucune).
  function paperFor(G) {
    return Object.keys(PAPERS).filter(function (k) { return maxGenerations(k) >= G; })[0] || '';
  }

  // [père, mère] : chaque lignée garde son côté, même si un seul parent est
  // connu (parentIds suit l'ordre de saisie, pas le sexe).
  function parentSlots(state, p) {
    var l = (p.parentIds || []).map(function (id) { return state.persons[id]; }).filter(Boolean).slice(0, 2), out = [null, null], rest = [];
    l.forEach(function (x) {
      var i = x.sexe === 'H' ? 0 : x.sexe === 'F' ? 1 : -1;
      if (i >= 0 && !out[i]) out[i] = x; else rest.push(x);
    });
    rest.forEach(function (x) { out[out[0] ? 1 : 0] = x; });
    return out;
  }

  function years(p) {
    var b = p.naissance && p.naissance.date ? p.naissance.date.slice(0, 4) : '';
    var d = p.deces && p.deces.date ? p.deces.date.slice(0, 4) : '';
    if (b && d) return b + ' – ' + d;
    return b ? '° ' + b : d ? '† ' + d : '';
  }

  // Largeur d'un texte pour une police de 1 mm.
  var ctx = null;
  function measure(text, bold) {
    if (ctx === null) {
      try { ctx = document.createElement('canvas').getContext('2d') || false; } catch (e) { ctx = false; }
    }
    if (!ctx) return text.length * (bold ? 0.62 : 0.56);
    ctx.font = (bold ? 'bold ' : '') + '100px ' + FONT;
    return ctx.measureText(text).width / 100;
  }

  // Choisit la présentation (lignes, taille) d'une personne dans une case de
  // `w` × `h` mm : la plus complète qui atteint GOOD_FONT, sinon MIN_FONT (avec,
  // au besoin, l'initiale du prénom), sinon la plus lisible.
  // Une ligne = { t: texte, b: gras }.
  function fit(p, w, h, maxFont) {
    var pre = (p.prenom || '').trim(), nom = (p.nom || '').trim().toUpperCase(), y = years(p);
    var given = pre.split(/[\s,]+/).filter(Boolean), two = given.slice(0, 2).join(' '), one = given[0] || '';
    function L(t, b) { return t ? { t: t, b: !!b } : null; }
    var both = function (x) { return (x + ' ' + nom).trim() || '?'; };
    var options = [[L(pre), L(nom, 1), L(y)], [L(two), L(nom, 1), L(y)], [L(one), L(nom, 1), L(y)], [L(both(two), 1), L(y)], [L(both(one), 1), L(y)], [L((both(one) + (y ? '  ' + y : '')), 1)], [L(both(one), 1)]];
    var full = options.length, ini = one.split('-').map(function (x) { return x.charAt(0); }).join('-');
    if (ini && nom) options.push([L(ini + '. ' + nom, 1), L(y)], [L(ini + '. ' + nom, 1)]);
    var best = null, enough = null;
    for (var i = 0; i < options.length; i++) {
      var lines = options[i].filter(Boolean);
      if (!lines.length) lines = [{ t: '?', b: true }];
      var wide = Math.max.apply(null, lines.map(function (l) { return measure(l.t, l.b); }));
      var f = Math.min(maxFont, w / wide, h / (lines.length * LINE));
      if (!best || f > best.size + 0.01) best = { size: f, lines: lines };
      if (f >= MIN_FONT && !enough) enough = { size: f, lines: lines };
      if (i < full && f >= GOOD_FONT) return { size: f, lines: lines };
    }
    if (enough) return enough;
    if (best.size >= TIGHT_FONT) return best;
    // Case trop basse pour la taille plancher : au plus grand qui y tienne.
    var floor = Math.min(MIN_FONT, h / LINE);
    if (best.size < floor - 1e-9) {
      // Nom très long : taille plancher, texte raccourci.
      best = { size: floor, lines: best.lines.slice(0, Math.max(1, Math.floor(h / (floor * LINE) + 1e-6))) };
      // Des années coupées ne veulent rien dire : plutôt les retirer.
      best.lines = best.lines.filter(function (l) { return l.t !== y || measure(y) * floor <= w; }).map(function (l) {
        var t = l.t;
        while (t.length > 2 && measure(t + '…', l.b) * floor > w) t = t.slice(0, -1);
        return { t: t === l.t ? t : t.trim() + '…', b: l.b };
      });
    }
    return best;
  }

  function polar(P, r, deg) {
    var a = deg * Math.PI / 180;
    return { x: n2(P.cx + r * Math.cos(a)), y: n2(P.cy - r * Math.sin(a)) };
  }
  function sector(P, r1, r2, a1, a2) {
    var p1 = polar(P, r2, a1), p2 = polar(P, r2, a2), p3 = polar(P, r1, a2), p4 = polar(P, r1, a1), big = a1 - a2 > 180 ? 1 : 0;
    return 'M' + p1.x + ',' + p1.y + 'A' + n2(r2) + ',' + n2(r2) + ' 0 ' + big + ' 1 ' + p2.x + ',' + p2.y +
      'L' + p3.x + ',' + p3.y + 'A' + n2(r1) + ',' + n2(r1) + ' 0 ' + big + ' 0 ' + p4.x + ',' + p4.y + 'Z';
  }

  function render(svg, state, rootId, opts) {
    opts = opts || {};
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    var root = state.persons[rootId], paper = PAPERS[opts.paper] ? opts.paper : 'A4';
    if (!root) return { generations: 0, realDepth: 0, known: 0 };
    var realDepth = ancestorDepth(state, rootId), max = maxGenerations(paper);
    var G = opts.generations ? Math.max(1, Math.min(opts.generations, realDepth)) : pickGenerationCount(realDepth);
    var people = [{ id: rootId, gen: 0 }], P = plan(G, paper), known = 0, cut = 0, defs = svgEl('defs');
    svg.setAttribute('viewBox', '0 0 ' + P.paper.w + ' ' + P.paper.h);
    svg.setAttribute('font-family', FONT);
    svg.appendChild(svgEl('rect', { width: P.paper.w, height: P.paper.h, fill: '#fff' }));
    svg.appendChild(defs);

    function drawLines(box, place) {
      var mid = (box.lines.length - 1) / 2;
      box.lines.forEach(function (l, i) { place(l, (mid - i) * box.size * LINE - box.size * 0.35); });
    }
    // Seules les cases dont l'enfant est connu sont parcourues : le nombre de
    // cases double à chaque génération, pas le travail.
    var slots = [{ i: 0, p: root }];
    P.rings.forEach(function (ring, k) {
      var g = k + 1, next = [];
      var cells = [];
      slots.forEach(function (s) {
        parentSlots(state, s.p).forEach(function (x, side) { cells.push({ i: s.i * 2 + side, p: x }); });
      });
      for (var c0 = 0; c0 < cells.length; c0++) {
        var i = cells[c0].i, person = cells[c0].p;
        if (person) next.push(cells[c0]);
        var a1 = 180 + TILT - i * ring.angle, a2 = a1 - ring.angle, am = (a1 + a2) / 2;
        var tint = g === 1 ? PARENT_TINTS[i] : TINTS[Math.floor(i / Math.pow(2, g - 2))][g % 2];
        svg.appendChild(svgEl('path', { d: sector(P, ring.inner, ring.outer, a1, a2), fill: person ? tint : '#fff', stroke: person ? RULE : '#b5b5b5',
          'stroke-width': 0.2, 'stroke-dasharray': person ? 'none' : '1 1' }));
        if (!person) continue;
        known++;
        people.push({ id: person.id, gen: g });
        var depth = ring.outer - ring.inner, rad = ring.angle * Math.PI / 180;
        if (ring.arc) {
          var box = fit(person, (ring.inner + depth * 0.3) * rad - 3, depth - 2, 4.4);
          drawLines(box, function (l, up) {
            var r = (ring.inner + ring.outer) / 2 + up, id = 'fan' + g + '-' + i + '-' + defs.childNodes.length, s = polar(P, r, a1), e = polar(P, r, a2);
            defs.appendChild(svgEl('path', { id: id, d: 'M' + s.x + ',' + s.y + 'A' + n2(r) + ',' + n2(r) + ' 0 0 1 ' + e.x + ',' + e.y }));
            var t = svgEl('text', { 'font-size': n2(box.size), 'font-weight': l.b ? 'bold' : 'normal', fill: INK, 'text-anchor': 'middle' });
            t.appendChild(svgEl('textPath', { href: '#' + id, startOffset: '50%' }, l.t));
            svg.appendChild(t);
          });
        } else {
          // Le long du rayon, toujours tête en haut.
          var c = polar(P, (ring.inner + ring.outer) / 2, am), turn = am <= 90 ? -am : 180 - am;
          var b2 = fit(person, depth - 1.8, slotHeight(ring), g <= 5 ? 3.5 : 2.9);
          var grp = svgEl('g', { transform: 'translate(' + c.x + ' ' + c.y + ') rotate(' + n2(turn) + ')', 'font-size': n2(b2.size), fill: INK, 'text-anchor': 'middle' });
          drawLines(b2, function (l, up) { grp.appendChild(svgEl('text', { y: n2(-up), 'font-weight': l.b ? 'bold' : 'normal' }, l.t)); });
          svg.appendChild(grp);
        }
        // Lignée connue au-delà du bord : petit repère rouge.
        if (g === G && (person.parentIds || []).some(function (id) { return state.persons[id]; })) {
          var m = polar(P, ring.outer + 1, am);
          svg.appendChild(svgEl('circle', { cx: m.x, cy: m.y, r: 0.7, fill: '#b3261e' }));
          cut++;
        }
      }
      slots = next;
    });

    svg.appendChild(svgEl('circle', { cx: P.cx, cy: P.cy, r: n2(P.rootR), fill: '#f3dcae', stroke: '#7a5322', 'stroke-width': 0.4 }));
    drawLines(fit(root, P.rootR * 1.7, P.rootR * 1.25, 4.2), function (l, up) {
      svg.appendChild(svgEl('text', { x: P.cx, y: n2(P.cy - up), 'font-size': n2(fit(root, P.rootR * 1.7, P.rootR * 1.25, 4.2).size), 'font-weight': l.b ? 'bold' : 'normal', fill: INK, 'text-anchor': 'middle' }, l.t));
    });
    var name = Store.fullName(root), ty = P.cy + P.rootR + P.R * 0.13, tw = P.R * 0.9;
    svg.appendChild(svgEl('text', { x: P.cx, y: n2(ty), 'font-size': n2(Math.min(P.R * 0.05, tw / measure('Ascendance de ' + name, true))), 'font-weight': 'bold', fill: INK, 'text-anchor': 'middle' }, 'Ascendance de ' + name));
    svg.appendChild(svgEl('text', { x: P.cx, y: n2(ty + P.R * 0.045), 'font-size': n2(P.R * 0.024), fill: '#555', 'text-anchor': 'middle' },
      G + (G > 1 ? ' générations · ' : ' génération · ') + known + (known > 1 ? ' ancêtres' : ' ancêtre')));
    if (cut) {
      svg.appendChild(svgEl('text', { x: P.cx, y: n2(ty + P.R * 0.08), 'font-size': n2(P.R * 0.02), fill: '#b3261e', 'text-anchor': 'middle' }, '● la lignée continue au-delà de la feuille'));
    }
    return { generations: G, realDepth: realDepth, max: Math.max(1, realDepth), readable: G <= Math.max(max, ARC_RINGS), better: paperFor(G), known: known, cut: cut, people: people };
  }

  // Frères et sœurs des personnes de la feuille, pour la liste imprimée à la
  // suite : [{ person, gen, sibs: [{ person, half, years }] }], chacun une seule fois.
  function siblingList(state, people) {
    var seen = {};
    return people.map(function (x) {
      if (seen[x.id]) return null;
      seen[x.id] = true;
      var sibs = Store.siblingsByAge(state, x.id).map(function (s) { return { person: s, half: Store.isHalfSibling(state, x.id, s.id), years: years(s) }; });
      return sibs.length ? { person: state.persons[x.id], gen: x.gen, years: years(state.persons[x.id]), sibs: sibs } : null;
    }).filter(Boolean);
  }

  global.FanChart = { render: render, siblingList: siblingList, ancestorDepth: ancestorDepth, pickGenerationCount: pickGenerationCount,
    maxGenerations: maxGenerations, paperFor: paperFor, plan: plan, slotHeight: slotHeight, fit: fit, parentSlots: parentSlots, PAPERS: PAPERS, MIN_FONT: MIN_FONT };
})(window);
