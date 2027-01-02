// Complétion automatique : qui est cherché, ce qui est proposé, ce qui est écrit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, plain } from './helpers.mjs';

const ctx = () => load(['util.js', 'store.js', 'autofill.js']);
const now = Date.parse('2027-01-01');
const P = (o = {}) => ({ id: 'x', prenom: 'Henri', nom: 'Exemple', sexe: 'H', naissance: { date: '1925', lieu: '' }, deces: { date: '', lieu: '' }, decede: true, notes: '', parentIds: [], unionIds: [], ...o });
const F = (o = {}) => ({ id: 'i1', prenom: 'Henri', nom: 'EXEMPLE', sexe: 'H', naissance: { date: '1925-03-08', lieu: 'Roanne' }, deces: { date: '1999-10-10', lieu: 'Lyon' }, decede: true, notes: 'Source : test', ...o });

test('une personne peut-être vivante n’est jamais cherchée', () => {
  const { AutoFill: A } = ctx();
  assert.equal(A.searchable(P({ decede: false, naissance: { date: '1955-01-30', lieu: '' } }), now), false);
  assert.equal(A.searchable(P({ decede: false, naissance: { date: '1928', lieu: '' } }), now), false);
  assert.equal(A.searchable(P({ decede: false, naissance: { date: '', lieu: 'Lyon' } }), now), false);
  assert.equal(A.searchable(P({ decede: false, naissance: { date: '1927', lieu: '' } }), now), true);
  assert.equal(A.searchable(P(), now), true);
  assert.equal(A.searchable(P({ naissance: { date: '', lieu: '' } }), now), false, 'sans année : homonymes');
});

test('INSEE ignoré pour un décès avant 1970', () => {
  const { AutoFill: A } = ctx();
  assert.deepEqual(plain(A.sourcesFor(P({ deces: { date: '1950', lieu: '' } }))), ['wt', 'oa', 'wd']);
  assert.deepEqual(plain(A.sourcesFor(P())), ['insee', 'wt', 'oa', 'wd']);
});

test('confiance : contradictions écartées, date exacte ou lieu = forte', () => {
  const { AutoFill: A } = ctx();
  assert.equal(A.confidence(P(), F()), 'moyenne');
  assert.equal(A.confidence(P({ naissance: { date: '1925', lieu: 'Roanne, Loire' } }), F()), 'forte');
  assert.equal(A.confidence(P({ naissance: { date: '1925-03-08', lieu: '' } }), F()), 'forte');
  assert.equal(A.confidence(P({ naissance: { date: '1925-03-09', lieu: 'Roanne' } }), F()), '');
  assert.equal(A.confidence(P({ naissance: { date: '1926', lieu: 'Roanne' } }), F()), '');
  assert.equal(A.confidence(P({ deces: { date: '1998', lieu: '' } }), F()), '');
  assert.equal(A.confidence(P({ sexe: 'F' }), F()), '');
  assert.equal(A.confidence(P({ prenom: 'Henriette' }), F()), '');
  assert.equal(A.confidence(P({ nom: 'Exemples' }), F()), '');
});

test('choix : forte prioritaire, trop d’homonymes = rien, refusées exclues', () => {
  const { AutoFill: A } = ctx();
  const many = [1, 2, 3, 4].map((n) => F({ id: 'i' + n }));
  assert.equal(A.pick(P(), many, 'insee', []).length, 0);
  assert.equal(A.pick(P(), many, 'insee', ['insee:i1']).length, 3);
  const q = P({ naissance: { date: '1925', lieu: 'Vichy' } });
  assert.deepEqual(plain(A.pick(q, [...many, F({ id: 'ok', naissance: { date: '1925', lieu: 'Vichy' } })], 'insee', []).map((o) => o.key)), ['insee:ok']);
});

test('ne propose que du vide ou du plus précis ; rien d’écrasé', () => {
  const { AutoFill: A, Store: S } = ctx();
  const p = P({ deces: { date: '1999', lieu: 'Villeurbanne' } });
  const st = { persons: { x: p }, unions: {}, rootId: 'x' };
  const o = { src: 'insee', key: 'insee:i1', f: F(), parents: [] };
  assert.deepEqual(plain(A.changes(p, o).map((c) => c.id)), ['naissance.date', 'naissance.lieu', 'deces.date']);
  A.apply(st, 'x', o, ['naissance.date', 'deces.date']);
  assert.deepEqual(plain(p.naissance), { date: '1925-03-08', lieu: '' }, 'lieu décoché');
  assert.deepEqual(plain(p.deces), { date: '1999-10-10', lieu: 'Villeurbanne' });
  assert.equal(p.notes, 'Source : test');
  S.flush();
});

