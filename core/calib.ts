// Calibración adaptativa por ventana móvil.
//
// El error anterior fue calibrar con percentiles sobre el video completo: el
// "reposo" salía de todo el tiempo de pie entre series, que es una postura más
// erguida que la que tienes entre repetición y repetición. Con eso el esfuerzo
// nunca bajaba del umbral de salida y no se cerraba ninguna repetición.
//
// Esta versión mira sólo los últimos `windowMs` y es causal, así que el mismo
// código sirve offline y en vivo en el teléfono.

export interface CalibOpts {
  windowMs: number;
  pZero: number;    // percentil que representa el reposo
  pOne: number;     // percentil que representa el extremo
  minRange: number; // rango mínimo para creerle a la calibración
  invert: boolean;  // true si el extremo está por ENCIMA del reposo (hip thrust)
}

export class Calibrator {
  private buf: { t: number; v: number }[] = [];
  private last: { zero: number; one: number } | null = null;
  private o: CalibOpts;

  constructor(o: Partial<CalibOpts> = {}) {
    this.o = { windowMs: 30000, pZero: 85, pOne: 5, minRange: 0.15, invert: false, ...o };
  }

  private q(p: number): number {
    const a = this.buf.map((x) => x.v).sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
  }

  /** Devuelve el esfuerzo 0..1, o NaN mientras no haya rango suficiente para creerle. */
  push(v: number, t: number): number {
    if (Number.isFinite(v)) {
      this.buf.push({ t, v });
      while (this.buf.length && t - this.buf[0].t > this.o.windowMs) this.buf.shift();
    }
    if (this.buf.length >= 30) {
      const zero = this.q(this.o.invert ? this.o.pOne : this.o.pZero);
      const one = this.q(this.o.invert ? this.o.pZero : this.o.pOne);
      // Una vez establecida, la calibración se conserva: durante un descanso
      // largo la ventana pierde rango y sin esto se perdería la referencia.
      if (Math.abs(zero - one) >= this.o.minRange) this.last = { zero, one };
    }
    if (!this.last || !Number.isFinite(v)) return NaN;
    const e = (v - this.last.zero) / (this.last.one - this.last.zero);
    return e < 0 ? 0 : e > 1 ? 1 : e;
  }

  get calib() { return this.last; }
}
