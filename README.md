# Tú puedes

Conteo, cronometraje y evaluación de forma en ejercicios de fuerza, por visión
por computador. El objetivo es que corra entero en el teléfono: sin nube, sin
cuentas de usuario y sin que el video salga del dispositivo.

Ejercicios en alcance: **plancha** (cronómetro), **sentadilla** (conteo + forma)
y **hip thrust** (conteo + forma, hoy bloqueado — ver `PLAN.md` §8.1).

Fuera de alcance para siempre: cualquier cosa que suene a diagnóstico,
rehabilitación o consejo médico.

## Estado

Esto **todavía no es una app**. Lo que hay en el repo es:

- `core/` — señales y máquinas de estado, en JavaScript con tipos en JSDoc.
  Una sola implementación, pensada para correr igual en Node y en un WebView.
- `lab/` + `tools/` — laboratorio offline: extracción de landmarks sobre video
  grabado, evaluación y render anotado. Es donde se decide si un umbral sirve.
- `bench/bench.html` — prototipo de UI, servible al teléfono para probar la
  captura en vivo.

No hay proyecto Android todavía. `PLAN.md` es el documento de trabajo y explica
en detalle qué se midió, qué se descartó y por qué.

## Requisitos

- **Node 23.6+** — corre los `.ts` de `tools/` directamente, sin build step.
- **Python 3.11+** con `mediapipe` y `opencv-python`.
- **ffmpeg**, para normalizar y anotar video.

```bash
npm install
pip install mediapipe opencv-python
```

## Modelos

Los `.task` de MediaPipe no se versionan. Hay que bajar los tres de la
[página oficial de Pose Landmarker][mp] y dejarlos en `models/`:

```
models/pose_landmarker_lite.task
models/pose_landmarker_full.task
models/pose_landmarker_heavy.task
```

Dos niveles a propósito: en vivo el que alcance en el teléfono, offline `heavy`.
El laboratorio no tiene presupuesto de latencia; el teléfono sí.

[mp]: https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker

## El pipeline del laboratorio

```
video crudo → normalizado → landmarks → señales → máquina → eventos → video anotado
```

Poné tus videos en `data/raw/` y corré:

```bash
python3 lab/normalize.py          # data/raw/       -> data/normalized/
python3 lab/extract.py            # data/normalized -> data/landmarks/
node tools/run.ts                 # data/landmarks  -> data/states/
python3 lab/render.py             # video anotado en data/annotated/
```

`tools/` tiene además las sondas de diagnóstico, que responden una pregunta cada
una: `diag.ts` (por qué se cierra el gate de visibilidad), `noise.ts` (cuánto del
ruido es el modelo y cuánto el encuadre), `fpstest.ts` (cuántos fps necesita el
conteo), `gateflicker.ts` (parpadeo del gate), `gestos.ts` (falsos positivos del
gesto de inicio) y `sesion.ts` (por qué una serie contó lo que contó).

## El prototipo en el teléfono

`bench/vendor/` y `bench/models/` están ignorados; se llenan desde lo que ya
bajaste:

```bash
mkdir -p bench/vendor bench/models
cp -r node_modules/@mediapipe/tasks-vision/vision_bundle.mjs node_modules/@mediapipe/tasks-vision/wasm bench/vendor/
cp models/*.task bench/models/
```

Con el cable puesto, que es lo más simple porque `adb reverse` hace que el
teléfono vea la página como `localhost` y eso ya es contexto seguro para
`getUserMedia`:

```bash
python3 bench/serve.py --http
adb reverse tcp:8099 tcp:8099
```

Sin cable, `python3 bench/serve.py` genera un certificado autofirmado y sirve por
HTTPS en la LAN. El teléfono va a advertir una vez.

## Protocolo de grabación

Lo que más determina la calidad del dato no es el modelo, es el encuadre. Entre
un video bien encuadrado y uno mal encuadrado hay un factor de casi 20 en datos
aprovechables.

- Trípode a ~1.5 m, persona a ~3–3.5 m.
- Cuerpo completo con margen **en el fondo del movimiento**, que es cuando más
  espacio ocupás.
- Sentadilla: perfil para profundidad y torso, frontal para valgo.
- Hip thrust de perfil, lejos, con rodilla y hombro en cuadro.
- Plancha de perfil, horizontal.
- Empezar y terminar cada serie fuera de posición.

## Datos y privacidad

**No hay datos de nadie en este repo, y no los va a haber.**

Las sesiones grabadas contienen video de quien entrena y landmarks de pose. Los
landmarks son datos biométricos: reconstruyen la silueta y la marcha de una
persona, así que se tratan igual que el video. `data/sesiones/`, `data/raw/` y
todos los derivados están en `.gitignore`, y el historial de git fue purgado de
lo que había entrado antes.

Si contribuís, no adjuntes grabaciones. Para reportar un problema de conteo
alcanza con la salida de `tools/sesion.ts`, que son números agregados.

## Licencia

GPL-3.0-only. Ver [LICENSE](LICENSE).
