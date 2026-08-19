# Tú puedes — análisis y plan

> Actualizado 2026-08-18, después de procesar los 5 videos existentes y medir en
> el Pixel 6a. Reemplaza la versión inicial: varias cosas de aquella quedaron
> desmentidas por los datos y están corregidas aquí.

## 0. Qué es esto ahora

Una sola app, **Tú puedes**, con módulos:

- **cardio** — banda cardíaca por BLE. Existe y funciona (`~/Repositories/cardio`).
- **reps** — visión por computador: conteo, cronometraje y forma. Lo que se está
  construyendo.
- **trails** — futuro, salidas en bicicleta.

`~/Repositories/tupuedes-app` es el laboratorio offline: extracción, evaluación y
render anotado sobre video grabado. No es la app.

`~/Repositories/tupuedesapp.old` es archivo histórico. No se migra código desde
ahí salvo como referencia (§10).

## 1. Alcance

Dentro: **plancha** (cronómetro), **sentadilla** (conteo + forma), **hip thrust**
(conteo + forma).

Fuera por ahora: suitcase carry, cuentas de usuario, multi-persona, nube. Y fuera
para siempre: cualquier cosa que suene a diagnóstico, rehabilitación o consejo
médico.

## 2. Lo que dijeron los datos

Cinco videos propios, 26 min, 1080p a 30 fps, Pixel. Procesados con MediaPipe
Tasks PoseLandmarker.

| | ejercicio | encuadre | gate útil\* |
|---|---|---|---|
| v1 | sentadilla con barra | cuerpo cortado | 49% |
| v2 | hip thrust | pies fuera, pad sobre la cadera | 93% |
| v3 | sentadilla con kettlebell, frontal | completo | 93% |
| v4 | plancha, perfil | completo | 86% |
| v5 | sentadilla con barra, muy cerca | caderas fuera 37% del tiempo | **5%** |

\* de los frames con persona detectada, en cuántos se ve lo que el ejercicio
necesita medir.

**Hallazgo 1 — el encuadre manda.** No es una degradación gradual: entre v3 y v5
hay un factor de casi 20 en datos aprovechables. Y el ruido de landmarks sigue al
encuadre, no al modelo: v3 con el modelo intermedio tiene menos ruido de rodilla
(1.00°) que v5 con el modelo grande (1.35°).

**Hallazgo 2 — no es el trípode, es que quepas entera.** Lo que importa es
distancia y cuerpo completo *en el fondo del movimiento*, que es cuando más
espacio ocupas. Cualquier superficie a ~3 m sirve. Cámara a altura de cadera o
pecho: el trípode a 1.5 m con la persona a 3.5 m da un picado de ~10°, que es
despreciable. Subir mucho más sí escorza la vertical, que es justo lo que miden
la profundidad y `hipNorm`.

**Hallazgo 3 — encuadre bueno no alcanza.** v2 tiene 93% de gate y aun así el
conteo falla: el pad de la barra tapa el landmark de cadera. Es un problema de
señal, no de cámara (§8).

**Hallazgo 4 — los fps no son el cuello de botella.** Diezmando los landmarks de
30 fps hacia abajo, la plancha da 187/186/187/187/186/186 s a 30/15/10/6/5/3 fps.
Una repetición dura 2.2–2.7 s: a 10 fps son 25 muestras para una señal que oscila
bajo 0.5 Hz. Sobra.

**Hallazgo 5 — en el Pixel 6a, heavy corre a 10.2 fps / 95 ms** (GPU, 720p, en
WebView vía Chrome). Carga en 1.8 s. Combinado con el hallazgo 4: heavy es
perfectamente usable para contar. Lo que cuesta no es la frecuencia sino el ciclo
de trabajo — 95 ms cada 98 ms es 95% de GPU sostenido.

## 3. La máquina rectora, y por qué resuelve tres cosas

Un gesto sostenido 1.5 s abre la serie (**brazos arriba**) y otro la cierra
(**brazos cruzados sobre el pecho**). Se eligieron así por ser máximamente
distintos entre sí y no aparecer en ningún ejercicio del alcance.

Ese único mecanismo resuelve tres problemas independientes:

1. **Almacenamiento.** Grabando sólo durante las series, una sesión de 90 min deja
   ~12 min de video en vez de 13 GB. Y de paso captura mucha menos gente alrededor.
2. **Energía.** Heavy sólo corre dentro de la serie; en reposo basta `lite` a 5 fps
   para detectar el gesto. El 95% de GPU pasa a ser 12 minutos, no 90.
3. **Calibración.** Es lo que hace que "reposo" signifique algo (§4).

Para los 5 videos ya grabados no hay gesto, así que ahí la segmentación tiene que
ser automática por actividad. Conviene tener las dos: la automática es el fallback
cuando el gesto no se detecta.

**La guiñada no se puede** con PoseLandmarker: los ojos son 6 puntos sin párpado.
Requeriría FaceLandmarker, y a 3 m la cara no da. Sí sirve de cerca, al encuadrar.

