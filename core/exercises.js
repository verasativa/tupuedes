/**
 * Configuración por ejercicio. Un solo lugar donde viven los umbrales, para el
 * laboratorio y para la app.
 */
import { Calibrator } from './calib.js';
import { StepCounter } from './steps.js';

const GATE = { visMin: 0.60, visDrop: 0.45, graceMs: 600 };

/** Objetivo de profundidad de la sentadilla, en fracción de largo de pierna
 *  por debajo de la altura de cadera en reposo. Es el ÓPTIMO, no el umbral de
 *  conteo: ver ACTIVACION. */
export const DEPTH = { suave: 0.22, normal: 0.30, profunda: 0.38 };

/**
 * Umbral de ACTIVACIÓN de la sentadilla: a partir de acá hubo repetición y se
 * cuenta. Es deliberadamente bajo y separado del óptimo.
 *
 * Fundir los dos en un número da la peor combinación: o cuenta repeticiones que
 * no llegan a la meta, o deja de contar repeticiones que sí ocurrieron. Medido
 * en el gimnasio, el piso de ruido —incluido el acomodo previo— no pasa de 0.13
 * y los fondos van de 0.26 a 0.34, así que 0.15 separa con margen de sobra.
 */
export const ACTIVACION = 0.15;

/** El reposo de la sentadilla ya no se calibra.
 *
 *  Con la pierna estirada como denominador (ver `SignalStream.legRef`), hipNorm
 *  vale 1.0 de pie por construcción, para cualquier estatura y cualquier
 *  distancia de cámara: el denominador ES la pierna. Medido sobre cuatro series
 *  de dos personas distintas, el cero real quedó entre 0.966 y 0.989 — una
 *  dispersión del 8% del recorrido objetivo, que no cambia ningún conteo.
 *
 *  Calibrarlo no aportaba nada y a cambio metía estado que la frontera JSONL no
 *  transportaba: el laboratorio contaba distinto que la app sobre los mismos
 *  landmarks, porque la app llegaba a la serie con el calibrador precalentado
 *  desde el reposo, y esos cuadros no se graban. Sin calibrador, el JSONL
 *  contiene todo lo que determina el conteo.
 */
export const DE_PIE = 1.0;

export function configFor(exercise, opts = {}) {
  if (exercise === 'plank') {
    return {
      kind: 'hold', ...GATE, visMin: 0.5, visDrop: 0.35,
      // minHoldMs es la ACTIVACIÓN: menos que eso es entrar y salir de posición,
      // no una plancha. optimoMs es el objetivo que dispara la señal de logro.
      onMs: 800, offMs: 800, minHoldMs: 5000,
      optimoMs: opts.optimoMs ?? 40000,
      // bodyIncl distingue plancha de estar de pie: de pie ~0, plancha ~90.
      predicate: (s) => s.bodyIncl > 55 && s.bodyLine > 150,
    };
  }
  if (exercise === 'carry') {
    // El carry no se cuenta, se cronometra: lo que importa es tiempo bajo carga
    // y cuánto te vas de lado. Requiere caminar dentro del cuadro, así que hay
    // que grabarlo de lejos y de frente.
    const stepper = new StepCounter();
    return {
      kind: 'hold', ...GATE, visMin: 0.5, visDrop: 0.35,
      onMs: 1200, offMs: 1200, minHoldMs: 4000,
      predicate: (s) => s.bodyIncl < 35 && Number.isFinite(s.lean),
      observe: (s) => stepper.step(s.feetDy),
      stepper,
    };
  }
  if (exercise === 'hipthrust') {
    // El reposo del hip thrust es abajo y el extremo es el bloqueo: percentil
    // bajo como reposo, y el objetivo son 55 grados más de extensión.
    const cal = new Calibrator({ mode: 'offset', pZero: 15, offset: 55, minSamples: 10 });
    return {
      kind: 'reps', ...GATE,
      signal: (s) => s.hip,
      effortOf: (s) => cal.push(s.hip, s.t),
      enter: 0.60, exit: 0.25, hyst: 0.12, start: 0.32,
      minROM: 0.55, minMs: 600, maxMs: 15000,
      optimo: 1.0,
      calibrator: cal,
    };
  }
  // Sentadilla. El esfuerzo se expresa en fracción del ÓPTIMO: 1.0 es haber
  // llegado a la profundidad objetivo, y puede pasarse de 1. Así el umbral de
  // logro es siempre 1.0 sea cual sea la meta configurada, y cambiar la meta no
  // obliga a re-derivar los demás umbrales.
  const optimo = opts.depth ?? DEPTH.normal;
  const activacion = opts.activacion ?? ACTIVACION;
  return {
    kind: 'reps', ...GATE,
    signal: (s) => s.hipNorm,
    effortOf: (s) => (DE_PIE - s.hipNorm) / optimo,
    enter: activacion / optimo, exit: 0.22, hyst: 0.12, start: 0.30,
    minROM: activacion / optimo, minMs: 800, maxMs: 15000,
    // Lo que dispara la señal de logro al usuario. La máquina emite el evento
    // en cuanto se cruza, no al cerrar la repetición: si te quedas abajo y no
    // subes nunca, el aviso tiene que haber llegado igual.
    optimo: 1.0,
    // En unidades de la señal, para mostrarlo y para que un entrenador lo ajuste.
    activacionRaw: activacion, optimoRaw: optimo,
    calibrator: null,
  };
}
