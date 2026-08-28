"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { cargarApp } from "./ayuda/contexto.js";

/**
 * La evaluación: un toque, ocho intervalos, tres bloques.
 *
 * Lo que hay que garantizar es que nadie tenga que acordarse de nada a mitad de
 * sesión: que cada bloque dure lo que dice, descanse como dice, y que la
 * pantalla diga qué hacer.
 */

const PERFIL = { birth_year: 1982, weight_kg: 87, hormonal: "estrogen", vo2max: null, vo2max_source: null };

async function evaluando() {
  const app = cargarApp();
  app.estado.name = "Prueba";
  app.estado.profile = PERFIL;
  await app.conectar();
  await app.leer("Sonido.desbloquear()");
  // Con la banda puesta, esto ya arranca el entrenamiento: no hay que llamar a
  // startTraining() otra vez o quedan dos intervalos de tick corriendo.
  await app.leer("arrancarEvaluacion()");
  app.estado.maquina.warmupMinSec = 0;
  return app;
}

test("un toque deja la sesión armada sin configurar nada", async (t) => {
  const app = await evaluando();

  await t.test("ocho intervalos y el protocolo de evaluación", () => {
    assert.equal(app.leer("state.maquina.protocolo.nombre"), "evaluación");
    assert.equal(app.estado.seriesCount, 8);
  });

  await t.test("el techo sale del perfil, sin preguntar", () => {
    assert.equal(app.estado.red, 177);
  });
});

test("los tres bloques duran lo que dicen", async (t) => {
  const app = await evaluando();

  const tramos = [];
  let fase = app.estado.phase;
  let inicio = 0;
  for (let i = 0; i < 4000 && app.estado.phase !== "done"; i++) {
    // Trabajando alto; descansando bajo, para que las puertas abran.
    const bpm = app.estado.phase === "push" ? 168 : 136;
    app.latir(bpm);
    app.reloj.avanzar(1000);
    if (app.estado.phase !== fase) {
      if (fase === "push") tramos.push({ tipo: "push", seg: i - inicio });
      if (fase === "recovery") tramos.push({ tipo: "descanso", seg: i - inicio });
      inicio = i;
      fase = app.estado.phase;
    }
  }

  await t.test("trabajo: 3 × 30 s, 3 × 2 min, 2 × 5 min", () => {
    const pushes = tramos.filter((x) => x.tipo === "push").map((x) => x.seg);
    assert.deepEqual(pushes, [30, 30, 30, 120, 120, 120, 300, 300]);
  });

  await t.test("el bloque A descansa 3 min fijos, pase lo que pase con el pulso", () => {
    const descansos = tramos.filter((x) => x.tipo === "descanso").map((x) => x.seg);
    assert.deepEqual(descansos.slice(0, 3), [180, 180, 180]);
  });

  await t.test("B y C descansan por pulso, mucho menos", () => {
    const descansos = tramos.filter((x) => x.tipo === "descanso").map((x) => x.seg);
    for (const d of descansos.slice(3)) assert.ok(d < 180, `descanso por puerta: ${d}s`);
  });

  await t.test("termina medida, con HRR", () => {
    assert.equal(app.estado.phase, "done");
    assert.equal(app.estado.seriesSummaries.length, 8);
    assert.equal(app.estado.hrr60, 168 - 136);
  });
});

test("la pantalla dice qué hacer en cada bloque", async (t) => {
  const app = await evaluando();
  const visto = new Map();

  for (let i = 0; i < 4000 && app.estado.phase !== "done"; i++) {
    const bpm = app.estado.phase === "push" ? 168 : 136;
    app.latir(bpm);
    app.reloj.avanzar(1000);
    if (app.estado.phase === "push") {
      const pos = app.leerPlano("Hiit.posicionEnBloque()");
      if (pos && !visto.has(pos.bloque)) {
        visto.set(pos.bloque, {
          etiqueta: app.dom.porId("series-phase-label").textContent,
          mensaje: app.dom.porId("phase-message").textContent,
        });
      }
    }
  }

  await t.test("bloque A: a fondo, sin dosificar", () => {
    assert.equal(visto.get("A").etiqueta, "A · 1/3");
    assert.match(visto.get("A").mensaje, /A FONDO/);
    assert.match(visto.get("A").mensaje, /No dosifiques/);
  });

  await t.test("bloque B: fuerte y sostenido", () => {
    assert.equal(visto.get("B").etiqueta, "B · 1/3");
    assert.match(visto.get("B").mensaje, /sostenido/);
  });

  await t.test("bloque C: tu ritmo de siempre", () => {
    assert.equal(visto.get("C").etiqueta, "C · 1/2");
    assert.match(visto.get("C").mensaje, /ritmo de siempre/);
  });
});

test("el descanso recuerda anotar los vatios y avisa del bloque siguiente", async () => {
  const app = await evaluando();
  let enDescanso = null;
  let avisoDeCambio = null;

  for (let i = 0; i < 4000 && app.estado.phase !== "done"; i++) {
    const bpm = app.estado.phase === "push" ? 168 : 136;
    app.latir(bpm);
    app.reloj.avanzar(1000);
    if (app.estado.phase === "recovery") {
      const m = app.dom.porId("phase-message").textContent;
      enDescanso ??= m;
      if (/Después viene el bloque/.test(m)) avisoDeCambio ??= m;
    }
  }

  assert.match(enDescanso, /vatios/);
  assert.match(avisoDeCambio, /Después viene el bloque B/);
});
