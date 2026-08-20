/**
 * Señales derivadas de los landmarks de pose.
 *
 * JavaScript con tipos en JSDoc, no TypeScript: así corre sin compilar tanto en
 * Node (laboratorio) como en el WebView (app), y no hace falta un bundler. El
 * chequeo de tipos se puede correr igual con `tsc --checkJs`.
 *
 * @typedef {[number, number, number, number]} LM  x, y, z, visibility (normalizado a imagen)
 * @typedef {[number, number, number]} WLM         x, y, z en metros, origen en la cadera
 * @typedef {{ i: number, t: number, ok: boolean, lm?: LM[], w?: WLM[] }} Frame
 */

export const P = {
  nose: 0, eyeL: 2, eyeR: 5, shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14,
  wristL: 15, wristR: 16, hipL: 23, hipR: 24, kneeL: 25, kneeR: 26,
  ankleL: 27, ankleR: 28, heelL: 29, heelR: 30, footL: 31, footR: 32,
};

/**
 * Landmarks que cada ejercicio necesita, POR LADO. En vista de perfil el lado
 * lejano está ocluido por el propio cuerpo: exigir ambos lados tira frames
 * perfectamente buenos. Medido sobre video real, la plancha pasa de 10% a 81%
 * de frames utilizables al elegir el lado más visible en vez de exigir los dos.
 */
export const REQUIRED = {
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

const v3 = (p) => ({ x: p[0], y: p[1], z: p[2] });
// En espacio imagen hay que corregir el aspecto: x va normalizado por ancho e y por alto.
const v2 = (p, w, h) => ({ x: p[0] * w, y: p[1] * h, z: 0 });
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a) => Math.hypot(a.x, a.y, a.z);
const dist = (a, b) => len(sub(a, b));

