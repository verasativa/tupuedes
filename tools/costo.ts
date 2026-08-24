// ¿Cuánto cuesta core/ por cuadro? La pregunta aparece cada vez que alguien
// propone portarlo a otro lenguaje por rendimiento, así que conviene tener el
// número a mano y no la intuición.
//
// Se mide señales + máquina, sin JSON.parse: en el teléfono los landmarks
// llegan como objetos desde MediaPipe, no como texto. Con el JIT calentado,
// porque en la app el bucle lleva miles de cuadros andando cuando importa.
import { readFileSync } from "node:fs";
import { SignalStream } from "../core/stream.js";
import { Machine } from "../core/machine.js";
import { configFor } from "../core/exercises.js";

const VIDEOS: Record<string, string> = JSON.parse(
  readFileSync("data/videos.json", "utf8"));

console.log("video  ejercicio    cuadros   total ms   µs/cuadro");
let totCuadros = 0, totMs = 0;
for (const [v, ex] of Object.entries(VIDEOS)) {
  const all = readFileSync(`data/landmarks_heavy/${v}.jsonl`, "utf8").trim().split("\n");
  const meta = JSON.parse(all[0]);
  const cuadros = all.slice(1).map((l) => JSON.parse(l));   // fuera de la medición

  for (let k = 0; k < 3; k++) corrida(ex, meta, cuadros);   // calentar

  const t0 = performance.now();
  corrida(ex, meta, cuadros);
  const ms = performance.now() - t0;

  totCuadros += cuadros.length; totMs += ms;
  console.log(`${v}    ${ex.padEnd(11)} ${String(cuadros.length).padStart(7)} ` +
    `${ms.toFixed(1).padStart(10)} ${(1000 * ms / cuadros.length).toFixed(1).padStart(11)}`);
}
const us = 1000 * totMs / totCuadros;
console.log(`\ntotal: ${totCuadros} cuadros en ${totMs.toFixed(1)} ms = ${us.toFixed(1)} µs/cuadro`);
// El contraste que importa: heavy son 95 ms por cuadro en el Pixel 6a (§2).
console.log(`contra 95 ms de inferencia de heavy: ${(100 * us / 1000 / 95).toFixed(2)}% del presupuesto`);

function corrida(ex: string, meta: any, cuadros: any[]) {
  const st = new SignalStream(ex, meta.w, meta.h);
  const m = new Machine(configFor(ex));
  for (const f of cuadros) m.step(st.push(f));
  m.finish(cuadros[cuadros.length - 1].t);
}
