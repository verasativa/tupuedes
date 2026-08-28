# Tú puedes — plan

> Documento de trabajo. Dice qué es el producto, qué está medido, qué está
> bloqueado y qué sigue. **No es una bitácora**: cómo se llegó hasta acá está en
> el git, y lo que se probó y se descartó quedó resumido a una línea por cosa en
> el apéndice A.
>
> Revisado 2026-08-20.

## 0. Qué es esto

Una sola app, **Tú puedes**, con módulos:

- **cardio** — banda cardíaca por BLE. Existe y funciona.
- **hiit** — intervalos con la misma banda. Comparte pantalla y máquina con
  cardio; lo propio son tres decisiones y sus umbrales (§14).
- **reps** — visión por computador: conteo, cronometraje y forma. Lo que se está
  construyendo.
- **shuffle** y **trails** — futuros, evaluados en §13. Ninguno está en curso.

Desde 2026-08-20 la app y el laboratorio viven en un solo repo. `app/` es la app
—Capacitor sobre Android—; la raíz es el laboratorio offline: extracción,
evaluación y render anotado sobre video grabado.

`core/` es la implementación única que comparten los dos. La copia bajo
`app/frontend/core/` es artefacto de build, no una segunda fuente: la genera
`npm run core` y está en `.gitignore`.

`~/Repositories/tupuedes.2023` es archivo histórico (apéndice B).
`~/Repositories/tupuedes.2025` es el paquete Python viejo; de ahí salieron los
cinco videos crudos que hoy viven en `data/raw/`.

## 1. Alcance

Dentro: **plancha** (cronómetro), **sentadilla** (conteo + forma), **hip thrust**
(conteo + forma), **suitcase carry** (cronómetro + pasos).

Fuera por ahora: cuentas de usuario, multi-persona, nube. Y fuera para siempre:
cualquier cosa que suene a diagnóstico, rehabilitación o consejo médico.

## 2. Lo que está medido

Dos corpus: cinco videos de laboratorio (26 min, 1080p a 30 fps, Pixel) y una
sesión real de gimnasio (2026-08-19, 37 min, 10 series grabadas por la app, con
banda cardíaca). Todo lo de esta sección tiene número y procedencia.

### 2.1 El encuadre manda, y manda por mucho

De los frames con persona detectada, en cuántos se ve lo que el ejercicio
necesita medir:

| | ejercicio | encuadre | gate útil |
|---|---|---|---|
| v1 | sentadilla con barra | cuerpo cortado | 49% |
| v2 | hip thrust | pies fuera, pad sobre la cadera | 93% |
| v3 | sentadilla con kettlebell, frontal | completo | 93% |
| v4 | plancha, perfil | completo | 86% |
| v5 | sentadilla con barra, muy cerca | caderas fuera 37% del tiempo | **5%** |

No es degradación gradual: entre v3 y v5 hay un factor de casi 20. Y el ruido de
landmarks sigue al encuadre, no al modelo — v3 con el modelo intermedio tiene
menos ruido de rodilla (1.00°) que v5 con el grande (1.35°).

Lo que importa no es el trípode sino que quepas entera **en el fondo del
movimiento**, que es cuando más espacio ocupas. Cámara a altura de cadera o
pecho: a 1.5 m con la persona a 3.5 m el picado es de ~10°, despreciable. Más
alto sí escorza la vertical, que es justo lo que miden la profundidad y
`hipNorm`.

Encuadre bueno tampoco alcanza por sí solo: v2 tiene 93% de gate y aun así falla,
porque el pad de la barra tapa la cadera (§8.1).

### 2.2 Los fps no son el cuello de botella para contar

Diezmando landmarks de 30 fps hacia abajo, la plancha da 187/186/187/187/186/186 s
a 30/15/10/6/5/3 fps. En las series reales de sentadilla el conteo es idéntico de
10 fps a 2. Una repetición dura 2.2–2.7 s: a 10 fps son 25 muestras para una
señal que oscila bajo 0.5 Hz.

Esto vale **para el catálogo actual**, que es de movimiento lento y acotado. Para
un módulo de movimiento rápido la cuenta hay que rehacerla, y está rehecha en
§13.1.

### 2.3 Cuánto cuesta un cuadro, en un Pixel 6a

| camino | modelo | inferencia | fps sostenidos |
|---|---|---|---|
| WebView (Chrome), GPU, 720p | heavy | 95 ms | 10.2 |
| WebView (Chrome), GPU, 720p | full | 51 ms | 18.5 |
| Nativo Kotlin, GPU, 720p | full | 42 ms | 15.7 |

Los 95 ms de heavy vienen de diez series reales; los 51 de full, de un test que
conviene repetir encuadrado (§10).

