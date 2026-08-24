/**
 * Inferencia fuera del hilo principal.
 *
 * El banco serial (`bench.html`) corre `detectForVideo` dentro del mismo bucle
 * que dibuja, así que cada cuadro deja el hilo principal bloqueado ~51 ms y
 * todo lo visual hereda esa pausa. Acá la inferencia vive en su propio hilo y
 * el principal sólo recibe landmarks y pinta.
 *
 * Esto NO acelera la inferencia: son los mismos milisegundos de GPU. Lo que
 * cambia es que dejan de bloquear la UI.
 */
import { PoseLandmarker } from './vendor/vision_bundle.mjs';

// Rutas absolutas, no relativas. En el hilo principal './vendor/wasm' se
// resuelve contra el documento, pero acá adentro MediaPipe lo resuelve contra
// la ubicación de vision_bundle.mjs —que ya vive en /vendor/— y termina
// pidiendo /vendor/vendor/wasm. Dos bases distintas para el mismo string.
const RAIZ = new URL('./', self.location.href).href;
const ruta = (r) => new URL(r, RAIZ).href;

let lm = null;
let ts = 0;
let limiteMs = 200;   // reposo: 5 fps, igual que bench.html
let ultimo = 0;

// Todo va envuelto: un `await` que tira dentro de un handler `async` es una
// promesa rechazada, y esas NO disparan `worker.onerror`. Sin esto, cualquier
// falla del worker deja a la página esperando un `listo` que no llega nunca,
// sin nada en pantalla. Fue exactamente lo que pasó.
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'init') await init(m);
    else if (m.tipo === 'ritmo') { limiteMs = m.limiteMs; ultimo = 0; }
    else if (m.tipo === 'track') leerTrack(m.track);
    else if (m.tipo === 'bitmap') { procesar(m.bitmap); m.bitmap.close(); }
  } catch (err) {
    postMessage({ tipo: 'error', fase: m.tipo, msg: String(err?.message ?? err) });
  }
};

self.addEventListener('unhandledrejection', (ev) => {
  postMessage({ tipo: 'error', fase: 'promesa', msg: String(ev.reason?.message ?? ev.reason) });
});

const crear = (fileset, modelo, delegate) => PoseLandmarker.createFromOptions(fileset, {
  baseOptions: { modelAssetPath: ruta(`models/pose_landmarker_${modelo}.task`), delegate },
  runningMode: 'VIDEO', numPoses: 1,
});

async function init({ modelo, delegate }) {
  postMessage({ tipo: 'etapa', msg: 'bajando wasm' });
  // El fileset se arma a mano en vez de usar `FilesetResolver.forVisionTasks`,
  // que apunta a `vision_wasm_internal.js` — un script clásico que registra su
  // factory por UMD (`module.exports` / `define`). Traído con `import()` dentro
  // de un worker de módulo, ninguna de esas ramas existe y Emscripten muere con
  // "module factory not set". La variante `_module_` termina en
  // `globalThis.ModuleFactory = ...; export default ...`, que es justo lo que
  // un worker `type:'module'` necesita.
  const fileset = {
    wasmLoaderPath: ruta('vendor/wasm/vision_wasm_module_internal.js'),
    wasmBinaryPath: ruta('vendor/wasm/vision_wasm_module_internal.wasm'),
  };

  postMessage({ tipo: 'etapa', msg: `creando ${modelo} en ${delegate}` });
  let usado = delegate;
  try {
    lm = await crear(fileset, modelo, delegate);
  } catch (err) {
    // El delegate de GPU en un worker necesita WebGL sobre OffscreenCanvas, y
    // no está dicho que exista en todos lados. Se reintenta en CPU para no
    // dejar el experimento muerto, pero se avisa fuerte: medir CPU creyendo
    // que es GPU sería peor que no medir.
    if (delegate !== 'GPU') throw err;
    postMessage({ tipo: 'aviso', msg: `GPU falló en el worker (${err?.message ?? err}), voy a CPU` });
    lm = await crear(fileset, modelo, 'CPU');
    usado = 'CPU';
  }

  postMessage({
    tipo: 'listo', delegate: usado,
    soportaTrack: typeof MediaStreamTrackProcessor !== 'undefined',
  });
}

async function leerTrack(track) {
  // maxBufferSize 1 es el equivalente exacto de STRATEGY_KEEP_ONLY_LATEST de
  // CameraX: quedarse con el último cuadro y descartar los que llegaron
  // mientras la inferencia estaba ocupada. Sin eso la cola crece sin techo y
  // la latencia se dispara aunque los fps se vean perfectos.
  const proc = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 });
  const lector = proc.readable.getReader();
  for (;;) {
    const { value: cuadro, done } = await lector.read();
    if (done) return;
    procesar(cuadro);
    cuadro.close();
  }
}

/** El cierre de `fuente` lo hace siempre quien llama, incluso si se descarta. */
function procesar(fuente) {
  if (!lm) return;
  const ahora = performance.now();
  if (limiteMs && ahora - ultimo < limiteMs) {
    // Hay que avisar igual. Con el apretón de manos, el hilo principal no
    // manda otro cuadro hasta recibir respuesta: callarse acá por el
    // limitador de ritmo congela la fuente para siempre.
    postMessage({ tipo: 'descartado' });
    return;
  }
  ultimo = ahora;

  const t0 = performance.now();
  ts = Math.max(Math.round(t0), ts + 1);
  const res = lm.detectForVideo(fuente, ts);
  const t1 = performance.now();

  postMessage({
    tipo: 'cuadro', t0, ms: t1 - t0,
    pts: res.landmarks?.[0]?.map((p) => [p.x, p.y]) ?? null,
  });
}