## 4. Dos bugs encontrados, y lo que enseñan

**El gate de visibilidad no tenía histéresis.** Era el único umbral de la máquina
sin ella. Con el modelo `heavy` —que reparte mejor los valores de confianza en vez
de saturarlos cerca de 0 y 1— el 20% de los frames cae cerca del umbral: el gate
parpadeaba 146 veces contra 40, y cada parpadeo abortaba la repetición en curso.
Arreglado con Schmitt (abre en 0.60, cierra en 0.45) más un periodo de gracia de
600 ms: perder un tobillo por tres cuadros ya no cancela la sentadilla. v1 pasó de
1 a 6 repeticiones.

**La calibración por percentiles sobre el video completo está mal planteada.**
Toma como "reposo" la postura de pie caminando entre series, que es más erguida
que la que tienes entre repetición y repetición. Con heavy el reposo se fue a
0.997 y el esfuerzo nunca bajaba del umbral de salida. Hay una versión causal por
ventana móvil de 30 s en `core/calib.ts`, pero **la solución correcta es calibrar
dentro de la serie**, que es lo que habilita §3.

Lección transversal: cambiar de modelo cambió los resultados de formas que
parecían aleatorias hasta desarmar la causa. Sin etiquetas no hay manera de
distinguir un arreglo de un empeoramiento.

## 5. El estado real, dicho sin adornos

**No hay ground truth.** Los conteos que produce el pipeline hoy (19, 14, 8
repeticiones para el mismo video según la configuración) no se pueden ordenar de
mejor a peor porque no existe con qué medirlos. Todo ajuste de umbrales a partir
de aquí es irrefutable hasta que se etiquete.

Por eso el orden es: **etiquetar primero, afinar después.** v3 y v4 son los
candidatos, por ser los limpios.

## 6. Arquitectura

```
video / cámara  →  landmarks  →  señales  →  máquina de estados  →  eventos
```

- **Extracción**: Python en el lab, MediaPipe Tasks en el teléfono. Única parte
  implementada dos veces, y la única sin lógica de negocio.
- **Señales + máquinas**: una sola implementación en `core/`, compartida entre el
  lab (Node) y la app (WebView).
- **Frontera**: JSONL de landmarks.

**Pendiente conocido — `core/` tiene que pasar de TypeScript a JavaScript con
tipos en JSDoc.** El navegador no ejecuta TS y `cardio` está construido sin build
step, que es parte de lo que lo hace agradable. En JS+JSDoc corre tal cual en las
dos partes, con `tsc --checkJs` si se quiere chequeo. Mientras eso no ocurra hay
lógica duplicada en `bench/bench.html`, marcada como prototipo.

Dos niveles de modelo, a propósito: **en vivo el que alcance, offline `heavy`**.
El lab no tiene presupuesto de latencia y corre en una 5090; el teléfono sí. El
video se reanaliza después con heavy para las métricas serias.

## 7. La UI de reps

Restricción que manda sobre todo: **el teléfono está a 3 metros**. A esa distancia
no se leen etiquetas, sólo números muy grandes, colores y movimiento. Todo lo que
tenga matiz va por audio.

- Cámara a pantalla completa, espejada. **Frontal obligatoria**: la pantalla tiene
  que mirarte.
- **El marco es un solo canal de estado**: gris en reposo, verde en serie, rojo
  parpadeante ante un problema. El rojo nunca significa "entrenando".
- **Contador enorme arriba** (~26% del alto). Arriba porque tu cuerpo ocupa la
  franja central; sólo tapa tu cabeza, que no necesitas ver.
- **Durante la serie no hay ningún control tocable.** No alcanzas el teléfono.
  Engranaje y selector de ejercicio existen sólo en reposo.
- **Las alertas son formas, no frases**: una flecha grande de *atrás* en vez de
  "te falta cuerpo". El detalle va por audio.
- **Pulso del marco + beep en cada repetición**, para confirmar sin mirar.
- **Orientación según ejercicio**: vertical para sentadilla y hip thrust,
  horizontal para plancha.
- Entre series se muestra el resumen de la anterior, con el mismo tamaño.
- Paleta y patrones heredados de `cardio` (`--bg #0e0f12`, `--green #34c759`,
  `--red #ff3b30`, `--accent #4da3ff`, animación `blink`, safe areas).

Prototipo vivo en `bench/bench.html`, servible al teléfono con
`python3 bench/serve.py --http` + `adb reverse tcp:8099 tcp:8099`.

## 8. Riesgos

1. **Oclusión de cadera en hip thrust** — confirmada en v2. Mitigaciones en orden:
   derivar la cadera de la línea torso-rodilla; marcar el extremo de la barra
   (hay código ArUco en el repo viejo, `js-aruco2` en el navegador); contar por
   ángulo de rodilla y altura de hombro.
2. **Ausencia de ground truth** — es el riesgo activo hoy (§5).
3. **Personas de fondo** — el lab corre con `num_poses=1` y MediaPipe puede
   cambiar de sujeto sin avisar. Se arregla pidiendo varias poses y fijando el
   sujeto por área y continuidad. Pendiente.
