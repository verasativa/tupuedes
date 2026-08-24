"use strict";

import fs from "node:fs";
import path from "node:path";
import { cargarApp } from "./contexto.js";

/**
 * Reproduce una sesión grabada en el teléfono contra la app de hoy.
 *
 * La gracia de estas sesiones es que cada lectura trae anotada la fase que la
 * máquina decidió en ese momento:
 *
 *   {"t_ms": 812000, "bpm": 158, "phase": "push", "series_idx": 2}
 *
 * O sea el golden viene dentro del dato. Reproducir las mismas pulsaciones
 * tiene que producir la misma columna `phase`.
 *
 * Lo que NO se puede reconstruir con exactitud es el orden dentro de un mismo
 * segundo. En el teléfono, el `setInterval` de 1 s y las notificaciones BLE son
 * dos relojes independientes que van corriéndose entre sí; el archivo guarda
 * las lecturas con resolución de milisegundos pero no guarda cuándo latió el
 * intervalo. Acá el tick va anclado al arranque, así que en la frontera exacta
 * de una transición puede caer un segundo antes o después. Por eso los tests
 * comparan con una tolerancia declarada y no con igualdad estricta.
 */

const RAIZ = new URL("../../", import.meta.url);

/** Las sesiones de cardio que haya en data/, más nuevas primero. */
export function sesionesGrabadas() {
  const dir = path.join(RAIZ.pathname, "data/sesiones");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((d) => d.startsWith("cardio-"))
    .sort()
    .reverse()
    .map((d) => ({ nombre: d, ruta: path.join(dir, d, "cardio.json") }))
    .filter((s) => fs.existsSync(s.ruta));
}

export function leerSesion(ruta) {
  return JSON.parse(fs.readFileSync(ruta, "utf8"));
}

/**
 * @param {object} grabada  el contenido de un cardio.json
 * @returns lo que produjo la app de hoy con esas mismas pulsaciones
 */
export async function reproducir(grabada) {
  const { session, readings } = grabada;

  const app = cargarApp({ inicioMs: Math.round(session.created_at * 1000) });
  await app.conectar();

  // La configuración con la que se entrenó, no la de por defecto. Sin esto se
  // reprocesa contra otros umbrales y se comparan dos cosas distintas — es la
  // misma precaución que toma tools/sesion_states.ts con el header de reps.
  Object.assign(app.estado, {
    name: session.name,
    seriesCount: session.series_count,
    seriesDurationSec: session.series_duration_sec,
    green: session.range_green_max,
    yellow: session.range_yellow_max,
    red: session.range_red_max,
    profile: session.profile,
  });

  // Las lecturas de `idle` del principio llegaron antes de apretar Empezar:
  // por eso su t_ms es 0, porque todavía no existía el origen de tiempos.
  let i = 0;
  while (i < readings.length && readings[i].phase === "idle") {
    app.latir(readings[i].bpm);
    i++;
  }

  await app.leer("startTraining()");

  for (; i < readings.length; i++) {
    const lectura = readings[i];
    const salto = lectura.t_ms - (app.reloj.ahora - app.estado.sessionStartMs);
    if (salto > 0) app.reloj.avanzar(salto);
    app.latir(lectura.bpm);
  }

  // La cola: al terminarse las pulsaciones puede quedar cooldown corriendo.
  // Sin esto la sesión nunca cierra y el resumen no se calcula.
  const margen = 120_000;
  app.reloj.avanzar(margen);
  app.leer("flushReadings()");

  const producida = app.leer("state.sessionId ? Store.getSession(state.sessionId) : null");

  return {
    app,
    esperadas: readings,
    producidas: producida ? producida.readings : [],
    series: producida ? producida.series : [],
    sesion: producida ? producida.session : null,
    estado: app.estado,
  };
}

/**
 * Compara dos columnas de fase lectura por lectura.
 *
 * Devuelve los tramos donde difieren, no un booleano: un desfase de un segundo
 * en una transición y una fase entera equivocada son cosas muy distintas, y
 * hay que poder distinguirlas de un vistazo.
 */
export function compararFases(esperadas, producidas) {
  const n = Math.min(esperadas.length, producidas.length);
  const diferencias = [];
  let tramo = null;

  for (let i = 0; i < n; i++) {
    const esperada = esperadas[i].phase;
    const producida = producidas[i].phase;
    if (esperada === producida) {
      tramo = null;
      continue;
    }
    if (tramo && tramo.esperada === esperada && tramo.producida === producida) {
      tramo.lecturas++;
      tramo.hasta = esperadas[i].t_ms;
    } else {
      tramo = {
        desde: esperadas[i].t_ms,
        hasta: esperadas[i].t_ms,
        esperada,
        producida,
        lecturas: 1,
      };
      diferencias.push(tramo);
    }
  }

  return {
    comparadas: n,
    iguales: n - diferencias.reduce((total, t) => total + t.lecturas, 0),
    diferencias,
  };
}
