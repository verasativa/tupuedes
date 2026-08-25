# BPM Dash — notas de setup

## Estructura
- `backend/` — FastAPI + SQLite, dockerizado.
- `frontend/` — app estática (`index.html`, `app.js`, `styles.css`), sin build step.
  - `platform.js` — aísla lo que difiere entre web y app Android: sensor BLE,
    mantener la pantalla encendida, y exportar el historial.
  - `storage.js` — historial de sesiones en `localStorage`. No hay backend.
  - `vendor/` — builds IIFE de Capacitor y sus plugins, copiados por
    `npm run vendor`. **Sí se versionan**: el Dockerfile hace `COPY frontend/`,
    así que sin ellos el deploy web queda roto.
  - `models/` — los `.task` de MediaPipe. No se versionan: `npm run models` los
    baja verificando sha256 contra `models.lock.json`.
  - `version.js` — generado por `scripts/version.mjs`. Se versiona, por lo
    mismo que `vendor/`.
- `android/` — proyecto Android generado por Capacitor. **Sí se versiona**,
  porque `AndroidManifest.xml` está editado a mano.
- `scripts/` — `modelos.mjs` baja los modelos, `version.mjs` calcula y estampa
  la versión. Los dos corren dentro de `npm run sync`.
- `version.json` — fuente única de la versión. **Sólo `canal` se edita a mano.**
- `docker-compose.yml` — levanta solo el backend (tú ya tienes tu propio nginx).

El mismo `frontend/` sirve para los dos destinos: no hay código duplicado ni
una rama aparte para móvil.

## Desplegar el backend
```
cd bpm-app
docker compose up -d --build
```
Queda escuchando en `:8000`. Si tu nginx custom corre en Docker, únelo a la red
`bpm-net` (o marca `bpm-net` como `external` si ya tienes una red compartida) y
haz `proxy_pass http://bpm-backend:8000;` en tu `.conf`, en vez de exponer el
puerto 8000 directo.

## Servir el frontend
**Lo sirve el propio backend, no nginx.** `main.py` monta `frontend/` como
`StaticFiles` en `/`, y el Dockerfile hace `COPY frontend/ ./frontend/`: los
estáticos quedan *horneados en la imagen* al construirla. Nginx solo hace de
proxy inverso al contenedor.

Consecuencia importante: **copiar archivos al server no publica nada**. Un
`rsync` del frontend deja los archivos en el disco del host, pero el contenedor
lee de `/app/frontend/` dentro de la imagen. Después de tocar el frontend hay
que reconstruir:

```
cd /home/v/cardio && docker compose up -d --build
```

Nota: `frontend/vendor/` va versionado a propósito. `index.html` lo carga con
`<script>` y el Dockerfile copia `frontend/` tal cual, así que si esos archivos
no están en el repo el sitio queda sin soporte de sensor. Solo hay que
regenerarlos (`npm run vendor`) al actualizar los plugins.

Para verificar qué versión está viva de verdad, mira el `last-modified` del
`app.js` servido (`curl -I https://cardio.chiloe.org/app.js`): si es la fecha
del último build y no la de tu último cambio, el deploy no llegó.

**Requisito importante:** Web Bluetooth (y el Wake Lock) solo funcionan sobre
HTTPS o `localhost`, así que el sitio necesita certificado válido para usarse
desde el celular.

Ojo: la app ya no llama al backend para nada (ver "Todo es local" más abajo).
El backend solo sirve los estáticos de la versión web.

## App Android (Capacitor)

La app envuelve el mismo `frontend/` en un WebView nativo. La diferencia real
no es el envoltorio: es que el BLE pasa por el stack nativo de Android en vez
de Web Bluetooth, así que no depende de que Chrome no congele la pestaña.

```
npm run android:install
```

Eso encadena `vendor` → `cap sync` → `gradlew assembleDebug` → `adb install`.
Para solo compilar, `npm run android:build`; el APK queda en
`android/app/build/outputs/apk/debug/app-debug.apk`.

