// Calendrier des révélations.
//
// Mode « percent » (par défaut) : la prochaine révélation a lieu après X % du
// temps restant ; sous un seuil (ex. 10 min) on passe à un intervalle fixe
// (ex. toutes les minutes).
// Mode « fixed » : toutes les N minutes.

export const DEFAULT_REVEAL = {
  type: 'percent',
  percent: 10,
  thresholdMin: 10,
  finalEveryMin: 1,
  minEveryMin: 1,
  fixedEveryMin: 5,
  atStart: true,
  warnSec: 15,
};

const MIN = 60000;

export function revealTimes(huntAt, endAt, cfg = DEFAULT_REVEAL) {
  const c = { ...DEFAULT_REVEAL, ...cfg };
  const out = [];
  if (!(endAt > huntAt)) return out;
  if (c.atStart) out.push(huntAt);

  if (c.type === 'fixed') {
    const step = Math.max(0.25, c.fixedEveryMin) * MIN;
    for (let t = huntAt + step; t < endAt - 1000; t += step) out.push(Math.round(t));
    return out;
  }

  const finalStep = Math.max(0.25, c.finalEveryMin) * MIN;
  const floor = Math.max(0.25, c.minEveryMin) * MIN;
  const threshold = Math.max(0, c.thresholdMin) * MIN;
  let t = huntAt;
  for (let guard = 0; guard < 5000; guard++) {
    const remaining = endAt - t;
    const step = remaining <= threshold + 1 ? finalStep : Math.max((remaining * c.percent) / 100, floor);
    // On ne « saute » pas par-dessus le seuil : la phase finale commence pile dessus.
    let next = t + step;
    // Si on arriverait juste au-dessus du seuil (moins d'un demi-intervalle final), on s'aligne aussi dessus.
    if (remaining > threshold + 1 && endAt - next < threshold + finalStep / 2) next = endAt - threshold;
    t = next;
    if (t >= endAt - 1000) break;
    out.push(Math.round(t));
  }
  return out;
}

/** Index de la dernière révélation déjà échue (-1 si aucune). */
export function dueIndex(times, now) {
  let i = -1;
  while (i + 1 < times.length && times[i + 1] <= now) i++;
  return i;
}

export function fmtClock(ms) {
  const neg = ms < 0;
  const s = Math.round(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const body = h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  return (neg ? '-' : '') + body;
}
