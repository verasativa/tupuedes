/**
 * Calibración adaptativa por ventana móvil.
 *
 * Calibrar con percentiles sobre todo el video estaba mal planteado: tomaba
 * como "reposo" la postura de pie caminando entre series, que es más erguida
 * que la que tienes entre repetición y repetición. Con eso el esfuerzo nunca
 * bajaba del umbral de salida y no se cerraba ninguna repetición.
 *
 * Esta versión mira sólo los últimos `windowMs` y es causal: el mismo código
 * corre offline sobre JSONL y en vivo en el teléfono.
 *
 * @typedef {{ windowMs: number, pZero: number, pOne: number, minRange: number, invert: boolean }} CalibOpts
 */
export class Calibrator {
  /** @param {Partial<CalibOpts>} [opts] */
  constructor(opts = {}) {
    this.o = { windowMs: 30000, pZero: 85, pOne: 5, minRange: 0.15, invert: false, ...opts };
    this.buf = [];
    this.last = null;
  }

  q(p) {
    const a = this.buf.map((x) => x.v).sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
  }

  /** @returns {number} esfuerzo 0..1, o NaN mientras no haya rango para creerle. */
  push(v, t) {
    if (Number.isFinite(v)) {
      this.buf.push({ t, v });
      while (this.buf.length && t - this.buf[0].t > this.o.windowMs) this.buf.shift();
    }
    if (this.buf.length >= 30) {
      const zero = this.q(this.o.invert ? this.o.pOne : this.o.pZero);
      const one = this.q(this.o.invert ? this.o.pZero : this.o.pOne);
      // Una vez establecida se conserva: en un descanso largo la ventana pierde
      // rango y sin esto se perdería la referencia a mitad de serie.
      if (Math.abs(zero - one) >= this.o.minRange) this.last = { zero, one };
    }
    if (!this.last || !Number.isFinite(v)) return NaN;
    const e = (v - this.last.zero) / (this.last.one - this.last.zero);
    return e < 0 ? 0 : e > 1 ? 1 : e;
  }

  get calib() { return this.last; }
}