**Requisito de JDK.** Gradle/AGP no soportan JDKs recién salidos, y el default
del sistema va por delante (hoy JDK 26). Los scripts fijan
`JAVA_HOME=/usr/lib/jvm/java-21-openjdk` solo para el build de Android; tu
JDK global no se toca. Si actualizas Arch y cambia esa ruta, hay que ajustarla
en `package.json`. Esto no es una limitación de Capacitor: Flutter, React
Native y Kotlin nativo compilan con el mismo Gradle y tienen el mismo techo.

**Requisito de Node (piso, no techo).** El CLI de Capacitor 8 exige `>=22` y
aborta antes de hacer nada si no se cumple:

```
[fatal] The Capacitor CLI requires NodeJS >=22.0.0
```

Es fácil toparse con esto sin haber tocado nada del proyecto: `~/Repositories/
.mise.toml` pinea `node = "20"` para **todos** los repos que cuelgan de ahí.
Por eso este repo trae su propio `.mise.toml` con node 25, que gana sobre el
del directorio padre y no afecta a los demás proyectos.

Node acá solo corre el CLI de Capacitor y los `cp` de `npm run vendor`; el
build de Android va por Gradle y no lo ve. O sea que el piso de Node y el techo
del JDK son restricciones independientes y hay que satisfacer las dos.

**Permisos.** El plugin BLE aporta los suyos por manifest merger, pero el
`AndroidManifest.xml` corrige dos cosas: marca `BLUETOOTH_SCAN` con
`neverForLocation` y elimina `ACCESS_[FINE|COARSE]_LOCATION`. Filtramos el
escaneo por el servicio Heart Rate, nunca geolocalizamos, y sin eso Android
12+ le pediría al usuario un permiso de ubicación que la app jamás usa. Va de
la mano con `androidNeverForLocation: true` en `platform.js`: si cambias uno,
cambia el otro.

## Todo es local: la app no habla con ningún backend

**No hay llamadas de red en ninguna parte del flujo.** Las sesiones se guardan
en el teléfono, en `frontend/storage.js` sobre `localStorage`. Eso elimina de
un tiro la dependencia de señal (el gimnasio sin cobertura, el modo avión), el
CORS, y el acoplamiento entre desplegar el backend y poder entrenar.

El formato espeja a propósito el esquema SQLite de `backend/main.py`:

```
cardio.index         -> [{id, name, created_at, finished_at}, ...]
cardio.session.<id>  -> {session, series[], readings[]}
```

El índice va aparte para listar sesiones sin deserializar las curvas de BPM,
que son lo pesado. Los ids son el timestamp de creación: únicos para un solo
usuario y ordenables por fecha sin abrir el registro.

Medido: **~34 KB por cada 10 minutos** de sesión, o sea ~100 KB por una de 30
min. Con el límite típico de 5 MB de `localStorage` eso da unas **50 sesiones**
antes de llenarse. Al llenarse, `flushReadings()` devuelve el lote al buffer y
avisa en pantalla en vez de perder datos en silencio; hay que exportar y borrar.

`flushReadings()` sigue escribiendo por lotes cada 5s aunque ahora sea local:
si la app muere a mitad de serie, lo peor que se pierde son 5 segundos.

### Sacar los datos del teléfono

Botón "Exportar historial" en la pantalla de resumen. En la app escribe el JSON
en caché y abre el diálogo de compartir de Android (correo, Drive, Telegram);
en web dispara una descarga normal.

Al lado va una casilla **"Incluir mis datos personales"**, marcada por defecto.
Desmarcada, el JSON sale con `session.profile` en `null` y las curvas y
resúmenes intactos. Existe porque ese archivo se va por el diálogo de compartir:
con edad, peso y perfil hormonal adentro deja de ser una curva de pulso y pasa a
ser un registro de salud identificable. Que sea decisión y no descuido.

### ¿Y el backend?

Sigue existiendo y sirviendo la web, pero **sus endpoints de sesiones ya no los
llama nadie**. Si quieres historial centralizado algún día, el JSON exportado
calza con su esquema sin transformar nada. Si no, se pueden borrar.

## Preferencias recordadas (solo en la app)

En `localStorage`, y solo cuando corre como app — en web se sigue preguntando
todo, porque ahí la puede usar más de una persona:

- `cardio.name` — la app es mono-usuario: el nombre se pregunta una sola vez
  y después se salta esa pantalla. **Para cambiarlo hay que borrar los datos
  de la app** (Ajustes → Apps → BPM Dash → Almacenamiento).
