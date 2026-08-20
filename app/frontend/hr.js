/**
 * Corredor de pulsaciones.
 *
 * La conexión BLE deja de pertenecer a la pantalla de cardio y pasa a vivir a
 * nivel de app, con suscriptores. Así se puede terminar un entrenamiento de
 * cardio y pasar a reps sin volver a emparejar la banda, y reps puede grabar
 * pulso sin saber nada de BLE.
 */
const HR = (() => {
  const subs = new Set();
  let connected = false, connecting = null, last = null, lastAt = 0;

  function emit(bpm) {
    last = bpm; lastAt = Date.now();
    for (const fn of subs) { try { fn(bpm); } catch (e) { console.warn(e); } }
  }

  return {
    get connected() { return connected; },
    get bpm() { return last; },
    get freshMs() { return last == null ? Infinity : Date.now() - lastAt; },

    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },

    /** Idempotente: si ya hay conexión no vuelve a pedir el sensor. */
    async connect({ useSaved = true } = {}) {
      if (connected) return true;
      if (connecting) return connecting;
      connecting = Platform.connectHeartRate({
        onBpm: emit,
        onDisconnect: () => { connected = false; last = null; },
        useSaved,
      }).then((r) => { connected = true; return r; })
        .finally(() => { connecting = null; });
      return connecting;
    },

    async disconnect() {
      if (!connected) return;
      await Platform.disconnectHeartRate();
      connected = false; last = null;
    },
  };
})();
window.HR = HR;
