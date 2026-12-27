// ─────────────────────────────────────────────────────────────────────────────
// Mode Enquête (façon Danganronpa) — logique pure, sans réseau ni interface.
// Testée par test/murder.test.js.
// ─────────────────────────────────────────────────────────────────────────────
import { offset, randomInDisk, dist } from './geo.js';

export const DEFAULT_MURDER = {
  killRadius: 15,      // m : distance max entre le tueur et sa cible
  pickRadius: 15,      // m : distance pour ramasser un objet / un indice
  discoverRadius: 20,  // m : distance pour découvrir le corps
  discoverers: 2,      // nombre de joueurs (hors tueur) pour déclencher l'enquête
  trapRadius: 8,       // m : rayon de déclenchement d'un piège
  trapArmSec: 60,      // s : délai avant qu'un piège soit armé
  poisonDelayMin: 5,   // min : délai d'effet du poison
  itemsPerRound: 8,    // objets ajoutés à chaque manche
  zoneStart: 300,      // m : rayon de la zone à la 1re manche
  zoneGrowth: 50,      // % d'agrandissement à chaque nouvelle manche
  voteMin: 2,          // min : durée du vote
  nonVoter: 'blank',   // 'blank' | 'random'
  victim: 'virtual',   // 'virtual' (corps virtuel) | 'stay' (la victime reste sur place)
};

// ─── Catalogue d'objets ──────────────────────────────────────────────────────
// kind : weapon | poison | trap | fake ; cat : sert au rapport d'autopsie
export const CATALOG = [
  { id: 'knife', kind: 'weapon', name: 'Couteau de cuisine', icon: '🔪', cat: 'lame' },
  { id: 'scissors', kind: 'weapon', name: 'Ciseaux', icon: '✂️', cat: 'lame' },
  { id: 'bat', kind: 'weapon', name: 'Batte de baseball', icon: '🏏', cat: 'contondant' },
  { id: 'candle', kind: 'weapon', name: 'Chandelier', icon: '🕯️', cat: 'contondant' },
  { id: 'rope', kind: 'weapon', name: 'Corde', icon: '🪢', cat: 'strangulation' },
  { id: 'arsenic', kind: 'poison', name: 'Arsenic', icon: '🧪', cat: 'poison' },
  { id: 'cyanide', kind: 'poison', name: 'Cyanure', icon: '☠️', cat: 'poison' },
  { id: 'mushroom', kind: 'poison', name: 'Champignon vénéneux', icon: '🍄', cat: 'poison' },
  { id: 'wire', kind: 'trap', name: 'Fil piège', icon: '🧵', cat: 'piège' },
  { id: 'beartrap', kind: 'trap', name: 'Piège à loup', icon: '🪤', cat: 'piège' },
  { id: 'fakekit', kind: 'fake', name: 'Kit de fausse piste', icon: '🎭', cat: 'fake' },
];
export const catalogById = Object.fromEntries(CATALOG.map((c) => [c.id, c]));

const KIND_WEIGHTS = { weapon: 40, poison: 25, trap: 15, fake: 20 };

export const KIND_LABEL = { weapon: 'Arme', poison: 'Poison', trap: 'Piège', fake: 'Fausse piste', evidence: 'Indice' };

const CAUSE = {
  lame: 'plaie causée par un objet tranchant',
  contondant: 'coup porté par un objet contondant',
  strangulation: 'strangulation',
  poison: 'empoisonnement',
  'piège': 'piège',
};

export const FAKE_TEMPLATES = [
  { icon: '🧥', title: 'Objet personnel', text: 'Un objet appartenant à {accused} a été retrouvé ici.' },
  { icon: '👁', title: 'Témoignage', text: 'Un témoin affirme avoir vu {accused} rôder par ici.' },
  { icon: '👣', title: 'Empreintes', text: 'Des traces de pas correspondant aux chaussures de {accused} partent d’ici.' },
];

/** Tire n objets au hasard (pondérés par catégorie) placés dans la zone. */
export function spawnItems(n, center, radius, rng = Math.random) {
  const byKind = {};
  for (const c of CATALOG) (byKind[c.kind] ||= []).push(c);
  const total = Object.values(KIND_WEIGHTS).reduce((a, b) => a + b, 0);
  const out = [];
  for (let i = 0; i < n; i++) {
    let r = rng() * total;
    let kind = 'weapon';
    for (const [k, w] of Object.entries(KIND_WEIGHTS)) { if ((r -= w) < 0) { kind = k; break; } }
    const pool = byKind[kind];
    const c = pool[Math.floor(rng() * pool.length)];
    const u = randomInDisk(rng);
    // On évite le tout bord de zone (0.92) pour que l'objet reste accessible.
    const p = offset(center, u.x * radius * 0.92, u.y * radius * 0.92);
    out.push({ type: c.id, kind: c.kind, name: c.name, icon: c.icon, cat: c.cat, lat: p.lat, lng: p.lng });
  }
  return out;
}

