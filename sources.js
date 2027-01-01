/* sources.js — sources ouvertes complémentaires, sans clé :
   - Open Archives (openarchieven.nl) : actes d'état civil et paroissiaux des
     Pays-Bas et de Belgique, avec les parents quand l'acte les nomme ;
   - Wikidata : personnes connues du monde entier, avec parents et portrait.
   Chaque recherche renvoie des « candidats » { key, url, f, parents, photo }
   où `f` a la même forme que InseeDeces.toFields. Le tri (même personne ou
   non) est fait par autofill.js, avec les mêmes règles pour toutes les sources. */
(function (global) {
  'use strict';

  var TIMEOUT = 20000;

  function nativeHttp() {
    var Cap = typeof window !== 'undefined' ? window.Capacitor : undefined;
    return Cap && Cap.isNativePlatform && Cap.isNativePlatform() && Cap.Plugins && Cap.Plugins.CapacitorHttp;
  }
  function timeout() {
    return new Promise(function (resolve, reject) { setTimeout(function () { reject(new Error('délai dépassé')); }, TIMEOUT); });
  }
  function query(params) {
    return Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
  }
  function getJson(url, params) {
    var full = url + '?' + query(params), http = nativeHttp();
    var p = http
      ? http.get({ url: full, connectTimeout: 8000, readTimeout: 12000 }).then(function (r) {
        if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
        return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      })
      : fetch(full, { credentials: 'omit' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    return Promise.race([p, timeout()]);
  }

  function list(x) { return Array.isArray(x) ? x : x ? [x] : []; }
  function pad(n) { return ('0' + n).slice(-2); }
  function isoDate(y, m, d) {
    y = parseInt(y, 10); m = parseInt(m, 10); d = parseInt(d, 10);
    if (!(y > 1000 && y < 2200)) return '';
    return y + (m >= 1 && m <= 12 ? '-' + pad(m) + (d >= 1 && d <= 31 ? '-' + pad(d) : '') : '');
  }

  // --- Open Archives -----------------------------------------------------------

  var OA = 'https://api.openarchieven.nl/1.1/records/';
  // Libellés néerlandais : stables, quelle que soit la langue demandée.
  var MAIN = { Kind: 1, Dopeling: 1, Overledene: 1 };
  var BIRTH = /^(Geboorte|Doop)$/, DEATH = /^(Overlijden|Begraven)$/;

  function oaName(p) {
    var n = (p && p.PersonName) || {};
    return { prenom: n.PersonNameFirstName || '', nom: [n.PersonNamePrefixLastName, n.PersonNameLastName].filter(Boolean).join(' ') };
  }
  function oaDate(d) { return d ? isoDate(d.Year, d.Month, d.Day) : ''; }

  // Acte complet -> candidat (ou null si la personne principale est introuvable).
  function oaFields(rec) {
    var persons = {}, ev = list(rec.Event)[0] || {}, main = null, parents = [];
    list(rec.Person).forEach(function (p) { persons[p['@pid']] = p; });
    list(rec.RelationEP).forEach(function (r) {
      var p = persons[r.PersonKeyRef];
      if (!p) return;
      if (MAIN[r.RelationType] && !main) main = p;
      if (r.RelationType === 'Vader' || r.RelationType === 'Moeder') {
        var n = oaName(p);
        if (n.prenom && n.nom) parents.push({ prenom: n.prenom, nom: n.nom, sexe: r.RelationType === 'Vader' ? 'H' : 'F',
          naissance: { date: '', lieu: '' }, deces: { date: '', lieu: '' }, decede: true, notes: '' });
      }
    });
    if (!main) return null;
    var name = oaName(main), date = oaDate(ev.EventDate), place = ((ev.EventPlace && ev.EventPlace.Place) || '').split(' / ')[0];
    var b = { date: oaDate(main.BirthDate), lieu: (main.BirthPlace && main.BirthPlace.Place) || '' }, d = { date: '', lieu: '' };
    // Un acte de baptême ou d'inhumation ne donne pas le jour exact : année seule.
    if (ev.EventType === 'Geboorte') { b.date = b.date || date; b.lieu = b.lieu || place; }
    else if (ev.EventType === 'Doop') { b.date = b.date || date.slice(0, 4); b.lieu = b.lieu || place; }
    else if (ev.EventType === 'Overlijden') d = { date: date, lieu: place };
    else if (ev.EventType === 'Begraven') d = { date: date.slice(0, 4), lieu: place };
    var inst = rec.Source && rec.Source.SourceReference && rec.Source.SourceReference.InstitutionName;
    return { f: { prenom: name.prenom, nom: name.nom, sexe: main.Gender === 'Man' ? 'H' : main.Gender === 'Vrouw' ? 'F' : '?',
      // Un acte de naissance ne dit pas que la personne est décédée.
      naissance: b, deces: d, decede: DEATH.test(ev.EventType || ''), notes: 'Source : Open Archives' + (inst ? ' (' + inst + ')' : '') }, parents: parents };
  }

  function searchOpenArchives(p, birthYear, deathYear) {
    var name = (p.prenom.split(/\s+/)[0] + ' ' + p.nom).trim();
    var norm = global.Store.normalizeName;
    var years = [birthYear, deathYear].filter(Boolean);
    var docs = {};
    return years.reduce(function (chain, y) {
      return chain.then(function () {
        return getJson(OA + 'search.json', { name: name + ' ' + y, lang: 'fr', number_show: 30 }).then(function (r) {
          list(r && r.response && r.response.docs).forEach(function (d) {
            var ok = (y === birthYear ? BIRTH : DEATH).test(d._eventtype) && MAIN[d._relationtype] &&
              d.eventdate && +d.eventdate.year === +y &&
              norm(d.personname).split(' ')[0] === norm(p.prenom).split(' ')[0] &&
              (' ' + norm(d.personname)).slice(-norm(p.nom).length - 1) === ' ' + norm(p.nom);
            if (ok && d.archive_code && d.identifier) docs[d.archive_code + ':' + d.identifier] = d;
          });
        });
      });
    }, Promise.resolve()).then(function () {
      var keys = Object.keys(docs), out = [];
      if (keys.length > 4) return out; // trop d'homonymes : rien de fiable à en tirer
      return keys.reduce(function (chain, k) {
        return chain.then(function () {
          return getJson(OA + 'show.json', { archive: docs[k].archive_code, identifier: docs[k].identifier, lang: 'fr' });
        }).then(function (rec) {
          var c = oaFields(rec);
          if (c) { c.key = 'oa:' + k; c.url = 'https://www.openarchieven.nl/' + k + '/fr'; out.push(c); }
        });
      }, Promise.resolve()).then(function () { return out; });
    });
  }

  // --- Wikidata ----------------------------------------------------------------

  var WD = 'https://www.wikidata.org/w/api.php';
  function wd(params) { params.format = 'json'; params.origin = '*'; return getJson(WD, params); }
  function claim(e, prop) {
    var l = list(e && e.claims && e.claims[prop]).filter(function (c) { return c.rank !== 'deprecated'; });
    var c = l.filter(function (x) { return x.rank === 'preferred'; })[0] || l[0];
    return c && c.mainsnak && c.mainsnak.datavalue ? c.mainsnak.datavalue.value : null;
  }
  function wdDate(v) {
    var m = v && v.time && /^\+(\d{4})-(\d\d)-(\d\d)/.exec(v.time);
    if (!m || v.precision < 9) return ''; // décennie ou siècle : trop vague
    return isoDate(m[1], v.precision >= 10 ? m[2] : 0, v.precision >= 11 ? m[3] : 0);
  }
  function label(e) { return (e && e.labels && ((e.labels.fr || e.labels.mul || e.labels.en) || {}).value) || ''; }
  function wdFields(e, get) {
    function place(prop) { var v = claim(e, prop); return v && v.id ? label(get[v.id]) : ''; }
    var g = claim(e, 'P21'), full = label(e).split(' '), dd = wdDate(claim(e, 'P570'));
    return { prenom: full[0] || '', nom: full.slice(1).join(' '), sexe: g && g.id === 'Q6581097' ? 'H' : g && g.id === 'Q6581072' ? 'F' : '?',
      naissance: { date: wdDate(claim(e, 'P569')), lieu: place('P19') }, deces: { date: dd, lieu: place('P20') },
      decede: !!claim(e, 'P570'), notes: 'Source : Wikidata — https://www.wikidata.org/wiki/' + e.id };
  }
  function entities(ids, props) {
    ids = ids.filter(function (x, i) { return /^Q\d+$/.test(x) && ids.indexOf(x) === i; }).slice(0, 50);
    if (!ids.length) return Promise.resolve({});
    return wd({ action: 'wbgetentities', ids: ids.join('|'), props: props, languages: 'fr|mul|en' }).then(function (r) { return r.entities || {}; });
  }
  function refs(e, props) { return props.map(function (p) { var v = claim(e, p); return v && v.id; }).filter(Boolean); }

  function searchWikidata(p, birthYear, deathYear, est) {
    var norm = global.Store.normalizeName;
    return wd({ action: 'query', list: 'search', srsearch: p.prenom + ' ' + p.nom + ' haswbstatement:P31=Q5', srlimit: 8 }).then(function (r) {
      return entities(list(r.query && r.query.search).map(function (x) { return x.title; }), 'claims|labels');
    }).then(function (es) {
      var good = Object.keys(es).map(function (k) { return es[k]; }).filter(function (e) {
        var n = norm(label(e)).split(' '), b = wdDate(claim(e, 'P569')).slice(0, 4), d = wdDate(claim(e, 'P570')).slice(0, 4);
        return n[0] === norm(p.prenom).split(' ')[0] && (' ' + n.join(' ')).slice(-norm(p.nom).length - 1) === ' ' + norm(p.nom) &&
          ((birthYear && b === String(birthYear)) || (deathYear && d === String(deathYear)) ||
            (!birthYear && !deathYear && est && +b >= est.from && +b <= est.to));
      }).slice(0, 4); // 4 = trop d'homonymes, écarté par autofill.js
      if (!good.length) return [];
      var ids = [];
      good.forEach(function (e) { ids = ids.concat(refs(e, ['P22', 'P25', 'P19', 'P20'])); });
      return entities(ids, 'claims|labels').then(function (near) {
        var more = [];
        good.forEach(function (e) { refs(e, ['P22', 'P25']).forEach(function (id) { more = more.concat(refs(near[id], ['P19', 'P20'])); }); });
        return entities(more, 'labels').then(function (x) { Object.keys(x).forEach(function (k) { if (!near[k]) near[k] = x[k]; }); return near; });
      }).then(function (near) {
        return good.map(function (e) {
          var f = wdFields(e, near), pic = claim(e, 'P18');
          f.prenom = p.prenom; f.nom = p.nom; // nom déjà vérifié ci-dessus ; le découpage d'un nom complet est incertain
          return { key: 'wd:' + e.id, url: 'https://www.wikidata.org/wiki/' + e.id, f: f, file: typeof pic === 'string' ? pic : '',
            parents: refs(e, ['P22', 'P25']).map(function (id) { return near[id] && label(near[id]) ? wdFields(near[id], near) : null; }).filter(Boolean) };
        });
      });
    });
  }

  // Portrait Wikimedia Commons (500 px de large) -> Blob.
  function getCommonsPhoto(file) {
    return getJson('https://commons.wikimedia.org/w/api.php', { action: 'query', titles: 'File:' + file, prop: 'imageinfo', iiprop: 'url',
      iiurlwidth: 500, format: 'json', origin: '*' }).then(function (r) {
      var pages = (r.query && r.query.pages) || {}, info = list((pages[Object.keys(pages)[0]] || {}).imageinfo)[0] || {};
      var url = info.thumburl || info.url || '';
      if (!/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(url)) throw new Error('Photo introuvable');
      return getImage(url);
    });
  }
  function getImage(url) {
    var http = nativeHttp();
    if (!http) return fetch(url, { credentials: 'omit' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); });
    return http.get({ url: url, responseType: 'blob', connectTimeout: 8000, readTimeout: 12000 }).then(function (r) {
      if (r.status !== 200 || typeof r.data !== 'string') throw new Error('Photo HTTP ' + r.status);
      var bin = atob(r.data.replace(/\s/g, '')), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes]);
    });
  }

  // --- Sites sans accès automatique : recherche déjà remplie, dans le navigateur ---

  function links(p) {
    var e = encodeURIComponent, by = (p.naissance && p.naissance.date || '').slice(0, 4), dy = (p.deces && p.deces.date || '').slice(0, 4);
    var full = (p.prenom + ' ' + p.nom).trim();
    return [
      { id: 'familysearch', label: '🌍 FamilySearch (monde)', url: 'https://www.familysearch.org/search/record/results?q.givenName=' + e(p.prenom) + '&q.surname=' + e(p.nom) +
        (by ? '&q.birthLikeDate.from=' + by + '&q.birthLikeDate.to=' + by : '') + (dy ? '&q.deathLikeDate.from=' + dy + '&q.deathLikeDate.to=' + dy : '') },
      { id: 'findagrave', label: '🪦 Find a Grave (tombes)', url: 'https://www.findagrave.com/memorial/search?firstname=' + e(p.prenom) + '&lastname=' + e(p.nom) +
        (by ? '&birthyear=' + by : '') + (dy ? '&deathyear=' + dy : '') },
      { id: 'francearchives', label: '🇫🇷 FranceArchives', url: 'https://francearchives.gouv.fr/fr/search?q=' + e('"' + full + '"') },
      { id: 'gallica', label: '🇫🇷 Gallica (presse, livres)', url: 'https://gallica.bnf.fr/services/engine/search/sru?operation=searchRetrieve&query=' + e('gallica adj "' + full + '"') },
      { id: 'openarch', label: '🇧🇪 🇳🇱 Open Archives', url: 'https://www.openarchieven.nl/search.php?lang=fr&name=' + e(full + (by ? ' ' + by : '')) }
    ];
  }

  global.GenSources = { searchOpenArchives: searchOpenArchives, searchWikidata: searchWikidata, getCommonsPhoto: getCommonsPhoto, oaFields: oaFields, wdDate: wdDate, links: links };
})(window);
