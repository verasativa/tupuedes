"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { Tendencia, PENDIENTE_MINIMA, HORIZONTE_SEC } from "../core/cardio/tendencia.js";

/**
 * La tendencia, probada directo.
 *
 * Esto no lo cubría nada. El golden compara la columna de fases, y el aviso
 * anticipado no la toca: sólo decide qué flecha se enciende. Se notó al mutar
 * `PENDIENTE_MINIMA` de 0.1 a 2.0 —veinte veces— y ver los 71 tests en verde.
 *
 * Al ser una clase pura ya no hace falta el arnés: se importa y se llama.
 */

/** Alimenta una rampa de `pendiente` bpm/s durante `segundos`, a 1 Hz. */
function rampa(tendencia, bpmInicial, pendiente, segundos, t0 = 0) {
  for (let i = 0; i <= segundos; i++) {
    tendencia.registrar(bpmInicial + pendiente * i, t0 + i * 1000);
  }
  return t0 + segundos * 1000;
}

test("no opina sin datos suficientes", async (t) => {
  await t.test("con menos de 4 lecturas la pendiente es 0", () => {
    const tend = new Tendencia();
    rampa(tend, 150, 2, 2); // 3 lecturas
    assert.equal(tend.pendiente(), 0);
  });

  await t.test("con menos de 3 s de ventana tampoco", () => {
    const tend = new Tendencia();
    // 5 lecturas pero apretadas en 2 s: pendiente enorme y poco fiable.
    for (let i = 0; i < 5; i++) tend.registrar(150 + i * 4, i * 500);
    assert.equal(tend.pendiente(), 0);
  });
});

test("mide la pendiente de una rampa conocida", async (t) => {
  await t.test("subiendo 2 bpm/s", () => {
    const tend = new Tendencia();
    rampa(tend, 150, 2, 5);
    assert.ok(Math.abs(tend.pendiente() - 2) < 1e-9);
  });

  await t.test("bajando 1.5 bpm/s", () => {
    const tend = new Tendencia();
    rampa(tend, 165, -1.5, 5);
    assert.ok(Math.abs(tend.pendiente() + 1.5) < 1e-9);
  });
});

test("una pendiente bajo el mínimo se trata como plana", async (t) => {
  await t.test("justo bajo el umbral da 0", () => {
    const tend = new Tendencia();
    rampa(tend, 150, PENDIENTE_MINIMA * 0.9, 5);
    assert.equal(tend.pendiente(), 0);
  });

  await t.test("justo sobre el umbral sí se reporta", () => {
    const tend = new Tendencia();
    rampa(tend, 150, PENDIENTE_MINIMA * 1.5, 5);
    assert.ok(tend.pendiente() > 0);
  });
});

test("la ventana olvida lo viejo", () => {
  const tend = new Tendencia({ ventanaMs: 6000 });
  rampa(tend, 150, 2, 5, 0);          // 0 a 5000 ms
  rampa(tend, 200, 0, 5, 20000);      // 20000 a 25000 ms, plano
  // Lo de hace 20 s ya no está: si siguiera, la pendiente sería enorme.
  assert.equal(tend.pendiente(), 0);
  assert.ok(tend.historia.every((p) => p.t >= 19000));
});

test("proyecta al horizonte", () => {
  const tend = new Tendencia();
  rampa(tend, 150, 2, 5);
  // 160 ahora, subiendo 2 bpm/s, en 5 s son 170.
  assert.ok(Math.abs(tend.proyeccion(160) - (160 + 2 * HORIZONTE_SEC)) < 1e-9);
  assert.equal(tend.proyeccion(null), null);
});

test("avisa antes de cruzar, no después", async (t) => {
  const umbrales = { pisoTrabajo: 154, techo: 175 };

  await t.test("bajando hacia el piso avisa 'up' estando todavía dentro", () => {
    const tend = new Tendencia();
    const ahora = rampa(tend, 168, -2, 5); // llega a 158: aún sobre 154
    assert.equal(tend.avisar(158, ahora, umbrales), "up");
  });

  await t.test("subiendo hacia el techo avisa 'down' sin haberlo cruzado", () => {
    const tend = new Tendencia();
    const ahora = rampa(tend, 160, 2, 5); // llega a 170: aún bajo 175
    assert.equal(tend.avisar(170, ahora, umbrales), "down");
  });

  await t.test("con el pulso plano en mitad de la zona no avisa nada", () => {
    const tend = new Tendencia();
    const ahora = rampa(tend, 165, 0, 5);
    assert.equal(tend.avisar(165, ahora, umbrales), null);
  });
});

test("el aviso se sostiene aunque la proyección se cruce de vuelta", async (t) => {
  const umbrales = { pisoTrabajo: 154, techo: 175 };
  const tend = new Tendencia({ sostenMs: 3000 });
  let ahora = rampa(tend, 168, -2, 5);
  assert.equal(tend.avisar(158, ahora, umbrales), "up");

  await t.test("un segundo después sigue encendido aunque ya no haya motivo", () => {
    // Pulso plano: la proyección deja de cruzar, pero apagar al instante es lo
    // que hacía parpadear la flecha.
    const tend2 = new Tendencia({ sostenMs: 3000 });
    let t = rampa(tend2, 168, -2, 5);
    tend2.avisar(158, t, umbrales);
    t = rampa(tend2, 165, 0, 5, t + 1000);
    assert.equal(tend2.avisar(165, t - 4000, umbrales), "up");
  });

  await t.test("pasado el sostén se apaga", () => {
    const tend3 = new Tendencia({ sostenMs: 3000 });
    let t = rampa(tend3, 168, -2, 5);
    tend3.avisar(158, t, umbrales);
    t = rampa(tend3, 165, 0, 5, t + 1000);
    assert.equal(tend3.avisar(165, t + 10000, umbrales), null);
  });
});

test("reiniciar borra historia y aviso", () => {
  const tend = new Tendencia();
  const ahora = rampa(tend, 168, -2, 5);
  tend.avisar(158, ahora, { pisoTrabajo: 154, techo: 175 });

  assert.equal(tend.reiniciar(), null);
  assert.equal(tend.historia.length, 0);
  assert.equal(tend.pendiente(), 0);
  assert.equal(tend.aviso.clase, null);
});
