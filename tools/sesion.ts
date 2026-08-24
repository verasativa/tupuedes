// Analiza una serie grabada por la app: por qué contó lo que contó y por qué
// se quejó del encuadre.
import { readFileSync } from "node:fs";
import { SignalStream } from "../core/stream.js";
import { Machine } from "../core/machine.js";
import { configFor } from "../core/exercises.js";
import { fitsInFrame } from "../core/gestures.js";
import { P } from "../core/signals.js";

const path = process.argv[2];
const W = 720, H = 1280;
const lines = readFileSync(path, "utf8").trim().split("\n");
const hdr = JSON.parse(lines[0]);
const frames = lines.slice(1).map((l) => JSON.parse(l));
const dur = (frames.at(-1).t - frames[0].t) / 1000;
console.log(`${path}\n  ${frames.length} frames en ${dur.toFixed(1)}s = ${(frames.length/dur).toFixed(1)} fps · ${hdr.exercise}`);

// --- encuadre: cuántos frames y por qué culpa de quién
const NAMES: Record<number,string> = { 11:"hombroL",12:"hombroR",23:"caderaL",24:"caderaR",
  25:"rodillaL",26:"rodillaR",27:"tobilloL",28:"tobilloR" };
const KEYS = Object.keys(NAMES).map(Number);
let fitOk = 0, det = 0;
const lowVis: Record<string,number> = {}, oob: Record<string,number> = {};
for (const f of frames) {
  if (!f.ok) continue;
  det++;
  if (fitsInFrame(f.lm)) fitOk++;
  for (const k of KEYS) {
    const [x, y, , v] = f.lm[k];
    if (v <= 0.5) lowVis[NAMES[k]] = (lowVis[NAMES[k]] ?? 0) + 1;
    if (x <= 0.02 || x >= 0.98 || y <= 0.02 || y >= 0.98) oob[NAMES[k]] = (oob[NAMES[k]] ?? 0) + 1;
  }
}
const pc = (n: number) => `${((100*n)/det).toFixed(0)}%`;
console.log(`  encuadre OK en ${pc(fitOk)} de los frames con persona (${det})`);
const top = (o: Record<string,number>) => Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,4)
  .map(([k,c])=>`${k} ${pc(c)}`).join(", ") || "ninguno";
console.log(`    visibility <= 0.5 : ${top(lowVis)}`);
console.log(`    fuera del cuadro  : ${top(oob)}`);

// --- conteo
const stream = new SignalStream(hdr.exercise, W, H);
const cfg = configFor(hdr.exercise, hdr.cfg ?? {});
const m = new Machine(cfg);
const eff: number[] = [], hn: number[] = [];
for (const f of frames) {
  const s = stream.push(f);
  const t = m.step(s);
  if (Number.isFinite(t.effort)) eff.push(t.effort);
  if (Number.isFinite(s.hipNorm)) hn.push(s.hipNorm);
}
const q = (a: number[], p: number) => { const b=[...a].sort((x,y)=>x-y); return b[Math.floor(p/100*b.length)] ?? NaN; };
console.log(`  hipNorm: p95 ${q(hn,95)?.toFixed(2)}  p50 ${q(hn,50)?.toFixed(2)}  p5 ${q(hn,5)?.toFixed(2)}`);
console.log(`  calibración final: ${JSON.stringify(cfg.calibrator?.calib)}`);
console.log(`  esfuerzo: p95 ${q(eff,95)?.toFixed(2)}  p50 ${q(eff,50)?.toFixed(2)}  max ${Math.max(...eff).toFixed(2)}`);
const cruces = (th: number) => { let n=0, above=false;
  for (const e of eff) { if (!above && e>=th) { n++; above=true; } else if (above && e<th-0.1) above=false; } return n; };
console.log(`  cruces del umbral: start(${cfg.start}) ${cruces(cfg.start)} · activación(${cfg.enter.toFixed(2)}) ${cruces(cfg.enter)}`
  + (Number.isFinite(cfg.optimo) ? ` · óptimo(${cfg.optimo}) ${cruces(cfg.optimo)}` : ""));
console.log(`  la máquina cuenta: ${m.reps.length} reps, ${m.partials} parciales`);
if (m.reps.length) console.log(`    ROM de las contadas: ${m.reps.map(r=>r.maxEffort.toFixed(2)).join(", ")}`);
