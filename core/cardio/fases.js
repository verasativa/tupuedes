/**
 * La máquina de fases de un entrenamiento con banda cardíaca.
 *
 *   warmup (subir a la zona) → push → recovery (bajar) → warmup → ...
 *   ...y tras el último push, cooldown (60 s quieto) → done
 *
 * No sabe de DOM, ni de almacenamiento, ni de navegación. Recibe pulsaciones y
 * devuelve qué cambió; quien la llama pinta y guarda. Es el mismo contrato que
 * `core/machine.js` en reps, y por el mismo motivo: así la lógica se puede
 * correr sobre sesiones grabadas sin abrir un navegador.
 *
 * Vocabulario: la "zona de trabajo" arranca en `pisoTrabajo` y en el dial se
 * pinta AMARILLA. El código antes la llamaba "rojo", que contradecía lo que uno
 * ve en pantalla.
 *
 * Por qué existe `warmup` (medido sobre tres sesiones reales):
 *
 * El tiempo de subir hasta el piso ya existía —16% a 27% del reloj de la
 * sesión— pero vivía escondido dentro del push con el cronómetro congelado. Una
 * serie que arrancó en 97 bpm tardó 5:07 en tocar 154: cinco minutos mostrando
 * "05:00" fijo. Eso no era una serie mala, era calentamiento sin modelar.
 * Sacarlo a fase propia NO cambia el conteo — la puerta de salida del warmup es
 * la misma condición que arranca el cronómetro— es contabilidad y honestidad en
 * pantalla.
 *
 * Sólo la primera subida es prescriptiva. Las de entre series arrancan en
 * 144-150 bpm —ya estás caliente— así que ahí el mínimo va en 0 y la fase se
 * limita a etiquetar lo que ya pasaba.
 *
 * El mínimo se cuenta en segundos SOBRE EL PISO VERDE, no de reloj de pared:
 * con reloj de pared bastaría con dejar el teléfono encima de la máquina.
 */

/**
 * Cómo se decide avanzar. Es la costura por donde entra un protocolo distinto:
 * un HIIT por intervalos sustituye `cuentaPush` por un reloj puro y `recuperada`
 * por un umbral absoluto de pulso, y no toca nada más de este archivo.
 */
export const PROTOCOLO_ZONAS = {
  nombre: "zonas",

  /**
   * ¿Descuenta el cronómetro de serie este segundo?
   *
   * Compara CRUDO contra el piso, sin histéresis, a propósito. La histéresis
   * existe para que el indicador no parpadee; aplicada al conteo hacía otra
   * cosa: descontar hasta 151 en vez de 154. Medido sobre tres sesiones, de
   * 4236 s descontados 150 s eran con el pulso bajo el piso, 80 de ellos en
   * 153. Un segundo suelto que no cuente no se nota; regalar 3 bpm de piso sí.
   */
  cuentaPush: (bpm, cfg) => bpm !== null && bpm >= cfg.pisoTrabajo,

  /**
   * ¿Ya recuperaste lo suficiente para habilitar la serie siguiente?
   *
   * Ésta SÍ usa el estado filtrado, al revés que el cronómetro: arranca la
   * serie siguiente, así que tiene que coincidir con lo que muestra el
   * indicador y no adelantarse a él.
   */
  recuperada: (bpm, cfg, { enZona }) => bpm !== null && !enZona,
};

export const WARMUP_MIN_SEC = 180;
export const COOLDOWN_SEC = 60;

export class MaquinaCardio {
  /**
   * @param {object} cfg
   * @param {number} cfg.series            cuántas series tiene la sesión
   * @param {number} cfg.duracionPushSec   objetivo de cada serie
   * @param {number} cfg.pisoVerde         bpm sobre el cual se acredita subida
   * @param {number} cfg.pisoTrabajo       bpm donde empieza la zona de trabajo
   */
  constructor({
    series,
    duracionPushSec,
    pisoVerde,
    pisoTrabajo,
    warmupMinSec = WARMUP_MIN_SEC,
    cooldownSec = COOLDOWN_SEC,
    protocolo = PROTOCOLO_ZONAS,
    // Lo que sobre se guarda igual en cfg: un protocolo distinto trae sus
    // propios parámetros —el umbral de una puerta de recuperación, por
    // ejemplo— y los recibe por acá sin que esta clase tenga que conocerlos.
    ...resto
  }) {
    this.cfg = { series, duracionPushSec, pisoVerde, pisoTrabajo, cooldownSec, ...resto };
    this.warmupMinInicial = warmupMinSec;
    this.protocolo = protocolo;
    this.reiniciar();
  }

  reiniciar() {
    this.serie = 1;
    this.lecturasSerie = [];
    this.hrrInicioBpm = null;
    this.hrr60 = null;
    this.cooldownRestanteSec = 0;
    this._entrarWarmup(this.warmupMinInicial);
  }

  /**
   * Una pulsación. Va por separado del tick porque las lecturas llegan de la
   * banda a su propio ritmo: acumular max y promedio por ticks perdería las
   * lecturas que caen entre dos.
   */
  registrarLectura(bpm) {
    if (this.fase === "push" && bpm !== null) this.lecturasSerie.push(bpm);
  }

