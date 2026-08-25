"use strict";

/**
 * Tonos.
 *
 * Esto vivía dentro de reps.js. Sale acá porque HIIT lo necesita desde otra
 * pantalla, y porque los tres problemas que tenía pegan más fuerte allá que
 * acá: en HIIT no miras la pantalla mientras te recuperas —el pitido ES el
 * canal—, así que un tono que no suena no es un detalle cosmético.
 *
 * Lo que se conserva de la versión de reps, porque estaba bien:
 *
 *   un solo AudioContext          crear uno por tono los agota (el navegador
 *                                 corta a los ~6) y además cuesta
 *   envolvente con rampas         sin ella cada tono chasquea al empezar y al
 *                                 terminar
 *   retraso sobre el reloj de     `secuencia([...])` suena como una frase
 *   audio, no con setTimeout      musical y no como dos accidentes
 *
 * Lo que cambia:
 *
 *   `desbloquear()` explícito     el contexto nace suspendido si se crea sin un
 *                                 gesto del usuario, y ese tono se pierde en
 *                                 silencio. Antes se creaba dentro del propio
 *                                 `beep`, así que quién lo creaba primero
 *                                 dependía de por dónde entraras a la app.
 *   `reanudar()`                  Android suspende el contexto al mandar la app
 *                                 atrás y NO lo reanuda solo al volver
 *   volumen                       era 0.3 fijo, y dos tonos simultáneos suman
 */
const Sonido = (() => {
  const VOLUMEN_POR_DEFECTO = 0.3;

  let contexto = null;
  let volumen = VOLUMEN_POR_DEFECTO;
  let silenciado = false;

  const Constructor = () => window.AudioContext || window.webkitAudioContext;

  return {
    /**
     * Crea o reanuda el contexto. Va llamado DESDE un gesto del usuario —un
     * click, un toque—, que es la única circunstancia en que el navegador deja
     * que el audio empiece a sonar.
     */
    async desbloquear() {
      const Ctor = Constructor();
      if (!Ctor) return false;
      contexto ||= new Ctor();
      if (contexto.state === "suspended") await contexto.resume();
      return contexto.state === "running";
    },

    /**
     * Reanuda si el sistema lo suspendió. Va colgado de `visibilitychange`:
     * volver a la app no reanuda el audio solo, y hasta que alguien lo pida el
     * resto de la sesión transcurre en silencio.
     */
    async reanudar() {
      if (contexto && contexto.state === "suspended") await contexto.resume();
      return Boolean(contexto) && contexto.state === "running";
    },

    get listo() {
      return Boolean(contexto) && contexto.state === "running";
    },

    get silenciado() {
      return silenciado;
    },
    set silenciado(valor) {
      silenciado = Boolean(valor);
    },

    /** 0 a 1. Es la amplitud de UN tono; dos simultáneos suman. */
    get volumen() {
      return volumen;
    },
    set volumen(valor) {
      volumen = Math.max(0, Math.min(1, Number(valor) || 0));
    },

    /**
     * Un tono. `retrasoMs` se agenda sobre el reloj de audio, que es preciso
     * al sample: es lo que permite encadenar notas sin depender del
     * `setTimeout` del hilo principal, que en pleno bucle de inferencia llega
     * cuando puede.
     *
     * Devuelve false si no sonó, en vez de fallar en silencio. Sin contexto
     * desbloqueado no hay nada que hacer, y quien llama merece saberlo.
     */
    tono(frecuencia, duracionMs = 110, { retrasoMs = 0, ganancia = null } = {}) {
      if (silenciado || !this.listo) return false;

      const pico = Math.max(0.0001, (ganancia === null ? volumen : ganancia));
      const oscilador = contexto.createOscillator();
      const control = contexto.createGain();
      oscilador.connect(control);
      control.connect(contexto.destination);
      oscilador.frequency.value = frecuencia;

      const t = contexto.currentTime + retrasoMs / 1000;
      // Rampas exponenciales desde y hacia un valor mínimo, no cero: la rampa
      // exponencial no puede tocar el cero, y un corte seco chasquea.
      control.gain.setValueAtTime(0.0001, t);
      control.gain.exponentialRampToValueAtTime(pico, t + 0.01);
      control.gain.exponentialRampToValueAtTime(0.0001, t + duracionMs / 1000);
      oscilador.start(t);
      oscilador.stop(t + duracionMs / 1000 + 0.02);
      return true;
    },

    /**
     * Varias notas encadenadas. Cada una lleva `{ hz, ms, pausaMs }` y arranca
     * cuando terminó la anterior más su pausa.
     */
    secuencia(notas) {
      let cursor = 0;
      let alguna = false;
      for (const { hz, ms = 110, pausaMs = 0 } of notas) {
        alguna = this.tono(hz, ms, { retrasoMs: cursor }) || alguna;
        cursor += ms + pausaMs;
      }
      return alguna;
    },
  };
})();
window.Sonido = Sonido;
