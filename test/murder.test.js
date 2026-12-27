import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnItems, buildEvidence, fakeEvidence, tally, closestTo, fuzzyWindow, CATALOG } from '../src/murder-logic.js';
import { dist, offset } from '../src/geo.js';

const center = { lat: 48.9362, lng: 2.3574 };

test('les objets apparaissent dans la zone', () => {
  const items = spawnItems(300, center, 250);
  assert.equal(items.length, 300);
  for (const it of items) {
    assert.ok(dist(center, it) <= 250, 'objet hors zone');
    assert.ok(CATALOG.some((c) => c.id === it.type));
  }
  const kinds = new Set(items.map((i) => i.kind));
  for (const k of ['weapon', 'poison', 'trap', 'fake']) assert.ok(kinds.has(k), `aucun objet ${k}`);
});

test('indices d’un meurtre à l’arme', () => {
  const ev = buildEvidence({
    victimName: 'Léa', killerName: 'Max', otherSuspect: 'Tom', method: 'weapon',
    item: { name: 'Corde', icon: '🪢', cat: 'strangulation', pickedAt: Date.UTC(2026, 0, 1, 14, 2) },
    diedAt: Date.UTC(2026, 0, 1, 14, 31), lat: center.lat, lng: center.lng, delayMin: 5,
  });
  assert.equal(ev.length, 3);
  assert.match(ev[0].text, /strangulation/);
  assert.match(ev[0].text, /Léa/);
  assert.ok(ev.every((e) => e.real));
  assert.match(ev[2].text, /Max/);
  assert.match(ev[2].text, /Tom/);
  assert.ok(dist(center, ev[1]) <= 16);
  const w = dist(center, ev[2]);
  assert.ok(w >= 39 && w <= 121, `témoin à ${w} m`);
});

test('indices d’un empoisonnement', () => {
  const ev = buildEvidence({
    victimName: 'Léa', killerName: 'Max', method: 'poison', delayMin: 5,
    item: { name: 'Arsenic', icon: '🧪', cat: 'poison' },
    givenAt: Date.UTC(2026, 0, 1, 14, 0), diedAt: Date.UTC(2026, 0, 1, 14, 5), lat: center.lat, lng: center.lng,
  });
  assert.equal(ev.length, 2); // pas d'autre suspect → pas de témoignage
  assert.match(ev[0].text, /empoisonnement/);
  assert.match(ev[1].text, /administré/);
});

test('fausse piste', () => {
  const f = fakeEvidence({ tpl: 1, lat: 1, lng: 2 }, 'Tom');
  assert.equal(f.real, false);
  assert.match(f.text, /Tom/);
});

test('fourchette horaire floue', () => {
  const t = new Date(2026, 0, 1, 14, 32).getTime();
  assert.equal(fuzzyWindow(t), 'entre 14:25 et 14:40');
});

test('vote : majorité, égalité, blanc, aléatoire', () => {
  const cands = ['a', 'b', 'c', 'd'];
  let r = tally(cands, { a: 'b', b: 'c', c: 'b', d: 'b' }, 'blank', cands);
  assert.equal(r.top, 'b');
  assert.equal(r.counts.b, 3);
  r = tally(cands, { a: 'b', b: 'a', c: 'b', d: 'a' }, 'blank', cands);
  assert.equal(r.top, null, 'égalité → personne');
  r = tally(cands, { a: 'b' }, 'blank', cands);
  assert.equal(r.top, 'b');
  assert.equal(r.ballots.c, null);
  r = tally(cands, { a: 'b' }, 'random', cands, () => 0);
  for (const v of ['b', 'c', 'd']) assert.ok(r.ballots[v] && r.ballots[v] !== v, 'vote aléatoire pour soi-même');
  r = tally(cands, {}, 'blank', cands);
  assert.equal(r.top, null);
});

test('joueur le plus proche', () => {
  const snap = { a: offset(center, 10, 0), b: offset(center, 50, 0), k: offset(center, 1, 0) };
  assert.equal(closestTo(center, snap, ['k']), 'a');
});

test('cause retrouvée depuis le catalogue si absente', () => {
  const ev = buildEvidence({ victimName: 'A', killerName: 'B', method: 'weapon', item: { type: 'knife', name: 'Couteau', icon: '🔪' }, diedAt: Date.now(), lat: 0, lng: 0 });
  assert.match(ev[0].text, /tranchant/);
});