- `cardio.profile` — año de nacimiento, peso, perfil hormonal y VO₂max. A
  diferencia del nombre, este sí se edita desde la app: botón "Editar mis
  datos" en la pantalla de configuración.
- `cardio.config` — la última configuración usada (series, duración, rangos).
  Se guarda **al salir** de la pantalla, no al entrar, así solo se recuerda lo
  que de verdad usaste y no lo que tipeaste y corregiste. Los valores del HTML
  (6 series de 5 min, 132/154/175) quedan como arranque en frío nomás. Las
  zonas de pulso son tan personales como el peso, por eso también va solo en
  la app.
- `cardio.lastSensor` — id y nombre del último sensor. Al llegar a la pantalla
  de conexión se reconecta solo, sin selector. En Android se puede conectar
  directo por `deviceId` sin escanear; en web no, porque Web Bluetooth exige
  pasar por el selector con un gesto del usuario. Si la reconexión falla se
  cae al flujo manual, y el botón "Usar otro sensor" siempre fuerza el
  selector.

## Supuestos de la lógica de series (avísame si quieres otro comportamiento)

**Vocabulario:** la "zona de trabajo" arranca en el segundo valor de config
(`state.yellow`) y en el dial se pinta **amarilla** — el rojo empieza recién en
`redWarn`, en el último cuarto. El código y los mensajes antes le decían "rojo"
a esa zona, que contradecía lo que uno ve en pantalla. Ahora los mensajes dicen
amarillo y el código habla de "zona de trabajo".

- El cronómetro de cada serie solo descuenta mientras el pulso está en la zona
  de trabajo (o por encima). Si baja, el cronómetro se congela hasta volver.
  La comparación es **cruda contra el piso** (`bpm >= yellow`), sin histéresis
  ni confirmación: esos dos filtros son del indicador, no del conteo.

  Contra lo que uno esperaría, sacar los filtros del reloj **no alarga las
  series** en general. En 9 de las 14 series de `data/` la vuelve 3 s más
  rápida, porque la confirmación de 4 lecturas también retrasaba la *entrada*
  a la zona y eso se recupera. Solo se alarga donde de verdad rondaste bajo el
  piso: la peor serie (1ª del 10-ago) habría necesitado 59 s más.

  Verificado contra la sesión del 12-ago, la primera corrida con este cambio:
  las lecturas con `bpm >= 154` dentro del push dan **exactamente 300 en las
  seis series**. Antes daban 303, y esos 3 de más eran justamente la cola de
  la confirmación retrasando la entrada.

  **Lo que esto cuesta en la práctica.** Una serie de 300 s objetivo tarda
  entre 300 y 330 s de reloj *una vez que estás en zona*. Lo que estira la
  sesión no es esto (ver la sección de calentamiento: es la subida, y ahora
  está modelada aparte).
- Antes de cada serie hay una fase de **calentamiento/subida** (ver sección
  propia más abajo). El cronómetro de la serie no existe todavía ahí.
- Al llegar a 0 empieza la fase de recuperación: hay que bajar el pulso hasta
  salir de la zona para habilitar la siguiente serie. Tras la **última** serie
  no hay recuperación: se pasa directo a la cola de 60 s que mide HRR.
- Pasarse del techo rojo dispara el banner de alerta y el triángulo de bajar
  parpadeando, pero el cronómetro de la serie sigue corriendo (sigues en
  esfuerzo, solo te pasaste un poco).
- El cronómetro total corre desde que arrancas hasta que terminas (o le das
  "Terminar"), sin pausas por fase, solo se detiene con el botón "Pausar".

## Estabilidad del indicador (histéresis + confirmación)

El pulso oscila ±2-3 bpm de un segundo a otro. Con una comparación simple
(`bpm >= yellow`) el indicador parpadeaba entre "sube" y "mantén" justo cuando
estás en el borde, que es donde más necesitas leerlo. `updateZoneState()` en
`app.js` aplica dos filtros:

