"use strict";

import { cargarApp } from "./contexto.js";

/**
 * Entrenamientos de laboratorio, para los casos que el dato real no cubre.
 *
 * Las tres sesiones grabadas son la misma persona, con la misma configuración,
 * y en las tres el sensor no se cayó ni una vez en 7645 lecturas. Todo lo que
 * pasa cuando algo sale mal —la banda muere, te pasas del techo, pausas— no
 * tiene un solo caso real que lo respalde. Estos escenarios son ese respaldo.
 */

const PERFIL = { birth_year: 1982, weight_kg: 87, hormonal: "estrogen", vo2max: null, vo2max_source: null };

export async function crearEntrenamiento({
  series = 2,
  duracionSec = 60,
  verde = 132,
  amarillo = 154,
  rojo = 175,
  perfil = PERFIL,
  responderConfirm = () => true,
} = {}) {
  const app = cargarApp({ responderConfirm });
  await app.conectar();
  Object.assign(app.estado, {
    name: "Prueba",
    seriesCount: series,
    seriesDurationSec: duracionSec,
    green: verde,
    yellow: amarillo,
    red: rojo,
    profile: perfil,
  });
  await app.leer("startTraining()");
  return app;
}

/**
 * Sostiene `bpm` durante `segundos`.
 *
 * La pulsación entra ANTES de que avance el reloj, para que el tick que sigue
 * lea el valor que el escenario quiso poner. Al revés, el primer tick de cada
 * tramo leería el pulso del tramo anterior y el conteo saldría corrido en uno
 * —que es exactamente el error que cometió la primera versión de estas sondas.
 *
 * `bpm` en null es la banda caída: no llega ninguna lectura.
 */
export function latidos(app, bpm, segundos) {
  for (let i = 0; i < segundos; i++) {
    if (bpm !== null) app.latir(bpm);
    app.reloj.avanzar(1000);
  }
}

/** Sostiene `bpm` hasta llegar a `fase`. Devuelve los segundos que tomó. */
export function hastaFase(app, fase, bpm, limiteSec = 1200) {
  for (let i = 0; i < limiteSec; i++) {
    if (app.estado.phase === fase) return i;
    app.latir(bpm);
    app.reloj.avanzar(1000);
  }
  throw new Error(`No se llegó a la fase "${fase}" en ${limiteSec} s (quedó en "${app.estado.phase}")`);
}

/** Aprieta un botón de la pantalla por su id. */
export function apretar(app, id) {
  const boton = app.dom.porId(id);
  if (!boton) throw new Error(`No existe el botón ${id}`);
  boton._disparar("click");
}
