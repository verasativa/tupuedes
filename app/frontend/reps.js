/**
 * Módulo reps: conteo por cámara.
 *
 * Toda la lógica de señales, calibración y conteo vive en core/, que es
 * exactamente el mismo código que corre en el laboratorio sobre video grabado.
 * Se copia acá con `npm run core`, igual que vendor/. Este archivo es sólo la
 * UI y el manejo de cámara.
 *
 * Dos niveles de modelo: en reposo `lite` a 5 fps, que basta para un gesto
 * sostenido 1.5 s y casi no gasta; dentro de la serie el modelo elegido a
 * máxima velocidad. Una repetición dura 2-3 s, así que 10 fps sobran para
 * contar — medido diezmando video real de 30 fps.
 */
import { P } from './core/signals.js';
import { SignalStream } from './core/stream.js';
import { Machine } from './core/machine.js';
import { configFor, DEPTH } from './core/exercises.js';
import { GestureWatcher, fitsInFrame } from './core/gestures.js';

const $ = (id) => document.getElementById(id);
const NEED = [11, 12, 23, 24, 25, 26, 27, 28];
const CONN = [[11,12],[11,23],[12,24],[23,24],[11,13],[13,15],[12,14],[14,16],
              [23,25],[25,27],[24,26],[26,28],[27,31],[28,32]];
const TRI = '26,14 86,50 26,86';
const OCT = '90.6,66.8 66.8,90.6 33.2,90.6 9.4,66.8 9.4,33.2 33.2,9.4 66.8,9.4 90.6,33.2';
// Los nombres de fase de la máquina son genéricos; cada ejercicio los muestra
// con el nombre que tienen ahí. En hip thrust el "fondo" es el bloqueo, arriba.
const FASE = {
  squat: { BAJADA: 'bajando', FONDO: 'fondo', SUBIDA: 'subiendo' },
  hipthrust: { BAJADA: 'subiendo', FONDO: 'bloqueo', SUBIDA: 'bajando' },
  plank: {},
};

let ac = null;
function beep(f = 880, ms = 110, d = 0) {
  ac ||= new (window.AudioContext || window.webkitAudioContext)();
  const o = ac.createOscillator(), g = ac.createGain();
  o.connect(g); g.connect(ac.destination); o.frequency.value = f;
  const t = ac.currentTime + d / 1000;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  o.start(t); o.stop(t + ms / 1000 + 0.02);
}


let worker = null, stream = null, running = false;
// Apretón de manos con el worker: ¿está listo para otro cuadro?
let libre = true, ultimoFrame = null;
let estado = 'reposo', badSince = 0, extras = 'skel', frameNo = 0;
let sig = null, machine = null, cfg = null, cfgOpts = null;
let watcher = new GestureWatcher(1500);
let fpsWin = [], msWin = [], lastT = 0, lastCall = 0;

function gestShow(kind, progress) {
  const g = $('r-gest');
  if (!kind) { g.className = ''; return; }
  const play = kind === 'arriba';
  const pts = play ? TRI : OCT, col = play ? '#34c759' : '#ff3b30';
  $('r-gline').setAttribute('points', pts); $('r-gline').setAttribute('stroke', col);
  $('r-gfill').setAttribute('points', pts); $('r-gfill').setAttribute('fill', col);
  $('r-fill-rect').setAttribute('y', String(100 - Math.round(progress * 100)));
  g.className = 'on';
}

/**
 * Señal de logro: se cruzó el óptimo (§13).
 *
 * Se dispara al CRUZAR y no al cerrar la repetición — `machine.optimoAhora`
 * dura un solo cuadro— porque si te quedas en el fondo y no vuelves a subir,
 * el aviso tiene que haber llegado igual. Sirve también para los sostenidos:
 * ahí el óptimo es de tiempo, y la máquina lo levanta con el mismo contrato.
 *
 * Tono propio, distinto del beep de repetición: dos notas que suben, contra la
 * nota única del conteo. A 3 m el audio es el canal que sí llega.
 */