test('photo : proposée si absente, jamais remplacée, adresse contrôlée', () => {
  const { AutoFill: A, Store: S } = ctx();
  const img = 'data:image/jpeg;base64,AAAA', p = P();
  const st = { persons: { x: p }, unions: {}, rootId: 'x' };
  const o = { src: 'wt', key: 'Ex-1', f: F(), parents: [], photo: img };
  assert.ok(A.changes(p, o).some((c) => c.id === 'photo'));
  assert.ok(!A.changes(p, { ...o, photo: 'https://x/y.jpg' }).some((c) => c.id === 'photo'));
  A.apply(st, 'x', o, ['naissance.date']);
  assert.ok(!p.photo, 'photo décochée');
  A.apply(st, 'x', o, ['photo']);
  assert.equal(p.photo, img);
  assert.ok(!A.changes(p, { ...o, photo: 'data:image/png;base64,BBBB' }).some((c) => c.id === 'photo'));
  S.flush();
  const { WikiTree: W } = load(['util.js', 'wikitree.js']);
  const u = (url, IsLiving = 0) => W.photoPath({ IsLiving, PhotoData: { url } });
  assert.equal(u('/photo.php/2/21/Pasteur-13.png'), '/photo.php/2/21/Pasteur-13.png');
  assert.equal(u('/photo.php/2/21/Pasteur-13.png', 1), '', 'vivant');
  assert.equal(u('//evil.test/photo.php/a.png'), '');
  assert.equal(u('/photo.php/../a.png'), '');
  assert.equal(W.photoPath({ PhotoData: null }), '');
});

test('parents : reliés sans doublon ni boucle', () => {
  const { AutoFill: A, Store: S } = ctx();
  const par = (prenom, sexe, date) => F({ id: undefined, prenom, nom: 'Exemple', sexe, naissance: { date, lieu: '' }, deces: { date: '', lieu: '' }, wikitree: 'Ex-' + prenom });
  const auguste = P({ id: 'h', prenom: 'Auguste', naissance: { date: '1898', lieu: '' } });
  const st = { persons: { x: P(), h: auguste }, unions: {}, rootId: 'x' };
  const o = { src: 'wt', key: 'Ex-1', f: F({ wikitree: 'Ex-1' }), parents: [par('Auguste', 'H', '1898'), par('Rose', 'F', '1901')] };
  A.apply(st, 'x', o, ['parent.0', 'parent.1']);
  assert.equal(Object.keys(st.persons).length, 3, 'Auguste relié, Rose créée');
  assert.equal(st.persons.x.parentIds[0], 'h');
  assert.equal(st.persons.x.parentIds.length, 2);
  for (const id of Object.keys(st.persons)) assert.equal(st.persons[id].id, id);
  const own = Object.values(st.unions).filter((u) => u.childIds.includes('x') && u.partnerIds.length === 2);
  assert.equal(own.length, 1);
  // Le « parent » trouvé est en fait l'enfant : refusé.
  A.apply(st, 'h', { ...o, parents: [{ ...par('Henri', 'H', '1925'), wikitree: 'Ex-1' }] }, ['parent.0']);
  assert.equal(st.persons.h.parentIds.length, 0);
  S.flush();
});

