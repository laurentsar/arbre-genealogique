// Page d'ascendance Geneanet collée (formats de GeneWeb, familles inventées).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, plain } from './helpers.mjs';

const ctx = () => load(['util.js', 'store.js', 'autofill.js', 'branch.js', 'geneanet.js']);
const people = (G, text, links) => Object.fromEntries(plain(G.toBranch(G.parse(text, links))).people.map((q) => [q.i.slice(1), q]));

const LONGUE = `Menu
Ascendants de Paul EXEMPLE
Génération 1
1 - Paul EXEMPLE, cultivateur, né le 3 mars 1880, Pau, 64000, Pyrénées-Atlantiques, France, mort le 1er mai 1940, Tarbes, à l'âge de 60 ans.
Marié le 2 juin 1905, Pau, avec Rose FICTIVE, dont
1. Pierre EXEMPLE, né en 1906
2. Luce EXEMPLE, née en 1908
Génération 2
2 - Jean EXEMPLE, né vers 1850, mort en décembre 1910, Pau
3 - Anne de LA FICTION, née le 2 février 1855 - Oloron, décédée avant 1920
Génération 3
4 - Marc EXEMPLE
6 - Félix de LA FICTION, baptisé le 4 avril 1820, Oloron, inhumé en 1880
7 => 5 (↑)
12 enfants
1850 - année citée`;

test('liste détaillée : dates, lieux, sexe, parenté, fratrie ignorée', () => {
  const { GenGeneanet: G } = ctx(), p = people(G, LONGUE);
  assert.deepEqual(Object.keys(p), ['1', '2', '3', '4', '6']);
  assert.deepEqual([p[1].f.prenom, p[1].f.nom, p[1].f.sexe], ['Paul', 'EXEMPLE', 'H']);
  assert.deepEqual(p[1].f.naissance, { date: '1880-03-03', lieu: 'Pau, 64000, Pyrénées-Atlantiques, France' });
  assert.deepEqual(p[1].f.deces, { date: '1940-05-01', lieu: 'Tarbes' });
  assert.deepEqual([p[1].fa, p[1].mo], ['s2', 's3']);
  assert.equal(p[2].f.naissance.date, '1850');
  assert.match(p[2].f.notes, /Naissance vers 1850/);
  assert.deepEqual(p[2].f.deces, { date: '1910-12', lieu: 'Pau' });
  assert.deepEqual([p[3].f.prenom, p[3].f.nom, p[3].f.sexe], ['Anne', 'de LA FICTION', 'F']);
  assert.deepEqual(p[3].f.naissance, { date: '1855-02-02', lieu: 'Oloron' });
  assert.equal(p[3].f.deces.date, '');
  assert.match(p[3].f.notes, /Décès avant 1920/);
  assert.equal(p[6].f.decede, true);
  assert.equal(p[4].f.decede, true, 'sans date, mais père d’un homme né en 1850');
});

test('liste courte : années, ancêtre commun, noms sans capitales', () => {
  const { GenGeneanet: G } = ctx();
  const p = people(G, `1 - Paul Le Fictif 1880-1940\n2 - Jean Le Fictif 1850-1910\n3 - Anne Modèle †1915\n4 - Marc Le Fictif ca 1820-\n5 - Rose Inventée °1825\n6 => 4 (↑)\n7 - ? ?`);
  assert.deepEqual([p[1].f.prenom, p[1].f.nom], ['Paul', 'Le Fictif']);
  assert.deepEqual([p[1].f.naissance.date, p[1].f.deces.date], ['1880', '1940']);
  assert.deepEqual([p[3].f.nom, p[3].f.deces.date, p[3].fa, p[3].mo], ['Modèle', '1915', 's4', 0]);
  assert.equal(p[4].f.naissance.date, '1820');
  assert.equal(p[5].f.naissance.date, '1825');
  assert.equal(p[7], undefined);
});

test('le lien de la page départage prénom et nom', () => {
  const { GenGeneanet: G } = ctx();
  const p = people(G, '1 - Anne Marie Saint Exemple 1850-1900\n2 - Luc Autre 1820-1880', { 'anne marie saint exemple': 'saint exemple' });
  assert.deepEqual([p[1].f.prenom, p[1].f.nom], ['Anne Marie', 'Saint Exemple']);
});