function logro() {
  const d = $('r-logro');
  d.classList.remove('on');
  void d.offsetWidth;   // fuerza reflow: si no, dos logros seguidos no reinician
  d.classList.add('on');
  beep(1320, 90);
  beep(1760, 160, 95);
}

function gestFired(kind) {
  gestShow(kind, 1);
  const g = $('r-gest'); g.className = 'on fired';
  setTimeout(() => { if (g.className.includes('fired')) g.className = ''; }, 720);
}

/** Config y stream se crean al arrancar la cámara y no al empezar la serie,
 *  para que el gesto de partida encuentre todo armado y no se pierdan los
 *  primeros cuadros. Lo que ya NO pasa acá es calibración: ver el comentario
 *  del bucle sobre por qué se sacó el precalentado. */
function nuevaConfig() {
  const ex = $('r-ex').value;
  // Se guardan las opciones, no los umbrales ya resueltos: con esto el
  // laboratorio reconstruye la misma config con `configFor(ex, cfgOpts)` en vez
  // de reprocesar con los valores por defecto.
  cfgOpts = {
    depth: DEPTH[$('r-depth').value] ?? DEPTH.normal,
    optimoMs: (Number($('r-hold').value) || 45) * 1000,
  };
  cfg = configFor(ex, cfgOpts);
  sig = new SignalStream(ex, $('r-ov').width || 720, $('r-ov').height || 1280);
  machine = null;
  const marca = $('r-bar-target');
  if (marca) marca.style.left = `${(cfg.enter ?? 0.62) * 100}%`;
}

function setEstado(e) {
  estado = e;
  worker?.postMessage({ tipo: 'modo', modo: e });
  worker?.postMessage({ tipo: 'ritmo', limiteMs: e === 'serie' ? 0 : 1000 / FPS_REPOSO });
  $('r-frame').className = e === 'serie' ? 'serie' : '';
  $('r-count').className = e === 'serie' ? 'serie' : '';
  $('r-hint').style.display = e === 'serie' ? 'none' : '';
  $('r-hint').textContent = 'brazos arriba para partir';
  $('r-gear').className = e === 'serie' ? 'dim' : '';
  $('r-bar').style.display = e === 'serie' ? '' : 'none';
  if (e === 'serie') {
    // Config nueva en cada serie: el tope aprendido y el reposo son de ESTA
    // serie. Arrastrarlos de la anterior era la otra mitad del problema — con
    // el calibrador tibio de la serie previa, la serie-06 del 2026-08-21 contó
    // 10 donde había 8.
    nuevaConfig();
    machine = new Machine(cfg);
    const ex = $('r-ex').value;
    $('r-count').textContent = (ex === 'plank' || ex === 'carry')
      ? ((cfg?.optimoMs ?? 45000) / 1000).toFixed(1) : '0';
    $('r-bar').firstElementChild.style.width = '0%';
  }
}

async function start() {
  const want = $('r-res').value === '720' ? { width: 1280, height: 720 } : { width: 854, height: 480 };
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', ...want, frameRate: { ideal: 30 } }, audio: false });
  const cam = $('r-cam');
  cam.srcObject = stream; await cam.play();
  $('r-ov').width = cam.videoWidth; $('r-ov').height = cam.videoHeight;

  worker?.terminate();
  worker = new Worker('./reps.worker.mjs', { type: 'module' });
  await new Promise((listo, falla) => {
    worker.onmessage = (e) => {
      if (e.data.tipo === 'listo') listo();
      else if (e.data.tipo === 'error') falla(new Error(`${e.data.fase}: ${e.data.msg}`));
    };
    worker.onerror = (ev) => falla(new Error(ev.message || 'el worker no cargó'));
    worker.postMessage({ tipo: 'init', modelo: $('r-model').value });
  });
  worker.onmessage = alMensaje;
  worker.onerror = (ev) => { $('r-stats').textContent = 'ERROR worker: ' + ev.message; };

  running = true; libre = true; frameNo = 0; ultimoFrame = null;
  setEstado('reposo');
  pedirCuadro();
  requestAnimationFrame(pintar);
}