test('Open Archives : acte converti, parents compris', () => {
  const { AutoFill: A, GenSources: G } = load(['util.js', 'store.js', 'sources.js', 'autofill.js']);
  const N = (a, b, c) => ({ PersonName: { PersonNameFirstName: a, PersonNamePrefixLastName: b, PersonNameLastName: c } });
  const c = G.oaFields({
    Person: [{ '@pid': '1', ...N('Theodorus', 'van', 'Gogh') }, { '@pid': '2', ...N('Vincent Willem', 'van', 'Gogh'), Gender: 'Man' }, { '@pid': '3', ...N('Anna', undefined, 'Carbentus') }],
    Event: { EventType: 'Geboorte', EventDate: { Year: '1853', Month: '3', Day: '30' }, EventPlace: { Place: 'Zundert' } },
    RelationEP: [{ PersonKeyRef: '1', RelationType: 'Vader' }, { PersonKeyRef: '2', RelationType: 'Kind' }, { PersonKeyRef: '3', RelationType: 'Moeder' }],
  });
  assert.deepEqual(plain(c.f.naissance), { date: '1853-03-30', lieu: 'Zundert' });
  assert.deepEqual(plain(c.parents.map((q) => q.prenom + ' ' + q.nom + ' ' + q.sexe)), ['Theodorus van Gogh H', 'Anna Carbentus F']);
  const p = P({ prenom: 'Vincent', nom: 'Van Gogh', naissance: { date: '1853', lieu: '' } });
  const props = A.pickReady(p, [{ ...c, key: 'oa:1', url: 'u' }], 'oa', []);
  assert.equal(props.length, 1);
  assert.ok(A.changes(p, props[0]).some((x) => x.label === 'Mère'));
  assert.equal(A.pickReady(p, [{ ...c, key: 'oa:1' }], 'oa', ['oa:1']).length, 0, 'déjà refusé');
  // Baptême : le jour n'est pas celui de la naissance.
  assert.equal(G.oaFields({ Person: { '@pid': '1', ...N('A', '', 'B') }, Event: { EventType: 'Doop', EventDate: { Year: '1700', Month: '2', Day: '3' } }, RelationEP: { PersonKeyRef: '1', RelationType: 'Dopeling' } }).f.naissance.date, '1700');
  assert.equal(G.oaFields({}), null);
});

test('année de naissance estimée d’après la famille, avec marge', () => {
  const { AutoFill: A } = ctx();
  const ev = (d) => ({ date: d, lieu: '' });
  const q = (id, b, parentIds = [], x = {}) => ({ id, prenom: 'Jean', nom: 'Martin', sexe: 'H', naissance: ev(b), deces: ev(''), decede: false, parentIds, unionIds: [], ...x });
  const S = (...l) => ({ persons: Object.fromEntries(l.map((p) => [p.id, p])), unions: {}, rootId: null });
  const now = Date.UTC(2027, 0, 1);
  let s = S(q('e', '1900', ['p']), q('p', '', ['g']), q('g', ''));
  let e = A.estimates(s);
  assert.deepEqual(plain(e.p), { min: 1825, max: 1887, from: 1850, to: 1885 });
  assert.deepEqual(plain(e.g), { min: 1750, max: 1874, from: 1800, to: 1870 });
  assert.equal(e.e, undefined, 'année connue : pas d’estimation');
  assert.equal(A.searchable(s.persons.p, now, e.p), true);
  assert.equal(A.searchable(s.persons.p, now), false);
  // Parent d'un enfant né en 1950 : peut-être vivant. 1941 : pas encore sûr (né au plus tard en 1928).
  for (const y of ['1950', '1941']) { s = S(q('e', y, ['p']), q('p', '')); e = A.estimates(s); assert.equal(A.searchable(s.persons.p, now, e.p), false); }
  s.persons.p.decede = true;
  assert.equal(A.searchable(s.persons.p, now, A.estimates(s).p), true, 'décédé : cherché');
  // Enfant sans date d'un parent né en 1900 : né jusqu'en 1975, jamais cherché.
  s = S(q('e', '', ['p']), q('p', '1900')); assert.equal(A.searchable(s.persons.e, now, A.estimates(s).e), false);
  // Conjoint sans date d'une personne née en 1850.
  s = S(q('a', '1850'), q('b', '')); s.unions.u = { id: 'u', partnerIds: ['a', 'b'], childIds: [] };
  assert.equal(A.estimates(s).b.max, 1910);
  // Dates incohérentes, ou aucune famille datée : rien n'est conclu.
  s = S(q('e1', '1700', ['p']), q('e2', '1900', ['p']), q('p', '')); assert.equal(A.estimates(s).p, undefined);
  s = S(q('x', '')); assert.equal(A.estimates(s).x, undefined);
});

test('une fiche en échec ne bloque pas les suivantes', () => {
  const { AutoFill: A } = ctx();
  const a = P({ id: 'a' }), b = P({ id: 'b' }), s = { persons: { a, b }, unions: {}, rootId: null }, now = Date.UTC(2027, 0, 1);
  const j = A.nextJob(s, {}, now, {}, {});
  const k = A.nextJob(s, {}, now, {}, Object.fromEntries(A.sourcesFor(a).map((x) => [j.person.id + '|' + x, now + 1])));
  assert.notEqual(k.person.id, j.person.id);
});

