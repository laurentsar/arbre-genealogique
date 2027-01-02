// Branche trouvée en ligne : ce qui est proposé, ce qui est écrit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, plain } from './helpers.mjs';

const ctx = () => load(['util.js', 'store.js', 'autofill.js', 'branch.js', 'fanchart.js']);
const q = (i, prenom, sexe, by, fa = 0, mo = 0, x = {}) => ({ i, n: 'W-' + i, fa, mo, f: { prenom, nom: 'Exemple', sexe, naissance: { date: by, lieu: '' }, deces: { date: '', lieu: '' }, decede: true, wikitree: 'W-' + i, ...x } });
// 1 Paul ← 2 Jean, 3 Anne ; 4 Luce (sœur) ; 5 Louis (demi-frère) ; Jean ← 6 Marc ; 7 Rose (sœur de Jean)
const br = (extra = []) => ({ key: 'W-1', people: [q(1, 'Paul', 'H', '1880', 2, 3), q(2, 'Jean', 'H', '1850', 6), q(3, 'Anne', 'F', '1855'), q(4, 'Luce', 'F', '1882', 2, 3), q(5, 'Louis', 'H', '1875', 2), q(6, 'Marc', 'H', '1820'), q(7, 'Rose', 'F', '1852', 6), ...extra] });
const start = (Store) => { const s = Store.emptyState(); return { s, paul: Store.addPerson(s, { prenom: 'Paul', nom: 'Exemple', sexe: 'H', naissance: { date: '1880', lieu: '' }, decede: true, wikitree: 'W-1' }) }; };
const names = (l) => plain(l.map((p) => p.prenom || p.f.prenom)).sort();

test('branche ajoutée : parents, grands-parent, frères et sœurs', () => {
  const { Store, GenBranch: B } = ctx(), { s, paul } = start(Store);
  assert.deepEqual(plain(B.apply(s, paul.id, br())), { added: 6, completed: 0 });
  assert.deepEqual(names(Store.getParents(s, paul.id)), ['Anne', 'Jean']);
  assert.deepEqual(names(Store.getSiblings(s, paul.id)), ['Louis', 'Luce']);
  const by = (n) => Store.allPersons(s).find((p) => p.prenom === n);
  assert.deepEqual(names(Store.getParents(s, by('Jean').id)), ['Marc']);
  assert.deepEqual(names(Store.getSiblings(s, by('Jean').id)), ['Rose']);
  assert.match(by('Rose').notes, /W-7/);
  assert.equal(B.useful(B.plan(s, paul.id, br())).length, 0, 'rien à reproposer ensuite');
});

test('sans frères et sœurs, ou personne décochée : sa lignée aussi est écartée', () => {
  const { Store, GenBranch: B } = ctx(), { s, paul } = start(Store);
  assert.deepEqual(names(B.plan(s, paul.id, br(), { sibs: false })), ['Anne', 'Jean', 'Marc']);
  assert.deepEqual(names(B.plan(s, paul.id, br(), { no: { 'W-2': true } })), ['Anne', 'Luce']);
});

test('personne peut-être vivante jamais ajoutée', () => {
  const { Store, GenBranch: B } = ctx(), { s, paul } = start(Store);
  const l = B.plan(s, paul.id, br([q(8, 'Zoe', 'F', '1990', 2, 3, { decede: false }), q(9, 'Ines', 'F', '', 2, 3, { decede: false })]), { year: 2027 });
  assert.ok(!names(l).includes('Zoe') && !names(l).includes('Ines'));
});

test('famille déjà saisie : complétée sans doublon, parent différent respecté', () => {
  const { Store, GenBranch: B } = ctx(), { s, paul } = start(Store);
  const jean = Store.addPerson(s, { prenom: 'Jean', nom: 'Exemple', sexe: 'H', decede: true });
  Store.setParent(s, paul.id, jean.id, 0);
  const r = B.apply(s, paul.id, br());
  assert.deepEqual(plain(r), { added: 5, completed: 1 });
  assert.equal(s.persons[jean.id].naissance.date, '1850');
  assert.equal(Store.getParents(s, paul.id).length, 2);

  const t = start(Store), autre = Store.addPerson(t.s, { prenom: 'Victor', nom: 'Exemple', sexe: 'H', decede: true });
  Store.setParent(t.s, t.paul.id, autre.id, 0);
  B.apply(t.s, t.paul.id, br());
  assert.deepEqual(names(Store.getParents(t.s, t.paul.id)), ['Anne', 'Victor']);
  assert.ok(!names(Store.allPersons(t.s)).includes('Marc'));
});

test('bord de la branche : profil à poursuivre', () => {
  const { GenBranch: B } = ctx();
  assert.deepEqual(plain(B.covered(br([q(10, 'Loin', 'H', '1800', 99)]))).includes('W-10'), false);
  assert.ok(plain(B.covered(br())).includes('W-6'));
});

test('liste imprimée : du plus âgé au plus jeune, demi-frère signalé', () => {
  const { Store, GenBranch: B, FanChart: F } = ctx(), { s, paul } = start(Store);
  const b = br([q(11, 'Eve', 'F', '1858')]);
  b.people.find((x) => x.i === 5).mo = 11;
  B.apply(s, paul.id, b);
  const louis = Store.allPersons(s).find((p) => p.prenom === 'Louis'), eve = Store.allPersons(s).find((p) => p.prenom === 'Eve') || Store.addPerson(s, { prenom: 'Eve', nom: 'Autre', sexe: 'F', decede: true });
  if (Store.getParents(s, louis.id).length < 2) Store.setParent(s, louis.id, eve.id, 1);
  const l = F.siblingList(s, [{ id: paul.id, gen: 0 }, { id: paul.id, gen: 3 }]);
  assert.equal(l.length, 1);
  assert.deepEqual(plain(l[0].sibs.map((x) => [x.person.prenom, x.half])), [['Louis', true], ['Luce', false]]);
});
