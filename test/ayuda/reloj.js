"use strict";

/**
 * Reloj virtual.
 *
 * app.js mide el tiempo total con `Date.now()` y mueve la máquina con un
 * `setInterval` de 1 s. Con el reloj de verdad, reproducir una sesión de 42
 * minutos tomaría 42 minutos. Acá el tiempo lo mueve el test: `avanzar(ms)`
 * adelanta el reloj disparando en orden cronológico todo lo que venza en el
 * camino, y vuelve cuando llegó al destino.
 *
 * `requestAnimationFrame` queda deliberadamente muerto. Sólo alimenta el
 * suavizado de la barra de progreso, que es dibujo y no decisión. Y si
 * corriera, `stepProgressRender` se reagenda solo mientras haya movimiento:
 * el reloj virtual nunca llegaría al final de un `avanzar`.
 */
export function crearReloj(inicioMs = Date.UTC(2026, 7, 24, 14, 50, 38)) {
  let ahora = inicioMs;
  let siguienteId = 1;

  /** @type {Map<number, {vence: number, periodoMs: number|null, fn: Function}>} */
  const pendientes = new Map();

  function agendar(fn, demoraMs, periodoMs) {
    const id = siguienteId++;
    pendientes.set(id, { vence: ahora + Math.max(0, demoraMs || 0), periodoMs, fn });
    return id;
  }

  /**
   * El pendiente vencido más próximo sin pasar de `hasta`, o null si no queda
   * ninguno. A igual vencimiento gana el de id menor, que es el que se agendó
   * primero: es lo que hace la reproducción determinista corrida a corrida.
   */
  function proximo(hasta) {
    let elegido = null;
    for (const [id, tarea] of pendientes) {
      if (tarea.vence > hasta) continue;
      if (elegido === null || tarea.vence < elegido.tarea.vence) elegido = { id, tarea };
    }
    return elegido;
  }

  // `new Date()` sin argumentos y `Date.now()` tienen que leer el reloj falso;
  // el resto de Date se comporta igual que siempre. storage.js construye ids
  // con `new Date(id).toISOString()` y profile.js calcula la edad con
  // `new Date(epochSec * 1000)`: los dos siguen funcionando.
  class DateVirtual extends Date {
    constructor(...args) {
      if (args.length === 0) super(ahora);
      else super(...args);
    }
    static now() {
      return ahora;
    }
  }

  return {
    get ahora() {
      return ahora;
    },

    /** Lo que hay que meterle al contexto del vm para que el tiempo sea nuestro. */
    globales: {
      Date: DateVirtual,
      setInterval: (fn, ms) => agendar(fn, ms, ms),
      setTimeout: (fn, ms) => agendar(fn, ms, null),
      clearInterval: (id) => pendientes.delete(id),
      clearTimeout: (id) => pendientes.delete(id),
      // Ver la cabecera: dibujo, no decisión.
      requestAnimationFrame: () => siguienteId++,
      cancelAnimationFrame: () => {},
      performance: { now: () => ahora - inicioMs },
    },

    /** Adelanta el reloj `ms`, corriendo en orden lo que venza en el trayecto. */
    avanzar(ms) {
      const destino = ahora + ms;
      let disparos = 0;
      for (;;) {
        const sig = proximo(destino);
        if (sig === null) break;
        if (++disparos > 1_000_000) {
          throw new Error("El reloj virtual no avanza: algo se reagenda sin consumir tiempo.");
        }
        ahora = sig.tarea.vence;
        if (sig.tarea.periodoMs === null) pendientes.delete(sig.id);
        else sig.tarea.vence = ahora + sig.tarea.periodoMs;
        sig.tarea.fn();
      }
      ahora = destino;
    },
  };
}