1. **Histéresis** (`HYSTERESIS_BPM = 3`): entrar a la zona requiere alcanzar el
   piso, pero salir requiere caer 3 bpm por debajo. Banda muerta clásica.

   **Solo para el indicador.** Aplicar la histéresis al cronómetro tenía un
   efecto que nadie pidió: el reloj descontaba hasta 151 en vez de 154, más la
   cola de las 4 lecturas de confirmación. Medido sobre `data/`: de 4236 s
   descontados, **150 s eran con el pulso bajo 154, y 80 de ellos exactamente
   en 153**. Ahora el cronómetro compara crudo (`bpm >= yellow`) y la
   histéresis queda donde tiene sentido, que es evitar el parpadeo visual.
2. **Confirmación** (`CONFIRM_READINGS = 4`): el cambio debe sostenerse 4
   lecturas seguidas (~4s) antes de aplicarse.

Las dos hacen falta. Simulando 5 minutos a 1 Hz, cambios de estado en el peor
caso (rondando 3 bpm bajo el umbral con jitter de ±4):

| filtro | 154±3 | 153±3 | 152±3 | 151±4 |
|---|---|---|---|---|
| ninguno | 147 | 148 | 112 | 94 |
| solo histéresis (3) | 1 | 47 | 73 | 75 |
| solo histéresis (5) | 1 | 1 | 1 | 55 |
| histéresis 3 + confirmación 4 | 1 | 1 | 1 | **2** |

La histéresis sola arregla quedarse *justo* en el umbral, pero no rondarlo por
debajo rozándolo: ahí el cruce es real, no ruido, y subir la banda no alcanza.
Un caso de control a 148±4 (claramente fuera) se mantiene en 0, o sea el filtro
no inventa entradas a la zona.

**Excepción a propósito:** la alerta de pasarse del techo rojo salta al
instante, sin esperar confirmación — es un aviso de seguridad y retrasarlo 4s
sería peor que un parpadeo. Lo que sí se confirma es el apagado.

Para el **cronómetro** la derivada sigue descartada: derivar amplifica el ruido,
y ahí la pregunta es "en qué zona estoy". Pero para el **indicador** la
pregunta sí es "hacia dónde voy", y ahí se implementó (ver abajo).

## Anticipación del indicador (tendencia)

**El problema.** Con solo histéresis, estando en 154 y cayendo, el círculo verde
decía "mantén" cuando en 3 segundos ibas a estar fuera de la zona. Medido sobre
los 24 cruces reales bajo 154 de `data/`: la flecha de subir aparecía **5.0 s
después** del cruce (mediana), y en el peor caso **346 s después** — un tramo
entero rondando la banda de histéresis (151-154) con el verde encendido.

**La solución.** `bpmSlope()` en `app.js` ajusta una recta por mínimos cuadrados
sobre los últimos 6 s y proyecta 5 s hacia adelante. Si la proyección sale de la
zona, el indicador pide apretar aunque `inZone` siga siendo verdadero. Ajustar
la recta sobre la ventana entera promedia el jitter en vez de amplificarlo, que
era la objeción a derivar punto a punto.

Resultado: la flecha aparece **3.1 s antes** del cruce (mediana), nunca después.

**Reloj e indicador están separados a propósito**: el reloj responde "dónde
estoy" y compara crudo contra el piso; la flecha responde "qué hago ahora" y usa
histéresis + confirmación + proyección. Consecuencia buscada: en 152 el reloj
está detenido y la flecha te dice que subas, que es el mismo mensaje aunque no
el mismo umbral. La transición de recuperación a la serie siguiente sí usa el
estado filtrado, porque arranca la serie nueva y no debe adelantarse a lo que
muestra el indicador.

**Calibración.** Barrido contra `data/` (~90 min de push, 24 cruces). El ruido
residual real resultó ser **σ=0.31 bpm**, no los ±3 que asumía la simulación de
la histéresis: la banda es mucho más limpia de lo que se creía, así que el
umbral de pendiente puede ser bajo sin leer ruido.

| ventana | horizonte | umbral | cruces anticipados | lead mediana | falsas |
|---|---|---|---|---|---|
| 6 s | 5 s | 0.00 | 12/24 | 6.1 s | 44 |
| **6 s** | **5 s** | **0.10** | **10/24** | **7.5 s** | **30** |
| 6 s | 5 s | 0.15 | 9/24 | 5.9 s | 25 |
| 8 s | 8 s | 0.10 | 10/24 | 8.1 s | 65 |
| 10 s | 5 s | 0.15 | 6/24 | 4.1 s | 21 |

