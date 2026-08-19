/**
 * Módulo reps: conteo por cámara.
 *
 * Dos niveles de modelo a propósito: en reposo corre `lite` a 5 fps, que basta
 * para detectar un gesto sostenido 1.5 s y casi no gasta; dentro de la serie
 * corre el modelo elegido a máxima velocidad. Como una repetición dura 2-3 s,
 * 10 fps sobran para contar — medido diezmando video real de 30 fps.
 *
 * Los dos landmarkers se crean juntos y se conservan vivos: reconstruir `heavy`
 * al empezar la serie costaría ~2 s justo cuando ya estás en posición.
 *
 * PENDIENTE: la lógica de señales, calibración y máquina de estados es todavía
 * un calco reducido de tupuedes-app/core/. Cuando core/ pase de .ts a .js con
 * JSDoc se importa de allá y esto se borra.
 */
import { FilesetResolver, PoseLandmarker } from './vendor/mp/vision_bundle.mjs';

const $ = (id) => document.getElementById(id);
const P = { shoulderL:11, shoulderR:12, wristL:15, wristR:16, hipL:23, hipR:24,
            kneeL:25, kneeR:26, ankleL:27, ankleR:28 };
const NEED = [11,12,23,24,25,26,27,28];
const CONN = [[11,12],[11,23],[12,24],[23,24],[11,13],[13,15],[12,14],[14,16],
              [23,25],[25,27],[24,26],[26,28],[27,31],[28,32]];
const TRI = '26,14 86,50 26,86';
const OCT = '90.6,66.8 66.8,90.6 33.2,90.6 9.4,66.8 9.4,33.2 33.2,9.4 66.8,9.4 90.6,33.2';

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

const dist = (a, b, w, h) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);

function hipNorm(lm, w, h, side) {
  const H = side === 'L' ? P.hipL : P.hipR, K = side === 'L' ? P.kneeL : P.kneeR,
        A = side === 'L' ? P.ankleL : P.ankleR;
  const leg = dist(lm[H], lm[K], w, h) + dist(lm[K], lm[A], w, h);
  return leg > 0 ? ((lm[A].y - lm[H].y) * h) / leg : NaN;
}

/** Calibración por ventana móvil: el "reposo" es la postura a la que vuelves
 *  entre repeticiones, no la de estar de pie entre series. */
class Calib {
  constructor() { this.buf = []; this.last = null; }
  push(v, t) {
    if (Number.isFinite(v)) {
      this.buf.push([t, v]);
      while (this.buf.length && t - this.buf[0][0] > 30000) this.buf.shift();
    }
    if (this.buf.length >= 30) {
      const a = this.buf.map((x) => x[1]).sort((x, y) => x - y);
      const q = (p) => a[Math.min(a.length - 1, Math.floor(p / 100 * a.length))];
      const zero = q(85), one = q(5);
      if (Math.abs(zero - one) >= 0.15) this.last = { zero, one };
    }
    if (!this.last || !Number.isFinite(v)) return NaN;
    const e = (v - this.last.zero) / (this.last.one - this.last.zero);
    return e < 0 ? 0 : e > 1 ? 1 : e;
  }
}

class Reps {
  constructor() { this.n = 0; this.st = 'LISTO'; this.max = 0; this.t0 = 0; }
  step(e, t) {
    if (!Number.isFinite(e)) return null;
    switch (this.st) {
      case 'LISTO': if (e > 0.30) { this.st = 'BAJADA'; this.max = e; this.t0 = t; } break;
      case 'BAJADA': this.max = Math.max(this.max, e);
        if (e >= 0.62) this.st = 'FONDO'; else if (e <= 0.22) this.st = 'LISTO'; break;
      case 'FONDO': this.max = Math.max(this.max, e); if (e < 0.50) this.st = 'SUBIDA'; break;
      case 'SUBIDA': this.max = Math.max(this.max, e);
        if (e <= 0.22) { const d = t - this.t0; this.st = 'LISTO';
          if (this.max >= 0.55 && d >= 800 && d <= 15000) { this.n++; return 'rep'; } }
        else if (e >= 0.62) this.st = 'FONDO'; break;
    }
    return null;
  }
}

let lmRest = null, lmWork = null, active = null, stream = null, running = false;
let estado = 'reposo', gateOpen = false, badSince = 0, extras = 'skel';
let cal = new Calib(), reps = new Reps();
let gSince = { arriba: 0, cruzado: 0 }, armed = { arriba: true, cruzado: true };
let fpsWin = [], msWin = [], lastT = 0, lastCall = 0;

const fits = (lm) => NEED.every((i) => {
  const p = lm[i];
  return (p.visibility ?? 1) > 0.5 && p.x > 0.02 && p.x < 0.98 && p.y > 0.02 && p.y < 0.98;
});

function gesture(lm, w, h) {
  const v = (i) => (lm[i].visibility ?? 1);
  if (![P.shoulderL, P.shoulderR, P.wristL, P.wristR].every((i) => v(i) > 0.5)) return null;
  if (lm[P.wristL].y < lm[P.shoulderL].y && lm[P.wristR].y < lm[P.shoulderR].y) return 'arriba';
  const sw = dist(lm[P.shoulderL], lm[P.shoulderR], w, h) || 1;
  if (dist(lm[P.wristL], lm[P.shoulderR], w, h) < 0.7 * sw &&
      dist(lm[P.wristR], lm[P.shoulderL], w, h) < 0.7 * sw) return 'cruzado';
  return null;
}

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

