"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { sesionesGrabadas, leerSesion, reproducir, compararFases } from "./ayuda/reproducir.js";

/**
 * Golden: reproducir las sesiones del teléfono tiene que dar lo mismo.
 *
 * Estas sesiones traen anotada en cada lectura la fase que la máquina decidió
 * en ese momento, así que el golden viene dentro del dato: no hay que fijar
 * ningún archivo de referencia a mano.
 *
 * `data/sesiones/` está en .gitignore —son biométricos de quien entrena, no
 * entran al repo— así que en una máquina sin datos esto se salta en vez de
 * fallar. Que se salte tiene que VERSE: un golden que desaparece en silencio
 * no protege nada.
 */

const sesiones = sesionesGrabadas();

test("hay sesiones grabadas para reproducir", { skip: sesiones.length === 0 &&
  "sin data/sesiones/cardio-*: extrae del teléfono con adb (ver README de test/)" }, () => {
  assert.ok(sesiones.length > 0);
});

for (const { nombre, ruta } of sesiones) {
  test(`reproduce ${nombre}`, async (t) => {
    const grabada = leerSesion(ruta);
    const r = await reproducir(grabada);

    await t.test("produce una lectura por cada lectura grabada", () => {
      assert.equal(r.producidas.length, grabada.readings.length);
    });

    await t.test("la columna de fases coincide entera", () => {
      const cmp = compararFases(grabada.readings, r.producidas);
      assert.deepEqual(
        cmp.diferencias,
        [],
        `${cmp.iguales}/${cmp.comparadas} lecturas iguales; primeros tramos distintos: ` +
          JSON.stringify(cmp.diferencias.slice(0, 5), null, 2)
      );
    });

    await t.test("la serie de cada lectura coincide", () => {
      const distintas = grabada.readings.filter(
        (esperada, i) => esperada.series_idx !== r.producidas[i].series_idx
      );
      assert.deepEqual(distintas.slice(0, 3), []);
    });

    await t.test("cierra las mismas series", () => {
      assert.equal(r.series.length, grabada.series.length);
    });

    await t.test("max y avg de cada serie coinciden", () => {
      for (const [i, esperada] of grabada.series.entries()) {
        const producida = r.series[i];
        assert.equal(producida.max_bpm, esperada.max_bpm, `serie ${esperada.idx}: max_bpm`);
        assert.ok(
          Math.abs(producida.avg_bpm - esperada.avg_bpm) < 0.5,
          `serie ${esperada.idx}: avg_bpm ${producida.avg_bpm} vs ${esperada.avg_bpm}`
        );
      }
    });

    // Un segundo de tolerancia, y el motivo está declarado: el tick de 1 s y
    // las notificaciones BLE son relojes independientes en el teléfono, y el
    // archivo no guarda cuándo latió el tick. En la frontera de una transición
    // el segundo puede caer de un lado o del otro. Más de un segundo ya no es
    // jitter, es un cambio de comportamiento.
    await t.test("la subida de cada serie coincide dentro de 1 s", () => {
      for (const [i, esperada] of grabada.series.entries()) {
        const producida = r.series[i];
        assert.ok(
          Math.abs(producida.warmup_sec - esperada.warmup_sec) <= 1,
          `serie ${esperada.idx}: warmup_sec ${producida.warmup_sec} vs ${esperada.warmup_sec}`
        );
      }
    });

    await t.test("la recuperación de pulso coincide", () => {
      assert.equal(r.sesion.hrr_60_bpm, grabada.session.hrr_60_bpm);
      assert.equal(r.sesion.hrr_start_bpm, grabada.session.hrr_start_bpm);
    });

    await t.test("la sesión termina cerrada", () => {
      assert.equal(r.estado.phase, "done");
      assert.ok(r.sesion.finished_at !== null);
    });
  });
}