**En sesión completa cuesta más que en el banco.** Los 95 ms de heavy se
midieron con la inferencia sola. Con grabación de video, dibujo del overlay,
banda cardíaca y UI encima, las quince series con heavy del 20 y 21 de agosto
dan 111–141 ms y **5.2 a 8.9 fps sostenidos**, no 10.2. Por §2.2 eso no rompe el
conteo —de 10 fps a 2 el resultado es idéntico— pero es el número que hay que
usar para presupuestar, y el que dice cuánto margen queda si se agrega trabajo
por cuadro.

**Nativo pierde pese a inferir más rápido.** La diferencia es el acarreo de
píxeles: pasar el `ImageProxy` de CameraX a `MPImage` cuesta 17 ms más por
cuadro, así que el costo real es 59 ms contra 51. No es un costo de Android sino
del camino por bitmap — en el WebView `detectForVideo` recibe el elemento
`<video>` y el cuadro sube a la GPU como textura, sin pasar por CPU. El
equivalente nativo es `MPImage` sobre `SurfaceTexture`, sin medir.

**Para la decisión de migrar: no hay caso por rendimiento de inferencia**, y para
batería es peor (59 ms de trabajo por cuadro contra 51). El caso de Kotlin sigue
siendo el ANR del guardado (§9).

`core/` no entra en esta discusión: 85 µs por cuadro sobre 47.030 cuadros de
laboratorio. Aun en un teléfono 10x más lento son ~0.9 ms contra 95 de
inferencia. Portarlo a otro lenguaje no es una optimización.

### 2.4 Qué cuenta bien hoy

- **Sentadilla: 20 de 21** repeticiones en las tres series reales, con la
  normalización corregida y sin calibrador (§3.1).
- **Plancha: 6 de 6** sostenidos, con el esqueleto siguiendo el cuerpo limpio.
- **Carry**: visibilidad 0.97 y 200 pasos en 220 s — cadencia de 0.91 pasos/s,
  que es el único dato de movimiento rápido que existe en el corpus y el que se
  usa como referencia en §13.1.
- **Hip thrust: bloqueado** (§8.1).
- **Sincronía**: los landmarks que graba el teléfono describen el cuadro que
  dicen describir. Medido reextrayendo landmarks del propio `.webm` con el mismo
  modelo, fechando cada cuadro con su `videoT`, y correlacionando velocidades
  contra los del teléfono en cinco series: el pico cae en -13 ms de media
  (+117, -63, 0, -66, -55), con un ancho a media altura de 550 a 860 ms que es
  la resolución del método. Cero dentro del error. El atraso que sí se veía en
  el video anotado lo ponía `lab/render_sesion.py`, que asumía que el video
  empezaba junto con el primer tick cuando en realidad arranca 123–162 ms
  después; arreglado el 2026-08-23 usando `videoT`. Las series anteriores al
  21-08 no lo traen y se quedan con el atraso: no hay reloj que recuperar.
- **Térmica**: sin degradación de fps en 37 minutos, y confirmado el 2026-08-21
  con una plancha de 10 minutos seguidos bajo carga sostenida: 8.8 fps de
  media, 6.4 al empezar y 8.9 al terminar. Con el teléfono enchufado todo el
  rato en las dos, así que del consumo real sigue sin aprenderse nada (§10).

## 3. Reglas de diseño que salieron de los datos

Cuatro reglas, cada una pagada con un error concreto. El error está en el
apéndice A; acá va sólo la regla.

### 3.1 Primero la señal, después los umbrales

`hipNorm` estaba normalizada por el largo de pierna medido cuadro a cuadro. Al
flexionarse la pierna proyectada se acorta un 44%, y estando en el divisor
cancelaba el movimiento que se quería medir: 56% de recorrido real quedaba en 9%
de señal, y las tres series contaron **0 de 21**. Con la pierna estirada como
referencia, 20 de 21.

Corregido eso, el cero es una constante conocida —`hipNorm` vale 1.0 de pie por
construcción— y el calibrador de la sentadilla se eliminó entero. Medido sobre
cuatro series de dos personas, el cero real varía entre 0.966 y 0.989.

Contar bien resultó ser un problema de tener la señal bien definida, no de tener
más etiquetas.

### 3.2 Dos umbrales por chequeo: activación y óptimo

Todo criterio que consista en alcanzar algo se define con **dos** números:

- **activación** — a partir de acá *hubo* repetición y se cuenta. Se elige bajo,
  con margen sobre el ruido. Su único trabajo es separar el gesto de no hacer nada.
- **óptimo** — a partir de acá la repetición *alcanzó lo esperado* y el usuario
  recibe una señal de logro. No afecta el conteo.

