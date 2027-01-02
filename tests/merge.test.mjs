// Travail à plusieurs : fusion à trois (familles inventées).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, plain } from './helpers.mjs';

const { Store, GenMerge: M } = load(['store.js', 'merge.js']);
const clone = (x) => JSON.parse(JSON.stringify(x));
function tree() {
  const s = Store.emptyState(), add = (prenom, sexe, date) => Store.addPerson(s, { prenom, nom: 'Exemple', sexe, naissance: { date, lieu: '' } });
  const jean = add('Jean', 'H', '1850'), anne = add('Anne', 'F', '1855'), paul = add('Paul', 'H', '1880');
  Store.addChildToUnion(s, Store.findOrCreateUnion(s, [jean.id, anne.id]).id, paul.id);
  return { s: clone(s), jean: jean.id, anne: anne.id, paul: paul.id };
}
// Liens en accord partout, quelle que soit la fusion.
function coherent(s) {
  for (const [id, p] of Object.entries(s.persons)) {
    assert.ok(p.parentIds.length <= 2);
    for (const x of p.parentIds) {
      assert.ok(s.persons[x], 'parent inconnu');
      assert.ok(Object.values(s.unions).some((u) => u.partnerIds.includes(x) && u.childIds.includes(id)), 'parent sans union');
    }
    assert.deepEqual([...p.unionIds].sort(), Object.keys(s.unions).filter((k) => s.unions[k].partnerIds.includes(id)).sort());
  }
  for (const u of Object.values(s.unions)) {
    for (const x of [...u.partnerIds, ...u.childIds]) assert.ok(s.persons[x], 'union vers une fiche absente');
    for (const c of u.childIds) for (const x of u.partnerIds) assert.ok(s.persons[c].parentIds.includes(x));
  }
  for (const id of Object.keys(s.persons)) {
    const seen = new Set(), todo = [...s.persons[id].parentIds];
    while (todo.length) { const x = todo.pop(); assert.notEqual(x, id, 'boucle'); if (!seen.has(x)) { seen.add(x); todo.push(...s.persons[x].parentIds); } }
  }
}

test('champs différents d’une même fiche : les deux sont gardés', () => {
  const t = tree(), a = clone(t.s), b = clone(t.s);
  a.persons[t.paul].naissance.lieu = 'Pau'; b.persons[t.paul].naissance.date = '1880-03-03'; b.persons[t.jean].decede = true;
  const r = M.merge(t.s, a, b);
  assert.deepEqual(plain(r.state.persons[t.paul].naissance), { date: '1880-03-03', lieu: 'Pau' });
  assert.equal(r.state.persons[t.jean].decede, true);
  assert.equal(r.conflicts.length, 0);
  coherent(r.state);
});

test('même champ : version locale gardée et signalée ; notes réunies', () => {
  const t = tree(), a = clone(t.s), b = clone(t.s);
  a.persons[t.paul].naissance.date = '1881'; b.persons[t.paul].naissance.date = '1882';
  a.persons[t.paul].notes = 'Menuisier'; b.persons[t.paul].notes = 'Né à la ferme';
  const r = M.merge(t.s, a, b);
  assert.equal(r.state.persons[t.paul].naissance.date, '1881');
  assert.deepEqual(plain(r.conflicts), [{ id: t.paul, field: 'naissance.date', kept: '1881', other: '1882' }]);
  assert.match(r.state.persons[t.paul].notes, /ferme\nMenuisier/);
});

test('ajouts des deux côtés, suppression, et modification plus forte que la suppression', () => {
  const t = tree(), a = clone(t.s), b = clone(t.s);
  const x = Store.addPerson(a, { prenom: 'Luce' }), y = Store.addPerson(b, { prenom: 'Rose' });
  Store.addChildToUnion(a, a.persons[t.jean].unionIds[0], x.id);
  Store.deletePerson(a, t.anne);
  let r = M.merge(t.s, a, b);
  assert.ok(r.state.persons[x.id] && r.state.persons[y.id] && !r.state.persons[t.anne]);
  coherent(r.state);
  b.persons[t.anne].notes = 'Couturière';
  r = M.merge(t.s, a, b);
  assert.equal(r.state.persons[t.anne].notes, 'Couturière');
  coherent(r.state);
});