function setEstado(e) {
  estado = e;
  active = e === 'serie' ? lmWork : lmRest;
  $('r-frame').className = e === 'serie' ? 'serie' : '';
  $('r-count').className = e === 'serie' ? 'serie' : '';
  $('r-hint').style.display = e === 'serie' ? 'none' : '';
  $('r-hint').textContent = 'brazos arriba para partir';
  $('r-gear').className = e === 'serie' ? 'dim' : '';
  $('r-bar').style.display = (e === 'serie' && extras === 'both') ? '' : 'none';
  if (e === 'serie') { cal = new Calib(); reps = new Reps(); $('r-count').textContent = '0'; }
}

async function mk(fileset, model, delegate) {
  return PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: `./models/pose_landmarker_${model}.task`, delegate },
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
  lmRest = await mk(fileset, 'lite', 'GPU');
  lmWork = await mk(fileset, $('r-model').value, 'GPU');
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

  const lm = res.landmarks?.[0];
  const ov = $('r-ov'), c = ov.getContext('2d');
  c.clearRect(0, 0, ov.width, ov.height);
  if (lm && extras !== 'none') {
    c.lineWidth = 3;
    c.strokeStyle = estado === 'serie' ? 'rgba(52,199,89,.75)' : 'rgba(154,158,166,.5)';
    for (const [a, b] of CONN) {
      c.beginPath();
      c.moveTo(lm[a].x * ov.width, lm[a].y * ov.height);
      c.lineTo(lm[b].x * ov.width, lm[b].y * ov.height);
      c.stroke();
    }
  }

  let ok = false;
  if (lm) {
    ok = fits(lm);
    gateOpen = NEED.every((i) => (lm[i].visibility ?? 1) >= (gateOpen ? 0.45 : 0.60));

    const g = gesture(lm, ov.width, ov.height);
    let shown = false;
    for (const k of ['arriba', 'cruzado']) {
      if (g === k) {
        gSince[k] ||= t0;
        const prog = Math.min(1, (t0 - gSince[k]) / 1500);
        if (armed[k] && prog >= 1) { armed[k] = false; fire(k, ok); }
        else if (armed[k]) { gestShow(k, prog); shown = true; }
      } else { gSince[k] = 0; armed[k] = true; }
    }
    if (!shown && !$('r-gest').className.includes('fired')) gestShow(null, 0);

    if (estado === 'serie' && gateOpen) {
      const side = (lm[P.hipL].visibility ?? 1) >= (lm[P.hipR].visibility ?? 1) ? 'L' : 'R';
      const e = cal.push(hipNorm(lm, ov.width, ov.height, side), t0);
      if (extras === 'both' && Number.isFinite(e)) $('r-bar').firstElementChild.style.width = (e * 100) + '%';
      if (reps.step(e, t0) === 'rep') {
        $('r-count').textContent = reps.n;
        beep(1050, 90);
        $('r-frame').classList.add('pulso'); $('r-count').classList.add('tick');
        setTimeout(() => { $('r-frame').classList.remove('pulso'); $('r-count').classList.remove('tick'); }, 130);
      }
    }
  }

  // La alerta espera 1.5 s: acercarse un momento al teléfono no debe hacerla parpadear.
  if (estado === 'serie' && (!lm || !ok)) { if (!badSince) badSince = t0; } else badSince = 0;
  const alerta = badSince > 0 && t0 - badSince > 1500;
  $('r-warn').style.display = alerta ? '' : 'none';
  $('r-count').classList.toggle('dim', alerta);
  $('r-frame').classList.toggle('alerta', alerta);

  const fps = fpsWin.reduce((a, b) => a + b, 0) / (fpsWin.length || 1);
  $('r-stats').textContent = `${estado} · ${fps.toFixed(1)} fps · `
    + `${(msWin.reduce((a, b) => a + b, 0) / (msWin.length || 1)).toFixed(0)} ms · `
    + `gate ${gateOpen ? 'abierto' : 'cerrado'} · reps ${reps.n}`;
  requestAnimationFrame(loop);
}

function fire(g, ok) {
  gestFired(g);
  if (g === 'arriba') {
    setEstado('serie'); beep(880, 120);
    if (!ok) { beep(300, 160, 220); beep(300, 160, 440); }
  } else { setEstado('reposo'); beep(660, 100); beep(440, 140, 130); }
}

$('tile-reps').addEventListener('click', () => {
  showScreen('screen-reps');
  $('r-panel').classList.add('on');
});
$('r-gear').addEventListener('click', () => $('r-panel').classList.add('on'));
$('r-panel').addEventListener('click', (e) => {
  if (e.target.id === 'r-panel') $('r-panel').classList.remove('on');
});
$('r-extras').addEventListener('change', () => {
  extras = $('r-extras').value;
  $('r-bar').style.display = (estado === 'serie' && extras === 'both') ? '' : 'none';
});
$('r-start').addEventListener('click', async () => {
  try {
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    await ac.resume();
    $('r-start').textContent = 'cargando…';
    if (stream) stopCam();
    await start();
    $('r-panel').classList.remove('on');
    $('r-start').textContent = 'Reiniciar cámara';
  } catch (err) { $('r-stats').textContent = 'ERROR ' + err.message; $('r-start').textContent = 'Arrancar cámara'; }
});
$('r-stop').addEventListener('click', () => stopCam());
$('r-back').addEventListener('click', () => { stopCam(); showScreen('screen-home'); });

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
