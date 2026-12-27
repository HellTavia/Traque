// Couche réseau : Firebase Realtime Database + connexion anonyme.
//
// Arborescence d'une partie : games/{CODE}/
//   meta      { host, status, settings, createdAt, startAt, huntAt, endAt, origin, bonus, endedAt, endReason }
//   players/{uid} { name, role, startRole, caught, caughtAt, online, outOfZone, joinedAt }
//   reveals/{uid}/{clé} { t, shape }      ← UNIQUEMENT des positions approximatives
//   live/{uid}  { lat, lng, t }           ← position exacte des chasseurs (lisible par les chasseurs seuls)
//   events/{id} { t, text, kind }
//   chat/{hunter|hider}/{id}              ← chats d'équipe
// Mode Enquête :
//   pos/{uid}, actions/{id}, priv/{uid}, secret, votes/{manche}/{uid}  ← MJ seulement (+ soi-même)
//   murder, items/{id}, evidence/{id}, presented/{id}                  ← publics
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import {
  getDatabase, ref, get, set, update, push, remove, onValue, onDisconnect, serverTimestamp, runTransaction,
} from 'firebase/database';
import { firebaseConfig } from './firebase-config.js';

let db, auth;
let serverOffset = 0;

export const now = () => Date.now() + serverOffset;

export async function connect() {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  onValue(ref(db, '.info/serverTimeOffset'), (s) => { serverOffset = s.val() || 0; });
  const user = await new Promise((resolve, reject) => {
    const stop = onAuthStateChanged(auth, (u) => {
      if (u) { stop(); resolve(u); }
    });
    signInAnonymously(auth).catch(reject);
  });
  return user.uid;
}

const g = (code, path = '') => ref(db, `games/${code}${path ? '/' + path : ''}`);

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode() {
  let c = '';
  for (let i = 0; i < 5; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return c;
}

export async function createGame(uid, name, settings) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = randomCode();
    const res = await runTransaction(g(code, 'meta'), (cur) => {
      if (cur) return; // déjà pris
      return { host: uid, status: 'lobby', settings, createdAt: Date.now(), bonus: 0 };
    });
    if (res.committed) {
      await joinGame(code, uid, name, 'hunter');
      return code;
    }
  }
  throw new Error('Impossible de créer une partie, réessaie.');
}

export async function gameExists(code) {
  return (await get(g(code, 'meta/status'))).exists();
}

export async function getMeta(code) {
  return (await get(g(code, 'meta'))).val();
}

/** Supprime toute la partie (autorisé à l'hôte uniquement par les règles). */
export const deleteGame = (code) => remove(g(code));

export async function getStatus(code) {
  return (await get(g(code, 'meta/status'))).val();
}

export async function joinGame(code, uid, name, role = 'hider') {
  const pRef = g(code, `players/${uid}`);
  const existing = (await get(pRef)).val();
  await update(pRef, {
    name,
    role: existing?.role ?? role,
    caught: existing?.caught ?? false,
    online: true,
    joinedAt: existing?.joinedAt ?? serverTimestamp(),
  });
  onDisconnect(g(code, `players/${uid}/online`)).set(false);
}

export function leaveLobby(code, uid) {
  return remove(g(code, `players/${uid}`));
}

/** Écoute toute la partie. Retourne une fonction pour se désabonner. */
export function watchGame(code, handlers) {
  const offs = [];
  const on = (path, cb, onErr) => offs.push(onValue(g(code, path), (s) => cb(s.val()), onErr ?? (() => {})));
  on('meta', handlers.meta);
  on('players', (v) => handlers.players(v || {}));
  on('reveals', (v) => handlers.reveals(v || {}));
  on('events', (v) => handlers.events(v || {}));
  return () => offs.forEach((off) => off());
}

/** Les positions exactes des chasseurs : la règle Firebase refuse la lecture aux cachés. */
export function watchLive(code, cb) {
  return onValue(g(code, 'live'), (s) => cb(s.val() || {}), () => cb({}));
}

export const setMeta = (code, patch) => update(g(code, 'meta'), patch);
export const setPlayer = (code, uid, patch) => update(g(code, `players/${uid}`), patch);
export const setPlayers = (code, patch) => update(g(code, 'players'), patch);
export const publishReveal = (code, uid, key, data) => set(g(code, `reveals/${uid}/${key}`), data);
export const publishLive = (code, uid, data) => set(g(code, `live/${uid}`), data);
export const clearLive = (code, uid) => remove(g(code, `live/${uid}`));
export const addEvent = (code, text, kind = 'info') => push(g(code, 'events'), { t: serverTimestamp(), text, kind });

export async function bumpBonus(code) {
  await runTransaction(g(code, 'meta/bonus'), (n) => (n || 0) + 1);
}

// ─── Chats d'équipe : chat/hunter et chat/hider ─────────────────────────────
// Les règles Firebase ne laissent lire un chat qu'à son équipe et au MJ.
export function watchChat(code, team, cb) {
  return onValue(g(code, `chat/${team}`), (s) => cb(s.val() || {}), () => cb({}));
}
export const sendChat = (code, team, msg) => push(g(code, `chat/${team}`), { ...msg, t: serverTimestamp() });
export const clearChat = (code) => remove(g(code, 'chat'));

// ─── Accès générique (mode Enquête) ──────────────────────────────────────────
// Les chemins sont relatifs à games/{code}. Les règles Firebase décident qui
// peut lire/écrire quoi (positions et secrets réservés au MJ).
export function watch(code, path, cb) {
  return onValue(g(code, path), (s) => cb(s.val()), () => cb(null));
}
/** Mise à jour multi-chemins atomique : { 'items/x': null, 'priv/u/inv/x': {...} } */
export const patch = (code, multi) => update(g(code), multi);
export const setAt = (code, path, v) => set(g(code, path), v);
export const removeAt = (code, path) => remove(g(code, path));
export async function pushTo(code, path, v) {
  const r = push(g(code, path));
  await set(r, v);
  return r.key;
}
export const newKey = (code, path) => push(g(code, path)).key;
export const serverTime = () => serverTimestamp();

export async function resetForReplay(code) {
  await Promise.all([remove(g(code, 'reveals')), remove(g(code, 'live')), remove(g(code, 'events'))]);
}
