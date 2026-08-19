// ¿Cuántos fps necesita el conteo? Se diezman los landmarks de 30 fps y se
// mira si la máquina cambia de opinión. Es la pregunta empírica, no de opinión.
import { loadSignals, pct } from "./load.ts";
import { Machine, type Config } from "../core/machine.ts";
import { Calibrator } from "../core/calib.ts";
import type { Signals } from "../core/signals.ts";

function configFor(exercise: string, sig: Signals[]): Config {
  const g = (f: (s: Signals) => number) => sig.filter((s) => s.ok && s.vis >= 0.6).map(f);
  if (exercise === "plank")
    return { kind: "hold", visMin: 0.5, visDrop: 0.35, graceMs: 600, onMs: 800, offMs: 800, minHoldMs: 5000,
             predicate: (s) => s.bodyIncl > 55 && s.bodyLine > 150 };
  if (exercise === "hipthrust") {
    const v = g((s) => s.hip);
    return { kind: "reps", signal: (s) => s.hip, calib: { zero: pct(v, 10), one: pct(v, 95) },
             visMin: 0.6, visDrop: 0.45, graceMs: 600, enter: 0.60, exit: 0.25, hyst: 0.12, start: 0.32, minROM: 0.55, minMs: 600, maxMs: 15000 };
  }
  const v = g((s) => s.hipNorm);
  return { kind: "reps", signal: (s) => s.hipNorm, calib: { zero: pct(v, 90), one: pct(v, 5) },
           visMin: 0.6, visDrop: 0.45, graceMs: 600, enter: 0.62, exit: 0.22, hyst: 0.12, start: 0.30, minROM: 0.55, minMs: 800, maxMs: 15000 };
}

const CASES: [string, string][] = [["v3", "squat"], ["v4", "plank"], ["v2", "hipthrust"]];
console.log("           30fps   15fps   10fps    6fps    5fps    3fps");
for (const [v, ex] of CASES) {
  const out: string[] = [];
  for (const stride of [1, 2, 3, 5, 6, 10]) {
    // la calibración se hace SIEMPRE con la señal completa: se prueba el efecto
    // del muestreo sobre la máquina, no sobre la calibración
    const full = loadSignals(`data/landmarks_heavy/${v}.jsonl`, ex);
    const cfg = configFor(ex, full.sig);
    const { sig } = loadSignals(`data/landmarks_heavy/${v}.jsonl`, ex, stride);
    const m = new Machine(cfg);
    for (const s of sig) m.step(s);
    m.finish(sig[sig.length - 1].t);
    out.push(ex === "plank"
      ? `${(m.holds.reduce((a, h) => a + h.durMs, 0) / 1000).toFixed(0)}s`.padStart(7)
      : `${m.reps.length}r/${m.partials}p`.padStart(7));
  }
  console.log(`${v} ${ex.padEnd(9)}${out.join(" ")}`);
}
