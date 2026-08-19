import { loadSignals, pct } from "./load.ts";
import type { Signals } from "../core/signals.js";

console.log("v3 sentadilla — calibración por percentiles sobre frames con gate abierto");
console.log("modelo  frames_gate   p90(zero)  p50   p5(one)   rango");
for (const dir of ["data/landmarks", "data/landmarks_heavy"]) {
  const { sig } = loadSignals(`${dir}/v3.jsonl`, "squat");
  const g = sig.filter((s) => s.ok && s.vis >= 0.6).map((s: Signals) => s.hipNorm);
  const z = pct(g, 90), o = pct(g, 5);
  console.log(`${dir.includes("heavy") ? "heavy " : "full  "}  ${String(g.length).padStart(11)}   ` +
    `${z.toFixed(3)}   ${pct(g, 50).toFixed(3)}   ${o.toFixed(3)}   ${(z - o).toFixed(3)}`);
}