test('tableau : colonnes lues d’après les titres', () => {
  const { GenGeneanet: G } = ctx();
  const p = people(G, 'Sosa\tPersonne\tDate de naissance\tLieu de naissance\tDate de décès\tLieu de décès\n1\tPaul EXEMPLE\t03/03/1880\tPau\t1940\tTarbes\n2\tJean EXEMPLE\t1850\t\t\t');
  assert.deepEqual(p[1].f.naissance, { date: '1880-03-03', lieu: 'Pau' });
  assert.deepEqual(p[1].f.deces, { date: '1940', lieu: 'Tarbes' });
  assert.equal(p[2].f.naissance.date, '1850');
});

test('texte quelconque ou fiche seule : rien', () => {
  const { GenGeneanet: G } = ctx();
  assert.equal(G.parse('Bonjour\n3 mars 1850\n12 enfants').root, null);
  assert.ok(Object.keys(G.parse('Josèphe EXEMPLE\nNée le 21 mars 1759 - Sarrancolin').entries).length < 2);
});

test('ajout dans l’arbre : appui sur un parent vivant déjà saisi, vivants jamais ajoutés', () => {
  const { Store, GenBranch: B, GenGeneanet: G } = ctx(), s = Store.emptyState();
  const moi = Store.addPerson(s, { prenom: 'Léo', nom: 'Exemple', sexe: 'H', naissance: { date: '1985', lieu: '' } });
  const seul = G.toBranch(G.parse('1 - Léo EXEMPLE, né le 2 mai 1985, Pau\n2 - ? ?'), 1985);
  assert.deepEqual(plain(B.apply(s, moi.id, seul, { sibs: false })), { added: 0, completed: 1 });
  assert.equal(s.persons[moi.id].naissance.date, '1985-05-02');
  const pere = Store.addPerson(s, { prenom: 'Guy', nom: 'Exemple', sexe: 'H', naissance: { date: '1955', lieu: '' } });
  Store.setParent(s, moi.id, pere.id, 0);
  const br = G.toBranch(G.parse('1 - Léo EXEMPLE\n2 - Guy EXEMPLE\n3 - Nina VIVANTE\n4 - Henri EXEMPLE 1920-1990\n5 - Lise MODELE 1925-'), 1985);
  assert.deepEqual(plain(B.apply(s, moi.id, br, { sibs: false })), { added: 2, completed: 0 });
  const noms = plain(Store.allPersons(s).map((p) => p.prenom)).sort();
  assert.deepEqual(noms, ['Guy', 'Henri', 'Lise', 'Léo'].sort());
  assert.match(Store.allPersons(s).find((p) => p.prenom === 'Henri').notes, /Geneanet/);
});

test('rang d’un enfant jamais pris pour un ancêtre', () => {
  const { GenGeneanet: G } = ctx();
  const noms = (t) => Object.values(people(G, t)).map((q) => q.f.prenom);
  // Même ponctuation : c'est le titre de génération qui tranche.
  assert.deepEqual(noms('Génération 1\n1. Paul EXEMPLE\n1. Pierre EXEMPLE\n2. Luce EXEMPLE\nGénération 2\n2. Jean EXEMPLE\n3. Anne MODELE'), ['Paul', 'Jean', 'Anne']);
  // Sans titre : c'est la ponctuation.
  assert.deepEqual(noms('1 - Paul EXEMPLE\n2. Luce EXEMPLE\n2 - Jean EXEMPLE'), ['Paul', 'Jean']);
});

test('lignes anormales : pas de blocage', () => {
  const { GenGeneanet: G } = ctx(), t0 = Date.now();
  for (const x of [' ', ', ', '\t', 'a 1850 ', '1 ', '. ', '(', 'né ', '- ']) {
    G.parse('1 - Jean' + x.repeat(50000) + 'x');
    G.parse(x.repeat(50000) + 'x');
  }
  assert.ok(Date.now() - t0 < 5000);
});
