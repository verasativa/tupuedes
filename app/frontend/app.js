"use strict";

/* ------------------------------------------------------------------ *
 * Config
 * ------------------------------------------------------------------ */

// La app no habla con ningún backend: todo se guarda en el teléfono, en
// storage.js. Los UUIDs del sensor viven en platform.js.

/* ------------------------------------------------------------------ *
 * Estado global
 * ------------------------------------------------------------------ */

/**
 * Lo que dura una sesión y nada más. Sale aparte porque "Nuevo entrenamiento"
 * dejó de ser `location.reload()`: sin recargar el documento hay que saber
 * exactamente qué se borra y qué sobrevive. Sobreviven el nombre, el perfil,
 * la configuración y el sensor; se va todo lo demás.
 */
function freshSession() {
  return {
    sessionId: null,

    started: false,
    paused: false,
    finished: false,

    // La máquina de fases vive en core/cardio/fases.js. Los campos de abajo son
    // un ESPEJO de su estado: los lee el DOM y los leen los tests, y mantenerlos
    // es lo que permitió mover la lógica sin reescribir la pantalla. Cuando la
    // pantalla lea la máquina directamente, el espejo sobra.
    maquina: null,

    totalElapsedSec: 0,
    seriesIndex: 1, // 1-based
    phase: "warmup", // 'warmup' | 'push' | 'recovery' | 'cooldown' | 'done'
    remainingPushSec: 0,
    recoveryElapsedSec: 0,

    // Calentamiento / subida a la zona antes de cada serie.
    warmupElapsedSec: 0, // reloj de pared, lo que se muestra
    warmupAboveGreenSec: 0, // lo que abre la puerta del calentamiento
    warmupMinSec: 0, // 0 en las series 2+: ahí solo se etiqueta, no se exige

    // Cola post-esfuerzo para medir recuperación de pulso.
    cooldownRemainingSec: 0,
    hrrStartBpm: null,
    hrr60: null,

    currentBpm: null,
    overLimit: false,
    inZone: false, // en zona de trabajo, filtrado (ver updateZoneState)
    sensorConnected: false,

    // La histéresis y la confirmación viven en core/cardio/zonas.js; acá sólo
    // queda el resultado, que es lo que mira el resto de la pantalla.
    zonas: null,
    // Ventana corta de lecturas para estimar hacia dónde va el pulso.
    tendencia: null,

    // buffer para mandar al backend en batch
    pendingReadings: [],

    // resumen para pantalla final
    seriesSummaries: [],

    tickIntervalId: null,
    flushIntervalId: null,
    sessionStartMs: null,
    pausedAtMs: null,
    pausedAccumMs: 0,
  };
}

const state = {
  name: "",
  deviceName: null,
  seriesCount: 6,
  seriesDurationSec: 300,
  green: 132, // piso verde (bajo esto el dial va sin color)
  yellow: 154, // piso amarillo == zona de trabajo (aquí corre el cronómetro)
  red: 175, // techo de trabajo; pasarse de aquí dispara la alerta
  redWarn: 170, // piso del tramo rojo segmentado ("ya casi te pasas")
  gaugeMin: 100,
  gaugeMax: 185,

  profile: null, // {birth_year, weight_kg, hormonal, vo2max, vo2max_source}

  // Qué protocolo entrena. La pantalla de entrenamiento es la misma para los
  // dos; lo que cambia son tres decisiones de la máquina y los textos.
  modo: "cardio", // 'cardio' | 'hiit'
  // ¿Se va a conectar para entrenar, o sólo a administrar la banda? Decide si
  // la pantalla de conexión muestra el botón de Empezar.
  rumboEntrenamiento: false,
  hiit: null,     // {intervalos, trabajoSec, puertaRecuperacion, techo}

  ...freshSession(),
};

/* ------------------------------------------------------------------ *
 * Pantalla encendida
 *
 * Sin esto Android apaga la pantalla a mitad de serie y el cronómetro se
 * atrasa. En la app nativa el flag no se pierde solo; en web el Screen Wake
 * Lock sí se cae al minimizar o bloquear, así que hay que repedirlo cada vez
 * que la pestaña vuelve a estar visible.
 * ------------------------------------------------------------------ */

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.started && !state.finished) Platform.keepAwake();
  // Android suspende el AudioContext al mandar la app atrás y no lo reanuda
  // solo: sin esto el resto de la sesión transcurre en silencio.
  Sonido.reanudar();
});

/* ------------------------------------------------------------------ *
 * Navegación entre pantallas
 * ------------------------------------------------------------------ */

// Quién es cada pantalla y qué pasa al salir de ella. El resto de este archivo
// sólo llama a Nav.go / Nav.back: la barra superior, el botón físico de Android
// y el "Nuevo entrenamiento" pasan todos por acá.
Nav.on("screen-home", { bar: false });
Nav.on("screen-settings", { title: "Ajustes", enter: refreshSettingsMenu });
Nav.on("screen-reps-advanced", { title: "Reps · avanzado" });
Nav.on("screen-sessions", { title: "Sesiones", enter: renderSessions });
Nav.on("screen-reps-summary", { title: "Reps" });
Nav.on("screen-about", { title: "Acerca de" });

/**
 * El mismo formulario sirve para dos cosas, y lo que las distingue es de dónde
 * llegaste — que la pila ya sabe, sin que nadie tenga que pasar un flag.
 * Viniendo del home es el primer paso del asistente de cardio y sigue a la
 * configuración; desde Ajustes o desde el propio asistente es una edición y
 * vuelve a donde estabas.
 */
// Sólo por la procedencia, no por si ya hay nombre: para cuando corre el botón
// el nombre acaba de asignarse, y mirarlo daría siempre "no es onboarding".
// Desde el home sólo se llega acá por la tile de Cardio sin nombre guardado;
// la de Ajustes va a screen-settings.
const perfilEsOnboarding = () => Nav.under === "screen-home";

Nav.on("screen-profile", {
  title: "Mis datos",
  enter: () => {
    document.getElementById("btn-profile-next").textContent = perfilEsOnboarding()
      ? "Siguiente"
      : "Listo";
  },
});
Nav.on("screen-config", { title: "Configura tu entrenamiento" });
Nav.on("screen-hiit", { title: "Configura tus intervalos", enter: llenarFormHiit });
// La misma pantalla sirve de compuerta del asistente de cardio y de destino
// del chip de la barra. Lo que cambia es si ofrece empezar a entrenar: llegando
// desde el chip, "Empezar entrenamiento" no significa nada.
Nav.on("screen-connect", {
  title: "Sensor",
  enter: () => {
    // Antes esto se deducía del origen (`Nav.under === "screen-config"`), y por
    // eso HIIT y la evaluación llegaban sin botón de Empezar: entran desde otra
    // pantalla. Quien manda a conectar COMO PASO PREVIO A ENTRENAR lo declara;
    // el chip de la barra y Ajustes › Sensor no, porque ahí conectar es el fin
    // y no un trámite.
    document.getElementById("btn-start").hidden = !state.rumboEntrenamiento;
    // Con banda ya emparejada se intenta sola: llegas acá porque el intento de
    // fondo falló, o porque nunca la habías emparejado. En el primer caso lo
    // que hace falta es reintentar, no volver a elegirla de una lista.
    autoConnectSavedSensor();
  },
});
Nav.on("screen-summary", { title: "Resumen" });

// Salir del entrenamiento por atrás es lo mismo que apretar Terminar, así que
// pregunta lo mismo. Sin esta guarda, el botón del teléfono abandonaba la
// sesión a medias y sin cerrarla.
Nav.on("screen-main", {
  title: "Entrenamiento",
  guard: () => state.finished || confirm("¿Terminar el entrenamiento ahora?"),
  leave: () => {
    if (!state.finished) finishTraining({ silent: true });
  },
});

/* ------------------------------------------------------------------ *
 * Pantalla 1: perfil
 *
 * La app es mono-usuario: se pregunta una sola vez y queda recordado, así no
 * hay que reescribirlo en cada entrenamiento. En web se sigue preguntando
 * siempre, porque ahí sí puede usarla más de una persona y no queremos
 * dejarle el peso y la edad de uno al siguiente que abra el sitio.
 *
 * Solo el nombre es obligatorio. Lo demás alimenta la estimación de calorías,
 * que simplemente no se muestra si falta: nadie queda trabado acá por no
 * querer declarar su peso.
 * ------------------------------------------------------------------ */

const NAME_KEY = "cardio.name";

function readProfileForm() {
  const num = (id) => {
    const v = parseFloat(document.getElementById(id).value);
    return Number.isFinite(v) ? v : null;
  };
  return {
    // Año de nacimiento y no edad: la edad se pudre sola con el tiempo, y
    // este perfil se guarda una vez y se relee durante años.
    birth_year: num("input-birth-year"),
    weight_kg: num("input-weight"),
    hormonal: document.getElementById("input-hormonal").value,
    vo2max: num("input-vo2max"),
    vo2max_source: document.getElementById("input-vo2max-source").value || null,
  };
}

function fillProfileForm(p) {
  document.getElementById("input-name").value = state.name || "";
  if (!p) return;
  const set = (id, v) => {
    if (v != null) document.getElementById(id).value = v;
  };
  set("input-birth-year", p.birth_year);
  set("input-weight", p.weight_kg);
  set("input-hormonal", p.hormonal || "unknown");
  set("input-vo2max", p.vo2max);
  set("input-vo2max-source", p.vo2max_source || "");
}

document.getElementById("btn-profile-next").addEventListener("click", () => {
  const val = document.getElementById("input-name").value.trim();
  if (!val) {
    alert("Escribe tu nombre para continuar.");
    return;
  }
  state.name = val;
  state.profile = readProfileForm();

  if (Platform.isNative) {
    localStorage.setItem(NAME_KEY, val);
    Profile.save(state.profile);
  }
  // Sólo el onboarding avanza. Editando —desde Ajustes o desde el propio
  // asistente— se vuelve a donde estabas: mandar a la configuración a alguien
  // que entró a corregirse el peso es exactamente el problema que esto arregla.
  if (perfilEsOnboarding()) {
    // replace y no push: ya diste tu nombre, el atrás desde la configuración
    // va al home y no de vuelta al formulario que acabas de llenar.
    // Y respeta desde qué módulo entraste: los dos comparten este formulario.
    if (state.modo === "hiit" && state.evaluacionPendiente) {
      state.evaluacionPendiente = false;
      arrancarEvaluacion();
      return;
    }
    Nav.go(state.modo === "hiit" ? "screen-hiit" : "screen-config", { replace: true });
  } else {
    Nav.back();
  }
});

