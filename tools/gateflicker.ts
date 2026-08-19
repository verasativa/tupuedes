// Sospecha: el gate de visibilidad es el único umbral de la máquina SIN histéresis.
// Si `vis` oscila alrededor de 0.6, el gate parpadea y cada parpadeo aborta la
// repetición en curso. Se mide el parpadeo, no el porcentaje.
import { loadSignals } from "./load.ts";

console.log("v3 — parpadeo del gate de visibilidad (umbral fijo 0.60)");
console.log("modelo   %abierto   transiciones   cierres <0.5s   vis en [0.5,0.7]");
for (const dir of ["data/landmarks", "data/landmarks_heavy"]) {
  const { sig } = loadSignals(`${dir}/v3.jsonl`, "squat");
  const gate = sig.map((s) => s.ok && s.vis >= 0.6);
  let trans = 0, shortClose = 0, run = 0, closing = false;
  for (let i = 1; i < gate.length; i++) {
    if (gate[i] !== gate[i - 1]) {
      trans++;
      if (closing && run < 15) shortClose++;   // 15 frames = 0.5 s a 30 fps
      closing = !gate[i];
      run = 0;
    } else run++;
  }
  const near = sig.filter((s) => s.ok && s.vis >= 0.5 && s.vis <= 0.7).length;
  console.log(`${dir.includes("heavy") ? "heavy " : "full  "}   ` +
    `${((100 * gate.filter(Boolean).length) / sig.length).toFixed(0).padStart(6)}%   ` +
    `${String(trans).padStart(12)}   ${String(shortClose).padStart(13)}   ` +
    `${((100 * near) / sig.length).toFixed(1).padStart(15)}%`);
}
