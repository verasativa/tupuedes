// ¿Cuántos fps necesita el conteo? Se diezman los landmarks de 30 fps y se
// mira si la máquina cambia de opinión. Es la pregunta empírica, no de opinión.
import { loadSignals, pct } from "./load.ts";
import { Machine, type Config } from "../core/machine.js";
import { configFor } from "../core/exercises.js";
import type { Signals } from "../core/signals.js";


const CASES: [string, string][] = [["v3", "squat"], ["v4", "plank"], ["v2", "hipthrust"]];
console.log("           30fps   15fps   10fps    6fps    5fps    3fps");
for (const [v, ex] of CASES) {
  const out: string[] = [];
  for (const stride of [1, 2, 3, 5, 6, 10]) {
    // la calibración se hace SIEMPRE con la señal completa: se prueba el efecto
    // del muestreo sobre la máquina, no sobre la calibración
    const full = loadSignals(`data/landmarks_heavy/${v}.jsonl`, ex);
    const cfg = configFor(ex);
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
