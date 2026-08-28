"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

/**
 * El puente `cardio-core.js` no puede quedarse corto.
 *
 * Existe porque app.js es un script clásico y no puede importar: el puente
 * traduce los módulos de `core/cardio/` a globales. Y tiene un punto ciego
 * estructural — el arnés de los tests inyecta esos globales directo en el
 * contexto, así que un símbolo que app.js usa pero el puente NO exporta pasa
 * todos los tests y revienta sólo en el navegador.
 *
 * Pasó exactamente eso con `PROTOCOLO_FIJO`. Esto es la red.
 */

const FRONT = new URL("../app/frontend/", import.meta.url);
const leer = (n) => fs.readFileSync(new URL(n, FRONT), "utf8");

test("el puente exporta todo lo que la app usa de core/cardio", () => {
  const puente = leer("cardio-core.js");
  const consumidores = ["app.js", "hiit.js"].map(leer).join("\n");

  const expuestos = new Set(
    [...puente.matchAll(/window\.(\w+)\s*=/g)].map((m) => m[1])
  );

  // Los símbolos de core/ tienen forma reconocible: clases en MayúsculaCamel y
  // protocolos en MAYÚSCULA. Buscamos los que la app nombra sin declarar.
  const candidatos = new Set(
    [...consumidores.matchAll(/\b(PROTOCOLO_[A-Z_]+|MaquinaCardio|Zonas|Tendencia)\b/g)].map((m) => m[1])
  );

  const faltantes = [...candidatos].filter((n) => !expuestos.has(n));
  assert.deepEqual(
    faltantes,
    [],
    `la app usa esto pero el puente no lo expone: ${faltantes.join(", ")}`
  );
});

test("el puente no exporta cosas que no existen en core/", async () => {
  const puente = leer("cardio-core.js");
  const importados = [...puente.matchAll(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)"/g)];
  assert.ok(importados.length > 0, "el puente debería importar algo");

  // Se comprueba contra la FUENTE en la raíz, no contra la copia de build bajo
  // app/frontend/core/: esa la genera `npm run core` y puede estar vieja o no
  // estar, que es justo cuando conviene que el test siga sirviendo.
  const RAIZ = new URL("../", import.meta.url);
  for (const [, nombres, ruta] of importados) {
    const modulo = await import(new URL(ruta.replace(/^\.\/core\//, "core/"), RAIZ).href);
    for (const nombre of nombres.split(",").map((n) => n.trim()).filter(Boolean)) {
      assert.ok(nombre in modulo, `${ruta} no exporta ${nombre}`);
    }
  }
});
