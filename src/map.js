// Carte OpenStreetMap (Leaflet), sans clé API.
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export function colorFor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h}, 85%, 60%)`;
}

export class GameMap {
  constructor(el) {
    this.map = L.map(el, { zoomControl: false, attributionControl: true }).setView([48.8566, 2.3522], 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap',
    }).addTo(this.map);
    this.layers = {
      zone: L.layerGroup().addTo(this.map),
      reveals: L.layerGroup().addTo(this.map),
      live: L.layerGroup().addTo(this.map),
      areas: L.layerGroup().addTo(this.map),
      objects: L.layerGroup().addTo(this.map),
      people: L.layerGroup().addTo(this.map),
      me: L.layerGroup().addTo(this.map),
    };
    this.centered = false;
  }

  invalidate() { setTimeout(() => this.map.invalidateSize(), 50); }

  setMe(pos, role) {
    this.layers.me.clearLayers();
    if (!pos) return;
    const cls = role === 'hunter' ? 'me-dot hunter' : 'me-dot';
    if (pos.acc && pos.acc < 500) {
      L.circle([pos.lat, pos.lng], { radius: pos.acc, color: '#4da3ff', weight: 1, fillOpacity: 0.08, interactive: false })
        .addTo(this.layers.me);
    }
    L.marker([pos.lat, pos.lng], { icon: L.divIcon({ className: '', html: `<div class="${cls}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false })
      .addTo(this.layers.me);
    if (!this.centered) { this.map.setView([pos.lat, pos.lng], 16); this.centered = true; }
  }

  recenter(pos) { if (pos) this.map.setView([pos.lat, pos.lng], Math.max(this.map.getZoom(), 16)); }

  setZone(origin, radius) {
    this.layers.zone.clearLayers();
    if (!origin || !radius) return;
    L.circle([origin.lat, origin.lng], {
      radius, color: '#ffffff', weight: 2, dashArray: '8 8', fill: false, interactive: false,
    }).addTo(this.layers.zone);
  }

  /** items : [{ id, name, shape, age, faded, mine }] */
  setReveals(items) {
    this.layers.reveals.clearLayers();
    for (const it of items) {
      const color = it.mine ? '#4da3ff' : colorFor(it.id);
      const style = {
        color, weight: it.faded ? 1 : 3, opacity: it.faded ? 0.35 : 0.95,
        fillColor: color, fillOpacity: it.faded ? 0.04 : 0.18,
        dashArray: it.mine ? '4 6' : null,
      };
      const s = it.shape;
      const layer = s.type === 'circle'
        ? L.circle([s.lat, s.lng], { ...style, radius: s.r })
        : L.polygon(s.pts, style);
      layer.addTo(this.layers.reveals);
      if (!it.faded) {
        const label = it.mine ? 'Ce que les autres voient de toi' : it.name;
        layer.bindTooltip(`<b>${escapeHtml(label)}</b><br>${it.age}${s.note ? ' · ' + escapeHtml(s.note) : ''}`, {
          permanent: true, direction: 'center', className: 'zone-label',
        });
      }
    }
  }

  /** Coéquipiers chasseurs (positions exactes) */
  setLive(items) {
    this.layers.live.clearLayers();
    for (const it of items) {
      L.marker([it.lat, it.lng], {
        icon: L.divIcon({ className: '', html: `<div class="mate-dot"><span>${escapeHtml(it.name)}</span></div>`, iconSize: [14, 14], iconAnchor: [7, 7] }),
        interactive: false,
      }).addTo(this.layers.live);
    }
  }

  /**
   * Marqueurs génériques (mode Enquête).
   * list : [{ lat, lng, icon, label, cls, onClick }]
   */
  setMarkers(layer, list) {
    const g = this.layers[layer];
    g.clearLayers();
    for (const it of list) {
      const html = `<div class="mk ${it.cls || ''}"><span class="mk-ico">${it.icon || '•'}</span>${it.label ? `<span class="mk-lbl">${escapeHtml(it.label)}</span>` : ''}</div>`;
      const m = L.marker([it.lat, it.lng], {
        icon: L.divIcon({ className: '', html, iconSize: [30, 30], iconAnchor: [15, 15] }),
        interactive: !!it.onClick,
        zIndexOffset: it.z || 0,
      });
      if (it.onClick) m.on('click', it.onClick);
      m.addTo(g);
    }
  }

  /** Cercles génériques : [{ lat, lng, r, color, dash, fill }] */
  setAreas(list) {
    this.layers.areas.clearLayers();
    for (const a of list) {
      L.circle([a.lat, a.lng], {
        radius: a.r, color: a.color || '#fff', weight: 2, dashArray: a.dash || null,
        fill: !!a.fill, fillColor: a.color, fillOpacity: a.fill || 0, interactive: false,
      }).addTo(this.layers.areas);
    }
  }

  fitTo(points) {
    if (!points.length) return;
    this.map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])).pad(0.2), { maxZoom: 17 });
    this.centered = true;
  }

  destroy() { this.map.remove(); }
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
