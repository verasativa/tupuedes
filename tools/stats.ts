import { readFileSync } from "node:fs";
import { computeSignals, OneEuro, type Frame, type Signals } from "../core/signals.js";

export function loadSignals(path: string, exercise: string): { meta: any; sig: Signals[] } {
  const lines = readFileSync(path, "utf8").trim().split("\n");
  const meta = JSON.parse(lines[0]);
  const f = { hipNorm: new OneEuro(1.2, 0.02), hip: new OneEuro(1.2, 0.02), knee: new OneEuro(1.2, 0.02),
              torso: new OneEuro(1.2, 0.02), bodyLine: new OneEuro(1.2, 0.02), bodyIncl: new OneEuro(1.2, 0.02) };
  const sig: Signals[] = [];
  for (let k = 1; k < lines.length; k++) {
    const fr = JSON.parse(lines[k]) as Frame;
    const s = computeSignals(fr, meta.w, meta.h, exercise);
    if (s.ok) {
      s.hipNorm = f.hipNorm.filter(s.hipNorm, s.t);
      s.hipL = f.hip.filter((s.hipL + s.hipR) / 2, s.t); s.hipR = s.hipL;
      s.kneeL = f.knee.filter((s.kneeL + s.kneeR) / 2, s.t); s.kneeR = s.kneeL;
      s.torso = f.torso.filter(s.torso, s.t);
      s.bodyLine = f.bodyLine.filter(s.bodyLine, s.t);
      s.bodyIncl = f.bodyIncl.filter(s.bodyIncl, s.t);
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

if (process.argv[1]?.endsWith("stats.ts")) {
  const r2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "  -  ");
  console.log("video  frames  det%   vis>=.6  |        hipNorm p:  95   50    5  |  hipAng p: 95  50   5  | bodyIncl p50  bodyLine p50");
  for (const v of ["v1", "v2", "v3", "v4", "v5"]) {
    const { meta, sig } = loadSignals(`data/landmarks/${v}.jsonl`, "squat");
    const ok = sig.filter((s) => s.ok);
    const gated = ok.filter((s) => s.vis >= 0.6);
    const g = (f: (s: Signals) => number) => gated.map(f);
    console.log(
      `${v}    ${String(sig.length).padStart(6)}  ${((100 * ok.length) / sig.length).toFixed(0).padStart(3)}%  ` +
      `${((100 * gated.length) / sig.length).toFixed(0).padStart(6)}%  |  ` +
      `${r2(pct(g(s => s.hipNorm), 95))} ${r2(pct(g(s => s.hipNorm), 50))} ${r2(pct(g(s => s.hipNorm), 5))}  |  ` +
      `${r2(pct(g(s => s.hipL), 95))} ${r2(pct(g(s => s.hipL), 50))} ${r2(pct(g(s => s.hipL), 5))}  |  ` +
      `${r2(pct(g(s => s.bodyIncl), 50))}  ${r2(pct(g(s => s.bodyLine), 50))}`);
  }
}