  /**
   * Un segundo.
   *
   * @param {number|null} bpm   null es "sin sensor": no se afirma nada
   * @param {{enZona: boolean}} zona  el estado FILTRADO, que viene de Zonas
   * @returns {{fase, serie, evento, mostrar, serieCerrada, hrr60}}
   *
   *   evento  null | 'push' | 'serie' | 'recuperada' | 'fin'
   *   mostrar {segundos, negativo} — qué va en el cronómetro de serie
   */
  tick(bpm, { enZona = false } = {}) {
    if (this.fase === "done") return this._resultado(null, null, null);

    let evento = null;
    let serieCerrada = null;
    let mostrar;

    if (this.fase === "warmup") {
      this.warmupSec++;
      // Sin sensor no se acredita: no podemos afirmar que estuviste subiendo.
      if (bpm !== null && bpm >= this.cfg.pisoVerde) this.warmupSobreVerdeSec++;
      // Cuenta hacia arriba, que es lo que de verdad está pasando. Antes acá se
      // mostraba el objetivo de la serie congelado, un número mintiendo.
      mostrar = { segundos: this.warmupSec, negativo: false };

      if (this._warmupListo(bpm)) {
        this._arrancarPush();
        evento = "push";
        // Arrancar el push SÍ reescribe el cronómetro, con la duración objetivo.
        mostrar = { segundos: this.restantePushSec, negativo: false };
      }
    } else if (this.fase === "push") {
      if (this.protocolo.cuentaPush(bpm, this.cfg)) {
        this.restantePushSec = Math.max(0, this.restantePushSec - 1);
      }
      mostrar = { segundos: this.restantePushSec, negativo: false };

      if (this.restantePushSec === 0) {
        serieCerrada = this._cerrarPush(bpm);
        evento = "serie";
        // Cerrar la serie no reescribe el cronómetro: se queda en 00:00 hasta
        // el tick siguiente, que ya es de la fase nueva.
      }
    } else if (this.fase === "recovery") {
      this.recuperacionSec++;
      mostrar = { segundos: this.recuperacionSec, negativo: true };

      if (this.protocolo.recuperada(bpm, this.cfg, { enZona })) {
        this.serie++;
        // Sin mínimo: a esta altura vienes de 145-150 bpm, ya estás caliente.
        this._entrarWarmup(0);
        evento = "recuperada";
        // Entrar al warmup tampoco reescribe el cronómetro: sigue mostrando la
        // recuperación hasta el tick siguiente.
      }
    } else if (this.fase === "cooldown") {
      this.cooldownRestanteSec = Math.max(0, this.cooldownRestanteSec - 1);
      mostrar = { segundos: this.cooldownRestanteSec, negativo: false };

      if (this.cooldownRestanteSec === 0) {
        // Si el sensor se cayó en el minuto, no inventamos: HRR queda en null.
        if (this.hrrInicioBpm !== null && bpm !== null) {
          this.hrr60 = this.hrrInicioBpm - bpm;
        }
        this.fase = "done";
        evento = "fin";
      }
    }

    return this._resultado(evento, mostrar, serieCerrada);
  }

  /* --- adentro ----------------------------------------------------- */

  _resultado(evento, mostrar, serieCerrada) {
    return {
      fase: this.fase,
      serie: this.serie,
      evento,
      mostrar,
      serieCerrada,
      hrr60: this.hrr60,
    };
  }

  _entrarWarmup(minSec) {
    this.fase = "warmup";
    this.warmupSec = 0;
    this.warmupSobreVerdeSec = 0;
    this.warmupMinSec = minSec;
    this.restantePushSec = this.cfg.duracionPushSec;
    this.recuperacionSec = 0;
  }

  /** Tiempo cumplido *y* dentro de la zona. */
  _warmupListo(bpm) {
    return (
      this.warmupSobreVerdeSec >= this.warmupMinSec &&
      bpm !== null &&
      bpm >= this.cfg.pisoTrabajo
    );
  }

  _arrancarPush() {
    this.fase = "push";
    this.restantePushSec = this.cfg.duracionPushSec;
  }

  _cerrarPush(bpm) {
    const lecturas = this.lecturasSerie;
    const resumen = {
      idx: this.serie,
      target_duration_sec: this.cfg.duracionPushSec,
      actual_push_sec: this.cfg.duracionPushSec,
      // El reloj de pared de la serie es warmup + push; guardarlos por separado
      // es lo que permite saber después si una serie fue mala o si simplemente
      // llegaste frío.
      warmup_sec: this.warmupSec,
      max_bpm: lecturas.length ? Math.max(...lecturas) : null,
      avg_bpm: lecturas.length ? lecturas.reduce((a, b) => a + b, 0) / lecturas.length : null,
      watts: null,
    };
    this.lecturasSerie = [];

    // Tras la última serie no hay nada que habilitar, así que la recuperación
    // deja de tener sentido y el pulso todavía está arriba: es el momento
    // exacto para medir HRR, y el único ancla comparable entre sesiones.
    if (this.serie >= this.cfg.series) this.entrarCooldown(bpm);
    else {
      this.fase = "recovery";
      this.recuperacionSec = 0;
    }
    return resumen;
  }

  /**
   * Entra a la cola post-esfuerzo. Público porque terminar a mano a mitad de un
   * push usa el mismo ancla —fin de esfuerzo— y por eso vale la pena ofrecer la
   * medición igual. Desde cualquier otra fase el ancla sería distinta y el
   * número no compararía con nada.
   */
  entrarCooldown(bpm) {
    this.fase = "cooldown";
    this.cooldownRestanteSec = this.cfg.cooldownSec;
    this.hrrInicioBpm = bpm ?? null;
  }
}
