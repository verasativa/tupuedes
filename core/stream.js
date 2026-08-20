/**
 * Pipeline de señales: de un frame de landmarks a señales suavizadas y listas
 * para la máquina de estados.
 *
 * Vive aquí y no en cada consumidor porque tiene estado y decisiones sutiles:
 * la elección de lado con histéresis y el suavizado. Cambiar de lado a mitad de
 * una repetición mete un salto que la máquina leería como movimiento.
 */
import { computeSignals, OneEuro } from './signals.js';

const SIDE_MARGIN = 0.12;
const SIDE_FRAMES = 8;

// Ventana para estimar la pierna estirada. Misma duración que usaba el
// calibrador, por la misma razón: es el horizonte en que una postura de reposo
// sigue siendo representativa.
const LEG_WINDOW_MS = 30000;
const LEG_P = 95;

export class SignalStream {
  /** @param {string} exercise @param {number} w @param {number} h */
  constructor(exercise, w, h) {
    this.exercise = exercise; this.w = w; this.h = h;
    this.side = /** @type {"L"|"R"} */ ('L');
    this.pending = null; this.pendingN = 0;
    this.f = {};
    this.legBuf = [];
  }

  /**
   * Largo de la pierna estirada, en píxeles de imagen.
   *
   * En imagen la pierna sólo puede *acortarse* respecto de su largo real —por
   * escorzo al flexionarse— nunca alargarse. Así que el percentil alto de una
   * ventana reciente es la pierna estirada, y sirve de denominador estable para
   * medir cuánto bajó la cadera. Se usa un percentil y no el máximo porque el
   * máximo se queda clavado en el primer landmark ruidoso que reporte una
   * pierna más larga de la cuenta.
   *
   * @param {number} legLen largo instantáneo @param {number} t
   * @returns {number} NaN mientras no haya ninguna muestra
   */
  legRef(legLen, t) {
    if (Number.isFinite(legLen) && legLen > 0) {
      this.legBuf.push({ t, l: legLen });
      while (this.legBuf.length && t - this.legBuf[0].t > LEG_WINDOW_MS) this.legBuf.shift();
    }
    if (!this.legBuf.length) return NaN;
    const a = this.legBuf.map((x) => x.l).sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor((LEG_P / 100) * a.length))];
  }

  sm(k, x, t) {
    this.f[k] ??= new OneEuro(1.2, 0.02);
    return this.f[k].filter(x, t);
  }

  /** @param {import('./signals.js').Frame} frame */
  push(frame) {
    const free = computeSignals(frame, this.w, this.h, this.exercise);
    if (free.ok) {
      const other = this.side === 'L' ? 'R' : 'L';
      const alt = computeSignals(frame, this.w, this.h, this.exercise, other);
      if (alt.vis > free.vis + SIDE_MARGIN) {
        if (this.pending === other) this.pendingN++;
        else { this.pending = other; this.pendingN = 1; }
        if (this.pendingN >= SIDE_FRAMES) { this.side = other; this.pending = null; this.pendingN = 0; }
      } else { this.pending = null; this.pendingN = 0; }
    }
    const s = computeSignals(frame, this.w, this.h, this.exercise, this.side);
    if (s.ok) {
      // Se renormaliza ANTES de suavizar: suavizar el cociente malo y después
      // corregirlo daría una señal distinta.
      const ref = this.legRef(s.legLen, s.t);
      if (ref > 0) {
        s.legRef = ref;
        s.hipNorm = s.hipSpan / ref;
        s.feetDy = s.feetSpan / ref;
      }
      s.hipNorm = this.sm('hipNorm', s.hipNorm, s.t);
      s.hip = this.sm('hip', s.hip, s.t);
      s.knee = this.sm('knee', s.knee, s.t);
      s.torso = this.sm('torso', s.torso, s.t);
      s.bodyLine = this.sm('bodyLine', s.bodyLine, s.t);
      s.bodyIncl = this.sm('bodyIncl', s.bodyIncl, s.t);
    }
    return s;
  }
}
