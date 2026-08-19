// Corre la máquina de estados sobre los JSONL y escribe:
//   data/states/vN.jsonl        un tick por frame, para el render
//   data/states/vN.summary.json repeticiones, holds y calidad del encuadre
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { loadSignals, pct } from "./load.ts";
import { Machine, type Config } from "../core/machine.js";
import { configFor } from "../core/exercises.js";
import type { Signals } from "../core/signals.js";

const VIDEOS: Record<string, string> = JSON.parse(
  readFileSync("data/videos.json", "utf8"));


mkdirSync("data/states", { recursive: true });
console.log("video  ejercicio    reps  parciales  holds  sostenido  detectado  gate/detectado");
for (const [v, exercise] of Object.entries(VIDEOS)) {
  const { meta, sig } = loadSignals(`data/landmarks_heavy/${v}.jsonl`, exercise);
  const cfg = configFor(exercise);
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
