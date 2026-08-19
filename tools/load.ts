// Carga un JSONL de landmarks y devuelve señales suavizadas, usando el mismo
// pipeline que corre en el teléfono (core/stream.js).
import { readFileSync } from "node:fs";
import { SignalStream } from "../core/stream.js";
import type { Signals } from "../core/signals.js";

export function loadSignals(path: string, exercise: string, stride = 1): { meta: any; sig: Signals[] } {
  const all = readFileSync(path, "utf8").trim().split("\n");
  const meta = JSON.parse(all[0]);
  // stride N simula grabar a fps/N: se conserva el timestamp real de cada frame,
  // así que los umbrales en ms de la máquina siguen significando lo mismo.
  const lines = all.slice(1).filter((_, k) => k % stride === 0);
  const stream = new SignalStream(exercise, meta.w, meta.h);
  return { meta, sig: lines.map((l) => stream.push(JSON.parse(l))) };
}

export const pct = (arr: number[], p: number): number => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
};
