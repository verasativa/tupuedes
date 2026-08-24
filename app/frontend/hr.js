/**
 * Corredor de pulsaciones.
 *
 * La conexión BLE deja de pertenecer a la pantalla de cardio y pasa a vivir a
 * nivel de app, con suscriptores. Así se puede terminar un entrenamiento de
 * cardio y pasar a reps sin volver a emparejar la banda, y reps puede grabar
 * pulso sin saber nada de BLE.
 *
 * Éste es el único que habla con Platform. Cardio llamaba a
 * `Platform.connectHeartRate` por su cuenta, y como esa conexión no pasaba por
 * acá, `HR.connected` seguía en false: el indicador del home no se encendía
 * nunca, y al entrar a reps se abría una segunda conexión sobre la misma banda.
 *
 * Dos clases de suscriptor, porque son dos cosas distintas: `subscribe` recibe
 * cada lectura, `onStatus` recibe los cambios de conexión. La pantalla de
 * entrenamiento quiere las dos; el chip de la barra sólo la segunda.
 */
const HR = (() => {
  const subs = new Set();
  const statusSubs = new Set();
  let connected = false, connecting = null, last = null, lastAt = 0, name = null;

  function emit(bpm) {
    last = bpm; lastAt = Date.now();
    for (const fn of subs) { try { fn(bpm); } catch (e) { console.warn(e); } }
  }

  function emitStatus() {
    const snap = { connected, name, bpm: last };
    for (const fn of statusSubs) { try { fn(snap); } catch (e) { console.warn(e); } }
  }

  return {
    get connected() { return connected; },
    get bpm() { return last; },
    get name() { return name; },
    get freshMs() { return last == null ? Infinity : Date.now() - lastAt; },

    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    onStatus(fn) { statusSubs.add(fn); return () => statusSubs.delete(fn); },

    /**
     * Idempotente mientras uses la banda guardada: si ya hay conexión no vuelve
     * a pedir el sensor, sólo devuelve su nombre. Con `useSaved:false` sí abre
     * el selector aunque haya una conexión viva — es la vía para cambiar de
     * banda, y para eso hay que soltar la anterior primero.
     *
     * @returns {Promise<string>} el nombre del sensor conectado.
     */
    async connect({ useSaved = true } = {}) {
      if (connected && useSaved) return name;
      if (connecting) return connecting;
      if (connected) await this.disconnect();
      connecting = Platform.connectHeartRate({
        onBpm: emit,
        onDisconnect: () => {
          connected = false; last = null; name = null;
          emitStatus();
        },
        useSaved,
      }).then((r) => { connected = true; name = r; emitStatus(); return r; })
        .finally(() => { connecting = null; });
      return connecting;
    },

    async disconnect() {
      if (!connected) return;
      await Platform.disconnectHeartRate();
      connected = false; last = null; name = null;
      emitStatus();
    },
  };
})();
window.HR = HR;
