// Croisement des sources et fiabilité (personnes inventées).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load, plain } from './helpers.mjs';

const ctx = () => load(['util.js', 'store.js', 'cross.js', 'autofill.js']);
const P = (o = {}) => ({ id: 'x', prenom: 'Henri', nom: 'Exemple', sexe: 'H', naissance: { date: '1905-03-08', lieu: 'Roanne' }, deces: { date: '1980-01-02', lieu: 'Lyon' }, decede: true, notes: '', parentIds: [], unionIds: [], ...o });
const F = (o = {}) => ({ prenom: 'Henri', nom: 'EXEMPLE', sexe: 'H', naissance: { date: '1905-03-08', lieu: 'Roanne (Loire)' }, deces: { date: '1980-01-02', lieu: 'Lyon' }, ...o });
const st = (...l) => ({ rootId: 'x', unions: {}, meta: {}, persons: Object.fromEntries(l.map((p) => [p.id, p])) });

test('fiabilité : aucune, une, puis deux sources indépendantes', () => {
  const { GenCross: C } = ctx(), p = P(), s = st(p);
  assert.equal(C.trust(s, p, []).level, 'nonverifiee');
  const a = C.fact(p, 'insee', 'insee:1', F()), b = C.fact(p, 'wd', 'wd:Q1', F());
  assert.equal(C.trust(s, p, [a]).level, 'confirmee');
  assert.equal(C.trust(s, p, [a, b]).level, 'solide');
  assert.equal(C.trust(s, p, [a, b], 'Décès avant la naissance').level, 'doute');
});

test('la source d’où vient la fiche ne se confirme pas elle-même', () => {
  const { GenCross: C } = ctx(), p = P({ wikitree: 'Exemple-1', notes: 'Importé de WikiTree — https://…' }), s = st(p);
  assert.equal(C.trust(s, p, [C.fact(p, 'wt', 'Exemple-1', F())]).level, 'nonverifiee');
});

test('désaccord signalé, sauf écart de quelques jours ou homonymes', () => {
  const { GenCross: C } = ctx(), p = P(), s = st(p);
  const t = C.trust(s, p, [C.fact(p, 'insee', 'insee:1', F({ deces: { date: '1981-05-05', lieu: 'Lyon' } }))]);
  assert.equal(t.level, 'doute');
  assert.deepEqual(plain(t.no), [{ k: 'insee:1', f: 'd', s: 'insee', v: '1981-05-05' }]);
  assert.equal(C.trust(s, p, [C.fact(p, 'insee', 'i', F({ deces: { date: '1980-01-04', lieu: '' } }))]).level, 'confirmee');
  const h = ['1', '2'].map((k) => C.fact(p, 'insee', k, F({ deces: { date: '198' + k + '-05-05', lieu: '' } })));
  assert.equal(C.trust(s, p, h).no.length, 0);
});

test('homonyme (même nom, même année seulement) : ignoré', () => {
  const { GenCross: C } = ctx(), p = P({ naissance: { date: '1905', lieu: '' }, deces: { date: '', lieu: '' } });
  assert.equal(C.fact(p, 'insee', 'i', F()), null);
  assert.equal(C.fact(P(), 'insee', 'i', F({ prenom: 'Paul' })), null);
});

test('parents comparés, et correction de la fiche prise en compte aussitôt', () => {
  const { GenCross: C } = ctx(), p = P({ parentIds: ['m'] }), m = P({ id: 'm', prenom: 'Anne', nom: 'Modele', sexe: 'F' }), s = st(p, m);
  const q = (prenom, nom) => [{ prenom, nom, sexe: 'F' }];
  assert.deepEqual(plain(C.trust(s, p, [C.fact(p, 'oa', 'o', F(), q('Anne', 'Modele'))]).ok.F), ['oa']);
  assert.equal(C.trust(s, p, [C.fact(p, 'oa', 'o', F(), q('Rose', 'Autre'))]).no[0].f, 'F');
  const x = C.fact(p, 'insee', 'i', F({ deces: { date: '1981-05-05', lieu: '' } }));
  p.deces.date = '1981-05-05';
  assert.equal(C.trust(s, p, [x]).level, 'confirmee');
});

test('vérification : seulement les sources pas encore consultées, jamais un vivant', () => {
  const { AutoFill: A } = ctx(), now = Date.parse('2027-01-01');
  const full = P({ photo: 'x', wikitree: 'E-1', parentIds: ['a', 'b'] });
  const s = st(full, P({ id: 'v', decede: false, naissance: { date: '1980-01-01', lieu: 'Lyon' }, deces: { date: '', lieu: '' } }));
  const checked = {}, got = [];
  for (let i = 0; i < 9; i++) {
    const j = A.verifyJob(s, checked, now, {}, {});
    if (!j) break;
    got.push(j.person.id + ':' + j.src);
    checked[j.person.id] = { ...(checked[j.person.id] || {}), s: j.sig, [j.src]: now };
  }
  assert.deepEqual(got, ['x:insee', 'x:wt', 'x:oa', 'x:wd']);
  assert.ok(A.verifyJob(s, checked, now + 181 * 86400000, {}, {}));
});

test('corrections proposées : date d’une source, inversion, décès oublié ; refus retenu', () => {
  const { GenCross: C } = ctx(), p = P(), s = st(p);
  const x = C.fact(p, 'insee', 'i', F({ deces: { date: '1981-05-05', lieu: '' } }));
  const f = C.fix(s, p, [x], []);
  assert.deepEqual(plain(f), { f: 'd', from: '1980-01-02', to: '1981-05-05', sources: ['insee'] });
  assert.equal(C.fix(s, p, [x], [], { 'd|1981-05-05': true }), null);
  assert.equal(C.trust(s, p, [x], '', { 'd|1981-05-05': true }).level, 'confirmee', 'valeur gardée : plus de doute');
  assert.equal(C.fix(s, p, [x, C.fact(p, 'wd', 'w', F())], []), null, 'une source pour, une contre : rien');
  C.applyFix(p, f);
  assert.equal(p.deces.date, '1981-05-05');
  const inv = P({ naissance: { date: '1980', lieu: '' }, deces: { date: '1905', lieu: '' } });
  const g = C.fix(st(inv), inv, [], ['deces-avant']);
  assert.equal(g.f, 'swap');
  C.applyFix(inv, g);
  assert.deepEqual([inv.naissance.date, inv.deces.date], ['1905', '1980']);
  const v = P({ decede: false, naissance: { date: '1880', lieu: '' }, deces: { date: '', lieu: '' } });
  C.applyFix(v, C.fix(st(v), v, [], ['trop-age']));
  assert.equal(v.decede, true);
});
