/**
 * Gestos para abrir y cerrar la serie.
 *
 * Brazos arriba abre, brazos cruzados sobre el pecho cierra. Se eligieron por
 * ser máximamente distintos entre sí y no aparecer en ningún ejercicio del
 * alcance. Sostenidos 1.5 s, porque un gesto instantáneo compite con el ruido
 * y uno sostenido no compite con nada.
 *
 * Está en core/ y no en la app para poder evaluarlos contra video grabado, que
 * es como se evalúa todo lo demás.
 */
import { P } from './signals.js';

const px = (a, b, w, h) => Math.hypot((a[0] - b[0]) * w, (a[1] - b[1]) * h);

/** @returns {"arriba"|"cruzado"|null} */
export function detectGesture(lm, w, h) {
  if (!lm) return null;
  const need = [P.shoulderL, P.shoulderR, P.wristL, P.wristR];
  if (!need.every((i) => lm[i][3] > 0.5)) return null;
  // y crece hacia abajo: muñeca por encima del hombro es y menor
  if (lm[P.wristL][1] < lm[P.shoulderL][1] && lm[P.wristR][1] < lm[P.shoulderR][1]) return 'arriba';
  const sw = px(lm[P.shoulderL], lm[P.shoulderR], w, h) || 1;
  if (px(lm[P.wristL], lm[P.shoulderR], w, h) < 0.7 * sw &&
      px(lm[P.wristR], lm[P.shoulderL], w, h) < 0.7 * sw) return 'cruzado';
  return null;
}

/** Máquina de gestos: progreso del sostenido y disparo único por gesto. */
export class GestureWatcher {
  constructor(holdMs = 1500) {
    this.holdMs = holdMs;
    this.since = { arriba: 0, cruzado: 0 };
    this.armed = { arriba: true, cruzado: true };
  }
  /** @returns {{kind: string|null, progress: number, fired: string|null}} */
  step(lm, w, h, t) {
    const g = detectGesture(lm, w, h);
    let fired = null, progress = 0, kind = null;
    for (const k of ['arriba', 'cruzado']) {
      if (g === k) {
        this.since[k] ||= t;
        const prog = Math.min(1, (t - this.since[k]) / this.holdMs);
        if (this.armed[k]) {
          if (prog >= 1) { this.armed[k] = false; fired = k; }
          else { kind = k; progress = prog; }
        }
      } else { this.since[k] = 0; this.armed[k] = true; }
    }
    return { kind, progress, fired };
  }
}

/**
 * ¿Cabe el cuerpo entero en el cuadro? Es distinto del gate de visibilidad:
 * el gate pregunta si se ve lo que el ejercicio necesita medir; esto pregunta
 * si la persona está dentro del encuadre, que es lo que se puede corregir
 * moviendo la cámara. Medido sobre video real, la diferencia entre un encuadre
 * completo y uno recortado es de casi 20x en datos aprovechables.
 */
const FRAME_NEED = [P.shoulderL, P.shoulderR, P.hipL, P.hipR,
                    P.kneeL, P.kneeR, P.ankleL, P.ankleR];
export function fitsInFrame(lm, margin = 0.02) {
  if (!lm) return false;
  return FRAME_NEED.every((i) => lm[i][3] > 0.5 &&
    lm[i][0] > margin && lm[i][0] < 1 - margin &&
    lm[i][1] > margin && lm[i][1] < 1 - margin);
}