function stopCam() {
  running = false;
  worker?.terminate(); worker = null; libre = true; ultimoFrame = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  setEstado('reposo');
  $('r-stats').textContent = 'cámara detenida';
  $('r-start').textContent = 'Arrancar cámara';
}

// En reposo basta muestrear lento: el gesto se sostiene 1.5 s.
const FPS_REPOSO = 5;
// Tasa de grabación, independiente de la de inferencia.
const FPS_VIDEO = 10;
// En serie no hay techo: se infiere tan rápido como el modelo dé.
//
// Hubo uno de 5 fps, para bajar el ciclo de trabajo a la mitad. Se sacó porque
// el precio era latencia y la latencia es lo que se siente: el esqueleto va
// como mucho 1000/fps + inferencia por detrás, o sea ~295 ms a 5 fps con
// heavy. Sin techo, eso queda en el piso del modelo — ~95 ms con heavy, ~51
// con full.
//
// Lo que se paga: la GPU queda al ~95% sostenido durante la serie en vez del
// ~50%. Acotado, eso sí, porque las series son ~12 minutos de una sesión de 90
// (§3): lo que hace viable la batería es que heavy corra SÓLO en serie, y eso
// sigue intacto — el techo de reposo, que es el que importa para el gasto
// total, se queda donde está.
//
// La otra salida para el lag, y la más barata, sigue siendo bajar de modelo:
// `full` mide 51 ms contra los 95 de heavy en este teléfono.

/**
 * Captura con apretón de manos: no se manda un cuadro nuevo hasta que volvió el
 * resultado del anterior. Como mucho hay UNO en vuelo, así que no existe cola
 * donde acumular y la latencia queda acotada a un cuadro más una inferencia.
 *
 * Confiar en que el navegador descarte solo no funciona: probado en el banco
 * con `MediaStreamTrackProcessor` y `maxBufferSize: 1`, la cola creció igual
 * hasta tumbar la pestaña por memoria.
 */
async function pedirCuadro() {
  if (!running || !libre || !worker) return;
  const cam = $('r-cam');
  if (!cam.videoWidth) { setTimeout(pedirCuadro, 50); return; }
  libre = false;
  try {
    const bmp = await createImageBitmap(cam);
    worker.postMessage(
      { tipo: 'cuadro', bitmap: bmp, i: frameNo++, t: performance.now() }, [bmp]);
  } catch (e) { libre = true; setTimeout(pedirCuadro, 50); }
}

function alMensaje(e) {
  const m = e.data;
  if (m.tipo === 'descartado') { libre = true; pedirCuadro(); return; }
  if (m.tipo === 'error') {
    // A la consola además de la pantalla: los errores del worker sólo se veían
    // en el teléfono, y depurar por lo que alguien alcanza a leer es lento.
    // Sale por `adb logcat -s Capacitor/Console`.
    console.error('[reps.worker]', m.fase, m.msg);
    $('r-stats').textContent = `ERROR worker [${m.fase}]: ${m.msg}`;
    libre = true; setTimeout(pedirCuadro, 200);
    return;
  }
  if (m.tipo !== 'cuadro') return;
  libre = true;
  // Pedir el siguiente ANTES de procesar: mientras el worker infiere, el hilo
  // principal corre core/, dibuja y actualiza la UI. Los dos trabajan a la vez
  // en vez de turnarse, que era todo el punto.
  pedirCuadro();
  procesarFrame(m.frame, m.ms);
}

