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
  assert.deepEqual(plain(A.sourcesFor(P({ deces: { date: '1950', lieu: '' } }))), ['wt']);
  assert.deepEqual(plain(A.sourcesFor(P())), ['insee', 'wt']);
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

test('file de recherche : reprise si la fiche change, source en panne sautée', () => {
  const { AutoFill: A } = ctx();
  const p = P(), st = { persons: { x: p }, unions: {}, rootId: 'x' };
  assert.equal(A.nextJob(st, {}, now, {}).src, 'insee');
  assert.equal(A.nextJob(st, {}, now, { insee: now + 1 }).src, 'wt');
  const done = { x: { s: A.signature(p), insee: now, wt: now } };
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
