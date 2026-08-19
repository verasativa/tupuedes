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
 * Dos modos:
 *
 * - `span`: el extremo sale de la propia señal (percentil bajo de la ventana).
 *   Se adapta solo, pero es circular: si haces diez repeticiones cortas, la
 *   calibración las asume completas. Y la primera repetición nunca cuenta,
 *   porque es la que establece el rango.
 * - `offset`: sólo el reposo es adaptativo; el extremo es el reposo más un
 *   objetivo fijo. La profundidad pasa a ser una meta declarada en vez de una
 *   consecuencia de lo que hiciste. Medido en una serie real: en modo span, de
 *   dos sentadillas se contó una, porque la primera se gastó calibrando.
 *
 * @typedef {{ windowMs: number, pZero: number, pOne: number, minRange: number,
 *             invert: boolean, mode: "span"|"offset", offset: number }} CalibOpts
 */
export class Calibrator {
  /** @param {Partial<CalibOpts>} [opts] */
  constructor(opts = {}) {
    this.o = { windowMs: 30000, pZero: 85, pOne: 5, minRange: 0.15, invert: false,
               mode: 'span', offset: 0, minSamples: 30, ...opts };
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
    if (this.buf.length >= this.o.minSamples) {
      if (this.o.mode === 'offset') {
        // Basta con conocer el reposo: el objetivo es fijo respecto de él, así
        // que la calibración está lista a los ~3 s y la primera repetición
        // cuenta como cualquier otra.
        const zero = this.q(this.o.pZero);
        this.last = { zero, one: zero + this.o.offset };
      } else {
        const zero = this.q(this.o.invert ? this.o.pOne : this.o.pZero);
        const one = this.q(this.o.invert ? this.o.pZero : this.o.pOne);
        // Una vez establecida se conserva: en un descanso largo la ventana
        // pierde rango y sin esto se perdería la referencia a mitad de serie.
        if (Math.abs(zero - one) >= this.o.minRange) this.last = { zero, one };
      }
    }
    if (!this.last || !Number.isFinite(v)) return NaN;
    const e = (v - this.last.zero) / (this.last.one - this.last.zero);
    return e < 0 ? 0 : e > 1 ? 1 : e;
  }

  get calib() { return this.last; }
}
