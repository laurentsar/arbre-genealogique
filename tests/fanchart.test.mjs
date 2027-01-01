import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.mjs';

const F = load(['util.js', 'store.js', 'fanchart.js']).FanChart;
const p = (id, sexe, parentIds = [], x = {}) => ({ id, prenom: 'Jean-Baptiste Marie Joseph', nom: 'Démonstration', sexe, naissance: { date: '1850-01-02' }, deces: { date: '1920' }, parentIds, ...x });

test('éventail : générations limitées à ce qui est lisible sur le papier', () => {
  assert.equal(F.maxGenerations('A4'), 7);
  assert.equal(F.maxGenerations('A3'), 7);
  assert.equal(F.pickGenerationCount(12), 6);
  assert.ok(F.maxGenerations('A2') >= 8);
  assert.ok(F.maxGenerations('A0') >= 9);
  assert.equal(F.paperFor(8), 'A2');
  assert.equal(F.pickGenerationCount(2), 2);
});

test('éventail : tient dans la feuille', () => {
  for (const k of Object.keys(F.PAPERS)) for (let g = 1; g <= 16; g++) {
    const P = F.plan(g, k), bas = P.cy + P.R * Math.sin(22 * Math.PI / 180);
    assert.ok(P.cx - P.R >= 7.9 && P.cy - P.R >= 7.9 && bas <= P.paper.h - 7.9);
    assert.ok(Math.abs(P.rings[g - 1].outer - P.R) < 1e-6);
  }
});

test('éventail : jamais sous la taille lisible, même avec un nom très long', () => {
  for (const k of ['A4', 'A3']) {
    const G = F.maxGenerations(k), P = F.plan(G, k);
    P.rings.forEach((r) => {
      const w = r.arc ? r.inner * r.angle * Math.PI / 180 : r.outer - r.inner - 1.8, h = F.slotHeight(r);
      const b = F.fit(p('a', 'H', [], { nom: 'De La Fictive-Imaginaire du Très Long Nom' }), w, h, 5);
      assert.ok(b.size >= 1.95);
      assert.ok(b.lines.length * b.size <= h + 0.01, 'lignes dans la case');
    });
  }
});

test('éventail : la mère seule connue reste du côté maternel', () => {
  const s = { persons: { m: p('m', 'F'), q: p('q', '?') } };
  const ids = (x) => [...F.parentSlots(s, x)].map((y) => y && y.id);
  assert.deepEqual(ids({ parentIds: ['m'] }), [null, 'm']);
  assert.deepEqual(ids({ parentIds: ['m', 'q'] }), ['q', 'm']);
  assert.deepEqual(ids({ parentIds: [] }), [null, null]);
});

test('éventail : des années jamais coupées', () => {
  const b = F.fit(p('a', 'H'), 6, 9, 3.5);
  assert.ok(!b.lines.some((l) => /\d…/.test(l.t)), JSON.stringify(b));
});