/** Point au hasard dans un anneau [rMin, rMax] autour d'un point. */
export function pointAround(p, rMin, rMax, rng = Math.random) {
  const a = rng() * 2 * Math.PI;
  const r = rMin + rng() * (rMax - rMin);
  return offset(p, Math.cos(a) * r, Math.sin(a) * r);
}

const pad = (n) => String(n).padStart(2, '0');
export function hhmm(t) {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** Fourchette horaire volontairement floue (± 5 min, arrondie à 5 min). */
export function fuzzyWindow(t) {
  const step = 5 * 60000;
  const lo = Math.floor((t - step) / step) * step;
  const hi = Math.ceil((t + step) / step) * step;
  return `entre ${hhmm(lo)} et ${hhmm(hi)}`;
}

/**
 * Génère les indices d'un meurtre.
 * murder = { victimName, killerName, item:{name,icon,cat,pickedAt,setAt}, method, givenAt, diedAt,
 *            lat, lng, delayMin, otherSuspect } (otherSuspect : nom d'un innocent proche)
 * Retourne [{ lat, lng, icon, title, text, real:true }]
 */
export function buildEvidence(m, rng = Math.random) {
  const body = { lat: m.lat, lng: m.lng };
  m = { ...m, item: { ...m.item, cat: m.item.cat ?? catalogById[m.item.type]?.cat ?? (m.method === 'poison' ? 'poison' : m.method === 'trap' ? 'piège' : undefined) } };
  const out = [];
  out.push({
    ...body, icon: '📄', title: 'Rapport d’autopsie',
    text: `Victime : ${m.victimName}. Décès estimé ${fuzzyWindow(m.diedAt)}. Cause : ${CAUSE[m.item.cat] ?? 'inconnue'}.`,
  });
  const near = pointAround(body, 5, 15, rng);
  if (m.method === 'poison') {
    out.push({
      ...near, icon: m.item.icon, title: `Flacon de ${m.item.name.toLowerCase()}`,
      text: `Il est vide. Le poison agit en ${m.delayMin} min environ : il a sans doute été administré ${fuzzyWindow(m.givenAt)}.`,
    });
  } else if (m.method === 'trap') {
    out.push({
      ...near, icon: m.item.icon, title: `Restes d’un piège (${m.item.name.toLowerCase()})`,
      text: `Le piège a été posé ${fuzzyWindow(m.item.setAt ?? m.diedAt)}, puis déclenché par la victime.`,
    });
  } else {
    out.push({
      ...near, icon: m.item.icon, title: `Arme du crime : ${m.item.name.toLowerCase()}`,
      text: m.item.pickedAt
        ? `Cette arme avait été ramassée sur la carte ${fuzzyWindow(m.item.pickedAt)}.`
        : 'Impossible de savoir quand elle a été ramassée.',
    });
  }
  if (m.otherSuspect) {
    const names = rng() < 0.5 ? [m.killerName, m.otherSuspect] : [m.otherSuspect, m.killerName];
    out.push({
      ...pointAround(body, 40, 120, rng), icon: '👁', title: 'Témoignage',
      text: `${m.method === 'poison' ? 'Au moment où le poison a dû être donné' : 'Vers l’heure du crime'}, quelqu’un a été aperçu près de la victime : c’était soit ${names[0]}, soit ${names[1]}.`,
    });
  }
  return out.map((e) => ({ ...e, real: true }));
}

export function fakeEvidence(fake, accusedName) {
  const t = FAKE_TEMPLATES[fake.tpl] ?? FAKE_TEMPLATES[0];
  return { lat: fake.lat, lng: fake.lng, icon: t.icon, title: t.title, text: t.text.replace('{accused}', accusedName), real: false };
}

/**
 * Dépouillement. voters : uids des votants ; votes : { uid: cibleUid } ;
 * rule : 'blank' | 'random' ; candidates : uids pouvant être désignés.
 * → { counts:{uid:n}, ballots:{uid: cible|null}, top: uid|null (null si égalité ou aucun vote) }
 */
export function tally(voters, votes, rule, candidates, rng = Math.random) {
  const counts = {};
  const ballots = {};
  for (const v of voters) {
    let target = votes?.[v];
    if (!target || !candidates.includes(target)) {
      if (rule === 'random') {
        const pool = candidates.filter((c) => c !== v);
        target = pool.length ? pool[Math.floor(rng() * pool.length)] : null;
      } else target = null;
    }
    ballots[v] = target ?? null;
    if (target) counts[target] = (counts[target] || 0) + 1;
  }
  let top = null, best = 0, tie = false;
  for (const [uid, n] of Object.entries(counts)) {
    if (n > best) { best = n; top = uid; tie = false; } else if (n === best) tie = true;
  }
  return { counts, ballots, top: tie ? null : top };
}

/** Joueur le plus proche d'un point (hors exclus), d'après un instantané {uid:{lat,lng}}. */
export function closestTo(point, snapshot, exclude = []) {
  let best = null, bd = Infinity;
  for (const [uid, p] of Object.entries(snapshot || {})) {
    if (exclude.includes(uid) || !p) continue;
    const d = dist(point, p);
    if (d < bd) { bd = d; best = uid; }
  }
  return best;
}
