# Banco nativo

Contraparte de `bench/bench.html`. Mide **una sola cosa**: cuánto cuesta un
cuadro de MediaPipe Pose con Tasks nativo en Android, con el mismo protocolo de
60 s que el banco web, para poder compararlo contra los 95 ms de `heavy` y los
51 de `full` del hallazgo 5 (`PLAN.md` §2).

No cuenta repeticiones y no corre `core/`. Medido sobre los cinco JSONL de
laboratorio, `core/` cuesta 85 µs por cuadro — menos del 1% del presupuesto de
inferencia. Meterlo acá sólo agregaría ruido a lo que se quiere medir.

## Por qué existe

Los 95 / 51 ms se midieron **en WebView vía Chrome**. Nadie midió lo mismo
nativo en el mismo teléfono, y sin ese número no se puede decidir si migrar a
Kotlin compra inferencia o sólo arregla el guardado (`PLAN.md` §12, el ANR).

## Qué se cuidó para que la comparación valga

- **Misma generación del runtime**: `tasks-vision` 1.0.0 en Android contra
  `@mediapipe/tasks-vision` ^1.0.1 en el web.
- **Misma estadística**, calcada de `bench.html` hasta en lo que uno no elegiría
  de cero: los fps se promedian sobre una ventana móvil de 30 antes de
  guardarse, y el percentil es índice truncado sin interpolar. Ver `Medicion.kt`.
- **Misma configuración**: cámara frontal, `RunningMode.VIDEO`, `numPoses = 1`,
  720p o 480p, delegate GPU o CPU.
- **Mismo overlay**: `bench.html` dibuja el esqueleto *durante* la medición, así
  que el costo de dibujar está dentro de sus fps. Acá también, y se puede apagar
  en los dos lados.
- **Misma huella de memoria**: `lite` y el modelo elegido viven los dos a la vez,
  igual que allá.
- **Release, no debug**: en debug las comprobaciones extra de ART falsean justo
  lo que se está midiendo.

Lo único que se agrega es la línea `conversión`: pasar el `ImageProxy` de
CameraX a `MPImage`. En el WebView ese paso no existe —el `<video>` va directo a
la GPU— así que sumarlo dentro de la inferencia inflaría el número nativo. Va
medido y reportado aparte. **La línea que se compara contra el hallazgo 5 es
`inferencia`.**

### La conversión no es un detalle contable

En el Pixel 6a la conversión da **~27–48 ms por cuadro**, del mismo orden que
la inferencia. Es el camino por bitmap: copiar el buffer RGBA son 3.7 MB y el
blit rotado otros 3.7 MB, ~250 MB/s de tráfico de memoria a 30 ms el cuadro.

La primera versión asignaba además los dos bitmaps en cada cuadro (~74 MB/s de
basura). Reusarlos bajó la mediana de ~45 a ~32 ms, bastante menos de lo que
esa cifra hacía esperar: **el costo no eran las asignaciones sino el acarreo**,
y por eso reusar buffers no lo va a arreglar del todo.

Se rota acá, y no con `ImageProcessingOptions.setRotationDegrees`, porque
delegándolo los landmarks vuelven en un espacio de coordenadas distinto del que
uno supone y el esqueleto sale girado 90°. Se prefirió la versión correcta y
cara, con el costo visible en su propia línea, antes que la barata y torcida.

Esto importa para la decisión, no sólo para el banco: si el camino nativo se
elige por rendimiento, **el acarreo de píxeles es lo primero que hay que
optimizar**, porque tal como está se come buena parte de lo que la inferencia
parece ganar. Y como el cuello no es la asignación sino la copia, el camino que
queda es no bajar los píxeles a CPU: alimentar a MediaPipe por textura, con
`MPImage` construido sobre el buffer de la GPU. Sin medir todavía.

Mientras tanto, la línea `inferencia` sigue siendo comparable contra el
hallazgo 5 —el reloj arranca después de la conversión— pero **el costo por
cuadro de una app nativa real es la suma de las dos**.

## Requisitos

- JDK 21. La `default` del equipo es la 26, que AGP 8.13 no soporta; queda
  fijada en `gradle.properties`.
- Android SDK con la plataforma 36.
- Los `.task` en `bench/models/` (los mismos que sirve `bench.html`, ver
  `README.md` de la raíz). No se copian: el `sourceSet` de assets apunta ahí.

## Correr

```bash
cd bench/android && ./gradlew :app:assembleRelease
```

```bash
adb install -r bench/android/app/build/outputs/apk/release/app-release.apk
```

En el teléfono: elegir modelo / delegate / resolución, **Arrancar cámara**,
ponerse en el encuadre de la serie, **Medir 60 s**. El resultado queda en
pantalla y seleccionable.

Y a logcat, para no depender de una foto de la pantalla:

```bash
adb logcat -c && adb logcat -s bench60
```

## Protocolo

Para que el número signifique lo mismo que el del hallazgo 5, medir **con el
cuerpo completo en cuadro**, no en reposo con el gate cerrado — es exactamente
el reparo que `PLAN.md` §12 le hace a los 51 ms de `full`.

La corrida mínima son seis mediciones: `lite`/`full`/`heavy` × `GPU`/`CPU`, a
720p. Anotar `inferencia` mediana de cada una junto al número web equivalente.
