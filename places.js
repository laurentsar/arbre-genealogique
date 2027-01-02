/* places.js — statistiques des lieux : ville, département (ou province), pays.
   Les lieux sont du texte libre (« Roanne (Loire) », « Udine, Frioul, Italie »,
   « Lyon,69123,Rhône,Rhône-Alpes,FRANCE ») : on y reconnaît pays, régions,
   départements français et provinces italiennes et belges. Ce qui n'est pas
   reconnu reste « non précisé », jamais deviné. Fonctions pures, sans réseau. */
(function (global) {
  'use strict';

  var Store = global.Store;
  function norm(s) { return Store.normalizeName(s || ''); }

  var FR = '01 Ain|02 Aisne|03 Allier|04 Alpes-de-Haute-Provence;Basses-Alpes|05 Hautes-Alpes|06 Alpes-Maritimes|07 Ardèche|08 Ardennes|09 Ariège|10 Aube|11 Aude|12 Aveyron|13 Bouches-du-Rhône|14 Calvados|15 Cantal|16 Charente|17 Charente-Maritime;Charente-Inférieure|18 Cher|19 Corrèze|2A Corse-du-Sud|2B Haute-Corse|20 Corse|21 Côte-d\'Or|22 Côtes-d\'Armor;Côtes-du-Nord|23 Creuse|24 Dordogne|25 Doubs|26 Drôme|27 Eure|28 Eure-et-Loir|29 Finistère|30 Gard|31 Haute-Garonne|32 Gers|33 Gironde|34 Hérault|35 Ille-et-Vilaine|36 Indre|37 Indre-et-Loire|38 Isère|39 Jura|40 Landes|41 Loir-et-Cher|42 Loire|43 Haute-Loire|44 Loire-Atlantique;Loire-Inférieure|45 Loiret|46 Lot|47 Lot-et-Garonne|48 Lozère|49 Maine-et-Loire|50 Manche|51 Marne|52 Haute-Marne|53 Mayenne|54 Meurthe-et-Moselle|55 Meuse|56 Morbihan|57 Moselle|58 Nièvre|59 Nord|60 Oise|61 Orne|62 Pas-de-Calais|63 Puy-de-Dôme|64 Pyrénées-Atlantiques;Basses-Pyrénées|65 Hautes-Pyrénées|66 Pyrénées-Orientales|67 Bas-Rhin|68 Haut-Rhin|69 Rhône|70 Haute-Saône|71 Saône-et-Loire|72 Sarthe|73 Savoie|74 Haute-Savoie|75 Paris|76 Seine-Maritime;Seine-Inférieure|77 Seine-et-Marne|78 Yvelines|79 Deux-Sèvres|80 Somme|81 Tarn|82 Tarn-et-Garonne|83 Var|84 Vaucluse|85 Vendée|86 Vienne|87 Haute-Vienne|88 Vosges|89 Yonne|90 Territoire de Belfort|91 Essonne|92 Hauts-de-Seine|93 Seine-Saint-Denis|94 Val-de-Marne|95 Val-d\'Oise|971 Guadeloupe|972 Martinique|973 Guyane|974 La Réunion;Réunion|976 Mayotte|S1 Seine (ancien);Seine|S2 Seine-et-Oise (ancien);Seine-et-Oise';
  var IT = 'AG Agrigento;Agrigente|AL Alessandria|AN Ancona;Ancône|AO Aosta;Aoste|AR Arezzo|AP Ascoli Piceno|AT Asti|AV Avellino|BA Bari|BT Barletta-Andria-Trani|BL Belluno|BN Benevento;Bénévent|BG Bergamo;Bergame|BI Biella|BO Bologna;Bologne|BZ Bolzano|BS Brescia|BR Brindisi|CA Cagliari|CL Caltanissetta|CB Campobasso|CE Caserta;Caserte|CT Catania;Catane|CZ Catanzaro|CH Chieti|CO Como;Côme|CS Cosenza|CR Cremona;Crémone|KR Crotone|CN Cuneo;Coni|EN Enna|FM Fermo|FE Ferrara;Ferrare|FI Firenze;Florence|FG Foggia|FC Forlì-Cesena;Forli|FR Frosinone|GE Genova;Gênes|GO Gorizia|GR Grosseto|IM Imperia|IS Isernia|SP La Spezia|AQ L\'Aquila|LT Latina|LE Lecce|LC Lecco|LI Livorno;Livourne|LO Lodi|LU Lucca;Lucques|MC Macerata|MN Mantova;Mantoue|MS Massa-Carrara|MT Matera|ME Messina;Messine|MI Milano;Milan|MO Modena;Modène|MB Monza e Brianza;Monza|NA Napoli;Naples|NO Novara;Novare|NU Nuoro|OR Oristano|PD Padova;Padoue|PA Palermo;Palerme|PR Parma;Parme|PV Pavia;Pavie|PG Perugia;Pérouse|PU Pesaro e Urbino;Pesaro|PE Pescara|PC Piacenza|PI Pisa;Pise|PT Pistoia|PN Pordenone|PZ Potenza|PO Prato|RG Ragusa;Raguse|RA Ravenna;Ravenne|RC Reggio Calabria|RE Reggio Emilia|RI Rieti|RN Rimini|RM Roma;Rome|RO Rovigo|SA Salerno;Salerne|SS Sassari|SV Savona;Savone|SI Siena;Sienne|SR Siracusa|SO Sondrio|TA Taranto;Tarente|TE Teramo|TR Terni|TO Torino;Turin|TP Trapani|TN Trento;Trente|TV Treviso;Trévise|TS Trieste|UD Udine|VA Varese|VE Venezia;Venise|VB Verbania|VC Vercelli;Verceil|VR Verona;Vérone|VV Vibo Valentia|VI Vicenza;Vicence|VT Viterbo;Viterbe';
  var BE = 'Anvers;Antwerpen|Brabant wallon|Brabant flamand;Vlaams-Brabant|Brabant|Flandre-Occidentale;West-Vlaanderen|Flandre-Orientale;Oost-Vlaanderen|Hainaut|Liège|Limbourg|Namur';
  var REG_FR = 'Auvergne|Rhône-Alpes|Auvergne-Rhône-Alpes|Bourgogne|Franche-Comté|Bourgogne-Franche-Comté|Bretagne|Centre|Centre-Val de Loire|Alsace|Lorraine|Champagne-Ardenne|Grand Est|Nord-Pas-de-Calais|Picardie|Hauts-de-France|Île-de-France|Normandie|Basse-Normandie|Haute-Normandie|Aquitaine|Limousin|Poitou-Charentes|Nouvelle-Aquitaine|Languedoc-Roussillon|Midi-Pyrénées|Occitanie|Pays de la Loire|Provence-Alpes-Côte d\'Azur|PACA';
  var REG_IT = 'Abruzzo;Abruzzes|Basilicata;Basilicate|Calabria;Calabre|Campania;Campanie|Emilia-Romagna;Émilie-Romagne|Friuli-Venezia Giulia;Frioul-Vénétie julienne;Friuli;Frioul|Lazio;Latium|Liguria;Ligurie|Lombardia;Lombardie|Marche;Marches|Molise|Piemonte;Piémont|Puglia;Pouilles|Sardegna;Sardaigne|Sicilia;Sicile|Toscana;Toscane|Trentino-Alto Adige|Umbria;Ombrie|Valle d\'Aosta;Vallée d\'Aoste|Veneto;Vénétie';
  var COUNTRY = 'France;FRA;FR|Italie;Italia;Italy;ITA|Belgique;Belgium;België;BEL|Suisse;Switzerland;Schweiz;Svizzera;CHE|Espagne;Spain;España;ESP|Portugal;PRT|Allemagne;Germany;Deutschland;DEU|Autriche;Austria;Österreich;AUT|Pays-Bas;Netherlands;Nederland;NLD|Luxembourg;LUX|Royaume-Uni;United Kingdom;UK;Grande-Bretagne|Angleterre;England|Écosse;Scotland|Pays de Galles;Wales|Irlande;Ireland|Pologne;Poland;Polska;POL|Slovénie;Slovenia;Slovenija|Croatie;Croatia|Hongrie;Hungary|Tchéquie;République tchèque|Slovaquie|Roumanie;Romania|Grèce;Greece|Russie;Russia|Ukraine|Serbie|Bulgarie|Danemark;Denmark|Suède;Sweden|Norvège;Norway|Finlande|Turquie|Arménie|Liban|Algérie;Algeria;DZA|Maroc;Morocco|Tunisie;Tunisia|Égypte|Sénégal|Côte d\'Ivoire|Madagascar|Vietnam|Chine|Inde|Japon|États-Unis;United States;United States of America;USA;US;Etats Unis d\'Amérique|Canada;CAN|Mexique|Argentine;Argentina|Brésil;Brazil|Uruguay|Chili|Australie;Australia|Monaco|Andorre|Malte';
  // Villes qui portent aussi le nom d'un département d'ailleurs.
  var CITY_FIRST = { vienne: 1, paris: 1, lot: 1 };

  // Sigles de provinces qui sont aussi des États américains : seulement si l'Italie est citée.
  var US = /^(AL|AR|CA|CO|CT|ME|MI|MN|MO|MS|MT|NE|OR|PA|RI|TN|VA|VT)$/;

  function table(txt, coded, pays) {
    var m = {};
    txt.split('|').forEach(function (l) {
      var code = '', s = l;
      if (coded) { code = l.split(' ')[0]; s = l.slice(code.length + 1); }
      var names = s.split(';'), v = { nom: names[0], pays: pays || names[0], code: code };
      names.forEach(function (n) { m[norm(n)] = v; });
      if (code) m['#' + code] = v;
    });
    return m;
  }
  var DEP_FR = table(FR, true, 'France'), DEP_IT = table(IT, true, 'Italie'), DEP_BE = table(BE, false, 'Belgique');
  var REGION = Object.assign(table(REG_FR, false, 'France'), table(REG_IT, false, 'Italie')), PAYS = table(COUNTRY, false);

  // « Lyon 3e », « Paris 12 (arrondissement) » : la ville entière.
  function cityName(s) {
    s = s.replace(/\b\d{4,5}\b/g, ' ').replace(/^(?:à|a)\s+/i, '').replace(/\s+/g, ' ').trim();
    var m = /^(paris|lyon|marseille)\b\s*[-,]?\s*(?:\d|[ivx]+(?:e|ème)?\b|(?:\S+\s+)?arr)/i.exec(s);
    return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() : s;
  }

  // Lieu -> { ville, dep, pays }, '' si non précisé.
  function parse(lieu) {
    var raw = (lieu || '').replace(/[\[\]?]/g, ' ').replace(/\(([^)]*)\)/g, ', $1 ').split(/[,;]|\s[-–—]\s/).map(function (s) { return s.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
    var out = { ville: '', dep: '', pays: '' }, rest = [], region = null, dep = null, code = '', i, v;
    // Pays : en dernier, sauf lieu d'un seul mot.
    for (i = raw.length - 1; i >= 0 && !out.pays; i--) {
      v = PAYS[norm(raw[i])];
      if (v && !(/^[a-z]{2,3}$/i.test(raw[i]) && i === 0)) { out.pays = v.nom; raw.splice(i, 1); }
    }
    raw.forEach(function (s, k) {
      var n = norm(s), r = REGION[n];
      if (r && (k > 0 || raw.length === 1) && !(k === 0 && DEP_FR[n])) { if (!region) region = r; return; }
      if (/^(\d{5}|\d{2,3}|2[ab])$/i.test(s)) { code = code || s.toUpperCase(); return; }
      var p = /\b\d{5}\b/.exec(s);
      if (p) code = code || p[0];
      rest.push(s);
    });
    var pays = out.pays || (region && region.pays) || '';
    function find(s, alone) {
      var n = norm(s), t = [];
      if (!pays || pays === 'France') t.push(DEP_FR);
      if (!pays || pays === 'Italie') t.push(DEP_IT);
      if (!pays || pays === 'Belgique') t.push(DEP_BE);
      for (var j = 0; j < t.length; j++) {
        var hit = t[j][n] || (/^[A-Z]{2}$/.test(s) && t[j] === DEP_IT && !alone && (pays || !US.test(s)) ? t[j]['#' + s] : null);
        if (hit) return hit;
      }
      return null;
    }
    // Département ou province : après la ville.
    for (i = rest.length - 1; i >= 1 && !dep; i--) { dep = find(rest[i]); if (dep) rest.splice(i, 1); }
    if (!dep && code && (!pays || pays === 'France')) {
      var c = /^97/.test(code) ? code.slice(0, 3) : code.slice(0, 2);
      dep = DEP_FR['#' + c] || null;
    }
    if (rest.length === 1 && !dep) {
      var h = find(rest[0], true), own = norm(rest[0]);
      if (h && h.pays === 'Italie') dep = h; // chef-lieu et province : même nom
      else if (h && h.pays === 'Belgique') { if (/^(liege|namur|anvers|antwerpen)$/.test(own)) dep = h; else { dep = h; rest = []; } }
      else if (h && own === 'paris') dep = h;
      else if (h && !CITY_FIRST[own]) { dep = h; rest = []; }
    }
    if (rest[0] && /^(paris|lyon|marseille)$/i.test(cityName(rest[0])) && !dep && (!pays || pays === 'France')) dep = DEP_FR['#' + { paris: '75', lyon: '69', marseille: '13' }[cityName(rest[0]).toLowerCase()]];
    if (dep) { out.dep = dep.nom + (dep.pays !== 'Belgique' && /^(\d|2[AB])/.test(dep.code) ? ' (' + dep.code + ')' : ''); pays = pays || dep.pays; }
    out.pays = pays;
    if (rest.length) {
      var known = dep || region;
      // Ailleurs, la subdivision n'est pas dans nos listes : avant-dernier élément.
      if (!known && out.pays && ['France', 'Italie', 'Belgique'].indexOf(out.pays) === -1 && rest.length > 1) out.dep = rest[rest.length - 1];
      // « Hameau, Commune, Département » : la commune est juste avant.
      out.ville = cityName(known ? rest[rest.length - 1] : rest[0]);
    }
    return out;
  }

  // Statistiques. what : 'naissance', 'deces', 'mariage' ou 'tous'.
  // -> { ville|dep|pays: [{ nom, sous, ids: [fiches] }] du plus au moins fréquent,
  //      avec: nombre de fiches ayant un lieu, sans: { ville, dep, pays } }
  function stats(state, what) {
    var seen = [], known = {}, cache = {};
    function add(id, lieu) {
      if (!lieu || !lieu.trim() || !state.persons[id]) return;
      var x = cache[lieu] || (cache[lieu] = parse(lieu));
      seen.push({ id: id, x: x });
      if (x.ville && x.dep) { var k = norm(x.ville); (known[k] = known[k] || {})[x.dep + '|' + x.pays] = x; }
    }
    Store.allPersons(state).forEach(function (p) {
      // Pour situer une ville citée seule, tous les lieux de l'arbre servent.
      [['naissance', p.naissance], ['deces', p.deces]].forEach(function (e) {
        var n = seen.length; add(p.id, e[1] && e[1].lieu);
        if (seen.length > n && what !== 'tous' && what !== e[0]) seen.pop();
      });
    });
    Object.keys(state.unions || {}).forEach(function (k) {
      var u = state.unions[k];
      (u.partnerIds || []).forEach(function (id) { var n = seen.length; add(id, u.lieuDebut); if (seen.length > n && what !== 'tous' && what !== 'mariage') seen.pop(); });
    });
    var groups = { ville: {}, dep: {}, pays: {} }, all = {}, has = { ville: {}, dep: {}, pays: {} };
    seen.forEach(function (s) {
      var x = s.x, same = x.ville && !x.dep && known[norm(x.ville)], keys = same ? Object.keys(same) : [];
      // Ville citée ailleurs avec son département, toujours le même : on complète.
      if (keys.length === 1 && (!x.pays || x.pays === same[keys[0]].pays)) x = { ville: x.ville, dep: same[keys[0]].dep, pays: same[keys[0]].pays };
      all[s.id] = true;
      [['ville', x.ville, x.dep || x.pays], ['dep', x.dep, x.pays], ['pays', x.pays, '']].forEach(function (t) {
        if (!t[1]) return;
        has[t[0]][s.id] = true;
        var key = norm(t[1]) + '|' + norm(t[2]), g = groups[t[0]][key] || (groups[t[0]][key] = { sous: t[2], n: {}, ids: {} });
        g.n[t[1]] = (g.n[t[1]] || 0) + 1; g.ids[s.id] = true;
      });
    });
    var total = Object.keys(all).length, out = { avec: total, sans: {} };
    Object.keys(groups).forEach(function (t) {
      out[t] = Object.keys(groups[t]).map(function (k) {
        var g = groups[t][k];
        // Écriture la plus fréquente ; à égalité, celle qui n'est pas tout en capitales.
        var nom = Object.keys(g.n).sort(function (a, b) { return g.n[b] - g.n[a] || (a === a.toUpperCase()) - (b === b.toUpperCase()); })[0];
        return { nom: nom, sous: g.sous, ids: Object.keys(g.ids) };
      }).sort(function (a, b) { return b.ids.length - a.ids.length || a.nom.localeCompare(b.nom); });
      out.sans[t] = total - Object.keys(has[t]).length;
    });
    return out;
  }

  global.GenPlaces = { parse: parse, stats: stats };
})(typeof window !== 'undefined' ? window : globalThis);