/**
 * El pintado, en su propio rAF y desacoplado de la inferencia: repinta a la
 * tasa de la pantalla con el último esqueleto que haya, en vez de sólo cuando
 * llega un resultado. Es lo que hace que se vea fluido aunque el modelo corra
 * a 5 por segundo.
 */
function pintar() {
  if (!running) return;
  const ov = $('r-ov'), c = ov.getContext('2d');
  c.clearRect(0, 0, ov.width, ov.height);
  const f = ultimoFrame;
  if (f && f.ok && extras !== 'none') {
    c.lineWidth = 3;
    c.strokeStyle = estado === 'serie' ? 'rgba(52,199,89,.75)' : 'rgba(154,158,166,.5)';
    for (const [a, b] of CONN) {
      c.beginPath();
      c.moveTo(f.lm[a][0] * ov.width, f.lm[a][1] * ov.height);
      c.lineTo(f.lm[b][0] * ov.width, f.lm[b][1] * ov.height);
      c.stroke();
    }
  }
  requestAnimationFrame(pintar);
}

function procesarFrame(frame, ms) {
  ultimoFrame = frame;
  const t0 = frame.t;
  msWin.push(ms); if (msWin.length > 30) msWin.shift();
  if (lastT) { fpsWin.push(1000 / (t0 - lastT)); if (fpsWin.length > 30) fpsWin.shift(); }
  lastT = t0;
  const ov = $('r-ov');

  let ok = false, tick = null;
  if (frame.ok) {
    ok = fitsInFrame(frame.lm);
    const g = watcher.step(frame.lm, ov.width, ov.height, t0);
    if (g.fired) fire(g.fired, ok);
    else if (g.kind) gestShow(g.kind, g.progress);
    else if (!$('r-gest').className.includes('fired')) gestShow(null, 0);

    // Acá se precalentaba el calibrador con los cuadros del descanso. Se sacó:
    // para la sentadilla dejó de tener sentido cuando el reposo pasó a ser 1.0
    // por construcción, y para el hip thrust era activamente dañino. Su reposo
    // es con la cadera abajo, pero entre series estás de pie —cadera cerca de
    // 170 grados— así que el percentil bajo de la ventana llegaba a la serie
    // apuntando al lugar equivocado y el umbral quedaba inalcanzable hasta que
    // los 30 s de ventana terminaban de botar el descanso. Medido en la sesión
    // del 2026-08-21: en la serie-04 la app contó su primera repetición real a
    // los 27 s, y el laboratorio —que arranca frío— a los 13.
    //
    // Con esto el JSONL vuelve a contener todo lo que determina el conteo: no
    // queda estado que la frontera no transporte.

    if (estado === 'serie' && sig && machine) {
      Rec.frame(frame);
      tick = machine.step(sig.push(frame));
      if (tick.optimo) logro();
      if (Number.isFinite(tick.effort)) {
        const b = $('r-bar').firstElementChild;
        b.style.width = (tick.effort * 100) + '%';
        // Verde recién al alcanzar el objetivo: la barra deja de ser telemetría
        // y pasa a decirte si la repetición va a contar.
        b.style.background = tick.effort >= (cfg.enter ?? 0.62) ? 'var(--green)' : 'var(--yellow)';
      }
      const ex = $('r-ex').value;
      if (ex === 'plank' || ex === 'carry') {
        // Cuenta hacia atrás desde el objetivo, no hacia adelante desde cero.
        // El total acumulado no es lo que estás haciendo: la sesión son seis
        // series de 45 s, así que lo que necesitas ver a 3 m es cuánto te
        // falta para cerrar ESTA. Al llegar a cero se queda en cero y el aviso
        // de logro ya sonó — pasarse no es un error, pero tampoco es la meta.
        const falta = (cfg?.optimoMs ?? 45000) - tick.holdMs;
        $('r-count').textContent = (falta > 0 ? falta / 1000 : 0).toFixed(1);
      } else if (tick.event === 'rep') {
        $('r-count').textContent = tick.reps;
        Rec.event('rep', { n: tick.reps });
        beep(1050, 90);
        $('r-frame').classList.add('pulso'); $('r-count').classList.add('tick');
        setTimeout(() => {
          $('r-frame').classList.remove('pulso'); $('r-count').classList.remove('tick');
        }, 130);
      }
    }
  }

  // La alerta espera 1.5 s: acercarse un momento al teléfono no debe hacerla parpadear.
  if (estado === 'serie' && (!frame.ok || !ok)) { if (!badSince) badSince = t0; } else badSince = 0;
  const alerta = badSince > 0 && t0 - badSince > 1500;
  $('r-warn').style.display = alerta ? '' : 'none';
  $('r-count').classList.toggle('dim', alerta);
  $('r-frame').classList.toggle('alerta', alerta);

  const fps = fpsWin.reduce((a, b) => a + b, 0) / (fpsWin.length || 1);
  const msMedia = msWin.reduce((a, b) => a + b, 0) / (msWin.length || 1);
  if (estado === 'serie') Rec.perf(fps, msMedia);
  const fase = tick ? (FASE[$('r-ex').value]?.[tick.state] ?? tick.state.toLowerCase()) : estado;
  $('r-stats').textContent = `${fase} · ${fps.toFixed(1)} fps · `
    + `${msMedia.toFixed(0)} ms`
    + (tick ? ` · gate ${tick.gate ? 'abierto' : 'cerrado'}` : '')
    + (machine?.cfg?.stepper ? ` · ${machine.cfg.stepper.count} pasos` : '')
    + (tick && machine?.cfg?.kind === 'reps' ? ` · reps ${tick.reps}` : '');
}

