"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { cargarApp } from "./ayuda/contexto.js";

/**
 * HIIT, de la configuración al resumen.
 *
 * No hay ni puede haber golden acá: no existe una sesión de intervalos grabada
 * con la que comparar. Todo esto es sintético, y conviene tenerlo presente —
 * cardio está fijado contra 7645 lecturas reales y esto no.
 */

const PERFIL = { birth_year: 1982, weight_kg: 87, hormonal: "estrogen", vo2max: null, vo2max_source: null };

async function appConPerfil({ configCardio = null } = {}) {
  const almacen = {};
  if (configCardio) almacen["cardio.config"] = JSON.stringify(configCardio);
  const app = cargarApp({ almacenInicial: almacen });
  app.estado.name = "Prueba";
  app.estado.profile = PERFIL;
  return app;
}

test("los umbrales por defecto salen del perfil, no de un formulario en blanco", async (t) => {
  const app = await appConPerfil();

  await t.test("el techo usa Tanaka, no 220 − edad", () => {
    // 208 − 0.7 × 44 = 177.2 → 177. Con 220−edad daría 176 y con 226−edad 182.
    assert.equal(app.leer("Profile.fcMaxEstimada(44)"), 177);
  });

  await t.test("sin config de cardio la puerta va al 75% del techo", () => {
    const calc = app.leerPlano("Hiit.calcular(state.profile, null)");
    assert.equal(calc.edad, 44);
    assert.equal(calc.techo, 177);
    assert.equal(calc.puerta, Math.round(177 * 0.75));
  });
});

test("si ya elegiste un piso verde en cardio, se prefiere ese", async () => {
  const app = await appConPerfil({ configCardio: { green: 132, yellow: 154, red: 175 } });
  const calc = app.leerPlano("Hiit.calcular(state.profile, leerConfigGuardada())");
  // Un número que la persona ya pensó gana a uno que salió de una fórmula.
  assert.equal(calc.puerta, 132);
});

test("la configuración se valida antes de entrenar", async (t) => {
  const app = await appConPerfil();
  await app.leer('Nav.go("screen-hiit")');

  const poner = (id, v) => app.leer(`document.getElementById(${JSON.stringify(id)}).value = ${JSON.stringify(String(v))}`);

  await t.test("la puerta no puede estar sobre el techo", () => {
    poner("input-hiit-intervalos", 8);
    poner("input-hiit-trabajo", 30);
    poner("input-hiit-puerta", 180);
    poner("input-hiit-techo", 177);
    app.leer("guardarConfigHiit()");
    assert.match(app.avisos.at(-1), /por debajo del techo/);
    assert.equal(app.estado.hiit, null, "no debe guardar nada");
  });

  await t.test("un intervalo demasiado corto se rechaza", () => {
    poner("input-hiit-puerta", 132);
    poner("input-hiit-trabajo", 3);
    app.leer("guardarConfigHiit()");
    assert.match(app.avisos.at(-1), /al menos 10 segundos/);
  });

  await t.test("con valores buenos guarda y traduce a la pantalla compartida", () => {
    poner("input-hiit-trabajo", 30);
    app.leer("guardarConfigHiit()");
    assert.deepEqual(app.leerPlano("state.hiit"), {
      intervalos: 8, trabajoSec: 30, puertaRecuperacion: 132, techo: 177,
      descansoModo: "puerta", descansoSec: 180,
    });
    // La pantalla de entrenamiento es la de cardio y lee estos campos.
    assert.equal(app.estado.seriesCount, 8);
    assert.equal(app.estado.seriesDurationSec, 30);
    assert.equal(app.estado.red, 177);
    assert.equal(app.estado.green, 132);
  });
});

/** Deja la app configurada y entrenando en modo HIIT. */
async function entrenando({ intervalos = 2, trabajoSec = 10, puerta = 132, techo = 177 } = {}) {
  const app = await appConPerfil();
  await app.conectar();
  await app.leer("Sonido.desbloquear()");
  app.estado.modo = "hiit";
  app.estado.hiit = { intervalos, trabajoSec, puertaRecuperacion: puerta, techo };
  Object.assign(app.estado, {
    seriesCount: intervalos, seriesDurationSec: trabajoSec,
    green: puerta, yellow: puerta, red: techo,
  });
  await app.leer("startTraining()");
  app.estado.maquina.warmupMinSec = 0; // saltamos el calentamiento inicial
  return app;
}

test("una sesión de intervalos completa", async (t) => {
  const app = await entrenando({ intervalos: 2, trabajoSec: 10 });

  const hitos = [];
  let anterior = app.estado.phase;
  for (let i = 0; i < 300 && app.estado.phase !== "done"; i++) {
    // A tope durante el trabajo, muy abajo mientras se descansa.
    const bpm = ["recovery", "cooldown"].includes(app.estado.phase) ? 125 : 168;
    app.latir(bpm);
    app.reloj.avanzar(1000);
    if (app.estado.phase !== anterior) {
      hitos.push(`${anterior}->${app.estado.phase}`);
      anterior = app.estado.phase;
    }
  }

  await t.test("recorre los dos intervalos y termina", () => {
    assert.deepEqual(hitos, [
      "warmup->push", "push->recovery", "recovery->warmup",
      "warmup->push", "push->cooldown", "cooldown->done",
    ]);
  });

  await t.test("el trabajo lo manda el reloj: 10 s exactos aunque el pulso baje", () => {
    const series = app.leerPlano("Store.getSession(state.sessionId).series");
    assert.equal(series.length, 2);
    for (const s of series) assert.equal(s.actual_push_sec, 10);
  });

  await t.test("el descanso lo manda el pulso, no el reloj", () => {
    // A 125 bpm, bajo la puerta de 132, el descanso dura un solo tick.
    assert.ok(hitos.includes("recovery->warmup"));
  });

  await t.test("mide HRR igual que cardio", () => {
    assert.equal(app.estado.hrr60, 168 - 125);
  });
});

