/**
 * Configuración por ejercicio. Un solo lugar donde viven los umbrales, para el
 * laboratorio y para la app.
 */
import { Calibrator } from './calib.js';
import { StepCounter } from './steps.js';

const GATE = { visMin: 0.60, visDrop: 0.45, graceMs: 600 };

/** Objetivo de profundidad de la sentadilla, en fracción de largo de pierna
 *  por debajo de la altura de cadera en reposo. */
export const DEPTH = { suave: 0.22, normal: 0.30, profunda: 0.38 };

export function configFor(exercise, opts = {}) {
  if (exercise === 'plank') {
    return {
      kind: 'hold', ...GATE, visMin: 0.5, visDrop: 0.35,
      onMs: 800, offMs: 800, minHoldMs: 5000,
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
      calibrator: cal,
    };
  }
  const depth = opts.depth ?? DEPTH.normal;
    // 10 muestras (1 s) bastan para conocer una postura de reposo estable, y la
  // app además la precalienta durante el descanso, así que al empezar la serie
  // la referencia ya existe.
  const cal = new Calibrator({ mode: 'offset', pZero: 85, offset: -depth, minSamples: 10 });
  return {
    kind: 'reps', ...GATE,
    signal: (s) => s.hipNorm,
    effortOf: (s) => cal.push(s.hipNorm, s.t),
    enter: 0.62, exit: 0.22, hyst: 0.12, start: 0.30,
    minROM: 0.55, minMs: 800, maxMs: 15000,
    calibrator: cal,
  };
}
