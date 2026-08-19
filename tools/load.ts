// Carga un JSONL de landmarks y devuelve señales suavizadas.
// El lado se elige con histéresis: cambiar de lado a mitad de una repetición
// mete un salto en la señal que la máquina leería como movimiento.
import { readFileSync } from "node:fs";
import { computeSignals, OneEuro, type Frame, type Signals } from "../core/signals.ts";

const SIDE_MARGIN = 0.12;
const SIDE_FRAMES = 8;

export function loadSignals(path: string, exercise: string, stride = 1): { meta: any; sig: Signals[] } {
  const all = readFileSync(path, "utf8").trim().split("\n");
  const meta = JSON.parse(all[0]);
  // stride N simula grabar a fps/N: se conserva el timestamp real de cada frame,
  // así que los umbrales en ms de la máquina siguen significando lo mismo.
  const lines = [all[0], ...all.slice(1).filter((_, k) => k % stride === 0)];
  const filters: Record<string, OneEuro> = {};
  const sm = (k: string, x: number, t: number) => {
    filters[k] ??= new OneEuro(1.2, 0.02);
    return filters[k].filter(x, t);
  };

  let side: "L" | "R" = "L";
  let pending: "L" | "R" | null = null, pendingN = 0;
  const sig: Signals[] = [];

  for (let k = 1; k < lines.length; k++) {
    const fr = JSON.parse(lines[k]) as Frame;
    const free = computeSignals(fr, meta.w, meta.h, exercise);
    if (free.ok) {
      const other = side === "L" ? "R" : "L";
      const alt = computeSignals(fr, meta.w, meta.h, exercise, other);
      if (alt.vis > free.vis + SIDE_MARGIN) {
        if (pending === other) pendingN++; else { pending = other; pendingN = 1; }
        if (pendingN >= SIDE_FRAMES) { side = other; pending = null; pendingN = 0; }
      } else { pending = null; pendingN = 0; }
    }
    const s = computeSignals(fr, meta.w, meta.h, exercise, side);
    if (s.ok) {
      s.hipNorm = sm("hipNorm", s.hipNorm, s.t);
      s.hip = sm("hip", s.hip, s.t);
      s.knee = sm("knee", s.knee, s.t);
      s.torso = sm("torso", s.torso, s.t);
      s.bodyLine = sm("bodyLine", s.bodyLine, s.t);
      s.bodyIncl = sm("bodyIncl", s.bodyIncl, s.t);
    }
    sig.push(s);
  }
  return { meta, sig };
}

export const pct = (arr: number[], p: number): number => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
};