test('pères différents ajoutés en même temps, et boucle croisée', () => {
  const s = Store.emptyState(), p = ['P', 'A', 'B', 'C'].map((n) => Store.addPerson(s, { prenom: n }).id), base = clone(s);
  let a = clone(s), b = clone(s);
  Store.addChildToUnion(a, Store.findOrCreateUnion(a, [p[1], p[2]]).id, p[0]);
  Store.setParent(b, p[0], p[3], 0);
  let r = M.merge(base, a, b);
  assert.equal(r.state.persons[p[0]].parentIds.length, 2);
  assert.ok(r.state.persons[p[0]].parentIds.includes(p[3]), 'le parent déjà partagé reste');
  assert.equal(r.dropped.length, 1);
  coherent(r.state);
  a = clone(s); b = clone(s);
  Store.setParent(a, p[0], p[1], 0); Store.setParent(b, p[1], p[0], 0);
  r = M.merge(base, a, b);
  coherent(r.state);
});

test('sans version commune : réunion, rien de perdu', () => {
  const t = tree(), a = clone(t.s), b = clone(t.s);
  delete a.persons[t.paul]; Store.addPerson(b, { prenom: 'Rose' });
  const r = M.merge(null, a, b);
  assert.equal(Object.keys(r.state.persons).length, 4);
});

test('racine propre à chacun ; annulation limitée à sa propre opération', () => {
  const t = tree(), a = clone(t.s), b = clone(t.s);
  a.rootId = t.paul; b.rootId = t.jean;
  assert.equal(M.merge(t.s, a, b, { keepRoot: true }).state.rootId, t.paul);
  const avant = clone(t.s), apres = clone(t.s);
  Store.deletePerson(apres, t.paul);
  const courant = clone(apres); courant.persons[t.jean].notes = 'Ajouté par un autre';
  const r = M.merge(apres, avant, courant).state;
  assert.ok(r.persons[t.paul]);
  assert.equal(r.persons[t.jean].notes, 'Ajouté par un autre');
  coherent(r);
});

test('au hasard : trois appareils finissent avec le même arbre cohérent', () => {
  let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let k = 0; k < 40; k++) {
    let server = tree().s; const dev = [0, 1, 2].map(() => ({ base: clone(server), s: clone(server) }));
    const sync = (d) => { d.s = clone(M.merge(d.base, d.s, server, { keepRoot: true }).state); server = clone(d.s); d.base = clone(d.s); };
    for (let i = 0; i < 40; i++) {
      const d = dev[rnd(3)], ids = Object.keys(d.s.persons), id = ids[rnd(ids.length)], o = ids[rnd(ids.length)];
      switch (rnd(6)) {
        case 0: { const n = Store.addPerson(d.s, { prenom: 'N' + i }); if (d.s.persons[id].parentIds.length < 2) Store.setParent(d.s, id, n.id, d.s.persons[id].parentIds.length); break; }
        case 1: { const n = Store.addPerson(d.s, { prenom: 'E' + i }); Store.setParent(d.s, n.id, id, 0); break; }
        case 2: if (ids.length > 3) Store.deletePerson(d.s, id); break;
        case 3: d.s.persons[id].naissance = { date: String(1800 + rnd(100)), lieu: 'L' + i }; break;
        case 4: if (id !== o) Store.findOrCreateUnion(d.s, [id, o]); break;
        default: sync(d); coherent(server);
      }
    }
    dev.forEach(sync); dev.forEach(sync);
    coherent(server);
    for (const d of dev) assert.ok(M.sameTree(d.s, server));
  }
});
