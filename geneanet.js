/* geneanet.js — page d'ascendance Geneanet (logiciel GeneWeb) copiée-collée.
   Lit les vues numérotées : liste courte (« 2 - Jean DUPONT 1850-1910 »), liste
   détaillée (« 2 - Jean DUPONT, né le …, mort le … ») et tableau. Le numéro Sosa
   donne la parenté : 1 = personne de la page, 2n = père de n, 2n+1 = mère.
   Texte seulement, aucune requête vers Geneanet. Fonctions pures, sauf linkNames. */
(function (global) {
  'use strict';

  var Store = global.Store;
  var MONTHS = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
  var MAX_LINES = 20000, MAX_LINE = 1500;

  function plainWord(s) { return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function pad(n) { return ('0' + n).slice(-2); }

  // « le 3 mars 1850 », « en mars 1850 », « vers 1850 », « 03/03/1850 »…
  // -> { date, about, rest }. Une date incertaine garde sa précision dans `about`.
  function readDate(text) {
    var t = text.replace(/^[\s,–—-]+/, '');
    var q = /^(vers|environ|ca|peut-être|avant|après|entre)\s+/i.exec(t), qual = q ? q[1].toLowerCase() : '';
    var s = t.slice(q ? q[0].length : 0).replace(/^(?:le|en)\s+/i, ''), used = t.length - s.length, m, date = '';
    if (qual === 'entre' && (m = /^(.{0,30}?\d{4})\s+et\s+(.{0,30}?\d{4})/i.exec(s))) return { date: '', about: 'entre ' + m[1] + ' et ' + m[2], rest: t.slice(used + m[0].length) };
    if ((m = /^(?:(\d{1,2})(?:er)?\s+)?([a-zéûôà]+)\s+(\d{3,4})(?!\d)/i.exec(s)) && MONTHS[plainWord(m[2])]) {
      date = ('0000' + m[3]).slice(-4) + '-' + pad(MONTHS[plainWord(m[2])]) + (m[1] ? '-' + pad(m[1]) : '');
    } else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{3,4})(?!\d)/.exec(s)) && +m[2] >= 1 && +m[2] <= 12) {
      date = ('0000' + m[3]).slice(-4) + '-' + pad(m[2]) + '-' + pad(m[1]);
    } else if ((m = /^(?:\d{1,2}\/)?(\d{4})(?!\d)/.exec(s))) date = m[1];
    if (!m) return { date: '', about: '', rest: t };
    var about = qual ? (qual === 'ca' ? 'vers' : qual) + ' ' + m[0].trim() : '';
    if (qual === 'avant' || qual === 'après') date = '';
    return { date: date, about: about, rest: t.slice(used + m[0].length) };
  }

  // Événements repérés dans la suite d'une ligne détaillée.
  var EVENT = /(^|[\s,;(.])(née?|né\(e\)|baptisée?|baptisé\(e\)|morte?|mort\(e\)|décédée?|décédé\(e\)|inhumée?|inhumé\(e\)|incinérée?|incinéré\(e\)|mariée?|marié\(e\)|âgée?|à l['’]âge|parents?\s*:|⇒)(?=$|[\s,;.])/gi;
  function kind(w) {
    w = plainWord(w);
    return /^ne/.test(w) ? 'naissance' : /^(mort|deced)/.test(w) ? 'deces' : /^(inhum|inciner)/.test(w) ? 'apres' : 'autre';
  }
  function readEvents(text) {
    var ev = [], m;
    EVENT.lastIndex = 0;
    while ((m = EVENT.exec(text))) { ev.push({ k: kind(m[2]), w: m[2], at: m.index, from: m.index + m[0].length }); EVENT.lastIndex = m.index + m[0].length; }
    var out = { head: ev.length ? text.slice(0, ev[0].at) : text, dead: false, woman: null, naissance: null, deces: null, notes: [] };
    ev.forEach(function (e, i) {
      if (e.k === 'apres') out.dead = true;
      if (e.k !== 'naissance' && e.k !== 'deces') return;
      if (e.k === 'deces') out.dead = true;
      if (!/\(e\)/.test(e.w) && out.woman === null) out.woman = /ée$|te$/i.test(e.w);
      if (out[e.k]) return;
      var d = readDate(text.slice(e.from, i + 1 < ev.length ? ev[i + 1].at + 1 : text.length));
      // Date du calendrier révolutionnaire entre parenthèses, notes, ponctuation.
      var place = d.rest.replace(/^\s*\([^)]*\)/, '').replace(/^[\s,–—-]+/, '').replace(/[\s,;.(–—-]+$/, '');
      out[e.k] = { date: d.date, lieu: place.length <= 150 ? place : '' };
      if (d.about) out.notes.push((e.k === 'deces' ? 'Décès ' : 'Naissance ') + d.about);
    });
    return out;
  }

  // « Jean DUPONT 1850-1910 », « Jean DUPONT †1910 » : années en fin de texte.
  function shortDates(text) {
    var m = /^(.*?)[\s,(]+(?:(?:°|né(?:e)?\s)?\s*(ca\s+|\/)?(\d{4})\/?)?\s*([-–—]|†|\+)\s*(?:†\s*)?(ca\s+|\/)?(\d{4})?\/?\)?\s*$/.exec(text);
    if (!m || (!m[3] && !m[6] && m[4] !== '†')) {
      m = /^(.*?)[\s,(]+°\s*(ca\s+)?(\d{4})\)?\s*$/.exec(text);
      return m ? { name: m[1], b: m[3], d: '', ba: m[2], dead: false } : null;
    }
    return { name: m[1], b: m[3] || '', d: m[6] || '', ba: m[2], da: m[5], dead: !!m[6] || m[4] === '†' };
  }

  // Prénom et nom. Dans l'ordre : lien de la page, nom en capitales, sinon la
  // fin commune avec le père (`father`), sinon le dernier mot et ses particules.
  function splitName(name, links, father) {
    name = name.replace(/\s+/g, ' ').trim();
    var w = name.split(' '), i, known = links && links[Store.normalizeName(name)];
    function cut(k) { return { prenom: w.slice(0, k).join(' '), nom: w.slice(k).join(' ') }; }
    if (known) for (i = 0; i < w.length; i++) if (Store.normalizeName(w.slice(i).join(' ')) === Store.normalizeName(known)) return cut(i);
    for (i = w.length; i > 0 && /\p{Lu}/u.test(w[i - 1]) && w[i - 1] === w[i - 1].toUpperCase() && !/^\p{Lu}\.?$/u.test(w[i - 1]); i--);
    if (i < w.length) {
      while (i > 1 && /^(de|du|des|d'|d’|le|la|van|von|di|da|del|della)$/.test(w[i - 1])) i--;
      return cut(i);
    }
    if (w.length < 2) return { prenom: '', nom: name };
    if (father) {
      var f = father.split(' '), n = 0;
      while (n < w.length - 1 && n < f.length - 1 && Store.normalizeName(w[w.length - 1 - n]) === Store.normalizeName(f[f.length - 1 - n])) n++;
      if (n) return cut(w.length - n);
    }
    i = w.length - 1;
    while (i > 1 && /^(de|du|des|d'|d’|le|la|van|von|di|da|del|della)$/i.test(w[i - 1])) i--;
    return cut(i);
  }

  var SOSA = /^(\d{1,3}(?:[ .\u00a0\u202f'’]\d{3})+|\d+)(\s*(?:=>|⇒|[-–—.:)])\s*|[\t ]+(?=\p{Lu}))(.+)$/u;
  // Espaces réduits et longueur bornée : une ligne anormale ne doit pas figer l'appli.
  function clean(line) { return line.slice(0, 20000).replace(/[\u00a0\u202f]/g, ' ').replace(/ {2,}/g, ' ').replace(/(, ?){2,}/g, ', ').slice(0, MAX_LINE).replace(/^[\s•◦▪*·♂♀]+/, '').replace(/[ \r]+$/, ''); }

  // Colonnes d'un tableau, d'après sa ligne de titres.
  function columns(cells) {
    var c = {};
    cells.forEach(function (x, i) {
      var t = plainWord(x), lieu = /lieu/.test(t);
      if (/naissance|^ne\b/.test(t)) { if (lieu) c.bp = i; else if (c.b === undefined) c.b = i; }
      else if (/deces|^mort/.test(t)) { if (lieu) c.dp = i; else if (c.d === undefined) c.d = i; }
    });
    return c;
  }

  // Texte collé -> { root, entries: { sosa: { name, naissance, deces, … } }, same: { sosa: sosa }, ignored }.
  function parse(text, links) {
    var lines = String(text || '').split('\n').slice(0, MAX_LINES).map(clean).filter(Boolean);
    var entries = {}, same = {}, last = 0, current = null, cols = null, ignored = 0, title = '', style = '', section = 0;
    lines.forEach(function (line) {
      var t = /^(?:ascendants?|ascendance|anc[êe]tres|arbre ascendant) (?:de |d['’])(.+?)(?: jusqu.*)?$/i.exec(line);
      if (t && !title && line.length < 120) { title = t[1].trim(); return; }
      if (/\t/.test(line) && /naissance/i.test(line)) { cols = columns(line.split('\t')); current = null; return; }
      // `section` : -1 après un titre de génération, puis rang de cette génération.
      if (/^(?:\d+\S*\s+)?g[ée]n[ée]ration\b/i.test(line) && line.length < 60) { section = -1; current = null; return; }
      var m = SOSA.exec(line), sosa = m ? +m[1].replace(/\D/g, '') : 0;
      // Un vrai numéro croît, et son enfant est déjà connu : écarte années,
      // jours du mois et rangs d'une fratrie.
      // Même présentation que le premier, et bonne génération : sinon « 2. Luce »,
      // deuxième enfant d'un couple, passerait pour l'ancêtre n° 2.
      var child = Math.floor(sosa / 2), rank = sosa ? Math.floor(Math.log2(sosa)) : -1;
      var alias = m && /(?:=>|⇒)/.test(m[2]) && /^(\d[\d .]*)/.exec(m[3]), look = m ? m[2].trim() || ' ' : '';
      if ((alias || !style || look === style) && (section <= 0 || section === rank + 1) &&
          (sosa === 1 && !last || sosa > last && (entries[child] || sosa <= 3 && title))) {
        last = sosa;
        if (section) section = rank + 1;
        if (!alias && !style) style = look;
        if (alias) { same[sosa] = +alias[1].replace(/\D/g, ''); current = null; return; }
        if (/^\?|^x x\b/i.test(m[3])) { ignored++; current = null; return; }
        current = entries[sosa] = { text: m[3] };
        return;
      }
      if (m && sosa > last && !/\d{4}/.test(m[1])) ignored++;
      // Suite de la même personne : seulement une ligne d'événement, avant l'union.
      if (current && current.text.length < MAX_LINE && /^(né|décéd|mort|baptis|inhum|incin)/i.test(line)) current.text += ', ' + line;
      else current = null;
    });
    if (!entries[1] && title) entries[1] = { text: title };

    Object.keys(entries).forEach(function (s) {
      var e = entries[s], cells = e.text.split('\t'), x;
      if (cells.length > 1) {
        x = { head: cells[0], dead: false, woman: null, notes: [] };
        if (cols) {
          // `cells` commence après la colonne du numéro.
          var get = function (k) { return cols[k] === undefined ? '' : (cells[cols[k] - 1] || '').trim(); }, b = readDate(get('b')), d = readDate(get('d'));
          x.naissance = { date: b.date, lieu: get('bp') }; x.deces = { date: d.date, lieu: get('dp') };
          x.dead = !!(get('d') || get('dp'));
          if (b.about) x.notes.push('Naissance ' + b.about);
          if (d.about) x.notes.push('Décès ' + d.about);
        }
      } else x = readEvents(e.text);
      var sh = shortDates(x.head);
      if (sh) {
        x.head = sh.name;
        if (!x.naissance && sh.b) { x.naissance = { date: sh.b, lieu: '' }; if (sh.ba) x.notes.push('Naissance vers ' + sh.b); }
        if (!x.deces && sh.d) { x.deces = { date: sh.d, lieu: '' }; if (sh.da) x.notes.push('Décès vers ' + sh.d); }
        x.dead = x.dead || sh.dead;
      }
      x.name = x.head.split(',')[0].replace(/\([^)]*\)|[↑→]/g, '').replace(/\s+/g, ' ').trim();
      entries[s] = x;
    });
    return { root: entries[1] ? fields(entries, 1, links) : null, entries: entries, same: same, ignored: ignored, links: links || null };
  }

  function fields(entries, s, links) {
    var e = entries[s], father = entries[2 * s], nm = splitName(e.name, links, father && father.name);
    return { prenom: nm.prenom, nom: nm.nom, sexe: s > 1 ? (s % 2 ? 'F' : 'H') : e.woman === null ? '?' : e.woman ? 'F' : 'H',
      naissance: e.naissance || { date: '', lieu: '' }, deces: e.deces || { date: '', lieu: '' }, decede: e.dead, notes: e.notes.join('. ') };
  }

  // -> branche au format de branch.js. `startYear` : naissance connue dans l'arbre.
  function toBranch(parsed, startYear) {
    var now = new Date().getFullYear(), latest = {}, E = parsed.entries;
    function year(x) { var m = x && /^(\d{4})/.exec(x.date); return m ? +m[1] : 0; }
    function at(s) { var t = parsed.same[s] || s; return E[t] ? 's' + t : 0; }
    var people = Object.keys(E).map(Number).sort(function (a, b) { return a - b; }).map(function (s) {
      var f = fields(E, s, parsed.links), up = latest[Math.floor(s / 2)];
      // Naissance au plus tard : un parent a au moins 13 ans de plus que l'enfant.
      var l = year(f.naissance) || Math.min(year(f.deces) || Infinity, s === 1 ? startYear || Infinity : up === undefined ? Infinity : up - 13);
      latest[s] = l;
      if (l <= now - 100) f.decede = true;
      return { i: 's' + s, n: 'geneanet-' + s, fa: at(2 * s), mo: at(2 * s + 1), f: f };
    });
    return { key: 'geneanet-1', src: 'geneanet', people: people };
  }

  // Liens du presse-papiers : nom affiché -> nom de famille (paramètre « n »).
  function linkNames(html) {
    var out = {};
    if (!html || typeof DOMParser === 'undefined') return out;
    Array.prototype.forEach.call(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('a[href]'), function (a) {
      var m = /[?&;]n=([^&;#]+)/.exec(a.getAttribute('href')), key = Store.normalizeName(a.textContent);
      if (!m || !key) return;
      try { out[key] = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) {}
    });
    return out;
  }

  global.GenGeneanet = { parse: parse, toBranch: toBranch, linkNames: linkNames, readDate: readDate, splitName: splitName };
})(typeof window !== 'undefined' ? window : globalThis);