Fundirlos da la peor combinación de las dos: cuenta repeticiones que no llegan a
la meta, y si se sube el umbral para que la meta signifique algo, deja de contar
repeticiones que sí ocurrieron. Medido: con umbral único en 0.62 del rango, las
tres series contaron 7 de 7 pese a que ninguna repetición de las series 2 y 3
llegó a la profundidad declarada.

| ejercicio | señal | activación | óptimo |
|---|---|---|---|
| sentadilla | profundidad de cadera | 0.15 | 0.30 |
| plancha | tiempo sostenido | 5 s | 40 s |
| carry | tiempo bajo carga | 4 s | por definir |
| hip thrust | — | — | bloqueado (§8.1) |

Los números de la sentadilla salen de datos reales: el piso de ruido, incluido el
acomodo, no pasa de 0.13, y los fondos van de 0.26 a 0.34. La profundidad
habitual medida es 0.28 y forzando llegó a 0.33, así que 0.30 es una meta
alcanzable con esfuerzo y no garantizada — que es justo lo que tiene que ser.

El **óptimo es lo que un entrenador configura por persona** (§12). La activación
casi nunca se toca.

### 3.3 Todo umbral lleva histéresis, sin excepción

El gate de visibilidad era el único que no la tenía. Con `heavy` —que reparte
mejor la confianza en vez de saturarla— el 20% de los frames caía cerca del
umbral: el gate parpadeaba 146 veces contra 40, y cada parpadeo abortaba la
repetición en curso. Con Schmitt (abre en 0.60, cierra en 0.45) más 600 ms de
gracia, v1 pasó de 1 a 6 repeticiones.

### 3.4 La frontera JSONL no lleva estado escondido

La app llegaba a la serie con el calibrador precalentado desde los cuadros de
reposo, y esos cuadros **no se graban**. El laboratorio, leyendo el mismo JSONL,
arrancaba de otro estado: 7, 5, 6 en la app contra 4, 4, 4 en el laboratorio,
sobre los mismos landmarks. Sin calibrador, el JSONL contiene todo lo que
determina el conteo y las dos partes coinciden por construcción.

El hip thrust todavía usa calibrador y arrastra el problema, pero está bloqueado
por otra razón (§8.1).

## 4. La máquina rectora

Un gesto sostenido 1.5 s abre la serie (**brazos arriba**) y otro la cierra
(**brazos cruzados sobre el pecho**). Se eligieron por ser máximamente distintos
entre sí y no aparecer en ningún ejercicio del alcance.

Ese único mecanismo resuelve tres problemas independientes:

1. **Almacenamiento.** Grabando sólo durante las series, una sesión de 90 min deja
   ~12 min de video en vez de 13 GB. Y de paso captura mucha menos gente alrededor.
2. **Energía.** El modelo pesado sólo corre dentro de la serie; en reposo basta
   `lite` a 5 fps para detectar el gesto. El 95% de GPU pasa a ser 12 minutos, no 90.
3. **Calibración.** Es lo que hace que "reposo" signifique algo.

Para los cinco videos de laboratorio no hay gesto, así que ahí la segmentación es
automática por actividad. Conviene tener las dos: la automática es el fallback
cuando el gesto no se detecta.

**La guiñada no se puede** con PoseLandmarker: los ojos son 6 puntos sin párpado.
Requeriría FaceLandmarker, y a 3 m la cara no da. Sí sirve de cerca, al encuadrar.

## 5. Arquitectura

```
video / cámara  →  landmarks  →  señales  →  máquina de estados  →  eventos
```

- **Extracción**: Python en el lab, MediaPipe Tasks en el teléfono. Única parte
  implementada dos veces, y la única sin lógica de negocio.
- **Señales + máquinas**: una sola implementación en `core/`, en JavaScript con
  tipos en JSDoc, compartida entre el lab (Node) y la app (WebView). Sin build
  step: el navegador la corre tal cual, y `tsc --checkJs` chequea si se quiere.
- **Frontera**: JSONL de landmarks, un frame por línea (§3.4).

Dos niveles de modelo, a propósito: **en vivo el que alcance, offline `heavy`**.
El lab no tiene presupuesto de latencia y corre en una 5090; el teléfono sí. El
video se reanaliza después con heavy para las métricas serias.

**Lo que se graba por serie**, todo con el mismo reloj monótono más un ancla a
hora de pared:

| dato | formato | nota |
|---|---|---|
| video | webm, a los fps de inferencia | ~10 fps, no 30 |
| landmarks | JSONL | el mismo formato del lab |
| pulsaciones | serie temporal | del módulo cardio, misma sesión |
| eventos y perf | JSON | inicio/fin de serie, reps, fps y ms por cuadro, batería |

