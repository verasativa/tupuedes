/**
 * Configuración por ejercicio. Un solo lugar donde viven los umbrales, para el
 * laboratorio y para la app.
 */
import { Calibrator } from './calib.js';

const GATE = { visMin: 0.60, visDrop: 0.45, graceMs: 600 };

export function configFor(exercise) {
  if (exercise === 'plank') {
    return {
      kind: 'hold', ...GATE, visMin: 0.5, visDrop: 0.35,
      onMs: 800, offMs: 800, minHoldMs: 5000,
      // bodyIncl distingue plancha de estar de pie: de pie ~0, plancha ~90.
      predicate: (s) => s.bodyIncl > 55 && s.bodyLine > 150,
    };
  }
  if (exercise === 'hipthrust') {
    const cal = new Calibrator({ invert: true, minRange: 25 });
    return {
      kind: 'reps', ...GATE,
      signal: (s) => s.hip,
      effortOf: (s) => cal.push(s.hip, s.t),
      enter: 0.60, exit: 0.25, hyst: 0.12, start: 0.32,
      minROM: 0.55, minMs: 600, maxMs: 15000,
      calibrator: cal,
    };
  }
  const cal = new Calibrator({ minRange: 0.15 });
  return {
    kind: 'reps', ...GATE,
    signal: (s) => s.hipNorm,
    effortOf: (s) => cal.push(s.hipNorm, s.t),
    enter: 0.62, exit: 0.22, hyst: 0.12, start: 0.30,
    minROM: 0.55, minMs: 800, maxMs: 15000,
    calibrator: cal,
  };
}