// El peso cambia con los meses y el VO₂max aparece después de medírselo: si el
// perfil se pregunta una sola vez, tiene que haber una vía de vuelta.
document.getElementById("btn-edit-profile").addEventListener("click", () => {
  fillProfileForm(state.profile);
  Nav.go("screen-profile");
});

/**
 * Arranque: si ya sabemos quién es, saltamos derecho a la configuración.
 * Para cambiar el nombre hay que borrar los datos de la app; el resto del
 * perfil se edita desde la pantalla de configuración.
 */
function bootstrap() {
  // Fuera del if: la config se rellena aunque todavía no sepamos el nombre,
  // porque igual vas a pasar por esa pantalla.
  fillConfigForm();

  const savedName = Platform.isNative ? localStorage.getItem(NAME_KEY) : null;
  if (savedName) {
    state.name = savedName;
    state.profile = Profile.load();
  }
  // Ya no se salta a la configuración: con más de un módulo, el arranque
  // aterriza en la pantalla de módulos y cada uno decide su propia entrada.
}

document.getElementById("tile-cardio").addEventListener("click", () => {
  state.modo = "cardio";
  // La reconexión sale en segundo plano y sin await: son unos segundos que se
  // gastan mientras eliges series y zonas, en vez de hacerte esperar mirando
  // una pantalla de conexión. Si falla, la compuerta de Empezar lo resuelve.
  if (Platform.savedSensor() && !HR.connected) {
    HR.connect({ useSaved: true }).catch(() => {});
  }
  Nav.go(state.name ? "screen-config" : "screen-profile");
});

/**
 * HIIT comparte el asistente con cardio hasta la pantalla de configuración:
 * el perfil es el mismo y el sensor es el mismo. Lo único propio es qué
 * pantalla de umbrales se abre, y eso lo decide `state.modo`.
 */
/**
 * Evaluación: un toque y queda todo armado.
 *
 * No pide configurar nada porque su gracia es no tener que acordarse de nada.
 * Los tres bloques, su orden y sus descansos viven en `PLAN_EVALUACION`.
 */
document.getElementById("tile-evaluacion").addEventListener("click", () => {
  if (!state.name) {
    state.modo = "hiit";
    state.evaluacionPendiente = true;
    Nav.go("screen-profile");
    return;
  }
  if (Platform.savedSensor() && !HR.connected) {
    HR.connect({ useSaved: true }).catch(() => {});
  }
  arrancarEvaluacion();
});

function arrancarEvaluacion() {
  const edad = Profile.ageAt(state.profile);
  const techo = Profile.fcMaxEstimada(edad) || 180;

  state.modo = "hiit";
  state.hiit = {
    evaluacion: true,
    plan: PLAN_EVALUACION,
    intervalos: PLAN_EVALUACION.length,
    techo,
    descansoModo: "plan",
  };
  state.seriesCount = PLAN_EVALUACION.length;
  state.seriesDurationSec = PLAN_EVALUACION[0].trabajoSec;
  state.green = 132;
  state.yellow = 154;
  state.red = techo;
  state.redWarn = techo - 5;
  state.gaugeMin = 90;
  state.gaugeMax = techo + 10;
  seguirAEntrenar();
}

document.getElementById("tile-hiit").addEventListener("click", () => {
  if (Platform.savedSensor() && !HR.connected) {
    HR.connect({ useSaved: true }).catch(() => {});
  }
  state.modo = "hiit";
  Nav.go(state.name ? "screen-hiit" : "screen-profile");
});

// Los datos de perfil dejaron de ser exclusivos de cardio: el peso y la edad
// sirven a cualquier módulo, así que se editan desde los ajustes generales.
/**
 * La banda queda conectada entre módulos, así que hay que poder verla y
 * soltarla desde algún lado. Éste es ese lado.
 */
function refreshHrStatus() {
  const conectado = Boolean(window.HR && HR.connected);

  // El chip de la barra: visible siempre que haya barra, encendido sólo con
  // banda. Que se vea apagado es parte del punto — es la vía para conectarla.
  const chip = document.getElementById("appbar-hr");
  if (chip) {
    chip.hidden = false;
    chip.classList.toggle("on", conectado);
    document.getElementById("appbar-hr-bpm").textContent =
      conectado && HR.bpm != null ? String(HR.bpm) : "--";
    chip.setAttribute(
      "aria-label",
      conectado ? `Banda conectada${HR.bpm != null ? `, ${HR.bpm} pulsaciones` : ""}` : "Conectar banda"
    );
  }

  // El home no tiene barra, así que ahí el estado sigue yendo en su línea.
  // Sólo se rearma estando en el home: es innerHTML, y reescribirlo cada dos
  // segundos desde otra pantalla no le sirve a nadie.
  if (Nav.current !== "screen-home") return;
  const el = document.getElementById("hr-status");
  if (!conectado) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `Sensor conectado${HR.bpm != null ? ` · ${HR.bpm} bpm` : ""} — ` +
    `<button class="link-btn" id="btn-hr-off" style="display:inline;padding:0">soltar</button>`;
  document.getElementById("btn-hr-off").addEventListener("click", async () => {
    await HR.disconnect();
    refreshHrStatus();
  });
}

// Tocar el chip lleva a la pantalla de sensor, desde cualquier módulo.
document.getElementById("appbar-hr").addEventListener("click", () => {
  state.rumboEntrenamiento = false;
  Nav.go("screen-connect");
});
// El chip sigue a las lecturas y a los cambios de pantalla. El sondeo queda
// sólo para el home, que muestra el bpm y no tiene barra que actualizar.
HR.subscribe(() => refreshHrStatus());
document.addEventListener("nav:paint", () => refreshHrStatus());
setInterval(() => {
  if (Nav.current === "screen-home") refreshHrStatus();
}, 2000);

for (const b of document.querySelectorAll(".btn-home")) {
  b.addEventListener("click", () => Nav.home());
}

document.getElementById("tile-settings").addEventListener("click", () => {
  Nav.go("screen-settings");
});

/** El submenú dice de un vistazo qué hay conectado, sin tener que entrar. */
function refreshSettingsMenu() {
  document.getElementById("set-sensor-sub").textContent =
    window.HR && HR.connected ? `conectado · ${HR.name || "banda"}` : "banda de pulso";
}

document.getElementById("set-profile").addEventListener("click", () => {
  fillProfileForm(state.profile);
  Nav.go("screen-profile");
});
document.getElementById("set-sensor").addEventListener("click", () => {
  state.rumboEntrenamiento = false;
  Nav.go("screen-connect");
});
document.getElementById("set-sessions").addEventListener("click", () => {
  Nav.go("screen-sessions");
});
document.getElementById("set-reps").addEventListener("click", () => {
  Nav.go("screen-reps-advanced");
});
document.getElementById("set-about").addEventListener("click", () => {
  Nav.go("screen-about");
});
for (const id of ["btn-summary-sessions", "btn-reps-sessions"]) {
  document.getElementById(id).addEventListener("click", () => Nav.go("screen-sessions"));
}

/* ------------------------------------------------------------------ *
 * Pantalla 2: configuración
 *
 * Se recuerda la última usada, igual que el nombre y el sensor: entrenas
 * siempre lo mismo, y los rangos son tuyos — reescribir 132/154/175 en cada
 * sesión es puro trámite. Los valores del HTML son solo el arranque en frío.
 *
 * Solo en la app, por la misma razón que el resto: en web la puede usar más de
 * una persona y las zonas de pulso son tan personales como el peso.
 * ------------------------------------------------------------------ */

const CONFIG_KEY = "cardio.config";

function saveConfig() {
  if (!Platform.isNative) return;
  try {
    localStorage.setItem(
      CONFIG_KEY,
      JSON.stringify({
        series_count: state.seriesCount,
        series_duration_sec: state.seriesDurationSec,
        green: state.green,
        yellow: state.yellow,
        red: state.red,
      })
    );
  } catch (err) {
    // Que no se recuerde la config no es motivo para no dejarte entrenar.
    console.error("No se pudo guardar la configuración", err);
  }
}

/** La config de cardio tal cual está guardada, o null. La usa HIIT para
 *  preferir un piso verde que ya elegiste antes que uno de fórmula. */
function leerConfigGuardada() {
  try {
    const crudo = localStorage.getItem(CONFIG_KEY);
    return crudo ? JSON.parse(crudo) : null;
  } catch {
    return null;
  }
}

/** La config de cardio tal cual está guardada, o null. La usa HIIT para
 *  preferir un piso verde que ya elegiste antes que uno salido de una fórmula. */
function leerConfigGuardada() {
  try {
    const crudo = localStorage.getItem(CONFIG_KEY);
    return crudo ? JSON.parse(crudo) : null;
  } catch {
    return null;
  }
}

function fillConfigForm() {
  if (!Platform.isNative) return;
  let cfg;
  try {
    cfg = JSON.parse(localStorage.getItem(CONFIG_KEY) || "null");
  } catch (err) {
    console.error("Config guardada corrupta", err);
    return;
  }
  if (!cfg) return;

  document.getElementById("input-series").value = cfg.series_count;
  document.getElementById("input-duration").value = cfg.series_duration_sec / 60;
  document.getElementById("input-green").value = cfg.green;
  document.getElementById("input-yellow").value = cfg.yellow;
  document.getElementById("input-red").value = cfg.red;
}

