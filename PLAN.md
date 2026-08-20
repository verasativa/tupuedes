# Tú puedes — análisis y plan

> Actualizado 2026-08-19, después de la primera sesión real grabada en el
> gimnasio (§2.1). Como la vez anterior, varias cosas quedaron desmentidas por
> los datos y están corregidas aquí en vez de acumuladas aparte.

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

### 2.1 La primera sesión en el gimnasio (2026-08-19)

37 minutos, 5 sesiones, 10 series grabadas por la app: 3 de sentadilla en
multipower (7 repeticiones cada una), 4 de hip thrust, un suitcase carry de
220 s y un bloque de 6 planchas. Con banda cardíaca y el teléfono enchufado.

**Hallazgo 6 — `hipNorm` estaba mal normalizada, y por eso el conteo daba cero.**
El denominador era el largo de pierna medido cuadro a cuadro. Al flexionarse,
muslo y pantorrilla se escorzan y la pierna proyectada se acorta un 44%; estando
en el divisor, cancelaba el movimiento que se quería medir. 56% de recorrido real
quedaba en 9% de señal. Las tres series contaron **0 de 21**. Con la pierna
estirada como referencia: **20 de 21**.

**Hallazgo 7 — la calibración no servía para nada.** Corregido el denominador,
`hipNorm` vale 1.0 de pie por construcción. Medido sobre cuatro series de dos
personas, el cero real varía entre 0.966 y 0.989 — 8% del recorrido objetivo. Un
cero constante cuenta igual o mejor que la ventana móvil, y de paso elimina el
estado que la frontera JSONL no transportaba (§4).

**Hallazgo 8 — en el hip thrust, MediaPipe toma el rack como si fuera la pierna.**
Visible en el video anotado: la cadena cadera-rodilla-tobillo baja hasta el
travesaño del rack, a metros de los pies reales. No es ruido de estimación, son
saltos entre la pierna y el fierro. El ángulo de cadera se calcula sobre una
rodilla que está en una estructura metálica, y por eso la señal no tiene forma
periódica alguna. Es un problema de **encuadre y fondo**, distinto del pad sobre
la cadera que ya estaba anotado como riesgo 1.

**Hallazgo 9 — los fps no importan ni para contar ni para cronometrar.**
Diezmando las series reales, el conteo de sentadilla es idéntico de 10 fps a 2.
Confirma el hallazgo 4 sobre datos de gimnasio y no de laboratorio.

**Hallazgo 10 — `full` cuesta la mitad que `heavy` en el Pixel 6a**: 51 ms de
mediana contra 95, 18.5 fps contra 10.2, sin degradación en 60 s. Queda sin
validar si cuenta igual de bien (§12).

**Lo que sí funcionó sin tocar nada:** la plancha, con el esqueleto siguiendo el
cuerpo limpiamente y 6 de 6 sostenidos detectados; el carry, con visibilidad
0.97; y la térmica, sin degradación de fps en 37 minutos — aunque el teléfono
estuvo enchufado todo el rato, así que del consumo real no se aprendió nada.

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
0.997 y el esfuerzo nunca bajaba del umbral de salida. Se reemplazó por una
ventana móvil causal de 30 s en `core/calib.js`.

**Y después resultó que la sentadilla no necesitaba calibración en absoluto.**
La ventana móvil tapaba el síntoma de un problema anterior: la señal estaba mal
normalizada (hallazgo 6). Corregido eso, el cero es una constante conocida y el
calibrador se eliminó de la sentadilla.

Eso además cerró un agujero de arquitectura: la app llegaba a la serie con el
calibrador precalentado desde los cuadros de reposo, y esos cuadros **no se
graban**. El laboratorio, leyendo el mismo JSONL, arrancaba de otro estado y
contaba distinto — 7, 5, 6 en la app contra 4, 4, 4 en el laboratorio, sobre los
mismos landmarks. Sin calibrador, el JSONL contiene todo lo que determina el
conteo y las dos partes coinciden por construcción. El hip thrust todavía usa
calibrador y arrastra ese problema, pero está bloqueado por otra razón (§8.1).

Lección transversal: cambiar de modelo cambió los resultados de formas que
parecían aleatorias hasta desarmar la causa. Sin etiquetas no hay manera de
distinguir un arreglo de un empeoramiento.

## 5. El estado real, dicho sin adornos

**No hay ground truth.** Los conteos que produce el pipeline hoy (19, 14, 8
repeticiones para el mismo video según la configuración) no se pueden ordenar de
mejor a peor porque no existe con qué medirlos. Todo ajuste de umbrales a partir
de aquí es irrefutable hasta que se etiquete.