Un archivo por serie y no uno por sesión: las series duran menos de un minuto,
así cada blob es de pocos MB. Grabar a fps de inferencia y sólo durante las
series es lo que hace viable el tamaño — del orden de 150–200 MB por sesión.

## 6. La UI de reps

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
  tiene que haber llegado igual.
- **Barra de convergencia al abrir la serie.** Entre el gesto y el "listo" hay
  que acomodarse, y el detector tarda ~3 s en dar visibilidad confiable. La barra
  muestra esa estabilidad en vivo y baja si te mueves, así que la espera es algo
  que controlas en vez de una cuenta regresiva opaca. Con un tope, tras el cual
  el marco se pone rojo en vez de arrancar a ciegas.
- **Orientación según ejercicio**: vertical para sentadilla y hip thrust,
  horizontal para plancha.
- Entre series se muestra el resumen de la anterior, con el mismo tamaño.
- Paleta y patrones heredados de `cardio` (`--bg #0e0f12`, `--green #34c759`,
  `--red #ff3b30`, `--accent #4da3ff`, animación `blink`, safe areas).

Las dos señales que faltan —barra de convergencia y señal de logro— están en §9.

## 7. Orden de trabajo

1. **Arreglar el guardado** (§9). El ANR es lo único que pone en riesgo los datos
   que se graben de aquí en adelante.
2. **Las dos señales de UI que faltan**: barra de convergencia y señal de logro.
   `core/` ya emite el evento; falta dibujarlo.
3. **Reencuadrar el hip thrust** (§8.1) y volver a grabarlo. Es el desbloqueo más
   barato y no requiere código.
4. **Validar `full` contra `heavy`** reinfiriendo los `.webm` que ya tenemos. No
   requiere volver al gimnasio.
5. **Grabación con vista frontal** de sentadilla y carry: tres de los cuatro
   chequeos de forma que interesan la necesitan y la sesión fue toda de perfil.
6. **Visor con etiquetado**, ahora para forma y no para conteo (§8.2).
7. **Chequeos de forma, de a uno**, cada uno con su evaluación. El carry primero
   por ser el más simple: sirve para validar el circuito de chequeo configurable
   antes de meterse con los difíciles.

## 8. Bloqueado y en riesgo

### 8.1 El hip thrust está bloqueado

Son dos problemas superpuestos, y el segundo es el que manda:

1. El pad de la barra tapa el landmark de cadera (confirmado en v2).
2. **MediaPipe toma la estructura del rack como si fuera la pierna.** Visible en
   el video anotado: la cadena cadera-rodilla-tobillo baja hasta el travesaño,
   a metros de los pies reales. No es ruido de estimación, son saltos entre la
   pierna y el fierro. El ángulo de cadera se calcula sobre una rodilla que está
   en una estructura metálica, y por eso la señal no tiene forma periódica alguna.

Mientras el punto 2 siga, ajustar umbrales sobre esa señal es trabajo perdido, y
por eso el hip thrust no tiene números en §3.2.

Lo barato primero: **reencuadrar** para que el rack no quede de fondo, o acercar
la cámara. Recién si eso no basta, las mitigaciones de señal, en orden: derivar
la cadera de la línea torso-rodilla; marcar el extremo de la barra (hay código
ArUco en el repo viejo, `js-aruco2` en el navegador); contar por ángulo de
rodilla y altura de hombro.

### 8.2 Ground truth: resuelto para conteo, pendiente para forma

Ya hay ground truth a nivel de serie —sabes que hiciste 7, 7 y 7— y eso bastó
para ordenar los cambios de mejor a peor sin etiquetar un solo cuadro: 0 de 21
contra 20 de 21 no es una diferencia discutible.

Para **forma** sigue sin haber nada. Cualquier chequeo de §7, punto 7 necesita
etiquetado cuadro a cuadro, y hasta que exista, todo ajuste de umbral de forma es
irrefutable.

### 8.3 Otros riesgos abiertos

- **Personas de fondo** — el lab corre con `num_poses=1` y MediaPipe puede cambiar
  de sujeto sin avisar. Se arregla pidiendo varias poses y fijando el sujeto por
  área y continuidad. Pendiente.
- **Sobre-prometer en forma** — pocas señales robustas con supuestos declarados de
  posición de cámara, no un juicio general.

## 9. Abierto: guardado, señal y UI

### Guardado

