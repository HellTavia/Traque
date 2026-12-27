// ─────────────────────────────────────────────────────────────────────────────
// Modes d'approximation de la position.
//
// Le calcul se fait UNIQUEMENT sur le téléphone du joueur : la position exacte
// ne quitte jamais l'appareil, seule la forme approximative est envoyée.
//
// ➕ Ajouter un mode = ajouter une entrée dans MODES :
//   label, desc, params (réglages affichés au maître du jeu), compute(ctx) → forme
//   Formes possibles : { type:'circle', lat, lng, r }  ou  { type:'polygon', pts:[[lat,lng],…] }
//   ctx = { pos, history, now, huntAt, endAt, origin, params, state }
//   `state` est une mémoire propre au mode, conservée entre deux révélations.
// ─────────────────────────────────────────────────────────────────────────────
import { toXY, toLL, offset, dist, randomInDisk } from './geo.js';

/** Décalage « stable » : on ne retire au sort que si le joueur a bougé.
 *  Sans ça, un joueur immobile pourrait être localisé en croisant les cercles. */
function stableUnit(state, pos, moveThreshold, stable) {
  if (!stable || !state.unit || !state.anchor || dist(state.anchor, pos) > moveThreshold) {
    state.unit = randomInDisk();
    state.anchor = { lat: pos.lat, lng: pos.lng };
  }
  return state.unit;
}

function offsetCircle(pos, R, unit) {
  const c = offset(pos, unit.x * R * 0.85, unit.y * R * 0.85);
  return { type: 'circle', lat: c.lat, lng: c.lng, r: R };
}

function progress(now, huntAt, endAt) {
  if (!(endAt > huntAt)) return 0;
  return Math.min(1, Math.max(0, (now - huntAt) / (endAt - huntAt)));
}

const STABLE_PARAM = {
  key: 'stable',
  label: 'Anti-triangulation',
  type: 'bool',
  def: true,
  help: "Le décalage ne change que si le joueur bouge : impossible de le coincer en croisant les cercles s'il reste immobile.",
};

