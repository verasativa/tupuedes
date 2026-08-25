#!/usr/bin/env node
"use strict";

/**
 * Versionado: un canal de producto que eliges tú, y un número de release que
 * se calcula solo.
 *
 * `version.json` es la fuente única. De sus cuatro campos **sólo `canal` se
 * edita a mano** — hoy "Alpha", mañana "Beta" o "" cuando esto sea estable.
 * Los otros tres los escribe este script y nadie más.
 *
 * El número es `año.mes.incremental`, como Home Assistant: 2026.8.0 es la
 * primera release de agosto del 2026, 2026.8.1 la segunda, y en septiembre el
 * contador vuelve a 0. Dice cuándo se publicó algo, que es lo que de verdad
 * quieres saber de una app que todavía se mueve rápido, y evita la discusión
 * de si un cambio "merece" subir el minor.
 *
 * `versionCode` —el entero monótono que Android exige para saber qué es más
 * nuevo— sale de ahí sin ambigüedad: AAAAMMNN. 2026.8.0 es 20260800. Cabe en
 * un int con signo hasta el año 2147, sube siempre, y se lee de un vistazo.
 *
 * `versionName` es lo que muestran las tiendas, y le cuelga el canal:
 * "2026.8.0-alpha". Con `canal` vacío queda "2026.8.0" pelado.
 *
 * De version.json salen dos derivados, y ninguno se edita a mano:
 *
 *   frontend/version.js   lo que lee la app (splash y Acerca de)
 *   build.gradle          lo lee él mismo, así que no hay nada que escribir
 *
 *   node scripts/version.mjs           regenera los derivados
 *   node scripts/version.mjs --check   falla si están desfasados (CI)
 *   node scripts/version.mjs bump      calcula la release siguiente
 */

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const FUENTE = join(RAIZ, "version.json");
const DERIVADO = join(RAIZ, "frontend", "version.js");

/** "2026.8.0" -> {anio: 2026, mes: 8, n: 0} */
function partir(version) {
  const m = /^(\d{4})\.(\d{1,2})\.(\d+)$/.exec(version);
  if (!m) throw new Error(`version "${version}" no es año.mes.incremental`);
  return { anio: Number(m[1]), mes: Number(m[2]), n: Number(m[3]) };
}

/** Los campos que se calculan. `canal` no está acá: ése es tuyo. */
function derivar(canal, version) {
  const { anio, mes, n } = partir(version);
  if (n > 99) {
    throw new Error(
      `${version}: el incremental pasó de 99 y el versionCode dejaría de ser ` +
        `monótono. Cien releases en un mes es señal de otro problema.`
    );
  }
  const sufijo = canal ? `-${canal.toLowerCase()}` : "";
  return {
    version,
    versionName: `${version}${sufijo}`,
    versionCode: anio * 10000 + mes * 100 + n,
  };
}

/** Primera del mes, o la siguiente del mes en curso. */
function siguiente(version, hoy = new Date()) {
  const anio = hoy.getFullYear();
  const mes = hoy.getMonth() + 1;
  const actual = partir(version);
  const mismoMes = actual.anio === anio && actual.mes === mes;
  return `${anio}.${mes}.${mismoMes ? actual.n + 1 : 0}`;
}

function versionJs(v) {
  const etiqueta = v.canal ? `${v.canal} · ${v.version}` : v.version;
  return `"use strict";

/* Generado por scripts/version.mjs desde version.json. No editar a mano.
 *
 * Se versiona, igual que vendor/, porque el Dockerfile hace COPY frontend/ y
 * el deploy web no corre npm. */
window.Version = Object.freeze({
  canal: ${JSON.stringify(v.canal)},
  version: ${JSON.stringify(v.version)},
  versionName: ${JSON.stringify(v.versionName)},
  versionCode: ${v.versionCode},
  /** Lo que se muestra en pantalla. */
  etiqueta: ${JSON.stringify(etiqueta)},
});
`;
}

const args = process.argv.slice(2);
const check = args.includes("--check");
const bump = args.includes("bump");

const fuente = JSON.parse(await readFile(FUENTE, "utf8"));
const canal = fuente.canal ?? "";
const version = bump ? siguiente(fuente.version) : fuente.version;
const nueva = { canal, ...derivar(canal, version) };

const jsonSalida = `${JSON.stringify(nueva, null, 2)}\n`;
const jsSalida = versionJs(nueva);

if (check) {
  const desfases = [];
  if ((await readFile(FUENTE, "utf8")) !== jsonSalida) desfases.push("version.json");
  if ((await readFile(DERIVADO, "utf8").catch(() => "")) !== jsSalida) {
    desfases.push("frontend/version.js");
  }
  if (desfases.length) {
    console.error(`Desfasado: ${desfases.join(", ")}. Corre \`npm run version\`.`);
    process.exit(1);
  }
  console.log(`ok ${nueva.versionName} (${nueva.versionCode})`);
} else {
  await writeFile(FUENTE, jsonSalida);
  await writeFile(DERIVADO, jsSalida);
  console.log(`${nueva.versionName} (${nueva.versionCode})`);
  if (bump) console.log(`tag: v${nueva.version}`);
}
