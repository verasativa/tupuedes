"use strict";

/**
 * HIIT: intervalos con descanso gobernado por el pulso.
 *
 * Casi todo lo visible es de cardio. La pantalla de entrenamiento es la MISMA
 * —el dial, la aguja, el indicador, la barra— y lo que cambia son tres
 * decisiones que viven en `PROTOCOLO_INTERVALOS`, más los textos y los sonidos
 * que están acá.
 *
 * Por qué el audio importa más que en cardio: en cardio miras la pantalla
 * mientras pedaleas. Acá terminas un intervalo de 30 s reventada, apoyada en la
 * máquina, y lo único que puede decirte "ya, otra vez" es el sonido. Por eso
 * cada transición tiene tono propio y distinguible sin mirar.
 */
const Hiit = (() => {
  const CONFIG_KEY = "hiit.config";

  const POR_DEFECTO = {
    intervalos: 8,
    trabajoSec: 30,
    puertaRecuperacion: null, // se calcula del perfil si no hay nada guardado
    techo: null,
  };

  /**
   * Defaults calculados, que es lo que evita el formulario en blanco.
   *
   * El techo sale de Tanaka (ver `Profile.fcMaxEstimada`). La puerta va al 75%
   * de ese techo, que para 44 años da 133 — y da la casualidad útil de que cae
   * justo donde suele estar el piso verde que la gente ya eligió para cardio.
   * Si hay uno configurado se prefiere ése: es un número que la persona ya
   * pensó, contra uno que salió de una fórmula.
   */
  function calcular(perfil, configCardio) {
    const edad = Profile.ageAt(perfil);
    const techo = Profile.fcMaxEstimada(edad);
    const puerta = configCardio && configCardio.green
      ? configCardio.green
      : techo ? Math.round(techo * 0.75) : null;
    return { techo, puerta, edad };
  }

  function cargar() {
    let guardada = null;
    try {
      const crudo = localStorage.getItem(CONFIG_KEY);
      guardada = crudo ? JSON.parse(crudo) : null;
    } catch (err) {
      console.error("Config de HIIT corrupta", err);
    }
    return { ...POR_DEFECTO, ...(guardada || {}) };
  }

  function guardar(cfg) {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
      return true;
    } catch (err) {
      console.error("No se pudo guardar la config de HIIT", err);
      return false;
    }
  }

  /* --- Sonidos ------------------------------------------------------ *
   *
   * Tres criterios: que se distingan entre sí sin mirar, que el de arrancar
   * sea el más urgente —es el que te saca del descanso— y que ninguno se
   * parezca a los de reps, porque las dos apps suenan en el mismo gimnasio.
   */
  const SONIDOS = {
    // Arranca el intervalo: tres notas subiendo, fuerte y corto.
    arranca: [{ hz: 880, ms: 90, pausaMs: 10 }, { hz: 1174, ms: 90, pausaMs: 10 }, { hz: 1568, ms: 180 }],
    // Terminó el intervalo, a descansar: dos notas bajando.
    descansa: [{ hz: 660, ms: 120, pausaMs: 20 }, { hz: 440, ms: 200 }],
    // Te pasaste del techo: repetido y agudo, no se confunde con nada.
    techo: [{ hz: 1760, ms: 80, pausaMs: 60 }, { hz: 1760, ms: 80, pausaMs: 60 }, { hz: 1760, ms: 80 }],
    // Se acabó todo.
    fin: [{ hz: 523, ms: 140, pausaMs: 20 }, { hz: 659, ms: 140, pausaMs: 20 }, { hz: 784, ms: 320 }],
  };

  function sonar(cual) {
    if (SONIDOS[cual]) Sonido.secuencia(SONIDOS[cual]);
  }

  /* --- Textos de la pantalla compartida ----------------------------- */

  /** El paso del plan en curso, o null si no es una evaluación. */
  function pasoActual() {
    if (!state.hiit || !state.hiit.evaluacion) return null;
    return pasoDelPlan(state.hiit.plan, state.seriesIndex);
  }

  /** Cuántos intervalos tiene el bloque en curso y en cuál vas. */
  function posicionEnBloque() {
    const paso = pasoActual();
    if (!paso) return null;
    const mismos = state.hiit.plan.filter((p) => p.bloque === paso.bloque);
    const previos = state.hiit.plan
      .slice(0, state.seriesIndex - 1)
      .filter((p) => p.bloque === paso.bloque).length;
    return { bloque: paso.bloque, n: previos + 1, total: mismos.length };
  }

  /**
   * Qué hacer en este bloque, en una línea y sin ambigüedad.
   *
   * Es el punto entero de la evaluación: nadie se acuerda de un protocolo de
   * tres bloques a mitad de sesión, y menos reventada.
   */
  const INSTRUCCION = {
    A: "A FONDO desde el primer segundo. No dosifiques: tienes que decaer.",
    B: "Fuerte y sostenido. Duro, pero llegas al final.",
    C: "Tu ritmo de siempre, el de las series de 5.",
  };

  function etiquetaFase() {
    const pos = posicionEnBloque();
    if (pos) {
      const n = `${pos.bloque} · ${pos.n}/${pos.total}`;
      if (state.phase === "warmup") return state.warmupMinSec > 0 ? "Calentando" : n;
      if (state.phase === "recovery") return `Descanso · ${n}`;
      if (state.phase === "cooldown") return "Recuperación final";
      return n;
    }
    const n = `${state.seriesIndex}/${state.seriesCount}`;
    if (state.phase === "warmup") {
      return state.warmupMinSec > 0 ? "Calentando" : `Intervalo ${n}`;
    }
    if (state.phase === "recovery") return `Descanso (${n})`;
    if (state.phase === "cooldown") return "Recuperación final";
    return `Intervalo ${n}`;
  }

  /**
   * El indicador en HIIT dice menos que en cardio, a propósito.
   *
   * Durante el trabajo no hay nada que corregir: el reloj manda y tú vas a
   * tope, así que sobra cualquier flecha que te pida ajustar el ritmo. Lo único
   * que se avisa es pasarse del techo. Durante el descanso sí hay una
   * instrucción, y es una sola: bajar hasta la puerta.
   */
  function mensajeIndicador() {
    const bpm = state.currentBpm;
    if (state.phase === "warmup") {
      const falta = Math.max(0, state.warmupMinSec - state.warmupAboveGreenSec);
      if (falta > 0) {
        return bpm !== null && bpm >= state.green
          ? { forma: "circulo", texto: `Calentando: ${formatTime(falta)} más sobre ${state.green}.` }
          : { forma: "arriba", texto: `Sube sobre ${state.green} para que cuente el calentamiento.` };
      }
      return { forma: "arriba", texto: `Prepárate: arranca el intervalo ${state.seriesIndex}.` };
    }
    if (state.phase === "push") {
      const pos = posicionEnBloque();
      if (pos) return { forma: "circulo", texto: INSTRUCCION[pos.bloque] };
      return { forma: "circulo", texto: "¡A tope! El reloj manda, no el pulso." };
    }
    if (state.phase === "recovery") {
      const paso = pasoActual();
      if (paso) {
        const sig = state.hiit.plan[state.seriesIndex] || null;
        const aviso = sig && sig.bloque !== paso.bloque ? ` Después viene el bloque ${sig.bloque}.` : "";
        if (paso.descanso.tipo === "fijo") {
          const falta = Math.max(0, paso.descanso.seg - state.recoveryElapsedSec);
          return { forma: "abajo", texto: `Descansa ${formatTime(falta)}. Suelta de verdad — anota los vatios.${aviso}` };
        }
        const dif = bpm !== null ? bpm - paso.descanso.bpm : null;
        return {
          forma: "abajo",
          texto: dif !== null && dif > 0
            ? `Baja a ${paso.descanso.bpm}: faltan ${dif} bpm. Anota los vatios.${aviso}`
            : `Baja a ${paso.descanso.bpm}.${aviso}`,
        };
      }
      if (state.hiit.descansoModo === "fijo") {
        const falta = Math.max(0, state.hiit.descansoSec - state.recoveryElapsedSec);
        return { forma: "abajo", texto: `Descansa: ${formatTime(falta)}. Suelta de verdad, el músculo tarda más que el pulso.` };
      }
      const falta = bpm !== null ? bpm - state.hiit.puertaRecuperacion : null;
      return {
        forma: "abajo",
        texto: falta !== null && falta > 0
          ? `Baja hasta ${state.hiit.puertaRecuperacion}: te faltan ${falta} bpm.`
          : `Baja hasta ${state.hiit.puertaRecuperacion} para el intervalo siguiente.`,
      };
    }
    if (state.phase === "cooldown") {
      return { forma: "abajo", texto: `Para y quédate quieta: midiendo tu recuperación (${state.cooldownRemainingSec}s).` };
    }
    return { forma: null, texto: "¡Entrenamiento terminado!" };
  }

  return { CONFIG_KEY, POR_DEFECTO, calcular, cargar, guardar, sonar, etiquetaFase, mensajeIndicador, posicionEnBloque };
})();
window.Hiit = Hiit;
