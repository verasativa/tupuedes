import { loadSignals, pct } from "./load.ts";
import { Machine } from "../core/machine.js";
import type { Signals } from "../core/signals.js";

const base = { visMin: 0.6, visDrop: 0.45, graceMs: 600, enter: 0.62, exit: 0.22, hyst: 0.12, start: 0.30,
               minROM: 0.55, minMs: 800, maxMs: 15000 } as const;

console.log("v3 sentadilla con landmarks heavy — barrido del percentil de reposo");
console.log("p_zero   zero    reps  parciales");
const { sig } = loadSignals("data/landmarks_heavy/v3.jsonl", "squat");
const g = sig.filter((s) => s.ok && s.vis >= 0.6).map((s: Signals) => s.hipNorm);
const one = pct(g, 5);
for (const p of [50, 60, 70, 75, 80, 85, 90, 95]) {
  const zero = pct(g, p);
  const m = new Machine({ kind: "reps", signal: (s) => s.hipNorm, calib: { zero, one }, ...base });
  for (const s of sig) m.step(s);
  console.log(`  ${String(p).padStart(3)}   ${zero.toFixed(3)}   ${String(m.reps.length).padStart(4)}  ${String(m.partials).padStart(9)}`);
}

console.log("\nmismo barrido, ahora con landmarks full (los de la primera corrida)");
const f = loadSignals("data/landmarks/v3.jsonl", "squat");
const gf = f.sig.filter((s) => s.ok && s.vis >= 0.6).map((s: Signals) => s.hipNorm);
const onef = pct(gf, 5);
for (const p of [70, 80, 90]) {
  const zero = pct(gf, p);
  const m = new Machine({ kind: "reps", signal: (s) => s.hipNorm, calib: { zero, one: onef }, ...base });
  for (const s of f.sig) m.step(s);
  console.log(`  ${String(p).padStart(3)}   ${zero.toFixed(3)}   ${String(m.reps.length).padStart(4)}  ${String(m.partials).padStart(9)}`);
}
