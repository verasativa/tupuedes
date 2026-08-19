// Señales derivadas de los landmarks. Funciones puras: corren igual en Node
// (sobre JSONL grabado) y en el WebView (sobre el stream de la cámara).

export type LM = [number, number, number, number]; // x, y, z, visibility (normalizado a imagen)
export type WLM = [number, number, number];       // x, y, z en metros, origen en la cadera

export const P = {
  nose: 0, shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14,
  wristL: 15, wristR: 16, hipL: 23, hipR: 24, kneeL: 25, kneeR: 26,
  ankleL: 27, ankleR: 28, heelL: 29, heelR: 30, footL: 31, footR: 32,
} as const;

type V = { x: number; y: number; z: number };

const v3 = (p: WLM): V => ({ x: p[0], y: p[1], z: p[2] });
// En espacio imagen hay que corregir el aspecto: x está normalizado por ancho e y por alto.
const v2 = (p: LM, w: number, h: number): V => ({ x: p[0] * w, y: p[1] * h, z: 0 });
const mid = (a: V, b: V): V => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const norm = (a: V): number => Math.hypot(a.x, a.y, a.z);
const dist = (a: V, b: V): number => norm(sub(a, b));

/** Ángulo en grados con vértice en b. */
export function angle(a: V, b: V, c: V): number {
  const ba = sub(a, b), bc = sub(c, b);
  const d = norm(ba) * norm(bc);
  if (d === 0) return NaN;
  const cos = Math.min(1, Math.max(-1, (ba.x * bc.x + ba.y * bc.y + ba.z * bc.z) / d));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Ángulo del vector a->b contra la vertical de la imagen (0 = vertical). */
function fromVertical(a: V, b: V): number {
  const d = sub(b, a);
  return (Math.atan2(Math.abs(d.x), Math.abs(d.y)) * 180) / Math.PI;
}

// Landmarks que cada ejercicio necesita, POR LADO. En vista de perfil el lado
// lejano está ocluido por el propio cuerpo: exigir ambos lados tira frames
// perfectamente buenos. Se elige el lado más visible y se mide con ése.
export const REQUIRED: Record<string, { L: number[]; R: number[] }> = {
  squat: {
    L: [P.shoulderL, P.hipL, P.kneeL, P.ankleL],
    R: [P.shoulderR, P.hipR, P.kneeR, P.ankleR],
  },
  hipthrust: { // el conteo sale de hombro-cadera-rodilla: los tobillos no hacen falta
    L: [P.shoulderL, P.hipL, P.kneeL],
    R: [P.shoulderR, P.hipR, P.kneeR],
  },
  plank: {
    L: [P.shoulderL, P.hipL, P.ankleL],
    R: [P.shoulderR, P.hipR, P.ankleR],
  },
};

export interface Frame { i: number; t: number; ok: boolean; lm?: LM[]; w?: WLM[]; }

export interface Signals {
  i: number; t: number; ok: boolean;
  vis: number;        // visibility mínima del lado elegido
  side: "L" | "R";    // lado más visible, con el que se mide
  visBoth: number;    // visibility mínima exigiendo ambos lados (para diagnóstico)
  kneeL: number; kneeR: number; knee: number;  // knee/hip son los del lado elegido
  hipL: number; hipR: number; hip: number;
  torso: number;      // inclinación del torso contra la vertical
  bodyLine: number;   // hombro-cadera-tobillo, la señal de la plancha
  bodyIncl: number;   // inclinación del cuerpo contra la vertical: de pie ~0, plancha ~90 (0=vertical)
  hipNorm: number;    // altura de cadera sobre tobillos / largo de pierna. De pie ~1
  valgusL: number; valgusR: number;
  asym: number;
}

export function computeSignals(f: Frame, w: number, h: number, exercise: string, forceSide?: "L" | "R"): Signals {
  const base: Signals = {
    i: f.i, t: f.t, ok: f.ok, vis: 0, side: "L", visBoth: 0,
    kneeL: NaN, kneeR: NaN, knee: NaN, hipL: NaN, hipR: NaN, hip: NaN, torso: NaN,
    bodyLine: NaN, bodyIncl: NaN, hipNorm: NaN, valgusL: NaN, valgusR: NaN, asym: NaN,
  };
  if (!f.ok || !f.lm || !f.w) return base;

  const lm = f.lm, wl = f.w;
  const req = REQUIRED[exercise] ?? REQUIRED.squat;
  const visL = Math.min(...req.L.map((k) => lm[k][3]));
  const visR = Math.min(...req.R.map((k) => lm[k][3]));
  base.side = forceSide ?? (visL >= visR ? "L" : "R");
  base.vis = base.side === "L" ? visL : visR;
  base.visBoth = Math.min(visL, visR);

  // Ángulos: en world landmarks, que son invariantes a la posición de la cámara.
  const W = (k: number) => v3(wl[k]);
  base.kneeL = angle(W(P.hipL), W(P.kneeL), W(P.ankleL));
  base.kneeR = angle(W(P.hipR), W(P.kneeR), W(P.ankleR));
  base.hipL = angle(W(P.shoulderL), W(P.hipL), W(P.kneeL));
  base.hipR = angle(W(P.shoulderR), W(P.hipR), W(P.kneeR));
  base.knee = base.side === "L" ? base.kneeL : base.kneeR;
  base.hip = base.side === "L" ? base.hipL : base.hipR;
  base.bodyLine = base.side === "L"
    ? angle(W(P.shoulderL), W(P.hipL), W(P.ankleL))
    : angle(W(P.shoulderR), W(P.hipR), W(P.ankleR));
  base.asym = Math.abs(base.kneeL - base.kneeR);

  // Geometría vertical: en espacio imagen, que asume cámara nivelada pero es
  // mucho menos ruidosa que los world landmarks para altura.
  const I = (k: number) => v2(lm[k], w, h);
  const hipM = mid(I(P.hipL), I(P.hipR));
  const shoM = mid(I(P.shoulderL), I(P.shoulderR));
  const ankM = mid(I(P.ankleL), I(P.ankleR));
  base.torso = fromVertical(hipM, shoM);
  base.bodyIncl = fromVertical(shoM, ankM);

  const sHip = base.side === "L" ? P.hipL : P.hipR;
  const sKnee = base.side === "L" ? P.kneeL : P.kneeR;
  const sAnk = base.side === "L" ? P.ankleL : P.ankleR;
  const legLen = dist(I(sHip), I(sKnee)) + dist(I(sKnee), I(sAnk));
  base.hipNorm = legLen > 0 ? (I(sAnk).y - I(sHip).y) / legLen : NaN;

  // Valgo: desviación x de la rodilla respecto de la recta tobillo-cadera,
  // normalizada por el ancho de cadera. Solo tiene sentido en vista frontal.
  const hipW = dist(I(P.hipL), I(P.hipR)) || 1;
  const devi = (hip: V, knee: V, ank: V, sign: number) => {
    const tp = (knee.y - ank.y) / ((hip.y - ank.y) || 1);
    const expected = ank.x + tp * (hip.x - ank.x);
    return (sign * (expected - knee.x)) / hipW;
  };
  base.valgusL = devi(I(P.hipL), I(P.kneeL), I(P.ankleL), -1);
  base.valgusR = devi(I(P.hipR), I(P.kneeR), I(P.ankleR), 1);

  return base;
}

/** Filtro 1€: suaviza sin comerse los bordes rápidos, que es donde están los límites de la rep. */
export class OneEuro {
  private xPrev = NaN; private dxPrev = 0; private tPrev = NaN;
  private minCutoff: number; private beta: number; private dCutoff: number;
  constructor(minCutoff = 1.0, beta = 0.05, dCutoff = 1.0) {
    this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff;
  }
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(x: number, tMs: number): number {
    if (!Number.isFinite(x)) return this.xPrev;
    if (!Number.isFinite(this.xPrev)) { this.xPrev = x; this.tPrev = tMs; return x; }
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-3);
    this.tPrev = tMs;
    const dx = (x - this.xPrev) / dt;
    const aD = OneEuro.alpha(this.dCutoff, dt);
    this.dxPrev = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dxPrev);
    const a = OneEuro.alpha(cutoff, dt);
    this.xPrev = a * x + (1 - a) * this.xPrev;
    return this.xPrev;
  }
}
