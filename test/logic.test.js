import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODES, approximate } from '../src/approx.js';
import { revealTimes, dueIndex } from '../src/schedule.js';
import { offset, shapeContains, dist } from '../src/geo.js';

const origin = { lat: 48.9362, lng: 2.3574 }; // Saint-Denis
const MIN = 60000;

test('chaque mode contient toujours la vraie position (sauf « en retard »)', () => {
  for (const id of Object.keys(MODES)) {
    if (id === 'delayed' || id === 'surprise') continue;
    const state = {};
    for (let k = 0; k < 500; k++) {
      const pos = offset(origin, (Math.random() - 0.5) * 4000, (Math.random() - 0.5) * 4000);
      const shape = approximate(id, { pos, history: [], now: 30 * MIN, huntAt: 0, endAt: 60 * MIN, origin, state });
      assert.ok(shapeContains(shape, pos), `${id} ne contient pas la position (essai ${k})`);
    }
  }
});

test('« en retard » contient la position d’il y a N minutes', () => {
  const history = [];
  for (let m = 0; m <= 10; m++) history.push({ ...offset(origin, m * 100, 0), t: m * MIN });
  const shape = approximate('delayed', {
    pos: history.at(-1), history, now: 10 * MIN, huntAt: 0, endAt: 60 * MIN, origin, state: {}, params: { delayMin: 3 },
  });
  assert.ok(shapeContains(shape, history[7]));
  assert.ok(!shapeContains(shape, history[10]));
});

test('anti-triangulation : décalage identique si le joueur ne bouge pas', () => {
  const state = {};
  const ctx = { pos: origin, history: [], now: 0, huntAt: 0, endAt: 1, origin, state };
  const a = approximate('circle', ctx), b = approximate('circle', ctx);
  assert.equal(a.lat, b.lat); assert.equal(a.lng, b.lng);
  const c = approximate('circle', { ...ctx, params: { stable: false } });
  const d = approximate('circle', { ...ctx, params: { stable: false } });
  assert.notEqual(c.lat, d.lat);
});

test('cercle qui rétrécit', () => {
  const ctx = (now) => ({ pos: origin, history: [], now, huntAt: 0, endAt: 60 * MIN, origin, state: {} });
  assert.equal(approximate('shrink', ctx(0)).r, 500);
  assert.equal(approximate('shrink', ctx(60 * MIN)).r, 50);
});

test('calendrier : 10 % du restant puis chaque minute sous 10 min', () => {
  const t = revealTimes(0, 60 * MIN);
  assert.equal(t[0], 0);
  assert.equal(t[1], 6 * MIN);              // 10 % de 60 min
  assert.equal(t[2], 6 * MIN + 5.4 * MIN);  // 10 % de 54 min
  assert.ok(t.includes(50 * MIN), 'la phase finale démarre pile à 10 min de la fin');
  const finals = t.filter((x) => x >= 50 * MIN);
  assert.deepEqual(finals, [50, 51, 52, 53, 54, 55, 56, 57, 58, 59].map((m) => m * MIN));
  for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1]);
  assert.equal(dueIndex(t, 0), 0);
  assert.equal(dueIndex(t, 6 * MIN + 1), 1);
});

test('calendrier : jamais deux révélations collées, quelle que soit la durée', () => {
  for (let d = 5; d <= 240; d++) {
    const t = revealTimes(0, d * MIN);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= 0.5 * MIN, `durée ${d} min, écart trop court à l'index ${i}`);
  }
});

test('calendrier fixe', () => {
  const t = revealTimes(0, 30 * MIN, { type: 'fixed', fixedEveryMin: 5, atStart: false });
  assert.deepEqual(t, [5, 10, 15, 20, 25].map((m) => m * MIN));
});

test('sanity distance', () => {
  assert.ok(Math.abs(dist(origin, offset(origin, 300, 400)) - 500) < 2);
});
