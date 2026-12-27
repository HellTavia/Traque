import './style.css';
import { isConfigured } from './firebase-config.js';
import * as net from './net.js';
import { MODES, approximate, defaultParams } from './approx.js';
import { DEFAULT_REVEAL, revealTimes, dueIndex, fmtClock } from './schedule.js';
import { dist } from './geo.js';
import { GameMap, escapeHtml as esc, colorFor } from './map.js';
import * as device from './device.js';
import { createMurder } from './murder.js';
import { DEFAULT_MURDER } from './murder-logic.js';

const MIN = 60000;
const $app = document.getElementById('app');

const DEFAULT_SETTINGS = {
  gameType: 'hide', // 'hide' (cache-cache) | 'murder' (Enquête)
  murder: { ...DEFAULT_MURDER },
  durationMin: 60,
  hideMin: 5,
  approx: { mode: 'circle', params: defaultParams('circle') },
  reveal: { ...DEFAULT_REVEAL },
  zoneRadius: 0,
  zoneExposes: true,
  caughtBecomesHunter: false, // false = mode Classique, true = mode Contagion
  huntersSeeEachOther: true,
  showHuntersToHiders: false,
};

// ─── État ────────────────────────────────────────────────────────────────────
const S = {
  uid: null,
  name: localStorage.getItem('traque.name') || '',
  code: null,
  meta: null,
  players: {},
  reveals: {},
  live: {},
  events: {},
  seenEvents: null,
  pos: null,
  history: [],
  gpsError: null,
  approxState: {},
  pending: new Set(),
  lastLive: 0,
  warned: new Set(),
  lastPhase: null,
  view: null,
  map: null,
  unwatch: null,
  unwatchLive: null,
  keepAwake: false,
  drawer: null,
  chat: {},          // { hunter: {id: msg}, hider: {...} }
  chatSeen: {},      // dernier message lu par équipe
  chatIds: {},       // ids déjà vus (pour notifier les nouveaux)
  chatKey: null,
  chatTeam: null,
  chatOpen: false,
  unwatchChat: null,
};

const me = () => S.players[S.uid];
const isHost = () => S.meta?.host === S.uid;
let stCache = { src: undefined, val: null };
const st = () => {
  const src = S.meta?.settings;
  if (stCache.src !== src || !stCache.val) stCache = { src, val: merge(DEFAULT_SETTINGS, src || {}) };
  return stCache.val;
};

const isMurder = () => st().gameType === 'murder';
const murder = createMurder({
  S, $app, toast, confirmBox, openChat, refreshChatBadges, refreshGps, isHost, me, st,
  leave: () => leave(),
  summaryHtml: () => settingsSummary(st()),
});

function activeHiders() {
  return Object.entries(S.players).filter(([, p]) => p.startRole === 'hider' && !p.caught);
}

function phase() {
  const m = S.meta;
  if (!m) return null;
  if (m.status === 'lobby') return 'lobby';
  if (m.status === 'ended') return 'ended';
  if (isMurder()) return 'murder';
  const t = net.now();
  if (t < m.huntAt) return 'hiding';
  if (t >= m.endAt) return 'ended';
  const startHiders = Object.values(S.players).filter((p) => p.startRole === 'hider').length;
  if (startHiders > 0 && activeHiders().length === 0) return 'ended';
  return 'hunting';
}

let timesCache = { key: '', times: [] };
function revealSchedule() {
  const m = S.meta;
  const key = `${m.huntAt}|${m.endAt}|${JSON.stringify(st().reveal)}`;
  if (timesCache.key !== key) timesCache = { key, times: revealTimes(m.huntAt, m.endAt, st().reveal) };
  return timesCache.times;
}

// ─── Démarrage ───────────────────────────────────────────────────────────────
async function boot() {
  if (!isConfigured) return renderNotConfigured();
  $app.innerHTML = `<div class="screen center"><div class="logo">TRAQUE</div><p class="muted">Connexion…</p></div>`;
  try {
    S.uid = await net.connect();
  } catch (e) {
    $app.innerHTML = `<div class="screen center"><div class="logo">TRAQUE</div><p class="error">Connexion impossible : ${esc(e.message)}</p>
      <p class="muted small">Vérifie que l'authentification anonyme est activée dans Firebase.</p>
      <button class="btn" onclick="location.reload()">Réessayer</button></div>`;
    return;
  }
  const saved = localStorage.getItem('traque.code');
  if (saved && (await net.gameExists(saved).catch(() => false))) {
    await enterGame(saved, false);
  } else {
    localStorage.removeItem('traque.code');
    renderHome();
  }
  setInterval(tick, 1000);
  sweepHostedGames();
}

function renderNotConfigured() {
  $app.innerHTML = `<div class="screen center"><div class="logo">TRAQUE</div>
    <div class="card"><h2>Firebase n'est pas encore configuré</h2>
    <p>Remplis <code>src/firebase-config.js</code> avec la configuration de ton projet Firebase, puis recompile l'appli.
    Toutes les étapes sont dans le <b>README</b>.</p></div></div>`;
}

