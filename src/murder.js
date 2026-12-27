// ─────────────────────────────────────────────────────────────────────────────
// Mode Enquête (façon Danganronpa) : réseau, arbitre du MJ et interface.
//
// Pas de serveur : le téléphone du MJ sert d'ARBITRE. Les joueurs envoient
// des demandes (actions/…) ; seul le MJ, qui lit les positions exactes et les
// secrets, les valide et écrit le résultat. Son appli doit rester ouverte.
// ─────────────────────────────────────────────────────────────────────────────
import * as net from './net.js';
import * as device from './device.js';
import { GameMap, escapeHtml as esc, colorFor } from './map.js';
import { dist } from './geo.js';
import { fmtClock } from './schedule.js';
import {
  DEFAULT_MURDER, CATALOG, catalogById, KIND_LABEL, FAKE_TEMPLATES,
  spawnItems, buildEvidence, fakeEvidence, tally, closestTo, hhmm,
} from './murder-logic.js';

const MIN = 60000;
const FRESH = 2 * MIN; // une position plus vieille est ignorée par l'arbitre
const PHASES = {
  explore: ['🔍', 'Exploration'],
  investigation: ['🩸', 'Enquête'],
  trial: ['⚖️', 'Procès'],
  vote: ['🗳', 'Vote'],
  verdict: ['⚖️', 'Verdict'],
};
const clean = (o) => JSON.parse(JSON.stringify(o));

