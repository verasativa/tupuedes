/**
 * Conteo de pasos por oscilación de tobillos, para el suitcase carry.
 *
 * Al caminar, la diferencia de altura entre tobillos cambia de signo en cada
 * paso. Se cuenta con histéresis para no contar temblor cuando estás parada.
 */
export class StepCounter {
  constructor(threshold = 0.06) {
    this.th = threshold;
    this.sign = 0;
    this.count = 0;
  }
  step(feetDy) {
    if (!Number.isFinite(feetDy)) return this.count;
    if (feetDy > this.th && this.sign <= 0) { this.sign = 1; this.count++; }
    else if (feetDy < -this.th && this.sign >= 0) { this.sign = -1; this.count++; }
    return this.count;
  }
}
