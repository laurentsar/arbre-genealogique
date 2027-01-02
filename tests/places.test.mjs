// Statistiques des lieux (familles inventées).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, plain } from './helpers.mjs';
const { GenPlaces: G } = load(['store.js', 'places.js']);
const is = (lieu, ville, dep, pays) => assert.deepEqual(plain(G.parse(lieu)), { ville, dep, pays }, lieu);

test('écritures courantes', () => {
  is('Roanne (Loire)', 'Roanne', 'Loire (42)', 'France');
  is('Roanne, Loire, Rhône-Alpes, France', 'Roanne', 'Loire (42)', 'France');
  is('Lyon,69123,Rhône,Rhône-Alpes,FRANCE,', 'Lyon', 'Rhône (69)', 'France');
  is('42300 Roanne', 'Roanne', 'Loire (42)', 'France');
  is('Nantes, Loire-Inférieure', 'Nantes', 'Loire-Atlantique (44)', 'France');
  is('Lyon 3e Arrondissement', 'Lyon', 'Rhône (69)', 'France');
  is('Paris', 'Paris', 'Paris (75)', 'France');
  is('Le Bourg, Roanne, Loire', 'Roanne', 'Loire (42)', 'France');
  is('Ajaccio (2A)', 'Ajaccio', 'Corse-du-Sud (2A)', 'France');
});
test('Italie, Belgique, autres pays', () => {
  is("Vito d'Asio, Pordenone, Friuli", "Vito d'Asio", 'Pordenone', 'Italie');
  is("Vito d'Asio (PN)", "Vito d'Asio", 'Pordenone', 'Italie');
  is('Udine, Italia', 'Udine', 'Udine', 'Italie');
  is('33090 Clauzetto, Italie', 'Clauzetto', '', 'Italie');
  is('Mons, Hainaut, Belgique', 'Mons', 'Hainaut', 'Belgique');
  is('Springfield, Sangamon, Illinois, United States', 'Springfield', 'Illinois', 'États-Unis');
  is('Genève, Suisse', 'Genève', '', 'Suisse');
});
test('lieu imprécis : jamais deviné', () => {
  is('Loire', '', 'Loire (42)', 'France');
  is('Italie', '', '', 'Italie');
  is('Villeneuve', 'Villeneuve', '', '');
  is('Vienne', 'Vienne', '', '');
  is('Plaisance', 'Plaisance', '', '');
  is('Pittsburgh, PA', 'Pittsburgh', '', '');
  is('Palermo, PA, Italia', 'Palermo', 'Palermo', 'Italie');
  is('', '', '', ''); is('?', '', '', '');
});
test('statistiques : personnes comptées une fois, écritures réunies, ville seule située', () => {
  const P = (id, n, d = '') => ({ id, prenom: id, nom: 'X', naissance: { date: '', lieu: n }, deces: { date: '', lieu: d }, parentIds: [], unionIds: [] });
  const s = { persons: { a: P('a', 'Roanne (Loire)', 'ROANNE, Loire'), b: P('b', 'Roanne'), c: P('c', 'Udine, Italie'), d: P('d', '') }, unions: { u: { partnerIds: ['d', 'c'], childIds: [], lieuDebut: 'Lyon' } } };
  const r = plain(G.stats(s, 'tous'));
  assert.deepEqual(r.ville.find((x) => x.nom === 'Roanne'), { nom: 'Roanne', sous: 'Loire (42)', ids: ['a', 'b'] });
  assert.deepEqual(r.pays.map((x) => x.nom + x.ids.length), ['France4', 'Italie1']);
  assert.equal(r.avec, 4);
  assert.deepEqual(plain(G.stats(s, 'mariage')).ville.map((x) => x.nom), ['Lyon']);
  assert.deepEqual(plain(G.stats(s, 'deces')).ville.map((x) => x.ids), [['a']]);
});
