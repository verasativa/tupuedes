import { readFileSync } from "node:fs";
import { SignalStream } from "../core/stream.js";
import { fitsInFrame } from "../core/gestures.js";

const path = process.argv[2];
const lines = readFileSync(path, "utf8").trim().split("\n");
const hdr = JSON.parse(lines[0]);
const frames = lines.slice(1).map((l) => JSON.parse(l));
const stream = new SignalStream(hdr.exercise, 720, 1280);
const rows = frames.map((f) => {
  const s = stream.push(f);
  return { t: (f.t - frames[0].t) / 1000, hn: s.hipNorm, vis: s.vis, side: s.side,
           fit: f.ok ? fitsInFrame(f.lm) : false, ok: f.ok };
});
// una línea por segundo: mínimo de hipNorm en ese segundo (el fondo de la sentadilla)
const bySec = new Map<number, typeof rows>();
for (const r of rows) {
  const k = Math.floor(r.t);
  if (!bySec.has(k)) bySec.set(k, []);
  bySec.get(k).push(r);
}
console.log("  s | hipNorm min  gráfico (1.00 de pie ─ 0.50 fondo)              vis  lado  encuadre");
for (const [sec, rs] of bySec) {
  const hs = rs.map((r) => r.hn).filter(Number.isFinite);
  if (!hs.length) { console.log(`${String(sec).padStart(3)} |   sin pose`); continue; }
  const mn = Math.min(...hs);
  const col = Math.max(0, Math.min(40, Math.round((1.05 - mn) / 0.55 * 40)));
  const vis = rs.reduce((a, r) => a + (r.vis || 0), 0) / rs.length;
  const fit = rs.filter((r) => r.fit).length / rs.length;
  console.log(`${String(sec).padStart(3)} |    ${mn.toFixed(2)}     ${"█".repeat(col).padEnd(41)} ${vis.toFixed(2)}   ${rs[0].side}    ${(100*fit).toFixed(0)}%`);
}
