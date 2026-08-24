# Tests

```bash
npm test
```

Cero dependencias: `node --test`, que Node 25 ya trae (el `.mise.toml` de la raíz
lo fija). No hay build step, igual que el frontend.

## Qué hay acá

**`golden.test.js`** — reproduce las sesiones reales de `data/sesiones/cardio-*/`
contra la app y exige que salga lo mismo. Estas sesiones traen anotada en cada
lectura la fase que la máquina decidió:

```json
{"t_ms": 812000, "bpm": 158, "phase": "push", "series_idx": 2}
```

así que el golden viene dentro del dato y no hay archivo de referencia que
mantener a mano. Al 2026-08-24 son tres sesiones, 7645 lecturas, y calzan las
tres al 100%.

**`bordes.test.js`** — lo que el dato real no cubre. En esas 7645 lecturas el
sensor no se cayó ni una vez, nadie pausó, y ninguna serie registró vatios: todo
ese comportamiento no tenía respaldo. Cada test acá fija una decisión de diseño
que está argumentada en un comentario de `app.js`.

## El arnés (`ayuda/`)

`app.js` todavía es un módulo de 1893 líneas que escribe al DOM en línea, así que
no se puede probar sin navegador. En vez de refactorizar primero y probar
después —que es el orden que rompe cosas en silencio— acá se falsea el entorno y
se carga la app **sin modificar una línea** de `app/frontend/`.

Se falsean exactamente tres cosas, y las tres son frontera con el mundo:

| | por qué |
|---|---|
| `reloj.js` | para no esperar 42 minutos por sesión |
| `dom.js` | porque no hay navegador |
| `Platform` (en `contexto.js`) | es la banda cardíaca y la pantalla del teléfono |

Todo lo demás —`nav.js`, `hr.js`, `storage.js`, `profile.js`, `app.js`— corre de
verdad, en el mismo orden que `index.html`.

**Esto es andamio y se borra.** Cuando la lógica de fases viva en `core/` y se
pueda probar sola, `dom.js` y `contexto.js` sobran. Lo que tiene que sobrevivir
al refactor son los asserts, no la forma de llegar a ellos.

## Traer sesiones del teléfono

`data/sesiones/` está en `.gitignore`: son biométricos de quien entrena y no
entran al repo. Sin datos, `golden.test.js` se salta en vez de fallar — y avisa.

Con el teléfono conectado por USB y depuración activada:

```bash
PKG=com.verasativa.tupuedes; for d in $(adb shell "run-as $PKG ls files/tupuedes" | tr -d '\r' | grep '^cardio-'); do mkdir -p "data/sesiones/$d"; for f in cardio.json resumen.json; do adb exec-out "run-as $PKG cat files/tupuedes/$d/$f" > "data/sesiones/$d/$f"; done; done
```

`run-as` alcanza porque el APK es de depuración; no hace falta root.
