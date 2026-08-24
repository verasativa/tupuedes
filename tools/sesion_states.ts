// Corre la máquina sobre las series grabadas por la app y escribe un tick por
// frame, para que `lab/render_sesion.py` pueda anotar el video.
//
// Es el equivalente de `run.ts` para las sesiones del teléfono: aquel trabaja
// sobre los videos del laboratorio, este sobre lo que quedó grabado en el gym.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { SignalStream } from "../core/stream.js";
import { Machine } from "../core/machine.js";
import { configFor } from "../core/exercises.js";

const r = (x: number) => (Number.isFinite(x) ? +x.toFixed(3) : null);

/** La plancha se graba horizontal; el resto vertical. */
const dims = (hdr: any) => (hdr.exercise === "plank" ? [1280, 720] : [720, 1280]);

export function procesar(jsonl: string) {
  const lines = readFileSync(jsonl, "utf8").trim().split("\n");
  const hdr = JSON.parse(lines[0]);
  const frames = lines.slice(1).map((l) => JSON.parse(l));
  if (!frames.length) return null;
  const [W, H] = dims(hdr);
  const stream = new SignalStream(hdr.exercise, W, H);
  // Los umbrales con que corrió la app, si el header los trae. Sin esto se
  // reprocesa con los valores por defecto y se comparan dos cosas distintas.
  const cfg = configFor(hdr.exercise, hdr.cfg ?? {});
  const m = new Machine(cfg);

  const out: string[] = [];
  for (const f of frames) {
    const s = stream.push(f);
    const t = m.step(s);
    out.push(JSON.stringify({
      ...t,
      side: s.side, hipNorm: r(s.hipNorm), hip: r(s.hip), knee: r(s.knee),
      torso: r(s.torso), bodyLine: r(s.bodyLine), bodyIncl: r(s.bodyIncl),
      lean: r(s.lean),
    }));
  }
  m.finish(frames[frames.length - 1].t);
  const dest = jsonl.replace(/\.jsonl$/, ".states.jsonl");
  writeFileSync(dest, out.join("\n"));
  writeFileSync(jsonl.replace(/\.jsonl$/, ".states.json"), JSON.stringify({
    exercise: hdr.exercise, frames: frames.length,
    reps: m.reps.length, partials: m.partials, holds: m.holds, discarded: m.discarded,
    t0: frames[0].t, t1: frames[frames.length - 1].t,
  }, null, 2));
  return { exercise: hdr.exercise, frames: frames.length, reps: m.reps.length,
           partials: m.partials, holds: m.holds.length };
}

const raiz = process.argv[2] ?? "data/sesiones";
console.log("sesión / serie".padEnd(46) + "ejercicio    frames  reps  parc  holds");
for (const ses of readdirSync(raiz).sort()) {
  const dir = `${raiz}/${ses}`;
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).sort()) {
    if (!/^serie-\d+\.jsonl$/.test(f)) continue;
    const res = procesar(`${dir}/${f}`);
    if (!res) continue;
    console.log(`${ses}/${f.replace(".jsonl", "")}`.padEnd(46) +
      `${res.exercise.padEnd(11)} ${String(res.frames).padStart(6)} ` +
      `${String(res.reps).padStart(5)} ${String(res.partials).padStart(5)} ` +
      `${String(res.holds).padStart(6)}`);
  }
}
