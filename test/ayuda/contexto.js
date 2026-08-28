"use strict";

import fs from "node:fs";
import vm from "node:vm";
import { crearReloj } from "./reloj.js";
import { crearDom } from "./dom.js";
import { Zonas } from "../../core/cardio/zonas.js";
import { Tendencia } from "../../core/cardio/tendencia.js";
import {
  MaquinaCardio,
  PROTOCOLO_INTERVALOS,
  PROTOCOLO_FIJO,
  PROTOCOLO_EVALUACION,
  PLAN_EVALUACION,
  pasoDelPlan,
} from "../../core/cardio/fases.js";

/**
 * Carga la app de verdad en un contexto de Node.
 *
 * Lo importante es lo que NO se falsea. `nav.js`, `hr.js`, `storage.js`,
 * `profile.js` y `app.js` se cargan tal cual están, en el mismo orden que
 * `index.html`, sin una línea modificada. Los `const` de nivel superior se
 * comparten entre scripts del mismo contexto igual que entre dos <script>, así
 * que `Store`, `Profile` y compañía se ven entre ellos sin exportar nada.
 *
 * Se falsean exactamente tres cosas, y las tres son frontera con el mundo:
 *
 *   el reloj       para no esperar 42 minutos por sesión
 *   el DOM         porque no hay navegador
 *   `Platform`     que es la banda cardíaca y la pantalla del teléfono
 *
 * `platform.js` no se carga: es sólo cañería de BLE y wake lock, no hay
 * ninguna decisión de entrenamiento adentro, y es justo la costura donde
 * queremos meter las pulsaciones. `recorder.js` tampoco: cardio no lo toca.
 */

const FRONTEND = new URL("../../app/frontend/", import.meta.url);
const ARCHIVOS = ["nav.js", "audio.js", "hr.js", "storage.js", "profile.js", "app.js", "hiit.js"];

/**
 * AudioContext de mentira.
 *
 * Registra qué tono se agendó y cuándo, para poder afirmar que sonó lo que
 * tenía que sonar. Nace suspendido igual que en el navegador sin un gesto del
 * usuario — que es justo el caso que antes se perdía en silencio.
 */
function crearAudio({ estadoInicial = "suspended" } = {}) {
  const tonos = [];
  let contexto = null;

  class AudioContextFalso {
    constructor() {
      this.state = estadoInicial;
      this.currentTime = 0;
      this.destination = { tipo: "destino" };
      contexto = this;
    }
    async resume() {
      this.state = "running";
    }
    async suspend() {
      this.state = "suspended";
    }
    createGain() {
      const envolvente = [];
      return {
        _envolvente: envolvente,
        connect() {},
        gain: {
          setValueAtTime: (v, t) => envolvente.push({ tipo: "fijo", v, t }),
          exponentialRampToValueAtTime: (v, t) => envolvente.push({ tipo: "rampa", v, t }),
        },
      };
    }
    createOscillator() {
      const osc = {
        frequency: { value: 0 },
        _control: null,
        connect(destino) {
          osc._control = destino;
        },
        start(t) {
          osc._inicio = t;
        },
        stop(t) {
          tonos.push({
            hz: osc.frequency.value,
            inicio: osc._inicio,
            fin: t,
            pico: Math.max(...(osc._control?._envolvente || []).map((e) => e.v), 0),
          });
        },
      };
      return osc;
    }
  }

  return {
    Ctor: AudioContextFalso,
    tonos,
    /** El sistema manda la app atrás: Android suspende y no reanuda solo. */
    suspender() {
      if (contexto) contexto.state = "suspended";
    },
    get estado() {
      return contexto ? contexto.state : null;
    },
  };
}

/** localStorage de mentira. Store cae acá cuando no hay Filesystem, que es
 *  exactamente lo que pasa fuera de Capacitor. */
function crearAlmacen(inicial = {}) {
  const datos = new Map(Object.entries(inicial));
  return {
    getItem: (k) => (datos.has(k) ? datos.get(k) : null),
    setItem: (k, v) => datos.set(k, String(v)),
    removeItem: (k) => datos.delete(k),
    clear: () => datos.clear(),
    key: (i) => [...datos.keys()][i] ?? null,
    get length() {
      return datos.size;
    },
  };
}

