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
    async startSession() {
      session = {
        id: new Date().toISOString().replace(/[:.]/g, '-'),
        t0Mono: performance.now(),
        t0Wall: Date.now(),
        sets: [],
        battery: await battery(),
      };
      return session.id;
    },

    /** @param {MediaStream} stream @param {string} exercise @param {number} fps */
    async startSet(stream, exercise, fps = 10, video = null) {
      if (!session) this.startSession();
      if (cur) await this.stopSet();
      cur = {
        n: session.sets.length + 1, exercise,
        tStart: performance.now(), landmarks: [], hr: [], events: [], perf: [],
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
      drawTimer = setInterval(() => {
        try { ctx.drawImage(v, 0, 0, canvas.width, canvas.height); } catch (e) {}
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

    async stopSet() {
      if (!cur) return null;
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

      const base = `tupuedes/${session.id}/serie-${String(set.n).padStart(2, '0')}`;
      // Objeto liviano: `set.landmarks` se vacía al final y devolverlo entero
      // significaría entregar un arreglo que queda en cero.
      const out = {
        n: set.n, exercise: set.exercise, frames: set.landmarks.length,
        hrSamples: set.hr.length, durMs: set.tEnd - set.tStart,
        videoBytes: blob ? blob.size : 0,
        video: set.video, resolutionWarning: set.resolutionWarning,
        perfResumen: set.perfResumen,
      };
      try {
        // Los landmarks van en JSONL, una línea por frame: mismo formato que el
        // laboratorio, así el video grabado entra directo al arnés de evaluación.
        const header = JSON.stringify({ v: 1, exercise: set.exercise, set: set.n,
          t0Mono: session.t0Mono, t0Wall: session.t0Wall });
        await write(`${base}.jsonl`, [header, ...set.landmarks.map((f) => JSON.stringify(f))].join('\n'), 'utf8');
        await write(`${base}.json`, JSON.stringify({
          exercise: set.exercise, n: set.n, tStart: set.tStart, tEnd: set.tEnd,
          video: set.video, resolutionWarning: set.resolutionWarning,
          battery: { start: set.batteryStart, end: set.batteryEnd },
          perf: set.perf, perfResumen: set.perfResumen,
          hr: set.hr, events: set.events, videoBytes: out.videoBytes,
        }, null, 2), 'utf8');
        if (blob && blob.size) {
          await write(`${base}.webm`, await blobToBase64(blob));
        }
        out.saved = true;
      } catch (e) {
        out.saved = false; out.error = String(e.message || e);
        console.warn('no se pudo guardar la serie', e);
      }
      session.sets.push({ ...out });
      set.landmarks.length = 0;
      return out;
    },

    async endSession() {
      if (cur) await this.stopSet();
      if (!session) return null;
      session.batteryEnd = await battery();
      try {
        await write(`tupuedes/${session.id}/sesion.json`, JSON.stringify(session, null, 2), 'utf8');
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
