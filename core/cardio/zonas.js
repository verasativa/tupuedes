/**
 * En qué zona estás, sin parpadear.
 *
 * Dos umbrales, dos tratamientos distintos, y la diferencia es deliberada:
 *
 *   piso de trabajo   entra al llegar, sale HISTERESIS_BPM más abajo, y en
 *                     ambos sentidos el cambio tiene que sostenerse
 *   techo             enciende al INSTANTE, sin esperar confirmación, porque
 *                     es un aviso de seguridad y retrasarlo 4 s sería peor que
 *                     un parpadeo. Lo que sí se confirma es el apagado, que es
 *                     lo que parpadeaba.
 *
 * OJO con lo que esta clase NO decide: el cronómetro de serie no la consulta.
 * Ése compara crudo contra el piso (`bpm >= pisoTrabajo`), a propósito. La
 * histéresis existe para que el indicador no tiemble; aplicada al conteo hacía
 * otra cosa —descontar hasta 151 en vez de 154—, y medido sobre tres sesiones
 * reales eso eran 150 s de 4236 descontados con el pulso bajo el piso, 80 de
 * ellos en 153. Un segundo suelto que no cuente no se nota; regalar 3 bpm de
 * piso sí.
 *
 * Consecuencia buscada: en 152 el reloj está detenido y la flecha te dice que
 * subas. Coinciden en el mensaje aunque no en el umbral.
 */

export const HISTERESIS_BPM = 3;

/** Cuántas lecturas seguidas hacen falta para aceptar un cambio (~4 s a 1 Hz). */
export const LECTURAS_PARA_CONFIRMAR = 4;

/**
 * Acepta `deseado` sólo si se repite `necesarias` veces seguidas.
 * Devuelve el estado que corresponde ahora.
 *
 * `pendiente` es el contador, y se muta: es el que recuerda cuántas van.
 */
export function confirmarCambio(pendiente, deseado, actual, necesarias = LECTURAS_PARA_CONFIRMAR) {
  if (deseado === actual) {
    pendiente.deseado = null;
    pendiente.n = 0;
    return actual;
  }
  if (pendiente.deseado === deseado) pendiente.n++;
  else {
    pendiente.deseado = deseado;
    pendiente.n = 1;
  }
  if (pendiente.n >= necesarias) {
    pendiente.deseado = null;
    pendiente.n = 0;
    return deseado;
  }
  return actual;
}

export class Zonas {
  /**
   * @param {object} cfg
   * @param {number} cfg.pisoTrabajo  bpm donde empieza la zona de trabajo
   * @param {number} cfg.techo        bpm sobre el cual se dispara la alerta
   */
  constructor({ pisoTrabajo, techo, histeresis = HISTERESIS_BPM, necesarias = LECTURAS_PARA_CONFIRMAR }) {
    this.pisoTrabajo = pisoTrabajo;
    this.techo = techo;
    this.histeresis = histeresis;
    this.necesarias = necesarias;
    this.reiniciar();
  }

  reiniciar() {
    this.enZona = false;
    this.sobreTecho = false;
    this.pendienteZona = { deseado: null, n: 0 };
    this.pendienteTecho = { deseado: null, n: 0 };
  }

  /** @returns {{enZona: boolean, sobreTecho: boolean}} */
  actualizar(bpm) {
    const quiereZona = this.enZona
      ? !(bpm < this.pisoTrabajo - this.histeresis)
      : bpm >= this.pisoTrabajo;
    this.enZona = confirmarCambio(this.pendienteZona, quiereZona, this.enZona, this.necesarias);

    if (bpm > this.techo) {
      this.sobreTecho = true;
      this.pendienteTecho.deseado = null;
      this.pendienteTecho.n = 0;
    } else if (this.sobreTecho) {
      const quiereApagar = bpm <= this.techo - this.histeresis;
      this.sobreTecho = confirmarCambio(this.pendienteTecho, !quiereApagar, true, this.necesarias);
    }

    return { enZona: this.enZona, sobreTecho: this.sobreTecho };
  }
}