Por eso el orden era: **etiquetar primero, afinar después.**

*Actualizado tras la sesión del gimnasio:* ya hay ground truth a nivel de serie
—sabes que hiciste 7, 7 y 7— y eso bastó para ordenar los cambios de mejor a
peor sin etiquetar un solo cuadro: 0 de 21 contra 20 de 21 no es una diferencia
discutible. Sigue faltando el etiquetado cuadro a cuadro, pero para **forma**,
no para conteo. La lección se mantiene invertida: contar bien resultó ser un
problema de tener la señal bien definida, no de tener más etiquetas.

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
- **Señal de logro al alcanzar el óptimo** — una forma grande, distinta del pulso
  de repetición, más un tono propio. Se dispara **al cruzar el umbral**, no al
  cerrar la repetición: si te quedas en el fondo y no vuelves a subir, el aviso
  tiene que haber llegado igual. `core/` ya emite el evento; falta la UI.
- **Barra de convergencia al abrir la serie.** Entre el gesto y el "listo" hay
  que acomodarse, y además el detector tarda unos segundos en dar visibilidad
  confiable. La barra muestra esa estabilidad en vivo y baja si te mueves, así
  que la espera es algo que controlas en vez de una cuenta regresiva opaca. Con
  un tope, tras el cual el marco se pone rojo en vez de arrancar a ciegas.
- **Orientación según ejercicio**: vertical para sentadilla y hip thrust,
  horizontal para plancha.
- Entre series se muestra el resumen de la anterior, con el mismo tamaño.
- Paleta y patrones heredados de `cardio` (`--bg #0e0f12`, `--green #34c759`,
  `--red #ff3b30`, `--accent #4da3ff`, animación `blink`, safe areas).

Prototipo vivo en `bench/bench.html`, servible al teléfono con
`python3 bench/serve.py --http` + `adb reverse tcp:8099 tcp:8099`.

## 8. Riesgos

### 8.1 El hip thrust está bloqueado

Son dos problemas superpuestos, y el segundo es el que manda:

1. El pad de la barra tapa el landmark de cadera (confirmado en v2).
2. **MediaPipe confunde la estructura del rack con la pierna** (hallazgo 8). La
   señal no está ruidosa, está midiendo otro objeto.

Mientras el punto 2 siga, ajustar umbrales o calibración sobre esa señal es
trabajo perdido, y por eso el hip thrust no tiene números de activación y óptimo
en §13. Lo barato primero: reencuadrar para que el rack no quede de fondo, o
acercar la cámara para ocupar más cuadro. Recién si eso no basta van las
mitigaciones de señal de abajo.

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

Hecho: `core/` en JS+JSDoc, módulo `reps` en la app, primera sesión real
grabada, y el conteo de sentadilla funcionando (§2.1). El visor con etiquetado
sigue pendiente, pero dejó de ser el cuello de botella: la sesión del gimnasio
trae ground truth de verdad —sabes cuántas repeticiones hiciste— y con eso ya se
pueden ordenar los cambios de mejor a peor, que era lo que §5 reclamaba.

Lo que sigue:

1. **Arreglar el guardado** (§12) — el ANR bloquea el hilo principal al escribir
   y la primera sesión ya perdió el índice de una sesión entera. Es lo único que
   pone en riesgo los datos que se graben de aquí en adelante.
2. **La señal de arranque de serie** — barra de convergencia del detector, y la
   señal de logro al cruzar el óptimo. Las dos son de UI y están especificadas
   en §7, sin implementar.
3. **Reencuadrar el hip thrust** (§8.1) y volver a grabarlo. Es el más barato de
   los desbloqueos y no requiere código.
4. **Validar `full` contra `heavy`** — reinferir los `.webm` que ya tenemos con
   los dos modelos y comparar el conteo. No requiere volver al gimnasio.
5. **Grabación con vista frontal** de sentadilla y carry: tres de los cuatro
   chequeos de forma que interesan la necesitan y la sesión fue toda de perfil.
6. **Visor con etiquetado**, ahora para forma y no para conteo.
7. Chequeos de forma, de a uno, cada uno con su evaluación. El carry primero por
   ser el más simple, y sirve para validar el circuito de chequeo configurable
   antes de meterse con los difíciles.

## 10. Qué se rescata de `tupuedesapp.old`

Se rescata como referencia: el cálculo de ángulos y distancias de
`pipeline/analyse_pose.py`, el `FullBodyPoseEmbedder`, y el enfoque de ArUco.

Se jubila: `models/squat.onnx` y sus notebooks (3 videos de YouTube etiquetados
por rangos de índice, sin barra, un ángulo), el pipeline de `cvutils`, la UI de
pygame, el `LabelToCounter` con umbrales en frames, y `mp.solutions.pose`.

