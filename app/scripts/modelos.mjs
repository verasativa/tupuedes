#!/usr/bin/env node
"use strict";

/**
 * Baja los `.task` de MediaPipe a `frontend/models/`.
 *
 * Antes estaban commiteados. Son 15 MB de binario que nadie puede reconstruir
 * desde este repo, y esa es exactamente la clase de archivo que F-Droid no deja
 * entrar: su buildserver compila desde fuente y un blob versionado no tiene
 * fuente. Bajarlos en el prebuild los convierte en lo que siempre fueron —una
 * dependencia, como cualquier cosa de npm o de Maven— y de paso saca del
 * historial de git tres archivos que crecen cada vez que se tocan.
 *
 * La verificación de sha256 no es decorativa: sin ella "dependencia externa"
 * significa que el APK cambia cuando a Google se le ocurra, en silencio. Con
 * ella, si el byte cambia el build se cae y alguien decide a mano si el modelo
 * nuevo entra. Eso es lo que hace que el build sea reproducible por terceros,
 * que es el requisito de fondo de F-Droid.
 *
 *   node scripts/modelos.mjs           baja lo que falte o esté mal
 *   node scripts/modelos.mjs --check   sólo verifica, no descarga (para CI)
 */

import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const DESTINO = join(RAIZ, "frontend", "models");
const LOCK = join(RAIZ, "models.lock.json");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Devuelve el hash del archivo, o null si no está. */
async function hashLocal(ruta) {
  if (!existsSync(ruta)) return null;
  return sha256(await readFile(ruta));
}

async function bajar(nombre, { url, sha256: esperado }) {
  const destino = join(DESTINO, nombre);

  if ((await hashLocal(destino)) === esperado) {
    console.log(`  ok      ${nombre}`);
    return true;
  }

  if (process.argv.includes("--check")) {
    console.error(`  FALTA   ${nombre}`);
    return false;
  }

  console.log(`  bajando ${nombre} …`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${nombre}: HTTP ${res.status} en ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());

  const obtenido = sha256(buf);
  if (obtenido !== esperado) {
    throw new Error(
      `${nombre}: sha256 no coincide.\n` +
        `  esperado ${esperado}\n` +
        `  obtenido ${obtenido}\n` +
        `  url      ${url}\n` +
        `Si el modelo de arriba cambió a propósito, actualiza models.lock.json ` +
        `y vuelve a medir antes de dar por buena la versión nueva.`
    );
  }

  // A un temporal y después rename: un Ctrl-C a la mitad no debe dejar un
  // .task truncado que el próximo run confunda con un modelo distinto.
  const parcial = `${destino}.part`;
  await writeFile(parcial, buf);
  await rename(parcial, destino);
  console.log(`  ok      ${nombre} (${(buf.length / 1e6).toFixed(1)} MB)`);
  return true;
}

const lock = JSON.parse(await readFile(LOCK, "utf8"));
await mkdir(DESTINO, { recursive: true });

let todo = true;
for (const [nombre, entrada] of Object.entries(lock.modelos)) {
  try {
    todo = (await bajar(nombre, entrada)) && todo;
  } catch (err) {
    await unlink(join(DESTINO, `${nombre}.part`)).catch(() => {});
    console.error(`  ERROR   ${err.message}`);
    todo = false;
  }
}

if (!todo) {
  console.error("\nModelos incompletos. Corre `npm run models`.");
  process.exit(1);
}