4. **Térmica en sesión larga** — medido a 60 s, no a 90 min. La primera grabación
   real en el gym es la prueba.
5. **Sobre-prometer en forma** — pocas señales robustas con supuestos declarados
   de posición de cámara, no un juicio general.

## 9. Orden de trabajo

1. **Visor con etiquetado** — video + esqueleto + señales + línea de estados,
   scrubbable, con marcado manual de series y repeticiones que exporta
   `labels.json`. Es lo que desbloquea todo lo demás.
2. **Métrica de error** sobre v3 y v4 etiquetados. Recién aquí se pueden tocar
   umbrales con sentido.
3. **`core/` a JS+JSDoc**, eliminando la duplicación del prototipo.
4. **Módulo `reps` dentro de la app**, con la pantalla inicial de tres módulos.
5. **Sesión de grabación con protocolo** (§11) — se puede adelantar en cualquier
   momento, no depende de lo anterior.
6. **Plancha end-to-end**, que es la más simple y valida el circuito completo.
7. **Sentadilla**, luego **hip thrust**.
8. Chequeos de forma, de a uno, cada uno con su evaluación.

## 10. Qué se rescata de `tupuedesapp.old`

Se rescata como referencia: el cálculo de ángulos y distancias de
`pipeline/analyse_pose.py`, el `FullBodyPoseEmbedder`, y el enfoque de ArUco.

Se jubila: `models/squat.onnx` y sus notebooks (3 videos de YouTube etiquetados
por rangos de índice, sin barra, un ángulo), el pipeline de `cvutils`, la UI de
pygame, el `LabelToCounter` con umbrales en frames, y `mp.solutions.pose`.

## 11. Protocolo de grabación

- Trípode a ~1.5 m, persona a ~3–3.5 m.
- Cuerpo completo con margen **en el fondo del movimiento**.
- Sentadilla en las dos vistas, series separadas: perfil para profundidad y
  torso, frontal para valgo. Son dos mediciones distintas y ninguna vista sirve
  para las dos.
- Hip thrust de perfil, lejos, con rodilla y hombro dentro del cuadro.
- Plancha de perfil, horizontal.
- Brazos arriba 1.5 s al empezar la serie, brazos cruzados al terminar.
- Empezar y terminar cada serie fuera de posición.
- Fondo despejado de otras personas si se puede.

## 12. Notas y pendientes (no resueltos, anotados para no perderlos)

### Alerta de batería proyectada

Vamos a gastar mucho recurso: cámara encendida, inferencia durante las series y
grabación de video. Antes de que el usuario se quede a medias hay que **avisarle
cuando proyectemos que la batería no alcanza para terminar el entrenamiento**.

Requiere medir consumo real durante la grabación para poder proyectar:

- muestrear nivel de batería al inicio y periódicamente durante la sesión
- estimar la tasa de descarga separando reposo (modelo liviano a 5 fps) de serie
  (modelo pesado + grabación), que consumen muy distinto
- proyectar contra la duración planificada del entrenamiento
- avisar temprano y con una acción concreta: bajar de modelo, apagar la grabación
  de video, o reducir fps

El aviso sirve sólo si llega con tiempo de hacer algo, no cuando ya quedan 5%.

### Registro de sesión — qué hay que guardar

Hoy el prototipo **no guarda nada**. Lo que tiene que persistir, todo con el mismo
reloj monótono más un offset a hora de pared para poder alinearlo después:

| dato | formato | nota |
|---|---|---|
| video | mp4, **sólo a los fps de inferencia** | ~10 fps, no 30 |
| landmarks | JSONL, un frame por línea | el mismo formato del lab (§6) |
| pulsaciones | serie temporal | del módulo cardio, misma sesión |
| repeticiones y eventos | JSON | inicio/fin de serie, reps, alertas de encuadre |

Grabar a fps de inferencia y sólo durante las series es lo que hace viable el
tamaño: 720p a 10 fps son del orden de 150–200 MB por sesión, contra los ~13 GB
de grabar 90 minutos a 30 fps.

Dos caminos para bajar los fps de grabación, por decidir midiendo: restringir
`frameRate` en el track de `getUserMedia` (afecta también al preview), o
`canvas.captureStream(10)` (obliga a dibujar el frame de video en el canvas, que
hoy no se hace porque el overlay es transparente).

### Estilo de iconos

El tacómetro actual (`mipmap-*/ic_launcher_foreground.png`) es un icono
renderizado con volumen: bisel cromado, esfera oscura, arco de color, aguja.
Los iconos de línea plana que dibujé están en otro registro y no combinan.

Nota de implementación: el launcher **no** usa vector drawables. `ic_launcher.xml`
es sólo el envoltorio `adaptive-icon`; el dibujo son PNG por densidad en
`mipmap-hdpi` … `mipmap-xxxhdpi`, sobre fondo sólido `#0E0F12`.