- **El ANR.** *Arreglado 2026-08-20, confirmado en el teléfono el 2026-08-21.*
  La plancha de 10 minutos —50 MB de webm— quedó escrita entera y con su
  `sesion.json`, que es el caso peor que teníamos. Capacitor pasa
  el contenido del archivo dentro del objeto del mensaje al puente, y ese objeto
  se serializa a JSON antes de cruzar: la serie de planchas fueron 26 MB de
  JSONL más 33 MB de base64 en dos llamadas, y Android declaró ANR a los 5 s.
  Ahora se escribe por trozos —`writeFile` con el primero, `appendFile` con el
  resto, cediendo el hilo entre uno y otro— y el JSONL ya no se arma como una
  sola cadena antes de cruzar. Los trozos binarios se cortan en múltiplos de 3
  para que cada uno sea base64 válido por sí solo.
- **`startSession` pisaba la sesión anterior.** *Arreglado 2026-08-21, sin
  probar en el teléfono.* Se llamaba desde "Arrancar cámara" sin cerrar la que
  estuviera abierta, y el daño era doble: la sesión vieja no corría nunca su
  `endSession`, así que quedaba sin `sesion.json` ni `resumen.json` y por lo
  tanto fuera del historial aunque sus series estuvieran en disco; y una serie
  todavía abierta se escribía después bajo la carpeta de la sesión NUEVA
  conservando su número viejo, hasta que la serie real con ese número la pisaba.
  Las dos cosas pasaron el 2026-08-21: cuatro sesiones sin resumen, y una
  sentadilla de 68 s y 5.6 MB escrita como `15-15-28/serie-04` y borrada por el
  hip thrust n=4. Ahora `startSession` cierra lo anterior, `startSet` la espera,
  y cada serie se queda con la referencia a SU sesión en vez de leer la global
  al momento de escribir.
- **`Rec.event` antes de que exista la serie.** *Arreglado 2026-08-21, sin
  probar en el teléfono.* `startSet` es asíncrono y `serie:inicio` se emitía sin
  esperarlo, así que se perdía si la creación no alcanzaba. Tres de las diez
  series del 19-08 quedaron sin ese evento.
- **Umbrales de detección en el default.** *Arreglado 2026-08-21, sin probar en
  el teléfono.* El worker nunca seteaba `minPoseDetectionConfidence` ni
  `minPosePresenceConfidence`, así que corrían en 0.5 y el modelo le ponía
  esqueleto al equipamiento del gimnasio: en la serie-03 del 21-08 devolvió pose
  en los 136 cuadros sobre una máquina vacía. La visibilidad ya lo delataba
  —mediana de 0.43 en los ocho landmarks clave, contra 0.91–0.96 en las series
  con persona— pero el gate sólo se cerraba el 46% del tiempo. Detección y
  presencia a 0.7; el seguimiento se queda en 0.5 para no soltar a una persona
  real a mitad de repetición.

### Señal

- **`bodyLine` necesita signo.** Hoy es un ángulo sin dirección, así que no
  distingue cadera arriba de cadera caída en la plancha — que es justo el defecto
  que hay que detectar. Medido en las 6 planchas reales: media de 156° a 163°
  contra 180° de cuerpo recto, y la última es la peor.
- **Rodillas apoyadas en la plancha.** Elegir el lado más visible —la regla que
  arregló el gate— es lo que ciega este chequeo, porque el lado visible es
  justamente el de la pierna estirada. Hay que mirar las dos rodillas. El ruido de
  la ocluida alcanza de sobra: 1.6° de mediana y 8.1° en el p95, contra 45 a 90
  grados de separación entre rodilla apoyada y pierna estirada.
- **`feetDy` usa la pierna de referencia** desde el cambio de §3.1, pero el carry
  no se volvió a evaluar con eso. Los 200 pasos detectados son de antes.

### UI

- **Barra de convergencia** y **señal de logro al cruzar el óptimo** (§6).
- **Alerta de batería proyectada.** Vamos a gastar mucho recurso: cámara
  encendida, inferencia durante las series y grabación de video. Hay que avisar
  **cuando proyectemos que la batería no alcanza para terminar el entrenamiento**,
  no cuando queden 5%. Requiere muestrear el nivel al inicio y periódicamente,
  estimar la tasa de descarga separando reposo de serie —que consumen muy
  distinto— y proyectar contra la duración planificada. El aviso sirve sólo si
  llega con tiempo de hacer algo, y con una acción concreta: bajar de modelo,
  apagar la grabación de video, o reducir fps.
- **Estilo de iconos.** El tacómetro actual está renderizado con volumen (bisel
  cromado, esfera oscura, aguja); los iconos de línea plana que dibujé están en
  otro registro y no combinan. Nota de implementación: el launcher **no** usa
  vector drawables — `ic_launcher.xml` es sólo el envoltorio `adaptive-icon` y el
  dibujo son PNG por densidad en `mipmap-hdpi` … `mipmap-xxxhdpi`, sobre fondo
  sólido `#0E0F12`.

