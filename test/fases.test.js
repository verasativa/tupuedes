"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { MaquinaCardio, PROTOCOLO_ZONAS } from "../core/cardio/fases.js";

/**
 * La costura del protocolo.
 *
 * El golden y los bordes ya cubren la máquina corriendo con `PROTOCOLO_ZONAS`,
 * que es cardio. Lo que NO cubre nada es que la costura sirva: que se pueda
 * meter otro protocolo y cambien las dos decisiones que tienen que cambiar, sin
 * tocar nada más.
 *
 * Esto es lo que hace que HIIT sea una configuración y no una copia de la
 * máquina. El protocolo de acá abajo no es el de HIIT —ése llega cuando llegue,
 * con su pantalla y sus umbrales— pero tiene su forma: trabajo por reloj puro y
 * descanso hasta un pulso absoluto.
 */

const PROTOCOLO_INTERVALOS = {
  nombre: "intervalos (de prueba)",
  // El reloj manda: los músculos reaccionan al instante, el corazón llega tarde.
  cuentaPush: () => true,
  // El descanso lo dicta la biometría, no el reloj.
  recuperada: (bpm, cfg) => bpm !== null && bpm <= cfg.puertaRecuperacion,
};

function maquina(protocolo, extra = {}) {
  return new MaquinaCardio({
    series: 2,
    duracionPushSec: 10,
    pisoVerde: 132,
    pisoTrabajo: 154,
    warmupMinSec: 0,
    protocolo,
    ...extra,
  });
}

/** Sostiene `bpm` durante `segundos`, devolviendo el último resultado. */
function correr(m, bpm, segundos, { enZona = bpm !== null && bpm >= 151 } = {}) {
  let paso;
  for (let i = 0; i < segundos; i++) {
    m.registrarLectura(bpm);
    paso = m.tick(bpm, { enZona });
  }
  return paso;
}

test("con el protocolo de zonas el reloj se congela bajo el piso", () => {
  const m = maquina(PROTOCOLO_ZONAS);
  correr(m, 160, 1); // sale del warmup y arranca el push
  assert.equal(m.fase, "push");

  const antes = m.restantePushSec;
  correr(m, 150, 5);
  assert.equal(m.restantePushSec, antes, "bajo el piso no debe descontar");
});

test("con el protocolo de intervalos el reloj corre pase lo que pase", () => {
  const m = maquina(PROTOCOLO_INTERVALOS, { puertaRecuperacion: 132 });
  correr(m, 160, 1);
  assert.equal(m.fase, "push");

  const antes = m.restantePushSec;
  correr(m, 100, 5); // muy por debajo del piso de trabajo
  assert.equal(m.restantePushSec, antes - 5, "el reloj puro no mira el pulso");
});

test("la puerta de recuperación cambia con el protocolo", async (t) => {
  await t.test("zonas: recupera al salir de la zona filtrada", () => {
    const m = maquina(PROTOCOLO_ZONAS);
    correr(m, 160, 11); // warmup + los 10 s de push
    assert.equal(m.fase, "recovery");

    // Todavía en zona según el filtro: no habilita aunque el pulso ya bajó.
    correr(m, 150, 3, { enZona: true });
    assert.equal(m.fase, "recovery");

    correr(m, 150, 1, { enZona: false });
    assert.equal(m.fase, "warmup");
    assert.equal(m.serie, 2);
  });

  await t.test("intervalos: recupera al bajar del umbral absoluto", () => {
    const m = maquina(PROTOCOLO_INTERVALOS, { puertaRecuperacion: 132 });
    correr(m, 160, 11);
    assert.equal(m.fase, "recovery");

    // Fuera de la zona de trabajo, pero todavía sobre la puerta: sigue
    // descansando. Con el protocolo de zonas acá ya habría arrancado.
    correr(m, 145, 5, { enZona: false });
    assert.equal(m.fase, "recovery");

    correr(m, 130, 1, { enZona: false });
    assert.equal(m.fase, "warmup");
    assert.equal(m.serie, 2);
  });
});

test("lo que NO cambia entre protocolos", async (t) => {
  await t.test("la última serie entra a cooldown, no a recuperación", () => {
    for (const [nombre, proto, extra] of [
      ["zonas", PROTOCOLO_ZONAS, {}],
      ["intervalos", PROTOCOLO_INTERVALOS, { puertaRecuperacion: 132 }],
    ]) {
      const m = new MaquinaCardio({
        series: 1, duracionPushSec: 10, pisoVerde: 132, pisoTrabajo: 154,
        warmupMinSec: 0, protocolo: proto, ...extra,
      });
      correr(m, 160, 11);
      assert.equal(m.fase, "cooldown", `${nombre}: debe medir HRR con el pulso arriba`);
      assert.equal(m.hrrInicioBpm, 160, `${nombre}: el ancla es el fin del esfuerzo`);
    }
  });

  await t.test("el resumen de serie sale igual con los dos", () => {
    for (const [nombre, proto, extra] of [
      ["zonas", PROTOCOLO_ZONAS, {}],
      ["intervalos", PROTOCOLO_INTERVALOS, { puertaRecuperacion: 132 }],
    ]) {
      const m = maquina(proto, extra);
      // Un warmup de 3 s, y después 10 s de push a pulsos distintos para que
      // max y promedio no puedan salir iguales por casualidad.
      correr(m, 140, 3);
      let cerrada = null;
      for (const bpm of [160, 162, 164, 166, 168, 170, 168, 166, 164, 162, 160]) {
        m.registrarLectura(bpm);
        const paso = m.tick(bpm, { enZona: true });
        if (paso.serieCerrada) cerrada = paso.serieCerrada;
      }

      assert.ok(cerrada, `${nombre}: la serie tiene que cerrar`);
      assert.equal(cerrada.idx, 1, `${nombre}: índice`);
      assert.equal(cerrada.max_bpm, 170, `${nombre}: máximo`);
      assert.equal(cerrada.warmup_sec, 4, `${nombre}: la subida se cuenta aparte del push`);
      assert.equal(cerrada.target_duration_sec, 10, `${nombre}: objetivo`);
      assert.equal(cerrada.watts, null, `${nombre}: los vatios los pone la pantalla`);
      // El promedio sale de TODAS las lecturas del push, no de las de los ticks.
      assert.ok(cerrada.avg_bpm > 160 && cerrada.avg_bpm < 170, `${nombre}: promedio`);
    }
  });
});

test("sin sensor el calentamiento no acredita, con cualquier protocolo", () => {
  const m = maquina(PROTOCOLO_INTERVALOS, { puertaRecuperacion: 132 });
  m.warmupMinSec = 5; // exigimos subida
  correr(m, null, 10);
  assert.equal(m.warmupSec, 10, "el reloj de pared sí corre");
  assert.equal(m.warmupSobreVerdeSec, 0, "pero no se acredita nada");
  assert.equal(m.fase, "warmup");
});
