// Corre la máquina de estados sobre los JSONL y escribe:
//   data/states/vN.jsonl        un tick por frame, para el render
//   data/states/vN.summary.json repeticiones, holds y calidad del encuadre
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { loadSignals, pct } from "./load.ts";
import { Machine, type Config } from "../core/machine.ts";
import { Calibrator } from "../core/calib.ts";
import type { Signals } from "../core/signals.ts";

const VIDEOS: Record<string, string> = JSON.parse(
  readFileSync("data/videos.json", "utf8"));

function configFor(exercise: string, sig: Signals[]): Config {
  const g = (f: (s: Signals) => number) => sig.filter((s) => s.ok && s.vis >= 0.6).map(f);
  if (exercise === "plank") {
    return { kind: "hold", visMin: 0.5, visDrop: 0.35, graceMs: 600, onMs: 800, offMs: 800, minHoldMs: 5000,
             predicate: (s) => s.bodyIncl > 55 && s.bodyLine > 150 };
  }
  if (exercise === "hipthrust") {
    const cal = new Calibrator({ invert: true, minRange: 25 });
    return { kind: "reps", signal: (s) => s.hip,
             effort: (s) => cal.push(s.hip, s.t),
             visMin: 0.6, visDrop: 0.45, graceMs: 600, enter: 0.60, exit: 0.25, hyst: 0.12, start: 0.32,
             minROM: 0.55, minMs: 600, maxMs: 15000 };
  }
  const cal = new Calibrator({ minRange: 0.15 });
  return { kind: "reps", signal: (s) => s.hipNorm,
           effort: (s) => cal.push(s.hipNorm, s.t),
           visMin: 0.6, visDrop: 0.45, graceMs: 600, enter: 0.62, exit: 0.22, hyst: 0.12, start: 0.30,
           minROM: 0.55, minMs: 800, maxMs: 15000 };
}

mkdirSync("data/states", { recursive: true });
console.log("video  ejercicio    reps  parciales  holds  sostenido  detectado  gate/detectado");
for (const [v, exercise] of Object.entries(VIDEOS)) {
  const { meta, sig } = loadSignals(`data/landmarks_heavy/${v}.jsonl`, exercise);
  const cfg = configFor(exercise, sig);
  const m = new Machine(cfg);
  const ticks = sig.map((s) => m.step(s));
  m.finish(sig[sig.length - 1].t);

  writeFileSync(`data/states/${v}.jsonl`,
    ticks.map((t, k) => JSON.stringify({
      ...t,
      side: sig[k].side, hipNorm: r(sig[k].hipNorm), hip: r(sig[k].hip),
      knee: r(sig[k].knee), torso: r(sig[k].torso),
      bodyLine: r(sig[k].bodyLine), bodyIncl: r(sig[k].bodyIncl),
    })).join("\n"));

  const gate = ticks.filter((t) => t.gate).length;
  const det = sig.filter((s) => s.ok).length;
  const holdMs = m.holds.reduce((a, h) => a + h.durMs, 0);
  const summary = {
    video: v, exercise, frames: sig.length, meta,
    calib: null,
    gateOpenPct: +(100 * gate / sig.length).toFixed(1),
    // el que importa para juzgar el encuadre: de los frames donde SÍ hay
    // una persona detectada, en cuántos se ve lo que el ejercicio necesita
    gateOfDetectedPct: +(100 * gate / Math.max(det, 1)).toFixed(1),
    detectedPct: +(100 * det / sig.length).toFixed(1),
    discardedHolds: m.discarded,
    reps: m.reps, partials: m.partials, holds: m.holds, holdMs,
  };
  writeFileSync(`data/states/${v}.summary.json`, JSON.stringify(summary, null, 2));
  console.log(
    `${v}    ${exercise.padEnd(11)} ${String(m.reps.length).padStart(4)} ` +
    `${String(m.partials).padStart(10)} ${String(m.holds.length).padStart(6)} ` +
    `${(holdMs / 1000).toFixed(0).padStart(8)}s ${String(summary.detectedPct).padStart(9)}% ` +
    `${String(summary.gateOfDetectedPct).padStart(13)}%`);
}

function r(x: number) { return Number.isFinite(x) ? +x.toFixed(3) : null; }
