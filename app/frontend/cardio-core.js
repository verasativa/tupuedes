/**
 * Puente entre `core/cardio/` y app.js.
 *
 * `core/` son módulos ESM —así los importan `tools/` en Node y reps.js en el
 * navegador— pero app.js todavía es un script clásico y no puede importar. Este
 * archivo hace de traductor: importa y deja las clases como globales.
 *
 * Funciona porque los módulos se ejecutan DESPUÉS de los scripts clásicos, y
 * nada de app.js construye un `Zonas` o una `Tendencia` en su nivel superior:
 * se crean dentro de `startTraining()` y de `handleNewBpm()`, que corren cuando
 * alguien aprieta algo. Verificado antes de escribir esto.
 *
 * Es andamio. Cuando app.js sea un módulo, este archivo sobra y los `import`
 * van directo arriba de app.js.
 */
import { Zonas } from "./core/cardio/zonas.js";
import { Tendencia } from "./core/cardio/tendencia.js";
import {
  MaquinaCardio,
  PROTOCOLO_INTERVALOS,
  PROTOCOLO_FIJO,
  PROTOCOLO_EVALUACION,
  PLAN_EVALUACION,
  pasoDelPlan,
} from "./core/cardio/fases.js";

window.Zonas = Zonas;
window.Tendencia = Tendencia;
window.MaquinaCardio = MaquinaCardio;
window.PROTOCOLO_INTERVALOS = PROTOCOLO_INTERVALOS;
window.PROTOCOLO_FIJO = PROTOCOLO_FIJO;
window.PROTOCOLO_EVALUACION = PROTOCOLO_EVALUACION;
window.PLAN_EVALUACION = PLAN_EVALUACION;
window.pasoDelPlan = pasoDelPlan;