test('année estimée : candidat hors fourchette ou sans année écarté', () => {
  const { AutoFill: A } = ctx();
  const p = P({ naissance: { date: '', lieu: '' }, deces: { date: '', lieu: '' } }), est = { max: 1887, from: 1850, to: 1885 };
  const f = (d) => ({ prenom: p.prenom, nom: p.nom, sexe: '?', naissance: { date: d, lieu: '' }, deces: { date: '', lieu: '' } });
  assert.equal(A.confidence(p, f('1860-02-01'), est), 'estimee');
  assert.equal(A.confidence(p, f('1886'), est), '');
  assert.equal(A.confidence(p, f(''), est), '');
  assert.equal(A.confidence(p, f('1860')), '');
  assert.deepEqual(plain(A.pick(p, [{ ...f('1860'), wikitree: 'M-1' }], 'wt', [], est)[0].est), [1850, 1885]);
  assert.deepEqual(plain(A.sourcesFor(p)), ['wt', 'wd']);
});

test('parent peut-être vivant jamais proposé', () => {
  const { AutoFill: A } = ctx();
  const q = (b, d = '') => ({ prenom: 'A', nom: 'B', naissance: { date: b, lieu: '' }, deces: { date: d, lieu: '' } });
  const child = (y) => ({ naissance: { date: y, lieu: '' } });
  assert.equal(A.deadParent(child('1960'), q('1935'), 2027), false);
  assert.equal(A.deadParent(child('1960'), q(''), 2027), false);
  assert.equal(A.deadParent(child('1960'), q('1935', '1999'), 2027), true);
  assert.equal(A.deadParent(child('1900'), q(''), 2027), true);
});

test('Wikidata : précision des dates respectée', () => {
  const { GenSources: G } = load(['util.js', 'store.js', 'sources.js']);
  assert.equal(G.wdDate({ time: '+1911-07-05T00:00:00Z', precision: 11 }), '1911-07-05');
  assert.equal(G.wdDate({ time: '+1911-01-01T00:00:00Z', precision: 9 }), '1911');
  assert.equal(G.wdDate({ time: '+1850-01-01T00:00:00Z', precision: 7 }), '');
});

test('file de recherche : reprise si la fiche change, source en panne sautée', () => {
  const { AutoFill: A } = ctx();
  const p = P(), st = { persons: { x: p }, unions: {}, rootId: 'x' };
  assert.equal(A.nextJob(st, {}, now, {}).src, 'insee');
  assert.equal(A.nextJob(st, {}, now, { insee: now + 1 }).src, 'wt');
  const done = { x: { s: A.signature(p), insee: now, wt: now, oa: now, wd: now } };
  assert.equal(A.nextJob(st, done, now + 1, {}), null);
  assert.ok(A.nextJob(st, done, now + 31 * 86400000, {}));
  p.naissance.date = '1925-03-08';
  assert.ok(A.nextJob(st, done, now + 1, {}));
});

test('WikiTree saturé = erreur, pas « aucun résultat »', async () => {
  const c = load(['util.js', 'wikitree.js']);
  c.fetch = async () => ({ ok: true, json: async () => [{ status: 'Limit exceeded.' }] });
  await assert.rejects(c.WikiTree.search('A', 'B'), /saturé/);
});

test('tour de l’arbre : jamais cherché d’abord, puis le plus ancien', () => {
  const { AutoFill: A } = ctx(), day = 86400000;
  const a = P({ id: 'a' }), b = P({ id: 'b' }), st = { persons: { a, b }, unions: {}, rootId: 'a' };
  const at = (p, t) => ({ s: A.signature(p), insee: t, wt: t, oa: t, wd: t });
  assert.equal(A.nextJob(st, { a: at(a, now - 40 * day) }, now, {}).person.id, 'b');
  assert.equal(A.nextJob(st, { a: at(a, now - 40 * day), b: at(b, now - 50 * day) }, now, {}).person.id, 'b');
  assert.deepEqual(plain(A.progress(st, { a: at(a, now - day), b: at(b, now - 50 * day) }, now)), { total: 8, done: 4, days: 1 });
});

const famille = () => ({ rootId: 'x', meta: {}, unions: {}, persons: {
  pere: P({ id: 'pere', prenom: 'Louis', naissance: { date: '1850', lieu: '' } }),
  mere: P({ id: 'mere', prenom: 'Anne', nom: 'Modele', sexe: 'F', naissance: { date: '1855', lieu: '' } }),
  x: P({ id: 'x', naissance: { date: '1880', lieu: '' }, parentIds: ['pere'] }),
  s: P({ id: 's', prenom: 'Luce', sexe: 'F', naissance: { date: '1882', lieu: '' }, parentIds: ['pere', 'mere'] }),
} });