async function fire(g, ok) {
  gestFired(g);
  if (g === 'arriba') {
    setEstado('serie'); beep(880, 120);
    if (!ok) { beep(300, 160, 220); beep(300, 160, 440); }
    // El video ya no se ata a la tasa de inferencia. Ese amarre existía porque
    // el `setInterval` del recorder competía con el bucle de inferencia por el
    // hilo principal, y el webm terminaba con la mitad de los cuadros; con la
    // inferencia en el worker no hay con qué competir y el recorder alcanza su
    // tasa sola. 10 fps sobran para reanalizar: el conteo es idéntico de 10 a
    // 2 (hallazgos 4 y 9), y es la tasa que asume el presupuesto de tamaño
    // de §12.
    // Con `await`: `startSet` es asíncrono y sin esperarlo el `serie:inicio`
    // se emitía contra una serie que todavía no existía y se perdía. Pasó en
    // tres de las diez series del 2026-08-19.
    await Rec.startSet(stream, $('r-ex').value, FPS_VIDEO, $('r-cam'), $('r-model').value, cfgOpts);
    Rec.event('serie:inicio', { encuadre: ok });
  } else {
    if (machine) machine.finish(performance.now());
    Rec.event('serie:fin', { reps: machine?.reps.length ?? 0 });
    const out = await Rec.stopSet({ reps: machine?.reps.length ?? 0 });
    setEstado('reposo'); beep(660, 100); beep(440, 140, 130);
    if (out) {
      const mb = (out.videoBytes / 1048576).toFixed(1);
      $('r-hint').textContent = out.saved
        ? `serie ${out.n} guardada · ${mb} MB · ${out.frames} frames`
        : `serie ${out.n} SIN guardar: ${out.error || 'sin filesystem'}`;
      setTimeout(() => { $('r-hint').textContent = 'brazos arriba para partir'; }, 6000);
    }
  }
}

// La cámara y la sesión de grabación se cierran en el `leave` de la pantalla,
// no en el botón: así da lo mismo si sales por el botón del panel o por el
// botón físico del teléfono. Antes sólo el botón lo hacía, y salir por
// cualquier otro lado dejaba la cámara encendida y la sesión sin cerrar.
const NOMBRE_EJ = {
  squat: 'sentadilla', plank: 'plancha', hipthrust: 'hip thrust', carry: 'suitcase carry',
};