## 10. Sin medir

- **`full` contra `heavy` en calidad de conteo.** `full` cuesta la mitad y da casi
  el doble de cuadros, pero no sabemos si cuenta igual. Se responde reinfiriendo
  los `.webm` guardados, sin volver al gimnasio. Por ahora se quedó en heavy.
- **La medición de `full` se hizo con el gate cerrado**, o sea posiblemente sin
  cuerpo completo en cuadro. Conviene repetirla encuadrada.
- **`MPImage` sobre `SurfaceTexture`** en el camino nativo (§2.3). Es lo único que
  podría dar vuelta la comparación con el WebView.
- **Consumo de batería.** El teléfono estuvo enchufado toda la sesión.
- **Térmica más allá de 60 s bajo carga sostenida**, con el teléfono desenchufado.

## 11. Protocolo de grabación

- Trípode a ~1.5 m, persona a ~3–3.5 m.
- Cuerpo completo con margen **en el fondo del movimiento**.
- Sentadilla: perfil para profundidad y torso, frontal para valgo. Son dos
  mediciones distintas y ninguna vista sirve para las dos — pero **pedirle al
  usuario que mueva el teléfono entre series es inaceptable como producto**
  (§13.3). En el laboratorio se graban las dos vistas en series separadas porque
  hace falta para desarrollar; en la app, cada chequeo declara qué vista necesita
  y sólo se ofrecen los que la vista actual permite medir.
- Hip thrust de perfil, lejos, con rodilla y hombro dentro del cuadro, y **sin el
  rack de fondo** (§8.1).
- Plancha de perfil, horizontal.
- Brazos arriba 1.5 s al empezar la serie, brazos cruzados al terminar.
- Empezar y terminar cada serie fuera de posición.
- Fondo despejado de otras personas si se puede.

## 12. Modelos por persona, desplegados por el entrenador

El destino del producto es una plataforma donde un entrenador identifica las
fallas de *una* persona y en un par de clics despliega la corrección para ella.

Lo que hace eso viable es que **el "modelo" sean umbrales sobre señales
interpretables, no pesos aprendidos**. Con lo que un entrenador puede etiquetar en
una sesión —decenas de repeticiones— no se entrena nada, pero sí se calibra un
umbral. Y sale mejor: el entrenador ve qué activó, lo ajusta mirando ejemplos, y
se despliega como configuración y no como un binario opaco.

Un chequeo es entonces: *una señal + activación + óptimo + la vista de cámara que
exige*. El catálogo de chequeos es el producto; la personalización es elegir
cuáles y con qué números.

Esto además mantiene el juicio en la persona certificada y a la app en el rol de
medir y reportar, que es la única forma de estar cerca de este territorio sin
cruzar a lo que §1 excluye para siempre.

## 13. Módulos futuros

### 13.1 shuffle — ¿alcanzan los fps?

La pregunta corta: **para contar pasos sí, con `full`; para juzgar forma no, y no
por los fps.**

**Muestreo.** El ciclo del carry medido es de 0.45 Hz (0.91 pasos/s). El running
man a 128–150 BPM va a un paso por tiempo: 2.1–2.5 pasos/s, ciclo de 1.0–1.25 Hz,
unas 2.5 veces la cadencia de caminar.

| | ciclo | muestras/ciclo a 10 fps (heavy) | a 18.5 fps (full) |
|---|---|---|---|
| carry, medido | 0.45 Hz | 22 | 41 |
| running man 128 BPM | 1.07 Hz | 9.4 | 17 |
| running man 150 BPM | 1.25 Hz | 8.0 | 15 |
| doble tiempo, 150 BPM | 2.5 Hz | 4.0 | 7.4 |

Con `full` hay margen cómodo hasta 150 BPM. Con `heavy` se está al filo, y en
doble tiempo se cae. Nyquist no es el problema; el detector de cruces con
histéresis sí quiere del orden de 8 muestras por ciclo para no comerse pasos.

**Lo que sí preocupa es el desplazamiento entre cuadros.** Medido en el carry, con
filtro de mediana para descartar saltos de landmark, el tobillo en fase de vuelo
llega a **~2.9 torsos/s en el p90** — a 9.5 fps son 0.31 torsos entre cuadro y
cuadro. En shuffle el pie recorre distancias parecidas en un tercio del tiempo.
Dos consecuencias, y **ninguna se arregla subiendo los fps de inferencia**:

1. **Barrido de movimiento.** Lo fija la exposición de la cámara, no la tasa de
   inferencia. A 3 m bajo techo, el pie se emborrona sobre su propio tamaño y
   MediaPipe nunca ve un pie nítido. Es un problema de obturador e ISO, sin medir.
