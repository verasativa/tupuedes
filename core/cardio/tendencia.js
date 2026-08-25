/**
 * Hacia dónde va el pulso.
 *
 * Sirve para avisar ANTES de que te salgas: proyecta la pendiente reciente unos
 * segundos hacia adelante y compara la proyección contra los umbrales, en vez
 * de esperar a cruzarlos.
 *
 * Enciende al instante y apaga con calma, igual que la alerta del techo: una
 * vez encendido el aviso se sostiene `sostenMs` aunque la proyección se cruce
 * de vuelta. Ésa es la parte que parpadeaba.
 */

export const VENTANA_MS = 6000;
export const HORIZONTE_SEC = 5;

/**
 * Bajo esta pendiente el pulso se trata como plano. El ruido residual real
 * resultó ser σ=0.31 bpm —mucho menos que los ±3 que asumía la simulación de la
 * histéresis—, así que el error típico de la pendiente en esta ventana es ~0.05
 * bpm/s y 0.10 ya son 2σ. Subirlo a 0.15 perdía 2 de cada 10 avisos.
 */
export const PENDIENTE_MINIMA = 0.1; // bpm/s

export const SOSTEN_MS = 3000;

export class Tendencia {
  constructor({
    ventanaMs = VENTANA_MS,
    horizonteSec = HORIZONTE_SEC,
    pendienteMinima = PENDIENTE_MINIMA,
    sostenMs = SOSTEN_MS,
  } = {}) {
    this.ventanaMs = ventanaMs;
    this.horizonteSec = horizonteSec;
    this.pendienteMinima = pendienteMinima;
    this.sostenMs = sostenMs;
    this.reiniciar();
  }

  reiniciar() {
    this.historia = [];
    this.aviso = { clase: null, hastaMs: 0 };
    return null;
  }

  registrar(bpm, ahoraMs) {
    this.historia.push({ t: ahoraMs, bpm });
    const corte = ahoraMs - this.ventanaMs;
    while (this.historia.length && this.historia[0].t < corte) this.historia.shift();
  }

  /** Pendiente en bpm/s por mínimos cuadrados, o 0 si es plana o hay poco dato. */
  pendiente() {
    const h = this.historia;
    if (h.length < 4) return 0;

    const abarcaSec = (h[h.length - 1].t - h[0].t) / 1000;
    if (abarcaSec < 3) return 0;

    const t0 = h[0].t;
    let sumaX = 0, sumaY = 0, sumaXX = 0, sumaXY = 0;
    for (const punto of h) {
      const x = (punto.t - t0) / 1000;
      sumaX += x;
      sumaY += punto.bpm;
      sumaXX += x * x;
      sumaXY += x * punto.bpm;
    }

    const denominador = h.length * sumaXX - sumaX * sumaX;
    if (denominador === 0) return 0;

    const pendiente = (h.length * sumaXY - sumaX * sumaY) / denominador;
    return Math.abs(pendiente) < this.pendienteMinima ? 0 : pendiente;
  }

  /** Dónde va a estar el pulso en `horizonteSec` si sigue así. */
  proyeccion(bpm) {
    if (bpm === null || bpm === undefined) return null;
    return bpm + this.pendiente() * this.horizonteSec;
  }

  /**
   * 'up' si vas camino a caerte de la zona, 'down' si vas camino a pasarte del
   * techo, null si no hay nada que avisar. Nunca apaga un aviso antes de
   * tiempo, sólo lo enciende antes.
   */
  avisar(bpm, ahoraMs, { pisoTrabajo, techo }) {
    const proyectado = this.proyeccion(bpm);
    let clase = null;
    if (proyectado !== null) {
      if (proyectado < pisoTrabajo) clase = "up";
      else if (proyectado > techo) clase = "down";
    }

    if (clase) this.aviso = { clase, hastaMs: ahoraMs + this.sostenMs };
    else if (this.aviso.clase && ahoraMs >= this.aviso.hastaMs) {
      this.aviso = { clase: null, hastaMs: 0 };
    }
    return this.aviso.clase;
  }
}
