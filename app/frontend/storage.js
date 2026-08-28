"use strict";

/* ------------------------------------------------------------------ *
 * Almacenamiento local de sesiones
 *
 * La app no habla con ningún backend: todo queda en el teléfono. Eso elimina
 * de un tiro la dependencia de señal (el gimnasio, el modo avión), el CORS, y
 * el acoplamiento entre desplegar el backend y poder entrenar.
 *
 * Dónde se guarda, y por qué cambió
 * ---------------------------------
 * Esto vivía en `localStorage`, que tiene un techo de ~5 MB. Una sesión pesa
 * ~100 KB, así que a las ~50 sesiones se llenaba y la app avisaba "exporta y
 * borra sesiones viejas" — sin que existiera ninguna pantalla para borrarlas.
 * Ahora se escribe al sistema de archivos, junto a lo que graba reps:
 *
 *   tupuedes/cardio-<fecha>/resumen.json   lo que necesita la lista, y nada más
 *   tupuedes/cardio-<fecha>/cardio.json    la sesión completa con sus curvas
 *   tupuedes/<fecha>/resumen.json          lo mismo para una sesión de reps
 *   tupuedes/<fecha>/sesion.json
 *   tupuedes/<fecha>/serie-NN.*            video y landmarks de reps
 *
 * `<fecha>` es la fecha ISO con los dos puntos cambiados por guiones, igual que
 * en recorder.js: ordena por nombre. El prefijo `cardio-` está porque los dos
 * módulos nombran igual y dos sesiones iniciadas en el mismo milisegundo
 * caerían en la misma carpeta.
 *
 * Escritura diferida
 * ------------------
 * La sesión en curso vive en memoria y es la única fuente de verdad mientras
 * entrenas; al disco baja cada pocos segundos. Así la API de acá sigue siendo
 * síncrona —que es lo que app.js espera— y, sobre todo, un disco lleno o lento
 * no puede interrumpirte a mitad de serie. Si la escritura falla te enteras por
 * `onError`, no por un `false` que nadie estaba mirando.
 *
 * En web no hay plugin de sistema de archivos, así que ahí se sigue usando
 * `localStorage` con las claves de siempre. La app nativa es la que entrena.
 * ------------------------------------------------------------------ */