document.getElementById("btn-config-next").addEventListener("click", () => {
  const series = parseInt(document.getElementById("input-series").value, 10);
  const minutes = parseFloat(document.getElementById("input-duration").value);
  const green = parseInt(document.getElementById("input-green").value, 10);
  const yellow = parseInt(document.getElementById("input-yellow").value, 10);
  const red = parseInt(document.getElementById("input-red").value, 10);

  if (!series || series < 1) return alert("Cantidad de series inválida.");
  if (!minutes || minutes <= 0) return alert("Duración inválida.");
  if (!(green < yellow && yellow < red)) {
    return alert("Los rangos deben ser crecientes: verde < amarillo < rojo.");
  }

  state.seriesCount = series;
  state.seriesDurationSec = Math.round(minutes * 60);
  state.green = green;
  state.yellow = yellow;
  state.red = red;
  // 10 bpm de aire sobre el techo rojo, redondeado al múltiplo de 5 de arriba
  // (las marcas menores van cada 5, así el dial siempre cierra en una marca).
  // Con el techo por defecto de 175 el dial llega a 185.
  state.gaugeMax = Math.ceil((red + 10) / 5) * 5;
  // El tramo rojo segmentado ocupa el último cuarto de la zona de trabajo:
  // con los valores por defecto (154/175) cae en 170, justo antes del techo.
  state.redWarn = Math.round(red - (red - yellow) * 0.25);
  state.remainingPushSec = state.seriesDurationSec;

  // Al salir de la pantalla, no al entrar: así solo se recuerda lo que de
  // verdad usaste, no lo que tipeaste y corregiste.
  saveConfig();

  // Conectar dejó de ser un paso del asistente y pasó a ser una compuerta.
  seguirAEntrenar();
});

/* ------------------------------------------------------------------ *
 * Pantalla 2b: configuración de HIIT
 *
 * El formulario nunca aparece en blanco: si no hay nada guardado, los umbrales
 * se calculan del perfil y la nota de abajo dice de dónde salieron. Que el
 * número venga con su procedencia es lo que permite discutirlo — un techo
 * derivado que nadie mira es exactamente lo que no queremos.
 * ------------------------------------------------------------------ */

function llenarFormHiit() {
  const cfg = Hiit.cargar();
  const { techo, puerta, edad } = Hiit.calcular(state.profile, leerConfigGuardada());

  const puertaFinal = cfg.puertaRecuperacion ?? puerta;
  const techoFinal = cfg.techo ?? techo;

  const modoDescanso = cfg.descansoModo || "puerta";
  document.getElementById("input-hiit-descanso-modo").value = modoDescanso;
  document.getElementById("input-hiit-descanso").value = cfg.descansoSec ?? 180;
  pintarCamposDescanso();

  document.getElementById("input-hiit-intervalos").value = cfg.intervalos;
  document.getElementById("input-hiit-trabajo").value = cfg.trabajoSec;
  document.getElementById("input-hiit-puerta").value = puertaFinal ?? "";
  document.getElementById("input-hiit-techo").value = techoFinal ?? "";

  document.getElementById("hiit-puerta-nota").textContent =
    cfg.puertaRecuperacion != null
      ? "El descanso dura hasta que bajes de aquí. Más baja, descanso más largo."
      : puerta != null
        ? `Sugerido: ${puerta} bpm. Más baja, descanso más largo.`
        : "Completa tus datos para que lo calculemos.";

  document.getElementById("hiit-techo-nota").textContent =
    techo != null && edad
      ? `Estimado en ${techo} bpm para ${edad} años (Tanaka). Es una estimación con ±7 bpm de dispersión: ajústalo si lo conoces.`
      : "Completa tu año de nacimiento para estimarlo.";
}

function guardarConfigHiit() {
  const num = (id) => parseInt(document.getElementById(id).value, 10);
  const intervalos = num("input-hiit-intervalos");
  const trabajoSec = num("input-hiit-trabajo");
  const puertaRecuperacion = num("input-hiit-puerta");
  const techo = num("input-hiit-techo");
  const descansoModo = document.getElementById("input-hiit-descanso-modo").value;
  const descansoSec = num("input-hiit-descanso");

  if (!intervalos || intervalos < 1) return alert("Cantidad de intervalos inválida.");
  if (!trabajoSec || trabajoSec < 10) return alert("El intervalo debe durar al menos 10 segundos.");
  if (!techo) return alert("Falta el techo de seguridad.");
  if (descansoModo === "puerta") {
    if (!puertaRecuperacion) return alert("Falta la puerta de recuperación.");
    if (puertaRecuperacion >= techo) {
      return alert("La puerta de recuperación tiene que estar por debajo del techo.");
    }
  } else if (!descansoSec || descansoSec < 10) {
    return alert("El descanso fijo debe ser de al menos 10 segundos.");
  }

  state.hiit = { intervalos, trabajoSec, puertaRecuperacion, techo, descansoModo, descansoSec };
  Hiit.guardar(state.hiit);

  // La pantalla de entrenamiento es la de cardio y lee estos campos, así que
  // acá se traducen los umbrales de HIIT a los que esa pantalla entiende.
  state.seriesCount = intervalos;
  state.seriesDurationSec = trabajoSec;
  state.green = puertaRecuperacion;
  state.yellow = puertaRecuperacion;
  state.red = techo;
  state.redWarn = Math.max(puertaRecuperacion + 1, techo - 5);
  state.gaugeMin = Math.max(60, puertaRecuperacion - 40);
  state.gaugeMax = techo + 10;

  seguirAEntrenar();
}

/** Sólo se ve el campo del modo elegido: dos umbrales a la vista, uno de ellos
 *  inerte, es una invitación a configurar el que no manda. */
function pintarCamposDescanso() {
  const fijo = document.getElementById("input-hiit-descanso-modo").value === "fijo";
  document.getElementById("hiit-campo-puerta").classList.toggle("hidden", fijo);
  document.getElementById("hiit-campo-fijo").classList.toggle("hidden", !fijo);
}

document.getElementById("input-hiit-descanso-modo").addEventListener("change", pintarCamposDescanso);
document.getElementById("btn-hiit-next").addEventListener("click", guardarConfigHiit);

/**
 * Siguiente paso hacia el entrenamiento: conectar, o arrancar si ya hay banda.
 *
 * Con la banda puesta —por ejemplo si vienes de reps— la pantalla de conexión
 * no aporta nada y el asistente baja un paso. Lo usan los tres módulos, que es
 * lo que evita que uno se olvide de alguna de las dos cosas.
 */
function seguirAEntrenar() {
  state.rumboEntrenamiento = true;
  if (HR.connected) {
    startTraining();
    return;
  }
  Nav.go("screen-connect");
}

/* ------------------------------------------------------------------ *
 * Pantalla 3: conexión Bluetooth
 * ------------------------------------------------------------------ */

// El botón siempre abre el selector: es la vía para cambiar de sensor cuando
// ya hay uno recordado.
// No borramos el recordado acá: si abres el selector y cancelas, te quedarías
// sin ninguno. Conectar con éxito ya sobrescribe el guardado de todas formas.
document.getElementById("btn-connect").addEventListener("click", () => {
  connectBluetooth({ useSaved: false });
});
document.getElementById("btn-start").addEventListener("click", startTraining);

/**
 * Al llegar a la pantalla de conexión, si ya conocemos un sensor lo tomamos
 * solo, sin selector. Si falla (apagado, fuera de rango, o lo cambiaste) se
 * cae de vuelta al flujo manual en vez de dejar la pantalla trabada.
 */
async function autoConnectSavedSensor() {
  const saved = Platform.savedSensor();
  const btn = document.getElementById("btn-connect");
  if (!saved) {
    btn.textContent = "🔗 Conectar por Bluetooth";
    return;
  }

  btn.textContent = "Usar otro sensor";
  const ok = await connectBluetooth({ useSaved: true, quiet: true });
  if (!ok) {
    document.getElementById("connect-status").textContent =
      `No se pudo reconectar a ${saved.name}. ¿Está encendido y cerca? ` +
      `Reintenta o elige otro sensor.`;
  }
}

/**
 * Cardio ya no abre la conexión por su cuenta: se la pide a HR, que es el único
 * que habla con Platform. Las lecturas y los cambios de estado llegan por las
 * suscripciones de más abajo, no por callbacks de esta llamada.
 */
async function connectBluetooth({ useSaved = false, quiet = false } = {}) {
  const statusEl = document.getElementById("connect-status");
  const saved = useSaved ? Platform.savedSensor() : null;
  try {
    statusEl.textContent = saved
      ? `Conectando a ${saved.name}...`
      : "Buscando sensores...";
    const name = await HR.connect({ useSaved });
    state.deviceName = name;

    statusEl.textContent = `Conectado a ${name}. ¡Listo!`;
    document.getElementById("btn-connect").textContent = "Usar otro sensor";
    document.getElementById("btn-start").disabled = false;
    return true;
  } catch (err) {
    console.error(err);
    if (!quiet) statusEl.textContent = "No se pudo conectar: " + err.message;
    return false;
  }
}

/**
 * Al caerse el sensor dejamos de afirmar un pulso que ya no estamos midiendo:
 * el dial vuelve a "--". Además `currentBpm = null` congela el cronómetro de
 * serie (tick() no cuenta sin lecturas), que es lo conservador.
 */
function onBluetoothDisconnected() {
  state.sensorConnected = false;
  state.currentBpm = null;
  state.overLimit = false;
  state.inZone = false;
  state.zonas?.reiniciar();
  // Sin esto, al reconectar la pendiente se calcularía entre la última lectura
  // vieja y la primera nueva, con el hueco de la desconexión en medio.
  clearTrendHint();

  document.getElementById("bpm-value").textContent = "--";
  updateNeedle(null);

  const statusEl = document.getElementById("connect-status");
  if (statusEl) statusEl.textContent = "Sensor desconectado.";
  document.getElementById("btn-start").disabled = true;
  updateIndicatorAndAlert();
}

/* ------------------------------------------------------------------ *
 * Inicio del entrenamiento
 * ------------------------------------------------------------------ */

