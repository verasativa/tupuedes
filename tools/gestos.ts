// ¿Se habría disparado el gesto de inicio durante las sentadillas grabadas?
import { readFileSync } from "node:fs";
import { detectGesture } from "../core/gestures.js";
import { P } from "../core/signals.js";

const viejaRegla = (lm: any) =>
  [P.shoulderL, P.shoulderR, P.wristL, P.wristR].every((i) => lm[i][3] > 0.5) &&
  lm[P.wristL][1] < lm[P.shoulderL][1] && lm[P.wristR][1] < lm[P.shoulderR][1];

for (const f of process.argv.slice(2)) {
  const lines = readFileSync(f, "utf8").trim().split("\n").slice(1);
  let vieja = 0, nueva = 0, n = 0;
  for (const l of lines) {
    const fr = JSON.parse(l);
    if (!fr.ok) continue;
    n++;
    if (viejaRegla(fr.lm)) vieja++;
    if (detectGesture(fr.lm, 720, 1280) === "arriba") nueva++;
  }
  const p = (x: number) => `${((100 * x) / n).toFixed(1)}%`;
  console.log(`${f.split("/").slice(-2).join("/")}: sobre hombros ${p(vieja)} de los frames · sobre ojos ${p(nueva)}`);
}