// ─── Accueil ─────────────────────────────────────────────────────────────────
function renderHome(err = '') {
  S.view = 'home';
  $app.innerHTML = `
  <div class="screen home">
    <div class="hero">
      <div class="logo">TRAQUE</div>
      <p class="tagline">Cache-cache & chasse à l'homme grandeur nature.<br>Les positions sont <b>approximatives</b> — à toi de trouver le reste.</p>
    </div>
    <label class="field"><span>Ton pseudo</span>
      <input id="name" maxlength="20" autocomplete="off" placeholder="ex. fLO" value="${esc(S.name)}"></label>
    <button class="btn primary big" id="create">Créer une partie</button>
    <div class="sep"><span>ou</span></div>
    <div class="row">
      <input id="code" class="code-input" maxlength="5" placeholder="CODE" autocomplete="off" autocapitalize="characters">
      <button class="btn" id="join">Rejoindre</button>
    </div>
    ${err ? `<p class="error">${esc(err)}</p>` : ''}
  </div>`;
  const nameEl = $app.querySelector('#name');
  const getName = () => {
    const n = nameEl.value.trim();
    if (!n) { nameEl.focus(); nameEl.classList.add('shake'); setTimeout(() => nameEl.classList.remove('shake'), 400); return null; }
    S.name = n; localStorage.setItem('traque.name', n); return n;
  };
  $app.querySelector('#create').onclick = async (e) => {
    const n = getName(); if (!n) return;
    e.target.disabled = true;
    try {
      const saved = JSON.parse(localStorage.getItem('traque.settings') || 'null');
      const settings = merge(DEFAULT_SETTINGS, saved || {});
      const code = await net.createGame(S.uid, n, settings);
      rememberHosted(code);
      await enterGame(code, true);
    } catch (err2) { renderHome(err2.message); }
  };
  const codeEl = $app.querySelector('#code');
  codeEl.oninput = () => { codeEl.value = codeEl.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  $app.querySelector('#join').onclick = async (e) => {
    const n = getName(); if (!n) return;
    const code = codeEl.value.trim();
    if (code.length !== 5) return renderHome('Le code fait 5 caractères.');
    e.target.disabled = true;
    try {
      if (!(await net.gameExists(code))) return renderHome(`Aucune partie avec le code ${code}.`);
      const status = await net.getStatus(code);
      await net.joinGame(code, S.uid, n, status === 'lobby' ? 'hider' : 'hunter');
      if (status !== 'lobby') await net.setPlayer(code, S.uid, { startRole: 'hunter' });
      await enterGame(code, true);
    } catch (err2) { renderHome(err2.message); }
  };
}

// ─── Entrée dans une partie ──────────────────────────────────────────────────
async function enterGame(code, fresh) {
  S.code = code;
  localStorage.setItem('traque.code', code);
  if (!fresh) await net.joinGame(code, S.uid, S.name || 'Joueur').catch(() => {});
  S.seenEvents = null;
  S.unwatch?.();
  S.unwatch = net.watchGame(code, {
    meta: (m) => {
      if (m === null && S.meta && !leaving) {
        // La partie a été supprimée (l'hôte l'a fermée).
        toast('La partie a été fermée par le MJ.', 'warn');
        S.meta = null;
        leave();
        return;
      }
      S.meta = m; subscribeChat(); onData();
    },
    players: (p) => {
      const wasHunter = me()?.role === 'hunter';
      S.players = p;
      if (!p[S.uid] && S.meta?.status === 'lobby' && S.view !== 'home') { leave(); return; }
      if (me()?.role === 'hunter' && !wasHunter) subscribeLive();
      subscribeChat();
      onData();
    },
    reveals: (r) => { S.reveals = r; drawMapData(); },
    events: (ev) => { onEvents(ev); },
  });
  subscribeLive();
  device.startLocation(onPosition, (msg) => { S.gpsError = msg; refreshGps(); });
}

function subscribeLive() {
  S.unwatchLive?.();
  S.unwatchLive = net.watchLive(S.code, (l) => { S.live = l; drawMapData(); });
}

function onPosition(p) {
  const first = !S.pos;
  S.pos = p;
  S.gpsError = null;
  const last = S.history.at(-1);
  if (!last || p.t - last.t > 10000) {
    S.history.push(p);
    const cutoff = p.t - 45 * MIN;
    while (S.history.length && S.history[0].t < cutoff) S.history.shift();
  }
  refreshGps();
  if (first && S.view === 'lobby') renderLobby();
  if (S.view === 'murder') { murder.onPosition(); return; }
  if (S.map) S.map.setMe(p, me()?.role);
  tick(true);
}

let leaving = false;
async function leave() {
  if (leaving) return;
  leaving = true;
  const code = S.code;
  // L'hôte qui quitte le salon ou une partie terminée efface la partie entière.
  const closeGame = code && isHost() && (S.meta?.status === 'lobby' || phase() === 'ended');
  S.unwatch?.(); S.unwatchLive?.();
  S.unwatch = S.unwatchLive = null;
  S.unwatchChat?.forEach((f) => f());
  closeChat();
  murder.stop();
  Object.assign(S, { unwatchChat: null, chat: {}, chatSeen: {}, chatIds: {}, chatKey: null, chatTeam: null });
  if (closeGame) {
    await net.deleteGame(code).then(() => forgetHosted(code)).catch(() => {});
  } else if (code && S.meta) {
    if (S.meta.status === 'lobby') await net.leaveLobby(code, S.uid).catch(() => {});
    await net.clearLive(code, S.uid).catch(() => {});
  }
  await device.stopLocation();
  device.setKeepAwake(false);
  localStorage.removeItem('traque.code');
  Object.assign(S, { code: null, meta: null, players: {}, reveals: {}, live: {}, events: {}, approxState: {}, history: [], drawer: null, lastPhase: null, keepAwake: false, bannerClosed: false });
  destroyMap();
  leaving = false;
  renderHome();
}

// ─── Ménage des parties créées par ce joueur ─────────────────────────────────
// Rattrape les parties que l'hôte n'a pas quittées proprement (appli fermée en cours).
const HOSTED_KEY = 'traque.hosted';
const hostedList = () => { try { return JSON.parse(localStorage.getItem(HOSTED_KEY) || '[]'); } catch { return []; } };
function rememberHosted(code) { localStorage.setItem(HOSTED_KEY, JSON.stringify([...new Set([...hostedList(), code])])); }
function forgetHosted(code) { localStorage.setItem(HOSTED_KEY, JSON.stringify(hostedList().filter((c) => c !== code))); }

async function sweepHostedGames() {
  const t = net.now();
  for (const code of hostedList()) {
    if (code === S.code) continue;
    try {
      const m = await net.getMeta(code);
      if (!m || m.host !== S.uid) { forgetHosted(code); continue; }
      const stale =
        m.status === 'ended' ||
        (m.status === 'running' && m.settings?.gameType !== 'murder' && t > (m.endAt || 0) + 30 * MIN) ||
        (m.status === 'running' && m.settings?.gameType === 'murder' && t > (m.startAt || 0) + 24 * 60 * MIN) ||
        (m.status === 'lobby' && t > (m.createdAt || 0) + 12 * 60 * MIN);
      if (stale) { await net.deleteGame(code); forgetHosted(code); }
    } catch {}
  }
}

function onData() {
  const ph = phase();
  if (!ph) return;
  if (ph === 'lobby') { murder.stop(); if (S.view !== 'settings') renderLobby(); return; }
  if (isMurder()) {
    if (S.view !== 'murder') { destroyMap(); murder.render(); } else murder.update();
    return;
  }
  if (S.view !== 'game') renderGame();
  else updateGameUI();
}

function onEvents(ev) {
  S.events = ev;
  const ids = Object.keys(ev);
  if (S.seenEvents === null) { S.seenEvents = new Set(ids); return; }
  for (const id of ids) {
    if (S.seenEvents.has(id)) continue;
    S.seenEvents.add(id);
    toast(ev[id].text, ev[id].kind);
    if (ev[id].kind === 'alert') device.buzz('alert');
  }
}

// ─── Salon d'attente ─────────────────────────────────────────────────────────
function renderLobby() {
  S.view = 'lobby';
  destroyMap();
  const host = isHost();
  const mm = isMurder();
  const players = Object.entries(S.players).sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
  const hunters = players.filter(([, p]) => p.role === 'hunter').length;
  const hiders = players.length - hunters;
  const nPlayers = players.length - 1; // en Enquête, le MJ ne joue pas
  const canStart = S.pos && (mm ? nPlayers >= 3 : hunters > 0 && hiders > 0);
  const startHint = !S.pos ? 'En attente de ton GPS (sert de centre de la zone)…'
    : mm ? (nPlayers < 3 ? 'Il faut au moins 3 joueurs en plus du MJ.' : `${nPlayers} joueurs · toi, MJ et arbitre`)
      : hunters === 0 || hiders === 0 ? 'Il faut au moins un chasseur et un caché.' : `${hunters} chasseur(s) · ${hiders} caché(s)`;
  $app.innerHTML = `
  <div class="screen lobby">
    <header class="topbar">
      <button class="icon-btn" id="leave" aria-label="Quitter">←</button>
      <span class="gps" id="gps"></span>
    </header>
    <div class="code-block">
      <span class="muted small">CODE DE LA PARTIE</span>
      <div class="code">${esc(S.code)}</div>
      <div class="row tight">
        <button class="btn ghost small" id="share">Partager le code</button>
        <button class="btn ghost small" id="lobbyChat">💬 ${mm ? 'Chat' : 'Chat d’équipe'} <span class="badge-count" data-chat-badge="all"></span></button>
      </div>
    </div>

    <section class="card">
      <div class="card-head"><h2>Joueurs <span class="count">${players.length}</span></h2>
        ${host && !mm ? '<button class="btn ghost small" id="shuffle">🎲 Chasseur au hasard</button>' : ''}</div>
      <ul class="players">
        ${players.map(([id, p]) => `
          <li class="${p.online === false ? 'offline' : ''}">
            <span class="dot" style="background:${colorFor(id)}"></span>
            <span class="pname">${esc(p.name)}${id === S.meta.host ? ` <span class="tag mj">👑 MJ${mm ? ' · ne joue pas' : ''}</span>` : ''}${id === S.uid ? ' <span class="tag you">toi</span>' : ''}</span>
            ${mm ? (id === S.meta.host ? '' : '<span class="role hider">🕵️ Joueur</span>') : `<button class="role ${p.role}" data-uid="${id}" ${host ? '' : 'disabled'}>
              ${p.role === 'hunter' ? '🔦 Chasseur' : '🫥 Caché'}</button>`}
          </li>`).join('')}
      </ul>
      <p class="muted small">${mm ? (host ? 'Mode Enquête : tu es le MJ et l’arbitre, tu ne joues pas. N’importe quel joueur peut devenir le tueur.' : 'Mode Enquête : n’importe qui peut devenir le tueur… méfie-toi.')
        : host ? 'Tu es le MJ : touche un rôle pour le changer. Tu as accès aux deux chats.' : 'C’est le MJ qui attribue les rôles.'}</p>
    </section>

    ${!device.isNative ? `<p class="hint">📱 Version navigateur : autorise la localisation quand on te la demande, et pendant la partie <b>garde Traque ouverte, écran allumé</b>.</p>` : ''}
    <section class="card">
      <div class="card-head"><h2>Règles</h2>${host ? '<button class="btn ghost small" id="edit">Modifier</button>' : ''}</div>
      ${settingsSummary(st())}
    </section>

    <div class="bottom-actions">
      ${host
        ? `<button class="btn primary big" id="start" ${canStart ? '' : 'disabled'}>Lancer la partie</button>
           <p class="muted small center-text">${startHint}</p>`
        : '<p class="waiting">En attente du lancement par le MJ…</p>'}
    </div>
  </div>`;
  refreshGps();
  $app.querySelector('#leave').onclick = () => confirmBox(host ? 'Quitter fermera la partie pour tous les joueurs. Continuer ?' : 'Quitter la partie ?', leave);
  $app.querySelector('#share').onclick = async (e) => { if ((await device.shareCode(S.code)) === 'copied') e.target.textContent = 'Code copié ✓'; };
  $app.querySelector('#lobbyChat').onclick = () => openChat();
  refreshChatBadges();
  if (host) $app.querySelectorAll('.role').forEach((b) => {
    b.onclick = () => {
      const p = S.players[b.dataset.uid];
      net.setPlayer(S.code, b.dataset.uid, { role: p.role === 'hunter' ? 'hider' : 'hunter' });
    };
  });
  if (host) {
    $app.querySelector('#edit').onclick = () => renderSettings();
    $app.querySelector('#shuffle')?.addEventListener('click', () => {
      const ids = Object.keys(S.players);
      const pick = ids[Math.floor(Math.random() * ids.length)];
      const patch = {};
      for (const id of ids) patch[`${id}/role`] = id === pick ? 'hunter' : 'hider';
      net.setPlayers(S.code, patch);
    });
    $app.querySelector('#start').onclick = startGame;
  }
}

function settingsSummary(s) {
  if (s.gameType === 'murder') return murder.summary(s);
  const mode = MODES[s.approx.mode] ?? MODES.circle;
  const params = { ...defaultParams(s.approx.mode), ...s.approx.params };
  const pdesc = mode.params.filter((p) => p.type !== 'bool').map((p) => `${p.label.toLowerCase()} ${params[p.key]} ${p.unit}`).join(', ');
  const r = { ...DEFAULT_REVEAL, ...s.reveal };
  const rdesc = r.type === 'fixed'
    ? `toutes les ${r.fixedEveryMin} min`
    : `tous les ${r.percent} % du temps restant${r.thresholdMin > 0 ? `, puis toutes les ${r.finalEveryMin} min sous ${r.thresholdMin} min` : ''}`;
  const n = revealTimes(0, s.durationMin * MIN, r).length;
  return `<dl class="summary">
    <dt>Mode</dt><dd><b>${s.caughtBecomesHunter ? '🧟 Contagion' : '🎯 Classique'}</b> — ${s.caughtBecomesHunter ? 'les attrapés deviennent chasseurs' : 'les attrapés sont éliminés'}</dd>
    <dt>Durée</dt><dd>${s.hideMin} min pour se cacher, puis ${s.durationMin} min de chasse</dd>
    <dt>Position</dt><dd>${mode.icon} ${mode.label}${pdesc ? ` (${pdesc})` : ''}</dd>
    <dt>Révélations</dt><dd>${rdesc} — ${n} au total</dd>
    <dt>Zone</dt><dd>${s.zoneRadius ? `rayon ${s.zoneRadius} m autour du MJ${s.zoneExposes ? ', sortir = position exacte révélée' : ''}` : 'illimitée'}</dd>
    <dt>Options</dt><dd>${[
      s.huntersSeeEachOther && 'les chasseurs se voient entre eux',
      s.showHuntersToHiders && 'les cachés voient les chasseurs (approx.)',
    ].filter(Boolean).join(' · ') || '—'}</dd>
  </dl>`;
}

async function startGame() {
  if (isMurder()) return murder.startGame();
  const s = st();
  const startAt = net.now();
  const huntAt = startAt + s.hideMin * MIN;
  const endAt = huntAt + s.durationMin * MIN;
  const patch = {};
  for (const [id, p] of Object.entries(S.players)) {
    Object.assign(patch, { [`${id}/startRole`]: p.role, [`${id}/caught`]: false, [`${id}/caughtAt`]: null, [`${id}/outOfZone`]: false });
  }
  await net.resetForReplay(S.code);
  await net.setPlayers(S.code, patch);
  await net.setMeta(S.code, {
    status: 'running', startAt, huntAt, endAt, bonus: 0, endedAt: null, endReason: null,
    origin: { lat: S.pos.lat, lng: S.pos.lng },
  });
  net.addEvent(S.code, `C’est parti ! ${s.hideMin} min pour se cacher.`, 'alert');
}

// ─── Réglages (hôte) ─────────────────────────────────────────────────────────
function renderSettings() {
  S.view = 'settings';
  const draft = merge(DEFAULT_SETTINGS, S.meta.settings || {});
  const draw = () => {
    const mode = MODES[draft.approx.mode];
    draft.approx.params = { ...defaultParams(draft.approx.mode), ...draft.approx.params };
    const r = draft.reveal;
    $app.innerHTML = `
    <div class="screen settings">
      <header class="topbar"><button class="icon-btn" id="back" aria-label="Retour">←</button><h1>Règles de la partie</h1></header>

      <section class="card">
        <h2>Mode de jeu</h2>
        <div class="modes gamemodes">
          <button class="mode ${draft.gameType !== 'murder' && !draft.caughtBecomesHunter ? 'on' : ''}" data-gamemode="classic">
            <span class="mode-icon">🎯</span><b>Classique</b><small>Un caché attrapé est éliminé. Il garde le chat des cachés et suit la fin de la partie.</small></button>
          <button class="mode ${draft.gameType !== 'murder' && draft.caughtBecomesHunter ? 'on' : ''}" data-gamemode="infection">
            <span class="mode-icon">🧟</span><b>Contagion</b><small>Un caché attrapé devient chasseur et rejoint leur chat. Les chasseurs sont de plus en plus nombreux.</small></button>
          <button class="mode wide-mode ${draft.gameType === 'murder' ? 'on' : ''}" data-gamemode="murder">
            <span class="mode-icon">🔪</span><b>Enquête</b><small>Façon Danganronpa : armes et poisons à ramasser, un meurtre, une enquête, un procès en vrai et un vote. Le MJ arbitre et ne joue pas.</small></button>
        </div>
      </section>
${draft.gameType === 'murder' ? murderSettingsHtml() : `
      <section class="card">
        <h2>Durée</h2>
        <div class="grid2">
          ${numField('hideMin', 'Temps pour se cacher', 'min', 0, 120, 1)}
          ${numField('durationMin', 'Durée de la chasse', 'min', 1, 600, 1)}
        </div>
      </section>

      <section class="card">
        <h2>Position approximative</h2>
        <div class="modes">
          ${Object.entries(MODES).map(([id, m]) => `
            <button class="mode ${id === draft.approx.mode ? 'on' : ''}" data-mode="${id}">
              <span class="mode-icon">${m.icon}</span><b>${m.label}</b><small>${m.desc}</small></button>`).join('')}
        </div>
        ${mode.params.length ? `<div class="grid2 params">${mode.params.map((p) => p.type === 'bool'
          ? boolField(`approx.params.${p.key}`, p.label, p.help)
          : numField(`approx.params.${p.key}`, p.label, p.unit, p.min, p.max, p.step)).join('')}</div>` : ''}
      </section>

      <section class="card">
        <h2>Révélations aux chasseurs</h2>
        <div class="seg">
          <button data-rtype="percent" class="${r.type === 'percent' ? 'on' : ''}">% du temps restant</button>
          <button data-rtype="fixed" class="${r.type === 'fixed' ? 'on' : ''}">Intervalle fixe</button>
        </div>
        <div class="grid2">
          ${r.type === 'percent'
            ? numField('reveal.percent', 'Toutes les … du temps restant', '%', 1, 90, 1)
              + numField('reveal.minEveryMin', 'Jamais plus souvent que', 'min', 0.25, 60, 0.25)
              + numField('reveal.thresholdMin', 'Phase finale sous', 'min', 0, 600, 1)
              + numField('reveal.finalEveryMin', 'En phase finale, toutes les', 'min', 0.25, 60, 0.25)
            : numField('reveal.fixedEveryMin', 'Toutes les', 'min', 0.25, 120, 0.25)}
          ${numField('reveal.warnSec', 'Alerter les cachés avant', 's', 0, 120, 5)}
        </div>
        ${boolField('reveal.atStart', 'Révélation dès le début de la chasse')}
        <div class="preview" id="preview"></div>
      </section>

      <section class="card">
        <h2>Zone de jeu</h2>
        ${numField('zoneRadius', 'Rayon autour du MJ (0 = pas de limite)', 'm', 0, 20000, 50)}
        ${boolField('zoneExposes', 'Sortir de la zone révèle la position exacte', 'Toutes les 30 s tant que le joueur est dehors.')}
      </section>

      <section class="card">
        <h2>Options</h2>
        ${boolField('huntersSeeEachOther', 'Les chasseurs voient la position exacte de leurs coéquipiers')}
        ${boolField('showHuntersToHiders', 'Les cachés voient aussi les chasseurs (même approximation, mêmes révélations)')}
      </section>
`}

      <div class="bottom-actions sticky">
        <button class="btn ghost" id="reset">Par défaut</button>
        <button class="btn primary" id="save">Enregistrer</button>
      </div>
    </div>`;
    drawPreview();

    $app.querySelectorAll('[data-path]').forEach((el) => {
      el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', () => {
        const v = el.type === 'checkbox' ? el.checked : parseFloat(el.value.replace(',', '.'));
        if (el.type !== 'checkbox' && !Number.isFinite(v)) return;
        setPath(draft, el.dataset.path, v);
        drawPreview();
      });
    });
    $app.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => {
      draft.approx = { mode: b.dataset.mode, params: { ...defaultParams(b.dataset.mode), ...(S.meta.settings?.approx?.mode === b.dataset.mode ? S.meta.settings.approx.params : {}) } };
      draw();
    });
    $app.querySelectorAll('[data-rtype]').forEach((b) => b.onclick = () => { draft.reveal.type = b.dataset.rtype; draw(); });
    $app.querySelectorAll('[data-gamemode]').forEach((b) => b.onclick = () => {
      const gm = b.dataset.gamemode;
      draft.gameType = gm === 'murder' ? 'murder' : 'hide';
      if (gm !== 'murder') draft.caughtBecomesHunter = gm === 'infection';
      draw();
    });
    $app.querySelectorAll('[data-mset]').forEach((b) => b.onclick = () => { const [k, v] = b.dataset.mset.split(':'); draft.murder[k] = v; draw(); });
    $app.querySelector('#back').onclick = () => { S.view = null; renderLobby(); };
    $app.querySelector('#reset').onclick = () => { Object.assign(draft, structuredClone(DEFAULT_SETTINGS)); draw(); };
    $app.querySelector('#save').onclick = async () => {
      clampSettings(draft);
      localStorage.setItem('traque.settings', JSON.stringify(draft));
      await net.setMeta(S.code, { settings: draft });
      S.view = null;
      renderLobby();
    };
  };

  function drawPreview() {
    const el = $app.querySelector('#preview');
    if (!el) return;
    const total = draft.durationMin * MIN;
    const times = revealTimes(0, total, draft.reveal);
    el.innerHTML = `<p><b>${times.length} révélations</b> sur ${draft.durationMin} min — temps restant à chaque révélation :</p>
      <div class="chips">${times.map((t) => `<span>${fmtClock(total - t)}</span>`).join('')}</div>`;
  }

  function murderSettingsHtml() {
    const m = draft.murder;
    const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-mset="${key}:${v}" class="${m[key] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    return `
      <section class="card">
        <h2>Victime et vote</h2>
        <p class="muted small">Que fait la victime une fois tuée ?</p>
        ${seg('victim', [['virtual', '💀 Corps virtuel'], ['stay', '🧍 Elle reste sur place']])}
        <p class="muted small">Joueur qui n’a pas voté à la fin du temps :</p>
        ${seg('nonVoter', [['blank', 'Vote blanc'], ['random', 'Vote aléatoire']])}
        <div class="grid2">
          ${numField('murder.voteMin', 'Durée du vote', 'min', 0.5, 30, 0.5)}
          ${numField('murder.discoverers', 'Joueurs pour découvrir un corps', '', 1, 5, 1)}
        </div>
      </section>

      <section class="card">
        <h2>Zone et objets</h2>
        <div class="grid2">
          ${numField('murder.zoneStart', 'Rayon de départ (autour du MJ)', 'm', 50, 5000, 10)}
          ${numField('murder.zoneGrowth', 'Agrandissement par manche', '%', 0, 300, 5)}
          ${numField('murder.itemsPerRound', 'Objets par manche', '', 1, 40, 1)}
          ${numField('murder.pickRadius', 'Distance de ramassage', 'm', 3, 50, 1)}
        </div>
      </section>

      <section class="card">
        <h2>Meurtre</h2>
        <div class="grid2">
          ${numField('murder.killRadius', 'Portée pour tuer', 'm', 3, 100, 1)}
          ${numField('murder.discoverRadius', 'Distance pour trouver le corps', 'm', 5, 100, 1)}
          ${numField('murder.poisonDelayMin', 'Délai du poison', 'min', 0.5, 60, 0.5)}
          ${numField('murder.trapArmSec', 'Armement d’un piège', 's', 10, 600, 5)}
          ${numField('murder.trapRadius', 'Rayon d’un piège', 'm', 2, 50, 1)}
        </div>
        <p class="muted small">Le GPS d’un téléphone est précis à 5–15 m : évite les portées inférieures à 10 m.</p>
      </section>`;
  }

  function numField(path, label, unit, min, max, step) {
    return `<label class="field"><span>${label}</span><div class="unit-input">
      <input type="number" inputmode="decimal" data-path="${path}" value="${getPath(draft, path)}" min="${min}" max="${max}" step="${step}">
      <em>${unit}</em></div></label>`;
  }
  function boolField(path, label, help = '') {
    return `<label class="toggle"><input type="checkbox" data-path="${path}" ${getPath(draft, path) ? 'checked' : ''}>
      <span class="sw"></span><span class="tl">${label}${help ? `<small>${help}</small>` : ''}</span></label>`;
  }

  draw();
}

function clampSettings(s) {
  const m = s.murder = { ...DEFAULT_MURDER, ...(s.murder || {}) };
  const lim = { killRadius: [3, 100], pickRadius: [3, 50], discoverRadius: [5, 100], discoverers: [1, 5], trapRadius: [2, 50],
    trapArmSec: [10, 600], poisonDelayMin: [0.5, 60], itemsPerRound: [1, 40], zoneStart: [50, 5000], zoneGrowth: [0, 300], voteMin: [0.5, 30] };
  for (const [k, [lo, hi]] of Object.entries(lim)) m[k] = Math.min(hi, Math.max(lo, Number(m[k]) || DEFAULT_MURDER[k]));
  m.discoverers = Math.round(m.discoverers);
  m.itemsPerRound = Math.round(m.itemsPerRound);
  if (!['blank', 'random'].includes(m.nonVoter)) m.nonVoter = 'blank';
  if (!['virtual', 'stay'].includes(m.victim)) m.victim = 'virtual';
  s.durationMin = Math.max(1, s.durationMin);
  s.hideMin = Math.max(0, s.hideMin);
  s.zoneRadius = Math.max(0, s.zoneRadius);
  const r = s.reveal;
  r.percent = Math.min(90, Math.max(1, r.percent));
  for (const k of ['minEveryMin', 'finalEveryMin', 'fixedEveryMin']) r[k] = Math.max(0.25, r[k]);
  r.thresholdMin = Math.max(0, r.thresholdMin);
  r.warnSec = Math.max(0, r.warnSec);
  for (const p of MODES[s.approx.mode].params) {
    if (p.type === 'bool') continue;
    s.approx.params[p.key] = Math.min(p.max, Math.max(p.min, s.approx.params[p.key]));
  }
}

// ─── Écran de jeu ────────────────────────────────────────────────────────────
function renderGame() {
  S.view = 'game';
  $app.innerHTML = `
  <div class="game">
    <div id="map"></div>
    <header class="hud">
      <div class="hud-main">
        <span class="badge" id="role"></span>
        <div class="timer"><small id="phaseLabel"></small><b id="timer">--:--</b></div>
        <span class="gps" id="gps"></span>
      </div>
      <div class="hud-sub"><span id="nextReveal"></span><span id="hiderCount"></span></div>
    </header>
    <div class="banner hidden" id="banner"></div>
    <div class="blackout hidden" id="blackout">
      <div><p>Les cachés se cachent…</p><b id="blackoutTimer">--:--</b><small>Ferme les yeux et compte !</small></div>
    </div>
    <button class="icon-btn round fab" id="recenter" aria-label="Me centrer">◎</button>
    <div class="dock">
      <button class="btn caught hidden" id="caught">Je suis attrapé·e</button>
      <button class="icon-btn round" id="chatBtn" aria-label="Chat d’équipe">💬<span class="badge-count" data-chat-badge="all"></span></button>
      ${isHost()
        ? '<button class="icon-btn round mj-btn" id="mjBtn" aria-label="Outils du MJ">👑</button>'
        : '<button class="icon-btn round" id="playersBtn" aria-label="Joueurs">👥</button>'}
      <button class="icon-btn round" id="menuBtn" aria-label="Menu">⋮</button>
    </div>
    <div class="drawer hidden" id="drawer"></div>
    <div class="endcard hidden" id="endcard"></div>
  </div>`;
  if (!device.isNative && !S.keepAwake) { S.keepAwake = true; device.setKeepAwake(true); }
  S.map = new GameMap($app.querySelector('#map'));
  S.map.invalidate();
  refreshGps();
  if (S.pos) S.map.setMe(S.pos, me()?.role);
  $app.querySelector('#recenter').onclick = () => S.map.recenter(S.pos);
  $app.querySelector('#caught').onclick = () => confirmBox('Tu confirmes avoir été attrapé·e ?', declareCaught);
  $app.querySelector('#playersBtn')?.addEventListener('click', () => toggleDrawer('players'));
  $app.querySelector('#mjBtn')?.addEventListener('click', () => toggleDrawer('mj'));
  $app.querySelector('#chatBtn').onclick = () => openChat();
  refreshChatBadges();
  $app.querySelector('#menuBtn').onclick = () => toggleDrawer('menu');
  updateGameUI();
  drawMapData();
}

function destroyMap() {
  if (S.map) { S.map.destroy(); S.map = null; }
}

function updateGameUI() {
  if (S.view !== 'game') return;
  const ph = phase();
  const m = S.meta;
  const p = me();
  const s = st();
  const t = net.now();
  const q = (sel) => $app.querySelector(sel);

  const role = p?.role ?? 'hunter';
  q('#role').className = `badge ${role}${p?.caught ? ' caught' : ''}`;
  q('#role').textContent = p?.caught && role === 'hider' ? '❌ Éliminé·e' : role === 'hunter' ? (p?.caught ? '🧟 Chasseur' : '🔦 Chasseur') : '🫥 Caché';

  if (ph === 'hiding') { q('#phaseLabel').textContent = 'Début de la chasse dans'; q('#timer').textContent = fmtClock(m.huntAt - t); }
  else if (ph === 'hunting') { q('#phaseLabel').textContent = 'Temps restant'; q('#timer').textContent = fmtClock(m.endAt - t); }
  else { q('#phaseLabel').textContent = 'Partie terminée'; q('#timer').textContent = '0:00'; }

  if (ph === 'hunting') {
    const times = revealSchedule();
    const next = times.find((x) => x > t);
    q('#nextReveal').textContent = next ? `📡 Révélation dans ${fmtClock(next - t)}` : '📡 Plus de révélation prévue';
  } else if (ph === 'hiding') {
    q('#nextReveal').textContent = s.reveal.atStart ? '📡 1re révélation au début de la chasse' : '';
  } else q('#nextReveal').textContent = '';

  const total = Object.values(S.players).filter((x) => x.startRole === 'hider').length;
  q('#hiderCount').textContent = `🫥 ${activeHiders().length}/${total} en liberté`;

  const banner = q('#banner');
  const showBanner = !device.isNative && !S.bannerClosed && ph !== 'ended' && role === 'hider' && !p?.caught;
  banner.classList.toggle('hidden', !showBanner);
  if (showBanner && !banner.dataset.ready) {
    banner.dataset.ready = '1';
    banner.innerHTML = `<span>📱 ${device.isIOSWeb ? 'Sur iPhone' : 'Dans le navigateur'}, <b>garde Traque ouverte et l’écran allumé</b> : sinon ta position n’est plus envoyée aux révélations.</span><button aria-label="Fermer">✕</button>`;
    banner.querySelector('button').onclick = () => { S.bannerClosed = true; banner.classList.add('hidden'); };
  }

  const blind = ph === 'hiding' && role === 'hunter';
  q('#blackout').classList.toggle('hidden', !blind);
  if (blind) q('#blackoutTimer').textContent = fmtClock(m.huntAt - t);

  q('#caught').classList.toggle('hidden', !(ph === 'hunting' && p?.startRole === 'hider' && !p.caught));

  if (ph === 'ended') { if (S.drawer) { S.drawer = null; drawDrawer(); } renderEnd(); }
  else q('#endcard').classList.add('hidden');

  if (S.drawer === 'players') drawDrawer();
  if (S.drawer === 'mj') drawMjPlayers();
}

function ageText(ms) {
  if (ms < 45000) return 'à l’instant';
  const m = Math.round(ms / MIN);
  return `il y a ${m} min`;
}

function drawMapData() {
  if (!S.map || !S.meta || S.meta.status === 'lobby') return;
  const s = st();
  const p = me();
  const role = p?.role ?? 'hunter';
  const t = net.now();
  S.map.setZone(S.meta.origin, s.zoneRadius);
  if (S.pos) S.map.setMe(S.pos, role);

  const items = [];
  const blind = phase() === 'hiding' && role === 'hunter';
  for (const [id, pl] of Object.entries(S.players)) {
    const list = Object.values(S.reveals[id] || {}).filter((r) => r && r.t >= (S.meta.huntAt ?? 0) - 1000).sort((a, b) => b.t - a.t);
    if (!list.length) continue;
    let visible = false;
    if (id === S.uid) visible = (role === 'hider' && !p?.caught) || (role === 'hunter' && s.showHuntersToHiders);
    else if (role === 'hunter') visible = pl.role === 'hider' && !pl.caught;
    else visible = s.showHuntersToHiders && pl.role === 'hunter';
    if (!visible || blind) continue;
    const mine = id === S.uid;
    list.slice(0, mine ? 1 : 3).forEach((r, i) => {
      items.push({ id, name: pl.name, shape: r.shape, age: ageText(t - r.t), faded: i > 0, mine });
    });
  }
  items.sort((a, b) => (b.faded ? 1 : 0) - (a.faded ? 1 : 0));
  S.map.setReveals(items);

  const live = [];
  if (role === 'hunter' && s.huntersSeeEachOther) {
    for (const [id, l] of Object.entries(S.live)) {
      if (id === S.uid || !l || t - l.t > 2 * MIN) continue;
      if (S.players[id]?.role !== 'hunter') continue;
      live.push({ ...l, name: S.players[id]?.name ?? '?' });
    }
  }
  S.map.setLive(live);
}

function toggleDrawer(kind) {
  S.drawer = S.drawer === kind ? null : kind;
  drawDrawer();
}

function drawDrawer() {
  const el = $app.querySelector('#drawer');
  if (!el) return;
  el.classList.toggle('hidden', !S.drawer);
  if (!S.drawer) return;
  const host = isHost();
  if (S.drawer === 'players') {
    const rows = Object.entries(S.players).sort((a, b) => (a[1].role > b[1].role ? 1 : -1));
    el.innerHTML = `<h3>Joueurs</h3><ul class="players">
      ${rows.map(([id, p]) => `<li class="${p.online === false ? 'offline' : ''}">
        <span class="dot" style="background:${colorFor(id)}"></span>
        <span class="pname">${esc(p.name)}${id === S.uid ? ' <span class="tag you">toi</span>' : ''}
          ${p.outOfZone ? ' <span class="tag warn">hors zone</span>' : ''}
          ${p.online === false ? ' <span class="tag">déconnecté</span>' : ''}</span>
        <span class="pstate">${p.startRole === 'hider' ? (p.caught ? `attrapé·e ${p.caughtAt ? fmtClock(p.caughtAt - S.meta.huntAt) : ''}` : '🫥 en liberté') : '🔦'}</span>
      </li>`).join('')}</ul>`;
  } else if (S.drawer === 'mj') {
    const ph = phase();
    el.innerHTML = `<h3>👑 Outils du MJ</h3>
      <div class="row mj-chats">
        <button class="btn" data-open-chat="hunter">💬 Chasseurs <span class="badge-count" data-chat-badge="hunter"></span></button>
        <button class="btn" data-open-chat="hider">💬 Cachés <span class="badge-count" data-chat-badge="hider"></span></button>
      </div>
      <h4>Joueurs</h4>
      <ul class="players" id="mjPlayers"></ul>
      <h4>Actions</h4>
      <div class="row announce">
        <input id="announce" maxlength="160" placeholder="Annonce à tous les joueurs…" autocomplete="off">
        <button class="btn" id="sendAnnounce" aria-label="Envoyer l’annonce">📢</button>
      </div>
      ${ph === 'hunting' ? '<button class="btn wide" id="bonus">📡 Révélation bonus maintenant</button>' : ''}
      ${ph === 'hiding' || ph === 'hunting' ? '<button class="btn wide" id="addTime">⏱ Ajouter 5 min de jeu</button>' : ''}
      ${ph !== 'ended' ? '<button class="btn wide danger" id="stop">Terminer la partie</button>' : ''}`;
    drawMjPlayers();
    refreshChatBadges();
    el.querySelectorAll('[data-open-chat]').forEach((b) => b.onclick = () => openChat(b.dataset.openChat));
    const sendAnnounce = () => {
      const input = el.querySelector('#announce');
      const text = input.value.trim();
      if (!text) return;
      net.addEvent(S.code, `📢 MJ : ${text}`, 'alert');
      input.value = '';
    };
    el.querySelector('#sendAnnounce').onclick = sendAnnounce;
    el.querySelector('#announce').onkeydown = (e) => { if (e.key === 'Enter') sendAnnounce(); };
    el.querySelector('#bonus')?.addEventListener('click', async () => {
      await net.bumpBonus(S.code);
      net.addEvent(S.code, 'Révélation bonus déclenchée par le MJ !', 'alert');
      toggleDrawer(null);
    });
    el.querySelector('#addTime')?.addEventListener('click', async () => {
      await net.setMeta(S.code, { endAt: S.meta.endAt + 5 * MIN });
      net.addEvent(S.code, '⏱ Le MJ a ajouté 5 minutes.', 'alert');
    });
    el.querySelector('#stop')?.addEventListener('click', () => confirmBox('Terminer la partie pour tout le monde ?', () => endGame('stopped')));
  } else {
    el.innerHTML = `<h3>Menu</h3>
      <label class="toggle"><input type="checkbox" id="awake" ${S.keepAwake ? 'checked' : ''}><span class="sw"></span>
        <span class="tl">Garder l’écran allumé<small>${device.canHoldScreen
          ? (device.isNative ? 'Utile si ton téléphone coupe le GPS en arrière-plan.' : 'Indispensable dans le navigateur (iPhone) : la page ne peut pas suivre le GPS écran verrouillé.')
          : 'Non pris en charge par ce navigateur : règle la mise en veille automatique sur « Jamais » le temps de la partie.'}</small></span></label>
      ${host ? '<p class="muted small">Les outils du MJ (chats, joueurs, révélation bonus, fin de partie) sont dans 👑.</p>' : ''}
      <button class="btn wide ghost" id="quit">Quitter la partie</button>
      <p class="muted small">Code : <b>${esc(S.code)}</b> · ${settingsSummary(st())}</p>`;
    el.querySelector('#awake').onchange = (e) => { S.keepAwake = e.target.checked; device.setKeepAwake(S.keepAwake); };
    el.querySelector('#quit').onclick = () => confirmBox(host && phase() !== 'ended'
      ? 'Quitter sans terminer ? La partie continuera pour les autres jusqu’à la fin du temps.' : 'Quitter la partie ?', leave);
  }
}

function drawMjPlayers() {
  const ul = $app.querySelector('#mjPlayers');
  if (!ul) return;
  const ph = phase();
  const rows = Object.entries(S.players).sort((a, b) => (a[1].role > b[1].role ? 1 : -1));
  ul.innerHTML = rows.map(([id, p]) => `<li class="${p.online === false ? 'offline' : ''}">
      <span class="dot" style="background:${colorFor(id)}"></span>
      <span class="pname">${esc(p.name)}${id === S.uid ? ' <span class="tag you">toi</span>' : ''}
        ${p.outOfZone ? ' <span class="tag warn">hors zone</span>' : ''}
        ${p.online === false ? ' <span class="tag">déconnecté</span>' : ''}
        <small class="pstate">${p.role === 'hunter' ? '🔦 chasseur' : '🫥 caché'}${p.startRole === 'hider' && p.caught ? ' · attrapé·e' : ''}</small></span>
      ${p.startRole === 'hider' && !p.caught && ph === 'hunting' ? `<button class="btn tiny" data-catch="${id}">Attrapé</button>` : ''}
      ${ph !== 'ended' ? `<button class="btn tiny ghost" data-swap="${id}" aria-label="Changer de rôle">⇄</button>` : ''}
    </li>`).join('');
  ul.querySelectorAll('[data-catch]').forEach((b) => b.onclick = () => confirmBox(`Marquer ${S.players[b.dataset.catch].name} comme attrapé·e ?`, () => markCaught(b.dataset.catch)));
  ul.querySelectorAll('[data-swap]').forEach((b) => b.onclick = () => {
    const p = S.players[b.dataset.swap];
    const role = p.role === 'hunter' ? 'hider' : 'hunter';
    confirmBox(`Passer ${p.name} en ${role === 'hunter' ? 'chasseur' : 'caché'} ?`, () => net.setPlayer(S.code, b.dataset.swap, { role }));
  });
}

async function declareCaught() { await markCaught(S.uid); }

async function markCaught(uid) {
  const p = S.players[uid];
  if (!p || p.caught) return;
  const t = net.now();
  const patch = { caught: true, caughtAt: t };
  if (st().caughtBecomesHunter) patch.role = 'hunter';
  await net.setPlayer(S.code, uid, patch);
  net.addEvent(S.code, `${p.name} a été attrapé·e ! (${fmtClock(t - S.meta.huntAt)})`, 'alert');
}

async function endGame(reason) {
  if (S.meta.status !== 'running') return;
  await net.setMeta(S.code, { status: 'ended', endedAt: net.now(), endReason: reason });
}

function renderEnd() {
  const el = $app.querySelector('#endcard');
  if (!el) return;
  const hiders = Object.entries(S.players).filter(([, p]) => p.startRole === 'hider');
  const free = hiders.filter(([, p]) => !p.caught);
  const stopped = S.meta.endReason === 'stopped';
  const title = stopped ? 'Partie arrêtée' : free.length ? 'Les cachés gagnent !' : 'Les chasseurs gagnent !';
  el.classList.remove('hidden');
  el.innerHTML = `<h2>${title}</h2>
    <ul class="results">
      ${hiders.sort((a, b) => (a[1].caughtAt || Infinity) - (b[1].caughtAt || Infinity)).map(([id, p]) => `
        <li><span class="dot" style="background:${colorFor(id)}"></span><b>${esc(p.name)}</b>
        <span>${p.caught ? `attrapé·e à ${fmtClock((p.caughtAt || 0) - S.meta.huntAt)}` : 'jamais trouvé·e 🏆'}</span></li>`).join('')}
    </ul>
    <div class="row">
      ${isHost() ? '<button class="btn primary" id="replay">Rejouer</button>' : ''}
      <button class="btn ghost" id="quitEnd">Quitter</button>
    </div>`;
  el.querySelector('#replay')?.addEventListener('click', async () => {
    const patch = {};
    for (const [id, pl] of Object.entries(S.players)) if (pl.startRole) patch[`${id}/role`] = pl.startRole;
    await net.setPlayers(S.code, patch);
    await net.clearChat(S.code).catch(() => {});
    await net.setMeta(S.code, { status: 'lobby' });
  });
  el.querySelector('#quitEnd').onclick = leave;
}

// ─── Boucle principale ───────────────────────────────────────────────────────
function tick(fromGps = false) {
  if (!S.meta || !S.code) return;
  const ph = phase();
  const p = me();
  const s = st();
  const t = net.now();

  if (ph !== S.lastPhase) {
    if (S.lastPhase === 'hiding' && ph === 'hunting') { device.buzz('alert'); toast('La chasse commence !', 'alert'); }
    if (ph === 'ended' && S.lastPhase && S.lastPhase !== 'ended') device.buzz('ok');
    if (ph === 'lobby') { S.approxState = {}; S.warned.clear(); }
    S.lastPhase = ph;
  }
  if (isMurder()) { if (!fromGps) murder.tick(); return; }

  if ((ph === 'hiding' || ph === 'hunting') && p) {
    publishLiveIfHunter(p, s, t);
    checkZone(p, s);
  }
  if (ph === 'hunting' && p) maybeReveal(p, s, t);

  // L'hôte inscrit la fin de partie (les autres la calculent de toute façon localement).
  if (isHost() && S.meta.status === 'running' && ph === 'ended') {
    endGame(t >= S.meta.endAt ? 'time' : 'allCaught');
  }

  if (!fromGps) {
    updateGameUI();
    if (t % 5000 < 1000) drawMapData();
  }
}

function publishLiveIfHunter(p, s, t) {
  if (p.role !== 'hunter' || !s.huntersSeeEachOther || !S.pos) return;
  if (t - S.lastLive < 5000) return;
  S.lastLive = t;
  net.publishLive(S.code, S.uid, { lat: S.pos.lat, lng: S.pos.lng, t }).catch(() => {});
}

function checkZone(p, s) {
  if (!s.zoneRadius || !S.meta.origin || !S.pos) return;
  const out = dist(S.meta.origin, S.pos) > s.zoneRadius + Math.min(S.pos.acc || 0, 50);
  if (out === !!p.outOfZone) return;
  p.outOfZone = out; // évite les doubles écritures avant le retour Firebase
  net.setPlayer(S.code, S.uid, { outOfZone: out });
  if (out) {
    device.buzz('alert');
    toast('Tu es sorti·e de la zone de jeu !', 'alert');
    net.addEvent(S.code, `${p.name} est sorti·e de la zone !`, 'warn');
  } else {
    toast('De retour dans la zone.', 'info');
  }
}

function maybeReveal(p, s, t) {
  if (!S.pos) return;
  const isHider = p.role === 'hider' && !p.caught;
  const publishes = isHider || (p.role === 'hunter' && s.showHuntersToHiders);
  if (!publishes) return;
  const mine = S.reveals[S.uid] || {};
  const times = revealSchedule();
  const i = dueIndex(times, t);

  // Alerte avant la prochaine révélation (pour les cachés).
  if (isHider && s.reveal.warnSec > 0) {
    const next = times.find((x) => x > t);
    if (next && next - t <= s.reveal.warnSec * 1000 && !S.warned.has(next)) {
      S.warned.add(next);
      device.buzz('warn');
      toast(`Révélation dans ${Math.round((next - t) / 1000)} s !`, 'warn');
    }
  }

  if (i >= 0) publish(`s${i}`, mine);
  const b = S.meta.bonus || 0;
  if (b > 0) publish(`b${b}`, mine);

  if (isHider && p.outOfZone && s.zoneExposes) {
    publish(`z${Math.floor(t / 30000)}`, mine, { type: 'circle', lat: S.pos.lat, lng: S.pos.lng, r: 15, note: 'hors zone : position exacte' });
  }
}

function publish(key, mine, forcedShape) {
  if (mine[key] || S.pending.has(key)) return;
  S.pending.add(key);
  const s = st();
  const shape = forcedShape ?? approximate(s.approx.mode, {
    pos: S.pos, history: S.history, now: net.now(), huntAt: S.meta.huntAt, endAt: S.meta.endAt,
    origin: S.meta.origin, params: s.approx.params, state: S.approxState,
  });
  const clean = JSON.parse(JSON.stringify(shape));
  net.publishReveal(S.code, S.uid, key, { t: net.now(), shape: clean })
    .catch(() => {})
    .finally(() => setTimeout(() => S.pending.delete(key), 5000));
  if (me()?.role === 'hider') device.buzz('light');
}

// ─── Chats d'équipe ──────────────────────────────────────────────────────────
// Chaque équipe a son chat ; le MJ (créateur de la partie) a accès aux deux.
const TEAM_LABEL = { hunter: 'des chasseurs', hider: 'des cachés' };
const TEAM_SHORT = { hunter: 'Chasseurs', hider: 'Cachés' };

function chatTeams() {
  const p = me();
  if (!p || !S.meta) return [];
  if (isMurder()) return ['hider']; // mode Enquête : un seul chat pour tout le monde (+ le MJ)
  return isHost() ? ['hunter', 'hider'] : [p.role];
}
const teamLabel = (team) => (isMurder() ? 'général' : TEAM_LABEL[team]);

function subscribeChat() {
  if (!S.code) return;
  const teams = chatTeams();
  const key = teams.join(',');
  if (key === S.chatKey) return;
  S.chatKey = key;
  S.unwatchChat?.forEach((f) => f());
  for (const t of ['hunter', 'hider']) if (!teams.includes(t)) { delete S.chat[t]; delete S.chatIds[t]; }
  S.unwatchChat = teams.map((team) => net.watchChat(S.code, team, (msgs) => onChat(team, msgs)));
  if (S.chatOpen && !teams.includes(S.chatTeam)) {
    if (teams.length) { S.chatTeam = teams[0]; renderChatSheet(); } else closeChat();
  }
  refreshChatBadges();
}

function onChat(team, msgs) {
  if (!chatTeams().includes(team)) return;
  const first = !S.chatIds[team];
  const known = S.chatIds[team] ?? new Set();
  const list = Object.entries(msgs);
  if (first) {
    // À l'arrivée, l'historique existant n'est pas compté comme « non lu ».
    S.chatSeen[team] = Math.max(S.chatSeen[team] || 0, ...list.map(([, m]) => m.t || 0));
  } else {
    for (const [id, m] of list) {
      if (known.has(id) || m.uid === S.uid) continue;
      const looking = S.chatOpen && S.chatTeam === team;
      if (!looking) {
        const prefix = isHost() && !isMurder() ? `[${TEAM_SHORT[team]}] ` : '';
        toast(`💬 ${prefix}${m.name} : ${m.text.length > 60 ? m.text.slice(0, 60) + '…' : m.text}`, 'info');
        device.buzz('light');
      }
    }
  }
  S.chatIds[team] = new Set(list.map(([id]) => id));
  S.chat[team] = msgs;
  if (S.chatOpen && S.chatTeam === team) renderMessages();
  refreshChatBadges();
}

function unreadCount(team) {
  const seen = S.chatSeen[team] || 0;
  return Object.values(S.chat[team] || {}).filter((m) => m.uid !== S.uid && (m.t || 0) > seen).length;
}

function refreshChatBadges() {
  const counts = { hunter: unreadCount('hunter'), hider: unreadCount('hider') };
  counts.all = counts.hunter + counts.hider;
  document.querySelectorAll('[data-chat-badge]').forEach((el) => {
    const n = counts[el.dataset.chatBadge] || 0;
    el.textContent = n > 9 ? '9+' : n ? String(n) : '';
    el.classList.toggle('hidden', !n);
  });
}

function openChat(team) {
  const teams = chatTeams();
  if (!teams.length) return;
  S.chatTeam = teams.includes(team) ? team : teams.includes(S.chatTeam) ? S.chatTeam : (teams.includes(me()?.role) ? me().role : teams[0]);
  S.chatOpen = true;
  renderChatSheet();
}

function closeChat() {
  S.chatOpen = false;
  document.getElementById('chatSheet')?.remove();
}

function renderChatSheet() {
  document.getElementById('chatSheet')?.remove();
  const host = isHost();
  const team = S.chatTeam;
  const mute = isMurder() && S.meta?.status === 'running' && murder.amDead();
  const el = document.createElement('div');
  el.id = 'chatSheet';
  el.className = 'chat-sheet';
  el.innerHTML = `
    <div class="chat-backdrop"></div>
    <section class="chat-panel ${team}">
      <header class="chat-head">
        <div>
          <h3>💬 Chat ${teamLabel(team)}</h3>
          ${isMurder() ? '<small>Tous les joueurs et le MJ voient ces messages. Les morts ne parlent pas.</small>'
            : host ? '<small>👑 Tu es MJ : tu lis et écris dans les deux chats.</small>' : '<small>Seule ton équipe voit ces messages.</small>'}
        </div>
        <button class="icon-btn" id="chatClose" aria-label="Fermer">✕</button>
      </header>
      ${chatTeams().length > 1 ? `<div class="seg chat-tabs">
        <button data-team="hunter" class="${team === 'hunter' ? 'on' : ''}">🔦 Chasseurs <span class="badge-count" data-chat-badge="hunter"></span></button>
        <button data-team="hider" class="${team === 'hider' ? 'on' : ''}">🫥 Cachés <span class="badge-count" data-chat-badge="hider"></span></button>
      </div>` : ''}
      <div class="msgs" id="msgs"></div>
      <form class="composer" id="composer">
        <input id="chatInput" maxlength="300" autocomplete="off" placeholder="${mute ? 'Les morts ne parlent pas…' : isMurder() ? 'Message à tout le monde…' : 'Message à l’équipe…'}" ${mute ? 'disabled' : ''}>
        <button class="btn primary" type="submit" ${mute ? 'disabled' : ''}>Envoyer</button>
      </form>
    </section>`;
  document.body.appendChild(el);
  el.querySelector('.chat-backdrop').onclick = closeChat;
  el.querySelector('#chatClose').onclick = closeChat;
  el.querySelectorAll('[data-team]').forEach((b) => b.onclick = () => { S.chatTeam = b.dataset.team; renderChatSheet(); });
  el.querySelector('#composer').onsubmit = (e) => {
    e.preventDefault();
    const input = el.querySelector('#chatInput');
    const text = input.value.trim();
    if (!text || mute || !chatTeams().includes(S.chatTeam)) return;
    net.sendChat(S.code, S.chatTeam, { uid: S.uid, name: me()?.name || S.name || 'Joueur', text })
      .catch(() => toast('Message non envoyé.', 'warn'));
    input.value = '';
    input.focus();
  };
  renderMessages();
  refreshChatBadges();
}

function renderMessages() {
  const box = document.getElementById('msgs');
  if (!box) return;
  const team = S.chatTeam;
  const msgs = Object.values(S.chat[team] || {}).sort((a, b) => (a.t || 0) - (b.t || 0));
  const hostId = S.meta?.host;
  box.innerHTML = msgs.length
    ? msgs.map((m) => {
        const mine = m.uid === S.uid;
        const time = m.t ? new Date(m.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
        return `<div class="msg ${mine ? 'mine' : ''}">
          ${mine ? '' : `<span class="who" style="color:${colorFor(m.uid)}">${esc(m.name)}${m.uid === hostId ? ' 👑' : ''}</span>`}
          <p>${esc(m.text)}</p><time>${time}</time></div>`;
      }).join('')
    : `<p class="muted small center-text">${isMurder() ? 'Pas encore de message.' : `Pas encore de message. Les ${TEAM_SHORT[team].toLowerCase()} ${team === 'hunter' ? 'peuvent s’organiser ici' : 'peuvent se coordonner ici'}.`}</p>`;
  box.scrollTop = box.scrollHeight;
  S.chatSeen[team] = Math.max(S.chatSeen[team] || 0, ...msgs.map((m) => m.t || 0));
  refreshChatBadges();
}

// ─── Petits utilitaires d'interface ──────────────────────────────────────────
function refreshGps() {
  const el = $app.querySelector('#gps');
  if (!el) return;
  if (S.gpsError) { el.className = 'gps bad'; el.textContent = 'GPS ✕'; el.title = S.gpsError; el.onclick = () => { toast(S.gpsError, 'warn'); device.openLocationSettings(); }; return; }
  if (!S.pos) { el.className = 'gps wait'; el.textContent = 'GPS…'; return; }
  el.className = 'gps ok';
  el.textContent = `GPS ±${Math.round(S.pos.acc || 0)} m`;
}

let toastTimer;
function toast(text, kind = 'info') {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.className = `toast ${kind} show`;
  el.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

function confirmBox(text, onYes) {
  const el = document.createElement('div');
  el.className = 'modal';
  el.innerHTML = `<div class="modal-box"><p>${esc(text)}</p><div class="row"><button class="btn ghost" data-a="no">Annuler</button><button class="btn primary" data-a="yes">Oui</button></div></div>`;
  document.body.appendChild(el);
  el.onclick = (e) => {
    const a = e.target.dataset?.a;
    if (a || e.target === el) el.remove();
    if (a === 'yes') onYes();
  };
}

function getPath(o, path) { return path.split('.').reduce((x, k) => x?.[k], o); }
function setPath(o, path, v) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((x, k) => (x[k] ??= {}), o);
  target[last] = v;
}
function merge(base, over) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' ? merge(out[k], v) : v;
  }
  return out;
}

// Dans le navigateur, la page est suspendue quand elle passe en arrière-plan :
// on prévient le joueur à son retour si c'était pendant la partie.
if (!device.isNative) {
  let hiddenAt = null;
  document.addEventListener('visibilitychange', () => {
    const ph = S.meta ? phase() : null;
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (hiddenAt && (ph === 'hiding' || ph === 'hunting') && Date.now() - hiddenAt > 20000 && me()?.role === 'hider') {
      toast(`Traque était en arrière-plan ${fmtClock(Date.now() - hiddenAt)} : ta position n’a pas été envoyée pendant ce temps.`, 'warn');
    }
    hiddenAt = null;
    tick();
  });
}

boot();
