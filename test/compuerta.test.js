"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { cargarApp } from "./ayuda/contexto.js";

/**
 * El botón de Empezar tiene que estar VISIBLE al llegar a conectar.
 *
 * Este archivo existe por un fallo que llegó al teléfono: la pantalla de
 * conexión decidía si mostrar Empezar mirando de qué pantalla venías
 * (`Nav.under === "screen-config"`, el asistente de cardio). HIIT entra desde
 * su propia configuración y la evaluación desde el home, así que en las dos
 * el botón quedaba oculto y no había manera de arrancar.
 *
 * Ninguna prueba lo detectó porque todas hacían `btn-start.click()` por código,
 * y un botón oculto igual dispara el click. Conducir la UI no es lo mismo que
 * comprobar que se pueda usar.
 */

const PERFIL = { birth_year: 1982, weight_kg: 87, hormonal: "estrogen", vo2max: null, vo2max_source: null };

function app() {
  const a = cargarApp();
  a.estado.name = "Prueba";
  a.estado.profile = PERFIL;
  return a;
}

const visible = (a) => !a.dom.porId("btn-start").hidden;

test("se llega a conectar CON botón de Empezar", async (t) => {
  await t.test("desde el asistente de cardio", async () => {
    const a = app();
    await a.leer('Nav.go("screen-config")');
    // El DOM falso no trae los valores por defecto del HTML.
    const poner = (id, v) => a.leer(`document.getElementById(${JSON.stringify(id)}).value = ${JSON.stringify(String(v))}`);
    poner("input-series", 6);
    poner("input-duration", 5);
    poner("input-green", 132);
    poner("input-yellow", 154);
    poner("input-red", 175);
    a.dom.porId("btn-config-next")._disparar("click");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(a.leer("Nav.current"), "screen-connect");
    assert.ok(visible(a), "sin botón no hay forma de arrancar");
  });

  await t.test("desde la configuración de HIIT", async () => {
    const a = app();
    await a.leer('Nav.go("screen-hiit")');
    const poner = (id, v) => a.leer(`document.getElementById(${JSON.stringify(id)}).value = ${JSON.stringify(String(v))}`);
    poner("input-hiit-intervalos", 8);
    poner("input-hiit-trabajo", 30);
    poner("input-hiit-puerta", 133);
    poner("input-hiit-techo", 177);
    a.leer("guardarConfigHiit()");
    assert.equal(a.leer("Nav.current"), "screen-connect");
    assert.ok(visible(a), "sin botón no hay forma de arrancar");
  });

  await t.test("desde la evaluación, que entra directo del home", async () => {
    const a = app();
    a.leer("arrancarEvaluacion()");
    assert.equal(a.leer("Nav.current"), "screen-connect");
    assert.ok(visible(a), "sin botón no hay forma de arrancar");
  });
});

test("administrar la banda NO ofrece Empezar", async (t) => {
  await t.test("desde el chip de la barra", async () => {
    const a = app();
    a.dom.porId("appbar-hr")._disparar("click");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(a.leer("Nav.current"), "screen-connect");
    assert.ok(!visible(a), "acá conectar es el fin, no un trámite");
  });

  await t.test("desde Ajustes › Sensor", async () => {
    const a = app();
    a.dom.porId("set-sensor")._disparar("click");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(a.leer("Nav.current"), "screen-connect");
    assert.ok(!visible(a));
  });
});

test("con la banda ya puesta se salta la pantalla y arranca", async (t) => {
  for (const [nombre, arranque] of [
    ["evaluación", "arrancarEvaluacion()"],
  ]) {
    await t.test(nombre, async () => {
      const a = app();
      await a.conectar();
      a.leer(arranque);
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(a.leer("Nav.current"), "screen-main", "no debe pasar por conectar");
      assert.ok(a.estado.maquina, "la máquina tiene que estar armada");
    });
  }
});