test('fratrie : le parent manquant vient du frère ou de la sœur, sauf doute', () => {
  const { AutoFill: A, Store } = ctx();
  const s = famille();
  assert.deepEqual(plain(A.fromSiblings(s)), [{ id: 'x', parent: 'mere', via: ['s'], key: 'fratrie:mere' }]);
  Store.setParent(s, 'x', 'mere', 1);
  assert.equal(A.fromSiblings(s).length, 0);
  const remarie = famille();
  remarie.persons.m2 = P({ id: 'm2', prenom: 'Rose', sexe: 'F' });
  remarie.persons.t = P({ id: 't', prenom: 'Marc', parentIds: ['pere', 'm2'] });
  assert.equal(A.fromSiblings(remarie).length, 0, 'deux mères possibles');
  const morte = famille(); morte.persons.mere.deces.date = '1870';
  assert.equal(A.fromSiblings(morte).length, 0, 'décédée avant la naissance');
  const jeune = famille(); jeune.persons.mere.naissance.date = '1870';
  assert.equal(A.fromSiblings(jeune).length, 0, 'trop jeune');
});

test('un seul parent connu : l’autre est proposé si la source confirme le premier', () => {
  const { AutoFill: A } = ctx();
  const s = famille(), F0 = (prenom, nom, sexe, date) => ({ prenom, nom, sexe, naissance: { date, lieu: '' }, deces: { date: '', lieu: '' } });
  const o = { f: F({ naissance: { date: '1880', lieu: '' }, deces: {} }), parents: [F0('Louis', 'Exemple', 'H', '1850'), F0('Anne', 'Modele', 'F', '1855')] };
  const ids = (st, prop) => plain(A.changes(st.persons.x, prop, st).map((c) => c.id)).filter((i) => /^parent/.test(i));
  assert.deepEqual(ids(s, o), ['parent.1']);
  A.apply(s, 'x', o, ['parent.1']);
  assert.deepEqual(plain(s.persons.x.parentIds), ['pere', 'mere'], 'relie la fiche existante, sans doublon');
  assert.deepEqual(ids(famille(), { ...o, parents: [F0('Jacques', 'Autre', 'H', ''), o.parents[1]] }), [], 'père différent : rien');
});

test('recherche : la fratrie d’un ancêtre passe avant la génération suivante', () => {
  const { AutoFill: A } = ctx();
  const s = famille(), seen = [], checked = {};
  for (let i = 0; i < 40; i++) {
    const j = A.nextJob(s, checked, now, {}, {});
    if (!j) break;
    if (seen[seen.length - 1] !== j.person.id) seen.push(j.person.id);
    checked[j.person.id] = { ...(checked[j.person.id] || {}), s: j.sig, [j.src]: now };
  }
  assert.deepEqual(seen, ['x', 's', 'pere', 'mere']);
});

test('personnes vivantes : cherchées et proposées seulement si le réglage le permet', () => {
  const { AutoFill: A } = ctx();
  const v = P({ decede: false, naissance: { date: '1955-01-30', lieu: 'Lyon' } });
  const q = { prenom: 'Anne', nom: 'Modele', naissance: { date: '1935', lieu: '' }, deces: {} };
  assert.equal(A.searchable(v, now), false);
  assert.equal(A.deadParent(v, q, 2027), false);
  A.setLiving(true);
  assert.equal(A.searchable(v, now), true);
  assert.equal(A.deadParent(v, q, 2027), true);
  assert.equal(A.searchable(P({ decede: false, naissance: { date: '', lieu: '' } }), now), false, 'sans année : homonymes');
});

test('un homonyme décédé n’est pas proposé pour une fiche vivante, sauf date exacte ou lieu', () => {
  const { AutoFill: A } = ctx();
  const v = P({ decede: false, naissance: { date: '1955', lieu: 'Lyon' } });
  const f = (date, lieu) => F({ naissance: { date, lieu }, deces: { date: '2010-02-02', lieu: 'Nice' } });
  assert.equal(A.pick(v, [f('1955-04-04', 'Lille')], 'insee', []).length, 0);
  assert.equal(A.pick(v, [f('1955-04-04', 'Lyon')], 'insee', []).length, 1);
});