async function startTraining() {
  // Escritura local y síncrona: no hay red que pueda demorar o fallar, así
  // que el id existe antes de la primera lectura y nada bloquea el arranque.
  state.sessionId = Store.createSession({
    name: state.name,
    modo: state.modo,
    series_count: state.seriesCount,
    series_duration_sec: state.seriesDurationSec,
    range_green_max: state.green,
    range_yellow_max: state.yellow,
    range_red_max: state.red,
    profile: state.profile,
  });

  state.started = true;
  state.sessionStartMs = Date.now();
  // Acá y no antes: los umbrales se terminan de fijar en la pantalla anterior.
  state.zonas = new Zonas({ pisoTrabajo: state.yellow, techo: state.red });
  state.tendencia ||= new Tendencia();
  // La sesión abre calentando, no empujando. Solo esta primera vez se exige el
  // mínimo; las subidas entre series se etiquetan pero no se gatean.
  const esHiit = state.modo === "hiit";
  state.maquina = new MaquinaCardio({
    series: state.seriesCount,
    duracionPushSec:
      esHiit && state.hiit.evaluacion
        ? (n) => pasoDelPlan(state.hiit.plan, n).trabajoSec
        : state.seriesDurationSec,
    pisoVerde: state.green,
    pisoTrabajo: state.yellow,
    protocolo: esHiit
      ? (state.hiit.evaluacion
          ? PROTOCOLO_EVALUACION
          : state.hiit.descansoModo === "fijo" ? PROTOCOLO_FIJO : PROTOCOLO_INTERVALOS)
      : undefined,
    plan: esHiit ? state.hiit.plan : undefined,
    puertaRecuperacion: esHiit ? state.hiit.puertaRecuperacion : undefined,
    descansoSec: esHiit ? state.hiit.descansoSec : undefined,
  });
  espejarMaquina();
  updateSeriesLabel();
  updateWattsEntry();
  Platform.keepAwake();
  buildGauge();
  buildSeriesProgress();
  // reset: desde acá el atrás va al home. Volver a la configuración a mitad de
  // entrenamiento no significa nada, y volver a la pantalla de conexión menos.
  Nav.go("screen-main", { reset: true });

  state.tickIntervalId = setInterval(tick, 1000);
  state.flushIntervalId = setInterval(flushReadings, 5000);
}

/* ------------------------------------------------------------------ *
 * Pausa / fin manual
 * ------------------------------------------------------------------ */

document.getElementById("btn-pause").addEventListener("click", () => {
  state.paused = !state.paused;
  if (state.paused) {
    state.pausedAtMs = Date.now();
  } else if (state.pausedAtMs) {
    state.pausedAccumMs += Date.now() - state.pausedAtMs;
    state.pausedAtMs = null;
  }
  document.getElementById("btn-pause").textContent = state.paused ? "Reanudar" : "Pausar";
});

document.getElementById("btn-finish").addEventListener("click", () => {
  // Terminar a mitad de un push es el mismo ancla que el final normal (fin de
  // esfuerzo), así que la medición de recuperación sigue siendo comparable y
  // vale la pena ofrecerla. Desde cualquier otra fase el ancla sería distinta
  // y el número no compararía con nada: mejor no medir que medir otra cosa.
  if (state.phase === "push") {
    if (confirm("¿Terminar? Antes medimos 60 s de recuperación, no te bajes todavía.")) {
      state.maquina.entrarCooldown(state.currentBpm);
      espejarMaquina();
      updateSeriesLabel();
      updateWattsEntry();
    }
    return;
  }
  if (confirm("¿Terminar el entrenamiento ahora?")) finishTraining();
});

/**
 * "Nuevo entrenamiento" era `location.reload()`. Funcionaba porque recargar
 * bota todo el estado, pero también botaba la conexión de la banda y volvía a
 * arrancar la app entera. Ahora se limpia lo que dura una sesión y nada más.
 */
document.getElementById("btn-restart").addEventListener("click", () => {
  clearInterval(state.tickIntervalId);
  clearInterval(state.flushIntervalId);
  Object.assign(state, freshSession());
  state.remainingPushSec = state.seriesDurationSec;
  document.getElementById("btn-pause").textContent = "Pausar";
  document.getElementById("export-status").textContent = "";
  document.getElementById("bpm-value").textContent = "--";
  fillConfigForm();
  Nav.go("screen-config", { reset: true });
});

