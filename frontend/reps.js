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
import { FilesetResolver, PoseLandmarker } from './vendor/mp/vision_bundle.mjs';
import { fromMediaPipe, P } from './core/signals.js';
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


let lmRest = null, lmWork = null, active = null, stream = null, running = false;
let estado = 'reposo', badSince = 0, extras = 'skel', frameNo = 0;
let sig = null, machine = null, cfg = null;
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

function gestFired(kind) {
  gestShow(kind, 1);
  const g = $('r-gest'); g.className = 'on fired';
  setTimeout(() => { if (g.className.includes('fired')) g.className = ''; }, 720);
}

/** Config y stream se crean al arrancar la cámara, no al empezar la serie: así
 *  el calibrador ve tu postura de pie durante el descanso y la referencia ya
 *  existe cuando haces el gesto. Sin esto, los primeros segundos de cada serie
 *  eran ciegos y la primera repetición se perdía — pasó en dos de las tres
 *  series de prueba. */
function nuevaConfig() {
  const ex = $('r-ex').value;
  cfg = configFor(ex, { depth: DEPTH[$('r-depth').value] ?? DEPTH.normal });
  sig = new SignalStream(ex, $('r-ov').width || 720, $('r-ov').height || 1280);
  machine = null;
  const marca = $('r-bar-target');
  if (marca) marca.style.left = `${(cfg.enter ?? 0.62) * 100}%`;
}

function setEstado(e) {
  estado = e;
  active = e === 'serie' ? lmWork : lmRest;
  $('r-frame').className = e === 'serie' ? 'serie' : '';
  $('r-count').className = e === 'serie' ? 'serie' : '';
  $('r-hint').style.display = e === 'serie' ? 'none' : '';
  $('r-hint').textContent = 'brazos arriba para partir';
  $('r-gear').className = e === 'serie' ? 'dim' : '';
  $('r-bar').style.display = e === 'serie' ? '' : 'none';
  if (e === 'serie') {
    if (!cfg) nuevaConfig();
    machine = new Machine(cfg);   // conserva el calibrador ya precalentado
    const ex = $('r-ex').value;
    $('r-count').textContent = (ex === 'plank' || ex === 'carry') ? '0.0' : '0';
    $('r-bar').firstElementChild.style.width = '0%';
  }
}

async function mk(fileset, model) {
  return PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: `./models/pose_landmarker_${model}.task`, delegate: 'GPU' },
    runningMode: 'VIDEO', numPoses: 1,
  });
}

async function start() {
  const want = $('r-res').value === '720' ? { width: 1280, height: 720 } : { width: 854, height: 480 };
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', ...want, frameRate: { ideal: 30 } }, audio: false });
  const cam = $('r-cam');
  cam.srcObject = stream; await cam.play();
  $('r-ov').width = cam.videoWidth; $('r-ov').height = cam.videoHeight;
  const fileset = await FilesetResolver.forVisionTasks('./vendor/mp/wasm');
  // Los dos se crean juntos y se conservan vivos: reconstruir el pesado al
  // empezar la serie costaría ~2 s justo cuando ya estás en posición.
  lmRest = await mk(fileset, 'lite');
  lmWork = await mk(fileset, $('r-model').value);
  running = true; setEstado('reposo'); loop();
}

function stopCam() {
  running = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  setEstado('reposo');
  $('r-stats').textContent = 'cámara detenida';
  $('r-start').textContent = 'Arrancar cámara';
}

function loop() {
  if (!running) return;
  const limit = estado === 'serie' ? 0 : 5;
  const now = performance.now();
  if (limit && now - lastCall < 1000 / limit) { requestAnimationFrame(loop); return; }
  lastCall = now;

  const t0 = performance.now();
  const res = active.detectForVideo($('r-cam'), t0);
  msWin.push(performance.now() - t0); if (msWin.length > 30) msWin.shift();
  if (lastT) { fpsWin.push(1000 / (t0 - lastT)); if (fpsWin.length > 30) fpsWin.shift(); }
  lastT = t0;

  const frame = fromMediaPipe(res, frameNo++, t0);
  const ov = $('r-ov'), c = ov.getContext('2d');
  c.clearRect(0, 0, ov.width, ov.height);
  if (frame.ok && extras !== 'none') {
    c.lineWidth = 3;
    c.strokeStyle = estado === 'serie' ? 'rgba(52,199,89,.75)' : 'rgba(154,158,166,.5)';
    for (const [a, b] of CONN) {
      c.beginPath();
      c.moveTo(frame.lm[a][0] * ov.width, frame.lm[a][1] * ov.height);
      c.lineTo(frame.lm[b][0] * ov.width, frame.lm[b][1] * ov.height);
      c.stroke();
    }
  }

  let ok = false, tick = null;
  if (frame.ok) {
    ok = fitsInFrame(frame.lm);
    const g = watcher.step(frame.lm, ov.width, ov.height, t0);
    if (g.fired) fire(g.fired, ok);
    else if (g.kind) gestShow(g.kind, g.progress);
    else if (!$('r-gest').className.includes('fired')) gestShow(null, 0);

    if (estado !== 'serie' && sig && cfg?.calibrator) {
      const s0 = sig.push(frame);
      const raw = cfg.signal ? cfg.signal(s0) : NaN;
      if (Number.isFinite(raw)) cfg.calibrator.push(raw, t0);
    }

    if (estado === 'serie' && sig && machine) {
      Rec.frame(frame);
      tick = machine.step(sig.push(frame));
      if (Number.isFinite(tick.effort)) {
        const b = $('r-bar').firstElementChild;
        b.style.width = (tick.effort * 100) + '%';
        // Verde recién al alcanzar el objetivo: la barra deja de ser telemetría
        // y pasa a decirte si la repetición va a contar.
        b.style.background = tick.effort >= (cfg.enter ?? 0.62) ? 'var(--green)' : 'var(--yellow)';
      }
      const ex = $('r-ex').value;
      if (ex === 'plank' || ex === 'carry') {
        $('r-count').textContent = (tick.holdMs / 1000).toFixed(1);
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
  requestAnimationFrame(loop);
}

async function fire(g, ok) {
  gestFired(g);
  if (g === 'arriba') {
    setEstado('serie'); beep(880, 120);
    if (!ok) { beep(300, 160, 220); beep(300, 160, 440); }
    Rec.startSet(stream, $('r-ex').value, 10, $('r-cam'));
    Rec.event('serie:inicio', { encuadre: ok });
  } else {
    if (machine) machine.finish(performance.now());
    Rec.event('serie:fin', { reps: machine?.reps.length ?? 0 });
    const out = await Rec.stopSet();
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

$('tile-reps').addEventListener('click', () => {
  showScreen('screen-reps');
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
    Rec.startSession();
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
$('r-back').addEventListener('click', async () => {
  stopCam();
  const s = await Rec.endSession();
  if (s) console.log('sesión guardada', s.id, s.sets.length, 'series');
  showScreen('screen-home');
});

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
