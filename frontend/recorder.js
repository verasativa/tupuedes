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
  let mr = null, chunks = [], unsubHr = null, track = null, prevFps = null;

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

  const blobToBase64 = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onloadend = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

  return {
    get active() { return !!cur; }
    ,
    startSession() {
      session = {
        id: new Date().toISOString().replace(/[:.]/g, '-'),
        t0Mono: performance.now(),
        t0Wall: Date.now(),
        sets: [],
      };
      return session.id;
    },

    /** @param {MediaStream} stream @param {string} exercise @param {number} fps */
    async startSet(stream, exercise, fps = 10) {
      if (!session) this.startSession();
      if (cur) await this.stopSet();
      cur = {
        n: session.sets.length + 1, exercise,
        tStart: performance.now(), landmarks: [], hr: [], events: [],
      };

      // Bajar la tasa del track: el recorder graba lo que el track entrega, así
      // que no hace falta dibujar el video en un canvas para diezmarlo.
      track = stream.getVideoTracks()[0];
      try {
        prevFps = track.getSettings().frameRate;
        await track.applyConstraints({ frameRate: { ideal: fps, max: fps } });
      } catch (e) { prevFps = null; }

      chunks = [];
      try {
        mr = new MediaRecorder(stream, { mimeType: mime(), videoBitsPerSecond: 2_000_000 });
        mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
        mr.start(1000);
      } catch (e) { mr = null; cur.videoError = String(e.message || e); }

      if (window.HR) {
        unsubHr = HR.subscribe((bpm) => cur && cur.hr.push([Math.round(performance.now()), bpm]));
        if (HR.bpm != null) cur.hr.push([Math.round(performance.now()), HR.bpm]);
      }
      return cur.n;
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
      unsubHr?.(); unsubHr = null;

      let blob = null;
      if (mr && mr.state !== 'inactive') {
        blob = await new Promise((res) => {
          mr.onstop = () => res(new Blob(chunks, { type: mr.mimeType || 'video/webm' }));
          mr.stop();
        });
      }
      mr = null;
      if (track && prevFps) {
        try { await track.applyConstraints({ frameRate: { ideal: prevFps } }); } catch (e) {}
      }
      track = null;

      const base = `tupuedes/${session.id}/serie-${String(set.n).padStart(2, '0')}`;
      // Objeto liviano: `set.landmarks` se vacía al final y devolverlo entero
      // significaría entregar un arreglo que queda en cero.
      const out = {
        n: set.n, exercise: set.exercise, frames: set.landmarks.length,
        hrSamples: set.hr.length, durMs: set.tEnd - set.tStart,
        videoBytes: blob ? blob.size : 0,
      };
      try {
        // Los landmarks van en JSONL, una línea por frame: mismo formato que el
        // laboratorio, así el video grabado entra directo al arnés de evaluación.
        const header = JSON.stringify({ v: 1, exercise: set.exercise, set: set.n,
          t0Mono: session.t0Mono, t0Wall: session.t0Wall });
        await write(`${base}.jsonl`, [header, ...set.landmarks.map((f) => JSON.stringify(f))].join('\n'), 'utf8');
        await write(`${base}.json`, JSON.stringify({
          exercise: set.exercise, n: set.n, tStart: set.tStart, tEnd: set.tEnd,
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
