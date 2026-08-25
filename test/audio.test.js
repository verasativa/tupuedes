"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { cargarApp } from "./ayuda/contexto.js";

/**
 * El audio.
 *
 * Estos tests existen por HIIT: allá el pitido no acompaña a la pantalla, la
 * reemplaza — te estás recuperando con el teléfono apoyado en la máquina y lo
 * único que te dice "arranca de nuevo" es el sonido. Un tono que no suena es un
 * intervalo perdido, así que los tres casos en que antes se perdía en silencio
 * están fijados acá.
 */

test("no suena hasta que un gesto lo desbloquea", async () => {
  const app = cargarApp();
  // Así nace el contexto en el navegador si nadie tocó nada todavía.
  assert.equal(app.leer("Sonido.listo"), false);
  assert.equal(app.leer("Sonido.tono(880)"), false);
  assert.equal(app.audio.tonos.length, 0);

  await app.leer("Sonido.desbloquear()");
  assert.equal(app.leer("Sonido.listo"), true);
  assert.equal(app.leer("Sonido.tono(880)"), true);
  assert.equal(app.audio.tonos.length, 1);
});

test("reanuda cuando el sistema suspendió el contexto", async (t) => {
  const app = cargarApp();
  await app.leer("Sonido.desbloquear()");
  app.leer("Sonido.tono(880)");

  // Android manda la app atrás: el contexto queda suspendido y NO vuelve solo.
  app.audio.suspender();

  await t.test("suspendido no suena", () => {
    assert.equal(app.leer("Sonido.listo"), false);
    assert.equal(app.leer("Sonido.tono(880)"), false);
    assert.equal(app.audio.tonos.length, 1);
  });

  await t.test("tras reanudar vuelve a sonar", async () => {
    await app.leer("Sonido.reanudar()");
    assert.equal(app.leer("Sonido.tono(880)"), true);
    assert.equal(app.audio.tonos.length, 2);
  });
});

test("una secuencia se agenda sobre el reloj de audio, no con setTimeout", async () => {
  const app = cargarApp();
  await app.leer("Sonido.desbloquear()");

  // Las dos notas que suben de la señal de logro de reps.
  app.leer("Sonido.secuencia([{ hz: 1320, ms: 90 }, { hz: 1760, ms: 160 }])");

  const [primera, segunda] = app.audio.tonos;
  assert.equal(primera.hz, 1320);
  assert.equal(segunda.hz, 1760);
  // La segunda arranca exactamente cuando termina la primera: 90 ms después.
  assert.ok(Math.abs(segunda.inicio - (primera.inicio + 0.09)) < 1e-9);
  // Y las dos quedan agendadas de una vez, sin esperar a que corra el reloj
  // del hilo principal — que es el que en pleno bucle de inferencia llega tarde.
  assert.equal(app.audio.tonos.length, 2);
});

test("cada tono lleva envolvente, para que no chasquee", async () => {
  const app = cargarApp();
  await app.leer("Sonido.desbloquear()");
  app.leer("Sonido.tono(880, 100)");

  const [tono] = app.audio.tonos;
  // Sube a su pico y vuelve a bajar dentro de la duración pedida: sin esto el
  // corte seco al empezar y terminar suena como un click.
  assert.ok(tono.pico > 0.0001);
  assert.ok(Math.abs(tono.fin - tono.inicio - 0.12) < 1e-9); // 100 ms + cola
});

test("el volumen se puede bajar y silenciar del todo", async (t) => {
  const app = cargarApp();
  await app.leer("Sonido.desbloquear()");

  await t.test("por defecto suena a 0.3", () => {
    app.leer("Sonido.tono(880)");
    assert.equal(app.audio.tonos.at(-1).pico, 0.3);
  });

  await t.test("el volumen se aplica al pico", () => {
    app.leer("Sonido.volumen = 0.1");
    app.leer("Sonido.tono(880)");
    assert.equal(app.audio.tonos.at(-1).pico, 0.1);
  });

  await t.test("fuera de rango se recorta en vez de romper", () => {
    app.leer("Sonido.volumen = 5");
    assert.equal(app.leer("Sonido.volumen"), 1);
    app.leer("Sonido.volumen = -3");
    assert.equal(app.leer("Sonido.volumen"), 0);
  });

  await t.test("silenciado no agenda nada", () => {
    app.leer("Sonido.volumen = 0.3");
    const antes = app.audio.tonos.length;
    app.leer("Sonido.silenciado = true");
    assert.equal(app.leer("Sonido.tono(880)"), false);
    assert.equal(app.audio.tonos.length, antes);
  });
});

test("sin soporte de audio no revienta, sólo no suena", async () => {
  const app = cargarApp();
  app.leer("delete globalThis.AudioContext; delete globalThis.webkitAudioContext;");
  assert.equal(await app.leer("Sonido.desbloquear()"), false);
  assert.equal(app.leer("Sonido.tono(880)"), false);
});
