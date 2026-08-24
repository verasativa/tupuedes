"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { crearEntrenamiento, latidos, hastaFase, apretar } from "./ayuda/escenario.js";

/**
 * Los bordes que el dato real no cubre.
 *
 * Cada uno de estos casos fija una decisión de diseño que está argumentada en
 * un comentario de app.js. El test existe para que el argumento siga siendo
 * cierto después del refactor, no para describir lo que el código hace hoy.
 */

test("el cronómetro compara crudo contra el piso, el indicador con histéresis", async (t) => {
  // Es la asimetría deliberada de la cabecera de la máquina de estados: a 152
  // el reloj está detenido Y la flecha te dice que subas. Aplicar la
  // histéresis también al conteo regalaría 3 bpm de piso — medido sobre data/,
  // 150 s de 4236 descontados con el pulso bajo el piso, 80 de ellos en 153.
  const app = await crearEntrenamiento({ series: 1, duracionSec: 60 });
  hastaFase(app, "push", 160);

  await t.test("a 152 bpm el reloj se congela", () => {
    const antes = app.estado.remainingPushSec;
    latidos(app, 152, 10);
    assert.equal(app.estado.remainingPushSec, antes);
  });

  await t.test("...pero sigue contando como dentro de zona", () => {
    assert.equal(app.estado.inZone, true);
  });

  await t.test("a 154 bpm exactos el reloj cuenta", () => {
    const antes = app.estado.remainingPushSec;
    latidos(app, 154, 10);
    assert.equal(app.estado.remainingPushSec, antes - 10);
  });

  await t.test("bajo el piso menos la histéresis sí sale de zona", () => {
    latidos(app, 150, 10);
    assert.equal(app.estado.inZone, false);
  });
});

test("sin sensor no se afirma nada", async (t) => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 60 });
  hastaFase(app, "push", 160);
  const antes = app.estado.remainingPushSec;

  app.soltarSensor();
  latidos(app, null, 15);

  await t.test("el cronómetro de serie se congela", () => {
    assert.equal(app.estado.remainingPushSec, antes);
  });

  await t.test("el pulso queda en null, no en el último valor visto", () => {
    assert.equal(app.estado.currentBpm, null);
  });

  await t.test("la fase no avanza sola", () => {
    assert.equal(app.estado.phase, "push");
  });
});

test("la subida sólo acredita segundos sobre el piso verde", async (t) => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 60 });

  await t.test("bajo el verde no acredita", () => {
    latidos(app, 120, 30);
    assert.equal(app.estado.warmupAboveGreenSec, 0);
    assert.equal(app.estado.warmupElapsedSec, 30);
  });

  await t.test("sobre el verde sí", () => {
    latidos(app, 140, 30);
    assert.equal(app.estado.warmupAboveGreenSec, 30);
  });

  await t.test("sin sensor tampoco acredita, aunque el reloj corra", () => {
    app.soltarSensor();
    const acreditados = app.estado.warmupAboveGreenSec;
    latidos(app, null, 20);
    assert.equal(app.estado.warmupAboveGreenSec, acreditados);
    assert.equal(app.estado.warmupElapsedSec, 80);
  });
});

test("el techo rojo avisa al instante y se apaga confirmado", async (t) => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 120 });
  hastaFase(app, "push", 160);

  await t.test("una sola lectura sobre el techo enciende la alerta", () => {
    app.latir(180);
    assert.equal(app.estado.overLimit, true);
  });

  await t.test("pasarse NO detiene el push: el reloj sigue", () => {
    const antes = app.estado.remainingPushSec;
    latidos(app, 180, 10);
    assert.equal(app.estado.remainingPushSec, antes - 10);
  });

  await t.test("apagar la alerta sí exige bajar y sostenerlo", () => {
    latidos(app, 174, 6); // dentro de la histéresis: no alcanza para apagar
    assert.equal(app.estado.overLimit, true);
    latidos(app, 170, 6); // <= rojo - 3, confirmado
    assert.equal(app.estado.overLimit, false);
  });
});

