// Separa dos causas del "ruido": capacidad del modelo vs encuadre.
// Métrica: residuo contra una mediana de 5 frames, sobre frames con gate abierto.
// Aísla el temblor de alta frecuencia del movimiento real, que es lento.
import { readFileSync } from "node:fs";
import { computeSignals, type Frame } from "../core/signals.ts";

const VIDEOS: Record<string, string> = JSON.parse(readFileSync("data/videos.json", "utf8"));
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const sd = (a: number[]) => {
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length);
};

function noise(dir: string, v: string, exercise: string) {
  const lines = readFileSync(`${dir}/${v}.jsonl`, "utf8").trim().split("\n");
  const meta = JSON.parse(lines[0]);
  const sig = lines.slice(1).map((l) => computeSignals(JSON.parse(l) as Frame, meta.w, meta.h, exercise));
  const gated = sig.map((s) => s.ok && s.vis >= 0.6);
  const resid: Record<string, number[]> = { hipNorm: [], knee: [] };
  for (const key of ["hipNorm", "knee"] as const) {
    for (let i = 2; i < sig.length - 2; i++) {
      const win = [-2, -1, 0, 1, 2];
      if (!win.every((d) => gated[i + d] && Number.isFinite(sig[i + d][key]))) continue;
      resid[key].push(sig[i][key] - med(win.map((d) => sig[i + d][key])));
    }
  }
  return {
    gate: (100 * gated.filter(Boolean).length) / sig.length,
    det: (100 * sig.filter((s) => s.ok).length) / sig.length,
    hipNorm: sd(resid.hipNorm), knee: sd(resid.knee), n: resid.knee.length,
  };
}

console.log("video ejercicio   |        full            |        heavy           |  mejora");
console.log("                  | det%  gate%  hipN  rod | det%  gate%  hipN  rod |");
for (const [v, ex] of Object.entries(VIDEOS)) {
  const f = noise("data/landmarks", v, ex);
  const h = noise("data/landmarks_heavy", v, ex);
  const g = (x: number) => x.toFixed(0).padStart(4);
  console.log(
    `${v}    ${ex.padEnd(10)} | ${g(f.det)} ${g(f.gate)} ${f.hipNorm.toFixed(4)} ${f.knee.toFixed(2).padStart(5)} ` +
    `| ${g(h.det)} ${g(h.gate)} ${h.hipNorm.toFixed(4)} ${h.knee.toFixed(2).padStart(5)} ` +
    `| ruido rodilla ${(100 * (1 - h.knee / f.knee)).toFixed(0)}%`);
}