Se eligió la fila marcada: máximo de aciertos con la menor cuenta de falsas
(30 lecturas sueltas en 90 min, o sea 1.7% del tiempo sobre 154). Bajar el
umbral a 0 sumaba 2 aciertos a costa de 47% más falsas. Horizontes de 8-10 s
avisaban antes pero disparaban al doble o triple.

Los ~14 cruces no anticipados igual mejoran: ahí la flecha sale al bajar de 154
en vez de esperar los 151 + 4 lecturas de confirmación.

**Simétrico arriba:** si la proyección se pasa del techo rojo, sale la flecha de
bajar antes de cruzarlo. Sin verificar contra datos — en las dos sesiones de
`data/` el máximo fue 172 y el techo 175, así que no hay un solo cruce que medir.

## Calentamiento: la fase que faltaba

**El hallazgo.** Descomponiendo el reloj de las tres sesiones de `data/`:

| sesión | subida a la zona | push contado | caídas a mitad de serie | recuperación |
|---|---|---|---|---|
| 07-ago | 492 s (16%) | 2413 s (77%) | 32 s (1%) | 215 s (7%) |
| 10-ago | 626 s (24%) | 1718 s (67%) | 100 s (4%) | 138 s (5%) |
| 12-ago | 722 s (27%) | 1800 s (67%) | 51 s (2%) | 113 s (4%) |

Este archivo decía antes que las series se estiran ~40% porque "rondaste bajo
el piso". **Es falso**: eso son 1-4% del reloj. Lo que estira la sesión es el
tiempo de subir hasta el piso al empezar cada serie, y no estaba modelado en
ninguna parte — vivía escondido dentro del push con el cronómetro congelado.

El caso extremo: la serie 1 del 12-ago arrancó en 97 bpm y tardó **5:07** en
tocar 154. Cinco minutos mostrando "05:00" fijo y la barra en 0.0%. Parecía la
peor serie jamás registrada (47% en zona); descontada la subida fue la **más
limpia** de la sesión (29 de 329 lecturas bajo el piso).

Y no pasa solo al principio: las subidas entre series del 12-ago fueron 108,
69, 109, 53 y 76 s.

**La solución.** Fase `warmup` propia antes de cada push. La puerta de salida
es `bpm >= yellow` **crudo**, o sea exactamente la misma condición que arranca
el cronómetro: no hay hueco ni solape, y el conteo no cambia en un solo
segundo. Es contabilidad y honestidad en pantalla, no lógica nueva.

En pantalla el reloj de serie **cuenta hacia arriba** durante la subida, en vez
de mostrar el objetivo congelado. La barra de progreso no se llena: calentar no
es avance de serie.

**El mínimo (solo la primera subida).** `WARMUP_MIN_SEC = 180`, contados
**sobre el piso verde**, no de reloj de pared — con reloj de pared bastaría
dejar el teléfono encima de la máquina. El piso verde ya estaba en la config
marcando justamente "circulación arriba". Las subidas entre series van con
mínimo 0: llegas a ellas en 144-150 bpm, ya estás caliente, y gatearlas sería
puro estorbo.

Contra `data/`, ese mínimo habría mordido en las dos sesiones que arrancaron
con el pulso ya elevado y no en la que partió de reposo:

| sesión | parte en | s sobre 132 en la subida | efecto |
|---|---|---|---|
| 12-ago | 97 bpm | 256 s | no la toca |
| 10-ago | 120 bpm | 164 s | +16 s |
| 07-ago | 109 bpm | 126 s | +54 s |

**Por qué no una fórmula de ritmo.** Tentaba: las dos subidas sin apuro dieron
11.14 y 11.09 bpm/min, idénticas hasta el segundo decimal, y `(154 − bpm₀)/11`
predecía su duración con 1 y 3 s de error. Pero al descomponer la rampa resultó
tener **dos tramos** — un salto rápido (20-37 bpm/min) y un arrastre lento
(3-7 bpm/min) — y el pulso de partida explicaba solo 20-50 s de una diferencia
de 130 s. El ajuste lineal era coincidencia de dos componentes compensándose,
no una constante fisiológica. Un umbral sobre el verde es un solo parámetro y
no finge más precisión de la que hay.