const Store = (() => {
  const INDEX_KEY = "cardio.index";
  const SESSION_PREFIX = "cardio.session.";
  const BASE = "tupuedes";
  const DIR = "DATA";
  const FLUSH_MS = 4000;

  const FS = () => window.Capacitor?.Plugins?.Filesystem;
  const errSubs = new Set();

  /** La sesión en curso: {ref, dir, session, series, readings, sucio}. */
  let live = null;
  let flushTimer = null;
  let ultimoError = null;
  // Las escrituras van encadenadas: nunca dos a la vez sobre el mismo archivo,
  // y quien lee el historial puede esperar a que se asiente lo que se escribió.
  let cola = Promise.resolve();

  function fail(err, contexto) {
    ultimoError = { err: String(err?.message || err), contexto, t: Date.now() };
    console.error("Store: " + contexto, err);
    for (const fn of errSubs) {
      try { fn(ultimoError); } catch (e) { console.warn(e); }
    }
  }

  // Prefijo por tipo, y no sólo la fecha: reps nombra sus carpetas con el mismo
  // ISO, y dos sesiones que empiecen en el mismo milisegundo caerían en la
  // misma carpeta y se pisarían el resumen. Reps se queda sin prefijo para no
  // invalidar lo que ya esté grabado en el teléfono.
  const refDeId = (id) => "cardio-" + new Date(id).toISOString().replace(/[:.]/g, "-");

  /* --- localStorage, que en web sigue siendo el respaldo ------------- */

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      console.error("Dato corrupto en " + key, err);
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      fail(err, "almacenamiento del navegador lleno");
      return false;
    }
  }

  const legacyIndex = () => readJSON(INDEX_KEY, []);

  /* --- sistema de archivos ------------------------------------------ */

  async function write(path, texto) {
    const fs = FS();
    if (!fs) throw new Error("sin sistema de archivos");
    await fs.writeFile({
      path: `${BASE}/${path}`,
      data: texto,
      directory: DIR,
      recursive: true,
      encoding: "utf8",
    });
  }

  async function read(path) {
    const fs = FS();
    if (!fs) return null;
    try {
      const r = await fs.readFile({ path: `${BASE}/${path}`, directory: DIR, encoding: "utf8" });
      return JSON.parse(r.data);
    } catch (err) {
      return null;
    }
  }

  async function dirs() {
    const fs = FS();
    if (!fs) return [];
    try {
      const r = await fs.readdir({ path: BASE, directory: DIR });
      return (r.files || [])
        .filter((f) => f.type === "directory" || !f.type)
        .map((f) => (typeof f === "string" ? f : f.name));
    } catch (err) {
      return []; // todavía no existe: no es un error
    }
  }

  /**
   * El resumen es lo que lee la pantalla de sesiones. Va aparte del archivo
   * completo a propósito: listar veinte sesiones no puede significar parsear
   * veinte curvas de pulso de 100 KB.
   */
  function resumenDe(d) {
    const s = d.session;
    const dur = s.finished_at && s.created_at ? Math.round(s.finished_at - s.created_at) : null;
    return {
      tipo: "cardio",
      modo: s.modo || "cardio",
      ref: live && live.session.id === s.id ? live.ref : refDeId(s.id),
      id: s.id,
      created_at: s.created_at,
      finished_at: s.finished_at,
      nombre: s.name,
      duracion_sec: dur,
      series: d.series.length,
      series_objetivo: s.series_count,
      max_bpm: d.series.length ? Math.max(...d.series.map((x) => x.max_bpm || 0)) : null,
      lecturas: d.readings.length,
    };
  }

  function flush() {
    if (!live || !live.sucio) return cola;
    live.sucio = false;
    const datos = { session: live.session, series: live.series, readings: live.readings };
    const ref = live.ref;
    const actual = live;
    cola = cola.then(async () => {
      if (!FS()) {
        writeJSON(SESSION_PREFIX + actual.session.id, datos);
        return;
      }
      try {
        await write(`${ref}/cardio.json`, JSON.stringify(datos));
        await write(`${ref}/resumen.json`, JSON.stringify(resumenDe(datos), null, 2));
      } catch (err) {
        if (live === actual) live.sucio = true; // se reintenta en el próximo ciclo
        fail(err, "no se pudo guardar la sesión");
      }
    });
    return cola;
  }

  /** Espera a que baje a disco todo lo pendiente. Lo usa el historial. */
  const settle = () => cola;

  function touch() {
    if (!live) return;
    live.sucio = true;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, FLUSH_MS);
  }

  return {
    /** Avisa cuando una escritura falla. La UI lo muestra; acá no se decide. */
    onError(fn) {
      errSubs.add(fn);
      return () => errSubs.delete(fn);
    },
    get lastError() {
      return ultimoError;
    },

    /**
     * Crea la sesión y devuelve su id. Los ids son el timestamp de creación:
     * únicos en la práctica para un solo usuario y ordenables por fecha sin
     * mirar dentro del registro.
     */
    createSession(config) {
      const id = Date.now();
      const session = {
        id,
        name: config.name,
        created_at: id / 1000, // segundos, como el REAL de SQLite
        // Con qué protocolo se entrenó. Sin esto, una sesión de intervalos
        // queda indistinguible de una de cardio en el historial, y sus series
        // no son comparables: 30 s a tope no es lo mismo que 5 min en zona.
        modo: config.modo || "cardio",
        series_count: config.series_count,
        series_duration_sec: config.series_duration_sec,
        range_green_max: config.range_green_max,
        range_yellow_max: config.range_yellow_max,
        range_red_max: config.range_red_max,
        // Copia congelada del perfil al momento de entrenar, no una referencia.
        // El peso cambia con los meses y las calorías se calculan con él: sin
        // este snapshot, cambiar tu peso hoy reescribiría las calorías de
        // julio, y justo lo confiable de estas estimaciones es comparar
        // sesiones entre sí. El pasado no se recalcula.
        profile: config.profile || null,
        // Recuperación de pulso al terminar; la llena finishSession().
        hrr_60_bpm: null,
        hrr_start_bpm: null,
        finished_at: null,
      };

      live = { ref: refDeId(id), session, series: [], readings: [], sucio: true };
      if (!FS()) {
        const idx = legacyIndex();
        idx.unshift({ id, name: session.name, created_at: session.created_at, finished_at: null });
        writeJSON(INDEX_KEY, idx);
      }
      flush();
      return id;
    },

    /** La sesión en curso, desde memoria. Es lo que mira la pantalla final. */
    getSession(id) {
      if (live && live.session.id === id) {
        return { session: live.session, series: live.series, readings: live.readings };
      }
      return readJSON(SESSION_PREFIX + id, null);
    },

    /**
     * Agrega un lote de lecturas. Devuelve true salvo que no haya sesión: ya no
     * puede fallar por disco, porque el disco dejó de estar en el camino.
     */
    addReadings(id, batch) {
      if (!live || live.session.id !== id) return false;
      live.readings.push(...batch);
      touch();
      return true;
    },

    completeSeries(id, idx, payload) {
      if (!live || live.session.id !== id) return false;
      live.series.push({
        idx,
        target_duration_sec: payload.target_duration_sec,
        actual_push_sec: payload.actual_push_sec,
        // Segundos de subida hasta entrar a la zona. Es lo que explica que una
        // sesión de 6×5 min tome 45 min de reloj y no 30; antes quedaba
        // escondido dentro del push con el cronómetro congelado.
        warmup_sec: payload.warmup_sec,
        max_bpm: payload.max_bpm,
        avg_bpm: payload.avg_bpm,
        // Se llena después, en la pausa, si el usuario mira la consola. Puede
        // quedar en null para siempre y todo lo demás sigue funcionando.
        watts: null,
        completed_at: Date.now() / 1000,
      });
      touch();
      return true;
    },

    /** Vatios de una serie ya cerrada. `null` para dejarla en blanco. */
    setSeriesWatts(id, idx, watts) {
      if (!live || live.session.id !== id) return false;
      const row = live.series.find((s) => s.idx === idx);
      if (!row) return false;
      row.watts = watts;
      touch();
      return true;
    },

    finishSession(id, metrics) {
      if (!live || live.session.id !== id) return false;
      live.session.finished_at = Date.now() / 1000;
      if (metrics) {
        live.session.hrr_60_bpm = metrics.hrr_60_bpm ?? null;
        live.session.hrr_start_bpm = metrics.hrr_start_bpm ?? null;
      }
      if (!FS()) {
        const idx = legacyIndex();
        const row = idx.find((s) => s.id === id);
        if (row) row.finished_at = live.session.finished_at;
        writeJSON(INDEX_KEY, idx);
      }
      live.sucio = true;
      // Sin esperar al ciclo: terminar es justo cuando la app se puede cerrar.
      flush();
      return true;
    },

    /* --- historial ---------------------------------------------------- *
     *
     * Lo de acá es asíncrono porque lee el disco, y lo usa sólo la pantalla de
     * sesiones. Nada de esto corre mientras entrenas.
     */

    /**
     * Las dos clases de sesión en una sola lista, de la más nueva a la más
     * vieja. Cardio y reps escriben formatos distintos porque miden cosas
     * distintas; lo que comparten es el `resumen.json`.
     */
    async listAll() {
      await settle();
      const filas = [];

      for (const ref of await dirs()) {
        const r = await read(`${ref}/resumen.json`);
        if (r) {
          filas.push({ ...r, ref });
          continue;
        }
        // Sin resumen: o es de reps y todavía no lo escribía, o la app se cerró
        // a mitad. Se reconstruye de lo que haya, para que nada quede invisible.
        const ses = await read(`${ref}/sesion.json`);
        if (ses) {
          filas.push({
            tipo: "reps",
            ref,
            created_at: ses.t0Wall ? ses.t0Wall / 1000 : null,
            series: (ses.sets || []).length,
            reps: (ses.sets || []).reduce((a, s) => a + (s.reps || 0), 0),
            bytes: (ses.sets || []).reduce((a, s) => a + (s.videoBytes || 0), 0),
          });
          continue;
        }
        const card = await read(`${ref}/cardio.json`);
        if (card) filas.push({ ...resumenDe(card), ref, incompleta: true });
      }

      // Las viejas de localStorage siguen apareciendo: se pueden mirar,
      // exportar y borrar, pero no se migran solas (ver `legacy`).
      if (!FS() || filas.length === 0 || legacyIndex().length) {
        for (const row of legacyIndex()) {
          const d = readJSON(SESSION_PREFIX + row.id, null);
          if (!d) continue;
          filas.push({ ...resumenDe(d), ref: null, legacy: true, id: row.id });
        }
      }

      return filas.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    },

    /** La sesión completa, para exportar o para mirarla en detalle. */
    async readFull(fila) {
      if (fila.legacy) return readJSON(SESSION_PREFIX + fila.id, null);
      if (fila.tipo === "reps") return await read(`${fila.ref}/sesion.json`);
      return await read(`${fila.ref}/cardio.json`);
    },

    async remove(fila) {
      if (fila.legacy) {
        localStorage.removeItem(SESSION_PREFIX + fila.id);
        writeJSON(INDEX_KEY, legacyIndex().filter((s) => s.id !== fila.id));
        return true;
      }
      const fs = FS();
      if (!fs) return false;
      try {
        await fs.rmdir({ path: `${BASE}/${fila.ref}`, directory: DIR, recursive: true });
        return true;
      } catch (err) {
        fail(err, "no se pudo borrar la sesión");
        return false;
      }
    },

    /**
     * Cuánto ocupa todo, en bytes. Antes esto sólo contaba `localStorage`, o
     * sea sólo cardio: los ~180 MB por sesión que deja el video de reps no
     * aparecían en ninguna parte.
     */
    async usage() {
      await settle();
      let bytes = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("cardio.")) bytes += (localStorage.getItem(k) || "").length;
      }
      const fs = FS();
      if (fs) {
        for (const ref of await dirs()) {
          try {
            const r = await fs.readdir({ path: `${BASE}/${ref}`, directory: DIR });
            for (const f of r.files || []) bytes += f.size || 0;
          } catch (err) {
            /* carpeta que desapareció entre medio: no es un error */
          }
        }
      }
      return bytes;
    },

    /** Cuántas sesiones quedan en el almacenamiento viejo del navegador. */
    legacyCount() {
      return legacyIndex().length;
    },

    /**
     * Todo el historial en un solo JSON, para sacarlo del teléfono.
     *
     * `includeProfile: false` saca el bloque demográfico de cada sesión. Existe
     * porque este archivo sale por el diálogo de compartir de Android — correo,
     * Drive, Telegram — y con edad, peso y perfil hormonal adentro deja de ser
     * una curva de pulso y pasa a ser un registro de salud identificable. Las
     * curvas y los resúmenes por serie se van igual; lo único que cambia es si
     * viaja quién eres.
     */
    async exportAll({ includeProfile = true } = {}) {
      const filas = await this.listAll();
      await settle();
      const sessions = [];
      const reps = [];
      for (const fila of filas) {
        const d = await this.readFull(fila);
        if (!d) continue;
        if (fila.tipo === "reps") reps.push(d);
        else sessions.push(d);
      }

      return {
        exported_at: new Date().toISOString(),
        app: "Tú puedes",
        sessions: includeProfile
          ? sessions
          : sessions.map((s) => ({ ...s, session: { ...s.session, profile: null } })),
        reps,
      };
    },
  };
})();
