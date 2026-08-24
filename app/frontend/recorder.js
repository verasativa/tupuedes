/**
 * Grabación de sesión: video, inferencias, pulsaciones y eventos.
 *
 * Un archivo por serie, no uno por sesión: las series duran menos de un minuto,
 * así cada blob es de pocos MB y no hay que sostener 100 MB en memoria para
 * convertirlos a base64. Y como se graba sólo durante las series, una sesión de
 * 90 minutos deja unos 12 minutos de video.
 *
 * El video se graba a los fps de inferencia, no a 30: para contar sobran 10, y
 * bajar la tasa es lo que hace viable el tamaño.
 *
 * Todo comparte el mismo reloj monótono (`performance.now()`), y la sesión
 * guarda su ancla a hora de pared para poder alinear después.
 */
const Rec = (() => {
  const FS = () => window.Capacitor?.Plugins?.Filesystem;
  const DIR = 'DATA';

  let session = null;   // { id, t0Mono, t0Wall, sets: [] }
  let cur = null;       // serie en curso
  let guardando = null; // escritura de una serie todavía en vuelo
  let mr = null, chunks = [], unsubHr = null, canvas = null, drawTimer = null, recStream = null;

  function mime() {
    for (const m of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']) {
      if (window.MediaRecorder?.isTypeSupported?.(m)) return m;
    }
    return '';
  }

  async function write(path, data, encoding) {
    const fs = FS();
    if (!fs) return false;
    await fs.writeFile({ path, data, directory: DIR, recursive: true, ...(encoding ? { encoding } : {}) });
    return true;
  }

  /* --- Escritura por trozos, que es lo que evita el ANR -------------------- *
   *
   * Capacitor pasa el contenido del archivo DENTRO del objeto del mensaje al
   * puente, y ese objeto se serializa a JSON antes de cruzar. La serie de
   * planchas del 19-08 fueron 26 MB de JSONL más 33 MB de base64 en dos
   * llamadas: decenas de MB de `JSON.stringify` con el hilo tomado de punta a
   * punta, y Android declarando ANR a los 5 s.
   *
   * El plugin trae `readFileInChunks` pero no su simétrico, así que se arma a
   * mano: `writeFile` con el primer trozo y `appendFile` con el resto, cediendo
   * el hilo entre uno y otro. Ninguna llamada al puente pasa de un trozo, y
   * entre trozo y trozo el WebView alcanza a pintar y el watchdog de Android ve
   * una app viva.
   * ------------------------------------------------------------------------ */

  const TROZO_TXT = 256 * 1024;

  /** Múltiplo de 3, y no es cosmético: cada trozo se codifica en base64 por
   *  separado y del otro lado se decodifica y se concatena. Si el corte cayera
   *  a mitad de un grupo de tres bytes, base64 metería su relleno en medio del
   *  archivo y el .webm saldría corrupto. 786432 = 262144 * 3. */
  const TROZO_BIN = 768 * 1024;

  /** Cede el hilo de verdad. Un `await` sobre una promesa ya resuelta no
   *  alcanza: eso es microtarea, y el bucle de eventos no llega a pintar. */
  const cede = () => new Promise((r) => setTimeout(r, 0));

  /** @param {string} path @param {Iterable<string>|AsyncIterable<string>} trozos */
  async function writeTrozos(path, trozos, encoding) {
    const fs = FS();
    if (!fs) return false;
    const opts = encoding ? { encoding } : {};
    let primero = true;
    for await (const data of trozos) {
      if (primero) {
        await fs.writeFile({ path, data, directory: DIR, recursive: true, ...opts });
        primero = false;
      } else {
        await fs.appendFile({ path, data, directory: DIR, ...opts });
      }
      await cede();
    }
    // Un archivo vacío sigue siendo un archivo. Sin esto, una serie sin un solo
    // frame deja el .jsonl inexistente y el resumen diciendo que se guardó.
    if (primero) await fs.writeFile({ path, data: '', directory: DIR, recursive: true, ...opts });
    return true;
  }

  /** El JSONL, sin construir nunca la cadena entera: 26 MB de `join` son un
   *  bloqueo largo por sí solos, antes de que el puente vea nada. */
  function* trozosJsonl(header, frames) {
    let buf = header;
    for (const f of frames) {
      buf += '\n' + JSON.stringify(f);
      if (buf.length >= TROZO_TXT) { yield buf; buf = ''; }
    }
    if (buf) yield buf;
  }

  /** El video, troceado ANTES de codificar. `readAsDataURL` sobre 33 MB deja
   *  además una cadena de 44 MB viva en memoria; por trozos son ~1 MB. */
  async function* trozosBase64(blob) {
    for (let i = 0; i < blob.size; i += TROZO_BIN) {
      yield await blobToBase64(blob.slice(i, i + TROZO_BIN));
    }
  }

  /** El nivel de batería sale de navigator.getBattery(), que el WebView sí
   *  expone: no hace falta plugin. Se guarda al abrir y cerrar cada serie, que
   *  es lo que después permite proyectar si la sesión alcanza. */
  async function battery() {
    try {
      if (!navigator.getBattery) return null;
      const b = await navigator.getBattery();
      return { level: Math.round(b.level * 100), charging: b.charging, t: Math.round(performance.now()) };
    } catch (e) { return null; }
  }

  const blobToBase64 = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onloadend = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

  return {
    get active() { return !!cur; }
    ,
    /**
     * Cierra lo que estuviera abierto antes de abrir lo nuevo.
     *
     * Sin esto —"Arrancar cámara" llamaba acá con una sesión viva— la sesión
     * anterior quedaba huérfana en memoria: nunca corría su `endSession`, así
     * que se quedaba sin `sesion.json` y sin `resumen.json`, y por lo tanto
     * fuera del historial aunque sus series estuvieran en disco. Peor: una
     * serie todavía abierta se escribía después bajo la carpeta de la sesión
     * NUEVA conservando su número viejo, y la serie real con ese número la
     * pisaba. Pasó el 2026-08-21: una sentadilla de 68 s y 5.6 MB terminó
     * escrita como `15-15-28/serie-04` y la borró el hip thrust n=4.
     */
    async startSession() {
      if (session) { try { await this.endSession(); } catch (e) { console.warn(e); } }
      session = {
        id: new Date().toISOString().replace(/[:.]/g, '-'),
        t0Mono: performance.now(),
        t0Wall: Date.now(),
        sets: [],
        battery: await battery(),
      };
      return session.id;
    },

    /** @param {MediaStream} stream @param {string} exercise @param {number} fps
     *  @param {object} [cfg] umbrales con que corre la máquina, para el header */
    async startSet(stream, exercise, fps = 10, video = null, model = null, cfg = null) {
      if (!session) await this.startSession();
      if (cur) await this.stopSet();
      cur = {
        // La serie se queda con la referencia a SU sesión, y no vuelve a leer
        // la global al escribir: entre que empieza y que se guarda pueden
        // pasar 30 s de base64, y en ese rato la global puede ser otra.
        ses: session,
        // Qué modelo corrió es parte del registro: sin eso, comparar el
        // rendimiento o el conteo entre sesiones es adivinar.
        n: session.sets.length + 1, exercise, model, cfg,
        tStart: performance.now(), landmarks: [], hr: [], events: [], perf: [], videoT: [],
        batteryStart: await battery(),
      };

      // Se graba un canvas, no el track directo.
      //
      // El track reporta 720x1280 (vertical) y es lo que ve MediaPipe, pero
      // MediaRecorder escribía 1280x720: la orientación nativa del sensor. El
      // archivo quedaba en distinta orientación que el stream analizado, así
      // que reanalizarlo después metía la pose de costado — el mismo problema
      // de rotación que ya nos costó caro con los videos del teléfono.
      //
      // Dibujar cuesta un drawImage por frame, que a 10 fps es despreciable, y
      // de paso fija resolución y tasa sin depender de que la cámara respete
      // las restricciones.
      const v = video;
      canvas = document.createElement('canvas');
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext('2d');
      // Un timestamp por cuadro dibujado, en el mismo reloj que el `t` de los
      // landmarks. Sin esto, alinear el webm con el JSONL es un supuesto:
      // `setInterval` no garantiza su tasa y un cuadro que no se dibuja no deja
      // rastro, así que la única forma de saber a qué instante corresponde el
      // cuadro k del video era suponer que no se cayó ninguno. En la sesión del
      // 19-08 eso daba 379 cuadros de video contra 710 de landmarks, y el
      // esqueleto terminaba 1.9 s detrás del cuerpo al final de la serie.
      //
      // El guard va arriba y no sólo en el push: si `cur` ya se anuló, dibujar
      // sin registrar dejaría el arreglo corrido respecto del video.
      drawTimer = setInterval(() => {
        if (!cur) return;
        try {
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          cur.videoT.push(Math.round(performance.now()));
        } catch (e) {}
      }, Math.round(1000 / fps));
      cur.video = { w: canvas.width, h: canvas.height, fps };

      chunks = [];
      try {
        recStream = canvas.captureStream(fps);
        mr = new MediaRecorder(recStream, { mimeType: mime(), videoBitsPerSecond: 2_000_000 });
        mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
        mr.start(1000);
      } catch (e) { mr = null; cur.videoError = String(e.message || e); }

      if (window.HR) {
        unsubHr = HR.subscribe((bpm) => cur && cur.hr.push([Math.round(performance.now()), bpm]));
        if (HR.bpm != null) cur.hr.push([Math.round(performance.now()), HR.bpm]);
      }
      return cur.n;
    },

    /**
     * Rendimiento por serie. La temperatura no es accesible desde el WebView y
     * PressureObserver no existe en este Android, así que el throttling se mide
     * por su efecto: si los fps sostenidos caen y los ms de inferencia suben a
     * lo largo de la sesión, el teléfono está estrangulando. Se guarda una
     * muestra por segundo más el resumen.
     */
    perf(fps, ms) {
      if (!cur) return;
      const t = performance.now();
      if (t - (cur.lastPerf || 0) < 1000) return;
      cur.lastPerf = t;
      cur.perf.push([Math.round(t), +fps.toFixed(1), Math.round(ms)]);
    },

    /** Un frame de landmarks, en el mismo formato que consume core/ y que el lab. */
    frame(f) {
      if (cur) cur.landmarks.push(f);
    },

    event(name, extra) {
      if (cur) cur.events.push({ t: Math.round(performance.now()), name, ...(extra || {}) });
    },

    /** @param {object} [extra] lo que sólo sabe la UI, como cuántas repeticiones. */
    /**
     * `cur` se anula en la primera línea de la escritura, así que un
     * `endSession` que llegue mientras se guardan los 30 MB de una serie no ve
     * nada pendiente y escribe el resumen con `sets: []`. Pasó de verdad: la
     * sesión de planchas quedó con sus archivos en disco y el índice diciendo
     * cero series. Por eso la promesa en vuelo queda accesible.
     */
    async stopSet(extra) {
      if (!cur) return null;
      const p = this._escribirSet(extra);
      guardando = p;
      try { return await p; } finally { if (guardando === p) guardando = null; }
    },

    async _escribirSet(extra) {
      const set = cur; cur = null;
      set.tEnd = performance.now();
      set.batteryEnd = await battery();
      // Resumen: el promedio dice cuánto rinde, el peor 10% y la comparación
      // entre el principio y el final de la serie dicen si se está degradando.
      const f = set.perf.map((x) => x[1]).sort((a, b) => a - b);
      const m = set.perf.map((x) => x[2]);
      const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
      const head = set.perf.slice(0, 5).map((x) => x[1]);
      const tail = set.perf.slice(-5).map((x) => x[1]);
      set.perfResumen = f.length ? {
        fpsMedia: +mean(f).toFixed(1),
        fpsPeor10: f[Math.floor(f.length * 0.1)],
        msMedia: Math.round(mean(m)),
        fpsInicio: head.length ? +mean(head).toFixed(1) : null,
        fpsFinal: tail.length ? +mean(tail).toFixed(1) : null,
      } : null;
      unsubHr?.(); unsubHr = null;

      let blob = null;
      if (mr && mr.state !== 'inactive') {
        blob = await new Promise((res) => {
          mr.onstop = () => res(new Blob(chunks, { type: mr.mimeType || 'video/webm' }));
          mr.stop();
        });
      }
      mr = null;
      clearInterval(drawTimer); drawTimer = null;
      recStream?.getTracks().forEach((t) => t.stop());
      recStream = null; canvas = null;

      const ses = set.ses;
      const base = `tupuedes/${ses.id}/serie-${String(set.n).padStart(2, '0')}`;
      // Objeto liviano: `set.landmarks` se vacía al final y devolverlo entero
      // significaría entregar un arreglo que queda en cero.
      const out = {
        ...(extra || {}),
        n: set.n, exercise: set.exercise, model: set.model, frames: set.landmarks.length,
        hrSamples: set.hr.length, durMs: set.tEnd - set.tStart,
        videoBytes: blob ? blob.size : 0,
        video: set.video, resolutionWarning: set.resolutionWarning,
        perfResumen: set.perfResumen,
      };
      try {
        // Los landmarks van en JSONL, una línea por frame: mismo formato que el
        // laboratorio, así el video grabado entra directo al arnés de evaluación.
        // `cfg` son los umbrales con que corrió la máquina. Sin eso el
        // laboratorio reprocesa el JSONL con los valores por defecto y compara
        // dos cosas distintas: la profundidad la elige el usuario en la UI.
        const header = JSON.stringify({ v: 1, exercise: set.exercise, set: set.n,
          model: set.model, cfg: set.cfg ?? null,
          t0Mono: ses.t0Mono, t0Wall: ses.t0Wall });
        await writeTrozos(`${base}.jsonl`, trozosJsonl(header, set.landmarks), 'utf8');
        await write(`${base}.json`, JSON.stringify({
          exercise: set.exercise, n: set.n, model: set.model, cfg: set.cfg ?? null,
          tStart: set.tStart, tEnd: set.tEnd,
          video: set.video, videoT: set.videoT, resolutionWarning: set.resolutionWarning,
          battery: { start: set.batteryStart, end: set.batteryEnd },
          perf: set.perf, perfResumen: set.perfResumen,
          hr: set.hr, events: set.events, videoBytes: out.videoBytes,
        }, null, 2), 'utf8');
        if (blob && blob.size) {
          await writeTrozos(`${base}.webm`, trozosBase64(blob), null);
        }
        out.saved = true;
      } catch (e) {
        out.saved = false; out.error = String(e.message || e);
        console.warn('no se pudo guardar la serie', e);
      }
      ses.sets.push({ ...out });
      set.landmarks.length = 0;
      return out;
    },

    async endSession() {
      if (cur) await this.stopSet();
      // Y si una serie se estaba guardando cuando llegamos, esperarla: el
      // chequeo de arriba no la ve porque `cur` ya es null.
      if (guardando) { try { await guardando; } catch (e) { console.warn(e); } }
      if (!session) return null;
      session.batteryEnd = await battery();
      // El resumen va aparte del archivo completo y con el mismo nombre que el
      // de cardio: es lo único que abre la pantalla de sesiones para listar.
      const resumen = {
        tipo: 'reps',
        ref: session.id,
        created_at: session.t0Wall / 1000,
        duracion_sec: Math.round((performance.now() - session.t0Mono) / 1000),
        series: session.sets.length,
        reps: session.sets.reduce((a, s) => a + (s.reps || 0), 0),
        bytes: session.sets.reduce((a, s) => a + (s.videoBytes || 0), 0),
        ejercicios: [...new Set(session.sets.map((s) => s.exercise))],
        sinGuardar: session.sets.filter((s) => !s.saved).length,
      };
      session.resumen = resumen;
      try {
        await write(`tupuedes/${session.id}/sesion.json`, JSON.stringify(session, null, 2), 'utf8');
        await write(`tupuedes/${session.id}/resumen.json`, JSON.stringify(resumen, null, 2), 'utf8');
      } catch (e) { console.warn(e); }
      const s = session; session = null;
      return s;
    },

    get summary() {
      if (!session) return null;
      const b = session.sets.reduce((a, s) => a + (s.videoBytes || 0), 0);
      return { id: session.id, sets: session.sets.length, mb: (b / 1048576).toFixed(1) };
    },
  };
})();
window.Rec = Rec;