2. **Seguimiento.** PoseLandmarker en modo VIDEO usa el ROI del cuadro anterior.
   Un desplazamiento grande entre cuadros es exactamente lo que le hace perder o
   intercambiar piernas — el mismo modo de falla que el rack del hip thrust
   (§8.1), pero causado por velocidad en vez de por fondo.

**Y hay tres cosas que pesan más que los fps:**

- **El encuadre, otra vez.** Todo esto asume un cuerpo fijo en un cuadro fijo a 3 m.
  El running man se queda en el sitio, pero el T-step, el charleston y los giros
  viajan metros. O se baila en una caja marcada, o el módulo tiene que saber qué
  hacer cuando te sales.
- **La abstracción de "repetición" no aplica.** `core/` está construido sobre
  esfuerzo 0..1 con activación y óptimo: una excursión acotada con ida y vuelta.
  Shuffle no tiene fondo del movimiento, es cíclico y continuo. Lo que se mide es
  cadencia, simetría izquierda/derecha y sincronía con el pulso: es **otra
  máquina** —de fase y tempo—, no otra configuración de la misma. De lo que hay,
  lo único que se recicla directo es `StepCounter` en `core/steps.js`.
- **El beat es una entrada nueva.** "¿Vas a tiempo?" exige tempo del audio, y hoy
  nada en el sistema escucha. Además el gesto rector usa los brazos (§4), que en
  shuffle se mueven todo el rato: falsos positivos garantizados. Hay
  `tools/gestos.ts` para medir exactamente eso.

**Cómo responderlo de verdad, barato:** grabar 2–3 minutos de shuffle a 30 fps con
el protocolo de §11, pasarlo por `lab/extract.py` con heavy, y correr
`tools/fpstest.ts` y `tools/noise.ts`. Eso contesta en una tarde las dos preguntas
medibles —cuántos fps aguanta el conteo de cadencia, y cuánto ruido mete la
velocidad— sin escribir una línea de módulo. El instrumento ya existe.

**Si shuffle entra**, entra como cronómetro + cadencia + simetría, en el mismo
registro que el carry, y no como evaluador de estilo. Eso es honesto con lo que la
señal da y no cruza hacia §1.

### 13.2 trails — aparcado

Salidas en bicicleta. Aparcado a propósito: no comparte nada con `reps` salvo el
contenedor de sesión, no usa visión, y su dato duro (GPS, altimetría, potencia)
es un problema resuelto por diez apps. No se toca hasta que `reps` esté entero.

### 13.3 Segunda cámara y hardware semi-dedicado

Varios chequeos de forma exigen vista frontal (valgo, rotación, inclinación
lateral) y otros exigen perfil (profundidad, línea del cuerpo). Con un solo
teléfono no se pueden medir ambos en la misma serie.

Resolverlo pidiéndole al usuario que mueva el teléfono entre series **queda
descartado**: es fricción justo en el momento en que está entrenando, y a 3 m de
distancia. La app se adapta a dónde está el teléfono, no al revés.

Si el producto evoluciona hacia **hardware semi-dedicado** —un soporte fijo, o un
teléfono viejo montado en el lugar— entonces sí entra un segundo punto de vista, y
con él los chequeos que hoy quedan fuera. Es conversación de otra etapa; se anota
para no perder por qué el catálogo de chequeos arranca incompleto.


## 14. hiit — intervalos gobernados por el pulso

No es un módulo nuevo: es cardio con otro protocolo. La pantalla de
entrenamiento, el dial, la aguja, el indicador y la barra son los mismos
objetos, no copias.

### 14.1 Qué cambia, exactamente

Tres decisiones, en `core/cardio/fases.js`. Todo lo demás —el calentamiento
inicial, la contabilidad de series, la cola post-esfuerzo, el HRR— es idéntico.

| | cardio (`PROTOCOLO_ZONAS`) | hiit (`PROTOCOLO_INTERVALOS`) |
|---|---|---|
| ¿descuenta el reloj de trabajo? | sólo sobre el piso de zona | siempre |
| ¿terminó el descanso? | al salir de la zona (filtrado) | al bajar de la puerta (crudo) |
| ¿arranca el trabajo? | al llegar a la zona | de inmediato |

La tercera es la menos obvia y la que más costó ver: con la puerta de cardio,
tras recuperar a 125 bpm la máquina esperaba a que el pulso subiera solo a 154
para arrancar el intervalo siguiente. Nunca llegaba, porque estabas
descansando. El fondo es que **el pulso va atrasado respecto del esfuerzo**: en
un intervalo de 30 s el corazón recién viene subiendo cuando ya terminaste, así
que ninguna decisión de arranque puede depender de él.