**Efecto lateral bueno:** `avg_bpm` por serie ahora mide solo el push. Antes se
contaminaba con la rampa — la serie 1 del 12-ago figuraba con 147.5 de promedio
cuando su promedio real de trabajo fue 156.2.

## Recuperación de pulso (HRR)

Cuánto baja el pulso en el primer minuto tras parar es un marcador de fitness
reconocido y, a diferencia del VO₂max, **no necesita conocer la carga**: se
mide solo. No es VO₂max ni pretende serlo — es una referencia propia,
comparable entre tus sesiones, sin demografía de por medio.

Va anclado al final de un **push**, nunca al final de una recuperación entre
series: esa ya te dejó en ~147 bpm, que no es un pico y no compararía con nada.
Por eso tras la última serie se salta la recuperación y se entra directo a la
cola de 60 s, con el pulso todavía arriba. Terminar a mano desde un push
también ofrece la cola, porque el ancla es la misma; desde cualquier otra fase
no, mejor no medir que medir otra cosa.

Antes esto era imposible de calcular: las tres sesiones de `data/` cortan seco
en 146-147 bpm, sin una sola lectura después de la última serie.

Si el sensor se cae durante el minuto, `hrr_60_bpm` queda en `null`. No se
inventa.

## Vatios, y por qué importan tanto

Campo opcional por serie, visible **solo en las pausas** (durante el push nadie
va a escribir un número). Se puede dejar en blanco para siempre y todo lo demás
sigue igual.

Vale la pena porque los vatios son **la escala metabólica que a la estimación
por pulso le falta**: 155 bpm no distingue mover 100 W de mover 250 W. Sin esa
escala, alguien tiene que ponerla, y termina poniéndola la demografía (edad,
peso, sexo). Con vatios el cálculo no necesita nada de eso.

No hace falta bajar telemetría ni hacer un protocolo especial: tus series ya son
5 minutos a esfuerzo estable, que es la condición de un test submáximo. Un
número por serie y en un mes tienes decenas de pares (vatios, pulso).

## Calorías

Dos métodos, mostrados **por separado** en el resumen y nunca fundidos en un
número. Fundirlos exigiría inventar cómo se reparte el tiempo sin vatios, y
verlos lado a lado es informativo: si divergen mucho, algo de lo que asumiste no
cuadra.

1. **Por vatios.** Trabajo mecánico → kcal, dividiendo por 4.184 y por la
   eficiencia bruta (23%). De ahí la regla clásica del ciclismo de que los kJ de
   trabajo ≈ las kcal quemadas. Cubre **solo los segundos contados del push**,
   no el calentamiento ni las recuperaciones — por eso da bastante menos que el
   otro método, y el resumen lo dice explícitamente para que los dos números no
   parezcan contradecirse. Además **subestima**: el 23% es de cicloergómetro de
   piernas y el airbike suma brazos, que son menos eficientes. Sesgo
   sistemático: comparar tus sesiones entre sí sigue valiendo.

2. **Por pulso (Keytel et al., 2005).** Integra la curva segundo a segundo, no
   el pulso promedio. Solo cuenta lecturas sobre el piso verde: a 97 bpm la
   ecuación da ~7 kcal/min, varias veces el metabolismo basal real, así que
   aplicarla en reposo sería inventar calorías. En una sesión típica eso deja
   fuera menos del 4% de las lecturas.

**El término de sexo domina.** A 155 bpm y 75 kg las dos ecuaciones difieren
55% (706 vs 456 kcal en 45 min) — más que la banda de error del propio modelo
(±22%). Para comparar: +10 kg mueve 3%, +10 años mueve 3%. Ese es el argumento
de peso para medirse VO₂max o, mejor, usar vatios.

Y no es un dial fisiológico limpio: la ecuación femenina trae **coeficiente de
peso negativo** (más peso → menos calorías), que es absurdo y es artefacto del
ajuste. Las dos se ajustaron por separado. Por eso, sin perfil declarado, el
promedio de ambas es un compromiso aritmético y **no** un modelo intermedio, y
la banda que se muestra es la unión de las dos, no un ±22% sobre el promedio.