## 11. Protocolo de grabación

- Trípode a ~1.5 m, persona a ~3–3.5 m.
- Cuerpo completo con margen **en el fondo del movimiento**.
- Sentadilla: perfil para profundidad y torso, frontal para valgo. Son dos
  mediciones distintas y ninguna vista sirve para las dos — pero **pedirle al
  usuario que mueva el teléfono entre series es inaceptable como producto**
  (§13). En el laboratorio se graban las dos vistas en series separadas porque
  hace falta para desarrollar; en la app, cada chequeo declara qué vista
  necesita y sólo se ofrecen los que la vista actual permite medir.
- Hip thrust de perfil, lejos, con rodilla y hombro dentro del cuadro.
- Plancha de perfil, horizontal.
- Brazos arriba 1.5 s al empezar la serie, brazos cruzados al terminar.
- Empezar y terminar cada serie fuera de posición.
- Fondo despejado de otras personas si se puede.

## 12. Notas y pendientes (no resueltos, anotados para no perderlos)

### Bugs de guardado, encontrados en la primera sesión

**El ANR.** Capacitor serializa a JSON el payload de `Filesystem.writeFile` en el
hilo principal, y el contenido del archivo viaja dentro de ese objeto. La serie
de planchas fueron 26 MB de JSONL más 33 MB de base64: Android declaró ANR a los
5 s. Hay que sacar la escritura del hilo principal — escribir por trozos, o pasar
el video por un blob en vez de base64.

**La carrera de `endSession`.** `cur` se anula en la primera línea de la
escritura, así que un `endSession` que llegue mientras se guardan los MB no ve
nada pendiente y escribe el resumen con `sets: []`. La sesión de planchas quedó
con sus 24 MB en disco y el índice diciendo cero series. *Arreglado*: la promesa
en vuelo queda accesible y `endSession` la espera.

**`startSession` pisa la sesión anterior.** Se llama desde "Arrancar cámara" sin
cerrar la que estuviera abierta; la sesión del carry quedó sin `sesion.json` ni
`resumen.json` porque al reiniciar la cámara para las planchas se perdió la
referencia. Pendiente.

**`Rec.event` antes de que exista la serie.** `startSet` es asíncrono y el evento
`serie:inicio` se emite sin esperarlo, así que se pierde si la creación no
alcanzó. Tres de las diez series quedaron sin ese evento. Pendiente.

**El video se grababa a la mitad de la tasa.** 358 inferencias contra 189 cuadros,
ratio consistente de 1.9x en todas las series: el `setInterval` de dibujo competía
con el bucle de inferencia. *Arreglado* al alinear ambas tasas, pero conviene
verificarlo en la próxima sesión antes de darlo por bueno.

**No se registraba qué modelo corrió.** *Arreglado*: va en el header del JSONL y
en el JSON de la serie.

### Pendientes de señal y de UI

- **`bodyLine` necesita signo.** Hoy es un ángulo sin dirección, así que no
  distingue cadera arriba de cadera caída en la plancha — que es justo el defecto
  que hay que detectar. Medido en las 6 planchas reales: media de 156° a 163°
  contra 180° de cuerpo recto, y la última es la peor.
- **Rodillas apoyadas en la plancha.** Elegir el lado más visible —la regla que
  arregló el gate— es lo que ciega este chequeo, porque el lado visible es
  justamente el de la pierna estirada. Hay que mirar las dos rodillas. El ruido
  de la ocluida alcanza de sobra: 1.6° de mediana y 8.1° en el p95, contra 45 a
  90 grados de separación entre rodilla apoyada y pierna estirada.
- **Barra de convergencia al abrir la serie.** El detector tarda ~3 s en dar
  visibilidad confiable y en la primera serie eso se comió la primera
  repetición. La espera va condicionada a la estabilidad de la detección, no a
  un tiempo fijo, y con una barra que baja si te mueves.
- **Señal de logro al cruzar el óptimo.** `core/` ya emite el evento (`optimo` en
  el tick); falta la UI. A 3 m tiene que ser una forma grande, y no competir con
  el contador.
- **`feetDy` usa la pierna de referencia** desde este cambio, pero el carry no se
  volvió a evaluar con eso. Los 176 pasos detectados son de antes.

### Sin validar

- **`full` contra `heavy` en calidad de conteo.** `full` cuesta la mitad (51 ms
  contra 95) y da casi el doble de cuadros, pero no sabemos si cuenta igual. Se
  puede responder reinfiriendo los `.webm` guardados, sin volver al gimnasio.
  Por ahora se quedó en heavy, a 5 fps.