test("la pausa detiene los dos relojes", async (t) => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 120 });
  hastaFase(app, "push", 160);
  const total = app.estado.totalElapsedSec;
  const restante = app.estado.remainingPushSec;

  apretar(app, "btn-pause");
  latidos(app, 160, 20);

  await t.test("ni el total ni la serie avanzan en pausa", () => {
    assert.equal(app.estado.paused, true);
    assert.equal(app.estado.totalElapsedSec, total);
    assert.equal(app.estado.remainingPushSec, restante);
  });

  await t.test("al reanudar, la pausa no se cuenta como entrenamiento", () => {
    apretar(app, "btn-pause");
    latidos(app, 160, 5);
    assert.equal(app.estado.paused, false);
    assert.equal(app.estado.totalElapsedSec, total + 5);
    assert.equal(app.estado.remainingPushSec, restante - 5);
  });
});

test("la recuperación de pulso no se inventa si la banda muere", async (t) => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 10 });
  hastaFase(app, "push", 160);
  latidos(app, 160, 12);

  await t.test("tras la última serie se entra derecho al cooldown", () => {
    // Sin pasar por recuperación: el pulso todavía está arriba y ése es el
    // único ancla que hace comparable el HRR entre sesiones.
    assert.equal(app.estado.phase, "cooldown");
    assert.equal(app.estado.hrrStartBpm, 160);
  });

  await t.test("sin lecturas al cerrar, el HRR queda en null", () => {
    app.soltarSensor();
    latidos(app, null, 65);
    assert.equal(app.estado.phase, "done");
    assert.equal(app.estado.hrr60, null);
  });
});

test("con banda viva el HRR es la caída del primer minuto", async () => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 10 });
  hastaFase(app, "push", 160);
  latidos(app, 160, 12);
  assert.equal(app.estado.phase, "cooldown");

  latidos(app, 118, 65);
  assert.equal(app.estado.phase, "done");
  assert.equal(app.estado.hrr60, 160 - 118);
});

test("la estimación por vatios, que ninguna sesión real ejercita", async (t) => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 10 });
  hastaFase(app, "push", 160);
  latidos(app, 160, 12);
  app.leer("Store.setSeriesWatts(state.sessionId, 1, 150)");
  latidos(app, 150, 62);

  const est = app.leerPlano(
    "(() => { const d = Store.getSession(state.sessionId);" +
      " return Profile.estimate(d.session, d.series, d.readings); })()"
  );

  await t.test("kJ mecánicos = W × s / 1000", () => {
    assert.equal(Math.round(est.watts.kj * 1000) / 1000, 1.5); // 150 W × 10 s
  });

  await t.test("kcal = kJ / 4.184 / eficiencia bruta 0.23", () => {
    assert.ok(Math.abs(est.watts.kcal - 1.5 / 4.184 / 0.23) < 1e-9);
  });

  await t.test("VO2 por ACSM = 7 + 10.8 × W / kg", () => {
    assert.ok(Math.abs(est.watts.vo2 - (7 + (10.8 * 150) / 87)) < 1e-9);
  });

  await t.test("la banda declarada es asimétrica y hacia arriba", () => {
    // El airbike suma brazos, menos eficientes que el 23% de cicloergómetro:
    // esta estimación subestima, y el margen lo dice.
    assert.ok(est.watts.low < est.watts.kcal);
    assert.ok(est.watts.high - est.watts.kcal > est.watts.kcal - est.watts.low);
  });

  await t.test("con perfil completo la vía pulso también responde", () => {
    assert.deepEqual(est.missing, []);
    assert.ok(est.heart.kcal > 0);
    assert.ok(est.heart.low < est.heart.kcal && est.heart.kcal < est.heart.high);
  });
});

test("sin perfil, la vía pulso se abstiene y lo dice", async () => {
  const app = await crearEntrenamiento({ series: 1, duracionSec: 10, perfil: null });
  hastaFase(app, "push", 160);
  latidos(app, 160, 12);
  latidos(app, 150, 62);

  const est = app.leerPlano(
    "(() => { const d = Store.getSession(state.sessionId);" +
      " return Profile.estimate(d.session, d.series, d.readings); })()"
  );
  assert.equal(est.heart, null);
  assert.deepEqual(est.missing, ["peso", "año de nacimiento"]);
});
