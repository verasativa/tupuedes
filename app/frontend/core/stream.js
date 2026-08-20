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

export class SignalStream {
  /** @param {string} exercise @param {number} w @param {number} h */
  constructor(exercise, w, h) {
    this.exercise = exercise; this.w = w; this.h = h;
    this.side = /** @type {"L"|"R"} */ ('L');
    this.pending = null; this.pendingN = 0;
    this.f = {};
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