### 14.2 Los umbrales se configuran, no se derivan

El formulario se rellena solo pero nada se aplica sin que alguien lo mire.

- **Techo**: Tanaka (`208 − 0.7 × edad`), no `220 − edad`. Menor dispersión
  (~7 bpm contra ~10-12) y sin corte por sexo. Importa porque acá el número es
  un disparador: mal puesto por 12 bpm, o no protege o salta en cada serie.
- **Puerta de recuperación**: el piso verde que ya elegiste en cardio si
  existe; si no, el 75% del techo. Más baja = descanso más largo.

El argumento contra derivarlo automáticamente es concreto: la fórmula
específica para mujeres de Gulati (`206 − 0.88 × edad`) da 167 bpm a los 44
años, un pulso que las tres sesiones grabadas superan en **todas** sus series.
Un techo que salta siempre es un techo que se apaga.

### 14.3 Sin golden, y hay que saberlo

Cardio está fijado contra 7645 lecturas reales. HIIT no tiene ni puede tener
una sesión grabada con la cual comparar: todos sus tests son sintéticos. La
asimetría es real y conviene recordarla antes de confiar en un número suyo.

### 14.4 Medido sobre las sesiones de cardio, con su sesgo

Cuánto duraría el descanso según dónde se ponga la puerta, sobre las tres colas
post-esfuerzo reales (desde ~159 bpm):

| puerta | mediana |
|---|---|
| 145 | 20 s |
| 140 | 22 s |
| 135 | 37 s |
| 130 | 42 s |

**Sesgo conocido**: son esfuerzos de 5 min a 154-175, no intervalos de 30 s a
tope. En HIIT los picos serán más altos y la recuperación temprana más rápida.
Punto de partida, no predicción.


## Apéndice A. Lo que se probó y se descartó

Una línea por cosa. El detalle está en el git.

| se probó | qué pasó | dónde quedó la lección |
|---|---|---|
| Normalizar `hipNorm` por la pierna medida cuadro a cuadro | El escorzo cancelaba la señal: 0 de 21 | §3.1 |
| Calibrar el reposo de la sentadilla por percentiles del video completo | Tomaba como reposo el caminar entre series | §3.1 |
| Reemplazarlo por ventana móvil causal de 30 s | Tapaba el síntoma; el problema era la normalización | §3.1 |
| Calibrar la sentadilla, en general | Innecesario, y metía estado que el JSONL no transporta | §3.1, §3.4 |
| Gate de visibilidad sin histéresis | 146 parpadeos, cada uno abortaba una repetición | §3.3 |
| Un solo umbral por chequeo | Contaba repeticiones que no llegaban a la meta | §3.2 |
| `core/` en TypeScript | El navegador no lo corre; se pasó a JS con JSDoc | §5 |
| Migrar la inferencia a Kotlin por rendimiento | Nativo infiere más rápido y rinde menos | §2.3 |
| Portar `core/` por rendimiento | Cuesta 85 µs por cuadro; menos del 1% del presupuesto | §2.3 |
| `MediaRecorder` sobre el track de cámara | Escribía la orientación nativa del sensor; se graba el canvas | §5 |
| Exigir ambos lados del cuerpo en el gate | La plancha pasó de 10% a 81% de frames útiles al elegir el lado visible | `core/signals.js` |
| Detectar la guiñada para encuadrar | PoseLandmarker no tiene párpados; a 3 m la cara no da | §4 |
| Precalentar el calibrador del hip thrust con el descanso | Su reposo es abajo y entre series estás de pie: el umbral quedaba inalcanzable 27 s | §3.4 |
| Aprender el tope del hip thrust de los bloqueos contados | Trinquete sin vuelta: 34 repeticiones bajaron a 8 | `core/exercises.js` |

Bugs de la primera sesión ya arreglados: la carrera de `endSession` con la
escritura en vuelo, el video grabándose a la mitad de la tasa por competencia
entre el `setInterval` de dibujo y el bucle de inferencia, el modelo que no
quedaba registrado en el JSONL, y el ANR al guardar (§9, pendiente de
confirmar en el teléfono). Los que siguen abiertos están en §9.

## Apéndice B. Qué se rescata de `tupuedes.2023`

Se rescata como referencia: el cálculo de ángulos y distancias de
`pipeline/analyse_pose.py`, el `FullBodyPoseEmbedder`, y el enfoque de ArUco.

Se jubila: `models/squat.onnx` y sus notebooks (3 videos de YouTube etiquetados
por rangos de índice, sin barra, un ángulo), el pipeline de `cvutils`, la UI de
pygame, el `LabelToCounter` con umbrales en frames, y `mp.solutions.pose`.