- **La medición de `full` se hizo con `gate cerrado`**, o sea posiblemente sin
  cuerpo completo en cuadro. Los 95 ms de heavy vienen de diez series reales; los
  51 de full, de un test que conviene repetir encuadrado.
- **Consumo de batería.** El teléfono estuvo enchufado toda la sesión.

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

### Segunda cámara y hardware semi-dedicado

Varios chequeos de forma exigen vista frontal (valgo, rotación, inclinación
lateral) y otros exigen perfil (profundidad, línea del cuerpo). Con un solo
teléfono no se pueden medir ambos en la misma serie.

Resolverlo pidiéndole al usuario que mueva el teléfono entre series **queda
descartado**: es fricción justo en el momento en que está entrenando, y a 3 m de
distancia. La app se adapta a dónde está el teléfono, no al revés.

Si el producto evoluciona hacia **hardware semi-dedicado** —un soporte fijo, o un
teléfono viejo montado en el lugar— entonces sí entra un segundo punto de vista,
y con él los chequeos que hoy quedan fuera. Es conversación de otra etapa; se
anota para no perder por qué el catálogo de chequeos arranca incompleto.

### Estilo de iconos

El tacómetro actual (`mipmap-*/ic_launcher_foreground.png`) es un icono
renderizado con volumen: bisel cromado, esfera oscura, arco de color, aguja.
Los iconos de línea plana que dibujé están en otro registro y no combinan.

Nota de implementación: el launcher **no** usa vector drawables. `ic_launcher.xml`
es sólo el envoltorio `adaptive-icon`; el dibujo son PNG por densidad en
`mipmap-hdpi` … `mipmap-xxxhdpi`, sobre fondo sólido `#0E0F12`.

## 13. Dos umbrales por chequeo: activación y óptimo

Todo criterio que consista en alcanzar algo se define con **dos** números, nunca
con uno:

- **activación** — a partir de acá *hubo* una repetición y se cuenta. Se elige
  bajo, con margen amplio sobre el ruido, y su único trabajo es separar el gesto
  de no hacer nada.
- **óptimo** — a partir de acá la repetición *alcanzó lo esperado*, y el usuario
  recibe una señal de logro (un diamante, un tono distinto). No afecta el conteo.

Fundirlos en un solo número, que es lo que hacía la primera versión, da la peor
combinación de las dos: cuenta repeticiones que no llegan a la meta, y si se
sube el umbral para que la meta signifique algo, deja de contar repeticiones que
sí ocurrieron. Medido en el gimnasio: con umbral único en 0.62 del rango, las
tres series contaron 7 de 7 pese a que ninguna repetición de las series 2 y 3
llegó a la profundidad declarada.

El **óptimo es lo que un entrenador configura por persona** (§14). La activación
casi nunca se toca: existe margen de sobra y moverla sólo agrega falsos
positivos o pierde repeticiones.

| ejercicio | señal | activación | óptimo |
|---|---|---|---|
| sentadilla | profundidad de cadera | 0.15 | 0.30 |
| plancha | tiempo sostenido | 5 s | 40 s |
| carry | tiempo bajo carga | 4 s | por definir |
| hip thrust | — | — | bloqueado: la señal está corrompida (§8, riesgo 1) |

Los números de la sentadilla salen de datos reales: el piso de ruido, incluido
el acomodo, no pasa de 0.13, y los picos van de 0.26 a 0.34. La profundidad
habitual medida es 0.28 y forzando llegó a 0.33, así que 0.30 es una meta
alcanzable con esfuerzo y no garantizada — que es justo lo que tiene que ser.

## 14. Modelos por persona, desplegados por el entrenador

El destino del producto es una plataforma donde un entrenador identifica las
fallas de *una* persona y en un par de clics despliega la corrección para ella.

Lo que hace eso viable es que **el "modelo" sean umbrales sobre señales
interpretables, no pesos aprendidos**. Con lo que un entrenador puede etiquetar
en una sesión —decenas de repeticiones— no se entrena nada, pero sí se calibra
un umbral. Y sale mejor: el entrenador ve qué activó, lo ajusta mirando
ejemplos, y se despliega como configuración y no como un binario opaco.

Un chequeo es entonces: *una señal + activación + óptimo + la vista de cámara
que exige*. El catálogo de chequeos es el producto; la personalización es elegir
cuáles y con qué números.

Esto además mantiene el juicio en la persona certificada y a la app en el rol de
medir y reportar, que es la única forma de estar cerca de este territorio sin
cruzar a lo que §1 excluye para siempre.
