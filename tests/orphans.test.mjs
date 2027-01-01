import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.mjs';

const ctx = () => load(['util.js', 'store.js', 'autofill.js', 'orphans.js']);
const ev = (date = '', lieu = '') => ({ date, lieu });
const p = (id, prenom, nom, b = '', x = {}) => ({ id, prenom, nom, sexe: '?', naissance: ev(b), deces: ev(), decede: false, notes: '', parentIds: [], unionIds: [], ...x });
const S = (l, unions = {}) => ({ persons: Object.fromEntries(l.map((q) => [q.id, q])), unions, rootId: l[0].id, meta: { version: 1 } });
// Arbre : racine r -> père f (Paul Exemple 1900). Branche orpheline : f2 (même Paul) -> g2.
const tree = (x = {}) => S([p('r', 'Anne', 'Exemple', '1930', { parentIds: ['f'] }), p('f', 'Paul', 'Exemple', '1900', { sexe: 'H' }),
  p('f2', 'Paul', 'Exemple', '1900-05-02', { sexe: 'H', parentIds: ['g2'], photo: 'data:x', ...x }), p('g2', 'Louis', 'Exemple', '1870', { sexe: 'H' })]);

test('branche orpheline rattachée par la même personne', () => {
  const { Orphans: O, Store } = ctx();
  const s = tree();
  assert.equal(O.groups(s).length, 2);
  const m = O.matches(s);
  assert.equal(m.length, 1);
  assert.deepEqual([m[0][0].keep, m[0][0].drop, m[0][0].size], ['f', 'f2', 2]);
  assert.ok(O.safe(s, 'f', 'f2'));
  assert.equal(Object.keys(s.persons).length, 4, 'l’essai ne modifie pas l’arbre');
  O.merge(s, 'f', 'f2');
  assert.equal(O.groups(s).length, 1);
  assert.equal(s.persons.f.naissance.date, '1900-05-02', 'date la plus précise');
  assert.equal(s.persons.f.photo, 'data:x', 'photo conservée');
  assert.deepEqual([...s.persons.f.parentIds], ['g2']);
  assert.equal(Store.getParents(s, 'r')[0].id, 'f');
});

test('jamais proposé : refusé, autre année, autre sexe, autre père', () => {
  const { Orphans: O } = ctx();
  assert.equal(O.matches(tree(), (id) => (id === 'f2' ? ['orph:f'] : [])).length, 0);
  assert.equal(O.matches(tree({ naissance: ev('1860') })).length, 0);
  assert.equal(O.matches(tree({ sexe: 'F' })).length, 0);
  const s = tree();
  s.persons.g = p('g', 'Jules', 'Exemple', '1868', { sexe: 'H' }); s.persons.f.parentIds = ['g'];
  assert.equal(O.matches(s).length, 0);
});

test('nom seul : proposé s’il est unique, pas en cas d’homonymes ni d’époque impossible', () => {
  const { Orphans: O } = ctx();
  const l = (...x) => S([p('r', 'Anne', 'Exemple', '1930', { parentIds: ['f'] }), p('f', 'Paul', 'Exemple'), ...x]);
  assert.equal(O.matches(l(p('o', 'Paul', 'Exemple')))[0][0].conf, 'nom');
  assert.equal(O.matches(l(p('o', 'Paul', 'Exemple'), p('o2', 'Paul', 'Exemple'))).length, 0);
  assert.equal(O.matches(l(p('o', 'Paul', 'Exemple', '1990'))).length, 0, 'né après sa fille');
  assert.equal(O.matches(l(p('o', 'Paul Jean', 'Exemple'))).length, 0);
});

test('les proches de même nom sont réunis aussi, sans parent en double', () => {
  const { Orphans: O } = ctx();
  const s = tree();
  s.persons.g = p('g', 'Louis', 'Exemple', '1870', { sexe: 'H' }); s.persons.f.parentIds = ['g'];
  assert.equal(O.matches(s)[0][0].conf, 'forte');
  const m = O.matches(s)[0][0];
  O.merge(s, m.keep, m.drop);
  assert.deepEqual(Object.keys(s.persons).sort(), ['f', 'g', 'r']);
  assert.deepEqual([...s.persons.f.parentIds], ['g']);
});

test('fusion incohérente refusée : troisième parent, ou son propre ancêtre', () => {
  const { Orphans: O } = ctx();
  const s = tree();
  s.persons.a = p('a', 'Aa', 'Un'); s.persons.b = p('b', 'Bb', 'Deux'); s.persons.f.parentIds = ['a', 'b'];
  assert.equal(O.safe(s, 'f', 'f2'), false);
  const t = S([p('r', 'A', 'B', '', { parentIds: ['x'] }), p('x', 'C', 'D', '', { parentIds: ['y'] }), p('y', 'E', 'F')]);
  assert.equal(O.safe(t, 'r', 'y'), false);
});

test('2000 fiches : calcul rapide', () => {
  const { Orphans: O } = ctx();
  const l = [];
  for (let i = 0; i < 2000; i++) l.push(p('p' + i, 'Prenom' + (i % 200), 'Nom' + (i % 50), String(1700 + (i % 250)), { parentIds: i > 0 && i < 1300 ? ['p' + Math.floor((i - 1) / 2)] : [] }));
  const s = S(l), t = Date.now();
  O.matches(s);
  assert.ok(Date.now() - t < 4000, Date.now() - t + ' ms');
});

test('fusion de deux fiches : les parents de la fiche absorbée sont gardés, jamais deux pères', () => {
  const { Store } = ctx();
  let s = tree();
  Store.mergePersons(s, 'f', 'f2');
  assert.deepEqual([...s.persons.f.parentIds], ['g2']);
  s = tree(); s.persons.g = p('g', 'Jules', 'Exemple', '1868', { sexe: 'H' }); s.persons.f.parentIds = ['g'];
  s.unions.u = { id: 'u', partnerIds: ['g2'], childIds: ['f2'] }; s.persons.g2.unionIds = ['u'];
  Store.mergePersons(s, 'f', 'f2');
  assert.deepEqual([...s.persons.f.parentIds], ['g']);
  assert.equal(Object.values(s.unions).some((u) => u.childIds.includes('f')), false);
});
