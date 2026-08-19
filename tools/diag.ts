// ¿Por qué se cierra el gate? Distingue tres causas que se arreglan distinto:
//   - fuera de cuadro  -> lo arregla la posición de la cámara (trípode)
//   - ocluido          -> inherente a la vista de perfil, se arregla eligiendo el lado cercano
//   - sin detección    -> no hay persona en el cuadro
import { readFileSync } from "node:fs";
import { P, type Frame } from "../core/signals.js";

const NAMES: Record<number, string> = {
  [P.shoulderL]: "hombroL", [P.shoulderR]: "hombroR", [P.hipL]: "caderaL", [P.hipR]: "caderaR",
  [P.kneeL]: "rodillaL", [P.kneeR]: "rodillaR", [P.ankleL]: "tobilloL", [P.ankleR]: "tobilloR",
};
const KEYS = Object.keys(NAMES).map(Number);
const SIDE = { L: [P.shoulderL, P.hipL, P.kneeL, P.ankleL], R: [P.shoulderR, P.hipR, P.kneeR, P.ankleR] };

console.log("video | det% | ambos lados vis>=.6 | mejor lado vis>=.6 | frames con algún punto fuera de cuadro");
for (const v of ["v1", "v2", "v3", "v4", "v5"]) {
  const lines = readFileSync(`data/landmarks/${v}.jsonl`, "utf8").trim().split("\n");
  let n = 0, det = 0, both = 0, best = 0, oob = 0;
  const oobBy: Record<string, number> = {}; const visSum: Record<string, number> = {};
  for (let k = 1; k < lines.length; k++) {
    const f = JSON.parse(lines[k]) as Frame; n++;
    if (!f.ok || !f.lm) continue;
    det++;
    const lm = f.lm;
    const vmin = (ids: number[]) => Math.min(...ids.map((i) => lm[i][3]));
    if (vmin(KEYS) >= 0.6) both++;
    if (Math.max(vmin(SIDE.L), vmin(SIDE.R)) >= 0.6) best++;
    let any = false;
    for (const i of KEYS) {
      visSum[NAMES[i]] = (visSum[NAMES[i]] ?? 0) + lm[i][3];
      const [x, y] = lm[i];
      if (x < 0 || x > 1 || y < 0 || y > 1) { any = true; oobBy[NAMES[i]] = (oobBy[NAMES[i]] ?? 0) + 1; }
    }
    if (any) oob++;
  }
  const p = (x: number) => `${((100 * x) / n).toFixed(0).padStart(3)}%`;
  console.log(`${v}    | ${p(det)} |        ${p(both)}        |       ${p(best)}       | ${p(oob)}`);
  const worst = Object.entries(oobBy).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, c]) => `${k} ${((100 * c) / det).toFixed(0)}%`).join(", ");
  const lowvis = Object.entries(visSum).map(([k, s]) => [k, s / det] as const)
    .sort((a, b) => a[1] - b[1]).slice(0, 3).map(([k, m]) => `${k} ${m.toFixed(2)}`).join(", ");
  console.log(`       fuera de cuadro: ${worst || "ninguno"}\n       visibility más baja: ${lowvis}`);
}