document.getElementById("btn-export").addEventListener("click", async () => {
  const statusEl = document.getElementById("export-status");
  try {
    statusEl.textContent = "Preparando...";
    const data = await Store.exportAll({
      includeProfile: document.getElementById("chk-export-profile").checked,
    });
    const total = data.sessions.length + data.reps.length;
    if (!total) {
      statusEl.textContent = "Todavía no hay sesiones guardadas.";
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    // exportJSON serializa por dentro: acá va el objeto, no el texto.
    const file = await Platform.exportJSON(`tupuedes-${stamp}.json`, data);
    statusEl.textContent =
      `${data.sessions.length} de cardio y ${data.reps.length} de reps · ${file}`;
  } catch (err) {
    console.error(err);
    statusEl.textContent = "No se pudo exportar: " + err.message;
  }
});

/* ------------------------------------------------------------------ *
 * Historial
 * ------------------------------------------------------------------ */

const KB = 1024, MB = 1024 * 1024;
function formatBytes(b) {
  if (!b) return "0 KB";
  return b >= MB ? `${(b / MB).toFixed(1)} MB` : `${Math.round(b / KB)} KB`;
}

function fechaCorta(seg) {
  if (!seg) return "sin fecha";
  return new Date(seg * 1000).toLocaleDateString("es-CL", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
}

/** Una tarjeta por sesión, con la misma forma para las dos clases. */
function sessionCard(fila, onBorrar) {
  const card = document.createElement("div");
  card.className = "session-card";

  const esReps = fila.tipo === "reps";
  const detalle = esReps
    ? [
        `${fila.series} serie(s)`,
        fila.reps ? `${fila.reps} reps` : null,
        fila.bytes ? formatBytes(fila.bytes) : null,
      ]
    : [
        fila.modo === "hiit"
          ? `HIIT · ${fila.series}/${fila.series_objetivo || "?"} intervalos`
          : `${fila.series}/${fila.series_objetivo || "?"} series`,
        fila.max_bpm ? `máx ${Math.round(fila.max_bpm)} bpm` : null,
        fila.duracion_sec ? formatTime(fila.duracion_sec) : null,
      ];

  const head = document.createElement("div");
  head.className = "session-head";
  head.innerHTML =
    `<span class="session-tipo ${esReps ? "es-reps" : "es-cardio"}">${esReps ? "Reps" : "Cardio"}</span>` +
    `<span class="session-fecha">${fechaCorta(fila.created_at)}</span>`;
  card.appendChild(head);

  const det = document.createElement("div");
  det.className = "session-detalle";
  det.textContent = detalle.filter(Boolean).join(" · ");
  card.appendChild(det);

  // Lo que no salió bien se dice acá y no en un aviso que se borra solo.
  const avisos = [];
  if (fila.sinGuardar) avisos.push(`${fila.sinGuardar} serie(s) sin guardar`);
  if (fila.incompleta) avisos.push("quedó a medias");
  if (fila.legacy) avisos.push("guardada en el almacenamiento viejo");
  if (avisos.length) {
    const w = document.createElement("div");
    w.className = "session-aviso";
    w.textContent = avisos.join(" · ");
    card.appendChild(w);
  }

  const del = document.createElement("button");
  del.className = "link-btn session-borrar";
  del.textContent = "Borrar";
  del.addEventListener("click", async () => {
    if (!confirm("¿Borrar esta sesión? No se puede deshacer.")) return;
    del.disabled = true;
    del.textContent = "Borrando…";
    if (await Store.remove(fila)) onBorrar();
    else { del.disabled = false; del.textContent = "Borrar"; }
  });
  card.appendChild(del);

  return card;
}

async function renderSessions() {
  const cont = document.getElementById("sessions-list");
  const uso = document.getElementById("sessions-usage");
  cont.innerHTML = "";
  uso.textContent = "Calculando…";

  const filas = await Store.listAll();
  document.getElementById("sessions-empty").hidden = filas.length > 0;

  for (const fila of filas) cont.appendChild(sessionCard(fila, renderSessions));

  const bytes = await Store.usage();
  const viejas = Store.legacyCount();
  uso.textContent =
    `${filas.length} sesión(es) · ${formatBytes(bytes)} ocupados` +
    (viejas ? ` · ${viejas} en el almacenamiento viejo del navegador` : "");
  document.getElementById("set-sessions-sub").textContent =
    filas.length ? `${filas.length} · ${formatBytes(bytes)}` : "historial y espacio";
}

/* ------------------------------------------------------------------ *
 * Recepción de BPM
 *
 * Una sola suscripción para toda la vida de la app, no una por pantalla de
 * conexión: la banda sobrevive a los módulos y las lecturas tienen que seguir
 * llegando aunque hayas terminado el entrenamiento y te hayas ido a reps.
 * ------------------------------------------------------------------ */

HR.subscribe(handleNewBpm);
HR.onStatus(({ connected }) => {
  if (!connected) onBluetoothDisconnected();
  refreshHrStatus();
});

function handleNewBpm(bpm) {
  state.currentBpm = bpm;
  state.sensorConnected = true;
  pushBpmHistory(bpm);
  document.getElementById("bpm-value").textContent = bpm;

  if (!state.started || state.paused || state.phase === "done") {
    queueReading(bpm, "idle", null);
    updateNeedle(bpm);
    return;
  }

  updateZoneState(bpm);
  queueReading(bpm, state.phase, state.seriesIndex);
  state.maquina?.registrarLectura(bpm);

  updateNeedle(bpm);
  updateIndicatorAndAlert();
}

/* ------------------------------------------------------------------ *
 * Zonas con histéresis (disparador de Schmitt)
 *
 * El pulso late alrededor del umbral: con una banda de pecho es normal que
 * oscile ±2-3 bpm de un segundo a otro. Con una comparación simple
 * (`bpm >= yellow`) eso hace parpadear el indicador entre "sube" y "mantén"
 * varias veces por minuto justo cuando estás en el borde, que es exactamente
 * donde más necesitas leerlo de reojo.
 *
 * La solución es que el umbral de entrada y el de salida no sean el mismo:
 * para *entrar* a la zona hay que alcanzar el piso, pero para *salir* hay que
 * caer HYSTERESIS_BPM por debajo. Igual arriba: la alerta salta al pasar el
 * techo, pero no se apaga hasta bajar HYSTERESIS_BPM. Así el ruido de un par
 * de pulsaciones ya no alcanza para cambiar el estado, y solo un cambio real
 * de intensidad lo mueve.
 *
 * Preferí esto a mirar la derivada: derivar amplifica el ruido en vez de
 * filtrarlo, y la pregunta que importa acá no es "hacia dónde voy" sino "en
 * qué zona estoy". La derivada serviría para otra cosa (avisar *antes* de
 * pasarte), que es una función distinta.
 * ------------------------------------------------------------------ */

// Ancho de la banda muerta. Sube si aún ves parpadeo, baja si se siente lento.
/**
 * La histéresis, la confirmación y sus dos umbrales viven en
 * `core/cardio/zonas.js`. Acá sólo queda copiar el resultado a `state`, que es
 * de donde lo leen el indicador y la máquina de fases.
 */
function updateZoneState(bpm) {
  if (!state.zonas) return;
  const { enZona, sobreTecho } = state.zonas.actualizar(bpm);
  state.inZone = enZona;
  state.overLimit = sobreTecho;
}

/* ------------------------------------------------------------------ *
 * Tendencia: hacia dónde va el pulso
 *
 * La histéresis de arriba responde "en qué zona estoy", que es lo correcto
 * para el cronómetro. Pero para el indicador llega tarde: si vengo cayendo y
 * marco 154, el círculo verde me dice "mantén" cuando en tres segundos voy a
 * estar en 151 y fuera de la zona. Lo que quiero leer ahí es la flecha de
 * subir, *antes* de perderla.
 *
 * Por eso el indicador (y solo el indicador) mira además la pendiente. La
 * objeción de NOTES.md sigue siendo válida — derivar amplifica el ruido — así
 * que no se deriva punto a punto: se ajusta una recta por mínimos cuadrados
 * sobre la ventana entera, que promedia el jitter en vez de amplificarlo, y se
 * ignora cualquier pendiente menor a TREND_MIN_SLOPE.
 * ------------------------------------------------------------------ */

// Los tres valores salen de barrer el espacio de parámetros contra dos sesiones
// reales exportadas (data/, ~90 min de push, 24 cruces reales bajo el piso).
// El criterio fue maximizar cruces anticipados sin inflar las falsas alarmas;
// ver la tabla en NOTES.md.
/**
 * La ventana, la pendiente por mínimos cuadrados y el sostén del aviso viven en
 * `core/cardio/tendencia.js`. Acá quedan los tres puntos donde la pantalla la
 * consulta.
 */
function pushBpmHistory(bpm) {
  state.tendencia ||= new Tendencia();
  state.tendencia.registrar(bpm, Date.now());
}

function currentTrendHint() {
  if (!state.tendencia) return null;
  return state.tendencia.avisar(state.currentBpm, Date.now(), {
    pisoTrabajo: state.yellow,
    techo: state.red,
  });
}

function clearTrendHint() {
  return state.tendencia ? state.tendencia.reiniciar() : null;
}

function queueReading(bpm, phase, seriesIdx) {
  state.pendingReadings.push({
    t_ms: Date.now() - (state.sessionStartMs || Date.now()),
    bpm,
    phase,
    series_idx: seriesIdx,
  });
}

/**
 * Vuelca el buffer a disco cada 5s. Se sigue haciendo por lotes aunque ahora
 * sea local: si la app muere a mitad de serie (batería, el sistema la mata),
 * lo peor que se pierde son los últimos 5 segundos, no el entrenamiento.
 */
function flushReadings() {
  if (!state.pendingReadings.length || !state.sessionId) return;
  const batch = state.pendingReadings.splice(0, state.pendingReadings.length);
  if (!Store.addReadings(state.sessionId, batch)) {
    // Ya no falla por disco: las lecturas entran a memoria y de ahí bajan solas.
    // Esto sólo pasa si la sesión en curso no es la que creímos, así que el
    // lote vuelve al buffer en vez de perderse.
    state.pendingReadings.unshift(...batch);
  }
}

/**
 * Que fallar se vea. Antes sólo el volcado de lecturas avisaba, y crear la
 * sesión, cerrar una serie y terminar se tragaban el error en silencio.
 */
Store.onError(({ contexto }) => {
  const msg = `⚠ ${contexto}. Libera espacio en Ajustes › Sesiones.`;
  const destino = Nav.current === "screen-main" ? "phase-message" : "export-status";
  const el = document.getElementById(destino);
  if (el) el.textContent = msg;
});

/* ------------------------------------------------------------------ *
 * Máquina de estados:
 *   warmup (subir a la zona) -> push -> recovery (bajar) -> warmup -> ...
 *   ...y tras el último push, cooldown (60 s quieto) -> done
 *
 * Nota de vocabulario: la "zona de trabajo" arranca en `state.yellow` y en el
 * dial se pinta AMARILLA (el rojo empieza recién en `redWarn`). El código
 * antes la llamaba "rojo", que contradecía lo que uno ve en pantalla.
 *
 * Por qué existe `warmup` (medido sobre data/, tres sesiones reales):
 *
 * El tiempo de subir hasta el piso ya existía — 16% a 27% del reloj de la
 * sesión — pero vivía escondido dentro del push con el cronómetro de serie
 * congelado. La serie 1 del 12-ago arrancó en 97 bpm y tardó 5:07 en tocar
 * 154: cinco minutos mostrando "05:00" fijo y la barra en 0.0%. Eso no era
 * una serie mala, era calentamiento sin modelar. Descontado, esa serie fue la
 * más limpia de la sesión (29 de 329 lecturas bajo el piso).
 *
 * NOTES.md atribuía el estiramiento de las series a "rondar bajo el piso".
 * Es falso: eso son 1% a 4% del reloj. Lo que estira la sesión es la subida.
 *
 * Sacarla a fase propia NO cambia el conteo: la puerta de salida del warmup
 * es la misma condición que arranca el cronómetro (`bpm >= yellow` crudo), así
 * que no hay hueco ni solape. Es contabilidad y honestidad en pantalla.
 *
 * Supuesto de diseño (ver NOTES.md):
 * - El cronómetro de la serie solo descuenta mientras estás en la zona de
 *   trabajo o por encima. Si el pulso cae por debajo, se congela.
 * - Al llegar a 0, la serie pasa a fase de recuperación: hay que bajar el
 *   pulso hasta salir de la zona para habilitar la siguiente serie.
 * - Si el pulso supera el techo rojo, se dispara alerta + triángulo de bajar
 *   parpadeando (aunque el cronómetro de push sigue corriendo).
 *
 * Cronómetro e indicador NO leen lo mismo, a propósito:
 *
 * - El cronómetro compara crudo contra el piso (`bpm >= yellow`). La histéresis
 *   existe para que el indicador no parpadee; aplicada al conteo hacía otra
 *   cosa: descontar hasta 151 en vez de 154. Medido sobre data/, de 4236 s
 *   descontados 150 s eran con el pulso bajo el piso, 80 de ellos en 153.
 *   Un segundo suelto que no cuente no se nota; regalar 3 bpm de piso sí.
 * - El indicador usa `state.inZone` (con histéresis y confirmación) más la
 *   proyección de tendencia, porque ahí lo que importa es que no parpadee y
 *   que avise a tiempo.
 *
 * Consecuencia buscada: en 152 el reloj está detenido y la flecha te dice que
 * subas. Coinciden en el mensaje aunque no en el umbral.
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * Calentamiento
 *
 * Solo la primera subida es prescriptiva. Las de entre series arrancan en
 * 144-150 bpm — ya estás caliente — así que ahí `warmupMinSec` va en 0 y la
 * fase se limita a etiquetar lo que ya pasaba.
 *
 * El mínimo se cuenta en segundos SOBRE EL PISO VERDE, no de reloj de pared.
 * Con reloj de pared bastaría con dejar el teléfono encima de la máquina cinco
 * minutos; lo que calienta es tener la circulación arriba, y el piso verde ya
 * está en la config marcando justamente eso. Medido sobre data/, las subidas
 * iniciales acumularon 256 s, 164 s y 126 s sobre 132.
 *
 * Por qué 3 minutos y no una fórmula de ritmo: las dos subidas que se ven sin
 * apuro dieron 11.14 y 11.09 bpm/min, tentadoramente idénticas, pero al
 * descomponerlas la rampa resultó tener dos tramos (un salto rápido y un
 * arrastre lento) y el pulso de partida explicaba solo 20-50 s de una
 * diferencia de 130 s. O sea el ajuste lineal era coincidencia de dos
 * componentes compensándose, no una constante fisiológica. Un umbral sobre el
 * verde es un solo parámetro y no finge más precisión de la que hay.
 * ------------------------------------------------------------------ */

/**
 * Copia el estado de la máquina a `state`. Ver el comentario de `maquina`
 * arriba: es un espejo temporal, no una segunda fuente de verdad.
 */
function espejarMaquina() {
  const m = state.maquina;
  if (!m) return;
  state.phase = m.fase;
  state.seriesIndex = m.serie;
  state.remainingPushSec = m.restantePushSec;
  state.warmupElapsedSec = m.warmupSec;
  state.warmupAboveGreenSec = m.warmupSobreVerdeSec;
  state.warmupMinSec = m.warmupMinSec;
  state.recoveryElapsedSec = m.recuperacionSec;
  state.cooldownRemainingSec = m.cooldownRestanteSec;
  state.hrrStartBpm = m.hrrInicioBpm;
  state.hrr60 = m.hrr60;
}

function tick() {
  if (!state.started || state.paused || state.phase === "done") return;

  // Reloj de pared, no conteo de ticks: si el navegador nos throttlea en
  // segundo plano el total sigue siendo correcto al volver. (El cronómetro de
  // serie sí queda tick a tick: sin lecturas de BPM no sabemos si estuviste en
  // la zona esos segundos, así que congelarlo es lo conservador.)
  state.totalElapsedSec = Math.floor(
    (Date.now() - state.sessionStartMs - state.pausedAccumMs) / 1000
  );
  document.getElementById("timer-total").textContent = formatTime(state.totalElapsedSec);

  const paso = state.maquina.tick(state.currentBpm, { enZona: state.inZone });
  espejarMaquina();

  if (paso.mostrar) {
    const signo = paso.mostrar.negativo ? "-" : "";
    document.getElementById("timer-series").textContent = signo + formatTime(paso.mostrar.segundos);
  }

  if (paso.serieCerrada) {
    state.seriesSummaries.push(paso.serieCerrada);
    if (state.sessionId) {
      Store.completeSeries(state.sessionId, paso.serieCerrada.idx, {
        target_duration_sec: paso.serieCerrada.target_duration_sec,
        actual_push_sec: paso.serieCerrada.actual_push_sec,
        warmup_sec: paso.serieCerrada.warmup_sec,
        max_bpm: paso.serieCerrada.max_bpm ?? 0,
        avg_bpm: paso.serieCerrada.avg_bpm ?? 0,
      });
    }
  }

  // En intervalos el sonido no acompaña a la pantalla, la reemplaza: terminas
  // el intervalo mirando el suelo, no el teléfono.
  if (state.modo === "hiit" && paso.evento) {
    if (paso.evento === "push") Hiit.sonar("arranca");
    else if (paso.evento === "serie") Hiit.sonar("descansa");
    else if (paso.evento === "fin") Hiit.sonar("fin");
  }

  // Terminar no repinta la etiqueta ni la caja de vatios: la pantalla siguiente
  // ya es el resumen.
  if (paso.evento && paso.evento !== "fin") {
    updateSeriesLabel();
    updateWattsEntry();
  }

  if (paso.evento === "fin") {
    finishTraining();
    return;
  }

  updateSeriesProgress();
  updateIndicatorAndAlert();
}

/* ------------------------------------------------------------------ *
 * Barra de progreso de la sesión
 *
 * Un segmento por serie. El "Serie 3/5" de arriba dice dónde vas pero no
 * cuánto falta en total; esto se lee de un vistazo sin hacer la cuenta.
 *
 * La lógica avanza a 1 Hz, pero el dibujo no tiene por qué: a 1 Hz el número
 * grande daba un salto seco por segundo. Se separa entonces el valor real
 * (`spTargets`, lo que dice el estado) del dibujado (`spShown`, que lo
 * persigue frame a frame). El dibujado va siempre por DETRÁS: nunca adelanta
 * progreso que todavía no ocurrió, que es lo que pasaría interpolando hacia
 * adelante — el cronómetro de serie solo corre si estás en zona, así que
 * predecir el segundo siguiente obligaría a devolverse cuando te sales.
 * ------------------------------------------------------------------ */

// Constante de tiempo del alcance: más alto, más suave y más atrasado. El
// número no gana nada por encima de esto — con dos decimales su techo son ~5.5
// cambios por segundo (6 series de 5 min mueven 0.056 puntos/s) y a 0.25 s ya
// se llega, con ~1 s de atraso sobre el valor real.
const SP_TAU_SEC = 0.25;

let spTargets = []; // pct real de cada segmento
let spShown = []; // pct dibujado, persiguiendo al anterior
let spRafId = null;
let spLastFrameMs = 0;

function buildSeriesProgress() {
  const bar = document.getElementById("series-progress");
  bar.innerHTML = "";
  for (let i = 0; i < state.seriesCount; i++) {
    const seg = document.createElement("div");
    seg.className = "sp-seg";
    const fill = document.createElement("div");
    fill.className = "sp-fill";
    seg.appendChild(fill);
    bar.appendChild(seg);
  }
  // Sesión nueva: sin animación de arrastre desde lo que hubiera antes.
  if (spRafId !== null) { cancelAnimationFrame(spRafId); spRafId = null; }
  spTargets = new Array(state.seriesCount).fill(0);
  spShown = new Array(state.seriesCount).fill(0);
  updateSeriesProgress();
  paintSeriesProgress();
}

/** Recalcula el valor real de cada segmento y despierta el dibujo. */
function updateSeriesProgress() {
  const bar = document.getElementById("series-progress");
  const segs = bar.children;
  for (let i = 0; i < segs.length; i++) {
    const idx = i + 1; // las series son 1-based
    const seg = segs[i];

    let pct;
    if (idx < state.seriesIndex) pct = 100;
    else if (idx > state.seriesIndex) pct = 0;
    else if (state.phase === "warmup") {
      // Calentar no es avance de serie. Llenar acá era justamente lo que hacía
      // que 5 minutos subiendo se vieran como progreso que no existía.
      pct = 0;
    } else if (state.phase === "push") {
      pct = 100 * (1 - state.remainingPushSec / state.seriesDurationSec);
    } else {
      // En recuperación el push ya está completo; 'cooldown' y 'done' también.
      pct = 100;
    }

    spTargets[i] = pct;
    seg.classList.toggle("current", idx === state.seriesIndex && state.phase !== "done");
    seg.classList.toggle("recovery", idx === state.seriesIndex && state.phase === "recovery");
    seg.classList.toggle("warmup", idx === state.seriesIndex && state.phase === "warmup");
  }
  startProgressRender();
}

function paintSeriesProgress() {
  const segs = document.getElementById("series-progress").children;
  let done = 0; // series equivalentes completadas, con decimales
  for (let i = 0; i < segs.length; i++) {
    const pct = spShown[i] || 0;
    segs[i].firstChild.style.width = pct + "%";
    done += pct / 100;
  }

  // Se suma de los mismos porcentajes que pintan los segmentos, así el número
  // no puede discrepar de la barra.
  const total = segs.length ? (100 * done) / segs.length : 0;
  document.getElementById("progress-pct").textContent = total.toFixed(2) + "%";
}

function startProgressRender() {
  if (spRafId !== null) return;
  spLastFrameMs = performance.now();
  spRafId = requestAnimationFrame(stepProgressRender);
}

function stepProgressRender(nowMs) {
  const dt = (nowMs - spLastFrameMs) / 1000;
  spLastFrameMs = nowMs;
  // Volviendo de segundo plano el rAF estuvo detenido: animar un salto de
  // minutos no suaviza nada, se salta al valor real.
  const jump = dt > 1;
  const k = 1 - Math.exp(-dt / SP_TAU_SEC);

  let moving = false;
  for (let i = 0; i < spShown.length; i++) {
    const diff = spTargets[i] - spShown[i];
    // Bajo medio punto por mil el número (dos decimales) ya no cambiaría:
    // seguir persiguiendo asintóticamente solo gastaría frames.
    if (jump || Math.abs(diff) < 0.005) {
      spShown[i] = spTargets[i];
    } else {
      spShown[i] += diff * k;
      moving = true;
    }
  }
  paintSeriesProgress();

  // Se apaga solo al llegar; el tick siguiente lo vuelve a encender si hay algo
  // nuevo que alcanzar. Así no queda un rAF girando toda la sesión.
  spRafId = moving ? requestAnimationFrame(stepProgressRender) : null;
}

function updateSeriesLabel() {
  if (state.modo === "hiit") {
    document.getElementById("series-phase-label").textContent = Hiit.etiquetaFase();
    return;
  }
  const n = `${state.seriesIndex}/${state.seriesCount}`;
  let label;
  if (state.phase === "warmup") {
    label = state.warmupMinSec > 0 ? "Calentando" : `Subiendo (serie ${n})`;
  } else if (state.phase === "recovery") {
    label = `Recuperando (serie ${n})`;
  } else if (state.phase === "cooldown") {
    label = "Recuperación final";
  } else {
    label = `Serie ${n}`;
  }
  document.getElementById("series-phase-label").textContent = label;
}

/* ------------------------------------------------------------------ *
 * Vatios por serie
 *
 * Opcional siempre: en blanco el resto de la app funciona igual y solo se
 * pierde la estimación de calorías por trabajo mecánico.
 *
 * Vale la pena porque los vatios son la escala metabólica que a la estimación
 * por pulso le falta — 155 bpm no distingue 100 de 250 W — y que si no hay que
 * rellenar con edad, peso y perfil hormonal. Con vatios el cálculo no necesita
 * nada de eso.
 *
 * Aparece solo en las pausas y para la serie recién cerrada: durante el push
 * nadie va a escribir un número, y en la pausa la consola todavía lo muestra.
 * ------------------------------------------------------------------ */

function wattsTargetIdx() {
  // En calentamiento de la serie N la que acaba de cerrar es la N-1; en
  // recuperación y en la cola final es la actual.
  if (state.phase === "warmup") return state.seriesIndex - 1;
  if (state.phase === "recovery" || state.phase === "cooldown") return state.seriesIndex;
  return null;
}

function updateWattsEntry() {
  const box = document.getElementById("watts-entry");
  const input = document.getElementById("input-watts");
  const idx = wattsTargetIdx();

  if (!idx || idx < 1) {
    box.classList.add("hidden");
    return;
  }

  box.classList.remove("hidden");
  document.getElementById("watts-label").textContent =
    state.modo === "hiit"
      ? `Vatios promedio · intervalo ${idx}`
      : `Vatios promedio · serie ${idx}`;
  const row = state.seriesSummaries.find((s) => s.idx === idx);
  input.value = row && row.watts != null ? row.watts : "";
}

document.getElementById("input-watts").addEventListener("change", (ev) => {
  const idx = wattsTargetIdx();
  if (!idx || idx < 1) return;

  const raw = ev.target.value.trim();
  const val = raw === "" ? null : parseFloat(raw);
  // Vacío es una respuesta válida y borra lo anterior; un número inválido no
  // pisa lo que ya estaba guardado.
  if (raw !== "" && !Number.isFinite(val)) return;

  const row = state.seriesSummaries.find((s) => s.idx === idx);
  if (row) row.watts = val;
  if (state.sessionId) Store.setSeriesWatts(state.sessionId, idx, val);
});

function updateIndicatorAndAlert() {
  const up = document.getElementById("ind-up");
  const circle = document.getElementById("ind-circle");
  const down = document.getElementById("ind-down");
  const banner = document.getElementById("alert-banner");
  const msg = document.getElementById("phase-message");

  up.classList.remove("active-up");
  circle.classList.remove("active-circle");
  down.classList.remove("active-down", "blink");
  banner.classList.add("hidden");

  const bpm = state.currentBpm;

  // Sin sensor no hay nada que indicar: cualquier flecha sería una instrucción
  // basada en un pulso que no estamos midiendo.
  if (!state.sensorConnected) {
    msg.textContent = "⚠ Sensor desconectado. Revísalo y vuelve a conectarlo.";
    return;
  }

  if (state.overLimit) {
    down.classList.add("active-down", "blink");
    banner.classList.remove("hidden");
    msg.textContent =
      state.modo === "hiit"
        ? `Pasaste ${state.red}, tu techo. Baja ya.`
        : "Pasaste el rango rojo, baja un poco la intensidad.";
    return;
  }

  if (state.modo === "hiit") {
    clearTrendHint();
    const { forma, texto } = Hiit.mensajeIndicador();
    if (forma === "arriba") up.classList.add("active-up");
    else if (forma === "abajo") down.classList.add("active-down");
    else if (forma === "circulo") circle.classList.add("active-circle");
    msg.textContent = texto;
    return;
  }

  if (state.phase === "warmup") {
    // La tendencia acá no aporta: el objetivo es subir, y la flecha de subir ya
    // está puesta por definición de la fase.
    clearTrendHint();
    const left = Math.max(0, state.warmupMinSec - state.warmupAboveGreenSec);

    if (left > 0) {
      if (bpm !== null && bpm >= state.green) {
        circle.classList.add("active-circle");
        msg.textContent = `Calentando: ${formatTime(left)} más sobre ${state.green}.`;
      } else {
        up.classList.add("active-up");
        msg.textContent = `Sube sobre ${state.green} para que cuente el calentamiento.`;
      }
    } else {
      up.classList.add("active-up");
      msg.textContent =
        state.warmupMinSec > 0
          ? `Listo el calentamiento. Sube a ${state.yellow} y arranca la serie ${state.seriesIndex}.`
          : `Sube a ${state.yellow} para arrancar la serie ${state.seriesIndex}.`;
    }
  } else if (state.phase === "push") {
    if (state.inZone) {
      // El cronómetro sigue corriendo (sigues técnicamente en la zona), pero
      // el indicador se adelanta: si la proyección te saca de la zona, pide
      // apretar ya. Que reloj e indicador difieran acá es a propósito — el
      // reloj responde "dónde estoy" y la flecha "qué hago ahora".
      const hint = currentTrendHint();
      if (hint === "up") {
        up.classList.add("active-up");
        msg.textContent = "Vienes cayendo: aprieta para no salirte del amarillo.";
      } else if (hint === "down") {
        down.classList.add("active-down");
        msg.textContent = "Vienes subiendo rápido, afloja antes de pasarte.";
      } else {
        circle.classList.add("active-circle");
        msg.textContent = "Mantén el ritmo, estás en la zona de trabajo.";
      }
    } else {
      clearTrendHint();
      up.classList.add("active-up");
      msg.textContent = "Dale más duro, necesitas llegar a amarillo.";
    }
  } else if (state.phase === "recovery") {
    clearTrendHint();
    down.classList.add("active-down");
    msg.textContent = "Baja la intensidad hasta salir del amarillo.";
  } else if (state.phase === "cooldown") {
    clearTrendHint();
    down.classList.add("active-down");
    // Explícito en que hay que parar de verdad: si sigues pedaleando suave, la
    // medición no sirve, y sin decirlo nadie adivina para qué es este minuto.
    msg.textContent = `Para y quédate quieto: midiendo tu recuperación (${state.cooldownRemainingSec}s).`;
  } else if (state.phase === "done") {
    msg.textContent = "¡Entrenamiento terminado!";
  }
}

/* ------------------------------------------------------------------ *
 * Fin del entrenamiento
 * ------------------------------------------------------------------ */

/**
 * @param {{silent?: boolean}} [opts] `silent` cierra y guarda la sesión pero no
 *   navega al resumen. Es el caso de salir con el botón atrás: la pila ya está
 *   yéndose a otra parte, y lo que no puede pasar es que la sesión quede
 *   abierta con los intervalos corriendo.
 */
function finishTraining(opts) {
  const silent = Boolean(opts && opts.silent);
  state.finished = true;
  state.phase = "done";
  clearInterval(state.tickIntervalId);
  clearInterval(state.flushIntervalId);
  Platform.allowSleep();
  // El sensor NO se desconecta al terminar: puedes pasarte a reps sin volver a
  // emparejar la banda. Se suelta desde la pantalla de módulos.
  flushReadings();

  if (state.sessionId) {
    Store.finishSession(state.sessionId, {
      hrr_60_bpm: state.hrr60,
      hrr_start_bpm: state.hrrStartBpm,
    });
  }

  document.getElementById("summary-name").textContent = state.name;
  document.getElementById("summary-total").textContent =
    `Tiempo total: ${formatTime(state.totalElapsedSec)} · ${state.seriesSummaries.length}/${state.seriesCount} series`;

  const container = document.getElementById("summary-series");
  container.innerHTML = "";
  state.seriesSummaries.forEach((s) => {
    const row = document.createElement("div");
    row.className = "summary-row";
    const extra = [
      `máx ${Math.round(s.max_bpm)} · prom ${Math.round(s.avg_bpm)} bpm`,
      s.watts != null ? `${s.watts} W` : null,
      // La subida se muestra al lado del resto: es la diferencia entre "esta
      // serie fue mala" y "llegaste frío", que antes era imposible distinguir.
      s.warmup_sec ? `subida ${formatTime(s.warmup_sec)}` : null,
    ].filter(Boolean);
    row.innerHTML = `<span>Serie ${s.idx}</span><span>${extra.join(" · ")}</span>`;
    container.appendChild(row);
  });

  renderSummaryMetrics();
  if (!silent) Nav.go("screen-summary", { reset: true });
}

/* ------------------------------------------------------------------ *
 * Métricas derivadas de la sesión
 *
 * Todo lo de acá es estimación, y se muestra con su margen al lado y no en
 * una nota al pie: un número solo se va a leer solo.
 * ------------------------------------------------------------------ */

function metricCard(title, value, note) {
  const card = document.createElement("div");
  card.className = "metric-card";
  const head = document.createElement("div");
  head.className = "metric-head";
  head.innerHTML = `<span>${title}</span><span class="metric-value">${value}</span>`;
  card.appendChild(head);
  if (note) {
    const n = document.createElement("div");
    n.className = "metric-note";
    n.textContent = note;
    card.appendChild(n);
  }
  return card;
}

function renderSummaryMetrics() {
  const box = document.getElementById("summary-metrics");
  box.innerHTML = "";

  if (state.hrr60 !== null) {
    box.appendChild(
      metricCard(
        "Recuperación (HRR60)",
        `−${state.hrr60} bpm`,
        `De ${state.hrrStartBpm} bpm al parar. No es VO₂max: es tu propia ` +
          `referencia, comparable entre sesiones. Sube con el tiempo si mejoras.`
      )
    );
  }

  const data = state.sessionId ? Store.getSession(state.sessionId) : null;
  if (!data) return;

  const est = Profile.estimate(data.session, data.series, data.readings);

  if (est.watts) {
    const w = est.watts;
    box.appendChild(
      metricCard(
        "Calorías por vatios",
        `${Math.round(w.kcal)} kcal`,
        `${Math.round(w.low)}–${Math.round(w.high)} kcal · ${Math.round(w.kj)} kJ de trabajo. ` +
          `No usa edad ni peso ni perfil hormonal. ` +
          // Sin esto los dos números parecen contradecirse cuando en realidad
          // están midiendo tramos distintos de la sesión.
          `Cubre solo los segundos contados de ${w.seriesCount} de ${w.totalSeries} ` +
          `series, no el calentamiento ni las recuperaciones — por eso da menos ` +
          `que la estimación por pulso, que cubre la sesión entera. ` +
          `Y probablemente subestima igual: la eficiencia del airbike es menor ` +
          `que la del cicloergómetro con el que se calibró la conversión.` +
          (w.vo2 ? ` VO₂ a esa potencia ≈ ${w.vo2.toFixed(1)} ml/kg/min.` : "")
      )
    );
  }

  if (est.heart) {
    const h = est.heart;
    const nota =
      h.hormonal === "unknown"
        ? `Sin perfil hormonal declarado se promedian las dos ecuaciones y el ` +
          `margen es la unión de ambas — por eso sale tan ancho.`
        : `Margen típico del modelo ±22%, y solo dentro de la población donde ` +
          `se ajustó; fuera de ella es mayor y no se sabe cuánto.`;
    box.appendChild(
      metricCard(
        "Calorías por pulso",
        `${Math.round(h.kcal)} kcal`,
        `${Math.round(h.low)}–${Math.round(h.high)} kcal sobre ${Math.round(h.minutes)} min ` +
          `con pulso sobre ${data.session.range_green_max}. ${nota}`
      )
    );
  } else if (est.missing.length) {
    box.appendChild(
      metricCard(
        "Calorías por pulso",
        "—",
        `Falta ${est.missing.join(" y ")} en tu perfil. Se edita desde la ` +
          `pantalla de configuración.`
      )
    );
  }
}

/* ------------------------------------------------------------------ *
 * Utilidades
 * ------------------------------------------------------------------ */

function formatTime(totalSeconds) {
  const m = Math.floor(totalSeconds / 60)
    .toString()
    .padStart(2, "0");
  const s = Math.floor(totalSeconds % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${s}`;
}

/* ------------------------------------------------------------------ *
 * Tacómetro SVG
 * ------------------------------------------------------------------ */

const SVG_NS = "http://www.w3.org/2000/svg";

const GAUGE = {
  cx: 150,
  cy: 150,
  rBezel: 148, // aro cromado exterior
  rFace: 136, // cara del dial
  rBand: 120, // centro del anillo de segmentos de color
  bandWidth: 14,
  rTickOut: 110, // marcas mayores: del borde exterior...
  rTickIn: 97, // ...al interior
  rDot: 104, // puntitos de las marcas menores (detalle BMW)
  rLabel: 80, // números
  rNeedle: 100,
  startAngle: -125, // grados, 0 = arriba, positivo = hacia la derecha (horario)
  endAngle: 125,
};

function svgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  for (const key in attrs) el.setAttribute(key, attrs[key]);
  return el;
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x} ${end.y}`;
}

function valueToAngle(v) {
  const clamped = Math.max(state.gaugeMin, Math.min(state.gaugeMax, v));
  const ratio = (clamped - state.gaugeMin) / (state.gaugeMax - state.gaugeMin);
  return GAUGE.startAngle + ratio * (GAUGE.endAngle - GAUGE.startAngle);
}

/**
 * Dibuja una zona como bloques discretos separados por un hueco, que es como
 * BMW marca la zona roja del tacómetro (en vez de un arco continuo).
 */
function drawSegmentedZone(svg, fromVal, toVal, color) {
  const a1 = valueToAngle(fromVal);
  const a2 = valueToAngle(toVal);
  const span = a2 - a1;
  if (span <= 0) return;

  const count = Math.max(1, Math.round(span / 6.5)); // apunta a ~6.5° por bloque
  const gap = count > 1 ? 1.5 : 0;
  const segSpan = (span - gap * (count - 1)) / count;

  for (let i = 0; i < count; i++) {
    const start = a1 + i * (segSpan + gap);
    svg.appendChild(
      svgEl("path", {
        d: describeArc(GAUGE.cx, GAUGE.cy, GAUGE.rBand, start, start + segSpan),
        stroke: color,
        "stroke-width": GAUGE.bandWidth,
        fill: "none",
        "stroke-linecap": "butt",
      })
    );
  }
}

function buildGauge() {
  const svg = document.getElementById("gauge-svg");
  svg.setAttribute("viewBox", "0 0 300 300");

  // Gradientes + aro cromado y cara del dial. Va como markup porque son nodos
  // estáticos y así se leen de corrido.
  svg.innerHTML = `
    <defs>
      <radialGradient id="faceGrad" cx="50%" cy="36%" r="74%">
        <stop offset="0%" stop-color="#4b4e55"/>
        <stop offset="60%" stop-color="#33363c"/>
        <stop offset="100%" stop-color="#1f2126"/>
      </radialGradient>
      <linearGradient id="bezelGrad" x1="10%" y1="0%" x2="90%" y2="100%">
        <stop offset="0%" stop-color="#f2f4f7"/>
        <stop offset="24%" stop-color="#9aa0a8"/>
        <stop offset="50%" stop-color="#585c63"/>
        <stop offset="76%" stop-color="#b6bbc2"/>
        <stop offset="100%" stop-color="#e8ebef"/>
      </linearGradient>
    </defs>
    <circle cx="150" cy="150" r="${GAUGE.rBezel}" fill="url(#bezelGrad)"/>
    <circle cx="150" cy="150" r="${GAUGE.rFace + 2}" fill="#15171a"/>
    <circle cx="150" cy="150" r="${GAUGE.rFace}" fill="url(#faceGrad)"/>
  `;

  // Zonas: bajo el piso verde el dial va sin color, y sobre el techo de
  // trabajo el rojo pasa a arco sólido ("ya te pasaste", no es un aviso).
  drawSegmentedZone(svg, state.green, state.yellow, "var(--green)");
  drawSegmentedZone(svg, state.yellow, state.redWarn, "var(--yellow)");
  drawSegmentedZone(svg, state.redWarn, state.red, "var(--red)");
  svg.appendChild(
    svgEl("path", {
      d: describeArc(
        GAUGE.cx,
        GAUGE.cy,
        GAUGE.rBand,
        valueToAngle(state.red),
        valueToAngle(state.gaugeMax)
      ),
      stroke: "var(--red)",
      "stroke-width": GAUGE.bandWidth,
      fill: "none",
      "stroke-linecap": "butt",
    })
  );

  // Marcas: bloque + número cada 20 bpm, bloque pelado cada 10, puntito cada 5.
  for (let v = state.gaugeMin; v <= state.gaugeMax; v += 5) {
    const angle = valueToAngle(v);

    if (v % 10 === 0) {
      const p1 = polarToCartesian(GAUGE.cx, GAUGE.cy, GAUGE.rTickOut, angle);
      const p2 = polarToCartesian(GAUGE.cx, GAUGE.cy, GAUGE.rTickIn, angle);
      svg.appendChild(
        svgEl("line", {
          x1: p1.x,
          y1: p1.y,
          x2: p2.x,
          y2: p2.y,
          stroke: "#e9eaed",
          "stroke-width": 4.5,
        })
      );
    } else {
      const dot = polarToCartesian(GAUGE.cx, GAUGE.cy, GAUGE.rDot, angle);
      svg.appendChild(svgEl("circle", { cx: dot.x, cy: dot.y, r: 2.4, fill: "#c6c8cc" }));
    }

    if (v % 20 === 0) {
      const pos = polarToCartesian(GAUGE.cx, GAUGE.cy, GAUGE.rLabel, angle);
      const label = svgEl("text", {
        x: pos.x,
        y: pos.y,
        fill: "#e2e3e6",
        "font-size": 21,
        "font-weight": 500,
        "text-anchor": "middle",
        "dominant-baseline": "central",
      });
      label.textContent = v;
      svg.appendChild(label);
    }
  }

  // Aguja y cubo van en la capa de arriba, no en el dial: si se quedan acá el
  // indicador (HTML posicionado) los tapa y la aguja se pierde bajo la flecha
  // de subir. El filtro se define en esa misma capa para no depender de
  // resolver una referencia por id entre dos SVG distintos.
  const overlay = document.getElementById("gauge-needle-layer");
  overlay.setAttribute("viewBox", "0 0 300 300");
  overlay.innerHTML = `
    <defs>
      <filter id="needleShadow" x="-50%" y="-50%" width="200%" height="200%">
        <feDropShadow dx="1.5" dy="2.5" stdDeviation="2.5" flood-color="#000" flood-opacity="0.55"/>
      </filter>
      <radialGradient id="hubGrad" cx="36%" cy="28%" r="82%">
        <stop offset="0%" stop-color="#51545b"/>
        <stop offset="55%" stop-color="#1d1f23"/>
        <stop offset="100%" stop-color="#0a0b0d"/>
      </radialGradient>
    </defs>
  `;

  // Aguja: hoja afilada + contrapeso al otro lado del eje, como la del BMW.
  const needle = svgEl("g", { id: "gauge-needle", filter: "url(#needleShadow)" });
  needle.appendChild(
    svgEl("polygon", {
      points: [
        `${GAUGE.cx - 4.2},${GAUGE.cy - 10}`,
        `${GAUGE.cx - 1.3},${GAUGE.cy - GAUGE.rNeedle}`,
        `${GAUGE.cx + 1.3},${GAUGE.cy - GAUGE.rNeedle}`,
        `${GAUGE.cx + 4.2},${GAUGE.cy - 10}`,
      ].join(" "),
      fill: "#ff2b20",
    })
  );
  needle.appendChild(
    svgEl("polygon", {
      points: [
        `${GAUGE.cx - 3.4},${GAUGE.cy + 4}`,
        `${GAUGE.cx - 2.4},${GAUGE.cy + 30}`,
        `${GAUGE.cx + 2.4},${GAUGE.cy + 30}`,
        `${GAUGE.cx + 3.4},${GAUGE.cy + 4}`,
      ].join(" "),
      fill: "#d42419",
    })
  );
  overlay.appendChild(needle);

  // Cubo central, encima de la aguja para tapar su base.
  overlay.appendChild(
    svgEl("circle", { cx: GAUGE.cx, cy: GAUGE.cy, r: 23, fill: "url(#hubGrad)" })
  );
  overlay.appendChild(
    svgEl("ellipse", {
      cx: GAUGE.cx - 6,
      cy: GAUGE.cy - 9,
      rx: 10,
      ry: 5.5,
      fill: "#ffffff",
      opacity: 0.09,
    })
  );

  updateNeedle(state.currentBpm);
}

function updateNeedle(bpm) {
  const needle = document.getElementById("gauge-needle");
  if (!needle) return;
  // Rotamos el grupo completo: la transición CSS da el barrido suave de aguja.
  needle.style.transform = `rotate(${valueToAngle(bpm == null ? state.gaugeMin : bpm)}deg)`;
}

/* ------------------------------------------------------------------ *
 * Versión
 * ------------------------------------------------------------------ */

/**
 * Escribe la versión en los dos lados donde se muestra. Corre una sola vez: el
 * número no cambia mientras la app está abierta.
 *
 * `version.js` lo genera `scripts/version.mjs` desde `version.json` y se sirve
 * como cualquier otro estático. El `?? {}` cubre el caso de servir el frontend
 * sin haber corrido el generador —un `python3 -m http.server` sobre un clon
 * recién hecho, por ejemplo—: ahí la app arranca igual y sólo se queda sin
 * número, en vez de reventar en el splash.
 */
function fillVersion() {
  const v = window.Version ?? {};
  const texto = v.etiqueta ?? "";

  setText("splash-version", texto);
  setText("about-version", texto);
  setText("about-canal", v.canal || "estable");
  setText("about-numero", v.version ?? "—");
  setText("about-build", v.versionCode != null ? String(v.versionCode) : "—");
  setText("set-about-sub", texto ? `${texto} · GPL-3.0` : "versión y licencia");
}

function setText(id, texto) {
  const el = document.getElementById(id);
  if (el) el.textContent = texto;
}

/**
 * Apaga el splash. Se llama cuando la app ya es navegable, no en un timeout
 * fijo: la espera real es cargar y evaluar los scripts, y en un teléfono lento
 * eso dura bastante más que en el de quien escribió el número.
 */
function hideSplash() {
  const splash = document.getElementById("splash");
  if (!splash) return;
  // Sacarlo del árbol al terminar el fundido, no sólo transparentarlo: si se
  // queda, es un div a pantalla completa por encima de todo.
  const apagar = () => (splash.hidden = true);

  // El fundido va en el cuadro siguiente, no en éste: poniendo la clase en el
  // mismo tick en que el splash se pinta por primera vez, el navegador no tiene
  // un estilo inicial contra el cual interpolar, salta a opacidad 0 sin
  // transición, y `transitionend` no llega nunca.
  requestAnimationFrame(() => {
    splash.classList.add("done");
    splash.addEventListener("transitionend", apagar, { once: true });
  });

  // La red va FUERA del rAF a propósito. Un WebView que arranca sin componer
  // —la app abierta en segundo plano— no corre callbacks de animación, así que
  // un timeout anidado ahí dentro tampoco correría: el splash se quedaría
  // tapando la app hasta que alguien la trajera al frente. Acá siempre corre, y
  // si llega antes que el fundido, apagar de golpe es mejor que no apagar.
  setTimeout(apagar, 600);
}

/* ------------------------------------------------------------------ *
 * Arranque
 * ------------------------------------------------------------------ */

fillVersion();
bootstrap();
Nav.start();
hideSplash();