export function cargarApp({
  inicioMs,
  sensorGuardado = "Polar H10",
  nativo = true,
  responderConfirm = () => true,
  almacenInicial = {},
  audioArrancaEn = "suspended",
} = {}) {
  const reloj = crearReloj(inicioMs);
  const dom = crearDom();
  const audio = crearAudio({ estadoInicial: audioArrancaEn });

  // La banda: `HR.connect()` termina acá, y quien tenga esta referencia puede
  // hacer latir el corazón desde el test.
  const sensor = { onBpm: null, onDisconnect: null, conectado: false };

  const Platform = {
    isNative: nativo,
    apiBase: "/api",
    savedSensor: () => (nativo ? sensorGuardado : null),
    async connectHeartRate({ onBpm, onDisconnect }) {
      sensor.onBpm = onBpm;
      sensor.onDisconnect = onDisconnect;
      sensor.conectado = true;
      return sensorGuardado || "Sensor de prueba";
    },
    async disconnectHeartRate() {
      sensor.conectado = false;
    },
    async keepAwake() {},
    async allowSleep() {},
    async exportJSON() {
      return null;
    },
  };

  const avisos = [];

  // Oyentes colgados del propio `window`. Nav registra ahí el `popstate` del
  // botón atrás del navegador; nada de cardio depende de él, pero tiene que
  // poder registrarse sin reventar.
  const oyentesVentana = new Map();

  const base = {
    console,
    addEventListener(tipo, fn) {
      if (!oyentesVentana.has(tipo)) oyentesVentana.set(tipo, []);
      oyentesVentana.get(tipo).push(fn);
    },
    removeEventListener() {},
    Platform,
    localStorage: crearAlmacen(almacenInicial),
    document: dom.document,
    CustomEvent: dom.CustomEvent,
    history: dom.history,
    navigator: { storage: { estimate: async () => ({ usage: 0, quota: 0 }) } },
    AudioContext: audio.Ctor,
    // En el navegador estas dos llegan por `cardio-core.js`, que es un módulo y
    // por eso corre después de los scripts clásicos. Acá el efecto es el mismo:
    // están puestas antes de que app.js llame a ninguna de las dos.
    Zonas,
    Tendencia,
    MaquinaCardio,
    PROTOCOLO_INTERVALOS,
    PROTOCOLO_FIJO,
    PROTOCOLO_EVALUACION,
    PLAN_EVALUACION,
    pasoDelPlan,
    alert: (msg) => avisos.push(String(msg)),
    confirm: (msg) => Boolean(responderConfirm(String(msg))),
    ...reloj.globales,
  };

  const contexto = vm.createContext(base);

  // `window` tiene que ser el global de verdad: hr.js hace `window.HR = HR` y
  // app.js lo lee de vuelta como `window.HR`. Si fueran dos objetos distintos,
  // el indicador de sensor quedaría apagado para siempre y nadie se enteraría.
  vm.runInContext("globalThis.window = globalThis;", contexto, { filename: "arnes.js" });

  for (const archivo of ARCHIVOS) {
    const ruta = new URL(archivo, FRONTEND);
    vm.runInContext(fs.readFileSync(ruta, "utf8"), contexto, { filename: archivo });
  }

  /** Evalúa una expresión adentro, para leer `state` o llamar una función. */
  const leer = (expresion) => vm.runInContext(expresion, contexto, { filename: "arnes.js" });

  return {
    reloj,
    dom,
    audio,
    avisos,
    contexto,
    leer,

    /**
     * Igual que `leer`, pero devuelve datos del realm de los tests.
     *
     * Un array creado adentro del vm tiene otro `Array.prototype`, y
     * `deepStrictEqual` compara prototipos: comparar contra `[]` falla con un
     * "same structure but not reference-equal" que no dice nada. Para leer
     * resultados —a diferencia de `state`, que tiene que seguir vivo— lo que
     * se quiere es una copia plana, y de paso queda claro que es una foto.
     */
    leerPlano(expresion) {
      return JSON.parse(vm.runInContext(`JSON.stringify(${expresion})`, contexto, { filename: "arnes.js" }));
    },

    /** El `state` vivo de app.js. Se lee y se escribe: es el mismo objeto. */
    get estado() {
      return leer("state");
    },

    /** Dispara un evento de `window`, para los tests que lo necesiten. */
    dispararVentana(tipo, evento = {}) {
      for (const fn of oyentesVentana.get(tipo) || []) fn(evento);
    },

    /** Una pulsación desde la banda, por el mismo camino que en el teléfono. */
    latir(bpm) {
      if (!sensor.onBpm) throw new Error("No hay sensor conectado: llama a conectar() primero.");
      sensor.onBpm(bpm);
    },

    /** La banda se cae. Es el caso que las tres sesiones grabadas no tienen. */
    soltarSensor() {
      if (sensor.onDisconnect) sensor.onDisconnect();
    },

    async conectar() {
      await leer("HR.connect({ useSaved: true })");
    },
  };
}
