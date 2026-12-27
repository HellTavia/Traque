// Outils géographiques : projection locale en mètres, distances, décalages.
const M_LAT = 110540; // mètres par degré de latitude
const M_LNG = 111320; // mètres par degré de longitude à l'équateur

export function toXY(origin, p) {
  const k = Math.cos((origin.lat * Math.PI) / 180);
  return { x: (p.lng - origin.lng) * M_LNG * k, y: (p.lat - origin.lat) * M_LAT };
}

export function toLL(origin, { x, y }) {
  const k = Math.cos((origin.lat * Math.PI) / 180);
  return { lat: origin.lat + y / M_LAT, lng: origin.lng + x / (M_LNG * k) };
}

/** Décale une position de dx/dy mètres (est/nord). */
export function offset(p, dx, dy) {
  return toLL(p, { x: dx, y: dy });
}

/** Distance en mètres (haversine). */
export function dist(a, b) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Point uniforme dans le disque unité. */
export function randomInDisk(rng = Math.random) {
  const r = Math.sqrt(rng());
  const a = rng() * 2 * Math.PI;
  return { x: r * Math.cos(a), y: r * Math.sin(a) };
}

/** Le point est-il dans la forme publiée ? (sert aux tests et à l'affichage) */
export function shapeContains(shape, p) {
  if (shape.type === 'circle') return dist(shape, p) <= shape.r + 0.5;
  if (shape.type === 'polygon') {
    const o = shape.pts[0];
    const q = toXY({ lat: o[0], lng: o[1] }, p);
    const pts = shape.pts.map(([lat, lng]) => toXY({ lat: o[0], lng: o[1] }, { lat, lng }));
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  return false;
}