/**
 * Lo que antes era un console.log. Cuánto se grabó, cuánto pesa y si se
 * guardó: el aviso de cada serie duraba seis segundos y el de la sesión
 * entera no existía.
 */
function pintarResumen(ses) {
  const r = ses.resumen;
  const box = $('reps-summary-metrics');
  box.innerHTML = '';
  const fila = (t, v) => {
    const d = document.createElement('div');
    d.className = 'summary-row';
    d.innerHTML = `<span>${t}</span><span>${v}</span>`;
    box.appendChild(d);
  };

  const mb = r.bytes ? (r.bytes / 1048576).toFixed(1) + ' MB' : '—';
  fila('Series', String(r.series));
  if (r.reps) fila('Repeticiones', String(r.reps));
  fila('Duración', `${Math.round(r.duracion_sec / 60)} min`);
  fila('Video', mb);
  if (r.ejercicios.length) {
    fila('Ejercicios', r.ejercicios.map((e) => NOMBRE_EJ[e] || e).join(', '));
  }

  $('reps-summary-note').textContent = r.sinGuardar
    ? `Ojo: ${r.sinGuardar} serie(s) no se pudieron guardar.`
    : 'Guardada en el teléfono. Queda en Ajustes › Sesiones.';
}

Nav.on('screen-reps', {
  bar: false,
  leave: async () => {
    stopCam();
    const ses = await Rec.endSession();
    // Devolver un id desvía la salida: en vez del home aterrizas en el resumen
    // de lo que acabas de grabar. Sin series grabadas no hay nada que mostrar.
    if (ses && ses.sets.length && ses.resumen) {
      pintarResumen(ses);
      return 'screen-reps-summary';
    }
  },
});

$('tile-reps').addEventListener('click', () => {
  Nav.go('screen-reps');
  $('r-panel').classList.add('on');
});
$('r-gear').addEventListener('click', () => $('r-panel').classList.add('on'));
$('r-panel').addEventListener('click', (e) => {
  if (e.target.id === 'r-panel') $('r-panel').classList.remove('on');
});
$('r-extras').addEventListener('change', () => { extras = $('r-extras').value; });
for (const id of ['r-ex', 'r-depth']) $(id).addEventListener('change', () => nuevaConfig());
$('r-start').addEventListener('click', async () => {
  try {
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    await ac.resume();
    $('r-start').textContent = 'cargando…';
    if (stream) stopCam();
    await start();
    nuevaConfig();
    await Rec.startSession();
    // Si la banda ya está emparejada se engancha sola y el pulso queda grabado
    // junto al video. Si no hay sensor, la sesión sigue igual.
    if (window.HR && !HR.connected) HR.connect({ useSaved: true }).catch(() => {});
    $('r-panel').classList.remove('on');
    $('r-start').textContent = 'Reiniciar cámara';
  } catch (err) {
    $('r-stats').textContent = 'ERROR ' + err.message;
    $('r-start').textContent = 'Arrancar cámara';
  }
});
$('r-stop').addEventListener('click', () => stopCam());
$('r-back').addEventListener('click', () => Nav.back());

// Salida de emergencia: mantener presionado. Invisible, no se dispara sin
// querer, y funciona aunque no haya pose — que es justo lo que pasa cuando te
// acercas al teléfono y dejas de caber en el cuadro.
let holdT = null;
$('screen-reps').addEventListener('pointerdown', () => {
  holdT = setTimeout(() => {
    setEstado('reposo'); beep(520, 90); beep(400, 120, 110);
    $('r-panel').classList.add('on');
  }, 1200);
});
for (const ev of ['pointerup', 'pointercancel', 'pointerleave'])
  $('screen-reps').addEventListener(ev, () => clearTimeout(holdT));