test("cada transición suena, porque nadie mira la pantalla al descansar", async (t) => {
  const app = await entrenando({ intervalos: 2, trabajoSec: 10 });
  const antes = app.audio.tonos.length;

  const frecuencias = () => app.audio.tonos.slice(antes).map((t) => t.hz);
  for (let i = 0; i < 300 && app.estado.phase !== "done"; i++) {
    const bpm = ["recovery", "cooldown"].includes(app.estado.phase) ? 125 : 168;
    app.latir(bpm);
    app.reloj.avanzar(1000);
  }

  await t.test("arrancar un intervalo suena subiendo", () => {
    // 880 → 1174 → 1568: la señal más urgente, es la que te saca del descanso.
    const hz = frecuencias();
    assert.ok(hz.includes(880) && hz.includes(1174) && hz.includes(1568));
  });

  await t.test("terminarlo suena bajando", () => {
    const hz = frecuencias();
    assert.ok(hz.includes(660) && hz.includes(440));
  });

  await t.test("y el final tiene su propio acorde", () => {
    const hz = frecuencias();
    assert.ok(hz.includes(523) && hz.includes(659) && hz.includes(784));
  });

  await t.test("suena una vez por transición, no en cada tick", () => {
    // 2 arranques × 3 notas = 6
    // 2 cierres de intervalo × 2 = 4   (el último también cierra, entrando al
    //                                   cooldown en vez de al descanso)
    // 1 fin × 3 = 3
    assert.equal(frecuencias().length, 13);
  });
});

test("los vatios SÍ se piden en intervalos, durante el descanso", async () => {
  // Ocultarlos fue un error mío: los vatios por intervalo son justamente la
  // medición que distingue un all-out genuino que se degradó de un ritmo medio
  // parejo. El pulso no puede responder eso.
  const app = await entrenando({ intervalos: 2, trabajoSec: 10 });

  app.latir(168);
  app.reloj.avanzar(1000);
  assert.ok(app.dom.porId("watts-entry").classList.contains("hidden"), "durante el trabajo no");

  for (let i = 0; i < 20 && app.estado.phase !== "recovery"; i++) {
    app.latir(168);
    app.reloj.avanzar(1000);
  }
  assert.equal(app.estado.phase, "recovery");
  assert.ok(!app.dom.porId("watts-entry").classList.contains("hidden"), "en el descanso sí");
  assert.match(app.dom.porId("watts-label").textContent, /intervalo 1/);
});

test("descanso fijo: el reloj gobierna las dos fases", async (t) => {
  const app = await appConPerfil();
  await app.conectar();
  app.estado.modo = "hiit";
  app.estado.hiit = {
    intervalos: 2, trabajoSec: 10, puertaRecuperacion: 132, techo: 177,
    descansoModo: "fijo", descansoSec: 60,
  };
  Object.assign(app.estado, {
    seriesCount: 2, seriesDurationSec: 10, green: 132, yellow: 132, red: 177,
  });
  await app.leer("startTraining()");
  app.estado.maquina.warmupMinSec = 0;

  await t.test("usa el protocolo de descanso fijo", () => {
    assert.equal(app.leer("state.maquina.protocolo.nombre"), "descanso fijo");
  });

  const hitos = [];
  let anterior = app.estado.phase;
  for (let i = 0; i < 400 && app.estado.phase !== "done"; i++) {
    // El pulso NO baja nunca: con una puerta esto no avanzaría jamás.
    app.latir(165);
    app.reloj.avanzar(1000);
    if (app.estado.phase !== anterior) {
      hitos.push({ s: i, de: anterior, a: app.estado.phase });
      anterior = app.estado.phase;
    }
  }

  await t.test("el descanso dura los segundos pedidos, no lo que diga el pulso", () => {
    const inicio = hitos.find((h) => h.a === "recovery");
    const fin = hitos.find((h) => h.de === "recovery");
    assert.equal(fin.s - inicio.s, 60);
  });

  await t.test("completa los dos intervalos con el pulso clavado arriba", () => {
    assert.deepEqual(hitos.map((h) => `${h.de}->${h.a}`), [
      "warmup->push", "push->recovery", "recovery->warmup",
      "warmup->push", "push->cooldown", "cooldown->done",
    ]);
  });
});

test("la sesión queda marcada como intervalos en el historial", async (t) => {
  const app = await entrenando({ intervalos: 1, trabajoSec: 10 });
  for (let i = 0; i < 200 && app.estado.phase !== "done"; i++) {
    const bpm = ["recovery", "cooldown"].includes(app.estado.phase) ? 125 : 168;
    app.latir(bpm);
    app.reloj.avanzar(1000);
  }

  await t.test("el registro guarda con qué protocolo se entrenó", () => {
    assert.equal(app.leer("Store.getSession(state.sessionId).session.modo"), "hiit");
  });

  await t.test("una sesión creada sin el campo queda como cardio", () => {
    // Las tres sesiones grabadas en el teléfono son anteriores a este campo, y
    // `Store` tiene que seguir leyéndolas. Se prueba por el camino real:
    // crear una sesión sin pasar `modo`.
    const id = app.leer('Store.createSession({ name: "vieja", series_count: 6, series_duration_sec: 300, range_green_max: 132, range_yellow_max: 154, range_red_max: 175 })');
    assert.equal(app.leer(`Store.getSession(${id}).session.modo`), "cardio");
  });
});