/** Ángulo en grados con vértice en b. */
export function angle(a, b, c) {
  const ba = sub(a, b), bc = sub(c, b);
  const d = len(ba) * len(bc);
  if (d === 0) return NaN;
  const cos = Math.min(1, Math.max(-1, (ba.x * bc.x + ba.y * bc.y + ba.z * bc.z) / d));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Ángulo del vector a->b contra la vertical de la imagen (0 = vertical). */
function fromVertical(a, b) {
  const d = sub(b, a);
  return (Math.atan2(Math.abs(d.x), Math.abs(d.y)) * 180) / Math.PI;
}

/**
 * @param {Frame} f
 * @param {number} w  ancho en píxeles
 * @param {number} h  alto en píxeles
 * @param {string} exercise
 * @param {"L"|"R"} [forceSide]  fija el lado en vez de elegir el más visible
 */
export function computeSignals(f, w, h, exercise, forceSide) {
  const s = {
    i: f.i, t: f.t, ok: f.ok, vis: 0, side: /** @type {"L"|"R"} */ ("L"), visBoth: 0,
    kneeL: NaN, kneeR: NaN, knee: NaN, hipL: NaN, hipR: NaN, hip: NaN,
    torso: NaN, lean: NaN, bodyLine: NaN, bodyIncl: NaN, hipNorm: NaN, feetDy: NaN,
    legLen: NaN, hipSpan: NaN, feetSpan: NaN,
    valgusL: NaN, valgusR: NaN, asym: NaN,
  };
  if (!f.ok || !f.lm || !f.w) return s;

  const lm = f.lm, wl = f.w;
  const req = REQUIRED[exercise] ?? REQUIRED.squat;
  const visL = Math.min(...req.L.map((k) => lm[k][3]));
  const visR = Math.min(...req.R.map((k) => lm[k][3]));
  s.side = forceSide ?? (visL >= visR ? "L" : "R");
  s.vis = s.side === "L" ? visL : visR;
  s.visBoth = Math.min(visL, visR);

  // Ángulos sobre world landmarks: invariantes a la posición de la cámara.
  const W = (k) => v3(wl[k]);
  s.kneeL = angle(W(P.hipL), W(P.kneeL), W(P.ankleL));
  s.kneeR = angle(W(P.hipR), W(P.kneeR), W(P.ankleR));
  s.hipL = angle(W(P.shoulderL), W(P.hipL), W(P.kneeL));
  s.hipR = angle(W(P.shoulderR), W(P.hipR), W(P.kneeR));
  s.knee = s.side === "L" ? s.kneeL : s.kneeR;
  s.hip = s.side === "L" ? s.hipL : s.hipR;
  s.bodyLine = s.side === "L"
    ? angle(W(P.shoulderL), W(P.hipL), W(P.ankleL))
    : angle(W(P.shoulderR), W(P.hipR), W(P.ankleR));
  s.asym = Math.abs(s.kneeL - s.kneeR);

  // Geometría vertical en espacio imagen: asume cámara nivelada, pero es mucho
  // menos ruidosa que los world landmarks para medir altura.
  const I = (k) => v2(lm[k], w, h);
  const hipM = mid(I(P.hipL), I(P.hipR));
  const shoM = mid(I(P.shoulderL), I(P.shoulderR));
  const ankM = mid(I(P.ankleL), I(P.ankleR));
  s.torso = fromVertical(hipM, shoM);
  s.bodyIncl = fromVertical(shoM, ankM);  // de pie ~0, plancha ~90
  // Inclinación lateral CON signo: es la señal de forma del suitcase carry,
  // donde importa hacia qué lado te vas, no cuánto te inclinas en general.
  // Positivo = el torso cae hacia la derecha de la imagen.
  s.lean = (Math.atan2(shoM.x - hipM.x, Math.abs(hipM.y - shoM.y) || 1) * 180) / Math.PI;

  const sHip = s.side === "L" ? P.hipL : P.hipR;
  const sKnee = s.side === "L" ? P.kneeL : P.kneeR;
  const sAnk = s.side === "L" ? P.ankleL : P.ankleR;
  // Numerador y denominador se exponen por separado porque `legLen` medido
  // cuadro a cuadro NO sirve como denominador: al flexionarte, muslo y
  // pantorrilla se escorzan y la pierna proyectada se acorta hasta un 44%.
  // Estando en el divisor, cancela casi todo el movimiento que se quiere medir.
  // Medido en el gimnasio: 56% de recorrido real quedaba en 9% de señal, y las
  // tres series de sentadilla contaron cero repeticiones de veintiuna.
  //
  // El denominador correcto es la pierna ESTIRADA, que `SignalStream` estima con
  // una ventana móvil y con la que sobreescribe `hipNorm` y `feetDy`. Los
  // valores que quedan aquí usan la pierna instantánea y sólo sirven para
  // diagnóstico: para contar hay que pasar por `SignalStream`.
  s.legLen = dist(I(sHip), I(sKnee)) + dist(I(sKnee), I(sAnk));
  s.hipSpan = I(sAnk).y - I(sHip).y;
  s.hipNorm = s.legLen > 0 ? s.hipSpan / s.legLen : NaN;
  // Diferencia de altura entre tobillos, normalizada: oscila al caminar y de
  // ahí salen los pasos del carry.
  s.feetSpan = I(P.ankleL).y - I(P.ankleR).y;
  s.feetDy = s.legLen > 0 ? s.feetSpan / s.legLen : NaN;

  // Valgo: desviación x de la rodilla respecto de la recta tobillo-cadera,
  // normalizada por el ancho de cadera. Sólo tiene sentido en vista frontal.
  const hipW = dist(I(P.hipL), I(P.hipR)) || 1;
  const devi = (hip, knee, ank, sign) => {
    const tp = (knee.y - ank.y) / ((hip.y - ank.y) || 1);
    return (sign * ((ank.x + tp * (hip.x - ank.x)) - knee.x)) / hipW;
  };
  s.valgusL = devi(I(P.hipL), I(P.kneeL), I(P.ankleL), -1);
  s.valgusR = devi(I(P.hipR), I(P.kneeR), I(P.ankleR), 1);

  return s;
}

/** Filtro 1€: suaviza sin comerse los bordes rápidos, que es donde están los
 *  límites de la repetición. */
export class OneEuro {
  constructor(minCutoff = 1.0, beta = 0.05, dCutoff = 1.0) {
    this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff;
    this.xPrev = NaN; this.dxPrev = 0; this.tPrev = NaN;
  }
  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(x, tMs) {
    if (!Number.isFinite(x)) return this.xPrev;
    if (!Number.isFinite(this.xPrev)) { this.xPrev = x; this.tPrev = tMs; return x; }
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-3);
    this.tPrev = tMs;
    const dx = (x - this.xPrev) / dt;
    const aD = OneEuro.alpha(this.dCutoff, dt);
    this.dxPrev = aD * dx + (1 - aD) * this.dxPrev;
    const a = OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.dxPrev), dt);
    this.xPrev = a * x + (1 - a) * this.xPrev;
    return this.xPrev;
  }
}

/**
 * Adapta la salida de MediaPipe Tasks al formato que consume el core, que es
 * exactamente el mismo que se graba en el JSONL. Un solo formato para la app,
 * el archivo y el laboratorio.
 */
export function fromMediaPipe(result, i, t) {
  const lm = result?.landmarks?.[0];
  const wl = result?.worldLandmarks?.[0];
  if (!lm || !wl) return { i, t, ok: false };
  return {
    i, t, ok: true,
    lm: lm.map((p) => [p.x, p.y, p.z, p.visibility ?? 1]),
    w: wl.map((p) => [p.x, p.y, p.z]),
  };
}