export const MODES = {
  circle: {
    label: 'Cercle décalé',
    icon: '◎',
    desc: 'Un cercle est affiché ; le joueur est quelque part dedans, pas forcément au centre.',
    params: [{ key: 'radius', label: 'Rayon', unit: 'm', def: 150, min: 20, max: 3000, step: 10 }, STABLE_PARAM],
    compute({ pos, params, state }) {
      const unit = stableUnit(state, pos, params.radius * 0.5, params.stable);
      return offsetCircle(pos, params.radius, unit);
    },
  },

  shrink: {
    label: 'Cercle qui rétrécit',
    icon: '⊚',
    desc: 'Le cercle est large au début de la chasse puis se resserre jusqu’à la fin.',
    params: [
      { key: 'rStart', label: 'Rayon au début', unit: 'm', def: 500, min: 20, max: 5000, step: 10 },
      { key: 'rEnd', label: 'Rayon à la fin', unit: 'm', def: 50, min: 5, max: 3000, step: 5 },
      STABLE_PARAM,
    ],
    compute({ pos, params, state, now, huntAt, endAt }) {
      const R = Math.round(params.rStart + (params.rEnd - params.rStart) * progress(now, huntAt, endAt));
      const unit = stableUnit(state, pos, R * 0.5, params.stable);
      return offsetCircle(pos, R, unit);
    },
  },

  grid: {
    label: 'Grille carrée',
    icon: '▦',
    desc: 'La carte est découpée en carrés ; on voit seulement la case où se trouve le joueur.',
    params: [{ key: 'cell', label: 'Taille des cases', unit: 'm', def: 200, min: 20, max: 3000, step: 10 }],
    compute({ pos, params, origin }) {
      const s = params.cell;
      const p = toXY(origin, pos);
      const i = Math.floor(p.x / s);
      const j = Math.floor(p.y / s);
      const pts = [
        [i * s, j * s], [(i + 1) * s, j * s], [(i + 1) * s, (j + 1) * s], [i * s, (j + 1) * s],
      ].map(([x, y]) => { const ll = toLL(origin, { x, y }); return [ll.lat, ll.lng]; });
      return { type: 'polygon', pts };
    },
  },

  hex: {
    label: 'Grille d’hexagones',
    icon: '⬡',
    desc: 'Comme la grille carrée, mais en alvéoles : les bords sont moins prévisibles.',
    params: [{ key: 'cell', label: 'Largeur des alvéoles', unit: 'm', def: 250, min: 20, max: 3000, step: 10 }],
    compute({ pos, params, origin }) {
      const size = params.cell / Math.sqrt(3); // rayon (centre → sommet), hexagones « pointe en haut »
      const p = toXY(origin, pos);
      let q = ((Math.sqrt(3) / 3) * p.x - (1 / 3) * p.y) / size;
      let r = ((2 / 3) * p.y) / size;
      // arrondi en coordonnées cubiques
      let x = q, z = r, y = -x - z;
      let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
      const dx = Math.abs(rx - x), dy = Math.abs(ry - y), dz = Math.abs(rz - z);
      if (dx > dy && dx > dz) rx = -ry - rz;
      else if (dy > dz) ry = -rx - rz;
      else rz = -rx - ry;
      q = rx; r = rz;
      const cx = size * Math.sqrt(3) * (q + r / 2);
      const cy = size * 1.5 * r;
      const pts = [];
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 180) * (60 * k - 30);
        const ll = toLL(origin, { x: cx + size * Math.cos(a), y: cy + size * Math.sin(a) });
        pts.push([ll.lat, ll.lng]);
      }
      return { type: 'polygon', pts };
    },
  },

  delayed: {
    label: 'Position en retard',
    icon: '⏱',
    desc: 'Zone assez précise, mais elle montre où était le joueur il y a quelques minutes.',
    params: [
      { key: 'delayMin', label: 'Retard', unit: 'min', def: 3, min: 0.5, max: 30, step: 0.5 },
      { key: 'radius', label: 'Rayon', unit: 'm', def: 40, min: 5, max: 1000, step: 5 },
      STABLE_PARAM,
    ],
    compute({ pos, history, now, params, state }) {
      const target = now - params.delayMin * 60000;
      let old = history.length ? history[0] : pos;
      for (const h of history) if (h.t <= target) old = h; else break;
      const unit = stableUnit(state, old, params.radius * 0.5, params.stable);
      const shape = offsetCircle(old, params.radius, unit);
      shape.note = `il y a ${params.delayMin} min`;
      return shape;
    },
  },

  surprise: {
    label: 'Surprise',
    icon: '🎲',
    desc: 'Un mode différent tiré au sort à chaque révélation (réglages par défaut).',
    params: [],
    compute(ctx) {
      const ids = Object.keys(MODES).filter((id) => id !== 'surprise');
      const id = ids[Math.floor(Math.random() * ids.length)];
      const mode = MODES[id];
      ctx.state[id] ||= {};
      const shape = mode.compute({ ...ctx, params: defaultParams(id), state: ctx.state[id] });
      shape.note = [mode.label.toLowerCase(), shape.note].filter(Boolean).join(' · ');
      return shape;
    },
  },
};

export function defaultParams(modeId) {
  const out = {};
  for (const p of MODES[modeId]?.params ?? []) out[p.key] = p.def;
  return out;
}

/** Calcule la forme publique à partir de la position exacte. */
export function approximate(modeId, ctx) {
  const mode = MODES[modeId] ?? MODES.circle;
  const params = { ...defaultParams(modeId), ...(ctx.params ?? {}) };
  ctx.state[modeId] ||= {};
  return mode.compute({ ...ctx, params, state: ctx.state[modeId] });
}
