// Rendu de la waveform sur canvas.
// Prend les pics deja calcules (files.peaks) : aucun decodage, aucun
// telechargement, l'affichage est immediat meme sur un vieux telephone.

const DEFAULTS = {
  barWidth: 3,
  barGap: 1,
  minBarHeight: 2,
  idleColor: "#3b3152",
  playedColor: "#a78bfa",
  cursorColor: "#ffffff",
  markerColor: "#c4b5fd"
};

export class Waveform {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.opts = Object.assign({}, DEFAULTS, options);

    this.peaks = null;
    this.progress = 0;     // 0..1
    this.markers = [];     // [{ ratio, count, color, label, active, dim }]
    this.width = 0;
    this.height = 0;
    this.durationMs = 0;
    this._dragging = false;
    this._hoverX = null;   // souris au-dessus : trait fin et temps (option hover)
    this._layers = null;   // barres dessinées une fois, au repos et lues

    this.onSeek = options.onSeek || null;
    this.onMarker = options.onMarker || null;   // tap sur une pastille numérotée

    this._resize = this._resize.bind(this);
    this._observer = new ResizeObserver(this._resize);
    this._observer.observe(canvas);
    this._resize();

    if (this.onSeek) this._bindPointer();
  }

  setPeaks(peaks) {
    this.peaks = peaks && peaks.length ? peaks : null;
    this._layers = null;
    this.draw();
  }

  setProgress(ratio) {
    // pendant un glissement, c'est le doigt qui commande : la lecture en
    // cours ne doit pas ramener le curseur en arrière à chaque image
    if (this._dragging) return;
    this._setProgress(ratio);
  }

  _setProgress(ratio) {
    const next = clamp01(ratio);
    const movedPx = Math.abs(next - this.progress) * this.width;

    // L etat est enregistre avant toute optimisation : tant que le canvas
    // n est pas mesure (width = 0), un retour anticipe ici perdrait la
    // progression pour de bon, et _resize dessinerait toujours a zero.
    this.progress = next;

    // en dessous d un demi-pixel de deplacement, repeindre ne change rien
    if (this.width && movedPx < 0.5) return;
    this.draw();
  }

  // markers : [{ atMs, count, color?, label?, active?, dim?, id? }] ; duree
  // en ms pour convertir en ratio. Avec label : pastille numérotée en haut
  // (retours de mix), sinon simple trait.
  setMarkers(markers, durationMs) {
    this.durationMs = durationMs || 0;
    this.markers = (markers || [])
      .filter((m) => durationMs > 0 && m.atMs != null)
      .map((m) => ({
        ratio: clamp01(m.atMs / durationMs), count: m.count || 1, id: m.id || null,
        span: m.spanMs ? m.spanMs / durationMs : 0,
        color: m.color || null, label: m.label != null ? String(m.label) : null, active: !!m.active, dim: !!m.dim
      }))
      .sort((a, b) => a.ratio - b.ratio);
    this.draw();
  }

  destroy() {
    this._observer.disconnect();
    if (this._unbind) this._unbind();
  }

  // ------------------------------------------------------------ interne

  _resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    // Le canvas est en pixels physiques, la CSS en pixels logiques :
    // sans ca la waveform est floue sur tous les ecrans retina.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._dpr = dpr;
    this._layers = null;
    this.draw();
  }

  _bindPointer() {
    const canvas = this.canvas;
    let before = 0;

    const ratioAt = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      return clamp01((clientX - rect.left) / rect.width);
    };

    // pastille touchée ? (bande du haut, au plus près)
    const pinAt = (e) => {
      if (!this._pinned()) return null;
      const rect = canvas.getBoundingClientRect();
      const y = e.clientY - rect.top;
      if (y > PIN_BAND + 4) return null;
      const x = e.clientX - rect.left;
      let best = null;
      let dist = PIN_R + 6;
      for (const m of this.markers) {
        const d = Math.abs(this._pinX(m, this.width) - x);
        if (d < dist) { dist = d; best = m; }
      }
      return best;
    };

    const down = (e) => {
      const pin = pinAt(e);
      if (pin) {
        e.preventDefault();
        this._setProgress(pin.ratio);
        this.onSeek(pin.ratio, true);
        if (this.onMarker) this.onMarker(pin);
        return;
      }
      if (e.button) return;   // clic droit : menu du navigateur, pas un déplacement
      this._dragging = true;
      before = this.progress;
      canvas.setPointerCapture(e.pointerId);
      const r = ratioAt(e.clientX);
      this._setProgress(r);
      this.onSeek(r, false);
    };

    const move = (e) => {
      if (this.opts.hover && e.pointerType === "mouse") {
        this._hoverX = ratioAt(e.clientX) * this.width;
        if (!this._dragging) this.draw();
      }
      if (!this._dragging) return;
      e.preventDefault();
      const r = ratioAt(e.clientX);
      this._setProgress(r);
      this.onSeek(r, false);
    };
    const leave = () => { if (this._hoverX != null) { this._hoverX = null; this.draw(); } };

    const up = (e) => {
      if (!this._dragging) return;
      this._dragging = false;
      // true = geste termine : c'est la que le lecteur applique le seek reel
      this.onSeek(ratioAt(e.clientX), true);
    };

    // pointercancel = le navigateur a repris la main (le doigt fait defiler
    // la page). Ce n'est PAS un tap : surtout ne pas lancer la lecture.
    const cancel = () => {
      if (!this._dragging) return;
      this._dragging = false;
      this.progress = before;
      this.draw();
    };

    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", cancel);
    canvas.addEventListener("pointerleave", leave);

    this._unbind = () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("pointerleave", leave);
    };
  }

  draw() {
    const { ctx, width: w, height: h, opts } = this;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);

    // bande réservée en haut pour les pastilles numérotées
    const top = this._pinned() ? PIN_BAND : 0;
    const mid = top + (h - top) / 2;
    const playedX = this.progress * w;

    this._drawZones(w, h);
    if (!this.peaks) {
      this._drawFlat(mid, w);
    } else {
      // Les barres sont dessinées une seule fois (au repos, puis lues) :
      // pendant la lecture on ne fait que recopier deux images.
      if (!this._layers || this._layers.top !== top) this._buildLayers(top, mid);
      const { idle, played } = this._layers;
      const k = this._dpr || 1;
      ctx.drawImage(idle, 0, 0, w, h);
      if (playedX > 0.5) {
        ctx.clearRect(0, top, playedX, h - top);
        this._drawZones(playedX, h, w);
        ctx.drawImage(played, 0, 0, playedX * k, h * k, 0, 0, playedX, h);
      }
    }

    this._drawMarkers(w, h);

    if (this._hoverX != null && !this._dragging) this._drawHover(w, h);

    if (this.progress > 0) {
      ctx.fillStyle = opts.cursorColor;
      ctx.fillRect(Math.min(playedX, w - 2), 0, 2, h);
    }
  }

  _buildLayers(top, mid) {
    const { width: w, height: h, opts } = this;
    const k = this._dpr || 1;
    const slot = opts.barWidth + opts.barGap;
    const bars = Math.max(1, Math.floor(w / slot));
    const layer = (color) => {
      const c = document.createElement("canvas");
      c.width = this.canvas.width;
      c.height = this.canvas.height;
      const g = c.getContext("2d");
      g.setTransform(k, 0, 0, k, 0, 0);
      g.fillStyle = color;
      for (let i = 0; i < bars; i++) {
        const barH = Math.max(opts.minBarHeight, (this._sample(i, bars) / 255) * (h - top - 8));
        roundBar(g, i * slot, mid - barH / 2, opts.barWidth, barH);
      }
      return c;
    };
    this._layers = { top, idle: layer(opts.idleColor), played: layer(opts.playedColor) };
  }

  // Le passage visé par chaque retour, en fond de couleur derrière les barres
  // (upTo : seulement jusqu'à cette abscisse).
  _drawZones(upTo, h, w = upTo) {
    const { ctx } = this;
    for (const m of this.markers) {
      if (!m.span || !m.color) continue;
      const x = m.ratio * w;
      const end = Math.min(upTo, x + Math.max(10, m.span * w));
      if (end <= x) continue;
      ctx.globalAlpha = m.active ? 0.3 : m.dim ? 0.05 : 0.13;
      ctx.fillStyle = m.color;
      ctx.fillRect(x, 0, end - x, h);
    }
    ctx.globalAlpha = 1;
  }

  _drawHover(w, h) {
    const { ctx } = this;
    const x = this._hoverX;
    ctx.fillStyle = "rgba(255,255,255,.45)";
    ctx.fillRect(x, 0, 1, h);
    if (!this.durationMs) return;
    const label = formatTime((x / w) * this.durationMs / 1000);
    ctx.font = "500 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const tw = ctx.measureText(label).width + 10;
    const lx = Math.min(Math.max(x + 6, 0), w - tw);
    ctx.fillStyle = "rgba(14,11,20,.88)";
    ctx.fillRect(lx, 4, tw, 17);
    ctx.fillStyle = "#ECEAF0";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, lx + 5, 13);
  }

  // Le nombre de pics stockes (800) ne correspond pas au nombre de barres
  // affichables : on prend le maximum de la tranche pour ne pas gommer
  // les transitoires (une caisse claire ne doit pas disparaitre).
  _sample(index, bars) {
    const peaks = this.peaks;
    const start = Math.floor((index / bars) * peaks.length);
    const end = Math.max(start + 1, Math.floor(((index + 1) / bars) * peaks.length));
    let max = 0;
    for (let i = start; i < end && i < peaks.length; i++) {
      if (peaks[i] > max) max = peaks[i];
    }
    return max;
  }

  // Fichier sans pics (trop lourd, ou zip) : trait sobre, pas de faux dessin.
  _drawFlat(mid, w) {
    const { ctx, opts } = this;
    const playedX = this.progress * w;
    ctx.fillStyle = opts.idleColor;
    ctx.fillRect(0, mid - 1, w, 2);
    ctx.fillStyle = opts.playedColor;
    ctx.fillRect(0, mid - 1, playedX, 2);
  }

  _pinned() {
    return this.markers.some((m) => m.label);
  }

  _pinX(m, w) {
    return Math.min(Math.max(m.ratio * w, PIN_R + 1), w - PIN_R - 1);
  }

  _drawMarkers(w, h) {
    const { ctx, opts } = this;
    if (this._pinned()) return this._drawPins(w, h);
    for (const m of this.markers) {
      const x = m.ratio * w;
      // couleur fournie (retours de mix) : trait fin de la couleur de l'état,
      // les auteurs sont affichés à part, sous la forme d'onde
      if (m.color) {
        ctx.fillStyle = m.color;
        ctx.globalAlpha = m.dim ? 0.3 : m.active ? 1 : 0.75;
        ctx.fillRect(x - (m.active ? 1 : 0.5), 0, m.active ? 2 : 1, h);
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.fillStyle = opts.markerColor;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(x - 0.5, 0, 1, h);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(x, 4, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

const PIN_BAND = 24;
const PIN_R = 9;

// Retours de mix : trait de couleur à travers la forme d'onde et pastille
// numérotée au-dessus (la couleur dit l'état : à corriger, à vérifier,
// réglé). Deux pastilles trop proches : la seconde devient un simple point.
Waveform.prototype._drawPins = function (w, h) {
  const ctx = this.ctx;
  let lastX = -100;
  // les actives en dernier, pour passer au-dessus
  const order = this.markers.slice().sort((a, b) => Number(a.active) - Number(b.active));
  for (const m of order) {
    const x = m.ratio * w;
    const color = m.color || this.opts.markerColor;
    ctx.globalAlpha = m.dim ? 0.35 : m.active ? 1 : 0.8;
    ctx.fillStyle = color;
    ctx.fillRect(x - (m.active ? 1.5 : 1), PIN_BAND - 4, m.active ? 3 : 2, h - PIN_BAND + 4);
    ctx.globalAlpha = 1;
  }
  for (const m of order) {
    const x = this._pinX(m, w);
    const color = m.color || this.opts.markerColor;
    const tooClose = !m.active && Math.abs(x - lastX) < PIN_R * 2 - 2;
    ctx.globalAlpha = m.dim ? 0.45 : 1;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (tooClose) {
      ctx.arc(x, PIN_BAND / 2, 3.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const r = m.active ? PIN_R + 2 : PIN_R;
      ctx.arc(x, PIN_BAND / 2, r, 0, Math.PI * 2);
      ctx.fill();
      if (m.active) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.fillStyle = "#0E0B14";
      ctx.font = "700 " + (m.label.length > 1 ? 10 : 11) + "px -apple-system, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.label, x, PIN_BAND / 2 + 0.5);
      lastX = x;
    }
    ctx.globalAlpha = 1;
  }
};

function roundBar(ctx, x, y, w, h) {
  const r = Math.min(w / 2, h / 2, 1.5);
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.fill();
}

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// mm:ss, utilise par le lecteur et les commentaires horodates
export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m + ":" + String(s).padStart(2, "0");
}