## Perfil de usuario

Pantalla 1, antes de la config. **Solo el nombre es obligatorio**; lo demás
alimenta las calorías, que simplemente no se muestran si falta. Se edita después
desde la pantalla de configuración ("Editar mis datos"), porque el peso cambia y
el VO₂max aparece cuando te lo mides.

- **Año de nacimiento, no edad.** La edad se pudre sola y este perfil se guarda
  una vez y se relee durante años.
- **Perfil hormonal actual**, no "sexo". El coeficiente es un sustituto de
  hemoglobina y masa magra; sexo entró en la regresión porque correlaciona con
  eso, no porque el cuerpo consulte la partida de nacimiento. Lo relevante es el
  estado hormonal de hoy: la hemoglobina se mueve al rango del nuevo perfil en
  los primeros ~3-12 meses de terapia, la masa magra tarda 1-3 años. Hay opción
  de no responder, y ahí se promedian ambas ecuaciones con banda más ancha.
- **VO₂max opcional, con fuente.** La fuente es la que decide si sirve: de
  ergoespirometría o test de campo sí; **de tabla por edad y sexo no**, porque
  sería meter por otra puerta el mismo dato que estamos tratando de no suponer.

El perfil se **congela dentro de cada sesión** al crearla (`session.profile`).
Si no, cambiar tu peso hoy reescribiría las calorías de julio — y justo lo
confiable de estas estimaciones es comparar sesiones entre sí, comparación que
se rompe si el pasado se recalcula.

El ±22% de Keytel es el error *dentro* de la población donde se ajustó. Fuera de
ella (en transición, post-menopausia, muy entrenado) el error no es 22%: es
desconocido y mayor. La app lo dice al lado del número.

## Datos de referencia (`data/`)

Tres sesiones reales exportadas, usadas para calibrar todo lo de arriba.
Muestreo real: **1 lectura/s** (mediana 0.99 s, máx 1.2 s, cero huecos >3 s). Si
tocas los parámetros de tendencia, de histéresis o del calentamiento, revalida
contra estos archivos antes de creerle a una simulación.

Hay un arnés de replay que carga `frontend/*.js` con un DOM mínimo y les da de
comer las lecturas grabadas, para probar la máquina de estados completa contra
datos reales sin tocar un teléfono. Ojo con dos artefactos suyos: los archivos
viejos no tienen cola post-esfuerzo (hay que pegarle una sintética para probar
el HRR), y en cuanto el mínimo de calentamiento retrasa el arranque, todo lo
que sigue se corre y las fases dejan de calzar con las grabadas.

El 07-ago y el 10-ago son **anteriores** al cambio de histéresis/cronómetro; el
12-ago es la primera sesión corrida con el cronómetro crudo. Al comparar
`actual_push_sec` contra las lecturas, esa diferencia importa.

## Datos guardados por sesión
Nombre, config (series/duración/rangos), curva completa de BPM (con fase y
serie a la que pertenece cada lectura) y resumen por serie (máx/promedio,
duración objetivo). Endpoints en `backend/main.py`; `GET /api/sessions/{id}`
devuelve todo para graficar después si quieres armar un historial.

Campos agregados después del primer diseño, que **los exports viejos no
tienen** (si analizas `data/` a mano, ojo con esto):

- `session.profile` — snapshot demográfico. `null` en los tres archivos viejos.
- `session.hrr_60_bpm` / `hrr_start_bpm` — recuperación de pulso. `null` si el
  sensor se cayó o si terminaste desde una fase sin ancla válida.
- `series[].warmup_sec` — segundos de subida antes de esa serie. En los
  archivos viejos hay que reconstruirlo como "cabeza del push bajo el piso".
- `series[].watts` — opcional, `null` mientras no lo llenes.
- `readings[].phase` — ahora también toma los valores `warmup` y `cooldown`.
  En SQLite la columna ya era texto, así que no hay migración.

## Sensor / dispositivo
Sensores BLE que expongan el Heart Rate Service estándar (0x180D) — la
mayoría de bandas de pecho y relojes lo soportan.

- **App Android:** stack BLE nativo. Es el camino recomendado.
- **Web:** Chrome/Edge en Android, vía Web Bluetooth. Sigue funcionando igual
  que antes, pero sujeto a que Chrome congele la pestaña en segundo plano.
  Requiere HTTPS o `localhost`.