export function createMurder(ctx) {
  const { S } = ctx;
  const M = {};
  resetState();

  function resetState() {
    Object.assign(M, {
      started: false, subs: [], voteSub: null, voteKey: null,
      murder: null, items: {}, evidence: {}, presented: {}, priv: {}, myVote: null,
      pos: {}, actions: {}, secret: {}, privAll: {}, votes: {},
      notesSeen: null, presentedSeen: null, pickReq: {}, lastPub: 0,
      queue: Promise.resolve(), processing: new Set(), tickQueued: false,
      drawer: null, voteShownRound: null, verdictClosed: null, deadAck: false,
    });
  }

  // ─── Petits accès ──────────────────────────────────────────────────────────
  const code = () => S.code;
  const cfg = () => ({ ...DEFAULT_MURDER, ...(ctx.st().murder || {}) });
  const host = () => ctx.isHost();
  const hostId = () => S.meta?.host;
  const playerIds = () => Object.keys(S.players).filter((id) => id !== hostId());
  const nameOf = (id) => S.players[id]?.name ?? '?';
  const fresh = (p) => p && net.now() - (p.t || 0) < FRESH;
  const myDead = () => !!(S.players[S.uid]?.dead || M.priv?.status?.dead);
  const deadA = (id) => !!(S.players[id]?.dead || M.privAll[id]?.status?.dead); // vue de l'arbitre
  const aliveA = () => playerIds().filter((id) => !deadA(id));
  const alivePublic = () => playerIds().filter((id) => !S.players[id]?.dead);
  const phaseName = () => M.murder?.phase;
  const act = (type, data) =>
    net.pushTo(code(), 'actions', { uid: S.uid, type, ...data, t: net.serverTime() })
      .catch(() => ctx.toast('Action non envoyée (réseau ?)', 'warn'));

  // ─── Abonnements ───────────────────────────────────────────────────────────
  function start() {
    if (M.started || !code()) return;
    M.started = true;
    const c = code();
    const w = (path, fn) => M.subs.push(net.watch(c, path, fn));
    w('murder', (v) => { M.murder = v; subscribeVotes(); onChange(); });
    w('items', (v) => { M.items = v || {}; drawMap(); });
    w('evidence', (v) => { M.evidence = v || {}; drawMap(); });
    w('presented', (v) => onPresented(v || {}));
    w(`priv/${S.uid}`, (v) => onPriv(v || {}));
    if (host()) {
      w('pos', (v) => { M.pos = v || {}; drawMap(); refreshMjLive(); });
      w('actions', (v) => { M.actions = v || {}; processActions(); });
      w('secret', (v) => { M.secret = v || {}; drawMap(); if (M.drawer === 'mj') drawDrawer(); });
      w('priv', (v) => { M.privAll = v || {}; });
    }
  }

  function subscribeVotes() {
    const round = M.murder?.round;
    const key = `${round}|${host()}`;
    if (!round || key === M.voteKey) return;
    M.voteKey = key;
    M.voteSub?.();
    M.voteSub = host()
      ? net.watch(code(), `votes/${round}`, (v) => { M.votes = v || {}; if (M.drawer === 'mj') drawDrawer(); })
      : net.watch(code(), `votes/${round}/${S.uid}`, (v) => { M.myVote = v; refreshVoteSheet(); });
  }

  function stop() {
    M.subs.forEach((f) => f());
    M.voteSub?.();
    closeSheets();
    resetState();
  }

  function onPriv(v) {
    M.priv = v;
    const notes = v.notes || {};
    if (M.notesSeen === null) M.notesSeen = new Set(Object.keys(notes));
    else {
      for (const [id, n] of Object.entries(notes).sort((a, b) => (a[1].t || 0) - (b[1].t || 0))) {
        if (M.notesSeen.has(id)) continue;
        M.notesSeen.add(id);
        ctx.toast(n.text, n.kind || 'info');
        device.buzz(n.kind === 'alert' ? 'alert' : 'light');
      }
    }
    update();
    if (M.drawer === 'inv') drawDrawer();
  }

  function onPresented(v) {
    const ids = Object.keys(v);
    if (M.presentedSeen === null) M.presentedSeen = new Set(ids);
    else for (const id of ids) {
      if (M.presentedSeen.has(id)) continue;
      M.presentedSeen.add(id);
      if (v[id].by !== S.uid) { ctx.toast(`📣 ${v[id].name} présente une preuve : ${v[id].title}`, 'alert'); device.buzz('warn'); }
    }
    M.presented = v;
    if (M.drawer === 'trial') drawDrawer();
  }

  function onChange() {
    if (S.view === 'murder') { update(); drawMap(); if (M.drawer) drawDrawer(); }
  }

  // ─── Position : publication + ramassage automatique ───────────────────────
  function onPosition() {
    if (S.view !== 'murder') return;
    publishPos();
    autoPickup();
    if (S.map) S.map.setMe(S.pos, host() ? 'hunter' : 'hider');
  }

  function publishPos(force = false) {
    if (!S.pos || !code()) return;
    const t = Date.now();
    if (!force && t - M.lastPub < 5000) return;
    M.lastPub = t;
    net.setAt(code(), `pos/${S.uid}`, { lat: S.pos.lat, lng: S.pos.lng, acc: Math.round(S.pos.acc || 0), t: net.now() }).catch(() => {});
  }

  function autoPickup() {
    if (host() || myDead() || !S.pos || !M.murder) return;
    const c = cfg();
    const ph = phaseName();
    const t = Date.now();
    const reach = c.pickRadius + Math.min(S.pos.acc || 0, 10);
    if (ph === 'explore' || ph === 'investigation') {
      for (const [id, it] of Object.entries(M.items)) {
        if (dist(S.pos, it) <= reach && !(M.pickReq[id] > t - 8000)) { M.pickReq[id] = t; act('pickup', { item: id }); }
      }
    }
    if (ph === 'investigation' || ph === 'trial') {
      const inv = M.priv?.inv || {};
      for (const [id, ev] of Object.entries(M.evidence)) {
        if (inv[`ev_${id}`]) continue;
        if (dist(S.pos, ev) <= reach && !(M.pickReq[`ev_${id}`] > t - 8000)) { M.pickReq[`ev_${id}`] = t; act('collect', { ev: id }); }
      }
    }
  }

  // ─── Boucle (appelée chaque seconde par main.js) ──────────────────────────
  function tick() {
    if (S.view !== 'murder') return;
    publishPos();
    autoPickup();
    update();
    if (host() && !M.tickQueued) {
      M.tickQueued = true;
      M.queue = M.queue.then(arbiterStep).catch((e) => console.warn('[arbitre]', e)).finally(() => { M.tickQueued = false; });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ARBITRE (téléphone du MJ uniquement)
  // ═══════════════════════════════════════════════════════════════════════════
  function writer() {
    const multi = {};
    const c = code();
    return {
      multi,
      note(uid, text, kind = 'info') { multi[`priv/${uid}/notes/${net.newKey(c, `priv/${uid}/notes`)}`] = { t: net.now(), text, kind }; },
      log(text) { multi[`secret/log/${net.newKey(c, 'secret/log')}`] = { t: net.now(), text }; },
      commit() { return Object.keys(multi).length ? net.patch(c, multi) : Promise.resolve(); },
    };
  }

  function processActions() {
    if (!host()) return;
    for (const id of Object.keys(M.actions).sort()) {
      if (M.processing.has(id)) continue;
      M.processing.add(id);
      const a = M.actions[id];
      M.queue = M.queue
        .then(() => handleAction(id, a))
        .catch((e) => console.warn('[arbitre] action', e))
        .finally(() => setTimeout(() => M.processing.delete(id), 15000));
    }
  }

  async function handleAction(id, a) {
    const W = writer();
    W.multi[`actions/${id}`] = null;
    const c = cfg();
    const uid = a?.uid;
    const ph = phaseName();
    const p = M.pos[uid];
    const okPlayer = uid && S.players[uid] && uid !== hostId() && !deadA(uid) && S.meta?.status === 'running';
    const within = (pt, r) => p && fresh(p) && pt && dist(p, pt) <= r + Math.min(p.acc || 0, 15);
    const inv = M.privAll[uid]?.inv || {};
    const sec = M.secret || {};

    if (!okPlayer) return W.commit();

    switch (a.type) {
      case 'pickup': {
        const it = M.items[a.item];
        if (!it || !(ph === 'explore' || ph === 'investigation') || !within(it, c.pickRadius)) break;
        W.multi[`items/${a.item}`] = null;
        W.multi[`priv/${uid}/inv/${a.item}`] = { ...it, pickedAt: net.now() };
        delete M.items[a.item];
        W.note(uid, `🎒 Tu as ramassé : ${it.icon} ${it.name}`);
        W.log(`${nameOf(uid)} ramasse ${it.icon} ${it.name}`);
        break;
      }
      case 'collect': {
        const ev = M.evidence[a.ev];
        const content = sec.evidence?.[a.ev];
        if (!ev || !content || inv[`ev_${a.ev}`] || !(ph === 'investigation' || ph === 'trial') || !within(ev, c.pickRadius)) break;
        W.multi[`priv/${uid}/inv/ev_${a.ev}`] = { kind: 'evidence', icon: content.icon, title: content.title, text: content.text, ev: a.ev, pickedAt: net.now() };
        W.note(uid, `🔎 Indice trouvé : ${content.title}`);
        W.log(`${nameOf(uid)} trouve l’indice « ${content.title} »${content.real === false ? ' (fausse piste)' : ''}`);
        break;
      }
      case 'kill': {
        const item = inv[a.item];
        const target = a.target;
        const tp = M.pos[target];
        const ok = ph === 'explore' && !sec.murder && item && (item.kind === 'weapon' || item.kind === 'poison')
          && target && target !== uid && target !== hostId() && S.players[target] && !deadA(target)
          && p && fresh(p) && tp && fresh(tp)
          && dist(p, tp) <= c.killRadius + Math.min(((p.acc || 0) + (tp.acc || 0)) / 2, 15);
        if (!ok) {
          W.note(uid, 'Ta tentative a échoué : ta cible était hors de portée, ou ce n’est pas possible maintenant.', 'warn');
          W.log(`Tentative ratée de ${nameOf(uid)} sur ${nameOf(target)} (${item?.name ?? 'sans objet'})`);
          break;
        }
        W.multi[`priv/${uid}/inv/${a.item}`] = null;
        const other = suspectNear(p, [uid, target]);
        if (item.kind === 'poison') {
          const t = net.now();
          const murder = clean({
            round: M.murder.round, killer: uid, victim: target, killerName: nameOf(uid), victimName: nameOf(target),
            item, method: 'poison', givenAt: t, dueAt: t + c.poisonDelayMin * MIN, pending: true, found: false,
            otherSuspect: other, delayMin: c.poisonDelayMin, givenLat: p.lat, givenLng: p.lng,
          });
          M.secret.murder = murder;
          W.multi['secret/murder'] = murder;
          W.multi['secret/traps'] = null;
          W.note(uid, `🧪 Poison administré à ${nameOf(target)}. Il fera effet dans ${c.poisonDelayMin} min. Éloigne-toi discrètement.`, 'alert');
          W.log(`☠️ ${nameOf(uid)} empoisonne ${nameOf(target)} (${item.name}) — effet dans ${c.poisonDelayMin} min`);
        } else {
          executeDeath(W, { victim: target, killer: uid, item, method: 'weapon', other });
        }
        break;
      }
      case 'trap': {
        const item = inv[a.item];
        if (ph !== 'explore' || sec.murder || !item || item.kind !== 'trap' || !p || !fresh(p)) {
          W.note(uid, 'Impossible de poser le piège maintenant.', 'warn');
          break;
        }
        const t = net.now();
        W.multi[`priv/${uid}/inv/${a.item}`] = null;
        W.multi[`secret/traps/${net.newKey(code(), 'secret/traps')}`] = clean({
          setter: uid, item: { ...item, setAt: t }, lat: p.lat, lng: p.lng, armAt: t + c.trapArmSec * 1000,
          other: suspectNear(p, [uid]),
        });
        W.note(uid, `${item.icon} Piège posé ici. Il sera armé dans ${c.trapArmSec} s. Éloigne-toi !`, 'alert');
        W.log(`${nameOf(uid)} pose un piège (${item.name})`);
        break;
      }
      case 'fake': {
        const item = inv[a.item];
        const tpl = Number(a.tpl);
        if (!item || item.kind !== 'fake' || !S.players[a.accused] || a.accused === hostId() || !(tpl >= 0 && tpl < FAKE_TEMPLATES.length)
          || !p || !fresh(p) || !['explore', 'investigation', 'trial'].includes(ph)) {
          W.note(uid, 'Impossible de créer la fausse piste maintenant.', 'warn');
          break;
        }
        W.multi[`priv/${uid}/inv/${a.item}`] = null;
        const fake = { by: uid, accused: a.accused, tpl, lat: p.lat, lng: p.lng, t: net.now() };
        if (ph === 'explore') {
          W.multi[`secret/fakes/${net.newKey(code(), 'secret/fakes')}`] = fake;
          W.note(uid, '🎭 Fausse piste déposée ici. Elle apparaîtra comme un indice pendant l’enquête.');
        } else {
          placeEvidence(W, fakeEvidence(fake, nameOf(a.accused)));
          W.note(uid, '🎭 Fausse piste déposée ici : elle apparaît déjà comme un indice.');
        }
        W.log(`${nameOf(uid)} crée une fausse piste contre ${nameOf(a.accused)}`);
        break;
      }
      default: break;
    }
    return W.commit();
  }

  function suspectNear(point, exclude) {
    const snap = {};
    for (const id of aliveA()) if (fresh(M.pos[id])) snap[id] = M.pos[id];
    const id = closestTo(point, snap, [...exclude, hostId()]);
    return id ? nameOf(id) : null;
  }

  function executeDeath(W, d) {
    const c = cfg();
    const t = net.now();
    const vp = M.pos[d.victim];
    const at = vp && fresh(vp) ? vp : d.place || vp || M.pos[d.killer] || S.meta.origin;
    const murder = clean({
      round: M.murder.round, killer: d.killer, victim: d.victim, killerName: nameOf(d.killer), victimName: nameOf(d.victim),
      item: d.item, method: d.method, givenAt: d.givenAt ?? t, diedAt: t, lat: at.lat, lng: at.lng,
      otherSuspect: d.other ?? null, pending: false, found: false, delayMin: c.poisonDelayMin,
    });
    M.secret.murder = murder;
    W.multi['secret/murder'] = murder;
    W.multi['secret/traps'] = null;
    W.multi[`priv/${d.victim}/status`] = { dead: true, t, stay: c.victim === 'stay' };
    const how = d.method === 'poison' ? 'empoisonné·e' : d.method === 'trap' ? 'tué·e par un piège' : 'tué·e';
    W.note(d.victim, `💀 Tu as été ${how}. Ne dis rien à personne. ${c.victim === 'stay'
      ? 'Reste où tu es jusqu’à ce qu’on découvre ton corps.'
      : 'Tu peux t’éloigner discrètement : ton corps reste là où tu es mort·e.'}`, 'alert');
    W.note(d.killer, `🩸 ${nameOf(d.victim)} est mort·e. Ne te fais pas prendre…`, 'alert');
    W.log(`💀 ${nameOf(d.victim)} meurt — ${d.method === 'trap' ? 'piège' : d.method} : ${d.item.name} (tueur : ${nameOf(d.killer)})`);
  }

  function placeEvidence(W, e) {
    const id = net.newKey(code(), 'evidence');
    W.multi[`evidence/${id}`] = { lat: e.lat, lng: e.lng };
    W.multi[`secret/evidence/${id}`] = clean({ icon: e.icon, title: e.title, text: e.text, real: e.real !== false, mj: !!e.mj });
    M.evidence[id] = { lat: e.lat, lng: e.lng };
    return id;
  }

  async function arbiterStep() {
    if (!host() || !M.murder || S.meta?.status !== 'running') return;
    const m = M.murder;
    const sec = M.secret || {};
    const c = cfg();
    const t = net.now();

    // 1. Objets de la manche
    if (m.phase === 'explore' && sec.spawned !== m.round && S.meta.origin) {
      const W = writer();
      for (const it of spawnItems(c.itemsPerRound, S.meta.origin, m.zone)) W.multi[`items/${net.newKey(code(), 'items')}`] = it;
      W.multi['secret/spawned'] = m.round;
      M.secret.spawned = m.round;
      W.log(`Manche ${m.round} : ${c.itemsPerRound} objets apparaissent`);
      return W.commit();
    }
    // 2. Poison qui fait effet
    if (sec.murder?.pending && t >= sec.murder.dueAt) {
      const W = writer();
      const pm = sec.murder;
      executeDeath(W, {
        victim: pm.victim, killer: pm.killer, item: pm.item, method: 'poison', givenAt: pm.givenAt,
        other: pm.otherSuspect, place: M.pos[pm.victim] || { lat: pm.givenLat, lng: pm.givenLng },
      });
      return W.commit();
    }
    // 3. Pièges
    if (m.phase === 'explore' && !sec.murder && sec.traps) {
      for (const tr of Object.values(sec.traps)) {
        if (t < tr.armAt) continue;
        for (const id of aliveA()) {
          const p = M.pos[id];
          if (id === tr.setter || !fresh(p)) continue;
          if (dist(p, tr) <= c.trapRadius + Math.min(p.acc || 0, 10)) {
            const W = writer();
            executeDeath(W, { victim: id, killer: tr.setter, item: tr.item, method: 'trap', givenAt: tr.armAt, other: tr.other });
            return W.commit();
          }
        }
      }
    }
    // 4. Découverte du corps
    if (m.phase === 'explore' && sec.murder && !sec.murder.pending && !sec.murder.found) {
      const { killer, victim } = sec.murder;
      const eligible = aliveA().filter((id) => id !== killer && id !== victim);
      const need = Math.min(c.discoverers, eligible.length);
      if (need >= 1) {
        const near = eligible.filter((id) => fresh(M.pos[id]) && dist(M.pos[id], sec.murder) <= c.discoverRadius + Math.min(M.pos[id].acc || 0, 15));
        if (near.length >= need) return startInvestigation(near.map(nameOf));
      }
    }
    // 5. Fin du vote
    if (m.phase === 'vote') {
      const voters = alivePublic();
      const allVoted = voters.length > 0 && voters.every((v) => M.votes?.[v]);
      if (t >= m.voteEnd || allVoted) return closeVote();
    }
  }

  async function startInvestigation(byNames) {
    const sec = M.secret || {};
    const md = sec.murder;
    if (!md || md.found) return;
    const W = writer();
    const evs = buildEvidence(md);
    for (const f of Object.values(sec.fakes || {})) evs.push(fakeEvidence(f, nameOf(f.accused)));
    for (const e of evs) placeEvidence(W, e);
    W.multi['secret/murder/found'] = true;
    W.multi['secret/fakes'] = null;
    M.secret.murder.found = true;
    W.multi['murder/phase'] = 'investigation';
    W.multi['murder/body'] = { lat: md.lat, lng: md.lng, victim: md.victim, name: md.victimName, foundAt: net.now(), by: byNames.join(', ') };
    W.multi[`players/${md.victim}/dead`] = true;
    W.log(`🩸 Corps découvert par ${byNames.join(', ')}`);
    await W.commit();
    net.addEvent(code(), `🩸 Le corps de ${md.victimName} a été découvert par ${byNames.join(' et ')} ! L’enquête commence : cherchez les indices 🔎.`, 'alert');
  }

  async function closeVote() {
    const m = M.murder;
    const md = M.secret?.murder;
    const c = cfg();
    const voters = alivePublic();
    const r = tally(voters, M.votes || {}, c.nonVoter, voters);
    const found = !!md && r.top === md.killer;
    const counts = Object.entries(r.counts).map(([id, n]) => ({ id, name: nameOf(id), n })).sort((a, b) => b.n - a.n);
    const result = clean({
      round: m.round, found, killer: md?.killer ?? null, killerName: md?.killerName ?? '?', victimName: md?.victimName ?? '?',
      top: r.top, topName: r.top ? nameOf(r.top) : null, counts,
      blanks: voters.filter((v) => !r.ballots[v]).length,
      auto: voters.filter((v) => !M.votes?.[v]).length, rule: c.nonVoter, voters: voters.length,
      how: md ? `${md.item.icon} ${md.item.name} (${md.method === 'poison' ? 'poison' : md.method === 'trap' ? 'piège' : 'arme'})` : '',
    });
    const W = writer();
    W.multi['murder/phase'] = 'verdict';
    W.multi['murder/result'] = result;
    if (found) {
      W.multi[`players/${md.killer}/dead`] = true;
      W.multi[`players/${md.killer}/executed`] = true;
    } else {
      W.multi['meta/status'] = 'ended';
      W.multi['meta/endReason'] = 'killerWins';
      W.multi['meta/endedAt'] = net.now();
    }
    W.log(`🗳 Vote : ${r.top ? nameOf(r.top) : 'aucune majorité'} — ${found ? 'coupable démasqué' : 'le tueur gagne'}`);
    await W.commit();
    net.addEvent(code(), found
      ? `⚖️ Verdict : ${md.killerName} était bien le coupable !`
      : `⚖️ Verdict : ${r.top ? `${nameOf(r.top)} était innocent·e` : 'aucune majorité'}… Le vrai coupable, ${md?.killerName ?? '?'}, l’emporte !`, 'alert');
  }

  // ─── Actions du MJ ────────────────────────────────────────────────────────
  async function nextRound() {
    const alive = alivePublic();
    if (alive.length < 3) {
      await net.setMeta(code(), { status: 'ended', endReason: 'survivorsWin', endedAt: net.now() });
      net.addEvent(code(), '🎉 Il ne reste plus assez de joueurs pour un nouveau meurtre : les survivants l’emportent !', 'alert');
      return;
    }
    const m = M.murder;
    const c = cfg();
    const zone = Math.round(m.zone * (1 + c.zoneGrowth / 100));
    await net.patch(code(), {
      'murder/round': m.round + 1, 'murder/phase': 'explore', 'murder/zone': zone, 'murder/roundAt': net.now(),
      'murder/body': null, 'murder/trial': null, 'murder/docs': null, 'murder/voteEnd': null, 'murder/result': null,
      'secret/murder': null, 'secret/traps': null, 'secret/fakes': null, 'secret/evidence': null, 'secret/docs': null,
      evidence: null, presented: null,
    });
    net.addEvent(code(), `🔁 Manche ${m.round + 1} : la zone s’agrandit (${zone} m) et de nouveaux objets apparaissent.`, 'alert');
  }

  async function startTrial(place) {
    const docs = M.secret?.docs || null;
    await net.patch(code(), {
      'murder/phase': 'trial',
      'murder/trial': { place, lat: S.pos?.lat ?? S.meta.origin.lat, lng: S.pos?.lng ?? S.meta.origin.lng, at: net.now() },
      'murder/docs': docs,
    });
    net.addEvent(code(), `⚖️ Procès ! Rendez-vous : ${place}`, 'alert');
  }

  async function startVote() {
    const c = cfg();
    await net.patch(code(), { 'murder/phase': 'vote', 'murder/voteEnd': net.now() + c.voteMin * MIN });
    net.addEvent(code(), `🗳 Le vote commence : ${c.voteMin} min pour désigner le coupable.`, 'alert');
  }

  async function mjAddClue(title, text) {
    if (!S.pos) return ctx.toast('Il faut ton GPS pour placer un indice.', 'warn');
    const W = writer();
    placeEvidence(W, { lat: S.pos.lat, lng: S.pos.lng, icon: '📜', title, text, real: true, mj: true });
    W.log(`MJ : indice « ${title} » placé`);
    await W.commit();
    ctx.toast('Indice placé à ta position.');
  }

  async function mjAddDoc(title, text) {
    await net.setAt(code(), `secret/docs/${net.newKey(code(), 'secret/docs')}`, { title, text });
    ctx.toast('Document ajouté : il sera distribué au début du procès.');
  }

  async function mjPlaceItem(type) {
    if (!S.pos) return ctx.toast('Il faut ton GPS pour placer un objet.', 'warn');
    const c = catalogById[type];
    await net.setAt(code(), `items/${net.newKey(code(), 'items')}`, { type: c.id, kind: c.kind, name: c.name, icon: c.icon, cat: c.cat, lat: S.pos.lat, lng: S.pos.lng });
    ctx.toast(`${c.icon} ${c.name} placé à ta position.`);
  }

  async function mjSpawnMore(n) {
    const W = writer();
    for (const it of spawnItems(n, S.meta.origin, M.murder.zone)) W.multi[`items/${net.newKey(code(), 'items')}`] = it;
    W.log(`MJ : ${n} objets ajoutés`);
    await W.commit();
  }

  // ─── Lancement / remise à zéro (appelés par main.js) ──────────────────────
  async function resetNodes() {
    await net.patch(code(), {
      pos: null, actions: null, priv: null, secret: null, murder: null, items: null,
      evidence: null, presented: null, votes: null,
    });
  }

  async function startGame() {
    const c = cfg();
    const t = net.now();
    const patch = {};
    for (const id of Object.keys(S.players)) {
      const isMj = id === hostId();
      Object.assign(patch, {
        [`players/${id}/role`]: isMj ? 'hunter' : 'hider', [`players/${id}/startRole`]: isMj ? 'hunter' : 'hider',
        [`players/${id}/caught`]: false, [`players/${id}/dead`]: null, [`players/${id}/executed`]: null,
        [`players/${id}/outOfZone`]: false,
      });
    }
    await resetNodes();
    await net.resetForReplay(code());
    await net.patch(code(), patch);
    await net.patch(code(), {
      'murder': { round: 1, phase: 'explore', zone: c.zoneStart, roundAt: t },
      'meta/status': 'running', 'meta/startAt': t, 'meta/huntAt': t, 'meta/endAt': t, 'meta/bonus': 0,
      'meta/endedAt': null, 'meta/endReason': null,
      'meta/origin': { lat: S.pos.lat, lng: S.pos.lng },
    });
    net.addEvent(code(), '🔪 La partie commence. Ramassez des objets… et méfiez-vous de tout le monde.', 'alert');
  }

  async function replay() {
    const patch = {};
    for (const id of Object.keys(S.players)) Object.assign(patch, { [`${id}/dead`]: null, [`${id}/executed`]: null });
    await net.setPlayers(code(), patch);
    await resetNodes();
    await net.clearChat(code()).catch(() => {});
    await net.setMeta(code(), { status: 'lobby' });
  }

  function summary(s) {
    const c = { ...DEFAULT_MURDER, ...(s.murder || {}) };
    return `<dl class="summary">
      <dt>Mode</dt><dd><b>🔪 Enquête</b> — un meurtre par manche, enquête, procès et vote</dd>
      <dt>Zone</dt><dd>${c.zoneStart} m autour du MJ, +${c.zoneGrowth} % à chaque manche</dd>
      <dt>Objets</dt><dd>${c.itemsPerRound} par manche · ramassage à ${c.pickRadius} m</dd>
      <dt>Meurtre</dt><dd>à ${c.killRadius} m de la cible · poison en ${c.poisonDelayMin} min · pièges armés en ${c.trapArmSec} s</dd>
      <dt>Corps</dt><dd>${c.victim === 'stay' ? 'la victime reste sur place' : 'corps virtuel, la victime peut partir'} · découvert par ${c.discoverers} joueur(s)</dd>
      <dt>Vote</dt><dd>${c.voteMin} min · non-votants : ${c.nonVoter === 'random' ? 'vote aléatoire' : 'vote blanc'}</dd>
    </dl>`;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // INTERFACE
  // ═══════════════════════════════════════════════════════════════════════════
  function render() {
    start();
    S.view = 'murder';
    ctx.$app.innerHTML = `
    <div class="game murder">
      <div id="map"></div>
      <header class="hud">
        <div class="hud-main">
          <span class="badge" id="mRole"></span>
          <div class="timer"><small id="mPhaseLabel"></small><b id="mPhase">…</b></div>
          <span class="gps" id="gps"></span>
        </div>
        <div class="hud-sub"><span id="mInfo"></span><span id="mRound"></span></div>
      </header>
      <div class="banner hidden" id="mBanner"></div>
      <div class="dead-overlay hidden" id="mDead"></div>
      <button class="icon-btn round fab" id="recenter" aria-label="Me centrer">◎</button>
      <div class="dock">
        <button class="icon-btn round hidden" id="invBtn" aria-label="Inventaire">🎒<span class="badge-count hidden" id="invCount"></span></button>
        <button class="icon-btn round" id="chatBtn" aria-label="Chat">💬<span class="badge-count" data-chat-badge="all"></span></button>
        <button class="icon-btn round hidden" id="trialBtn" aria-label="Procès">⚖️</button>
        ${host() ? '<button class="icon-btn round mj-btn" id="mjBtn" aria-label="Outils du MJ">👑</button>' : ''}
        <button class="icon-btn round" id="menuBtn" aria-label="Menu">⋮</button>
      </div>
      <div class="drawer hidden" id="drawer"></div>
      <div class="endcard hidden" id="endcard"></div>
    </div>`;
    if (!device.isNative && !S.keepAwake) { S.keepAwake = true; device.setKeepAwake(true); }
    S.map = new GameMap(ctx.$app.querySelector('#map'));
    S.map.invalidate();
    const q = (s) => ctx.$app.querySelector(s);
    q('#recenter').onclick = () => S.map.recenter(S.pos);
    q('#invBtn').onclick = () => toggleDrawer('inv');
    q('#chatBtn').onclick = () => ctx.openChat();
    q('#trialBtn').onclick = () => toggleDrawer('trial');
    q('#mjBtn')?.addEventListener('click', () => toggleDrawer('mj'));
    q('#menuBtn').onclick = () => toggleDrawer('menu');
    ctx.refreshGps();
    ctx.refreshChatBadges();
    if (S.pos) { S.map.setMe(S.pos, host() ? 'hunter' : 'hider'); publishPos(true); }
    update();
    drawMap();
  }

  function update() {
    if (S.view !== 'murder') return;
    const q = (s) => ctx.$app.querySelector(s);
    if (!q('#mPhase')) return;
    const m = M.murder;
    const ended = S.meta?.status === 'ended';
    const ph = m?.phase;
    const [ico, label] = PHASES[ph] || ['…', 'Chargement'];
    const dead = myDead();
    const t = net.now();

    const role = q('#mRole');
    role.className = `badge ${host() ? 'mj' : dead ? 'dead' : 'hider'}`;
    role.textContent = host() ? '👑 MJ' : dead ? '💀 Mort·e' : '🕵️ Joueur';

    q('#mPhaseLabel').textContent = ended ? 'Partie terminée' : 'Phase';
    q('#mPhase').textContent = ended ? 'Fin' : ph === 'vote' && m.voteEnd ? `🗳 ${fmtClock(Math.max(0, m.voteEnd - t))}` : `${ico} ${label}`;
    q('#mRound').textContent = m ? `Manche ${m.round}` : '';
    const alive = alivePublic().length;
    q('#mInfo').textContent = ended ? '' : ph === 'explore' ? `🎒 Ramasse les objets en marchant dessus · ${alive} en vie`
      : ph === 'investigation' ? `🔎 ${Object.keys(M.evidence).length} indice(s) sur la carte`
        : ph === 'trial' ? `⚖️ ${m.trial?.place ?? ''}`
          : ph === 'vote' ? 'Désigne le coupable' : '';

    // Boutons du dock
    const nInv = Object.keys(M.priv?.inv || {}).length;
    q('#invBtn').classList.toggle('hidden', host());
    q('#invCount').textContent = nInv || '';
    q('#invCount').classList.toggle('hidden', !nInv);
    q('#trialBtn').classList.toggle('hidden', !['trial', 'vote', 'verdict'].includes(ph));

    // Mort : écran plein puis bandeau
    const deadEl = q('#mDead');
    const showDeadOverlay = dead && !host() && !ended && !M.deadAck;
    deadEl.classList.toggle('hidden', !showDeadOverlay);
    if (!showDeadOverlay) delete deadEl.dataset.ready;
    if (showDeadOverlay && !deadEl.dataset.ready) {
      deadEl.dataset.ready = '1';
      const stay = M.priv?.status?.stay;
      const found = S.players[S.uid]?.dead;
      deadEl.innerHTML = `<div><b>💀</b><h2>Tu es mort·e</h2>
        <p>${found ? 'Ton corps a été découvert. Tu suis la suite de la partie en spectateur : ne révèle rien sur ton meurtre.'
          : stay ? 'Reste exactement où tu es jusqu’à ce qu’on découvre ton corps. Ne dis rien à personne.'
            : 'Ne dis rien à personne. Ton corps reste là où tu es mort·e : tu peux t’éloigner discrètement.'}</p>
        <button class="btn" id="deadOk">J’ai compris</button></div>`;
      deadEl.querySelector('#deadOk').onclick = () => { M.deadAck = true; update(); };
    }

    // Bandeau d'information
    const banner = q('#mBanner');
    let bannerHtml = '';
    if (!ended && ph === 'trial' && m.trial) bannerHtml = `⚖️ <b>Procès</b> — rendez-vous : ${esc(m.trial.place)}. Présente tes preuves depuis 🎒.`;
    else if (!ended && dead && M.deadAck && !host()) bannerHtml = '💀 Tu es mort·e : tu suis la partie en spectateur.';
    else if (!ended && host() && ph === 'explore' && !M.secret?.murder) bannerHtml = '👑 Arbitre : garde l’appli ouverte, c’est ton téléphone qui valide les actions.';
    banner.classList.toggle('hidden', !bannerHtml);
    if (banner.dataset.html !== bannerHtml) { banner.dataset.html = bannerHtml; banner.innerHTML = `<span>${bannerHtml}</span>`; }

    // Vote
    if (!ended && ph === 'vote' && !host() && !dead && M.voteShownRound !== m.round) { M.voteShownRound = m.round; openVoteSheet(); }
    if (ph !== 'vote') closeSheet('voteSheet');
    else refreshVoteSheet();

    // Verdict / fin
    const endEl = q('#endcard');
    if (ended) renderEnd(endEl);
    else if (ph === 'verdict' && m.result && M.verdictClosed !== m.round) renderVerdict(endEl);
    else endEl.classList.add('hidden');

    if (M.drawer === 'mj' || M.drawer === 'trial') refreshLiveBits();
  }

  function refreshLiveBits() {
    const el = ctx.$app.querySelector('#voteTimer');
    if (el && M.murder?.voteEnd) el.textContent = fmtClock(Math.max(0, M.murder.voteEnd - net.now()));
  }
  function refreshMjLive() { if (M.drawer === 'mj') drawMjPlayersList(); }

  function drawMap() {
    if (!S.map || !M.murder || !S.meta?.origin) return;
    const m = M.murder;
    const c = cfg();
    const isMj = host();
    const sec = M.secret || {};
    S.map.setZone(S.meta.origin, m.zone);
    if (S.pos) S.map.setMe(S.pos, isMj ? 'hunter' : 'hider');

    const objs = [];
    for (const it of Object.values(M.items)) objs.push({ ...it, label: isMj ? it.name : null, cls: 'item' });
    const showEv = ['investigation', 'trial', 'vote', 'verdict'].includes(m.phase);
    if (showEv) {
      const inv = M.priv?.inv || {};
      for (const [id, e] of Object.entries(M.evidence)) {
        const content = sec.evidence?.[id];
        objs.push({
          lat: e.lat, lng: e.lng, icon: '🔎', cls: inv[`ev_${id}`] ? 'ev done' : 'ev',
          label: isMj && content ? `${content.title}${content.real === false ? ' (fausse)' : ''}` : null,
        });
      }
    }
    if (m.body) objs.push({ lat: m.body.lat, lng: m.body.lng, icon: '💀', label: m.body.name, cls: 'body', z: 500 });
    else if (isMj && sec.murder && !sec.murder.pending) objs.push({ lat: sec.murder.lat, lng: sec.murder.lng, icon: '💀', label: `${sec.murder.victimName} (secret)`, cls: 'body secret', z: 500 });
    if (m.trial) objs.push({ lat: m.trial.lat, lng: m.trial.lng, icon: '⚖️', label: m.trial.place, cls: 'trial', z: 600 });
    const areas = [];
    if (isMj) {
      for (const tr of Object.values(sec.traps || {})) {
        objs.push({ lat: tr.lat, lng: tr.lng, icon: tr.item?.icon || '🪤', label: `Piège de ${nameOf(tr.setter)}`, cls: 'secret' });
        areas.push({ lat: tr.lat, lng: tr.lng, r: c.trapRadius, color: '#ff4d5e', dash: '4 4' });
      }
      for (const f of Object.values(sec.fakes || {})) objs.push({ lat: f.lat, lng: f.lng, icon: '🎭', label: `Fausse piste → ${nameOf(f.accused)}`, cls: 'secret' });
      if (sec.murder && !sec.murder.pending && !sec.murder.found) areas.push({ lat: sec.murder.lat, lng: sec.murder.lng, r: c.discoverRadius, color: '#ffc83d', dash: '6 6' });
    }
    S.map.setMarkers('objects', objs);
    S.map.setAreas(areas);

    // Le MJ voit tous les joueurs
    const people = [];
    if (isMj) {
      const killer = sec.murder?.killer;
      for (const id of playerIds()) {
        const p = M.pos[id];
        if (!p) continue;
        const stale = !fresh(p);
        people.push({
          lat: p.lat, lng: p.lng, z: 1000,
          icon: deadA(id) ? '💀' : `<span class="pdot" style="background:${colorFor(id)}"></span>`,
          label: `${nameOf(id)}${id === killer ? ' 🔪' : ''}${stale ? ' (GPS ancien)' : ''}`,
          cls: `person${id === killer ? ' killer' : ''}${stale ? ' stale' : ''}`,
        });
      }
    }
    S.map.setMarkers('people', people);
  }

  // ─── Tiroirs ───────────────────────────────────────────────────────────────
  function toggleDrawer(kind) {
    M.drawer = M.drawer === kind ? null : kind;
    drawDrawer();
  }

  function drawDrawer() {
    const el = ctx.$app.querySelector('#drawer');
    if (!el) return;
    el.classList.toggle('hidden', !M.drawer);
    if (!M.drawer) return;
    if (M.drawer === 'inv') drawInventory(el);
    else if (M.drawer === 'trial') drawTrial(el);
    else if (M.drawer === 'mj') drawMj(el);
    else drawMenu(el);
  }

  function drawInventory(el) {
    const inv = Object.entries(M.priv?.inv || {}).sort((a, b) => (a[1].pickedAt || 0) - (b[1].pickedAt || 0));
    const objects = inv.filter(([, it]) => it.kind !== 'evidence');
    const clues = inv.filter(([, it]) => it.kind === 'evidence');
    const ph = phaseName();
    const canAct = !myDead() && S.meta?.status === 'running';
    const notes = Object.values(M.priv?.notes || {}).sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 8);
    const presentedEv = new Set(Object.values(M.presented).filter((p) => p.by === S.uid).map((p) => p.ev));
    el.innerHTML = `<h3>🎒 Inventaire</h3>
      ${objects.length ? `<ul class="inv">${objects.map(([id, it]) => `
        <li><span class="inv-ico">${it.icon}</span><span class="inv-txt"><b>${esc(it.name)}</b><small>${KIND_LABEL[it.kind] || ''}</small></span>
          ${canAct && ph === 'explore' && (it.kind === 'weapon' || it.kind === 'poison') ? `<button class="btn tiny" data-use="${id}">Utiliser</button>` : ''}
          ${canAct && ph === 'explore' && it.kind === 'trap' ? `<button class="btn tiny" data-trap="${id}">Poser ici</button>` : ''}
          ${canAct && it.kind === 'fake' && ['explore', 'investigation', 'trial'].includes(ph) ? `<button class="btn tiny" data-fake="${id}">Utiliser</button>` : ''}
        </li>`).join('')}</ul>` : '<p class="muted small">Aucun objet. Marche sur les objets de la carte pour les ramasser.</p>'}
      <h4>🔎 Indices</h4>
      ${clues.length ? `<ul class="inv clues">${clues.map(([id, it]) => `
        <li><span class="inv-ico">${it.icon}</span><span class="inv-txt"><b>${esc(it.title)}</b><small class="clue-text">${esc(it.text)}</small></span>
          ${canAct && ph === 'trial' ? (presentedEv.has(it.ev) ? '<span class="tag">présentée</span>' : `<button class="btn tiny" data-present="${id}">Présenter</button>`) : ''}
        </li>`).join('')}</ul>` : `<p class="muted small">${['investigation', 'trial'].includes(ph) ? 'Va sur les 🔎 de la carte pour récupérer les indices.' : 'Les indices apparaissent quand un corps est découvert.'}</p>`}
      ${notes.length ? `<h4>📜 Journal</h4><ul class="notes">${notes.map((n) => `<li><time>${hhmm(n.t)}</time> ${esc(n.text)}</li>`).join('')}</ul>` : ''}`;

    el.querySelectorAll('[data-use]').forEach((b) => b.onclick = () => {
      const it = M.priv.inv[b.dataset.use];
      pickPlayer(`${it.icon} Utiliser ${it.name.toLowerCase()} sur…`, 'Il faut être à moins de ' + cfg().killRadius + ' m de ta cible. Personne ne saura que tu as essayé.', (target) => {
        ctx.confirmBox(`Utiliser ${it.name.toLowerCase()} sur ${nameOf(target)} ?`, () => { act('kill', { item: b.dataset.use, target }); toggleDrawer(null); });
      });
    });
    el.querySelectorAll('[data-trap]').forEach((b) => b.onclick = () => {
      const it = M.priv.inv[b.dataset.trap];
      ctx.confirmBox(`Poser ${it.name.toLowerCase()} ici ? Il s’armera dans ${cfg().trapArmSec} s et tuera la première personne qui passera à moins de ${cfg().trapRadius} m (sauf toi).`, () => { act('trap', { item: b.dataset.trap }); toggleDrawer(null); });
    });
    el.querySelectorAll('[data-fake]').forEach((b) => b.onclick = () => {
      pickPlayer('🎭 Qui veux-tu accuser ?', 'La fausse piste sera déposée à ta position actuelle.', (accused) => {
        pickOption('🎭 Quel genre de fausse piste ?', FAKE_TEMPLATES.map((tp, i) => ({ value: String(i), label: `${tp.icon} ${tp.title}`, sub: tp.text.replace('{accused}', nameOf(accused)) })), (tpl) => {
          act('fake', { item: b.dataset.fake, accused, tpl: Number(tpl) });
          toggleDrawer(null);
        });
      }, { includeSelf: false, includeDead: true });
    });
    el.querySelectorAll('[data-present]').forEach((b) => b.onclick = () => {
      const it = M.priv.inv[b.dataset.present];
      ctx.confirmBox(`Présenter « ${it.title} » à tout le monde ?`, async () => {
        await net.pushTo(code(), 'presented', { by: S.uid, name: S.players[S.uid]?.name || S.name, ev: it.ev, icon: it.icon, title: it.title, text: it.text, t: net.serverTime() })
          .catch(() => ctx.toast('Impossible de présenter la preuve.', 'warn'));
        ctx.toast('Preuve présentée.');
        drawDrawer();
      });
    });
  }

  function drawTrial(el) {
    const m = M.murder || {};
    const docs = Object.values(m.docs || {});
    const pres = Object.values(M.presented).sort((a, b) => (a.t || 0) - (b.t || 0));
    const canVote = m.phase === 'vote' && !host() && !myDead();
    el.innerHTML = `<h3>⚖️ Procès</h3>
      ${m.trial ? `<p>📍 <b>${esc(m.trial.place)}</b> <button class="btn tiny ghost" id="goTrial">Voir sur la carte</button></p>` : ''}
      ${m.body ? `<p class="muted small">Victime : <b>${esc(m.body.name)}</b> · découverte par ${esc(m.body.by)}</p>` : ''}
      ${m.phase === 'vote' ? `<p class="vote-line">🗳 Vote en cours — <b id="voteTimer">${fmtClock(Math.max(0, (m.voteEnd || 0) - net.now()))}</b>
        ${canVote ? '<button class="btn tiny" id="openVote">Voter</button>' : ''}</p>` : ''}
      <h4>📜 Documents du MJ</h4>
      ${docs.length ? `<ul class="inv clues">${docs.map((d) => `<li><span class="inv-ico">📜</span><span class="inv-txt"><b>${esc(d.title)}</b><small class="clue-text">${esc(d.text)}</small></span></li>`).join('')}</ul>`
        : '<p class="muted small">Aucun document.</p>'}
      <h4>🔎 Preuves présentées</h4>
      ${pres.length ? `<ul class="inv clues">${pres.map((p) => `<li><span class="inv-ico">${p.icon}</span><span class="inv-txt"><b>${esc(p.title)}</b><small class="clue-text">${esc(p.text)}</small><small>présentée par ${esc(p.name)}</small></span></li>`).join('')}</ul>`
        : '<p class="muted small">Personne n’a encore présenté de preuve. Les preuves ne sont visibles que si quelqu’un les présente (depuis 🎒).</p>'}
      ${m.phase === 'trial' && !host() && !myDead() ? '<button class="btn wide" id="toInv">🎒 Présenter une preuve</button>' : ''}`;
    el.querySelector('#goTrial')?.addEventListener('click', () => { S.map.recenter(m.trial); toggleDrawer(null); });
    el.querySelector('#openVote')?.addEventListener('click', openVoteSheet);
    el.querySelector('#toInv')?.addEventListener('click', () => toggleDrawer('inv'));
  }

  function drawMenu(el) {
    const rows = playerIds().map((id) => {
      const p = S.players[id];
      return `<li class="${p.online === false ? 'offline' : ''}"><span class="dot" style="background:${colorFor(id)}"></span>
        <span class="pname">${esc(p.name)}${id === S.uid ? ' <span class="tag you">toi</span>' : ''}${p.online === false ? ' <span class="tag">déconnecté</span>' : ''}</span>
        <span class="pstate">${p.executed ? '⚖️ condamné·e' : p.dead ? '💀 mort·e' : '🕵️ en vie'}</span></li>`;
    }).join('');
    el.innerHTML = `<h3>Menu</h3>
      <label class="toggle"><input type="checkbox" id="awake" ${S.keepAwake ? 'checked' : ''}><span class="sw"></span>
        <span class="tl">Garder l’écran allumé<small>${host() ? 'Recommandé pour le MJ : ton téléphone arbitre la partie.' : 'Utile si ton téléphone coupe le GPS en arrière-plan.'}</small></span></label>
      <h4>Joueurs</h4><ul class="players">${rows}</ul>
      <p class="muted small">MJ : <b>${esc(nameOf(hostId()))}</b> (ne joue pas) · Code : <b>${esc(S.code)}</b></p>
      ${ctx.summaryHtml()}
      <button class="btn wide ghost" id="quit">Quitter la partie</button>`;
    el.querySelector('#awake').onchange = (e) => { S.keepAwake = e.target.checked; device.setKeepAwake(S.keepAwake); };
    el.querySelector('#quit').onclick = () => ctx.confirmBox(host() && S.meta?.status === 'running'
      ? 'Tu es l’arbitre : si tu quittes, plus aucune action ne sera validée. Quitter quand même ?' : 'Quitter la partie ?', ctx.leave);
  }

  function drawMj(el) {
    const m = M.murder || {};
    const sec = M.secret || {};
    const md = sec.murder;
    const ph = m.phase;
    const log = Object.values(sec.log || {}).sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 14);
    const nDocs = Object.keys(sec.docs || {}).length;
    const voters = alivePublic();
    const nVotes = voters.filter((v) => M.votes?.[v]).length;
    el.innerHTML = `<h3>👑 MJ — manche ${m.round ?? '?'} · ${(PHASES[ph] || ['', ''])[1]}</h3>
      <div class="secret-box">
        ${md ? `<p><b>🔪 Tueur :</b> ${esc(md.killerName)} · <b>💀 Victime :</b> ${esc(md.victimName)}</p>
          <p><b>Méthode :</b> ${md.item?.icon ?? ''} ${esc(md.item?.name ?? '')} (${md.method === 'poison' ? 'poison' : md.method === 'trap' ? 'piège' : 'arme'})</p>
          <p><b>Heure :</b> ${md.pending ? `poison donné à ${hhmm(md.givenAt)}, effet à ${hhmm(md.dueAt)}` : `${hhmm(md.diedAt)}`}${md.otherSuspect ? ` · <b>autre suspect proche :</b> ${esc(md.otherSuspect)}` : ''}</p>
          <p><b>État :</b> ${md.pending ? '🧪 poison en cours' : md.found ? '🩸 corps découvert' : '💀 corps pas encore découvert'}</p>`
        : '<p>Aucun meurtre pour l’instant dans cette manche.</p>'}
      </div>
      <h4>Actions</h4>
      <div class="mj-actions">
        ${ph === 'explore' ? `
          <button class="btn" id="placeItem">📍 Placer un objet ici</button>
          <button class="btn" id="spawnMore">➕ 4 objets au hasard</button>
          ${md && !md.pending && !md.found ? '<button class="btn" id="forceFind">🩸 Déclencher la découverte</button>' : ''}` : ''}
        ${['investigation', 'trial'].includes(ph) ? '<button class="btn" id="addClue">🔎 Placer un indice ici</button>' : ''}
        ${['explore', 'investigation'].includes(ph) ? `<button class="btn" id="addDoc">📜 Document pour le procès (${nDocs})</button>` : ''}
        ${ph === 'investigation' ? '<button class="btn primary" id="startTrial">⚖️ Lancer le procès</button>' : ''}
        ${ph === 'trial' ? '<button class="btn primary" id="startVote">🗳 Arrêter le procès et passer au vote</button>' : ''}
        ${ph === 'vote' ? `<p class="vote-line">🗳 ${nVotes}/${voters.length} votes · <b id="voteTimer">${fmtClock(Math.max(0, (m.voteEnd || 0) - net.now()))}</b></p>
          <button class="btn primary" id="closeVote">Clore le vote maintenant</button>` : ''}
        ${ph === 'verdict' && m.result?.found ? '<button class="btn primary" id="nextRound">🔁 Manche suivante</button>' : ''}
      </div>
      <div class="row announce">
        <input id="announce" maxlength="160" placeholder="Annonce à tous les joueurs…" autocomplete="off">
        <button class="btn" id="sendAnnounce" aria-label="Envoyer l’annonce">📢</button>
      </div>
      <h4>Joueurs</h4><ul class="players" id="mjPlayers"></ul>
      <h4>Journal secret</h4>
      ${log.length ? `<ul class="notes">${log.map((l) => `<li><time>${hhmm(l.t)}</time> ${esc(l.text)}</li>`).join('')}</ul>` : '<p class="muted small">Rien pour l’instant.</p>'}
      <button class="btn wide danger" id="stop">Terminer la partie</button>`;
    drawMjPlayersList();
    const on = (sel, fn) => el.querySelector(sel)?.addEventListener('click', fn);
    on('#placeItem', () => pickOption('📍 Quel objet placer à ta position ?', CATALOG.map((c) => ({ value: c.id, label: `${c.icon} ${c.name}`, sub: KIND_LABEL[c.kind] })), mjPlaceItem));
    on('#spawnMore', () => mjSpawnMore(4));
    on('#forceFind', () => ctx.confirmBox('Déclencher la découverte du corps maintenant ?', () => { M.queue = M.queue.then(() => startInvestigation(['le MJ'])); }));
    on('#addClue', () => formSheet('🔎 Indice placé à ta position', [{ key: 'title', label: 'Titre', max: 60 }, { key: 'text', label: 'Contenu', area: true, max: 400 }], (v) => mjAddClue(v.title, v.text)));
    on('#addDoc', () => formSheet('📜 Document pour le procès', [{ key: 'title', label: 'Titre', max: 60 }, { key: 'text', label: 'Contenu', area: true, max: 600 }], (v) => mjAddDoc(v.title, v.text)));
    on('#startTrial', () => formSheet('⚖️ Lieu du procès', [{ key: 'place', label: 'Où se retrouver ? (ta position sera aussi affichée)', max: 80 }], (v) => startTrial(v.place)));
    on('#startVote', () => ctx.confirmBox(`Arrêter le procès et lancer le vote (${cfg().voteMin} min) ?`, startVote));
    on('#closeVote', () => ctx.confirmBox('Clore le vote maintenant ?', () => { M.queue = M.queue.then(closeVote); }));
    on('#nextRound', nextRound);
    on('#stop', () => ctx.confirmBox('Terminer la partie pour tout le monde ?', () => net.setMeta(code(), { status: 'ended', endReason: 'stopped', endedAt: net.now() })));
    const sendAnnounce = () => {
      const input = el.querySelector('#announce');
      const text = input.value.trim();
      if (!text) return;
      net.addEvent(code(), `📢 MJ : ${text}`, 'alert');
      input.value = '';
    };
    on('#sendAnnounce', sendAnnounce);
    el.querySelector('#announce').onkeydown = (e) => { if (e.key === 'Enter') sendAnnounce(); };
  }

  function drawMjPlayersList() {
    const ul = ctx.$app.querySelector('#mjPlayers');
    if (!ul) return;
    const killer = M.secret?.murder?.killer;
    ul.innerHTML = playerIds().map((id) => {
      const p = M.pos[id];
      const inv = Object.values(M.privAll[id]?.inv || {});
      const objs = inv.filter((i) => i.kind !== 'evidence').map((i) => i.icon).join(' ');
      const nClues = inv.filter((i) => i.kind === 'evidence').length;
      const age = p ? Math.round((net.now() - p.t) / 1000) : null;
      return `<li class="${S.players[id]?.online === false ? 'offline' : ''}">
        <span class="dot" style="background:${colorFor(id)}"></span>
        <span class="pname">${esc(nameOf(id))}${id === killer ? ' <span class="tag warn">tueur</span>' : ''}
          <small class="pstate">${deadA(id) ? '💀 mort·e' : '🕵️ en vie'} · GPS ${age === null ? '—' : age < 60 ? `${age} s` : `${Math.round(age / 60)} min`}${objs ? ` · ${objs}` : ''}${nClues ? ` · 🔎${nClues}` : ''}</small></span>
        ${M.murder?.phase === 'vote' ? `<span class="pstate">${M.votes?.[id] ? '🗳 → ' + esc(nameOf(M.votes[id])) : '…'}</span>` : ''}
      </li>`;
    }).join('');
  }

  // ─── Feuilles (sélection, formulaire, vote) ───────────────────────────────
  function closeSheet(id) { document.getElementById(id)?.remove(); }
  function closeSheets() { ['pickSheet', 'formSheet', 'voteSheet'].forEach(closeSheet); }

  function sheet(id, inner) {
    closeSheet(id);
    const el = document.createElement('div');
    el.id = id;
    el.className = 'chat-sheet';
    el.innerHTML = `<div class="chat-backdrop"></div><section class="chat-panel sheet-panel">${inner}</section>`;
    document.body.appendChild(el);
    el.querySelector('.chat-backdrop').onclick = () => el.remove();
    el.querySelector('[data-close]')?.addEventListener('click', () => el.remove());
    return el;
  }

  function pickOption(title, options, onPick, help = '') {
    const el = sheet('pickSheet', `<header class="chat-head"><div><h3>${title}</h3>${help ? `<small>${esc(help)}</small>` : ''}</div>
      <button class="icon-btn" data-close aria-label="Fermer">✕</button></header>
      <div class="pick-list">${options.map((o) => `<button class="pick" data-v="${esc(o.value)}"><b>${esc(o.label)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('')}</div>`);
    el.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => { el.remove(); onPick(b.dataset.v); });
  }

  function pickPlayer(title, help, onPick, opts = {}) {
    const ids = playerIds().filter((id) => (opts.includeSelf || id !== S.uid) && (opts.includeDead || !S.players[id]?.dead));
    if (!ids.length) return ctx.toast('Aucun joueur disponible.', 'warn');
    pickOption(title, ids.map((id) => ({ value: id, label: nameOf(id) })), onPick, help);
  }

  function formSheet(title, fields, onSubmit) {
    const el = sheet('formSheet', `<header class="chat-head"><div><h3>${title}</h3></div>
      <button class="icon-btn" data-close aria-label="Fermer">✕</button></header>
      <form class="form-sheet">${fields.map((f) => `<label class="field"><span>${esc(f.label)}</span>
        ${f.area ? `<textarea name="${f.key}" maxlength="${f.max}" rows="5" required></textarea>` : `<input name="${f.key}" maxlength="${f.max}" required autocomplete="off">`}</label>`).join('')}
        <button class="btn primary" type="submit">Valider</button></form>`);
    el.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const v = Object.fromEntries(fields.map((f) => [f.key, e.target.elements[f.key].value.trim()]));
      if (fields.some((f) => !v[f.key])) return;
      el.remove();
      onSubmit(v);
    };
    el.querySelector('input, textarea')?.focus();
  }

  function openVoteSheet() {
    const m = M.murder;
    if (!m || m.phase !== 'vote' || host() || myDead()) return;
    const ids = alivePublic().filter((id) => id !== S.uid);
    const el = sheet('voteSheet', `<header class="chat-head"><div><h3>🗳 Qui est le coupable ?</h3>
        <small>Temps restant : <b id="voteSheetTimer"></b> · ${cfg().nonVoter === 'random' ? 'sans vote, l’appli votera au hasard pour toi' : 'sans vote, ton vote sera blanc'}</small></div>
      <button class="icon-btn" data-close aria-label="Fermer">✕</button></header>
      <div class="pick-list">${ids.map((id) => `<button class="pick" data-vote="${id}"><b>${esc(nameOf(id))}</b></button>`).join('')}</div>
      <p class="muted small center-text" id="voteState"></p>`);
    el.querySelectorAll('[data-vote]').forEach((b) => b.onclick = () => {
      net.setAt(code(), `votes/${m.round}/${S.uid}`, b.dataset.vote).catch(() => ctx.toast('Vote non enregistré.', 'warn'));
      M.myVote = b.dataset.vote;
      refreshVoteSheet();
    });
    refreshVoteSheet();
  }

  function refreshVoteSheet() {
    const el = document.getElementById('voteSheet');
    if (!el || !M.murder) return;
    el.querySelector('#voteSheetTimer').textContent = fmtClock(Math.max(0, (M.murder.voteEnd || 0) - net.now()));
    el.querySelectorAll('[data-vote]').forEach((b) => b.classList.toggle('on', b.dataset.vote === M.myVote));
    el.querySelector('#voteState').textContent = M.myVote ? `Tu votes contre ${nameOf(M.myVote)}. Tu peux changer jusqu’à la fin.` : 'Tu n’as pas encore voté.';
  }

  // ─── Verdict et fin ───────────────────────────────────────────────────────
  function resultHtml(r) {
    return `<ul class="results">${(r.counts || []).map((c) => `<li><span class="dot" style="background:${colorFor(c.id)}"></span><b>${esc(c.name)}</b><span>${c.n} voix</span></li>`).join('')}
      ${r.blanks ? `<li><b>Votes blancs</b><span>${r.blanks}</span></li>` : ''}</ul>
      ${r.auto && r.rule === 'random' ? `<p class="muted small">${r.auto} vote(s) tiré(s) au sort (joueurs n’ayant pas voté).</p>` : ''}
      <p>Le vrai coupable : <b>${esc(r.killerName)}</b>, qui a tué <b>${esc(r.victimName)}</b> — ${esc(r.how)}.</p>`;
  }

  function renderVerdict(el) {
    const r = M.murder.result;
    el.classList.remove('hidden');
    el.innerHTML = `<h2>${r.found ? '⚖️ Coupable démasqué !' : '⚖️ Mauvais verdict…'}</h2>
      <p>${r.topName ? `La majorité a désigné <b>${esc(r.topName)}</b>.` : 'Aucune majorité n’a été trouvée.'}</p>
      ${resultHtml(r)}
      ${r.found ? '<p>La partie continue : la zone va s’agrandir et de nouveaux objets vont apparaître.</p>' : ''}
      <div class="row">
        ${host() && r.found ? '<button class="btn primary" id="vNext">🔁 Manche suivante</button>' : ''}
        <button class="btn ghost" id="vClose">Fermer</button>
      </div>`;
    el.querySelector('#vNext')?.addEventListener('click', nextRound);
    el.querySelector('#vClose').onclick = () => { M.verdictClosed = M.murder.round; el.classList.add('hidden'); };
  }

  function renderEnd(el) {
    const r = M.murder?.result;
    const reason = S.meta.endReason;
    const title = reason === 'killerWins' ? `🔪 ${esc(r?.killerName ?? 'Le tueur')} l’emporte !`
      : reason === 'survivorsWin' ? '🎉 Les survivants l’emportent !' : 'Partie arrêtée';
    const survivors = alivePublic().map(nameOf);
    el.classList.remove('hidden');
    el.innerHTML = `<h2>${title}</h2>
      ${reason === 'killerWins' && r ? `<p>Tout le monde a perdu, sauf le tueur.</p>${resultHtml(r)}` : ''}
      ${reason === 'survivorsWin' ? `<p>Survivants : <b>${esc(survivors.join(', ') || '—')}</b></p>` : ''}
      <div class="row">
        ${host() ? '<button class="btn primary" id="replay">Rejouer</button>' : ''}
        <button class="btn ghost" id="quitEnd">Quitter</button>
      </div>`;
    el.querySelector('#replay')?.addEventListener('click', replay);
    el.querySelector('#quitEnd').onclick = ctx.leave;
  }

  return {
    start, stop, render, update, tick, onPosition, drawMap,
    startGame, resetNodes, summary, replay,
    amDead: () => myDead(),
    isMurderView: () => S.view === 'murder',
  };
}
