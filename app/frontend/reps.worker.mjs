/**
 * Inferencia de pose, fuera del hilo principal.
 *
 * Antes `detectForVideo` corría dentro del bucle de `reps.js`, así que cada
 * cuadro dejaba el hilo principal bloqueado lo que tardara el modelo —95 ms con
 * heavy— y todo lo demás heredaba esa pausa: el overlay, el beep de la
 * repetición, el `setInterval` del recorder y la UI entera.
 *
 * Esto NO acelera la inferencia: son los mismos milisegundos de GPU. Lo que
 * cambia es que dejan de bloquear todo lo demás.
 *
 * Acá adentro va SÓLO la inferencia. `core/` se queda en el hilo principal a
 * propósito: cuesta 85 µs por cuadro —medido con `tools/costo.ts` en el lab—,
 * o sea menos del 1% del presupuesto, y moverlo sólo agregaría un salto de
 * mensajes y dos copias de estado.
 */
import { PoseLandmarker } from './vendor/mp/vision_bundle.mjs';
import { fromMediaPipe } from './core/signals.js';
// Se importa a mano, y no se deja que MediaPipe lo cargue solo, por lo que
// explica `crear()`.
import ModuleFactory from './vendor/mp/wasm/vision_wasm_module_internal.js';

// Rutas absolutas, no relativas. En el hilo principal './vendor/mp/wasm' se
// resuelve contra el documento, pero acá MediaPipe lo resuelve contra la
// ubicación de vision_bundle.mjs —que ya vive en /vendor/mp/— y termina
// pidiendo /vendor/mp/vendor/mp/wasm.
const RAIZ = new URL('./', self.location.href).href;
const ruta = (r) => new URL(r, RAIZ).href;

let lmReposo = null, lmSerie = null;
let modo = 'reposo';
let limiteMs = 200;
let ultimo = 0;
let ts = 0;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'init') await init(m);
    else if (m.tipo === 'modo') { modo = m.modo; ultimo = 0; }
    else if (m.tipo === 'ritmo') { limiteMs = m.limiteMs; ultimo = 0; }
    else if (m.tipo === 'cuadro') { procesar(m); m.bitmap.close(); }
  } catch (err) {
    postMessage({ tipo: 'error', fase: m.tipo, msg: String(err?.message ?? err) });
  }
};

// Un `await` que tira dentro de un handler `async` es una promesa rechazada, y
// esas no disparan `worker.onerror`: sin esto, cualquier falla deja al hilo
// principal esperando para siempre una respuesta que no llega, y sin nada en
// pantalla que lo explique.
self.addEventListener('unhandledrejection', (ev) => {
  postMessage({ tipo: 'error', fase: 'promesa', msg: String(ev.reason?.message ?? ev.reason) });
});

/**
 * Crear un landmarker, reponiendo la factory antes de cada intento.
 *
 * `vision_bundle.mjs` hace, después de instanciar:
 *
 *     i = await self.ModuleFactory(self.Module||i), self.ModuleFactory = self.Module = void 0
 *
 * o sea la consume y la borra. Por el camino clásico eso da lo mismo, porque
 * vuelve a inyectar el script y la global se re-setea. Pero un `import()` de
 * módulo ES está cacheado: la segunda vez no se re-evalúa, la global no vuelve,
 * y el segundo `createFromOptions` muere con "ModuleFactory not set.".
 *
 * Acá se crean DOS —lite para reposo y el elegido para serie— así que esto no
 * es teórico: el segundo siempre fallaba. Importando el glue nosotros y
 * reponiendo la global antes de cada creación, ambos funcionan.
 */
const crear = (fileset, modelo) => {
  globalThis.ModuleFactory = ModuleFactory;
  return PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: ruta(`models/pose_landmarker_${modelo}.task`), delegate: 'GPU' },
    runningMode: 'VIDEO', numPoses: 1,
    // Los tres estaban en el 0.5 por defecto, y con eso el modelo le pone
    // esqueleto al equipamiento del gimnasio: en la serie-03 del 2026-08-21
    // devolvió pose en los 136 cuadros sobre una máquina vacía, con visibilidad
    // mediana de 0.43 en los ocho landmarks que el hip thrust necesita, contra
    // 0.91–0.96 en las series con persona.
    //
    // Detección y presencia suben; el seguimiento se queda permisivo a
    // propósito: una vez que hay persona de verdad, perderla a mitad de
    // repetición cuesta más que arrastrar un par de cuadros dudosos.
    minPoseDetectionConfidence: 0.7,
    minPosePresenceConfidence: 0.7,
    minTrackingConfidence: 0.5,
  });
};

async function init({ modelo }) {
  // El fileset se arma a mano en vez de usar `FilesetResolver.forVisionTasks`,
  // que apunta a `vision_wasm_internal.js` — un script clásico que registra su
  // factory por UMD (`module.exports` / `define`). Traído con `import()` en un
  // worker de módulo ninguna de esas ramas existe y Emscripten muere con
  // "module factory not set". La variante `_module_` exporta como ES module.
  //
  // Consecuencia de armarlo a mano: de las cuatro variantes que MediaPipe
  // publica, ésta es la única que la app puede cargar. `forVisionTasks` compone
  // el nombre en runtime —`_module` según cómo lo importes, `_nosimd` si el
  // motor no tiene SIMD— y es el único código que menciona a las otras. Como
  // acá nunca se llama, las otras tres eran 22 MB inalcanzables dentro del APK
  // y ya no están en vendor/. Que siempre carguemos el build con SIMD no es
  // nuevo: sin resolver, `_nosimd` tampoco se elegía antes.
  const fileset = {
    wasmLoaderPath: ruta('vendor/mp/wasm/vision_wasm_module_internal.js'),
    wasmBinaryPath: ruta('vendor/mp/wasm/vision_wasm_module_internal.wasm'),
  };
  // Los dos vivos a la vez, igual que antes: reconstruir el pesado al empezar
  // la serie costaría ~2 s justo cuando ya estás en posición.
  lmReposo = await crear(fileset, 'lite');
  lmSerie = await crear(fileset, modelo);
  postMessage({ tipo: 'listo' });
}

/**
 * @param {{bitmap: ImageBitmap, i: number, t: number}} msg
 *
 * `t` viene del hilo principal y no se toma acá: un worker tiene su propio
 * `performance.timeOrigin`, y `core/` usa ese reloj para ventanas de
 * calibración de 30 s y para duraciones de sostenido. Mezclar los dos relojes
 * rompería eso de una forma difícil de ver.
 */
function procesar({ bitmap, i, t }) {
  const lm = modo === 'serie' ? lmSerie : lmReposo;
  if (!lm) { postMessage({ tipo: 'descartado' }); return; }

  const ahora = performance.now();
  if (limiteMs && ahora - ultimo < limiteMs) {
    // Hay que contestar igual. El hilo principal no manda otro cuadro hasta
    // recibir respuesta, así que callarse por el limitador congela la fuente.
    postMessage({ tipo: 'descartado' });
    return;
  }
  ultimo = ahora;

  const t0 = performance.now();
  ts = Math.max(Math.round(t0), ts + 1);   // MediaPipe exige que crezca siempre
  const res = lm.detectForVideo(bitmap, ts);
  postMessage({ tipo: 'cuadro', frame: fromMediaPipe(res, i, t), ms: performance.now() - t0 });
}