- **iOS:** no aplica en web (Safari no tiene Web Bluetooth). La app sí podría
  cubrirlo a futuro: Capacitor soporta iOS y el plugin BLE también, pero eso
  no está montado todavía.

**Una sola app a la vez.** Casi todas las bandas aceptan una única conexión
GATT; si tu app tradicional (Polar Flow, Wahoo, Strava…) tiene el sensor
tomado, `requestDevice()` no lo va a ver o va a fallar al conectar. Cierra la
otra app *de verdad* (matarla, no solo mandarla al fondo) antes de conectar
aquí. Excepción: la Polar H10 acepta 2 conexiones simultáneas.

## Pantalla encendida
`app.js` llama a `Platform.keepAwake()` al arrancar el entrenamiento y lo
repite en cada `visibilitychange`. Sin esto Android apaga la pantalla y los
cronómetros se atrasan. El cronómetro total se calcula por reloj de pared para
sobrevivir a eso; el de serie no (sin lecturas de BPM no se puede saber si
estuviste en la zona, así que se congela).

En la **app** es un flag nativo de ventana y aguanta bien. En **web** es el
Screen Wake Lock, que se pierde al bloquear o minimizar — por eso se repide en
cada `visibilitychange`, y aun así conviene subir el timeout de pantalla del
teléfono como respaldo y no cambiar de app a mitad de serie: Chrome puede
congelar la pestaña entera pasados unos minutos y se corta la recepción de
BPM. Esa fragilidad es justamente lo que motivó la app.

## Barra de progreso de la sesión

Bajo el mensaje de zona, un segmento por serie: llenas las completadas, parcial
la que estás corriendo (con halo azul para ubicarla), vacías las que faltan. En
recuperación el segmento va lleno pero azul, el mismo color que la flecha de
bajar; en calentamiento va vacío con halo amarillo.

**Máximo 3 por fila.** Con el default de 6, repartir todo a lo ancho dejaba los
segmentos flacos y el relleno parcial del que está en curso costaba leerlo de
reojo. Los segmentos llevan ancho fijo de un tercio y no `flex: 1`, si no la
última fila incompleta estiraría los suyos hasta llenar el ancho y parecerían
series más largas; así una fila de 2 queda alineada a la izquierda y con
segmentos del mismo tamaño, que es lo que hace legible el "me faltan 2".

El costo es que crece hacia abajo: 20 series serían 7 filas. Con las cuentas
habituales (5-8) son 2 o 3 y se paga barato.

Debajo va el porcentaje total con un decimal. Se suma de los mismos porcentajes
que pintan los segmentos, no se recalcula aparte: así el número no puede
discrepar de la barra.

Ojo con qué mide: es avance de *push*, no de reloj. Como el cronómetro se
congela fuera de zona, ir en 50.0% no significa que vayas por la mitad del
tiempo que te va a tomar la sesión (ver arriba: las series se estiran ~40%).

## Pendiente si lo quieres
- Pantalla de historial de sesiones pasadas (el backend ya guarda todo, falta
  la vista). Con `warmup_sec`, `watts` y `hrr_60_bpm` acumulándose, esta pasó a
  ser la más útil de la lista: son métricas de tendencia y una sola sesión no
  dice nada.
- Recta pulso-vatios a partir de los pares acumulados, que es el camino a un
  VO₂max estimado sin ir a un laboratorio. Faltan datos: hay que llenar el
  campo de vatios unas cuantas sesiones primero.
- Revalidar la calibración de la tendencia. La tabla de más arriba se ajustó
  contra el 07 y el 10-ago, y el 12-ago corrió mucho más pegado al piso
  (margen mediano de +3 a +5 bpm sobre 154, máximos de 159-162 contra
  166-172). La flecha de subir se enciende el 5.7% del tiempo en zona, contra
  ~1.7% en las sesiones con que se calibró.
- El techo rojo (175) **no se ha cruzado nunca** en 3 sesiones y 20 series;
  máximo histórico 172. La anticipación simétrica hacia arriba sigue sin un
  solo dato real que la valide.
- Sonido además del banner visual para la alerta de sobrepasar rojo.
