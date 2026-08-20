"use strict";

/* ------------------------------------------------------------------ *
 * Almacenamiento local de sesiones
 *
 * La app no habla con ningún backend: todo queda en el teléfono. Eso elimina
 * de un tiro la dependencia de señal (el gimnasio, el modo avión), el CORS, y
 * el acoplamiento entre desplegar el backend y poder entrenar.
 *
 * El formato espeja el esquema SQLite de `backend/main.py` a propósito: un
 * export de acá se puede importar allá sin transformar nada, si algún día
 * quieres el historial en el server.
 *
 *   cardio.index         -> [{id, name, created_at, finished_at}, ...]
 *   cardio.session.<id>  -> {session, series[], readings[]}
 *
 * El índice va aparte para poder listar sesiones sin deserializar las curvas
 * completas de BPM, que son lo pesado.
 * ------------------------------------------------------------------ */

const Store = (() => {
  const INDEX_KEY = "cardio.index";
  const SESSION_PREFIX = "cardio.session.";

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
      // QuotaExceededError: el almacenamiento del navegador ronda los 5 MB y
      // una sesión de 30 min pesa ~100 KB, así que esto recién aparece a las
      // ~50 sesiones. No borramos nada solos: avisamos y que decida el usuario.
      console.error("No se pudo guardar (¿almacenamiento lleno?)", err);
      return false;
    }
  }

  function index() {
    return readJSON(INDEX_KEY, []);
  }

  return {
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

      writeJSON(SESSION_PREFIX + id, { session, series: [], readings: [] });
      const idx = index();
      idx.unshift({ id, name: session.name, created_at: session.created_at, finished_at: null });
      writeJSON(INDEX_KEY, idx);
      return id;
    },

    getSession(id) {
      return readJSON(SESSION_PREFIX + id, null);
    },

    listSessions() {
      return index();
    },

    /** Agrega un lote de lecturas. Devuelve false si no se pudo guardar. */
    addReadings(id, batch) {
      const data = this.getSession(id);
      if (!data) return false;
      data.readings.push(...batch);
      return writeJSON(SESSION_PREFIX + id, data);
    },

    completeSeries(id, idx, payload) {
      const data = this.getSession(id);
      if (!data) return false;
      data.series.push({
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
      return writeJSON(SESSION_PREFIX + id, data);
    },

    /** Vatios de una serie ya cerrada. `null` para dejarla en blanco. */
    setSeriesWatts(id, idx, watts) {
      const data = this.getSession(id);
      if (!data) return false;
      const row = data.series.find((s) => s.idx === idx);
      if (!row) return false;
      row.watts = watts;
      return writeJSON(SESSION_PREFIX + id, data);
    },

    finishSession(id, metrics) {
      const data = this.getSession(id);
      if (!data) return false;
      data.session.finished_at = Date.now() / 1000;
      if (metrics) {
        data.session.hrr_60_bpm = metrics.hrr_60_bpm ?? null;
        data.session.hrr_start_bpm = metrics.hrr_start_bpm ?? null;
      }
      writeJSON(SESSION_PREFIX + id, data);

      const idx = index();
      const row = idx.find((s) => s.id === id);
      if (row) row.finished_at = data.session.finished_at;
      return writeJSON(INDEX_KEY, idx);
    },

    deleteSession(id) {
      localStorage.removeItem(SESSION_PREFIX + id);
      writeJSON(INDEX_KEY, index().filter((s) => s.id !== id));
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
    exportAll({ includeProfile = true } = {}) {
      const sessions = index()
        .map((row) => this.getSession(row.id))
        .filter(Boolean);

      return {
        exported_at: new Date().toISOString(),
        app: "BPM Dash",
        sessions: includeProfile
          ? sessions
          : sessions.map((s) => ({
              ...s,
              session: { ...s.session, profile: null },
            })),
      };
    },

    /** Cuánto espacio llevan ocupado las sesiones, en KB. */
    usageKB() {
      let bytes = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("cardio.")) bytes += (localStorage.getItem(k) || "").length;
      }
      return Math.round(bytes / 1024);
    },
  };
})();
